'use strict';
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const policy=require('./r14OperationsPolicy');
const performance=require('./r12PerformancePolicy');
const {makeAccess,assertTask,assertCapability,grant}=require('./currentAccess');
const {makePersistence,invalid,missing,forbidden,conflict,error,boundedText}=require('./corePersistence');
const {makeControl}=require('../taskRuntimeControl');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const {MIGRATION}=require('../../migrations/141_tasks_activity_updates');
const guidedPolicy=require('./guidedActivityPolicy');
const {makeEvidence}=require('./taskEvidenceService');
const {makeAssignmentManagement}=require('./r25AssignmentService');
const r25Scope=require('./r25Scope');
const {assertCurrentOwner}=require('./assignmentRouting');
const attentionPolicy=require('./r26AttentionPolicy');
const guidedStorage=require('./guidedActivityStorage');
const inventoryContext=require('./taskInventoryContext');
const STATES=Object.freeze(['NOT_STARTED','WORKING','DONE','BLOCKED','SKIPPED']);
const uuid=()=>randomUUID().replace(/-/g,'').slice(0,24);
function activityUpdate(raw,definition){
 if(typeof raw.activityKey!=='string'||raw.activityKey.length>64||!definition.activities.some(a=>a.key===raw.activityKey))throw invalid('Choose an activity from this saved template.');
 const activity=definition.activities.find(a=>a.key===raw.activityKey);
 if(!STATES.includes(raw.status)||raw.status==='SKIPPED'&&activity.required)throw invalid('Choose a valid activity status. A required activity cannot be skipped.');
 const note=boundedText(raw.note,'activity note',{min:['DONE','BLOCKED','SKIPPED'].includes(raw.status)?5:0,max:2000});
 const value={activityKey:activity.key,status:raw.status,note,taskRevision:contracts.revision(raw.taskRevision)};
 if(guidedPolicy.guided(definition))value.result=guidedPolicy.resultValue(activity.outputKind,raw.result,raw.status==='DONE');
 else if(raw.result!==undefined)throw invalid('This activity uses specialist work records.');
 return value;
}
function project(row,definition,updates=[]){
 const byKey=new Map(updates.map(u=>[u.activityKey,u]));
 if(byKey.size!==updates.length||updates.some(u=>!definition.activities.some(a=>a.key===u.activityKey)||u.versionId!==row.ReplacementVersionId))throw conflict('Saved activity history does not match the task template.');
 return definition.activities.map(a=>({...a,update:byKey.get(a.key)||null}));
}
function makeTaskDetails({sql,getPool,resolveAccessProfile,security,explicitSeller,generateId=uuid,control,env=process.env,scanEvidence,scannerConfigured}={}){
 const db=makePersistence({sql,getPool,generateId}),access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
 const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
 const deps={security,explicitSeller};
 async function schema(tx){
  await db.schemaReady(tx);
  const r=(await tx.request().input('migration',sql.NVarChar(200),MIGRATION).query(
   "SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration) "+
   "AND OBJECT_ID('dbo.PemsTaskActivityUpdates','U') IS NOT NULL AND EXISTS(SELECT 1 FROM sys.triggers WHERE name='TR_TaskActivityUpdate_Integrity' AND parent_id=OBJECT_ID('dbo.PemsTaskActivityUpdates','U') AND is_disabled=0) "+
   "AND EXISTS(SELECT 1 FROM sys.indexes WHERE name='IX_TaskActivityUpdateLatest' AND object_id=OBJECT_ID('dbo.PemsTaskActivityUpdates') AND is_disabled=0) THEN 1 ELSE 0 END ready")).recordset[0];
  if(r?.ready!==1)throw error('TASKS_ACTIVITY_SCHEMA_UNAVAILABLE','Task activity storage is not ready.',503);
 }
 async function context(tx,actorId,taskId,mode,write=false){
  await schema(tx);
  const user=await access.actor(tx,actorId);
  policy.viewMode(user,mode,security);
  const row=(await tx.request().input('id',sql.VarChar(50),contracts.id(taskId)).query(
   "SELECT t.Id,t.Title,t.Priority,t.Status,t.DueDate,t.AssignedTo,t.ReviewerId,t.TemplateId,t.ReplacementVersionId,t.ReplacementRevision,t.ViewDefinitionSnapshot,"+
   "v.ProfileKey,v.VersionNumber,v.DefinitionJson,v.DefinitionHash,au.FirstName AssignedFirstName,au.LastName AssignedLastName,ru.FirstName ReviewerFirstName,ru.LastName ReviewerLastName FROM dbo.PemsTaskInstances t WITH(UPDLOCK,HOLDLOCK) "+
   "JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId AND v.TemplateId=t.TemplateId AND v.Status='PUBLISHED' AND v.ContractSchemaVersion=1 "+
   "JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=t.TemplateId AND p.ProfileKey=v.ProfileKey LEFT JOIN dbo.Users au ON au.Id=t.AssignedTo LEFT JOIN dbo.Users ru ON ru.Id=t.ReviewerId WHERE t.Id=@id")).recordset[0];
  if(!row||row.Id!==taskId)throw missing('Task with a saved template not found.');
  const profile=policy.profiles.find(p=>p.profileKey===row.ProfileKey);
  if(!profile||!profile.permissions.every(k=>grant(user,k)))throw forbidden();
  if(mode==='employee'&&row.AssignedTo!==user.Id||mode==='review'&&(row.ReviewerId!==user.Id||row.AssignedTo===user.Id||!['SUBMITTED','APPROVED','REWORK'].includes(row.Status)))throw forbidden();
  const portfolio=await access.taskPortfolio(tx,row.Id);
  const scope=await r25Scope.internalTask(tx,sql,row,portfolio);
  if(scope)await r25Scope.assertInternalAccess(tx,sql,user,row,scope,write?'execute':mode==='review'?'review':'view',security);
  else{assertTask(user,row,portfolio,write?'execute':'view',deps);access.assertPortfolio(user,portfolio,{active:true});if(mode==='review')await r25Scope.assertSupervisor(tx,sql,row.AssignedTo,user.Id);if(profile.phase==='R4'&&mode!=='management')await assertCurrentOwner(tx,sql,row.AssignedTo,portfolio);}
  let d,snapshot;
  try{d=contracts.definition(JSON.parse(row.DefinitionJson));snapshot=JSON.parse(row.ViewDefinitionSnapshot);}catch{throw conflict('Saved task template could not be read.');}
  if(d.hash!==row.DefinitionHash||d.value.profileKey!==profile.profileKey||snapshot?.r4Renderer!==profile.renderer||snapshot.versionId!==row.ReplacementVersionId||snapshot.profileKey!==profile.profileKey)throw conflict('Task does not match its saved template.');
  const employeeGrouped=snapshot.ruleScope===true&&(snapshot.employeeGrouped===true || portfolio.length>1);
  if(snapshot.ruleScope===true&&['R5','R6','R7','R11'].includes(profile.phase)&&mode!=='management') {
   await assertCurrentOwner(tx,sql,row.AssignedTo,portfolio);
  }
  // R12 can optionally include ads and targets even for a basic profile.
  if(profile.phase==='R12'){
   const found=(await tx.request().input('version',sql.VarChar(50),row.ReplacementVersionId).query("SELECT ConfigJson,ConfigHash FROM dbo.PemsR12PerformancePolicies WHERE VersionId=@version")).recordset[0];
   let cfg;try{cfg=performance.policy(JSON.parse(found.ConfigJson));}catch{throw conflict('Saved monitoring settings unavailable.');}
   if(performance.hash(cfg)!==found.ConfigHash)throw conflict('Saved monitoring settings changed.');
   if(cfg.includeAds)assertCapability(user,'adsreport_view');
   if(cfg.includeTargets)assertCapability(user,'targets_view');
  }
  if(profile.phase==='R13'){
   const found=(await tx.request().input('version',sql.VarChar(50),row.ReplacementVersionId).query("SELECT VersionId FROM dbo.PemsR13ReportPolicies WHERE VersionId=@version")).recordset[0];
   if(!found)throw conflict('Saved reporting settings unavailable.');
  }
  if(['R12','R13'].includes(profile.phase)&&portfolio.some(s=>s.MarketplaceSnapshot!=='amazon.in'))throw forbidden();
  return {user,row,profile,definition:d.value,portfolio,scope,ruleScoped:snapshot.ruleScope===true,employeeGrouped};
 }
 async function latest(tx,taskId){
  return (await tx.request().input('task',sql.VarChar(50),taskId).query(
   "WITH u AS(SELECT *,ROW_NUMBER() OVER(PARTITION BY ActivityKey ORDER BY ActivityRevision DESC) rn FROM dbo.PemsTaskActivityUpdates WHERE TaskInstanceId=@task) "+
   "SELECT Id id,VersionId versionId,ActivityKey activityKey,ActivityRevision revision,TaskRevision taskRevision,WorkStatus status,Note note,ActorId actorId,CreatedAtUtc createdAtUtc FROM u WHERE rn=1")).recordset;
 }
 async function detail({actorId,taskId,mode='employee'}){
  return db.transaction(async tx=>{
   const c=await context(tx,actorId,taskId,mode);
   const {row,profile,definition,user,scope}=c,workflowAvailable=env[profile.flag]==='true';
   const state=await runtime.currentState({transaction:tx,force:true});
   const sellers=(await tx.request().input('id',sql.VarChar(50),taskId).query("SELECT b.SellerId id,s.Name name,b.MarketplaceSnapshot marketplace FROM dbo.PemsTaskBrands b JOIN dbo.Sellers s ON s.Id=b.SellerId WHERE b.TaskInstanceId=@id ORDER BY s.Name,b.SellerId")).recordset;
   // Only assigned identities are shared with the task viewer. The rule's
   // condition values may require separate inventory, ads or accounting grants.
   const showSellerBrands = c.employeeGrouped || sellers.length > 1;
   const ruleItems=c.ruleScoped?(await tx.request().input('id',sql.VarChar(50),taskId).query(`
     SELECT i.CatalogId catalogId,i.Asin asin,i.Sku sku
       ${showSellerBrands ? ',i.SellerId sellerId,b.SellerName sellerName,pin.Brand brand' : ''}
     FROM dbo.RulesV2TaskIncidents link JOIN dbo.RulesV2RunItems i
       ON i.RunId=link.OpenedByRunId AND i.CatalogId=link.CatalogId AND i.SellerId=link.SellerId
     ${showSellerBrands ? `JOIN dbo.PemsTaskBrands b ON b.TaskInstanceId=link.TaskId AND b.SellerId=i.SellerId
       JOIN dbo.PemsTaskCatalogItems pin ON pin.TaskInstanceId=link.TaskId AND pin.SellerId=i.SellerId AND pin.CatalogId=i.CatalogId` : ''}
     WHERE link.TaskId=@id ORDER BY ${showSellerBrands ? 'b.SellerName,i.SellerId,pin.Brand,' : ''}i.Ordinal;`)).recordset:null;
   const guided=guidedPolicy.guided(definition)?await guidedStorage.read(tx,sql,row,definition):null;
   const activities=guided?definition.activities.map((a,i)=>({...a,...guided.progress.activities[i]})):project(row,definition,await latest(tx,taskId));
   return {task:{id:row.Id,title:row.Title,status:row.Status,priority:row.Priority,dueAtUtc:row.DueDate,assignedTo:row.AssignedTo,assignedToName:[row.AssignedFirstName,row.AssignedLastName].filter(Boolean).join(' ')||null,reviewerId:row.ReviewerId,reviewerName:[row.ReviewerFirstName,row.ReviewerLastName].filter(Boolean).join(' ')||null,revision:row.ReplacementRevision,profileKey:row.ProfileKey},mode,
    template:{id:row.TemplateId,versionId:row.ReplacementVersionId,version:row.VersionNumber,name:definition.name,description:definition.description,sourceTaskId:profile.sourceTaskId,completion:definition.policy.completion?.criteria||null},
    ...(ruleItems?{ruleItems}:{}),sellers,scope,activities,workflowAvailable,dailyInventoryAvailable:inventoryContext.available(c),sla:attentionPolicy.snapshot(row,definition),
    ...(guided?{activityExecution:guidedPolicy.MODE,activityProgress:{ready:guided.progress.ready,missing:guided.progress.missing,done:guided.progress.done}}:{}),
    canUpdate:workflowAvailable&&state.mode!=='RETIRED'&&mode==='employee'&&row.Status==='IN_PROGRESS'&&grant(user,'tasks_execute'),
    link:policy.route(profile,mode,row.Id),progressMeaning:'EMPLOYEE_REPORTED_ONLY'};
  });
 }
 async function saveActivity({actorId,taskId,requestId,expectedRevision,...raw}){
  const cmd=contracts.command({requestId,expectedRevision});
  return db.transaction(async tx=>{
   const {row,user,definition,profile}=await context(tx,actorId,taskId,'employee',true);
   await runtime.assertAllowed('write',{transaction:tx,force:true});
   const input=activityUpdate(raw,definition);
   const receipt=await db.receipt(tx,'ACTIVITY_UPDATE',taskId,user.Id,cmd,input);
   if(receipt.replay)return receipt.replay;
   if(env[profile.flag]!=='true')throw conflict('This task workflow is disabled.');
   if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==input.taskRevision)throw conflict('Task changed. Refresh before updating an activity.');
   const guided=guidedPolicy.guided(definition)?await guidedStorage.read(tx,sql,row,definition):null;
   const prior=(guided?guided.updates:await latest(tx,taskId)).find(x=>x.activityKey===input.activityKey);
   if(guided&&input.status==='DONE'&&guided.progress.activities.find(a=>a.key===input.activityKey).waitingFor.length)throw conflict('Complete the prerequisite activities first.');
   if((prior?.revision||0)!==expectedRevision||expectedRevision>=100000)throw conflict('Activity changed. Refresh before saving.');
   if(prior&&prior.status===input.status&&prior.note===input.note&&prior.taskRevision===input.taskRevision&&(!guided||prior.result===input.result))throw conflict('No activity changes to save.');
   const result={id:generateId(),versionId:row.ReplacementVersionId,activityKey:input.activityKey,revision:expectedRevision+1,taskRevision:input.taskRevision,status:input.status,note:input.note,actorId:user.Id,...(guided?{result:input.result}:{})};
   await grantWrite(tx,sql,taskId);
   const insert=tx.request().input('id',sql.VarChar(50),result.id).input('task',sql.VarChar(50),taskId)
    .input('version',sql.VarChar(50),result.versionId).input('key',sql.NVarChar(64),result.activityKey).input('rev',sql.Int,result.revision)
    .input('taskRev',sql.Int,result.taskRevision).input('status',sql.VarChar(16),result.status).input('note',sql.NVarChar(2000),result.note).input('actor',sql.VarChar(50),result.actorId)
   ;
   if(guided)insert.input('result',sql.NVarChar(4000),input.result===null?null:JSON.stringify({value:input.result}));
   const inserted=await insert.query("DECLARE @out TABLE(createdAtUtc datetime2(3));INSERT dbo.PemsTaskActivityUpdates(Id,TaskInstanceId,VersionId,ActivityKey,ActivityRevision,TaskRevision,WorkStatus,Note,ActorId"+(guided?',ResultJson':'')+") OUTPUT inserted.CreatedAtUtc INTO @out VALUES(@id,@task,@version,@key,@rev,@taskRev,@status,@note,@actor"+(guided?',@result':'')+");SELECT createdAtUtc FROM @out;");
   result.createdAtUtc=new Date(inserted.recordset[0].createdAtUtc).toISOString();
   await revokeWrite(tx,sql,taskId);
   await db.audit(tx,{kind:'ACTIVITY_UPDATE',resourceId:taskId,taskId,actorId:user.Id,action:'ACTIVITY_UPDATE_SAVED',details:{activityKey:result.activityKey,activityRevision:result.revision,taskRevision:result.taskRevision,status:result.status,updateId:result.id}});
   return db.putReceipt(tx,'ACTIVITY_UPDATE',taskId,user.Id,cmd,receipt.payloadHash,result);
  });
 }
 async function dailyInventory({actorId,taskId,query}){
  const filters=inventoryContext.parseQuery(query);
  return db.transaction(async tx=>{
   const c=await context(tx,actorId,taskId,filters.mode);
   return inventoryContext.read(tx,sql,c,filters);
  });
 }
 const evidence=makeEvidence({sql,db,context,runtime,generateId,env,scanEvidence,scannerConfigured});
 const assignments=makeAssignmentManagement({sql,db,access,context,runtime,env});
 return {detail,saveActivity,dailyInventory,...evidence,...assignments};
}
let live;
function service(){if(!live){const db=require('../../database/db');live=makeTaskDetails({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});}return live;}
module.exports={STATES,activityUpdate,project,makeTaskDetails,detail:args=>service().detail(args),saveActivity:args=>service().saveActivity(args),listEvidence:args=>service().listEvidence(args),uploadEvidence:args=>service().uploadEvidence(args),withdrawEvidence:args=>service().withdrawEvidence(args),downloadEvidence:args=>service().downloadEvidence(args),...Object.fromEntries(['teams','options','history','change','availability','setAvailability','dailyInventory'].map(k=>[k,args=>service()[k](args)]))};
