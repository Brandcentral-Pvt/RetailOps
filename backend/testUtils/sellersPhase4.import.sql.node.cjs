'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { randomBytes } = require('node:crypto');

// Execute production catalog import handlers and their access checks against
// real SQL. Only workbook decoding and optional network/audit effects are
// substituted, so transaction, constraint and trigger failures are genuine.
function catalogHarness({ sql, pool, rows, method = 'bulkUploadAllSellers', sellerId }) {
  const effects = { removed: 0, logs: [], events: [] };
  const stubs = {
    '../database/db': { sql, getPool: async () => pool, generateId: () => randomBytes(12).toString('hex'), executeWithRetry: operation => operation() },
    xlsx: { readFile: () => ({ SheetNames: ['Catalog'], Sheets: { Catalog: {} } }), utils: { sheet_to_json: () => rows } },
    fs: { existsSync: () => true, unlinkSync: () => { effects.removed++; } },
    '../utils/sqlHelpers': { buildInClause: () => '' },
    '../utils/buyBoxUtils': require('../utils/buyBoxUtils'),
    '../services/sellerScrapeAdmission': { admitSellerScrape: async () => ({}) },
    '../services/marketDataSyncService': {},
    '../services/imageGenerationService': {},
    '../services/asinDataParser': {},
    '../services/autoTagService': { calculateAgeTags: () => [], mergeTags: tags => tags },
    '../utils/lqs': {},
    '../services/SystemLogService': { log: async value => { effects.logs.push(value); } },
    './sellerController': { clearSellerCache() {} },
    './asinController': { clearAsinStatsCache() {} },
  };
  const filename = path.resolve(__dirname, method === 'bulkUploadAllSellers' ? '../controllers/asinController.js' : '../controllers/bulkUploadController.js');
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = loaded.require.bind(loaded);
  loaded.require = name => Object.hasOwn(stubs, name) ? stubs[name] : originalRequire(name);
  loaded._compile(fs.readFileSync(filename, 'utf8'), filename);
  return {
    effects,
    async call(user) {
      const response = { statusCode: 200, headersSent: false, headers: {}, body: null,
        status(code) { this.statusCode = code; return this; },
        set(name, value) { this.headers[name] = value; return this; },
        json(value) { this.body = value; this.headersSent = true; return this; },
      };
      await loaded.exports[method]({ user, body: { sellerId }, query: {}, file: { path: 'catalog-fixture.csv', originalname: 'catalog-fixture.csv' },
        app: { get: () => ({ emit: (event, value) => effects.events.push({ event, value }) }) } }, response);
      return response;
    },
  };
}

