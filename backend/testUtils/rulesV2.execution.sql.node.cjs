'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

test('RS04 SQL service, concurrent admission, evidence, lease fencing, rollback and historical authorization', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 120000,
}, async () => {
  const sql = require('mssql');
  const connect = { server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    options: { encrypt: false, trustServerCertificate: true, useUTC: false } };
  const database = 'RulesRun_' + randomUUID().replaceAll('-', '');
  const admin = await new sql.ConnectionPool(connect).connect();
  let pool;
  try {
    await admin.request().query('CREATE DATABASE [' + database + ']');
    pool = await new sql.ConnectionPool({ ...connect, database }).connect();
    await pool.request().query(`
      CREATE TABLE dbo.SchemaMigrations(Name nvarchar(255) PRIMARY KEY);
      INSERT dbo.SchemaMigrations VALUES('149_rules_v2_lifecycle.js'),('150_rules_v2_execution.js');
      CREATE TABLE dbo.Roles(Id varchar(50) PRIMARY KEY,Name varchar(50),DisplayName nvarchar(50),IsActive bit);
      INSERT dbo.Roles VALUES('r','admin','Admin',1);
      CREATE TABLE dbo.Users(Id varchar(50) PRIMARY KEY,RoleId varchar(50),IsActive bit,ExtraPermissions nvarchar(max),
        ExcludedPermissions nvarchar(max),ForcePasswordReset bit,PasswordExpiresAt datetime2,IsFirstLogin bit,SetupCompletedAt datetime2);
      INSERT dbo.Users(Id,RoleId,IsActive) VALUES('admin','r',1);
      CREATE TABLE dbo.Sellers(Id varchar(50) PRIMARY KEY,Name nvarchar(100),Marketplace varchar(40),IsActive bit);
      INSERT dbo.Sellers VALUES('s1','Seller One','amazon.in',1),('s2','Seller Two','amazon.in',1);
      CREATE TABLE dbo.Asins(Id varchar(50) PRIMARY KEY,SellerId varchar(50),AsinCode nvarchar(30),Sku nvarchar(100),
        Marketplace varchar(50),Status varchar(32),SellerPauseOwned bit,StockLevel int);
      INSERT dbo.Asins VALUES('c1','s1','A1',N'वस्तु-1',NULL,'Active',0,0),
        ('c2','s1','A2','sku2','amazon.in','Active',0,8),('c3','s1','A3',NULL,'amazon.in','Active',0,NULL),
        ('foreign','s2','A1','sku1','amazon.in','Active',0,0),('paused','s1','A4','sku4',NULL,'Active',1,0);
    `);
    const v2 = require('../migrations/149_rules_v2_lifecycle');
    const runsMigration = require('../migrations/150_rules_v2_execution');
    await v2.up(pool);
    await runsMigration.up(pool);
    await runsMigration.up(pool);
    const db = require('../services/tasks/corePersistence').makePersistence({ sql, getPool: async () => pool });
    const store = require('../services/rulesV2/runStore').makeRunStore(sql);
    await db.transaction(tx => store.ready(tx));
    const service = require('../services/rulesV2/service').makeService({ sql, getPool: async () => pool,
      // Exercise the production bounded execution path with a real SQL transaction.
      getRulesExecutionPool: async () => pool,
      resolveAccessProfile: async () => ({ permissions: ['*'], role: { Name: 'admin' } }) });
    const config = { name: 'Zero stock', source: 'AMAZON_CATALOG', sellerIds: ['s1'],
      condition: { field: 'stock', operator: 'eq', value: 0 }, action: 'REPORT' };
    const { id: ruleId } = await service.mutate({ actorId: 'admin', kind: 'CREATE',
      input: { requestId: 'create', expectedRevision: 0, config } });
    const change = (kind, expectedRevision, config) => service.mutate({ actorId: 'admin', ruleId, kind,
      input: { requestId: kind + expectedRevision, expectedRevision, ...(config ? { config } : {}) } });
    await change('PUBLISH', 1);
    await change('ACTIVATE', 2);
    const request = { actorId: 'admin', ruleId, input: { requestId: 'run-A', expectedRevision: 3, expectedVersion: 1 } };
    const [first, second] = await Promise.all([service.execute(request), service.execute(request)]);
    assert.equal(first.id, second.id);
    assert.ok(first.replayed || second.replayed);
    const target = { actorId: 'admin', ruleId, runId: first.id };
    const completed = await service.getRun(target);
    assert.equal(completed.status, 'SUCCEEDED');
    assert.deepEqual([completed.attempts, completed.evaluated, completed.matched, completed.unmatched, completed.unknown], [1,3,1,1,1]);
    assert.equal((await service.execute(request)).status, 'SUCCEEDED');
    await assert.rejects(service.execute({ ...request, input: { ...request.input, expectedRevision: 2 } }), { status: 409 });
    assert.equal((await service.listRuns(target)).pagination.total, 1);
    const results = await service.getRunItems({ ...target, page: 1, limit: 2 });
    assert.equal(results.pagination.total, 3);
    assert.deepEqual(results.items.map(x => [x.asin,x.sku,x.verdict,x.evidence.stock,x.action]), [
      ['A1','वस्तु-1','MATCHED',0,'REPORT'], ['A2','sku2','UNMATCHED',8,null],
    ]);
    assert.equal((await service.getRunItems({ ...target, page: 2, limit: 2 })).items[0].verdict, 'UNKNOWN');
    assert.equal((await pool.request().query('SELECT COUNT(*) n FROM dbo.RulesV2RunActions')).recordset[0].n, 1);
    const matchedExport=await service.exportRun({...target,selection:'MATCHED'});
    assert.equal(matchedExport.count,1);
    assert.match(matchedExport.csv,/Seller One/);
    assert.doesNotMatch(matchedExport.csv,/sku2|foreign/);
    assert.equal((await service.exportRun({...target,selection:'ALL'})).count,3);
    await assert.rejects(service.exportRun({...target,selection:'bad'}),{status:400});
    for (const statement of [
      "UPDATE dbo.RulesV2RunItems SET Verdict='UNKNOWN' WHERE CatalogId='c1'",
      'DELETE FROM dbo.RulesV2RunActions', "UPDATE dbo.RulesV2Runs SET Attempts=Attempts",
      "INSERT dbo.RulesV2RunItems SELECT TOP(1) RunId,4,'late',SellerId,Asin,Sku,Verdict,EvidenceJson FROM dbo.RulesV2RunItems",
    ]) await assert.rejects(pool.request().query(statement));

    // Crash immediately after claim, then deliver the stale worker after its lease has been reclaimed.
    const expired = await pool.request().input('rule', sql.VarChar(50), ruleId).query(`
      INSERT dbo.RulesV2Runs(Id,RuleId,RuleRevision,RuleVersion,ConfigHash,ActorId,RequestId,Status,Attempts,LeaseToken,LeaseUntilUtc)
      SELECT 'interrupted',RuleId,3,1,ConfigHash,'admin','recover','RUNNING',1,'old',DATEADD(second,-10,SYSUTCDATETIME())
      FROM dbo.RulesV2Versions WHERE RuleId=@rule AND Version=1;`);
    assert.equal(expired.rowsAffected[0], 1);
    const old = await db.transaction(tx => store.findRequest(tx, 'admin', 'recover'));
    assert.equal(old.leaseExpired, true);
    const owner = await db.transaction(tx => store.reclaim(tx, old.id, 'second'));
    assert.equal(owner.attempts, 2);
    assert.equal(owner.admittedAtMs, old.admittedAtMs);
    assert.equal(await db.transaction(tx => store.endFailure(tx, old.id, 'old', { code: 'STALE', retryable: true })), null);
    const report = { metadata: { source: 'STORED_CATALOG' }, items: [
      { catalogId: 'c1', sellerId: 's1', asin: 'A1', sku: null, verdict: 'MATCHED', evidence: { stock: 0 }, action: 'REPORT' },
    ] };
    assert.equal(await db.transaction(tx => store.complete(tx, old.id, 'old', report)), null);
    await assert.rejects(db.transaction(async tx => {
      assert.equal((await store.complete(tx, old.id, 'second', report)).status, 'SUCCEEDED');
      throw Error('Simulated rollback before commit');
    }), /Simulated rollback/);
    assert.equal((await db.transaction(tx => store.items(tx, old.id))).pagination.total, 0);
    assert.equal((await db.transaction(tx => store.endFailure(tx, old.id, 'second', { code: 'TRANSIENT', retryable: true }))).retryable, true);
    const third = await db.transaction(tx => store.reclaim(tx, old.id, 'third'));
    assert.equal(third.attempts, 3);
    assert.equal((await db.transaction(tx => store.endFailure(tx, old.id, 'third', { code: 'TRANSIENT', retryable: true }))).retryable, false);
    assert.equal(await db.transaction(tx => store.reclaim(tx, old.id, 'fourth')), null);

    // Apply the capacity repair to a database that already has durable runs.
    const capacity=require('../migrations/157_rules_v2_run_capacity');
    await capacity.up(pool);
    await capacity.up(pool);
    const largeRule=(await service.mutate({actorId:'admin',kind:'CREATE',input:{
      requestId:'large-create',expectedRevision:0,config:{...config,name:'Large portfolio',sellerIds:['s2']}}})).id;
    for(const [kind,expectedRevision] of [['PUBLISH',1],['ACTIVATE',2]]) await service.mutate({
      actorId:'admin',ruleId:largeRule,kind,input:{requestId:'large-'+kind,expectedRevision}});
    await pool.request().query(`
      WITH nums AS (SELECT TOP(10000) ROW_NUMBER() OVER(ORDER BY (SELECT NULL)) n FROM sys.all_objects x CROSS JOIN sys.all_objects y)
      INSERT dbo.Asins(Id,SellerId,AsinCode,Sku,Marketplace,Status,SellerPauseOwned,StockLevel)
        SELECT CONCAT('large-',n),'s2',CONCAT('A',n),NULL,'amazon.in','Active',0,1 FROM nums;
    `);
    const large=await service.execute({actorId:'admin',ruleId:largeRule,input:{requestId:'large-run',expectedRevision:3,expectedVersion:1}});
    assert.deepEqual([large.status,large.evaluated,large.matched,large.unmatched],['SUCCEEDED',10001,1,10000],large.failureCode);
    assert.equal((await service.getRunItems({actorId:'admin',ruleId:largeRule,runId:large.id,page:101,limit:100})).items[0].ordinal,10001);
    assert.equal((await service.getRun(target)).matched,1,'old immutable run remains readable');
    await change('SAVE', 3, { ...config, sellerIds: ['s2'], source: 'LISTING_QUALITY',
      condition: { field: 'qualityScore', operator: 'gt', value: 60 } });
    await change('PUBLISH', 4);
    await pool.request().query("UPDATE dbo.Asins SET StockLevel=12 WHERE Id='c1'");
    const replay = await service.execute(request);
    assert.deepEqual([replay.id, replay.version, replay.matched, replay.attempts], [first.id,1,1,1]);
    assert.equal((await service.getRunItems(target)).items[0].evidence.stock, 0);
    assert.equal((await db.transaction(tx => store.list(tx, ruleId, ['LISTING_QUALITY']))).pagination.total, 0);
    assert.equal((await service.listRuns(target)).pagination.total, 2);
    await pool.request().query("UPDATE dbo.Sellers SET Marketplace='amazon.com' WHERE Id='s1'");
    assert.equal((await service.listRuns(target)).pagination.total, 0);
    await assert.rejects(service.getRunItems(target), { status: 403 });
    await assert.rejects(service.exportRun({...target,selection:'ALL'}),{status:403});
    // Maintenance must preserve completed work, skip automatic claims, and
    // settle only genuinely expired manual rows with their existing identity.
    await pool.request().input('rule',sql.VarChar(50),largeRule).query(`
      INSERT dbo.RulesV2Runs(Id,RuleId,RuleRevision,RuleVersion,ConfigHash,ActorId,RequestId,Status,Attempts,LeaseToken,LeaseUntilUtc)
      SELECT x.id,RuleId,3,1,ConfigHash,'admin',x.request,'RUNNING',1,x.id,DATEADD(second,x.offset,SYSUTCDATETIME())
      FROM dbo.RulesV2Versions CROSS JOIN (VALUES ('expired-manual','old-manual',-60),
        ('expired-auto','rs06.old-automatic',-60),('fresh-manual','fresh-manual',120)) x(id,request,offset)
      WHERE RuleId=@rule AND Version=1;
    `);
    assert.equal(await db.transaction(tx=>store.settleExpiredManual(tx)),1);
    const settled=await service.getRun({actorId:'admin',ruleId:largeRule,runId:'expired-manual'});
    assert.deepEqual([settled.status,settled.failureCode,settled.retryable],['FAILED','RULES_RUN_INTERRUPTED',true]);
    const automatic=await service.getRun({actorId:'admin',ruleId:largeRule,runId:'expired-auto'});
    assert.equal(automatic.status,'RUNNING');assert.equal(automatic.leaseExpired,true);
    assert.equal(automatic.requestId,undefined);
    assert.equal((await service.getRun({actorId:'admin',ruleId:largeRule,runId:'fresh-manual'})).status,'RUNNING');
    assert.equal(await db.transaction(tx=>store.settleExpiredManual(tx)),0);
    assert.equal((await service.getRun({actorId:'admin',ruleId:largeRule,runId:large.id})).status,'SUCCEEDED');
    await pool.request().query('DISABLE TRIGGER dbo.TR_RulesV2RunItems_Guard ON dbo.RulesV2RunItems');
    await assert.rejects(db.transaction(tx => store.ready(tx)), { status: 503 });
  } finally {
    if (pool) await pool.close();
    try { await admin.request().query('ALTER DATABASE [' + database + '] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [' + database + ']'); }
    finally { await admin.close(); }
  }
});
