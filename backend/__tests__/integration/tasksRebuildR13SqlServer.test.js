'use strict';
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const sql=require('mssql');
const core=require('../../services/tasks/coreService');
const reports=require('../../services/tasks/r13ReportService');
const policy=require('../../services/tasks/r13ReportPolicy');
const {METRICS}=require('../../services/adsCanonicalMetrics');


const names=[
 '115_tasks_replacement_foundation','116_tasks_replacement_studio',
 '117_tasks_replacement_execution','118_tasks_buy_box_workspace',
 '119_tasks_replacement_review','120_tasks_runtime_control',
 '121_tasks_canonical_contracts','122_tasks_workbook_import',
 '123_tasks_r4_management','124_tasks_business_calendars',
 '125_tasks_r5_buy_box_recovery','126_tasks_r6_oos_replenishment',
 '127_tasks_r6_oos_verification','128_tasks_r6_legacy_reconciliation',
 '129_tasks_r7_asp_reconciliation','130_tasks_r8_cases_communications',
 '131_tasks_r9_df_order_operations','132_tasks_r10_po_lifecycle','133_tasks_r11_listing_optimization','134_tasks_r12_performance_monitoring','135_tasks_r13_daily_business_reports'
];
const migrations=names.map(name=>require('../../migrations/'+name));
const suite=process.env.TASKS_R13_SQL_SMOKE==='1'?describe:describe.skip;
const uid=()=>crypto.randomUUID().replace(/-/g,'').slice(0,24);
const sources=['gms_tracker_view','asinmanager_view','adsreport_view','targets_view','gms_tracker_export','adsreport_export'];
const perms={admin:['*'],worker:['tasks_view','tasks_execute',...sources],reviewer:['tasks_view','tasks_approve',...sources]};
const security={
 globalUser:x=>x.Id==='admin',
 assertGlobal:x=>{if(x.Id!=='admin')throw Error('Global operations manager required');},
 market:v=>String(v||'').toLowerCase(),
 assertMarket:(_actor,m)=>{
   if(!['amazon.in','ajio'].includes(String(m||'').toLowerCase()))
     throw Error('Marketplace permission denied');
 }
};
const explicitSeller=(actor,seller)=>{
 if(actor.Id!=='admin'&&actor.Id!=='reviewer'&&
   !(actor.Id==='worker'&&seller==='s1'))throw Error('Current seller access revoked');
};

const reportDate='2026-11-29';
const processing=(profileKey,more={})=>({profileKey,currency:'INR',timeZone:'Asia/Kolkata',lagDays:1,cutoffLocal:'09:00',includeToday:profileKey==='GMS_DAILY_REPORT',adsSource:profileKey==='ADS_WALLET_REPORT'?'CANONICAL_ADS':'NOT_APPLICABLE',walletMaxAgeMinutes:1440,allowIncomplete:true,distributionRequired:true,materialChangePct:20,asinLimit:10,fallbackQueue:'REPORT_REVIEW',...more});
const definition=profileKey=>({schemaVersion:1,profileKey,name:profileKey==='ADS_WALLET_REPORT'?'DLY-0012 Ads wallet':'DLY-0012 GMS report',priority:'P2',source:null,description:'Daily report source evidence, independent review and manual delivery',policy:{
 assignment:{strategy:'EXPLICIT',ownerId:'admin',assigneeIds:['worker']},schedule:{frequency:'MANUAL',timeZone:'Asia/Kolkata',calendarId:'reviewed-calendar'},
 deadlines:{workingMinutes:180},sources:{mode:'MANUAL',allowedSourceKeys:['RETAILOPS_CANONICAL','MANUAL_PORTAL'],maxAgeMinutes:1440,minimumCoveragePct:0},
 evidence:{requiredKinds:['EXTERNAL_RECEIPT'],minimumCount:0},completion:{mode:'MONITORING_DISPOSITION',criteria:'Exact source reports and accountable exceptions',requiredOutputKeys:['record_daily_report']},
 review:{mode:'HUMAN',reviewerId:'reviewer',fallbackQueue:'REPORT_REVIEW'},escalation:{ownerId:'admin',fallbackQueue:'REPORT_REVIEW',afterMinutes:180}
 },activities:[{key:'record_daily_report',title:'Compose report',instructions:'Capture exact seller source and review report',required:true,outputKind:'REPORT_SECTION',dependsOn:[]}]});
