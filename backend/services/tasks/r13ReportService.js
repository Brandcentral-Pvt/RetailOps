'use strict';
const routingPolicy=require('./r25RoutingPolicy');
const r25Scope=require('./r25Scope');
const {requireSharedMinimum}=require('./evidenceStorage');
const {assertAssignmentRouting}=require('./assignmentRouting');
const {assertAdmissionContext}=require('./r18AdmissionContext');
// DLY-0012 source-backed report optimization.
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const report=require('./r13ReportPolicy');
const sources=require('./r13ReportSources');
const {assertIndia}=require('./r12PerformanceSources');
const artifact=require('./r13ReportArtifact');
const {makeAccess,assertCapability,assertTask,grant}=require('./currentAccess');
const {makePersistence,error,invalid,missing,forbidden,conflict,pagination}=require('./corePersistence');
const {makeControl}=require('../taskRuntimeControl');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const outbox=require('../pems/replacementOutbox');
const {TABLES,IMMUTABLE,GUARDS}=require('../../migrations/135_tasks_r13_daily_business_reports');
const uuid=()=>randomUUID().replace(/-/g,'').slice(0,24);
const enabled=()=>process.env.TASKS_R13_REPORTS_ENABLED==='true';
const sellers=x=>{
 if(!Array.isArray(x)||!x.length||x.length>20||new Set(x).size!==x.length)
   throw invalid('Assign 1 to 20 different current sellers.');
 return x.map(contracts.id).sort();
};
function makeReportR13({sql,getPool,resolveAccessProfile,security,explicitSeller,
  generateId=uuid,control,clock=()=>new Date(),sourceReader=sources.capture}={}){
 const db=makePersistence({sql,getPool,generateId});
 const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
 const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
 const deps={security,explicitSeller};
 const now=()=>clock().toISOString();
 const required=()=>{if(!enabled())throw error('TASKS_R13_DISABLED',
   'Report optimization workflow is not activated.',409);};
 async function schema(tx){
   await db.schemaReady(tx);
   const guards=[
     ...TABLES.map(table=>({table,trigger:'TR_TasksControl_'+table})),
     ...IMMUTABLE.map(table=>({table,trigger:'TR_R13Immutable_'+table})),
     ...GUARDS.map(([table,trigger])=>({table,trigger})),
     {table:'PemsTaskTemplateVersions',trigger:'TR_TaskCanonicalVersion'},
     {table:'PemsTaskInstances',trigger:'TR_TaskCanonicalInstance_NoAdmission'}
   ];
   try{
     const result=(await tx.request()
       .input('migration',sql.NVarChar(200),'135_tasks_r13_daily_business_reports.js')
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
     if(result!==1)throw new Error('R13 migration or SQL integrity guard missing.');
   }catch(cause){throw Object.assign(error('TASKS_R13_SCHEMA_UNAVAILABLE',
     'Report diff ledger and source policy are not installed.',503),{cause});}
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
     "WHERE v.Id=@version AND prof.ProfileKey IN('ADS_WALLET_REPORT','GMS_DAILY_REPORT')"
   )).recordset[0];
   if(!v)throw missing('Canonical DLY-0012 template version not found.');
   const definition=contracts.definition(JSON.parse(v.DefinitionJson)).value;
   if(contracts.hash(definition)!==v.DefinitionHash)
     throw conflict('Immutable Report version definition changed.');
   return {v,definition};
 }
 async function pinnedPolicy(tx,versionId){
   const found=(await tx.request().input('version',sql.VarChar(50),versionId).query(
     "SELECT ConfigJson,ConfigHash FROM dbo.PemsR13ReportPolicies WHERE VersionId=@version"
   )).recordset[0];
   if(!found)throw missing('Reviewed Report processing source policy unavailable.');
   const config=report.policy(JSON.parse(found.ConfigJson));
   if(report.hash(config)!==found.ConfigHash)
     throw conflict('Report process policy hash changed.');
   return {config,policyHash:found.ConfigHash};
 }
 async function task(tx,taskId){
   const row=(await tx.request().input('task',sql.VarChar(50),contracts.id(taskId)).query(
     "SELECT t.Id,t.TemplateId,t.Title,t.Status,t.ReviewStatus,t.ReplacementRevision,"+
     "t.ReplacementVersionId,t.AssignedTo,t.ReviewerId,t.Priority,t.DueDate,v.ProfileKey "+
     "FROM dbo.PemsTaskInstances t WITH(UPDLOCK,HOLDLOCK) "+
     "JOIN dbo.PemsR13ReportPolicies p ON p.VersionId=t.ReplacementVersionId JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId WHERE t.Id=@task"
   )).recordset[0];
   if(!row)throw missing('Exact assigned Report task not found.');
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
   const pinned=await pinnedPolicy(tx,row.ReplacementVersionId);sourcePermissions(user,pinned.config);assertIndia(portfolio);const assignment=await assignmentState(tx,row.Id,portfolio,row.ProfileKey);return {user,row,portfolio,...pinned,...assignment};
 }
 function sourcePermissions(user,config){
   assertCapability(user,'gms_tracker_view');assertCapability(user,'asinmanager_view');
   if(config.profileKey==='ADS_WALLET_REPORT')assertCapability(user,'adsreport_view');
   if(config.profileKey==='GMS_DAILY_REPORT')assertCapability(user,'targets_view');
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
   if(updated!==1)throw conflict('Report task revision changed. Refresh before retrying.');
   await db.audit(tx,{kind:'TASK',resourceId:row.Id,taskId:row.Id,actorId,
     action:'R13_'+action,details:{from:row.Status,to,revision,...details}});
   await outbox.append(tx,sql,row,revision,'TASK_UPDATED');
   return revision;
 }
 async function status({actorId}){
   return db.transaction(async tx=>{
     await actor(tx,actorId);
     if(!enabled())return {enabled:false,profiles:report.profiles};
     await schema(tx);
     const state=await runtime.currentState({transaction:tx,force:true});
     return {enabled:true,profiles:report.profiles,
       runtimeMode:state.mode,admissionReady:state.mode==='OPEN',
       externalVerificationInstalled:false,financialSource:'CANONICAL_INR',automatedDistribution:false};
   });
 }
 async function publish({actorId,versionId,requestId,expectedRevision,processing}){
   const command=contracts.command({requestId,expectedRevision});
   const config=report.policy(processing);
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,definition}=await version(tx,versionId,true);sourcePermissions(manager,config);
     if(definition.profileKey!==config.profileKey)throw invalid('Reviewed report policy must match the exact canonical variant.');
     const receipt=await db.receipt(tx,'R13_PUBLISH',v.Id,manager.Id,command,{config});
     if(receipt.replay)return receipt.replay;
     if(v.Status!=='DRAFT'||v.Revision!==expectedRevision||v.IsActive||
        v.AutoAssign||v.RetiredAt)
       throw conflict('Report publication requires current inactive reviewed draft.');
     const ready=contracts.readiness(definition);
     if(!ready.policyComplete)throw invalid(
       'Complete Report template policy: '+ready.missingPolicy.join(', '));
     const p=definition.policy;
     if(!report.profiles.includes(definition.profileKey)||p.schedule?.frequency!=='MANUAL'||
        !routingPolicy.valid(p)||p.review?.mode!=='HUMAN'||
        (!routingPolicy.dynamic(p)&&!p.review?.reviewerId)||p.completion?.mode!=='MONITORING_DISPOSITION')
       throw invalid('Report task must use explicit manual admission and independent human review.');
     if(!p.sources?.allowedSourceKeys?.length)throw invalid('Review source keys in canonical Report template.');
     if(p.escalation?.fallbackQueue!==config.fallbackQueue)throw invalid('Report escalation queue must match reviewed canonical fallback queue.');
     if(routingPolicy.dynamic(p)){await r25Scope.schema(tx,sql);}else{
      const reviewer=await actor(tx,p.review.reviewerId);
     assertCapability(reviewer,'tasks_approve');sourcePermissions(reviewer,config);
     if(p.assignment.assigneeIds?.includes(reviewer.Id))
       throw invalid('Independent Report reviewer cannot also be the worker.');
     for(const id of p.assignment.assigneeIds||[]){
       const employee=await actor(tx,id);assertCapability(employee,'tasks_execute');sourcePermissions(employee,config);
     }
      }
     await tx.request().input('version',sql.VarChar(50),v.Id)
       .input('json',sql.NVarChar(sql.MAX),JSON.stringify(config))
       .input('hash',sql.Char(64),report.hash(config))
       .input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsR13ReportPolicies(VersionId,ConfigJson,ConfigHash,PublishedBy) "+
       "VALUES(@version,@json,@hash,@actor)"
     );
     const changed=(await tx.request().input('version',sql.VarChar(50),v.Id)
       .input('revision',sql.Int,v.Revision)
       .input('actor',sql.VarChar(50),manager.Id).query(
       "UPDATE dbo.PemsTaskTemplateVersions SET Status='PUBLISHED',Revision=Revision+1,"+
       "PublishedBy=@actor,PublishedAtUtc=SYSUTCDATETIME() "+
       "WHERE Id=@version AND Revision=@revision AND Status='DRAFT';SELECT @@ROWCOUNT n"
     )).recordset[0]?.n;
     if(changed!==1)throw conflict('Report publication revision conflict.');
     await db.audit(tx,{kind:'VERSION',resourceId:v.Id,actorId:manager.Id,
       action:'R13_REPORT_POLICY_PUBLISHED',details:{policyHash:report.hash(config),
         profileKey:config.profileKey,lagDays:config.lagDays,distributionRequired:config.distributionRequired,externalVerification:false}});
     return db.putReceipt(tx,'R13_PUBLISH',v.Id,manager.Id,command,receipt.payloadHash,{
       versionId:v.Id,templateId:v.TemplateId,status:'PUBLISHED',
       revision:v.Revision+1,policyHash:report.hash(config),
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
   assigneeId,reviewerId,sellerIds:chosen,dueAtUtc,reportDate,brandConfigs,correctionOfTaskId=null}, scheduled=null){
    assertAdmissionContext(scheduled,requestId,chosen);
   const cmd=contracts.command({requestId,expectedRevision});
   if(expectedRevision!==0)throw invalid('New Report assignments start at revision zero.');
   versionId=contracts.id(versionId);
   assigneeId=contracts.id(assigneeId);
   reviewerId=contracts.id(reviewerId);
   chosen=sellers(chosen);
   reportDate=report.day(reportDate);if(reportDate<'2001-01-01'||reportDate>report.local(now()).date)throw invalid('Report occurrence must have a real nonfuture calendar date.');
   if(correctionOfTaskId!==null)correctionOfTaskId=contracts.id(correctionOfTaskId);
   const brandInput=normalizeBrandConfigs(brandConfigs,chosen);
   const due=contracts.utc(dueAtUtc);
   if(Date.parse(due)<=Date.parse(now()))throw invalid('Report assignment due time must be in the future.');
   if(assigneeId===reviewerId)throw invalid('The independent reviewer must differ from the employee.');
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,definition:d}=await version(tx,versionId,true);
     if(v.Status!=='PUBLISHED'||v.IsActive||v.AutoAssign||v.RetiredAt)
       throw conflict('Only an inactive published reviewed Report template can be assigned.');
     if(!routingPolicy.matches(d.policy,assigneeId,reviewerId)||
       d.policy.schedule.frequency!=='MANUAL')
       throw conflict('Employee, reviewer and cadence differ from published Report order version.');
     const {policyHash,config}=await pinnedPolicy(tx,v.Id);
     const receipt=await db.receipt(tx,'R13_ASSIGN',v.TemplateId,manager.Id,cmd,{
       versionId,assigneeId,reviewerId,sellerIds:chosen,dueAtUtc:due,reportDate,brandConfigs:brandInput,correctionOfTaskId});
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
       access.assertPortfolio(actor,sellers,{active:true});assertIndia(sellers);
     await assertAssignmentRouting(tx,sql,assigneeId,reviewerId,chosen);
      if(receipt.replay)return receipt.replay;
     const prepared=await prepareBrands(tx,sellers,brandInput,config,reportDate,correctionOfTaskId);
     // Manual occurrence identity uses actual admission wall time rather than
     // a frozen verification/test clock. SQL requires a unique occurrence
     // per template, millisecond and assignee, even for repeated manual work.
     const taskId=generateId(),at=scheduled?new Date(scheduled.atUtc):new Date();
     const view=JSON.stringify({r4Renderer:'BUSINESS_REPORT_V1',schemaVersion:1,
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
         'Daily business report, source evidence, approval and distribution tracking')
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
     await insertAssignment(tx,taskId,d.profileKey,reportDate,correctionOfTaskId,manager.Id,prepared);
     const revision=await advance(tx,{
       Id:taskId,Status:'DRAFT',ReplacementRevision:0,
       AssignedTo:assigneeId,ReviewerId:reviewerId
     },manager.Id,'ASSIGNED','ASSIGNED',{profileKey:d.profileKey,
       versionId:v.Id,policyHash:policyHash,sellers:chosen,reportDate,correctionOfTaskId});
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
     return db.putReceipt(tx,'R13_ASSIGN',v.TemplateId,manager.Id,cmd,receipt.payloadHash,{
       id:taskId,status:'ASSIGNED',profileKey:d.profileKey,versionId:v.Id,revision,
       sellers:chosen.length,reportDate,correctionOfTaskId
     });
   }, scheduled?.tx);
 }






 function normalizeBrandConfigs(raw,chosen){
   if(!Array.isArray(raw)||raw.length!==chosen.length)throw invalid('Review one exact brand configuration for every assigned seller.');
   const seen=new Set();
   const data=raw.map(x=>{
     if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!['sellerId','walletAccountRef','walletThresholdMinor','destinationId'].includes(k)))throw invalid('Invalid brand configuration.');
     const sellerId=contracts.id(x.sellerId);
     if(!chosen.includes(sellerId)||seen.has(sellerId))throw invalid('Duplicate or foreign seller configuration.');seen.add(sellerId);
     let account=x.walletAccountRef??null,threshold=x.walletThresholdMinor??null,destinationId=x.destinationId??null;
     if(account!==null&&(typeof account!=='string'||!account.trim()||account.length>100||account!==account.trim()))throw invalid('Review exact advertising source account reference.');
     if(threshold!==null&&(!Number.isSafeInteger(threshold)||threshold<0||threshold>1000000000000))throw invalid('Wallet threshold must be reviewed integer paise or null.');
     if(destinationId!==null)destinationId=contracts.id(destinationId);
     return {sellerId,walletAccountRef:account,walletThresholdMinor:threshold,destinationId};
   });
   return data.sort((a,b)=>a.sellerId<b.sellerId?-1:a.sellerId>b.sellerId?1:0);
 }
 const routeHash=c=>report.hash([c.Id,c.SellerId,c.Marketplace,c.SourceAccountId,c.ExternalThreadId,c.Channel,c.ContactLabel]);
 async function conversation(tx,sellerId,id,{distribution=false}={}){
   const r=(await tx.request().input('id',sql.VarChar(50),contracts.id(id)).input('seller',sql.VarChar(50),sellerId).query(
     "SELECT Id,SellerId,Marketplace,SourceAccountId,ExternalThreadId,Channel,ContactLabel,Status FROM dbo.PemsR8Conversations WITH(HOLDLOCK) WHERE Id=@id AND SellerId=@seller AND Marketplace='amazon.in'")).recordset[0];
   if(!r)throw forbidden();
   if(distribution&&(!['WHATSAPP','EMAIL'].includes(r.Channel)||r.Status==='CLOSED_WITH_REASON'))throw invalid('Select an active reviewed WhatsApp or email seller conversation.');
   return r;
 }
 async function destinations({actorId,sellerId}){
   return transaction(null,async tx=>{
     const manager=await access.administrator(tx,actorId);
     const s=(await tx.request().input('id',sql.VarChar(50),contracts.id(sellerId)).query("SELECT Id,Marketplace,IsActive FROM dbo.Sellers WHERE Id=@id")).recordset[0];
     if(!s)throw missing('Seller not found.');access.assertPortfolio(manager,[s],{active:true});assertIndia([s]);
     const r=(await tx.request().input('seller',sql.VarChar(50),s.Id).query("SELECT TOP(201) Id id,Channel channel,ContactLabel label,Status status FROM dbo.PemsR8Conversations WHERE SellerId=@seller AND Marketplace='amazon.in' AND Channel IN('WHATSAPP','EMAIL') AND Status<>'CLOSED_WITH_REASON' ORDER BY ContactLabel,Id")).recordset;
     if(r.length>200)throw invalid('Reconcile seller communication destinations before assignment.');
     return {destinations:r};
   });
 }
 async function prepareBrands(tx,sellerRows,inputs,config,reportDate,correction){
   if(correction){
     const old=(await tx.request().input('task',sql.VarChar(50),correction).query("SELECT a.ProfileKey,CONVERT(char(10),a.ReportDate,23) ReportDate,t.Status FROM dbo.PemsR13Assignments a JOIN dbo.PemsTaskInstances t ON t.Id=a.TaskInstanceId WHERE a.TaskInstanceId=@task")).recordset[0];
     const prior=(await tx.request().input('task',sql.VarChar(50),correction).query("SELECT SellerId FROM dbo.PemsR13Brands WHERE TaskInstanceId=@task ORDER BY SellerId")).recordset.map(r=>r.SellerId).sort();
     if(!old||old.Status!=='APPROVED'||old.ProfileKey!==config.profileKey||old.ReportDate!==reportDate||JSON.stringify(prior)!==JSON.stringify(inputs.map(x=>x.sellerId).sort()))throw invalid('Correction must explicitly supersede an approved report for the same date, variant and complete seller scope.');
     if((await tx.request().input('task',sql.VarChar(50),correction).query("SELECT TaskInstanceId FROM dbo.PemsR13Assignments WHERE CorrectionOfTaskId=@task")).recordset.length)throw conflict('A correction already exists for this report.');
   }
   const result=[];
   for(const input of inputs){
     const s=sellerRows.find(x=>x.Id===input.sellerId);
     if(config.profileKey==='ADS_WALLET_REPORT'&&!input.walletAccountRef)throw invalid('Every Ads wallet brand requires reviewed advertising account reference.');
     if(config.profileKey==='GMS_DAILY_REPORT'&&(input.walletAccountRef!==null||input.walletThresholdMinor!==null))throw invalid('GMS variant cannot use wallet settings.');
     if(config.distributionRequired&&!input.destinationId)throw invalid('Every required brand must have a reviewed existing communication destination.');
     const route=input.destinationId?await conversation(tx,s.Id,input.destinationId,{distribution:true}):null;
     result.push({...input,sellerName:s.Name,marketplace:'amazon.in',destinationHash:route?routeHash(route):null,destinationLabel:route?.ContactLabel??null,destinationChannel:route?.Channel??null});
   }return result;
 }
 async function insertAssignment(tx,id,profile,date,correction,actorId,brands){
   await tx.request().input('task',sql.VarChar(50),id).input('profile',sql.VarChar(50),profile).input('date',sql.VarChar(10),date).input('prior',sql.VarChar(50),correction).input('actor',sql.VarChar(50),actorId)
     .query("INSERT dbo.PemsR13Assignments(TaskInstanceId,ProfileKey,ReportDate,CorrectionOfTaskId,CreatedBy) VALUES(@task,@profile,CONVERT(date,@date,23),@prior,@actor)");
   for(const b of brands)await tx.request().input('id',sql.VarChar(50),generateId()).input('task',sql.VarChar(50),id).input('profile',sql.VarChar(50),profile).input('date',sql.VarChar(10),date)
    .input('seller',sql.VarChar(50),b.sellerId).input('name',sql.NVarChar(200),b.sellerName).input('correction',sql.Bit,!!correction).input('account',sql.NVarChar(100),b.walletAccountRef)
    .input('threshold',sql.BigInt,b.walletThresholdMinor).input('destination',sql.VarChar(50),b.destinationId).input('hash',sql.Char(64),b.destinationHash).input('label',sql.NVarChar(200),b.destinationLabel).input('channel',sql.VarChar(15),b.destinationChannel).input('actor',sql.VarChar(50),actorId)
    .query("INSERT dbo.PemsR13Brands(Id,TaskInstanceId,ProfileKey,ReportDate,SellerId,Marketplace,SellerName,IsCorrection,WalletAccountRef,WalletThresholdMinor,DestinationId,DestinationHash,DestinationLabel,DestinationChannel,CreatedBy) VALUES(@id,@task,@profile,CONVERT(date,@date,23),@seller,'amazon.in',@name,@correction,@account,@threshold,@destination,@hash,@label,@channel,@actor)");
 }
 async function assignmentState(tx,id,portfolio,profile){
   const a=(await tx.request().input('task',sql.VarChar(50),id).query("SELECT ProfileKey,CONVERT(char(10),ReportDate,23) reportDate,CorrectionOfTaskId correctionOfTaskId FROM dbo.PemsR13Assignments WHERE TaskInstanceId=@task")).recordset[0];
   const brands=(await tx.request().input('task',sql.VarChar(50),id).query("SELECT Id id,SellerId sellerId,SellerName sellerName,Marketplace marketplace,WalletAccountRef walletAccountRef,WalletThresholdMinor walletThresholdMinor,DestinationId destinationId,DestinationHash destinationHash,DestinationLabel destinationLabel,DestinationChannel destinationChannel FROM dbo.PemsR13Brands WHERE TaskInstanceId=@task ORDER BY SellerId")).recordset.map(b=>({...b,walletThresholdMinor:b.walletThresholdMinor===null?null:Number(b.walletThresholdMinor)}));
   if(!a||a.ProfileKey!==profile||brands.length!==portfolio.length||portfolio.some(s=>!brands.some(b=>b.sellerId===s.Id&&b.marketplace===security.market(s.Marketplace))))throw conflict('Report assignment does not match complete current seller portfolio.');
   return {reportDate:a.reportDate,correctionOfTaskId:a.correctionOfTaskId,brands};
 }
 function getBrand(state,sellerId){const b=state.brands.find(x=>x.sellerId===contracts.id(sellerId));if(!b)throw forbidden();return b;}
 async function currentDestination(tx,b){
   if(!b.destinationId)throw invalid('No reviewed destination is configured.');
   const c=await conversation(tx,b.sellerId,b.destinationId,{distribution:true});
   if(routeHash(c)!==b.destinationHash)throw conflict('Reviewed destination identity changed; do not distribute. Manager must authorize a corrected report route.');
   return c;
 }
 async function captureHeader(tx,state,id=null){
   const q=tx.request().input('task',sql.VarChar(50),state.row.Id);if(id)q.input('id',sql.VarChar(50),contracts.id(id));
   const r=(await q.query("SELECT TOP(1) Id,VersionId,SourceHash,MetaJson,RawAdsText,BrandCount,TaskRevision FROM dbo.PemsR13Captures WHERE TaskInstanceId=@task "+(id?"AND Id=@id ":"")+"ORDER BY TaskRevision DESC")).recordset[0];
   if(!r){if(id)throw missing('Exact report source capture not found.');return null;}
   const meta=JSON.parse(r.MetaJson);
   if(r.VersionId!==state.row.ReplacementVersionId||meta.profileKey!==state.row.ProfileKey||meta.periods.reportDate!==state.reportDate||r.BrandCount!==state.brands.length||(r.RawAdsText===null?meta.rawSourceHash!==null:report.bytesHash(r.RawAdsText)!==meta.rawSourceHash))throw conflict('Immutable report capture identity changed.');
   const records=(await tx.request().input('id',sql.VarChar(50),r.Id).query("SELECT Id,BrandId,SourceJson,SourceHash FROM dbo.PemsR13SourceRows WHERE CaptureId=@id")).recordset;
   const rows=state.brands.map(b=>{
     const x=records.find(z=>z.BrandId===b.id);if(!x)throw conflict('Capture does not account for every assigned brand.');
     const data=JSON.parse(x.SourceJson);if(report.hash(data)!==x.SourceHash||data.sellerId!==b.sellerId)throw conflict('Immutable report source row changed.');
     return {id:x.Id,brandId:b.id,sellerId:b.sellerId,hash:x.SourceHash,data};
   });
   if(records.length!==rows.length||report.hash({meta,rows:rows.map(x=>({sellerId:x.sellerId,hash:x.hash}))})!==r.SourceHash)throw conflict('Immutable report source digest mismatch.');
   return {id:r.Id,hash:r.SourceHash,meta,revision:r.TaskRevision,rows};
 }
 async function walletHistory(tx,state,brand,limitRev=null){
   if(state.row.ProfileKey!=='ADS_WALLET_REPORT')return [];
   const found=(await tx.request().input('brand',sql.VarChar(50),brand.id).input('rev',sql.Int,limitRev).query("SELECT TOP(101) Id,EventJson,EventHash,ActorId,TaskRevision FROM dbo.PemsR13WalletEvents WHERE BrandId=@brand AND (@rev IS NULL OR TaskRevision<=@rev) ORDER BY TaskRevision")).recordset;
   if(found.length>100)throw conflict('Wallet history exceeds reviewed bound.');
   return found.map(x=>{const data=JSON.parse(x.EventJson);if(report.hash(data)!==x.EventHash)throw conflict('Wallet evidence hash changed.');return {id:x.Id,hash:x.EventHash,data,actorId:x.ActorId,revision:x.TaskRevision};});
 }
 async function latestNarrative(tx,brand,id=null){
   const q=tx.request().input('brand',sql.VarChar(50),brand.id);if(id)q.input('id',sql.VarChar(50),contracts.id(id));
   const x=(await q.query("SELECT TOP(1) Id,CaptureId,NarrativeJson,NarrativeHash,WalletStateHash,TaskRevision,ActorId FROM dbo.PemsR13Narratives WHERE BrandId=@brand "+(id?"AND Id=@id ":"")+"ORDER BY TaskRevision DESC")).recordset[0];
   if(!x)return null;const data=JSON.parse(x.NarrativeJson);if(report.hash(data)!==x.NarrativeHash)throw conflict('Report narrative hash changed.');
   return {id:x.Id,captureId:x.CaptureId,data,hash:x.NarrativeHash,walletHash:x.WalletStateHash,revision:x.TaskRevision,actorId:x.ActorId};
 }
 const walletOf=(state,b,events,at)=>state.row.ProfileKey==='ADS_WALLET_REPORT'?report.walletState(events.map(x=>x.data),b,state.config,state.reportDate,at):null;
 async function validateOwners(tx,state,b,n){
   const checked=new Map();
   for(const a of n.actions){
     if(!checked.has(a.ownerId)){const owner=await actor(tx,a.ownerId);access.assertPortfolio(owner,state.portfolio.filter(s=>s.Id===b.sellerId),{active:true});checked.set(a.ownerId,true);}
     if(a.conversationId)await conversation(tx,b.sellerId,a.conversationId);
   }
 }
 async function capture({actorId,taskId,requestId,expectedRevision,rawAds=null}){
   const cmd=contracts.command({requestId,expectedRevision});
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user,config,portfolio,brands}=state;
     if(rawAds!==null&&(typeof rawAds!=='string'||Buffer.byteLength(rawAds,'utf8')>300000))throw invalid('Normalized Ads source must be UTF-8 text up to 300 KB.');
     const receipt=await db.receipt(tx,'R13_CAPTURE',row.Id,user.Id,cmd,{rawAdsHash:rawAds===null?null:report.bytesHash(rawAds)});
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)throw conflict('Start current report occurrence and refresh revision.');
     const periods=report.reportPeriods(state.reportDate,config,now());
     const count=Number((await tx.request().input('task',sql.VarChar(50),row.Id).query("SELECT COUNT_BIG(*) n FROM dbo.PemsR13Captures WHERE TaskInstanceId=@task")).recordset[0].n);
     if(count>=20)throw invalid('Maximum 20 source captures per occurrence.');
     const captured=await sourceReader({tx,sql,portfolio,brands,periods,p:config,rawAds,nowUtc:now()});
     if(captured.rows.length!==brands.length||captured.meta.profileKey!==row.ProfileKey||JSON.stringify(captured.meta.periods)!==JSON.stringify(periods)||brands.some(b=>captured.rows.filter(r=>r.sellerId===b.sellerId).length!==1))throw conflict('Source capture did not cover exact assigned brands and reporting period.');
     const records=brands.map(b=>{const data=captured.rows.find(r=>r.sellerId===b.sellerId);if(Buffer.byteLength(JSON.stringify(data),'utf16le')>1000000)throw invalid('Brand source exceeds report evidence capacity.');return {id:generateId(),brand:b,data,hash:report.hash(data)};});
     const id=generateId(),meta=captured.meta,sourceHash=report.hash({meta,rows:records.map(x=>({sellerId:x.brand.sellerId,hash:x.hash}))});
     await grantWrite(tx,sql,row.Id);
     await tx.request().input('id',sql.VarChar(50),id).input('task',sql.VarChar(50),row.Id).input('version',sql.VarChar(50),row.ReplacementVersionId)
       .input('hash',sql.Char(64),sourceHash).input('meta',sql.NVarChar(sql.MAX),JSON.stringify(meta)).input('raw',sql.NVarChar(sql.MAX),rawAds)
       .input('count',sql.Int,records.length).input('actor',sql.VarChar(50),user.Id).input('rev',sql.Int,row.ReplacementRevision+1)
       .query("INSERT dbo.PemsR13Captures(Id,TaskInstanceId,VersionId,SourceHash,MetaJson,RawAdsText,BrandCount,CreatedBy,TaskRevision) VALUES(@id,@task,@version,@hash,@meta,@raw,@count,@actor,@rev)");
     for(const x of records){
       const identity={reportKey:row.ProfileKey,sectionKey:'BRAND_DAILY',periodStartUtc:state.reportDate+'T00:00:00.000Z',periodEndUtc:state.reportDate+'T23:59:59.999Z'};
       // One stable canonical section per assigned brand/report day.
       const sourceAccountId='RETAILOPS_CANONICAL',identityHash=contracts.hash({kind:'REPORT_SECTION',sellerId:x.brand.sellerId,marketplace:x.brand.marketplace,sourceAccountId,identity});
       const prior=(await tx.request().input('task',sql.VarChar(50),row.Id).input('seller',sql.VarChar(50),x.brand.sellerId).input('hash',sql.Char(64),identityHash)
         .query("SELECT Id FROM dbo.PemsTaskBusinessItems WHERE TaskInstanceId=@task AND SellerId=@seller AND Kind='REPORT_SECTION' AND IdentityHash=@hash")).recordset[0];
       const item=prior?.Id||generateId();
       if(!prior)await tx.request().input('id',sql.VarChar(50),item).input('task',sql.VarChar(50),row.Id).input('seller',sql.VarChar(50),x.brand.sellerId).input('identity',sql.NVarChar(sql.MAX),JSON.stringify(identity)).input('hash',sql.Char(64),identityHash)
         .input('attrs',sql.NVarChar(sql.MAX),JSON.stringify({datasetId:'R13_DAILY_REPORT',datasetVersion:null,currency:'INR',measure:'ORDERED_REVENUE',metricValue:null,targetVersion:null,coverageStatus:'UNKNOWN',commentary:null})).input('actor',sql.VarChar(50),user.Id)
         .query("INSERT dbo.PemsTaskBusinessItems(Id,TaskInstanceId,SellerId,Marketplace,Kind,SourceAccountId,IdentityJson,IdentityHash,AttributesJson,CreatedBy,UpdatedBy) VALUES(@id,@task,@seller,'amazon.in','REPORT_SECTION','RETAILOPS_CANONICAL',@identity,@hash,@attrs,@actor,@actor)");
       await tx.request().input('id',sql.VarChar(50),x.id).input('capture',sql.VarChar(50),id).input('task',sql.VarChar(50),row.Id).input('brand',sql.VarChar(50),x.brand.id).input('item',sql.VarChar(50),item).input('json',sql.NVarChar(sql.MAX),JSON.stringify(x.data)).input('hash',sql.Char(64),x.hash)
         .query("INSERT dbo.PemsR13SourceRows(Id,CaptureId,TaskInstanceId,BrandId,BusinessItemId,SourceJson,SourceHash) VALUES(@id,@capture,@task,@brand,@item,@json,@hash)");
     }
     const revision=await advance(tx,row,user.Id,row.Status,'REPORT_CAPTURED',{captureId:id,sourceHash,brands:records.length});
     await revokeWrite(tx,sql,row.Id);return db.putReceipt(tx,'R13_CAPTURE',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,captureId:id,sourceHash,revision,brands:records.length});
   });
 }
 async function recordWallet({actorId,taskId,sellerId,requestId,expectedRevision,evidence}){
   const cmd=contracts.command({requestId,expectedRevision});
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user}=state;
     const b=getBrand(state,sellerId);if(state.row.ProfileKey!=='ADS_WALLET_REPORT')throw invalid('Wallet evidence belongs only to the advertising report variant.');const e=report.walletInput(evidence,b,state.reportDate,now());
     const receipt=await db.receipt(tx,'R13_WALLET',row.Id,user.Id,cmd,{sellerId,e});
     if(receipt.replay)return receipt.replay;
     if(row.ProfileKey!=='ADS_WALLET_REPORT'||row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)throw conflict('Current started wallet report revision required.');
     const events=await walletHistory(tx,state,b);
     if(events.length>=100||events.some(x=>x.data.receipt===e.receipt)||events.length&&Date.parse(events.at(-1).data.observedAtUtc)>Date.parse(e.observedAtUtc))throw invalid('Wallet receipt replay, chronology or history limit violation.');
     if(e.conversationId)await conversation(tx,b.sellerId,e.conversationId);
     await grantWrite(tx,sql,row.Id);
     const id=generateId();
     await tx.request().input('id',sql.VarChar(50),id).input('task',sql.VarChar(50),row.Id).input('brand',sql.VarChar(50),b.id).input('kind',sql.VarChar(20),e.kind).input('json',sql.NVarChar(sql.MAX),JSON.stringify(e))
       .input('hash',sql.Char(64),report.hash(e)).input('receipt',sql.Char(64),report.hash(e.receipt)).input('at',sql.DateTime2(3),new Date(e.observedAtUtc)).input('actor',sql.VarChar(50),user.Id).input('rev',sql.Int,row.ReplacementRevision+1)
       .query("INSERT dbo.PemsR13WalletEvents(Id,TaskInstanceId,BrandId,Kind,EventJson,EventHash,ReceiptHash,ObservedAtUtc,ActorId,TaskRevision) VALUES(@id,@task,@brand,@kind,@json,@hash,@receipt,@at,@actor,@rev)");
     const revision=await advance(tx,row,user.Id,row.Status,'REPORT_WALLET_EVIDENCE',{sellerId,kind:e.kind,eventId:id});
     await revokeWrite(tx,sql,row.Id);return db.putReceipt(tx,'R13_WALLET',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,revision,eventId:id,paymentPerformed:false});
   });
 }
 async function saveNarrative({actorId,taskId,captureId,sellerId,requestId,expectedRevision,input}){
   const cmd=contracts.command({requestId,expectedRevision});
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user,config}=state;
     const receipt=await db.receipt(tx,'R13_NARRATIVE',row.Id,user.Id,cmd,{captureId,sellerId,input});if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)throw conflict('Current started report revision required.');
     const b=getBrand(state,sellerId),capture=await captureHeader(tx,state);
     if(!capture||capture.id!==contracts.id(captureId))throw conflict('Review latest exact source capture.');
     const source=capture.rows.find(x=>x.brandId===b.id).data,events=await walletHistory(tx,state,b),wallet=walletOf(state,b,events,now());
     const data=report.narrative(input,source,wallet,config,now());await validateOwners(tx,state,b,data);
     const id=generateId();
     await grantWrite(tx,sql,row.Id);
     await tx.request().input('id',sql.VarChar(50),id).input('task',sql.VarChar(50),row.Id).input('brand',sql.VarChar(50),b.id).input('capture',sql.VarChar(50),capture.id)
       .input('json',sql.NVarChar(sql.MAX),JSON.stringify(data)).input('hash',sql.Char(64),report.hash(data)).input('wallet',sql.Char(64),report.hash(wallet))
       .input('actor',sql.VarChar(50),user.Id).input('rev',sql.Int,row.ReplacementRevision+1).query("INSERT dbo.PemsR13Narratives(Id,TaskInstanceId,BrandId,CaptureId,NarrativeJson,NarrativeHash,WalletStateHash,ActorId,TaskRevision) VALUES(@id,@task,@brand,@capture,@json,@hash,@wallet,@actor,@rev)");
     const revision=await advance(tx,row,user.Id,row.Status,'REPORT_NARRATIVE_SAVED',{sellerId,captureId:capture.id,narrativeId:id});
     await revokeWrite(tx,sql,row.Id);return db.putReceipt(tx,'R13_NARRATIVE',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,revision,narrativeId:id});
   });
 }
 async function list({actorId,mode='employee',page=1,limit=25}){
   const p=pagination(page,limit);
   if(!['employee','review','management'].includes(mode)||p.limit>50)
     throw invalid('Invalid Report task list mode or page size.');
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
       "JOIN dbo.PemsR13ReportPolicies pol ON pol.VersionId=t.ReplacementVersionId "+
       "WHERE "+scope+" ORDER BY t.DueDate,t.Id "+
       "OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
     )).recordset;
     const tasks=[];
     for(const ref of ids){
       try{
         const {row,portfolio,reportDate}=await authorized(tx,user.Id,ref.Id,
           mode==='review'?'review':'view');
         tasks.push({id:row.Id,title:row.Title,status:row.Status,profileKey:row.ProfileKey,
           revision:row.ReplacementRevision,assignedTo:row.AssignedTo,
           reviewerId:row.ReviewerId,dueAtUtc:row.DueDate,sellers:portfolio.length,reportDate});
       }catch(e){if(![403,404].includes(e.status))throw e;}
     }
     return {tasks,pagination:{page:p.page,limit:p.limit,hasMore:ids.length===p.limit}};
   });
 }


 async function draftBrands(tx,state,capture){
   const result=[],at=now();
   for(const b of state.brands){
     const source=capture?.rows.find(x=>x.brandId===b.id)||null;
     const walletEvents=await walletHistory(tx,state,b),wallet=walletOf(state,b,walletEvents,at),narrative=await latestNarrative(tx,b);
     const current=!!source&&!!narrative&&narrative.captureId===capture.id&&narrative.walletHash===report.hash(wallet);
     const readiness=source?report.readiness(source.data,wallet,current?narrative.data:null,state.config,at):{exceptions:['SOURCE_NOT_CAPTURED'],incomplete:['SOURCE_NOT_CAPTURED'],accounted:false,ready:false,status:'BLOCKED'};
     result.push({brand:b,source,wallet,walletEvents,narrative,narrativeCurrent:current,readiness});
   }
   return result;
 }
 async function submissionHeader(tx,state){
   const x=(await tx.request().input('task',sql.VarChar(50),state.row.Id).query(
     "SELECT TOP(1) Id,VersionId,TaskRevision,SnapshotJson,SnapshotHash,SubmittedBy,SubmittedAtUtc FROM dbo.PemsR13Submissions WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC")).recordset[0];
   if(!x)return null;const manifest=JSON.parse(x.SnapshotJson);
   if(x.VersionId!==state.row.ReplacementVersionId||report.hash(manifest)!==x.SnapshotHash||manifest.profileKey!==state.row.ProfileKey||manifest.reportDate!==state.reportDate||!Array.isArray(manifest.brands)||manifest.brands.length!==state.brands.length)throw conflict('Immutable report submission identity changed.');
   return {id:x.Id,revision:x.TaskRevision,hash:x.SnapshotHash,submittedBy:x.SubmittedBy,submittedAtUtc:x.SubmittedAtUtc,manifest};
 }
 async function deliveryHistory(tx,artifactId){
   const records=(await tx.request().input('id',sql.VarChar(50),artifactId).query(
     "SELECT TOP(101) Id,SequenceNumber,Kind,EventJson,EventHash,ActorId,CreatedAtUtc FROM dbo.PemsR13DeliveryEvents WHERE ArtifactId=@id ORDER BY SequenceNumber")).recordset;
   if(records.length>100)throw conflict('Delivery history exceeds reviewed bound.');
   return records.map((r,i)=>{const data=JSON.parse(r.EventJson);if(r.SequenceNumber!==i+1||data.kind!==r.Kind||report.hash(data)!==r.EventHash)throw conflict('Immutable delivery evidence changed.');return {id:r.Id,sequence:r.SequenceNumber,data,actorId:r.ActorId,recordedAtUtc:r.CreatedAtUtc};});
 }
 async function sealedBrands(tx,state,submission){
   const m=submission.manifest,capture=await captureHeader(tx,state,m.captureId);
   if(capture.hash!==m.captureHash)throw conflict('Sealed report source capture hash changed.');
   const records=(await tx.request().input('id',sql.VarChar(50),submission.id).query(
     "SELECT Id,BrandId,ArtifactHash,FileName,Html FROM dbo.PemsR13Artifacts WHERE SubmissionId=@id")).recordset;
   if(records.length!==state.brands.length)throw conflict('Sealed report artifacts do not cover every assigned brand.');
   const result=[];
   for(const b of state.brands){
     const item=m.brands.find(x=>x.brandId===b.id),source=capture.rows.find(x=>x.brandId===b.id);
     if(!item||item.sourceHash!==source.hash||item.destinationHash!==b.destinationHash)throw conflict('Sealed report brand scope changed.');
     const walletEvents=await walletHistory(tx,state,b,m.evidenceRevision);
     if(report.hash(walletEvents.map(x=>({id:x.id,hash:x.hash})))!==report.hash(item.walletEvents))throw conflict('Sealed wallet observations changed.');
     const wallet=walletOf(state,b,walletEvents,m.sealedAtUtc);
     if(report.hash(wallet)!==item.walletHash)throw conflict('Sealed wallet state changed.');
     const narrative=await latestNarrative(tx,b,item.narrativeId);
     if(!narrative||narrative.captureId!==capture.id||narrative.hash!==item.narrativeHash||narrative.walletHash!==item.walletHash)throw conflict('Sealed report narrative changed.');
     const a=records.find(x=>x.BrandId===b.id);
     if(!a||a.Id!==item.artifactId||a.ArtifactHash!==item.artifactHash||report.bytesHash(a.Html)!==a.ArtifactHash)throw conflict('Sealed printable artifact changed.');
     const delivery=await deliveryHistory(tx,a.Id);
     result.push({brand:b,source,wallet,walletEvents,narrative,narrativeCurrent:true,readiness:item.readiness,artifact:{id:a.Id,hash:a.ArtifactHash,fileName:a.FileName},delivery,deliveryState:!b.destinationId?'NO_DESTINATION':delivery.at(-1)?.data.kind||'NOT_ATTEMPTED'});
   }
   return {capture,brands:result};
 }
 async function approvalRecord(tx,state,submissionId){
   return (await tx.request().input('task',sql.VarChar(50),state.row.Id).input('id',sql.VarChar(50),submissionId).query(
     "SELECT Id,Decision,ReviewerId,ReviewedAtUtc,Feedback FROM dbo.PemsR13Reviews WHERE TaskInstanceId=@task AND SubmissionId=@id")).recordset[0]||null;
 }
 async function superseded(tx,taskId){
   return !!(await tx.request().input('task',sql.VarChar(50),taskId).query("SELECT TOP(1) a.TaskInstanceId FROM dbo.PemsR13Assignments a JOIN dbo.PemsTaskInstances t ON t.Id=a.TaskInstanceId WHERE a.CorrectionOfTaskId=@task AND t.Status='APPROVED'")).recordset[0];
 }
 function ensureStarted(row,rev){if(row.ReplacementRevision!==rev||row.Status!=='IN_PROGRESS')throw conflict('Current started report revision required.');}
 async function workspace({actorId,taskId,captureId=null}){
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view'),{row,config}=state;
     const submission=await submissionHeader(tx,state);
     const sealed=['SUBMITTED','APPROVED'].includes(row.Status);
     if(sealed&&(!submission||captureId&&captureId!==submission.manifest.captureId))throw conflict('Review and approved work must use exact sealed report source.');
     const data=sealed?await sealedBrands(tx,state,submission):null;
     const capture=data?.capture||await captureHeader(tx,state,captureId),brands=data?.brands||await draftBrands(tx,state,capture);
     const histories=(await tx.request().input('task',sql.VarChar(50),row.Id).query("SELECT TOP(20) Id id,SourceHash hash,TaskRevision revision,CapturedAtUtc capturedAtUtc FROM dbo.PemsR13Captures WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC")).recordset;
     const submissionHistory=(await tx.request().input('task',sql.VarChar(50),row.Id).query("SELECT TOP(20) s.Id id,s.SnapshotHash hash,s.TaskRevision revision,s.SubmittedAtUtc submittedAtUtc,r.Decision reviewDecision,r.Feedback feedback FROM dbo.PemsR13Submissions s LEFT JOIN dbo.PemsR13Reviews r ON r.SubmissionId=s.Id WHERE s.TaskInstanceId=@task ORDER BY s.TaskRevision DESC")).recordset;
     const replaced=await superseded(tx,row.Id);
     const review=submission?await approvalRecord(tx,state,submission.id):null;
     const isApproved=sealed&&row.Status==='APPROVED'&&review?.Decision==='APPROVE_WORK';
     const routes=brands.filter(b=>b.brand.destinationId);
     return {task:{id:row.Id,title:row.Title,status:row.Status,profileKey:row.ProfileKey,revision:row.ReplacementRevision,assignedTo:row.AssignedTo,reviewerId:row.ReviewerId,dueAtUtc:row.DueDate},config,reportDate:state.reportDate,correctionOfTaskId:state.correctionOfTaskId,
       capture:capture?{id:capture.id,hash:capture.hash,meta:capture.meta,revision:capture.revision,latest:histories[0]?.id===capture.id}:null,history:histories,submissionHistory,brands,
       readiness:{total:brands.length,ready:brands.filter(b=>b.readiness.ready).length,complete:brands.length>0&&brands.every(b=>b.readiness.ready)},
       submission:sealed?{id:submission.id,revision:submission.revision,hash:submission.hash,submittedAtUtc:submission.submittedAtUtc,reviewDecision:review?.Decision??null,reviewFeedback:review?.Feedback??null}:null,
       distribution:{required:config.distributionRequired,approved:isApproved,artifactCount:brands.filter(x=>x.artifact).length,confirmed:routes.filter(x=>x.deliveryState==='CONFIRMED_MANUAL').length,total:routes.length,
         status:replaced?'SUPERSEDED':!isApproved?'NOT_APPROVED':!routes.length?'NO_DESTINATIONS':routes.every(x=>x.deliveryState==='CONFIRMED_MANUAL')?'MANUAL_DELIVERY_CONFIRMED':'PENDING_DELIVERY',automatedDelivery:false},externalVerification:false};
   });
 }
 async function command({actorId,taskId,requestId,expectedRevision,action}){
   const cmd=contracts.command({requestId,expectedRevision}),moves={ACCEPT:['ASSIGNED','ACCEPTED'],START:['ACCEPTED','IN_PROGRESS'],RESTART_REWORK:['REWORK','IN_PROGRESS'],SUBMIT:['IN_PROGRESS','SUBMITTED']};
   if(!Object.hasOwn(moves,action))throw invalid('Unsupported daily report command.');
   return transaction(action==='SUBMIT'?'admit':'write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user,config}=state;
     const receipt=await db.receipt(tx,'R13_COMMAND',row.Id,user.Id,cmd,{action});if(receipt.replay)return receipt.replay;
     if(row.ReplacementRevision!==expectedRevision||row.Status!==moves[action][0])throw conflict('Report revision or state changed.');
     let manifest=null,files=[],submissionId=null;
     if(action==='SUBMIT'){
        await requireSharedMinimum(tx,sql,row);
       const capture=await captureHeader(tx,state);if(!capture)throw invalid('Capture the approved source period for every brand first.');
       const sealedAtUtc=now(),draft=await draftBrands(tx,state,capture);
       if(draft.some(b=>!b.narrativeCurrent||!b.readiness.ready))throw invalid('Every brand requires current source, wallet where applicable, reviewed narrative and accounted exceptions under the published policy.');
       const last=(await tx.request().input('task',sql.VarChar(50),row.Id).query("SELECT TOP(1) TaskRevision FROM dbo.PemsR13Reviews WHERE TaskInstanceId=@task AND Decision='RETURN_REWORK' ORDER BY TaskRevision DESC")).recordset[0];
       if(last&&capture.revision<=last.TaskRevision&&!draft.some(x=>x.narrative.revision>last.TaskRevision||x.walletEvents.some(e=>e.revision>last.TaskRevision)))throw conflict('Returned work requires new attributable evidence.');
       for(const x of draft){
         if(config.distributionRequired&&!x.brand.destinationId)throw invalid('Missing required approved brand destination.');
         if(x.brand.destinationId)await currentDestination(tx,x.brand);
         await validateOwners(tx,state,x.brand,x.narrative.data);
         // Recompute the wallet/exception state at the exact seal instant.
         const wallet=walletOf(state,x.brand,x.walletEvents,sealedAtUtc),readiness=report.readiness(x.source.data,wallet,x.narrative.data,config,sealedAtUtc);
         if(!readiness.ready||report.hash(wallet)!==x.narrative.walletHash)throw conflict('Wallet observation or follow-up state changed before sealing; reconfirm report narrative.');
         const file=artifact.build({source:x.source.data,wallet,narrative:x.narrative.data,readiness,profileKey:row.ProfileKey,reportDate:state.reportDate,captureHash:capture.hash,revision:row.ReplacementRevision+1});
         if(Buffer.byteLength(file.html,'utf16le')>2000000)throw invalid('Printable report exceeds reviewed artifact capacity.');
         files.push({id:generateId(),brand:x.brand,...file,sourceHash:x.source.hash,narrativeId:x.narrative.id,narrativeHash:x.narrative.hash,walletHash:report.hash(wallet),walletEvents:x.walletEvents.map(e=>({id:e.id,hash:e.hash})),readiness});
       }
       manifest={profileKey:row.ProfileKey,reportDate:state.reportDate,captureId:capture.id,captureHash:capture.hash,evidenceRevision:row.ReplacementRevision,sealedAtUtc,
         brands:files.map(x=>({brandId:x.brand.id,sellerId:x.brand.sellerId,sourceHash:x.sourceHash,narrativeId:x.narrativeId,narrativeHash:x.narrativeHash,walletHash:x.walletHash,walletEvents:x.walletEvents,destinationHash:x.brand.destinationHash,artifactId:x.id,artifactHash:x.hash,readiness:x.readiness}))};
       submissionId=generateId();
     }
     await grantWrite(tx,sql,row.Id);
     const revision=await advance(tx,row,user.Id,moves[action][1],action);
     if(manifest){
       await tx.request().input('id',sql.VarChar(50),submissionId).input('task',sql.VarChar(50),row.Id).input('version',sql.VarChar(50),row.ReplacementVersionId).input('rev',sql.Int,revision)
         .input('json',sql.NVarChar(sql.MAX),JSON.stringify(manifest)).input('hash',sql.Char(64),report.hash(manifest)).input('actor',sql.VarChar(50),user.Id)
         .query("INSERT dbo.PemsR13Submissions(Id,TaskInstanceId,VersionId,TaskRevision,SnapshotJson,SnapshotHash,SubmittedBy) VALUES(@id,@task,@version,@rev,@json,@hash,@actor)");
       for(const x of files)await tx.request().input('id',sql.VarChar(50),x.id).input('task',sql.VarChar(50),row.Id).input('submission',sql.VarChar(50),submissionId).input('brand',sql.VarChar(50),x.brand.id)
         .input('hash',sql.Char(64),x.hash).input('html',sql.NVarChar(sql.MAX),x.html).input('name',sql.NVarChar(200),x.fileName).input('actor',sql.VarChar(50),user.Id)
         .query("INSERT dbo.PemsR13Artifacts(Id,TaskInstanceId,SubmissionId,BrandId,ArtifactHash,Html,FileName,CreatedBy) VALUES(@id,@task,@submission,@brand,@hash,@html,@name,@actor)");
     }
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R13_COMMAND',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,status:moves[action][1],revision,submissionId,artifactCount:files.length,deliveryConfirmed:false});
   });
 }
 async function review({actorId,taskId,requestId,expectedRevision,submissionId,decision,feedback=null}){
   const cmd=contracts.command({requestId,expectedRevision});submissionId=contracts.id(submissionId);
   if(!['APPROVE_WORK','RETURN_REWORK'].includes(decision)||feedback!=null&&(typeof feedback!=='string'||feedback.length>1500)||decision==='RETURN_REWORK'&&(typeof feedback!=='string'||feedback.trim().length<8))throw invalid('Independent report review needs approval or reasoned rework.');
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'review'),{row,user}=state;
     const receipt=await db.receipt(tx,'R13_REVIEW',row.Id,user.Id,cmd,{submissionId,decision,feedback});if(receipt.replay)return receipt.replay;
     if(row.Status!=='SUBMITTED'||row.ReplacementRevision!==expectedRevision)throw conflict('Current sealed report revision required.');
     const submission=await submissionHeader(tx,state);
     if(!submission||submission.id!==submissionId)throw conflict('Review exact latest immutable report submission.');
     await sealedBrands(tx,state,submission);
     await grantWrite(tx,sql,row.Id);
     const next=decision==='APPROVE_WORK'?'APPROVED':'REWORK',revision=await advance(tx,row,user.Id,next,decision,{submissionId,reportApproved:next==='APPROVED',deliveryConfirmed:false});
     const id=generateId();
     await tx.request().input('id',sql.VarChar(50),id).input('task',sql.VarChar(50),row.Id).input('submission',sql.VarChar(50),submissionId).input('revision',sql.Int,revision)
       .input('reviewer',sql.VarChar(50),user.Id).input('decision',sql.VarChar(20),decision).input('feedback',sql.NVarChar(1500),feedback?.trim()||null)
       .query("INSERT dbo.PemsR13Reviews(Id,TaskInstanceId,SubmissionId,TaskRevision,ReviewerId,Decision,Feedback) VALUES(@id,@task,@submission,@revision,@reviewer,@decision,@feedback)");
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R13_REVIEW',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,status:next,revision,reviewId:id,reportApproved:next==='APPROVED',deliveryConfirmed:false});
   });
 }
 function exportPermissions(user,config){assertCapability(user,'gms_tracker_export');if(config.profileKey==='ADS_WALLET_REPORT')assertCapability(user,'adsreport_export');}
 async function approvedArtifact(tx,state,artifactId){
   if(state.row.Status!=='APPROVED')throw conflict('Only independently approved report artifacts may be shared.');
   const submission=await submissionHeader(tx,state);
   if(!submission)throw conflict('No sealed report artifact.');
   const approval=await approvalRecord(tx,state,submission.id);
   if(approval?.Decision!=='APPROVE_WORK')throw conflict('Report artifact lacks independent approval.');
   const m=submission.manifest.brands.find(x=>x.artifactId===contracts.id(artifactId));
   if(!m)throw missing('Artifact is not in exact approved report manifest.');
   const brand=state.brands.find(b=>b.id===m.brandId);
   if(!brand||brand.destinationHash!==m.destinationHash)throw conflict('Approved artifact destination scope changed.');
   const a=(await tx.request().input('id',sql.VarChar(50),artifactId).input('task',sql.VarChar(50),state.row.Id).input('submission',sql.VarChar(50),submission.id).query("SELECT Id,BrandId,ArtifactHash,Html,FileName FROM dbo.PemsR13Artifacts WHERE Id=@id AND TaskInstanceId=@task AND SubmissionId=@submission")).recordset[0];
   if(!a||a.BrandId!==brand.id||a.ArtifactHash!==m.artifactHash||report.bytesHash(a.Html)!==a.ArtifactHash)throw conflict('Approved artifact identity or exact bytes changed.');
   if(await superseded(tx,state.row.Id))throw conflict('This report has an approved correction; share only the latest approved report.');
   if(brand.destinationId)await currentDestination(tx,brand);
   return {a,brand,approval,submission};
 }
 async function exportArtifact({actorId,taskId,artifactId}){
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view');exportPermissions(state.user,state.config);
     const {a}=await approvedArtifact(tx,state,artifactId);
     return {fileName:a.FileName,mediaType:'text/html;charset=utf-8',html:a.Html,artifactHash:a.ArtifactHash,deliveryConfirmed:false};
   });
 }
 async function recordDelivery({actorId,taskId,artifactId,requestId,expectedRevision,evidence}){
   // expectedRevision is the per-artifact sequence, NOT the terminal task revision.
   const cmd=contracts.command({requestId,expectedRevision});
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user}=state;exportPermissions(user,state.config);
     const receipt=await db.receipt(tx,'R13_DELIVERY',contracts.id(artifactId),user.Id,cmd,{taskId:row.Id,evidence});if(receipt.replay){await approvedArtifact(tx,state,artifactId);return receipt.replay;}
     const {a,brand,approval}=await approvedArtifact(tx,state,artifactId);
     await currentDestination(tx,brand);
     const history=await deliveryHistory(tx,a.Id),prior=history.at(-1);
     if((prior?.sequence??0)!==expectedRevision||history.length>=100)throw conflict('Refresh current artifact delivery history.');
     const data=report.deliveryInput(evidence,prior?.data??null,new Date(approval.ReviewedAtUtc).toISOString(),now());
     if(data.artifactHash!==a.ArtifactHash||data.destinationId!==brand.destinationId||history.some(e=>e.data.receipt===data.receipt))throw invalid('Exact artifact, reviewed destination and unique delivery receipt required.');
     const id=generateId(),sequence=expectedRevision+1;
     await grantWrite(tx,sql,row.Id);
     await tx.request().input('id',sql.VarChar(50),id).input('task',sql.VarChar(50),row.Id).input('artifact',sql.VarChar(50),a.Id).input('destination',sql.VarChar(50),brand.destinationId)
       .input('sequence',sql.Int,sequence).input('kind',sql.VarChar(20),data.kind).input('json',sql.NVarChar(sql.MAX),JSON.stringify(data)).input('hash',sql.Char(64),report.hash(data)).input('receipt',sql.Char(64),report.hash(data.receipt)).input('actor',sql.VarChar(50),user.Id)
       .query("INSERT dbo.PemsR13DeliveryEvents(Id,TaskInstanceId,ArtifactId,DestinationId,SequenceNumber,Kind,EventJson,EventHash,ReceiptHash,ActorId) VALUES(@id,@task,@artifact,@destination,@sequence,@kind,@json,@hash,@receipt,@actor)");
     await db.audit(tx,{kind:'TASK',resourceId:row.Id,taskId:row.Id,actorId:user.Id,action:'R13_DELIVERY_'+data.kind,details:{artifactId:a.Id,sequence,eventId:id,manualEvidence:true}});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R13_DELIVERY',a.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,artifactId:a.Id,sequence,eventId:id,status:data.kind,manualDeliveryConfirmed:data.kind==='CONFIRMED_MANUAL',independentlyVerified:false});
   });
 }
 return {status,publish,publishedPolicy,assign,destinations,list,workspace,capture,recordWallet,saveNarrative,command,review,exportArtifact,recordDelivery};
}
let live;
function service(){if(!live){const db=require('../../database/db');live=makeReportR13({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});}return live;}
const METHODS=['status','publish','publishedPolicy','assign','destinations','list','workspace','capture','recordWallet','saveNarrative','command','review','exportArtifact','recordDelivery'];
module.exports={enabled,makeReportR13,...Object.fromEntries(METHODS.map(k=>[k,args=>service()[k](args)]))};