test('Sellers Phase 4 SQL: reviewed onboarding commits atomically and remains owner scoped and replay safe', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 180000,
}, async t => {
  const sql = require(process.env.ADS_TEST_MSSQL_MODULE || 'mssql');
  const config = {
    server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    connectionTimeout: 2000, requestTimeout: 30000,
    options: { trustServerCertificate: true, encrypt: false, useUTC: false },
  };
  const database = `SellerPhase4_${process.pid}_${Date.now()}`;
  let admin, pool, created = false;
  const dbPath = require.resolve('../database/db');
  const originalDb = require.cache[dbPath];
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
      CREATE TABLE dbo.Roles(Id varchar(50) PRIMARY KEY, Name nvarchar(50), DisplayName nvarchar(100), IsActive bit NOT NULL);
      INSERT dbo.Roles VALUES ('admin-role','admin','Administrator',1), ('manager-role','brand_manager','Brand manager',1), ('client-role','seller_client','Seller client',1), ('disabled-role','brand_manager','Disabled role',0);
      CREATE TABLE dbo.Users(
        Id varchar(50) PRIMARY KEY, FirstName nvarchar(100), LastName nvarchar(100), Email nvarchar(255),
        RoleId varchar(50) REFERENCES dbo.Roles(Id), IsActive bit NOT NULL,
        ExtraPermissions nvarchar(max), ExcludedPermissions nvarchar(max), ForcePasswordReset bit DEFAULT 0,
        PasswordExpiresAt datetime2, IsFirstLogin bit DEFAULT 0, SetupCompletedAt datetime2
      );
      INSERT dbo.Users(Id,FirstName,LastName,Email,RoleId,IsActive) VALUES
        ('admin-1','First','Admin','first@example.test','admin-role',1),
        ('admin-2','Second','Admin','second@example.test','admin-role',1),
        ('manager-1','Meera','Manager','meera@example.test','manager-role',1),
        ('manager-2','Rohan','Manager','rohan@example.test','manager-role',1),
        ('inactive-manager','Inactive','Manager','inactive@example.test','manager-role',0),
        ('inactive-role-manager','Disabled','Role','disabled-role@example.test','disabled-role',1),
        ('client-1','Seller','Client','client@example.test','client-role',1),
        ('ambiguous-1','Duplicate','One','duplicate@example.test','manager-role',1),
        ('ambiguous-2','Duplicate','Two','duplicate@example.test','manager-role',1);
      CREATE TABLE dbo.Permissions(Id varchar(50) PRIMARY KEY, Name nvarchar(100));
      INSERT dbo.Permissions VALUES('view','seller_view'),('manage','seller_manage'),('amazon','marketplace_amazon'),('ajio','marketplace_ajio');
      CREATE TABLE dbo.RolePermissions(RoleId varchar(50) REFERENCES dbo.Roles(Id),PermissionId varchar(50) REFERENCES dbo.Permissions(Id),PRIMARY KEY(RoleId,PermissionId));
      INSERT dbo.RolePermissions VALUES('admin-role','view'),('admin-role','manage');
      CREATE TABLE dbo.Sellers(
        Id varchar(50) PRIMARY KEY, Name nvarchar(255) NOT NULL, Email nvarchar(255), Marketplace nvarchar(50) NOT NULL,
        SellerId nvarchar(100) NOT NULL UNIQUE, OctoparseId nvarchar(100), IsActive bit NOT NULL,
        IsPriority bit, [Plan] nvarchar(500), ScrapeLimit int, CreatedAt datetime2, UpdatedAt datetime2,
        LastScrapedAt datetime2, LastSyncAt datetime2, LiveSyncEnabled bit, LiveSyncClientId nvarchar(500), LiveSyncClientSecret nvarchar(500),
        PartnerTag nvarchar(200), Credentials nvarchar(max), Settings nvarchar(max)
      );
      INSERT dbo.Sellers(Id,Name,Marketplace,SellerId,IsActive,IsPriority,[Plan],ScrapeLimit,LiveSyncEnabled)
        VALUES('existing','Existing Seller','amazon.in','EXISTING-MERCHANT',1,1,'Existing plan',500,1);
      CREATE TABLE dbo.UserSellers(UserId varchar(50) NOT NULL REFERENCES dbo.Users(Id), SellerId varchar(50) NOT NULL REFERENCES dbo.Sellers(Id), PRIMARY KEY(UserId,SellerId));
      INSERT dbo.UserSellers VALUES('client-1','existing'),('manager-1','existing');
    `);
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { sql } };
    for (const name of ['../services/accessProfileService', '../services/sellerImportService']) {
      const id = require.resolve(name); saved.push([id, require.cache[id]]); delete require.cache[id];
    }
    const migration = require('../migrations/112_seller_import_batches');
    await migration.up(pool);
    const service = require('../services/sellerImportService');
    const first = { Id: 'admin-1', role: { name: 'admin' }, permissions: ['seller_view', 'seller_manage'], assignedSellers: [] };
    const second = { ...first, Id: 'admin-2' };
    const args = user => ({ pool, sql, user: user || first });
    const source = lines => 'name,sellerId,marketplace,email,managerIds,managerEmails\n' + lines.join('\n') + '\n';
    const stage = (lines, user = first) => service.stageImport({ ...args(user), fileName: 'seller-onboarding.csv', csv: source(lines) });
    const read = (id, user = first) => service.getImport({ ...args(user), id, page: 1, limit: 100 });
    const confirm = async (id, user = first) => (await service.confirmImport({ ...args(user), id })).data;
    const sellerCount = async () => Number((await pool.request().query('SELECT COUNT_BIG(*) AS total FROM dbo.Sellers')).recordset[0].total);
    const countIdentity = async external => Number((await pool.request().input('external',sql.NVarChar(100),external).query('SELECT COUNT_BIG(*) AS total FROM dbo.Sellers WHERE SellerId=@external')).recordset[0].total);
    const failure = status => error => { assert.equal(error.status, status, error.message); return true; };

    await t.test('migration is repeatable and preview persists reviewed rows without seller writes', async () => {
      const before = await sellerCount();
      const preview = await stage(['North Store,000123,amazon.in,north@example.test,manager-1,', 'South Store,SOUTH-1,ajio,,,rohan@example.test']);
      assert.equal(preview.status, 'READY');
      assert.equal(preview.canConfirm, true);
      assert.deepEqual(preview.summary, { totalRows: 2, validRows: 2, invalidRows: 0, errorCount: 0, createdCount: 0 });
      assert.equal(preview.rows[0].sellerId, '000123');
      assert.deepEqual(preview.rows.map(row => row.managers.map(manager => manager.id)), [['manager-1'], ['manager-2']]);
      assert.equal(await sellerCount(), before);
      const storedBefore = await pool.request().input('id',sql.VarChar(50),preview.id).query('SELECT RowsJson,SummaryJson,Status FROM dbo.SellerImportBatches WHERE Id=@id');
      await migration.up(pool);
      const storedAfter = await pool.request().input('id',sql.VarChar(50),preview.id).query('SELECT RowsJson,SummaryJson,Status FROM dbo.SellerImportBatches WHERE Id=@id');
      assert.deepEqual(storedAfter.recordset, storedBefore.recordset);
      const columns = (await pool.request().query("SELECT name FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SellerImportBatches')")).recordset.map(row => row.name);
      assert.ok(!columns.some(name => /SourceBytes|RawCsv|Credentials|Secret/i.test(name)));
      const completed = await confirm(preview.id);
      assert.equal(completed.status, 'COMPLETED');
      assert.equal(completed.result.createdCount, 2);
      assert.ok(completed.result.sellerIds.every(id=>/^[a-f0-9]{24}$/.test(id)), 'New internal identities preserve the ordinary seller creation format');
      assert.equal(await sellerCount(), before + 2);
      const createdRows = (await pool.request().query("SELECT Name,SellerId,IsActive,IsPriority,[Plan],ScrapeLimit,LiveSyncEnabled,LiveSyncClientSecret FROM dbo.Sellers WHERE SellerId IN ('000123','SOUTH-1') ORDER BY SellerId")).recordset;
      assert.equal(createdRows[0].SellerId, '000123');
      for (const row of createdRows) { assert.equal(row.IsActive,true); assert.equal(row.LiveSyncEnabled,false); assert.equal(row.LiveSyncClientSecret,null); }
      const mappings = (await pool.request().query("SELECT s.SellerId,u.UserId FROM dbo.UserSellers u JOIN dbo.Sellers s ON s.Id=u.SellerId WHERE s.SellerId IN ('000123','SOUTH-1') ORDER BY s.SellerId")).recordset;
      assert.deepEqual(mappings, [{ SellerId:'000123', UserId:'manager-1' }, { SellerId:'SOUTH-1', UserId:'manager-2' }]);
      assert.equal((await read(preview.id)).result.createdCount, 2);
    });

    await t.test('duplicates and ambiguous or ineligible managers prevent whole-batch confirmation', async () => {
      const before = await sellerCount();
      const preview = await stage([
        'Existing attempt,existing-merchant,ajio,,,',
        'Duplicate A,DUPLICATE-1,amazon.in,,,',
        'Duplicate B,duplicate-1,myntra,,,',
        'Ambiguous email,MANAGER-AMBIG,ajio,,,duplicate@example.test',
        'Inactive manager,MANAGER-INACTIVE,ajio,,inactive-manager,',
        'Wrong role,MANAGER-CLIENT,ajio,,client-1,',
        'Disabled role,MANAGER-ROLE,ajio,,inactive-role-manager,',
      ]);
      assert.equal(preview.status, 'INVALID');
      assert.equal(preview.canConfirm, false);
      assert.ok(preview.rows.every(row => row.errors.length > 0));
      await assert.rejects(confirm(preview.id), failure(409));
      assert.equal(await sellerCount(), before);
      const existing = (await pool.request().query("SELECT Name,[Plan] FROM dbo.Sellers WHERE Id='existing'")).recordset[0];
      assert.deepEqual(existing,{Name:'Existing Seller',Plan:'Existing plan'});
    });

    await t.test('same-batch concurrent confirmations and later retries create exactly one receipt', async () => {
      const preview = await stage(['Replay Store,REPLAY-1,myntra,,manager-1;manager-2,']);
      const [a,b] = await Promise.all([confirm(preview.id),confirm(preview.id)]);
      assert.equal(a.status,'COMPLETED'); assert.equal(b.status,'COMPLETED');
      assert.deepEqual(a.result,b.result);
      assert.deepEqual((await confirm(preview.id)).result,a.result);
      assert.equal(await countIdentity('REPLAY-1'),1);
      const mappings = (await pool.request().query("SELECT COUNT_BIG(*) AS total FROM dbo.UserSellers us JOIN dbo.Sellers s ON us.SellerId=s.Id WHERE s.SellerId='REPLAY-1'")).recordset[0];
      assert.equal(Number(mappings.total),2);
    });

    await t.test('post-preview identity conflicts and manager changes invalidate the preview without partial writes', async () => {
      const preview = await stage(['Must remain absent,CONFLICT-FIRST,ajio,,manager-1,','Now conflicting,CONFLICT-LAST,myntra,,,']);
      await pool.request().query("INSERT dbo.Sellers(Id,Name,Marketplace,SellerId,IsActive) VALUES('intervening','Intervening Store','amazon.in','CONFLICT-LAST',1)");
      await assert.rejects(confirm(preview.id),failure(409));
      assert.equal((await read(preview.id)).status,'INVALID');
      assert.equal(await countIdentity('CONFLICT-FIRST'),0);
      const managers = await stage(['Manager changed,MANAGER-CHANGED,ajio,,manager-2,']);
      await pool.request().query("UPDATE dbo.Users SET IsActive=0 WHERE Id='manager-2'");
      try {
        await assert.rejects(confirm(managers.id),failure(409));
        assert.equal(await countIdentity('MANAGER-CHANGED'),0);
        assert.equal((await read(managers.id)).status,'INVALID');
      } finally { await pool.request().query("UPDATE dbo.Users SET IsActive=1 WHERE Id='manager-2'"); }
    });

    await t.test('a SQL failure after earlier inserts rolls back sellers, assignments and completion together', async () => {
      const preview = await stage(['Rollback First,ROLLBACK-FIRST,amazon.in,,manager-1,','Rollback Last,ROLLBACK-LAST,ajio,,manager-2,']);
      await pool.request().query("CREATE TRIGGER dbo.FailSellerOnboarding ON dbo.UserSellers AFTER INSERT AS BEGIN IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.Sellers s ON s.Id=i.SellerId WHERE s.SellerId='ROLLBACK-LAST') THROW 51201,'Injected disposable assignment write failure',1; END;");
      try {
        await assert.rejects(confirm(preview.id));
        assert.equal(await countIdentity('ROLLBACK-FIRST'),0);
        assert.equal(await countIdentity('ROLLBACK-LAST'),0);
        const pending = await read(preview.id);
        assert.equal(pending.status,'READY');
        assert.equal(pending.result,null);
      } finally { await pool.request().query('DROP TRIGGER dbo.FailSellerOnboarding'); }
      assert.equal((await confirm(preview.id)).result.createdCount,2);
    });

    await t.test('manager email reassignment cannot silently change the reviewed account ownership', async () => {
      const preview = await stage(['Reviewed Manager,REASSIGNED-MANAGER,ajio,,,meera@example.test']);
      assert.deepEqual(preview.rows[0].managers.map(manager=>manager.id),['manager-1']);
      await pool.request().query("UPDATE dbo.Users SET Email='moved@example.test' WHERE Id='manager-1'; UPDATE dbo.Users SET Email='meera@example.test' WHERE Id='manager-2';");
      try {
        await assert.rejects(confirm(preview.id),failure(409));
        assert.equal(await countIdentity('REASSIGNED-MANAGER'),0);
        assert.equal((await read(preview.id)).status,'INVALID');
      } finally {
        await pool.request().query("UPDATE dbo.Users SET Email='meera@example.test' WHERE Id='manager-1'; UPDATE dbo.Users SET Email='rohan@example.test' WHERE Id='manager-2';");
      }
    });

    await t.test('batch details, history, confirmation, cancellation and errors remain owner scoped', async () => {
      const preview = await stage(['Private Store,PRIVATE-1,ajio,,,']);
      for (const operation of [
        () => read(preview.id,second), () => confirm(preview.id,second),
        () => service.cancelImport({...args(second),id:preview.id}),
        () => service.errorReport({...args(second),id:preview.id}),
      ]) await assert.rejects(operation(),failure(404));
      const history = await service.listImports({...args(second),page:1,limit:50});
      assert.equal(history.items.length,0);
      const mine = await service.listImports({...args(first),page:1,limit:50});
      assert.ok(mine.items.some(item => item.id===preview.id));
      assert.ok(mine.items.every(item => !Object.hasOwn(item,'rows')&&!Object.hasOwn(item,'csv')));
      assert.equal(await countIdentity('PRIVATE-1'),0);
    });

    await t.test('expired and cancelled previews cannot write, and cancelled source rows are cleared', async () => {
      const cancelled = await stage(['Cancelled Store,CANCELLED-1,ajio,,,']);
      assert.equal((await service.cancelImport({...args(),id:cancelled.id})).status,'CANCELLED');
      await assert.rejects(confirm(cancelled.id),failure(409));
      const expired = await stage(['Expired Store,EXPIRED-1,ajio,,,']);
      await pool.request().input('id',sql.VarChar(50),expired.id).query('UPDATE dbo.SellerImportBatches SET ExpiresAt=DATEADD(minute,-1,SYSUTCDATETIME()) WHERE Id=@id');
      assert.equal((await read(expired.id)).status,'EXPIRED');
      await assert.rejects(confirm(expired.id),failure(409));
      assert.equal(await countIdentity('CANCELLED-1'),0); assert.equal(await countIdentity('EXPIRED-1'),0);
      const stored = (await pool.request().input('id',sql.VarChar(50),cancelled.id).query('SELECT RowsJson FROM dbo.SellerImportBatches WHERE Id=@id')).recordset[0];
      assert.ok(stored.RowsJson===null||stored.RowsJson==='[]');
    });

    await t.test('error downloads include all rows and marketplace narrowing removes historical access', async () => {
      const preview = await stage(Array.from({length:120},(_,index)=>`Invalid Store ${index},ERROR-${index},ajio,invalid-email,,`));
      assert.equal(preview.status,'INVALID');assert.equal(preview.rows.length,50);
      const report=await service.errorReport({...args(),id:preview.id});
      assert.equal(report.csv.trim().split('\r\n').length,121);
      assert.ok(report.csv.includes('ERROR-119'));
      const narrowed={...first,permissions:[...first.permissions,'marketplace_amazon']};
      await assert.rejects(read(preview.id,narrowed),failure(403));
      await assert.rejects(service.errorReport({...args(narrowed),id:preview.id}),failure(403));
      assert.ok(!(await service.listImports({...args(narrowed),page:1,limit:100})).items.some(item=>item.id===preview.id));
      const ready=await stage(['Marketplace Recheck,MARKET-RECHECK,ajio,,,']);
      await pool.request().query("UPDATE dbo.Users SET ExtraPermissions='[\"marketplace_amazon\"]' WHERE Id='admin-1'");
      try { await assert.rejects(confirm(ready.id),failure(403)); }
      finally { await pool.request().query("UPDATE dbo.Users SET ExtraPermissions=NULL WHERE Id='admin-1'"); }
      assert.equal(await countIdentity('MARKET-RECHECK'),0);
    });

    await t.test('confirmation rechecks current account and permissions rather than trusting the staging actor', async () => {
      const preview = await stage(['Revocation Store,REVOKED-1,ajio,,,']);
      await pool.request().query("UPDATE dbo.Users SET ExcludedPermissions='[\"seller_manage\"]' WHERE Id='admin-1'");
      try { await assert.rejects(confirm(preview.id),failure(403)); }
      finally { await pool.request().query("UPDATE dbo.Users SET ExcludedPermissions=NULL WHERE Id='admin-1'"); }
      await pool.request().query("UPDATE dbo.Users SET IsActive=0 WHERE Id='admin-1'");
      try { await assert.rejects(confirm(preview.id),failure(403)); }
      finally { await pool.request().query("UPDATE dbo.Users SET IsActive=1 WHERE Id='admin-1'"); }
      assert.equal(await countIdentity('REVOKED-1'),0);
      assert.equal((await read(preview.id)).status,'READY');
      const restricted = {...first,role:{name:'brand_manager'},assignedSellers:['existing']};
      await assert.rejects(stage(['Restricted,RESTRICTED-1,amazon.in,,,'],restricted),failure(403));
      await assert.rejects(stage(['Denied marketplace,DENIED-MARKET,ajio,,,'],{...first,permissions:[...first.permissions,'marketplace_amazon']}),failure(403));
    });

    await t.test('review pagination covers every staged source row with stable order and bounded metadata', async () => {
      const preview = await stage(Array.from({length:120},(_,index)=>`Paged Store ${index},PAGED-${index},ajio,,,`));
      assert.equal(preview.rows.length,50);
      const pages=[];
      for(let page=1;page<=3;page++){
        const detail=await service.getImport({...args(),id:preview.id,page,limit:50});
        assert.equal(detail.pagination.total,120);pages.push(...detail.rows);
      }
      assert.deepEqual(pages.map(row=>row.sellerId),Array.from({length:120},(_,index)=>`PAGED-${index}`));
      assert.equal(await countIdentity('PAGED-0'),0);
    });

    // Required identities and value types mirror init-database.sql. Imported
    // catalog fields added by subsequent migrations are included explicitly.
    await pool.request().query(`
      INSERT dbo.Sellers(Id,Name,Marketplace,SellerId,IsActive) VALUES
        ('catalog-a','Catalog A','amazon.in','CATALOG-MERCHANT-A',1),
        ('catalog-b','Catalog B','amazon.in','CATALOG-MERCHANT-B',1),
        ('catalog-ajio-a','Ajio A','ajio','CATALOG-AJIO-A',1),
        ('catalog-ajio-b','Ajio B','ajio','CATALOG-AJIO-B',1);
      CREATE TABLE dbo.Asins(
        Id varchar(50) PRIMARY KEY, AsinCode nvarchar(30) NOT NULL,
        SellerId varchar(50) NOT NULL REFERENCES dbo.Sellers(Id),
        Sku nvarchar(100), ParentAsin nvarchar(30), ReleaseDate datetime2,
        UploadedPrice decimal(18,2), Mrp decimal(18,2), Status nvarchar(30), ScrapeStatus nvarchar(30),
        Brand nvarchar(255), Marketplace nvarchar(50), Tags nvarchar(max),
        CreatedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate(), UpdatedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate(),
        UNIQUE(AsinCode,SellerId)
      );
      CREATE TABLE dbo.AsinHistory(
        Id varchar(50) PRIMARY KEY, AsinId varchar(50) NOT NULL REFERENCES dbo.Asins(Id),
        AsinCode nvarchar(30) NOT NULL, SellerId varchar(50) NOT NULL,
        Date datetime2 NOT NULL, Price decimal(18,2), CreatedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate()
      );
      CREATE INDEX IX_AsinHistory_AsinId_Date ON dbo.AsinHistory(AsinId,Date DESC);
      INSERT dbo.Asins(Id,AsinCode,SellerId,Sku,ParentAsin,ReleaseDate,UploadedPrice,Mrp,Status,ScrapeStatus,Brand,Marketplace) VALUES
        ('catalog-a-shared','B000000001','catalog-a','KEEP-A','B000000009','2025-01-15',25,30,'Archived','PAUSED','Original A','amazon.in'),
        ('catalog-b-shared','B000000001','catalog-b','KEEP-B','B000000008','2024-06-01',55,60,'Active','READY','Original B','amazon.in');
    `);
    const catalogActor = { ...first, permissions: [...first.permissions, 'asinmanager_import'] };

    await t.test('global catalog targets one seller per identity and preserves archived state, blank fields and zero prices', async () => {
      const beforeForeign = (await pool.request().query("SELECT * FROM dbo.Asins WHERE Id='catalog-b-shared'")).recordset;
      const h = catalogHarness({ sql, pool, rows: [
        { 'Seller ID': 'CATALOG-MERCHANT-A', ASIN: 'B000000001', SKU: '', 'Parent ASIN': '', 'Release Date': '', Price: '0', Status: 'Active' },
      ] });
      const response = await h.call(catalogActor);
      assert.equal(response.statusCode,200,JSON.stringify(response.body));
      assert.equal(response.body.success,true);
      assert.deepEqual([response.body.created,response.body.updated,response.body.skipped],[0,1,0]);
      const target = (await pool.request().query("SELECT Sku,ParentAsin,CONVERT(varchar(10),ReleaseDate,23) AS ReleaseDate,UploadedPrice,Mrp,Status,ScrapeStatus,Brand FROM dbo.Asins WHERE Id='catalog-a-shared'")).recordset[0];
      assert.deepEqual(target,{Sku:'KEEP-A',ParentAsin:'B000000009',ReleaseDate:'2025-01-15',UploadedPrice:0,Mrp:0,Status:'Archived',ScrapeStatus:'PAUSED',Brand:'Original A'});
      assert.deepEqual((await pool.request().query("SELECT * FROM dbo.Asins WHERE Id='catalog-b-shared'")).recordset,beforeForeign);
      const history = (await pool.request().query("SELECT Id,AsinId,AsinCode,SellerId,Price FROM dbo.AsinHistory WHERE AsinId IN ('catalog-a-shared','catalog-b-shared')")).recordset;
      assert.equal(history.length,1);
      assert.ok(history[0].Id);
      assert.deepEqual({...history[0],Id:undefined},{Id:undefined,AsinId:'catalog-a-shared',AsinCode:'B000000001',SellerId:'catalog-a',Price:0});
      assert.equal(h.effects.logs.length,1);
      assert.equal(h.effects.removed,1);
      assert.equal(h.effects.events.length,1);
    });

    await t.test('a later global catalog history failure rolls back all earlier catalog and history writes without success counters', async () => {
      const asinsBefore = (await pool.request().query('SELECT * FROM dbo.Asins ORDER BY Id')).recordset;
      const historyBefore = (await pool.request().query('SELECT * FROM dbo.AsinHistory ORDER BY Id')).recordset;
      // The first seller update and its history insert run before the second
      // seller insert fails in history. This proves the whole file is atomic.
      await pool.request().query("CREATE TRIGGER dbo.FailCatalogHistory ON dbo.AsinHistory AFTER INSERT AS BEGIN IF EXISTS(SELECT 1 FROM inserted WHERE AsinCode='B000000099') THROW 51202,'Injected disposable catalog history failure',1; END;");
      try {
        const h = catalogHarness({ sql, pool, rows: [
          { 'Seller ID': 'CATALOG-MERCHANT-A', ASIN: 'B000000001', SKU: 'MUST-ROLL-BACK', Price: '9' },
          { 'Seller ID': 'CATALOG-MERCHANT-B', ASIN: 'B000000099', SKU: 'NEVER-COMMITTED', Price: '7' },
        ] });
        const response = await h.call(catalogActor);
        assert.equal(response.statusCode,500);
        assert.equal(response.body.success,false);
        assert.equal(response.body.created,undefined);
        assert.equal(response.body.updated,undefined);
        assert.doesNotMatch(JSON.stringify(response.body),/51202|Injected disposable|dbo\./);
        assert.deepEqual((await pool.request().query('SELECT * FROM dbo.Asins ORDER BY Id')).recordset,asinsBefore);
        assert.deepEqual((await pool.request().query('SELECT * FROM dbo.AsinHistory ORDER BY Id')).recordset,historyBefore);
        assert.equal(h.effects.logs.length,0);
        assert.equal(h.effects.events.length,0);
        assert.equal(h.effects.removed,1);
      } finally { await pool.request().query('DROP TRIGGER dbo.FailCatalogHistory'); }
    });

    for (const fixture of [
      { method:'catalogSync', name:'selected Amazon catalog', sellerId:'catalog-a', foreignSellerId:'catalog-b', marketplace:'amazon.in', grant:'marketplace_amazon',
        existingCode:'B000000003', newCode:'B000000004', existingId:'selected-amazon-existing', foreignId:'selected-amazon-foreign',
        rows:[{ASIN:'B000000003',SKU:'UPDATED-ZERO',Price:'0',Brand:'Catalog B'},{ASIN:'B000000004',SKU:'NEW-ZERO',Price:'0',Brand:'Catalog B'}] },
      { method:'ajioBulkImport', name:'selected Ajio catalog', sellerId:'catalog-ajio-a', foreignSellerId:'catalog-ajio-b', marketplace:'ajio', grant:'marketplace_ajio',
        existingCode:'703391049004', newCode:'703391049005', existingId:'selected-ajio-existing', foreignId:'selected-ajio-foreign',
        rows:[{'Article Code Number':'703391049004','SKU Number':'UPDATED-ZERO','ASP (GROSS)':'0',Brand:'Ajio B'},
          {'Article Code Number':'703391049005','SKU Number':'NEW-ZERO','ASP (GROSS)':'0',Brand:'Ajio B'}] },
    ]) {
      await t.test(`${fixture.name} creates constrained price history for existing and new zero-price items in the selected seller only`, async () => {
        await pool.request().input('targetId',sql.VarChar(50),fixture.existingId).input('foreignId',sql.VarChar(50),fixture.foreignId)
          .input('asin',sql.NVarChar(30),fixture.existingCode).input('targetSeller',sql.VarChar(50),fixture.sellerId)
          .input('foreignSeller',sql.VarChar(50),fixture.foreignSellerId).input('marketplace',sql.NVarChar(50),fixture.marketplace)
          .query(`INSERT dbo.Asins(Id,AsinCode,SellerId,Sku,UploadedPrice,Status,ScrapeStatus,Marketplace,Tags) VALUES
            (@targetId,@asin,@targetSeller,'ORIGINAL-TARGET',25,'Archived','PAUSED',@marketplace,'[]'),
            (@foreignId,@asin,@foreignSeller,'UNTOUCHED-FOREIGN',55,'Active','READY',@marketplace,'["foreign"]');`);
        const foreignBefore = (await pool.request().input('id',sql.VarChar(50),fixture.foreignId).query('SELECT * FROM dbo.Asins WHERE Id=@id')).recordset;
        const actor = { Id:'manager-1', role:{name:'brand_manager'}, permissions:['asinmanager_import',fixture.grant], assignedSellers:[fixture.sellerId] };
        const h = catalogHarness({ sql, pool, method:fixture.method, sellerId:fixture.sellerId, rows:fixture.rows });
        const response = await h.call(actor);
        assert.equal(response.statusCode,200,JSON.stringify(response.body));
        assert.equal(response.body.success,true);
        assert.deepEqual([response.body.created,response.body.updated,response.body.skipped],[1,1,0]);
        const items = (await pool.request().input('sellerId',sql.VarChar(50),fixture.sellerId)
          .input('existing',sql.NVarChar(30),fixture.existingCode).input('created',sql.NVarChar(30),fixture.newCode)
          .query('SELECT Id,AsinCode,SellerId,UploadedPrice,Sku,Status,Marketplace FROM dbo.Asins WHERE SellerId=@sellerId AND AsinCode IN (@existing,@created) ORDER BY AsinCode')).recordset;
        assert.equal(items.length,2);
        assert.deepEqual(items.map(item=>[item.AsinCode,item.SellerId,item.UploadedPrice,item.Sku,item.Status,item.Marketplace]),[
          [fixture.existingCode,fixture.sellerId,0,'UPDATED-ZERO','Archived',fixture.marketplace],
          [fixture.newCode,fixture.sellerId,0,'NEW-ZERO','Active',fixture.marketplace],
        ]);
        assert.deepEqual((await pool.request().input('id',sql.VarChar(50),fixture.foreignId).query('SELECT * FROM dbo.Asins WHERE Id=@id')).recordset,foreignBefore);
        const historyQuery = () => pool.request().input('existing',sql.NVarChar(30),fixture.existingCode).input('created',sql.NVarChar(30),fixture.newCode)
          .query('SELECT Id,AsinId,AsinCode,SellerId,CONVERT(varchar(10),Date,23) AS BusinessDate,Price FROM dbo.AsinHistory WHERE AsinCode IN (@existing,@created) ORDER BY AsinCode');
        const history = (await historyQuery()).recordset;
        assert.equal(history.length,2);
        for (const [index,row] of history.entries()) {
          assert.ok(row.Id);
          assert.equal(row.AsinId,items[index].Id);
          assert.equal(row.AsinCode,items[index].AsinCode);
          assert.equal(row.SellerId,fixture.sellerId);
          assert.equal(row.BusinessDate,'2026-11-30');
          assert.equal(row.Price,0);
        }
        // Replaying a file on the same business date updates those rows rather
        // than producing duplicate price-history identities.
        const replay = await h.call(actor);
        assert.equal(replay.statusCode,200,JSON.stringify(replay.body));
        assert.deepEqual([replay.body.created,replay.body.updated,replay.body.skipped],[0,2,0]);
        assert.deepEqual((await historyQuery()).recordset,history);
        assert.equal(h.effects.logs.length,2);
        assert.ok(h.effects.removed>=2);
      });
    }
  } finally {
    for(const [id,previous] of saved){if(previous)require.cache[id]=previous;else delete require.cache[id];}
    if(originalDb)require.cache[dbPath]=originalDb;else delete require.cache[dbPath];
    if(pool)await pool.close();
    if(created)await admin.request().query(`ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}]`);
    await admin.close();
  }
});
