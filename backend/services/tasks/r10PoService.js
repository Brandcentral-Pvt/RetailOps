'use strict';
const routingPolicy=require('./r25RoutingPolicy');
const r25Scope=require('./r25Scope');
const {requireSharedMinimum}=require('./evidenceStorage');
const {assertAssignmentRouting}=require('./assignmentRouting');
const {assertAdmissionContext}=require('./r18AdmissionContext');
// DLY-006 source-backed purchase order operations.
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const po=require('./r10PoPolicy');
const {makeAccess,assertCapability,assertTask,grant}=require('./currentAccess');
const {makePersistence,error,invalid,missing,forbidden,conflict,pagination}=require('./corePersistence');
const {makeControl}=require('../taskRuntimeControl');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const outbox=require('../pems/replacementOutbox');
const {TABLES,IMMUTABLE,GUARDS}=require('../../migrations/132_tasks_r10_po_lifecycle');
const uuid=()=>randomUUID().replace(/-/g,'').slice(0,24);
const enabled=()=>process.env.TASKS_R10_PO_ENABLED==='true';
const sellers=x=>{
 if(!Array.isArray(x)||!x.length||x.length>20||new Set(x).size!==x.length)
   throw invalid('Assign 1 to 20 different current sellers.');
 return x.map(contracts.id).sort();
};
function makePoR10({sql,getPool,resolveAccessProfile,security,explicitSeller,
  generateId=uuid,control,clock=()=>new Date()}={}){
 const db=makePersistence({sql,getPool,generateId});
 const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
 const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
 const deps={security,explicitSeller};
 const now=()=>clock().toISOString();
 const required=()=>{if(!enabled())throw error('TASKS_R10_DISABLED',
   'Purchase lifecycle workflow is not activated.',409);};
 async function schema(tx){
   await db.schemaReady(tx);
   const guards=[
     ...TABLES.map(table=>({table,trigger:'TR_TasksControl_'+table})),
     ...IMMUTABLE.map(table=>({table,trigger:'TR_R10Immutable_'+table})),
     ...GUARDS.map(([table,trigger])=>({table,trigger})),
     {table:'PemsTaskTemplateVersions',trigger:'TR_TaskCanonicalVersion'},
     {table:'PemsTaskInstances',trigger:'TR_TaskCanonicalInstance_NoAdmission'}
   ];
   try{
     const result=(await tx.request()
       .input('migration',sql.NVarChar(200),'132_tasks_r10_po_lifecycle.js')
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
     if(result!==1)throw new Error('R10 migration or SQL integrity guard missing.');
   }catch(cause){throw Object.assign(error('TASKS_R10_SCHEMA_UNAVAILABLE',
     'PO line ledger and source policy are not installed.',503),{cause});}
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
     "WHERE v.Id=@version AND prof.ProfileKey='PO_LIFECYCLE'"
   )).recordset[0];
   if(!v)throw missing('Canonical DLY-006 template version not found.');
   const definition=contracts.definition(JSON.parse(v.DefinitionJson)).value;
   if(contracts.hash(definition)!==v.DefinitionHash)
     throw conflict('Immutable PO version definition changed.');
   return {v,definition};
 }
 async function pinnedPolicy(tx,versionId){
   const found=(await tx.request().input('version',sql.VarChar(50),versionId).query(
     "SELECT ConfigJson,ConfigHash FROM dbo.PemsR10PoPolicies WHERE VersionId=@version"
   )).recordset[0];
   if(!found)throw missing('Reviewed PO processing source policy unavailable.');
   const config=po.policy(JSON.parse(found.ConfigJson));
   if(po.hash(config)!==found.ConfigHash)
     throw conflict('PO process policy hash changed.');
   return {config,policyHash:found.ConfigHash};
 }
 async function task(tx,taskId){
   const row=(await tx.request().input('task',sql.VarChar(50),contracts.id(taskId)).query(
     "SELECT t.Id,t.TemplateId,t.Title,t.Status,t.ReviewStatus,t.ReplacementRevision,"+
     "t.ReplacementVersionId,t.AssignedTo,t.ReviewerId,t.Priority,t.DueDate "+
     "FROM dbo.PemsTaskInstances t WITH(UPDLOCK,HOLDLOCK) "+
     "JOIN dbo.PemsR10PoPolicies p ON p.VersionId=t.ReplacementVersionId WHERE t.Id=@task"
   )).recordset[0];
   if(!row)throw missing('Exact assigned PO task not found.');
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
   if(updated!==1)throw conflict('PO task revision changed. Refresh before retrying.');
   await db.audit(tx,{kind:'TASK',resourceId:row.Id,taskId:row.Id,actorId,
     action:'R10_'+action,details:{from:row.Status,to,revision,...details}});
   await outbox.append(tx,sql,row,revision,'TASK_UPDATED');
   return revision;
 }
 async function status({actorId}){
   return db.transaction(async tx=>{
     await actor(tx,actorId);
     if(!enabled())return {enabled:false,profileKey:'PO_LIFECYCLE'};
     await schema(tx);
     const state=await runtime.currentState({transaction:tx,force:true});
     return {enabled:true,profileKey:'PO_LIFECYCLE',
       runtimeMode:state.mode,admissionReady:state.mode==='OPEN',
       poFeedCertified:false,accountingUploadInstalled:false,sellerAcceptanceIntegrated:false,invoiceVerificationIntegrated:false};
   });
 }
 async function publish({actorId,versionId,requestId,expectedRevision,processing}){
   const command=contracts.command({requestId,expectedRevision});
   const config=po.policy(processing);
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,definition}=await version(tx,versionId,true);
     const receipt=await db.receipt(tx,'R10_PUBLISH',v.Id,manager.Id,command,{config});
     if(receipt.replay)return receipt.replay;
     if(v.Status!=='DRAFT'||v.Revision!==expectedRevision||v.IsActive||
        v.AutoAssign||v.RetiredAt)
       throw conflict('PO publication requires current inactive reviewed draft.');
     const ready=contracts.readiness(definition);
     if(!ready.policyComplete)throw invalid(
       'Complete PO template policy: '+ready.missingPolicy.join(', '));
     const p=definition.policy;
     if(definition.profileKey!=='PO_LIFECYCLE'||p.schedule?.frequency!=='MANUAL'||
        !routingPolicy.valid(p)||p.review?.mode!=='HUMAN'||
        (!routingPolicy.dynamic(p)&&!p.review?.reviewerId)||p.completion?.mode!=='MONITORING_DISPOSITION')
       throw invalid('PO task must use explicit manual admission and independent human review.');
     if(!p.sources?.allowedSourceKeys?.length)throw invalid('Review source keys in canonical PO template.');
     if(p.escalation?.fallbackQueue!==config.disputeQueue)throw invalid('PO dispute queue must match reviewed canonical fallback queue.');
     if(routingPolicy.dynamic(p)){await r25Scope.schema(tx,sql);}else{
      const reviewer=await actor(tx,p.review.reviewerId);
     assertCapability(reviewer,'tasks_approve');
     if(p.assignment.assigneeIds?.includes(reviewer.Id))
       throw invalid('Independent PO reviewer cannot also be the worker.');
     for(const id of p.assignment.assigneeIds||[]){
       const employee=await actor(tx,id);assertCapability(employee,'tasks_execute');
     }
      }
     await tx.request().input('version',sql.VarChar(50),v.Id)
       .input('json',sql.NVarChar(sql.MAX),JSON.stringify(config))
       .input('hash',sql.Char(64),po.hash(config))
       .input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsR10PoPolicies(VersionId,ConfigJson,ConfigHash,PublishedBy) "+
       "VALUES(@version,@json,@hash,@actor)"
     );
     const changed=(await tx.request().input('version',sql.VarChar(50),v.Id)
       .input('revision',sql.Int,v.Revision)
       .input('actor',sql.VarChar(50),manager.Id).query(
       "UPDATE dbo.PemsTaskTemplateVersions SET Status='PUBLISHED',Revision=Revision+1,"+
       "PublishedBy=@actor,PublishedAtUtc=SYSUTCDATETIME() "+
       "WHERE Id=@version AND Revision=@revision AND Status='DRAFT';SELECT @@ROWCOUNT n"
     )).recordset[0]?.n;
     if(changed!==1)throw conflict('PO publication revision conflict.');
     await db.audit(tx,{kind:'VERSION',resourceId:v.Id,actorId:manager.Id,
       action:'R10_PO_POLICY_PUBLISHED',details:{policyHash:po.hash(config),
         eligibleFcCodes:config.eligibleFcCodes,accountsIntegration:false}});
     return db.putReceipt(tx,'R10_PUBLISH',v.Id,manager.Id,command,receipt.payloadHash,{
       versionId:v.Id,templateId:v.TemplateId,status:'PUBLISHED',
       revision:v.Revision+1,policyHash:po.hash(config),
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
   if(expectedRevision!==0)throw invalid('New PO assignments start at revision zero.');
   versionId=contracts.id(versionId);
   assigneeId=contracts.id(assigneeId);
   reviewerId=contracts.id(reviewerId);
   chosen=sellers(chosen);
   const due=contracts.utc(dueAtUtc);
   if(Date.parse(due)<=Date.parse(now()))throw invalid('PO assignment due time must be in the future.');
   if(assigneeId===reviewerId)throw invalid('The independent reviewer must differ from the employee.');
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,definition:d}=await version(tx,versionId,true);
     if(v.Status!=='PUBLISHED'||v.IsActive||v.AutoAssign||v.RetiredAt)
       throw conflict('Only an inactive published reviewed PO template can be assigned.');
     if(!routingPolicy.matches(d.policy,assigneeId,reviewerId)||
       d.policy.schedule.frequency!=='MANUAL')
       throw conflict('Employee, reviewer and cadence differ from published PO order version.');
     const {policyHash}=await pinnedPolicy(tx,v.Id);
     const receipt=await db.receipt(tx,'R10_ASSIGN',v.TemplateId,manager.Id,cmd,{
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
         'Documented purchase order line, seller acceptance and invoice evidence')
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
     return db.putReceipt(tx,'R10_ASSIGN',v.TemplateId,manager.Id,cmd,receipt.payloadHash,{
       id:taskId,status:'ASSIGNED',profileKey:d.profileKey,versionId:v.Id,revision,
       sellers:chosen.length
     });
   }, scheduled?.tx);
 }


 async function history(tx,lineId){
   const rows=(await tx.request().input('id',sql.VarChar(50),lineId).query(
     "SELECT TOP(2001) EventJson,TaskInstanceId,TaskRevision FROM dbo.PemsR10Events WITH(UPDLOCK,HOLDLOCK) WHERE LineId=@id ORDER BY SequenceNo"
   )).recordset;
   if(rows.length>2000)throw conflict('PO timeline exceeds safe evaluation limit.');
   return rows.map(x=>({...JSON.parse(x.EventJson),taskId:x.TaskInstanceId,revision:x.TaskRevision}));
 }
 function evaluate(l,events,config){return po.state(events.map(({taskId,revision,...e})=>e),l.orderedQuantity,l.approvedUnitMinor,{requireAttribution:true,priceTaxBasis:l.priceTaxBasis,priceUnitBasis:l.priceUnitBasis});}
 async function bound(tx,state,lineId){
   const l=(await tx.request().input('task',sql.VarChar(50),state.row.Id)
     .input('id',sql.VarChar(50),contracts.id(lineId)).query(
     "SELECT l.* FROM dbo.PemsR10TaskBindings b JOIN dbo.PemsR10Lines l WITH(UPDLOCK,HOLDLOCK) ON l.Id=b.LineId WHERE b.TaskInstanceId=@task AND l.Id=@id"
   )).recordset[0];
   if(!l)throw missing('PO line not bound to this task.');
   sellerScope(state,l.SellerId,l.Marketplace);return l;
 }
 async function importLines({actorId,taskId,requestId,expectedRevision,lines}){
   const cmd=contracts.command({requestId,expectedRevision});
   if(!Array.isArray(lines)||!lines.length||lines.length>200)throw invalid('Import 1 to 200 source PO lines.');
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user,config}=state;
     const receipt=await db.receipt(tx,'R10_IMPORT',row.Id,user.Id,cmd,{lines});
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)throw conflict('Start current PO assignment and refresh revision.');
     const parsed=[],results=[],seen=new Set();
     for(let i=0;i<lines.length;i++){
       const raw=lines[i];
       if(!raw||typeof raw!=='object')throw invalid('Invalid source line.');
       sellerScope(state,raw.sellerId,raw.marketplace);
       let l;
       try{l=po.line({...raw,marketplace:security.market(raw.marketplace)},config);}
       catch(e){if(!config.allowPartialLines)throw e;results.push({index:i,sellerId:raw.sellerId,marketplace:security.market(raw.marketplace),result:'REJECTED',error:e.message});continue;}
       if(Date.parse(l.sourceObservedAtUtc)>Date.parse(now()))throw invalid('Source observation cannot be future.');
       const key=po.identity(l);
       if(seen.has(key))throw invalid('Repeated PO line identity in one source batch.');
       seen.add(key);parsed.push({index:i,l,key});
     }
     await grantWrite(tx,sql,row.Id);
     for(const {index,l,key} of parsed){
       const catalog=(await tx.request().input('seller',sql.VarChar(50),l.sellerId)
         .input('asin',sql.NVarChar(100),l.asin).query(
          "SELECT TOP(2) Id FROM dbo.Asins WITH(HOLDLOCK) WHERE SellerId=@seller AND AsinCode=@asin AND Status='Active' AND ISNULL(SellerPauseOwned,0)=0"
        )).recordset;
       if(catalog.length!==1){
         if(!config.allowPartialLines)throw invalid('No unique current seller catalog mapping.');
         results.push({index,sellerId:l.sellerId,marketplace:l.marketplace,result:'REJECTED',error:'No unique current seller catalog mapping.'});continue;
       }
       const prior=(await tx.request().input('hash',sql.Char(64),key).query(
         "SELECT * FROM dbo.PemsR10Lines WITH(UPDLOCK,HOLDLOCK) WHERE IdentityHash=@hash"
       )).recordset[0];
       let progress=null;
       if(prior){
         const original=JSON.parse(prior.LineJson);
         if(prior.CatalogId!==catalog[0].Id||['asin','fcCode','currency','priceTaxBasis','priceUnitBasis','orderedQuantity','approvedUnitMinor','approvedPriceRef','poCloseAtUtc'].some(k=>original[k]!==l[k])){
           if(!config.allowPartialLines)throw conflict('Existing PO line source fields changed; reviewed amendment required.');
           results.push({index,sellerId:l.sellerId,marketplace:l.marketplace,result:'CONFLICT_REQUIRES_REVIEW',lineId:prior.Id});continue;
         }
         progress=evaluate(original,await history(tx,prior.Id),config);
       }
       const lineId=prior?.Id||generateId();
       if(!prior)await tx.request().input('id',sql.VarChar(50),lineId)
         .input('seller',sql.VarChar(50),l.sellerId).input('market',sql.VarChar(50),l.marketplace)
         .input('account',sql.NVarChar(100),l.sourceAccountId).input('po',sql.NVarChar(120),l.externalPoId)
         .input('line',sql.NVarChar(120),l.externalLineId).input('catalog',sql.VarChar(50),catalog[0].Id)
         .input('asin',sql.NVarChar(30),l.asin).input('fc',sql.NVarChar(24),l.fcCode)
         .input('hash',sql.Char(64),key).input('json',sql.NVarChar(sql.MAX),JSON.stringify(l))
         .input('actor',sql.VarChar(50),user.Id).query(
          "INSERT dbo.PemsR10Lines(Id,SellerId,Marketplace,SourceAccountId,ExternalPoId,ExternalLineId,CatalogId,AsinCode,FCCode,IdentityHash,LineJson,CreatedBy) VALUES(@id,@seller,@market,@account,@po,@line,@catalog,@asin,@fc,@hash,@json,@actor)");
       const existing=(await tx.request().input('task',sql.VarChar(50),row.Id).input('line',sql.VarChar(50),lineId)
         .query("SELECT Id FROM dbo.PemsR10TaskBindings WITH(UPDLOCK,HOLDLOCK) WHERE TaskInstanceId=@task AND LineId=@line")).recordset[0];
       if(!existing){
         const id=generateId(),identity={poId:l.externalPoId,lineId:l.externalLineId};
         const attrs={catalogId:catalog[0].Id,fc:l.fcCode,orderedQuantity:l.orderedQuantity,
           acceptedQuantity:progress?.acceptedQuantity??0,currency:l.currency,unitPrice:l.approvedUnitMinor/100,closeAtUtc:l.poCloseAtUtc};
         await tx.request().input('id',sql.VarChar(50),id).input('task',sql.VarChar(50),row.Id)
          .input('seller',sql.VarChar(50),l.sellerId).input('market',sql.VarChar(50),l.marketplace)
          .input('account',sql.NVarChar(100),l.sourceAccountId)
          .input('identity',sql.NVarChar(sql.MAX),JSON.stringify(identity))
          .input('hash',sql.Char(64),key).input('attrs',sql.NVarChar(sql.MAX),JSON.stringify(attrs))
          .input('actor',sql.VarChar(50),user.Id).query(
           "INSERT dbo.PemsTaskBusinessItems(Id,TaskInstanceId,SellerId,Marketplace,Kind,SourceAccountId,IdentityJson,IdentityHash,AttributesJson,CreatedBy,UpdatedBy) VALUES(@id,@task,@seller,@market,'PO_LINE',@account,@identity,@hash,@attrs,@actor,@actor)");
         await tx.request().input('id',sql.VarChar(50),id).input('task',sql.VarChar(50),row.Id)
          .input('line',sql.VarChar(50),lineId).input('seller',sql.VarChar(50),l.sellerId)
          .input('market',sql.VarChar(50),l.marketplace).input('actor',sql.VarChar(50),user.Id).query(
           "INSERT dbo.PemsR10TaskBindings(Id,TaskInstanceId,LineId,SellerId,Marketplace,CreatedBy) VALUES(@id,@task,@line,@seller,@market,@actor)");
       }
       results.push({index,sellerId:l.sellerId,marketplace:l.marketplace,lineId,result:prior?'EXISTING_UNCHANGED':'NEW_PREPARED',acceptedQuantity:progress?.acceptedQuantity??0});
     }
     results.sort((a,b)=>a.index-b.index);
     const batchId=generateId();
     await tx.request().input('id',sql.VarChar(50),batchId).input('task',sql.VarChar(50),row.Id)
       .input('actor',sql.VarChar(50),user.Id).input('revision',sql.Int,row.ReplacementRevision+1)
       .input('json',sql.NVarChar(sql.MAX),JSON.stringify(results)).query(
       "INSERT dbo.PemsR10ImportBatches(Id,TaskInstanceId,ActorId,TaskRevision,ResultJson) VALUES(@id,@task,@actor,@revision,@json)");
     const revision=await advance(tx,row,user.Id,row.Status,'PO_IMPORT_RECORDED',{batchId,count:results.length});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R10_IMPORT',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,revision,batchId,results,accountingUploaded:false});
   });
 }
 async function event({actorId,taskId,lineId,requestId,expectedRevision,evidence}){
   const cmd=contracts.command({requestId,expectedRevision});
   if(!evidence||typeof evidence!=='object'||Array.isArray(evidence)||Object.hasOwn(evidence,'actorId'))throw invalid('Evidence actor is server assigned.');
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user}=state;
     const receipt=await db.receipt(tx,'R10_EVENT',row.Id,user.Id,cmd,{lineId,evidence});
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)throw conflict('Current started PO task revision required.');
     const dbLine=await bound(tx,state,lineId),l=JSON.parse(dbLine.LineJson),events=await history(tx,lineId);
     const e={...evidence,actorId:user.Id};
     if(Date.parse(e.occurredAtUtc)>Date.parse(now())||Date.parse(e.occurredAtUtc)<Date.parse(l.sourceObservedAtUtc))throw invalid('PO event time must follow source and not be future.');
     const progress=evaluate(l,[...events,e],state.config);
     if(e.kind==='INVOICE_RECORDED'&&!state.config.allowPartialInvoices&&progress.invoicedQuantity!==progress.acceptedQuantity)throw invalid('Partial invoicing is not approved.');
     if(e.kind==='EXCEPTION_RAISED'){
       const owner=await actor(tx,e.ownerId);access.assertPortfolio(owner,state.portfolio,{active:true});
     }
     await grantWrite(tx,sql,row.Id);
     await tx.request().input('id',sql.VarChar(50),generateId()).input('line',sql.VarChar(50),lineId)
       .input('task',sql.VarChar(50),row.Id).input('kind',sql.VarChar(40),e.kind)
       .input('json',sql.NVarChar(sql.MAX),JSON.stringify(e)).input('receipt',sql.Char(64),po.hash([e.kind,e.externalReceipt]))
       .input('actor',sql.VarChar(50),user.Id).input('revision',sql.Int,row.ReplacementRevision+1)
       .input('at',sql.DateTime2(3),new Date(e.occurredAtUtc)).query(
       "INSERT dbo.PemsR10Events(Id,LineId,TaskInstanceId,EventKind,EventJson,ReceiptHash,ActorId,TaskRevision,OccurredAtUtc) VALUES(@id,@line,@task,@kind,@json,@receipt,@actor,@revision,@at)");
     const revision=await advance(tx,row,user.Id,row.Status,'PO_EVENT_RECORDED',{lineId,kind:e.kind});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R10_EVENT',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,revision,lineId,progress,externallyVerified:false});
   });
 }
 async function records(tx,state,page=1,limit=50,sellerId=''){
   const p=pagination(page,limit);
   if(p.limit>200)throw invalid('PO page exceeds 200.');
   if(sellerId&&!state.portfolio.some(x=>x.Id===sellerId))throw forbidden();
   const request=()=>tx.request().input('task',sql.VarChar(50),state.row.Id).input('seller',sql.VarChar(50),sellerId);
   const total=Number((await request().query("SELECT COUNT_BIG(*) n FROM dbo.PemsR10TaskBindings WHERE TaskInstanceId=@task AND (@seller='' OR SellerId=@seller)")).recordset[0].n);
   const found=(await request().input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
     "SELECT l.* FROM dbo.PemsR10TaskBindings b JOIN dbo.PemsR10Lines l ON l.Id=b.LineId WHERE b.TaskInstanceId=@task AND (@seller='' OR b.SellerId=@seller) ORDER BY l.SellerId,l.ExternalPoId,l.ExternalLineId,l.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
   )).recordset;
   const lines=[];
   for(const r of found){
     sellerScope(state,r.SellerId,r.Marketplace);
     const line=JSON.parse(r.LineJson),events=await history(tx,r.Id);
     lines.push({id:r.Id,...line,progress:evaluate(line,events,state.config),checkpoint:po.checkpoint(line.sourceObservedAtUtc,state.config),confirmationCheckpoint:events.findLast(e=>e.kind==='SELLER_ACCEPTED')?po.checkpoint(events.findLast(e=>e.kind==='SELLER_ACCEPTED').occurredAtUtc,state.config).confirm:null,eventCount:events.length});
   }
   return {lines,total};
 }
 async function workspace({actorId,taskId,page=1,limit=50,sellerId=''}){
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view'),{row,portfolio,config}=state;
     const {lines,total}=await records(tx,state,page,limit,sellerId);
     const batches=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
       "SELECT TOP(20) Id,TaskRevision,ResultJson,CreatedAtUtc FROM dbo.PemsR10ImportBatches WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC")).recordset.map(b=>({id:b.Id,revision:b.TaskRevision,results:JSON.parse(b.ResultJson),createdAtUtc:b.CreatedAtUtc}));
     return {task:{id:row.Id,title:row.Title,status:row.Status,revision:row.ReplacementRevision,assignedTo:row.AssignedTo,reviewerId:row.ReviewerId,dueAtUtc:row.DueDate},portfolio,config,lines,batches,followups:await followupsFor(tx,state,state.user.Id===row.AssignedTo),pagination:{page,limit,total},accountingIntegration:false};
   });
 }
 async function timeline({actorId,taskId,lineId}){
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view'),record=await bound(tx,state,lineId),line=JSON.parse(record.LineJson),events=await history(tx,lineId);
     return {line:{id:record.Id,...line},events,progress:evaluate(line,events,state.config)};
   });
 }

 async function followupsFor(tx,state,all=false,exactId=null){
   const found=(await tx.request().input('task',sql.VarChar(50),state.row.Id).input('all',sql.Bit,all).input('exact',sql.VarChar(50),exactId).query(
     "SELECT TOP(201) f.*,CASE WHEN b.TaskInstanceId IS NULL THEN 0 ELSE 1 END IsBound FROM dbo.PemsR10Followups f JOIN dbo.PemsTaskBrands scope ON scope.TaskInstanceId=@task AND scope.SellerId=f.SellerId AND scope.MarketplaceSnapshot=f.Marketplace LEFT JOIN dbo.PemsR10FollowupBindings b ON b.FollowupId=f.Id AND b.TaskInstanceId=@task OUTER APPLY(SELECT TOP(1) JSON_VALUE(e.EventJson,'$.kind') LastKind FROM dbo.PemsR10FollowupEvents e WHERE e.FollowupId=f.Id ORDER BY SequenceNo DESC) lastEvent WHERE (@exact IS NULL OR f.Id=@exact) AND (b.TaskInstanceId IS NOT NULL OR (@all=1 AND ISNULL(lastEvent.LastKind,'') NOT IN('CONFIRMED_LINE','WITHDRAWN_CONFIRMED'))) ORDER BY CASE WHEN b.TaskInstanceId IS NULL THEN 1 ELSE 0 END,f.CreatedAtUtc DESC,f.Id"
   )).recordset;
   if(found.length>200&&!all)throw conflict('Bound followup scope exceeds 200; split the assignment.');
   if(found.length>200)found.length=200;
   const result=[];
   for(const f of found){
     sellerScope(state,f.SellerId,f.Marketplace);
     const events=(await tx.request().input('id',sql.VarChar(50),f.Id).query(
       "SELECT TOP(1001) EventJson FROM dbo.PemsR10FollowupEvents WHERE FollowupId=@id ORDER BY SequenceNo")).recordset.map(e=>JSON.parse(e.EventJson));
     if(events.length>1000)throw conflict('PO request history exceeds safe limit.');
     const request=JSON.parse(f.RequestJson),last=events.at(-1);
     result.push({id:f.Id,bound:!!f.IsBound,request,events,
       status:last&&['CONFIRMED_LINE','WITHDRAWN_CONFIRMED'].includes(last.kind)?last.kind:'OPEN',
       ownerId:last?.ownerId||request.ownerId,dueAtUtc:last?.dueAtUtc||request.dueAtUtc,nextAction:last?.nextAction||request.nextAction});
   }
   return result;
 }
 async function followupCommand({actorId,taskId,requestId,expectedRevision,action,input}){
   const cmd=contracts.command({requestId,expectedRevision});
   if(!['CREATE','ATTACH','EVENT'].includes(action))throw invalid('Unsupported PO followup action.');
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user,config}=state;
     const receipt=await db.receipt(tx,'R10_FOLLOWUP',row.Id,user.Id,cmd,{action,input});
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)throw conflict('Current started task revision required.');
     if(!input||typeof input!=='object'||Array.isArray(input))throw invalid('Followup input required.');
     let id;
     await grantWrite(tx,sql,row.Id);
     if(action==='CREATE'){
       const f=po.followup({...input,marketplace:security.market(input.marketplace)});
       sellerScope(state,f.sellerId,f.marketplace);
       if(Date.parse(f.occurredAtUtc)>Date.parse(now())||Date.parse(f.dueAtUtc)<=Date.parse(now()))throw invalid('Source occurrence and next future deadline required.');
       const owner=await actor(tx,f.ownerId);access.assertPortfolio(owner,state.portfolio,{active:true});
       let key;
       if(f.kind==='MANUAL_PO'){
         if(!config.eligibleFcCodes.includes(f.fcCode))throw invalid('Unapproved FC.');
         const catalog=(await tx.request().input('seller',sql.VarChar(50),f.sellerId).input('asin',sql.NVarChar(100),f.asin).query(
           "SELECT TOP(2) Id FROM dbo.Asins WHERE SellerId=@seller AND AsinCode=@asin AND Status='Active' AND ISNULL(SellerPauseOwned,0)=0")).recordset;
         if(catalog.length!==1)throw invalid('Manual request needs exact active ASIN.');
         key=po.hash([f.kind,f.sellerId,f.marketplace,f.sourceAccountId,f.requestReference]);
       }else{
         const b=(await tx.request().input('id',sql.VarChar(50),f.batchId).input('task',sql.VarChar(50),row.Id).query(
           "SELECT ResultJson FROM dbo.PemsR10ImportBatches WHERE Id=@id AND TaskInstanceId=@task")).recordset[0];
         const failed=b&&JSON.parse(b.ResultJson).find(x=>x.index===f.rowIndex&&['REJECTED','CONFLICT_REQUIRES_REVIEW'].includes(x.result));
         if(!failed||failed.sellerId!==f.sellerId||failed.marketplace!==f.marketplace)throw invalid('Followup must target an actual failed row in this task.');
         key=po.hash([f.kind,f.batchId,f.rowIndex]);
       }
       const existing=(await tx.request().input('hash',sql.Char(64),key).query(
         "SELECT Id,RequestJson FROM dbo.PemsR10Followups WITH(UPDLOCK,HOLDLOCK) WHERE IdentityHash=@hash")).recordset[0];
       id=existing?.Id||generateId();
       if(existing&&po.hash(JSON.parse(existing.RequestJson))!==po.hash(f))throw conflict('Existing request cannot be overwritten; attach or record new evidence.');
       if(!existing)await tx.request().input('id',sql.VarChar(50),id).input('seller',sql.VarChar(50),f.sellerId)
         .input('market',sql.VarChar(50),f.marketplace).input('kind',sql.VarChar(20),f.kind).input('hash',sql.Char(64),key)
         .input('json',sql.NVarChar(sql.MAX),JSON.stringify(f)).input('actor',sql.VarChar(50),user.Id).query(
          "INSERT dbo.PemsR10Followups(Id,SellerId,Marketplace,RequestKind,IdentityHash,RequestJson,CreatedBy) VALUES(@id,@seller,@market,@kind,@hash,@json,@actor)");
     }else{
       if(Object.keys(input).some(k=>!['followupId','evidence'].includes(k)))throw invalid('Unexpected followup properties.');
       id=contracts.id(input.followupId);
       await tx.request().input('id',sql.VarChar(50),id).query('SELECT Id FROM dbo.PemsR10Followups WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id');
       const f=(await followupsFor(tx,state,true,id)).find(x=>x.id===id);
       if(!f)throw missing('Current seller PO request not found.');
       if(action==='EVENT'){
         if(!f.bound||f.status!=='OPEN')throw conflict('Attach an open request before recording evidence.');
         const e=po.followupEvent(input.evidence);
         if(Date.parse(e.occurredAtUtc)>Date.parse(now())||Date.parse(e.occurredAtUtc)<Date.parse(f.events.at(-1)?.occurredAtUtc||f.request.occurredAtUtc))throw invalid('Followup evidence timestamp invalid.');
         if(e.kind==='FOLLOW_UP'){
           if(Date.parse(e.dueAtUtc)<=Date.parse(now()))throw invalid('Followup must have future deadline.');
           const owner=await actor(tx,e.ownerId);access.assertPortfolio(owner,state.portfolio,{active:true});
         }
         if(e.kind==='CONFIRMED_LINE'){
           const l=await bound(tx,state,e.lineId);
           if(l.SellerId!==f.request.sellerId||l.Marketplace!==f.request.marketplace||
             (f.request.kind==='MANUAL_PO'&&(l.SourceAccountId!==f.request.sourceAccountId||l.AsinCode!==f.request.asin||l.FCCode!==f.request.fcCode||JSON.parse(l.LineJson).orderedQuantity!==f.request.quantity)))throw invalid('Confirmed PO line does not match the exact request.');
           if(f.request.kind==='IMPORT_ROW')throw invalid('Failed import rows require explicit withdrawal or follow-up; a different line cannot silently clear a failed row.');
         }
         await tx.request().input('id',sql.VarChar(50),generateId()).input('follow',sql.VarChar(50),id)
           .input('task',sql.VarChar(50),row.Id).input('json',sql.NVarChar(sql.MAX),JSON.stringify(e)).input('actor',sql.VarChar(50),user.Id)
           .input('rev',sql.Int,row.ReplacementRevision+1).input('hash',sql.Char(64),po.hash([e.kind,e.externalReceipt])).query(
           "INSERT dbo.PemsR10FollowupEvents(Id,FollowupId,TaskInstanceId,EventJson,ActorId,TaskRevision,ReceiptHash) VALUES(@id,@follow,@task,@json,@actor,@rev,@hash)");
       }
     }
     if(action!=='EVENT')await tx.request().input('task',sql.VarChar(50),row.Id).input('id',sql.VarChar(50),id).input('actor',sql.VarChar(50),user.Id).query(
       "IF NOT EXISTS(SELECT 1 FROM dbo.PemsR10FollowupBindings WITH(UPDLOCK,HOLDLOCK) WHERE TaskInstanceId=@task AND FollowupId=@id) INSERT dbo.PemsR10FollowupBindings(TaskInstanceId,FollowupId,CreatedBy) VALUES(@task,@id,@actor)");
     const revision=await advance(tx,row,user.Id,row.Status,'PO_FOLLOWUP_'+action,{followupId:id});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R10_FOLLOWUP',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,revision,followupId:id,externalActionPerformed:false});
   });
 }
 async function command({actorId,taskId,requestId,expectedRevision,action}){
   const cmd=contracts.command({requestId,expectedRevision}),moves={ACCEPT:['ASSIGNED','ACCEPTED'],START:['ACCEPTED','IN_PROGRESS'],RESTART_REWORK:['REWORK','IN_PROGRESS'],SUBMIT:['IN_PROGRESS','SUBMITTED']};
   if(!Object.hasOwn(moves,action))throw invalid('Unsupported PO task command.');
   return transaction(action==='SUBMIT'?'admit':'write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user}=state;
     const receipt=await db.receipt(tx,'R10_COMMAND',row.Id,user.Id,cmd,{action});if(receipt.replay)return receipt.replay;
     if(row.ReplacementRevision!==expectedRevision||row.Status!==moves[action][0])throw conflict('PO task revision or state changed.');
     let snapshot=null,submissionId=null;
     if(action==='SUBMIT'){
        await requireSharedMinimum(tx,sql,row);
       const firstPage=await records(tx,state,1,100);
       const total=firstPage.total;
       if(total>200)throw invalid('Submit complete PO lines or accountable request followups, up to 200 lines.');
       const secondPage=total>100?await records(tx,state,2,100):{lines:[],total};
       if(secondPage.total!==total)throw conflict('PO line population changed during submission.');
       const lines=[...firstPage.lines,...secondPage.lines];
       const followups=await followupsFor(tx,state,false);
       if((!total&&!followups.length)||total>200||lines.length!==total)throw invalid('Submit complete PO lines or accountable request followups, up to 200 lines.');
       const nowMs=Date.parse(now());
       if(lines.some(l=>!((l.progress.fullyInvoiced&&l.progress.acceptedQuantity===l.orderedQuantity&&!l.progress.priceDisputeOpen&&!l.progress.exceptionOpen)||(l.progress.externalClosed&&!l.progress.priceDisputeOpen&&!l.progress.exceptionOpen)||(l.progress.exceptionOpen&&l.progress.exceptionOwnerId&&Date.parse(l.progress.nextFollowUpAtUtc)>nowMs))))
         throw invalid('Every PO line requires reconciled invoices, external closure or a current owned follow-up.');
       const last=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
         "SELECT TOP(1) TaskRevision FROM dbo.PemsR10Reviews WHERE TaskInstanceId=@task AND Decision='RETURN_REWORK' ORDER BY TaskRevision DESC")).recordset[0];
       if(last){
         const newer=(await tx.request().input('task',sql.VarChar(50),row.Id).input('rev',sql.Int,last.TaskRevision).query(
           "SELECT TOP(1) Id FROM (SELECT Id FROM dbo.PemsR10Events WHERE TaskInstanceId=@task AND TaskRevision>@rev UNION ALL SELECT Id FROM dbo.PemsR10FollowupEvents WHERE TaskInstanceId=@task AND TaskRevision>@rev) changes")).recordset[0];
         if(!newer)throw conflict('Rework requires new PO evidence.');
       }
       const allBatches=(await tx.request().input('task',sql.VarChar(50),row.Id).query('SELECT Id,ResultJson FROM dbo.PemsR10ImportBatches WHERE TaskInstanceId=@task')).recordset;
       if(allBatches.some(b=>JSON.parse(b.ResultJson).some(r=>['REJECTED','CONFLICT_REQUIRES_REVIEW'].includes(r.result)&&!followups.some(f=>f.request.kind==='IMPORT_ROW'&&f.request.batchId===b.Id&&f.request.rowIndex===r.index))))throw invalid('Every failed import row needs an accountable followup.');
       if(followups.some(f=>f.status==='OPEN'&&Date.parse(f.dueAtUtc)<=nowMs))throw invalid('Every open request requires a current future followup.');
       snapshot={lines,followups};
     }
     await grantWrite(tx,sql,row.Id);
     const revision=await advance(tx,row,user.Id,moves[action][1],action);
     if(snapshot){
       submissionId=generateId();
       await tx.request().input('id',sql.VarChar(50),submissionId).input('task',sql.VarChar(50),row.Id)
        .input('version',sql.VarChar(50),row.ReplacementVersionId).input('revision',sql.Int,revision)
        .input('json',sql.NVarChar(sql.MAX),JSON.stringify(snapshot)).input('hash',sql.Char(64),po.hash(snapshot))
        .input('actor',sql.VarChar(50),user.Id).query("INSERT dbo.PemsR10Submissions(Id,TaskInstanceId,VersionId,TaskRevision,SnapshotJson,SnapshotHash,SubmittedBy) VALUES(@id,@task,@version,@revision,@json,@hash,@actor)");
     }
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R10_COMMAND',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,status:moves[action][1],revision,submissionId,invoiceVerified:false});
   });
 }
 async function list({actorId,mode='employee',page=1,limit=25}){
   const p=pagination(page,limit);
   if(!['employee','review','management'].includes(mode)||p.limit>50)
     throw invalid('Invalid PO task list mode or page size.');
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
       "JOIN dbo.PemsR10PoPolicies pol ON pol.VersionId=t.ReplacementVersionId "+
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
 async function sealedSubmission({actorId,taskId}){
   return transaction(null,async tx=>{
     const {row}=await authorized(tx,actorId,taskId,'view');
     const snapshot=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
       "SELECT TOP(1) Id,VersionId,TaskRevision,SnapshotJson,SnapshotHash,"+
       "SubmittedBy,SubmittedAtUtc FROM dbo.PemsR10Submissions "+
       "WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC"
     )).recordset[0];
     if(!snapshot)return {taskId:row.Id,complete:false,submission:null,rows:[]};
     const rows=JSON.parse(snapshot.SnapshotJson);
     if(!rows||!Array.isArray(rows.lines)||!Array.isArray(rows.followups)||rows.lines.length>200||(!rows.lines.length&&!rows.followups.length)||
       snapshot.VersionId!==row.ReplacementVersionId||
       po.hash(rows)!==snapshot.SnapshotHash)
       throw conflict('Sealed PO line review snapshot is corrupted or superseded.');
     return {taskId:row.Id,complete:true,rows:rows.lines,followups:rows.followups,
       submission:{id:snapshot.Id,revision:snapshot.TaskRevision,
         snapshotHash:snapshot.SnapshotHash,submittedBy:snapshot.SubmittedBy,
         submittedAtUtc:snapshot.SubmittedAtUtc},
       invoiceVerified:false,externalAccountingIntegration:false};
   });
 }
 async function review({actorId,taskId,requestId,expectedRevision,submissionId,
   decision,feedback=null}){
   const cmd=contracts.command({requestId,expectedRevision});
   submissionId=contracts.id(submissionId);
   if(!['APPROVE_WORK','RETURN_REWORK'].includes(decision))
     throw invalid('Only approved PO work or returned rework is permitted.');
   if(decision==='RETURN_REWORK'&&
      (typeof feedback!=='string'||feedback.trim().length<8))
     throw invalid('Line manager must explain the PO source follow-up rework.');
   if(feedback!=null&&(typeof feedback!=='string'||feedback.length>1500))
     throw invalid('PO reviewer feedback exceeds supported length.');
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'review');
     const {user,row}=state;
     const receipt=await db.receipt(tx,'R10_REVIEW',row.Id,user.Id,cmd,
       {submissionId,decision,feedback});
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='SUBMITTED'||row.ReplacementRevision!==expectedRevision)
       throw conflict('The current PO line source sheet is not ready for review.');
     const sealed=(await tx.request().input('id',sql.VarChar(50),submissionId)
       .input('task',sql.VarChar(50),row.Id).query(
       "SELECT Id,VersionId,SnapshotJson,SnapshotHash FROM dbo.PemsR10Submissions "+
       "WHERE Id=@id AND TaskInstanceId=@task"
     )).recordset[0];
     const latest=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
       "SELECT TOP(1) Id FROM dbo.PemsR10Submissions WHERE TaskInstanceId=@task "+
       "ORDER BY TaskRevision DESC"
     )).recordset[0]?.Id;
     if(!sealed||latest!==sealed.Id||
       sealed.VersionId!==row.ReplacementVersionId||
       po.hash(JSON.parse(sealed.SnapshotJson))!==sealed.SnapshotHash)
       throw conflict('Reviewer must use the exact latest immutable DF submission.');
     await grantWrite(tx,sql,row.Id);
     const next=decision==='APPROVE_WORK'?'APPROVED':'REWORK';
     const revision=await advance(tx,row,user.Id,next,decision,{
       submissionId,workApproved:next==='APPROVED',
       poClosedByReview:false,invoiceVerified:false});
     const reviewId=generateId();
     await tx.request().input('id',sql.VarChar(50),reviewId)
       .input('task',sql.VarChar(50),row.Id)
       .input('submission',sql.VarChar(50),submissionId)
       .input('revision',sql.Int,revision)
       .input('reviewer',sql.VarChar(50),user.Id)
       .input('decision',sql.VarChar(20),decision)
       .input('feedback',sql.NVarChar(1500),feedback?.trim()||null).query(
       "INSERT dbo.PemsR10Reviews(Id,TaskInstanceId,SubmissionId,TaskRevision,"+
       "ReviewerId,Decision,Feedback) "+
       "VALUES(@id,@task,@submission,@revision,@reviewer,@decision,@feedback)"
     );
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R10_REVIEW',row.Id,user.Id,cmd,receipt.payloadHash,{
       reviewId,taskId:row.Id,status:next,revision,
       workApproved:next==='APPROVED',invoiceVerified:false
     });
   });
 }


 return {status,publish,publishedPolicy,assign,importLines,event,followupCommand,list,workspace,timeline,sealedSubmission,command,review};
}
let live;
function service(){
 if(!live){
   const db=require('../../database/db');
   live=makePoR10({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,
     security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});
 }
 return live;
}
const METHODS=['status','publish','publishedPolicy','assign','importLines','event','followupCommand','list','workspace','timeline','sealedSubmission','command','review'];
module.exports={enabled,makePoR10,...Object.fromEntries(METHODS.map(k=>[k,args=>service()[k](args)]))};
