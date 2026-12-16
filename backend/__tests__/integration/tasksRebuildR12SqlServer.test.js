'use strict';
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const sql=require('mssql');
const core=require('../../services/tasks/coreService');
const performance=require('../../services/tasks/r12PerformanceService');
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
 '131_tasks_r9_df_order_operations','132_tasks_r10_po_lifecycle','133_tasks_r11_listing_optimization','134_tasks_r12_performance_monitoring'
];
const migrations=names.map(name=>require('../../migrations/'+name));
const suite=process.env.TASKS_R12_SQL_SMOKE==='1'?describe:describe.skip;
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

const processing=(more={})=>({currency:'INR',rankMetric:'orderedRevenue',cohortPercent:80,declinePercent:10,ratingThreshold:4,maxCatalogAgeMinutes:1440,maxRangeDays:31,maxCatalogItems:100,includeAds:true,includeTargets:true,allowMissingTarget:true,manualChecks:[],fallbackQueue:'PERFORMANCE_REVIEW',...more});
const definition=profileKey=>({schemaVersion:1,profileKey,name:profileKey==='TOP_ASIN_MONITORING'?'DLY-001 Top ASIN':'DLY-0011 GMS analysis',priority:profileKey==='TOP_ASIN_MONITORING'?'P1':'P3',source:null,description:'Exact source performance observations and accountable findings',policy:{
 assignment:{strategy:'EXPLICIT',ownerId:'admin',assigneeIds:['worker']},
 schedule:{frequency:'MANUAL',timeZone:'Asia/Kolkata',calendarId:'reviewed-calendar'},
 deadlines:{workingMinutes:180},sources:{mode:'MANUAL',allowedSourceKeys:['RETAILOPS_CANONICAL','MANUAL_PORTAL'],maxAgeMinutes:1440,minimumCoveragePct:0},
 evidence:{requiredKinds:['EXTERNAL_RECEIPT'],minimumCount:0},completion:{mode:'MONITORING_DISPOSITION',criteria:'Exact reviewed population and accountable findings',requiredOutputKeys:['record_performance']},
 review:{mode:'HUMAN',reviewerId:'reviewer',fallbackQueue:'PERFORMANCE_REVIEW'},escalation:{ownerId:'admin',fallbackQueue:'PERFORMANCE_REVIEW',afterMinutes:180}
 },activities:[{key:'record_performance',title:'Record monitoring evidence',instructions:'Review pinned canonical source and actual findings',required:true,outputKind:'REPORT_SECTION',dependsOn:[]}]});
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


