'use strict';

// These controls do not remove data or activate a new task workflow. Database
// guards protect direct writers even when an application preflight is disabled.
// Source observation tables and objective-linked Actions are shared features.
const WRITE_TABLES = Object.freeze([
  'TaskTemplates',
  'PemsSubTasks', 'PemsActivities', 'PemsEvidence', 'PemsTaskReviews',
  'PemsTaskAuditLogs', 'PemsTaskEvents', 'PemsTaskBrands', 'PemsTaskAsins',
  'PemsAssignmentRules', 'PemsEscalationRules', 'PemsScorecards',
  'PemsConditionalDecisions', 'PemsTemplateViewDefinitions',
  'PemsTaskTemplateVersions', 'PemsTaskCatalogItems', 'PemsTaskIncidents',
  'PemsReplacementCommandReceipts', 'PemsReplacementSubmissions',
  'PemsReplacementEvidenceBlobs', 'PemsReplacementOutbox',
  'PemsBbxItemActions', 'PemsBbxSubmissionItems',
]);

const quote = value => `[${value.replace(/]/g, ']]')}]`;
const readControl = `
  DECLARE @mode varchar(12);
  SELECT @mode = Mode FROM dbo.TasksRuntimeControl WITH (HOLDLOCK) WHERE ControlId = 1;
  IF @mode IS NULL OR @mode NOT IN('OPEN','DRAINING','RETIRED') THROW 52003, 'Task runtime controls are unavailable.', 1;
  IF @mode = 'RETIRED' THROW 52002, 'Task writes are retired.', 1;`;

function guard(table, body = '', beforeRead = '') {
  return `CREATE OR ALTER TRIGGER dbo.${quote(`TR_TasksControl_${table}`)}
    ON dbo.${quote(table)} AFTER INSERT, UPDATE, DELETE AS
    BEGIN
      SET NOCOUNT ON;
      IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN;
      ${beforeRead}
      ${readControl}
      ${body}
    END;`;
}

