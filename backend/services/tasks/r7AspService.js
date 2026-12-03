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
   assigneeId,reviewerId,sellerIds:chosen,dueAtUtc}){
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
     if(!d.policy.assignment.assigneeIds.includes(assigneeId)||
       d.policy.review.reviewerId!==reviewerId)
       throw conflict('Executor and reviewer differ from approved ASP template.');
     const {config,policyHash}=await pinnedPolicy(tx,v.Id);
     const receipt=await db.receipt(tx,'R7_ASSIGN',v.TemplateId,manager.Id,cmd,{
       versionId,assigneeId,reviewerId,sellerIds:chosen,dueAtUtc:due});
     const worker=await current(tx,assigneeId),reviewer=await current(tx,reviewerId);
     assertCapability(worker,'tasks_execute');assertCapability(reviewer,'tasks_approve');
     const sellers=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(chosen))
       .query("SELECT s.Id,s.Name,s.Marketplace,s.IsActive FROM dbo.Sellers s "+
       "JOIN OPENJSON(@ids) x ON x.value=s.Id ORDER BY s.Id")).recordset;
     if(sellers.length!==chosen.length||sellers.some(s=>!s.IsActive))throw forbidden();
     for(const actor of [manager,worker,reviewer])access.assertPortfolio(actor,sellers,{active:true});
     if(receipt.replay)return receipt.replay;
     // Pick exactly one latest effective approved snapshot per seller/catalog,
     // never silently substitute a future price list or a different seller.
     const candidates=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(chosen))
       .input('version',sql.VarChar(50),v.Id)
       .input('now',sql.DateTime2(3),clock()).query(
       "WITH latest AS(SELECT b.*,ROW_NUMBER() OVER("+
       "PARTITION BY b.SellerId,b.CatalogId ORDER BY b.EffectiveAtUtc DESC,b.Id DESC) rn "+
       "FROM dbo.PemsR7ApprovedBaselines b WITH(HOLDLOCK) "+
       "JOIN OPENJSON(@ids) x ON x.value=b.SellerId "+
       "WHERE b.VersionId=@version AND b.EffectiveAtUtc<=@now) "+
       "SELECT b.Id baselineId,b.SellerId sellerId,b.Marketplace marketplace,"+
       "b.CatalogId catalogId,b.AsinCode asin,a.Brand brand,b.ApprovedPaise approvedPaise "+
       "FROM latest b JOIN dbo.Asins a ON a.Id=b.CatalogId AND a.SellerId=b.SellerId "+
       "AND a.AsinCode=b.AsinCode WHERE b.rn=1 AND a.Status='Active' "+
       "AND ISNULL(a.SellerPauseOwned,0)=0 ORDER BY b.SellerId,b.CatalogId"
     )).recordset;
     if(!candidates.length)throw invalid('No currently effective approved prices for these sellers.');
     if(candidates.length>200)throw invalid('More than 200 active approved ASINs. Split the assignment.');
     if(chosen.some(id=>!candidates.some(c=>c.sellerId===id)))
       throw invalid('Every seller needs a valid effective Accounting Central baseline.');
     if(candidates.some(c=>!sellers.some(s=>s.Id===c.sellerId&&
       security.market(s.Marketplace)===security.market(c.marketplace))))
       throw forbidden();
     if(candidates.some(c=>!Number.isSafeInteger(Number(c.approvedPaise))))
       throw conflict('Approved paise cannot be represented safely.');
     const taskId=generateId(),at=clock();
     const view=JSON.stringify({r4Renderer:'ASP_RECONCILIATION_V1',schemaVersion:1,
       versionId:v.Id,profileKey:'ASP_RECONCILIATION',policyHash});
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
       .input('pins',sql.NVarChar(sql.MAX),JSON.stringify(candidates)).query(
       "DECLARE @pins TABLE(Id varchar(50),SellerId varchar(50),CatalogId varchar(50),AsinCode nvarchar(100));"+
       "INSERT dbo.PemsTaskCatalogItems(Id,TaskInstanceId,SellerId,Marketplace,CatalogId,AsinCode,Brand,SignalCode) "+
       "OUTPUT inserted.Id,inserted.SellerId,inserted.CatalogId,inserted.AsinCode "+
       "INTO @pins(Id,SellerId,CatalogId,AsinCode) "+
       "SELECT LEFT(REPLACE(CONVERT(varchar(36),NEWID()),'-',''),24),@task,x.SellerId,"+
       "x.Marketplace,x.CatalogId,x.AsinCode,x.Brand,'ASP' FROM OPENJSON(@pins) WITH("+
       "SellerId varchar(50) '$.sellerId',Marketplace varchar(50) '$.marketplace',"+
       "CatalogId varchar(50) '$.catalogId',AsinCode nvarchar(100) '$.asin',"+
       "Brand nvarchar(255) '$.brand') x; "+
       "INSERT dbo.PemsR7AspItems(Id,TaskInstanceId,SellerId,Marketplace,CatalogId,AsinCode,BaselineId) "+
       "SELECT p.Id,@task,p.SellerId,x.Marketplace,p.CatalogId,p.AsinCode,x.BaselineId "+
       "FROM @pins p JOIN OPENJSON(@pins) WITH("+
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
       .input('key',sql.NVarChar(200),'manual:'+requestId)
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
   });
 }

 // R7_MORE_METHODS
 return {status,publish,publishedPolicy,importBaseline,assign};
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
const METHODS=['status','publish','publishedPolicy','importBaseline','assign'];
module.exports={enabled,makeAspR7,...Object.fromEntries(METHODS.map(m=>[m,args=>service()[m](args)]))};