suite('R12 source-backed performance and Top ASIN monitoring on disposable SQL Server',()=>{
 jest.setTimeout(300000);
 let pool,master,dbName,studio,svc;
 const tick=Date.parse('2026-12-03T12:00:00Z');
 const flags=['NODE_ENV','TASKS_R12_PERFORMANCE_ENABLED','TASKS_TEMPLATE_STUDIO_ENABLED','TASKS_RUNTIME_CONTROL_ENABLED','TASKS_R4_MANAGEMENT_ENABLED'];
 const previous=Object.fromEntries(flags.map(k=>[k,process.env[k]]));
 const date=m=>new Date(tick+m*60000).toISOString();
 const query=(statement,params={})=>{const r=pool.request();for(const [k,v] of Object.entries(params))r.input(k,v);return r.query(statement);};
 const rows=async(s,p)=>(await query(s,p)).recordset;
 const deps=()=>({sql,getPool:async()=>pool,resolveAccessProfile:async row=>({permissions:perms[row.Id]||[]}),security,explicitSeller,clock:()=>new Date(tick)});
 const cmd=(task,action)=>({actorId:'worker',taskId:task.id,requestId:uid(),expectedRevision:task.revision,action});
 const run=async(task,action)=>{task.revision=(await svc.command(cmd(task,action))).revision;};
 const period={startDate:'2026-11-28',endDate:'2026-11-28'};
 const capture=async(task,p=period)=>{
   const b={actorId:'worker',taskId:task.id,requestId:uid(),expectedRevision:task.revision,period:p};
   const r=await svc.capture(b);task.revision=r.revision;expect((await svc.capture(b)).replayed).toBe(true);return r;
 };
 async function assignment(profileKey,config=processing()){
   const version=await studio.createDraft({actorId:'admin',requestId:uid(),expectedRevision:0,definition:definition(profileKey)});
   expect(version.readiness.policyComplete).toBe(true);
   const publish={actorId:'admin',versionId:version.id,requestId:uid(),expectedRevision:0,processing:config};
   await expect(svc.publish({...publish,actorId:'worker'})).rejects.toHaveProperty('status',403);
   expect((await svc.publish(publish)).status).toBe('PUBLISHED');expect((await svc.publish(publish)).replayed).toBe(true);
   const args={actorId:'admin',requestId:uid(),expectedRevision:0,versionId:version.id,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:date(300)};
   const task=await svc.assign(args);
   expect((await svc.assign(args)).replayed).toBe(true);
   await expect(svc.assign({...args,requestId:uid(),sellerIds:['s2']})).rejects.toHaveProperty('status',403);
   await run(task,'ACCEPT');await run(task,'START');return task;
 }
 const decide=async(task,snapshotId,decisions)=>{
   const args={actorId:'worker',taskId:task.id,requestId:uid(),expectedRevision:task.revision,snapshotId,decisions};
   const r=await svc.decide(args);task.revision=r.revision;expect((await svc.decide(args)).replayed).toBe(true);return r;
 };
 const decisionFor=x=>{
   const r=x.data,base={subjectKey:r.subjectKey,disposition:'NO_ACTION',note:'Reviewed actual captured source and coverage',manualChecks:[],findings:[]};
   if(!r.flags.length)return base;
   const issue=r.issueRefs.find(i=>i.kind==='OOS');
   return {...base,disposition:issue?'LINK_EXISTING':'FOLLOW_UP',ownerId:'worker',dueAtUtc:date(180),nextAction:'Investigate recorded source condition and document next evidence',...(issue?{linkedIssue:{kind:issue.kind,id:issue.id}}:{})};
 };
 beforeAll(async()=>{
   process.env.NODE_ENV='test';process.env.TASKS_R12_PERFORMANCE_ENABLED='true';
   process.env.TASKS_TEMPLATE_STUDIO_ENABLED='true';process.env.TASKS_RUNTIME_CONTROL_ENABLED='true';process.env.TASKS_R4_MANAGEMENT_ENABLED='true';
   dbName='TasksR12_'+uid();master=await connection('master');await master.request().query('CREATE DATABASE ['+dbName+']');pool=await connection(dbName);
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
   const columns=[...new Set(Object.values(METRICS))].map(name=>'['+name+'] decimal(28,10) NULL').join(',');
   await query("CREATE TABLE dbo.AdsProductDailyFacts(SellerId varchar(50),Marketplace varchar(50),Currency char(3),ReportType varchar(20),Asin nvarchar(100),[Date] date,"+columns+")");
   await query("INSERT dbo.AdsProductDailyFacts(SellerId,Marketplace,Currency,ReportType,Asin,[Date],AdSpend,AdSales,TotalSales,Orders,Clicks,Impressions) VALUES ('s1','amazon.in','INR','daily','B000000001','2026-11-28',10,50,60,5,20,200),('s1','amazon.in','INR','daily','B000000011','2026-11-28',0,0,30,0,0,0),('s2','amazon.in','INR','daily','B000000002','2026-11-28',99999,99999,99999,99,99,99)");
   await query("CREATE TABLE dbo.GmsTargets(Id varchar(50) PRIMARY KEY,SellerId varchar(50),GoalType varchar(20),TargetType varchar(20),[Year] int,[Month] int,TotalTargetValue decimal(18,2));CREATE TABLE dbo.GmsTargetBreakdowns(Id varchar(50) PRIMARY KEY,TargetId varchar(50),PeriodType varchar(20),SpecificDate date,TargetValue decimal(18,2));INSERT dbo.GmsTargets VALUES('target1','s1','GMS','MONTHLY',2026,11,3000);INSERT dbo.GmsTargetBreakdowns VALUES('day1','target1','DAY','2026-11-28',125)");
   await query("INSERT dbo.OosIncidents VALUES('open-oos','s1','amazon.in','B000000001','ongoing','OPEN')");
   studio=core.makeCore(deps());svc=performance.makePerformanceR12(deps());
 });
 afterAll(async()=>{
   for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
   await pool?.close();if(master){await master.request().query('ALTER DATABASE ['+dbName+'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;DROP DATABASE ['+dbName+']');await master.close();}
 });
 test('migration 134 replays and preserves prior task records',async()=>{
   expect((await rows("SELECT Id FROM dbo.PemsTaskInstances WHERE Id='old'"))).toHaveLength(1);
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR12Snapshots'))[0].n).toBe(0);
   expect((await svc.status({actorId:'worker'})).createsCorrectiveTasks).toBe(false);
 });
 test('Top ASIN snapshot reuses real canonical sources, retains all eligible rows and seals exact decisions',async()=>{
   const task=await assignment('TOP_ASIN_MONITORING'),captured=await capture(task);
   expect(captured.items).toBe(6);
   const result=await svc.workspace({actorId:'worker',taskId:task.id,limit:25});
   expect(result.snapshot.meta.window.previous).toMatchObject({from:'2026-11-27',to:'2026-11-27',days:1});
   expect(result.snapshot.meta.cohorts[0]).toMatchObject({eligibleItems:5,priorityItems:2,unknownItems:1,nonPositiveItems:1,priorityContributionPct:'90'});
   expect(result.rows.every(x=>x.data.sellerId==='s1')).toBe(true);
   const seller=result.rows.find(x=>x.data.kind==='SELLER').data;
   expect(seller.gms.currentRevenue).toBe('100');
   expect(seller.target).toMatchObject({status:'COMPARABLE',basis:'EXPLICIT_DAILY_TARGET_BREAKDOWNS',actual:100,attainmentPct:80,selectedBreakdownIds:['day1']});
   const first=result.rows.find(x=>x.data.catalogId==='a1').data;
   expect(first.gms.revenueChangePct).toBe(-40);expect(first.flags).toEqual(expect.arrayContaining(['RATING_BELOW_4','GMS_MATERIAL_DECLINE','EXISTING_ISSUE']));
   expect(first.ads.totals).toMatchObject({spend:'10',sales:'50',totalSales:'60'});
   expect(first.ads.ratios.acos.value).toBe('20');expect(first.issueRefs).toContainEqual({kind:'OOS',id:'open-oos',state:'OPEN'});
   expect(result.rows.find(x=>x.data.catalogId==='a13').data.gms.currentRevenue).toBeNull();
   expect(result.rows.find(x=>x.data.catalogId==='a14').data.gms.currentRevenue).toBe('0');
   const page=await svc.workspace({actorId:'worker',taskId:task.id,filter:'PRIORITY',page:1,limit:1});
   expect(page.pagination.total).toBe(2);expect(page.rows).toHaveLength(1);expect(page.rows[0].data.cohort.rank).toBe(1);
   await expect(svc.workspace({actorId:'worker',taskId:task.id,sellerId:'s2'})).rejects.toHaveProperty('status',403);
   await expect(svc.command(cmd(task,'SUBMIT'))).rejects.toHaveProperty('status',400);
   await expect(decide(task,captured.snapshotId,[{...decisionFor(result.rows.find(x=>x.data.catalogId==='a1')),linkedIssue:{kind:'OOS',id:'foreign'}}])).rejects.toHaveProperty('status',400);
   await decide(task,captured.snapshotId,result.rows.map(decisionFor));
   const seal=await svc.command(cmd(task,'SUBMIT'));task.revision=seal.revision;
   const sealed=await svc.workspace({actorId:'reviewer',taskId:task.id,sealed:true});
   expect(sealed.submission.id).toBe(seal.submissionId);expect(sealed.disposition.complete).toBe(true);
   const exported=await svc.exportSnapshot({actorId:'reviewer',taskId:task.id,snapshotId:captured.snapshotId,sealed:true});
   expect(exported.rows).toHaveLength(6);expect(exported.submission.decisions).toHaveLength(6);
   const review={taskId:task.id,requestId:uid(),expectedRevision:task.revision,submissionId:seal.submissionId,decision:'APPROVE_WORK'};
   await expect(svc.review({...review,actorId:'worker'})).rejects.toHaveProperty('status',403);
   const approved=await svc.review({...review,actorId:'reviewer'});expect(approved).toMatchObject({status:'APPROVED',independentlyVerified:false});
   expect((await rows("SELECT COUNT(*) n FROM dbo.OosIncidents WHERE Id='open-oos' AND Status='OPEN'"))[0].n).toBe(1);
   await expect(query("UPDATE dbo.PemsR12Rows SET FlagCount=0")).rejects.toThrow();
 });
 test('GMS analysis refuses missing required target coverage and enforces current financial permissions',async()=>{
   const task=await assignment('GMS_ANALYSIS',processing({includeAds:false,allowMissingTarget:false}));
   const captured=await capture(task,{startDate:'2026-11-27',endDate:'2026-11-27'});
   const state=await svc.workspace({actorId:'worker',taskId:task.id});
   const seller=state.rows.find(x=>x.data.kind==='SELLER').data;
   expect(seller.target.status).toBe('MISSING_DAILY_TARGET_COVERAGE');expect(seller.target.attainmentPct).toBeNull();
   await decide(task,captured.snapshotId,state.rows.map(decisionFor));
   expect((await svc.workspace({actorId:'worker',taskId:task.id})).disposition.targetBlocked).toBe(1);
   await expect(svc.command(cmd(task,'SUBMIT'))).rejects.toHaveProperty('status',400);
   const saved=perms.worker;perms.worker=saved.filter(x=>x!=='gms_tracker_view');
   try{await expect(svc.workspace({actorId:'worker',taskId:task.id})).rejects.toHaveProperty('status',403);}finally{perms.worker=saved;}
   const prior=await capture(task);
   expect(prior.snapshotId).not.toBe(captured.snapshotId);
   const historical=await svc.workspace({actorId:'worker',taskId:task.id,snapshotId:captured.snapshotId});
   expect(historical.snapshot.latest).toBe(false);
   await expect(decide(task,captured.snapshotId,[decisionFor(historical.rows[0])])).rejects.toHaveProperty('status',409);
 });
 async function generatedMonitoring(context){
   const {executor,taskId,now,rows}=context;
   // This scheduler uses actual UserSellers memberships. The fixture worker
   // owns both active Amazon sellers, unlike the earlier manually scoped task.
   const assigned=(await rows('SELECT SellerId FROM dbo.PemsTaskBrands WHERE TaskInstanceId=@id ORDER BY SellerId',{id:taskId})).map(row=>row.SellerId);
   expect(assigned).toEqual(['s1','s2']);
   const {exerciseGeneratedLifecycle}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   const result=await exerciseGeneratedLifecycle(context,async({write,round})=>{
    const captured=await write('capture',{period});
    const view=await executor.workspace({actorId:'worker',taskId,limit:25});
    expect(view.rows.length).toBeGreaterThan(0);
    expect([...new Set(view.rows.map(x=>x.data.sellerId))].sort()).toEqual(assigned);
    await expect(executor.workspace({actorId:'worker',taskId,sellerId:'ajio'})).rejects.toHaveProperty('status',403);
    if(round===1){
     // Revoking any seller in a grouped task must revoke its entire detail.
     await query("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2'");
     try{await expect(executor.workspace({actorId:'worker',taskId})).rejects.toHaveProperty('status',403);}
     finally{await query("INSERT dbo.UserSellers VALUES('worker','s2')");}
    }
    await write('decide',{snapshotId:captured.snapshotId,decisions:view.rows.map(row=>{
     const decision=decisionFor(row);
     return {...decision,note:'Reviewed generated task source evidence, pass '+round,...(decision.dueAtUtc&&{dueAtUtc:new Date(now().getTime()+180*60000).toISOString()})};
    })});
   });
   expect(result.second.businessRecoveryCertified).toBe(false);
   expect(result.approved.independentlyVerified).toBe(false);
   const sealed=await executor.workspace({actorId:'reviewer',taskId,sealed:true});
   expect(sealed.submission.id).toBe(result.second.submissionId);
 }
 test('RS24 TOP_ASIN_MONITORING: published seller-owner workflow creates one canonical recurring assignment with exact seller and supervisor scope',async()=>{
   const {acceptPortfolio}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   await acceptPortfolio({deps:deps(),studio,definition:definition('TOP_ASIN_MONITORING'),publish:body=>svc.publish({...body,processing:processing()}),exerciseLifecycle:generatedMonitoring});
 });

 test('RS24 GMS_ANALYSIS: published seller-owner workflow creates one canonical recurring assignment with exact seller and supervisor scope',async()=>{
   const {acceptPortfolio}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   await acceptPortfolio({deps:deps(),studio,definition:definition('GMS_ANALYSIS'),publish:body=>svc.publish({...body,processing:processing()}),exerciseLifecycle:generatedMonitoring});
 });

});