async function up(pool, sql) {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const q = text => tx.request().query(text);
    await q(`
      IF OBJECT_ID('dbo.PemsTaskInstances','U') IS NULL OR OBJECT_ID('dbo.PemsTaskTemplates','U') IS NULL
        THROW 52003, 'The existing task schema is required before runtime controls.', 1;
      IF OBJECT_ID('dbo.TasksRuntimeControl','U') IS NULL BEGIN
        CREATE TABLE dbo.TasksRuntimeControl(
          ControlId tinyint NOT NULL PRIMARY KEY CHECK(ControlId=1),
          Mode varchar(12) NOT NULL CHECK(Mode IN('OPEN','DRAINING','RETIRED')),
          Epoch int NOT NULL CHECK(Epoch>=0),
          UpdatedBy nvarchar(200) NOT NULL,
          Reason nvarchar(1000) NOT NULL,
          UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
        INSERT dbo.TasksRuntimeControl(ControlId,Mode,Epoch,UpdatedBy,Reason)
          VALUES(1,'OPEN',0,'migration:120','Initial compatible task runtime state');
      END;
      IF NOT EXISTS(SELECT 1 FROM dbo.TasksRuntimeControl WHERE ControlId=1)
        THROW 52003, 'Existing task runtime control singleton is missing.', 1;
      IF OBJECT_ID('dbo.TasksRuntimeControlAudit','U') IS NULL BEGIN
        CREATE TABLE dbo.TasksRuntimeControlAudit(
          Id bigint IDENTITY(1,1) NOT NULL PRIMARY KEY,
          PreviousMode varchar(12) NOT NULL, Mode varchar(12) NOT NULL,
          PreviousEpoch int NOT NULL, Epoch int NOT NULL UNIQUE,
          Actor nvarchar(200) NOT NULL, Reason nvarchar(1000) NOT NULL,
          ChangedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
      END;
      -- The event store was historically created by asynchronous startup code.
      -- Own its prerequisite here so a recorded migration cannot leave a later
      -- runtime-created event table without its retirement guard.
      IF OBJECT_ID('dbo.PemsTaskEvents','U') IS NULL BEGIN
        IF OBJECT_ID('dbo.GetEnvDate','FN') IS NULL
          THROW 52003, 'dbo.GetEnvDate is required before creating the task event store.', 1;
        CREATE TABLE dbo.PemsTaskEvents(
          Id varchar(24) PRIMARY KEY,
          TaskInstanceId varchar(24) NOT NULL,
          EventType varchar(50) NOT NULL,
          FromStatus varchar(50),ToStatus varchar(50),ActorId varchar(24),
          ActorName nvarchar(255),Payload nvarchar(max),
          Version int NOT NULL DEFAULT 1,
          CreatedAt datetime2 DEFAULT dbo.GetEnvDate());
        CREATE INDEX IX_PemsTaskEvents_TaskId ON dbo.PemsTaskEvents(TaskInstanceId,Version);
        CREATE INDEX IX_PemsTaskEvents_Type ON dbo.PemsTaskEvents(EventType);
        CREATE INDEX IX_PemsTaskEvents_CreatedAt ON dbo.PemsTaskEvents(CreatedAt DESC);
        CREATE UNIQUE INDEX UX_PemsTaskEvents_TaskVersion ON dbo.PemsTaskEvents(TaskInstanceId,Version);
      END;
    `);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_TasksRuntimeControl_Transition
      ON dbo.TasksRuntimeControl AFTER INSERT,UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.ControlId=d.ControlId WHERE i.ControlId IS NULL)
          OR EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.ControlId=i.ControlId WHERE d.ControlId IS NULL)
          THROW 52003,'The task runtime control singleton cannot be removed or recreated.',1;
        IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.ControlId=i.ControlId
          WHERE d.Epoch=2147483647 OR i.Epoch<>d.Epoch+1 OR i.Mode=d.Mode
            OR LEN(LTRIM(RTRIM(i.UpdatedBy)))=0 OR LEN(LTRIM(RTRIM(i.Reason)))<5)
          THROW 52004,'A task control transition requires a new mode, epoch, operator and reason.',1;
        INSERT dbo.TasksRuntimeControlAudit(PreviousMode,Mode,PreviousEpoch,Epoch,Actor,Reason)
          SELECT d.Mode,i.Mode,d.Epoch,i.Epoch,i.UpdatedBy,i.Reason FROM inserted i JOIN deleted d ON d.ControlId=i.ControlId;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_TasksRuntimeControlAudit_Immutable
      ON dbo.TasksRuntimeControlAudit AFTER UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted) THROW 52004,'Task control transition history is immutable.',1;
      END;`);

    const schema = await q(`SELECT t.name AS TableName,c.name AS ColumnName
      FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id
      JOIN sys.columns c ON c.object_id=t.object_id WHERE s.name='dbo';`);
    const tables = new Map();
    for (const row of schema.recordset) {
      if (!tables.has(row.TableName)) tables.set(row.TableName, new Set());
      tables.get(row.TableName).add(row.ColumnName);
    }
    for (const required of ['PemsTaskInstances', 'PemsTaskTemplates']) {
      if (!tables.get(required)?.has('Id')) throw new Error(`${required}.Id is required.`);
    }
    if (!tables.get('PemsTaskInstances').has('Status')) throw new Error('PemsTaskInstances.Status is required.');

    await q(guard('PemsTaskInstances', `
      IF @mode='DRAINING' AND EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
        WHERE d.Id IS NULL OR (d.Status='DRAFT' AND i.Status IN('ASSIGNED','ACCEPTED','IN_PROGRESS')))
        THROW 52001,'New task admission and draft release are paused.',1;`));

    const scheduleColumns = ['NextScheduledDate', 'LastGeneratedAt']
      .filter(column => tables.get('PemsTaskTemplates').has(column));
    // Clearing a next date retires/cancels a schedule and remains safe while
    // draining. Advancing a date or recording generation does not.
    const scheduleChanges = scheduleColumns.map(column => `
      (i.${quote(column)} IS NOT NULL AND (i.${quote(column)}<>d.${quote(column)}
        OR d.${quote(column)} IS NULL))`).join(' OR ');
    await q(guard('PemsTaskTemplates', scheduleChanges ? `
      IF @mode='DRAINING' AND EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id
        WHERE ${scheduleChanges}) THROW 52001,'Task schedule advancement is paused.',1;` : ''));

    for (const table of WRITE_TABLES) if (tables.has(table)) await q(guard(table));
    if (tables.has('PemsRecurrenceLog')) await q(guard('PemsRecurrenceLog', `
      IF @mode='DRAINING' AND EXISTS(SELECT 1 FROM inserted)
        THROW 52001,'Task recurrence admission is paused.',1;`));

    if (tables.has('Tasks')) {
      if (!tables.get('Tasks').has('Id')) throw new Error('Tasks.Id is required.');
      await q(guard('Tasks', `
        IF @mode='DRAINING' AND EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id WHERE d.Id IS NULL)
          THROW 52001,'New task admission is paused.',1;`));
    }

    if (tables.has('Actions')) {
      const columns = tables.get('Actions');
      if (!columns.has('Id')) throw new Error('Actions.Id is required.');
      const links = ['GoalId', 'ObjectiveId', 'KeyResultId'].filter(column => columns.has(column));
      const standalone = alias => links.length
        ? links.map(column => `${alias}.${quote(column)} IS NULL`).join(' AND ') : '1=1';
      const objective = alias => links.length
        ? links.map(column => `${alias}.${quote(column)} IS NOT NULL`).join(' OR ') : '1=0';
      const recurring = columns.has('Recurring') ? `
        IF @mode='DRAINING' AND EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id
          WHERE (${standalone('i')} OR ${standalone('d')}) AND ISNULL(i.Recurring,'')<>ISNULL(d.Recurring,''))
          THROW 52001,'Task recurrence advancement is paused.',1;` : '';
      await q(guard('Actions', `
        IF @mode='DRAINING' AND EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          WHERE ${standalone('i')} AND (d.Id IS NULL OR ${objective('d')}))
          THROW 52001,'New task action admission is paused.',1;
        ${recurring}`, `
        IF NOT EXISTS(SELECT 1 FROM inserted i WHERE ${standalone('i')})
          AND NOT EXISTS(SELECT 1 FROM deleted d WHERE ${standalone('d')}) RETURN;`));
    }

    if (tables.has('PemsNotifications')) {
      const columns = tables.get('PemsNotifications');
      const readOnlyUpdate = columns.has('IsRead') ? `
        IF EXISTS(SELECT 1 FROM inserted) AND EXISTS(SELECT 1 FROM deleted)
          AND UPDATE(IsRead) ${[...columns].filter(column => column !== 'IsRead').map(column => `AND NOT UPDATE(${quote(column)})`).join(' ')} RETURN;` : '';
      await q(guard('PemsNotifications', '', readOnlyUpdate));
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
}

module.exports = { up, WRITE_TABLES };
