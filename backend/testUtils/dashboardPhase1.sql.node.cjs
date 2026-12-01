'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
test('Dashboard SQL: seller ownership, duplicate catalog protection, exact cents and unknown observations',{skip:process.env.ADS_SQL_SMOKE!=='1',timeout:240000},async()=>{
 const sql=require(process.env.ADS_TEST_MSSQL_MODULE||'mssql');
 const cfg={server:'127.0.0.1',user:'sa',password:process.env.ADS_TEST_SQL_PASSWORD,options:{trustServerCertificate:true,encrypt:false,useUTC:false}};
 let admin,pool;
 const database='DashboardPhase1_'+Date.now();
 for(let i=0;i<40;i++){const c=new sql.ConnectionPool(cfg);try{admin=await c.connect();break;}catch{await c.close().catch(()=>{});await new Promise(r=>setTimeout(r,1000));}}
 assert.ok(admin,'SQL server available');
 try{
  await admin.request().query('CREATE DATABASE ['+database+']');
  pool=await new sql.ConnectionPool({...cfg,database}).connect();
  await pool.request().query(`
  CREATE TABLE dbo.Sellers(Id varchar(50) PRIMARY KEY,Name nvarchar(255),Marketplace nvarchar(50),IsActive bit);
  INSERT dbo.Sellers VALUES('s1','One','amazon.in',1),('s2','Two','amazon.in',1);
  CREATE TABLE dbo.Asins(Id varchar(50) PRIMARY KEY,AsinCode nvarchar(30),SellerId varchar(50),Title nvarchar(255),Sku nvarchar(255),Category nvarchar(100),Brand nvarchar(100),ParentAsin nvarchar(30),CurrentPrice decimal(18,2),ImageUrl nvarchar(255),Status nvarchar(20),AvailabilityStatus nvarchar(50),CreatedAt datetime2);
  INSERT dbo.Asins(Id,AsinCode,SellerId,Title,Status) VALUES
   ('a1','B000000001','s1','Unique','Active'),
   ('a2','B000000001','s1','Duplicate same owner','Active'),
   ('a3','B000000002','s1','Shared one','Active'),
   ('a4','B000000002','s2','Shared two','Active');
  CREATE TABLE dbo.Roles(Id varchar(50) PRIMARY KEY,Name nvarchar(50),Level int);
  INSERT dbo.Roles VALUES('r1','brand_manager',2);
  CREATE TABLE dbo.Users(Id varchar(50) PRIMARY KEY,FirstName nvarchar(50),LastName nvarchar(50),RoleId varchar(50),IsActive bit);
  INSERT dbo.Users VALUES('m1','First','Manager','r1',1),('m2','Second','Manager','r1',1),('m3','No','Assignments','r1',1),('m4','Inactive','Manager','r1',0);
  CREATE TABLE dbo.UserSellers(UserId varchar(50),SellerId varchar(50));
  INSERT dbo.UserSellers VALUES('m1','s1'),('m2','s2'),('m4','s1');
  CREATE TABLE dbo.Alerts(Id varchar(50),SellerId varchar(50),Severity nvarchar(50),Message nvarchar(255),CreatedAt datetime2);
  CREATE TABLE dbo.Actions(AssignedTo varchar(50),Status nvarchar(50));
  CREATE TABLE dbo.GmsDailyPerformance(Id varchar(50) PRIMARY KEY,Asin nvarchar(30),SellerId varchar(50),[Date] date,OrderedRevenue decimal(18,2),OrderedUnits int,ShippedRevenue decimal(18,2),CustomerReturns int);
  INSERT dbo.GmsDailyPerformance VALUES
   ('f1','B000000001','s1','2026-04-01',100.01,1,90,0),
   ('f2','B000000001',NULL,'2026-04-02',0.02,1,NULL,0),
   ('f3','B000000002','s2','2026-04-02',50.05,1,40,0),
   ('f4','B000000002','s1','2026-04-03',20.03,1,20,0),
   ('f5','B000000002',NULL,'2026-04-04',30.04,1,30,0),
   ('f6','B000000001','s1','2026-03-31',10.00,1,9,0);
  CREATE TABLE dbo.GmsTargets(Id varchar(50) PRIMARY KEY,SellerId varchar(50),BrandManager nvarchar(50),GoalType nvarchar(20),TargetType nvarchar(20),[Year] int,[Month] int,TotalTargetValue decimal(18,2));
  INSERT dbo.GmsTargets VALUES('g1','s1','First Manager','GMS','MONTHLY',2026,4,200),('a1','s1','First Manager','ADS','MONTHLY',2026,4,5),('c1','s1','First Manager','ACOS','MONTHLY',2026,4,50),('foreign','s2','Second Manager','GMS','MONTHLY',2026,4,900);
  CREATE TABLE dbo.PemsTaskInstances(Id varchar(50) PRIMARY KEY,Title nvarchar(100),Status nvarchar(30),Priority nvarchar(20),SellerId varchar(50),SellerName nvarchar(100),AssignedTo varchar(50),DueDate datetime2,CreatedAt datetime2,SLAStatus nvarchar(20),Source nvarchar(50));
  ;WITH n AS (SELECT TOP (205) ROW_NUMBER() OVER(ORDER BY a.object_id,b.object_id) AS i FROM sys.all_objects a CROSS JOIN sys.all_objects b)
  INSERT dbo.PemsTaskInstances(Id,Title,Status,Priority,SellerId,SellerName,AssignedTo,DueDate,CreatedAt,SLAStatus) SELECT 'task-'+CONVERT(varchar(10),i),'Task','ASSIGNED','HIGH','s1','One','u1','2020-01-01','2020-01-01','BREACHED' FROM n;
  INSERT dbo.PemsTaskInstances(Id,Title,Status,Priority,SellerId,SellerName,AssignedTo,DueDate,CreatedAt,SLAStatus) VALUES('task-foreign','Foreign','ASSIGNED','HIGH','s2','Two','u2','2020-01-01','2020-01-01','BREACHED'),('task-rejected','Rework','REJECTED','HIGH','s1','One','u1','2020-01-01','2020-01-01','AT_RISK');
  INSERT dbo.PemsTaskInstances(Id,Title,Status,Priority,SellerId,SellerName,AssignedTo,DueDate,CreatedAt,SLAStatus,Source) VALUES
   ('replacement-single','Versioned single seller','ASSIGNED','HIGH','s1','One','u1','2019-01-01','2019-01-01','BREACHED','REPLACEMENT'),
   ('replacement-mixed','Versioned mixed portfolio','ASSIGNED','HIGH',NULL,'Mixed','u1','2019-01-01','2019-01-01','BREACHED','REPLACEMENT');
  CREATE TABLE dbo.AdsProductDailyFacts(Asin varchar(10),SellerId varchar(50),[Date] date,ReportType varchar(20),Currency char(3),AdSales decimal(28,10),AdSpend decimal(28,10),TotalSales decimal(28,10),OrganicSales decimal(28,10),Orders bigint,Impressions bigint,Clicks bigint,Conversions bigint,TotalUnits bigint,Marketplace nvarchar(50));
  INSERT dbo.AdsProductDailyFacts VALUES('B000000001','s1','2026-04-01','daily','INR',20,10,100,80,1,100,10,2,3,'amazon.in');
  `);
  // Inject the disposable pool before requiring the production controller.
  const dbPath=require.resolve('../database/db');
  const previous=require.cache[dbPath];
  require.cache[dbPath]={id:dbPath,filename:dbPath,loaded:true,exports:{sql,getPool:async()=>pool}};
  try{
   const {getDashboardData}=require('../controllers/dashboardController');
   const request=async(user,extra={})=>{
    let status=200,data;
    const res={status(s){status=s;return this;},json(v){data=v;return this;}};
    await getDashboardData({user,query:{startDate:'2026-04-01',endDate:'2026-04-04',...extra}},res);
    assert.equal(status,200,JSON.stringify(data));return data;
   };
   const manager={Id:'u1',role:{name:'brand_manager'},assignedSellers:['s1']};
   const adminUser={Id:'u2',role:{name:'admin'}};
   const {resolveDashboardScope}=require('../services/dashboardScope');
   const effective=await resolveDashboardScope({pool,sql,user:manager});
   const {readTaskSnapshot}=require('../services/dashboardTaskIntelligence');
   const taskSnapshot=await readTaskSnapshot({pool,sql,scope:effective});
   assert.equal(taskSnapshot.summary.total,206);
   assert.equal(taskSnapshot.summary.counts.PENDING,205);
   assert.equal(taskSnapshot.summary.counts.IN_PROGRESS,1);
   assert.equal(taskSnapshot.summary.overdue,206);
   assert.equal(taskSnapshot.summary.slaBreached,205);
   assert.equal(taskSnapshot.instances.length,6);
   assert.ok(taskSnapshot.instances.every(t=>t.SellerId==='s1'));
   assert.ok(taskSnapshot.instances.every(t=>!t.Id.startsWith('replacement-')));
   const allTasks=await readTaskSnapshot({pool,sql,scope:{unrestricted:true,empty:false,sellerIds:[]}});
   assert.equal(allTasks.summary.total,207,'versioned tasks never enter legacy dashboard totals or samples');
   assert.ok(allTasks.instances.every(t=>!t.Id.startsWith('replacement-')));
   const {readDashboardTargets}=require('../services/dashboardTargets');
   const targetOptions={pool,sql,scope:effective,startDate:'2026-04-01',endDate:'2026-04-04'};
   const targets=await readDashboardTargets({...targetOptions,today:'2026-04-01'});
   assert.equal(targets.length,3);
   assert.equal(targets.find(t=>t.GoalType==='GMS').overallAchieved,100.01);
   assert.equal(targets.find(t=>t.GoalType==='ADS').status,'over_limit');
   assert.equal(targets.find(t=>t.GoalType==='ACOS').status,'within_limit');
   const partial=await readDashboardTargets({...targetOptions,today:'2026-04-02'});
   assert.equal(partial.find(t=>t.GoalType==='GMS').overallAchieved,100.03);
   assert.equal(partial.find(t=>t.GoalType==='ADS').overallAchieved,null);
   assert.equal(partial.find(t=>t.GoalType==='ADS').observedActual,10);
   // Phase 6 uses the database business clock, not the historical dashboard filter.
   await pool.request().query("CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN CONVERT(datetime2,'2026-04-04T10:00:00'); END;");
   await pool.request().query(`
   ALTER TABLE dbo.Asins ADD LastScrapedAt datetime2 NULL;
   ALTER TABLE dbo.Alerts ADD Acknowledged bit NULL;
   ALTER TABLE dbo.PemsTaskInstances ADD CompletedAt datetime2 NULL,ReworkCount int NULL;
   `);
   await pool.request().query(`
   UPDATE dbo.Asins SET AvailabilityStatus='In stock',LastScrapedAt='2026-04-03T10:00:00' WHERE Id='a1';
   UPDATE dbo.Asins SET AvailabilityStatus='Currently unavailable',LastScrapedAt='2026-04-01T10:00:00' WHERE Id='a2';
   UPDATE dbo.Asins SET AvailabilityStatus='Unknown' WHERE Id='a3';
   UPDATE dbo.Asins SET AvailabilityStatus='OutOfStock',LastScrapedAt='2026-04-04T09:00:00' WHERE Id='a4';
   INSERT dbo.Alerts(Id,SellerId,Severity,Message,CreatedAt,Acknowledged) VALUES
    ('alert-s1','s1','critical','Review','2026-04-03',0),
    ('alert-s1-ack','s1','critical','Acknowledged','2026-04-03',1),
    ('alert-s2','s2','critical','Foreign','2026-04-03',0);
   INSERT dbo.PemsTaskInstances(Id,Title,Status,Priority,SellerId,SellerName,AssignedTo,DueDate,CreatedAt,SLAStatus,CompletedAt,ReworkCount) VALUES
    ('done-on-time','On time','APPROVED','HIGH','s1','One','u1','2026-04-02T12:00:00','2026-03-30','WITHIN_SLA','2026-04-02T10:00:00',0),
    ('done-late','Late','APPROVED','HIGH','s1','One','u1','2026-04-01T10:00:00','2026-03-30','BREACHED','2026-04-02T10:00:00',1),
    ('done-no-due','No deadline','APPROVED','HIGH','s1','One','u1',NULL,'2026-03-30','WITHIN_SLA','2026-04-03T10:00:00',0);
   INSERT dbo.PemsTaskInstances(Id,Title,Status,Priority,SellerId,SellerName,AssignedTo,DueDate,CreatedAt,SLAStatus,CompletedAt,ReworkCount,Source) VALUES
    ('replacement-complete','Versioned completed fixture','APPROVED','HIGH','s1','One','u1','2026-04-03T12:00:00','2026-03-30','WITHIN_SLA','2026-04-02T10:00:00',0,'REPLACEMENT');
   CREATE TABLE dbo.LiveSyncSellerDetails(Id varchar(50) PRIMARY KEY,SellerId varchar(50),Status varchar(50),StartTime datetime2,EndTime datetime2,TotalAsins int,UpdatedAsins int,FailedAsins int);
   CREATE TABLE dbo.ScraperSellerDetails(Id varchar(50) PRIMARY KEY,SellerId varchar(50),Status varchar(50),StartTime datetime2,EndTime datetime2,TotalAsins int,ScrapedAsins int,FailedAsins int);
   INSERT dbo.LiveSyncSellerDetails VALUES
    ('old-live','s1','COMPLETED','2026-04-01T10:00:00','2026-04-01T11:00:00',3,3,0),
    ('latest-live','s1','FAILED','2026-04-03T10:00:00','2026-04-03T11:00:00',3,1,2),
    ('foreign-live','s2','FAILED','2026-04-04T09:00:00','2026-04-04T09:30:00',1,0,1);
   INSERT dbo.ScraperSellerDetails VALUES
    ('latest-scrape','s1','COMPLETED','2026-04-03T14:00:00','2026-04-03T15:00:00',3,2,1);
   INSERT dbo.Sellers VALUES('inactive','Inactive','amazon.in',0);
   `);
   const {getDashboardOperations}=require('../controllers/dashboardController');
   const opRequest=async(user,query={})=>{
    let status=200,body;
    await getDashboardOperations({user,query},{set(){},status(s){status=s;return this;},json(v){body=v;return this;}});
    return {status,body};
   };
   const opUser={...manager,permissions:['dashboard_view','tasks_view','scraping_view']};
   const op=await opRequest(opUser);
   assert.equal(op.status,200,JSON.stringify(op.body));
   assert.deepEqual(op.body.data.sellers.map(s=>s.sellerId),['s1']);
   const health=op.body.data.sellers[0];
   assert.equal(health.catalog.active,3);assert.equal(health.catalog.knownStock,2);assert.equal(health.catalog.outOfStock,1);
   assert.equal(health.catalog.fresh,1);assert.equal(health.catalog.stale,1);assert.equal(health.catalog.unknownScrape,1);
   assert.equal(health.sources.gms.latestDate,'2026-04-02');assert.equal(health.sources.gms.observedDays,3);
   assert.equal(health.sources.ads.latestDate,'2026-04-01');assert.equal(health.sources.ads.state,'stale');
   assert.equal(health.tasks.completed30d,3);assert.equal(health.tasks.completedWithDue30d,2);assert.equal(health.tasks.onTimePct,50);assert.equal(health.tasks.reworked30d,1);
   assert.equal(health.tasks.total,209,'operational dashboard counts only existing task records');
   assert.equal(health.sync.live.id,'latest-live');assert.equal(health.sync.live.state,'failed');assert.equal(health.sync.scraper.state,'partial');
   assert.equal(health.alerts.critical,1);assert.equal(health.health.score,null);assert.equal(health.health.severity,'critical');
   assert.ok(op.body.data.risks.every(r=>r.sellerId==='s1'));
   assert.ok(op.body.data.risks.some(r=>r.code==='live_run'&&r.severity==='critical'));
   const limited=await opRequest({...manager,permissions:['dashboard_view']});
   assert.equal(limited.status,200);assert.equal(limited.body.data.sellers[0].tasks,null);assert.equal(limited.body.data.sellers[0].sync,null);
   assert.ok(!limited.body.data.risks.some(r=>/^(live_|scraper_|tasks_|sla_)/.test(r.code)));
   assert.equal((await opRequest(opUser,{sellerId:'s2'})).status,403);
   assert.equal((await opRequest(opUser,{managerId:'m2'})).body.data.sellerCount,0);
   const globalOps=await opRequest({...adminUser,permissions:['*']});
   assert.equal(globalOps.status,200,JSON.stringify(globalOps.body));
   assert.deepEqual(globalOps.body.data.sellers.map(s=>s.sellerId),['s1','s2']);
   const scoped=await request(manager);
   const overview=await request(manager,{mode:'overview'});
   const products=await request(manager,{mode:'products'});
   assert.equal(overview.productsIncluded,false);
   assert.deepEqual(overview.tableData,[]);
   assert.deepEqual(overview.gms.series,scoped.gms.series);
   assert.deepEqual(overview.ads,scoped.ads);
   assert.deepEqual(products.tableData,scoped.tableData);
   assert.equal(products.gmsRevenue,overview.gms.revenue);
   assert.deepEqual(products.period,overview.period);
   assert.deepEqual(products.scope,overview.scope);
   const next=await request(manager,{mode:'overview',startDate:'2026-04-02',endDate:'2026-04-02'});
   assert.equal(next.period.days,1);
   assert.equal(next.period.startDate,'2026-04-02');
   assert.equal(next.gms.revenue,0.02);
   assert.deepEqual(next.gms.series,[0.02]);
   const nextProducts=await request(manager,{mode:'products',startDate:'2026-04-02',endDate:'2026-04-02'});
   assert.equal(nextProducts.tableData[0].gmsRevenue,0.02);
   assert.equal(nextProducts.gmsRevenue,0.02);
   assert.equal(scoped.gms.revenue,100.03);
   assert.equal(scoped.gms.shippedRevenue,null);
   assert.equal(scoped.gms.prevRevenue,10);
   assert.equal(scoped.gms.deltaPct,null);
   assert.deepEqual(scoped.gms.series,[100.01,0.02,null,null]);
   assert.equal(scoped.tableData.length,1);
   assert.equal(scoped.tableData[0].gmsRevenue,100.03);
   assert.deepEqual(scoped.tableData[0].trend,[100.01,0.02,null,null]);
   assert.equal(scoped.gmsBySeller[0].revenue,100.03);
   assert.equal(scoped.ads.tacos,10);
   assert.equal(scoped.ads.cvr,20);
   assert.deepEqual(scoped.unitsSeries,[3,null,null,null]);
   assert.deepEqual(scoped.roasSeries,[2,null,null,null]);
   assert.equal(scoped.portfolio.positiveProducts,1);
   assert.equal(scoped.portfolio.positiveRevenue,100.03);
   assert.equal(scoped.portfolio.headProducts,1);
   assert.deepEqual(products.portfolio,scoped.portfolio);
   const wide=await request(adminUser);
   assert.equal(wide.gms.revenue,200.15);
   assert.equal(wide.portfolio.positiveProducts,3);
   assert.equal(wide.portfolio.unmatchedProducts,1);
   assert.equal(wide.portfolio.positiveRevenue,170.11);
   assert.equal(wide.portfolio.headProducts,2);
   assert.equal(wide.portfolio.status,'observed_partial');
   assert.equal(wide.tableData.length,3);
   assert.equal(wide.tableData.find(r=>r.asin==='B000000002'&&r.sellerId==='s1').gmsRevenue,20.03);
   assert.deepEqual(wide.tableData.find(r=>r.asin==='B000000002'&&r.sellerId==='s2').trend,[null,50.05,null,null]);
   assert.equal(wide.gmsBySeller.find(r=>r.sellerId===null).revenue,30.04);
   const selected=await request(adminUser,{sellerId:'s1'});
   assert.equal(selected.gms.revenue,120.06);
   const empty=await request({...manager,assignedSellers:[]});
   assert.equal(empty.gms.revenue,null);
   assert.deepEqual(empty.tableData,[]);
   // Phase 2: manager assignment must intersect both selected seller and actor.
   const mgrOne=await request(adminUser,{managerId:'m1'});
   assert.equal(mgrOne.gms.revenue,120.06);
   assert.deepEqual(mgrOne.scope,{sellerIds:['s1'],unrestricted:false,empty:false,managerId:'m1'});
   for(const result of [
     await request(adminUser,{managerId:'m3'}),
     await request(adminUser,{managerId:'m4'}),
     await request(adminUser,{managerId:'m2',sellerId:'s1'}),
     await request(manager,{managerId:'m2'})
   ]){
    assert.equal(result.scope.empty,true);
    assert.equal(result.gms.revenue,null);
    assert.equal(result.ads.adSpend,null);
    assert.equal(result.stats.totalAsins,0);
    assert.deepEqual(result.tableData,[]);
   }
   const {getDashboardOptions}=require('../controllers/dashboardController');
   let optionResponse;
   await getDashboardOptions({user:manager},{set(){},json(v){optionResponse=v;},status(){return this;}});
   assert.equal(optionResponse.success,true);
   assert.deepEqual(optionResponse.data.sellers.map(s=>s.id),['s1']);
   assert.deepEqual(optionResponse.data.managers.map(m=>m.id),['m1']);
   // Portfolio denominator must include products outside the top 200 UI list.
   await pool.request().query(`
   ;WITH n AS (SELECT TOP (205) ROW_NUMBER() OVER(ORDER BY a.object_id,b.object_id) AS i FROM sys.all_objects a CROSS JOIN sys.all_objects b)
   INSERT dbo.Asins(Id,AsinCode,SellerId,Title,Status)
   SELECT 'pareto-'+CONVERT(varchar(10),i),'P'+RIGHT('000000000'+CONVERT(varchar(10),i),9),'s1','Portfolio product','Active' FROM n;
   INSERT dbo.GmsDailyPerformance(Id,Asin,SellerId,[Date],OrderedRevenue,OrderedUnits,ShippedRevenue,CustomerReturns)
   SELECT 'fact-'+Id,AsinCode,'s1','2026-04-01',1,1,1,0 FROM dbo.Asins WHERE Id LIKE 'pareto-%';
   `);
   const fullPortfolio=await request(manager,{mode:'products'});
   assert.equal(fullPortfolio.tableData.length,200);
   assert.equal(fullPortfolio.portfolio.positiveProducts,206);
   assert.equal(fullPortfolio.portfolio.positiveRevenue,305.03);
   assert.equal(fullPortfolio.portfolio.headProducts,145);
   assert.equal(fullPortfolio.portfolio.tailProducts,61);
   await pool.request().query("DELETE FROM dbo.UserSellers WHERE UserId='m1'");
   assert.equal((await request(adminUser,{managerId:'m1'})).scope.empty,true);
   // Install the actual production revision migrations on the disposable DB.
   await require('../migrations/096_gms_report_revision').up(pool);
   await require('../migrations/108_ads_report_revision').up(pool);
   const {readRevision}=require('../services/dashboardFinancialCache');
   assert.ok(await readRevision(pool));
   const cachePath=require.resolve('../services/cacheService');
   const savedCache=require.cache[cachePath];
   const cacheMap=new Map();
   // JSON round-trip uses the same serialization contract as Redis.
   require.cache[cachePath]={id:cachePath,filename:cachePath,loaded:true,exports:{
    isEnabled:async()=>true,key:(...a)=>a.join(':'),get:async k=>cacheMap.has(k)?JSON.parse(cacheMap.get(k)):null,
    set:async(k,v)=>cacheMap.set(k,JSON.stringify(v))
   }};
   try{
    const small={mode:'overview',startDate:'2026-04-01',endDate:'2026-04-01'};
    const cold=await request(manager,small),warm=await request(manager,small);
    assert.equal(cold.performance.cache,'miss');assert.equal(warm.performance.cache,'hit');
    assert.deepEqual(warm.gms,cold.gms);assert.equal(warm.performance.financialReadAt,cold.performance.financialReadAt);
    await pool.request().query("UPDATE dbo.GmsDailyPerformance SET OrderedRevenue=101.01 WHERE Id='f1'");
    const changed=await request(manager,small);
    assert.equal(changed.performance.cache,'miss');assert.equal(changed.gms.revenue,cold.gms.revenue+1);
    await pool.request().query("UPDATE dbo.AdsProductDailyFacts SET AdSpend=11 WHERE SellerId='s1'");
    assert.equal((await request(manager,small)).ads.adSpend,11);
    const cachedRevision=await readRevision(pool);
    await pool.request().query("BEGIN TRANSACTION; UPDATE dbo.GmsDailyPerformance SET OrderedRevenue=999 WHERE Id='f1'; ROLLBACK;");
    assert.equal(await readRevision(pool),cachedRevision);
    assert.equal((await request(manager,{...small,refresh:'1'})).performance.cache,'refresh');
    await pool.request().query("DISABLE TRIGGER dbo.TR_AdsReportRevision_Catalog ON dbo.Asins;");
    assert.equal((await request(manager,small)).performance.cache,'no-revision');
    await pool.request().query("ENABLE TRIGGER dbo.TR_AdsReportRevision_Catalog ON dbo.Asins;");
    const noScope=await request({...manager,assignedSellers:[]},small);
    assert.equal(noScope.performance.cache,'bypass');assert.equal(noScope.gms.revenue,null);

    // Performance fixture: 5,000 products, 20 then 50 daily observations each
    // in both facts tables. This is a repeatable disposable SQL workload,
    // not a promise of identical latency on the production VPS.
    await pool.request().query(`
    CREATE INDEX IX_DashTestGmsDate ON dbo.GmsDailyPerformance([Date],Asin) INCLUDE(SellerId,OrderedRevenue,OrderedUnits,ShippedRevenue,CustomerReturns);
    CREATE INDEX IX_DashTestAdsDate ON dbo.AdsProductDailyFacts([Date],SellerId,Asin) INCLUDE(ReportType,Currency,AdSales,AdSpend,TotalSales,OrganicSales,Orders,Impressions,Clicks,Conversions,TotalUnits);
    ;WITH n AS(SELECT TOP(5000) ROW_NUMBER() OVER(ORDER BY a.object_id,b.object_id) AS i FROM sys.all_objects a CROSS JOIN sys.all_objects b)
    INSERT dbo.Asins(Id,AsinCode,SellerId,Title,Status)
    SELECT 'bench-'+CONVERT(varchar(10),i),'Z'+RIGHT('000000000'+CONVERT(varchar(10),i),9),'s1','Benchmark product','Active' FROM n;
    `);
    for(const [from,to,end,expected] of [[0,19,'2026-06-20',100000],[20,49,'2026-07-20',250000]]){
     await pool.request().input('d0',sql.Int,from).input('d1',sql.Int,to).query(`
     ;WITH days AS (SELECT TOP(50) ROW_NUMBER() OVER(ORDER BY object_id)-1 AS d FROM sys.all_objects)
     INSERT dbo.GmsDailyPerformance(Id,Asin,SellerId,[Date],OrderedRevenue,OrderedUnits,ShippedRevenue,CustomerReturns)
     SELECT A.Id+'-'+CONVERT(varchar(10),d),A.AsinCode,'s1',DATEADD(day,d,CONVERT(date,'2026-06-01')),1.25,1,1,0 FROM dbo.Asins A CROSS JOIN days WHERE A.Id LIKE 'bench-%' AND d BETWEEN @d0 AND @d1;
     ;WITH days AS (SELECT TOP(50) ROW_NUMBER() OVER(ORDER BY object_id)-1 AS d FROM sys.all_objects)
     INSERT dbo.AdsProductDailyFacts(Asin,SellerId,[Date],ReportType,Currency,AdSales,AdSpend,TotalSales,OrganicSales,Orders,Impressions,Clicks,Conversions,TotalUnits,Marketplace)
     SELECT A.AsinCode,'s1',DATEADD(day,d,CONVERT(date,'2026-06-01')),'daily','INR',0.5,0.1,1.25,0.75,1,10,2,1,1,'amazon.in' FROM dbo.Asins A CROSS JOIN days WHERE A.Id LIKE 'bench-%' AND d BETWEEN @d0 AND @d1;
     `);
     const range={startDate:'2026-06-01',endDate:end};
     const begin=Date.now();const report=await request(manager,{...range,mode:'overview',refresh:'1'});const coldMs=Date.now()-begin;
     const t=Date.now();const hit=await request(manager,{...range,mode:'overview'});const warmMs=Date.now()-t;
     assert.equal(hit.performance.cache,'hit');assert.equal(report.gms.revenue,expected*1.25);assert.equal(report.gms.units,expected);assert.equal(report.ads.adSpend,expected/10);assert.deepEqual(hit.gms,report.gms);
     const productStart=Date.now();const ranked=await request(manager,{...range,mode:'products'});const productsMs=Date.now()-productStart;
     assert.equal(ranked.tableData.length,200);assert.equal(ranked.portfolio.positiveProducts,5000);assert.equal(ranked.portfolio.positiveRevenue,report.gms.revenue);
     console.info('[dashboard phase5 benchmark]',{rowsPerFactTable:expected,coldOverviewMs:coldMs,cachedOverviewMs:warmMs,productsMs});
    }
   }finally{if(savedCache)require.cache[cachePath]=savedCache;else delete require.cache[cachePath];}
  }finally{if(previous)require.cache[dbPath]=previous;else delete require.cache[dbPath];}
 }finally{
  if(pool)await pool.close();
  await admin.request().query('ALTER DATABASE ['+database+'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ['+database+']');
  await admin.close();
 }
});
