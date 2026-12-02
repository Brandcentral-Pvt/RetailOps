'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { up } = require('../migrations/120_tasks_runtime_control');
const { makeControl, normalizeError } = require('../services/taskRuntimeControl');
const { CONTROL_MIGRATION, inspectReadiness } = require('../services/taskRuntimeStartup');

test('durable Tasks control migration, direct-writer fence, objective compatibility and concurrent cutover',
  { skip: process.env.TASKS_CONTROL_SQL_SMOKE !== '1', timeout: 180000 }, async t => {
    const sql = require(process.env.TASKS_CONTROL_MSSQL_MODULE || 'mssql');
    const config = { server: '127.0.0.1', user: 'sa', password: process.env.TASKS_CONTROL_SQL_PASSWORD,
      requestTimeout: 30000, options: { trustServerCertificate: true, encrypt: false } };
    const database = `TasksControl_${Date.now()}`;
    let admin, pool;
    for (let attempt = 0; attempt < 40; attempt++) {
      const connection = new sql.ConnectionPool(config);
      try { admin = await connection.connect(); break; }
      catch (_) { await connection.close().catch(() => {}); await new Promise(resolve => setTimeout(resolve, 1000)); }
    }
    assert.ok(admin, 'Disposable SQL Server must be available.');
    try {
      await admin.request().query(`CREATE DATABASE [${database}]`);
      pool = await new sql.ConnectionPool({ ...config, database }).connect();
      await pool.request().query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
      await pool.request().query(`
        CREATE TABLE dbo.TaskTemplates(Id varchar(50) PRIMARY KEY,Title nvarchar(200));
        CREATE TABLE dbo.PemsTaskTemplates(Id varchar(50) PRIMARY KEY,Name nvarchar(200),NextScheduledDate datetime2,LastGeneratedAt datetime2);
        CREATE TABLE dbo.PemsTaskInstances(Id varchar(50) PRIMARY KEY,TemplateId varchar(50),Status varchar(30),Title nvarchar(200));
        CREATE TABLE dbo.PemsActivities(Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50),IsCompleted bit);
        CREATE TABLE dbo.PemsNotifications(Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50),UserId varchar(50),Type varchar(50),Title nvarchar(200),Message nvarchar(max),IsRead bit,ActionUrl nvarchar(500),CreatedAt datetime2);
        CREATE TABLE dbo.PemsRecurrenceLog(Id varchar(50) PRIMARY KEY,TemplateId varchar(50),InstanceId varchar(50));
        CREATE TABLE dbo.Tasks(Id varchar(50) PRIMARY KEY,Title nvarchar(200),Status varchar(30));
        CREATE TABLE dbo.Actions(Id varchar(50) PRIMARY KEY,Title nvarchar(200),GoalId varchar(50),ObjectiveId varchar(50),KeyResultId varchar(50),Recurring nvarchar(max));
        CREATE TABLE dbo.OosRuns(Id varchar(50) PRIMARY KEY,Status varchar(30));
        CREATE TABLE dbo.PemsBbxObservations(Id varchar(50) PRIMARY KEY);
      `);
      await up(pool, sql);
      await up(pool, sql);
      await pool.request().input('migration', sql.NVarChar(200), CONTROL_MIGRATION).query(`
        CREATE TABLE dbo.SchemaMigrations (
          Id VARCHAR(50) PRIMARY KEY,
          Name NVARCHAR(200) NOT NULL,
          AppliedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate()
        );
        CREATE UNIQUE INDEX UX_SchemaMigrations_Name ON dbo.SchemaMigrations(Name);
        INSERT dbo.SchemaMigrations(Id,Name) VALUES('migration-120',@migration);
      `);
      const controls = makeControl({ sql, getPool: async () => pool, isEnabled: () => true });
      const forced = makeControl({ sql, getPool: async () => pool, isEnabled: () => false });
      const query = statement => pool.request().query(statement);
      const denied = (statement, code) => assert.rejects(() => query(statement), err => normalizeError(err).code === code);
      await query(`
        INSERT dbo.TaskTemplates VALUES('legacy-template','Legacy template');
        INSERT dbo.PemsTaskTemplates VALUES('template','Current workflow','2026-12-02',NULL);
        INSERT dbo.PemsTaskInstances VALUES('existing','template','ASSIGNED','Existing task'),('draft','template','DRAFT','Draft task');
        INSERT dbo.PemsActivities VALUES('activity','existing',0);
        INSERT dbo.Tasks VALUES('legacy','Legacy task','PENDING');
        INSERT dbo.Actions VALUES('task-action','Standalone task',NULL,NULL,NULL,'{}'),('objective-action','Objective action',NULL,'objective',NULL,'{}');
        INSERT dbo.PemsNotifications VALUES('notice','existing','user','TASK_ASSIGNED','Assigned','Existing notification',0,'/tasks',SYSUTCDATETIME());
        INSERT dbo.PemsTaskEvents(Id,TaskInstanceId,EventType,Version) VALUES('event','existing','TASK_CREATED',1);
      `);

      await t.test('migration replay preserves OPEN defaults and existing data', async () => {
        assert.deepEqual(await controls.currentState(), { mode: 'OPEN', epoch: 0 });
        assert.equal((await query('SELECT COUNT(*) AS Count FROM dbo.TasksRuntimeControlAudit')).recordset[0].Count, 0);
        assert.equal((await query('SELECT COUNT(*) AS Count FROM dbo.PemsTaskInstances')).recordset[0].Count, 2);
        assert.ok((await query("SELECT OBJECT_ID('dbo.TR_TasksControl_PemsTaskEvents','TR') AS Id")).recordset[0].Id, 'Migration creates and guards the event table before runtime startup.');
      });

      await t.test('startup readiness inspects live SQL guards and rejects a disabled event guard', async () => {
        const readiness = () => inspectReadiness({ database: { sql, getPool: async () => pool }, controls: forced });
        assert.deepEqual(await readiness(), { ready: true, mode: 'OPEN', epoch: 0 });
        await query('DISABLE TRIGGER dbo.TR_TasksControl_PemsTaskEvents ON dbo.PemsTaskEvents;');
        try {
          assert.deepEqual(await readiness(), {
            ready: false,
            code: 'TASKS_CONTROL_UNAVAILABLE',
            missing: ['TR_TasksControl_PemsTaskEvents'],
          });
        } finally {
          await query('ENABLE TRIGGER dbo.TR_TasksControl_PemsTaskEvents ON dbo.PemsTaskEvents;');
        }
        assert.deepEqual(await readiness(), { ready: true, mode: 'OPEN', epoch: 0 });
      });

      await t.test('DRAINING rejects direct admissions, draft release, recurrence receipts and schedule advancement', async () => {
        assert.deepEqual(await controls.transition({ mode: 'DRAINING', expectedEpoch: 0, actor: 'test-operator', reason: 'Pause admissions for test' }), { mode: 'DRAINING', epoch: 1 });
        for (const statement of [
          "INSERT dbo.Tasks VALUES('denied','New task','PENDING')",
          "INSERT dbo.PemsTaskInstances VALUES('denied','template','DRAFT','New task')",
          "UPDATE dbo.PemsTaskInstances SET Status='ASSIGNED' WHERE Id='draft'",
          "INSERT dbo.Actions VALUES('denied','Standalone',NULL,NULL,NULL,NULL)",
          "UPDATE dbo.Actions SET ObjectiveId=NULL WHERE Id='objective-action'",
          "UPDATE dbo.Actions SET Recurring='next' WHERE Id='task-action'",
          "INSERT dbo.PemsRecurrenceLog VALUES('denied','template','existing')",
          "UPDATE dbo.PemsTaskTemplates SET NextScheduledDate='2026-12-03',LastGeneratedAt=SYSUTCDATETIME() WHERE Id='template'",
        ]) await denied(statement, 'TASKS_ADMISSION_PAUSED');
        await query("UPDATE dbo.Tasks SET Status='COMPLETED' WHERE Id='legacy'; UPDATE dbo.PemsActivities SET IsCompleted=1 WHERE Id='activity'; UPDATE dbo.PemsTaskTemplates SET NextScheduledDate=NULL WHERE Id='template';");
        for (const [id, column] of [['goal-action', 'GoalId'], ['kr-action', 'KeyResultId']]) {
          await query(`INSERT dbo.Actions(Id,Title,${column}) VALUES('${id}','Objective work','owned-identity')`);
        }
        assert.equal((await query("SELECT Status FROM dbo.Tasks WHERE Id='legacy'")).recordset[0].Status, 'COMPLETED');
        await assert.rejects(() => forced.withControl('admit', async () => assert.fail('admission callback must not run'), { force: true }), { code: 'TASKS_ADMISSION_PAUSED' });
      });

      await t.test('RETIRED blocks writes through every covered direct surface while preserving history and shared sources', async () => {
        await controls.transition({ mode: 'RETIRED', expectedEpoch: 1, actor: 'test-operator', reason: 'Retirement boundary test' });
        for (const statement of [
          "UPDATE dbo.Tasks SET Status='PENDING' WHERE Id='legacy'",
          "DELETE dbo.Tasks WHERE Id='legacy'",
          "UPDATE dbo.PemsTaskInstances SET Title='Changed' WHERE Id='existing'",
          "UPDATE dbo.PemsActivities SET IsCompleted=0 WHERE Id='activity'",
          "UPDATE dbo.PemsTaskTemplates SET Name='Changed' WHERE Id='template'",
          "UPDATE dbo.TaskTemplates SET Title='Changed' WHERE Id='legacy-template'",
          "INSERT dbo.PemsTaskEvents(Id,TaskInstanceId,EventType,Version) VALUES('denied-event','existing','TASK_UPDATED',2)",
          "UPDATE dbo.Actions SET Title='Changed' WHERE Id='task-action'",
          "UPDATE dbo.Actions SET GoalId='fake-link' WHERE Id='task-action'",
          "UPDATE dbo.Actions SET Title='Mixed statement' WHERE Id IN('task-action','objective-action')",
          "INSERT dbo.PemsNotifications(Id,IsRead) VALUES('denied',0)",
          "UPDATE dbo.PemsNotifications SET Message='Changed' WHERE Id='notice'",
        ]) await denied(statement, 'TASKS_RETIRED');
        await query("UPDATE dbo.PemsNotifications SET IsRead=1 WHERE Id='notice'; UPDATE dbo.Actions SET Title='Objective remains editable' WHERE Id='objective-action'; INSERT dbo.OosRuns VALUES('shared-oos','DRAFT'); INSERT dbo.PemsBbxObservations VALUES('shared-capture');");
        assert.equal((await query("SELECT IsRead FROM dbo.PemsNotifications WHERE Id='notice'")).recordset[0].IsRead, true);
        assert.equal((await query('SELECT COUNT(*) AS Count FROM dbo.Tasks')).recordset[0].Count, 1);
        assert.equal((await query("SELECT Title FROM dbo.Actions WHERE Id='objective-action'")).recordset[0].Title, 'Objective remains editable');
        await up(pool, sql);
        assert.deepEqual(await forced.currentState({ force: true }), { mode: 'RETIRED', epoch: 2 });
        await denied('DELETE dbo.TasksRuntimeControl', 'TASKS_CONTROL_UNAVAILABLE');
        await denied("UPDATE dbo.TasksRuntimeControl SET Mode='OPEN' WHERE ControlId=1", 'TASKS_JOB_STALE');
        await denied('DELETE dbo.TasksRuntimeControlAudit', 'TASKS_JOB_STALE');
      });

      await t.test('epochs fence old queued work even after reopening and audit exact transitions', async () => {
        await controls.transition({ mode: 'OPEN', expectedEpoch: 2, actor: 'test-operator', reason: 'Reopen after test retirement' });
        for (const options of [{ expectedEpoch: 0 }, {}, { expectedEpoch: 2 }]) {
          await assert.rejects(() => controls.withControl('deliver', async () => assert.fail('stale callback must not run'), { ...options, requireEpoch: true }), { code: 'TASKS_JOB_STALE' });
        }
        await controls.withControl('write', tx => tx.request().query("UPDATE dbo.Tasks SET Title='Current epoch write' WHERE Id='legacy'"), { expectedEpoch: 3, requireEpoch: true });
        await assert.rejects(() => controls.transition({ mode: 'DRAINING', expectedEpoch: 2, actor: 'test-operator', reason: 'Stale transition rejected' }), { code: 'TASKS_JOB_STALE' });
        const audit = (await query('SELECT PreviousMode,Mode,PreviousEpoch,Epoch FROM dbo.TasksRuntimeControlAudit ORDER BY Epoch')).recordset;
        assert.deepEqual(audit.map(row => [row.PreviousMode, row.Mode, row.PreviousEpoch, row.Epoch]), [
          ['OPEN', 'DRAINING', 0, 1], ['DRAINING', 'RETIRED', 1, 2], ['RETIRED', 'OPEN', 2, 3],
        ]);
      });

      await t.test('cutover waits for an admitted transaction and later admissions observe the new mode', async () => {
        const writer = new sql.Transaction(pool);
        await writer.begin();
        try {
          await controls.assertAllowed('write', { transaction: writer });
          await writer.request().query("UPDATE dbo.Tasks SET Title='Committed before cutover' WHERE Id='legacy'");
          let transitionFinished = false;
          const transition = controls.transition({ mode: 'DRAINING', expectedEpoch: 3, actor: 'test-operator', reason: 'Concurrent cutover ordering' })
            .then(result => { transitionFinished = true; return result; });
          await new Promise(resolve => setTimeout(resolve, 150));
          assert.equal(transitionFinished, false, 'The mode transition must wait for the active writer lock.');
          await writer.commit();
          assert.deepEqual(await transition, { mode: 'DRAINING', epoch: 4 });
          assert.equal((await query("SELECT Title FROM dbo.Tasks WHERE Id='legacy'")).recordset[0].Title, 'Committed before cutover');
          await denied("INSERT dbo.Tasks VALUES('too-late','Late task','PENDING')", 'TASKS_ADMISSION_PAUSED');
        } catch (err) { await writer.rollback().catch(() => {}); throw err; }
      });
    } finally {
      if (pool) await pool.close();
      if (admin) {
        await admin.request().query(`ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}];`).catch(() => {});
        await admin.close();
      }
    }
  });
