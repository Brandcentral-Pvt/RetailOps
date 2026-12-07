'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

test('RS05 SQL task lineage, repeated matches, definitive recovery, stale runs and atomic rollback', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 120000,
}, async () => {
  const sql = require('mssql');
  const config = { server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    options: { encrypt: false, trustServerCertificate: true, useUTC: false } };
  const database = 'RulesIncidents_' + randomUUID().replaceAll('-', '');
  const admin = await new sql.ConnectionPool(config).connect();
  let pool;
  try {
    await admin.request().query('CREATE DATABASE [' + database + '] COLLATE SQL_Latin1_General_CP1_CI_AS');
    pool = await new sql.ConnectionPool({ ...config, database }).connect();
    await pool.request().query(`
      CREATE TABLE dbo.SchemaMigrations(Name nvarchar(255) PRIMARY KEY);
      INSERT dbo.SchemaMigrations VALUES ('149_rules_v2_lifecycle.js'),('150_rules_v2_execution.js');
      CREATE TABLE dbo.PemsTaskInstances(Id varchar(50) PRIMARY KEY,ReplacementVersionId varchar(50),Status varchar(20),
        ViewDefinitionSnapshot nvarchar(max) DEFAULT N'{"ruleScope":true}');
      CREATE TABLE dbo.PemsTaskCatalogItems(TaskInstanceId varchar(50),SellerId varchar(50),Marketplace varchar(50),
        CatalogId varchar(50),AsinCode nvarchar(100));
      INSERT dbo.PemsTaskInstances(Id,ReplacementVersionId,Status) VALUES ('task-a','tv','ASSIGNED'),('task-b','tv','ASSIGNED'),
        ('task-c','tv','ASSIGNED'),('task-d','wrong-tv','ASSIGNED');
      INSERT dbo.PemsTaskCatalogItems VALUES
        ('task-a','s1','amazon.in','a','ASIN-a'),('task-a','s1','amazon.in','b','ASIN-b'),
        ('task-b','s2','amazon.in','c','ASIN-c'),('task-c','s1','amazon.in','a','ASIN-a'),
        ('task-d','s1','amazon.in','d','ASIN-d');
    `);
    await require('../migrations/149_rules_v2_lifecycle').up(pool);
    await require('../migrations/150_rules_v2_execution').up(pool);
    const migration = require('../migrations/151_rules_v2_tasks');
    const store = require('../services/rulesV2/runStore').makeRunStore(sql);
    const incidents = require('../services/rulesV2/taskIncidents').makeTaskIncidents(sql);
    const db = require('../services/tasks/corePersistence').makePersistence({ sql, getPool: async () => pool });
    const reportHash = 'a'.repeat(64), taskHash = 'b'.repeat(64);
    await pool.request().input('report', sql.Char(64), reportHash).input('task', sql.Char(64), taskHash).query(`
      INSERT dbo.RulesV2Rules(Id,CreatedBy,State,Revision,DraftVersion,PublishedVersion)
        VALUES('report','u','ACTIVE',3,1,1),('task','u','ACTIVE',3,1,1),('case','u','ACTIVE',3,1,1);
      INSERT dbo.RulesV2Versions(RuleId,Version,Name,ConfigJson,ConfigHash,CreatedBy) VALUES
        ('report',1,'Stock report','{"action":"REPORT"}',@report,'u'),
        ('task',1,'Task rule','{"action":"CREATE_TASK","task":{"templateVersionId":"tv"}}',@task,'u'),
        ('case',1,'Malformed action','{"action":"report"}',@report,'u');
    `);
    function claim(id, ruleId = 'task') {
      return db.transaction(tx => store.createClaim(tx, { id, ruleId, revision: 3, version: 1,
        configHash: ruleId === 'task' ? taskHash : reportHash, actorId: 'u', requestId: 'req-' + id, token: 'token-' + id }));
    }
    const item = (catalogId, sellerId, verdict) => ({ catalogId, sellerId, asin: 'ASIN-' + catalogId, sku: null,
      evidence: { stock: verdict === 'UNKNOWN' ? null : verdict === 'MATCHED' ? 0 : 2 }, verdict,
      action: verdict === 'MATCHED' ? 'CREATE_TASK' : null });
    const metadata = { source: 'STORED_CATALOG', liveProof: false };
    const a = item('a', 's1', 'MATCHED'), b = item('b', 's1', 'MATCHED'), c = item('c', 's2', 'MATCHED');
    const link = (item, taskId) => ({ catalogId: item.catalogId, sellerId: item.sellerId, taskId });
    const finish = (id, items, newTaskLinks) => db.transaction(async tx => {
      await incidents.assertOrdered(tx, 'task', id);
      return store.complete(tx, id, 'token-' + id, { metadata, items, newTaskLinks });
    });
    const existing = items => db.transaction(tx => incidents.existing(tx, 'task', items));
    const read = (runId, visible = true) => db.transaction(tx => store.items(tx, runId, 1, 100, visible));

    // Upgrade a database with an immutable report receipt already present.
    await claim('preexisting', 'report');
    await db.transaction(tx => store.complete(tx, 'preexisting', 'token-preexisting', {
      metadata, items: [{ ...a, action: 'REPORT' }],
    }));
    // Verify this database reproduces the comparison rejected by production.
    await assert.rejects(pool.request().query(`SELECT a.ActionKind FROM dbo.RulesV2RunActions a
      JOIN dbo.RulesV2Runs r ON r.Id=a.RunId
      JOIN dbo.RulesV2Versions v ON v.RuleId=r.RuleId AND v.Version=r.RuleVersion
      WHERE ISNULL(JSON_VALUE(v.ConfigJson,'$.action'),'')<>a.ActionKind`), { number: 468 });
    await migration.up(pool);
    // Recreate the partial schema left when the final DDL batch fails.
    await pool.request().query('DROP TRIGGER dbo.TR_RulesV2RunActions_TaskLink');
    await migration.up(pool);
    await pool.request().query("INSERT dbo.SchemaMigrations VALUES ('151_rules_v2_tasks.js')");
    await db.transaction(tx => incidents.ready(tx));
    assert.equal((await read('preexisting')).items[0].action, 'REPORT');
    assert.equal((await read('preexisting')).items[0].taskId ?? null, null);

    // Newly written REPORT receipts still work, but mismatched action casing
    // must be rejected even on a case-insensitive database.
    const writeReport = runId => db.transaction(tx => store.complete(tx, runId, 'token-' + runId, {
      metadata, items: [{ ...a, action: 'REPORT' }],
    }));
    await claim('new-report', 'report');
    assert.equal((await writeReport('new-report')).matched, 1);
    await claim('case-only', 'case');
    await assert.rejects(writeReport('case-only'), err =>
      [err, ...(err.precedingErrors || [])].some(e => e.number === 54034));
    assert.equal((await read('case-only')).pagination.total, 0);

    await claim('old');
    // Ensure SQL datetime2(3) records a strictly later admission.
    await pool.request().query("WAITFOR DELAY '00:00:00.010'");
    await claim('first');
    assert.equal((await finish('first', [a,b,c], [link(a,'task-a'),link(b,'task-a'),link(c,'task-b')])).matched, 3);
    assert.deepEqual((await read('first')).items.map(i => [i.taskId,i.taskDisposition]), [
      ['task-a','CREATED'],['task-a','CREATED'],['task-b','CREATED'],
    ]);
    assert.equal((await read('first', false)).items[0].taskId ?? null, null);
    await assert.rejects(db.transaction(tx => incidents.assertOrdered(tx, 'task', 'old')), { code: 'RULES_TASK_SUPERSEDED' });
    await pool.request().query("UPDATE dbo.PemsTaskInstances SET Status='COMPLETED' WHERE Id IN ('task-a','task-b')");
    await claim('second');
    const existingA = await existing([a, item('b','s1','UNKNOWN')]);
    assert.deepEqual(existingA.map(x => [x.catalogId,x.taskId]), [['a','task-a']]);
    await finish('second', [a,item('b','s1','UNKNOWN')], []);
    assert.deepEqual((await read('second')).items.map(i => [i.verdict,i.taskId,i.taskDisposition]), [
      ['MATCHED','task-a','REUSED'], ['UNKNOWN',null,null],
    ]);
    assert.equal((await existing([b,c])).length, 2, 'unknown and absent rows retain their incidents');

    for (const verdict of ['MATCHED','UNMATCHED']) {
      await assert.rejects(existing([{...a,asin:'OTHER-ASIN',verdict}]), { code: 'RULES_TASK_IDENTITY_CHANGED' });
    }
    await claim('recovery');
    await finish('recovery', [item('a','s1','UNMATCHED')], []);
    assert.deepEqual(await existing([a]), []);
    await claim('recurrence');
    await finish('recurrence', [a,c], [link(a,'task-c')]);
    assert.deepEqual((await read('recurrence')).items.map(i => [i.taskId,i.taskDisposition]), [
      ['task-c','CREATED'], ['task-b','REUSED'],
    ]);
    assert.equal((await read('first')).items[0].taskId, 'task-a', 'closing an incident preserves historical linkage');

    const d = item('d','s1','MATCHED');
    await claim('invalid');
    for (const links of [[], [link(d,'task-d')], [link(d,'task-b')], [link(a,'task-a')]]) {
      await assert.rejects(finish('invalid', [d,item('a','s1','UNMATCHED')], links));
      assert.equal((await read('invalid')).pagination.total, 0, 'failed scope validation rolls back item writes');
      assert.equal((await existing([a]))[0].taskId, 'task-c', 'failed run rolls back incident closure');
    }
    await assert.rejects(pool.request().query("UPDATE dbo.RulesV2TaskIncidents SET TaskId='task-c' WHERE CatalogId='b'"));
    await assert.rejects(pool.request().query("DELETE FROM dbo.RulesV2TaskIncidents WHERE CatalogId='b'"));
    await pool.request().query('DISABLE TRIGGER dbo.TR_RulesV2RunActions_TaskLink ON dbo.RulesV2RunActions');
    await assert.rejects(db.transaction(tx => incidents.ready(tx)), { status: 503 });
  } finally {
    if (pool) await pool.close();
    try { await admin.request().query('IF DB_ID(\'' + database + '\') IS NOT NULL BEGIN ALTER DATABASE [' + database +
      '] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [' + database + ']; END;'); }
    finally { await admin.close(); }
  }
});
