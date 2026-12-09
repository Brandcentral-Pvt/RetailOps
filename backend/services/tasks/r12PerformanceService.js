'use strict';
const routingPolicy=require('./r25RoutingPolicy');
const r25Scope=require('./r25Scope');
const {requireSharedMinimum}=require('./evidenceStorage');
const {assertAssignmentRouting}=require('./assignmentRouting');
const {assertAdmissionContext}=require('./r18AdmissionContext');
// DLY-001/DLY-0011 source-backed performance optimization.
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const performance=require('./r12PerformancePolicy');
const sources=require('./r12PerformanceSources');
const {makeAccess,assertCapability,assertTask,grant}=require('./currentAccess');
const {makePersistence,error,invalid,missing,forbidden,conflict,pagination}=require('./corePersistence');
const {makeControl}=require('../taskRuntimeControl');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const outbox=require('../pems/replacementOutbox');
const {TABLES,IMMUTABLE,GUARDS}=require('../../migrations/134_tasks_r12_performance_monitoring');
const uuid=()=>randomUUID().replace(/-/g,'').slice(0,24);
const enabled=()=>process.env.TASKS_R12_PERFORMANCE_ENABLED==='true';
const sellers=x=>{
 if(!Array.isArray(x)||!x.length||x.length>20||new Set(x).size!==x.length)
   throw invalid('Assign 1 to 20 different current sellers.');
 return x.map(contracts.id).sort();
};
function makePerformanceR12({sql,getPool,resolveAccessProfile,security,explicitSeller,
  generateId=uuid,control,clock=()=>new Date(),sourceReader=sources.readCapture}={}){
 const db=makePersistence({sql,getPool,generateId});
 const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
 const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
 const deps={security,explicitSeller};
 const now=()=>clock().toISOString();
 const required=()=>{if(!enabled())throw error('TASKS_R12_DISABLED',
   'Performance optimization workflow is not activated.',409);};
 async function schema(tx){
   await db.schemaReady(tx);
   const guards=[
     ...TABLES.map(table=>({table,trigger:'TR_TasksControl_'+table})),
     ...IMMUTABLE.map(table=>({table,trigger:'TR_R12Immutable_'+table})),
     ...GUARDS.map(([table,trigger])=>({table,trigger})),
     {table:'PemsTaskTemplateVersions',trigger:'TR_TaskCanonicalVersion'},
     {table:'PemsTaskInstances',trigger:'TR_TaskCanonicalInstance_NoAdmission'}
   ];
   try{
     const result=(await tx.request()
       .input('migration',sql.NVarChar(200),'134_tasks_r12_performance_monitoring.js')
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
     if(result!==1)throw new Error('R12 migration or SQL integrity guard missing.');
   }catch(cause){throw Object.assign(error('TASKS_R12_SCHEMA_UNAVAILABLE',
     'Performance diff ledger and source policy are not installed.',503),{cause});}
 }
 async function transaction(mode,fn, existingTx=null){
   required();
   const run=async tx=>{
     await schema(tx);
     if(mode)await runtime.assertAllowed(mode,{transaction:tx,force:true});
     return fn(tx);
   };
   return existingTx?run(existingTx):db.transaction(run);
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
     "WHERE v.Id=@version AND prof.ProfileKey IN('TOP_ASIN_MONITORING','GMS_ANALYSIS')"
   )).recordset[0];
   if(!v)throw missing('Canonical DLY-001/DLY-0011 template version not found.');
   const definition=contracts.definition(JSON.parse(v.DefinitionJson)).value;
   if(contracts.hash(definition)!==v.DefinitionHash)
     throw conflict('Immutable Performance version definition changed.');
   return {v,definition};
 }
 async function pinnedPolicy(tx,versionId){
   const found=(await tx.request().input('version',sql.VarChar(50),versionId).query(
     "SELECT ConfigJson,ConfigHash FROM dbo.PemsR12PerformancePolicies WHERE VersionId=@version"
   )).recordset[0];
   if(!found)throw missing('Reviewed Performance processing source policy unavailable.');
   const config=performance.policy(JSON.parse(found.ConfigJson));
   if(performance.hash(config)!==found.ConfigHash)
     throw conflict('Performance process policy hash changed.');
   return {config,policyHash:found.ConfigHash};
 }
 async function task(tx,taskId){
   const row=(await tx.request().input('task',sql.VarChar(50),contracts.id(taskId)).query(
     "SELECT t.Id,t.TemplateId,t.Title,t.Status,t.ReviewStatus,t.ReplacementRevision,"+
     "t.ReplacementVersionId,t.AssignedTo,t.ReviewerId,t.Priority,t.DueDate,v.ProfileKey "+
     "FROM dbo.PemsTaskInstances t WITH(UPDLOCK,HOLDLOCK) "+
     "JOIN dbo.PemsR12PerformancePolicies p ON p.VersionId=t.ReplacementVersionId JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId WHERE t.Id=@task"
   )).recordset[0];
   if(!row)throw missing('Exact assigned Performance task not found.');
   return row;
 }
 async function authorized(tx,actorId,taskId,mode='view'){
   const user=await actor(tx,actorId),row=await task(tx,taskId);
   const portfolio=await access.taskPortfolio(tx,row.Id);
   if(user.Id===row.ReviewerId&&user.Id!==row.AssignedTo&&(mode==='review'||!(security.globalUser(user)&&require('./currentAccess').grant(user,'tasks_manage'))))await r25Scope.assertSupervisor(tx,sql,row.AssignedTo,user.Id);
   if(mode==='review'&&(user.Id!==row.ReviewerId||user.Id===row.AssignedTo))
     throw forbidden();
   assertTask(user,row,portfolio,mode,deps);
   if(mode!=='view')access.assertPortfolio(user,portfolio,{active:true});
   const pinned=await pinnedPolicy(tx,row.ReplacementVersionId);sourcePermissions(user,pinned.config);sources.assertIndia(portfolio);return {user,row,portfolio,...pinned};
 }
 function sourcePermissions(user,config){
   assertCapability(user,'gms_tracker_view');assertCapability(user,'asinmanager_view');
   if(config.includeAds)assertCapability(user,'adsreport_view');
   if(config.includeTargets)assertCapability(user,'targets_view');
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
   if(updated!==1)throw conflict('Performance task revision changed. Refresh before retrying.');
   await db.audit(tx,{kind:'TASK',resourceId:row.Id,taskId:row.Id,actorId,
     action:'R12_'+action,details:{from:row.Status,to,revision,...details}});
   await outbox.append(tx,sql,row,revision,'TASK_UPDATED');
   return revision;
 }
 async function status({actorId}){
   return db.transaction(async tx=>{
     await actor(tx,actorId);
     if(!enabled())return {enabled:false,profiles:performance.profiles};
     await schema(tx);
     const state=await runtime.currentState({transaction:tx,force:true});
     return {enabled:true,profiles:performance.profiles,
       runtimeMode:state.mode,admissionReady:state.mode==='OPEN',
       externalVerificationInstalled:false,financialSource:'CANONICAL_INR',createsCorrectiveTasks:false};
   });
 }
 async function publish({actorId,versionId,requestId,expectedRevision,processing}){
   const command=contracts.command({requestId,expectedRevision});
   const config=performance.policy(processing);
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,definition}=await version(tx,versionId,true);sourcePermissions(manager,config);
     if(definition.profileKey==='GMS_ANALYSIS'&&!config.includeTargets)throw invalid('GMS analysis must explicitly review the target source.');
     const receipt=await db.receipt(tx,'R12_PUBLISH',v.Id,manager.Id,command,{config});
     if(receipt.replay)return receipt.replay;
     if(v.Status!=='DRAFT'||v.Revision!==expectedRevision||v.IsActive||
        v.AutoAssign||v.RetiredAt)
       throw conflict('Performance publication requires current inactive reviewed draft.');
     const ready=contracts.readiness(definition);
     if(!ready.policyComplete)throw invalid(
       'Complete Performance template policy: '+ready.missingPolicy.join(', '));
     const p=definition.policy;
     if(!performance.profiles.includes(definition.profileKey)||p.schedule?.frequency!=='MANUAL'||
        !routingPolicy.valid(p)||p.review?.mode!=='HUMAN'||
        (!routingPolicy.dynamic(p)&&!p.review?.reviewerId)||p.completion?.mode!=='MONITORING_DISPOSITION')
       throw invalid('Performance task must use explicit manual admission and independent human review.');
     if(!p.sources?.allowedSourceKeys?.length)throw invalid('Review source keys in canonical Performance template.');
     if(p.escalation?.fallbackQueue!==config.fallbackQueue)throw invalid('Performance escalation queue must match reviewed canonical fallback queue.');
     if(routingPolicy.dynamic(p)){await r25Scope.schema(tx,sql);}else{
      const reviewer=await actor(tx,p.review.reviewerId);
     assertCapability(reviewer,'tasks_approve');sourcePermissions(reviewer,config);
     if(p.assignment.assigneeIds?.includes(reviewer.Id))
       throw invalid('Independent Performance reviewer cannot also be the worker.');
     for(const id of p.assignment.assigneeIds||[]){
       const employee=await actor(tx,id);assertCapability(employee,'tasks_execute');sourcePermissions(employee,config);
     }
      }
     await tx.request().input('version',sql.VarChar(50),v.Id)
       .input('json',sql.NVarChar(sql.MAX),JSON.stringify(config))
       .input('hash',sql.Char(64),performance.hash(config))
       .input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsR12PerformancePolicies(VersionId,ConfigJson,ConfigHash,PublishedBy) "+
       "VALUES(@version,@json,@hash,@actor)"
     );
     const changed=(await tx.request().input('version',sql.VarChar(50),v.Id)
       .input('revision',sql.Int,v.Revision)
       .input('actor',sql.VarChar(50),manager.Id).query(
       "UPDATE dbo.PemsTaskTemplateVersions SET Status='PUBLISHED',Revision=Revision+1,"+
       "PublishedBy=@actor,PublishedAtUtc=SYSUTCDATETIME() "+
       "WHERE Id=@version AND Revision=@revision AND Status='DRAFT';SELECT @@ROWCOUNT n"
     )).recordset[0]?.n;
     if(changed!==1)throw conflict('Performance publication revision conflict.');
     await db.audit(tx,{kind:'VERSION',resourceId:v.Id,actorId:manager.Id,
       action:'R12_PERFORMANCE_POLICY_PUBLISHED',details:{policyHash:performance.hash(config),
         rankMetric:config.rankMetric,cohortPercent:config.cohortPercent,externalVerification:false}});
     return db.putReceipt(tx,'R12_PUBLISH',v.Id,manager.Id,command,receipt.payloadHash,{
       versionId:v.Id,templateId:v.TemplateId,status:'PUBLISHED',
       revision:v.Revision+1,policyHash:performance.hash(config),
       externalVerificationInstalled:false});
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
 async function assign({actorId,versionId,requestId,expectedRevision,
   assigneeId,reviewerId,sellerIds:chosen,dueAtUtc}, scheduled=null){
    assertAdmissionContext(scheduled,requestId,chosen);
   const cmd=contracts.command({requestId,expectedRevision});
   if(expectedRevision!==0)throw invalid('New Performance assignments start at revision zero.');
   versionId=contracts.id(versionId);
   assigneeId=contracts.id(assigneeId);
   reviewerId=contracts.id(reviewerId);
   chosen=sellers(chosen);
   const due=contracts.utc(dueAtUtc);
   if(Date.parse(due)<=Date.parse(now()))throw invalid('Performance assignment due time must be in the future.');
   if(assigneeId===reviewerId)throw invalid('The independent reviewer must differ from the employee.');
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,definition:d}=await version(tx,versionId,true);
     if(v.Status!=='PUBLISHED'||v.IsActive||v.AutoAssign||v.RetiredAt)
       throw conflict('Only an inactive published reviewed Performance template can be assigned.');
     if(!routingPolicy.matches(d.policy,assigneeId,reviewerId)||
       d.policy.schedule.frequency!=='MANUAL')
       throw conflict('Employee, reviewer and cadence differ from published Performance order version.');
     const {policyHash,config}=await pinnedPolicy(tx,v.Id);
     const receipt=await db.receipt(tx,'R12_ASSIGN',v.TemplateId,manager.Id,cmd,{
       versionId,assigneeId,reviewerId,sellerIds:chosen,dueAtUtc:due});
     const worker=await actor(tx,assigneeId),reviewer=await actor(tx,reviewerId);
     assertCapability(worker,'tasks_execute');assertCapability(reviewer,'tasks_approve');for(const u of [manager,worker,reviewer])sourcePermissions(u,config);
     const sellers=(await tx.request().input('ids',sql.NVarChar(sql.MAX),
       JSON.stringify(chosen)).query(
       "SELECT s.Id,s.Name,s.Marketplace,s.IsActive FROM dbo.Sellers s "+
       "JOIN OPENJSON(@ids) x ON x.value=s.Id ORDER BY s.Id"
     )).recordset;
     if(sellers.length!==chosen.length||sellers.some(s=>!s.IsActive))
       throw forbidden();
     for(const actor of [manager,worker,reviewer])
       access.assertPortfolio(actor,sellers,{active:true});sources.assertIndia(sellers);
     await assertAssignmentRouting(tx,sql,assigneeId,reviewerId,chosen);
      if(receipt.replay)return receipt.replay;
     // Manual occurrence identity uses actual admission wall time rather than
     // a frozen verification/test clock. SQL requires a unique occurrence
     // per template, millisecond and assignee, even for repeated manual work.
     const taskId=generateId(),at=scheduled?new Date(scheduled.atUtc):new Date();
     const view=JSON.stringify({r4Renderer:d.profileKey==='TOP_ASIN_MONITORING'?'TOP_ASIN_MONITORING_V1':'PERFORMANCE_ANALYSIS_V1',schemaVersion:1,
       versionId:v.Id,profileKey:d.profileKey,policyHash:policyHash});
     await tx.request().input('template',sql.VarChar(50),v.TemplateId)
       .input('version',sql.VarChar(50),v.Id)
       .input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsR4AdmissionGrants(TransactionId,TemplateId,VersionId,GrantedBy) "+
       "VALUES(CURRENT_TRANSACTION_ID(),@template,@version,@actor)"
     );
     await tx.request().input('id',sql.VarChar(50),taskId)
       .input('code',sql.VarChar(30),'TASK-'+taskId)
       .input('template',sql.VarChar(50),v.TemplateId)
       .input('seller',sql.VarChar(50),sellers.length===1?sellers[0].Id:null)
       .input('name',sql.NVarChar(200),sellers.length===1?sellers[0].Name:sellers.length+' sellers')
       .input('assignee',sql.VarChar(50),assigneeId)
       .input('reviewer',sql.VarChar(50),reviewerId)
       .input('title',sql.NVarChar(500),d.name)
       .input('description',sql.NVarChar(sql.MAX),
         'Source-backed performance monitoring and accountable findings')
       .input('priority',sql.VarChar(20),d.priority)
       .input('due',sql.DateTime2(3),new Date(due))
       .input('at',sql.DateTime2(3),at)
       .input('view',sql.NVarChar(sql.MAX),view)
       .input('version',sql.VarChar(50),v.Id).query(
       "INSERT dbo.PemsTaskInstances(Id,InstanceCode,TemplateId,SellerId,SellerName,"+
       "AssignedTo,ReviewerId,Status,ReviewStatus,Frequency,Title,Description,Priority,"+
       "DueDate,ViewDefinitionSnapshot,ReplacementVersionId,ReplacementOccurrenceUtc,"+
       "ReplacementOriginalAssigneeId) "+
       "VALUES(@id,@code,@template,@seller,@name,@assignee,@reviewer,'DRAFT',"+
       "'NOT_REVIEWED','ONE_TIME',@title,@description,@priority,@due,@view,@version,@at,@assignee)"
     );
     await grantWrite(tx,sql,taskId);
     for(let i=0;i<sellers.length;i++){
       const seller=sellers[i];
       await tx.request().input('id',sql.VarChar(50),generateId())
         .input('task',sql.VarChar(50),taskId)
         .input('seller',sql.VarChar(50),seller.Id)
         .input('name',sql.NVarChar(200),seller.Name)
         .input('pos',sql.Int,i)
         .input('market',sql.VarChar(50),security.market(seller.Marketplace)).query(
         "INSERT dbo.PemsTaskBrands(Id,TaskInstanceId,SellerId,SellerName,SortOrder,MarketplaceSnapshot) "+
         "VALUES(@id,@task,@seller,@name,@pos,@market)"
       );
     }
     const revision=await advance(tx,{
       Id:taskId,Status:'DRAFT',ReplacementRevision:0,
       AssignedTo:assigneeId,ReviewerId:reviewerId
     },manager.Id,'ASSIGNED','ASSIGNED',{profileKey:d.profileKey,
       versionId:v.Id,policyHash:policyHash,sellers:chosen});
     await tx.request().input('id',sql.VarChar(50),generateId())
       .input('template',sql.VarChar(50),v.TemplateId)
       .input('profile',sql.VarChar(50),d.profileKey)
       .input('occ',sql.NVarChar(200),scheduled?scheduled.occurrenceKey:'manual:'+requestId)
       .input('group',sql.NVarChar(200),assigneeId)
       .input('at',sql.DateTime2(3),at)
       .input('version',sql.VarChar(50),v.Id)
       .input('task',sql.VarChar(50),taskId)
       .input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsTaskOccurrenceIdentities(Id,TemplateId,ProfileKey,OccurrenceKey,"+
       "GroupKey,ScheduledAtUtc,VersionId,TaskInstanceId,Disposition,CreatedBy) "+
       "VALUES(@id,@template,@profile,@occ,@group,@at,@version,@task,'LINKED',@actor)"
     );
     await revokeWrite(tx,sql,taskId);
     await tx.request().query(
       "DELETE dbo.PemsR4AdmissionGrants WHERE TransactionId=CURRENT_TRANSACTION_ID()"
     );
     return db.putReceipt(tx,'R12_ASSIGN',v.TemplateId,manager.Id,cmd,receipt.payloadHash,{
       id:taskId,status:'ASSIGNED',profileKey:d.profileKey,versionId:v.Id,revision,
       sellers:chosen.length
     }, scheduled?.tx);
   });
 }





 async function snapshotHeader(tx,state,snapshotId=null){
   const q=tx.request().input('task',sql.VarChar(50),state.row.Id);
   if(snapshotId)q.input('snapshot',sql.VarChar(50),contracts.id(snapshotId));
   const r=(await q.query("SELECT TOP(1) Id,VersionId,ProfileKey,SnapshotHash,MetaJson,ItemCount,TaskRevision,CapturedAtUtc,CreatedBy FROM dbo.PemsR12Snapshots WHERE TaskInstanceId=@task "+(snapshotId?"AND Id=@snapshot ":"")+"ORDER BY TaskRevision DESC")).recordset[0];
   if(!r){if(snapshotId)throw missing('Exact assigned snapshot not found.');return null;}
   const meta=JSON.parse(r.MetaJson);
   if(r.VersionId!==state.row.ReplacementVersionId||r.ProfileKey!==state.row.ProfileKey||meta.profile!==r.ProfileKey)throw conflict('Pinned performance snapshot identity changed.');
   return {id:r.Id,hash:r.SnapshotHash,meta,count:r.ItemCount,revision:r.TaskRevision,capturedAtUtc:r.CapturedAtUtc,createdBy:r.CreatedBy};
 }
 function rowObject(record,state){
   const data=JSON.parse(record.RowJson);
   if(performance.hash(data)!==record.RowHash||data.subjectKey!==record.SubjectKey||data.sellerId!==record.SellerId||data.marketplace!==record.Marketplace)throw conflict('Immutable performance row integrity failed.');
   sellerScope(state,data.sellerId,data.marketplace);
   return {id:record.Id,data,rowHash:record.RowHash};
 }
 function decisionObject(record){
   if(!record.DecisionId)return null;
   const data=JSON.parse(record.DecisionJson);
   if(performance.hash(data)!==record.DecisionHash)throw conflict('Immutable performance decision integrity failed.');
   return {id:record.DecisionId,data,hash:record.DecisionHash,actorId:record.DecisionActor,recordedAtUtc:record.DecisionAt,revision:record.DecisionRevision};
 }
 async function latestSubmission(tx,state){
   const r=(await tx.request().input('task',sql.VarChar(50),state.row.Id).query("SELECT TOP(1) Id,VersionId,TaskRevision,SnapshotJson,SnapshotHash,SubmittedBy,SubmittedAtUtc FROM dbo.PemsR12Submissions WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC")).recordset[0];
   if(!r)return null;
   const data=JSON.parse(r.SnapshotJson);
   if(r.VersionId!==state.row.ReplacementVersionId||performance.hash(data)!==r.SnapshotHash||!Array.isArray(data.decisions))throw conflict('Immutable performance submission changed.');
   return {id:r.Id,revision:r.TaskRevision,hash:r.SnapshotHash,submittedBy:r.SubmittedBy,submittedAtUtc:r.SubmittedAtUtc,...data};
 }
 const refProjection="d.Id DecisionId,d.DecisionJson,d.DecisionHash,d.ActorId DecisionActor,d.CreatedAtUtc DecisionAt,d.TaskRevision DecisionRevision";
 async function fullRows(tx,state,snapshot,revisionLimit=null){
   const r=(await tx.request().input('snapshot',sql.VarChar(50),snapshot.id).input('rev',sql.Int,revisionLimit)
     .query("SELECT r.Id,r.SubjectKey,r.SellerId,r.Marketplace,r.RowJson,r.RowHash,"+refProjection+" FROM dbo.PemsR12Rows r OUTER APPLY(SELECT TOP(1) * FROM dbo.PemsR12Decisions d WHERE d.SnapshotRowId=r.Id AND (@rev IS NULL OR d.TaskRevision<=@rev) ORDER BY d.TaskRevision DESC) d WHERE r.SnapshotId=@snapshot ORDER BY r.SubjectKey")).recordset;
   const rows=r.map(x=>({...rowObject(x,state),decision:decisionObject(x)}));
   if(rows.length!==snapshot.count||performance.hash({meta:snapshot.meta,rows:rows.map(x=>({subjectKey:x.data.subjectKey,rowHash:x.rowHash}))})!==snapshot.hash)throw conflict('Performance snapshot population or hash changed.');
   return rows;
 }
 function todayIndia(){
   const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(clock());
   const get=k=>parts.find(x=>x.type===k)?.value;return get('year')+'-'+get('month')+'-'+get('day');
 }
 async function capture({actorId,taskId,requestId,expectedRevision,period}){
   const cmd=contracts.command({requestId,expectedRevision});
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user,config,portfolio}=state;
     const receipt=await db.receipt(tx,'R12_CAPTURE',row.Id,user.Id,cmd,{period});
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)throw conflict('Start assigned monitoring and refresh current revision.');
     const window=performance.window(period,config,todayIndia());
     const captured=await sourceReader({tx,sql,portfolio,window,p:config,profile:row.ProfileKey,nowUtc:now()});
     const data=captured.rows.slice().sort((a,b)=>a.subjectKey<b.subjectKey?-1:a.subjectKey>b.subjectKey?1:0);
     const snapshotId=generateId(),meta=captured.meta;
     const count=(await tx.request().input('task',sql.VarChar(50),row.Id).query('SELECT COUNT_BIG(*) n FROM dbo.PemsR12Snapshots WHERE TaskInstanceId=@task')).recordset[0]?.n;
     if(Number(count)>=20)throw invalid('Maximum 20 captures per occurrence; create a reviewed new occurrence for further monitoring.');
     if(!data.length||data.length>config.maxCatalogItems+portfolio.length||new Set(data.map(r=>r.subjectKey)).size!==data.length)throw invalid('Invalid or oversized exact capture population.');
     if(meta.profile!==row.ProfileKey||JSON.stringify(meta.window)!==JSON.stringify(window))throw conflict('Source capture period or profile changed.');
     if(portfolio.some(s=>!data.some(x=>x.kind==='SELLER'&&x.sellerId===s.Id)))throw conflict('Every assigned seller requires a monitoring summary.');
     const records=data.map(r=>{
       sellerScope(state,r.sellerId,r.marketplace);
       const kind=r.kind==='CATALOG'?'CATALOG_ITEM':'REPORT_SECTION',identity=r.kind==='CATALOG'?{catalogId:r.catalogId,signalCode:'R12_PERFORMANCE'}:{reportKey:'R12_PERFORMANCE',sectionKey:'SELLER_SUMMARY',periodStartUtc:window.current.from+'T00:00:00.000Z',periodEndUtc:window.current.to+'T23:59:59.999Z'};
       // Use the canonical identity hash and a stable task-level item; each
       // immutable observation still has its own row identity and digest.
       const sourceAccountId='RETAILOPS_CANONICAL';
       const identityHash=contracts.hash({kind,sellerId:r.sellerId,marketplace:r.marketplace,sourceAccountId,identity});
       const attrs=r.kind==='CATALOG'?{asinCode:r.catalog.asin,sku:r.catalog.sku,brand:r.catalog.brand}:{datasetId:'R12_MONITORING',datasetVersion:null,currency:'INR',measure:'ORDERED_REVENUE',metricValue:null,targetVersion:null,coverageStatus:'UNKNOWN',commentary:null};
       return {id:generateId(),businessId:generateId(),subjectKey:r.subjectKey,subjectKind:r.kind,sellerId:r.sellerId,marketplace:r.marketplace,catalogId:r.catalogId,kind,sourceAccountId,identityJson:JSON.stringify(identity),identityHash,attributesJson:JSON.stringify(attrs),rowJson:JSON.stringify(r),rowHash:performance.hash(r),rank:r.cohort?.rank??null,flagCount:r.flags.length,priority:r.cohort?.state==='PRIORITY'};
     });
     const snapshotHash=performance.hash({meta,rows:records.map(x=>({subjectKey:x.subjectKey,rowHash:x.rowHash}))});
     if(records.some(x=>Buffer.byteLength(x.rowJson,'utf16le')>262144))throw invalid('One source row exceeds safe evidence storage. Reconcile source history.');
     const json=JSON.stringify(records);
     if(Buffer.byteLength(json,'utf16le')>30000000)throw invalid('Snapshot exceeds safe storage bound. Narrow the seller assignment.');
     await grantWrite(tx,sql,row.Id);
     await tx.request().input('id',sql.VarChar(50),snapshotId).input('task',sql.VarChar(50),row.Id).input('version',sql.VarChar(50),row.ReplacementVersionId).input('profile',sql.VarChar(50),row.ProfileKey).input('hash',sql.Char(64),snapshotHash).input('meta',sql.NVarChar(sql.MAX),JSON.stringify(meta)).input('count',sql.Int,records.length).input('actor',sql.VarChar(50),user.Id).input('rev',sql.Int,row.ReplacementRevision+1)
       .query("INSERT dbo.PemsR12Snapshots(Id,TaskInstanceId,VersionId,ProfileKey,SnapshotHash,MetaJson,ItemCount,CreatedBy,TaskRevision) VALUES(@id,@task,@version,@profile,@hash,@meta,@count,@actor,@rev)");
     const bulk=(await tx.request().input('task',sql.VarChar(50),row.Id).input('snapshot',sql.VarChar(50),snapshotId).input('actor',sql.VarChar(50),user.Id).input('records',sql.NVarChar(sql.MAX),json).query(
       "SELECT * INTO #R12Rows FROM OPENJSON(@records) WITH(id varchar(50),businessId varchar(50),subjectKey varchar(100),subjectKind varchar(12),sellerId varchar(50),marketplace varchar(50),catalogId varchar(50),kind varchar(40),sourceAccountId nvarchar(100),identityJson nvarchar(max),identityHash char(64),attributesJson nvarchar(max),rowJson nvarchar(max),rowHash char(64),[rank] int,flagCount int,priority bit);"+
       "INSERT dbo.PemsTaskBusinessItems(Id,TaskInstanceId,SellerId,Marketplace,Kind,SourceAccountId,IdentityJson,IdentityHash,AttributesJson,CreatedBy,UpdatedBy) SELECT r.businessId,@task,r.sellerId,r.marketplace,r.kind,r.sourceAccountId,r.identityJson,r.identityHash,r.attributesJson,@actor,@actor FROM #R12Rows r WHERE NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBusinessItems b WITH(UPDLOCK,HOLDLOCK) WHERE b.TaskInstanceId=@task AND b.SellerId=r.sellerId COLLATE DATABASE_DEFAULT AND b.Marketplace=r.marketplace COLLATE DATABASE_DEFAULT AND b.Kind=r.kind COLLATE DATABASE_DEFAULT AND b.SourceAccountId=r.sourceAccountId COLLATE Latin1_General_100_BIN2 AND b.IdentityHash=r.identityHash COLLATE DATABASE_DEFAULT);"+
       "INSERT dbo.PemsR12Rows(Id,SnapshotId,TaskInstanceId,BusinessItemId,SubjectKey,SubjectKind,SellerId,Marketplace,CatalogId,RowJson,RowHash,RankNumber,FlagCount,PriorityItem) SELECT r.id,@snapshot,@task,b.Id,r.subjectKey,r.subjectKind,r.sellerId,r.marketplace,r.catalogId,r.rowJson,r.rowHash,r.[rank],r.flagCount,r.priority FROM #R12Rows r JOIN dbo.PemsTaskBusinessItems b ON b.TaskInstanceId=@task AND b.SellerId=r.sellerId COLLATE DATABASE_DEFAULT AND b.Marketplace=r.marketplace COLLATE DATABASE_DEFAULT AND b.Kind=r.kind COLLATE DATABASE_DEFAULT AND b.SourceAccountId=r.sourceAccountId COLLATE Latin1_General_100_BIN2 AND b.IdentityHash=r.identityHash COLLATE DATABASE_DEFAULT;SELECT @@ROWCOUNT n;DROP TABLE #R12Rows;")).recordset?.[0]?.n;
     if(Number(bulk)!==records.length)throw conflict('Canonical performance bindings did not cover the full snapshot.');
     const revision=await advance(tx,row,user.Id,row.Status,'PERFORMANCE_SNAPSHOT_CAPTURED',{snapshotId,snapshotHash,items:records.length,period:window});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R12_CAPTURE',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,revision,snapshotId,snapshotHash,items:records.length,externalVerification:false});
   });
 }
 async function decide({actorId,taskId,snapshotId,requestId,expectedRevision,decisions}){
   const cmd=contracts.command({requestId,expectedRevision});
   if(!Array.isArray(decisions)||!decisions.length||decisions.length>100||new Set(decisions.map(x=>x?.subjectKey)).size!==decisions.length)throw invalid('Record 1 to 100 distinct exact subject dispositions.');
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user,config}=state;
     const receipt=await db.receipt(tx,'R12_DECIDE',row.Id,user.Id,cmd,{snapshotId,decisions});
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)throw conflict('Current started monitoring revision required.');
     const snapshot=await snapshotHeader(tx,state);
     if(!snapshot||snapshot.id!==contracts.id(snapshotId))throw conflict('Refresh exact latest snapshot before making decisions.');
     const found=(await tx.request().input('id',sql.VarChar(50),snapshot.id).input('keys',sql.NVarChar(sql.MAX),JSON.stringify(decisions.map(d=>d.subjectKey))).query("SELECT r.Id,r.SubjectKey,r.SellerId,r.Marketplace,r.RowJson,r.RowHash FROM dbo.PemsR12Rows r JOIN OPENJSON(@keys) WITH([key] varchar(100) '$') k ON k.[key] COLLATE Latin1_General_100_BIN2=r.SubjectKey WHERE r.SnapshotId=@id")).recordset;
     if(found.length!==decisions.length)throw missing('One or more exact snapshot subjects are unavailable.');
     const owners=new Map(),validated=[];
     for(const input of decisions){
       const r=found.find(x=>x.SubjectKey===input.subjectKey),item=rowObject(r,state);
       const d=performance.reviewInput(input,item.data,config,now());
       if(d.ownerId){let owner=owners.get(d.ownerId);if(!owner){owner=await actor(tx,d.ownerId);owners.set(d.ownerId,owner);}access.assertPortfolio(owner,state.portfolio.filter(s=>s.Id===item.data.sellerId),{active:true});if(d.disposition==='ESCALATE'&&(owner.Id===user.Id||!(grant(owner,'tasks_manage')||grant(owner,'tasks_approve'))))throw invalid('Escalation requires a different current authorized manager or reviewer.');}
       validated.push({id:generateId(),rowId:r.Id,kind:d.disposition,json:JSON.stringify(d),hash:performance.hash(d),owner:d.ownerId,due:d.dueAtUtc});
     }
     await grantWrite(tx,sql,row.Id);
     await tx.request().input('task',sql.VarChar(50),row.Id).input('snapshot',sql.VarChar(50),snapshot.id).input('actor',sql.VarChar(50),user.Id).input('rev',sql.Int,row.ReplacementRevision+1).input('json',sql.NVarChar(sql.MAX),JSON.stringify(validated))
       .query("INSERT dbo.PemsR12Decisions(Id,SnapshotId,SnapshotRowId,TaskInstanceId,DecisionKind,DecisionJson,DecisionHash,OwnerId,DueAtUtc,ActorId,TaskRevision) SELECT x.id,@snapshot,x.rowId,@task,x.kind,x.json,x.hash,x.owner,TRY_CONVERT(datetime2(3),LEFT(x.due,23),126),@actor,@rev FROM OPENJSON(@json) WITH(id varchar(50),rowId varchar(50),kind varchar(20),json nvarchar(max),hash char(64),owner varchar(50),due nvarchar(40)) x");
     const revision=await advance(tx,row,user.Id,row.Status,'PERFORMANCE_DISPOSITIONS_RECORDED',{snapshotId,count:validated.length,escalations:validated.filter(x=>x.kind==='ESCALATE').length,correctiveTasksCreated:0});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R12_DECIDE',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,revision,snapshotId,count:validated.length,correctiveTasksCreated:0});
   });
 }
 async function workspace({actorId,taskId,snapshotId=null,page=1,limit=25,filter='ALL',sellerId='',search='',sealed=false}){
   const p=pagination(page,limit);
   if(p.limit>100||!['ALL','PRIORITY','FLAGGED','UNREVIEWED','FOLLOW_UP','SELLER'].includes(filter)||typeof search!=='string'||search.length>100||typeof sellerId!=='string'||typeof sealed!=='boolean')throw invalid('Invalid bounded performance workspace filter.');
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view'),{row,portfolio,config}=state;
     if(sellerId&&!portfolio.some(s=>s.Id===sellerId))throw forbidden();
     const submission=sealed?await latestSubmission(tx,state):null;
     if(sealed&&!submission)throw missing('No immutable submitted monitoring work.');
     if(sealed&&snapshotId&&snapshotId!==submission.snapshotId)throw invalid('Sealed review must use its exact source snapshot.');
     const snapshot=await snapshotHeader(tx,state,sealed?submission.snapshotId:snapshotId);
     const history=(await tx.request().input('task',sql.VarChar(50),row.Id).query("SELECT TOP(20) Id id,TaskRevision revision,CapturedAtUtc capturedAtUtc,SnapshotHash hash FROM dbo.PemsR12Snapshots WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC")).recordset;
     const task={id:row.Id,title:row.Title,status:row.Status,profileKey:row.ProfileKey,revision:row.ReplacementRevision,assignedTo:row.AssignedTo,reviewerId:row.ReviewerId,dueAtUtc:row.DueDate};
     if(!snapshot)return {task,config,portfolio,history,snapshot:null,rows:[],disposition:null,pagination:{page,limit,total:0},submission:null};
     if(submission&&snapshot.hash!==submission.sourceHash)throw conflict('Sealed monitoring source hash changed.');
     const rev=submission?submission.decisionRevision:null;
     // Aggregate counts against the full immutable population, then fetch only
     // the requested bounded page. Rankings were pinned at capture time.
     const bind=()=>tx.request().input('snapshot',sql.VarChar(50),snapshot.id).input('rev',sql.Int,rev).input('now',sql.DateTime2(3),new Date(now()))
       .input('targetRequired',sql.Bit,!config.allowMissingTarget&&config.includeTargets).input('filter',sql.VarChar(20),filter)
       .input('seller',sql.VarChar(50),sellerId).input('search',sql.NVarChar(100),search.trim()).input('skip',sql.Int,p.skip).input('limit',sql.Int,p.limit);
     const latestDecision=" OUTER APPLY(SELECT TOP(1) d.Id,d.DecisionKind,d.DueAtUtc,d.DecisionJson,d.DecisionHash,d.ActorId,d.CreatedAtUtc,d.TaskRevision FROM dbo.PemsR12Decisions d WHERE d.SnapshotRowId=r.Id AND (@rev IS NULL OR d.TaskRevision<=@rev) ORDER BY d.TaskRevision DESC) d ";
     const filterSql=" WHERE r.SnapshotId=@snapshot AND (@seller='' OR r.SellerId=@seller) AND (@search='' OR CHARINDEX(@search,r.SellerId)>0 OR CHARINDEX(@search,COALESCE(JSON_VALUE(r.RowJson,'$.catalog.asin'),''))>0 OR CHARINDEX(@search,COALESCE(JSON_VALUE(r.RowJson,'$.catalog.sku'),''))>0 OR CHARINDEX(@search,COALESCE(JSON_VALUE(r.RowJson,'$.catalog.title'),''))>0 OR CHARINDEX(@search,COALESCE(JSON_VALUE(r.RowJson,'$.catalog.brand'),''))>0) AND (@filter='ALL' OR (@filter='PRIORITY' AND r.PriorityItem=1) OR (@filter='FLAGGED' AND r.FlagCount>0) OR (@filter='UNREVIEWED' AND d.Id IS NULL) OR (@filter='FOLLOW_UP' AND d.DecisionKind<>'NO_ACTION') OR (@filter='SELLER' AND r.SubjectKind='SELLER'))";
     const result=await bind().query(
       "SELECT COUNT_BIG(*) total,COUNT_BIG(d.Id) reviewed,COUNT_BIG(CASE WHEN d.DecisionKind='NO_ACTION' OR (d.DecisionKind<>'NO_ACTION' AND d.DueAtUtc>@now) THEN 1 END) ready,COUNT_BIG(CASE WHEN d.DecisionKind<>'NO_ACTION' THEN 1 END) followups,COUNT_BIG(CASE WHEN d.DecisionKind<>'NO_ACTION' AND d.DueAtUtc<=@now THEN 1 END) expired,COUNT_BIG(CASE WHEN @targetRequired=1 AND r.SubjectKind='SELLER' AND ISNULL(JSON_VALUE(r.RowJson,'$.target.status'),'')<>'COMPARABLE' THEN 1 END) targetBlocked FROM dbo.PemsR12Rows r"+latestDecision+" WHERE r.SnapshotId=@snapshot;"+
       "SELECT COUNT_BIG(*) total FROM dbo.PemsR12Rows r"+latestDecision+filterSql+";"+
       "SELECT r.Id,r.SubjectKey,r.SellerId,r.Marketplace,r.RowJson,r.RowHash,"+refProjection+" FROM dbo.PemsR12Rows r"+latestDecision+filterSql+" ORDER BY CASE WHEN r.SubjectKind='SELLER' THEN 0 ELSE 1 END,r.PriorityItem DESC,r.SellerId,ISNULL(r.RankNumber,2147483647),r.SubjectKey OFFSET @skip ROWS FETCH NEXT @limit ROWS ONLY;");
     if(result.recordsets?.length!==3)throw conflict('Incomplete monitoring page.');
     const counts=result.recordsets[0][0],computed=Object.fromEntries(['total','reviewed','ready','followups','expired','targetBlocked'].map(k=>[k,Number(counts[k])]));
     if(computed.total!==snapshot.count)throw conflict('Immutable monitoring population count changed.');
     const disposition=submission?submission.disposition:{...computed,complete:computed.total>0&&computed.ready===computed.total&&computed.targetBlocked===0,verifiedRecovery:false};
     const rows=result.recordsets[2].map(x=>({...rowObject(x,state),decision:decisionObject(x)}));
     if(submission){
       const manifest=new Map(submission.decisions.map(x=>[x.rowId,x]));
       if(manifest.size!==snapshot.count||rows.some(x=>{const y=manifest.get(x.id);return !y||y.rowHash!==x.rowHash||y.decisionId!==(x.decision?.id??null)||y.decisionHash!==(x.decision?.hash??null);}))throw conflict('Page does not match the exact sealed decision manifest.');
     }
     const latest=history[0]?.id===snapshot.id;
     return {task,config,portfolio,history,snapshot:{...snapshot,latest},rows,disposition,pagination:{page,limit,total:Number(result.recordsets[1][0].total)},submission:submission?{id:submission.id,revision:submission.revision,hash:submission.hash,submittedAtUtc:submission.submittedAtUtc}:null,externalVerification:false};
   });
 }

 async function exportSnapshot({actorId,taskId,snapshotId=null,sealed=false}){
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view');
     assertCapability(state.user,'gms_tracker_export');
     if(state.config.includeAds)assertCapability(state.user,'adsreport_export');
     const submission=sealed?await latestSubmission(tx,state):null;
     if(sealed&&!submission)throw missing('Exact sealed monitoring submission is unavailable.');
     if(submission&&snapshotId&&snapshotId!==submission.snapshotId)throw invalid('Export must match the sealed snapshot.');
     const snapshot=await snapshotHeader(tx,state,submission?submission.snapshotId:snapshotId);
     if(!snapshot)throw missing('Capture monitoring sources before export.');
     const rows=await fullRows(tx,state,snapshot,submission?submission.decisionRevision:null);
     if(submission&&(snapshot.hash!==submission.sourceHash||performance.hash(rows.map(x=>({rowId:x.id,rowHash:x.rowHash,decisionId:x.decision?.id??null,decisionHash:x.decision?.hash??null})))!==performance.hash(submission.decisions)))throw conflict('Export does not match exact sealed monitoring work.');
     return {format:'RETAILOPS_R12_EVIDENCE_JSON_V1',taskId:state.row.Id,snapshot,rows,submission,externalVerification:false};
   });
 }
 async function command({actorId,taskId,requestId,expectedRevision,action}){
   const cmd=contracts.command({requestId,expectedRevision}),moves={ACCEPT:['ASSIGNED','ACCEPTED'],START:['ACCEPTED','IN_PROGRESS'],RESTART_REWORK:['REWORK','IN_PROGRESS'],SUBMIT:['IN_PROGRESS','SUBMITTED']};
   if(!Object.hasOwn(moves,action))throw invalid('Unsupported monitoring command.');
   return transaction(action==='SUBMIT'?'admit':'write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user,config}=state;
     const receipt=await db.receipt(tx,'R12_COMMAND',row.Id,user.Id,cmd,{action});if(receipt.replay)return receipt.replay;
     if(row.ReplacementRevision!==expectedRevision||row.Status!==moves[action][0])throw conflict('Monitoring revision or state changed.');
     let seal=null,submissionId=null;
     if(action==='SUBMIT'){
        await requireSharedMinimum(tx,sql,row);
       const snapshot=await snapshotHeader(tx,state);if(!snapshot)throw invalid('Capture a current scoped monitoring snapshot first.');
       const rows=await fullRows(tx,state,snapshot),disposition=performance.disposition(rows.map(x=>x.data),rows.filter(x=>x.decision).map(x=>x.decision.data),config,now());
       if(!disposition.complete)throw invalid('Every snapshot subject needs a valid disposition, future owner follow-up where required, and the reviewed target coverage rule.');
       const last=(await tx.request().input('task',sql.VarChar(50),row.Id).query("SELECT TOP(1) TaskRevision FROM dbo.PemsR12Reviews WHERE TaskInstanceId=@task AND Decision='RETURN_REWORK' ORDER BY TaskRevision DESC")).recordset[0];
       if(last&&snapshot.revision<=last.TaskRevision&&!rows.some(x=>x.decision?.revision>last.TaskRevision))throw conflict('Rework requires new attributable evidence.');
       seal={snapshotId:snapshot.id,sourceHash:snapshot.hash,decisionRevision:row.ReplacementRevision,disposition,decisions:rows.map(x=>({rowId:x.id,rowHash:x.rowHash,decisionId:x.decision.id,decisionHash:x.decision.hash}))};
       if(Buffer.byteLength(JSON.stringify(seal),'utf16le')>4000000)throw invalid('Sealed work exceeds safe storage bound.');
     }
     await grantWrite(tx,sql,row.Id);const revision=await advance(tx,row,user.Id,moves[action][1],action);
     if(seal){submissionId=generateId();await tx.request().input('id',sql.VarChar(50),submissionId).input('task',sql.VarChar(50),row.Id).input('version',sql.VarChar(50),row.ReplacementVersionId).input('rev',sql.Int,revision).input('json',sql.NVarChar(sql.MAX),JSON.stringify(seal)).input('hash',sql.Char(64),performance.hash(seal)).input('actor',sql.VarChar(50),user.Id)
       .query("INSERT dbo.PemsR12Submissions(Id,TaskInstanceId,VersionId,TaskRevision,SnapshotJson,SnapshotHash,SubmittedBy) VALUES(@id,@task,@version,@rev,@json,@hash,@actor)");}
     await revokeWrite(tx,sql,row.Id);return db.putReceipt(tx,'R12_COMMAND',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,status:moves[action][1],revision,submissionId,businessRecoveryCertified:false});
   });
 }
 async function list({actorId,mode='employee',page=1,limit=25}){
   const p=pagination(page,limit);
   if(!['employee','review','management'].includes(mode)||p.limit>50)
     throw invalid('Invalid Performance task list mode or page size.');
   return transaction(null,async tx=>{
     const user=await actor(tx,actorId);
     if(mode==='review')assertCapability(user,'tasks_approve');
     if(mode==='management'&&!(security.globalUser(user)&&grant(user,'tasks_manage')))
       throw forbidden();
     const scope=mode==='employee'?'t.AssignedTo=@actor':mode==='review'?
       "t.ReviewerId=@actor AND t.Status IN('SUBMITTED','APPROVED')":'1=1';
     const ids=(await tx.request().input('actor',sql.VarChar(50),user.Id)
       .input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
       "SELECT t.Id FROM dbo.PemsTaskInstances t "+
       "JOIN dbo.PemsR12PerformancePolicies pol ON pol.VersionId=t.ReplacementVersionId "+
       "WHERE "+scope+" ORDER BY t.DueDate,t.Id "+
       "OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
     )).recordset;
     const tasks=[];
     for(const ref of ids){
       try{
         const {row,portfolio}=await authorized(tx,user.Id,ref.Id,
           mode==='review'?'review':'view');
         tasks.push({id:row.Id,title:row.Title,status:row.Status,profileKey:row.ProfileKey,
           revision:row.ReplacementRevision,assignedTo:row.AssignedTo,
           reviewerId:row.ReviewerId,dueAtUtc:row.DueDate,sellers:portfolio.length});
       }catch(e){if(![403,404].includes(e.status))throw e;}
     }
     return {tasks,pagination:{page:p.page,limit:p.limit,hasMore:ids.length===p.limit}};
   });
 }
 async function review({actorId,taskId,requestId,expectedRevision,submissionId,
   decision,feedback=null}){
   const cmd=contracts.command({requestId,expectedRevision});
   submissionId=contracts.id(submissionId);
   if(!['APPROVE_WORK','RETURN_REWORK'].includes(decision))
     throw invalid('Only approved Performance work or returned rework is permitted.');
   if(decision==='RETURN_REWORK'&&
      (typeof feedback!=='string'||feedback.trim().length<8))
     throw invalid('Line manager must explain the Performance source follow-up rework.');
   if(feedback!=null&&(typeof feedback!=='string'||feedback.length>1500))
     throw invalid('Performance reviewer feedback exceeds supported length.');
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'review');
     const {user,row}=state;
     const receipt=await db.receipt(tx,'R12_REVIEW',row.Id,user.Id,cmd,
       {submissionId,decision,feedback});
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='SUBMITTED'||row.ReplacementRevision!==expectedRevision)
       throw conflict('The current Performance line source sheet is not ready for review.');
     const sealed=(await tx.request().input('id',sql.VarChar(50),submissionId)
       .input('task',sql.VarChar(50),row.Id).query(
       "SELECT Id,VersionId,SnapshotJson,SnapshotHash FROM dbo.PemsR12Submissions "+
       "WHERE Id=@id AND TaskInstanceId=@task"
     )).recordset[0];
     const latest=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
       "SELECT TOP(1) Id FROM dbo.PemsR12Submissions WHERE TaskInstanceId=@task "+
       "ORDER BY TaskRevision DESC"
     )).recordset[0]?.Id;
     if(!sealed||latest!==sealed.Id||
       sealed.VersionId!==row.ReplacementVersionId||
       performance.hash(JSON.parse(sealed.SnapshotJson))!==sealed.SnapshotHash)
       throw conflict('Reviewer must use the exact latest immutable performance submission.');
     const manifest=JSON.parse(sealed.SnapshotJson),snapshot=await snapshotHeader(tx,state,manifest.snapshotId),rows=await fullRows(tx,state,snapshot,manifest.decisionRevision);
     if(snapshot.hash!==manifest.sourceHash||performance.hash(rows.map(x=>({rowId:x.id,rowHash:x.rowHash,decisionId:x.decision?.id??null,decisionHash:x.decision?.hash??null})))!==performance.hash(manifest.decisions))throw conflict('Review source and decisions do not match immutable submitted work.');
     await grantWrite(tx,sql,row.Id);
     const next=decision==='APPROVE_WORK'?'APPROVED':'REWORK';
     const revision=await advance(tx,row,user.Id,next,decision,{
       submissionId,workApproved:next==='APPROVED',
       businessRecoveryCertified:false,independentlyVerified:false});
     const reviewId=generateId();
     await tx.request().input('id',sql.VarChar(50),reviewId)
       .input('task',sql.VarChar(50),row.Id)
       .input('submission',sql.VarChar(50),submissionId)
       .input('revision',sql.Int,revision)
       .input('reviewer',sql.VarChar(50),user.Id)
       .input('decision',sql.VarChar(20),decision)
       .input('feedback',sql.NVarChar(1500),feedback?.trim()||null).query(
       "INSERT dbo.PemsR12Reviews(Id,TaskInstanceId,SubmissionId,TaskRevision,"+
       "ReviewerId,Decision,Feedback) "+
       "VALUES(@id,@task,@submission,@revision,@reviewer,@decision,@feedback)"
     );
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R12_REVIEW',row.Id,user.Id,cmd,receipt.payloadHash,{
       reviewId,taskId:row.Id,status:next,revision,
       workApproved:next==='APPROVED',independentlyVerified:false
     });
   });
 }
 return {status,publish,publishedPolicy,assign,list,workspace,exportSnapshot,capture,decide,command,review};
}
let live;
function service(){if(!live){const db=require('../../database/db');live=makePerformanceR12({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});}return live;}
const METHODS=['status','publish','publishedPolicy','assign','list','workspace','exportSnapshot','capture','decide','command','review'];
module.exports={enabled,makePerformanceR12,...Object.fromEntries(METHODS.map(k=>[k,args=>service()[k](args)]))};
