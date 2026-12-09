'use strict';
const routingPolicy=require('./r25RoutingPolicy');
const r25Scope=require('./r25Scope');
const {requireSharedMinimum}=require('./evidenceStorage');
const {assertAssignmentRouting}=require('./assignmentRouting');
const {assertAdmissionContext}=require('./r18AdmissionContext');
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
   if(user.Id===row.ReviewerId&&user.Id!==row.AssignedTo&&(mode==='review'||!(security.globalUser(user)&&require('./currentAccess').grant(user,'tasks_manage'))))await r25Scope.assertSupervisor(tx,sql,row.AssignedTo,user.Id);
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
        !routingPolicy.valid(p)||p.review?.mode!=='HUMAN'||
        (!routingPolicy.dynamic(p)&&!p.review?.reviewerId)||p.completion?.mode!=='MONITORING_DISPOSITION')
       throw invalid('DF task must use explicit manual admission and independent human review.');
     const actual=[...new Set([config.primarySource,config.fallbackSource,
       ...config.sourceProvenances])].sort();
     if(JSON.stringify(actual)!==
        JSON.stringify([...(p.sources?.allowedSourceKeys||[])].sort()))
       throw invalid('DF external sources differ from reviewed template definition.');
     if(p.escalation?.fallbackQueue!==config.fallbackQueue)
       throw invalid('DF exception queue must match the reviewed canonical definition.');
     if(routingPolicy.dynamic(p)){await r25Scope.schema(tx,sql);}else{
      const reviewer=await actor(tx,p.review.reviewerId);
     assertCapability(reviewer,'tasks_approve');
     if(p.assignment.assigneeIds?.includes(reviewer.Id))
       throw invalid('Independent DF reviewer cannot also be the worker.');
     for(const id of p.assignment.assigneeIds||[]){
       const employee=await actor(tx,id);assertCapability(employee,'tasks_execute');
     }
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
 async function assign({actorId,versionId,requestId,expectedRevision,
   assigneeId,reviewerId,sellerIds:chosen,dueAtUtc}, scheduled=null){
    assertAdmissionContext(scheduled,requestId,chosen);
   const cmd=contracts.command({requestId,expectedRevision});
   if(expectedRevision!==0)throw invalid('New case or seller inbox assignments start at revision zero.');
   versionId=contracts.id(versionId);
   assigneeId=contracts.id(assigneeId);
   reviewerId=contracts.id(reviewerId);
   chosen=sellers(chosen);
   const due=contracts.utc(dueAtUtc);
   if(Date.parse(due)<=Date.parse(now()))throw invalid('DF order assignment due time must be in the future.');
   if(assigneeId===reviewerId)throw invalid('The independent reviewer must differ from the employee.');
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,definition:d}=await version(tx,versionId,true);
     if(v.Status!=='PUBLISHED'||v.IsActive||v.AutoAssign||v.RetiredAt)
       throw conflict('Only an inactive published reviewed DF order template can be assigned.');
     if(!routingPolicy.matches(d.policy,assigneeId,reviewerId)||
       d.policy.schedule.frequency!=='MANUAL')
       throw conflict('Employee, reviewer and cadence differ from published DF order version.');
     const {policyHash}=await pinnedPolicy(tx,v.Id);
     const receipt=await db.receipt(tx,'R9_ASSIGN',v.TemplateId,manager.Id,cmd,{
       versionId,assigneeId,reviewerId,sellerIds:chosen,dueAtUtc:due});
     const worker=await actor(tx,assigneeId),reviewer=await actor(tx,reviewerId);
     assertCapability(worker,'tasks_execute');assertCapability(reviewer,'tasks_approve');
     const sellers=(await tx.request().input('ids',sql.NVarChar(sql.MAX),
       JSON.stringify(chosen)).query(
       "SELECT s.Id,s.Name,s.Marketplace,s.IsActive FROM dbo.Sellers s "+
       "JOIN OPENJSON(@ids) x ON x.value=s.Id ORDER BY s.Id"
     )).recordset;
     if(sellers.length!==chosen.length||sellers.some(s=>!s.IsActive))
       throw forbidden();
     for(const actor of [manager,worker,reviewer])
       access.assertPortfolio(actor,sellers,{active:true});
     await assertAssignmentRouting(tx,sql,assigneeId,reviewerId,chosen);
      if(receipt.replay)return receipt.replay;
     // Manual occurrence identity uses actual admission wall time rather than
     // a frozen verification/test clock. SQL requires a unique occurrence
     // per template, millisecond and assignee, even for repeated manual work.
     const taskId=generateId(),at=scheduled?new Date(scheduled.atUtc):new Date();
     const view=JSON.stringify({r4Renderer:d.profileKey+'_V1',schemaVersion:1,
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
         'Documented direct fulfilment order, label, packing and manifest evidence')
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
     return db.putReceipt(tx,'R9_ASSIGN',v.TemplateId,manager.Id,cmd,receipt.payloadHash,{
       id:taskId,status:'ASSIGNED',profileKey:d.profileKey,versionId:v.Id,revision,
       sellers:chosen.length
     }, scheduled?.tx);
   });
 }

 async function importOrders({actorId,taskId,requestId,expectedRevision,orders}){
   const command=contracts.command({requestId,expectedRevision});
   if(!Array.isArray(orders)||!orders.length||orders.length>200)
     throw invalid('Record 1 to 200 external DF shipment identities.');
   const entries=orders.map(df.order);
   const identities=new Set(entries.map(x=>[
     x.sellerId,x.marketplace,x.sourceAccountId,
     x.externalOrderId,x.shipmentId].join('\x1f')));
   if(identities.size!==entries.length)
     throw invalid('An imported batch repeats the same seller/order/shipment identity.');
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute');
     const {user,row,config}=state;
     // A valid same-request replay returns its original result even though a
     // successful import already advanced the task revision. Authorization
     // and payload hash are still checked before replaying.
     const receipt=await db.receipt(tx,'R9_IMPORT',row.Id,user.Id,command,{entries});
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)
       throw conflict('Start DF operations before admitting orders into this task.');
     if(entries.some(x=>!config.sourceProvenances.includes(x.sourceProvenance)))
       throw invalid('Source evidence provenance not approved by the DF template.');
     for(const x of entries){
       sellerScope(state,x.sellerId,x.marketplace);
       if(Date.parse(x.observedAtUtc)>Date.parse(now()))
         throw invalid('DF order source observation cannot occur in the future.');
     }
     const base=(await tx.request().input('rows',sql.NVarChar(sql.MAX),
       JSON.stringify(entries)).query(
       "SELECT o.* FROM dbo.PemsR9Orders o WITH(UPDLOCK,HOLDLOCK) "+
       "JOIN OPENJSON(@rows) WITH("+
       "SellerId varchar(50) '$.sellerId',Marketplace varchar(50) '$.marketplace',"+
       "SourceAccountId nvarchar(100) '$.sourceAccountId',"+
       "ExternalOrderId nvarchar(120) '$.externalOrderId',"+
       "ShipmentId nvarchar(120) '$.shipmentId') x "+
       "ON o.SellerId=x.SellerId AND o.Marketplace=x.Marketplace "+
       "AND o.SourceAccountId=x.SourceAccountId COLLATE Latin1_General_100_BIN2 "+
       "AND o.ExternalOrderId=x.ExternalOrderId COLLATE Latin1_General_100_BIN2 "+
       "AND o.ShipmentId=x.ShipmentId COLLATE Latin1_General_100_BIN2"
     )).recordset;
     const results=[];
     await grantWrite(tx,sql,row.Id);
     for(const x of entries){
       const prior=base.find(o=>o.SellerId===x.sellerId&&
         o.Marketplace===security.market(x.marketplace)&&
         o.SourceAccountId===x.sourceAccountId&&
         o.ExternalOrderId===x.externalOrderId&&o.ShipmentId===x.shipmentId);
       if(prior&&(
         prior.WarehouseId!==x.warehouseId||prior.Carrier!==x.carrier||
         prior.SourcePath!==x.sourcePath))
         throw conflict('An existing exact shipment has a different warehouse, carrier or source path.');
       const orderId=prior?.Id||generateId();
       if(!prior){
         await tx.request().input('id',sql.VarChar(50),orderId)
           .input('seller',sql.VarChar(50),x.sellerId)
           .input('market',sql.VarChar(50),security.market(x.marketplace))
           .input('account',sql.NVarChar(100),x.sourceAccountId)
           .input('order',sql.NVarChar(120),x.externalOrderId)
           .input('shipment',sql.NVarChar(120),x.shipmentId)
           .input('warehouse',sql.NVarChar(100),x.warehouseId)
           .input('carrier',sql.NVarChar(100),x.carrier)
           .input('source',sql.VarChar(25),x.sourcePath)
           .input('reason',sql.NVarChar(1200),x.fallbackReason)
           .input('printer',sql.Bit,x.printerReady)
           .input('qz',sql.Bit,x.qzTrayReady)
           .input('observed',sql.DateTime2(3),new Date(x.observedAtUtc))
           .input('due',sql.DateTime2(3),new Date(x.processingDueAtUtc))
           .input('receipt',sql.NVarChar(200),x.sourceReceipt)
           .input('provenance',sql.VarChar(35),x.sourceProvenance)
           .input('actor',sql.VarChar(50),user.Id).query(
           "INSERT dbo.PemsR9Orders(Id,SellerId,Marketplace,SourceAccountId,"+
           "ExternalOrderId,ShipmentId,WarehouseId,Carrier,SourcePath,FallbackReason,"+
           "PrinterReady,QzTrayReady,ObservedAtUtc,ProcessingDueAtUtc,"+
           "SourceReceipt,SourceProvenance,CreatedBy) "+
           "VALUES(@id,@seller,@market,@account,@order,@shipment,@warehouse,"+
           "@carrier,@source,@reason,@printer,@qz,@observed,@due,@receipt,"+
           "@provenance,@actor)"
         );
       }
       const existing=(await tx.request().input('task',sql.VarChar(50),row.Id)
         .input('order',sql.VarChar(50),orderId).query(
         "SELECT TOP(1) Id FROM dbo.PemsR9TaskBindings WITH(UPDLOCK,HOLDLOCK) "+
         "WHERE TaskInstanceId=@task AND OrderId=@order"
       )).recordset[0];
       let bindingId=existing?.Id;
       if(!bindingId){
         bindingId=generateId();
         const identity={sellerId:x.sellerId,
           marketplace:security.market(x.marketplace),account:x.sourceAccountId,
           order:x.externalOrderId,shipment:x.shipmentId};
         const attrs={warehouseId:x.warehouseId,carrier:x.carrier,
           sourcePath:x.sourcePath,sourceReceipt:x.sourceReceipt,
           observedAtUtc:x.observedAtUtc,processingDueAtUtc:x.processingDueAtUtc,
           fallbackReason:x.fallbackReason,printerReady:x.printerReady,
           qzTrayReady:x.qzTrayReady,orderId};
         await tx.request().input('id',sql.VarChar(50),bindingId)
           .input('task',sql.VarChar(50),row.Id)
           .input('seller',sql.VarChar(50),x.sellerId)
           .input('market',sql.VarChar(50),security.market(x.marketplace))
           .input('account',sql.NVarChar(100),x.sourceAccountId)
           .input('identity',sql.NVarChar(sql.MAX),JSON.stringify(identity))
           .input('hash',sql.Char(64),df.hash(identity))
           .input('attrs',sql.NVarChar(sql.MAX),JSON.stringify(attrs))
           .input('actor',sql.VarChar(50),user.Id).query(
           "INSERT dbo.PemsTaskBusinessItems(Id,TaskInstanceId,SellerId,Marketplace,"+
           "Kind,SourceAccountId,IdentityJson,IdentityHash,AttributesJson,CreatedBy,UpdatedBy) "+
           "VALUES(@id,@task,@seller,@market,'ORDER_SHIPMENT',@account,"+
           "@identity,@hash,@attrs,@actor,@actor)"
         );
         await tx.request().input('id',sql.VarChar(50),bindingId)
           .input('task',sql.VarChar(50),row.Id)
           .input('order',sql.VarChar(50),orderId)
           .input('seller',sql.VarChar(50),x.sellerId)
           .input('market',sql.VarChar(50),security.market(x.marketplace))
           .input('actor',sql.VarChar(50),user.Id).query(
           "INSERT dbo.PemsR9TaskBindings(Id,TaskInstanceId,OrderId,SellerId,"+
           "Marketplace,CreatedBy) VALUES(@id,@task,@order,@seller,@market,@actor)"
         );
       }
       results.push({orderId,bindingId,reused:Boolean(prior),
         alreadyInTask:Boolean(existing),sourcePath:x.sourcePath});
     }
     const revision=await advance(tx,row,user.Id,row.Status,'DF_ORDERS_REGISTERED',{
       count:results.length,reused:results.filter(x=>x.reused).length,
       sourcePaths:[...new Set(entries.map(x=>x.sourcePath))],
       sourceFeedAuthenticated:false});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R9_IMPORT',row.Id,user.Id,command,receipt.payloadHash,{
       taskId:row.Id,revision,records:results,registered:results.length,
       sourceFeedAuthenticated:false,labelsDownloaded:0
     });
   });
 }
 async function findExisting({actorId,taskId,sellerId,marketplace,sourceAccountId,
   externalOrderId,shipmentId}){
   sellerId=contracts.id(sellerId);
   marketplace=df.txt(marketplace,'marketplace',1,50);
   sourceAccountId=df.txt(sourceAccountId,'source account',1,100);
   externalOrderId=df.txt(externalOrderId,'external order',1,120);
   shipmentId=df.txt(shipmentId,'shipment',1,120);
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view');
     sellerScope(state,sellerId,marketplace);
     const found=(await tx.request().input('seller',sql.VarChar(50),sellerId)
       .input('market',sql.VarChar(50),security.market(marketplace))
       .input('account',sql.NVarChar(100),sourceAccountId)
       .input('order',sql.NVarChar(120),externalOrderId)
       .input('shipment',sql.NVarChar(120),shipmentId).query(
       "SELECT TOP(1) Id id,WarehouseId warehouseId,Carrier carrier,"+
       "SourcePath sourcePath,ProcessingDueAtUtc processingDueAtUtc "+
       "FROM dbo.PemsR9Orders WHERE SellerId=@seller AND Marketplace=@market "+
       "AND SourceAccountId=@account AND ExternalOrderId=@order AND ShipmentId=@shipment"
     )).recordset[0]||null;
     return {found:Boolean(found),order:found,
       exactSellerScope:true,shippingLabelAvailable:false};
   });
 }

 async function orderInTask(tx,state,orderId){
   const o=(await tx.request().input('task',sql.VarChar(50),state.row.Id)
     .input('order',sql.VarChar(50),contracts.id(orderId)).query(
     "SELECT o.*,b.Id bindingId FROM dbo.PemsR9Orders o "+
     "JOIN dbo.PemsR9TaskBindings b ON b.OrderId=o.Id "+
     "WHERE o.Id=@order AND b.TaskInstanceId=@task"
   )).recordset[0];
   if(!o)throw missing('Exact DF shipment is not assigned to this task.');
   sellerScope(state,o.SellerId,o.Marketplace);
   return o;
 }
 async function orderHistory(tx,orderIds){
   if(!orderIds.length)return new Map();
   const list=(await tx.request().input('ids',sql.NVarChar(sql.MAX),
     JSON.stringify(orderIds)).query(
     "SELECT e.Id id,e.OrderId orderId,e.TaskInstanceId taskId,"+
     "e.EventType eventType,e.SourceProvenance sourceProvenance,"+
     "e.ExternalReceipt externalReceipt,e.StaffKind staffKind,"+
     "e.PerformedBy performedBy,e.BatchRunId batchRunId,e.ManifestId manifestId,"+
     "e.OccurredAtUtc occurredAtUtc,e.Note note,e.NextAction nextAction,"+
     "e.NextFollowUpAtUtc nextFollowUpAtUtc,"+
     "e.CutoffClassification cutoffClassification,e.ActorId actorId,"+
     "e.RecordedAtUtc recordedAtUtc FROM dbo.PemsR9OrderEvents e "+
     "JOIN OPENJSON(@ids) ids ON ids.value=e.OrderId "+
     "ORDER BY e.OrderId,e.OccurredAtUtc,e.RecordedAtUtc,e.Id"
   )).recordset;
   const grouped=new Map(orderIds.map(id=>[id,[]]));
   for(const e of list){
     if(!grouped.has(e.orderId))continue;
     const entries=grouped.get(e.orderId);
     if(entries.length>=2000)
       throw conflict('DF order history exceeds safe automatic evaluation bounds.');
     entries.push({...e,occurredAtUtc:new Date(e.occurredAtUtc).toISOString(),
       recordedAtUtc:new Date(e.recordedAtUtc).toISOString(),
       nextFollowUpAtUtc:e.nextFollowUpAtUtc?
         new Date(e.nextFollowUpAtUtc).toISOString():null});
   }
   return grouped;
 }
 async function evaluated(tx,orderIds,config){
   const history=await orderHistory(tx,orderIds),out=new Map();
   for(const id of orderIds){
     const events=history.get(id)||[],p=df.progress(events,config);
     const label=events.findLast(x=>x.eventType==='LABEL_DOWNLOADED');
     const manifestEvent=events.findLast(x=>x.eventType==='MANIFEST_ASSOCIATED');
     const exception=[...events].reverse().find(x=>
       ['EXCEPTION_RECORDED','EXCEPTION_CLEARED'].includes(x.eventType));
     out.set(id,{...p,labelCutoff:label?.cutoffClassification||null,
       manifestId:manifestEvent?.manifestId||null,
       nextAction:p.exceptionOpen?exception?.nextAction||null:null,
       nextFollowUpAtUtc:p.exceptionOpen?exception?.nextFollowUpAtUtc||null:null,
       exceptionOwnerId:p.exceptionOpen?exception?.actorId||null:null,
       eventCount:events.length,events});
   }
   return out;
 }
 async function list({actorId,mode='employee',page=1,limit=25}){
   const p=pagination(page,limit);
   if(!['employee','review','management'].includes(mode)||p.limit>50)
     throw invalid('Invalid DF task list mode or page size.');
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
       "JOIN dbo.PemsR9DfPolicies pol ON pol.VersionId=t.ReplacementVersionId "+
       "WHERE "+scope+" ORDER BY t.DueDate,t.Id "+
       "OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
     )).recordset;
     const tasks=[];
     for(const ref of ids){
       try{
         const {row,portfolio}=await authorized(tx,user.Id,ref.Id,
           mode==='review'?'review':'view');
         tasks.push({id:row.Id,title:row.Title,status:row.Status,
           revision:row.ReplacementRevision,assignedTo:row.AssignedTo,
           reviewerId:row.ReviewerId,dueAtUtc:row.DueDate,sellers:portfolio.length});
       }catch(e){if(![403,404].includes(e.status))throw e;}
     }
     return {tasks,pagination:{page:p.page,limit:p.limit,hasMore:ids.length===p.limit}};
   });
 }
 async function workspace({actorId,taskId,page=1,limit=50,sellerId=''}){
   const p=pagination(page,limit);
   if(p.limit>100||typeof sellerId!=='string'||sellerId.length>50)
     throw invalid('Invalid DF workspace filter.');
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view');
     const {row,portfolio,config}=state;
     if(sellerId&&!portfolio.some(s=>s.Id===sellerId))throw forbidden();
     const req=()=>tx.request().input('task',sql.VarChar(50),row.Id)
       .input('seller',sql.VarChar(50),sellerId);
     const total=Number((await req().query(
       "SELECT COUNT_BIG(*) n FROM dbo.PemsR9TaskBindings b "+
       "WHERE b.TaskInstanceId=@task AND (@seller='' OR b.SellerId=@seller)"
     )).recordset[0].n);
     const orders=(await req().input('skip',sql.Int,p.skip)
       .input('take',sql.Int,p.limit).query(
       "SELECT b.Id bindingId,o.Id id,o.SellerId sellerId,"+
       "o.Marketplace marketplace,o.SourceAccountId sourceAccountId,"+
       "o.ExternalOrderId externalOrderId,o.ShipmentId shipmentId,"+
       "o.WarehouseId warehouseId,o.Carrier carrier,"+
       "o.SourcePath sourcePath,o.FallbackReason fallbackReason,"+
       "o.PrinterReady printerReady,o.QzTrayReady qzTrayReady,"+
       "o.SourceReceipt sourceReceipt,o.SourceProvenance sourceProvenance,"+
       "o.ObservedAtUtc observedAtUtc,o.ProcessingDueAtUtc processingDueAtUtc "+
       "FROM dbo.PemsR9TaskBindings b JOIN dbo.PemsR9Orders o ON o.Id=b.OrderId "+
       "WHERE b.TaskInstanceId=@task AND (@seller='' OR b.SellerId=@seller) "+
       "ORDER BY b.SellerId,o.ProcessingDueAtUtc,o.Id "+
       "OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
     )).recordset;
     const states=await evaluated(tx,orders.map(o=>o.id),config);
     const batchSummary=(await req().query(
       "SELECT TOP(25) Id id,BatchReference batchReference,SourcePath sourcePath,"+
       "SellerId sellerId,WarehouseId warehouseId,Attempted attempted,"+
       "Succeeded succeeded,Failed failed,RecordedAtUtc recordedAtUtc "+
       "FROM dbo.PemsR9LabelBatches WHERE TaskInstanceId=@task "+
       "ORDER BY CreatedAtUtc DESC,Id DESC"
     )).recordset;
     const manifests=(await req().query(
       "SELECT DISTINCT m.Id id,m.SellerId sellerId,m.Marketplace marketplace,"+
       "m.SourceAccountId sourceAccountId,m.ExternalManifestId externalManifestId,"+
       "m.WarehouseId warehouseId,m.Carrier carrier,m.Method method,"+
       "m.ExternalReceipt sourceReceipt,m.RecordedAtUtc recordedAtUtc,"+
       "CASE WHEN EXISTS(SELECT 1 FROM dbo.PemsR9ManifestEvents closed "+
       "WHERE closed.ManifestId=m.Id AND closed.EventType='MANIFEST_CLOSED') "+
       "THEN 'CLOSED' ELSE 'OPEN' END state "+
       "FROM dbo.PemsR9Manifests m "+
       "WHERE EXISTS(SELECT 1 FROM dbo.PemsR9Orders o "+
       "JOIN dbo.PemsR9TaskBindings b ON b.OrderId=o.Id "+
       "WHERE b.TaskInstanceId=@task AND o.SellerId=m.SellerId "+
       "AND o.Marketplace=m.Marketplace AND o.SourceAccountId=m.SourceAccountId "+
       "AND o.WarehouseId=m.WarehouseId AND o.Carrier=m.Carrier) "+
       "ORDER BY m.RecordedAtUtc DESC"
     )).recordset;
     const submitted=(await req().query(
       "SELECT TOP(1) Id id,TaskRevision revision,SnapshotHash hash,"+
       "SubmittedAtUtc submittedAtUtc FROM dbo.PemsR9Submissions "+
       "WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC"
     )).recordset[0]||null;
     const reviews=(await req().query(
       "SELECT Id id,SubmissionId submissionId,Decision decision,"+
       "Feedback feedback,ReviewerId reviewerId,ReviewedAtUtc reviewedAtUtc "+
       "FROM dbo.PemsR9Reviews WHERE TaskInstanceId=@task ORDER BY ReviewedAtUtc DESC"
     )).recordset;
     const items=orders.map(o=>{
       const s=states.get(o.id);
       return {...o,...s,events:undefined,
         observedAtUtc:new Date(o.observedAtUtc).toISOString(),
         processingDueAtUtc:new Date(o.processingDueAtUtc).toISOString()};
     });
     return {task:{id:row.Id,title:row.Title,status:row.Status,
       reviewStatus:row.ReviewStatus,revision:row.ReplacementRevision,
       versionId:row.ReplacementVersionId,assignedTo:row.AssignedTo,
       reviewerId:row.ReviewerId,dueAtUtc:row.DueDate},
       config:{timeZone:config.timeZone,downloadCutoffLocal:config.downloadCutoffLocal,
         maxLabelsPerBatch:config.maxLabelsPerBatch,workdays:config.workdays,
         terminalCondition:config.terminalCondition,primarySource:config.primarySource,
         fallbackSource:config.fallbackSource,sourceProvenances:config.sourceProvenances,
         manifestCloseRule:config.manifestCloseRule},
       sellers:portfolio.map(s=>({id:s.Id,marketplace:s.Marketplace})),
       items,pagination:{page:p.page,limit:p.limit,total},
       batches:batchSummary,manifests,submitted,reviews,
       pageSummary:{terminal:items.filter(i=>i.terminal).length,
         exceptions:items.filter(i=>i.exceptionOpen).length,
         incomplete:items.filter(i=>!i.terminal&&!i.exceptionOpen).length,
         lateLabels:items.filter(i=>i.labelCutoff==='AT_OR_AFTER_CUTOFF').length},
       invoiceGeneratedByRetailOps:false,labelGeneratedByRetailOps:false,
       physicalDispatchVerified:false};
   });
 }
 async function orderTimeline({actorId,taskId,orderId,page=1,limit=50}){
   const p=pagination(page,limit);
   if(p.limit>100)throw invalid('DF timeline page size cannot exceed 100.');
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view');
     const o=await orderInTask(tx,state,orderId);
     const all=(await orderHistory(tx,[o.Id])).get(o.Id)||[];
     const snapshot=df.progress(all,state.config);
     const events=[...all].sort((a,b)=>Date.parse(b.occurredAtUtc)-
       Date.parse(a.occurredAtUtc)||b.id.localeCompare(a.id));
     return {order:{id:o.Id,sellerId:o.SellerId,externalOrderId:o.ExternalOrderId,
       shipmentId:o.ShipmentId,sourceAccountId:o.SourceAccountId,
       warehouseId:o.WarehouseId,carrier:o.Carrier,sourcePath:o.SourcePath,
       processingDueAtUtc:o.ProcessingDueAtUtc,sourceReceipt:o.SourceReceipt},
       progress:snapshot,events:events.slice(p.skip,p.skip+p.limit),
       pagination:{page:p.page,limit:p.limit,total:events.length},
       externalActionPerformedByRetailOps:false,customerLabelContentAvailable:false};
   });
 }

 async function stage({actorId,taskId,requestId,expectedRevision,evidence}){
   const command=contracts.command({requestId,expectedRevision});
   const x=df.action(evidence);
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute');
     const {user,row,config}=state;
     const order=await orderInTask(tx,state,x.orderId);
     const receipt=await db.receipt(tx,'R9_STAGE',row.Id,user.Id,command,x);
     if(receipt.replay)return receipt.replay;
     if(row.ReplacementRevision!==expectedRevision||
       !(row.Status==='IN_PROGRESS'||(row.Status==='APPROVED'&&
         x.eventType==='DISPATCH_RECORDED')))
       throw conflict('The stage must match active work, or post-approval carrier dispatch.');
     if(!config.sourceProvenances.includes(x.sourceProvenance))
       throw invalid('Recorded stage source is not permitted by the reviewed DF policy.');
     if(Date.parse(x.occurredAtUtc)>Date.parse(now())||
       Date.parse(x.occurredAtUtc)<new Date(order.ObservedAtUtc).getTime())
       throw invalid('DF stage occurrence must follow its source order and not be future dated.');
     if(x.nextFollowUpAtUtc&&Date.parse(x.nextFollowUpAtUtc)<=Date.parse(now()))
       throw invalid('A failed order needs a future follow-up.');
     const history=(await orderHistory(tx,[order.Id])).get(order.Id)||[];
     const progress=df.progress(history,config);
     if(!df.prerequisite(x.eventType,progress))
       throw conflict('Required earlier DF order stage or unresolved exception is missing.');
     const prior=Object.entries({
       INVOICE_RECORDED:'invoice',PRINT_CONFIRMED:'print',
       PACKED_CONFIRMED:'pack',RTD_RECORDED:'rtd',
       MANIFEST_ASSOCIATED:'manifest',PICKUP_READY_RECORDED:'pickup',
       DISPATCH_RECORDED:'dispatch'
     }).find(([type])=>type===x.eventType)?.[1];
     if(prior&&progress.stages[prior])
       throw conflict('A completed DF order stage cannot be silently overwritten.');
     if(x.eventType==='EXCEPTION_CLEARED'&&!x.externalReceipt)
       throw invalid('Clearing a DF exception needs documented resolution evidence.');
     if(history.length&&Date.parse(x.occurredAtUtc)<Date.parse(history.at(-1).occurredAtUtc))
       throw invalid('A new stage cannot backdate the last accepted order evidence.');
     if(x.eventType==='MANIFEST_ASSOCIATED'){
       const manifest=(await tx.request().input('id',sql.VarChar(50),x.manifestId)
         .query("SELECT * FROM dbo.PemsR9Manifests WHERE Id=@id")).recordset[0];
       if(!manifest||manifest.SellerId!==order.SellerId||
         manifest.Marketplace!==order.Marketplace||
         manifest.SourceAccountId!==order.SourceAccountId||
         manifest.WarehouseId!==order.WarehouseId||
         manifest.Carrier!==order.Carrier)
         throw conflict('Manifest account, seller, warehouse and carrier must match the shipment.');
       const closed=(await tx.request().input('id',sql.VarChar(50),manifest.Id).query(
         "SELECT TOP(1) Id FROM dbo.PemsR9ManifestEvents "+
         "WHERE ManifestId=@id AND EventType='MANIFEST_CLOSED'"
       )).recordset[0];
       if(closed)throw conflict('A closed manifest cannot take new shipments.');
     }
     await grantWrite(tx,sql,row.Id);
     const eventId=generateId();
     await tx.request().input('id',sql.VarChar(50),eventId)
       .input('order',sql.VarChar(50),order.Id)
       .input('task',sql.VarChar(50),row.Id)
       .input('type',sql.VarChar(35),x.eventType)
       .input('source',sql.VarChar(35),x.sourceProvenance)
       .input('receipt',sql.NVarChar(200),x.externalReceipt)
       .input('staff',sql.VarChar(15),x.staffKind)
       .input('performed',sql.NVarChar(200),x.performedBy)
       .input('manifest',sql.VarChar(50),x.manifestId)
       .input('at',sql.DateTime2(3),new Date(x.occurredAtUtc))
       .input('note',sql.NVarChar(1200),x.note)
       .input('next',sql.NVarChar(1200),x.nextAction)
       .input('follow',sql.DateTime2(3),
         x.nextFollowUpAtUtc?new Date(x.nextFollowUpAtUtc):null)
       .input('actor',sql.VarChar(50),user.Id)
       .input('revision',sql.Int,row.ReplacementRevision+1).query(
       "INSERT dbo.PemsR9OrderEvents(Id,OrderId,TaskInstanceId,EventType,"+
       "SourceProvenance,ExternalReceipt,StaffKind,PerformedBy,ManifestId,"+
       "OccurredAtUtc,Note,NextAction,NextFollowUpAtUtc,ActorId,TaskRevision) "+
       "VALUES(@id,@order,@task,@type,@source,@receipt,@staff,@performed,"+
       "@manifest,@at,@note,@next,@follow,@actor,@revision)"
     );
     const revision=await advance(tx,row,user.Id,row.Status,'DF_'+x.eventType,{
       orderId:order.Id,eventId,sourceProvenance:x.sourceProvenance,
       performedBy:x.performedBy,businessDelivered:false,
       carrierHandoverIndependentlyVerified:false});
     await revokeWrite(tx,sql,row.Id);
     const stateAfter=df.progress([...history,{...x}],config);
     return db.putReceipt(tx,'R9_STAGE',row.Id,user.Id,command,receipt.payloadHash,{
       taskId:row.Id,orderId:order.Id,eventId,revision,
       progress:stateAfter.state,terminal:stateAfter.terminal,
       carrierHandoverIndependentlyVerified:false,businessDelivered:false
     });
   });
 }
 async function registerManifest({actorId,taskId,requestId,expectedRevision,manifest}){
   const command=contracts.command({requestId,expectedRevision});
   const x=df.manifest(manifest);
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute');
     const {user,row,config}=state;
     sellerScope(state,x.sellerId,x.marketplace);
     if(!config.sourceProvenances.includes('MANUAL_PORTAL'))
       throw invalid('A documented manifest portal receipt must be an approved source.');
     if(Date.parse(x.recordedAtUtc)>Date.parse(now()))
       throw invalid('An external manifest cannot be recorded before it exists.');
     const receipt=await db.receipt(tx,'R9_MANIFEST',row.Id,user.Id,command,x);
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)
       throw conflict('Manifest registration requires active DF processing.');
     const candidate=(await tx.request().input('task',sql.VarChar(50),row.Id)
       .input('seller',sql.VarChar(50),x.sellerId)
       .input('market',sql.VarChar(50),security.market(x.marketplace))
       .input('account',sql.NVarChar(100),x.sourceAccountId)
       .input('warehouse',sql.NVarChar(100),x.warehouseId)
       .input('carrier',sql.NVarChar(100),x.carrier).query(
       "SELECT TOP(1) o.Id FROM dbo.PemsR9Orders o "+
       "JOIN dbo.PemsR9TaskBindings b ON b.OrderId=o.Id "+
       "WHERE b.TaskInstanceId=@task AND o.SellerId=@seller "+
       "AND o.Marketplace=@market AND o.SourceAccountId=@account "+
       "AND o.WarehouseId=@warehouse AND o.Carrier=@carrier"
     )).recordset[0];
     if(!candidate)throw missing('No exact current DF order matches this manifest source.');
     const prior=(await tx.request()
       .input('seller',sql.VarChar(50),x.sellerId)
       .input('market',sql.VarChar(50),security.market(x.marketplace))
       .input('account',sql.NVarChar(100),x.sourceAccountId)
       .input('warehouse',sql.NVarChar(100),x.warehouseId)
       .input('carrier',sql.NVarChar(100),x.carrier)
       .input('external',sql.NVarChar(120),x.externalManifestId).query(
       "SELECT TOP(1) * FROM dbo.PemsR9Manifests WITH(UPDLOCK,HOLDLOCK) "+
       "WHERE SellerId=@seller AND Marketplace=@market AND SourceAccountId=@account "+
       "AND WarehouseId=@warehouse AND Carrier=@carrier AND ExternalManifestId=@external"
     )).recordset[0];
     if(prior&&prior.Method!==x.method)
       throw conflict('An existing exact manifest has a different manual/bulk creation method.');
     await grantWrite(tx,sql,row.Id);
     const manifestId=prior?.Id||generateId();
     if(!prior){
       await tx.request().input('id',sql.VarChar(50),manifestId)
         .input('seller',sql.VarChar(50),x.sellerId)
         .input('market',sql.VarChar(50),security.market(x.marketplace))
         .input('account',sql.NVarChar(100),x.sourceAccountId)
         .input('warehouse',sql.NVarChar(100),x.warehouseId)
         .input('carrier',sql.NVarChar(100),x.carrier)
         .input('external',sql.NVarChar(120),x.externalManifestId)
         .input('method',sql.VarChar(20),x.method)
         .input('receipt',sql.NVarChar(200),x.externalReceipt)
         .input('recorded',sql.DateTime2(3),new Date(x.recordedAtUtc))
         .input('actor',sql.VarChar(50),user.Id).query(
         "INSERT dbo.PemsR9Manifests(Id,SellerId,Marketplace,SourceAccountId,"+
         "WarehouseId,Carrier,ExternalManifestId,Method,ExternalReceipt,"+
         "RecordedAtUtc,CreatedBy) VALUES(@id,@seller,@market,@account,"+
         "@warehouse,@carrier,@external,@method,@receipt,@recorded,@actor)"
       );
       await tx.request().input('id',sql.VarChar(50),generateId())
         .input('manifest',sql.VarChar(50),manifestId)
         .input('task',sql.VarChar(50),row.Id)
         .input('at',sql.DateTime2(3),new Date(x.recordedAtUtc))
         .input('receipt',sql.NVarChar(200),x.externalReceipt)
         .input('note',sql.NVarChar(1200),
           'Externally documented DF manifest using '+x.method)
         .input('actor',sql.VarChar(50),user.Id).query(
         "INSERT dbo.PemsR9ManifestEvents(Id,ManifestId,TaskInstanceId,EventType,"+
         "SourceProvenance,ExternalReceipt,OccurredAtUtc,Note,ActorId) "+
         "VALUES(@id,@manifest,@task,'MANIFEST_RECORDED','MANUAL_PORTAL',"+
         "@receipt,@at,@note,@actor)"
       );
     }
     const revision=await advance(tx,row,user.Id,row.Status,'DF_MANIFEST_REGISTERED',{
       manifestId,method:x.method,reused:Boolean(prior),
       sourceRecordedOnly:true,closed:false});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R9_MANIFEST',row.Id,user.Id,command,receipt.payloadHash,{
       manifestId,taskId:row.Id,revision,existing:Boolean(prior),
       manifestClosed:false,externalManifestCreatedByRetailOps:false
     });
   });
 }
 async function closeManifest({actorId,taskId,requestId,expectedRevision,
   manifestId,externalReceipt,occurredAtUtc,note}){
   const command=contracts.command({requestId,expectedRevision});
   manifestId=contracts.id(manifestId);
   externalReceipt=df.txt(externalReceipt,'external manifest closure receipt',4,200);
   occurredAtUtc=df.iso(occurredAtUtc);
   note=df.txt(note,'manifest close evidence',12,1200);
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute');
     const {user,row,config}=state;
     if(!config.sourceProvenances.includes('MANUAL_PORTAL'))
       throw invalid('Manifest close requires approved portal evidence.');
     if(Date.parse(occurredAtUtc)>Date.parse(now()))
       throw invalid('Manifest close receipt cannot be dated in the future.');
     const receipt=await db.receipt(tx,'R9_MAN_CLOSE',row.Id,user.Id,command,
       {manifestId,externalReceipt,occurredAtUtc,note});
     if(receipt.replay)return receipt.replay;
     if(!['IN_PROGRESS','APPROVED'].includes(row.Status)||
       row.ReplacementRevision!==expectedRevision)
       throw conflict('Manifest close requires current accepted or active DF work.');
     const m=(await tx.request().input('manifest',sql.VarChar(50),manifestId).query(
       "SELECT * FROM dbo.PemsR9Manifests WHERE Id=@manifest"
     )).recordset[0];
     if(!m)throw missing('Original external manifest identity unavailable.');
     sellerScope(state,m.SellerId,m.Marketplace);
     const associated=(await tx.request().input('manifest',sql.VarChar(50),manifestId).query(
       "SELECT a.OrderId,MAX(a.OccurredAtUtc) associatedAt, "+
       "MAX(d.OccurredAtUtc) dispatchedAt "+
       "FROM dbo.PemsR9OrderEvents a "+
       "LEFT JOIN dbo.PemsR9OrderEvents d ON d.OrderId=a.OrderId "+
       "AND d.EventType='DISPATCH_RECORDED' AND d.OccurredAtUtc>=a.OccurredAtUtc "+
       "WHERE a.ManifestId=@manifest AND a.EventType='MANIFEST_ASSOCIATED' "+
       "GROUP BY a.OrderId"
     )).recordset;
     if(!associated.length||associated.some(x=>!x.dispatchedAt||
       new Date(x.dispatchedAt)>new Date(occurredAtUtc)))
       throw conflict('All associated shipments require earlier evidenced dispatch before closing a manifest.');
     const old=(await tx.request().input('manifest',sql.VarChar(50),manifestId).query(
       "SELECT TOP(1) Id FROM dbo.PemsR9ManifestEvents "+
       "WHERE ManifestId=@manifest AND EventType='MANIFEST_CLOSED'"
     )).recordset[0];
     if(old)throw conflict('This exact manifest was already closed externally.');
     const candidate=(await tx.request().input('manifest',sql.VarChar(50),manifestId)
       .input('task',sql.VarChar(50),row.Id).query(
       "SELECT TOP(1) e.Id FROM dbo.PemsR9OrderEvents e "+
       "WHERE e.ManifestId=@manifest AND e.TaskInstanceId=@task "+
       "AND e.EventType='MANIFEST_ASSOCIATED'"
     )).recordset[0];
     if(!candidate)throw forbidden();
     await grantWrite(tx,sql,row.Id);
     const id=generateId();
     await tx.request().input('id',sql.VarChar(50),id)
       .input('manifest',sql.VarChar(50),manifestId)
       .input('task',sql.VarChar(50),row.Id)
       .input('receipt',sql.NVarChar(200),externalReceipt)
       .input('at',sql.DateTime2(3),new Date(occurredAtUtc))
       .input('note',sql.NVarChar(1200),note)
       .input('actor',sql.VarChar(50),user.Id).query(
       "INSERT dbo.PemsR9ManifestEvents(Id,ManifestId,TaskInstanceId,EventType,"+
       "SourceProvenance,ExternalReceipt,OccurredAtUtc,Note,ActorId) "+
       "VALUES(@id,@manifest,@task,'MANIFEST_CLOSED','MANUAL_PORTAL',"+
       "@receipt,@at,@note,@actor)"
     );
     const revision=await advance(tx,row,user.Id,row.Status,'DF_MANIFEST_CLOSED',{
       manifestId,manifestEventId:id,shipments:associated.length,
       carrierDeliveryConfirmed:false});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R9_MAN_CLOSE',row.Id,user.Id,command,receipt.payloadHash,{
       id,manifestId,revision,manifestClosedReported:true,
       carrierDeliveryConfirmed:false,businessDelivered:false
     });
   });
 }

 async function recordLabelBatch({actorId,taskId,requestId,expectedRevision,batch}){
   const command=contracts.command({requestId,expectedRevision});
   // Validate count against the pinned policy inside the authorized transaction.
   if(!batch||typeof batch!=='object'||!Array.isArray(batch.items))
     throw invalid('Supply source-based per-shipment batch outcomes.');
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute');
     const {user,row,config}=state;
     const input=df.labelBatch(batch,config.maxLabelsPerBatch);
     const receipt=await db.receipt(tx,'R9_LABEL_BATCH',row.Id,user.Id,command,input);
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)
       throw conflict('Label batch logging requires the exact in-progress DF task revision.');
     if(!config.sourceProvenances.includes('MANUAL_PORTAL'))
       throw invalid('Manual portal label download evidence is not approved for this DF profile.');
     if(Date.parse(input.recordedAtUtc)>Date.parse(now()))
       throw invalid('Label batch record time cannot be in the future.');
     const orders=[],ids=[];
     for(const item of input.items){
       const o=await orderInTask(tx,state,item.orderId);
       if(o.SourcePath!==input.sourcePath)
         throw invalid('DF batch cannot combine primary and fallback portal paths.');
       if(Date.parse(item.occurredAtUtc)>Date.parse(now())||
         Date.parse(item.occurredAtUtc)<new Date(o.ObservedAtUtc).getTime())
         throw invalid('Label outcome time is outside its verified source order window.');
       orders.push(o);ids.push(o.Id);
     }
     const parent=orders[0];
     if(orders.some(o=>o.SellerId!==parent.SellerId||
       o.SourceAccountId!==parent.SourceAccountId||
       o.WarehouseId!==parent.WarehouseId||
       o.SourcePath!==parent.SourcePath))
       throw invalid('Each label batch must use one exact seller account, warehouse and source path.');
     const progress=await evaluated(tx,ids,config);
     for(const item of input.items){
       const o=orders.find(x=>x.Id===item.orderId),p=progress.get(o.Id);
       const invoice=p.events.findLast(e=>e.eventType==='INVOICE_RECORDED');
       if(item.outcome==='SUCCEEDED'){
         if(!invoice||p.stages.label)
           throw conflict('Only invoice-backed shipments without downloaded labels may be successful.');
         if(Date.parse(item.occurredAtUtc)<Date.parse(invoice.occurredAtUtc))
           throw invalid('A label download cannot predate its accepted invoice evidence.');
       }else if(!item.nextFollowUpAtUtc||
         !df.iso(item.nextFollowUpAtUtc)||
         Date.parse(item.nextFollowUpAtUtc)<=Date.parse(now()))
         throw invalid('Each failed DF label needs a future owner follow-up.');
       if(p.events.length&&Date.parse(item.occurredAtUtc)<
         Date.parse(p.events.at(-1).occurredAtUtc))
         throw invalid('Label outcome cannot backdate accepted shipment events.');
     }
     await grantWrite(tx,sql,row.Id);
     const batchId=generateId(),ok=input.items.filter(i=>i.outcome==='SUCCEEDED').length;
     await tx.request().input('id',sql.VarChar(50),batchId)
       .input('task',sql.VarChar(50),row.Id)
       .input('version',sql.VarChar(50),row.ReplacementVersionId)
       .input('ref',sql.NVarChar(120),input.batchReference)
       .input('source',sql.VarChar(25),input.sourcePath)
       .input('seller',sql.VarChar(50),parent.SellerId)
       .input('account',sql.NVarChar(100),parent.SourceAccountId)
       .input('warehouse',sql.NVarChar(100),parent.WarehouseId)
       .input('attempted',sql.Int,input.items.length)
       .input('succeeded',sql.Int,ok)
       .input('failed',sql.Int,input.items.length-ok)
       .input('at',sql.DateTime2(3),new Date(input.recordedAtUtc))
       .input('actor',sql.VarChar(50),user.Id).query(
       "INSERT dbo.PemsR9LabelBatches(Id,TaskInstanceId,VersionId,BatchReference,"+
       "SourcePath,SellerId,SourceAccountId,WarehouseId,Attempted,Succeeded,Failed,"+
       "RecordedAtUtc,ActorId) "+
       "VALUES(@id,@task,@version,@ref,@source,@seller,@account,@warehouse,"+
       "@attempted,@succeeded,@failed,@at,@actor)"
     );
     const results=[];
     for(const item of input.items){
       const o=orders.find(x=>x.Id===item.orderId);
       const successful=item.outcome==='SUCCEEDED';
       const eventId=generateId();
       const eventType=successful?'LABEL_DOWNLOADED':'EXCEPTION_RECORDED';
       const cutoff=successful?df.localCutoff({
         atUtc:item.occurredAtUtc,settings:config}):null;
       const evidenceNote=successful?item.note:
         'External label download failed ('+item.failureCode+'). '+item.note;
       await tx.request().input('id',sql.VarChar(50),eventId)
         .input('order',sql.VarChar(50),o.Id)
         .input('task',sql.VarChar(50),row.Id)
         .input('type',sql.VarChar(35),eventType)
         .input('receipt',sql.NVarChar(200),successful?item.receipt:null)
         .input('actor',sql.VarChar(50),user.Id)
         .input('batch',sql.VarChar(50),successful?batchId:null)
         .input('at',sql.DateTime2(3),new Date(item.occurredAtUtc))
         .input('note',sql.NVarChar(1200),evidenceNote)
         .input('next',sql.NVarChar(1200),item.nextAction)
         .input('follow',sql.DateTime2(3),
           item.nextFollowUpAtUtc?new Date(item.nextFollowUpAtUtc):null)
         .input('cutoff',sql.VarChar(30),cutoff)
         .input('revision',sql.Int,row.ReplacementRevision+1).query(
         "INSERT dbo.PemsR9OrderEvents(Id,OrderId,TaskInstanceId,EventType,"+
         "SourceProvenance,ExternalReceipt,StaffKind,PerformedBy,BatchRunId,"+
         "OccurredAtUtc,Note,NextAction,NextFollowUpAtUtc,CutoffClassification,"+
         "ActorId,TaskRevision) "+
         "VALUES(@id,@order,@task,@type,'MANUAL_PORTAL',@receipt,'EMPLOYEE',"+
         "@actor,@batch,@at,@note,@next,@follow,@cutoff,@actor,@revision)"
       );
       await tx.request().input('id',sql.VarChar(50),generateId())
         .input('batch',sql.VarChar(50),batchId)
         .input('order',sql.VarChar(50),o.Id)
         .input('outcome',sql.VarChar(12),item.outcome)
         .input('receipt',sql.NVarChar(200),item.receipt)
         .input('failure',sql.NVarChar(80),item.failureCode)
         .input('occurred',sql.DateTime2(3),new Date(item.occurredAtUtc))
         .input('note',sql.NVarChar(1200),item.note)
         .input('event',sql.VarChar(50),successful?eventId:null).query(
         "INSERT dbo.PemsR9LabelBatchResults(Id,BatchRunId,OrderId,Outcome,"+
         "ExternalReceipt,FailureCode,OccurredAtUtc,Note,OrderEventId) "+
         "VALUES(@id,@batch,@order,@outcome,@receipt,@failure,@occurred,@note,@event)"
       );
       results.push({orderId:o.Id,outcome:item.outcome,
         receipt:successful?item.receipt:null,failureCode:item.failureCode,
         labelCutoff:cutoff,exceptionRecorded:!successful});
     }
     const revision=await advance(tx,row,user.Id,row.Status,'DF_LABEL_BATCH_RECORDED',{
       batchId,attempted:results.length,succeeded:ok,failed:results.length-ok,
       afterCutoff:results.filter(r=>r.labelCutoff==='AT_OR_AFTER_CUTOFF').length,
       maxBatchSize:config.maxLabelsPerBatch,noAutomaticPrint:true});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R9_LABEL_BATCH',row.Id,user.Id,command,receipt.payloadHash,{
       batchId,taskId:row.Id,revision,attempted:results.length,
       succeeded:ok,failed:results.length-ok,results,
       labelsGeneratedByRetailOps:false,
       printed:0,packed:0,dispatched:0
     });
   });
 }
 async function labelBatchDetails({actorId,taskId,batchId,page=1,limit=50}){
   const p=pagination(page,limit);
   batchId=contracts.id(batchId);
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view');
     const b=(await tx.request().input('id',sql.VarChar(50),batchId)
       .input('task',sql.VarChar(50),state.row.Id).query(
       "SELECT Id,BatchReference,SourcePath,SellerId,SourceAccountId,WarehouseId,"+
       "Attempted,Succeeded,Failed,RecordedAtUtc FROM dbo.PemsR9LabelBatches "+
       "WHERE Id=@id AND TaskInstanceId=@task"
     )).recordset[0];
     if(!b)throw missing('This DF label batch is not part of the assigned task.');
     sellerScope(state,b.SellerId,
       state.portfolio.find(s=>s.Id===b.SellerId)?.Marketplace);
     const results=(await tx.request().input('batch',sql.VarChar(50),batchId)
       .input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
       "SELECT r.Id id,r.OrderId orderId,o.ExternalOrderId externalOrderId,"+
       "o.ShipmentId shipmentId,r.Outcome outcome,r.ExternalReceipt receipt,"+
       "r.FailureCode failureCode,r.OccurredAtUtc occurredAtUtc,r.Note note,"+
       "e.CutoffClassification cutoff FROM dbo.PemsR9LabelBatchResults r "+
       "JOIN dbo.PemsR9Orders o ON o.Id=r.OrderId "+
       "LEFT JOIN dbo.PemsR9OrderEvents e ON e.Id=r.OrderEventId "+
       "WHERE r.BatchRunId=@batch ORDER BY o.ExternalOrderId,o.ShipmentId "+
       "OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
     )).recordset;
     return {batch:{id:b.Id,batchReference:b.BatchReference,
       attempted:b.Attempted,succeeded:b.Succeeded,failed:b.Failed,
       sourcePath:b.SourcePath,warehouseId:b.WarehouseId},
       results,pagination:{page:p.page,limit:p.limit,total:b.Attempted},
       sourceIntegrated:false};
   });
 }

 async function sealedSubmission({actorId,taskId}){
   return transaction(null,async tx=>{
     const {row}=await authorized(tx,actorId,taskId,'view');
     const snapshot=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
       "SELECT TOP(1) Id,VersionId,TaskRevision,SnapshotJson,SnapshotHash,"+
       "SubmittedBy,SubmittedAtUtc FROM dbo.PemsR9Submissions "+
       "WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC"
     )).recordset[0];
     if(!snapshot)return {taskId:row.Id,complete:false,submission:null,rows:[]};
     const rows=JSON.parse(snapshot.SnapshotJson);
     if(!Array.isArray(rows)||rows.length<1||rows.length>200||
       snapshot.VersionId!==row.ReplacementVersionId||
       df.hash(rows)!==snapshot.SnapshotHash)
       throw conflict('Sealed DF order review snapshot is corrupted or superseded.');
     return {taskId:row.Id,complete:true,rows,
       submission:{id:snapshot.Id,revision:snapshot.TaskRevision,
         snapshotHash:snapshot.SnapshotHash,submittedBy:snapshot.SubmittedBy,
         submittedAtUtc:snapshot.SubmittedAtUtc},
       businessDelivered:false,externalCarrierIntegration:false};
   });
 }
 async function command({actorId,taskId,requestId,expectedRevision,action}){
   const cmd=contracts.command({requestId,expectedRevision});
   const moves={ACCEPT:['ASSIGNED','ACCEPTED'],START:['ACCEPTED','IN_PROGRESS'],
     RESTART_REWORK:['REWORK','IN_PROGRESS']};
   if(action!=='SUBMIT'&&!Object.hasOwn(moves,action))
     throw invalid('Unsupported DF task lifecycle command.');
   return transaction(action==='SUBMIT'?'admit':'write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute');
     const {user,row,config}=state;
     const receipt=await db.receipt(tx,'R9_COMMAND',row.Id,user.Id,cmd,{action});
     if(receipt.replay)return receipt.replay;
     if(row.ReplacementRevision!==expectedRevision)
       throw conflict('DF work changed. Reload the current task revision.');
     if(action==='SUBMIT'&&row.Status!=='IN_PROGRESS')
       throw conflict('DF work must be started before it is submitted for review.');
     if(action!=='SUBMIT'&&row.Status!==moves[action][0])
       throw conflict('DF lifecycle command does not match the current task state.');
     await grantWrite(tx,sql,row.Id);
     let revision,submissionId=null,itemCount=0,terminal=0,exceptions=0;
     if(action==='SUBMIT'){
        await requireSharedMinimum(tx,sql,row);
       const records=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
         "SELECT o.Id orderId,o.SellerId sellerId,o.Marketplace marketplace,"+
         "o.SourceAccountId sourceAccountId,o.ExternalOrderId externalOrderId,"+
         "o.ShipmentId shipmentId,o.WarehouseId warehouseId,o.Carrier carrier,"+
         "o.SourcePath sourcePath,o.ObservedAtUtc observedAtUtc,"+
         "o.ProcessingDueAtUtc processingDueAtUtc,o.SourceReceipt sourceReceipt "+
         "FROM dbo.PemsR9TaskBindings b "+
         "JOIN dbo.PemsR9Orders o ON o.Id=b.OrderId WHERE b.TaskInstanceId=@task "+
         "ORDER BY o.SellerId,o.ExternalOrderId,o.ShipmentId,o.Id"
       )).recordset;
       if(!records.length||records.length>200)
         throw invalid('DF submission must cover 1 to 200 actually recorded shipments.');
       const info=await evaluated(tx,records.map(r=>r.orderId),config);
       const prior=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
         "SELECT MAX(ReviewedAtUtc) returned FROM dbo.PemsR9Reviews "+
         "WHERE TaskInstanceId=@task AND Decision='RETURN_REWORK'"
       )).recordset[0]?.returned;
       const snapshot=[];
       let recent=false;
       for(const o of records){
         const p=info.get(o.orderId);
         if(!p?.terminal&&!p?.exceptionOpen)
           throw invalid('Each DF shipment must be evidenced terminal or have a recorded exception.');
         if(p.exceptionOpen&&(!p.nextAction||!p.nextFollowUpAtUtc||
           Date.parse(p.nextFollowUpAtUtc)<=Date.parse(now())||
           !p.exceptionOwnerId))
           throw invalid('Unresolved shipment needs a current owner, action and future follow-up.');
         if(prior&&p.events.some(e=>Date.parse(e.recordedAtUtc)>new Date(prior).getTime()))
           recent=true;
         if(p.terminal)terminal++;
         if(p.exceptionOpen)exceptions++;
         snapshot.push({
           orderId:o.orderId,sellerId:o.sellerId,marketplace:o.marketplace,
           sourceAccountId:o.sourceAccountId,externalOrderId:o.externalOrderId,
           shipmentId:o.shipmentId,warehouseId:o.warehouseId,carrier:o.carrier,
           sourcePath:o.sourcePath,observedAtUtc:new Date(o.observedAtUtc).toISOString(),
           processingDueAtUtc:new Date(o.processingDueAtUtc).toISOString(),
           sourceReceipt:o.sourceReceipt,
           stages:p.stages,labelCutoff:p.labelCutoff,manifestId:p.manifestId,
           state:p.state,terminal:p.terminal,exceptionOpen:p.exceptionOpen,
           nextAction:p.nextAction,nextFollowUpAtUtc:p.nextFollowUpAtUtc,
           exceptionOwnerId:p.exceptionOwnerId,eventCount:p.eventCount,
           shippingIntegrated:false,carrierDeliveryCertified:false
         });
       }
       if(prior&&!recent)
         throw invalid('A returned DF task needs a new source event after independent rework.');
       const encoded=JSON.stringify(snapshot);
       if(Buffer.byteLength(encoded,'utf8')>524288)
         throw invalid('DF source snapshot exceeds the reviewed size limit.');
       revision=await advance(tx,row,user.Id,'SUBMITTED','DF_WORK_SUBMITTED',{
         itemCount:records.length,terminal,exceptions,
         carrierDeliveryCertified:false});
       submissionId=generateId();
       await tx.request().input('id',sql.VarChar(50),submissionId)
         .input('task',sql.VarChar(50),row.Id)
         .input('version',sql.VarChar(50),row.ReplacementVersionId)
         .input('revision',sql.Int,revision)
         .input('json',sql.NVarChar(sql.MAX),encoded)
         .input('hash',sql.Char(64),df.hash(snapshot))
         .input('actor',sql.VarChar(50),user.Id).query(
         "INSERT dbo.PemsR9Submissions(Id,TaskInstanceId,VersionId,TaskRevision,"+
         "SnapshotJson,SnapshotHash,SubmittedBy) "+
         "VALUES(@id,@task,@version,@revision,@json,@hash,@actor)"
       );
       itemCount=records.length;
     }else revision=await advance(tx,row,user.Id,moves[action][1],action);
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R9_COMMAND',row.Id,user.Id,cmd,receipt.payloadHash,{
       taskId:row.Id,status:action==='SUBMIT'?'SUBMITTED':moves[action][1],
       revision,submissionId,itemCount,terminal,exceptions,
       physicallyDelivered:false,carrierDeliveryCertified:false
     });
   });
 }
 async function review({actorId,taskId,requestId,expectedRevision,submissionId,
   decision,feedback=null}){
   const cmd=contracts.command({requestId,expectedRevision});
   submissionId=contracts.id(submissionId);
   if(!['APPROVE_WORK','RETURN_REWORK'].includes(decision))
     throw invalid('Only approved DF work or returned rework is permitted.');
   if(decision==='RETURN_REWORK'&&
      (typeof feedback!=='string'||feedback.trim().length<8))
     throw invalid('Line manager must explain the DF source follow-up rework.');
   if(feedback!=null&&(typeof feedback!=='string'||feedback.length>1500))
     throw invalid('DF reviewer feedback exceeds supported length.');
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'review');
     const {user,row}=state;
     const receipt=await db.receipt(tx,'R9_REVIEW',row.Id,user.Id,cmd,
       {submissionId,decision,feedback});
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='SUBMITTED'||row.ReplacementRevision!==expectedRevision)
       throw conflict('The current DF shipment source sheet is not ready for review.');
     const sealed=(await tx.request().input('id',sql.VarChar(50),submissionId)
       .input('task',sql.VarChar(50),row.Id).query(
       "SELECT Id,VersionId,SnapshotJson,SnapshotHash FROM dbo.PemsR9Submissions "+
       "WHERE Id=@id AND TaskInstanceId=@task"
     )).recordset[0];
     const latest=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
       "SELECT TOP(1) Id FROM dbo.PemsR9Submissions WHERE TaskInstanceId=@task "+
       "ORDER BY TaskRevision DESC"
     )).recordset[0]?.Id;
     if(!sealed||latest!==sealed.Id||
       sealed.VersionId!==row.ReplacementVersionId||
       df.hash(JSON.parse(sealed.SnapshotJson))!==sealed.SnapshotHash)
       throw conflict('Reviewer must use the exact latest immutable DF submission.');
     await grantWrite(tx,sql,row.Id);
     const next=decision==='APPROVE_WORK'?'APPROVED':'REWORK';
     const revision=await advance(tx,row,user.Id,next,decision,{
       submissionId,workApproved:next==='APPROVED',
       manifestClosedByReview:false,carrierHandoverCertified:false});
     const reviewId=generateId();
     await tx.request().input('id',sql.VarChar(50),reviewId)
       .input('task',sql.VarChar(50),row.Id)
       .input('submission',sql.VarChar(50),submissionId)
       .input('revision',sql.Int,revision)
       .input('reviewer',sql.VarChar(50),user.Id)
       .input('decision',sql.VarChar(20),decision)
       .input('feedback',sql.NVarChar(1500),feedback?.trim()||null).query(
       "INSERT dbo.PemsR9Reviews(Id,TaskInstanceId,SubmissionId,TaskRevision,"+
       "ReviewerId,Decision,Feedback) "+
       "VALUES(@id,@task,@submission,@revision,@reviewer,@decision,@feedback)"
     );
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R9_REVIEW',row.Id,user.Id,cmd,receipt.payloadHash,{
       reviewId,taskId:row.Id,status:next,revision,
       workApproved:next==='APPROVED',shipmentsDeliveredByReview:false
     });
   });
 }

 // R9_MORE
 return {status,publish,publishedPolicy,assign,importOrders,findExisting,list,workspace,orderTimeline,stage,registerManifest,closeManifest,recordLabelBatch,labelBatchDetails,sealedSubmission,command,review};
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
const METHODS=['status','publish','publishedPolicy','assign','importOrders','findExisting','list','workspace','orderTimeline','stage','registerManifest','closeManifest','recordLabelBatch','labelBatchDetails','sealedSubmission','command','review'];
module.exports={enabled,makeDfR9,...Object.fromEntries(METHODS.map(k=>[k,args=>service()[k](args)]))};
