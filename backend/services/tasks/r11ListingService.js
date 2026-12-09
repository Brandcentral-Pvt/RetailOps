'use strict';
const routingPolicy=require('./r25RoutingPolicy');
const r25Scope=require('./r25Scope');
const {requireSharedMinimum}=require('./evidenceStorage');
const {assertAssignmentRouting,assertCurrentOwner}=require('./assignmentRouting');
const {pinManagementCatalog,scopedMatch}=require('./ruleTaskScope');
const {assertAdmissionContext}=require('./r18AdmissionContext');
// DLY-0010A/B source-backed listing optimization.
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const listing=require('./r11ListingPolicy');
const {makeAccess,assertCapability,assertTask,grant}=require('./currentAccess');
const {makePersistence,error,invalid,missing,forbidden,conflict,pagination}=require('./corePersistence');
const {makeControl}=require('../taskRuntimeControl');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const outbox=require('../pems/replacementOutbox');
const {TABLES,IMMUTABLE,GUARDS}=require('../../migrations/133_tasks_r11_listing_optimization');
const uuid=()=>randomUUID().replace(/-/g,'').slice(0,24);
const enabled=()=>process.env.TASKS_R11_LISTING_ENABLED==='true';
const sellers=x=>{
 if(!Array.isArray(x)||!x.length||x.length>20||new Set(x).size!==x.length)
   throw invalid('Assign 1 to 20 different current sellers.');
 return x.map(contracts.id).sort();
};
function makeListingR11({sql,getPool,resolveAccessProfile,security,explicitSeller,
  generateId=uuid,control,clock=()=>new Date()}={}){
 const db=makePersistence({sql,getPool,generateId});
 const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
 const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
 const deps={security,explicitSeller};
 const now=()=>clock().toISOString();
 const required=()=>{if(!enabled())throw error('TASKS_R11_DISABLED',
   'Listing optimization workflow is not activated.',409);};
 async function schema(tx){
   await db.schemaReady(tx);
   const guards=[
     ...TABLES.map(table=>({table,trigger:'TR_TasksControl_'+table})),
     ...IMMUTABLE.map(table=>({table,trigger:'TR_R11Immutable_'+table})),
     ...GUARDS.map(([table,trigger])=>({table,trigger})),
     {table:'PemsTaskTemplateVersions',trigger:'TR_TaskCanonicalVersion'},
     {table:'PemsTaskInstances',trigger:'TR_TaskCanonicalInstance_NoAdmission'}
   ];
   try{
     const result=(await tx.request()
       .input('migration',sql.NVarChar(200),'133_tasks_r11_listing_optimization.js')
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
     if(result!==1)throw new Error('R11 migration or SQL integrity guard missing.');
   }catch(cause){throw Object.assign(error('TASKS_R11_SCHEMA_UNAVAILABLE',
     'Listing diff ledger and source policy are not installed.',503),{cause});}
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
     "WHERE v.Id=@version AND prof.ProfileKey IN('LISTING_MANUAL','LISTING_BULK')"
   )).recordset[0];
   if(!v)throw missing('Canonical DLY-0010A/B template version not found.');
   const definition=contracts.definition(JSON.parse(v.DefinitionJson)).value;
   if(contracts.hash(definition)!==v.DefinitionHash)
     throw conflict('Immutable Listing version definition changed.');
   return {v,definition};
 }
 async function pinnedPolicy(tx,versionId){
   const found=(await tx.request().input('version',sql.VarChar(50),versionId).query(
     "SELECT ConfigJson,ConfigHash FROM dbo.PemsR11ListingPolicies WHERE VersionId=@version"
   )).recordset[0];
   if(!found)throw missing('Reviewed Listing processing source policy unavailable.');
   const config=listing.policy(JSON.parse(found.ConfigJson));
   if(listing.hash(config)!==found.ConfigHash)
     throw conflict('Listing process policy hash changed.');
   return {config,policyHash:found.ConfigHash};
 }
 async function task(tx,taskId){
   const row=(await tx.request().input('task',sql.VarChar(50),contracts.id(taskId)).query(
     "SELECT t.Id,t.TemplateId,t.Title,t.Status,t.ReviewStatus,t.ReplacementRevision,"+
     "t.ReplacementVersionId,t.AssignedTo,t.ReviewerId,t.Priority,t.DueDate,v.ProfileKey,JSON_VALUE(t.ViewDefinitionSnapshot,'$.ruleScope') ruleScope "+
     "FROM dbo.PemsTaskInstances t WITH(UPDLOCK,HOLDLOCK) "+
     "JOIN dbo.PemsR11ListingPolicies p ON p.VersionId=t.ReplacementVersionId JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId WHERE t.Id=@task"
   )).recordset[0];
   if(!row)throw missing('Exact assigned Listing task not found.');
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
   if(row.ruleScope==='true'&&(mode!=='view'||!(security.globalUser(user)&&grant(user,'tasks_manage'))))await assertCurrentOwner(tx,sql,row.AssignedTo,portfolio);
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
   if(updated!==1)throw conflict('Listing task revision changed. Refresh before retrying.');
   await db.audit(tx,{kind:'TASK',resourceId:row.Id,taskId:row.Id,actorId,
     action:'R11_'+action,details:{from:row.Status,to,revision,...details}});
   await outbox.append(tx,sql,row,revision,'TASK_UPDATED');
   return revision;
 }
 async function status({actorId}){
   return db.transaction(async tx=>{
     await actor(tx,actorId);
     if(!enabled())return {enabled:false,profiles:listing.profiles};
     await schema(tx);
     const state=await runtime.currentState({transaction:tx,force:true});
     return {enabled:true,profiles:listing.profiles,
       runtimeMode:state.mode,admissionReady:state.mode==='OPEN',
       marketplaceWriteInstalled:false,liveVerificationAdapterInstalled:false,sourceSchema:listing.schema};
   });
 }
 async function publish({actorId,versionId,requestId,expectedRevision,processing}){
   const command=contracts.command({requestId,expectedRevision});
   const config=listing.policy(processing);
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,definition}=await version(tx,versionId,true);
     const receipt=await db.receipt(tx,'R11_PUBLISH',v.Id,manager.Id,command,{config});
     if(receipt.replay)return receipt.replay;
     if(v.Status!=='DRAFT'||v.Revision!==expectedRevision||v.IsActive||
        v.AutoAssign||v.RetiredAt)
       throw conflict('Listing publication requires current inactive reviewed draft.');
     const ready=contracts.readiness(definition);
     if(!ready.policyComplete)throw invalid(
       'Complete Listing template policy: '+ready.missingPolicy.join(', '));
     const p=definition.policy;
     if(!listing.profiles.includes(definition.profileKey)||p.schedule?.frequency!=='MANUAL'||
        !routingPolicy.valid(p)||p.review?.mode!=='HUMAN'||
        (!routingPolicy.dynamic(p)&&!p.review?.reviewerId)||p.completion?.mode!=='MONITORING_DISPOSITION')
       throw invalid('Listing task must use explicit manual admission and independent human review.');
     if(!p.sources?.allowedSourceKeys?.length)throw invalid('Review source keys in canonical Listing template.');
     if(p.escalation?.fallbackQueue!==config.fallbackQueue)throw invalid('Listing escalation queue must match reviewed canonical fallback queue.');
     if(routingPolicy.dynamic(p)){await r25Scope.schema(tx,sql);}else{
      const reviewer=await actor(tx,p.review.reviewerId);
     assertCapability(reviewer,'tasks_approve');
     if(p.assignment.assigneeIds?.includes(reviewer.Id))
       throw invalid('Independent Listing reviewer cannot also be the worker.');
     for(const id of p.assignment.assigneeIds||[]){
       const employee=await actor(tx,id);assertCapability(employee,'tasks_execute');
     }
      }
     await tx.request().input('version',sql.VarChar(50),v.Id)
       .input('json',sql.NVarChar(sql.MAX),JSON.stringify(config))
       .input('hash',sql.Char(64),listing.hash(config))
       .input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsR11ListingPolicies(VersionId,ConfigJson,ConfigHash,PublishedBy) "+
       "VALUES(@version,@json,@hash,@actor)"
     );
     const changed=(await tx.request().input('version',sql.VarChar(50),v.Id)
       .input('revision',sql.Int,v.Revision)
       .input('actor',sql.VarChar(50),manager.Id).query(
       "UPDATE dbo.PemsTaskTemplateVersions SET Status='PUBLISHED',Revision=Revision+1,"+
       "PublishedBy=@actor,PublishedAtUtc=SYSUTCDATETIME() "+
       "WHERE Id=@version AND Revision=@revision AND Status='DRAFT';SELECT @@ROWCOUNT n"
     )).recordset[0]?.n;
     if(changed!==1)throw conflict('Listing publication revision conflict.');
     await db.audit(tx,{kind:'VERSION',resourceId:v.Id,actorId:manager.Id,
       action:'R11_PO_POLICY_PUBLISHED',details:{policyHash:listing.hash(config),
         allowedFields:config.allowedFields,marketplaceIntegration:false}});
     return db.putReceipt(tx,'R11_PUBLISH',v.Id,manager.Id,command,receipt.payloadHash,{
       versionId:v.Id,templateId:v.TemplateId,status:'PUBLISHED',
       revision:v.Revision+1,policyHash:listing.hash(config),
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
   const rulePins=scheduled?.kind==='RULE'?scheduled.catalog:null;
   const cmd=contracts.command({requestId,expectedRevision});
   if(expectedRevision!==0)throw invalid('New Listing assignments start at revision zero.');
   versionId=contracts.id(versionId);
   assigneeId=contracts.id(assigneeId);
   reviewerId=contracts.id(reviewerId);
   chosen=sellers(chosen);
   const due=contracts.utc(dueAtUtc);
   if(Date.parse(due)<=Date.parse(now()))throw invalid('Listing assignment due time must be in the future.');
   if(assigneeId===reviewerId)throw invalid('The independent reviewer must differ from the employee.');
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,definition:d}=await version(tx,versionId,true);
     if(v.Status!=='PUBLISHED'||v.IsActive||v.AutoAssign||v.RetiredAt)
       throw conflict('Only an inactive published reviewed Listing template can be assigned.');
     if(!routingPolicy.matches(d.policy,assigneeId,reviewerId)||
       d.policy.schedule.frequency!=='MANUAL')
       throw conflict('Employee, reviewer and cadence differ from published Listing order version.');
     const {policyHash}=await pinnedPolicy(tx,v.Id);
     const receipt=await db.receipt(tx,'R11_ASSIGN',v.TemplateId,manager.Id,cmd,{
       versionId,assigneeId,reviewerId,sellerIds:chosen,dueAtUtc:due,...(rulePins&&{rulePins})});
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
     if(rulePins){
       if(chosen.length!==1||rulePins.length>10)throw invalid('A rule listing assignment is limited to 10 matched products for one seller.');
       const valid=(await tx.request().input('ruleItems',sql.NVarChar(sql.MAX),JSON.stringify(rulePins)).query(
         "SELECT COUNT(*) n FROM dbo.Asins a WITH(HOLDLOCK) WHERE a.Status='Active' AND ISNULL(a.SellerPauseOwned,0)=0 AND NULLIF(LTRIM(RTRIM(a.Sku)),'') IS NOT NULL AND "+scopedMatch)).recordset[0];
       if(Number(valid.n)!==rulePins.length)throw invalid('Every matched listing needs an exact current SKU.');
     }
     // Manual occurrence identity uses actual admission wall time rather than
     // a frozen verification/test clock. SQL requires a unique occurrence
     // per template, millisecond and assignee, even for repeated manual work.
     const taskId=generateId(),at=scheduled?new Date(scheduled.atUtc):new Date();
     const view=JSON.stringify({r4Renderer:d.profileKey==='LISTING_MANUAL'?'LISTING_CHANGE_V1':'LISTING_BATCH_V1',schemaVersion:1,
       versionId:v.Id,profileKey:d.profileKey,policyHash:policyHash,...(rulePins&&{ruleScope:true}),...(scheduled?.employeeGrouped&&{employeeGrouped:true})});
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
         'Documented listing field changes, external receipts and observations')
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
     if(rulePins)await pinManagementCatalog(tx,sql,taskId,rulePins);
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
     return db.putReceipt(tx,'R11_ASSIGN',v.TemplateId,manager.Id,cmd,receipt.payloadHash,{
       id:taskId,status:'ASSIGNED',profileKey:d.profileKey,versionId:v.Id,revision,
       sellers:chosen.length
     });
   }, scheduled?.tx);
 }




 async function catalog({actorId,taskId,sellerId,search='',page=1,limit=25}){
   const p=pagination(page,limit);if(p.limit>50||typeof search!=='string'||search.length>100)throw invalid('Bounded catalog search required.');
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view');
     const seller=state.portfolio.find(x=>x.Id===contracts.id(sellerId));if(!seller)throw forbidden();
     sellerScope(state,seller.Id,seller.Marketplace);
     const rows=(await tx.request().input('seller',sql.VarChar(50),seller.Id).input('query',sql.NVarChar(100),search.trim()).input('task',sql.VarChar(50),state.row.Id)
       .input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
       "SELECT a.Id catalogId,a.AsinCode asin,a.Sku sku,a.ParentAsin parentAsin,"+
       "CASE WHEN a.ParentAsin IS NOT NULL AND a.ParentAsin<>'' AND a.ParentAsin<>a.AsinCode THEN 'CHILD' "+
       "WHEN EXISTS(SELECT 1 FROM dbo.Asins c WHERE c.SellerId=a.SellerId AND c.ParentAsin=a.AsinCode AND c.AsinCode<>a.AsinCode AND c.Status='Active' AND ISNULL(c.SellerPauseOwned,0)=0) THEN 'PARENT' ELSE 'STANDALONE' END parentage,"+
       "(SELECT CASE WHEN COUNT(*)=1 THEN MAX(p.Sku) END FROM dbo.Asins p WHERE p.SellerId=a.SellerId AND p.AsinCode=a.ParentAsin AND p.Status='Active' AND ISNULL(p.SellerPauseOwned,0)=0) parentSku "+
       "FROM dbo.Asins a WHERE a.SellerId=@seller AND a.Status='Active' AND ISNULL(a.SellerPauseOwned,0)=0 AND NULLIF(a.Sku,'') IS NOT NULL "+
       (state.row.ruleScope==='true'?"AND EXISTS(SELECT 1 FROM dbo.PemsTaskCatalogItems pin WHERE pin.TaskInstanceId=@task AND pin.SellerId=a.SellerId AND pin.CatalogId=a.Id AND pin.AsinCode COLLATE Latin1_General_100_BIN2=a.AsinCode COLLATE Latin1_General_100_BIN2 AND EXISTS(SELECT 1 FROM dbo.RulesV2TaskIncidents link JOIN dbo.RulesV2RunItems original ON original.RunId=link.OpenedByRunId AND original.CatalogId=link.CatalogId AND original.SellerId=link.SellerId WHERE link.TaskId=@task AND link.CatalogId=pin.CatalogId AND original.Sku COLLATE Latin1_General_100_BIN2=a.Sku COLLATE Latin1_General_100_BIN2)) ":'')+
       "AND (@query='' OR CHARINDEX(@query,a.AsinCode)>0 OR CHARINDEX(@query,a.Sku)>0) ORDER BY a.AsinCode,a.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY")).recordset;
     return {items:rows.map(r=>({...r,sellerId:seller.Id,marketplace:security.market(seller.Marketplace),parentAsin:r.parentage==='CHILD'?r.parentAsin:null,parentSku:r.parentage==='CHILD'?r.parentSku:null,relationshipType:r.parentage==='CHILD'?'variation':''})),pagination:{page:p.page,limit:p.limit,hasMore:rows.length===p.limit}};
   });
 }
 async function catalogCheck(tx,state,r){
   sellerScope(state,r.sellerId,r.marketplace);
   if(r.marketplace!==security.market(r.marketplace))throw invalid('Use canonical marketplace identifier.');
   const a=(await tx.request().input('id',sql.VarChar(50),r.catalogId).input('seller',sql.VarChar(50),r.sellerId)
     .query("SELECT Id,SellerId,AsinCode,Sku,ParentAsin FROM dbo.Asins WITH(HOLDLOCK) WHERE Id=@id AND SellerId=@seller AND Status='Active' AND ISNULL(SellerPauseOwned,0)=0")).recordset[0];
   if(!a||a.AsinCode!==r.asin||a.Sku!==r.sku)throw invalid('Catalog, ASIN or exact SKU mismatch on row '+r.rowNo+'.');
   if(state.row.ruleScope==='true'){
     const pin=(await tx.request().input('task',sql.VarChar(50),state.row.Id).input('id',sql.VarChar(50),r.catalogId).query(
       'SELECT pin.SellerId,pin.AsinCode,original.Sku FROM dbo.PemsTaskCatalogItems pin JOIN dbo.RulesV2TaskIncidents link ON link.TaskId=pin.TaskInstanceId AND link.CatalogId=pin.CatalogId AND link.SellerId=pin.SellerId JOIN dbo.RulesV2RunItems original ON original.RunId=link.OpenedByRunId AND original.CatalogId=link.CatalogId AND original.SellerId=link.SellerId WHERE pin.TaskInstanceId=@task AND pin.CatalogId=@id')).recordset[0];
     if(!pin||pin.SellerId!==r.sellerId||pin.AsinCode!==r.asin||pin.Sku!==r.sku)throw forbidden();
   }
   const parent=a.ParentAsin&&a.ParentAsin!==a.AsinCode?a.ParentAsin:null;
   if(r.parentage==='CHILD'){
     if(parent!==r.parentAsin)throw invalid('Current catalog parent mismatch on row '+r.rowNo+'.');
     const parents=(await tx.request().input('seller',sql.VarChar(50),r.sellerId).input('asin',sql.NVarChar(100),r.parentAsin)
       .query("SELECT TOP(2) Id,Sku FROM dbo.Asins WITH(HOLDLOCK) WHERE SellerId=@seller AND AsinCode=@asin AND Status='Active' AND ISNULL(SellerPauseOwned,0)=0")).recordset;
     if(parents.length!==1||parents[0].Sku!==r.parentSku)throw invalid('Exact active parent SKU is unavailable or ambiguous.');
   }else{
     if(parent)throw invalid('Catalog child cannot be treated as parent/standalone.');
     const hasChildren=(await tx.request().input('seller',sql.VarChar(50),r.sellerId).input('asin',sql.NVarChar(100),r.asin)
       .query("SELECT TOP(1) Id FROM dbo.Asins WITH(HOLDLOCK) WHERE SellerId=@seller AND ParentAsin=@asin AND AsinCode<>@asin AND Status='Active' AND ISNULL(SellerPauseOwned,0)=0")).recordset.length>0;
     if(hasChildren!==(r.parentage==='PARENT'))throw invalid('Catalog parent/standalone role does not match current family.');
   }
 }
 async function batches(tx,state){
   const found=(await tx.request().input('task',sql.VarChar(50),state.row.Id).query("SELECT TOP(21) Id,BatchJson,DiffHash,SourceHash,CreatedAtUtc,CreatedBy,TaskRevision FROM dbo.PemsR11Batches WITH(UPDLOCK,HOLDLOCK) WHERE TaskInstanceId=@task ORDER BY TaskRevision")).recordset;
   if(found.length>20)throw conflict('More than 20 listing attempts; split work.');
   const result=[];
   for(const r of found){
     const batch=JSON.parse(r.BatchJson);
     if(listing.hash(batch)!==r.DiffHash||batch.sourceHash!==r.SourceHash||batch.profile!==state.row.ProfileKey)throw conflict('Immutable listing diff identity changed.');
     sellerScope(state,batch.rows[0].sellerId,batch.rows[0].marketplace);
     const records=(await tx.request().input('id',sql.VarChar(50),r.Id).query("SELECT TOP(2001) EventJson,ActorId,CreatedAtUtc,TaskRevision FROM dbo.PemsR11Events WHERE BatchId=@id ORDER BY SequenceNo")).recordset;
     if(records.length>2000)throw conflict('Listing history exceeds safe bound.');
     const events=records.map(x=>({evidence:JSON.parse(x.EventJson),actorId:x.ActorId,recordedAtUtc:x.CreatedAtUtc,revision:x.TaskRevision}));
     const reports=(await tx.request().input('id',sql.VarChar(50),r.Id).query("SELECT Id id,SourceHash sourceHash,ReportReceipt reportReceipt,SubmissionReceipt submissionReceipt,OccurredAtUtc occurredAtUtc,[RowCount] [rowCount],ActorId actorId FROM dbo.PemsR11Reports WHERE BatchId=@id ORDER BY TaskRevision")).recordset;
     result.push({id:r.Id,batch,progress:listing.progress(batch,events.map(x=>x.evidence),state.config),events,reports,createdAtUtc:r.CreatedAtUtc,createdBy:r.CreatedBy,revision:r.TaskRevision});
   }return result;
 }
 function superseded(all){const result=new Set();for(const b of all)if(b.batch.correctionOf)for(const n of b.batch.correctionRows)result.add(b.batch.correctionOf+':'+n);return result;}
 async function createBatch({actorId,taskId,requestId,expectedRevision,input}){
   const cmd=contracts.command({requestId,expectedRevision});
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user,config}=state;
     const receipt=await db.receipt(tx,'R11_BATCH',row.Id,user.Id,cmd,{input});if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)throw conflict('Start listing task and use current revision.');
     const b=listing.batch(input,config,row.ProfileKey,now()),all=await batches(tx,state),sup=superseded(all);
     if(all.length>=20)throw invalid('Maximum 20 immutable attempts per assignment.');
     const active=all.flatMap(a=>a.batch.rows.filter(r=>!sup.has(a.id+':'+r.rowNo)));
     const first=b.rows[0];for(const r of b.rows)await catalogCheck(tx,state,r);
     if(b.correctionOf){
       const orig=all.find(x=>x.id===b.correctionOf);if(!orig)throw missing('Original batch is not assigned to this task.');
       const beforeSubmission=!orig.progress.submittedAtUtc;
       if(beforeSubmission&&b.correctionRows.length!==orig.batch.rows.length)throw invalid('Replace the complete unsubmitted diff; all rows need new independent approval.');
       for(let i=0;i<b.rows.length;i++){
         const r=b.rows[i],n=b.correctionRows[i],old=orig.batch.rows[n-1],pr=orig.progress.rows[n-1];
         if(!old||!pr||sup.has(orig.id+':'+n)||['sellerId','marketplace','sourceAccountId','catalogId','asin','sku','parentage','parentAsin','parentSku','relationshipType'].some(k=>r[k]!==old[k]))throw invalid('Correction must retain exact original row and variation identity.');
         if(!beforeSubmission&&!(pr.processing==='REJECTED'||(pr.verification==='PARTIAL_OR_UNKNOWN'&&pr.mismatches.length>0)))throw invalid('Only unsubmitted, rejected or mismatching rows can be revised.');
         if(!beforeSubmission){
           if(Date.parse(r.observedAtUtc)<Date.parse(orig.progress.submittedAtUtc))throw invalid('Correction needs post-submission before snapshot.');
           const allowed=pr.verification==='PARTIAL_OR_UNKNOWN'?pr.mismatches:Object.keys(old.changes);
           if(Object.keys(r.changes).some(k=>!allowed.includes(k))||allowed.some(k=>!Object.hasOwn(r.changes,k)))throw invalid('Correction must address exactly the unresolved fields.');
         }
       }
     }else if(b.rows.some(r=>active.some(a=>a.sellerId===r.sellerId&&a.catalogId===r.catalogId)))throw conflict('Existing listing row needs explicit correction.');
     if(active.length+(b.correctionOf?0:b.rows.length)>100)throw invalid('Maximum 100 active rows per assignment.');
     const id=generateId(),diffHash=listing.hash(b),json=JSON.stringify(b);if(Buffer.byteLength(json,'utf16le')>900000)throw invalid('Split oversized diff.');
     await grantWrite(tx,sql,row.Id);
     await tx.request().input('id',sql.VarChar(50),id).input('task',sql.VarChar(50),row.Id).input('version',sql.VarChar(50),row.ReplacementVersionId)
       .input('seller',sql.VarChar(50),first.sellerId).input('market',sql.VarChar(50),first.marketplace).input('account',sql.NVarChar(100),first.sourceAccountId)
       .input('profile',sql.VarChar(50),row.ProfileKey).input('source',sql.Char(64),b.sourceHash).input('hash',sql.Char(64),diffHash).input('json',sql.NVarChar(sql.MAX),json)
       .input('raw',sql.NVarChar(sql.MAX),input.sourceText??null).input('prior',sql.VarChar(50),b.correctionOf).input('actor',sql.VarChar(50),user.Id).input('rev',sql.Int,row.ReplacementRevision+1)
       .query("INSERT dbo.PemsR11Batches(Id,TaskInstanceId,VersionId,SellerId,Marketplace,SourceAccountId,ProfileKey,SourceHash,DiffHash,BatchJson,SourceText,CorrectionOf,CreatedBy,TaskRevision) VALUES(@id,@task,@version,@seller,@market,@account,@profile,@source,@hash,@json,@raw,@prior,@actor,@rev)");
     for(const r of b.rows){
       const item=generateId(),identity={catalogId:r.catalogId,changeSetId:id,fieldKey:'LISTING_DIFF'},attrs={batchId:id,rowNo:r.rowNo,sku:r.sku,asin:r.asin,fieldMask:Object.keys(r.changes),diffHash};
       await tx.request().input('id',sql.VarChar(50),item).input('task',sql.VarChar(50),row.Id).input('seller',sql.VarChar(50),r.sellerId).input('market',sql.VarChar(50),r.marketplace)
        .input('account',sql.NVarChar(100),r.sourceAccountId).input('identity',sql.NVarChar(sql.MAX),JSON.stringify(identity)).input('hash',sql.Char(64),listing.hash(identity)).input('attrs',sql.NVarChar(sql.MAX),JSON.stringify(attrs)).input('actor',sql.VarChar(50),user.Id)
        .query("INSERT dbo.PemsTaskBusinessItems(Id,TaskInstanceId,SellerId,Marketplace,Kind,SourceAccountId,IdentityJson,IdentityHash,AttributesJson,CreatedBy,UpdatedBy) VALUES(@id,@task,@seller,@market,'CONTENT_CHANGE',@account,@identity,@hash,@attrs,@actor,@actor)");
       await tx.request().input('id',sql.VarChar(50),item).input('batch',sql.VarChar(50),id).input('task',sql.VarChar(50),row.Id).input('seller',sql.VarChar(50),r.sellerId)
        .input('market',sql.VarChar(50),r.marketplace).input('catalog',sql.VarChar(50),r.catalogId).input('asin',sql.NVarChar(10),r.asin).input('sku',sql.NVarChar(150),r.sku).input('number',sql.Int,r.rowNo).input('actor',sql.VarChar(50),user.Id)
        .query("INSERT dbo.PemsR11Rows(Id,BatchId,TaskInstanceId,SellerId,Marketplace,CatalogId,AsinCode,SKU,RowNo,CreatedBy) VALUES(@id,@batch,@task,@seller,@market,@catalog,@asin,@sku,@number,@actor)");
     }
     const revision=await advance(tx,row,user.Id,row.Status,'LISTING_DIFF_CREATED',{batchId:id,diffHash,rowCount:b.rows.length,correctionOf:b.correctionOf});
     await revokeWrite(tx,sql,row.Id);return db.putReceipt(tx,'R11_BATCH',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,revision,batchId:id,diffHash,sourceHash:b.sourceHash,externalWritePerformed:false});
   });
 }
 async function recordEvent({actorId,taskId,batchId,requestId,expectedRevision,evidence,reviewOnly=false}){
   const cmd=contracts.command({requestId,expectedRevision}),e=listing.event(evidence),approval=['APPROVE_DIFF','RETURN_DIFF'].includes(e.kind);
   if(approval!==reviewOnly)throw forbidden();
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,approval?'review':'execute'),{row,user,config}=state;
     const receipt=await db.receipt(tx,'R11_EVENT',row.Id,user.Id,cmd,{batchId,e});if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)throw conflict('Listing task revision or state changed.');
     const all=await batches(tx,state),a=all.find(b=>b.id===contracts.id(batchId)),sup=superseded(all);
     if(!a)throw missing('Exact assigned listing batch not found.');
     if(e.rowNo?sup.has(a.id+':'+e.rowNo):a.batch.rows.some(r=>sup.has(a.id+':'+r.rowNo)))throw conflict('Superseded row/batch cannot be executed.');
     if(e.occurredAtUtc&&Date.parse(e.occurredAtUtc)>Date.parse(now()))throw invalid('Evidence cannot be future.');
     if(e.kind==='APPROVE_DIFF'||e.kind==='SUBMITTED_EXTERNAL'){
       if(a.batch.rows.some(r=>Date.parse(now())-Date.parse(r.observedAtUtc)>config.maxSourceAgeMinutes*60000))throw invalid('Before snapshot is stale; return and prepare a fresh diff.');
     }
     if(e.kind==='SUBMITTED_EXTERNAL'){
       const approved=a.events.find(x=>x.evidence.kind==='APPROVE_DIFF');
       if(!approved||Date.parse(e.occurredAtUtc)<Date.parse(approved.recordedAtUtc))throw invalid('External submission must follow independent approval.');
     }
     if(e.rowNo){const r=a.batch.rows[e.rowNo-1];if(!r)throw invalid('Exact batch row required.');await catalogCheck(tx,state,r);}else for(const r of a.batch.rows)await catalogCheck(tx,state,r);
     if(e.kind==='FOLLOW_UP'){if(Date.parse(e.dueAtUtc)<=Date.parse(now()))throw invalid('Follow-up needs future deadline.');const owner=await actor(tx,e.ownerId);access.assertPortfolio(owner,state.portfolio,{active:true});}
     const progress=listing.progress(a.batch,[...a.events.map(x=>x.evidence),e],config);
     await grantWrite(tx,sql,row.Id);
     await tx.request().input('id',sql.VarChar(50),generateId()).input('batch',sql.VarChar(50),a.id).input('task',sql.VarChar(50),row.Id)
      .input('kind',sql.VarChar(30),e.kind).input('number',sql.Int,e.rowNo??null).input('json',sql.NVarChar(sql.MAX),JSON.stringify(e)).input('receipt',sql.Char(64),listing.hash([e.kind,e.rowNo??0,e.externalReceipt??e.snapshotHash])).input('actor',sql.VarChar(50),user.Id).input('rev',sql.Int,row.ReplacementRevision+1)
      .query("INSERT dbo.PemsR11Events(Id,BatchId,TaskInstanceId,EventKind,RowNo,EventJson,ReceiptHash,ActorId,TaskRevision) VALUES(@id,@batch,@task,@kind,@number,@json,@receipt,@actor,@rev)");
     const revision=await advance(tx,row,user.Id,row.Status,'LISTING_'+e.kind,{batchId:a.id,rowNo:e.rowNo??null});
     await revokeWrite(tx,sql,row.Id);return db.putReceipt(tx,'R11_EVENT',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,revision,batchId:a.id,progress,externalWritePerformed:false,independentlyVerified:false});
   });
 }

 async function recordReport({actorId,taskId,batchId,requestId,expectedRevision,input}){
   const cmd=contracts.command({requestId,expectedRevision});
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user,config}=state;
     const receipt=await db.receipt(tx,'R11_REPORT',row.Id,user.Id,cmd,{batchId,input});if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)throw conflict('Current started listing task revision required.');
     const all=await batches(tx,state),a=all.find(x=>x.id===contracts.id(batchId)),sup=superseded(all);
     if(!a)throw missing('Exact listing batch not found.');
     const report=listing.processingReport(input,a.batch,a.progress,now());
     const submitted=a.events.find(e=>e.evidence.kind==='SUBMITTED_EXTERNAL');
     if(submitted?.evidence.externalReceipt!==report.submissionReceipt)throw invalid('Report upload receipt does not match exact external submission.');
     for(const e of report.results){if(sup.has(a.id+':'+e.rowNo))throw conflict('Superseded source row cannot receive processing result.');await catalogCheck(tx,state,a.batch.rows[e.rowNo-1]);}
     const progress=listing.progress(a.batch,[...a.events.map(x=>x.evidence),...report.results],config),id=generateId();
     await grantWrite(tx,sql,row.Id);
     await tx.request().input('id',sql.VarChar(50),id).input('batch',sql.VarChar(50),a.id).input('task',sql.VarChar(50),row.Id).input('hash',sql.Char(64),report.sourceHash)
       .input('receipt',sql.NVarChar(250),report.reportReceipt).input('submission',sql.NVarChar(250),report.submissionReceipt).input('raw',sql.NVarChar(sql.MAX),input.sourceText)
       .input('occurred',sql.DateTime2(3),new Date(report.occurredAtUtc)).input('count',sql.Int,report.results.length).input('actor',sql.VarChar(50),user.Id).input('rev',sql.Int,row.ReplacementRevision+1)
       .query("INSERT dbo.PemsR11Reports(Id,BatchId,TaskInstanceId,SourceHash,ReportReceipt,SubmissionReceipt,SourceText,OccurredAtUtc,[RowCount],ActorId,TaskRevision) VALUES(@id,@batch,@task,@hash,@receipt,@submission,@raw,@occurred,@count,@actor,@rev)");
     for(const e of report.results)await tx.request().input('id',sql.VarChar(50),generateId()).input('batch',sql.VarChar(50),a.id).input('task',sql.VarChar(50),row.Id)
       .input('number',sql.Int,e.rowNo).input('report',sql.VarChar(50),id).input('json',sql.NVarChar(sql.MAX),JSON.stringify(e))
       .input('hash',sql.Char(64),listing.hash([e.kind,e.rowNo,e.externalReceipt])).input('actor',sql.VarChar(50),user.Id).input('rev',sql.Int,row.ReplacementRevision+1)
       .query("INSERT dbo.PemsR11Events(Id,BatchId,TaskInstanceId,EventKind,RowNo,ReportId,EventJson,ReceiptHash,ActorId,TaskRevision) VALUES(@id,@batch,@task,'PROCESSING_RESULT',@number,@report,@json,@hash,@actor,@rev)");
     const revision=await advance(tx,row,user.Id,row.Status,'LISTING_PROCESSING_REPORT',{batchId:a.id,reportId:id,rows:report.results.length});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R11_REPORT',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,batchId:a.id,reportId:id,revision,progress,independentlyVerified:false});
   });
 }
 async function reportFile({actorId,taskId,batchId,reportId}){
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view');
     const r=(await tx.request().input('task',sql.VarChar(50),state.row.Id).input('batch',sql.VarChar(50),contracts.id(batchId)).input('report',sql.VarChar(50),contracts.id(reportId))
       .query("SELECT b.SellerId,b.Marketplace,r.SourceHash,r.SourceText FROM dbo.PemsR11Reports r JOIN dbo.PemsR11Batches b ON b.Id=r.BatchId WHERE r.TaskInstanceId=@task AND b.Id=@batch AND r.Id=@report")).recordset[0];
     if(!r)throw missing('Exact processing report not found.');sellerScope(state,r.SellerId,r.Marketplace);
     if(listing.fileHash(r.SourceText)!==r.SourceHash)throw conflict('Report source hash mismatch.');
     return {sourceHash:r.SourceHash,sourceText:r.SourceText};
   });
 }
 async function workspace({actorId,taskId}){
   return transaction(null,async tx=>{const state=await authorized(tx,actorId,taskId,'view'),{row,portfolio,config}=state,all=await batches(tx,state);
     const ruleItems=row.ruleScope==='true'?(await tx.request().input('task',sql.VarChar(50),row.Id).query('SELECT CatalogId catalogId,SellerId sellerId,AsinCode asin FROM dbo.PemsTaskCatalogItems WHERE TaskInstanceId=@task ORDER BY CatalogId')).recordset:null;
     return {...(ruleItems&&{ruleItems}),task:{id:row.Id,title:row.Title,status:row.Status,profileKey:row.ProfileKey,revision:row.ReplacementRevision,assignedTo:row.AssignedTo,reviewerId:row.ReviewerId,dueAtUtc:row.DueDate},portfolio,config,batches:all,disposition:listing.disposition(all,now()),marketplaceWriteInstalled:false};});
 }
 async function sourceFile({actorId,taskId,batchId}){
   return transaction(null,async tx=>{const state=await authorized(tx,actorId,taskId,'view');
     const found=(await tx.request().input('task',sql.VarChar(50),state.row.Id).input('id',sql.VarChar(50),contracts.id(batchId)).query("SELECT SellerId,Marketplace,SourceText,SourceHash FROM dbo.PemsR11Batches WHERE TaskInstanceId=@task AND Id=@id")).recordset[0];
     if(!found)throw missing('Exact source batch not found.');sellerScope(state,found.SellerId,found.Marketplace);
     if(found.SourceText===null)return {format:'MANUAL_DIFF',sourceHash:found.SourceHash,sourceText:null};
     if(listing.fileHash(found.SourceText)!==found.SourceHash)throw conflict('Stored source does not match pinned hash.');
     return {format:'UTF8_CSV',sourceHash:found.SourceHash,sourceText:found.SourceText};});
 }
 async function command({actorId,taskId,requestId,expectedRevision,action}){
   const cmd=contracts.command({requestId,expectedRevision}),moves={ACCEPT:['ASSIGNED','ACCEPTED'],START:['ACCEPTED','IN_PROGRESS'],RESTART_REWORK:['REWORK','IN_PROGRESS'],SUBMIT:['IN_PROGRESS','SUBMITTED']};
   if(!Object.hasOwn(moves,action))throw invalid('Unsupported listing command.');
   return transaction(action==='SUBMIT'?'admit':'write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute'),{row,user}=state;
     const receipt=await db.receipt(tx,'R11_COMMAND',row.Id,user.Id,cmd,{action});if(receipt.replay)return receipt.replay;
     if(row.ReplacementRevision!==expectedRevision||row.Status!==moves[action][0])throw conflict('Listing revision or state changed.');
     let snapshot=null,submissionId=null;
     if(action==='SUBMIT'){
        await requireSharedMinimum(tx,sql,row);
       const all=await batches(tx,state),disposition=listing.disposition(all,now());if(!disposition.complete)throw invalid('Every active row needs matching later observation or accountable future followup.');
       if(row.ruleScope==='true'){
         const pins=(await tx.request().input('task',sql.VarChar(50),row.Id).query('SELECT CatalogId catalogId,SellerId sellerId,AsinCode asin FROM dbo.PemsTaskCatalogItems WHERE TaskInstanceId=@task')).recordset;
         const active=disposition.active.map(item=>all.find(batch=>batch.id===item.batchId)?.batch.rows.find(r=>r.rowNo===item.rowNo));
         if(!pins.length||pins.some(pin=>!active.some(r=>r&&r.catalogId===pin.catalogId&&r.sellerId===pin.sellerId&&r.asin===pin.asin)))throw invalid('Every matched product requires a documented listing row before submission.');
       }
       const last=(await tx.request().input('task',sql.VarChar(50),row.Id).query("SELECT TOP(1) TaskRevision FROM dbo.PemsR11Reviews WHERE TaskInstanceId=@task AND Decision='RETURN_REWORK' ORDER BY TaskRevision DESC")).recordset[0];
       if(last&&!all.some(b=>b.revision>last.TaskRevision||b.events.some(e=>e.revision>last.TaskRevision)))throw conflict('Rework requires new attributable evidence.');
       snapshot={batches:all,disposition};if(Buffer.byteLength(JSON.stringify(snapshot),'utf16le')>524288)throw invalid('Review snapshot too large; split assignment.');
     }
     await grantWrite(tx,sql,row.Id);const revision=await advance(tx,row,user.Id,moves[action][1],action);
     if(snapshot){submissionId=generateId();const json=JSON.stringify(snapshot);
       await tx.request().input('id',sql.VarChar(50),submissionId).input('task',sql.VarChar(50),row.Id).input('version',sql.VarChar(50),row.ReplacementVersionId)
        .input('rev',sql.Int,revision).input('json',sql.NVarChar(sql.MAX),json).input('hash',sql.Char(64),listing.hash(JSON.parse(json))).input('actor',sql.VarChar(50),user.Id)
        .query("INSERT dbo.PemsR11Submissions(Id,TaskInstanceId,VersionId,TaskRevision,SnapshotJson,SnapshotHash,SubmittedBy) VALUES(@id,@task,@version,@rev,@json,@hash,@actor)");}
     await revokeWrite(tx,sql,row.Id);return db.putReceipt(tx,'R11_COMMAND',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,status:moves[action][1],revision,submissionId,independentlyVerified:false});
   });
 }
 async function sealedSubmission({actorId,taskId}){
   return transaction(null,async tx=>{const {row}=await authorized(tx,actorId,taskId,'view');
     const s=(await tx.request().input('task',sql.VarChar(50),row.Id).query("SELECT TOP(1) Id,VersionId,TaskRevision,SnapshotJson,SnapshotHash,SubmittedBy,SubmittedAtUtc FROM dbo.PemsR11Submissions WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC")).recordset[0];
     if(!s)return {complete:false,submission:null};const snapshot=JSON.parse(s.SnapshotJson);if(s.VersionId!==row.ReplacementVersionId||listing.hash(snapshot)!==s.SnapshotHash)throw conflict('Invalid sealed listing snapshot.');
     return {complete:true,submission:{id:s.Id,revision:s.TaskRevision,snapshotHash:s.SnapshotHash,submittedBy:s.SubmittedBy,submittedAtUtc:s.SubmittedAtUtc},...snapshot,independentlyVerified:false};});
 }
 async function list({actorId,mode='employee',page=1,limit=25}){
   const p=pagination(page,limit);
   if(!['employee','review','management'].includes(mode)||p.limit>50)
     throw invalid('Invalid Listing task list mode or page size.');
   return transaction(null,async tx=>{
     const user=await actor(tx,actorId);
     if(mode==='review')assertCapability(user,'tasks_approve');
     if(mode==='management'&&!(security.globalUser(user)&&grant(user,'tasks_manage')))
       throw forbidden();
     const scope=mode==='employee'?'t.AssignedTo=@actor':mode==='review'?
       "t.ReviewerId=@actor AND t.Status IN('IN_PROGRESS','SUBMITTED','APPROVED')":'1=1';
     const ids=(await tx.request().input('actor',sql.VarChar(50),user.Id)
       .input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
       "SELECT t.Id FROM dbo.PemsTaskInstances t "+
       "JOIN dbo.PemsR11ListingPolicies pol ON pol.VersionId=t.ReplacementVersionId "+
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
     throw invalid('Only approved Listing work or returned rework is permitted.');
   if(decision==='RETURN_REWORK'&&
      (typeof feedback!=='string'||feedback.trim().length<8))
     throw invalid('Line manager must explain the Listing source follow-up rework.');
   if(feedback!=null&&(typeof feedback!=='string'||feedback.length>1500))
     throw invalid('Listing reviewer feedback exceeds supported length.');
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'review');
     const {user,row}=state;
     const receipt=await db.receipt(tx,'R11_REVIEW',row.Id,user.Id,cmd,
       {submissionId,decision,feedback});
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='SUBMITTED'||row.ReplacementRevision!==expectedRevision)
       throw conflict('The current Listing line source sheet is not ready for review.');
     const sealed=(await tx.request().input('id',sql.VarChar(50),submissionId)
       .input('task',sql.VarChar(50),row.Id).query(
       "SELECT Id,VersionId,SnapshotJson,SnapshotHash FROM dbo.PemsR11Submissions "+
       "WHERE Id=@id AND TaskInstanceId=@task"
     )).recordset[0];
     const latest=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
       "SELECT TOP(1) Id FROM dbo.PemsR11Submissions WHERE TaskInstanceId=@task "+
       "ORDER BY TaskRevision DESC"
     )).recordset[0]?.Id;
     if(!sealed||latest!==sealed.Id||
       sealed.VersionId!==row.ReplacementVersionId||
       listing.hash(JSON.parse(sealed.SnapshotJson))!==sealed.SnapshotHash)
       throw conflict('Reviewer must use the exact latest immutable listing submission.');
     await grantWrite(tx,sql,row.Id);
     const next=decision==='APPROVE_WORK'?'APPROVED':'REWORK';
     const revision=await advance(tx,row,user.Id,next,decision,{
       submissionId,workApproved:next==='APPROVED',
       externalListingChangedByReview:false,independentlyVerified:false});
     const reviewId=generateId();
     await tx.request().input('id',sql.VarChar(50),reviewId)
       .input('task',sql.VarChar(50),row.Id)
       .input('submission',sql.VarChar(50),submissionId)
       .input('revision',sql.Int,revision)
       .input('reviewer',sql.VarChar(50),user.Id)
       .input('decision',sql.VarChar(20),decision)
       .input('feedback',sql.NVarChar(1500),feedback?.trim()||null).query(
       "INSERT dbo.PemsR11Reviews(Id,TaskInstanceId,SubmissionId,TaskRevision,"+
       "ReviewerId,Decision,Feedback) "+
       "VALUES(@id,@task,@submission,@revision,@reviewer,@decision,@feedback)"
     );
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R11_REVIEW',row.Id,user.Id,cmd,receipt.payloadHash,{
       reviewId,taskId:row.Id,status:next,revision,
       workApproved:next==='APPROVED',independentlyVerified:false
     });
   });
 }

 return {status,publish,publishedPolicy,assign,list,workspace,catalog,sourceFile,reportFile,createBatch,recordEvent,recordReport,sealedSubmission,command,review};
}
let live;
function service(){if(!live){const db=require('../../database/db');live=makeListingR11({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});}return live;}
const METHODS=['status','publish','publishedPolicy','assign','list','workspace','catalog','sourceFile','reportFile','createBatch','recordEvent','recordReport','sealedSubmission','command','review'];
module.exports={enabled,makeListingR11,...Object.fromEntries(METHODS.map(k=>[k,args=>service()[k](args)]))};
