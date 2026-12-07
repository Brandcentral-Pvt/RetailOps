'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

// Only SQL and the production runner/store/access checker execute here. The
// provider is injected and has no browser, network or external credentials.
test('Sellers Phase 6 SQL: durable scraper leases, fencing, cancellation and catalog commits', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 180000,
}, async t => {
  const sql = require(process.env.ADS_TEST_MSSQL_MODULE || 'mssql');
  const config = {
    server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    connectionTimeout: 2000, requestTimeout: 15000, pool: { max: 20, min: 0 },
    options: { trustServerCertificate: true, encrypt: false, useUTC: false },
  };
  const database = `SellerPhase6Scraper_${process.pid}_${Date.now()}`;
  let admin, pool, created = false;
  const saved = [];
  for (let attempt = 0; attempt < 40; attempt++) {
    const candidate = new sql.ConnectionPool(config);
    try { admin = await candidate.connect(); break; }
    catch { await candidate.close().catch(() => {}); await new Promise(resolve => setTimeout(resolve, 1000)); }
  }
  assert.ok(admin, 'Disposable localhost SQL Server did not become available');
  try {
    await admin.request().query(`CREATE DATABASE [${database}]`); created = true;
    pool = await new sql.ConnectionPool({ ...config, database }).connect();
    await pool.request().query("CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN CONVERT(datetime2,'2026-11-30T10:00:00'); END;");
    await pool.request().query(`
      CREATE TABLE dbo.Roles(Id varchar(50) PRIMARY KEY,Name nvarchar(50),DisplayName nvarchar(100),IsActive bit NOT NULL);
      INSERT dbo.Roles VALUES('admin-role','admin','Administrator',1),('manager-role','brand_manager','Brand manager',1);
      CREATE TABLE dbo.Users(Id varchar(50) PRIMARY KEY,RoleId varchar(50),IsActive bit NOT NULL,
        ExtraPermissions nvarchar(max),ExcludedPermissions nvarchar(max),ForcePasswordReset bit DEFAULT 0,
        PasswordExpiresAt datetime2,IsFirstLogin bit DEFAULT 0,SetupCompletedAt datetime2);
      INSERT dbo.Users(Id,RoleId,IsActive) VALUES('admin','admin-role',1),('manager','manager-role',1);
      CREATE TABLE dbo.Permissions(Id varchar(50) PRIMARY KEY,Name nvarchar(100));
      INSERT dbo.Permissions VALUES('scrape','scraping_manage'),('sellers','seller_view'),('amazon','marketplace_amazon');
      CREATE TABLE dbo.RolePermissions(RoleId varchar(50),PermissionId varchar(50),PRIMARY KEY(RoleId,PermissionId));
      INSERT dbo.RolePermissions SELECT r.Id,p.Id FROM dbo.Roles r CROSS JOIN dbo.Permissions p;
      CREATE TABLE dbo.Sellers(Id varchar(50) PRIMARY KEY,Name nvarchar(255),Marketplace nvarchar(50),SellerId nvarchar(100),IsActive bit NOT NULL);
      INSERT dbo.Sellers VALUES('s1','First seller','amazon.in','MERCHANT1',1),('s2','Other seller','amazon.in','MERCHANT2',1),('s3','Third seller','amazon.in','MERCHANT3',1);
      CREATE TABLE dbo.UserSellers(UserId varchar(50),SellerId varchar(50),PRIMARY KEY(UserId,SellerId));
      INSERT dbo.UserSellers VALUES('manager','s1');
      CREATE TABLE dbo.UserBrandManagers(UserId varchar(50),BrandManagerId varchar(50));
      CREATE TABLE dbo.Asins(Id varchar(50) PRIMARY KEY,AsinCode nvarchar(20),SellerId varchar(50),Title nvarchar(255),Marketplace nvarchar(50),
        SoldBy nvarchar(255),SoldBySec nvarchar(255),BuyBoxes nvarchar(max),AllOffers nvarchar(max),BuyBoxWin bit,Brand nvarchar(255),Category nvarchar(255),ImageUrl nvarchar(max),AvailabilityStatus nvarchar(255),
        Mrp decimal(18,2),CurrentPrice decimal(18,2),BSR int,Rating decimal(3,2),ReviewCount int,HasAplus bit,
        Status nvarchar(50),SellerPauseOwned bit NOT NULL DEFAULT 0,ScrapeStatus nvarchar(20),LastScrapeStatus nvarchar(20),
        LastScrapeError nvarchar(max),LastScrapedAt datetime2,LastSyncSource nvarchar(50),CreatedAt datetime2,UpdatedAt datetime2);
      CREATE TABLE dbo.ScrapeJobHistory(Id nvarchar(50) PRIMARY KEY,JobType nvarchar(50) NOT NULL DEFAULT 'SCRAPE',
        Status nvarchar(20) NOT NULL DEFAULT 'QUEUED',TargetType nvarchar(20) NOT NULL DEFAULT 'SELLER',TargetId nvarchar(50),InitiatedBy nvarchar(50),
        TotalAsins int NOT NULL DEFAULT 0,CompletedAsins int NOT NULL DEFAULT 0,FailedAsins int NOT NULL DEFAULT 0,
        StartedAt datetime2,FinishedAt datetime2,Error nvarchar(max),CreatedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate(),UpdatedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate());
      CREATE TABLE dbo.ScrapeJobDetails(Id nvarchar(50) PRIMARY KEY,JobId nvarchar(50) NOT NULL,AsinId nvarchar(50) NOT NULL,
        AsinCode nvarchar(20) NOT NULL,Status nvarchar(20) NOT NULL DEFAULT 'PENDING',Attempts int NOT NULL DEFAULT 0,
        Error nvarchar(max),ScrapedAt datetime2,CreatedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate(),UpdatedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate());
      INSERT dbo.ScrapeJobHistory(Id,Status,TotalAsins,CompletedAsins,FinishedAt) VALUES('legacy-terminal','COMPLETED',1,1,'2026-10-01');
      INSERT dbo.ScrapeJobDetails(Id,JobId,AsinId,AsinCode,Status) VALUES('legacy-detail','legacy-terminal','legacy-asin','LEGACY','COMPLETED');
      CREATE TABLE dbo.FixtureWrites(Id int IDENTITY PRIMARY KEY,AsinId varchar(50));
      CREATE TABLE dbo.FixtureCatalogFailures(AsinId varchar(50) PRIMARY KEY);
      CREATE TABLE dbo.FixtureDetailFailures(AsinId varchar(50) PRIMARY KEY);
    `);
    await pool.request().query(`CREATE TRIGGER dbo.FixtureCatalogAudit ON dbo.Asins AFTER UPDATE AS BEGIN
      SET NOCOUNT ON;
      IF UPDATE(Rating) BEGIN
        IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.FixtureCatalogFailures f ON f.AsinId=i.Id) THROW 51001,'Injected catalog write failure',1;
        INSERT dbo.FixtureWrites(AsinId) SELECT Id FROM inserted;
      END;
    END;`);
    await pool.request().query(`CREATE TRIGGER dbo.FixtureDetailFailure ON dbo.ScrapeJobDetails AFTER UPDATE AS BEGIN
      SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.FixtureDetailFailures f ON f.AsinId=i.AsinId WHERE i.Status='COMPLETED')
        THROW 51002,'Injected detail write failure',1;
    END;`);
    const dbPath = require.resolve('../database/db'); saved.push([dbPath, require.cache[dbPath]]);
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { sql, getPool: async () => pool } };
    for (const path of ['../services/accessProfileService', '../services/sellerSyncExecutionAccess']) {
      const id = require.resolve(path); saved.push([id, require.cache[id]]); delete require.cache[id];
    }
    const { assertSyncExecutionAccess } = require('../services/sellerSyncExecutionAccess');
    const { PlaywrightScraperRunner } = require('../services/playwrightScraperRunner');
    const migration = require('../migrations/113_scraper_job_leases');
    await migration.up(pool); await migration.up(pool);
    const offerMigration = require('../migrations/148_featured_offer_merchant');
    await offerMigration.up(pool); await offerMigration.up(pool);
    let queryTransform = null, beforeQuery = null;
    const transactionQueries = [];
    class ObservedTransaction extends sql.Transaction {
      request() {
        const request = super.request(), query = request.query.bind(request);
        request.query = async (text, ...args) => {
          transactionQueries.push(text);
          if (beforeQuery) await beforeQuery(text, request);
          return query(queryTransform ? queryTransform(text) : text, ...args);
        };
        return request;
      }
    }
    const observedSql = { ...sql, Transaction: ObservedTransaction };
    const product = { title: 'Offline fixture product', rating: 4.25, reviewCount: 123, hasAplus: true };
    const fakeProvider = { getCurrentConcurrency: () => 1, scrapeAsin: async () => product };
    const makeRunner = (provider = fakeProvider) => new PlaywrightScraperRunner({ pool, sql: observedSql,
      assertAccess: assertSyncExecutionAccess, provider, socket: { getIo: () => null }, logger: { error() {} },
      autoRun: false, interChunkDelay: 0, interBatchDelay: 0, maxConcurrentJobs: 2 });
    let sequence = 0;
    async function seed(prefix, count = 1, sellerId = 's1', status = 'Active') {
      const rows = Array.from({ length: count }, (_, i) => ({ Id: `${prefix}-${i}`, AsinCode: `B${String(++sequence).padStart(9, '0')}`, SellerId: sellerId, Status: status }));
      await pool.request().input('rows', sql.NVarChar(sql.MAX), JSON.stringify(rows)).query(`
        INSERT dbo.Asins(Id,AsinCode,SellerId,Status,Title,CurrentPrice,BSR,Rating,ReviewCount,HasAplus,LastScrapedAt)
        SELECT Id,AsinCode,SellerId,Status,'Old title',100,10,1.00,2,0,'2026-01-01'
        FROM OPENJSON(@rows) WITH(Id varchar(50),AsinCode nvarchar(20),SellerId varchar(50),Status nvarchar(50));`);
      return rows;
    }
    const admit = (app, asins, extra = {}) => app.startJob({ sellerId: 's1', asins, userId: 'admin', ...extra });
    const rows = async text => (await pool.request().query(text)).recordset;
    const catalog = async id => (await pool.request().input('id', sql.VarChar(50), id).query('SELECT * FROM dbo.Asins WHERE Id=@id')).recordset[0];
    const expire = async id => pool.request().input('id', sql.NVarChar(50), id).query("UPDATE dbo.ScrapeJobHistory SET LeaseExpiresAt=DATEADD(second,-1,SYSUTCDATETIME()),CreatedAt=DATEADD(day,-10,dbo.GetEnvDate()) WHERE Id=@id;");
    const gateProvider = () => {
      let release, entered;
      const entry = new Promise(resolve => { entered = resolve; });
      const pending = new Promise(resolve => { release = resolve; });
      return { entry, release: () => release(product), provider: { getCurrentConcurrency: () => 1, scrapeAsin: async code => { entered(code); return pending; } } };
    };
    async function reset() {
      queryTransform = null; beforeQuery = null; transactionQueries.length = 0;
      await pool.request().query(`DELETE dbo.ScrapeJobDetails; DELETE dbo.ScrapeJobHistory; DELETE dbo.FixtureWrites;
        DELETE dbo.FixtureCatalogFailures; DELETE dbo.FixtureDetailFailures; DELETE dbo.Asins;
        UPDATE dbo.Sellers SET IsActive=1,Marketplace='amazon.in';
        UPDATE dbo.Users SET IsActive=1,ExcludedPermissions=NULL,ExtraPermissions=NULL,ForcePasswordReset=0;
        DELETE dbo.UserSellers; INSERT dbo.UserSellers VALUES('manager','s1');`);
    }
    const scenario = (name, body) => t.test(name, { timeout: 30000 }, async () => { await reset(); await body(); });

    await t.test('migration is additive and idempotent for terminal historical rows', async () => {
      const old = (await rows("SELECT * FROM dbo.ScrapeJobHistory WHERE Id='legacy-terminal'"))[0];
      assert.equal(old.Status, 'COMPLETED'); assert.equal(old.CompletedAsins, 1); assert.equal(old.LeaseToken, null);
      assert.equal((await rows("SELECT * FROM dbo.ScrapeJobDetails WHERE Id='legacy-detail'"))[0].Status, 'COMPLETED');
      assert.equal((await rows("SELECT COUNT(*) AS n FROM sys.indexes WHERE name='IX_ScrapeJobDetails_Commit'"))[0].n, 1);
    });

    await scenario('saving a new primary merchant replaces the old identity and corrects a stale loss', async () => {
      const [item] = await seed('offer');
      const page = {...product, soldBy: 'Cocoblu Retail', merchantId: 'A1WYWER0W24N8S', currentPrice: 250};
      const app = makeRunner({getCurrentConcurrency: () => 1, scrapeAsin: async () => page});
      const sync = async () => {
        const receipt = await admit(app, [item]);
        assert.equal((await app.runJob(receipt.jobId)).status, 'COMPLETED');
        return catalog(item.Id);
      };
      let saved = await sync();
      assert.equal(saved.BuyBoxWin, true);
      assert.equal(saved.FeaturedOfferMerchantId, page.merchantId);
      assert.equal(saved.CurrentPrice, 250);
      page.merchantId = 'FOREIGN123';
      assert.equal((await sync()).BuyBoxWin, false);
      page.merchantId = null; page.soldBy = 'ETrade Online';
      saved = await sync();
      assert.equal(saved.FeaturedOfferMerchantId, null);
      assert.equal(saved.BuyBoxWin, true);
      page.soldBy = null;
      assert.equal((await sync()).BuyBoxWin, null);
    });

    await scenario('four workers admit one complete 500 item job with bounded set based persistence', async () => {
      const items = await seed('batch', 500);
      const apps = Array.from({ length: 4 }, () => makeRunner());
      const accepted = await Promise.all(apps.map(app => admit(app, [...items, items[0]].map(row => ({ ...row, AsinCode: 'CLIENT-SPOOF' })))));
      assert.equal(new Set(accepted.map(job => job.jobId)).size, 1);
      assert.equal(accepted.filter(job => !job.resumed).length, 1);
      assert.ok(accepted.every(job => job.total === 500 && job.accepted));
      assert.equal((await rows('SELECT COUNT(*) AS n FROM dbo.ScrapeJobHistory'))[0].n, 1);
      assert.equal((await rows('SELECT COUNT(*) AS n FROM dbo.ScrapeJobDetails'))[0].n, 500);
      assert.equal((await rows("SELECT COUNT(*) AS n FROM dbo.ScrapeJobDetails WHERE AsinCode='CLIENT-SPOOF'"))[0].n, 0);
      assert.equal(transactionQueries.filter(query => /INSERT dbo.ScrapeJobDetails/.test(query)).length, 1);
      assert.ok(transactionQueries.length < 70, `admission used ${transactionQueries.length} round trips`);
      await assert.rejects(admit(apps[0], [items[0]], { targetType: 'BULK', sellerId: null }), { code: 'scraper_scope_busy' });
      await assert.rejects(admit(apps[0], await seed('different')), { code: 'scraper_scope_busy' });
      assert.equal((await catalog(items[0].Id)).Status, 'Active');
    });

    await scenario('shared claims and the concurrency cap do not depend on process memory or Redis', async () => {
      const apps = Array.from({ length: 4 }, () => makeRunner());
      const stores = await Promise.all(apps.map(app => app._store()));
      const first = await admit(apps[0], await seed('first'));
      const claims = await Promise.all(stores.map(store => store.claim(first.jobId)));
      assert.equal(claims.filter(Boolean).length, 1);
      const winner = claims.find(Boolean);
      assert.equal(await stores[0].heartbeat(first.jobId, winner.LeaseToken), true);
      assert.equal(await stores[0].heartbeat(first.jobId, 'foreign-token'), false);
      const second = await admit(apps[1], await seed('second', 1, 's2'), { sellerId: 's2' });
      const third = await admit(apps[2], await seed('third', 1, 's3'), { sellerId: 's3' });
      const secondClaim = await stores[1].claim(second.jobId);
      assert.ok(secondClaim); assert.equal(await stores[2].claim(third.jobId), null);
      await stores[0].finish(first.jobId, winner.LeaseToken, new Error('Fixture stop'));
      assert.ok(await stores[2].claim(third.jobId));
      assert.equal((await rows("SELECT COUNT(*) AS n FROM dbo.ScrapeJobHistory WHERE Status='RUNNING' AND LeaseExpiresAt>SYSUTCDATETIME()"))[0].n, 2);
    });

    await scenario('restart resumes only unfinished persisted IDs, including jobs older than 48 hours', async () => {
      const items = await seed('resume', 3), first = makeRunner(), store = await first._store();
      const accepted = await admit(first, items), lease = await store.claim(accepted.jobId);
      const pending = await store.pending(accepted.jobId);
      assert.ok(pending.every(row => row.Id && !row.AsinId), 'resume maps AsinId to Id');
      const completed = await store.prepare(accepted.jobId, lease.LeaseToken, pending[0].DetailId);
      await store.commitItem(accepted.jobId, lease.LeaseToken, completed.DetailId, product, null);
      await store.prepare(accepted.jobId, lease.LeaseToken, pending[1].DetailId);
      await expire(accepted.jobId);
      assert.equal((await first.getJobStatus(accepted.jobId)).status, 'QUEUED');
      assert.equal((await first.getJobStatus(accepted.jobId)).recoveryPending, true);
      const calls = [];
      const restarted = makeRunner({ getCurrentConcurrency: () => 1, scrapeAsin: async code => { calls.push(code); return product; } });
      assert.deepEqual(await restarted.resumeInterruptedJobs(), { resumed: 1, found: 1 });
      const result = await restarted.runJob(accepted.jobId);
      assert.equal(result.status, 'COMPLETED'); assert.equal(result.totalAsins, 3); assert.equal(result.completedAsins, 3);
      assert.equal(calls.length, 2); assert.ok(!calls.includes(completed.AsinCode));
      assert.deepEqual((await rows('SELECT AsinId,COUNT(*) AS n FROM dbo.FixtureWrites GROUP BY AsinId')).map(row => row.n), [1, 1, 1]);
      assert.equal((await first.getJobDetails(accepted.jobId)).filter(row => row.Attempts === 2).length, 1);
      const before = await first.getJob(accepted.jobId);
      await assert.rejects(store.finish(accepted.jobId, lease.LeaseToken), { code: 'SCRAPER_LEASE_LOST' });
      assert.equal((await first.cancelJob(accepted.jobId, 'admin')).cancelled, false);
      assert.deepEqual(await first.getJob(accepted.jobId), before);
    });

    await scenario('an expired owner returning from the provider cannot write after replacement commits', async () => {
      const items = await seed('fence'), gate = gateProvider(), old = makeRunner(gate.provider), fresh = makeRunner();
      const accepted = await admit(old, items);
      const oldResult = old.runJob(accepted.jobId).then(value => ({ value }), error => ({ error }));
      await gate.entry; await expire(accepted.jobId);
      assert.equal((await fresh.runJob(accepted.jobId)).status, 'COMPLETED');
      gate.release();
      assert.equal((await oldResult).error?.code, 'SCRAPER_LEASE_LOST');
      assert.equal((await rows('SELECT COUNT(*) AS n FROM dbo.FixtureWrites'))[0].n, 1);
      assert.equal((await catalog(items[0].Id)).ReviewCount, 123);
      assert.equal((await fresh.getJobStatus(accepted.jobId)).completedAsins, 1);
    });

    await scenario('cross worker cancellation during a provider call prevents catalog commit', async () => {
      const items = await seed('cancel'), gate = gateProvider(), owner = makeRunner(gate.provider), other = makeRunner();
      const accepted = await admit(owner, items), work = owner.runJob(accepted.jobId);
      await gate.entry;
      assert.equal((await other.cancelJob(accepted.jobId, 'admin')).status, 'CANCELLING');
      assert.equal((await other.getJobStatus(accepted.jobId)).status, 'CANCELLING');
      gate.release();
      const final = await work;
      assert.equal(final.status, 'CANCELLED'); assert.equal(final.completedAsins, 0); assert.equal(final.cancelledAsins, 1);
      assert.equal((await catalog(items[0].Id)).Rating, 1);
      assert.equal((await rows('SELECT COUNT(*) AS n FROM dbo.FixtureWrites'))[0].n, 0);
    });

    await scenario('seller pause takes the seller lock before catalog mutation without a commit deadlock', async () => {
      const items = await seed('pause'), gate = gateProvider(), app = makeRunner(gate.provider);
      const accepted = await admit(app, items), work = app.runJob(accepted.jobId);
      await gate.entry;
      const pause = new sql.Transaction(pool); await pause.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      await pause.request().query("SELECT Id FROM dbo.Sellers WITH(UPDLOCK,HOLDLOCK) WHERE Id='s1';");
      gate.release();
      await new Promise(resolve => setTimeout(resolve, 20));
      await pause.request().query("UPDATE dbo.Sellers SET IsActive=0 WHERE Id='s1'; UPDATE dbo.Asins SET Status='Inactive',SellerPauseOwned=1 WHERE SellerId='s1';");
      await pause.commit();
      const final = await work;
      assert.equal(final.status, 'SKIPPED'); assert.equal(final.skippedAsins, 1);
      const row = await catalog(items[0].Id);
      assert.equal(row.Status, 'Inactive'); assert.equal(row.SellerPauseOwned, true); assert.equal(row.Rating, 1);
      assert.deepEqual(await app.getSellerAsins('s1'), []);
    });

    await scenario('admission filters archived, inactive and pause owned records and rejects paused sellers', async () => {
      const active = await seed('active'), archived = await seed('archived', 1, 's1', 'Archived');
      const inactive = await seed('inactive', 1, 's1', 'Inactive'), owned = await seed('owned');
      await pool.request().input('id', sql.VarChar(50), owned[0].Id).query('UPDATE dbo.Asins SET SellerPauseOwned=1 WHERE Id=@id');
      const app = makeRunner();
      assert.deepEqual((await app.getSellerAsins('s1')).map(row => row.Id), [active[0].Id]);
      for (const selection of [archived, inactive, owned]) await assert.rejects(admit(app, selection), { code: 'scraper_ineligible' });
      await pool.request().query("UPDATE dbo.Sellers SET IsActive=0 WHERE Id='s1'");
      await assert.rejects(admit(app, active), { code: 'seller_sync_paused' });
      assert.equal((await rows('SELECT COUNT(*) AS n FROM dbo.ScrapeJobHistory'))[0].n, 0);
    });

    await scenario('India scraper selects eligible local records and refuses other storefronts', async () => {
      const local = await seed('local'), foreign = await seed('foreign');
      await pool.request().query("UPDATE dbo.Sellers SET Marketplace='Amazon India' WHERE Id='s1'; UPDATE dbo.Asins SET Marketplace='amazon.com' WHERE Id='foreign-0';");
      const app = makeRunner();
      assert.deepEqual((await app.getSellerAsins('s1')).map(item => item.Id), [local[0].Id]);
      await assert.rejects(admit(app, foreign), { code: 'scraper_ineligible' });
      await pool.request().query("UPDATE dbo.Sellers SET Marketplace='amazon.com' WHERE Id='s1';");
      assert.deepEqual(await app.getSellerAsins('s1'), []);
      await assert.rejects(admit(app, local, { userId: null }), { code: 'scraper_ineligible' });
      assert.equal((await rows('SELECT COUNT(*) AS n FROM dbo.ScrapeJobHistory'))[0].n, 0);
    });

    await scenario('catalog archival and ownership changes during provider work preserve current records', async () => {
      for (const change of ["Status='Archived'", "Status='Inactive'", 'SellerPauseOwned=1', "SellerId='s2'", "AsinCode='REPLACED'", "Marketplace='amazon.co.uk'"]) {
        await reset();
        const items = await seed('changed'), gate = gateProvider(), app = makeRunner(gate.provider);
        const accepted = await admit(app, items), work = app.runJob(accepted.jobId);
        await gate.entry;
        await pool.request().input('id', sql.VarChar(50), items[0].Id).query(`UPDATE dbo.Asins SET ${change} WHERE Id=@id`);
        gate.release();
        assert.equal((await work).status, 'SKIPPED', change);
        assert.equal((await catalog(items[0].Id)).Rating, 1, change);
        assert.equal((await rows('SELECT COUNT(*) AS n FROM dbo.FixtureWrites'))[0].n, 0, change);
      }
    });

    await scenario('fresh account, permission and assignment revocation prevents background writes', async () => {
      for (const revoke of [
        "UPDATE dbo.Users SET IsActive=0 WHERE Id='manager'",
        "UPDATE dbo.Users SET ExcludedPermissions='[\"scraping_manage\"]' WHERE Id='manager'",
        "DELETE dbo.UserSellers WHERE UserId='manager'",
      ]) {
        await reset();
        const items = await seed('revoked', 1, 's1', 'Scraping'), gate = gateProvider(), app = makeRunner(gate.provider);
        const accepted = await admit(app, items, { userId: 'manager' }), work = app.runJob(accepted.jobId);
        await gate.entry; await pool.request().query(revoke); gate.release();
        const final = await work;
        assert.equal(final.status, 'CANCELLED'); assert.equal(final.completedAsins, 0);
        const row = await catalog(items[0].Id);
        assert.equal(row.Rating, 1); assert.equal(row.Status, 'Scraping', 'revoked actor cannot perform legacy cleanup');
        assert.equal((await rows('SELECT COUNT(*) AS n FROM dbo.FixtureWrites'))[0].n, 0);
      }
    });

    await scenario('cancellation rechecks current caller access, including every owner of a bulk job', async () => {
      const app = makeRunner(), first = await seed('owned'), second = await seed('foreign', 1, 's2');
      const accepted = await admit(app, [...first, ...second], { targetType: 'BULK', sellerId: null });
      await assert.rejects(app.cancelJob(accepted.jobId, 'manager'), { code: 'seller_sync_access_changed' });
      assert.equal((await (await app._store()).get(accepted.jobId)).CancelRequested, false);
      await pool.request().query("UPDATE dbo.Users SET ExcludedPermissions='[\"scraping_manage\"]' WHERE Id='admin'");
      await assert.rejects(app.cancelJob(accepted.jobId, 'admin'), { code: 'seller_sync_access_changed' });
      await pool.request().query("UPDATE dbo.Users SET ExcludedPermissions=NULL WHERE Id='admin'; UPDATE dbo.Sellers SET IsActive=0 WHERE Id='s1'");
      assert.equal((await app.cancelJob(accepted.jobId, 'admin')).status, 'CANCELLED', 'paused jobs can still be cancelled');
    });

    await scenario('mixed provider results are partial and explicit retry contains only failed items', async () => {
      const items = await seed('mixed', 2), failedCode = items[1].AsinCode;
      const app = makeRunner({ getCurrentConcurrency: () => 1, scrapeAsin: async code => {
        if (code === failedCode) throw new Error('provider password=private-token'); return product;
      } });
      const accepted = await admit(app, items), result = await app.runJob(accepted.jobId);
      assert.equal(result.status, 'PARTIAL'); assert.equal(result.completedAsins, 1); assert.equal(result.failedAsins, 1);
      assert.equal((await catalog(items[1].Id)).LastScrapedAt.toISOString().slice(0, 10), '2026-01-01', 'failure is not fresh data');
      assert.ok(!JSON.stringify(await app.getJobDetails(accepted.jobId)).includes('private-token'));
      const retry = makeRunner(), retryJob = await retry.retryJob(accepted.jobId, 'admin');
      assert.equal(retryJob.total, 1);
      assert.deepEqual((await retry.getJobDetails(retryJob.jobId)).map(row => row.AsinId), [items[1].Id]);
      assert.equal((await retry.runJob(retryJob.jobId)).status, 'COMPLETED');
      assert.deepEqual((await rows('SELECT AsinId,COUNT(*) AS n FROM dbo.FixtureWrites GROUP BY AsinId')).map(row => row.n), [1, 1]);
      const allFailed = await admit(app, [items[1]]);
      assert.equal((await app.runJob(allFailed.jobId)).status, 'FAILED');
    });

    await scenario('catalog or detail SQL failure rolls back the paired write and never reports completion', async () => {
      for (const table of ['FixtureCatalogFailures', 'FixtureDetailFailures']) {
        await reset(); const items = await seed('write-failure'), app = makeRunner();
        await pool.request().input('id', sql.VarChar(50), items[0].Id).query(`INSERT dbo.${table}(AsinId) VALUES(@id)`);
        const accepted = await admit(app, items), result = await app.runJob(accepted.jobId);
        assert.equal(result.status, 'FAILED', table); assert.equal(result.completedAsins, 0); assert.equal(result.failedAsins, 1);
        assert.equal((await catalog(items[0].Id)).Rating, 1);
        assert.equal((await rows('SELECT COUNT(*) AS n FROM dbo.FixtureWrites'))[0].n, 0, 'catalog update and audit rolled back with detail');
        assert.equal((await app.getJobDetails(accepted.jobId))[0].Status, 'FAILED');
        await pool.request().query(`DELETE dbo.${table}`);
        const retry = await app.retryJob(accepted.jobId, 'admin');
        assert.equal((await app.runJob(retry.jobId)).status, 'COMPLETED');
      }
    });

    await scenario('an actual zero affected catalog UPDATE fails instead of incrementing success', async () => {
      const items = await seed('zero'), app = makeRunner(), accepted = await admit(app, items);
      queryTransform = query => query.replace('FROM dbo.Asins a WHERE a.Id=@id AND a.SellerId=@seller', 'FROM dbo.Asins a WHERE 1=0 AND a.Id=@id AND a.SellerId=@seller');
      const result = await app.runJob(accepted.jobId); queryTransform = null;
      assert.equal(result.status, 'FAILED'); assert.equal(result.completedAsins, 0); assert.equal(result.failedAsins, 1);
      assert.equal((await catalog(items[0].Id)).Rating, 1);
      assert.equal((await rows('SELECT COUNT(*) AS n FROM dbo.FixtureWrites'))[0].n, 0);
    });

    await scenario('legacy Scraping cleanup is conservative and respects lifecycle ownership and active jobs', async () => {
      const app = makeRunner(), items = await seed('legacy-clean', 1, 's1', 'Scraping');
      const accepted = await admit(app, items);
      assert.equal((await app.runJob(accepted.jobId)).status, 'COMPLETED');
      assert.equal((await catalog(items[0].Id)).Status, 'Error');
      assert.match((await rows('SELECT Error FROM dbo.ScrapeJobDetails'))[0].Error, /Legacy synchronization state cleared to Error/);
      for (const change of ["Status='Archived'", "Status='Inactive'", 'SellerPauseOwned=1']) {
        await reset(); const selected = await seed('legacy-preserve', 1, 's1', 'Scraping');
        const queued = await admit(app, selected);
        await pool.request().query(`UPDATE dbo.Asins SET ${change}`);
        await app.cancelJob(queued.jobId, 'admin');
        const row = await catalog(selected[0].Id);
        assert.ok(['Archived', 'Inactive', 'Scraping'].includes(row.Status));
        assert.notEqual(row.Status, 'Active');
      }
      await reset(); const overlap = await seed('legacy-overlap', 1, 's1', 'Scraping');
      const own = await admit(app, overlap);
      await pool.request().input('asin', sql.VarChar(50), overlap[0].Id).input('code', sql.NVarChar(20), overlap[0].AsinCode).query(`
        INSERT dbo.ScrapeJobHistory(Id,TargetId,Status,TotalAsins) VALUES('other-old-job','s1','QUEUED',1);
        INSERT dbo.ScrapeJobDetails(Id,JobId,AsinId,AsinCode,SellerId) VALUES('other-old-detail','other-old-job',@asin,@code,'s1');`);
      await app.cancelJob(own.jobId, 'admin');
      assert.equal((await catalog(overlap[0].Id)).Status, 'Scraping', 'another active job prevents cleanup');
    });
    await scenario('bulk admission, cancellation and legacy cleanup lock all sellers before concurrent reassignment', async () => {
      for (const operation of ['admit', 'cancel', 'cleanup']) {
        await reset();
        await pool.request().query("INSERT dbo.UserSellers VALUES('manager','s2');");
        const first = await seed('lock-first', 1, 's1', 'Scraping');
        const second = await seed('lock-second', 1, 's2', 'Scraping');
        const app = makeRunner(), store = await app._store();
        const options = { sellerId: null, targetType: 'BULK', userId: 'manager' };
        const accepted = operation === 'admit' ? null : await admit(app, [...first, ...second], options);
        const lease = operation === 'cleanup' ? await store.claim(accepted.jobId) : null;
        const reassignment = new sql.Transaction(pool);
        await reassignment.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
        let reachedSecondSeller;
        const waiting = new Promise(resolve => { reachedSecondSeller = resolve; });
        let sawProfile = false;
        beforeQuery = (text, request) => {
          if (/FROM dbo.Users/.test(text)) sawProfile = true;
          if (/FROM dbo.Sellers/.test(text) && Object.values(request.parameters).some(parameter => parameter.value === 's2')) reachedSecondSeller();
        };
        try {
          await reassignment.request().query("SELECT Id FROM dbo.Sellers WITH(UPDLOCK,HOLDLOCK) WHERE Id='s2';");
          const work = (operation === 'admit' ? admit(app, [...first, ...second], options)
            : operation === 'cancel' ? app.cancelJob(accepted.jobId, 'manager')
              : store.finish(accepted.jobId, lease.LeaseToken, new Error('Fixture stop')))
            .then(value => ({ value }), error => ({ error }));
          await waiting;
          assert.equal(sawProfile, false, `${operation} read a profile before acquiring every seller lock`);
          // The synchronization is waiting for seller 2. Removing its manager
          // must still finish immediately, without a UserSellers lock cycle.
          await reassignment.request().query("SET LOCK_TIMEOUT 2000; DELETE dbo.UserSellers WHERE UserId='manager' AND SellerId='s2'; SET LOCK_TIMEOUT -1;");
          await reassignment.commit();
          const result = await work;
          if (operation === 'cleanup') {
            assert.equal(result.value.status, 'FAILED');
            assert.equal((await catalog(first[0].Id)).Status, 'Error');
            assert.equal((await catalog(second[0].Id)).Status, 'Scraping', 'revoked seller cleanup must be skipped');
          } else {
            assert.equal(result.error?.code, 'seller_sync_access_changed', operation);
            if (operation === 'admit') assert.equal((await rows('SELECT COUNT(*) AS n FROM dbo.ScrapeJobHistory'))[0].n, 0);
            else assert.equal((await store.get(accepted.jobId)).CancelRequested, false);
          }
        } finally {
          beforeQuery = null;
          await reassignment.request().query('SET LOCK_TIMEOUT -1;').catch(() => {});
          await reassignment.rollback().catch(() => {});
        }
      }
    });

    await scenario('scoped job history, statistics and seller summaries execute current seller boundaries in SQL', async () => {
      const access = require('../services/scraperJobAccess');
      const app = makeRunner(), mine = await seed('history-mine'), other = await seed('history-other', 1, 's2');
      const own = await admit(app, mine), foreign = await admit(app, other, { sellerId: 's2' });
      await app.runJob(own.jobId); await app.runJob(foreign.jobId);
      const mixed = await admit(app, [...mine, ...other], { sellerId: null, targetType: 'BULK' });
      const { user } = await assertSyncExecutionAccess({ pool, sql, userId: 'manager', sellerId: 's1' });
      const args = { pool, sql, user };
      assert.deepEqual((await access.listScraperJobs(args)).map(job => job.Id), [own.jobId]);
      await assert.rejects(access.checkedScraperJob({ ...args, jobId: foreign.jobId }), error => error.status === 404);
      await assert.rejects(access.checkedScraperJob({ ...args, jobId: mixed.jobId }), error => error.status === 404);
      assert.deepEqual((await access.listScraperJobs({ ...args, sellerId: 's2' })), []);
      const stats = await access.scopedScraperStats(args);
      assert.equal(stats.totalJobs, 1); assert.equal(stats.totalScraped, 1); assert.equal(stats.asinsScraped, 1);
      assert.equal(stats.lastJob.Id, own.jobId);
      assert.deepEqual((await access.scopedSellerSummary(args)).map(seller => seller.sellerId), ['s1']);
      await pool.request().query("UPDATE dbo.Sellers SET Marketplace='ajio' WHERE Id='s1'");
      assert.deepEqual(await access.listScraperJobs(args), []);
      assert.equal((await access.scopedScraperStats(args)).asinsScraped, 0);
    });

    await scenario('job status hides ownership tokens, preserves cancelling state and rejects changed catalog owners', async () => {
      const access = require('../services/scraperJobAccess');
      const app = makeRunner(), mine = await seed('status-owned');
      const accepted = await admit(app, mine), store = await app._store();
      await store.claim(accepted.jobId);
      const { user } = await assertSyncExecutionAccess({ pool, sql, userId: 'admin', sellerId: 's1' });
      const args = { pool, sql, user };
      await expire(accepted.jobId);
      const expired = await access.checkedScraperJob({ ...args, jobId: accepted.jobId });
      assert.equal(expired.Status, 'QUEUED'); assert.equal(expired.RecoveryPending, true);
      await store.claim(accepted.jobId);
      await app.cancelJob(accepted.jobId, 'admin');
      const status = await access.checkedScraperJob({ ...args, jobId: accepted.jobId });
      assert.equal(status.Status, 'CANCELLING');
      assert.equal(Object.hasOwn(status, 'LeaseToken'), false);
      assert.equal(Object.hasOwn(status, 'LeaseExpiresAt'), false);
      assert.deepEqual((await access.listScraperJobs({ ...args, status: 'CANCELLING' })).map(job => job.Id), [accepted.jobId]);
      await pool.request().query("UPDATE dbo.Asins SET SellerId='s2'");
      await assert.rejects(access.checkedScraperJob({ ...args, jobId: accepted.jobId }), error => error.status === 404);
      assert.deepEqual(await access.listScraperJobs(args), []);
    });
  } finally {
    for (const [path, original] of saved.reverse()) { if (original) require.cache[path] = original; else delete require.cache[path]; }
    if (pool) await pool.close().catch(() => {});
    if (created && admin) await admin.request().query(`ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}];`).catch(() => {});
    if (admin) await admin.close().catch(() => {});
  }
});
