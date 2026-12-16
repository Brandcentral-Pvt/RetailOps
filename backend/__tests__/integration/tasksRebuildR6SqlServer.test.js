'use strict';

const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const sql=require('mssql');
const core=require('../../services/tasks/coreService');
const r6=require('../../services/tasks/r6OosService');
const {makeCreation}=require('../../services/tasks/r23CreationService');
const verifier=require('../../services/tasks/r6VerificationWorker');
const reconciliation=require('../../services/tasks/r6LegacyReconciliationService');
const r4=require('../../services/tasks/managementR4');
const r5=require('../../services/tasks/r5BuyBoxService');
const policy=require('../../services/tasks/r6OosPolicy');
const names=[
 '115_tasks_replacement_foundation','116_tasks_replacement_studio',
 '117_tasks_replacement_execution','118_tasks_buy_box_workspace',
 '119_tasks_replacement_review','120_tasks_runtime_control',
 '121_tasks_canonical_contracts','122_tasks_workbook_import',
 '123_tasks_r4_management','124_tasks_business_calendars',
 '125_tasks_r5_buy_box_recovery','126_tasks_r6_oos_replenishment',
 '127_tasks_r6_oos_verification','128_tasks_r6_legacy_reconciliation',
 '129_tasks_r7_asp_reconciliation','130_tasks_r8_cases_communications','131_tasks_r9_df_order_operations'
];
const migrations=names.map(n=>require('../../migrations/'+n));
const suite=process.env.TASKS_R6_SQL_SMOKE==='1'?describe:describe.skip;
const id=()=>crypto.randomUUID().replace(/-/g,'').slice(0,24);
const future=min=>new Date(Date.now()+60000*min).toISOString();
const perms={admin:['*'],worker:['tasks_view','tasks_execute'],reviewer:['tasks_view','tasks_approve']};
const security={
 globalUser:u=>u.Id==='admin',
 assertGlobal:u=>{if(u.Id!=='admin')throw Error('Access forbidden');},
 market:m=>String(m).toLowerCase(),
 assertMarket:(_actor,market)=>{if(market!=='amazon.in')throw Error('Marketplace denied');}
};
const explicitSeller=(actor,seller)=>{
 if(actor.Id!=='admin'&&actor.Id!=='reviewer'&&!(actor.Id==='worker'&&['s1','s3'].includes(seller)))
   throw Error('Seller denied');
};
const policyInput=()=>({
 marketplace:'amazon.in',sourcePriority:['RETAILOPS','BRAND_CENTRAL','VENDOR_CENTRAL'],
 maxAgeMinutesBySource:{RETAILOPS:30,BRAND_CENTRAL:60,VENDOR_CENTRAL:90},
 recoveryBasis:'BOTH',minimumQuantity:1,followUpMinutes:60,escalationAfterMinutes:180
});
const definition=()=>({
 schemaVersion:1,profileKey:'OOS_REPLENISHMENT',
 name:'Reviewed OOS investigation',priority:'P1',source:null,description:'Existing OOS incidents',
 policy:{
  assignment:{strategy:'EXPLICIT',assigneeIds:['worker'],ownerId:'admin'},
  schedule:{frequency:'MANUAL',timeZone:'Asia/Kolkata',calendarId:'approved-calendar'},
  deadlines:{workingMinutes:90},
  sources:{mode:'IMPORTED',allowedSourceKeys:['RETAILOPS','BRAND_CENTRAL','VENDOR_CENTRAL'],
    maxAgeMinutes:90,minimumCoveragePct:0},
  evidence:{requiredKinds:['MANUAL_ATTESTATION'],minimumCount:0},
  completion:{mode:'MONITORING_DISPOSITION',
    criteria:'Document every affected OOS incident and subsequent follow-up',
    requiredOutputKeys:['investigate']},
  review:{mode:'HUMAN',reviewerId:'reviewer',fallbackQueue:'OPERATIONS_ESCALATION'},
  escalation:{ownerId:'admin',fallbackQueue:'OPERATIONS_ESCALATION',afterMinutes:180}
 },
 activities:[{key:'investigate',title:'Investigate incident',
   instructions:'Record seller communication and follow-up',required:true,
   outputKind:'TEXT',dependsOn:[]}]
});
const action=itemId=>({itemId,disposition:'WAITING_FOR_STOCK',
 sourceKey:'MANUAL',note:'Seller is investigating and we need a follow-up next week',
 etaDate:'2026-12-15',followUpDate:'2026-12-08'});
