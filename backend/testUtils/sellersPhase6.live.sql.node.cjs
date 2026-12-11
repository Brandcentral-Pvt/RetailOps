'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

// All admission, ownership, permissions, catalog writes, history, item counts
// and status queries below use production code against disposable SQL Server.
// Only external provider/Redis transports, logging and notifications are fake.
test('Sellers Phase 6 SQL: exact live runs survive workers and fence all catalog writes', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 180000,
}, async t => {
  const sql = require(process.env.ADS_TEST_MSSQL_MODULE || 'mssql');
  const config = {
    server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    connectionTimeout: 2000, requestTimeout: 30000,
    options: { trustServerCertificate: true, encrypt: false, useUTC: false },
  };
  const database = `SellerLive6_${process.pid}_${Date.now()}`;
  let admin, pool, created = false;
  const saved = [];
  const replace = (file, exports) => {
    const id = require.resolve(file);
    saved.push([id, require.cache[id]]);
    require.cache[id] = { id, filename: id, loaded: true, exports };
  };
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
    await pool.request().query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN SYSUTCDATETIME(); END;');
    await pool.request().query(`
      CREATE TABLE dbo.Roles(Id varchar(50) PRIMARY KEY,Name nvarchar(50),DisplayName nvarchar(100),IsActive bit NOT NULL);
      INSERT dbo.Roles VALUES('admin-role','admin','Administrator',1),('manager-role','brand_manager','Manager',1);
      CREATE TABLE dbo.Users(Id varchar(50) PRIMARY KEY,RoleId varchar(50),IsActive bit NOT NULL,
        ExtraPermissions nvarchar(max),ExcludedPermissions nvarchar(max),ForcePasswordReset bit DEFAULT 0,
        PasswordExpiresAt datetime2,IsFirstLogin bit DEFAULT 0,SetupCompletedAt datetime2);
      INSERT dbo.Users(Id,RoleId,IsActive) VALUES('admin','admin-role',1),('manager','manager-role',1);
      CREATE TABLE dbo.Permissions(Id varchar(50) PRIMARY KEY,Name nvarchar(100));
      INSERT dbo.Permissions VALUES('manage','scraping_manage'),('view','scraping_view');
      CREATE TABLE dbo.RolePermissions(RoleId varchar(50),PermissionId varchar(50),PRIMARY KEY(RoleId,PermissionId));
      INSERT dbo.RolePermissions SELECT r.Id,p.Id FROM dbo.Roles r CROSS JOIN dbo.Permissions p;
      CREATE TABLE dbo.Sellers(Id varchar(50) PRIMARY KEY,Name nvarchar(255),Marketplace varchar(50),SellerId varchar(50),IsActive bit NOT NULL,LastSyncAt datetime2,LastScrapedAt datetime2);
      INSERT dbo.Sellers(Id,Name,Marketplace,SellerId,IsActive) VALUES('s1','Selected Seller','amazon.in','M1',1),('s2','Other Seller','amazon.in','M2',1);
      CREATE TABLE dbo.UserSellers(UserId varchar(50),SellerId varchar(50),PRIMARY KEY(UserId,SellerId));
      INSERT dbo.UserSellers VALUES('manager','s1');
      CREATE TABLE dbo.UserBrandManagers(UserId varchar(50),BrandManagerId varchar(50));
      CREATE TABLE dbo.Asins(Id varchar(50) PRIMARY KEY,AsinCode nvarchar(100),SellerId varchar(50),
        Marketplace varchar(50),Status varchar(50),SellerPauseOwned bit NOT NULL DEFAULT 0,UploadedPrice decimal(18,2));
      CREATE TABLE dbo.ScrapeJobHistory(Id nvarchar(50) PRIMARY KEY,JobType nvarchar(50) NOT NULL DEFAULT 'SCRAPE',
        Status nvarchar(20) NOT NULL DEFAULT 'QUEUED',TargetType nvarchar(20) NOT NULL DEFAULT 'SELLER',TargetId nvarchar(50),InitiatedBy nvarchar(50),
        TotalAsins int NOT NULL DEFAULT 0,CompletedAsins int NOT NULL DEFAULT 0,FailedAsins int NOT NULL DEFAULT 0,
        StartedAt datetime2,FinishedAt datetime2,Error nvarchar(max),CreatedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate(),UpdatedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate());
      CREATE TABLE dbo.ScrapeJobDetails(Id nvarchar(50) PRIMARY KEY,JobId nvarchar(50) NOT NULL,AsinId nvarchar(50) NOT NULL,
        AsinCode nvarchar(20) NOT NULL,Status nvarchar(20) NOT NULL DEFAULT 'PENDING',Attempts int NOT NULL DEFAULT 0,
        Error nvarchar(max),ScrapedAt datetime2,CreatedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate(),UpdatedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate());
      CREATE TABLE dbo.AsinHistory(AsinId varchar(50),[Date] date,Price decimal(18,2),Mrp decimal(18,2),
        BSR int,SubBSR int,Rating decimal(3,2),ReviewCount int,Source nvarchar(50),PRIMARY KEY(AsinId,[Date]));
    `);
    const textColumns = ['Title','ParentAsin','Category','Brand','SubBSRCategory','ImageUrl','Images','BulletPointsText',
      'SoldBy','SoldBySec','AllOffers','SellerExternalId','CategoryPath','VariantImages','Dimensions','BuyBoxes','DealBadge',
      'DealType','DealAccessType','DealPercentClaimed','Manufacturer','AvailabilityStatus','ScrapeStatus','LastScrapeStatus',
      'LastScrapeError','LastSyncSource','ProductDescription','TitleGrade','TitleIssues','TitleRecommendations','TitleDetails','BulletGrade',
      'BulletIssues','BulletRecommendations','BulletDetails','ImageGrade','ImageIssues','ImageRecommendations','ImageDetails',
      'DescriptionGrade','DescriptionIssues','DescriptionRecommendations','DescriptionDetails','LQSGrade'];
    const integerColumns = ['BSR','SubBSR','ReviewCount','ImagesCount','BulletPoints','DiscountPercentage','VideoCount',
      'TitleScore','BulletScore','ImageScore','DescriptionScore','LQS'];
    const bitColumns = ['HasAplus','HasDeal','PriceDispute','BuyBoxWin'];
    const timeColumns = ['DealStartTime','DealEndTime','LastScrapedAt','UpdatedAt'];
    await pool.request().query('ALTER TABLE dbo.Asins ADD ' + [
      ...textColumns.map(name => `[${name}] nvarchar(max) NULL`),
      ...integerColumns.map(name => `[${name}] int NULL`), ...bitColumns.map(name => `[${name}] bit NULL`),
      ...timeColumns.map(name => `[${name}] datetime2 NULL`),
      'CurrentPrice decimal(18,2) NULL','Mrp decimal(18,2) NULL','Rating decimal(3,2) NULL',
    ].join(',') + ';');
    const codes = Array.from({ length: 12 }, (_, i) => `B${String(i + 1).padStart(9, '0')}`);
    await pool.request().input('items', sql.NVarChar(sql.MAX), JSON.stringify(codes.map((code, i) => ({ id: `a${i + 1}`, code })))).query(`
      INSERT dbo.Asins(Id,AsinCode,SellerId,Marketplace,Status)
      SELECT id,code,'s1','amazon.in','Active' FROM OPENJSON(@items) WITH(id varchar(50),code nvarchar(100));
      INSERT dbo.Asins(Id,AsinCode,SellerId,Marketplace,Status,SellerPauseOwned) VALUES
        ('archived','B000000101','s1','amazon.in','Archived',0),('inactive','B000000102','s1','amazon.in','Inactive',0),
        ('paused','B000000103','s1','amazon.in','Paused',0),('pause-owned','B000000104','s1','amazon.in','Active',1),
        ('other','B000000001','s2','amazon.in','Active',0);
    `);
    replace('../database/db', { sql, getPool: async () => pool, generateId: randomUUID });
    await require('../migrations/035_live_sync_scraper_tracking').up();
    const { SellerLiveSyncStore } = require('../services/sellerLiveSyncStore');
    const store = new SellerLiveSyncStore({ getPool: async () => pool, sql });
    await t.test('missing migration refuses work without creating an accepted run', async () => {
      await assert.rejects(store.admit({ sellerId: 's1', userId: 'manager' }), error => error.code === 'seller_sync_schema_unavailable');
      assert.equal((await pool.request().query('SELECT COUNT(*) AS n FROM dbo.LiveSyncRuns;')).recordset[0].n, 0);
    });
    await require('../migrations/113_scraper_job_leases').up(pool);
    await require('../migrations/148_featured_offer_merchant').up(pool);
    await require('../migrations/114_seller_live_sync_runs').up();
    await require('../migrations/114_seller_live_sync_runs').up();

    const transport = { requests: [], mode: 'success', hook: null, remaining: 100, browserRequests: [], browserHook: null, emitted: [], noCredential: false };
    const providerItem = code => ({
      asin: code, itemInfo: { title: { displayValue: `Updated Product ${code}` } },
      images: { primary: { large: { url: 'https://example.invalid/product.jpg' } } },
      offersV2: { listings: [{ isBuyBoxWinner: true, merchantInfo: { id: 'M1', name: 'Selected Seller' },
        price: { money: { amount: 199.25, currency: 'INR' } }, availability: { message: 'Available' } }] },
      customerReviews: { count: 12, starRating: { value: 4.2 } },
    });
    replace('../lib/creatorsapi-sdk/index', { GetItemsRequestContent: class {} });
    replace('../services/creatorsApiRateGate', {
      acquireLock: async () => ({ owner: 'fake-redis-owner' }), releaseLock: async () => {},
      waitForTps: async () => {}, accountKeyFor: () => 'test-account',
      getRemaining: async () => transport.remaining, recordRequest: async () => transport.remaining-- > 0,
      setPolicyFromHeader: () => {}, cooldownAfter429: async () => {},
    });
    replace('../services/playwrightScraperService', { close: async () => {}, scrapeAsin: async code => { transport.browserRequests.push(code); return transport.browserHook ? transport.browserHook(code) : null; } });
    replace('../utils/logger', {error() {}, warn() {}, info() {}});
    replace('../services/SystemLogService', { log: async () => {} });
    replace('../controllers/notificationController', { createNotification: async () => {} });
    replace('../services/socketService', { getIo: () => ({ emit: (...args) => transport.emitted.push(args) }) });
    const { LiveDataSyncService } = require('../services/liveDataSyncService');
    function newService() {
      const service = new LiveDataSyncService();
      service._config.maxRetries = 1;
      service._config.retryDelay = 0;
      service._delay = ms => new Promise(resolve => setTimeout(resolve, Math.min(10, ms)));
      service._config.fallbackToScraperOnTpd = false;
      service._selectBestCred = () => transport.noCredential ? null : 'test-credential';
      service._getCredInfo = () => ({ marketplace: 'amazon.in', partnerTag: 'test-tag' });
      service._getSdkApi = () => ({ getItemsWithHttpInfo: async (_marketplace, request) => {
        transport.requests.push([...request.itemIds]);
        if (transport.hook) await transport.hook(request);
        if (transport.mode === 'fail') throw Object.assign(new Error('PRIVATE_PROVIDER_DETAIL'), { status: 500 });
        if (transport.mode === 'throttle') throw Object.assign(new Error('PRIVATE_PROVIDER_DETAIL'), { status: 429 });
        const items = request.itemIds
          .filter(code => !(['missing-second', 'partial-offer'].includes(transport.mode) && code === codes[1]))
          .map(code => {
            const item = providerItem(code);
            if (transport.mode === 'partial-offer' && code === codes[2]) delete item.offersV2;
            if (transport.mode === 'name-only') {
              delete item.images;
              item.offersV2.listings[0].merchantInfo = { name: 'Cocoblu Retail' };
            }
            return item;
          });
        return { data: { itemsResult: { items } }, response: { headers: {} } };
      } });
      return service;
    }
    async function reset() {
      await pool.request().query(`
        DELETE dbo.ScrapeJobDetails;
        DELETE dbo.ScrapeJobHistory;
        DELETE dbo.SellerLiveSyncItems;
        DELETE dbo.LiveSyncSellerDetails;
        DELETE dbo.LiveSyncRuns;
        DELETE dbo.AsinHistory;
        UPDATE dbo.Sellers SET IsActive=1,Marketplace='amazon.in',LastSyncAt=NULL,LastScrapedAt='2026-01-01';
        UPDATE dbo.Users SET IsActive=1,ExcludedPermissions=NULL;
        UPDATE dbo.Roles SET IsActive=1;
        IF NOT EXISTS(SELECT 1 FROM dbo.UserSellers WHERE UserId='manager' AND SellerId='s1') INSERT dbo.UserSellers VALUES('manager','s1');
        UPDATE dbo.Asins SET CurrentPrice=NULL,Title=NULL,LQS=NULL,LastScrapedAt=NULL,LastSyncSource=NULL;
        UPDATE dbo.Asins SET Status='Active',SellerPauseOwned=0 WHERE Id IN('a1','a2');
      `);
      Object.assign(transport, { requests: [], mode: 'success', hook: null, remaining: 100, browserRequests: [], browserHook: null, emitted: [], noCredential: false });
    }
    const priceOf = async id => (await pool.request().input('id', sql.VarChar(50), id).query('SELECT CurrentPrice FROM dbo.Asins WHERE Id=@id;')).recordset[0].CurrentPrice;

    await t.test('two workers atomically admit one seller run and expose no lease token', async () => {
      await reset();
      const otherWorker = new SellerLiveSyncStore({ getPool: async () => pool, sql });
      const accepted = await Promise.all(Array.from({ length: 6 }, (_, i) => (i % 2 ? store : otherWorker)
        .admit({ sellerId: 's1', userId: 'manager', asinCodes: codes.slice(0, 2) })));
      assert.equal(new Set(accepted.map(a => a.run.runId)).size, 1);
      assert.equal(accepted.filter(a => !a.reused).length, 1);
      const owner = accepted.find(a => !a.reused);
      const snapshot = await otherWorker.get('s1', owner.run.runId);
      assert.equal(snapshot.status, 'QUEUED');
      assert.equal(snapshot.lastResult.totalAsins, 2);
      assert.equal(snapshot.lastResult.pending, 2);
      assert.ok(!JSON.stringify(snapshot).includes(owner.run.token));
      const subset = await otherWorker.admit({ sellerId: 's1', userId: 'manager', asinCodes: [codes[0]] });
      assert.equal(subset.run.runId, owner.run.runId);
      assert.equal(subset.reused, true);
      await assert.rejects(otherWorker.admit({ sellerId: 's1', userId: 'manager', asinCodes: [codes[2]] }), error => error.code === 'seller_sync_scope_busy' && error.status === 409);
      await assert.rejects(otherWorker.admit({ sellerId: 's1', userId: 'manager' }), error => error.code === 'seller_sync_scope_busy' && error.status === 409);
      await assert.rejects(otherWorker.get('s2', owner.run.runId), error => error.status === 404);
      await assert.rejects(otherWorker.get('s1', 'live-missing'), error => error.status === 404);
      await assert.rejects(store.fence({ ...owner.run, token: 'wrong-owner' }), error => error.code === 'seller_sync_lease_lost');
    });

    await t.test('global history stays separate and never returns seller ownership fields', async () => {
      await reset();
      const admitted = await store.admit({ sellerId: 's1', userId: 'manager' });
      await pool.request().query("INSERT dbo.LiveSyncRuns(Id,Status,TriggerType) VALUES('global-test','COMPLETED','CRON');");
      const { LiveSyncTrackerClass } = require('../services/syncTracker');
      const recent = await LiveSyncTrackerClass.getRecentRuns(20);
      assert.deepEqual(recent.map(r => r.Id), ['global-test']);
      assert.ok(recent.every(row => !Object.hasOwn(row, 'LeaseToken') && !Object.hasOwn(row, 'ActorUserId')));
      assert.equal(await LiveSyncTrackerClass.getRun(admitted.run.runId), null);
      assert.equal((await LiveSyncTrackerClass.getRun('global-test')).Id, 'global-test');
      const globalStatus = await newService().getGlobalSyncStatusByRunId('global-test');
      assert.equal(globalStatus.runId, 'global-test');
      assert.equal(globalStatus.status, 'COMPLETED');
      assert.equal(await newService().getGlobalSyncStatusByRunId(admitted.run.runId), null);
    });

    await t.test('committed API data, same-day history and ledger result are atomic and idempotent', async () => {
      await reset();
      const service = newService();
      const admitted = await store.admit({ sellerId: 's1', userId: 'manager', asinCodes: [codes[0]] });
      await store.claim(admitted.run);
      await pool.request().query(`CREATE TRIGGER dbo.FailLiveResult ON dbo.SellerLiveSyncItems AFTER UPDATE AS
        BEGIN IF EXISTS(SELECT 1 FROM inserted WHERE Status='COMPLETED') THROW 51149,'fixture ledger write rejected',1; END;`);
      await assert.rejects(service._runContext.run({ run: admitted.run }, () => service._updateAsinFromLiveSync('a1', 's1', providerItem(codes[0]))));
      assert.equal(await priceOf('a1'), null);
      assert.equal((await pool.request().query('SELECT COUNT(*) AS n FROM dbo.AsinHistory;')).recordset[0].n, 0);
      assert.equal((await store.get('s1', admitted.run.runId)).lastResult.pending, 1);
      await pool.request().query('DROP TRIGGER dbo.FailLiveResult;');
      const applied = await service._runContext.run({ run: admitted.run }, () => service._updateAsinFromLiveSync('a1', 's1', providerItem(codes[0])));
      assert.equal(applied, true);
      assert.equal(await priceOf('a1'), 199.25);
      assert.equal(await service._runContext.run({ run: admitted.run }, () => service._updateAsinFromLiveSync('a1', 's1', providerItem(codes[0]))), false);
      assert.equal((await pool.request().query('SELECT COUNT(*) AS n FROM dbo.AsinHistory;')).recordset[0].n, 1);
      assert.equal((await store.finish(admitted.run)).status, 'COMPLETED');
      assert.equal(await priceOf('other'), null);
    });

    await t.test('only an authorized completed run advances the seller timestamp and appends its rule event atomically', async subtest => {
      await reset();
      await require('../migrations/149_rules_v2_lifecycle').up(pool);
      await require('../migrations/150_rules_v2_execution').up(pool);
      await require('../migrations/152_rules_v2_dispatch').up(pool);
      const flags = ['AUTOMATION_ENABLED', 'RULES_V2_DISPATCH_ENABLED'];
      const previous = flags.map(k => process.env[k]);
      subtest.after(() => flags.forEach((k, i) => {
        if (previous[i] === undefined) delete process.env[k];
        else process.env[k] = previous[i];
      }));
      flags.forEach(k => { process.env[k] = 'true'; });
      const service = newService();
      const start = async () => {
        const {run} = await store.admit({sellerId: 's1', userId: 'manager', asinCodes: [codes[0]]});
        await store.claim(run);
        await service._runContext.run({run}, () => service._updateAsinFromLiveSync('a1','s1',providerItem(codes[0])));
        return run;
      };
      const first = await start();
      await assert.rejects(store.finish({...first, userId:'admin'}), {code: 'seller_sync_lease_lost'});
      const events = async () => (await pool.request().query(
        'SELECT SourceKey,SellerId,EventId FROM dbo.RulesV2SyncEvents;')).recordset;
      await pool.request().query(`CREATE TRIGGER dbo.FailRuleSyncEvent ON dbo.RulesV2SyncEvents AFTER INSERT AS
        BEGIN THROW 54701,'Injected rule event failure.',1; END;`);
      await assert.rejects(store.finish(first));
      assert.equal((await store.get('s1',first.runId)).status, 'RUNNING');
      assert.equal((await pool.request().query("SELECT LastSyncAt FROM dbo.Sellers WHERE Id='s1'")).recordset[0].LastSyncAt, null);
      assert.deepEqual(await events(), []);
      await pool.request().query('DROP TRIGGER dbo.FailRuleSyncEvent;');
      assert.equal((await store.finish(first)).status, 'COMPLETED');
      const expectedEvents = [{ SourceKey: 'AMAZON_CATALOG', SellerId: 's1', EventId: first.runId }];
      assert.deepEqual(await events(), expectedEvents);
      const timestamps = async () => (await pool.request().input('id',sql.VarChar(50),first.runId).query(`
        SELECT (SELECT EndTime FROM dbo.LiveSyncRuns WHERE Id=@id) AS finished,
          (SELECT LastSyncAt FROM dbo.Sellers WHERE Id='s1') AS synced,
          (SELECT LastScrapedAt FROM dbo.Sellers WHERE Id='s1') AS scraped,
          (SELECT LastSyncAt FROM dbo.Sellers WHERE Id='s2') AS other;`)).recordset[0];
      const expected = await timestamps();
      assert.ok(expected.synced instanceof Date);
      assert.equal(expected.synced.getTime(), expected.finished.getTime());
      assert.equal(expected.scraped.toISOString().slice(0,10), '2026-01-01');
      assert.equal(expected.other, null);
      const second = await start();
      await pool.request().query("DELETE dbo.UserSellers WHERE UserId='manager' AND SellerId='s1';");
      assert.equal((await store.finish(second)).status, 'CANCELLED');
      assert.deepEqual(await timestamps(), expected);
      await assert.rejects(store.finish(first), {code: 'seller_sync_lease_lost'});
      assert.deepEqual(await timestamps(), expected);
      assert.deepEqual(await events(), expectedEvents);
    });

    await t.test('a zero-row SQL update cannot record success or history', async () => {
      await reset();
      const service = newService();
      const admitted = await store.admit({ sellerId: 's1', userId: 'manager', asinCodes: [codes[0]] });
      await store.claim(admitted.run);
      const OriginalRequest = sql.Request;
      let injected = false;
      // A SQL-side failure point removes the target inside the transaction
      // immediately before the real catalog UPDATE. The driver executes SQL
      // and reports the genuine zero-row result; no row counts are mocked.
      sql.Request = class extends OriginalRequest {
        constructor(parent) { super(parent); this.fixtureParent = parent; }
        async query(statement) {
          if (!injected && /UPDATE Asins SET/.test(statement) && /WHERE Id = @asinId/.test(statement)) {
            injected = true;
            await new OriginalRequest(this.fixtureParent).query("DELETE dbo.Asins WHERE Id='a1';");
          }
          return super.query(statement);
        }
      };
      try {
        await assert.rejects(service._runContext.run({ run: admitted.run }, () => service._updateAsinFromLiveSync('a1', 's1', providerItem(codes[0]))), error => error.code === 'seller_sync_write_conflict');
      } finally { sql.Request = OriginalRequest; }
      assert.equal(injected, true);
      assert.equal(await priceOf('a1'), null, 'The entire failed write, including the fixture deletion, rolled back');
      assert.equal((await store.get('s1', admitted.run.runId)).lastResult.pending, 1);
      assert.equal((await pool.request().query('SELECT COUNT(*) AS n FROM dbo.AsinHistory;')).recordset[0].n, 0);
      await assert.rejects(store.mark(admitted.run, 'not-in-this-run', 'COMPLETED'), error => error.code === 'seller_sync_result_conflict');
      assert.equal((await store.get('s1', admitted.run.runId)).lastResult.success, 0);
    });

    await t.test('expired owner becomes interrupted and scoped retry cannot repeat completed rows', async () => {
      await reset();
      const service = newService();
      const admitted = await store.admit({ sellerId: 's1', userId: 'manager', asinCodes: codes.slice(0, 2) });
      await store.claim(admitted.run);
      await service._runContext.run({ run: admitted.run }, () => service._updateAsinFromLiveSync('a1', 's1', providerItem(codes[0])));
      await pool.request().input('id', sql.VarChar(50), admitted.run.runId).query("UPDATE dbo.LiveSyncRuns SET LeaseExpiresAt=DATEADD(second,-1,SYSUTCDATETIME()) WHERE Id=@id;");
      const otherWorker = newService();
      const interrupted = await otherWorker.getSellerLiveSyncStatus('s1', admitted.run.runId);
      assert.equal(interrupted.status, 'INTERRUPTED');
      assert.deepEqual([interrupted.lastResult.success, interrupted.lastResult.pending], [1, 1]);
      await assert.rejects(store.heartbeat(admitted.run), error => error.code === 'seller_sync_lease_lost');
      await assert.rejects(service._runContext.run({ run: admitted.run }, () => service._updateAsinFromLiveSync('a2', 's1', providerItem(codes[1]))), error => error.code === 'seller_sync_lease_lost');
      assert.equal(await priceOf('a2'), null);
      const result = await otherWorker.syncSellerLiveData('s1', { userId: 'manager', retryRunId: admitted.run.runId });
      assert.notEqual(result.runId, admitted.run.runId);
      assert.equal(result.status, 'COMPLETED');
      assert.equal(result.totalAsins, 1);
      assert.deepEqual(transport.requests, [[codes[1]]]);
      assert.equal(await priceOf('a3'), null);
      assert.equal((await store.get('s1', admitted.run.runId)).status, 'INTERRUPTED');
      assert.equal((await store.get('s1')).runId, result.runId);
    });

    await t.test('all pending rows survive no-credential and quota pauses across later batches', async () => {
      await reset();
      transport.noCredential = true;
      const deferred = await newService().syncSellerLiveData('s1', { userId: 'manager' });
      assert.equal(deferred.status, 'DEFERRED');
      assert.equal(deferred.totalAsins, 12);
      assert.equal(deferred.pendingAsinsCount, 12);
      assert.equal(deferred.failedAsins, 0);
      assert.equal(transport.requests.length, 0);
      assert.equal((await newService().getSellerLiveSyncStatus('s1', deferred.runId)).status, 'DEFERRED');
      await reset();
      transport.remaining = 1;
      const partial = await newService().syncSellerLiveData('s1', { userId: 'manager' });
      assert.equal(partial.status, 'PARTIAL');
      assert.deepEqual([partial.updatedAsins, partial.failedAsins, partial.pendingAsinsCount], [10, 0, 2]);
      assert.equal(partial.pausedReason, 'CREATORS_TPD');
      assert.equal(transport.requests.length, 1);
    });

    await t.test('selected partial failure retries only failed items with truthful counts', async () => {
      await reset();
      transport.mode = 'missing-second';
      const initial = await newService().syncSellerLiveData('s1', { userId: 'manager', asinCodes: codes.slice(0, 2) });
      assert.equal(initial.status, 'PARTIAL');
      assert.deepEqual([initial.totalAsins, initial.updatedAsins, initial.failedAsins, initial.pendingAsinsCount], [2, 1, 1, 0]);
      assert.deepEqual(transport.browserRequests, [codes[1]]);
      transport.mode = 'success';
      transport.requests = [];
      const retried = await newService().syncSellerLiveData('s1', { userId: 'manager', retryRunId: initial.runId });
      assert.equal(retried.status, 'COMPLETED');
      assert.deepEqual(transport.requests, [[codes[1]]]);
      assert.equal((await store.get('s1', initial.runId)).status, 'PARTIAL');
      assert.equal(await priceOf('a3'), null);
      assert.ok(transport.emitted.every(([, payload]) => !Object.hasOwn(payload, 'sellerId') && !Object.hasOwn(payload, 'failedAsinCodes') && !Object.hasOwn(payload, 'totalAsins')));
    });

    await t.test('pause, revoked assignment and disabled account stop writes after provider completion', async () => {
      for (const [label, mutation] of [
        ['pause', "UPDATE dbo.Sellers SET IsActive=0 WHERE Id='s1';"],
        ['marketplace', "UPDATE dbo.Sellers SET Marketplace='amazon.com' WHERE Id='s1';"],
        ['assignment', "DELETE dbo.UserSellers WHERE UserId='manager' AND SellerId='s1';"],
        ['account', "UPDATE dbo.Users SET IsActive=0 WHERE Id='manager';"],
        ['permission', "UPDATE dbo.Users SET ExcludedPermissions='[\"scraping_manage\"]' WHERE Id='manager';"],
      ]) {
        await reset();
        transport.hook = async () => { await pool.request().query(mutation); };
        const result = await newService().syncSellerLiveData('s1', { userId: 'manager', asinCodes: [codes[0]] });
        assert.equal(result.status, 'CANCELLED', label);
        assert.equal(result.updatedAsins, 0, label);
        assert.equal(result.pendingAsinsCount, 1, label);
        assert.equal(await priceOf('a1'), null, label);
        assert.equal((await pool.request().query('SELECT COUNT(*) AS n FROM dbo.AsinHistory;')).recordset[0].n, 0, label);
      }
    });

    await t.test('row archival after admission is skipped and never reactivated', async () => {
      await reset();
      transport.hook = async () => { await pool.request().query("UPDATE dbo.Asins SET Status='Archived' WHERE Id='a1';"); };
      const result = await newService().syncSellerLiveData('s1', { userId: 'manager', asinCodes: codes.slice(0, 2) });
      assert.equal(result.status, 'PARTIAL');
      assert.deepEqual([result.updatedAsins, result.skippedAsins, result.failedAsins, result.pendingAsinsCount], [1, 1, 0, 0]);
      assert.equal(await priceOf('a1'), null);
      assert.equal((await pool.request().query("SELECT Status FROM dbo.Asins WHERE Id='a1';")).recordset[0].Status, 'Archived');
      assert.equal((await pool.request().query("SELECT COUNT(*) AS n FROM dbo.AsinHistory WHERE AsinId='a1';")).recordset[0].n, 0);
      for (const id of ['archived','inactive','paused','pause-owned','other']) assert.equal(await priceOf(id), null);
    });

    await t.test('a parent crash after a committed fallback page retries only unresolved records', async () => {
      await reset();
      const { run } = await store.admit({ sellerId: 's1', userId: 'manager', asinCodes: codes.slice(0, 2) });
      await store.claim(run);
      // Run the durable child independently, without a live parent observer to reconcile its receipt.
      const { PlaywrightScraperRunner } = require('../services/playwrightScraperRunner');
      const worker = new PlaywrightScraperRunner({ pool, sql, autoRun: false, provider: {
        scrapeAsin: async () => ({ title: 'Child captured product', currentPrice: 137, soldBy: 'Observed Merchant' }),
      } });
      const child = await worker.startJob({ sellerId: 's1', userId: 'manager', asins: [{ Id: 'a1' }],
        jobType: 'API_FALLBACK', targetType: 'BULK', parentRunId: run.runId, parentLeaseToken: run.token });
      assert.equal((await worker.runJob(child.jobId)).status, 'COMPLETED');
      assert.deepEqual((await store.items(run)).map(item => item.Status), ['COMPLETED', 'PENDING']);
      await pool.request().input('id', sql.VarChar(50), run.runId)
        .query('UPDATE dbo.LiveSyncRuns SET LeaseExpiresAt=DATEADD(second,-1,SYSUTCDATETIME()) WHERE Id=@id;');
      assert.equal((await store.get('s1', run.runId)).status, 'INTERRUPTED');
      const retry = await newService().syncSellerLiveData('s1', { userId: 'manager', retryRunId: run.runId });
      assert.deepEqual([retry.status, retry.totalAsins, retry.updatedAsins], ['COMPLETED', 1, 1]);
      assert.deepEqual(transport.requests, [[codes[1]]]);
      assert.equal(await priceOf('a1'), 137);
    });

    await t.test('mixed API batch preserves complete rows and applies the native job only to incomplete catalog IDs', async () => {
      await reset();
      transport.mode = 'partial-offer';
      transport.browserHook = async code => ({
        title: 'Page title ' + code, currentPrice: 155,
        soldBy: code === codes[1] ? 'Observed Merchant' : null,
      });
      const result = await newService().syncSellerLiveData('s1', { userId: 'manager', asinCodes: codes.slice(0, 3) });
      assert.deepEqual([result.status, result.updatedAsins, result.failedAsins], ['PARTIAL', 2, 1]);
      assert.deepEqual([...transport.browserRequests].sort(), codes.slice(1, 3));
      const { recordset } = await pool.request().query(`
          SELECT a.Id,a.Title,a.SoldBy,a.BuyBoxWin,a.LastSyncSource
          FROM dbo.Asins a WHERE a.Id IN ('a1','a2','a3','other') ORDER BY a.Id;`);
      assert.equal(recordset[0].LastSyncSource, 'LIVE');
      assert.equal(recordset[1].SoldBy, 'Observed Merchant');
      assert.equal(recordset[1].LastSyncSource, 'SCRAPER');
      assert.equal(recordset[2].Title, 'Updated Product ' + codes[2]);
      assert.equal(recordset[2].BuyBoxWin, null);
      assert.equal(recordset[3].LastSyncSource, null);
      const details = await pool.request().query('SELECT AsinId,Status FROM dbo.ScrapeJobDetails ORDER BY AsinId;');
      assert.deepEqual(details.recordset, [{ AsinId: 'a2', Status: 'COMPLETED' }, { AsinId: 'a3', Status: 'FAILED' }]);
    });

    await t.test('a name-only API winner is checked on the page and omitted listing content survives', async () => {
      await reset();
      transport.mode = 'name-only';
      await pool.request().query(`
        UPDATE dbo.Asins SET ImageUrl='main.jpg',Images='["main.jpg","detail.jpg"]',ImagesCount=2,
          VariantImages='["detail.jpg"]',BulletPoints=1,BulletPointsText='["Original bullet"]',
          Dimensions='{"width":10}' WHERE Id='a1';`);
      const observation = () => pool.request().query(`
        SELECT ImageUrl,Images,ImagesCount,VariantImages,BulletPoints,BulletPointsText,Dimensions,
          ScrapeStatus,FeaturedOfferMerchantId,BuyBoxWin FROM dbo.Asins WHERE Id='a1';`)
        .then(result => result.recordset[0]);
      let pending;
      transport.browserHook = async () => {
        pending = await observation();
        return { title: 'Product', soldBy: 'Cocoblu Retail', merchantId: 'FOREIGNMERCHANT' };
      };
      const result = await newService().syncSellerLiveData('s1', { userId: 'manager', asinCodes: [codes[0]] });
      assert.deepEqual(transport.browserRequests, [codes[0]]);
      assert.equal(result.status, 'COMPLETED');
      assert.equal(pending.ScrapeStatus, 'PENDING');
      const stored = await observation();
      assert.deepEqual(stored, {
        ImageUrl: 'main.jpg', Images: '["main.jpg","detail.jpg"]', ImagesCount: 2,
        VariantImages: '["detail.jpg"]', BulletPoints: 1, BulletPointsText: '["Original bullet"]',
        Dimensions: '{"width":10}', ScrapeStatus: 'COMPLETED', FeaturedOfferMerchantId: 'FOREIGNMERCHANT', BuyBoxWin: false,
      });
    });

    await t.test('full fallback counts once and late data cannot write after parent lease invalidation', async () => {
      await reset();
      transport.noCredential = true;
      transport.browserHook = async () => ({ soldBy: 'Captured Merchant', title: 'Fallback product', currentPrice: 155, mrp: 199, rating: 4, reviewCount: 10, hasAplus: true });
      const successful = newService();
      successful._config.fallbackToScraperOnTpd = true;
      const result = await successful.syncSellerLiveData('s1', { userId: 'manager', asinCodes: [codes[0]] });
      assert.equal(result.status, 'COMPLETED');
      assert.deepEqual([result.updatedAsins, result.failedAsins, result.pendingAsinsCount], [1, 0, 0]);
      assert.equal(result.pausedReason, null);
      assert.equal(await priceOf('a1'), 155);
      assert.deepEqual(transport.browserRequests, [codes[0]]);
      const child = (await pool.request().query('SELECT JobType,ParentLiveRunId FROM dbo.ScrapeJobHistory;')).recordset;
      assert.deepEqual(child, [{ JobType: 'API_FALLBACK', ParentLiveRunId: result.runId }]);
      await reset();
      transport.noCredential = true;
      transport.browserHook = async () => {
        await pool.request().query("UPDATE dbo.LiveSyncRuns SET LeaseExpiresAt=DATEADD(second,-1,SYSUTCDATETIME()) WHERE SellerScopeId='s1' AND Status='RUNNING';");
        return { soldBy: 'Captured Merchant', title: 'Late fallback product', currentPrice: 777, rating: 5, reviewCount: 99, hasAplus: true };
      };
      const late = newService();
      late._config.fallbackToScraperOnTpd = true;
      const interrupted = await late.syncSellerLiveData('s1', { userId: 'manager', asinCodes: [codes[0]] });
      assert.equal(interrupted.status, 'INTERRUPTED');
      assert.equal(interrupted.updatedAsins, 0);
      assert.equal(interrupted.pendingAsinsCount, 1);
      assert.equal(await priceOf('a1'), null);
      assert.equal((await pool.request().query('SELECT COUNT(*) AS n FROM dbo.AsinHistory;')).recordset[0].n, 0);
    });

    await t.test('all failed and throttled runs never become completed and redact provider errors', async () => {
      await reset();
      transport.mode = 'fail';
      const failed = await newService().syncSellerLiveData('s1', { userId: 'manager', asinCodes: codes.slice(0, 2) });
      assert.equal(failed.status, 'FAILED');
      assert.equal(failed.failedAsins, 2);
      assert.equal(failed.pendingAsinsCount, 0);
      assert.equal(transport.requests.length, 2);
      const status = await store.get('s1', failed.runId);
      assert.ok(!JSON.stringify(status).includes('PRIVATE_PROVIDER_DETAIL'));
      await reset();
      transport.mode = 'throttle';
      const throttled = await newService().syncSellerLiveData('s1', { userId: 'manager', asinCodes: codes.slice(0, 2) });
      assert.equal(throttled.status, 'DEFERRED');
      assert.equal(throttled.pendingAsinsCount, 2);
      assert.equal(throttled.failedAsins, 0);
      assert.equal(throttled.pausedReason, 'CREATORS_THROTTLED');
      assert.equal(transport.requests.length, 2);
    });
  } finally {
    for (const [id, cached] of saved.reverse()) {
      if (cached) require.cache[id] = cached;
      else delete require.cache[id];
    }
    if (pool) await pool.close().catch(() => {});
    if (created && admin) await admin.request().query(`ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}];`);
    if (admin) await admin.close().catch(() => {});
  }
});
