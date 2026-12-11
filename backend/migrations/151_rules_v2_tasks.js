'use strict';

const incidentGuard = 'TR_RulesV2TaskIncidents_Guard';
const receiptGuard = 'TR_RulesV2RunActions_TaskLink';

async function up(pool) {
  await pool.request().query(`
    IF OBJECT_ID('dbo.RulesV2TaskIncidents','U') IS NULL
      CREATE TABLE dbo.RulesV2TaskIncidents (
        Id uniqueidentifier NOT NULL DEFAULT NEWID() PRIMARY KEY,
        RuleId varchar(50) NOT NULL REFERENCES dbo.RulesV2Rules(Id),
        SellerId varchar(50) NOT NULL,
        CatalogId varchar(50) NOT NULL,
        TaskId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
        OpenedByRunId varchar(50) NOT NULL REFERENCES dbo.RulesV2Runs(Id),
        ClosedByRunId varchar(50) NULL REFERENCES dbo.RulesV2Runs(Id),
        CONSTRAINT UQ_RulesV2TaskIncidents_Opening UNIQUE (OpenedByRunId,CatalogId),
        CONSTRAINT CK_RulesV2TaskIncidents_SeparateRuns CHECK (ClosedByRunId<>OpenedByRunId)
      );
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.RulesV2TaskIncidents')
        AND name='UX_RulesV2TaskIncidents_Open')
      CREATE UNIQUE INDEX UX_RulesV2TaskIncidents_Open ON dbo.RulesV2TaskIncidents (RuleId,SellerId,CatalogId)
        INCLUDE (TaskId,ClosedByRunId) WHERE ClosedByRunId IS NULL;
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.RulesV2TaskIncidents')
        AND name='IX_RulesV2TaskIncidents_Task')
      CREATE INDEX IX_RulesV2TaskIncidents_Task ON dbo.RulesV2TaskIncidents(TaskId)
        INCLUDE(RuleId,SellerId,CatalogId,OpenedByRunId,ClosedByRunId);
    IF COL_LENGTH('dbo.RulesV2RunActions','IncidentId') IS NULL
      ALTER TABLE dbo.RulesV2RunActions ADD IncidentId uniqueidentifier NULL;
  `);
  // Migration 150 used a system-named, column-level REPORT constraint. Install
  // the new validated constraint before removing it; REPORT keeps working.
  await pool.request().query(`
    IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys
      WHERE parent_object_id=OBJECT_ID('dbo.RulesV2RunActions') AND name='FK_RulesV2RunActions_Incident')
      ALTER TABLE dbo.RulesV2RunActions WITH CHECK ADD CONSTRAINT FK_RulesV2RunActions_Incident
        FOREIGN KEY(IncidentId) REFERENCES dbo.RulesV2TaskIncidents(Id);
    IF NOT EXISTS (SELECT 1 FROM sys.check_constraints
      WHERE parent_object_id=OBJECT_ID('dbo.RulesV2RunActions') AND name='CK_RulesV2RunActions_KindIncident')
      ALTER TABLE dbo.RulesV2RunActions WITH CHECK ADD CONSTRAINT CK_RulesV2RunActions_KindIncident
        CHECK ((ActionKind='REPORT' AND IncidentId IS NULL) OR (ActionKind='CREATE_TASK' AND IncidentId IS NOT NULL));
    DECLARE @previous sysname=(SELECT name FROM sys.check_constraints
      WHERE parent_object_id=OBJECT_ID('dbo.RulesV2RunActions')
        AND parent_column_id=COLUMNPROPERTY(OBJECT_ID('dbo.RulesV2RunActions'),'ActionKind','ColumnId')
        AND is_system_named=1 AND definition LIKE '%REPORT%' AND definition NOT LIKE '%CREATE_TASK%');
    IF @previous IS NOT NULL BEGIN
      DECLARE @drop nvarchar(max)=N'ALTER TABLE dbo.RulesV2RunActions DROP CONSTRAINT '+QUOTENAME(@previous);
      EXEC sys.sp_executesql @drop;
    END;
  `);
  await pool.request().query(`CREATE OR ALTER TRIGGER dbo.${incidentGuard}
    ON dbo.RulesV2TaskIncidents AFTER INSERT,UPDATE,DELETE AS
    BEGIN
      SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM deleted) BEGIN
        IF UPDATE(Id) OR UPDATE(RuleId) OR UPDATE(SellerId) OR UPDATE(CatalogId) OR UPDATE(TaskId) OR UPDATE(OpenedByRunId)
          THROW 54030, 'Incident ownership and opening evidence are immutable.', 1;
        IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id
              WHERE i.Id IS NULL OR d.ClosedByRunId IS NOT NULL OR i.ClosedByRunId IS NULL)
          THROW 54031, 'A task incident can only be closed once.', 1;
      END;
      IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
        WHERE d.Id IS NULL AND (i.ClosedByRunId IS NOT NULL OR NOT EXISTS(
          SELECT 1 FROM dbo.RulesV2Runs r JOIN dbo.RulesV2Versions v ON v.RuleId=r.RuleId AND v.Version=r.RuleVersion
          JOIN dbo.RulesV2RunItems ri ON ri.RunId=r.Id AND ri.CatalogId=i.CatalogId AND ri.SellerId=i.SellerId
          JOIN dbo.PemsTaskInstances t ON t.Id=i.TaskId
          JOIN dbo.PemsTaskCatalogItems ci ON ci.TaskInstanceId=t.Id AND ci.SellerId=ri.SellerId
            AND ci.CatalogId=ri.CatalogId AND ci.AsinCode COLLATE Latin1_General_100_BIN2=ri.Asin AND ci.Marketplace='amazon.in'
          WHERE r.RuleId=i.RuleId AND r.Id=i.OpenedByRunId AND r.Status='RUNNING' AND ri.Verdict='MATCHED'
            AND JSON_VALUE(v.ConfigJson,'$.action')='CREATE_TASK'
            AND JSON_VALUE(t.ViewDefinitionSnapshot,'$.ruleScope')='true'
            AND t.ReplacementVersionId=JSON_VALUE(v.ConfigJson,'$.task.templateVersionId'))))
        THROW 54032, 'Incident must match its approved version, task, seller and catalog evidence.',1;
      IF EXISTS(SELECT 1 FROM inserted i WHERE i.ClosedByRunId IS NOT NULL AND NOT EXISTS(
        SELECT 1 FROM dbo.RulesV2Runs r JOIN dbo.RulesV2Versions v ON v.RuleId=r.RuleId AND v.Version=r.RuleVersion
        JOIN dbo.RulesV2RunItems ri ON ri.RunId=r.Id AND ri.CatalogId=i.CatalogId AND ri.SellerId=i.SellerId
        JOIN dbo.RulesV2RunItems opened ON opened.RunId=i.OpenedByRunId AND opened.CatalogId=ri.CatalogId
          AND opened.Asin COLLATE Latin1_General_100_BIN2=ri.Asin
        WHERE r.Id=i.ClosedByRunId AND r.RuleId=i.RuleId AND r.Status='RUNNING' AND ri.Verdict='UNMATCHED'
          AND JSON_VALUE(v.ConfigJson,'$.action')='CREATE_TASK'))
        THROW 54033, 'Closing a task incident requires a definitive unmatched item.',1;
    END;`);
  await pool.request().query(`CREATE OR ALTER TRIGGER dbo.${receiptGuard}
    ON dbo.RulesV2RunActions AFTER INSERT AS
    BEGIN
      SET NOCOUNT ON;
      IF EXISTS (SELECT 1 FROM inserted a
        JOIN dbo.RulesV2Runs r ON r.Id=a.RunId
        JOIN dbo.RulesV2Versions v ON v.RuleId=r.RuleId AND v.Version=r.RuleVersion
        JOIN dbo.RulesV2RunItems ri ON ri.RunId=a.RunId AND ri.CatalogId=a.CatalogId
        LEFT JOIN dbo.RulesV2TaskIncidents i ON i.Id=a.IncidentId
        LEFT JOIN dbo.RulesV2RunItems opened ON opened.RunId=i.OpenedByRunId AND opened.CatalogId=i.CatalogId
        -- ConfigJson inherits the database collation. Compare its action using the
        -- BIN2 semantics of RulesV2RunActions.ActionKind from migration 150.
        WHERE ISNULL(JSON_VALUE(v.ConfigJson,'$.action'),'') COLLATE Latin1_General_100_BIN2<>a.ActionKind OR
          (a.ActionKind='CREATE_TASK' AND (i.Id IS NULL OR i.ClosedByRunId IS NOT NULL OR i.RuleId<>r.RuleId
            OR i.SellerId<>ri.SellerId OR i.CatalogId<>ri.CatalogId OR ri.Asin IS NULL OR opened.Asin IS NULL
            OR opened.Asin COLLATE Latin1_General_100_BIN2<>ri.Asin)))
        THROW 54034, 'A rule receipt must match its configured action and exact open incident.',1;
    END;`);
}

module.exports = { up, incidentGuard, receiptGuard };