async function connect(database){
 for(let i=0;i<45;i++){
  const pool=new sql.ConnectionPool({server:'127.0.0.1',port:1433,
    user:'sa',password:process.env.PEMS_TEST_SQLSERVER_PASSWORD,database,
    options:{encrypt:false,trustServerCertificate:true},
    connectionTimeout:4000,requestTimeout:90000,pool:{max:8,min:0}});
  try{await pool.connect();return pool;}catch(e){
   await pool.close().catch(()=>{});if(i===44)throw e;
   await new Promise(ok=>setTimeout(ok,700));
  }
 }
}
suite('R6.2 real SQL Server, preserving R4/R5 and legacy OOS',()=>{
 jest.setTimeout(240000);
 let master,pool,dbName,studio,service,version,taskId,itemId,revision;
 const flags=['NODE_ENV','TASKS_R6_OOS_ENABLED','TASKS_TEMPLATE_STUDIO_ENABLED',
  'TASKS_RUNTIME_CONTROL_ENABLED','TASKS_R4_MANAGEMENT_ENABLED','TASKS_R5_BUY_BOX_ENABLED',
  'TASKS_R6_VERIFICATION_ENABLED','TASKS_R6_TRUSTED_STOCK_ENABLED',
  'TASKS_R6_RECONCILIATION_ENABLED'];
 const oldFlags=Object.fromEntries(flags.map(k=>[k,process.env[k]]));
 const query=(q,inputs={})=>{
  const request=pool.request();
  for(const [key,value] of Object.entries(inputs))request.input(key,value);
  return request.query(q);
 };
 const rows=async(q,x)=>(await query(q,x)).recordset;
 const deps=()=>({sql,getPool:async()=>pool,resolveAccessProfile:async row=>({
    permissions:perms[row.Id]||[]
  }),security,explicitSeller});
 const command=(name,rev,task=taskId)=>({actorId:'worker',taskId:task,
   requestId:id(),expectedRevision:rev,action:name});
 beforeAll(async()=>{
  process.env.NODE_ENV='test';
  process.env.TASKS_R6_OOS_ENABLED='true';
  process.env.TASKS_R6_VERIFICATION_ENABLED='true';
  process.env.TASKS_R6_TRUSTED_STOCK_ENABLED='false';
  process.env.TASKS_R6_RECONCILIATION_ENABLED='true';
  process.env.TASKS_R4_MANAGEMENT_ENABLED='true';
  process.env.TASKS_R5_BUY_BOX_ENABLED='true';
  process.env.TASKS_TEMPLATE_STUDIO_ENABLED='true';
  process.env.TASKS_RUNTIME_CONTROL_ENABLED='true';
  dbName='TasksR6_'+id();master=await connect('master');
  await master.request().query('CREATE DATABASE ['+dbName+']');
  pool=await connect(dbName);
  await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
  await query(fs.readFileSync(path.join(__dirname,'../fixtures/tasksReplacementPhase1.sql'),'utf8'));
  await query("CREATE TABLE dbo.OosIncidents("+
    "Id varchar(50) NOT NULL PRIMARY KEY,SellerId varchar(50) NOT NULL,"+
    "Channel varchar(30) NOT NULL,AsinCode varchar(50) NOT NULL,"+
    "EpisodeKey varchar(100) NOT NULL,Status varchar(20) NOT NULL,"+
    "CommunicationStatus varchar(30),EtaDate date,FollowUpDate date,OwnerId varchar(50),"+
    "UpdatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME())");
  await query("CREATE TABLE dbo.OosRuns("+
    "Id varchar(50) NOT NULL PRIMARY KEY,SellerId varchar(50) NOT NULL,Channel varchar(30) NOT NULL)");
  await query("CREATE TABLE dbo.OosObservations("+
    "Id varchar(50) NOT NULL PRIMARY KEY,RunId varchar(50) NOT NULL,"+
    "SellerId varchar(50) NOT NULL,Channel varchar(30) NOT NULL,AsinCode varchar(50) NOT NULL,"+
    "Source varchar(30) NOT NULL,SourceTimestamp datetime2(3) NULL,"+
    "RawQuantity decimal(18,4) NULL,RawAvailability nvarchar(500) NULL,"+
    "RawStatus nvarchar(100) NULL,IsValid bit NOT NULL DEFAULT 1,"+
    "CreatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME())");
  await query("ALTER TABLE dbo.Asins ADD StockLevel int NULL,Availability varchar(40) NULL,AvailabilityStatus nvarchar(200) NULL,LastScrapedAt datetime2(3) NULL");
  await query("UPDATE dbo.Asins SET AsinCode='B000000001',StockLevel=10,Availability='InStock',AvailabilityStatus='in stock',LastScrapedAt=SYSUTCDATETIME() WHERE Id='a1'");
  await query("INSERT dbo.Sellers VALUES('s3','Routine monitoring seller','amazon.in',1); INSERT dbo.UserSellers VALUES('worker','s3'); INSERT dbo.Asins(Id,SellerId,AsinCode,Brand,Status,SellerPauseOwned,StockLevel,Availability,AvailabilityStatus,LastScrapedAt) VALUES('a7','s3','B000000007','Routine brand','Active',0,5,'InStock','in stock',SYSUTCDATETIME())");
  await query("INSERT dbo.OosIncidents(Id,SellerId,Channel,AsinCode,EpisodeKey,Status,CommunicationStatus) "+
    "VALUES('oos-old-1','s1','amazon.in','B000000001','ongoing','OPEN','PENDING')");
  for(const migration of migrations){
    await migration.up(pool,sql);
    await migration.up(pool,sql);
  }
  await query("CREATE TABLE dbo.SchemaMigrations("+
    "Id varchar(50) PRIMARY KEY,Name nvarchar(200) NOT NULL)");
  for(const name of names)await query(
    "INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)",
    {id:name.slice(0,3),name:name+'.js'});
  studio=core.makeCore(deps());service=r6.makeOosR6(deps());
 });
 afterAll(async()=>{
  for(const [key,value] of Object.entries(oldFlags)){
   if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
  await pool?.close();
  if(master){
   await master.request().query("ALTER DATABASE ["+dbName+
     "] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;DROP DATABASE ["+dbName+"]");
   await master.close();
  }
 });
 test('migration is additive and preserves original incident and task',async()=>{
  expect((await rows("SELECT Id FROM dbo.PemsTaskInstances WHERE Id='old'"))).toHaveLength(1);
  expect((await rows("SELECT Id FROM dbo.OosIncidents WHERE Id='oos-old-1'"))).toHaveLength(1);
  expect((await service.status({actorId:'admin'})).enabled).toBe(true);
  expect((await service.status({actorId:'admin'})).automaticRecoveryAvailable).toBe(false);
  expect(core.enabled()).toBe(false);
 });
 test('R4 and R5 SQL publication remains supported after migration126',async()=>{
  const d4={...definition(),profileKey:'MANAGEMENT_REQUEST',
    policy:{...definition().policy,
      sources:{mode:'MANUAL',allowedSourceKeys:['MANUAL'],minimumCoveragePct:0},
      completion:{mode:'DELIVERABLES',criteria:'A reviewed deliverable is produced',
        requiredOutputKeys:['investigate']}}
  };
  const v4=await studio.createDraft({actorId:'admin',requestId:'r6-r4-draft',
    expectedRevision:0,definition:d4});
  const management=r4.makeManagementR4(deps());
  expect((await management.publish({actorId:'admin',templateId:v4.templateId,
    versionId:v4.id,requestId:'r6-r4-publish',expectedRevision:0})).status).toBe('PUBLISHED');
  const d5={...definition(),profileKey:'BUY_BOX_RECOVERY',
    policy:{...definition().policy,
      sources:{mode:'MANUAL',allowedSourceKeys:['TRUSTED_OFFER'],maxAgeMinutes:60,minimumCoveragePct:0},
      completion:{mode:'VERIFIED_RECOVERY',criteria:'Exactly matching Featured Offer merchant',
        requiredOutputKeys:['investigate']},
      review:{mode:'SYSTEM_FIRST',reviewerId:'reviewer',fallbackQueue:'OPERATIONS_ESCALATION'}}
  };
  const v5=await studio.createDraft({actorId:'admin',requestId:'r6-r5-draft',
    expectedRevision:0,definition:d5});
  const bbx=r5.makeBuyBoxR5(deps());
  expect((await bbx.publish({actorId:'admin',versionId:v5.id,expectedRevision:0,
    requestId:'r6-r5-publish',verification:{
      context:'CREATORS_DEFAULT_IN',maxObservationAgeMinutes:60,
      verificationDelayMinutes:5,retryIntervalMinutes:10,deadlineMinutes:90,
      maxAttempts:2,requiredSuccesses:2,
      merchantMappings:[{sellerId:'s1',merchantIds:['EXACTMERCH1']}],
      fallbackQueue:'OPERATIONS_ESCALATION'
    }})).status).toBe('PUBLISHED');
 });
 test('reviewed source contract publishes once and immutable policy cannot be rewritten',async()=>{
  version=await studio.createDraft({actorId:'admin',requestId:'r6-studio-draft',
    expectedRevision:0,definition:definition()});
  expect(version.readiness.policyComplete).toBe(true);
  await expect(service.publish({actorId:'worker',versionId:version.id,expectedRevision:0,
    requestId:id(),verification:policyInput()})).rejects.toHaveProperty('status',403);
  const request={actorId:'admin',versionId:version.id,expectedRevision:0,
    requestId:'r6-publish',verification:policyInput()};
  expect((await service.publish(request)).status).toBe('PUBLISHED');
  expect((await service.publish(request)).replayed).toBe(true);
  expect((await service.publishedPolicy({actorId:'admin',versionId:version.id})).hash)
    .toBe(policy.hash(policy.policy(policyInput())));
  await expect(query("UPDATE dbo.PemsR6OosPolicies SET ConfigHash=REPLICATE('f',64)"))
    .rejects.toThrow();
 });
 test('seller-scoped routine assignment defers exact incident pinning until work starts',async()=>{
  const args={actorId:'admin',requestId:'r6-assign',expectedRevision:0,
    versionId:version.id,assigneeId:'worker',reviewerId:'reviewer',
    sellerIds:['s1'],dueAtUtc:future(180)};
  const assigned=await service.assign(args);
  taskId=assigned.id;revision=assigned.revision;
  expect(assigned.itemCount).toBe(0);
  expect(assigned.monitoringMode).toBe('ROUTINE');
  expect((await service.assign(args)).replayed).toBe(true);
  const work=await service.detail({actorId:'worker',taskId});
  expect(work.items).toHaveLength(0);
  expect(work.monitoring).toBeNull();
  expect(work.businessOutcome).toBe('NOT_CERTIFIED');
  await expect(service.assign({...args,requestId:'missing',sellerIds:['s2']}))
    .rejects.toHaveProperty('status',403);
  await expect(service.assign({...args,requestId:'r6-invalid-affected-only',onlyAffected:true}))
    .rejects.toHaveProperty('status',400);
  expect((await rows("SELECT COUNT(*) n FROM dbo.OosIncidents"))[0].n).toBe(1);
 });
 test('actions are typed, revision fenced and unavailable after employee revocation',async()=>{
  revision=(await service.command(command('ACCEPT',revision))).revision;
  revision=(await service.command(command('START',revision))).revision;
  const started=await service.detail({actorId:'worker',taskId});
  itemId=started.items[0].id;
  expect(started.items[0].incidentId).toBe('oos-old-1');
  expect(started.monitoring.totals.assignedHere).toBe(1);
  expect(started.monitoring.requiresNote).toBe(false);
  const duplicate=await service.assign({actorId:'admin',requestId:'r6-duplicate-monitoring',expectedRevision:0,versionId:version.id,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:future(180)});
  const duplicateRev=(await service.command(command('ACCEPT',duplicate.revision,duplicate.id))).revision;
  await service.command(command('START',duplicateRev,duplicate.id));
  const other=await service.detail({actorId:'worker',taskId:duplicate.id});
  expect(other.items).toHaveLength(0);
  expect(other.monitoring.totals.assignedElsewhere).toBe(1);
  await expect(service.command(command('SUBMIT',revision)))
    .rejects.toHaveProperty('status',400);
  await expect(service.recordAction({actorId:'worker',taskId,requestId:id(),
    expectedRevision:revision,item:{...action(itemId),
      disposition:'REPLENISHMENT_CONFIRMED',etaDate:null}}))
    .rejects.toHaveProperty('status',400);
  const arg={actorId:'worker',taskId,requestId:'r6-action',expectedRevision:revision,item:action(itemId)};
  const recorded=await service.recordAction(arg);
  revision=recorded.revision;
  expect((await service.recordAction(arg)).replayed).toBe(true);
  await query("UPDATE dbo.Users SET IsActive=0 WHERE Id='worker'");
  try{
   await expect(service.recordAction({...arg,requestId:id(),expectedRevision:revision}))
     .rejects.toHaveProperty('status',403);
  }finally{await query("UPDATE dbo.Users SET IsActive=1 WHERE Id='worker'");}
  await expect(query("UPDATE dbo.PemsR6OosActions SET Disposition='SELLER_CONTACTED'"))
    .rejects.toThrow();
 });
 test('sealed employee report and manager acceptance do not change OOS business recovery',async()=>{
  const submitted=await service.command(command('SUBMIT',revision));
  revision=submitted.revision;
  const snapshots=await rows("SELECT SnapshotJson,SnapshotHash FROM dbo.PemsR6OosSubmissions WHERE TaskInstanceId=@task",
    {task:taskId});
  expect(snapshots).toHaveLength(1);
  expect(policy.hash(JSON.parse(snapshots[0].SnapshotJson))).toBe(snapshots[0].SnapshotHash);
  expect(submitted.jobCount).toBe(1);
  const jobs=await rows('SELECT State,AttemptCount,MaxAttempts FROM dbo.PemsR6VerificationJobs WHERE TaskInstanceId=@task',
    {task:taskId});
  expect(jobs).toMatchObject([{State:'PENDING',AttemptCount:0,MaxAttempts:3}]);
  await expect(service.review({actorId:'worker',taskId,requestId:id(),expectedRevision:revision,
    submissionId:submitted.submissionId,decision:'APPROVE_WORK'}))
    .rejects.toHaveProperty('status',403);
  const reviewed=await service.review({actorId:'reviewer',taskId,requestId:'r6-reviewed',
    expectedRevision:revision,submissionId:submitted.submissionId,decision:'APPROVE_WORK'});
  expect(reviewed.status).toBe('APPROVED');
  expect(reviewed.businessOutcome).toBe('NOT_CERTIFIED');
  const legacy=(await rows("SELECT Status,CommunicationStatus FROM dbo.OosIncidents WHERE Id='oos-old-1'"))[0];
  expect(legacy).toMatchObject({Status:'OPEN',CommunicationStatus:'PENDING'});
 });
 test('rework rejects stale investigations and requires fresh actions',async()=>{
  const second=await service.assign({actorId:'admin',requestId:'r6-rework-assign',expectedRevision:0,
    versionId:version.id,assigneeId:'worker',reviewerId:'reviewer',
    sellerIds:['s1'],dueAtUtc:future(180)});
  let rev=second.revision;
  rev=(await service.command(command('ACCEPT',rev,second.id))).revision;
  rev=(await service.command(command('START',rev,second.id))).revision;
  const item=(await service.detail({actorId:'worker',taskId:second.id})).items[0].id;
  rev=(await service.recordAction({actorId:'worker',taskId:second.id,expectedRevision:rev,
    requestId:id(),item:action(item)})).revision;
  const submitted=await service.command(command('SUBMIT',rev,second.id));
  const returned=await service.review({actorId:'reviewer',taskId:second.id,
    expectedRevision:submitted.revision,requestId:id(),
    submissionId:submitted.submissionId,decision:'RETURN_REWORK',
    feedback:'Document a newer follow-up and its verified seller response'});
  const prior=await rows('SELECT State FROM dbo.PemsR6VerificationJobs WHERE SubmissionId=@id',
    {id:submitted.submissionId});
  expect(prior).toMatchObject([{State:'CANCELLED'}]);
  rev=(await service.command(command('RESTART_REWORK',returned.revision,second.id))).revision;
  await expect(service.command(command('SUBMIT',rev,second.id)))
    .rejects.toHaveProperty('status',400);
  rev=(await service.recordAction({actorId:'worker',taskId:second.id,expectedRevision:rev,
    requestId:id(),item:{...action(item),note:'New current investigation after reviewer correction'}})).revision;
  const next=await service.command(command('SUBMIT',rev,second.id));
  expect(next.submissionId).not.toBe(submitted.submissionId);
  expect((await rows('SELECT Id FROM dbo.PemsR6OosSubmissions WHERE TaskInstanceId=@id',
    {id:second.id}))).toHaveLength(2);
 });
 test('a fresh exact provider proof may verify the item but must not rewrite the legacy OOS incident',async()=>{
  process.env.TASKS_R6_TRUSTED_STOCK_ENABLED='true';
  try{
    const worker=verifier.makeVerificationR6(deps());
    const clock=new Date(Date.now()+65*60000);
    const lease=await worker.claim({now:clock});
    expect(lease).toBeTruthy();
    const t=clock.getTime();
    const proof={
      trust:'PROVIDER_ATTESTED',adapterKey:'APPROVED_TEST_STOCK',
      requestId:'stock-request-01',
      requestStartedAtUtc:new Date(t-30000).toISOString(),
      observation:{
        source:'BRAND_CENTRAL',sellerId:'s1',marketplace:'amazon.in',
        catalogId:'a1',asin:'B000000001',sku:null,
        quantity:10,availability:'AVAILABLE',
        observedAtUtc:new Date(t-10000).toISOString(),
        receivedAtUtc:clock.toISOString(),
        referenceId:'stock-receipt-01',provenance:'PROVIDER'
      }
    };
    const verified=await worker.finalize(lease,{proof});
    expect(verified.state).toBe('RECOVERED');
    expect(verified.proofId).toBeTruthy();
    const outcome=(await rows(
      'SELECT State,VerifiedProofId FROM dbo.PemsR6ItemOutcomes WHERE TaskInstanceId=@task',
      {task:taskId}))[0];
    expect(outcome).toMatchObject({State:'VERIFIED',VerifiedProofId:verified.proofId});
    const result=await service.detail({actorId:'worker',taskId});
    expect(result.businessOutcome).toBe('PROVIDER_VERIFIED_LEGACY_RECONCILIATION_REQUIRED');
    expect(result.items[0].verificationState).toBe('RECOVERED');
    expect((await rows("SELECT Status FROM dbo.OosIncidents WHERE Id='oos-old-1'"))[0].Status).toBe('OPEN');
    await expect(query("UPDATE dbo.PemsR6TrustedStockProofs SET SourceKey='RETAILOPS'"))
      .rejects.toThrow();
  }finally{
    process.env.TASKS_R6_TRUSTED_STOCK_ENABLED='false';
  }
 });
 test('R6.4 exact legacy preview, independent review and newer contradictory report cannot close the original OOS case',async()=>{
  const reconTime={at:Date.now()+66*60000};
  const recon=reconciliation.makeLegacyReconciliation({...deps(),
    clock:()=>new Date(reconTime.at)});
  await query("INSERT dbo.OosRuns(Id,SellerId,Channel) "+
    "VALUES('historical-run','s1','amazon.in')");
  await query("INSERT dbo.OosObservations(Id,RunId,SellerId,Channel,AsinCode,"+
    "Source,SourceTimestamp,RawQuantity,RawAvailability,RawStatus) "+
    "VALUES('legacy-obs','historical-run','s1','amazon.in','B000000001',"+
    "'BRANDCENTRAL',@observed,0,'Currently unavailable.','OUT_OF_STOCK')",{
    observed:new Date(Date.now()+40*60000)
  });
  // Newer observations from another seller or another marketplace must not
  // affect the original s1 / amazon.in case, even when the ASIN code matches.
  await query("INSERT dbo.OosRuns(Id,SellerId,Channel) VALUES"+
    "('other-seller-run','s2','amazon.in'),('other-channel-run','s1','ajio')");
  await query("INSERT dbo.OosObservations(Id,RunId,SellerId,Channel,AsinCode,"+
    "Source,SourceTimestamp,RawQuantity,RawAvailability,RawStatus) VALUES"+
    "('cross-seller','other-seller-run','s2','amazon.in','B000000001',"+
    "'BRANDCENTRAL',@seen,0,'OUT OF STOCK','OUT_OF_STOCK'),"+
    "('cross-channel','other-channel-run','s1','ajio','B000000001',"+
    "'BRANDCENTRAL',@seen,0,'OUT OF STOCK','OUT_OF_STOCK')",{
    seen:new Date(Date.now()+69*60000)
  });
  expect((await recon.status({actorId:'worker'})).enabled).toBe(true);
  const viewed=await recon.preview({actorId:'worker',taskId,page:1,limit:25});
  expect(viewed.pagination.total).toBe(1);
  expect(viewed.liveProviderCertified).toBe(false);
  expect(viewed.automatedLegacyClosure).toBe(false);
  expect(viewed.pageSummary.evidenceMatched).toBe(1);
  const initialReport=await recon.preflight({actorId:'worker',taskId});
  expect(initialReport.cutoverReady).toBe(false);
  expect(initialReport.liveProviderCertified).toBe(false);
  expect(initialReport.summary).toMatchObject({
    evidenceMatched:1,held:0,acknowledged:0,legacyOpen:1,legacyClosed:0
  });
  expect(initialReport.sellerSummary).toMatchObject([{
    sellerId:'s1',total:1,matched:1,held:0
  }]);
  const item=viewed.items[0];
  expect(item.status).toBe('EVIDENCE_MATCHED');
  expect(item.allowLegacyClosure).toBe(false);
  expect(item.legacySignal.source).toBe('BRAND_CENTRAL');
  const command={actorId:'reviewer',taskId,requestId:'r64-first-source-review',
    expectedRevision:viewed.taskRevision,review:{
      itemId,snapshotHash:item.snapshotHash,decision:'ACKNOWLEDGED',
      reason:'Independently reviewed the exact seller, incident and source receipt'
    }};
  await expect(recon.review({...command,actorId:'worker',requestId:id()}))
    .rejects.toHaveProperty('status',403);
  const acknowledged=await recon.review(command);
  expect(acknowledged).toMatchObject({decision:'ACKNOWLEDGED',
    legacyClosed:false,providerCertified:false});
  expect((await recon.review(command)).replayed).toBe(true);
  const afterReview=await recon.preflight({actorId:'reviewer',taskId});
  expect(afterReview.summary.acknowledged).toBe(1);
  expect(afterReview.reportHash).toBe(initialReport.reportHash);
  expect((await rows("SELECT Status FROM dbo.OosIncidents WHERE Id='oos-old-1'"))[0].Status)
    .toBe('OPEN');
  expect((await rows(
    "SELECT COUNT(*) n FROM dbo.PemsR6LegacyReconciliationReviews"))[0].n).toBe(1);
  await expect(query("UPDATE dbo.PemsR6LegacyReconciliationReviews SET Decision='HOLD'"))
    .rejects.toThrow();

  // A newer legacy report contradicts the old receipt. The saved review
  // remains immutable but cannot be silently reused for a new decision.
  reconTime.at=Date.now()+70*60000;
  await query("UPDATE dbo.OosObservations SET SourceTimestamp=@observed,"+
    "RawAvailability='OUT OF STOCK',RawQuantity=0 WHERE Id='legacy-obs'",{
    observed:new Date(Date.now()+67*60000)
  });
  const refreshed=await recon.preview({actorId:'reviewer',taskId});
  expect(refreshed.items[0].status).toBe('HOLD');
  expect(refreshed.items[0].blockers).toContain('NEWER_LEGACY_OUT_OF_STOCK');
  expect(refreshed.items[0].snapshotHash).not.toBe(item.snapshotHash);
  const afterConflict=await recon.preflight({actorId:'reviewer',taskId});
  expect(afterConflict.summary).toMatchObject({evidenceMatched:0,held:1,acknowledged:0});
  expect(afterConflict.reportHash).not.toBe(initialReport.reportHash);
  expect(afterConflict.blockerCounts.NEWER_LEGACY_OUT_OF_STOCK).toBe(1);
  await expect(recon.review({...command,requestId:'r64-old-hash'}))
    .rejects.toHaveProperty('status',409);
  await expect(recon.review({...command,requestId:'r64-false-ack',
    review:{...command.review,snapshotHash:refreshed.items[0].snapshotHash}}))
    .rejects.toHaveProperty('status',409);
  const hold=await recon.review({...command,requestId:'r64-current-hold',
    review:{...command.review,snapshotHash:refreshed.items[0].snapshotHash,
      decision:'REQUEST_REFRESH',
      reason:'A newer out of stock legacy observation requires a fresh source check'}});
  expect(hold).toMatchObject({decision:'REQUEST_REFRESH',legacyClosed:false});
  expect((await rows("SELECT Status FROM dbo.OosIncidents WHERE Id='oos-old-1'"))[0].Status)
    .toBe('OPEN');
  await query("UPDATE dbo.Users SET IsActive=0 WHERE Id='reviewer'");
  try{
    await expect(recon.review({...command,requestId:'r64-revoked-reviewer'}))
      .rejects.toHaveProperty('status',403);
  }finally{await query("UPDATE dbo.Users SET IsActive=1 WHERE Id='reviewer'");}
  process.env.TASKS_R6_RECONCILIATION_ENABLED='false';
  try{
    await expect(recon.preview({actorId:'reviewer',taskId}))
      .rejects.toHaveProperty('status',409);
  }finally{process.env.TASKS_R6_RECONCILIATION_ENABLED='true';}
 });
 test('crashed lease is reclaimed once and unavailable verification escalates without recovery',async()=>{
  const worker=verifier.makeVerificationR6(deps());
  const t=Date.now();
  const first=await worker.claim({now:new Date(t+65*60000)});
  expect(first).toBeTruthy();
  const reclaimed=await worker.claim({now:new Date(t+72*60000)});
  expect(reclaimed.Id).toBe(first.Id);
  expect(reclaimed.leaseToken).not.toBe(first.leaseToken);
  expect((await worker.finalize(first,{status:'UNAVAILABLE'})).stale).toBe(true);
  const retry=await worker.finalize(reclaimed,{
    status:'UNAVAILABLE',diagnostic:'NO_APPROVED_STOCK_PROVIDER'
  });
  expect(retry.state).toBe('RETRY');
  const third=await worker.claim({now:new Date(t+133*60000)});
  expect(third.Id).toBe(first.Id);
  const terminal=await worker.finalize(third,{
    status:'UNAVAILABLE',diagnostic:'NO_APPROVED_STOCK_PROVIDER'
  });
  expect(terminal.state).toBe('ESCALATED');
  const escalations=await rows(
    'SELECT Reason,FallbackQueue FROM dbo.PemsR6VerificationEscalations WHERE SubmissionId=@id',
    {id:third.SubmissionId});
  expect(escalations).toMatchObject([{
    Reason:'VERIFICATION_UNAVAILABLE',FallbackQueue:'OPERATIONS_ESCALATION'
  }]);
  const reviewerQueue=await service.escalationQueue({actorId:'reviewer',mode:'review'});
  expect(reviewerQueue.escalations).toHaveLength(1);
  expect(reviewerQueue.escalations[0].reason).toBe('VERIFICATION_UNAVAILABLE');
  const managerQueue=await service.escalationQueue({actorId:'admin',mode:'management'});
  expect(managerQueue.escalations).toHaveLength(1);
  await expect(service.escalationQueue({actorId:'worker',mode:'review'}))
    .rejects.toHaveProperty('status',403);
  const attempts=await rows('SELECT AttemptNumber,Decision FROM dbo.PemsR6VerificationAttempts WHERE JobId=@id ORDER BY AttemptNumber',
    {id:first.Id});
  expect(attempts).toMatchObject([
    {AttemptNumber:2,Decision:'UNVERIFIED'},
    {AttemptNumber:3,Decision:'UNVERIFIED'}
  ]);
  expect((await rows("SELECT Status FROM dbo.OosIncidents WHERE Id='oos-old-1'"))[0].Status).toBe('OPEN');
  await expect(query("UPDATE dbo.PemsR6ItemOutcomes SET State='VERIFIED',VerifiedProofId=NULL"))
    .rejects.toThrow();
  const again=await worker.finalize(third,{status:'UNAVAILABLE'});
  expect(again.stale).toBe(true);
 });
 test('clean routine monitoring creates, starts, submits and reviews without creating an incident or verification job',async()=>{
   await query("UPDATE dbo.Asins SET StockLevel=5,Availability='InStock',AvailabilityStatus='in stock',LastScrapedAt=SYSUTCDATETIME() WHERE Id='a7'");
   // Exercise the exact central R23 Create Task service, not only the R6
   // specialist endpoint. Same transaction, routing and immutable receipts.
   const creation=makeCreation(deps());
   const body={actorId:'admin',requestId:'routine-clean',expectedRevision:0,mode:'TEMPLATE',versionId:version.id,
     assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s3'],dueAtUtc:future(120),custom:null,extras:{}};
   const routes=await creation.routing({actorId:'admin',sellerIds:['s3'],versionId:version.id});
   expect(routes.routes).toEqual(expect.arrayContaining([expect.objectContaining({assigneeId:'worker',reviewerId:'reviewer'})]));
   const assigned=await creation.create(body);
   expect(assigned).toMatchObject({profileKey:'OOS_REPLENISHMENT',status:'ASSIGNED',assigneeId:'worker',reviewerId:'reviewer'});
   expect(await creation.create(body)).toMatchObject({id:assigned.id,replayed:true});
   const before=await service.detail({actorId:'worker',taskId:assigned.id});
   expect(before.monitoringMode).toBe('ROUTINE');expect(before.items).toHaveLength(0);expect(before.monitoring).toBeNull();
   let rev=(await service.command(command('ACCEPT',assigned.revision,assigned.id))).revision;
   rev=(await service.command(command('START',rev,assigned.id))).revision;
   const work=await service.detail({actorId:'worker',taskId:assigned.id});
   expect(work.items).toHaveLength(0);
   expect(work.monitoring).toMatchObject({state:'NO_REPORTED_ISSUES',requiresNote:false,totals:{eligible:1,reportedOos:0,unresolved:0,openIncidents:0}});
   const submitted=await service.command(command('SUBMIT',rev,assigned.id));
   expect(submitted).toMatchObject({status:'SUBMITTED',jobCount:0,verificationScheduled:false,businessOutcome:'NOT_CERTIFIED'});
   const review=await service.detail({actorId:'reviewer',taskId:assigned.id});
   expect(review.monitoring).toEqual(work.monitoring);
   expect((await service.review({actorId:'reviewer',taskId:assigned.id,requestId:id(),expectedRevision:submitted.revision,submissionId:submitted.submissionId,decision:'APPROVE_WORK'})).status).toBe('APPROVED');
   expect((await rows("SELECT COUNT(*) n FROM dbo.OosIncidents WHERE SellerId='s3'"))[0].n).toBe(0);
 });
 test('unlinked OOS remains unresolved and requires a follow-up note',async()=>{
   await query("UPDATE dbo.Asins SET StockLevel=0,Availability='OutOfStock',AvailabilityStatus='out of stock',LastScrapedAt=SYSUTCDATETIME() WHERE Id='a7'");
   const assigned=await service.assign({actorId:'admin',requestId:'routine-unlinked',expectedRevision:0,versionId:version.id,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s3'],dueAtUtc:future(120)});
   let rev=(await service.command(command('ACCEPT',assigned.revision,assigned.id))).revision;
   rev=(await service.command(command('START',rev,assigned.id))).revision;
   const work=await service.detail({actorId:'worker',taskId:assigned.id});
   expect(work.items).toHaveLength(0);
   expect(work.monitoring).toMatchObject({state:'FOLLOW_UP_REQUIRED',requiresNote:true,totals:{eligible:1,reportedOos:1,unlinkedOos:1}});
   expect(work.monitoring.sample[0]).toMatchObject({asin:'B000000007',stockState:'REPORTED_OOS',hasOpenIncident:false});
   await expect(service.command(command('SUBMIT',rev,assigned.id))).rejects.toHaveProperty('status',400);
   const submitted=await service.command({...command('SUBMIT',rev,assigned.id),monitoringNote:'Confirm zero stock with seller and open an incident through the approved OOS process.'});
   expect(submitted.jobCount).toBe(0);
   expect((await service.detail({actorId:'reviewer',taskId:assigned.id})).monitoringNote).toMatch(/Confirm zero stock/);
   expect((await rows("SELECT COUNT(*) n FROM dbo.OosIncidents WHERE SellerId='s3'"))[0].n).toBe(0);
 });
 test('R23 template assignment retains mixed authorized seller scope without requiring incidents for each seller',async()=>{
   const creation=makeCreation(deps());
   const body={actorId:'admin',requestId:'routine-mixed-portfolio',expectedRevision:0,mode:'TEMPLATE',versionId:version.id,
     assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1','s3'],dueAtUtc:future(120),custom:null,extras:{}};
   const assigned=await creation.create(body);
   const work=await service.detail({actorId:'worker',taskId:assigned.id});
   expect(work.sellers.map(s=>s.id).sort()).toEqual(['s1','s3']);
   expect(work.items).toHaveLength(0);
   expect(work.monitoringMode).toBe('ROUTINE');
   await expect(creation.create({...body,requestId:'routine-forbidden',sellerIds:['s2']})).rejects.toHaveProperty('status',403);
   await expect(creation.create({...body,requestId:'routine-affected-bypass',extras:{onlyAffected:true}})).rejects.toHaveProperty('status',400);
   await expect(creation.create({...body,requestId:'routine-past-due',dueAtUtc:new Date(Date.now()-60000).toISOString()})).rejects.toHaveProperty('status',400);
 });
 test('feature disabled keeps legacy OOS incidents and prior review history intact',async()=>{
  process.env.TASKS_R6_OOS_ENABLED='false';
  try{
    expect((await service.status({actorId:'admin'})).enabled).toBe(false);
    await expect(service.detail({actorId:'worker',taskId})).rejects.toHaveProperty('status',409);
  }finally{process.env.TASKS_R6_OOS_ENABLED='true';}
  expect((await rows("SELECT Id FROM dbo.OosIncidents WHERE Id='oos-old-1'"))).toHaveLength(1);
 });
 test('RS24 OOS_REPLENISHMENT: published seller-owner workflow creates one canonical recurring assignment with exact seller and supervisor scope',async()=>{
   const {acceptPortfolio}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   await acceptPortfolio({deps:deps(),studio,definition:definition(),publish:body=>service.publish({...body,verification:policyInput()}),prepare:async({q})=>{await q("INSERT dbo.Asins(Id,SellerId,AsinCode,Brand,Status,SellerPauseOwned,StockLevel,Availability,AvailabilityStatus,LastScrapedAt) VALUES('rs24-oos-asin','s1','B0RS240001','RS24','Active',0,0,'OutOfStock','out of stock',SYSUTCDATETIME()); INSERT dbo.OosIncidents(Id,SellerId,Channel,AsinCode,EpisodeKey,Status,CommunicationStatus) VALUES('rs24-oos-incident','s1','amazon.in','B0RS240001','ongoing','OPEN','PENDING')");},
     exerciseLifecycle:async({executor,taskId,revision,requestId,now,rows})=>{
       let rev=revision;
       const worker=()=>({actorId:'worker',taskId,requestId:requestId(),expectedRevision:rev});
       const detail=await executor.detail({actorId:'worker',taskId});
       expect(detail.items.some(item=>item.asin==='B0RS240001')).toBe(true);
       expect(detail.items).toHaveLength(detail.pagination.total);
       const submit=()=>({...worker(),action:'SUBMIT',...(detail.monitoringMode==='ROUTINE'?{monitoringNote:'Follow up with the seller; no physical stock recovery is certified.'}:{})});
       await expect(executor.command(submit())).rejects.toHaveProperty('status',400);
       const investigate=async note=>{
         for(const item of detail.items){
           const body={...worker(),item:{itemId:item.id,disposition:'INVESTIGATING',sourceKey:'MANUAL',note,followUpDate:now().toISOString().slice(0,10)}};
           const result=await executor.recordAction(body);
           rev=result.revision;
           expect((await executor.recordAction(body)).revision).toBe(rev);
         }
       };
       await investigate('Investigate the exact catalog incident and request a seller stock update.');
       const firstCommand=submit(),first=await executor.command(firstCommand);
       expect(first).toMatchObject({status:'SUBMITTED',businessOutcome:'NOT_CERTIFIED'});
       expect((await executor.command(firstCommand)).submissionId).toBe(first.submissionId);
       const review={actorId:'reviewer',taskId,requestId:requestId(),expectedRevision:first.revision,submissionId:first.submissionId,decision:'RETURN_REWORK',feedback:'Record a current follow-up and supporting seller response.'};
       await expect(executor.review({...review,actorId:'worker'})).rejects.toHaveProperty('status',403);
       const returned=await executor.review(review);
       expect(returned.status).toBe('REWORK');
       expect((await executor.review(review)).revision).toBe(returned.revision);
       rev=returned.revision;
       rev=(await executor.command({...worker(),action:'RESTART_REWORK'})).revision;
       await expect(executor.command(submit())).rejects.toHaveProperty('status',400);
       await investigate('New follow-up after reviewer correction; marketplace recovery is still unverified.');
       const second=await executor.command(submit());
       expect(second.submissionId).not.toBe(first.submissionId);
       const approve={actorId:'reviewer',taskId,requestId:requestId(),expectedRevision:second.revision,submissionId:second.submissionId,decision:'APPROVE_WORK'};
       await expect(executor.review({...approve,requestId:requestId(),submissionId:first.submissionId})).rejects.toHaveProperty('status',409);
       const accepted=await executor.review(approve);
       expect(accepted).toMatchObject({status:'APPROVED',businessOutcome:'NOT_CERTIFIED'});
       expect((await executor.review(approve)).revision).toBe(accepted.revision);
       expect((await rows('SELECT Status,CommunicationStatus FROM dbo.OosIncidents WHERE Id=@id',{id:'rs24-oos-incident'}))[0]).toMatchObject({Status:'OPEN',CommunicationStatus:'PENDING'});
       expect((await rows('SELECT Id FROM dbo.PemsR6OosSubmissions WHERE TaskInstanceId=@id',{id:taskId}))).toHaveLength(2);
     }});
 });

});