async function connection(database){
 for(let i=0;i<50;i++){
   const pool=new sql.ConnectionPool({server:'127.0.0.1',port:1433,
     user:'sa',password:process.env.PEMS_TEST_SQLSERVER_PASSWORD,database,
     options:{encrypt:false,trustServerCertificate:true},
     connectionTimeout:4000,requestTimeout:90000,pool:{max:8,min:0}});
   try{await pool.connect();return pool;}catch(e){
     await pool.close().catch(()=>{});
     if(i===49)throw e;
     await new Promise(resolve=>setTimeout(resolve,650));
   }
 }
}


suite('R13 reports and wallet delivery on disposable SQL Server',()=>{
 jest.setTimeout(300000);
 let pool,master,dbName,studio,svc, tick=Date.parse('2026-11-29T12:00:00Z');
 const flags=['NODE_ENV','TASKS_R13_REPORTS_ENABLED','TASKS_TEMPLATE_STUDIO_ENABLED','TASKS_RUNTIME_CONTROL_ENABLED','TASKS_R4_MANAGEMENT_ENABLED'];
 const previous=Object.fromEntries(flags.map(k=>[k,process.env[k]]));
 const date=m=>new Date(tick+m*60000).toISOString();
 const query=(statement,params={})=>{const r=pool.request();for(const [k,v] of Object.entries(params))r.input(k,v);return r.query(statement);};
 const rows=async(s,p)=>(await query(s,p)).recordset;
 const deps=()=>({sql,getPool:async()=>pool,resolveAccessProfile:async row=>({permissions:perms[row.Id]||[]}),security,explicitSeller,clock:()=>new Date(tick)});
 const cmd=(task,action)=>({actorId:'worker',taskId:task.id,requestId:uid(),expectedRevision:task.revision,action});
 const run=async(task,action)=>{const r=await svc.command(cmd(task,action));task.revision=r.revision;return r;};
 async function assignment(profileKey,more={},correctionOfTaskId=null){
   const version=await studio.createDraft({actorId:'admin',requestId:uid(),expectedRevision:0,definition:definition(profileKey)});
   expect(version.readiness.policyComplete).toBe(true);
   const publish={actorId:'admin',versionId:version.id,requestId:uid(),expectedRevision:0,processing:processing(profileKey,more)};
   await expect(svc.publish({...publish,actorId:'worker'})).rejects.toHaveProperty('status',403);
   expect((await svc.publish(publish)).status).toBe('PUBLISHED');
   const brandConfigs=[{sellerId:'s1',walletAccountRef:profileKey==='ADS_WALLET_REPORT'?'account1':null,walletThresholdMinor:profileKey==='ADS_WALLET_REPORT'?50000:null,destinationId:'group1'}];
   const args={actorId:'admin',requestId:uid(),expectedRevision:0,versionId:version.id,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:date(300),reportDate,brandConfigs,correctionOfTaskId};
   await expect(svc.assign({...args,requestId:uid(),brandConfigs:[{...brandConfigs[0],destinationId:'foreign-group'}]})).rejects.toHaveProperty('status',403);
   const task=await svc.assign(args);expect((await svc.assign(args)).replayed).toBe(true);
   await expect(svc.assign({...args,requestId:uid()})).rejects.toHaveProperty('status',409);
   await run(task,'ACCEPT');await run(task,'START');return task;
 }
 const capture=async(task,rawAds=null)=>{const a={actorId:'worker',taskId:task.id,requestId:uid(),expectedRevision:task.revision,rawAds};const r=await svc.capture(a);task.revision=r.revision;expect((await svc.capture(a)).replayed).toBe(true);return r;};
 const wallet=async(task,evidence)=>{const r=await svc.recordWallet({actorId:'worker',taskId:task.id,sellerId:'s1',requestId:uid(),expectedRevision:task.revision,evidence});task.revision=r.revision;return r;};
 const balance=(amount,at,receipt)=>({kind:'BALANCE_OBSERVED',accountRef:'account1',observedAtUtc:at,receipt,note:'Actual manual balance observation',balanceMinor:amount});
 async function compose(task){
   const state=await svc.workspace({actorId:'worker',taskId:task.id}),item=state.brands[0];
   const input={shareSummary:'Seller report with actual source results',internalNote:'INTERNAL_RECEIPT_DO_NOT_SHARE',findings:[],actions:item.readiness.exceptions.map(flag=>({flag,ownerId:'worker',dueAtUtc:date(180),nextAction:'Investigate and verify remaining exception',conversationId:['LOW_BALANCE','RECHARGE_UNVERIFIED'].includes(flag)?'group1':null}))};
   const r=await svc.saveNarrative({actorId:'worker',taskId:task.id,sellerId:'s1',captureId:state.capture.id,requestId:uid(),expectedRevision:task.revision,input});task.revision=r.revision;
   return svc.workspace({actorId:'worker',taskId:task.id});
 }
 async function approve(task){
   const r=await run(task,'SUBMIT');expect(r.artifactCount).toBe(1);expect(r.deliveryConfirmed).toBe(false);
   const pending=await svc.workspace({actorId:'reviewer',taskId:task.id}),a=pending.brands[0].artifact;
   await expect(svc.exportArtifact({actorId:'worker',taskId:task.id,artifactId:a.id})).rejects.toHaveProperty('status',409);
   const args={actorId:'reviewer',taskId:task.id,requestId:uid(),expectedRevision:task.revision,submissionId:r.submissionId,decision:'APPROVE_WORK'};
   await expect(svc.review({...args,actorId:'worker'})).rejects.toHaveProperty('status',403);
   const review=await svc.review(args);task.revision=review.revision;expect(review.status).toBe('APPROVED');expect(review.deliveryConfirmed).toBe(false);
   return a;
 }
 beforeAll(async()=>{
   process.env.NODE_ENV='test';process.env.TASKS_R13_REPORTS_ENABLED='true';
   process.env.TASKS_TEMPLATE_STUDIO_ENABLED='true';process.env.TASKS_RUNTIME_CONTROL_ENABLED='true';process.env.TASKS_R4_MANAGEMENT_ENABLED='true';
   dbName='TasksR13_'+uid();master=await connection('master');await master.request().query('CREATE DATABASE ['+dbName+']');pool=await connection(dbName);
   await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
   await query(fs.readFileSync(path.join(__dirname,'../fixtures/tasksReplacementPhase1.sql'),'utf8'));
   await query("CREATE TABLE dbo.OosIncidents(Id varchar(50) PRIMARY KEY,SellerId varchar(50),Channel varchar(30),AsinCode varchar(50),EpisodeKey varchar(100),Status varchar(20))");
   await query("ALTER TABLE dbo.Asins ADD Sku nvarchar(150) NULL,ParentAsin nvarchar(100) NULL,Title nvarchar(500) NULL,Rating decimal(4,2) NULL,Availability nvarchar(200) NULL,AvailabilityStatus nvarchar(200) NULL,StockLevel nvarchar(200) NULL,CurrentPrice decimal(18,2) NULL,BuyBoxWin bit NULL,PriceDispute bit NULL,LastScrapedAt datetime2(3) NULL");
   await query("UPDATE dbo.Asins SET AsinCode='B000000001',Sku='SKU1',Title='Item 1',Rating=3.8,LastScrapedAt=SYSUTCDATETIME() WHERE Id='a1';UPDATE dbo.Asins SET AsinCode='B000000002',Sku='FOREIGN' WHERE Id='a2';"+
     "INSERT dbo.Asins(Id,SellerId,AsinCode,Brand,Status,SellerPauseOwned,Sku,Title,Rating,LastScrapedAt) VALUES"+
     "('a11','s1','B000000011','Brand','Active',0,'SKU11','Item 11',4.5,SYSUTCDATETIME()),"+
     "('a12','s1','B000000012','Brand','Active',0,'SKU12','Item 12',4.5,SYSUTCDATETIME()),"+
     "('a13','s1','B000000013','Brand','Active',0,'SKU13','No source facts',4.5,SYSUTCDATETIME()),"+
     "('a14','s1','B000000014','Other','Active',0,'SKU14','Observed zero',4.5,SYSUTCDATETIME())");
   for(const m of migrations){await m.up(pool,sql);await m.up(pool,sql);}
   await query("CREATE TABLE dbo.SchemaMigrations(Id varchar(50) PRIMARY KEY,Name nvarchar(200) NOT NULL)");
   for(const n of names)await query('INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)',{id:n.slice(0,3),name:n+'.js'});
   await query("CREATE TABLE dbo.GmsDailyPerformance(Id varchar(50) PRIMARY KEY,Asin nvarchar(100),SellerId varchar(50),[Date] date,OrderedRevenue decimal(18,2),OrderedUnits int,ShippedRevenue decimal(18,2),CustomerReturns int)");
   await query("INSERT dbo.GmsDailyPerformance VALUES "+
     "('g1','B000000001','s1','2026-11-28',60,6,50,0),('g2','B000000011','s1','2026-11-28',30,3,20,0),('g3','B000000012','s1','2026-11-28',10,1,10,0),('g4','B000000014','s1','2026-11-28',0,0,0,0),"+
     "('g5','B000000001','s1','2026-11-27',100,10,90,0),('g6','B000000011','s1','2026-11-27',20,2,20,0),('g7','B000000012','s1','2026-11-27',10,1,10,0),('g8','B000000014','s1','2026-11-27',0,0,0,0),"+
     "('foreign','B000000002','s2','2026-11-28',999999,999,999999,0)");
   await query("ALTER TABLE dbo.GmsDailyPerformance ADD Brand nvarchar(255) NULL,StoreCode nvarchar(100) NULL,ReportProductTitle nvarchar(500) NULL,ShippedCOGS decimal(18,2) NULL,ShippedUnits int NULL");
   await query("UPDATE dbo.GmsDailyPerformance SET Brand='Brand',StoreCode='store1',ReportProductTitle='Item',ShippedCOGS=10,ShippedUnits=OrderedUnits");
   // Complete daily coverage for one canonical ASIN across current/prior-year MTD and seven-day windows.
   await query("WITH n AS(SELECT 1 d UNION ALL SELECT d+1 FROM n WHERE d<28) INSERT dbo.GmsDailyPerformance(Id,Asin,SellerId,[Date],OrderedRevenue,OrderedUnits,ShippedRevenue,CustomerReturns,Brand,StoreCode,ReportProductTitle,ShippedCOGS,ShippedUnits) SELECT CONCAT('daily-',d),'B000000001','s1',DATEFROMPARTS(2026,11,d),100,2,80,0,'Brand','store1','Item 1',20,1 FROM n WHERE d<=26 OPTION(MAXRECURSION 30);WITH n AS(SELECT 1 d UNION ALL SELECT d+1 FROM n WHERE d<28) INSERT dbo.GmsDailyPerformance(Id,Asin,SellerId,[Date],OrderedRevenue,OrderedUnits,ShippedRevenue,CustomerReturns,Brand,StoreCode,ReportProductTitle,ShippedCOGS,ShippedUnits) SELECT CONCAT('prior-',d),'B000000001','s1',DATEFROMPARTS(2025,11,d),50,1,40,0,'Brand','store1','Item 1',10,1 FROM n OPTION(MAXRECURSION 30)");
   const columns=[...new Set(Object.values(METRICS))].map(name=>'['+name+'] decimal(28,10) NULL').join(',');
   await query("CREATE TABLE dbo.AdsProductDailyFacts(SellerId varchar(50),Marketplace varchar(50),Currency char(3),ReportType varchar(20),Asin nvarchar(100),[Date] date,"+columns+")");
   await query("INSERT dbo.AdsProductDailyFacts(SellerId,Marketplace,Currency,ReportType,Asin,[Date],AdSpend,AdSales,TotalSales,Orders,Clicks,Impressions) VALUES ('s1','amazon.in','INR','daily','B000000001','2026-11-28',10,50,60,5,20,200),('s1','amazon.in','INR','daily','B000000011','2026-11-28',0,0,30,0,0,0),('s2','amazon.in','INR','daily','B000000002','2026-11-28',99999,99999,99999,99,99,99)");
   await query("CREATE TABLE dbo.GmsTargets(Id varchar(50) PRIMARY KEY,SellerId varchar(50),GoalType varchar(20),TargetType varchar(20),[Year] int,[Month] int,TotalTargetValue decimal(18,2));CREATE TABLE dbo.GmsTargetBreakdowns(Id varchar(50) PRIMARY KEY,TargetId varchar(50),PeriodType varchar(20),SpecificDate date,TargetValue decimal(18,2));INSERT dbo.GmsTargets VALUES('target1','s1','GMS','MONTHLY',2026,11,3000);INSERT dbo.GmsTargetBreakdowns VALUES('day1','target1','DAY','2026-11-28',125)");
   await query("ALTER TABLE dbo.GmsTargetBreakdowns ADD PeriodValue int NULL");
   await query("INSERT dbo.OosIncidents VALUES('open-oos','s1','amazon.in','B000000001','ongoing','OPEN')");
   await query("INSERT dbo.PemsR8Conversations(Id,SellerId,Marketplace,SourceAccountId,ExternalThreadId,ContactLabel,Channel,Category,Subject,OwnerId,ReceivedAtUtc,ResponseDueAtUtc,Status,NextAction,NextFollowUpAtUtc,SourceReceipt,SourceKey,CreatedBy) VALUES ('group1','s1','amazon.in','messaging-account','seller-group-one','Reviewed seller group','WHATSAPP','ADS','Report sharing','worker','2026-11-29T06:00:00','2026-11-29T07:00:00','OPEN','Review seller report','2026-12-04T12:00:00','group-evidence','MANUAL_CONTACT','worker'),('foreign-group','s2','amazon.in','foreign-account','foreign-thread','Foreign group','WHATSAPP','ADS','Report sharing','worker','2026-11-29T06:00:00','2026-11-29T07:00:00','OPEN','Review seller report','2026-12-04T12:00:00','foreign-evidence','MANUAL_CONTACT','worker')");

   studio=core.makeCore(deps());svc=reports.makeReportR13(deps());
 });
 afterAll(async()=>{
   for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
   await pool?.close();if(master){await master.request().query('ALTER DATABASE ['+dbName+'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;DROP DATABASE ['+dbName+']');await master.close();}
 });

 test('migration 135 replays and preserves prior task history',async()=>{
   expect((await rows("SELECT Id FROM dbo.PemsTaskInstances WHERE Id='old'"))).toHaveLength(1);
   expect((await rows("SELECT COUNT(*) n FROM dbo.PemsR13Assignments"))[0].n).toBe(0);
   expect((await svc.status({actorId:'worker'})).automatedDistribution).toBe(false);
   const destinations=await svc.destinations({actorId:'admin',sellerId:'s1'});
   expect(destinations.destinations.map(x=>x.id)).toEqual(['group1']);
 });
 test('Ads wallet report: source scope, real zero, recharge claim, sealed package and delivery retry',async()=>{
   const task=await assignment('ADS_WALLET_REPORT');
   await capture(task);
   let view=await svc.workspace({actorId:'worker',taskId:task.id});
   expect(view.brands[0].source.data.ads.totals).toMatchObject({spend:'10',sales:'50',totalSales:'90'});
   expect(view.brands[0].wallet.balanceMinor).toBeNull();
   await expect(svc.command(cmd(task,'SUBMIT'))).rejects.toHaveProperty('status',400);
   await wallet(task,balance(0,'2026-11-29T10:30:00Z','balance-1'));
   expect((await svc.workspace({actorId:'worker',taskId:task.id})).brands[0].wallet.status).toBe('LOW_BALANCE');
   await wallet(task,{kind:'RECHARGE_CLAIMED',accountRef:'account1',observedAtUtc:'2026-11-29T11:00:00Z',receipt:'claim-1',note:'Seller claimed a recharge',rechargeMinor:80000,conversationId:'group1'});
   view=await svc.workspace({actorId:'worker',taskId:task.id});expect(view.brands[0].wallet.status).toBe('RECHARGE_UNVERIFIED');expect(view.brands[0].wallet.balanceMinor).toBe(0);
   await wallet(task,balance(80000,'2026-11-29T11:30:00Z','balance-2'));
   view=await compose(task);expect(view.readiness.complete).toBe(true);expect(view.brands[0].wallet.recharge.state).toBe('LATER_BALANCE_OBSERVED');
   const artifact=await approve(task);
   const exportResult=await svc.exportArtifact({actorId:'worker',taskId:task.id,artifactId:artifact.id});
   expect(exportResult.artifactHash).toBe(policy.bytesHash(exportResult.html));expect(exportResult.html).not.toContain('INTERNAL_RECEIPT_DO_NOT_SHARE');expect(exportResult.html).not.toContain('foreign-thread');
   expect((await svc.workspace({actorId:'worker',taskId:task.id})).distribution.status).toBe('PENDING_DELIVERY');
   const approval=(await rows("SELECT ReviewedAtUtc FROM dbo.PemsR13Reviews WHERE TaskInstanceId=@task",{task:task.id}))[0].ReviewedAtUtc;
   const start=new Date(approval).getTime();tick=Math.max(tick,start+120000);
   let seq=0;
   const delivery=(kind,receipt,seconds,destinationId='group1')=>({actorId:'worker',taskId:task.id,artifactId:artifact.id,requestId:uid(),expectedRevision:seq,evidence:{kind,receipt,note:'Actual delivery evidence',artifactHash:artifact.hash,destinationId,occurredAtUtc:new Date(start+seconds*1000).toISOString()}});
   await expect(svc.recordDelivery(delivery('CONFIRMED_MANUAL','fake',10))).rejects.toHaveProperty('status',400);
   await expect(svc.recordDelivery(delivery('ATTEMPTED','foreign',10,'foreign-group'))).rejects.toHaveProperty('status',400);
   const send=delivery('ATTEMPTED','send1',10);let result=await svc.recordDelivery(send);seq=result.sequence;expect((await svc.recordDelivery(send)).replayed).toBe(true);
   result=await svc.recordDelivery(delivery('FAILED','failed1',20));seq=result.sequence;
   expect((await svc.workspace({actorId:'worker',taskId:task.id})).brands[0].deliveryState).toBe('FAILED');
   result=await svc.recordDelivery(delivery('ATTEMPTED','send2',30));seq=result.sequence;
   result=await svc.recordDelivery(delivery('CONFIRMED_MANUAL','confirmed2',40));seq=result.sequence;
   view=await svc.workspace({actorId:'worker',taskId:task.id});expect(view.distribution.status).toBe('MANUAL_DELIVERY_CONFIRMED');expect(view.distribution.confirmed).toBe(1);
   expect(view.task.revision).toBe(task.revision);expect(view.brands[0].delivery).toHaveLength(4);
   await expect(query("UPDATE dbo.PemsR13Artifacts SET Html='changed'")).rejects.toThrow();
 });
 test('GMS variant coexists on the same report date; exact monthly target, rework and source permission checks',async()=>{
   const task=await assignment('GMS_DAILY_REPORT');
   const first=await capture(task);let view=await svc.workspace({actorId:'worker',taskId:task.id}),s=view.brands[0].source.data;
   expect(s.periods.yesterday.period.from).toBe('2026-11-28');expect(s.periods.yesterday.metrics.orderedRevenue).toBe('100');expect(s.periods.yesterday.metrics.shippedRevenue).toBe('80');
   expect(s.periods.today.status).toBe('PARTIAL_DAY');expect(s.target.status).toBe('COMPARABLE');expect(s.target.targetId).toBe('target1');expect(s.target.pacingStatus).toBe('NOT_CONFIGURED');
   expect(s.comparisons.mtdYear.status).toBe('COMPARABLE_OBSERVED_DAYS');
   await compose(task);
   const second=await capture(task);expect(second.captureId).not.toBe(first.captureId);
   view=await svc.workspace({actorId:'worker',taskId:task.id});expect(view.brands[0].narrativeCurrent).toBe(false);
   await expect(svc.command(cmd(task,'SUBMIT'))).rejects.toHaveProperty('status',400);
   await compose(task);const a=await approve(task);
   const exported=await svc.exportArtifact({actorId:'worker',taskId:task.id,artifactId:a.id});expect(exported.html).toContain('GMS Daily Business Report');expect(exported.html).not.toContain('Ads wallet observation');
   const saved=perms.worker;perms.worker=saved.filter(x=>x!=='targets_view');try{await expect(svc.workspace({actorId:'worker',taskId:task.id})).rejects.toHaveProperty('status',403);}finally{perms.worker=saved;}
   const correction=await assignment('GMS_DAILY_REPORT',{},task.id);
   await capture(correction);await compose(correction);await approve(correction);
   await expect(svc.exportArtifact({actorId:'worker',taskId:task.id,artifactId:a.id})).rejects.toHaveProperty('status',409);
   expect((await svc.workspace({actorId:'worker',taskId:task.id})).distribution.status).toBe('SUPERSEDED');
   expect((await rows("SELECT COUNT(*) n FROM dbo.PemsR13Assignments WHERE ReportDate='2026-11-29'"))[0].n).toBe(3);
 });
 async function generatedReport(context,ads){
   const {executor,taskId,now,advanceMinutes,rows}=context;
   const {exerciseGeneratedLifecycle}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   const [{day}]=await rows('SELECT CONVERT(char(10),DATEADD(day,-1,ReportDate),23) day FROM dbo.PemsR13Assignments WHERE TaskInstanceId=@id',{id:taskId});
   // Store actual source rows for the dynamically scheduled reporting period.
   if(!(await rows("SELECT Id FROM dbo.GmsDailyPerformance WHERE SellerId='s1' AND [Date]=@day AND Asin='B000000001'",{day})).length){
    await query("INSERT dbo.GmsDailyPerformance(Id,Asin,SellerId,[Date],OrderedRevenue,OrderedUnits,ShippedRevenue,CustomerReturns,Brand,StoreCode,ReportProductTitle,ShippedCOGS,ShippedUnits) VALUES(@id,'B000000001','s1',@day,100,2,80,0,'Brand','store1','Item 1',20,1)",{id:uid(),day});
   }
   if(ads&&!(await rows("SELECT SellerId FROM dbo.AdsProductDailyFacts WHERE SellerId='s1' AND [Date]=@day",{day})).length){
    await query("INSERT dbo.AdsProductDailyFacts(SellerId,Marketplace,Currency,ReportType,Asin,[Date],AdSpend,AdSales,TotalSales,Orders,Clicks,Impressions) VALUES('s1','amazon.in','INR','daily','B000000001',@day,10,50,100,1,20,200)",{day});
   }
   const future=minutes=>new Date(now().getTime()+minutes*60000).toISOString();
   const result=await exerciseGeneratedLifecycle(context,async({write,round})=>{
    if(round===2)advanceMinutes(1);
    const capture=await write('capture',{rawAds:null});
    if(ads)await write('recordWallet',{sellerId:'s1',evidence:balance(80000,future(-1),'rs26-wallet-'+round)});
    const state=await executor.workspace({actorId:'worker',taskId}),item=state.brands[0];
    expect(state.brands).toHaveLength(1);
    const input={shareSummary:'Reviewed captured seller report, pass '+round,internalNote:'INTERNAL_RECEIPT_DO_NOT_SHARE',findings:[],
     actions:item.readiness.exceptions.map(flag=>({flag,ownerId:'worker',dueAtUtc:future(180),nextAction:'Investigate and verify remaining exception',conversationId:['LOW_BALANCE','RECHARGE_UNVERIFIED'].includes(flag)?'group1':null}))};
    await write('saveNarrative',{sellerId:'s1',captureId:capture.captureId,input});
    expect((await executor.workspace({actorId:'worker',taskId})).readiness.complete).toBe(true);
   });
   expect(result.second.artifactCount).toBe(1);expect(result.second.deliveryConfirmed).toBe(false);
   expect(result.approved.deliveryConfirmed).toBe(false);
   const approved=await executor.workspace({actorId:'worker',taskId});
   expect(approved.distribution.status).toBe('PENDING_DELIVERY');
   const exported=await executor.exportArtifact({actorId:'worker',taskId,artifactId:approved.brands[0].artifact.id});
   expect(exported.html).not.toContain('INTERNAL_RECEIPT_DO_NOT_SHARE');
 }
 test('RS24 ADS_WALLET_REPORT: published seller-owner workflow creates one canonical recurring assignment with exact seller and supervisor scope',async()=>{
   const {acceptPortfolio}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   await acceptPortfolio({deps:deps(),studio,definition:definition('ADS_WALLET_REPORT'),publish:body=>svc.publish({...body,processing:processing('ADS_WALLET_REPORT')}),reportSettings:[{sellerId:'s1',destinationId:'group1',walletAccountRef:'account1',walletThresholdMinor:50000}],exerciseLifecycle:context=>generatedReport(context,true)});
 });

 test('RS24 GMS_DAILY_REPORT: published seller-owner workflow creates one canonical recurring assignment with exact seller and supervisor scope',async()=>{
   const {acceptPortfolio}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   await acceptPortfolio({deps:deps(),studio,definition:definition('GMS_DAILY_REPORT'),publish:body=>svc.publish({...body,processing:processing('GMS_DAILY_REPORT')}),reportSettings:[{sellerId:'s1',destinationId:'group1'}],exerciseLifecycle:context=>generatedReport(context,false)});
 });

});
