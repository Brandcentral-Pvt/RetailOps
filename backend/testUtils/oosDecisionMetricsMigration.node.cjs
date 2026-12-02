'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sql = require('mssql');

const password = process.env.PEMS_TEST_SQLSERVER_PASSWORD;
if (!password) throw new Error('SQL Server disposable integration password is required');
const databaseName = 'OosMetrics036CI';
let master, pool;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const configuration = {
  server: '127.0.0.1', port: 1433, user: 'sa', password,
  options: { encrypt: false, trustServerCertificate: true },
  connectionTimeout: 15000,
  pool: { max: 3, min: 0 },
};

test.before(async () => {
  for (let i = 0; i < 50; i++) {
    try { master = await new sql.ConnectionPool({ ...configuration, database: 'master' }).connect(); break; }
    catch (error) { if (i === 49) throw error; await delay(800); }
  }
  await master.request().query(`CREATE DATABASE [${databaseName}]`);
  pool = await new sql.ConnectionPool({ ...configuration, database: databaseName }).connect();
  await pool.request().query(`
    CREATE FUNCTION dbo.GetEnvDate() RETURNS DATETIME2 AS BEGIN RETURN GETDATE() END;
  `);
  await pool.request().query(`
    CREATE TABLE dbo.OosDecisions (
      Id VARCHAR(50) PRIMARY KEY, RunId VARCHAR(50), SellerId VARCHAR(50), Channel VARCHAR(30),
      AsinCode VARCHAR(30), Category VARCHAR(40), RuleId VARCHAR(50), Confidence DECIMAL(9,4), Revision INT
    );
    CREATE TABLE dbo.OosIncidents (
      Id VARCHAR(50) PRIMARY KEY, SellerId VARCHAR(50), Channel VARCHAR(30),
      AsinCode VARCHAR(30), Status VARCHAR(40), OwnerId VARCHAR(50)
    );
    CREATE TABLE dbo.OosResyncJobs (
      Id VARCHAR(50) PRIMARY KEY, RunId VARCHAR(50), SellerId VARCHAR(50),
      Channel VARCHAR(30), AsinCode VARCHAR(30), Status VARCHAR(40)
    );
  `);
});
test.after(async () => {
  await pool?.close();
  if (master) {
    await master.request().query(`ALTER DATABASE [${databaseName}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${databaseName}]`);
    await master.close();
  }
});

test('migration 036 creates and re-runs its view in a valid SQL batch', async () => {
  const migration = require('../migrations/036_oos_decision_metrics');
  await migration.up(pool);
  await migration.up(pool);
  const result = await pool.request().query(`
    SELECT COUNT(*) AS N FROM sys.views WHERE object_id=OBJECT_ID(N'dbo.vw_OosAffectedAsins')
  `);
  assert.equal(result.recordset[0].N, 1);
  const rows = await pool.request().query('SELECT * FROM dbo.vw_OosAffectedAsins');
  assert.equal(rows.recordset.length, 0);
});

test('migration keeps the same read model and existing decision data after rerun', async () => {
  await pool.request().query(`
    INSERT dbo.OosDecisions(Id,RunId,SellerId,Channel,AsinCode,Category,Revision)
    VALUES ('decision1','run1','seller1','AMAZON','B000TEST','OOS',1);
    INSERT dbo.OosDecisionMetrics(Id,DecisionId,PriorityGroup)
    VALUES ('metric1','decision1','80%');
  `);
  const migration = require('../migrations/036_oos_decision_metrics');
  await migration.up(pool);
  const r = await pool.request().query(`
    SELECT DecisionId, AsinCode, PriorityGroup FROM dbo.vw_OosAffectedAsins
  `);
  assert.equal(r.recordset.length, 1);
  assert.equal(r.recordset[0].DecisionId, 'decision1');
  assert.equal(r.recordset[0].PriorityGroup, '80%');
});
