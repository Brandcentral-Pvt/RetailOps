'use strict';
const routingPolicy=require('./r25RoutingPolicy');
const r25Scope=require('./r25Scope');
const {requireSharedMinimum}=require('./evidenceStorage');
const {assertAssignmentRouting}=require('./assignmentRouting');
const {assertAdmissionContext}=require('./r18AdmissionContext');

const { randomUUID } = require('node:crypto');
const policy=require('./r5BuyBoxPolicy');
const affected=require('./r5AffectedItems');
const contracts=require('./canonicalContracts');
const {isBuyBoxWinner}=require('../../utils/buyBoxUtils');
const { makeAccess,assertCapability,assertTask,grant }=require('./currentAccess');
const { makePersistence,error,invalid,conflict,missing,forbidden,pagination }=require('./corePersistence');
const { makeControl }=require('../taskRuntimeControl');
const { grantWrite,revokeWrite }=require('../pems/replacementExecutionPersistence');
const outbox=require('../pems/replacementOutbox');
const { TABLES,IMMUTABLE }=require('../../migrations/125_tasks_r5_buy_box_recovery');

const generate=()=>randomUUID().replace(/-/g,'').slice(0,24);
const enabled=()=>process.env.TASKS_R5_BUY_BOX_ENABLED==='true';
const REVIEW_DECISIONS=['APPROVE_WORK','RETURN_REWORK'];
function safeDate(value){
  const utc=contracts.utc(value);
  if(new Date(utc).getTime()<=Date.now())throw invalid('Select a future verification due time.');
  return utc;
}
function requireExactSellerIds(ids){
  if(!Array.isArray(ids)||ids.length<1||ids.length>20||ids.some(v=>typeof v!=='string')
    ||new Set(ids).size!==ids.length)throw invalid('Select between 1 and 20 unique assigned seller IDs.');
  return ids.map(contracts.id).sort();
}
function makeBuyBoxR5({sql,getPool,resolveAccessProfile,security,explicitSeller,generateId=generate,control}={}){
  const db=makePersistence({sql,getPool,generateId});
  const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
  const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
  const dependencies={security,explicitSeller};
  function gate(){if(!enabled())throw error('TASKS_R5_DISABLED','DLY-002 Buy Box recovery is disabled.',409);}
  async function schema(tx){
    await db.schemaReady(tx);
    const guards=[
      ...TABLES.map(table=>({table,trigger:'TR_TasksControl_'+table})),
      ...IMMUTABLE.map(table=>({table,trigger:'TR_R5Immutable_'+table})),
      {table:'PemsR5BuyBoxItems',trigger:'TR_R5WorkItemGuard'},
      {table:'PemsR5TrustedProofs',trigger:'TR_R5ProofIntegrity'},
      {table:'PemsR5VerificationJobs',trigger:'TR_R5JobIdentity'},
      {table:'PemsTaskTemplateVersions',trigger:'TR_TaskCanonicalVersion'},
      {table:'PemsTaskInstances',trigger:'TR_TaskCanonicalInstance_NoAdmission'},
    ];
    try{
      const check=(await tx.request().input('migration',sql.NVarChar(200),'125_tasks_r5_buy_box_recovery.js')
        .input('tables',sql.NVarChar(sql.MAX),JSON.stringify(TABLES))
        .input('guards',sql.NVarChar(sql.MAX),JSON.stringify(guards)).query(`
        IF OBJECT_ID('dbo.SchemaMigrations','U') IS NULL SELECT 0 ready;
        ELSE SELECT CASE WHEN
          NOT EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration)
          OR EXISTS(SELECT 1 FROM OPENJSON(@tables) j WHERE OBJECT_ID('dbo.'+j.value,'U') IS NULL)
          OR EXISTS(SELECT 1 FROM OPENJSON(@guards) WITH([table] sysname,[trigger] sysname) g
            LEFT JOIN sys.triggers tr ON tr.name=g.[trigger]
              AND tr.parent_id=OBJECT_ID('dbo.'+g.[table],'U')
            WHERE tr.object_id IS NULL OR tr.is_disabled=1)
          THEN 0 ELSE 1 END ready;`)).recordset[0].ready;
      if(check!==1)throw new Error('Missing migration receipt or task SQL guards.');
    }catch(cause){throw Object.assign(error('TASKS_R5_SCHEMA_UNAVAILABLE','R5 Buy Box schema is unavailable.',503),{cause});}
  }
  async function transaction(mode,work, existingTx=null){
    gate();
    const run=async tx=>{
      await schema(tx);
      if(mode)await runtime.assertAllowed(mode,{transaction:tx,force:true});
      return work(tx);
    };
    return existingTx?run(existingTx):db.transaction(run);
  }
  const isManager=u=>security.globalUser(u)&&grant(u,'tasks_manage');
  async function current(tx,actorId){
    const user=await access.actor(tx,actorId);
    assertCapability(user,'tasks_view');
    return user;
  }
  async function task(tx,taskId){
    const row=(await tx.request().input('id',sql.VarChar(50),contracts.id(taskId)).query(`
      SELECT i.Id,i.TemplateId,i.ReplacementVersionId,i.ReplacementRevision,
        i.Status,i.ReviewStatus,i.AssignedTo,i.ReviewerId,i.Title,i.DueDate,i.Priority,
        p.ConfigJson,p.ConfigHash,s.SubmittedAtUtc
      FROM dbo.PemsTaskInstances i WITH(UPDLOCK,HOLDLOCK)
      JOIN dbo.PemsR5BuyBoxPolicies p ON p.VersionId=i.ReplacementVersionId
      OUTER APPLY(SELECT TOP(1) SubmittedAtUtc FROM dbo.PemsR5BuyBoxSubmissions s
        WHERE s.TaskInstanceId=i.Id ORDER BY s.TaskRevision DESC) s
      WHERE i.Id=@id;`)).recordset[0];
    if(!row)throw missing('DLY-002 task not found.');
    let config;
    try{config=policy.policy(JSON.parse(row.ConfigJson));}
    catch(cause){throw Object.assign(error('TASKS_R5_INTEGRITY','Pinned Buy Box policy is malformed.',503),{cause});}
    if(policy.hash(config)!==row.ConfigHash)throw error('TASKS_R5_INTEGRITY','Pinned merchant policy was modified.',503);
    return {...row,config};
  }
  async function authorized(tx,actorId,taskId,mode='view'){
    const user=await current(tx,actorId),row=await task(tx,taskId);
    const sellers=await access.taskPortfolio(tx,row.Id);
   if(user.Id===row.ReviewerId&&user.Id!==row.AssignedTo&&(mode==='review'||!(security.globalUser(user)&&require('./currentAccess').grant(user,'tasks_manage'))))await r25Scope.assertSupervisor(tx,sql,row.AssignedTo,user.Id);
    if(mode==='review'){
      if(user.Id!==row.ReviewerId || user.Id===row.AssignedTo)throw forbidden();
      assertTask(user,row,sellers,'review',dependencies);
    }else{
      assertTask(user,row,sellers,mode,dependencies);
      if(mode==='execute')access.assertPortfolio(user,sellers,{active:true});
    }
    return {user,row,sellers};
  }
  async function revision(tx,row,actorId,from,to,action,details={}){
    const next=row.ReplacementRevision+1;
    const result=await tx.request().input('id',sql.VarChar(50),row.Id)
      .input('rev',sql.Int,row.ReplacementRevision).input('state',sql.VarChar(30),to).query(`
      UPDATE dbo.PemsTaskInstances SET Status=@state,ReplacementRevision=ReplacementRevision+1,
        UpdatedAt=dbo.GetEnvDate(),
        AssignedAt=CASE WHEN Status='DRAFT' AND @state='ASSIGNED' THEN dbo.GetEnvDate() ELSE AssignedAt END,
        AcceptedAt=CASE WHEN Status='ASSIGNED' AND @state='ACCEPTED' THEN dbo.GetEnvDate() ELSE AcceptedAt END,
        StartedAt=CASE WHEN Status IN('ACCEPTED','REWORK') AND @state='IN_PROGRESS' THEN dbo.GetEnvDate() ELSE StartedAt END,
        SubmittedAt=CASE WHEN @state='SUBMITTED' THEN dbo.GetEnvDate() ELSE SubmittedAt END,
        ReviewedAt=CASE WHEN @state IN('APPROVED','REWORK') THEN dbo.GetEnvDate() ELSE ReviewedAt END,
        ReviewStatus=CASE WHEN @state='SUBMITTED' THEN 'PENDING_REVIEW'
          WHEN @state='APPROVED' THEN 'APPROVED'
          WHEN @state='REWORK' THEN 'NEEDS_REWORK' ELSE ReviewStatus END
      WHERE Id=@id AND ReplacementRevision=@rev;
      SELECT @@ROWCOUNT n;`);
    if(result.recordset[0]?.n!==1)throw conflict('Task revision changed before commit.');
    await db.audit(tx,{kind:'TASK',resourceId:row.Id,taskId:row.Id,actorId,
      action:'R5_'+action,details:{from,to,revision:next,...details}});
    await outbox.append(tx,sql,row,next,'TASK_UPDATED');
    return next;
  }
  async function versionRow(tx,versionId,needsLock=false){
    const v=(await tx.request().input('id',sql.VarChar(50),contracts.id(versionId)).query(`
      SELECT v.*,t.IsActive,t.AutoAssign,t.RetiredAt
      FROM dbo.PemsTaskTemplateVersions v ${needsLock?'WITH(UPDLOCK,HOLDLOCK)':''}
      JOIN dbo.PemsTaskTemplates t ON t.Id=v.TemplateId
      JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=t.Id
      WHERE v.Id=@id AND p.ProfileKey='BUY_BOX_RECOVERY';`)).recordset[0];
    if(!v)throw missing('DLY-002 template version not found.');
    const definition=contracts.definition(JSON.parse(v.DefinitionJson)).value;
    if(contracts.hash(definition)!==v.DefinitionHash)throw conflict('Canonical definition hash mismatch.');
    return {v,definition};
  }
  async function status({actorId}){
    return db.transaction(async tx=>{
      await current(tx,actorId);
      if(!enabled())return {enabled:false,profileKey:'BUY_BOX_RECOVERY'};
      await schema(tx);
      const state=await runtime.currentState({transaction:tx,force:true});
      return {enabled:true,profileKey:'BUY_BOX_RECOVERY',renderer:'BUY_BOX_RECOVERY_V1',
        admissionReady:state.mode==='OPEN',runtimeMode:state.mode,
        trustedProofAdapter:false /* No approved provider adapter is installed */};
    });
  }
  async function publish({actorId,versionId,requestId,expectedRevision,verification}){
    const cmd=contracts.command({requestId,expectedRevision});
    if(verification?.catalogMonitoring!==undefined)throw invalid('Catalog monitoring settings are managed by RetailOps.');
    return transaction('admit',async tx=>{
      const manager=await access.administrator(tx,actorId);
      const {v,definition:d}=await versionRow(tx,versionId,true);
      const config=verification===undefined?policy.managedPolicy(d):policy.policy(verification);
      const receipt=await db.receipt(tx,'R5_PUBLISH',v.Id,manager.Id,cmd,{config});
      if(receipt.replay){
        // Confirm current authority and persisted policy before revealing the receipt.
        if(v.Status!=='PUBLISHED')throw conflict('Published version is no longer available.');
        return receipt.replay;
      }
      if(v.Status!=='DRAFT'||v.Revision!==expectedRevision||v.IsActive||v.AutoAssign||v.RetiredAt)
        throw conflict('Only an inactive current DLY-002 draft can publish.');
      if(config.merchantMappings.some(m=>m.merchantIds.some(id=>id.toUpperCase()===m.sellerId.toUpperCase())))
        throw invalid('A RetailOps seller ID is not an Amazon merchant ID.');
      const readiness=contracts.readiness(d);
      if(!readiness.policyComplete)throw invalid('Complete Buy Box policy fields: '+readiness.missingPolicy.join(', '));
      if(d.profileKey!=='BUY_BOX_RECOVERY'||d.policy.review?.mode!=='SYSTEM_FIRST'
        ||d.policy.completion?.mode!=='VERIFIED_RECOVERY'
        ||!routingPolicy.valid(d.policy)
        ||d.policy.sources?.maxAgeMinutes!==config.maxObservationAgeMinutes
        ||(!config.catalogMonitoring&&!d.policy.escalation?.fallbackQueue)
        ||(!routingPolicy.dynamic(d.policy)&&!d.policy.review?.reviewerId))throw invalid('Complete the saved Buy Box template review, assignment, completion and data settings.');
      if(routingPolicy.dynamic(d.policy)){await r25Scope.schema(tx,sql);}else{
      const reviewer=await current(tx,d.policy.review.reviewerId);
      assertCapability(reviewer,'tasks_approve');
      if(d.policy.assignment.assigneeIds.includes(reviewer.Id))
        throw invalid('System-first reviewer must be independent of assignees.');
      for(const id of d.policy.assignment.assigneeIds){
        const worker=await current(tx,id);
        assertCapability(worker,'tasks_execute');
      }
      }
      await tx.request().input('version',sql.VarChar(50),v.Id)
        .input('json',sql.NVarChar(sql.MAX),JSON.stringify(config))
        .input('hash',sql.Char(64),policy.hash(config))
        .input('actor',sql.VarChar(50),manager.Id).query(`
        INSERT dbo.PemsR5BuyBoxPolicies(VersionId,ConfigJson,ConfigHash,CreatedBy)
        VALUES(@version,@json,@hash,@actor);`);
      await tx.request().input('version',sql.VarChar(50),v.Id)
        .input('rev',sql.Int,v.Revision).input('actor',sql.VarChar(50),manager.Id).query(`
        UPDATE dbo.PemsTaskTemplateVersions SET Status='PUBLISHED',Revision=Revision+1,
          PublishedBy=@actor,PublishedAtUtc=SYSUTCDATETIME()
        WHERE Id=@version AND Revision=@rev AND Status='DRAFT';`);
      await db.audit(tx,{kind:'VERSION',resourceId:v.Id,actorId:manager.Id,
        action:'R5_BUY_BOX_PUBLISHED',details:{policyHash:policy.hash(config),verifiedProviderAvailable:false,catalogMonitoring:config.catalogMonitoring===true}});
      return db.putReceipt(tx,'R5_PUBLISH',v.Id,manager.Id,cmd,receipt.payloadHash,
        {versionId:v.Id,templateId:v.TemplateId,status:'PUBLISHED',revision:v.Revision+1,
          policyHash:policy.hash(config),trustedProofAvailable:false});
    });
  }
  async function publishedPolicy({actorId,versionId}){
    return transaction(null,async tx=>{
      await access.administrator(tx,actorId);
      const {v}=await versionRow(tx,versionId);
      const row=(await tx.request().input('id',sql.VarChar(50),v.Id).query(`
        SELECT ConfigJson,ConfigHash FROM dbo.PemsR5BuyBoxPolicies WHERE VersionId=@id;`)).recordset[0];
      if(!row)throw missing('No published Buy Box policy on this version.');
      const config=policy.policy(JSON.parse(row.ConfigJson));
      if(policy.hash(config)!==row.ConfigHash)throw error('TASKS_R5_INTEGRITY','Pinned policy does not match its hash.',503);
      return {versionId:v.Id,templateId:v.TemplateId,config,hash:row.ConfigHash,status:v.Status};
    });
  }
  // Exact seller/catalog pins remain immutable. Managed monitoring uses an empty
  // merchant list deliberately; it cannot create verified ownership proof.
  async function pinCatalog(tx,taskId,catalog,mappings,context){
    if(!catalog.length)return;
    // Pin the already approved catalog and exact seller merchant mapping in
    // one set-based SQL batch. Thousands of sequential row requests would
    // hold the SERIALIZABLE assignment transaction open for far too long.
    const pinned=await tx.request()
      .input('task',sql.VarChar(50),taskId)
      .input('catalog',sql.NVarChar(sql.MAX),JSON.stringify(catalog))
      .input('mappings',sql.NVarChar(sql.MAX),JSON.stringify(mappings))
      .input('context',sql.VarChar(40),context).query(`
      DECLARE @pins TABLE(Id varchar(50),SellerId varchar(50),CatalogId varchar(50),AsinCode nvarchar(100));
      INSERT dbo.PemsTaskCatalogItems(Id,TaskInstanceId,SellerId,Marketplace,CatalogId,AsinCode,Brand,SignalCode)
        OUTPUT inserted.Id,inserted.SellerId,inserted.CatalogId,inserted.AsinCode
        INTO @pins(Id,SellerId,CatalogId,AsinCode)
      SELECT LEFT(REPLACE(CONVERT(varchar(36),NEWID()),'-',''),24),@task,
        a.SellerId,'amazon.in',a.CatalogId,a.AsinCode,a.Brand,'BUY_BOX'
      FROM OPENJSON(@catalog) WITH(
        CatalogId varchar(50) '$.catalogId',SellerId varchar(50) '$.sellerId',
        AsinCode nvarchar(100) '$.asin',Brand nvarchar(255) '$.brand'
      ) a;
      INSERT dbo.PemsR5BuyBoxItems(Id,TaskInstanceId,SellerId,Marketplace,CatalogId,
        AsinCode,MerchantIdsJson,BaselineObservationId,AvailabilityStatus,CurrentPrice,ChannelPrice,StockLevel,Availability,RecoveryProofStatus)
      SELECT p.Id,@task,p.SellerId,'amazon.in',p.CatalogId,p.AsinCode,m.MerchantIdsJson,obs.Id,
        a.AvailabilityStatus,a.CurrentPrice,a.ChannelPrice,a.StockLevel,a.Availability,'PENDING'
      FROM @pins p
      JOIN OPENJSON(@mappings) WITH(
        SellerId varchar(50) '$.sellerId',
        MerchantIdsJson nvarchar(max) '$.merchantIds' AS JSON
      ) m ON m.SellerId=p.SellerId
      OUTER APPLY(
        SELECT TOP(1) o.Id FROM dbo.PemsBbxObservations o
        WHERE o.SellerId=p.SellerId AND o.CatalogId=p.CatalogId AND o.AsinCode=p.AsinCode
          AND o.Marketplace='amazon.in' AND o.ContextKey=@context
        ORDER BY o.ReceivedAtUtc DESC,o.Id DESC
      ) obs
      JOIN OPENJSON(@catalog) WITH(
        CatalogId varchar(50) '$.catalogId',SellerId varchar(50) '$.sellerId',AsinCode nvarchar(100) '$.asin',
        AvailabilityStatus nvarchar(200) '$.availabilityStatus',
        CurrentPrice decimal(18,2) '$.currentPrice',
        ChannelPrice decimal(18,2) '$.channelPrice',
        StockLevel int '$.stockLevel',
        Availability nvarchar(200) '$.availability'
      ) a ON a.CatalogId=p.CatalogId AND a.SellerId=p.SellerId AND a.AsinCode=p.AsinCode;
      SELECT @@ROWCOUNT AS insertedCount;`);
    if(Number(pinned.recordset[0]?.insertedCount)!==catalog.length)
      throw conflict('Catalog pinning or merchant mapping changed before commit.');
  }
  async function loadCatalogAtStart(tx,row){
    const catalogSchema=await affected.assertSchema(tx);
    const scope=(await tx.request().input('task',sql.VarChar(50),row.Id).query(`
      SELECT b.SellerId sellerId,COUNT_BIG(a.Id) eligible
      FROM dbo.PemsTaskBrands b
      LEFT JOIN dbo.Sellers s ON s.Id=b.SellerId
      LEFT JOIN dbo.Asins a ON a.SellerId=b.SellerId AND a.Status='Active'
        AND ${affected.indiaCatalogSql(catalogSchema,'a','s')}
        AND ISNULL(a.SellerPauseOwned,0)=0 AND LEN(a.AsinCode)=10
        AND a.AsinCode NOT LIKE '%[^A-Z0-9]%'
      WHERE b.TaskInstanceId=@task GROUP BY b.SellerId;`)).recordset;
    if(!scope.length||scope.some(x=>Number(x.eligible)===0))
      throw invalid('An assigned seller has no eligible active ASINs. Check the catalog before starting.');
    const candidates=(await tx.request().input('task',sql.VarChar(50),row.Id).query(`
      SELECT TOP(2501) a.Id catalogId,a.SellerId sellerId,a.AsinCode asin,a.Brand brand,
        LEFT(CONVERT(nvarchar(max),a.AvailabilityStatus),200) availabilityStatus,TRY_CONVERT(decimal(18,2),a.CurrentPrice) currentPrice,
          ${affected.uploadedPriceSql(catalogSchema,'a')} channelPrice,TRY_CONVERT(int,a.StockLevel) stockLevel,LEFT(CONVERT(nvarchar(max),a.Availability),200) availability,
        a.SoldBy soldBy,a.BuyBoxes buyBoxes
      FROM dbo.Asins a JOIN dbo.PemsTaskBrands b ON b.SellerId=a.SellerId
        AND b.TaskInstanceId=@task
      JOIN dbo.Sellers s ON s.Id=b.SellerId
      WHERE a.Status='Active' AND ISNULL(a.SellerPauseOwned,0)=0
        AND ${affected.indiaCatalogSql(catalogSchema,'a','s')}
        AND LEN(a.AsinCode)=10 AND a.AsinCode NOT LIKE '%[^A-Z0-9]%'
        AND COALESCE(${affected.catalogOfferWinSql(catalogSchema,'a')},a.BuyBoxWin,0)=0
      ORDER BY a.SellerId,a.Id;`)).recordset;
    // Exclude items where an authorized seller already holds the Buy Box — no issue to recover.
    const filteredCandidates=candidates.filter(c=>{
      try{
        const boxes=JSON.parse(c.buyBoxes||'[]');
        if(boxes.some(b=>b.isBuyBoxWinner&&isBuyBoxWinner(b.seller)))return false;
      }catch{} // ignore malformed JSON; rely on BuyBoxWin column filter
      return true;
    });
    if(filteredCandidates.length>2500)throw invalid('More than 2500 reported or unknown Buy Box issues. Split the seller assignment.');
    await pinCatalog(tx,row.Id,filteredCandidates,scope.map(x=>({sellerId:x.sellerId,merchantIds:[]})),row.config.context);
    return {checked:scope.reduce((n,x)=>n+Number(x.eligible),0),reportedOrUnknown:filteredCandidates.length,source:'RETAILOPS_CATALOG_SIGNAL_ONLY'};
  }
  async function assign({actorId,requestId,expectedRevision,versionId,assigneeId,reviewerId,sellerIds,dueAtUtc}, scheduled=null){
    assertAdmissionContext(scheduled,requestId);
    const cmd=contracts.command({requestId,expectedRevision});
    if(expectedRevision!==0)throw conflict('New assignments require revision zero.');
    versionId=contracts.id(versionId);assigneeId=contracts.id(assigneeId);
    reviewerId=contracts.id(reviewerId);sellerIds=requireExactSellerIds(sellerIds);
    dueAtUtc=safeDate(dueAtUtc);
    if(assigneeId===reviewerId)throw invalid('Assignee and reviewer must be independent.');
    return transaction('admit',async tx=>{
      const manager=await access.administrator(tx,actorId);
      const {v,definition:d}=await versionRow(tx,versionId,true);
      if(v.Status!=='PUBLISHED'||v.IsActive||v.AutoAssign||v.RetiredAt)throw conflict('Select a published inactive DLY-002 policy.');
      if(!routingPolicy.matches(d.policy,assigneeId,reviewerId))throw conflict('Assigned executor or reviewer differs from the published version.');
      const configRow=(await tx.request().input('id',sql.VarChar(50),v.Id).query(`
        SELECT ConfigJson,ConfigHash FROM dbo.PemsR5BuyBoxPolicies WHERE VersionId=@id;`)).recordset[0];
      if(!configRow)throw conflict('Published version has no verified merchant policy.');
      const config=policy.policy(JSON.parse(configRow.ConfigJson));
      if(policy.hash(config)!==configRow.ConfigHash)throw conflict('Merchant mapping changed after publication.');
      const mapping=new Map(config.merchantMappings.map(m=>[m.sellerId,m.merchantIds]));
      if(!config.catalogMonitoring&&sellerIds.some(id=>!mapping.has(id)))throw invalid('Every selected seller needs pinned exact merchant IDs.');
      const receipt=await db.receipt(tx,'R5_ASSIGN',v.TemplateId,manager.Id,cmd,
        {versionId,assigneeId,reviewerId,sellerIds,dueAtUtc});
      const assignee=await current(tx,assigneeId),reviewer=await current(tx,reviewerId);
      assertCapability(assignee,'tasks_execute');assertCapability(reviewer,'tasks_approve');
      const sellers=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(sellerIds)).query(`
        SELECT s.Id,s.Name,s.Marketplace,s.IsActive FROM dbo.Sellers s
        JOIN OPENJSON(@ids) j ON j.value=s.Id ORDER BY s.Id;`)).recordset;
      if(sellers.length!==sellerIds.length || sellers.some(s=>!s.IsActive||security.market(s.Marketplace)!=='amazon.in'))
        throw forbidden();
      for(const who of [manager,assignee,reviewer])access.assertPortfolio(who,sellers,{active:true});
      await assertAssignmentRouting(tx,sql,assigneeId,reviewerId,sellerIds);
      if(receipt.replay)return receipt.replay;
      const catalogSchema=await affected.assertSchema(tx);
      const catalog=config.catalogMonitoring?[]:(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(sellerIds)).query(`
        SELECT a.Id catalogId,a.SellerId sellerId,a.AsinCode asin,
          a.Brand brand, s.Marketplace marketplace,
          LEFT(CONVERT(nvarchar(max),a.AvailabilityStatus),200) availabilityStatus,TRY_CONVERT(decimal(18,2),a.CurrentPrice) currentPrice,
          ${affected.uploadedPriceSql(catalogSchema,'a')} channelPrice,TRY_CONVERT(int,a.StockLevel) stockLevel,LEFT(CONVERT(nvarchar(max),a.Availability),200) availability
        FROM dbo.Asins a JOIN dbo.Sellers s ON s.Id=a.SellerId
        JOIN OPENJSON(@ids) j ON j.value=a.SellerId
        WHERE a.Status='Active' AND ISNULL(a.SellerPauseOwned,0)=0
          AND ${affected.indiaCatalogSql(catalogSchema,'a','s')}
          AND LEN(a.AsinCode)=10 AND a.AsinCode NOT LIKE '%[^A-Z0-9]%'
        ORDER BY a.SellerId,a.Id;`)).recordset;
      if(!config.catalogMonitoring&&!catalog.length)throw invalid('No eligible active mapped ASINs. Do not create an empty monitoring task.');
      if(catalog.length>2500)throw invalid('Monitoring exceeds 2500 eligible ASINs. Split the approved seller scope.');
      const taskId=generateId(),now=scheduled?new Date(scheduled.atUtc):new Date(),view=JSON.stringify({
        r4Renderer:'BUY_BOX_RECOVERY_V1',schemaVersion:1,versionId:v.Id,profileKey:'BUY_BOX_RECOVERY',
        merchantPolicyHash:configRow.ConfigHash,offerContext:config.context
      });
      await tx.request().input('tid',sql.VarChar(50),v.TemplateId)
        .input('version',sql.VarChar(50),v.Id).input('actor',sql.VarChar(50),manager.Id).query(`
        INSERT dbo.PemsR4AdmissionGrants(TransactionId,TemplateId,VersionId,GrantedBy)
        VALUES(CURRENT_TRANSACTION_ID(),@tid,@version,@actor);`);
      await tx.request().input('id',sql.VarChar(50),taskId).input('code',sql.VarChar(30),'TASK-'+taskId)
        .input('template',sql.VarChar(50),v.TemplateId).input('seller',sql.VarChar(50),sellers.length===1?sellers[0].Id:null)
        .input('sellerName',sql.NVarChar(200),sellers.length===1?sellers[0].Name:sellers.length+' sellers')
        .input('worker',sql.VarChar(50),assigneeId).input('reviewer',sql.VarChar(50),reviewerId)
        .input('due',sql.DateTime2(3),new Date(dueAtUtc)).input('now',sql.DateTime2(3),now)
        .input('version',sql.VarChar(50),v.Id).input('view',sql.NVarChar(sql.MAX),view).query(`
        INSERT dbo.PemsTaskInstances(Id,InstanceCode,TemplateId,SellerId,SellerName,AssignedTo,ReviewerId,
          Status,ReviewStatus,Frequency,Title,Description,Priority,DueDate,ViewDefinitionSnapshot,
          ReplacementVersionId,ReplacementOccurrenceUtc,ReplacementOriginalAssigneeId)
        VALUES(@id,@code,@template,@seller,@sellerName,@worker,@reviewer,'DRAFT','NOT_REVIEWED','ONE_TIME',
          N'Buy Box Monitoring & Recovery',N'Investigate Buy Box issues and submit for review', 'P1',@due,@view,
          @version,@now,@worker);`);
      await grantWrite(tx,sql,taskId);
      for(let idx=0;idx<sellers.length;idx++){
        const seller=sellers[idx];
        await tx.request().input('id',sql.VarChar(50),generateId()).input('task',sql.VarChar(50),taskId)
          .input('seller',sql.VarChar(50),seller.Id).input('name',sql.NVarChar(200),seller.Name)
          .input('order',sql.Int,idx).input('market',sql.VarChar(50),'amazon.in').query(`
          INSERT dbo.PemsTaskBrands(Id,TaskInstanceId,SellerId,SellerName,SortOrder,MarketplaceSnapshot)
          VALUES(@id,@task,@seller,@name,@order,@market);`);
      }
      if(!config.catalogMonitoring)await pinCatalog(tx,taskId,catalog,config.merchantMappings,config.context);
      const row={Id:taskId,ReplacementRevision:0,Status:'DRAFT',AssignedTo:assigneeId,ReviewerId:reviewerId};
      const next=await revision(tx,row,manager.Id,'DRAFT','ASSIGNED','ASSIGNED',
        {versionId:v.Id,policyHash:configRow.ConfigHash,sellers:sellerIds,itemCount:catalog.length});
      await tx.request().input('id',sql.VarChar(50),generateId()).input('tid',sql.VarChar(50),v.TemplateId)
        .input('profile',sql.VarChar(50),'BUY_BOX_RECOVERY').input('key',sql.NVarChar(200),scheduled?scheduled.occurrenceKey:'manual:'+requestId)
        .input('group',sql.NVarChar(200),assigneeId).input('when',sql.DateTime2(3),now)
        .input('version',sql.VarChar(50),v.Id).input('task',sql.VarChar(50),taskId)
        .input('actor',sql.VarChar(50),manager.Id).query(`
        INSERT dbo.PemsTaskOccurrenceIdentities(Id,TemplateId,ProfileKey,OccurrenceKey,GroupKey,
          ScheduledAtUtc,VersionId,TaskInstanceId,Disposition,CreatedBy)
        VALUES(@id,@tid,@profile,@key,@group,@when,@version,@task,'LINKED',@actor);`);
      await revokeWrite(tx,sql,taskId);
      await tx.request().query('DELETE dbo.PemsR4AdmissionGrants WHERE TransactionId=CURRENT_TRANSACTION_ID();');
      return db.putReceipt(tx,'R5_ASSIGN',v.TemplateId,manager.Id,cmd,receipt.payloadHash,
        {id:taskId,versionId:v.Id,status:'ASSIGNED',revision:next,itemCount:catalog.length});
    }, scheduled?.tx);
  }
  async function list({actorId,mode='employee',page=1,limit=25}){
    const p=pagination(page,limit);
    if(!['employee','review','management'].includes(mode))throw invalid('Invalid Buy Box workspace mode.');
    return transaction(null,async tx=>{
      const user=await current(tx,actorId);
      if(mode==='review')assertCapability(user,'tasks_approve');
      if(mode==='management'&&!isManager(user))throw forbidden();
      const where=mode==='employee'?'i.AssignedTo=@actor':mode==='review'?"i.ReviewerId=@actor AND i.Status IN('SUBMITTED','APPROVED')":'1=1';
      const rows=(await tx.request().input('actor',sql.VarChar(50),user.Id)
        .input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(`
        SELECT i.Id, i.InstanceCode, i.Title, i.Status, i.ReplacementRevision, i.DueDate,
               i.SellerId, i.AssignedTo, i.ReviewerId,
               NULLIF(LTRIM(RTRIM(CONCAT(ua.FirstName,' ',ua.LastName))),'') as AssigneeName,
               NULLIF(LTRIM(RTRIM(CONCAT(ur.FirstName,' ',ur.LastName))),'') as ReviewerName,
               COALESCE(NULLIF(s.Name,''),i.SellerName) as SellerName
        FROM dbo.PemsTaskInstances i 
        JOIN dbo.PemsR5BuyBoxPolicies v ON v.VersionId=i.ReplacementVersionId
        LEFT JOIN Users ua ON ua.Id = i.AssignedTo
        LEFT JOIN Users ur ON ur.Id = i.ReviewerId
        LEFT JOIN Sellers s ON s.Id = i.SellerId
        WHERE ${where} ORDER BY i.DueDate,i.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`)).recordset;
      const tasks=[];
      for(const one of rows){
        try{
          const {row}=await authorized(tx,user.Id,one.Id,mode==='review'?'review':'view');
          tasks.push({id:row.Id, instanceCode: one.InstanceCode, title: row.Title, status: row.Status, revision: row.ReplacementRevision,
            reviewerId: row.ReviewerId, reviewerName: one.ReviewerName, assignedTo: row.AssignedTo, assigneeName: one.AssigneeName,
            sellerId: one.SellerId, sellerName: one.SellerName, dueAtUtc: row.DueDate,
            policyHash: row.ConfigHash});
        }catch(e){if(e.status!==403)throw e;}
      }
      return {tasks,pagination:{page,limit,hasMore:rows.length===p.limit}};
    });
  }
  async function workspace({actorId,taskId,page=1,limit=50,...raw}) {
    const p=pagination(page,limit);
    return transaction(null,async tx=>{
      const {row,sellers}=await authorized(tx,actorId,taskId,'view');
      const f=affected.scopedFilter(raw,sellers);
      const catalogSchema=await affected.assertSchema(tx);
      const summary=await affected.summary(tx,sql,taskId,catalogSchema);
      const {items,total}=await affected.read(tx,sql,taskId,f,{page:p,schema:catalogSchema});
      const names=await affected.sellerNames(tx,sql,taskId);
      const r=()=>tx.request().input('task',sql.VarChar(50),taskId);
      const submitted=(await r().query(`
        SELECT TOP(1) Id id,TaskRevision revision,SubmittedAtUtc submittedAtUtc,SnapshotHash hash
        FROM dbo.PemsR5BuyBoxSubmissions WHERE TaskInstanceId=@task
        ORDER BY TaskRevision DESC;`)).recordset[0]||null;
      const reviews=(await r().query(`
        SELECT Id id,SubmissionId submissionId,Decision decision,ReviewerId reviewerId,
          Feedback feedback,CreatedAtUtc createdAtUtc FROM dbo.PemsR5WorkReviews
        WHERE TaskInstanceId=@task ORDER BY CreatedAtUtc DESC;`)).recordset;
      const escalations=(await r().query(`
        SELECT Id id,ItemId itemId,SubmissionId submissionId,Reason reason,
          ReviewerId reviewerId,FallbackQueue fallbackQueue,CreatedAtUtc createdAtUtc
        FROM dbo.PemsR5Escalations WHERE TaskInstanceId=@task ORDER BY CreatedAtUtc DESC;`)).recordset;
      let businessOutcome='AWAITING_VERIFICATION';
      if(summary.pinnedTotal>0&&summary.historicalVerifiedRecovery===summary.pinnedTotal)businessOutcome='VERIFIED_RESOLVED';
      else if(summary.historicalVerifiedRecovery>0)businessOutcome='PARTIALLY_RESOLVED';
      else if(!summary.total&&(row.config.catalogMonitoring||summary.pinnedTotal>0)){
        businessOutcome=row.config.catalogMonitoring&&['ASSIGNED','ACCEPTED'].includes(row.Status)?'NOT_STARTED':'NO_REPORTED_ISSUES';
      }else if(summary.escalated>0)businessOutcome='ESCALATED';
      return {task:{id:row.Id,title:row.Title,status:row.Status,reviewStatus:row.ReviewStatus,
        assignedTo:row.AssignedTo,reviewerId:row.ReviewerId,dueAtUtc:row.DueDate,
        revision:row.ReplacementRevision,versionId:row.ReplacementVersionId,
        policyHash:row.ConfigHash,verificationDelayMinutes:row.config.verificationDelayMinutes,
        catalogMonitoring:row.config.catalogMonitoring===true,
        trustedProofRequired:true,verificationProviderEnabled:false /* No approved provider adapter is installed */},
        sellers:names,
        summary,items,filters:f,pagination:{page,limit,total},submitted,reviews,escalations,businessOutcome};
    });
  }
  async function action({actorId,taskId,requestId,expectedRevision,item}){
    const cmd=contracts.command({requestId,expectedRevision}),a=policy.action(item);
    // Require remark for cause of issue when recording an action
    if(!a.note||a.note.trim().length<5)
      throw invalid('A remark explaining the cause of the issue is required (minimum 5 characters).');
    return transaction('write',async tx=>{
      const {user,row}=await authorized(tx,actorId,taskId,'execute');
      const receipt=await db.receipt(tx,'R5_ACTION',taskId,user.Id,cmd,a);
      if(receipt.replay)return receipt.replay;
      if(row.ReplacementRevision!==expectedRevision||row.Status!=='IN_PROGRESS')
        throw conflict('Only current in-progress work can record a Buy Box action.');
      const catalogSchema=await affected.assertSchema(tx);
      const work=(await tx.request().input('task',sql.VarChar(50),taskId)
        .input('item',sql.VarChar(50),a.itemId).query(`
        SELECT i.Outcome,${affected.visibleWorkSql(catalogSchema)} visible
        FROM dbo.PemsR5BuyBoxItems i WITH(UPDLOCK,HOLDLOCK) ${affected.catalogJoin(catalogSchema)}
        WHERE i.TaskInstanceId=@task AND i.Id=@item;`)).recordset[0];
      if(!work)throw missing('Affected item not in your pinned portfolio.');
      if(!work.visible)throw conflict('This catalog item is no longer in the current affected ASINs. Refresh the worklist.');
      if(work.Outcome==='VERIFIED'||work.Outcome==='EXCLUDED')
        throw conflict('Verified or excluded items cannot be silently rewritten.');
      await grantWrite(tx,sql,taskId);
      const actionId=generateId();
      await tx.request().input('id',sql.VarChar(50),actionId).input('task',sql.VarChar(50),taskId)
        .input('item',sql.VarChar(50),a.itemId).input('cause',sql.VarChar(16),a.reason)
        .input('level',sql.VarChar(22),a.evidenceLevel).input('disposition',sql.VarChar(18),a.disposition)
        .input('note',sql.NVarChar(2000),a.note).input('case',sql.NVarChar(180),a.caseReference)
        .input('actor',sql.VarChar(50),user.Id)
        .input('revision',sql.Int,row.ReplacementRevision+1).query(`
        INSERT dbo.PemsR5BuyBoxActions(Id,TaskInstanceId,ItemId,SuspectedCause,EvidenceLevel,
          Disposition,Note,CaseReference,ActorId,TaskRevision)
        VALUES(@id,@task,@item,@cause,@level,@disposition,@note,@case,@actor,@revision);
        -- Also update the Remarks field on the item with the cause of issue
        UPDATE dbo.PemsR5BuyBoxItems SET Remarks = @note WHERE TaskInstanceId = @task AND Id = @item;`);
      const next=await revision(tx,row,user.Id,row.Status,row.Status,'ACTION_RECORDED',
        {itemId:a.itemId,actionId,reason:a.reason,level:a.evidenceLevel,disposition:a.disposition});
      await revokeWrite(tx,sql,taskId);
      return db.putReceipt(tx,'R5_ACTION',taskId,user.Id,cmd,receipt.payloadHash,
        {taskId,itemId:a.itemId,actionId,revision:next,status:row.Status});
    });
  }
  async function command({actorId,taskId,requestId,expectedRevision,action}){
    const cmd=contracts.command({requestId,expectedRevision});
    const transitions={ACCEPT:['ASSIGNED','ACCEPTED'],START:['ACCEPTED','IN_PROGRESS'],RESTART_REWORK:['REWORK','IN_PROGRESS']};
    if(!Object.hasOwn(transitions,action)&&action!=='SUBMIT')throw invalid('Unsupported R5 task command.');
    return transaction(action==='SUBMIT'?'admit':'write',async tx=>{
      const {user,row}=await authorized(tx,actorId,taskId,'execute');
      const receipt=await db.receipt(tx,'R5_COMMAND',taskId,user.Id,cmd,{action});
      if(receipt.replay)return receipt.replay;
      if(row.ReplacementRevision!==expectedRevision)throw conflict('Task changed. Reload current revision.');
      if(action!=='SUBMIT'&&row.Status!==transitions[action][0])
        throw conflict('Action is not valid for current task state.');
      if(action==='SUBMIT'&&row.Status!=='IN_PROGRESS')throw conflict('Start monitoring before submission.');
      await grantWrite(tx,sql,taskId);
      let next,submissionId=null,jobCount=0;
      if(action==='SUBMIT'){
        await requireSharedMinimum(tx,sql,row);
        const catalogSchema=await affected.assertSchema(tx);
        const handoffs=(await tx.request().input('task',sql.VarChar(50),taskId).query(`
          SELECT COUNT_BIG(*) n FROM dbo.PemsTaskHandoffs
          WHERE TaskInstanceId=@task AND State NOT IN('COMPLETED','CANCELLED');`)).recordset[0].n;
        if(Number(handoffs)>0)throw conflict('Resolve assigned handoffs before submitting monitoring work.');
        const pins=(await tx.request().input('task',sql.VarChar(50),taskId).query(`
          DECLARE @lastRework int=ISNULL((SELECT MAX(TaskRevision) FROM dbo.PemsR5WorkReviews
            WHERE TaskInstanceId=@task AND Decision='RETURN_REWORK'),0);
          SELECT i.Id,i.SellerId,i.Marketplace,i.CatalogId,i.AsinCode,i.MerchantIdsJson,
            i.BaselineObservationId,i.Outcome,${affected.visibleWorkSql(catalogSchema)} visible,
            CASE WHEN i.Outcome IN('OPEN','ESCALATED') AND ISNULL(a.TaskRevision,0)<=@lastRework THEN 1 ELSE 0 END needsAction,
            a.Id ActionId,a.SuspectedCause,a.EvidenceLevel,a.Disposition,a.Note,a.CaseReference
          FROM dbo.PemsR5BuyBoxItems i ${affected.catalogJoin(catalogSchema)}
          OUTER APPLY(SELECT TOP(1) * FROM dbo.PemsR5BuyBoxActions
            WHERE TaskInstanceId=i.TaskInstanceId AND ItemId=i.Id ORDER BY TaskRevision DESC,Id DESC) a
          WHERE i.TaskInstanceId=@task ORDER BY i.SellerId,i.AsinCode,i.Id;`)).recordset;
        if(!pins.length&&!row.config.catalogMonitoring)throw invalid('Monitoring must have a nonempty eligible pinned catalog.');
        const items=pins.filter(pin=>pin.visible);
        const missingActions=items.filter(item=>item.needsAction);
        if(missingActions.length)throw invalid(`${missingActions.length} affected ASIN(s) need a saved resolution action before submission. First pending: ${missingActions.slice(0,5).map(item=>item.AsinCode).join(', ')}. Use the Action required filter.`);
        const snapshot=items.map(i=>({itemId:i.Id,sellerId:i.SellerId,marketplace:i.Marketplace,
          catalogId:i.CatalogId,asin:i.AsinCode,merchantIds:JSON.parse(i.MerchantIdsJson),
          baselineObservationId:i.BaselineObservationId||null,actionId:i.ActionId||null,
          suspectedCause:i.SuspectedCause||'UNKNOWN',evidenceLevel:i.EvidenceLevel||'SUSPECTED',
          disposition:i.Disposition||'INVESTIGATING',caseReference:i.CaseReference||null,openingOutcome:i.Outcome}));
        const encoded=JSON.stringify(snapshot);
        if(Buffer.byteLength(encoded,'utf8')>524288)throw invalid('Monitoring snapshot is too large for one task.');
        const now=new Date(),epoch=await runtime.currentState({transaction:tx,force:true});
        next=await revision(tx,row,user.Id,row.Status,'SUBMITTED','SUBMITTED',
          {itemCount:items.length,policyHash:row.ConfigHash});
        submissionId=generateId();
        await tx.request().input('id',sql.VarChar(50),submissionId).input('task',sql.VarChar(50),taskId)
          .input('version',sql.VarChar(50),row.ReplacementVersionId).input('rev',sql.Int,next)
          .input('json',sql.NVarChar(sql.MAX),encoded).input('hash',sql.Char(64),policy.hash(snapshot))
          .input('actor',sql.VarChar(50),user.Id).query(`
          INSERT dbo.PemsR5BuyBoxSubmissions(Id,TaskInstanceId,VersionId,TaskRevision,SnapshotJson,SnapshotHash,SubmittedBy)
          VALUES(@id,@task,@version,@rev,@json,@hash,@actor);`);
        // Durable per-ASIN jobs admitted by a single statement in the exact
        // submission transaction. No per-item connection roundtrips or
        // separately scheduled migration/job command is necessary.
        const admitted=await tx.request().input('task',sql.VarChar(50),taskId)
          .input('submission',sql.VarChar(50),submissionId)
          .input('snapshot',sql.NVarChar(sql.MAX),encoded)
          .input('version',sql.VarChar(50),row.ReplacementVersionId)
          .input('rev',sql.Int,next).input('epoch',sql.Int,epoch.epoch)
          .input('hash',sql.Char(64),row.ConfigHash)
          .input('delay',sql.Int,row.config.verificationDelayMinutes)
          .input('deadline',sql.Int,row.config.deadlineMinutes)
          .input('attempts',sql.Int,row.config.maxAttempts)
          .input('now',sql.DateTime2(3),now).query(`
          DECLARE @due datetime2(3)=DATEADD(MINUTE,@delay,@now);
          INSERT dbo.PemsR5VerificationJobs(Id,TaskInstanceId,ItemId,SubmissionId,
            VersionId,TaskRevision,RuntimeEpoch,PolicyHash,State,DueAtUtc,
            DeadlineAtUtc,NextAttemptAtUtc,MaxAttempts)
          SELECT LEFT(REPLACE(CONVERT(varchar(36),NEWID()),'-',''),24),
            @task,i.Id,@submission,@version,@rev,@epoch,@hash,'PENDING',
            @due,DATEADD(MINUTE,@deadline,@now),@due,@attempts
          FROM dbo.PemsR5BuyBoxItems i
          JOIN OPENJSON(@snapshot) WITH(itemId varchar(50) '$.itemId') selected ON selected.itemId=i.Id
          WHERE i.TaskInstanceId=@task AND i.Outcome IN('OPEN','ESCALATED');
          SELECT @@ROWCOUNT AS insertedCount;`);
        jobCount=Number(admitted.recordset[0]?.insertedCount||0);
      }else{
        const scan=action==='START'&&row.config.catalogMonitoring?await loadCatalogAtStart(tx,row):{};
        next=await revision(tx,row,user.Id,row.Status,transitions[action][1],action,scan);
      }
      await revokeWrite(tx,sql,taskId);
      return db.putReceipt(tx,'R5_COMMAND',taskId,user.Id,cmd,receipt.payloadHash,
        {taskId,status:action==='SUBMIT'?'SUBMITTED':transitions[action][1],revision:next,submissionId,jobCount});
    });
  }
  async function review({actorId,taskId,requestId,expectedRevision,submissionId,decision,feedback=null}){
    const cmd=contracts.command({requestId,expectedRevision});
    if(!REVIEW_DECISIONS.includes(decision))throw invalid('Select a human work acceptance decision.');
    if(decision==='RETURN_REWORK'&&(typeof feedback!=='string'||feedback.trim().length<5))
      throw invalid('Explain the required rework.');
    if(feedback!==null&&(typeof feedback!=='string'||feedback.length>2000))
      throw invalid('Review feedback is invalid.');
    return transaction('write',async tx=>{
      const {row,user}=await authorized(tx,actorId,taskId,'review');
      const receipt=await db.receipt(tx,'R5_REVIEW',taskId,user.Id,cmd,{submissionId,decision,feedback});
      if(receipt.replay)return receipt.replay;
      if(row.ReplacementRevision!==expectedRevision||row.Status!=='SUBMITTED')
        throw conflict('The submitted task revision changed.');
      const submitted=(await tx.request().input('id',sql.VarChar(50),contracts.id(submissionId))
        .input('task',sql.VarChar(50),taskId).query(`
        SELECT TOP(1) Id,SnapshotJson,SnapshotHash FROM dbo.PemsR5BuyBoxSubmissions
        WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC;`)).recordset[0];
      if(!submitted || submitted.Id!==submissionId || policy.hash(JSON.parse(submitted.SnapshotJson))!==submitted.SnapshotHash)
        throw conflict('Review must reference the exact latest sealed submission.');
      await grantWrite(tx,sql,taskId);
      const nextStatus=decision==='APPROVE_WORK'?'APPROVED':'REWORK';
      const rev=await revision(tx,row,user.Id,row.Status,nextStatus,
        decision,{submissionId,humanAcceptance:true,businessOutcomeCertified:false});
      await tx.request().input('id',sql.VarChar(50),generateId())
        .input('task',sql.VarChar(50),taskId).input('submission',sql.VarChar(50),submissionId)
        .input('reviewer',sql.VarChar(50),user.Id).input('decision',sql.VarChar(15),decision)
        .input('feedback',sql.NVarChar(2000),feedback?.trim()||null)
        .input('revision',sql.Int,rev).query(`
        INSERT dbo.PemsR5WorkReviews(Id,TaskInstanceId,SubmissionId,ReviewerId,Decision,Feedback,TaskRevision)
        VALUES(@id,@task,@submission,@reviewer,@decision,@feedback,@revision);`);
      if(decision==='RETURN_REWORK')await tx.request().input('submission',sql.VarChar(50),submissionId).query(`
        UPDATE dbo.PemsR5VerificationJobs SET State='CANCELLED',LeaseToken=NULL,LeaseUntilUtc=NULL,
          LastDiagnostic='REWORK_SUPERSEDED',UpdatedAtUtc=SYSUTCDATETIME()
        WHERE SubmissionId=@submission AND State IN('PENDING','LEASED','RETRY');`);
      await revokeWrite(tx,sql,taskId);
      return db.putReceipt(tx,'R5_REVIEW',taskId,user.Id,cmd,receipt.payloadHash,
        {taskId,revision:rev,status:nextStatus,decision,
          businessOutcome:'UNCHANGED_REQUIRES_SYSTEM_PROOF'});
    });
  }
  async function itemHistory({actorId,taskId,itemId}){
    return transaction(null,async tx=>{
      await authorized(tx,actorId,taskId,'view');
      const found=(await tx.request().input('task',sql.VarChar(50),taskId)
        .input('item',sql.VarChar(50),contracts.id(itemId)).query(`
        SELECT Id FROM dbo.PemsR5BuyBoxItems WHERE TaskInstanceId=@task AND Id=@item;`)).recordset[0];
      if(!found)throw missing('Buy Box item not on this task.');
      const req=()=>tx.request().input('task',sql.VarChar(50),taskId).input('item',sql.VarChar(50),itemId);
      const actions=(await req().query(`
        SELECT Id id,SuspectedCause suspectedCause,EvidenceLevel evidenceLevel,
          Disposition disposition,Note note,CaseReference caseReference,ActorId actorId,CreatedAtUtc createdAtUtc
        FROM dbo.PemsR5BuyBoxActions WHERE TaskInstanceId=@task AND ItemId=@item
        ORDER BY CreatedAtUtc DESC,Id DESC;`)).recordset;
      const attempts=(await req().query(`
        SELECT a.Id id,a.AttemptNumber attemptNumber,a.Decision decision,a.Diagnostic diagnostic,
          a.ProofId proofId,a.CheckedAtUtc checkedAtUtc
        FROM dbo.PemsR5VerificationAttempts a JOIN dbo.PemsR5VerificationJobs j ON j.Id=a.JobId
        WHERE j.TaskInstanceId=@task AND j.ItemId=@item ORDER BY a.CheckedAtUtc DESC,a.Id DESC;`)).recordset;
      const opening=(await req().query(`
        SELECT o.Id id,o.Kind kind,o.WinnerMerchantId winnerMerchantId,
          o.ReceivedAtUtc receivedAtUtc,o.ObservedAtUtc observedAtUtc,
          o.Diagnostic diagnostic
        FROM dbo.PemsR5BuyBoxItems i LEFT JOIN dbo.PemsBbxObservations o ON o.Id=i.BaselineObservationId
        WHERE i.TaskInstanceId=@task AND i.Id=@item;`)).recordset[0];
      return {itemId,opening:opening?.id?opening:null,actions,attempts};
    });
  }
  async function exportWorkspace({actorId,taskId,format='csv',itemIds,filters:requestedFilters,...raw}){
    if(!['csv','xlsx','json'].includes(format))throw invalid('Choose CSV, XLSX or JSON.');
    if(requestedFilters!==undefined&&Object.keys(raw).length)throw invalid('Use one affected ASIN filter object.');
    const ids=affected.selection(itemIds);
    const exported=await transaction(null,async tx=>{
      const {row,sellers}=await authorized(tx,actorId,taskId,'view');
      const f=affected.scopedFilter(requestedFilters===undefined?raw:requestedFilters,sellers);
      const catalogSchema=await affected.assertSchema(tx);
      const {items}=await affected.read(tx,sql,taskId,f,{ids,schema:catalogSchema});
      const names=(await tx.request().input('worker',sql.VarChar(50),row.AssignedTo).input('reviewer',sql.VarChar(50),row.ReviewerId).query(
        "SELECT Id id,NULLIF(LTRIM(RTRIM(CONCAT(FirstName,' ',LastName))),'') name FROM dbo.Users WHERE Id IN(@worker,@reviewer);")).recordset;
      return items.map(i=>({...i,assigneeName:names.find(n=>n.id===row.AssignedTo)?.name||null,reviewerName:names.find(n=>n.id===row.ReviewerId)?.name||null}));
    });
    // File encoding happens outside the SQL transaction. Only scoped rows
    // from the authorized snapshot are exported.
    return affected.exportFile(exported,format,taskId);
  }
