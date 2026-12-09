'use strict';
const {openIncidentCatalog}=require('./r6AssignmentSources');
const monitoring=require('./r6RoutineMonitoring');
const routingPolicy=require('./r25RoutingPolicy');
const r25Scope=require('./r25Scope');
const {requireSharedMinimum}=require('./evidenceStorage');
const {assertAssignmentRouting,assertCurrentOwner}=require('./assignmentRouting');
const {exactCandidates}=require('./ruleTaskScope');
const {assertAdmissionContext}=require('./r18AdmissionContext');

// R6.2 DLY-004: canonical manual admission, employee investigation and review.
// Existing OosIncidents remain the business objects. No code here sets them
// recovered, creates seller messages, dispatches recurrence or trusts an ETA.
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const source=require('./r6OosPolicy');
const actions=require('./r6OosActions');
const {makeAccess,assertCapability,assertTask,grant}=require('./currentAccess');
const {makePersistence,error,invalid,conflict,missing,forbidden,pagination}=require('./corePersistence');
const {makeControl}=require('../taskRuntimeControl');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const outbox=require('../pems/replacementOutbox');
const {TABLES,IMMUTABLE}=require('../../migrations/126_tasks_r6_oos_replenishment');
const newId=()=>randomUUID().replace(/-/g,'').slice(0,24);
const enabled=()=>process.env.TASKS_R6_OOS_ENABLED==='true';
const verificationEnabled=()=>enabled()&&process.env.TASKS_R6_VERIFICATION_ENABLED==='true';
// An enabled worker is NOT evidence of a certified live inventory adapter.
const liveVerifiedAdapterInstalled=()=>false;
const validSellers=input=>{
  if(!Array.isArray(input)||!input.length||input.length>20||
    input.some(v=>typeof v!=='string')||new Set(input).size!==input.length)
    throw invalid('Choose 1 to 20 unique explicitly assigned sellers.');
  return input.map(contracts.id).sort();
};
function makeOosR6({sql,getPool,resolveAccessProfile,security,explicitSeller,generateId=newId,control}={}){
  const db=makePersistence({sql,getPool,generateId});
  const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
  const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
  const dependencies={security,explicitSeller};
  const assertEnabled=()=>{
    if(!enabled())throw error('TASKS_R6_DISABLED','Canonical DLY-004 OOS execution is disabled.',409);
  };
  async function schema(tx){
    await db.schemaReady(tx);
    const guards=[
      ...TABLES.map(t=>({table:t,trigger:'TR_TasksControl_'+t})),
      ...IMMUTABLE.map(t=>({table:t,trigger:'TR_R6Immutable_'+t})),
      {table:'PemsR6OosItems',trigger:'TR_R6ItemIdentity'},
      {table:'PemsR6OosActions',trigger:'TR_R6ActionWrite'},
      {table:'PemsR6OosSubmissions',trigger:'TR_R6SubmissionWrite'},
      {table:'PemsR6OosReviews',trigger:'TR_R6ReviewWrite'},
      {table:'PemsTaskTemplateVersions',trigger:'TR_TaskCanonicalVersion'},
      {table:'PemsTaskInstances',trigger:'TR_TaskCanonicalInstance_NoAdmission'}
    ];
    try{
      const result=(await tx.request()
        .input('migration',sql.NVarChar(200),'126_tasks_r6_oos_replenishment.js')
        .input('tables',sql.NVarChar(sql.MAX),JSON.stringify(TABLES))
        .input('guards',sql.NVarChar(sql.MAX),JSON.stringify(guards)).query(
        "IF OBJECT_ID('dbo.SchemaMigrations','U') IS NULL SELECT 0 ready; "+
        "ELSE SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration) "+
        "OR EXISTS(SELECT 1 FROM OPENJSON(@tables) j WHERE OBJECT_ID('dbo.'+j.value,'U') IS NULL) "+
        "OR EXISTS(SELECT 1 FROM OPENJSON(@guards) WITH([table] sysname,[trigger] sysname) g "+
        "LEFT JOIN sys.triggers tr ON tr.name=g.[trigger] "+
        "AND tr.parent_id=OBJECT_ID('dbo.'+g.[table],'U') "+
        "WHERE tr.object_id IS NULL OR tr.is_disabled=1) "+
        "THEN 0 ELSE 1 END ready"
      )).recordset?.[0]?.ready;
      if(result!==1)throw new Error('Missing R6 schema or guards.');
    }catch(cause){
      throw Object.assign(error('TASKS_R6_SCHEMA_UNAVAILABLE','R6 OOS execution schema is unavailable.',503),{cause});
    }
  }
  async function verificationSchema(tx){
    if(!verificationEnabled())return;
    try{
      const ready=(await tx.request().query(
        "SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations "+
        "WHERE Name='127_tasks_r6_oos_verification.js') "+
        "AND OBJECT_ID('dbo.PemsR6VerificationJobs','U') IS NOT NULL "+
        "AND OBJECT_ID('dbo.PemsR6VerificationEscalations','U') IS NOT NULL "+
        "AND OBJECT_ID('dbo.TR_R6TrustedStockProofGuard','TR') IS NOT NULL "+
        "AND OBJECT_ID('dbo.TR_R6OutcomeProofGuard','TR') IS NOT NULL "+
        "THEN 1 ELSE 0 END ready"
      )).recordset[0]?.ready;
      if(ready!==1)throw new Error('R6 verification schema not installed.');
    }catch(cause){
      throw Object.assign(error('TASKS_R6_VERIFICATION_SCHEMA_UNAVAILABLE',
        'R6 verification schema and integrity guards are unavailable.',503),{cause});
    }
  }
  async function transaction(mode,fn, existingTx=null){
    assertEnabled();
    const run=async tx=>{
      await schema(tx);
      if(mode)await runtime.assertAllowed(mode,{transaction:tx,force:true});
      return fn(tx);
    };
    return existingTx?run(existingTx):db.transaction(run);
  }
  async function current(tx,actorId){
    const user=await access.actor(tx,actorId);
    assertCapability(user,'tasks_view');
    return user;
  }
  async function version(tx,versionId,lock=false){
    const v=(await tx.request().input('id',sql.VarChar(50),contracts.id(versionId)).query(
      "SELECT v.*,t.IsActive,t.AutoAssign,t.RetiredAt "+
      "FROM dbo.PemsTaskTemplateVersions v "+(lock?'WITH(UPDLOCK,HOLDLOCK) ':'')+
      "JOIN dbo.PemsTaskTemplates t ON t.Id=v.TemplateId "+
      "JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=t.Id "+
      "WHERE v.Id=@id AND p.ProfileKey='OOS_REPLENISHMENT'"
    )).recordset[0];
    if(!v)throw missing('Canonical DLY-004 version was not found.');
    const definition=contracts.definition(JSON.parse(v.DefinitionJson)).value;
    if(contracts.hash(definition)!==v.DefinitionHash)throw conflict('Published version content hash mismatch.');
    return {v,definition};
  }
  async function pinned(tx,taskId){
    const row=(await tx.request().input('task',sql.VarChar(50),contracts.id(taskId)).query(
      "SELECT i.Id,i.TemplateId,i.Title,i.Status,i.ReviewStatus,i.AssignedTo,i.ReviewerId,"+
      "i.ReplacementRevision,i.ReplacementVersionId,i.DueDate,i.Priority,"+
      "JSON_VALUE(i.ViewDefinitionSnapshot,'$.oosMonitoringMode') monitoringMode,"+
      "JSON_VALUE(i.ViewDefinitionSnapshot,'$.ruleScope') ruleScope,"+
      "p.ConfigJson,p.ConfigHash FROM dbo.PemsTaskInstances i WITH(UPDLOCK,HOLDLOCK) "+
      "JOIN dbo.PemsR6OosPolicies p ON p.VersionId=i.ReplacementVersionId WHERE i.Id=@task"
    )).recordset[0];
    if(!row)throw missing('No canonical DLY-004 task with this ID.');
    const config=source.policy(JSON.parse(row.ConfigJson));
    if(source.hash(config)!==row.ConfigHash)
      throw error('TASKS_R6_INTEGRITY','R6 task policy does not match its immutable hash.',503);
    return {...row,config};
  }
  async function authorized(tx,actorId,taskId,mode='view'){
    const user=await current(tx,actorId),row=await pinned(tx,taskId);
    const sellers=await access.taskPortfolio(tx,row.Id);
   if(user.Id===row.ReviewerId&&user.Id!==row.AssignedTo&&(mode==='review'||!(security.globalUser(user)&&require('./currentAccess').grant(user,'tasks_manage'))))await r25Scope.assertSupervisor(tx,sql,row.AssignedTo,user.Id);
    if(mode==='review'&&(user.Id!==row.ReviewerId||user.Id===row.AssignedTo))throw forbidden();
    assertTask(user,row,sellers,mode,dependencies);
    if(mode==='execute')access.assertPortfolio(user,sellers,{active:true});
    if(row.ruleScope==='true'&&(mode!=='view'||!(security.globalUser(user)&&grant(user,'tasks_manage'))))await assertCurrentOwner(tx,sql,row.AssignedTo,sellers);
    return {user,row,sellers};
  }
  async function advance(tx,row,actorId,to,action,details={}){
    const next=row.ReplacementRevision+1;
    const result=await tx.request().input('id',sql.VarChar(50),row.Id)
      .input('rev',sql.Int,row.ReplacementRevision)
      .input('state',sql.VarChar(30),to).query(
      "UPDATE dbo.PemsTaskInstances SET Status=@state,ReplacementRevision=ReplacementRevision+1,"+
      "UpdatedAt=dbo.GetEnvDate(),"+
      "AssignedAt=CASE WHEN Status='DRAFT' AND @state='ASSIGNED' THEN dbo.GetEnvDate() ELSE AssignedAt END,"+
      "AcceptedAt=CASE WHEN Status='ASSIGNED' AND @state='ACCEPTED' THEN dbo.GetEnvDate() ELSE AcceptedAt END,"+
      "StartedAt=CASE WHEN Status IN('ACCEPTED','REWORK') AND @state='IN_PROGRESS' THEN dbo.GetEnvDate() ELSE StartedAt END,"+
      "SubmittedAt=CASE WHEN @state='SUBMITTED' THEN dbo.GetEnvDate() ELSE SubmittedAt END,"+
      "ReviewedAt=CASE WHEN @state IN('APPROVED','REWORK') THEN dbo.GetEnvDate() ELSE ReviewedAt END,"+
      "ReviewStatus=CASE WHEN @state='SUBMITTED' THEN 'PENDING_REVIEW' "+
        "WHEN @state='APPROVED' THEN 'APPROVED' "+
        "WHEN @state='REWORK' THEN 'NEEDS_REWORK' ELSE ReviewStatus END "+
      "WHERE Id=@id AND ReplacementRevision=@rev; SELECT @@ROWCOUNT n"
    );
    if(result.recordset[0]?.n!==1)throw conflict('OOS task revision changed. Reload before retrying.');
    await db.audit(tx,{kind:'TASK',resourceId:row.Id,taskId:row.Id,actorId,
      action:'R6_'+action,details:{previousStatus:row.Status,nextStatus:to,revision:next,...details}});
    await outbox.append(tx,sql,row,next,'TASK_UPDATED');
    return next;
  }
  async function status({actorId}){
    return db.transaction(async tx=>{
      await current(tx,actorId);
      if(!enabled())return {enabled:false,profileKey:'OOS_REPLENISHMENT'};
      await schema(tx);
      const mode=await runtime.currentState({transaction:tx,force:true});
      return {enabled:true,profileKey:'OOS_REPLENISHMENT',
        admissionReady:mode.mode==='OPEN',runtimeMode:mode.mode,
        automaticRecoveryAvailable:liveVerifiedAdapterInstalled(),
        verificationWorkerEnabled:verificationEnabled(),
        recurrenceDispatcherAvailable:false};
    });
  }
  async function publish({actorId,versionId,requestId,expectedRevision,verification}){
    const cmd=contracts.command({requestId,expectedRevision}),config=source.policy(verification);
    return transaction('admit',async tx=>{
      const manager=await access.administrator(tx,actorId);
      const {v,definition:d}=await version(tx,versionId,true);
      const receipt=await db.receipt(tx,'R6_PUBLISH',v.Id,manager.Id,cmd,{config});
      if(receipt.replay){
        if(v.Status!=='PUBLISHED')throw conflict('Published OOS version changed.');
        return receipt.replay;
      }
      if(v.Status!=='DRAFT'||v.Revision!==expectedRevision||v.IsActive||v.AutoAssign||v.RetiredAt)
        throw conflict('Only an inactive current reviewed OOS draft can publish.');
      const ready=contracts.readiness(d);
      if(!ready.policyComplete)throw invalid('Complete OOS template policy: '+ready.missingPolicy.join(', '));
      if(d.profileKey!=='OOS_REPLENISHMENT'||d.policy.review?.mode!=='HUMAN'||
        d.policy.completion?.mode!=='MONITORING_DISPOSITION'||
        !routingPolicy.valid(d.policy)||d.policy.schedule?.frequency!=='MANUAL'||
        d.policy.sources?.mode===null||(!routingPolicy.dynamic(d.policy)&&!d.policy.review?.reviewerId))
        throw invalid('OOS needs explicit human review, manual assignment and monitoring disposition.');
      const configured=[...(d.policy.sources?.allowedSourceKeys||[])].sort();
      if(JSON.stringify(configured)!==JSON.stringify([...config.sourcePriority].sort())||
        d.policy.escalation?.afterMinutes!==config.escalationAfterMinutes)
        throw invalid('Approved source keys and escalation delay must match the sealed R6 verification policy.');
      if(routingPolicy.dynamic(d.policy)){await r25Scope.schema(tx,sql);}else{
      const reviewer=await current(tx,d.policy.review.reviewerId);
      assertCapability(reviewer,'tasks_approve');
      if(d.policy.assignment.assigneeIds.includes(reviewer.Id))
        throw invalid('OOS reviewer must be independent of every executor.');
      for(const id of d.policy.assignment.assigneeIds){
        const worker=await current(tx,id);
        assertCapability(worker,'tasks_execute');
      }
      }
      await tx.request().input('version',sql.VarChar(50),v.Id)
        .input('json',sql.NVarChar(sql.MAX),JSON.stringify(config))
        .input('hash',sql.Char(64),source.hash(config))
        .input('actor',sql.VarChar(50),manager.Id).query(
        "INSERT dbo.PemsR6OosPolicies(VersionId,ConfigJson,ConfigHash,CreatedBy) "+
        "VALUES(@version,@json,@hash,@actor)"
      );
      await tx.request().input('id',sql.VarChar(50),v.Id)
        .input('rev',sql.Int,v.Revision).input('actor',sql.VarChar(50),manager.Id).query(
        "UPDATE dbo.PemsTaskTemplateVersions SET Status='PUBLISHED',Revision=Revision+1,"+
        "PublishedBy=@actor,PublishedAtUtc=SYSUTCDATETIME() "+
        "WHERE Id=@id AND Revision=@rev AND Status='DRAFT'"
      );
      await db.audit(tx,{kind:'VERSION',resourceId:v.Id,actorId:manager.Id,
        action:'R6_OOS_PUBLISHED',details:{policyHash:source.hash(config),recoveryVerified:false}});
      return db.putReceipt(tx,'R6_PUBLISH',v.Id,manager.Id,cmd,receipt.payloadHash,{
        versionId:v.Id,templateId:v.TemplateId,revision:v.Revision+1,
        status:'PUBLISHED',policyHash:source.hash(config),automatedRecovery:false
      });
    });
  }
  async function publishedPolicy({actorId,versionId}){
    return transaction(null,async tx=>{
      await access.administrator(tx,actorId);
      const {v}=await version(tx,versionId);
      const record=(await tx.request().input('id',sql.VarChar(50),v.Id).query(
        'SELECT ConfigJson,ConfigHash FROM dbo.PemsR6OosPolicies WHERE VersionId=@id'
      )).recordset[0];
      if(!record)throw missing('No reviewed OOS source policy on this version.');
      const config=source.policy(JSON.parse(record.ConfigJson));
      if(source.hash(config)!==record.ConfigHash)throw conflict('Immutable OOS policy hash mismatch.');
      return {versionId:v.Id,templateId:v.TemplateId,status:v.Status,config,hash:record.ConfigHash};
    });
  }
  async function pinCatalog(tx,taskId,catalog){
    if(!catalog.length)return;
      const inserted=(await tx.request()
        .input('task',sql.VarChar(50),taskId)
        .input('catalog',sql.NVarChar(sql.MAX),JSON.stringify(catalog)).query(
        "DECLARE @pins TABLE(Id varchar(50),SellerId varchar(50),CatalogId varchar(50),AsinCode nvarchar(100)); "+
        "INSERT dbo.PemsTaskCatalogItems(Id,TaskInstanceId,SellerId,Marketplace,CatalogId,AsinCode,Brand,SignalCode) "+
        "OUTPUT inserted.Id,inserted.SellerId,inserted.CatalogId,inserted.AsinCode "+
        "INTO @pins(Id,SellerId,CatalogId,AsinCode) "+
        "SELECT LEFT(REPLACE(CONVERT(varchar(36),NEWID()),'-',''),24),@task,"+
        "c.SellerId,c.Marketplace,c.CatalogId,c.AsinCode,c.Brand,'OOS' "+
        "FROM OPENJSON(@catalog) WITH(CatalogId varchar(50) '$.catalogId',"+
        "SellerId varchar(50) '$.sellerId',Marketplace varchar(50) '$.marketplace',"+
        "AsinCode nvarchar(100) '$.asin',Brand nvarchar(255) '$.brand') c; "+
        "INSERT dbo.PemsR6OosItems(Id,TaskInstanceId,SellerId,Marketplace,CatalogId,AsinCode,LegacyIncidentId) "+
        "SELECT p.Id,@task,p.SellerId,c.Marketplace,p.CatalogId,p.AsinCode,c.IncidentId "+
        "FROM @pins p JOIN OPENJSON(@catalog) WITH("+
        "SellerId varchar(50) '$.sellerId',CatalogId varchar(50) '$.catalogId',"+
        "Marketplace varchar(50) '$.marketplace',AsinCode nvarchar(100) '$.asin',"+
        "IncidentId varchar(50) '$.incidentId') c "+
        "ON c.SellerId=p.SellerId AND c.CatalogId=p.CatalogId AND c.AsinCode=p.AsinCode; "+
        "SELECT @@ROWCOUNT n"
      )).recordset[0];
      if(Number(inserted?.n)!==catalog.length)
        throw conflict('Exact open OOS incident binding changed during assignment.');
  }
  async function captureRoutine(tx,row,sellers){
    const ids=sellers.map(s=>s.Id).sort();
    const existing=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
      "SELECT CatalogId catalogId FROM dbo.PemsR6OosItems WHERE TaskInstanceId=@task"
    )).recordset;
    // Initial start binds eligible incidents. Rework may add newly opened
    // cases, but never rebinds a previously pinned catalog identity.
    const pinned=new Set(existing.map(x=>x.catalogId));
    const catalog=(await openIncidentCatalog(tx,sql,ids,row.config.marketplace,201)).filter(x=>!pinned.has(x.catalogId));
    monitoring.validatePins(catalog,existing.length);
    await pinCatalog(tx,row.Id,catalog);
    return monitoring.capture(tx,sql,row.Id,ids,row.config);
  }
  async function assign({actorId,requestId,expectedRevision,versionId,assigneeId,reviewerId,sellerIds,dueAtUtc,onlyAffected=false}, scheduled=null){
    assertAdmissionContext(scheduled,requestId,sellerIds);
    if(onlyAffected!==false&&(onlyAffected!==true||!scheduled||(scheduled.kind!==undefined&&scheduled.kind!=='PORTFOLIO')))
      throw invalid('Affected-only admission requires an approved internal schedule.');
    const rulePins=scheduled?.kind==='RULE'?scheduled.catalog:null;
    const affected=onlyAffected||Boolean(rulePins);
    const cmd=contracts.command({requestId,expectedRevision});
    if(expectedRevision!==0)throw conflict('New OOS assignments begin at revision zero.');
    versionId=contracts.id(versionId);assigneeId=contracts.id(assigneeId);
    reviewerId=contracts.id(reviewerId);sellerIds=validSellers(sellerIds);
    const utc=contracts.utc(dueAtUtc);
    if(new Date(utc)<=new Date())throw invalid('OOS task due time must be in the future.');
    if(assigneeId===reviewerId)throw invalid('Employee and independent reviewer must differ.');
    return transaction('admit',async tx=>{
      const manager=await access.administrator(tx,actorId);
      const {v,definition:d}=await version(tx,versionId,true);
      if(v.Status!=='PUBLISHED'||v.IsActive||v.AutoAssign||v.RetiredAt)
        throw conflict('Only published inactive R6 OOS policies can assign work.');
      if(!routingPolicy.matches(d.policy,assigneeId,reviewerId))
        throw conflict('Executor/reviewer differs from published OOS policy.');
      const pinnedPolicy=(await tx.request().input('id',sql.VarChar(50),v.Id).query(
        "SELECT ConfigJson,ConfigHash FROM dbo.PemsR6OosPolicies WHERE VersionId=@id"
      )).recordset[0];
      if(!pinnedPolicy)throw conflict('R6 OOS source policy was not published.');
      const config=source.policy(JSON.parse(pinnedPolicy.ConfigJson));
      if(source.hash(config)!==pinnedPolicy.ConfigHash)throw conflict('OOS source policy hash changed.');
      if(rulePins&&config.marketplace!=='amazon.in')throw forbidden();
      const receipt=await db.receipt(tx,'R6_ASSIGN',v.TemplateId,manager.Id,cmd,
        {versionId,assigneeId,reviewerId,sellerIds,dueAtUtc:utc,...(onlyAffected?{onlyAffected:true}:{}),...(rulePins&&{rulePins})});
      const assignee=await current(tx,assigneeId),reviewer=await current(tx,reviewerId);
      assertCapability(assignee,'tasks_execute');assertCapability(reviewer,'tasks_approve');
      const sellers=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(sellerIds)).query(
        "SELECT s.Id,s.Name,s.Marketplace,s.IsActive FROM dbo.Sellers s "+
        "JOIN OPENJSON(@ids) j ON j.value=s.Id ORDER BY s.Id"
      )).recordset;
      if(sellers.length!==sellerIds.length||
        sellers.some(s=>!s.IsActive||security.market(s.Marketplace)!==config.marketplace))
        throw forbidden();
      for(const who of [manager,assignee,reviewer])access.assertPortfolio(who,sellers,{active:true});
      await assertAssignmentRouting(tx,sql,assigneeId,reviewerId,sellerIds);
      if(receipt.replay)return receipt.replay;
      // Routine monitoring is assigned before examining inventory. Only the
      // approved affected-only scheduler requires a nonempty incident scope.
      const catalog=affected?await openIncidentCatalog(tx,sql,sellerIds,config.marketplace,201,rulePins):[];
      if(rulePins)exactCandidates(rulePins,catalog);
      if(affected&&(!catalog.length||sellerIds.some(id=>!catalog.some(item=>item.sellerId===id))))
        throw invalid('No eligible unassigned open OOS incidents in every selected recovery seller.');
      monitoring.validatePins(catalog);
      const taskId=generateId(),now=scheduled?new Date(scheduled.atUtc):new Date();
      const view=JSON.stringify({r4Renderer:'OOS_REPLENISHMENT_V1',schemaVersion:1,
        versionId:v.Id,profileKey:'OOS_REPLENISHMENT',sourcePolicyHash:pinnedPolicy.ConfigHash,
        oosMonitoringMode:affected?'AFFECTED_ONLY':'ROUTINE',...(rulePins&&{ruleScope:true}),...(scheduled?.employeeGrouped&&{employeeGrouped:true})});
      await tx.request().input('tid',sql.VarChar(50),v.TemplateId)
        .input('version',sql.VarChar(50),v.Id).input('actor',sql.VarChar(50),manager.Id).query(
        "INSERT dbo.PemsR4AdmissionGrants(TransactionId,TemplateId,VersionId,GrantedBy) "+
        "VALUES(CURRENT_TRANSACTION_ID(),@tid,@version,@actor)"
      );
      await tx.request().input('id',sql.VarChar(50),taskId).input('code',sql.VarChar(30),'TASK-'+taskId)
        .input('template',sql.VarChar(50),v.TemplateId)
        .input('seller',sql.VarChar(50),sellers.length===1?sellers[0].Id:null)
        .input('sellerName',sql.NVarChar(200),sellers.length===1?sellers[0].Name:sellers.length+' sellers')
        .input('worker',sql.VarChar(50),assigneeId).input('reviewer',sql.VarChar(50),reviewerId)
        .input('due',sql.DateTime2(3),new Date(utc)).input('now',sql.DateTime2(3),now)
        .input('version',sql.VarChar(50),v.Id).input('view',sql.NVarChar(sql.MAX),view).query(
        "INSERT dbo.PemsTaskInstances(Id,InstanceCode,TemplateId,SellerId,SellerName,AssignedTo,ReviewerId,"+
        "Status,ReviewStatus,Frequency,Title,Description,Priority,DueDate,ViewDefinitionSnapshot,"+
        "ReplacementVersionId,ReplacementOccurrenceUtc,ReplacementOriginalAssigneeId) "+
        "VALUES(@id,@code,@template,@seller,@sellerName,@worker,@reviewer,'DRAFT','NOT_REVIEWED','ONE_TIME',"+
        "N'OOS Monitoring & Replenishment',N'Inventory monitoring and incident investigation; no automatic recovery claim',"+
        "'P1',@due,@view,@version,@now,@worker)"
      );
      await grantWrite(tx,sql,taskId);
      for(let idx=0;idx<sellers.length;idx++){
        const seller=sellers[idx];
        await tx.request().input('id',sql.VarChar(50),generateId())
          .input('task',sql.VarChar(50),taskId)
          .input('seller',sql.VarChar(50),seller.Id)
          .input('name',sql.NVarChar(200),seller.Name)
          .input('order',sql.Int,idx)
          .input('market',sql.VarChar(50),config.marketplace).query(
          "INSERT dbo.PemsTaskBrands(Id,TaskInstanceId,SellerId,SellerName,SortOrder,MarketplaceSnapshot) "+
          "VALUES(@id,@task,@seller,@name,@order,@market)"
        );
      }
      await pinCatalog(tx,taskId,catalog);
      const row={Id:taskId,Status:'DRAFT',ReplacementRevision:0,AssignedTo:assigneeId,ReviewerId:reviewerId};
      const revision=await advance(tx,row,manager.Id,'ASSIGNED','ASSIGNED',
        {versionId:v.Id,items:catalog.length,sellers:sellerIds,policyHash:pinnedPolicy.ConfigHash});
      await tx.request().input('id',sql.VarChar(50),generateId())
        .input('tid',sql.VarChar(50),v.TemplateId)
        .input('profile',sql.VarChar(50),'OOS_REPLENISHMENT')
        .input('key',sql.NVarChar(200),scheduled?scheduled.occurrenceKey:'manual:'+requestId)
        .input('group',sql.NVarChar(200),assigneeId)
        .input('when',sql.DateTime2(3),now)
        .input('version',sql.VarChar(50),v.Id)
        .input('task',sql.VarChar(50),taskId).input('actor',sql.VarChar(50),manager.Id).query(
        "INSERT dbo.PemsTaskOccurrenceIdentities(Id,TemplateId,ProfileKey,OccurrenceKey,GroupKey,"+
        "ScheduledAtUtc,VersionId,TaskInstanceId,Disposition,CreatedBy) "+
        "VALUES(@id,@tid,@profile,@key,@group,@when,@version,@task,'LINKED',@actor)"
      );
      await revokeWrite(tx,sql,taskId);
      await tx.request().query(
        'DELETE dbo.PemsR4AdmissionGrants WHERE TransactionId=CURRENT_TRANSACTION_ID()'
      );
      return db.putReceipt(tx,'R6_ASSIGN',v.TemplateId,manager.Id,cmd,receipt.payloadHash,
        {id:taskId,status:'ASSIGNED',versionId:v.Id,revision,itemCount:catalog.length,monitoringMode:affected?'AFFECTED_ONLY':'ROUTINE'});
    }, scheduled?.tx);
  }
  async function list({actorId,mode='employee',page=1,limit=25}){
    const p=pagination(page,limit);
    if(!['employee','review','management'].includes(mode))throw invalid('Invalid R6 OOS list mode.');
    return transaction(null,async tx=>{
      const user=await current(tx,actorId);
      if(mode==='review')assertCapability(user,'tasks_approve');
      if(mode==='management'&&!(security.globalUser(user)&&grant(user,'tasks_manage')))throw forbidden();
      const where=mode==='employee'?'i.AssignedTo=@actor':
        mode==='review'?"i.ReviewerId=@actor AND i.Status IN('SUBMITTED','APPROVED')":'1=1';
      const ids=(await tx.request().input('actor',sql.VarChar(50),user.Id)
        .input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
        "SELECT i.Id FROM dbo.PemsTaskInstances i JOIN dbo.PemsR6OosPolicies v "+
        "ON v.VersionId=i.ReplacementVersionId WHERE "+where+
        " ORDER BY i.DueDate,i.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
      )).recordset;
      const tasks=[];
      for(const item of ids){
        try{
          const {row}=await authorized(tx,user.Id,item.Id,mode==='review'?'review':'view');
          tasks.push({id:row.Id,title:row.Title,status:row.Status,revision:row.ReplacementRevision,
            reviewerId:row.ReviewerId,dueAtUtc:row.DueDate,policyHash:row.ConfigHash});
        }catch(e){if(e.status!==403)throw e;}
      }
      return {tasks,pagination:{page,limit,hasMore:ids.length===p.limit}};
    });
  }
  async function detail({actorId,taskId,page=1,limit=50,sellerId=''}){
    const p=pagination(page,limit);
    if(sellerId!==''&&typeof sellerId!=='string')throw invalid('Invalid R6 seller scope filter.');
    return transaction(null,async tx=>{
      const {row,sellers}=await authorized(tx,actorId,taskId,'view');
      if(sellerId&&!sellers.some(s=>s.Id===sellerId))throw forbidden();
      if(verificationEnabled())await verificationSchema(tx);
      const verificationColumns=verificationEnabled()
        ?"o.State outcome,o.VerifiedProofId verifiedProofId,"+
         "j.State verificationState,j.AttemptCount verificationAttempts,"+
         "j.DeadlineAtUtc verificationDeadline,j.NextAttemptAtUtc nextVerificationAtUtc,"+
         "j.LastDiagnostic verificationDiagnostic,"
        :"";
      const verificationJoins=verificationEnabled()
        ?"LEFT JOIN dbo.PemsR6ItemOutcomes o ON o.ItemId=i.Id "+
         "OUTER APPLY(SELECT TOP(1) State,AttemptCount,DeadlineAtUtc,"+
         "NextAttemptAtUtc,LastDiagnostic FROM dbo.PemsR6VerificationJobs "+
         "WHERE TaskInstanceId=i.TaskInstanceId AND ItemId=i.Id "+
         "ORDER BY UpdatedAtUtc DESC,Id DESC) j "
        :"";
      const req=()=>tx.request().input('task',sql.VarChar(50),row.Id)
        .input('seller',sql.VarChar(50),sellerId);
      const count=(await req().query(
        "SELECT COUNT_BIG(*) n FROM dbo.PemsR6OosItems WHERE TaskInstanceId=@task "+
        "AND (@seller='' OR SellerId=@seller)"
      )).recordset[0].n;
      const items=(await req().input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
        "SELECT i.Id id,i.SellerId sellerId,i.Marketplace marketplace,i.AsinCode asin,"+
        "i.LegacyIncidentId incidentId,c.Brand brand,c.CatalogId catalogId,"+
        verificationColumns+
        "old.Status legacyStatus,old.CommunicationStatus legacyCommunicationStatus,"+
        "old.EtaDate legacyEtaDate,old.FollowUpDate legacyFollowUpDate,"+
        "a.Id actionId,a.Disposition disposition,a.SourceKey sourceKey,"+
        "a.Note note,a.EtaDate etaDate,a.FollowUpDate followUpDate,"+
        "a.ExternalReceipt externalReceipt,a.CreatedAtUtc actionAt "+
        "FROM dbo.PemsR6OosItems i JOIN dbo.PemsTaskCatalogItems c ON c.Id=i.Id "+
        "LEFT JOIN dbo.OosIncidents old ON old.Id=i.LegacyIncidentId "+
        "OUTER APPLY(SELECT TOP(1) * FROM dbo.PemsR6OosActions "+
        "WHERE TaskInstanceId=i.TaskInstanceId AND ItemId=i.Id ORDER BY TaskRevision DESC) a "+
        verificationJoins+
        "WHERE i.TaskInstanceId=@task AND (@seller='' OR i.SellerId=@seller) "+
        "ORDER BY i.SellerId,i.AsinCode,i.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
      )).recordset;
      const submitted=(await req().query(
        "SELECT TOP(1) Id id,TaskRevision revision,SubmittedAtUtc submittedAtUtc,SnapshotHash hash,SnapshotJson snapshotJson "+
        "FROM dbo.PemsR6OosSubmissions WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC"
      )).recordset[0]||null;
      const reviews=(await req().query(
        "SELECT Id id,Decision decision,Feedback feedback,SubmissionId submissionId,"+
        "ReviewerId reviewerId,CreatedAtUtc createdAtUtc FROM dbo.PemsR6OosReviews "+
        "WHERE TaskInstanceId=@task ORDER BY CreatedAtUtc DESC"
      )).recordset;
      const verificationSummary=verificationEnabled()?
        (await req().query(
          "SELECT COUNT_BIG(*) total,"+
          "SUM(CASE WHEN o.State='VERIFIED' THEN CONVERT(bigint,1) ELSE CONVERT(bigint,0) END) verified,"+
          "SUM(CASE WHEN o.State='ESCALATED' THEN CONVERT(bigint,1) ELSE CONVERT(bigint,0) END) escalated,"+
          "SUM(CASE WHEN o.State='OPEN' THEN CONVERT(bigint,1) ELSE CONVERT(bigint,0) END) pending "+
          "FROM dbo.PemsR6OosItems i LEFT JOIN dbo.PemsR6ItemOutcomes o ON o.ItemId=i.Id "+
          "WHERE i.TaskInstanceId=@task"
        )).recordset[0]:null;
      const escalations=verificationEnabled()?
        (await req().query(
          "SELECT Id id,ItemId itemId,SubmissionId submissionId,Reason reason,"+
          "ReviewerId reviewerId,FallbackQueue fallbackQueue,CreatedAtUtc createdAtUtc "+
          "FROM dbo.PemsR6VerificationEscalations WHERE TaskInstanceId=@task "+
          "ORDER BY CreatedAtUtc DESC"
        )).recordset:[];
      let report=null,monitoringNote=null;
      if(row.monitoringMode==='ROUTINE'){
        if(submitted&&['SUBMITTED','APPROVED'].includes(row.Status)){
          const sealed=monitoring.readSealed(submitted.snapshotJson,submitted.hash,source.hash);
          report=sealed.monitoring;monitoringNote=sealed.monitoringNote;
        }else report=await monitoring.latest(tx,sql,row.Id);
      }
      if(submitted)delete submitted.snapshotJson;
      const verified=Number(verificationSummary?.verified||0);
      const all=Number(verificationSummary?.total||0);
      const businessOutcome=verified===0?'NOT_CERTIFIED':
        verified<all?'PARTIAL_PROVIDER_VERIFIED':
        'PROVIDER_VERIFIED_LEGACY_RECONCILIATION_REQUIRED';
      return {task:{id:row.Id,title:row.Title,status:row.Status,reviewStatus:row.ReviewStatus,
          revision:row.ReplacementRevision,assignedTo:row.AssignedTo,reviewerId:row.ReviewerId,
          dueAtUtc:row.DueDate,versionId:row.ReplacementVersionId},
        sellers:sellers.map(s=>({id:s.Id,name:report?.sellers.find(r=>r.sellerId===s.Id)?.sellerName||s.Name||s.Id,marketplace:s.Marketplace})),items,
        monitoringMode:row.monitoringMode||'AFFECTED_ONLY',monitoring:report,monitoringNote,
        pagination:{page,limit,total:Number(count)},submitted,reviews,escalations,
        verification:{enabled:verificationEnabled(),liveProviderCertified:false,
          summary:verificationSummary},
        businessOutcome,automatedStockRecoveryAvailable:liveVerifiedAdapterInstalled()};
    });
  }
  async function recordAction({actorId,taskId,requestId,expectedRevision,item}){
    const cmd=contracts.command({requestId,expectedRevision}),a=actions.action(item);
    return transaction('write',async tx=>{
      const {user,row}=await authorized(tx,actorId,taskId,'execute');
      const receipt=await db.receipt(tx,'R6_ACTION',row.Id,user.Id,cmd,a);
      if(receipt.replay)return receipt.replay;
      if(row.ReplacementRevision!==expectedRevision||row.Status!=='IN_PROGRESS')
        throw conflict('OOS action requires current in-progress revision.');
      const exists=(await tx.request().input('task',sql.VarChar(50),row.Id)
        .input('item',sql.VarChar(50),a.itemId).query(
        "SELECT Id FROM dbo.PemsR6OosItems WHERE Id=@item AND TaskInstanceId=@task"
      )).recordset[0];
      if(!exists)throw missing('OOS item is not in the exact assigned incident scope.');
      if(a.sourceKey==='VENDOR_CENTRAL'&&!row.config.sourcePriority.includes('VENDOR_CENTRAL'))
        throw invalid('Vendor Central is not approved for this marketplace policy.');
      await grantWrite(tx,sql,row.Id);
      const actionId=generateId();
      await tx.request().input('id',sql.VarChar(50),actionId).input('task',sql.VarChar(50),row.Id)
        .input('item',sql.VarChar(50),a.itemId).input('disposition',sql.VarChar(30),a.disposition)
        .input('note',sql.NVarChar(2000),a.note).input('source',sql.VarChar(30),a.sourceKey)
        .input('receipt',sql.NVarChar(200),a.externalReceipt)
        .input('eta',sql.Date,a.etaDate).input('followup',sql.Date,a.followUpDate)
        .input('actor',sql.VarChar(50),user.Id)
        .input('revision',sql.Int,row.ReplacementRevision+1).query(
        "INSERT dbo.PemsR6OosActions(Id,TaskInstanceId,ItemId,Disposition,Note,SourceKey,"+
        "ExternalReceipt,EtaDate,FollowUpDate,ActorId,TaskRevision) "+
        "VALUES(@id,@task,@item,@disposition,@note,@source,@receipt,@eta,@followup,@actor,@revision)"
      );
      const revision=await advance(tx,row,user.Id,row.Status,'ACTION_RECORDED',
        {itemId:a.itemId,actionId,disposition:a.disposition,notVerified:true});
      await revokeWrite(tx,sql,row.Id);
      return db.putReceipt(tx,'R6_ACTION',row.Id,user.Id,cmd,receipt.payloadHash,
        {taskId:row.Id,itemId:a.itemId,actionId,status:row.Status,revision});
    });
  }
  async function command({actorId,taskId,requestId,expectedRevision,action,monitoringNote}){
    const cmd=contracts.command({requestId,expectedRevision});
    const moves={ACCEPT:['ASSIGNED','ACCEPTED'],START:['ACCEPTED','IN_PROGRESS'],
      RESTART_REWORK:['REWORK','IN_PROGRESS']};
    if(!Object.hasOwn(moves,action)&&action!=='SUBMIT')
      throw invalid('Unsupported R6 OOS task command.');
    if(monitoringNote!==undefined&&(action!=='SUBMIT'||typeof monitoringNote!=='string'||monitoringNote.length>2000))
      throw invalid('Monitoring notes are only accepted with submission (maximum 2000 characters).');
    return transaction(action==='SUBMIT'?'admit':'write',async tx=>{
      const {user,row,sellers}=await authorized(tx,actorId,taskId,'execute');
      const receipt=await db.receipt(tx,'R6_COMMAND',row.Id,user.Id,cmd,{action,...(monitoringNote!==undefined?{monitoringNote}:{})});
      if(receipt.replay)return receipt.replay;
      if(row.ReplacementRevision!==expectedRevision)throw conflict('OOS task changed; reload current revision.');
      if(action!=='SUBMIT'&&row.Status!==moves[action][0])
        throw conflict('OOS task command is not allowed in this state.');
      if(action==='SUBMIT'&&row.Status!=='IN_PROGRESS')
        throw conflict('Start monitoring before submission.');
      await grantWrite(tx,sql,row.Id);
      let submissionId=null,next,jobCount=0;
      if(action==='SUBMIT'){
        await requireSharedMinimum(tx,sql,row);
        const pending=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
          "SELECT COUNT_BIG(*) n FROM dbo.PemsR6OosItems i WHERE i.TaskInstanceId=@task "+
          "AND NOT EXISTS(SELECT 1 FROM dbo.PemsR6OosActions a "+
          "WHERE a.TaskInstanceId=i.TaskInstanceId AND a.ItemId=i.Id AND "+
          "a.TaskRevision>ISNULL((SELECT MAX(r.TaskRevision) FROM dbo.PemsR6OosReviews r "+
          "WHERE r.TaskInstanceId=@task AND r.Decision='RETURN_REWORK'),0))"
        )).recordset[0].n;
        if(Number(pending)>0)throw invalid('Record a current investigation or follow-up for every affected OOS incident.');
        const handoffs=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
          "SELECT COUNT_BIG(*) n FROM dbo.PemsTaskHandoffs WHERE TaskInstanceId=@task "+
          "AND State NOT IN('COMPLETED','CANCELLED')"
        )).recordset[0].n;
        if(Number(handoffs)>0)throw conflict('Resolve accountable handoffs before submitting OOS monitoring.');
        const items=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
          "SELECT i.Id itemId,i.SellerId sellerId,i.Marketplace marketplace,"+
          "i.CatalogId catalogId,i.AsinCode asin,i.LegacyIncidentId incidentId,"+
          "a.Id actionId,a.Disposition disposition,a.Note note,a.SourceKey sourceKey,"+
          "a.ExternalReceipt externalReceipt,a.EtaDate etaDate,a.FollowUpDate followUpDate "+
          "FROM dbo.PemsR6OosItems i OUTER APPLY("+
          "SELECT TOP(1) * FROM dbo.PemsR6OosActions "+
          "WHERE TaskInstanceId=i.TaskInstanceId AND ItemId=i.Id ORDER BY TaskRevision DESC) a "+
          "WHERE i.TaskInstanceId=@task ORDER BY i.SellerId,i.AsinCode,i.Id"
        )).recordset;
        const routine=row.monitoringMode==='ROUTINE';
        if((!routine&&!items.length)||items.some(i=>!i.actionId))
          throw invalid('OOS recovery submissions require real incident identities and attributed actions.');
        let snapshot=items;
        if(routine){
          const report=await monitoring.latest(tx,sql,row.Id);
          snapshot=monitoring.seal(items,report,monitoringNote);
        }else if(monitoringNote!==undefined)throw invalid('Monitoring notes apply to routine monitoring tasks only.');
        const encoded=JSON.stringify(snapshot);
        if(Buffer.byteLength(encoded,'utf16le')>524288)throw invalid('OOS submission snapshot exceeds the supported size.');
        next=await advance(tx,row,user.Id,'SUBMITTED','SUBMITTED',{items:items.length,notRecovered:true});
        submissionId=generateId();
        await tx.request().input('id',sql.VarChar(50),submissionId)
          .input('task',sql.VarChar(50),row.Id).input('version',sql.VarChar(50),row.ReplacementVersionId)
          .input('rev',sql.Int,next).input('actor',sql.VarChar(50),user.Id)
          .input('snapshot',sql.NVarChar(sql.MAX),encoded)
          .input('hash',sql.Char(64),source.hash(snapshot)).query(
          "INSERT dbo.PemsR6OosSubmissions(Id,TaskInstanceId,VersionId,TaskRevision,"+
          "SnapshotJson,SnapshotHash,SubmittedBy) "+
          "VALUES(@id,@task,@version,@rev,@snapshot,@hash,@actor)"
        );
        if(verificationEnabled()&&items.length){
          await verificationSchema(tx);
          const mode=await runtime.currentState({transaction:tx,force:true});
          const interval=row.config.followUpMinutes,deadline=row.config.escalationAfterMinutes;
          // This is a technical upper bound, not an invented workbook SLA.
          // Both the first due time and terminal deadline originate from the
          // approved immutable policy pinned to this exact task version.
          const attempts=Math.min(50,1+Math.floor((deadline-interval)/interval));
          const startedAt=new Date(),dueAt=new Date(startedAt.getTime()+interval*60000);
          const deadlineAt=new Date(startedAt.getTime()+deadline*60000);
          const result=(await tx.request()
            .input('task',sql.VarChar(50),row.Id)
            .input('submission',sql.VarChar(50),submissionId)
            .input('version',sql.VarChar(50),row.ReplacementVersionId)
            .input('epoch',sql.Int,mode.epoch)
            .input('policy',sql.Char(64),row.ConfigHash)
            .input('due',sql.DateTime2(3),dueAt)
            .input('deadline',sql.DateTime2(3),deadlineAt)
            .input('max',sql.Int,attempts).query(
            "INSERT dbo.PemsR6ItemOutcomes(ItemId,TaskInstanceId) "+
            "SELECT i.Id,i.TaskInstanceId FROM dbo.PemsR6OosItems i "+
            "WHERE i.TaskInstanceId=@task AND NOT EXISTS(SELECT 1 FROM dbo.PemsR6ItemOutcomes o "+
            "WITH(UPDLOCK,HOLDLOCK) WHERE o.ItemId=i.Id); "+
            "INSERT dbo.PemsR6VerificationJobs(Id,TaskInstanceId,ItemId,SubmissionId,VersionId,"+
            "RuntimeEpoch,PolicyHash,State,DueAtUtc,DeadlineAtUtc,NextAttemptAtUtc,MaxAttempts) "+
            "SELECT LEFT(REPLACE(CONVERT(varchar(36),NEWID()),'-',''),24),@task,i.Id,"+
            "@submission,@version,@epoch,@policy,'PENDING',@due,@deadline,@due,@max "+
            "FROM dbo.PemsR6OosItems i JOIN dbo.PemsR6ItemOutcomes o ON o.ItemId=i.Id "+
            "WHERE i.TaskInstanceId=@task AND o.State<>'VERIFIED'; "+
            "SELECT @@ROWCOUNT n"
          )).recordset[0];
          jobCount=Number(result?.n)||0;
        }
      }else{
        const report=row.monitoringMode==='ROUTINE'&&['START','RESTART_REWORK'].includes(action)
          ?await captureRoutine(tx,row,sellers):null;
        next=await advance(tx,row,user.Id,moves[action][1],action,report?{monitoring:report}:{});
      }
      await revokeWrite(tx,sql,row.Id);
      return db.putReceipt(tx,'R6_COMMAND',row.Id,user.Id,cmd,receipt.payloadHash,{
        taskId:row.Id,status:action==='SUBMIT'?'SUBMITTED':moves[action][1],revision:next,
        submissionId,jobCount,verificationScheduled:jobCount>0,
        businessOutcome:'NOT_CERTIFIED'
      });
    });
  }
  async function review({actorId,taskId,requestId,expectedRevision,submissionId,decision,feedback=null}){
    const cmd=contracts.command({requestId,expectedRevision});
    submissionId=contracts.id(submissionId);
    if(!['APPROVE_WORK','RETURN_REWORK'].includes(decision))throw invalid('Unsupported OOS work review decision.');
    if(decision==='RETURN_REWORK'&&(typeof feedback!=='string'||feedback.trim().length<5))
      throw invalid('Explain the requested OOS rework.');
    if(feedback!=null&&(typeof feedback!=='string'||feedback.length>2000))
      throw invalid('OOS review feedback is invalid.');
    return transaction('write',async tx=>{
      const {user,row}=await authorized(tx,actorId,taskId,'review');
      const receipt=await db.receipt(tx,'R6_REVIEW',row.Id,user.Id,cmd,{submissionId,decision,feedback});
      if(receipt.replay)return receipt.replay;
      if(row.ReplacementRevision!==expectedRevision||row.Status!=='SUBMITTED')
        throw conflict('Submitted OOS revision has changed.');
      const submission=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
        "SELECT TOP(1) Id,SnapshotJson,SnapshotHash FROM dbo.PemsR6OosSubmissions "+
        "WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC"
      )).recordset[0];
      if(!submission||submission.Id!==submissionId||
        source.hash(JSON.parse(submission.SnapshotJson))!==submission.SnapshotHash)
        throw conflict('Review must reference the exact latest sealed submission.');
      await grantWrite(tx,sql,row.Id);
      const nextStatus=decision==='APPROVE_WORK'?'APPROVED':'REWORK';
      // Cancel previous submission's unsettled verifier leases atomically with
      // the review. A late provider response cannot certify superseded work.
      if(nextStatus==='REWORK'&&verificationEnabled()){
        await verificationSchema(tx);
        await tx.request().input('submission',sql.VarChar(50),submissionId).query(
          "UPDATE dbo.PemsR6VerificationJobs SET State='CANCELLED',"+
          "LeaseToken=NULL,LeaseUntilUtc=NULL,LastDiagnostic='REWORK_SUPERSEDED',"+
          "UpdatedAtUtc=SYSUTCDATETIME() WHERE SubmissionId=@submission "+
          "AND State IN('PENDING','RETRY','LEASED')"
        );
      }
      const revision=await advance(tx,row,user.Id,nextStatus,decision,
        {submissionId,workAccepted:nextStatus==='APPROVED',stockRecovered:false});
      await tx.request().input('id',sql.VarChar(50),generateId())
        .input('task',sql.VarChar(50),row.Id)
        .input('submission',sql.VarChar(50),submissionId)
        .input('reviewer',sql.VarChar(50),user.Id)
        .input('rev',sql.Int,revision)
        .input('decision',sql.VarChar(20),decision)
        .input('feedback',sql.NVarChar(2000),feedback?.trim()||null).query(
        "INSERT dbo.PemsR6OosReviews(Id,TaskInstanceId,SubmissionId,ReviewerId,"+
        "TaskRevision,Decision,Feedback) VALUES(@id,@task,@submission,@reviewer,@rev,@decision,@feedback)"
      );
      await revokeWrite(tx,sql,row.Id);
      return db.putReceipt(tx,'R6_REVIEW',row.Id,user.Id,cmd,receipt.payloadHash,
        {taskId:row.Id,revision,status:nextStatus,businessOutcome:'NOT_CERTIFIED'});
    });
  }
  async function escalationQueue({actorId,mode='review',page=1,limit=25}){
    const p=pagination(page,limit);
    if(!['review','management'].includes(mode)||p.limit>50)
      throw invalid('Invalid OOS escalation queue scope or page size.');
    return transaction(null,async tx=>{
      const user=await current(tx,actorId);
      if(mode==='management'){
        if(!(security.globalUser(user)&&grant(user,'tasks_manage')))throw forbidden();
      }else assertCapability(user,'tasks_approve');
      if(!verificationEnabled())return {enabled:false,escalations:[],pagination:{
        page,limit,hasMore:false}};
      await verificationSchema(tx);
      const where=mode==='review'?'t.ReviewerId=@actor':'1=1';
      const rows=(await tx.request().input('actor',sql.VarChar(50),user.Id)
        .input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
        "SELECT e.Id id,e.TaskInstanceId taskId,e.ItemId itemId,"+
        "e.SubmissionId submissionId,e.Reason reason,e.ReviewerId reviewerId,"+
        "e.FallbackQueue fallbackQueue,e.CreatedAtUtc createdAtUtc,"+
        "i.SellerId sellerId,i.AsinCode asin,i.LegacyIncidentId incidentId "+
        "FROM dbo.PemsR6VerificationEscalations e "+
        "JOIN dbo.PemsR6OosItems i ON i.Id=e.ItemId "+
        "JOIN dbo.PemsTaskInstances t ON t.Id=e.TaskInstanceId "+
        "WHERE "+where+" ORDER BY e.CreatedAtUtc DESC,e.Id DESC "+
        "OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
      )).recordset;
      const escalations=[];
      for(const candidate of rows){
        try{
          await authorized(tx,user.Id,candidate.taskId,mode==='review'?'review':'view');
          escalations.push(candidate);
        }catch(e){
          if(e.status!==403&&e.status!==404)throw e;
        }
      }
      return {enabled:true,escalations,pagination:{page,limit,hasMore:rows.length===limit}};
    });
  }
  return {status,publish,publishedPolicy,assign,list,detail,recordAction,command,review,escalationQueue};
}
let live;
function service(){
 if(!live){
  const db=require('../../database/db');
  live=makeOosR6({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,
    security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});
 }
 return live;
}
const METHODS=['status','publish','publishedPolicy','assign','list','detail','recordAction','command','review','escalationQueue'];
module.exports={enabled,makeOosR6,...Object.fromEntries(METHODS.map(x=>[x,args=>service()[x](args)]))};
