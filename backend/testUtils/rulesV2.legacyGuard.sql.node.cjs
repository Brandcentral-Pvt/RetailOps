'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { lockWritableLegacyRule, lockLegacyRule, assertLegacyIdle, withLegacyExecution } = require('../services/rulesV2/legacyWriterGuard');

test('legacy admission serializes with handoff across connections and holds through all outstanding work', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 120000,
}, async () => {
  const sql = require('mssql');
  const database = 'RulesLegacyWriters_' + randomUUID().replaceAll('-', '');
  const config = { server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    options: { trustServerCertificate: true, encrypt: false }, requestTimeout: 20000 };
  const admin = await new sql.ConnectionPool(config).connect();
  let pool;
  try {
    await admin.request().query('CREATE DATABASE [' + database + '] COLLATE SQL_Latin1_General_CP1_CI_AS');
    await admin.request().query('ALTER DATABASE [' + database + '] SET READ_COMMITTED_SNAPSHOT ON');
    pool = await new sql.ConnectionPool({ ...config, database }).connect();
    await pool.request().query(`
      CREATE TABLE dbo.Rulesets(Id varchar(50) PRIMARY KEY, IsActive bit);
      CREATE TABLE dbo.RulesV2LegacyCutovers(LegacyRuleId varchar(50) PRIMARY KEY);
      CREATE TABLE dbo.RulesV2LegacyActiveRuns(RunId uniqueidentifier PRIMARY KEY, LegacyRuleId varchar(50));
      CREATE INDEX IX_RS08Test_LegacyRuleId ON dbo.RulesV2LegacyActiveRuns(LegacyRuleId);
      INSERT dbo.Rulesets VALUES ('Legacy-A',1),('Legacy-B',1);
    `);
    async function withTransaction(fn) {
      const tx = new sql.Transaction(pool);
      // Match the legacy worker's default isolation while the cutover uses SERIALIZABLE.
      await tx.begin();
      try { const outcome = await fn(tx); await tx.commit(); return outcome; }
      catch (error) { await tx.rollback().catch(() => {}); throw error; }
    }
    const deps = { pool, sql, withTransaction };
    async function retire(tx, id) {
      const canonicalId = await lockLegacyRule(tx, sql, id);
      await assertLegacyIdle(tx, sql, canonicalId);
      await tx.request().input('id', sql.VarChar(50), canonicalId)
        .query('UPDATE dbo.Rulesets SET IsActive=0 WHERE Id=@id; INSERT dbo.RulesV2LegacyCutovers VALUES (@id)');
    }
    let releaseWork, entered;
    const waitForWork = new Promise(resolve => { entered = resolve; });
    const work = new Promise(resolve => { releaseWork = resolve; });
    const running = withLegacyExecution(deps, 'legacy-A', async id => {
      assert.equal(id, 'Legacy-A'); entered(); return work;
    });
    try {
      await Promise.race([waitForWork, running]);
      await assert.rejects(withTransaction(tx => retire(tx, 'LEGACY-A')), { status: 409 });
      await withLegacyExecution(deps, 'Legacy-B', async () => {});
    } finally { releaseWork(); await running; }
    // Once the first writer finishes, hold a cutover transaction open and start
    // another admission. It must see retirement after the transaction commits.
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    await retire(tx, 'Legacy-A');
    let wrote = false;
    const refused = assert.rejects(withLegacyExecution(deps, 'legacy-a', async () => { wrote = true; }), { status: 409 });
    await tx.commit();
    await refused;
    assert.equal(wrote, false);
    await assert.rejects(withTransaction(t => lockWritableLegacyRule(t, sql, 'LEGACY-A')), { status: 409 });
    await assert.rejects(withLegacyExecution(deps, 'missing', async () => {}), { status: 404 });
    await assert.rejects(withLegacyExecution(deps, 'Legacy-B', async () => { throw new Error('Work failed'); }), /Work failed/);
    assert.equal((await pool.request().query('SELECT COUNT(*) AS n FROM dbo.RulesV2LegacyActiveRuns')).recordset[0].n, 0);
  } finally {
    if (pool) await pool.close();
    await admin.request().query("IF DB_ID('" + database + "') IS NOT NULL DROP DATABASE [" + database + "]");
    await admin.close();
  }
});
