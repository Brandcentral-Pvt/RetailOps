'use strict';

// Disposable SQL Server integration, never pointed at production.
const test = require('node:test');
const assert = require('node:assert/strict');
const sql = require('mssql');

const password = process.env.PEMS_TEST_SQLSERVER_PASSWORD;
if (!password) throw new Error('PEMS_TEST_SQLSERVER_PASSWORD is required for disposable integration');
const dbName = 'RetailOpsMigration007CI';
const config = {
  server: '127.0.0.1', port: 1433, user: 'sa', password,
  database: 'master', options: { encrypt: false, trustServerCertificate: true },
  pool: { max: 3, min: 0 },
  connectionTimeout: 10000,
};
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let admin, pool, migration007, migration031;

async function query(text) { return pool.request().query(text); }
async function reset() {
  await query(`
    IF OBJECT_ID(N'dbo.AIChatMessages', 'U') IS NOT NULL DROP TABLE dbo.AIChatMessages;
    IF OBJECT_ID(N'dbo.AIConversations', 'U') IS NOT NULL DROP TABLE dbo.AIConversations;
  `);
}

test.before(async () => {
  for (let attempt = 0; attempt < 50; attempt++) {
    try { admin = await new sql.ConnectionPool(config).connect(); break; }
    catch (error) { if (attempt === 49) throw error; await pause(800); }
  }
  await admin.request().query(`CREATE DATABASE [${dbName}]`);
  Object.assign(process.env, {
    DB_SERVER: '127.0.0.1', DB_PORT: '1433', DB_USER: 'sa', DB_PASSWORD: password,
    DB_NAME: dbName, DB_ENCRYPT: 'false', DB_TRUST_SERVER_CERT: 'true',
    DB_POOL_MIN: '0', DB_POOL_MAX: '5',
  });
  const database = require('../database/db');
  pool = await database.getPool();
  migration007 = require('../migrations/007_ai_chat_tables');
  migration031 = require('../migrations/031_ai_chat_tables');
});

test.after(async () => {
  await pool?.close();
  if (admin) {
    await admin.request().query(`ALTER DATABASE [${dbName}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${dbName}]`);
    await admin.close();
  }
});

test('migration007 is reentrant and migration031 does not create duplicate indexes', async () => {
  await reset();
  await migration007.up();
  await migration007.up();
  await migration031.up(pool);
  const fks = await query(`
    SELECT COUNT(*) AS Qty FROM sys.foreign_key_columns fkc
    WHERE fkc.parent_object_id=OBJECT_ID('dbo.AIChatMessages')
      AND fkc.referenced_object_id=OBJECT_ID('dbo.AIConversations')
  `);
  assert.equal(fks.recordset[0].Qty, 1);
  const indexes = await query(`SELECT COUNT(*) AS Qty FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.AIChatMessages') AND name='IX_AIChatMessages_CreatedAt'`);
  assert.equal(indexes.recordset[0].Qty, 1);
});

test('migration007 recognizes the existing migration031 FK regardless of its name', async () => {
  await query(`
    ALTER TABLE dbo.AIChatMessages DROP CONSTRAINT FK_AIChatMessages_Conversation;
    ALTER TABLE dbo.AIChatMessages WITH CHECK ADD CONSTRAINT FK_AIChatMessages_ConversationId
      FOREIGN KEY (ConversationId) REFERENCES dbo.AIConversations(Id) ON DELETE CASCADE;
  `);
  await migration007.up();
  const r = await query(`SELECT name FROM sys.foreign_keys WHERE parent_object_id=OBJECT_ID('dbo.AIChatMessages')`);
  assert.deepEqual(r.recordset.map(row => row.name), ['FK_AIChatMessages_ConversationId']);
});

test('orphaned historical messages are retained and new orphans are blocked', async () => {
  await query(`
    ALTER TABLE dbo.AIChatMessages DROP CONSTRAINT FK_AIChatMessages_ConversationId;
    INSERT dbo.AIChatMessages (Id, ConversationId, Role, Content) VALUES ('orphan_test', 'missing_conversation', 'user', N'Preserve this historical message');
  `);
  await migration007.up();
  const orphans = await query(`SELECT COUNT(*) AS Qty FROM dbo.AIChatMessages WHERE Id='orphan_test'`);
  assert.equal(orphans.recordset[0].Qty, 1);
  const fk = await query(`
    SELECT is_not_trusted FROM sys.foreign_keys
    WHERE parent_object_id=OBJECT_ID('dbo.AIChatMessages') AND name='FK_AIChatMessages_Conversation'
  `);
  assert.equal(fk.recordset.length, 1);
  assert.equal(Boolean(fk.recordset[0].is_not_trusted), true);
  await assert.rejects(query(`
    INSERT dbo.AIChatMessages (Id, ConversationId, Role) VALUES ('another_orphan', 'unknown', 'user')
  `));
});
