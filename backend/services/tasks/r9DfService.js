'use strict';
// DLY-005: real DF source receipts, attributed physical stages and per-order
// progress. No customer label bytes, third-party ZPL upload, portal dispatch,
// pickup booking, carrier API, invoice generator or inferred delivery.
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const df=require('./r9DfPolicy');
const {makeAccess,assertCapability,assertTask,grant}=require('./currentAccess');
const {makePersistence,error,invalid,missing,forbidden,conflict,pagination}=require('./corePersistence');
const {makeControl}=require('../taskRuntimeControl');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const outbox=require('../pems/replacementOutbox');
const {TABLES,IMMUTABLE,GUARDS}=require('../../migrations/131_tasks_r9_df_order_operations');
const uuid=()=>randomUUID().replace(/-/g,'').slice(0,24);
const enabled=()=>process.env.TASKS_R9_DF_ENABLED==='true';
const sellers=x=>{
 if(!Array.isArray(x)||!x.length||x.length>20||new Set(x).size!==x.length)
   throw invalid('Assign 1 to 20 different current sellers.');
 return x.map(contracts.id).sort();
};
function makeDfR9({sql,getPool,resolveAccessProfile,security,explicitSeller,
  generateId=uuid,control,clock=()=>new Date()}={}){
 const db=makePersistence({sql,getPool,generateId});
 const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
 const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
 const deps={security,explicitSeller};
 const now=()=>clock().toISOString();
 const required=()=>{if(!enabled())throw error('TASKS_R9_DISABLED',
   'Direct Fulfilment order workflow is not activated.',409);};
 async function schema(tx){
   await db.schemaReady(tx);
   const guards=[
     ...TABLES.map(table=>({table,trigger:'TR_TasksControl_'+table})),
     ...IMMUTABLE.map(table=>({table,trigger:'TR_R9Immutable_'+table})),
     ...GUARDS.map(([table,trigger])=>({table,trigger})),
     {table:'PemsTaskTemplateVersions',trigger:'TR_TaskCanonicalVersion'},
     {table:'PemsTaskInstances',trigger:'TR_TaskCanonicalInstance_NoAdmission'}
   ];
   try{
     const result=(await tx.request()
       .input('migration',sql.NVarChar(200),'131_tasks_r9_df_order_operations.js')
       .input('tables',sql.NVarChar(sql.MAX),JSON.stringify(TABLES))
       .input('guards',sql.NVarChar(sql.MAX),JSON.stringify(guards)).query(
       "IF OBJECT_ID('dbo.SchemaMigrations','U') IS NULL SELECT 0 ready; "+
       "ELSE SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration) "+
       "OR EXISTS(SELECT 1 FROM OPENJSON(@tables) t WHERE OBJECT_ID('dbo.'+t.value,'U') IS NULL) "+
       "OR EXISTS(SELECT 1 FROM OPENJSON(@guards) WITH([table] sysname,[trigger] sysname) g "+
       "LEFT JOIN sys.triggers tr ON tr.name=g.[trigger] "+
       "AND tr.parent_id=OBJECT_ID('dbo.'+g.[table],'U') "+
       "WHERE tr.object_id IS NULL OR tr.is_disabled=1) THEN 0 ELSE 1 END ready"
     )).recordset[0]?.ready;
     if(result!==1)throw new Error('R9 migration or SQL integrity guard missing.');
   }catch(cause){throw Object.assign(error('TASKS_R9_SCHEMA_UNAVAILABLE',
     'DF order ledger and source policy are not installed.',503),{cause});}
 }
 async function transaction(mode,fn){
   required();
   return db.transaction(async tx=>{
     await schema(tx);
     if(mode)await runtime.assertAllowed(mode,{transaction:tx,force:true});
     return fn(tx);
   });
 }
 async function actor(tx,actorId){
   const u=await access.actor(tx,actorId);
   assertCapability(u,'tasks_view');
   return u;
 }
 async function version(tx,versionId,lock=false){
   const v=(await tx.request().input('version',sql.VarChar(50),contracts.id(versionId)).query(
     "SELECT v.*,t.IsActive,t.AutoAssign,t.RetiredAt "+
     "FROM dbo.PemsTaskTemplateVersions v "+
     (lock?'WITH(UPDLOCK,HOLDLOCK) ':'')+
     "JOIN dbo.PemsTaskTemplates t ON t.Id=v.TemplateId "+
     "JOIN dbo.PemsTaskTemplateProfiles prof ON prof.TemplateId=t.Id "+
     "WHERE v.Id=@version AND prof.ProfileKey='DF_ORDER_OPERATIONS'"
   )).recordset[0];
   if(!v)throw missing('Canonical DLY-005 template version not found.');
   const definition=contracts.definition(JSON.parse(v.DefinitionJson)).value;
   if(contracts.hash(definition)!==v.DefinitionHash)
     throw conflict('Immutable DF version definition changed.');
   return {v,definition};
 }
 async function pinnedPolicy(tx,versionId){
   const found=(await tx.request().input('version',sql.VarChar(50),versionId).query(
     "SELECT ConfigJson,ConfigHash FROM dbo.PemsR9DfPolicies WHERE VersionId=@version"
   )).recordset[0];
   if(!found)throw missing('Reviewed DF processing source policy unavailable.');
   const config=df.config(JSON.parse(found.ConfigJson));
   if(df.hash(config)!==found.ConfigHash)
     throw conflict('DF process policy hash changed.');
   return {config,policyHash:found.ConfigHash};
 }
 async function task(tx,taskId){
   const row=(await tx.request().input('task',sql.VarChar(50),contracts.id(taskId)).query(
     "SELECT t.Id,t.TemplateId,t.Title,t.Status,t.ReviewStatus,t.ReplacementRevision,"+
     "t.ReplacementVersionId,t.AssignedTo,t.ReviewerId,t.Priority,t.DueDate "+
     "FROM dbo.PemsTaskInstances t WITH(UPDLOCK,HOLDLOCK) "+
     "JOIN dbo.PemsR9DfPolicies p ON p.VersionId=t.ReplacementVersionId WHERE t.Id=@task"
   )).recordset[0];
   if(!row)throw missing('Exact assigned DF task not found.');
   return row;
 }
 async function authorized(tx,actorId,taskId,mode='view'){
   const user=await actor(tx,actorId),row=await task(tx,taskId);
   const portfolio=await access.taskPortfolio(tx,row.Id);
   if(mode==='review'&&(user.Id!==row.ReviewerId||user.Id===row.AssignedTo))
     throw forbidden();
   assertTask(user,row,portfolio,mode,deps);
   if(mode!=='view')access.assertPortfolio(user,portfolio,{active:true});
   return {user,row,portfolio,...await pinnedPolicy(tx,row.ReplacementVersionId)};
 }
 function sellerScope(state,sellerId,marketplace){
   if(!state.portfolio.some(s=>s.Id===sellerId&&s.IsActive&&
     security.market(s.Marketplace)===security.market(marketplace)))throw forbidden();
 }
 async function advance(tx,row,actorId,to,action,details={}){
   const revision=row.ReplacementRevision+1;
   const updated=(await tx.request().input('task',sql.VarChar(50),row.Id)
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
     "WHERE Id=@task AND ReplacementRevision=@before;SELECT @@ROWCOUNT n"
   )).recordset[0]?.n;
   if(updated!==1)throw conflict('DF task revision changed. Refresh before retrying.');
   await db.audit(tx,{kind:'TASK',resourceId:row.Id,taskId:row.Id,actorId,
     action:'R9_'+action,details:{from:row.Status,to,revision,...details}});
   await outbox.append(tx,sql,row,revision,'TASK_UPDATED');
   return revision;
 }
 async function status({actorId}){
   return db.transaction(async tx=>{
     await actor(tx,actorId);
     if(!enabled())return {enabled:false,profileKey:'DF_ORDER_OPERATIONS'};
     await schema(tx);
     const state=await runtime.currentState({transaction:tx,force:true});
     return {enabled:true,profileKey:'DF_ORDER_OPERATIONS',
       runtimeMode:state.mode,admissionReady:state.mode==='OPEN',
       orderFeedCertified:false,invoiceGeneratorInstalled:false,
       labelGeneratorInstalled:false,qzTrayConnected:false,
       manifestDispatchIntegrated:false,carrierHandoverVerified:false};
   });
 }
 async function publish({actorId,versionId,requestId,expectedRevision,processing}){
   const command=contracts.command({requestId,expectedRevision});
   const config=df.config(processing);
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,definition}=await version(tx,versionId,true);
     const receipt=await db.receipt(tx,'R9_PUBLISH',v.Id,manager.Id,command,{config});
     if(receipt.replay)return receipt.replay;
     if(v.Status!=='DRAFT'||v.Revision!==expectedRevision||v.IsActive||
        v.AutoAssign||v.RetiredAt)
       throw conflict('DF publication requires current inactive reviewed draft.');
     const ready=contracts.readiness(definition);
     if(!ready.policyComplete)throw invalid(
       'Complete DF template policy: '+ready.missingPolicy.join(', '));
     const p=definition.policy;
     if(definition.profileKey!=='DF_ORDER_OPERATIONS'||p.schedule?.frequency!=='MANUAL'||
        p.assignment?.strategy!=='EXPLICIT'||p.review?.mode!=='HUMAN'||
        !p.review?.reviewerId||p.completion?.mode!=='MONITORING_DISPOSITION')
       throw invalid('DF task must use explicit manual admission and independent human review.');
     const actual=[...new Set([config.primarySource,config.fallbackSource,
       ...config.sourceProvenances])].sort();
     if(JSON.stringify(actual)!==
        JSON.stringify([...(p.sources?.allowedSourceKeys||[])].sort()))
       throw invalid('DF external sources differ from reviewed template definition.');
     if(p.escalation?.fallbackQueue!==config.fallbackQueue)
       throw invalid('DF exception queue must match the reviewed canonical definition.');
     const reviewer=await actor(tx,p.review.reviewerId);
     assertCapability(reviewer,'tasks_approve');
     if(p.assignment.assigneeIds?.includes(reviewer.Id))
       throw invalid('Independent DF reviewer cannot also be the worker.');
     for(const id of p.assignment.assigneeIds||[]){
       const employee=await actor(tx,id);assertCapability(employee,'tasks_execute');
     }
     await tx.request().input('version',sql.VarChar(50),v.Id)
       .input('json',sql.NVarChar(sql.MAX),JSON.stringify(config))
       .input('hash',sql.Char(64),df.hash(config))
       .input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsR9DfPolicies(VersionId,ConfigJson,ConfigHash,PublishedBy) "+
       "VALUES(@version,@json,@hash,@actor)"
     );
     const changed=(await tx.request().input('version',sql.VarChar(50),v.Id)
       .input('revision',sql.Int,v.Revision)
       .input('actor',sql.VarChar(50),manager.Id).query(
       "UPDATE dbo.PemsTaskTemplateVersions SET Status='PUBLISHED',Revision=Revision+1,"+
       "PublishedBy=@actor,PublishedAtUtc=SYSUTCDATETIME() "+
       "WHERE Id=@version AND Revision=@revision AND Status='DRAFT';SELECT @@ROWCOUNT n"
     )).recordset[0]?.n;
     if(changed!==1)throw conflict('DF publication revision conflict.');
     await db.audit(tx,{kind:'VERSION',resourceId:v.Id,actorId:manager.Id,
       action:'R9_DF_POLICY_PUBLISHED',details:{policyHash:df.hash(config),
         maxLabelBatch:config.maxLabelsPerBatch,
         downloadCutoffLocal:config.downloadCutoffLocal,carrierIntegration:false}});
     return db.putReceipt(tx,'R9_PUBLISH',v.Id,manager.Id,command,receipt.payloadHash,{
       versionId:v.Id,templateId:v.TemplateId,status:'PUBLISHED',
       revision:v.Revision+1,policyHash:df.hash(config),
       marketplaceIntegrationEnabled:false});
   });
 }
 async function publishedPolicy({actorId,versionId}){
   return transaction(null,async tx=>{
     await access.administrator(tx,actorId);
     const {v}=await version(tx,versionId);
     return {versionId:v.Id,templateId:v.TemplateId,status:v.Status,
       ...await pinnedPolicy(tx,v.Id)};
   });
 }
 // R9_MORE
 return {status,publish,publishedPolicy};
}
let live;
function service(){
 if(!live){
   const db=require('../../database/db');
   live=makeDfR9({...db,resolveAccessProfile:
     require('../accessProfileService').resolveAccessProfile,
     security:require('../sellerSecurity'),
     explicitSeller:require('../adsCanonicalScope').explicitSeller});
 }
 return live;
}
const METHODS=['status','publish','publishedPolicy'];
module.exports={enabled,makeDfR9,...Object.fromEntries(METHODS.map(k=>[k,args=>service()[k](args)]))};