const OUTCOMES=['OPEN','VERIFIED','ESCALATED','EXCLUDED'];
const DISPOSITIONS=['INVESTIGATING','ACTION_TAKEN','WAITING_SELLER','WAITING_MANAGER'];
const CAUSES=['UNKNOWN','INVENTORY','PRICE','LISTING','ELIGIBILITY','FULFILLMENT','OTHER'];
const EVIDENCE_LEVELS=['SUSPECTED','OBSERVED_CONDITION','EXTERNALLY_CONFIRMED'];

async function bulkUpdateFromSheet({actorId,taskId,requestId,expectedRevision,fileBuffer,fileName}){
  const cmd=contracts.command({requestId,expectedRevision});
  const isXlsx=/\.xlsx?$/i.test(fileName||'');
  const XLSX=require('xlsx');
  let rows;
  if(isXlsx){
    const book=XLSX.read(fileBuffer,{type:'buffer'});
    const sheet=book.Sheets[book.SheetNames[0]];
    rows=XLSX.utils.sheet_to_json(sheet,{defval:null,raw:false});
  } else {
    const text=fileBuffer.toString('utf8');
    const lines=text.split(/\r?\n/).filter(l=>l.trim().length>0);
    if(lines.length<2)throw invalid('Sheet must contain a header row and at least one data row.');
    const header=lines[0].split(',').map(h=>h.trim().replace(/^"|"$/g,''));
    rows=lines.slice(1).map(line=>{
      const vals=line.split(',').map(v=>v.trim().replace(/^"|"$/g,''));
      const obj={};
      header.forEach((h,i)=>{obj[h]=vals[i]||null;});
      return obj;
    });
  }
  if(!rows.length)throw invalid('No data rows found in the sheet.');

  // Required columns
  const requiredCols=['ASIN','Seller'];
  const missingCols=requiredCols.filter(c=>!rows[0]||!(c in rows[0]));
  if(missingCols.length)throw invalid('Sheet must include columns: '+missingCols.join(', '));

  return transaction('write',async tx=>{
    const {user,row}=await authorized(tx,actorId,taskId,'execute');
    const receipt=await db.receipt(tx,'R5_BULK_UPDATE',taskId,user.Id,cmd);
    if(receipt.replay)return receipt.replay;
    if(row.ReplacementRevision!==expectedRevision||row.Status!=='IN_PROGRESS')
      throw conflict('Only current in-progress work can accept bulk updates.');

    // Load all items for this task into a map keyed by ASIN|SellerId
    const items=(await tx.request().input('task',sql.VarChar(50),taskId).query(`
      SELECT i.Id,i.AsinCode,i.SellerId,i.Outcome,i.Remarks,i.Disposition,i.SuspectedCause,
             i.CaseReference,i.EvidenceLevel,i.TaskInstanceId
      FROM dbo.PemsR5BuyBoxItems i WHERE i.TaskInstanceId=@task`)).recordset;
    const itemMap=new Map();
    for(const it of items)itemMap.set(`${it.AsinCode}|${it.SellerId}`,it);

    const updated=[];const errors=[];const escalated=[];
    const now=new Date();const nextRev=row.ReplacementRevision+1;

    for(let ri=0;ri<rows.length;ri++){
      const r=rows[ri];
      const asin=(r.ASIN||'').trim();
      const seller=(r.Seller||'').trim();
      if(!asin||!seller){errors.push({row:ri+2,asin,seller,error:'ASIN and Seller are required'});continue;}
      const key=`${asin}|${seller}`;
      const it=itemMap.get(key);
      if(!it){errors.push({row:ri+2,asin,seller,error:'Item not found in this task'});continue;}

      const remarks=(r.Remarks||'').trim()||null;
      const disposition=(r.Action||r.Disposition||'').trim()||'INVESTIGATING';
      const cause=(r['Suspected cause']||r.SuspectedCause||'UNKNOWN').trim()||'UNKNOWN';
      const outcome=(r['Business outcome']||r.Outcome||'').trim()||'OPEN';
      const caseRef=(r['Support case']||r.CaseReference||'').trim()||null;
      const evidence=(r['Evidence confidence']||r.EvidenceLevel||'SUSPECTED').trim()||'SUSPECTED';

      if(!DISPOSITIONS.includes(disposition))errors.push({row:ri+2,asin,seller,error:`Invalid disposition '${disposition}'`});
      if(!CAUSES.includes(cause))errors.push({row:ri+2,asin,seller,error:`Invalid cause '${cause}'`});
      if(!OUTCOMES.includes(outcome))errors.push({row:ri+2,asin,seller,error:`Invalid outcome '${outcome}'`});
      if(!EVIDENCE_LEVELS.includes(evidence))errors.push({row:ri+2,asin,seller,error:`Invalid evidence '${evidence}'`});
      if(remarks&&remarks.length<5)errors.push({row:ri+2,asin,seller,error:'Remarks must be at least 5 characters'});
      if(errors.some(e=>e.row===ri+2))continue;

      // Update the item
      await tx.request()
        .input('id',sql.VarChar(50),it.Id)
        .input('remarks',sql.NVarChar(2000),remarks)
        .input('disposition',sql.NVarChar(50),disposition)
        .input('cause',sql.NVarChar(50),cause)
        .input('outcome',sql.NVarChar(50),outcome)
        .input('caseRef',sql.NVarChar(180),caseRef)
        .input('evidence',sql.NVarChar(50),evidence)
        .input('actor',sql.VarChar(50),user.Id)
        .input('revision',sql.Int,nextRev)
        .query(`
        UPDATE dbo.PemsR5BuyBoxItems SET
          Remarks=ISNULL(@remarks,Remarks),
          Disposition=@disposition,
          SuspectedCause=@cause,
          Outcome=@outcome,
          CaseReference=ISNULL(@caseRef,CaseReference),
          EvidenceLevel=@evidence,
          UpdatedAt=dbo.GetEnvDate()
        WHERE Id=@id`);

      // Create audit action
      const actionId=generate();
      await tx.request()
        .input('id',sql.VarChar(50),actionId)
        .input('task',sql.VarChar(50),taskId)
        .input('item',sql.VarChar(50),it.Id)
        .input('cause',sql.VarChar(50),cause)
        .input('level',sql.NVarChar(22),evidence)
        .input('disposition',sql.NVarChar(50),disposition)
        .input('note',sql.NVarChar(2000),remarks||'Bulk sheet update')
        .input('case',sql.NVarChar(180),caseRef)
        .input('actor',sql.VarChar(50),user.Id)
        .input('revision',sql.Int,nextRev)
        .query(`
        INSERT dbo.PemsR5BuyBoxActions(Id,TaskInstanceId,ItemId,SuspectedCause,EvidenceLevel,
          Disposition,Note,CaseReference,ActorId,TaskRevision)
        VALUES(@id,@task,@item,@cause,@level,@disposition,@note,@case,@actor,@revision)`);

      updated.push({asin,seller,itemId:it.Id,outcome,disposition,cause});

      // Escalate unresolved items (still OPEN or ESCALATED without verified/excluded outcome)
      if(outcome==='OPEN'||outcome==='ESCALATED'){
        const escId=generate();
        await tx.request()
          .input('id',sql.VarChar(50),escId)
          .input('task',sql.VarChar(50),taskId)
          .input('item',sql.VarChar(50),it.Id)
          .input('submission',sql.VarChar(50),null)
          .input('reason',sql.NVarChar(200),`Unresolved after bulk update: ${disposition} / ${cause}`)
          .input('reviewer',sql.VarChar(50),null)
          .input('queue',sql.NVarChar(100),row.config.fallbackQueue||'OPERATIONS_ESCALATION')
          .input('details',sql.NVarChar(sql.MAX),JSON.stringify({source:'BULK_SHEET_UPDATE',asin,seller,outcome,disposition,cause,remarks}))
          .query(`
          INSERT dbo.PemsR5Escalations(Id,TaskInstanceId,ItemId,SubmissionId,Reason,ReviewerId,FallbackQueue,DetailsJson,CreatedAtUtc)
          VALUES(@id,@task,@item,NULL,@reason,NULL,@queue,@details,dbo.GetEnvDate())`);
        escalated.push({asin,seller,itemId:it.Id});
      }
    }

    const next=await revision(tx,row,user.Id,row.Status,row.Status,'BULK_UPDATE',
      {updatedCount:updated.length,escalatedCount:escalated.length,errorCount:errors.length});

    await revokeWrite(tx,sql,taskId);
    return {
      taskId,status:row.Status,revision:next,
      updatedCount:updated.length,escalatedCount:escalated.length,errorCount:errors.length,
      updated,escalated,errors
    };
  });
}

return {status,publish,publishedPolicy,assign,list,workspace,action,command,review,itemHistory,exportWorkspace,bulkUpdateFromSheet};
}

let live;
function service(){
  if(!live){
    const db=require('../../database/db');
    live=makeBuyBoxR5({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,
      security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});
  }
  return live;
}
const METHODS=['status','publish','publishedPolicy','assign','list','workspace','action','command','review','itemHistory','exportWorkspace','bulkUpdateFromSheet'];
module.exports={enabled,makeBuyBoxR5,...Object.fromEntries(METHODS.map(method=>[method,args=>service()[method](args)]))};
