'use strict';
const contracts=require('./canonicalContracts');
const sla=require('./r26AttentionPolicy');
const operations=require('./r14OperationsPolicy');
const r25Scope=require('./r25Scope');
const routing=require('./r25RoutingPolicy');
const performance=require('./r12PerformancePolicy');
const {makeAccess,assertCapability,grant}=require('./currentAccess');
const {makePersistence,makeTaskReadPersistence,error,invalid,missing}=require('./corePersistence');
const {makeControl}=require('../taskRuntimeControl');
const {MIGRATION,GUARDS,INDEXES}=require('../../migrations/145_tasks_attention');
const enabled=()=>process.env.TASKS_R26_ATTENTION_ENABLED==='true';
const idValue=v=>{
 if(typeof v!=='string'||!/^[1-9][0-9]{0,18}$/.test(v)||BigInt(v)>9223372036854775807n)throw invalid('Invalid task alert identity.');
 return v;
};
function makeAttention({sql,getPool,getTaskWorkspaceReadPool,resolveAccessProfile,security,explicitSeller,control,clock=()=>new Date(),isEnabled=enabled,env=process.env}){
 const readDb=makeTaskReadPersistence({sql,getPool,getTaskWorkspaceReadPool});
 const db=makePersistence({sql,getPool}),access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
 const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
 async function schema(tx){
  await db.schemaReady(tx);await r25Scope.schema(tx,sql);
  const r=(await tx.request().input('name',sql.NVarChar(200),MIGRATION)
   .input('guards',sql.NVarChar(sql.MAX),JSON.stringify(GUARDS.map(([table,name])=>({table,name}))))
   .input('indexes',sql.NVarChar(sql.MAX),JSON.stringify(INDEXES.map(([table,name])=>({table,name}))))
   .query("SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@name) "+
   "AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID('dbo.PemsTaskAttentionCycles','U') AND name='CK_TaskAttentionCycle_RevisionOrder' AND parent_column_id=0 AND is_disabled=0 AND is_not_trusted=0) "+
   "AND EXISTS(SELECT 1 FROM sys.foreign_keys WHERE parent_object_id=OBJECT_ID('dbo.PemsTaskAttentionReads','U') AND referenced_object_id=OBJECT_ID('dbo.PemsTaskAttentionEvents','U') AND name='FK_TaskAttentionRead' AND is_disabled=0 AND is_not_trusted=0) "+
   "AND NOT EXISTS(SELECT 1 FROM OPENJSON(@guards) WITH([table] sysname,name sysname) g LEFT JOIN sys.triggers t ON t.parent_id=OBJECT_ID('dbo.'+g.[table],'U') AND t.name=g.name WHERE t.object_id IS NULL OR t.is_disabled=1) "+
   "AND NOT EXISTS(SELECT 1 FROM OPENJSON(@indexes) WITH([table] sysname,name sysname) g LEFT JOIN sys.indexes i ON i.object_id=OBJECT_ID('dbo.'+g.[table],'U') AND i.name=g.name WHERE i.index_id IS NULL OR i.is_disabled=1) THEN 1 ELSE 0 END ready;")).recordset[0];
  if(r?.ready!==1)throw error('TASKS_ATTENTION_SCHEMA_UNAVAILABLE','Task alert storage is unavailable.',503);
 }
 async function actor(tx,actorId){const user=await access.actor(tx,actorId);assertCapability(user,'tasks_view');return user;}
 // An attention projection is never a new grant to task work or evidence.
 async function authorize(tx,user,row){
  if(row.RecipientId!==user.Id||!sla.stillRelevant({...row,ReviewerId:row.EventReviewerId},row))return null;
  const profile=operations.profiles.find(p=>p.profileKey===row.ProfileKey);
  if(!profile||!profile.permissions.every(k=>grant(user,k)))return null;
  let d,view;
  try{d=contracts.definition(JSON.parse(row.DefinitionJson));view=JSON.parse(row.ViewDefinitionSnapshot);}catch{return null;}
  if(d.hash!==row.DefinitionHash||d.value.profileKey!==profile.profileKey||view?.profileKey!==profile.profileKey||view?.r4Renderer!==profile.renderer||view?.versionId!==row.ReplacementVersionId)return null;
  const definition=d.value;
  try{
   const sellers=await access.taskPortfolio(tx,row.TaskId),team=await r25Scope.internalTask(tx,sql,{...row,Id:row.TaskId},sellers);
   if(!team&&row.Audience!=='MANAGER'){
    const owned=(await tx.request().input('worker',sql.VarChar(50),row.AssignedTo).input('ids',sql.NVarChar(sql.MAX),JSON.stringify(sellers.map(s=>s.Id))).query("SELECT SellerId FROM dbo.UserSellers WHERE UserId=@worker AND SellerId IN(SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@ids));")).recordset;
    if(sellers.some(s=>!owned.some(o=>o.SellerId===s.Id)))return null;
   }
   if(routing.internal(definition.policy)!==Boolean(team))return null;
   if(row.Audience==='EMPLOYEE'){
    assertCapability(user,'tasks_execute');if(row.AssignedTo!==user.Id)return null;
    if(team)await r25Scope.assertMember(tx,sql,team.id,user.Id);
    else access.assertPortfolio(user,sellers,{active:true});
   }else if(row.Audience==='SUPERVISOR'){
    assertCapability(user,'tasks_approve');if(row.ReviewerId!==user.Id||row.AssignedTo===user.Id)return null;
    await r25Scope.assertSupervisor(tx,sql,row.AssignedTo,user.Id);
    if(team){await r25Scope.assertMember(tx,sql,team.id,user.Id);await r25Scope.assertMember(tx,sql,team.id,row.AssignedTo);}
    else access.assertPortfolio(user,sellers,{active:true});
   }else if(row.Audience==='MANAGER'){
    assertCapability(user,'tasks_manage');
    if(!security.globalUser(user)||definition.policy.escalation?.ownerId!==user.Id||row.Kind!=='SLA_ESCALATED')return null;
    try{security.assertGlobal(user);}catch{return null;}
    if(!team)access.assertPortfolio(user,sellers,{active:true});
   }else return null;
   if(profile.phase==='R12'){
    const p=(await tx.request().input('version',sql.VarChar(50),row.ReplacementVersionId).query("SELECT ConfigJson,ConfigHash FROM dbo.PemsR12PerformancePolicies WHERE VersionId=@version;")).recordset[0];
    let cfg;try{cfg=performance.policy(JSON.parse(p.ConfigJson));}catch{return null;}
    if(performance.hash(cfg)!==p.ConfigHash||cfg.includeAds&&!grant(user,'adsreport_view')||cfg.includeTargets&&!grant(user,'targets_view'))return null;
   }
   if(profile.phase==='R13'){
    const p=(await tx.request().input('version',sql.VarChar(50),row.ReplacementVersionId).query("SELECT VersionId FROM dbo.PemsR13ReportPolicies WHERE VersionId=@version;")).recordset[0];
    if(!p)return null;
   }
   if(['R12','R13'].includes(profile.phase)&&sellers.some(s=>s.MarketplaceSnapshot!=='amazon.in'))return null;
  }catch(e){if(e?.status===403||e?.status===404)return null;throw e;}
  const s=sla.snapshot(row,definition,clock()),mode=row.Audience==='EMPLOYEE'?'employee':row.Audience==='MANAGER'?'management':'review';
  if(row.Kind==='DUE_SOON'&&s.state!=='DUE_SOON')return null;
  const canOpen=mode!=='review'||['SUBMITTED','APPROVED','REWORK'].includes(row.Status);
  return {id:row.EventId,taskId:row.TaskId,kind:row.Kind,audience:row.Audience,title:row.Title,
   message:sla.label(row.Kind,s.stage,s.systemFirst),stage:s.stage,status:row.Status,deadline:s.dueAtUtc,
   assignedTo:row.Audience==='EMPLOYEE'?null:row.AssignedTo,createdAtUtc:row.CreatedAtUtc,read:Boolean(row.ReadAtUtc),mode,canOpen,systemFirst:s.systemFirst};
 }
 const projection="SELECT TOP(@take) CONVERT(varchar(20),e.Id) EventId,e.TaskId,e.AssignmentRevision,e.CycleRevision,e.Kind,e.Audience,e.RecipientId,e.AssigneeId,e.ReviewerId AS EventReviewerId,e.CreatedAtUtc,a.ReadAtUtc,"+
  "c.AssignmentRevision CurrentAssignmentRevision,c.CycleRevision CurrentCycleRevision,t.Id,t.Title,t.Status,t.AssignedTo,t.ReviewerId,t.DueDate,t.ReplacementVersionId,t.ViewDefinitionSnapshot,v.ProfileKey,v.DefinitionJson,v.DefinitionHash "+
  "FROM dbo.PemsTaskAttentionEvents e JOIN dbo.PemsTaskAttentionCycles c ON c.TaskId=e.TaskId JOIN dbo.PemsTaskInstances t ON t.Id=e.TaskId "+
  "JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId AND v.TemplateId=t.TemplateId AND v.Status='PUBLISHED' AND v.ContractSchemaVersion=1 "+
  "JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=t.TemplateId AND p.ProfileKey=v.ProfileKey "+
  "LEFT JOIN dbo.PemsTaskAttentionReads a ON a.EventId=e.Id AND a.RecipientId=e.RecipientId "+
  "WHERE e.RecipientId=@actor AND e.AssignmentRevision=c.AssignmentRevision AND e.AssigneeId=t.AssignedTo AND e.ReviewerId=t.ReviewerId "+
  "AND (e.Kind NOT IN('DUE_SOON','OVERDUE','SLA_ESCALATED') OR (e.CycleRevision=c.CycleRevision AND c.Phase<>'CLOSED')) ";
 function query(tx,user,take){return tx.request().input('actor',sql.VarChar(50),user.Id).input('take',sql.Int,take);}
 async function list({actorId,before=null,limit=25}){
  if(before!==null)idValue(before);
  if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw invalid('Choose a task alert page size from 1 to 50.');
  return readDb.transaction(async tx=>{
   const user=await actor(tx,actorId);
   if(!isEnabled())return {enabled:false,events:[],nextCursor:null,hasMore:false};
   await schema(tx);
   // A bounded scan never returns counts of inaccessible notifications.
   const scan=100;
   const rows=(await query(tx,user,scan+1).input('before',sql.VarChar(20),before).query(projection+"AND (@before IS NULL OR e.Id<CONVERT(bigint,@before)) ORDER BY e.Id DESC;")).recordset;
   const events=[];let inspected=0;
   for(const row of rows.slice(0,scan)){inspected++;const item=await authorize(tx,user,row);if(item)events.push(item);if(events.length===limit)break;}
   const hasMore=rows.length>inspected;
   return {enabled:true,events,hasMore,nextCursor:hasMore?rows[inspected-1].EventId:null,asOfUtc:clock().toISOString()};
  });
 }
 async function acknowledge({actorId,eventId,requestId,expectedRevision}){
  idValue(eventId);contracts.command({requestId,expectedRevision});if(expectedRevision!==0)throw invalid('Task alerts use a one-time acknowledgement.');
  return db.transaction(async tx=>{
   const user=await actor(tx,actorId);if(!isEnabled())throw missing('Task alert not found.');await schema(tx);
   const row=(await query(tx,user,1).input('id',sql.VarChar(20),eventId).query(projection+"AND e.Id=CONVERT(bigint,@id);")).recordset[0];
   if(!row||!await authorize(tx,user,row))throw missing('Task alert not found.');
   await tx.request().input('id',sql.VarChar(20),eventId).input('actor',sql.VarChar(50),user.Id).query("IF NOT EXISTS(SELECT 1 FROM dbo.PemsTaskAttentionReads WITH(UPDLOCK,HOLDLOCK) WHERE EventId=CONVERT(bigint,@id) AND RecipientId=@actor) INSERT dbo.PemsTaskAttentionReads(EventId,RecipientId) VALUES(CONVERT(bigint,@id),@actor);");
   return {id:eventId,read:true};
  });
 }
 async function runOnce(){
  if(!isEnabled())return {processed:0,disabled:true};
  const profiles=operations.profiles.filter(p=>env[p.flag]==='true').map(p=>p.profileKey);
  if(!profiles.length)return {processed:0};
  return db.transaction(async tx=>{
   await schema(tx);
   const state=await runtime.currentState({transaction:tx,force:true});if(state.mode==='RETIRED')return {processed:0,paused:true};
   const locked=(await tx.request().query("DECLARE @r int;EXEC @r=sys.sp_getapplock @Resource='RetailOps.R26Attention',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=0;SELECT @r lockResult;")).recordset[0];
   if(!Number.isInteger(locked?.lockResult)||locked.lockResult<0)return {processed:0,busy:true};
   const r=await tx.request().input('now',sql.DateTime2(3),clock()).input('soon',sql.Int,sla.REMINDER_MINUTES*60000).input('profiles',sql.NVarChar(sql.MAX),JSON.stringify(profiles)).query(`
     INSERT dbo.PemsTaskAttentionEvents(TaskId,AssignmentRevision,CycleRevision,AssigneeId,ReviewerId,RecipientId,Audience,Kind)
     SELECT TOP(100) c.TaskId,c.AssignmentRevision,c.CycleRevision,c.AssigneeId,c.ReviewerId,n.RecipientId,n.Audience,n.Kind
     FROM dbo.PemsTaskAttentionCycles c JOIN dbo.PemsTaskInstances t ON t.Id=c.TaskId
     JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId AND v.TemplateId=t.TemplateId AND v.ContractSchemaVersion=1 AND v.Status='PUBLISHED'
     JOIN OPENJSON(@profiles) p ON p.value COLLATE DATABASE_DEFAULT=v.ProfileKey
     CROSS APPLY(SELECT DATEDIFF_BIG(MILLISECOND,@now,c.DueAtUtc) Remaining,TRY_CONVERT(int,JSON_VALUE(v.PolicyJson,'$.escalation.afterMinutes')) DelayMinutes,
      CONVERT(varchar(50),JSON_VALUE(v.PolicyJson,'$.escalation.ownerId')) OwnerId,
      DATEDIFF_BIG(MILLISECOND,CASE WHEN c.DueAtUtc>c.OpenedAtUtc THEN c.DueAtUtc ELSE c.OpenedAtUtc END,@now) GraceMs) d
     CROSS APPLY(VALUES
      ('DUE_SOON',CASE WHEN c.Phase='WORK' THEN 'EMPLOYEE' ELSE 'SUPERVISOR' END,CASE WHEN c.Phase='WORK' THEN c.AssigneeId ELSE c.ReviewerId END,CASE WHEN d.Remaining>0 AND d.Remaining<=@soon THEN 1 ELSE 0 END),
      ('OVERDUE',CASE WHEN c.Phase='WORK' THEN 'EMPLOYEE' ELSE 'SUPERVISOR' END,CASE WHEN c.Phase='WORK' THEN c.AssigneeId ELSE c.ReviewerId END,CASE WHEN d.Remaining<=0 THEN 1 ELSE 0 END),
      ('SLA_ESCALATED','SUPERVISOR',c.ReviewerId,CASE WHEN d.Remaining<=0 AND d.DelayMinutes BETWEEN 1 AND 525600 AND d.GraceMs>=CONVERT(bigint,d.DelayMinutes)*60000 THEN 1 ELSE 0 END),
      ('SLA_ESCALATED','MANAGER',d.OwnerId,CASE WHEN d.Remaining<=0 AND d.DelayMinutes BETWEEN 1 AND 525600 AND d.GraceMs>=CONVERT(bigint,d.DelayMinutes)*60000 AND d.OwnerId NOT IN(c.AssigneeId,c.ReviewerId) THEN 1 ELSE 0 END)
     ) n(Kind,Audience,RecipientId,Eligible)
     JOIN dbo.Users u ON u.Id=n.RecipientId AND u.IsActive=1
     WHERE c.Phase IN('WORK','REVIEW') AND c.DueAtUtc IS NOT NULL AND c.DueAtUtc<=DATEADD(MILLISECOND,@soon,@now)
      AND c.AssigneeId=t.AssignedTo AND c.ReviewerId=t.ReviewerId AND n.Eligible=1
      AND (n.Audience<>'SUPERVISOR' OR EXISTS(SELECT 1 FROM dbo.UserSupervisors s WHERE s.UserId=c.AssigneeId AND s.SupervisorId=c.ReviewerId))
      AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskAttentionEvents e WHERE e.TaskId=c.TaskId AND e.CycleRevision=c.CycleRevision AND e.Kind=n.Kind AND e.RecipientId=n.RecipientId)
     ORDER BY c.DueAtUtc,c.TaskId,n.Kind,n.RecipientId;
     SELECT @@ROWCOUNT processed;
    `);
   return {processed:Number(r.recordset[0]?.processed||0)};
  });
 }
 return {list,acknowledge,runOnce};
}
let live,timer,active=false;
function service(){if(!live){const db=require('../../database/db');live=makeAttention({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});}return live;}
function startWorker({logger=require('../../utils/logger'),intervalMs=60000}={}){
 if(timer||!enabled())return false;
 async function tick(){
  if(active||!enabled())return;active=true;
  try{for(let i=0;i<5;i++){if((await service().runOnce()).processed<100)break;}}
  catch(e){logger.error('R26 task attention worker unavailable',{code:String(e?.code||'R26_UNAVAILABLE')});}
  finally{active=false;}
 }
 timer=setInterval(()=>void tick(),intervalMs);timer.unref?.();void tick();return true;
}
function stopWorker(){if(timer)clearInterval(timer);timer=null;}
module.exports={makeAttention,enabled,startWorker,stopWorker,list:args=>service().list(args),acknowledge:args=>service().acknowledge(args)};
