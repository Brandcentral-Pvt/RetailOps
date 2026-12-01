'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

// Production intelligence services execute against disposable SQL. The wrapper
// only observes query text or coordinates an access-change race; it never
// manufactures SQL rows, financial totals, or permission profiles.
test('Sellers Phase 5 SQL: seller intelligence reconciles facts, ownership and current access', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 180000,
}, async t => {
  const sql = require(process.env.ADS_TEST_MSSQL_MODULE || 'mssql');
  const config = {
    server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    connectionTimeout: 2000, requestTimeout: 30000,
    options: { trustServerCertificate: true, encrypt: false, useUTC: false },
  };
  const database = `SellerPhase5_${process.pid}_${Date.now()}`;
  let admin, pool, created = false;
  const saved = [];
  for (let attempt = 0; attempt < 40; attempt++) {
    const candidate = new sql.ConnectionPool(config);
    try { admin = await candidate.connect(); break; }
    catch { await candidate.close().catch(() => {}); await new Promise(resolve => setTimeout(resolve, 1000)); }
  }
  assert.ok(admin, 'Disposable localhost SQL Server did not become available');
  try {
    await admin.request().query(`CREATE DATABASE [${database}]`);
    created = true;
    pool = await new sql.ConnectionPool({ ...config, database }).connect();
    await pool.request().query("CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN CONVERT(datetime2,'2026-11-30T10:00:00'); END;");
    await pool.request().query(`
      CREATE TABLE dbo.Roles(Id varchar(50) PRIMARY KEY,Name nvarchar(50),DisplayName nvarchar(100),IsActive bit NOT NULL);
      INSERT dbo.Roles VALUES('admin-role','admin','Administrator',1),('manager-role','brand_manager','Brand manager',1);
      CREATE TABLE dbo.Users(
        Id varchar(50) PRIMARY KEY,RoleId varchar(50) REFERENCES dbo.Roles(Id),IsActive bit NOT NULL,
        ExtraPermissions nvarchar(max),ExcludedPermissions nvarchar(max),ForcePasswordReset bit DEFAULT 0,
        PasswordExpiresAt datetime2,IsFirstLogin bit DEFAULT 0,SetupCompletedAt datetime2
      );
      INSERT dbo.Users(Id,RoleId,IsActive) VALUES('admin','admin-role',1),('manager','manager-role',1);
      CREATE TABLE dbo.Permissions(Id varchar(50) PRIMARY KEY,Name nvarchar(100));
      INSERT dbo.Permissions VALUES
        ('seller','seller_view'),('gms','gms_tracker_view'),('ads','adsreport_view'),('targets','targets_view'),
        ('tasks','tasks_view'),('catalog','asinmanager_view'),('amazon','marketplace_amazon'),('ajio','marketplace_ajio');
      CREATE TABLE dbo.RolePermissions(RoleId varchar(50) REFERENCES dbo.Roles(Id),PermissionId varchar(50) REFERENCES dbo.Permissions(Id),PRIMARY KEY(RoleId,PermissionId));
      INSERT dbo.RolePermissions SELECT r.Id,p.Id FROM dbo.Roles r CROSS JOIN dbo.Permissions p WHERE p.Id NOT IN ('amazon','ajio');
      CREATE TABLE dbo.Sellers(
        Id varchar(50) PRIMARY KEY,Name nvarchar(255) NOT NULL,Marketplace nvarchar(50) NOT NULL,
        SellerId nvarchar(100) NOT NULL,IsActive bit NOT NULL,
        LastScrapedAt datetime2,LiveSyncClientSecret nvarchar(500),Credentials nvarchar(max)
      );
      INSERT dbo.Sellers VALUES
        ('s1','Selected Seller','amazon.in','SELECTED-MERCHANT',1,'2026-11-29','secret-should-never-leak','private-credentials'),
        ('s2','Other Seller','amazon.in','OTHER-MERCHANT',1,'2026-11-29','other-secret','other-credentials'),
        ('ajio','Ajio Seller','ajio','AJIO-MERCHANT',1,NULL,NULL,NULL),
        ('empty','Empty Seller','amazon.in','EMPTY-MERCHANT',0,NULL,NULL,NULL);
      CREATE TABLE dbo.UserSellers(UserId varchar(50) REFERENCES dbo.Users(Id),SellerId varchar(50) REFERENCES dbo.Sellers(Id),PRIMARY KEY(UserId,SellerId));
      INSERT dbo.UserSellers VALUES('manager','s1');
      CREATE TABLE dbo.UserBrandManagers(UserId varchar(50),BrandManagerId varchar(50));
      CREATE TABLE dbo.Asins(
        Id varchar(50) PRIMARY KEY,AsinCode nvarchar(30),Title nvarchar(255),Sku nvarchar(100),SellerId varchar(50),
        Status nvarchar(50),Marketplace nvarchar(50),AvailabilityStatus nvarchar(50),CurrentPrice decimal(18,2),
        LastScrapedAt datetime2,CreatedAt datetime2,UpdatedAt datetime2
      );
      INSERT dbo.Asins(Id,AsinCode,SellerId,Status,Marketplace,AvailabilityStatus,LastScrapedAt) VALUES
        ('a-main','AONLY','s1','Active','amazon.in','In stock','2026-11-29T10:00:00'),
        ('a-main-duplicate','AONLY','s1','Active','amazon.in','Out of stock','2026-11-27T10:00:00'),
        ('a-shared','SHARED','s1','Active','amazon.in','Available','2026-11-28T10:00:00'),
        ('b-shared','SHARED','s2','Active','amazon.in','In stock','2026-11-30T09:00:00'),
        ('b-only','BONLY','s2','Active','amazon.in','In stock','2026-11-30T09:00:00'),
        ('a-unknown','AUNKNOWN','s1','Active','amazon.in','Unknown',NULL),
        ('a-future','AFUTURE','s1','Active','amazon.in','In stock','2026-12-01T10:00:00'),
        ('a-archived','AARCHIVED','s1','Archived','amazon.in','Out of stock','2026-11-30T09:00:00'),
        ('a-negative','ANEG','s1','Active','amazon.in','Out of stock','2026-11-29T10:00:00'),
        ('a-zero','AZERO','s1','Active','amazon.in','In stock','2026-11-29T10:00:00');
      CREATE TABLE dbo.GmsDailyPerformance(
        Id varchar(50) PRIMARY KEY,Asin nvarchar(30),SellerId varchar(50),[Date] date,
        OrderedRevenue decimal(18,2),OrderedUnits int,ShippedRevenue decimal(18,2),CustomerReturns int,UpdatedAt datetime2
      );
      WITH Days AS(SELECT 1 AS n UNION ALL SELECT n+1 FROM Days WHERE n<30)
      INSERT dbo.GmsDailyPerformance
      SELECT CONCAT('g-main-',n),'AONLY',NULL,DATEFROMPARTS(2026,11,n),CASE WHEN n=29 THEN 200 ELSE 100 END,2,90,0,'2026-11-30T09:00:00' FROM Days;
      INSERT dbo.GmsDailyPerformance VALUES
        ('g-negative','ANEG','s1','2026-11-29',-50,-1,-50,1,'2026-11-30'),
        ('g-zero','AZERO','s1','2026-11-28',0,0,0,0,'2026-11-30'),
        ('g-ambiguous','SHARED',NULL,'2026-11-28',777777,777,777777,0,'2026-11-30'),
        ('g-stored-shared','SHARED','s1','2026-11-29',70,1,70,0,'2026-11-30'),
        ('g-stored-conflict','BONLY','s1','2026-11-29',90,1,90,0,'2026-11-30'),
        ('g-other','BONLY','s2','2026-11-28',999999,999,999999,0,'2026-11-30');
      CREATE TABLE dbo.AdsProductDailyFacts(
        SellerId varchar(50),Marketplace varchar(50),Currency char(3),ReportType varchar(20),Asin nvarchar(30),[Date] date,
        AdSpend decimal(28,10),AdSales decimal(28,10),TotalSales decimal(28,10),OrganicSales decimal(28,10),
        Orders bigint,Impressions bigint,Clicks bigint,Conversions bigint,TotalUnits bigint,ImportedAt datetime2,
        PRIMARY KEY(SellerId,Marketplace,ReportType,Asin,[Date])
      );
      INSERT dbo.AdsProductDailyFacts VALUES
        ('s1','amazon.in','INR','daily','AONLY','2026-11-26',10,50,100,50,1,1000,20,1,2,'2026-11-30'),
        ('s1','amazon.in','INR','daily','AONLY','2026-11-27',10,50,100,50,1,1000,20,1,2,'2026-11-30'),
        ('s1','amazon.in','INR','daily','AONLY','2026-11-28',10,50,100,50,1,1000,20,1,2,'2026-11-30'),
        ('s1','amazon.in','INR','daily','AONLY','2026-11-29',30,150,300,150,3,3000,60,3,6,'2026-11-30'),
        ('s1','amazon.in','USD','daily','USD-ASIN','2026-11-29',50000,50000,50000,0,10,100,10,10,10,'2026-11-30'),
        ('s1','amazon.com','INR','daily','WRONG-MARKET','2026-11-29',50000,50000,50000,0,10,100,10,10,10,'2026-11-30'),
        ('s2','amazon.in','INR','daily','AONLY','2026-11-29',888888,888888,888888,0,10,100,10,10,10,'2026-11-30');
      CREATE TABLE dbo.GmsTargets(
        Id varchar(50) PRIMARY KEY,SellerId varchar(50),BrandManager nvarchar(100),GoalType varchar(20),
        TargetType varchar(20),[Year] int,[Month] int,TotalTargetValue decimal(18,2)
      );
      INSERT dbo.GmsTargets VALUES
        ('target-gms','s1','Fixture Manager','GMS','MONTHLY',2026,11,3000),
        ('target-ads','s1','Fixture Manager','ADS','MONTHLY',2026,11,100),
        ('target-acos','s1','Fixture Manager','ACOS','MONTHLY',2026,11,25),
        ('target-other','s2','Private Manager','GMS','MONTHLY',2026,11,999999);
      CREATE TABLE dbo.PemsTaskInstances(
        Id varchar(50) PRIMARY KEY,Title nvarchar(255),Status varchar(50),Priority varchar(20),SellerId varchar(50),SellerName nvarchar(255),
        AssignedTo varchar(50),ReviewerId varchar(50),DueDate datetime2,CreatedAt datetime2,SLAStatus varchar(30),CompletedAt datetime2,ReworkCount int,Source nvarchar(50)
      );
      INSERT dbo.PemsTaskInstances(Id,Title,Status,Priority,SellerId,SellerName,AssignedTo,ReviewerId,DueDate,CreatedAt,SLAStatus,CompletedAt,ReworkCount) VALUES
        ('task-overdue','Visible overdue task','IN_PROGRESS','HIGH','s1','Selected Seller','manager',NULL,'2026-11-29','2026-11-01','BREACHED',NULL,0),
        ('task-now','Due exactly now','ASSIGNED','NORMAL','s1','Selected Seller','manager',NULL,'2026-11-30T10:00:00','2026-11-01','AT_RISK',NULL,0),
        ('task-no-due','Open without due date','REWORK','NORMAL','s1','Selected Seller','manager',NULL,NULL,'2026-11-01',NULL,NULL,1),
        ('task-completed','Completed on time','COMPLETED','NORMAL','s1','Selected Seller','manager',NULL,'2026-11-29T18:00:00','2026-11-01',NULL,'2026-11-29T17:00:00',0),
        ('task-late','Completed late','APPROVED','NORMAL','s1','Selected Seller','manager',NULL,'2026-11-28T18:00:00','2026-11-01',NULL,'2026-11-29T17:00:00',1),
        ('task-complete-unknown','Completed without due date','COMPLETED','NORMAL','s1','Selected Seller','manager',NULL,NULL,'2026-11-01',NULL,'2026-11-29T17:00:00',0),
        ('task-cancelled','Cancelled old task','CANCELLED','HIGH','s1','Selected Seller','manager',NULL,'2026-11-01','2026-11-01','BREACHED',NULL,0),
        ('task-private','Other seller private title','IN_PROGRESS','HIGH','s2','Other Seller','manager',NULL,'2026-11-01','2026-11-01','BREACHED',NULL,0),
        ('task-brandless','Own brandless task','IN_PROGRESS','HIGH',NULL,NULL,'manager',NULL,'2026-11-01','2026-11-01','BREACHED',NULL,0);
      INSERT dbo.PemsTaskInstances(Id,Title,Status,Priority,SellerId,SellerName,AssignedTo,ReviewerId,DueDate,CreatedAt,SLAStatus,CompletedAt,ReworkCount,Source) VALUES
        ('task-replacement','Versioned seller task','IN_PROGRESS','HIGH','s1','Selected Seller','manager',NULL,'2026-10-01','2026-10-01','BREACHED',NULL,0,'REPLACEMENT');
    `);
    const dbPath = require.resolve('../database/db');
    saved.push([dbPath,require.cache[dbPath]]);
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { sql, getPool: async () => pool } };
    for (const name of ['../services/accessProfileService','../services/sellerIntelligenceService']) {
      const id = require.resolve(name); saved.push([id,require.cache[id]]); delete require.cache[id];
    }
    const { getSellerIntelligence } = require('../services/sellerIntelligenceService');
    // Deliberately overprivileged stale client claims must never widen DB access.
    const actors = {
      admin: { Id:'admin',role:{name:'admin'},permissions:['*'],assignedSellers:['s1','s2','ajio','empty'] },
      manager: { Id:'manager',role:{name:'admin'},permissions:['*'],assignedSellers:['s1','s2'] },
    };
    const logs = [];
    let beforeQuery = null;
    const observedPool = { request() {
      const request = pool.request(), original = request.query.bind(request);
      request.query = async query => { logs.push(query); if (beforeQuery) await beforeQuery(query); return original(query); };
      return request;
    } };
    const read = (actor='admin',query={},id='s1') => getSellerIntelligence({ pool:observedPool,sql,user:actors[actor],id,query:{startDate:'2026-11-28',endDate:'2026-11-29',...query} });
    const denyStatus = expected => error => { assert.equal(error.status,expected,error.message); return true; };

    // Assertions below cover the public response and independent fixture totals.
    // Do not replace these with production aggregation or policy helpers.

    await t.test('GMS totals preserve signed values without catalog or assignment fanout', async () => {
      const global = await read();
      const assigned = await read('manager');
      assert.equal(global.sections.gms.data.totals.orderedRevenue,410);
      assert.equal(assigned.sections.gms.data.totals.orderedRevenue,250);
      assert.equal(global.sections.gms.data.previous.orderedRevenue,200);
      assert.equal(assigned.sections.gms.data.previous.orderedRevenue,200);
      assert.equal(global.sections.gms.data.changePct.orderedRevenue,105);
      assert.equal(assigned.sections.gms.data.changePct.orderedRevenue,25);
      assert.deepEqual(assigned.sections.gms.data.coverage.current,{observedDays:2,expectedDays:2,complete:true});
      assert.deepEqual(assigned.sections.gms.data.trend.map(row => [row.date,row.orderedRevenue]),[['2026-11-28',100],['2026-11-29',150]]);
      assert.equal(global.today,'2026-11-30');
      assert.match(global.asOf,/^2026-11-30T10:00:00/);
      assert.equal(global.seller.id,'s1');
      for (const value of ['private-credentials','secret-should-never-leak','Other seller private title','Own brandless task','999999','777777']) {
        assert.ok(!JSON.stringify(global).includes(value),value);
      }
    });

    await t.test('Ads ratios use aggregate canonical facts and exact marketplace/currency', async () => {
      const data = (await read()).sections.ads.data;
      assert.equal(data.totals.spend,40);
      assert.equal(data.totals.adSales,200);
      assert.equal(data.totals.totalSales,400);
      assert.equal(data.ratios.tacos,10,'TACoS denominator is Ads TotalSales, not the different GMS total');
      assert.equal(data.ratios.acos,20);
      assert.equal(data.ratios.roas,5);
      assert.equal(data.previous.totals.spend,20);
      assert.equal(data.changePct.spend,100);
      assert.equal(data.metricCoverage.spend.status,'complete');
      assert.equal(data.ratioCoverage.tacos,'complete');
    });

    await t.test('configured foreign-currency Ads facts and target actuals retain their exact context', async () => {
      const previous=process.env.ADS_SELLER_CONTEXT_JSON;
      await pool.request().query(`
        WITH Days AS(SELECT 1 AS n UNION ALL SELECT n+1 FROM Days WHERE n<30)
        INSERT dbo.AdsProductDailyFacts
        SELECT 'ajio','amazon.com','USD','daily','USD-CONTEXT',DATEFROMPARTS(2026,11,n),
          CASE WHEN n=28 THEN 5 WHEN n=29 THEN 10 ELSE 1 END,20,30,10,1,100,5,1,2,'2026-11-30' FROM Days;
        INSERT dbo.AdsProductDailyFacts VALUES('ajio','amazon.com','INR','daily','WRONG-CURRENCY','2026-11-29',90000,90000,90000,0,10,100,10,10,10,'2026-11-30');
        INSERT dbo.GmsTargets VALUES('target-usd','ajio','Fixture Manager','ADS','MONTHLY',2026,11,100);
      `);
      process.env.ADS_SELLER_CONTEXT_JSON=JSON.stringify({ajio:{catalogMarketplace:'ajio',marketplace:'amazon.com',currency:'USD'}});
      try {
        const data=await read('admin',{},'ajio');
        assert.equal(data.sections.ads.data.currency,'USD');
        assert.equal(data.sections.ads.data.marketplace,'amazon.com');
        assert.equal(data.sections.ads.data.totals.spend,15);
        assert.equal(data.sections.ads.data.totals.totalSales,60);
        assert.equal(data.sections.ads.data.ratios.tacos,25);
        const budget=data.sections.targets.data.items.find(item=>item.id==='target-usd');
        assert.equal(budget.currency,'USD');
        assert.equal(budget.marketplace,'amazon.com');
        assert.equal(budget.actual,43);
        assert.equal(budget.progressPct,43);
        delete process.env.ADS_SELLER_CONTEXT_JSON;
        const unknown=await read('admin',{},'ajio');
        assert.equal(unknown.sections.ads.status,'not_applicable');
        const unknownBudget=unknown.sections.targets.data.items.find(item=>item.id==='target-usd');
        assert.equal(unknownBudget.currency,null);
        assert.equal(unknownBudget.actual,null);
        assert.equal(unknownBudget.sourceStatus,'not_applicable');
      } finally {
        if(previous===undefined)delete process.env.ADS_SELLER_CONTEXT_JSON;else process.env.ADS_SELLER_CONTEXT_JSON=previous;
        await pool.request().query("DELETE dbo.AdsProductDailyFacts WHERE SellerId='ajio'; DELETE dbo.GmsTargets WHERE Id='target-usd'");
      }
    });

    await t.test('targets use full target-period actuals and disclose incomplete reporting coverage', async () => {
      const global = (await read()).sections.targets.data;
      const assigned = (await read('manager')).sections.targets.data;
      const gms = global.items.find(item => item.id==='target-gms');
      assert.equal(gms.currency,'INR');
      assert.equal(gms.actual,3210);
      assert.equal(assigned.items.find(item => item.id==='target-gms').actual,3050);
      assert.equal(gms.coverage.expectedDays,30);
      assert.equal(gms.coverage.coveredDays,30);
      assert.equal(gms.coverage.complete,true);
      assert.equal(gms.progressPct,107);
      const ad = global.items.find(item => item.id==='target-ads');
      assert.equal(ad.currency,'INR');
      assert.equal(global.items.find(item=>item.id==='target-acos').currency,null);
      assert.equal(ad.actual,null);
      assert.equal(ad.observedActual,60);
      assert.equal(ad.coverage.complete,false);
      assert.equal(ad.coverage.coveredDays,4);
      assert.ok(!global.items.some(item => item.id==='target-other'));
      await pool.request().query("INSERT dbo.GmsTargets VALUES('target-big','s1','Fixture Manager','GMS','MONTHLY',2026,11,9999999999999999.99)");
      try {
        const large = (await read()).sections.targets.data.items.find(item=>item.id==='target-big');
        assert.equal(large.targetValue,'9999999999999999.99');
        assert.equal(large.progressPct,null);
        assert.equal(large.calculationStatus,'unsupported_precision');
      } finally { await pool.request().query("DELETE dbo.GmsTargets WHERE Id='target-big'"); }
    });

    await t.test('current catalog and task evidence uses database time and correct denominators', async () => {
      const data = await read();
      const catalog = data.sections.catalog.data;
      assert.equal(catalog.totalRows,8);
      assert.equal(catalog.activeRows,7);
      assert.equal(catalog.inactiveRows,1);
      assert.equal(catalog.knownStockRows,6);
      assert.equal(catalog.outOfStockRows,2);
      assert.equal(catalog.unknownStockRows,1);
      assert.equal(catalog.refreshObservedRows,5);
      assert.equal(catalog.freshRows,4,'48-hour boundary is included');
      assert.equal(catalog.staleRows,1);
      assert.equal(catalog.unknownRefreshRows,2,'future and missing timestamps remain unknown');
      const tasks = data.sections.tasks.data;
      assert.equal(tasks.total,7);
      assert.equal(tasks.open,3);
      assert.equal(tasks.overdue,1,'due exactly now is not overdue; closed tasks are excluded');
      assert.equal(tasks.slaBreached,1);
      assert.equal(tasks.completed30d,3);
      assert.equal(tasks.completedWithDue30d,2);
      assert.equal(tasks.onTime30d,1);
      assert.equal(tasks.onTimePct,50);
      assert.equal(tasks.reworked30d,1);
      assert.ok(tasks.items.length<=5);
      assert.ok(tasks.items.every(item=>!['task-private','task-brandless','task-replacement'].includes(item.id)));
      const old = await read('admin',{startDate:'2026-11-01',endDate:'2026-11-02'});
      assert.deepEqual(old.sections.catalog.data,catalog,'catalog state is current and independent of report range');
      assert.deepEqual(old.sections.tasks.data,tasks,'task evidence retains its explicit current/30-day window');
    });

    await t.test('empty data and an unsupported Ads marketplace are distinct from observed zeros', async () => {
      const empty = await read('admin',{},'empty');
      assert.equal(empty.seller.isActive,false,'paused sellers remain readable');
      assert.equal(empty.sections.gms.status,'empty');
      assert.equal(empty.sections.gms.data.totals.orderedRevenue,null);
      assert.equal(empty.sections.ads.status,'empty');
      assert.equal(empty.sections.ads.data.totals.spend,null);
      assert.equal(empty.sections.tasks.data.total,0);
      assert.equal(empty.sections.catalog.data.totalRows,0);
      assert.equal(empty.health.score,null);
      const ajio = await read('admin',{},'ajio');
      assert.equal(ajio.sections.ads.status,'not_applicable');
      assert.equal(ajio.sections.ads.data,null);
      assert.equal(ajio.health.maxWeight,85);
      await pool.request().query("INSERT dbo.GmsDailyPerformance VALUES('g-empty-zero','NO-CATALOG','empty','2026-11-28',0,0,0,0,'2026-11-30')");
      try {
        const zero = await read('admin',{},'empty');
        assert.equal(zero.sections.gms.data.totals.orderedRevenue,0);
        assert.equal(zero.sections.gms.data.coverage.current.complete,false);
        assert.equal(zero.sections.gms.data.changePct.orderedRevenue,null);
      } finally { await pool.request().query("DELETE dbo.GmsDailyPerformance WHERE Id='g-empty-zero'"); }
    });

    await t.test('unknown source values and incompatible Ads coverage do not produce invented ratios', async () => {
      await pool.request().query("UPDATE dbo.GmsDailyPerformance SET OrderedRevenue=NULL WHERE Id='g-main-29'; UPDATE dbo.AdsProductDailyFacts SET TotalSales=NULL WHERE SellerId='s1' AND Marketplace='amazon.in' AND Asin='AONLY' AND Date='2026-11-29'");
      try {
        const data = await read();
        assert.equal(data.sections.gms.data.totals.orderedRevenue,null);
        assert.equal(data.sections.gms.data.changePct.orderedRevenue,null);
        assert.equal(data.sections.ads.data.ratios.tacos,null);
        assert.equal(data.sections.ads.data.ratioCoverage.tacos,'incompatible_coverage');
        assert.equal(data.sections.ads.data.metricCoverage.totalSales.status,'partial');
        assert.equal(data.sections.ads.data.ratios.roas,5);
      } finally {
        await pool.request().query("UPDATE dbo.GmsDailyPerformance SET OrderedRevenue=200 WHERE Id='g-main-29'; UPDATE dbo.AdsProductDailyFacts SET TotalSales=300 WHERE SellerId='s1' AND Marketplace='amazon.in' AND Asin='AONLY' AND Date='2026-11-29'");
      }
    });

    await t.test('source SQL failure is isolated and does not turn unavailable metrics into zero', async () => {
      await pool.request().query("EXEC sp_rename 'dbo.AdsProductDailyFacts','Phase5UnavailableAds'");
      try {
        const data = await read();
        assert.equal(data.sections.ads.status,'unavailable');
        assert.equal(data.sections.ads.data,null);
        assert.equal(data.sections.gms.data.totals.orderedRevenue,410);
        assert.equal(data.sections.catalog.data.totalRows,8);
        assert.equal(data.sections.tasks.data.open,3);
        assert.ok(!JSON.stringify(data).includes('Invalid object name'),'raw database details are not public');
      } finally { await pool.request().query("EXEC sp_rename 'dbo.Phase5UnavailableAds','AdsProductDailyFacts'"); }
    });

    await t.test('target paging is stable and counts the entire seller target population', async () => {
      await pool.request().query("INSERT dbo.GmsTargets SELECT CONCAT('target-page-',n),'s1','Fixture Manager','GMS','MONTHLY',2026,11,1000 FROM (VALUES(1),(2),(3),(4),(5),(6),(7),(8)) nums(n)");
      try {
        const first = (await read('admin',{targetPage:'1'})).sections.targets.data;
        const second = (await read('admin',{targetPage:'2'})).sections.targets.data;
        const third = (await read('admin',{targetPage:'3'})).sections.targets.data;
        assert.equal(first.pagination.total,11);
        assert.equal(first.pagination.limit,5);
        assert.equal(first.items.length,5);
        assert.equal(second.items.length,5);
        assert.equal(third.items.length,1);
        const ids = [...first.items,...second.items,...third.items].map(item=>item.id);
        assert.equal(new Set(ids).size,11);
        assert.deepEqual((await read('admin',{targetPage:'2'})).sections.targets.data.items.map(item=>item.id),second.items.map(item=>item.id));
      } finally { await pool.request().query("DELETE dbo.GmsTargets WHERE Id LIKE 'target-page-%'"); }
    });

    await t.test('denies stale role and seller claims using the current database assignment', async () => {
      logs.length = 0;
      await assert.rejects(read('manager',{},'s2'),denyStatus(403));
      assert.ok(!logs.some(query => /FROM\s+dbo\.(GmsDailyPerformance|AdsProductDailyFacts|GmsTargets|PemsTaskInstances)/i.test(query)));
    });

    await t.test('module exclusions omit source reads, metrics and derived health evidence', async () => {
      await pool.request().query("UPDATE dbo.Users SET ExcludedPermissions='[\"gms_tracker_view\",\"adsreport_view\",\"targets_view\",\"tasks_view\",\"asinmanager_view\"]' WHERE Id='admin'");
      try {
        logs.length = 0;
        const data = await read();
        for (const key of ['gms','ads','targets','tasks','catalog']) {
          assert.equal(data.sections[key].status,'restricted',key);
          assert.equal(data.sections[key].data,null,key);
        }
        assert.equal(data.health.score,null);
        assert.deepEqual(data.health.risks,[]);
        assert.ok(!logs.some(query => /FROM\s+dbo\.(GmsDailyPerformance|AdsProductDailyFacts|GmsTargets|PemsTaskInstances|Asins)/i.test(query)));
        assert.ok(!JSON.stringify(data).includes('secret-should-never-leak'));
      } finally { await pool.request().query("UPDATE dbo.Users SET ExcludedPermissions=NULL WHERE Id='admin'"); }
    });

    await t.test('marketplace narrowing blocks seller intelligence before source reads', async () => {
      await pool.request().query("UPDATE dbo.Users SET ExtraPermissions='[\"marketplace_ajio\"]' WHERE Id='admin'");
      try { await assert.rejects(read(),denyStatus(403)); }
      finally { await pool.request().query("UPDATE dbo.Users SET ExtraPermissions=NULL WHERE Id='admin'"); }
    });

    await t.test('target access cannot bypass a missing permission for the underlying report source', async () => {
      await pool.request().query("UPDATE dbo.Users SET ExcludedPermissions='[\"adsreport_view\"]' WHERE Id='admin'");
      try {
        logs.length=0;
        const data=await read();
        assert.equal(data.sections.ads.status,'restricted');
        assert.equal(data.sections.gms.data.totals.orderedRevenue,410);
        const targets=data.sections.targets.data.items.filter(item=>item.goalType!=='GMS');
        assert.equal(targets.length,2);
        for(const target of targets){
          assert.equal(target.sourceStatus,'restricted');assert.equal(target.actual,null);
          assert.equal(target.observedActual,null);assert.equal(target.coverage,null);
        }
        assert.equal(data.health.score,null);
        assert.ok(!logs.some(query=>/FROM\s+dbo\.AdsProductDailyFacts/i.test(query)));
      } finally { await pool.request().query("UPDATE dbo.Users SET ExcludedPermissions=NULL WHERE Id='admin'"); }
    });

    await t.test('disabled users and removed seller permission cannot obtain intelligence', async () => {
      await pool.request().query("UPDATE dbo.Users SET IsActive=0 WHERE Id='admin'");
      try { await assert.rejects(read(),error => [401,403].includes(error.status)); }
      finally { await pool.request().query("UPDATE dbo.Users SET IsActive=1,ExcludedPermissions='[\"seller_view\"]' WHERE Id='admin'"); }
      try { await assert.rejects(read(),denyStatus(403)); }
      finally { await pool.request().query("UPDATE dbo.Users SET ExcludedPermissions=NULL WHERE Id='admin'"); }
    });

    await t.test('assignment or module revocation during the read invalidates the complete response', async () => {
      for(const mutation of [
        "DELETE dbo.UserSellers WHERE UserId='manager' AND SellerId='s1'",
        "UPDATE dbo.Users SET ExcludedPermissions='[\"adsreport_view\"]' WHERE Id='manager'",
      ]){
        let actorReads = 0, revoked = false;
        beforeQuery = async query => {
          if (/FROM\s+(?:dbo\.)?Users\b/i.test(query) && ++actorReads===2) {
            await pool.request().query(mutation);revoked = true;
          }
        };
        try { await assert.rejects(read('manager'),error=>[401,403,409].includes(error.status)); assert.equal(revoked,true); }
        finally {
          beforeQuery = null;
          await pool.request().query("UPDATE dbo.Users SET ExcludedPermissions=NULL WHERE Id='manager'; IF NOT EXISTS(SELECT 1 FROM dbo.UserSellers WHERE UserId='manager' AND SellerId='s1') INSERT dbo.UserSellers VALUES('manager','s1')");
        }
      }
    });

    await t.test('malformed, reversed and oversized report ranges are rejected', async () => {
      for (const query of [
        {startDate:'2026-02-31',endDate:'2026-03-02'},
        {startDate:'2026-11-29',endDate:'2026-11-28'},
        {startDate:'2025-01-01',endDate:'2026-11-30'},
        {startDate:['2026-11-28'],endDate:'2026-11-29'},
        {targetPage:'0'},
      ]) await assert.rejects(read('admin',query),denyStatus(400));
    });
  } finally {
    for (const [id,value] of saved.reverse()) { if(value)require.cache[id]=value;else delete require.cache[id]; }
    await pool?.close().catch(() => {});
    if(created)await admin.request().query(`ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}]`).catch(() => {});
    await admin?.close().catch(() => {});
  }
});
