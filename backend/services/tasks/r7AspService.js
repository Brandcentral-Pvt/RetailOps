'use strict';
// R7 DLY-003: canonical INR price dispute workflow. No invented prices,
// external Accounting Central connector, seller message or marketplace write.
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const asp=require('./r7AspPolicy');
const {makeAccess,assertCapability,assertTask,grant}=require('./currentAccess');
const {makePersistence,error,invalid,missing,forbidden,conflict,pagination}=require('./corePersistence');
const {makeControl}=require('../taskRuntimeControl');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const outbox=require('../pems/replacementOutbox');
const {TABLES,IMMUTABLE}=require('../../migrations/129_tasks_r7_asp_reconciliation');
const uid=()=>randomUUID().replace(/-/g,'').slice(0,24);
const enabled=()=>process.env.TASKS_R7_ASP_ENABLED==='true';
const sellerIds=input=>{
 if(!Array.isArray(input)||!input.length||input.length>20||
    new Set(input).size!==input.length)throw invalid('Choose 1 to 20 distinct sellers.');
 return input.map(contracts.id).sort();
};
const note=(x,what,min=5,max=1200)=>{
 if(typeof x!=='string'||x.trim().length<min||x.length>max||/[\u0000-\u001f]/.test(x))
   throw invalid('Invalid '+what+'.');
 return x.trim();
};
function makeAspR7({sql,getPool,resolveAccessProfile,security,explicitSeller,
  generateId=uid,control,clock=()=>new Date()}={}){
 const db=makePersistence({sql,getPool,generateId});
 const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
 const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
 const deps={security,explicitSeller};
 const now=()=>clock().toISOString();
 const gate=()=>{if(!enabled())throw error('TASKS_R7_DISABLED','R7 approved-price workflow is disabled.',409);};
 async function schema(tx){
   await db.schemaReady(tx);
   const guards=[...TABLES.map(table=>({table,trigger:'TR_TasksControl_'+table})),
     ...IMMUTABLE.map(table=>({table,trigger:'TR_R7Immutable_'+table})),
     ...[
       ['PemsR7ApprovedBaselines','TR_R7BaselineIntegrity'],
       ['PemsR7AspItems','TR_R7ItemIntegrity'],
       ['PemsR7Observations','TR_R7ObservationGuard'],
       ['PemsR7Submissions','TR_R7SubmissionGuard'],
       ['PemsR7ReviewRows','TR_R7ReviewGuard'],
       ['PemsR7VendorHandoffs','TR_R7VendorGuard'],
       ['PemsR7Rechecks','TR_R7RecheckGuard'],
       ['PemsTaskInstances','TR_TaskCanonicalInstance_NoAdmission'],
       ['PemsTaskTemplateVersions','TR_TaskCanonicalVersion']
     ].map(([table,trigger])=>({table,trigger}))];
   try{
     const ready=(await tx.request()
       .input('migration',sql.NVarChar(200),'129_tasks_r7_asp_reconciliation.js')
       .input('tables',sql.NVarChar(sql.MAX),JSON.stringify(TABLES))
       .input('guards',sql.NVarChar(sql.MAX),JSON.stringify(guards)).query(
       "IF OBJECT_ID('dbo.SchemaMigrations','U') IS NULL SELECT 0 ready; "+
       "ELSE SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration)"+
       " OR EXISTS(SELECT 1 FROM OPENJSON(@tables) j WHERE OBJECT_ID('dbo.'+j.value,'U') IS NULL)"+
       " OR EXISTS(SELECT 1 FROM OPENJSON(@guards) WITH([table] sysname,[trigger] sysname) g"+
       " LEFT JOIN sys.triggers t ON t.name=g.[trigger] AND t.parent_id=OBJECT_ID('dbo.'+g.[table],'U')"+
       " WHERE t.object_id IS NULL OR t.is_disabled=1) THEN 0 ELSE 1 END ready"
     )).recordset[0]?.ready;
     if(ready!==1)throw new Error('Missing R7 database guards.');
   }catch(cause){
     throw Object.assign(error('TASKS_R7_SCHEMA_UNAVAILABLE','R7 pricing schema unavailable.',503),{cause});
   }
 }
 const transaction=(mode,fn)=>{
   gate();
   return db.transaction(async tx=>{
     await schema(tx);
     if(mode)await runtime.assertAllowed(mode,{transaction:tx,force:true});
     return fn(tx);
   });
 };
 async function current(tx,id){
   const user=await access.actor(tx,id);
   assertCapability(user,'tasks_view');
   return user;
 }
 async function version(tx,id,lock=false){
   const v=(await tx.request().input('id',sql.VarChar(50),contracts.id(id)).query(
     "SELECT v.*,t.IsActive,t.AutoAssign,t.RetiredAt FROM dbo.PemsTaskTemplateVersions v "+
     (lock?'WITH(UPDLOCK,HOLDLOCK) ':'')+
     "JOIN dbo.PemsTaskTemplates t ON t.Id=v.TemplateId "+
     "JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=t.Id "+
     "WHERE v.Id=@id AND p.ProfileKey='ASP_RECONCILIATION'"
   )).recordset[0];
   if(!v)throw missing('R7 ASP template version not found.');
   const definition=contracts.definition(JSON.parse(v.DefinitionJson)).value;
   if(contracts.hash(definition)!==v.DefinitionHash)throw conflict('Approved ASP definition hash changed.');
   return {v,definition};
 }
 async function pinnedPolicy(tx,versionId){
   const row=(await tx.request().input('id',sql.VarChar(50),versionId).query(
     "SELECT ConfigJson,ConfigHash FROM dbo.PemsR7AspPolicies WHERE VersionId=@id"
   )).recordset[0];
   if(!row)throw missing('Reviewed R7 pricing policy not published.');
   const config=asp.policy(JSON.parse(row.ConfigJson));
   if(asp.hex(config)!==row.ConfigHash)throw conflict('Approved ASP policy hash changed.');
   return {config,policyHash:row.ConfigHash};
 }
 async function task(tx,id){
   const t=(await tx.request().input('id',sql.VarChar(50),contracts.id(id)).query(
     "SELECT i.Id,i.TemplateId,i.Title,i.Status,i.ReviewStatus,i.ReplacementRevision,"+
     "i.ReplacementVersionId,i.AssignedTo,i.ReviewerId,i.DueDate,i.Priority "+
     "FROM dbo.PemsTaskInstances i WITH(UPDLOCK,HOLDLOCK) "+
     "JOIN dbo.PemsR7AspPolicies p ON p.VersionId=i.ReplacementVersionId WHERE i.Id=@id"
   )).recordset[0];
   if(!t)throw missing('Exact R7 pricing task unavailable.');
   return t;
 }
 async function authorized(tx,actorId,taskId,mode='view'){
   const user=await current(tx,actorId),row=await task(tx,taskId);
   const sellers=await access.taskPortfolio(tx,row.Id);
   if(mode==='review'&&(user.Id!==row.ReviewerId||user.Id===row.AssignedTo))throw forbidden();
   assertTask(user,row,sellers,mode,deps);
   if(mode!=='view')access.assertPortfolio(user,sellers,{active:true});
   return {user,row,sellers,...await pinnedPolicy(tx,row.ReplacementVersionId)};
 }
 async function advance(tx,row,actorId,to,action,details={}){
   const next=row.ReplacementRevision+1;
   const n=(await tx.request().input('id',sql.VarChar(50),row.Id)
     .input('revision',sql.Int,row.ReplacementRevision).input('status',sql.VarChar(30),to).query(
     "UPDATE dbo.PemsTaskInstances SET Status=@status,ReplacementRevision=ReplacementRevision+1,"+
     "UpdatedAt=dbo.GetEnvDate(),"+
     "AssignedAt=CASE WHEN Status='DRAFT' AND @status='ASSIGNED' THEN dbo.GetEnvDate() ELSE AssignedAt END,"+
     "AcceptedAt=CASE WHEN Status='ASSIGNED' AND @status='ACCEPTED' THEN dbo.GetEnvDate() ELSE AcceptedAt END,"+
     "StartedAt=CASE WHEN Status IN('ACCEPTED','REWORK') AND @status='IN_PROGRESS' THEN dbo.GetEnvDate() ELSE StartedAt END,"+
     "SubmittedAt=CASE WHEN @status='SUBMITTED' THEN dbo.GetEnvDate() ELSE SubmittedAt END,"+
     "ReviewedAt=CASE WHEN @status IN('APPROVED','REWORK') THEN dbo.GetEnvDate() ELSE ReviewedAt END,"+
     "ReviewStatus=CASE WHEN @status='SUBMITTED' THEN 'PENDING_REVIEW' "+
     "WHEN @status='APPROVED' THEN 'APPROVED' "+
     "WHEN @status='REWORK' THEN 'NEEDS_REWORK' ELSE ReviewStatus END "+
     "WHERE Id=@id AND ReplacementRevision=@revision;SELECT @@ROWCOUNT n"
   )).recordset[0]?.n;
   if(n!==1)throw conflict('R7 task revision changed. Reload before retrying.');
   await db.audit(tx,{kind:'TASK',resourceId:row.Id,taskId:row.Id,actorId,
     action:'R7_'+action,details:{from:row.Status,to,revision:next,...details}});
   await outbox.append(tx,sql,row,next,'TASK_UPDATED');
   return next;
 }
 async function status({actorId}){
   return db.transaction(async tx=>{
     await current(tx,actorId);
     if(!enabled())return {enabled:false,profileKey:'ASP_RECONCILIATION'};
     await schema(tx);
     const m=await runtime.currentState({transaction:tx,force:true});
     return {enabled:true,profileKey:'ASP_RECONCILIATION',runtimeMode:m.mode,
       admissionReady:m.mode==='OPEN',accountingProviderCertified:false,
       livePriceRecheckCertified:false,marketplaceWriteEnabled:false};
   });
 }
 async function publish({actorId,versionId,requestId,expectedRevision,pricing}){
   const cmd=contracts.command({requestId,expectedRevision});
   const config=asp.policy(pricing);
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,definition:d}=await version(tx,versionId,true);
     const receipt=await db.receipt(tx,'R7_PUBLISH',v.Id,manager.Id,cmd,{config});
     if(receipt.replay)return receipt.replay;
     if(v.Status!=='DRAFT'||v.Revision!==expectedRevision||v.IsActive||v.AutoAssign||v.RetiredAt)
       throw conflict('Only the current inactive ASP draft may publish.');
     const ready=contracts.readiness(d);
     if(!ready.policyComplete)throw invalid('Complete ASP policy: '+ready.missingPolicy.join(', '));
     if(d.profileKey!=='ASP_RECONCILIATION'||d.policy.schedule?.frequency!=='MANUAL'||
       d.policy.review?.mode!=='HUMAN'||!d.policy.review?.reviewerId||
       d.policy.completion?.mode!=='MONITORING_DISPOSITION'||
       d.policy.assignment?.strategy!=='EXPLICIT')
       throw invalid('R7 requires explicit manual assignment, independent review and monitoring disposition.');
     if(JSON.stringify([config.baselineSource,...config.observationSources].sort())!==
       JSON.stringify([...(d.policy.sources?.allowedSourceKeys||[])].sort()))
       throw invalid('Template approved source keys differ from the pinned ASP policy.');
     const reviewer=await current(tx,d.policy.review.reviewerId);
     assertCapability(reviewer,'tasks_approve');
     if(d.policy.assignment.assigneeIds?.includes(reviewer.Id))
       throw invalid('Line manager reviewer must be independent from employees.');
     for(const userId of d.policy.assignment.assigneeIds||[]){
       const u=await current(tx,userId);assertCapability(u,'tasks_execute');
     }
     await tx.request().input('version',sql.VarChar(50),v.Id)
       .input('json',sql.NVarChar(sql.MAX),JSON.stringify(config))
       .input('hash',sql.Char(64),asp.hex(config))
       .input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsR7AspPolicies(VersionId,ConfigJson,ConfigHash,PublishedBy) "+
       "VALUES(@version,@json,@hash,@actor)"
     );
     const n=(await tx.request().input('id',sql.VarChar(50),v.Id)
       .input('rev',sql.Int,v.Revision).input('actor',sql.VarChar(50),manager.Id).query(
       "UPDATE dbo.PemsTaskTemplateVersions SET Status='PUBLISHED',Revision=Revision+1,"+
       "PublishedBy=@actor,PublishedAtUtc=SYSUTCDATETIME() "+
       "WHERE Id=@id AND Revision=@rev AND Status='DRAFT';SELECT @@ROWCOUNT n"
     )).recordset[0]?.n;
     if(n!==1)throw conflict('ASP publication changed before commit.');
     await db.audit(tx,{kind:'VERSION',resourceId:v.Id,actorId:manager.Id,
       action:'R7_ASP_POLICY_PUBLISHED',details:{policyHash:asp.hex(config),
         tolerancePaise:500,liveAccountingSource:false}});
     return db.putReceipt(tx,'R7_PUBLISH',v.Id,manager.Id,cmd,receipt.payloadHash,{
       versionId:v.Id,templateId:v.TemplateId,status:'PUBLISHED',revision:v.Revision+1,
       accountingSourceCertified:false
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
 // R7_MORE_METHODS
 return {status,publish,publishedPolicy};
}
let live;
function service(){
 if(!live){
   const db=require('../../database/db');
   live=makeAspR7({...db,
     resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,
     security:require('../sellerSecurity'),
     explicitSeller:require('../adsCanonicalScope').explicitSeller});
 }
 return live;
}
const METHODS=['status','publish','publishedPolicy'];
module.exports={enabled,makeAspR7,...Object.fromEntries(METHODS.map(m=>[m,args=>service()[m](args)]))};
