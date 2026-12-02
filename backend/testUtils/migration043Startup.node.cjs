'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sql = require('mssql');

const migrationPath = path.join(__dirname, '../migrations/043_live_sync_priority.js');
const source = fs.readFileSync(migrationPath, 'utf8');
const migration = require(migrationPath);
const migrationDir = path.join(__dirname, '../migrations');
const password = process.env.PEMS_TEST_SQLSERVER_PASSWORD;
const databaseName = 'RetailOpsMigration043Test';
const configuration = {
  server: '127.0.0.1', port: 1433, user: 'sa', password,
  options: { encrypt: false, trustServerCertificate: true },
  connectionTimeout: 15000, pool: { max: 3, min: 0 },
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let master, pool;

test('migration 043 exports a function and cannot terminate the process on require', () => {
  assert.equal(typeof migration.up, 'function');
  assert.doesNotMatch(source, /process\.exit\s*\(/);
  assert.doesNotMatch(source, /addSyncPriority\s*\(\s*\)\s*\./);
});

test('all pending 043+ migration files expose a runner-compatible export without process.exit', () => {
  const names = fs.readdirSync(migrationDir)
    .filter(name => /^\d{3}_.*\.js$/.test(name) && Number(name.slice(0, 3)) >= 43);
  assert.ok(names.length >= 20);
  for (const name of names) {
    const body = fs.readFileSync(path.join(migrationDir, name), 'utf8');
    assert.match(body, /module\.exports\s*=/, name);
    assert.doesNotMatch(body, /process\.exit\s*\(/, name);
  }
});

test.before(async () => {
  if (!password) return;
  for (let i = 0; i < 50; i++) {
    try { master = await new sql.ConnectionPool({ ...configuration, database: 'master' }).connect(); break; }
    catch (error) { if (i === 49) throw error; await delay(800); }
  }
  await master.request().query(`CREATE DATABASE [${databaseName}]`);
  pool = await new sql.ConnectionPool({ ...configuration, database: databaseName }).connect();
});

test.after(async () => {
  await pool?.close();
  if (master) {
    await master.request().query(`ALTER DATABASE [${databaseName}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${databaseName}]`);
    await master.close();
  }
});

test('migration 043 fails visibly if its required Sellers table is missing', async () => {
  if (!pool) return;
  await assert.rejects(migration.up(pool), /Sellers table must exist/);
});

test('migration 043 creates nullable priority and index without changing seller data', async () => {
  if (!pool) return;
  await pool.request().query(`
    CREATE TABLE dbo.Sellers (Id VARCHAR(50) NOT NULL PRIMARY KEY, Name NVARCHAR(80) NOT NULL);
    INSERT dbo.Sellers (Id, Name) VALUES ('seller-a', N'Existing seller');
  `);
  await migration.up(pool);
  await migration.up(pool);
  const state = await pool.request().query(`
    SELECT c.name AS ColumnName, TYPE_NAME(c.system_type_id) AS TypeName, c.is_nullable
    FROM sys.columns c WHERE c.object_id=OBJECT_ID(N'dbo.Sellers') AND c.name=N'SyncPriority';
    SELECT name FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.Sellers')
      AND name=N'IX_Sellers_SyncPriority';
    SELECT Id, Name, SyncPriority FROM dbo.Sellers WHERE Id='seller-a';
  `);
  assert.equal(state.recordsets[0][0].TypeName, 'int');
  assert.equal(state.recordsets[0][0].is_nullable, true);
  assert.equal(state.recordsets[1].length, 1);
  assert.equal(state.recordsets[2][0].Name, 'Existing seller');
  assert.equal(state.recordsets[2][0].SyncPriority, null);
});

test('migration 043 repairs an interrupted attempt with column but no index', async () => {
  if (!pool) return;
  await pool.request().query('DROP INDEX IX_Sellers_SyncPriority ON dbo.Sellers');
  await migration.up(pool);
  const result = await pool.request().query(`
    SELECT COUNT(*) AS Total FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.Sellers')
    AND name=N'IX_Sellers_SyncPriority'
  `);
  assert.equal(result.recordset[0].Total, 1);
});
