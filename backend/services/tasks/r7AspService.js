'use strict';
const routingPolicy=require('./r25RoutingPolicy');
const r25Scope=require('./r25Scope');
const {requireSharedMinimum}=require('./evidenceStorage');
const {assertAssignmentRouting,assertCurrentOwner}=require('./assignmentRouting');
const {scopedMatch,exactCandidates}=require('./ruleTaskScope');
const {assertAdmissionContext}=require('./r18AdmissionContext');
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
 const transaction=(mode,fn, existingTx=null)=>{
   gate();
   const run=async tx=>{
     await schema(tx);
     if(mode)await runtime.assertAllowed(mode,{transaction:tx,force:true});
     return fn(tx);
   };
   return existingTx?run(existingTx):db.transaction(run);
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
     "i.ReplacementVersionId,i.AssignedTo,i.ReviewerId,i.DueDate,i.Priority,JSON_VALUE(i.ViewDefinitionSnapshot,'$.ruleScope') ruleScope "+
     "FROM dbo.PemsTaskInstances i WITH(UPDLOCK,HOLDLOCK) "+
     "JOIN dbo.PemsR7AspPolicies p ON p.VersionId=i.ReplacementVersionId WHERE i.Id=@id"
   )).recordset[0];
   if(!t)throw missing('Exact R7 pricing task unavailable.');
   return t;
 }
 async function authorized(tx,actorId,taskId,mode='view'){
   const user=await current(tx,actorId),row=await task(tx,taskId);
   const sellers=await access.taskPortfolio(tx,row.Id);
   if(user.Id===row.ReviewerId&&user.Id!==row.AssignedTo&&(mode==='review'||!(security.globalUser(user)&&require('./currentAccess').grant(user,'tasks_manage'))))await r25Scope.assertSupervisor(tx,sql,row.AssignedTo,user.Id);
   if(mode==='review'&&(user.Id!==row.ReviewerId||user.Id===row.AssignedTo))throw forbidden();
   assertTask(user,row,sellers,mode,deps);
   if(mode!=='view')access.assertPortfolio(user,sellers,{active:true});
   if(row.ruleScope==='true'&&(mode!=='view'||!(security.globalUser(user)&&grant(user,'tasks_manage'))))await assertCurrentOwner(tx,sql,row.AssignedTo,sellers);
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
       d.policy.review?.mode!=='HUMAN'||(!routingPolicy.dynamic(d.policy)&&!d.policy.review?.reviewerId)||
       d.policy.completion?.mode!=='MONITORING_DISPOSITION'||
       !routingPolicy.valid(d.policy))
       throw invalid('R7 requires explicit manual assignment, independent review and monitoring disposition.');
     if(JSON.stringify([config.baselineSource,...config.observationSources].sort())!==
       JSON.stringify([...(d.policy.sources?.allowedSourceKeys||[])].sort()))
       throw invalid('Template approved source keys differ from the pinned ASP policy.');
     if(routingPolicy.dynamic(d.policy)){await r25Scope.schema(tx,sql);}else{
      const reviewer=await current(tx,d.policy.review.reviewerId);
     assertCapability(reviewer,'tasks_approve');
     if(d.policy.assignment.assigneeIds?.includes(reviewer.Id))
       throw invalid('Line manager reviewer must be independent from employees.');
     for(const userId of d.policy.assignment.assigneeIds||[]){
       const u=await current(tx,userId);assertCapability(u,'tasks_execute');
     }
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
 async function importBaseline({actorId,versionId,requestId,expectedRevision,rows}){
   const cmd=contracts.command({requestId,expectedRevision});
   if(expectedRevision!==0)throw invalid('Baseline import starts at command revision zero.');
   if(!Array.isArray(rows)||rows.length<1||rows.length>200)
     throw invalid('Supply 1 to 200 exact Accounting Central baseline rows.');
   const entries=rows.map(asp.baseline);
   if(new Set(entries.map(r=>r.sellerId+':'+r.catalogId+':'+r.effectiveAtUtc)).size!==entries.length)
     throw invalid('Duplicate price baseline identity and effective date.');
   return transaction('write',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v}=await version(tx,versionId,true);
     if(v.Status!=='PUBLISHED'||v.IsActive||v.AutoAssign||v.RetiredAt)
       throw conflict('Only approved inactive ASP policy accepts baseline data.');
     const {config}=await pinnedPolicy(tx,v.Id);
     if(entries.some(e=>e.currency!==config.currency||e.taxBasis!==config.taxBasis||
       e.unitBasis!==config.unitBasis))
       throw invalid('Accounting Central rows do not match the published tax/unit basis.');
     const receipt=await db.receipt(tx,'R7_BASELINE',v.Id,manager.Id,cmd,{entries});
     const ids=[...new Set(entries.map(e=>e.sellerId))].sort();
     const sellers=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(ids)).query(
       "SELECT s.Id,s.Marketplace,s.IsActive FROM dbo.Sellers s "+
       "JOIN OPENJSON(@ids) j ON j.value=s.Id"
     )).recordset;
     if(sellers.length!==ids.length||sellers.some(s=>!s.IsActive))
       throw forbidden();
     access.assertPortfolio(manager,sellers,{active:true});
     if(entries.some(e=>!sellers.some(s=>s.Id===e.sellerId&&
       security.market(s.Marketplace)===security.market(e.marketplace))))
       throw forbidden();
     if(receipt.replay)return receipt.replay;
     const matches=(await tx.request().input('rows',sql.NVarChar(sql.MAX),
       JSON.stringify(entries)).query(
       "SELECT DISTINCT a.Id FROM dbo.Asins a WITH(HOLDLOCK) "+
       "JOIN OPENJSON(@rows) WITH(CatalogId varchar(50) '$.catalogId',"+
       "SellerId varchar(50) '$.sellerId',AsinCode nvarchar(100) '$.asin') x "+
       "ON a.Id=x.CatalogId AND a.SellerId=x.SellerId AND a.AsinCode=x.AsinCode "+
       "WHERE a.Status='Active' AND ISNULL(a.SellerPauseOwned,0)=0"
     )).recordset;
     if(matches.length!==new Set(entries.map(x=>x.catalogId)).size)
       throw invalid('Approved baseline references an inactive or mismatched ASIN.');
     for(const e of entries){
       await tx.request().input('id',sql.VarChar(50),generateId())
         .input('version',sql.VarChar(50),v.Id)
         .input('seller',sql.VarChar(50),e.sellerId)
         .input('market',sql.VarChar(50),security.market(e.marketplace))
         .input('catalog',sql.VarChar(50),e.catalogId)
         .input('asin',sql.NVarChar(100),e.asin)
         .input('paise',sql.BigInt,e.pricePaise)
         .input('tax',sql.VarChar(12),e.taxBasis)
         .input('unit',sql.VarChar(8),e.unitBasis)
         .input('effective',sql.DateTime2(3),new Date(e.effectiveAtUtc))
         .input('priceList',sql.NVarChar(100),e.approvedVersion)
         .input('receipt',sql.NVarChar(200),e.accountingReceipt)
         .input('doc',sql.Char(64),e.documentHash)
         .input('actor',sql.VarChar(50),manager.Id).query(
         "INSERT dbo.PemsR7ApprovedBaselines(Id,VersionId,SellerId,Marketplace,"+
         "CatalogId,AsinCode,ApprovedPaise,Currency,TaxBasis,UnitBasis,EffectiveAtUtc,"+
         "ApprovedVersion,AccountingReceipt,DocumentHash,ApprovedBy) "+
         "VALUES(@id,@version,@seller,@market,@catalog,@asin,@paise,'INR',@tax,@unit,"+
         "@effective,@priceList,@receipt,@doc,@actor)"
       );
     }
     await db.audit(tx,{kind:'VERSION',resourceId:v.Id,actorId:manager.Id,
       action:'R7_ACCOUNTING_BASELINE_IMPORTED',details:{count:entries.length,
         requestId,documentHashes:[...new Set(entries.map(e=>e.documentHash))],
         independentlyCertified:false}});
     return db.putReceipt(tx,'R7_BASELINE',v.Id,manager.Id,cmd,receipt.payloadHash,{
       versionId:v.Id,imported:entries.length,immutable:true,
       source:'ACCOUNTING_CENTRAL',sourceAuthenticated:false
     });
   });
 }
 async function assign({actorId,versionId,requestId,expectedRevision,
   assigneeId,reviewerId,sellerIds:chosen,dueAtUtc}, scheduled=null){
    assertAdmissionContext(scheduled,requestId,chosen);
   const rulePins=scheduled?.kind==='RULE'?scheduled.catalog:null;
   const cmd=contracts.command({requestId,expectedRevision});
   if(expectedRevision!==0)throw invalid('New R7 assignment starts at revision zero.');
   versionId=contracts.id(versionId);assigneeId=contracts.id(assigneeId);
   reviewerId=contracts.id(reviewerId);chosen=sellerIds(chosen);
   const due=contracts.utc(dueAtUtc);
   if(new Date(due)<=clock())throw invalid('ASP task due time must be in the future.');
   if(assigneeId===reviewerId)throw invalid('Employee and line manager reviewer must differ.');
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,definition:d}=await version(tx,versionId,true);
     if(v.Status!=='PUBLISHED'||v.IsActive||v.AutoAssign||v.RetiredAt)
       throw conflict('Only a published inactive ASP template version may assign.');
     if(!routingPolicy.matches(d.policy,assigneeId,reviewerId))
       throw conflict('Executor and reviewer differ from approved ASP template.');
     const {config,policyHash}=await pinnedPolicy(tx,v.Id);
     const receipt=await db.receipt(tx,'R7_ASSIGN',v.TemplateId,manager.Id,cmd,{
       versionId,assigneeId,reviewerId,sellerIds:chosen,dueAtUtc:due,...(rulePins&&{rulePins})});
     const worker=await current(tx,assigneeId),reviewer=await current(tx,reviewerId);
     assertCapability(worker,'tasks_execute');assertCapability(reviewer,'tasks_approve');
     const sellers=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(chosen))
       .query("SELECT s.Id,s.Name,s.Marketplace,s.IsActive FROM dbo.Sellers s "+
       "JOIN OPENJSON(@ids) x ON x.value=s.Id ORDER BY s.Id")).recordset;
     if(sellers.length!==chosen.length||sellers.some(s=>!s.IsActive))throw forbidden();
     for(const actor of [manager,worker,reviewer])access.assertPortfolio(actor,sellers,{active:true});
     await assertAssignmentRouting(tx,sql,assigneeId,reviewerId,chosen);
      if(receipt.replay)return receipt.replay;
     // Pick exactly one latest effective approved snapshot per seller/catalog,
     // never silently substitute a future price list or a different seller.
     const candidateRequest=tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(chosen))
       .input('version',sql.VarChar(50),v.Id).input('now',sql.DateTime2(3),clock());
     if(rulePins)candidateRequest.input('ruleItems',sql.NVarChar(sql.MAX),JSON.stringify(rulePins));
     const candidates=(await candidateRequest.query(
       "WITH latest AS(SELECT b.*,ROW_NUMBER() OVER("+
       "PARTITION BY b.SellerId,b.CatalogId ORDER BY b.EffectiveAtUtc DESC,b.Id DESC) rn "+
       "FROM dbo.PemsR7ApprovedBaselines b WITH(HOLDLOCK) "+
       "JOIN OPENJSON(@ids) x ON x.value=b.SellerId "+
       "WHERE b.VersionId=@version AND b.EffectiveAtUtc<=@now) "+
       "SELECT b.Id baselineId,b.SellerId sellerId,b.Marketplace marketplace,"+
       "b.CatalogId catalogId,b.AsinCode asin,a.Brand brand,b.ApprovedPaise approvedPaise "+
       "FROM latest b JOIN dbo.Asins a ON a.Id=b.CatalogId AND a.SellerId=b.SellerId "+
       "AND a.AsinCode=b.AsinCode WHERE b.rn=1 AND a.Status='Active' "+
       "AND ISNULL(a.SellerPauseOwned,0)=0 "+(rulePins?'AND '+scopedMatch+' ':'')+"ORDER BY b.SellerId,b.CatalogId"
     )).recordset;
     if(rulePins)exactCandidates(rulePins,candidates,{baseline:true});
     if(!candidates.length)throw invalid('No currently effective approved prices for these sellers.');
     if(candidates.length>200)throw invalid('More than 200 active approved ASINs. Split the assignment.');
     if(chosen.some(id=>!candidates.some(c=>c.sellerId===id)))
       throw invalid('Every seller needs a valid effective Accounting Central baseline.');
     if(candidates.some(c=>!sellers.some(s=>s.Id===c.sellerId&&
       security.market(s.Marketplace)===security.market(c.marketplace))))
       throw forbidden();
     if(candidates.some(c=>!Number.isSafeInteger(Number(c.approvedPaise))))
       throw conflict('Approved paise cannot be represented safely.');
     const taskId=generateId(),at=scheduled?new Date(scheduled.atUtc):clock();
     const view=JSON.stringify({r4Renderer:'ASP_RECONCILIATION_V1',schemaVersion:1,
       versionId:v.Id,profileKey:'ASP_RECONCILIATION',policyHash,...(rulePins&&{ruleScope:true}),...(scheduled?.employeeGrouped&&{employeeGrouped:true})});
     await tx.request().input('template',sql.VarChar(50),v.TemplateId)
       .input('version',sql.VarChar(50),v.Id).input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsR4AdmissionGrants(TransactionId,TemplateId,VersionId,GrantedBy) "+
       "VALUES(CURRENT_TRANSACTION_ID(),@template,@version,@actor)"
     );
     await tx.request().input('id',sql.VarChar(50),taskId)
       .input('code',sql.VarChar(30),'TASK-'+taskId)
       .input('template',sql.VarChar(50),v.TemplateId)
       .input('seller',sql.VarChar(50),sellers.length===1?sellers[0].Id:null)
       .input('sellerName',sql.NVarChar(200),
         sellers.length===1?sellers[0].Name:sellers.length+' sellers')
       .input('worker',sql.VarChar(50),assigneeId)
       .input('reviewer',sql.VarChar(50),reviewerId)
       .input('title',sql.NVarChar(500),d.name)
       .input('description',sql.NVarChar(sql.MAX),'Approved ASP comparison and vendor correction follow-up')
       .input('priority',sql.VarChar(20),d.priority)
       .input('due',sql.DateTime2(3),new Date(due))
       .input('now',sql.DateTime2(3),at)
       .input('view',sql.NVarChar(sql.MAX),view)
       .input('version',sql.VarChar(50),v.Id).query(
       "INSERT dbo.PemsTaskInstances(Id,InstanceCode,TemplateId,SellerId,SellerName,"+
       "AssignedTo,ReviewerId,Status,ReviewStatus,Frequency,Title,Description,Priority,DueDate,"+
       "ViewDefinitionSnapshot,ReplacementVersionId,ReplacementOccurrenceUtc,"+
       "ReplacementOriginalAssigneeId) VALUES(@id,@code,@template,@seller,@sellerName,"+
       "@worker,@reviewer,'DRAFT','NOT_REVIEWED','ONE_TIME',@title,@description,"+
       "@priority,@due,@view,@version,@now,@worker)"
     );
     await grantWrite(tx,sql,taskId);
     for(let idx=0;idx<sellers.length;idx++){
       const seller=sellers[idx];
       await tx.request().input('id',sql.VarChar(50),generateId())
         .input('task',sql.VarChar(50),taskId)
         .input('seller',sql.VarChar(50),seller.Id)
         .input('name',sql.NVarChar(200),seller.Name)
         .input('pos',sql.Int,idx)
         .input('market',sql.VarChar(50),security.market(seller.Marketplace)).query(
         "INSERT dbo.PemsTaskBrands(Id,TaskInstanceId,SellerId,SellerName,SortOrder,MarketplaceSnapshot) "+
         "VALUES(@id,@task,@seller,@name,@pos,@market)"
       );
     }
     const r=(await tx.request().input('task',sql.VarChar(50),taskId)
       .input('candidateJson',sql.NVarChar(sql.MAX),JSON.stringify(candidates)).query(
       "DECLARE @pins TABLE(Id varchar(50),SellerId varchar(50),CatalogId varchar(50),AsinCode nvarchar(100));"+
       "INSERT dbo.PemsTaskCatalogItems(Id,TaskInstanceId,SellerId,Marketplace,CatalogId,AsinCode,Brand,SignalCode) "+
       "OUTPUT inserted.Id,inserted.SellerId,inserted.CatalogId,inserted.AsinCode "+
       "INTO @pins(Id,SellerId,CatalogId,AsinCode) "+
       "SELECT LEFT(REPLACE(CONVERT(varchar(36),NEWID()),'-',''),24),@task,x.SellerId,"+
       "x.Marketplace,x.CatalogId,x.AsinCode,x.Brand,'ASP' FROM OPENJSON(@candidateJson) WITH("+
       "SellerId varchar(50) '$.sellerId',Marketplace varchar(50) '$.marketplace',"+
       "CatalogId varchar(50) '$.catalogId',AsinCode nvarchar(100) '$.asin',"+
       "Brand nvarchar(255) '$.brand') x; "+
       "INSERT dbo.PemsR7AspItems(Id,TaskInstanceId,SellerId,Marketplace,CatalogId,AsinCode,BaselineId) "+
       "SELECT p.Id,@task,p.SellerId,x.Marketplace,p.CatalogId,p.AsinCode,x.BaselineId "+
       "FROM @pins p JOIN OPENJSON(@candidateJson) WITH("+
       "SellerId varchar(50) '$.sellerId',Marketplace varchar(50) '$.marketplace',"+
       "CatalogId varchar(50) '$.catalogId',AsinCode nvarchar(100) '$.asin',"+
       "BaselineId varchar(50) '$.baselineId') x "+
       "ON x.SellerId=p.SellerId AND x.CatalogId=p.CatalogId AND x.AsinCode=p.AsinCode; "+
       "SELECT @@ROWCOUNT n"
     )).recordset[0];
     if(Number(r?.n)!==candidates.length)throw conflict('Approved ASP catalog pinning changed.');
     const revision=await advance(tx,{Id:taskId,ReplacementRevision:0,
       Status:'DRAFT',AssignedTo:assigneeId,ReviewerId:reviewerId},
       manager.Id,'ASSIGNED','ASSIGNED',{items:candidates.length,sellers:chosen,
         approvedPolicyHash:policyHash});
     await tx.request().input('id',sql.VarChar(50),generateId())
       .input('template',sql.VarChar(50),v.TemplateId)
       .input('profile',sql.VarChar(50),'ASP_RECONCILIATION')
       .input('key',sql.NVarChar(200),scheduled?scheduled.occurrenceKey:'manual:'+requestId)
       .input('group',sql.NVarChar(200),assigneeId)
       .input('when',sql.DateTime2(3),at)
       .input('version',sql.VarChar(50),v.Id)
       .input('task',sql.VarChar(50),taskId)
       .input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsTaskOccurrenceIdentities(Id,TemplateId,ProfileKey,OccurrenceKey,"+
       "GroupKey,ScheduledAtUtc,VersionId,TaskInstanceId,Disposition,CreatedBy) "+
       "VALUES(@id,@template,@profile,@key,@group,@when,@version,@task,'LINKED',@actor)"
     );
     await revokeWrite(tx,sql,taskId);
     await tx.request().query("DELETE dbo.PemsR4AdmissionGrants "+
       "WHERE TransactionId=CURRENT_TRANSACTION_ID()");
     return db.putReceipt(tx,'R7_ASSIGN',v.TemplateId,manager.Id,cmd,receipt.payloadHash,{
       id:taskId,versionId:v.Id,status:'ASSIGNED',revision,
       itemCount:candidates.length});
   }, scheduled?.tx);
 }

 async function list({actorId,mode='employee',page=1,limit=25}){
   const p=pagination(page,limit);
   if(!['employee','review','management'].includes(mode))throw invalid('Invalid R7 task view mode.');
   return transaction(null,async tx=>{
     const user=await current(tx,actorId);
     if(mode==='review')assertCapability(user,'tasks_approve');
     if(mode==='management'&&!(security.globalUser(user)&&grant(user,'tasks_manage')))
       throw forbidden();
     const scope=mode==='employee'?'t.AssignedTo=@actor':mode==='review'?
       "t.ReviewerId=@actor AND t.Status IN('SUBMITTED','APPROVED')":'1=1';
     const rows=(await tx.request().input('actor',sql.VarChar(50),user.Id)
       .input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
       "SELECT t.Id FROM dbo.PemsTaskInstances t "+
       "JOIN dbo.PemsR7AspPolicies pol ON pol.VersionId=t.ReplacementVersionId "+
       "WHERE "+scope+" ORDER BY t.DueDate,t.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
     )).recordset;
     const tasks=[];
     for(const t of rows){
       try{
         const {row,sellers}=await authorized(tx,user.Id,t.Id,
           mode==='review'?'review':'view');
         tasks.push({id:row.Id,title:row.Title,status:row.Status,
           revision:row.ReplacementRevision,dueAtUtc:row.DueDate,
           assignedTo:row.AssignedTo,reviewerId:row.ReviewerId,sellers:sellers.length});
       }catch(e){if(e.status!==403&&e.status!==404)throw e;}
     }
     return {tasks,pagination:{page:p.page,limit:p.limit,hasMore:rows.length===p.limit}};
   });
 }
 async function workspace({actorId,taskId,page=1,limit=50,sellerId='' }){
   const p=pagination(page,limit);
   if(p.limit>100||typeof sellerId!=='string'||sellerId.length>50)
     throw invalid('Invalid ASP workspace seller or page limit.');
   return transaction(null,async tx=>{
     const {row,sellers,config}=await authorized(tx,actorId,taskId,'view');
     if(sellerId&&!sellers.some(s=>s.Id===sellerId))throw forbidden();
     const req=()=>tx.request().input('task',sql.VarChar(50),row.Id)
       .input('seller',sql.VarChar(50),sellerId);
     const total=Number((await req().query(
       "SELECT COUNT_BIG(*) n FROM dbo.PemsR7AspItems "+
       "WHERE TaskInstanceId=@task AND (@seller='' OR SellerId=@seller)"
     )).recordset[0].n);
     const items=(await req().input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
       "SELECT i.Id id,i.SellerId sellerId,i.Marketplace marketplace,"+
       "i.CatalogId catalogId,i.AsinCode asin,b.Id baselineId,"+
       "b.ApprovedPaise approvedPaise,b.Currency currency,b.TaxBasis taxBasis,"+
       "b.UnitBasis unitBasis,b.EffectiveAtUtc effectiveAtUtc,"+
       "b.ApprovedVersion approvedVersion,b.AccountingReceipt accountingReceipt,"+
       "b.DocumentHash documentHash,c.Brand brand,"+
       "o.Id observationId,o.PricePaise observedPaise,o.SourceKey observedSource,"+
       "o.SourceProvenance provenance,o.SourceReceipt observedReceipt,"+
       "o.ObservedAtUtc observedAtUtc,o.ComparisonStatus status,"+
       "o.ComparisonReason comparisonReason,o.DeltaPaise deltaPaise,"+
       "o.AbsoluteVariancePaise absoluteVariancePaise,o.Note observationNote,"+
       "pc.Id caseId,pc.Status caseStatus "+
       "FROM dbo.PemsR7AspItems i JOIN dbo.PemsR7ApprovedBaselines b "+
       "ON b.Id=i.BaselineId JOIN dbo.PemsTaskCatalogItems c ON c.Id=i.Id "+
       "OUTER APPLY(SELECT TOP(1) * FROM dbo.PemsR7Observations x "+
       "WHERE x.ItemId=i.Id AND x.TaskInstanceId=i.TaskInstanceId "+
       "ORDER BY x.TaskRevision DESC,x.Id DESC) o "+
       "LEFT JOIN dbo.PemsR7PriceCases pc ON pc.SellerId=i.SellerId "+
       "AND pc.Marketplace=i.Marketplace AND pc.CatalogId=i.CatalogId "+
       "WHERE i.TaskInstanceId=@task AND (@seller='' OR i.SellerId=@seller) "+
       "ORDER BY i.SellerId,i.AsinCode,i.Id "+
       "OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
     )).recordset.map(x=>({...x,
       approvedPrice:asp.display(Number(x.approvedPaise)),
       observedPrice:x.observedPaise==null?null:asp.display(Number(x.observedPaise)),
       delta:x.deltaPaise==null?null:asp.display(Number(x.deltaPaise)),
       absVariance:x.absoluteVariancePaise==null?null:asp.display(Number(x.absoluteVariancePaise))
     }));
     const submitted=(await req().query(
       "SELECT TOP(1) Id id,TaskRevision revision,SnapshotHash snapshotHash,"+
       "SubmittedAtUtc submittedAtUtc FROM dbo.PemsR7Submissions "+
       "WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC"
     )).recordset[0]||null;
     const reviews=(await req().query(
       "SELECT r.Id id,r.SubmissionId submissionId,r.ItemId itemId,"+
       "r.Decision decision,r.Feedback feedback,r.ReviewerId reviewerId,"+
       "r.ReviewRevision revision,r.CreatedAtUtc createdAtUtc "+
       "FROM dbo.PemsR7ReviewRows r WHERE r.TaskInstanceId=@task "+
       "ORDER BY r.CreatedAtUtc DESC"
     )).recordset;
     const handoffs=(await req().query(
       "SELECT h.Id id,h.ItemId itemId,h.ReviewId reviewId,"+
       "h.PriceCaseId caseId,h.OwnerId ownerId,h.RecipientName recipientName,"+
       "h.ExternalReference externalReference,h.RequestedCorrectionPaise expectedPaise,"+
       "h.DeadlineAtUtc deadlineAtUtc,h.State state,h.LatestReceipt latestReceipt,"+
       "h.LatestReportedAtUtc lastReportedAtUtc,"+
       "i.AsinCode asin,i.SellerId sellerId,b.ApprovedPaise approvedPaise,"+
       "b.TaxBasis taxBasis,b.UnitBasis unitBasis,b.ApprovedVersion approvedVersion,"+
       "b.EffectiveAtUtc effectiveAtUtc "+
       "FROM dbo.PemsR7VendorHandoffs h "+
       "JOIN dbo.PemsR7AspItems i ON i.Id=h.ItemId AND i.TaskInstanceId=h.TaskInstanceId "+
       "JOIN dbo.PemsR7ApprovedBaselines b ON b.Id=i.BaselineId "+
       "WHERE h.TaskInstanceId=@task "+
       "ORDER BY h.CreatedAtUtc DESC"
     )).recordset;
     const rechecks=(await req().query(
       "SELECT r.Id id,r.ItemId itemId,r.HandoffId handoffId,"+
       "r.PricePaise pricePaise,r.Currency currency,r.TaxBasis taxBasis,"+
       "r.UnitBasis unitBasis,r.SourceKey source,r.SourceProvenance provenance,"+
       "r.SourceReceipt receipt,r.ObservedAtUtc observedAtUtc,r.Status status,"+
       "r.ComparisonReason comparisonReason,r.DeltaPaise deltaPaise,"+
       "r.AbsoluteVariancePaise absoluteVariancePaise,r.CreatedAtUtc createdAtUtc "+
       "FROM dbo.PemsR7Rechecks r WHERE r.TaskInstanceId=@task "+
       "ORDER BY r.CreatedAtUtc DESC"
     )).recordset;
     const countBy=Object.fromEntries(['EXCEPTION','IN_TOLERANCE','UNAVAILABLE']
       .map(k=>[k,items.filter(x=>x.status===k).length]));
     return {
       task:{id:row.Id,title:row.Title,status:row.Status,reviewStatus:row.ReviewStatus,
         revision:row.ReplacementRevision,versionId:row.ReplacementVersionId,
         assignedTo:row.AssignedTo,reviewerId:row.ReviewerId,dueAtUtc:row.DueDate},
       sellers:sellers.map(s=>({id:s.Id,marketplace:s.Marketplace})),
       policy:{currency:config.currency,tolerancePaise:500,taxBasis:config.taxBasis,
         unitBasis:config.unitBasis,maxObservationAgeMinutes:config.maxObservationAgeMinutes,
         observationSources:config.observationSources},
       items,pagination:{page:p.page,limit:p.limit,total},
       pageSummary:countBy,submitted,reviews,handoffs,rechecks,
       liveAccountingConnected:false,autoPriceWrite:false,certifiedCorrection:false
     };
   });
 }
 async function sealedSheet({actorId,taskId}){
   return transaction(null,async tx=>{
     const {row}=await authorized(tx,actorId,taskId,'view');
     const sealed=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
       "SELECT TOP(1) Id,VersionId,TaskRevision,SnapshotJson,SnapshotHash,"+
       "SubmittedBy,SubmittedAtUtc FROM dbo.PemsR7Submissions "+
       "WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC"
     )).recordset[0];
     if(!sealed)return {taskId:row.Id,submission:null,rows:[],complete:false};
     const snapshot=JSON.parse(sealed.SnapshotJson);
     if(!Array.isArray(snapshot)||!snapshot.length||snapshot.length>200||
       asp.hex(snapshot)!==sealed.SnapshotHash||
       sealed.VersionId!==row.ReplacementVersionId)
       throw conflict('The source dispute snapshot is missing or its integrity has changed.');
     const rows=snapshot.map(r=>({
       id:r.itemId,itemId:r.itemId,asin:r.asin,sellerId:r.sellerId,
       marketplace:r.marketplace,catalogId:r.catalogId,baselineId:r.baselineId,
       approvedPrice:asp.display(Number(r.approvedPaise)),
       observedPrice:r.observedPaise==null?null:asp.display(Number(r.observedPaise)),
       delta:r.deltaPaise==null?null:asp.display(Number(r.deltaPaise)),
       absoluteVariance:r.absoluteVariancePaise==null?null:
         asp.display(Number(r.absoluteVariancePaise)),
       status:r.status,reason:r.reason,
       approvedVersion:r.approvedVersion,accountingReceipt:r.accountingReceipt,
       documentHash:r.documentHash,taxBasis:r.taxBasis,unitBasis:r.unitBasis,
       effectiveAtUtc:r.effectiveAtUtc,source:r.source,
       observedAtUtc:r.observedAtUtc,observedReceipt:r.observedReceipt,
       observationId:r.observationId,caseId:r.caseId
     }));
     return {taskId:row.Id,submission:{
       id:sealed.Id,versionId:sealed.VersionId,revision:sealed.TaskRevision,
       snapshotHash:sealed.SnapshotHash,submittedBy:sealed.SubmittedBy,
       submittedAtUtc:sealed.SubmittedAtUtc},
       rows,complete:true,
       reviewable:['SUBMITTED','APPROVED'].includes(row.Status),
       businessCorrectionVerified:false};
   });
 }
 async function observe({actorId,taskId,requestId,expectedRevision,observation}){
   const cmd=contracts.command({requestId,expectedRevision}),input=asp.observed(observation);
   return transaction('write',async tx=>{
     const {user,row,config}=await authorized(tx,actorId,taskId,'execute');
     const receipt=await db.receipt(tx,'R7_OBSERVE',row.Id,user.Id,cmd,input);
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)
       throw conflict('ASP work must be in progress at the current revision.');
     const found=(await tx.request().input('task',sql.VarChar(50),row.Id)
       .input('item',sql.VarChar(50),input.itemId).query(
       "SELECT i.Id,i.SellerId,i.Marketplace,i.CatalogId,i.AsinCode,"+
       "b.ApprovedPaise approvedPaise,b.Currency currency,b.TaxBasis taxBasis,"+
       "b.UnitBasis unitBasis,b.EffectiveAtUtc effectiveAtUtc "+
       "FROM dbo.PemsR7AspItems i JOIN dbo.PemsR7ApprovedBaselines b "+
       "ON b.Id=i.BaselineId WHERE i.TaskInstanceId=@task AND i.Id=@item"
     )).recordset[0];
     if(!found)throw missing('Observed ASP item not assigned to this exact task.');
     const base={sellerId:found.SellerId,marketplace:found.Marketplace,
       catalogId:found.CatalogId,asin:found.AsinCode,
       approvedPaise:Number(found.approvedPaise),currency:found.currency,
       taxBasis:found.taxBasis,unitBasis:found.unitBasis,
       effectiveAtUtc:new Date(found.effectiveAtUtc).toISOString()};
     const result=asp.compare({config,base,reading:input,nowUtc:now()});
     await grantWrite(tx,sql,row.Id);
     const observationId=generateId();
     await tx.request().input('id',sql.VarChar(50),observationId)
       .input('task',sql.VarChar(50),row.Id).input('item',sql.VarChar(50),input.itemId)
       .input('paise',sql.BigInt,input.pricePaise)
       .input('tax',sql.VarChar(12),input.taxBasis)
       .input('unit',sql.VarChar(8),input.unitBasis)
       .input('source',sql.VarChar(30),input.source)
       .input('provenance',sql.VarChar(12),input.provenance)
       .input('reference',sql.NVarChar(200),input.receiptId)
       .input('observed',sql.DateTime2(3),new Date(input.observedAtUtc))
       .input('note',sql.NVarChar(1200),input.note)
       .input('state',sql.VarChar(20),result.status)
       .input('reason',sql.VarChar(70),result.reason)
       .input('delta',sql.BigInt,result.deltaPaise)
       .input('abs',sql.BigInt,result.absoluteVariancePaise)
       .input('actor',sql.VarChar(50),user.Id)
       .input('revision',sql.Int,row.ReplacementRevision+1).query(
       "INSERT dbo.PemsR7Observations(Id,TaskInstanceId,ItemId,PricePaise,"+
       "Currency,TaxBasis,UnitBasis,SourceKey,SourceProvenance,SourceReceipt,"+
       "ObservedAtUtc,Note,ComparisonStatus,ComparisonReason,DeltaPaise,"+
       "AbsoluteVariancePaise,ActorId,TaskRevision) "+
       "VALUES(@id,@task,@item,@paise,'INR',@tax,@unit,@source,@provenance,"+
       "@reference,@observed,@note,@state,@reason,@delta,@abs,@actor,@revision)"
     );
     let caseId=null;
     if(result.status==='EXCEPTION'){
       const record=(await tx.request().input('seller',sql.VarChar(50),base.sellerId)
         .input('market',sql.VarChar(50),base.marketplace)
         .input('catalog',sql.VarChar(50),base.catalogId).query(
         "SELECT TOP(1) Id FROM dbo.PemsR7PriceCases WITH(UPDLOCK,HOLDLOCK) "+
         "WHERE SellerId=@seller AND Marketplace=@market AND CatalogId=@catalog"
       )).recordset[0];
       caseId=record?.Id||generateId();
       if(!record){
         await tx.request().input('id',sql.VarChar(50),caseId)
           .input('seller',sql.VarChar(50),base.sellerId)
           .input('market',sql.VarChar(50),base.marketplace)
           .input('catalog',sql.VarChar(50),base.catalogId)
           .input('asin',sql.NVarChar(100),base.asin)
           .input('task',sql.VarChar(50),row.Id)
           .input('item',sql.VarChar(50),input.itemId).query(
           "INSERT dbo.PemsR7PriceCases(Id,SellerId,Marketplace,CatalogId,AsinCode,"+
           "FirstTaskInstanceId,FirstItemId,Status) "+
           "VALUES(@id,@seller,@market,@catalog,@asin,@task,@item,'OPEN')"
         );
       }
     }
     const revision=await advance(tx,row,user.Id,row.Status,'ASP_OBSERVED',
       {itemId:input.itemId,observationId,classification:result.status,caseId,
         thresholdPaise:500,priceCorrectionVerified:false});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R7_OBSERVE',row.Id,user.Id,cmd,receipt.payloadHash,{
       taskId:row.Id,itemId:input.itemId,observationId,caseId,
       classification:result.status,reason:result.reason,revision,
       delta:result.deltaPaise==null?null:asp.display(result.deltaPaise),
       absoluteVariance:result.absoluteVariancePaise==null?null:
         asp.display(result.absoluteVariancePaise)
     });
   });
 }

 async function command({actorId,taskId,requestId,expectedRevision,action}){
   const cmd=contracts.command({requestId,expectedRevision});
   const moves={ACCEPT:['ASSIGNED','ACCEPTED'],START:['ACCEPTED','IN_PROGRESS'],
     RESTART_REWORK:['REWORK','IN_PROGRESS']};
   if(!Object.hasOwn(moves,action)&&action!=='SUBMIT')
     throw invalid('Unsupported ASP task state command.');
   return transaction(action==='SUBMIT'?'admit':'write',async tx=>{
     const {user,row,config:rowConfig}=await authorized(tx,actorId,taskId,'execute');
     const receipt=await db.receipt(tx,'R7_COMMAND',row.Id,user.Id,cmd,{action});
     if(receipt.replay)return receipt.replay;
     if(row.ReplacementRevision!==expectedRevision)
       throw conflict('R7 work changed; reload the current task revision.');
     if(action!=='SUBMIT'&&row.Status!==moves[action][0])
       throw conflict('R7 work action is not allowed in the current state.');
     if(action==='SUBMIT'&&row.Status!=='IN_PROGRESS')
       throw conflict('Start price reconciliation before submitting the dispute sheet.');
     await grantWrite(tx,sql,row.Id);
     let revision,submissionId=null,exceptions=0,unavailable=0;
     if(action==='SUBMIT'){
        await requireSharedMinimum(tx,sql,row);
       const missing=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
         "SELECT COUNT_BIG(*) n FROM dbo.PemsR7AspItems i WHERE i.TaskInstanceId=@task "+
         "AND NOT EXISTS(SELECT 1 FROM dbo.PemsR7Observations o "+
         "WHERE o.TaskInstanceId=i.TaskInstanceId AND o.ItemId=i.Id "+
         "AND o.TaskRevision>ISNULL((SELECT MAX(r.ReviewRevision) "+
         "FROM dbo.PemsR7ReviewRows r WHERE r.TaskInstanceId=@task "+
         "AND r.Decision='RETURN_REWORK'),0))"
       )).recordset[0]?.n;
       if(Number(missing)>0)
         throw invalid('Every approved ASIN needs a current observation after the last rework.');
       const rows=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
         "SELECT i.Id itemId,i.SellerId sellerId,i.Marketplace marketplace,"+
         "i.CatalogId catalogId,i.AsinCode asin,i.BaselineId baselineId,"+
         "b.ApprovedPaise approvedPaise,b.Currency currency,b.TaxBasis taxBasis,"+
         "b.UnitBasis unitBasis,b.EffectiveAtUtc effectiveAtUtc,"+
         "b.ApprovedVersion approvedVersion,b.AccountingReceipt accountingReceipt,"+
         "b.DocumentHash documentHash,o.Id observationId,o.PricePaise observedPaise,"+
         "o.Currency observedCurrency,o.TaxBasis observedTaxBasis,o.UnitBasis observedUnitBasis,"+
         "o.SourceKey source,o.SourceReceipt observedReceipt,"+
         "o.SourceProvenance provenance,o.ObservedAtUtc observedAtUtc,"+
         "o.ComparisonStatus status,o.ComparisonReason reason,"+
         "o.DeltaPaise deltaPaise,o.AbsoluteVariancePaise absoluteVariancePaise,"+
         "c.Id caseId FROM dbo.PemsR7AspItems i "+
         "JOIN dbo.PemsR7ApprovedBaselines b ON b.Id=i.BaselineId "+
         "OUTER APPLY(SELECT TOP(1) * FROM dbo.PemsR7Observations "+
         "WHERE TaskInstanceId=i.TaskInstanceId AND ItemId=i.Id "+
         "ORDER BY TaskRevision DESC,Id DESC) o "+
         "LEFT JOIN dbo.PemsR7PriceCases c ON c.SellerId=i.SellerId "+
         "AND c.Marketplace=i.Marketplace AND c.CatalogId=i.CatalogId "+
         "WHERE i.TaskInstanceId=@task ORDER BY i.SellerId,i.AsinCode,i.Id"
       )).recordset;
       if(!rows.length||rows.some(x=>!x.observationId))
         throw invalid('The dispute sheet has missing ASIN observations.');
       // Recheck the effective-date, current observation freshness and basis
       // on submission; never rely on a stale classification stored days ago.
       const snapshot=rows.map(x=>{
         const base={sellerId:x.sellerId,marketplace:x.marketplace,catalogId:x.catalogId,
           asin:x.asin,approvedPaise:Number(x.approvedPaise),currency:x.currency,
           taxBasis:x.taxBasis,unitBasis:x.unitBasis,
           effectiveAtUtc:new Date(x.effectiveAtUtc).toISOString()};
         const reading={pricePaise:Number(x.observedPaise),currency:x.observedCurrency,
           taxBasis:x.observedTaxBasis,unitBasis:x.observedUnitBasis,source:x.source,
           observedAtUtc:new Date(x.observedAtUtc).toISOString()};
         // Existing row's basis is checked against the approved snapshot.
         const evaluated=asp.compare({config:rowConfig,
           base,reading,nowUtc:now()});
         return {...x,approvedPaise:Number(x.approvedPaise),
           observedPaise:Number(x.observedPaise),
           deltaPaise:evaluated.deltaPaise,absoluteVariancePaise:evaluated.absoluteVariancePaise,
           status:evaluated.status,reason:evaluated.reason,
           effectiveAtUtc:base.effectiveAtUtc,observedAtUtc:reading.observedAtUtc};
       });
       const data=JSON.stringify(snapshot);
       if(Buffer.byteLength(data,'utf8')>524288)
         throw invalid('Sealed ASP sheet exceeds the supported size.');
       exceptions=snapshot.filter(x=>x.status==='EXCEPTION').length;
       unavailable=snapshot.filter(x=>x.status==='UNAVAILABLE').length;
       revision=await advance(tx,row,user.Id,'SUBMITTED','DISPUTE_SUBMITTED',
         {items:snapshot.length,exceptions,unavailable,marketplaceCorrectionVerified:false});
       submissionId=generateId();
       await tx.request().input('id',sql.VarChar(50),submissionId)
         .input('task',sql.VarChar(50),row.Id)
         .input('version',sql.VarChar(50),row.ReplacementVersionId)
         .input('revision',sql.Int,revision)
         .input('json',sql.NVarChar(sql.MAX),data)
         .input('hash',sql.Char(64),asp.hex(snapshot))
         .input('actor',sql.VarChar(50),user.Id).query(
         "INSERT dbo.PemsR7Submissions(Id,TaskInstanceId,VersionId,TaskRevision,"+
         "SnapshotJson,SnapshotHash,SubmittedBy) VALUES(@id,@task,@version,"+
         "@revision,@json,@hash,@actor)"
       );
     }else revision=await advance(tx,row,user.Id,moves[action][1],action);
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R7_COMMAND',row.Id,user.Id,cmd,receipt.payloadHash,{
       taskId:row.Id,status:action==='SUBMIT'?'SUBMITTED':moves[action][1],
       revision,submissionId,exceptions,unavailable,priceCorrectionVerified:false
     });
   });
 }

 async function review({actorId,taskId,requestId,expectedRevision,submissionId,decisions}){
   const cmd=contracts.command({requestId,expectedRevision});
   submissionId=contracts.id(submissionId);
   if(!Array.isArray(decisions)||decisions.length>200)
     throw invalid('Submit bounded independent row decisions.');
   const choices=decisions.map(d=>{
     if(!d||typeof d!=='object'||Array.isArray(d)||
       Object.keys(d).some(k=>!['itemId','decision','feedback'].includes(k))||
       !['APPROVE_DISPUTE','RETURN_REWORK'].includes(d.decision))
       throw invalid('Unsupported ASP row review.');
     const feedback=d.feedback==null?null:note(d.feedback,'row feedback',5,1200);
     if(d.decision==='RETURN_REWORK'&&!feedback)
       throw invalid('Describe the required correction for each returned price row.');
     return {itemId:contracts.id(d.itemId),decision:d.decision,feedback};
   }).sort((a,b)=>a.itemId.localeCompare(b.itemId));
   if(new Set(choices.map(d=>d.itemId)).size!==choices.length)
     throw invalid('One independent decision per submitted price row.');
   return transaction('write',async tx=>{
     const {user,row}=await authorized(tx,actorId,taskId,'review');
     const receipt=await db.receipt(tx,'R7_REVIEW',row.Id,user.Id,cmd,
       {submissionId,decisions:choices});
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='SUBMITTED'||row.ReplacementRevision!==expectedRevision)
       throw conflict('ASP row review requires a current sealed submission.');
     const sealed=(await tx.request().input('id',sql.VarChar(50),submissionId)
       .input('task',sql.VarChar(50),row.Id).query(
       "SELECT Id,SnapshotJson,SnapshotHash FROM dbo.PemsR7Submissions "+
       "WHERE Id=@id AND TaskInstanceId=@task"
     )).recordset[0];
     const latest=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
       "SELECT TOP(1) Id FROM dbo.PemsR7Submissions "+
       "WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC"
     )).recordset[0]?.Id;
     if(!sealed||latest!==submissionId)throw conflict('Line manager may review only the latest dispute sheet.');
     const snapshot=JSON.parse(sealed.SnapshotJson);
     if(asp.hex(snapshot)!==sealed.SnapshotHash)throw conflict('Sealed ASP dispute sheet hash mismatch.');
     const actionable=snapshot.filter(x=>['EXCEPTION','UNAVAILABLE'].includes(x.status));
     if(choices.length!==actionable.length||
       actionable.some(x=>!choices.some(d=>d.itemId===x.itemId))||
       choices.some(d=>{
         const item=actionable.find(x=>x.itemId===d.itemId);
         return !item||(item.status==='UNAVAILABLE'&&d.decision!=='RETURN_REWORK');
       }))throw invalid('Review every exception; unavailable source rows require documented rework.');
     const returned=choices.some(d=>d.decision==='RETURN_REWORK');
     const nextStatus=returned?'REWORK':'APPROVED';
     await grantWrite(tx,sql,row.Id);
     const revision=await advance(tx,row,user.Id,nextStatus,
       returned?'DISPUTE_REWORK':'DISPUTE_APPROVED',{
         submissionId,rowDecisions:choices.length,approvedExceptions:
           choices.filter(d=>d.decision==='APPROVE_DISPUTE').length,
         hasReturns:returned,marketplaceCorrectionVerified:false});
     for(const d of choices){
       await tx.request().input('id',sql.VarChar(50),generateId())
         .input('task',sql.VarChar(50),row.Id)
         .input('submission',sql.VarChar(50),submissionId)
         .input('item',sql.VarChar(50),d.itemId)
         .input('decision',sql.VarChar(25),d.decision)
         .input('feedback',sql.NVarChar(1200),d.feedback)
         .input('reviewer',sql.VarChar(50),user.Id)
         .input('revision',sql.Int,revision).query(
         "INSERT dbo.PemsR7ReviewRows(Id,TaskInstanceId,SubmissionId,ItemId,"+
         "Decision,Feedback,ReviewerId,ReviewRevision) "+
         "VALUES(@id,@task,@submission,@item,@decision,@feedback,@reviewer,@revision)"
       );
     }
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R7_REVIEW',row.Id,user.Id,cmd,receipt.payloadHash,{
       taskId:row.Id,status:nextStatus,revision,
       approvedDisputes:choices.filter(d=>d.decision==='APPROVE_DISPUTE').length,
       returnedRows:choices.filter(d=>d.decision==='RETURN_REWORK').length,
       businessCorrectionsVerified:0
     });
   });
 }
 async function createHandoff({actorId,taskId,requestId,expectedRevision,
   itemId,ownerId,recipientName,externalReference,proposedCorrection,
   dueAtUtc,reason}){
   const cmd=contracts.command({requestId,expectedRevision});
   itemId=contracts.id(itemId);ownerId=contracts.id(ownerId);
   recipientName=note(recipientName,'vendor manager name',3,200);
   externalReference=note(externalReference,'vendor external reference',4,200);
   reason=note(reason,'approved price dispute handoff',12,1200);
   const correction=asp.money(proposedCorrection),due=contracts.utc(dueAtUtc);
   if(new Date(due)<=clock())throw invalid('Vendor correction due must be in the future.');
   return transaction('write',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const row=await task(tx,taskId);
     const sellers=await access.taskPortfolio(tx,row.Id);
     access.assertPortfolio(manager,sellers,{active:true});
     const receipt=await db.receipt(tx,'R7_HANDOFF',row.Id,manager.Id,cmd,
       {itemId,ownerId,recipientName,externalReference,correction,due,reason});
     const who=await current(tx,ownerId);
     assertCapability(who,'tasks_execute');
     access.assertPortfolio(who,sellers,{active:true});
     if(receipt.replay)return receipt.replay;
     if(row.ReplacementRevision!==expectedRevision||row.Status!=='APPROVED')
       throw conflict('Vendor handoff requires a reviewed and accepted ASP sheet.');
     if(ownerId!==row.AssignedTo)
       throw invalid('The assigned BM must remain the accountable owner of an external vendor handoff.');
     const approved=(await tx.request().input('task',sql.VarChar(50),row.Id)
       .input('item',sql.VarChar(50),itemId).query(
       "SELECT TOP(1) r.Id reviewId,r.SubmissionId submissionId,"+
       "i.SellerId sellerId,i.Marketplace marketplace,i.CatalogId catalogId,"+
       "i.AsinCode asin,b.ApprovedPaise approvedPaise,c.Id caseId FROM dbo.PemsR7ReviewRows r "+
       "JOIN dbo.PemsR7AspItems i ON i.Id=r.ItemId AND i.TaskInstanceId=r.TaskInstanceId "+
       "JOIN dbo.PemsR7ApprovedBaselines b ON b.Id=i.BaselineId "+
       "LEFT JOIN dbo.PemsR7PriceCases c ON c.SellerId=i.SellerId "+
       "AND c.Marketplace=i.Marketplace AND c.CatalogId=i.CatalogId "+
       "WHERE r.TaskInstanceId=@task AND r.ItemId=@item "+
       "AND r.Decision='APPROVE_DISPUTE' "+
       "ORDER BY r.CreatedAtUtc DESC,r.Id DESC"
     )).recordset[0];
     const latest=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
       "SELECT TOP(1) Id FROM dbo.PemsR7Submissions WHERE TaskInstanceId=@task "+
       "ORDER BY TaskRevision DESC"
     )).recordset[0]?.Id;
     if(!approved||!approved.caseId||approved.submissionId!==latest)
       throw conflict('The selected ASIN is not approved for a current vendor price correction.');
     // The reviewed policy contains no alternate correction target contract.
     // A manager must not substitute an arbitrary unapproved price as a
     // vendor correction. New target policies need their own version/review.
     if(correction!==Number(approved.approvedPaise))
       throw invalid('Proposed vendor correction must equal the pinned approved ASP.');
     await grantWrite(tx,sql,row.Id);
     const handoffId=generateId();
     await tx.request().input('id',sql.VarChar(50),handoffId)
       .input('task',sql.VarChar(50),row.Id)
       .input('item',sql.VarChar(50),itemId)
       .input('review',sql.VarChar(50),approved.reviewId)
       .input('case',sql.VarChar(50),approved.caseId)
       .input('owner',sql.VarChar(50),ownerId)
       .input('recipient',sql.NVarChar(200),recipientName)
       .input('reference',sql.NVarChar(200),externalReference)
       .input('price',sql.BigInt,correction)
       .input('due',sql.DateTime2(3),new Date(due))
       .input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsR7VendorHandoffs(Id,TaskInstanceId,ItemId,ReviewId,PriceCaseId,"+
       "OwnerId,RecipientName,ExternalReference,RequestedCorrectionPaise,DeadlineAtUtc,"+
       "State,CreatedBy) VALUES(@id,@task,@item,@review,@case,@owner,@recipient,"+
       "@reference,@price,@due,'REQUESTED',@actor)"
     );
     await tx.request().input('id',sql.VarChar(50),generateId())
       .input('handoff',sql.VarChar(50),handoffId)
       .input('actor',sql.VarChar(50),manager.Id)
       .input('ref',sql.NVarChar(200),externalReference)
       .input('note',sql.NVarChar(1200),reason).query(
       "INSERT dbo.PemsR7VendorEvents(Id,HandoffId,ActorId,EventType,"+
       "ExternalReceipt,Note) VALUES(@id,@handoff,@actor,'HANDOFF_REQUESTED',@ref,@note)"
     );
     const revision=await advance(tx,row,manager.Id,row.Status,'VENDOR_HANDOFF_RECORDED',
       {handoffId,itemId,caseId:approved.caseId,ownerId,
         externalDispatchVerified:false});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R7_HANDOFF',row.Id,manager.Id,cmd,receipt.payloadHash,{
       id:handoffId,taskId:row.Id,itemId,state:'REQUESTED',revision,
       externalMessageSent:false,marketplacePriceUpdated:false
     });
   });
 }
 async function vendorReport({actorId,taskId,requestId,expectedRevision,
   handoffId,receiptId,note:reportNote}){
   const cmd=contracts.command({requestId,expectedRevision});
   handoffId=contracts.id(handoffId);
   receiptId=note(receiptId,'external correction receipt',4,200);
   reportNote=note(reportNote,'reported vendor correction',12,1200);
   return transaction('write',async tx=>{
     const user=await current(tx,actorId);
     assertCapability(user,'tasks_execute');
     const row=await task(tx,taskId);
     const sellers=await access.taskPortfolio(tx,row.Id);
     access.assertPortfolio(user,sellers,{active:true});
     const receipt=await db.receipt(tx,'R7_VENDOR_REPORT',row.Id,user.Id,cmd,
       {handoffId,receiptId,reportNote});
     if(receipt.replay)return receipt.replay;
     if(row.ReplacementRevision!==expectedRevision||row.Status!=='APPROVED')
       throw conflict('Vendor correction report requires approved ASP task revision.');
     const h=(await tx.request().input('id',sql.VarChar(50),handoffId)
       .input('task',sql.VarChar(50),row.Id).query(
       "SELECT * FROM dbo.PemsR7VendorHandoffs WITH(UPDLOCK,HOLDLOCK) "+
       "WHERE Id=@id AND TaskInstanceId=@task"
     )).recordset[0];
     if(!h||h.OwnerId!==user.Id)throw forbidden();
     if(h.State!=='REQUESTED')throw conflict('Vendor correction already reported.');
     await grantWrite(tx,sql,row.Id);
     await tx.request().input('id',sql.VarChar(50),handoffId)
       .input('receipt',sql.NVarChar(200),receiptId)
       .input('now',sql.DateTime2(3),clock()).query(
       "UPDATE dbo.PemsR7VendorHandoffs SET State='CORRECTION_REPORTED',"+
       "LatestReceipt=@receipt,LatestReportedAtUtc=@now,UpdatedAtUtc=SYSUTCDATETIME() "+
       "WHERE Id=@id AND State='REQUESTED'"
     );
     await tx.request().input('id',sql.VarChar(50),generateId())
       .input('handoff',sql.VarChar(50),handoffId)
       .input('actor',sql.VarChar(50),user.Id)
       .input('receipt',sql.NVarChar(200),receiptId)
       .input('note',sql.NVarChar(1200),reportNote).query(
       "INSERT dbo.PemsR7VendorEvents(Id,HandoffId,ActorId,EventType,"+
       "ExternalReceipt,Note) VALUES(@id,@handoff,@actor,'CORRECTION_REPORTED',@receipt,@note)"
     );
     const revision=await advance(tx,row,user.Id,row.Status,'VENDOR_CORRECTION_REPORTED',
       {handoffId,receiptId,priceCorrectionVerified:false});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R7_VENDOR_REPORT',row.Id,user.Id,cmd,receipt.payloadHash,{
       handoffId,state:'CORRECTION_REPORTED',revision,
       sellerPriceReported:true,independentlyVerified:false
     });
   });
 }
 async function recheck({actorId,taskId,requestId,expectedRevision,
   handoffId,observation}){
   const cmd=contracts.command({requestId,expectedRevision}),reading=asp.observed(observation);
   handoffId=contracts.id(handoffId);
   return transaction('write',async tx=>{
     const {user,row,config}=await authorized(tx,actorId,taskId,'execute');
     const receipt=await db.receipt(tx,'R7_RECHECK',row.Id,user.Id,cmd,
       {handoffId,reading});
     if(receipt.replay)return receipt.replay;
     if(row.ReplacementRevision!==expectedRevision||row.Status!=='APPROVED')
       throw conflict('Only accepted ASP work with a vendor report may be rechecked.');
     const h=(await tx.request().input('id',sql.VarChar(50),handoffId)
       .input('task',sql.VarChar(50),row.Id).query(
       "SELECT * FROM dbo.PemsR7VendorHandoffs WHERE Id=@id AND TaskInstanceId=@task"
     )).recordset[0];
     if(!h||h.ItemId!==reading.itemId||h.State!=='CORRECTION_REPORTED'||
       !h.LatestReportedAtUtc)throw conflict('No exact vendor correction report for this ASIN.');
     const b=(await tx.request().input('item',sql.VarChar(50),reading.itemId)
       .input('task',sql.VarChar(50),row.Id).query(
       "SELECT i.SellerId sellerId,i.Marketplace marketplace,i.CatalogId catalogId,"+
       "i.AsinCode asin,b.ApprovedPaise approvedPaise,b.Currency currency,"+
       "b.TaxBasis taxBasis,b.UnitBasis unitBasis,b.EffectiveAtUtc effectiveAtUtc "+
       "FROM dbo.PemsR7AspItems i JOIN dbo.PemsR7ApprovedBaselines b "+
       "ON b.Id=i.BaselineId WHERE i.Id=@item AND i.TaskInstanceId=@task"
     )).recordset[0];
     if(!b)throw missing('Approved ASP baseline is unavailable for this handoff.');
     const base={...b,approvedPaise:Number(b.approvedPaise),
       effectiveAtUtc:new Date(b.effectiveAtUtc).toISOString()};
     const result=asp.recheck({config,base,reading,
       recordedAtUtc:new Date(h.LatestReportedAtUtc).toISOString(),nowUtc:now()});
     if(result.correctionStatus==='INVALID_PRE_CORRECTION_OBSERVATION')
       throw invalid('A price recheck must observe the market after the reported vendor correction.');
     await grantWrite(tx,sql,row.Id);
     const id=generateId();
     await tx.request().input('id',sql.VarChar(50),id)
       .input('handoff',sql.VarChar(50),handoffId)
       .input('task',sql.VarChar(50),row.Id)
       .input('item',sql.VarChar(50),reading.itemId)
       .input('price',sql.BigInt,reading.pricePaise)
       .input('tax',sql.VarChar(12),reading.taxBasis)
       .input('unit',sql.VarChar(8),reading.unitBasis)
       .input('source',sql.VarChar(30),reading.source)
       .input('prov',sql.VarChar(12),reading.provenance)
       .input('receipt',sql.NVarChar(200),reading.receiptId)
       .input('observed',sql.DateTime2(3),new Date(reading.observedAtUtc))
       .input('status',sql.VarChar(45),result.correctionStatus)
       .input('reason',sql.VarChar(70),result.reason)
       .input('delta',sql.BigInt,result.deltaPaise)
       .input('abs',sql.BigInt,result.absoluteVariancePaise)
       .input('actor',sql.VarChar(50),user.Id).query(
       "INSERT dbo.PemsR7Rechecks(Id,HandoffId,TaskInstanceId,ItemId,PricePaise,"+
       "Currency,TaxBasis,UnitBasis,SourceKey,SourceProvenance,SourceReceipt,"+
       "ObservedAtUtc,Status,ComparisonReason,DeltaPaise,AbsoluteVariancePaise,ActorId) "+
       "VALUES(@id,@handoff,@task,@item,@price,'INR',@tax,@unit,@source,@prov,"+
       "@receipt,@observed,@status,@reason,@delta,@abs,@actor)"
     );
     const revision=await advance(tx,row,user.Id,row.Status,'ASP_RECHECK_RECORDED',
       {handoffId,recheckId:id,comparison:result.status,
         correctionStatus:result.correctionStatus,liveVerification:false});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R7_RECHECK',row.Id,user.Id,cmd,receipt.payloadHash,{
       recheckId:id,handoffId,taskId:row.Id,revision,
       comparison:result.status,status:result.correctionStatus,
       independentlyVerified:false,priceCaseClosed:false,
       delta:result.deltaPaise==null?null:asp.display(result.deltaPaise)
     });
   });
 }

 // R7_MORE_METHODS
 return {status,publish,publishedPolicy,importBaseline,assign,list,workspace,sealedSheet,observe,command,review,createHandoff,vendorReport,recheck};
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
const METHODS=['status','publish','publishedPolicy','importBaseline','assign','list','workspace','sealedSheet','observe','command','review','createHandoff','vendorReport','recheck'];
module.exports={enabled,makeAspR7,...Object.fromEntries(METHODS.map(m=>[m,args=>service()[m](args)]))};
