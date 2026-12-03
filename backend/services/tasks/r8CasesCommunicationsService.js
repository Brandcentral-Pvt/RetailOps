'use strict';
// R8 DLY-007 and DLY-008: a single shared seller-scoped case and
// conversation ledger, with canonical task review and no automatic delivery,
// provider mutation or incident closure.
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const policy=require('./r8CaseCommunicationPolicy');
const {makeAccess,assertCapability,assertTask,grant}=require('./currentAccess');
const {makePersistence,error,invalid,missing,forbidden,conflict,pagination}=require('./corePersistence');
const {makeControl}=require('../taskRuntimeControl');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const outbox=require('../pems/replacementOutbox');
const {TABLES,IMMUTABLE}=require('../../migrations/130_tasks_r8_cases_communications');
const uid=()=>randomUUID().replace(/-/g,'').slice(0,24);
const enabled=()=>process.env.TASKS_R8_CASES_COMMUNICATIONS_ENABLED==='true';
const sellerIds=x=>{
 if(!Array.isArray(x)||!x.length||x.length>20||new Set(x).size!==x.length)
   throw invalid('Select 1 to 20 unique assigned sellers.');
 return x.map(contracts.id).sort();
};
const activeNext=(time,now)=>Date.parse(time)>Date.parse(now);
function makeR8({sql,getPool,resolveAccessProfile,security,explicitSeller,
  generateId=uid,control,clock=()=>new Date()}={}){
 const db=makePersistence({sql,getPool,generateId});
 const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
 const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
 const deps={security,explicitSeller},now=()=>clock().toISOString();
 const gate=()=>{if(!enabled())throw error('TASKS_R8_DISABLED',
   'Shared support case and communication workspaces are disabled.',409);};
 async function schema(tx){
   await db.schemaReady(tx);
   const guards=[...TABLES.map(table=>({table,trigger:'TR_TasksControl_'+table})),
     ...IMMUTABLE.map(table=>({table,trigger:'TR_R8Immutable_'+table})),
     ...[
       ['PemsR8TaskBindings','TR_R8TaskBindingIntegrity'],
       ['PemsR8CaseEvents','TR_R8CaseEventIntegrity'],
       ['PemsR8ConversationEvents','TR_R8ConversationEventIntegrity'],
       ['PemsR8IssueLinks','TR_R8IssueLinkIntegrity'],
       ['PemsR8Submissions','TR_R8SubmissionIntegrity'],
       ['PemsR8Reviews','TR_R8ReviewIntegrity'],
       ['PemsTaskTemplateVersions','TR_TaskCanonicalVersion'],
       ['PemsTaskInstances','TR_TaskCanonicalInstance_NoAdmission']
     ].map(([table,trigger])=>({table,trigger}))];
   try{
     const result=(await tx.request()
       .input('migration',sql.NVarChar(200),'130_tasks_r8_cases_communications.js')
       .input('tables',sql.NVarChar(sql.MAX),JSON.stringify(TABLES))
       .input('guards',sql.NVarChar(sql.MAX),JSON.stringify(guards)).query(
       "IF OBJECT_ID('dbo.SchemaMigrations','U') IS NULL SELECT 0 ready; "+
       "ELSE SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration) "+
       "OR EXISTS(SELECT 1 FROM OPENJSON(@tables) t WHERE OBJECT_ID('dbo.'+t.value,'U') IS NULL) "+
       "OR EXISTS(SELECT 1 FROM OPENJSON(@guards) WITH([table] sysname,[trigger] sysname) g "+
       "LEFT JOIN sys.triggers tr ON tr.name=g.[trigger] "+
       "AND tr.parent_id=OBJECT_ID('dbo.'+g.[table],'U') "+
       "WHERE tr.object_id IS NULL OR tr.is_disabled=1) THEN 0 ELSE 1 END ready"
     )).recordset?.[0]?.ready;
     if(result!==1)throw new Error('Missing R8 migration or task integrity guard.');
   }catch(cause){throw Object.assign(error('TASKS_R8_SCHEMA_UNAVAILABLE',
     'Support case and seller communication database unavailable.',503),{cause});}
 }
 async function transaction(mode,fn){
   gate();
   return db.transaction(async tx=>{
     await schema(tx);
     if(mode)await runtime.assertAllowed(mode,{transaction:tx,force:true});
     return fn(tx);
   });
 }
 async function current(tx,actorId){
   const user=await access.actor(tx,actorId);
   assertCapability(user,'tasks_view');
   return user;
 }
 async function version(tx,id,lock=false){
   const v=(await tx.request().input('id',sql.VarChar(50),contracts.id(id)).query(
     "SELECT v.*,t.IsActive,t.AutoAssign,t.RetiredAt "+
     "FROM dbo.PemsTaskTemplateVersions v "+
     (lock?'WITH(UPDLOCK,HOLDLOCK) ':'')+
     "JOIN dbo.PemsTaskTemplates t ON t.Id=v.TemplateId "+
     "JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=t.Id "+
     "WHERE v.Id=@id AND p.ProfileKey IN('SUPPORT_CASES','SELLER_COMMUNICATION')"
   )).recordset[0];
   if(!v)throw missing('R8 canonical case or communication version not found.');
   const d=contracts.definition(JSON.parse(v.DefinitionJson)).value;
   if(contracts.hash(d)!==v.DefinitionHash)throw conflict('Pinned R8 definition hash mismatch.');
   return {v,d};
 }
 async function pinnedPolicy(tx,versionId){
   const row=(await tx.request().input('id',sql.VarChar(50),versionId).query(
     "SELECT ConfigJson,ConfigHash,ProfileKey FROM dbo.PemsR8Policies WHERE VersionId=@id"
   )).recordset[0];
   if(!row)throw missing('R8 reviewed channel or case policy is not published.');
   const config=policy.config(JSON.parse(row.ConfigJson),row.ProfileKey);
   if(policy.hash(config)!==row.ConfigHash)
     throw conflict('R8 immutable channel or case policy hash mismatch.');
   return {config,configHash:row.ConfigHash,profileKey:row.ProfileKey};
 }
 async function task(tx,taskId){
   const row=(await tx.request().input('id',sql.VarChar(50),contracts.id(taskId)).query(
     "SELECT t.Id,t.TemplateId,t.Title,t.Status,t.ReviewStatus,t.ReplacementRevision,"+
     "t.ReplacementVersionId,t.AssignedTo,t.ReviewerId,t.Priority,t.DueDate "+
     "FROM dbo.PemsTaskInstances t WITH(UPDLOCK,HOLDLOCK) "+
     "JOIN dbo.PemsR8Policies p ON p.VersionId=t.ReplacementVersionId "+
     "WHERE t.Id=@id"
   )).recordset[0];
   if(!row)throw missing('R8 task not found.');
   return row;
 }
 async function authorized(tx,actorId,taskId,mode='view'){
   const user=await current(tx,actorId),row=await task(tx,taskId);
   const sellers=await access.taskPortfolio(tx,row.Id);
   if(mode==='review'&&(user.Id!==row.ReviewerId||user.Id===row.AssignedTo))throw forbidden();
   assertTask(user,row,sellers,mode,deps);
   if(mode!=='view')access.assertPortfolio(user,sellers,{active:true});
   return {user,row,sellers,...await pinnedPolicy(tx,row.ReplacementVersionId)};
 }
 function assertBoundSeller(state,sellerId,marketplace){
   if(!state.sellers.some(s=>s.Id===sellerId&&
     security.market(s.Marketplace)===security.market(marketplace)&&s.IsActive))
     throw forbidden();
 }
 async function advance(tx,row,actorId,to,action,details={}){
   const revision=row.ReplacementRevision+1;
   const n=(await tx.request().input('id',sql.VarChar(50),row.Id)
     .input('before',sql.Int,row.ReplacementRevision)
     .input('to',sql.VarChar(30),to).query(
     "UPDATE dbo.PemsTaskInstances SET Status=@to,ReplacementRevision=ReplacementRevision+1,"+
     "UpdatedAt=dbo.GetEnvDate(),"+
     "AssignedAt=CASE WHEN Status='DRAFT' AND @to='ASSIGNED' THEN dbo.GetEnvDate() ELSE AssignedAt END,"+
     "AcceptedAt=CASE WHEN Status='ASSIGNED' AND @to='ACCEPTED' THEN dbo.GetEnvDate() ELSE AcceptedAt END,"+
     "StartedAt=CASE WHEN Status IN('ACCEPTED','REWORK') AND @to='IN_PROGRESS' THEN dbo.GetEnvDate() ELSE StartedAt END,"+
     "SubmittedAt=CASE WHEN @to='SUBMITTED' THEN dbo.GetEnvDate() ELSE SubmittedAt END,"+
     "ReviewedAt=CASE WHEN @to IN('APPROVED','REWORK') THEN dbo.GetEnvDate() ELSE ReviewedAt END,"+
     "ReviewStatus=CASE WHEN @to='SUBMITTED' THEN 'PENDING_REVIEW' "+
     "WHEN @to='APPROVED' THEN 'APPROVED' WHEN @to='REWORK' THEN 'NEEDS_REWORK' "+
     "ELSE ReviewStatus END "+
     "WHERE Id=@id AND ReplacementRevision=@before;SELECT @@ROWCOUNT n"
   )).recordset[0]?.n;
   if(n!==1)throw conflict('R8 task revision changed. Reload before retrying.');
   await db.audit(tx,{kind:'TASK',resourceId:row.Id,taskId:row.Id,actorId,
     action:'R8_'+action,details:{previous:row.Status,current:to,revision,...details}});
   await outbox.append(tx,sql,row,revision,'TASK_UPDATED');
   return revision;
 }
 async function status({actorId}){
   return db.transaction(async tx=>{
     await current(tx,actorId);
     if(!enabled())return {enabled:false,profiles:policy.PROFILE_KEYS};
     await schema(tx);
     const state=await runtime.currentState({transaction:tx,force:true});
     return {enabled:true,profiles:policy.PROFILE_KEYS,
       runtimeMode:state.mode,admissionReady:state.mode==='OPEN',
       externalCaseCreationAvailable:false,integratedMessageDeliveryAvailable:false,
       businessResolutionCertified:false};
   });
 }
 async function publish({actorId,versionId,requestId,expectedRevision,configuration}){
   const cmd=contracts.command({requestId,expectedRevision});
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,d}=await version(tx,versionId,true);
     const config=policy.config(configuration,d.profileKey);
     const receipt=await db.receipt(tx,'R8_PUBLISH',v.Id,manager.Id,cmd,{config});
     if(receipt.replay)return receipt.replay;
     if(v.Status!=='DRAFT'||v.Revision!==expectedRevision||
       v.IsActive||v.AutoAssign||v.RetiredAt)
       throw conflict('R8 publication requires an inactive current reviewed draft.');
     const ready=contracts.readiness(d);
     if(!ready.policyComplete)throw invalid('Complete R8 template policy: '+ready.missingPolicy.join(', '));
     if(!policy.PROFILE_KEYS.includes(d.profileKey)||d.policy.schedule?.frequency!=='MANUAL'||
       d.policy.review?.mode!=='HUMAN'||d.policy.assignment?.strategy!=='EXPLICIT'||
       d.policy.completion?.mode!=='MONITORING_DISPOSITION'||!d.policy.review?.reviewerId)
       throw invalid('Support and seller communication need explicit manual assignment and human review.');
     if(JSON.stringify([...(d.policy.sources?.allowedSourceKeys||[])].sort())!==
       JSON.stringify(config.approvedSourceKeys))
       throw invalid('Reviewed source list differs from the published R8 template.');
     if(d.policy.escalation?.fallbackQueue!==config.fallbackQueue)
       throw invalid('Channel escalation queue must match the reviewed template.');
     const reviewer=await current(tx,d.policy.review.reviewerId);
     assertCapability(reviewer,'tasks_approve');
     if(d.policy.assignment.assigneeIds?.includes(reviewer.Id))
       throw invalid('Independent case reviewer cannot be assigned to the same task.');
     for(const id of d.policy.assignment.assigneeIds||[]){
       const worker=await current(tx,id);assertCapability(worker,'tasks_execute');
     }
     await tx.request().input('version',sql.VarChar(50),v.Id)
       .input('profile',sql.VarChar(50),d.profileKey)
       .input('json',sql.NVarChar(sql.MAX),JSON.stringify(config))
       .input('hash',sql.Char(64),policy.hash(config))
       .input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsR8Policies(VersionId,ProfileKey,ConfigJson,ConfigHash,PublishedBy) "+
       "VALUES(@version,@profile,@json,@hash,@actor)"
     );
     const n=(await tx.request().input('id',sql.VarChar(50),v.Id)
       .input('rev',sql.Int,v.Revision).input('actor',sql.VarChar(50),manager.Id).query(
       "UPDATE dbo.PemsTaskTemplateVersions SET Status='PUBLISHED',Revision=Revision+1,"+
       "PublishedBy=@actor,PublishedAtUtc=SYSUTCDATETIME() "+
       "WHERE Id=@id AND Revision=@rev AND Status='DRAFT';SELECT @@ROWCOUNT n"
     )).recordset[0]?.n;
     if(n!==1)throw conflict('R8 publication revision changed.');
     await db.audit(tx,{kind:'VERSION',resourceId:v.Id,actorId:manager.Id,
       action:'R8_PROFILE_PUBLISHED',details:{profile:d.profileKey,
         sourceHash:policy.hash(config),deliveryAdapter:false}});
     return db.putReceipt(tx,'R8_PUBLISH',v.Id,manager.Id,cmd,receipt.payloadHash,{
       versionId:v.Id,templateId:v.TemplateId,profileKey:d.profileKey,
       status:'PUBLISHED',revision:v.Revision+1,integratedDelivery:false
     });
   });
 }
 async function publishedPolicy({actorId,versionId}){
   return transaction(null,async tx=>{
     await access.administrator(tx,actorId);
     const {v}=await version(tx,versionId);
     return {versionId:v.Id,status:v.Status,...await pinnedPolicy(tx,v.Id)};
   });
 }
 // R8_METHODS
 return {status,publish,publishedPolicy};
}
let live;
function service(){
 if(!live){
   const db=require('../../database/db');
   live=makeR8({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,
     security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});
 }
 return live;
}
const METHODS=['status','publish','publishedPolicy'];
module.exports={enabled,makeR8,...Object.fromEntries(METHODS.map(name=>[name,args=>service()[name](args)]))};
