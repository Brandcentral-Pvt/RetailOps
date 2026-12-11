'use strict';

const guards = {
  RulesV2Runs: 'TR_RulesV2Runs_Guard',
  RulesV2RunItems: 'TR_RulesV2RunItems_Guard',
  RulesV2RunActions: 'TR_RulesV2RunActions_Guard',
};

async function up(pool) {
  await pool.request().query(`
    IF OBJECT_ID('dbo.RulesV2Runs','U') IS NULL
      CREATE TABLE dbo.RulesV2Runs (
        Id varchar(50) NOT NULL PRIMARY KEY,
        RuleId varchar(50) NOT NULL,
        RuleRevision int NOT NULL CHECK (RuleRevision >= 1),
        RuleVersion int NOT NULL,
        ConfigHash char(64) NOT NULL,
        ActorId varchar(50) NOT NULL,
        RequestId varchar(50) COLLATE Latin1_General_100_BIN2 NOT NULL,
        Status varchar(12) COLLATE Latin1_General_100_BIN2 NOT NULL CHECK (Status IN ('RUNNING','SUCCEEDED','FAILED')),
        Attempts int NOT NULL CHECK (Attempts BETWEEN 1 AND 3),
        LeaseToken varchar(50) COLLATE Latin1_General_100_BIN2 NULL,
        LeaseUntilUtc datetime2(3) NULL,
        CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CompletedAtUtc datetime2(3) NULL,
        FailureCode varchar(64) NULL,
        Retryable bit NOT NULL DEFAULT 0,
        MetadataJson nvarchar(max) NULL CHECK (MetadataJson IS NULL OR ISJSON(MetadataJson)=1),
        Evaluated int NOT NULL DEFAULT 0,
        Matched int NOT NULL DEFAULT 0,
        Unmatched int NOT NULL DEFAULT 0,
        UnknownCount int NOT NULL DEFAULT 0,
        UNIQUE(ActorId,RequestId),
        FOREIGN KEY(RuleId,RuleVersion) REFERENCES dbo.RulesV2Versions(RuleId,Version),
        CHECK (Matched >= 0 AND Unmatched >= 0 AND UnknownCount >= 0 AND
               Evaluated = Matched + Unmatched + UnknownCount AND Evaluated BETWEEN 0 AND 10000),
        CHECK ((Status='RUNNING' AND LeaseToken IS NOT NULL AND LeaseUntilUtc IS NOT NULL AND
                CompletedAtUtc IS NULL AND FailureCode IS NULL AND Retryable=0 AND MetadataJson IS NULL AND Evaluated=0)
            OR (Status='SUCCEEDED' AND LeaseToken IS NULL AND LeaseUntilUtc IS NULL AND
                CompletedAtUtc IS NOT NULL AND FailureCode IS NULL AND Retryable=0 AND MetadataJson IS NOT NULL)
            OR (Status='FAILED' AND LeaseToken IS NULL AND LeaseUntilUtc IS NULL AND
                CompletedAtUtc IS NOT NULL AND FailureCode IS NOT NULL AND (Retryable=0 OR Attempts<3)
                AND MetadataJson IS NULL AND Evaluated=0))
      );
    IF OBJECT_ID('dbo.RulesV2RunItems','U') IS NULL
      CREATE TABLE dbo.RulesV2RunItems (
        RunId varchar(50) NOT NULL REFERENCES dbo.RulesV2Runs(Id),
        Ordinal int NOT NULL CHECK (Ordinal BETWEEN 1 AND 10000),
        CatalogId varchar(50) NOT NULL,
        SellerId varchar(50) NOT NULL,
        Asin nvarchar(100) NULL,
        Sku nvarchar(255) NULL,
        Verdict varchar(10) COLLATE Latin1_General_100_BIN2 NOT NULL CHECK (Verdict IN ('MATCHED','UNMATCHED','UNKNOWN')),
        EvidenceJson nvarchar(max) NOT NULL CHECK (ISJSON(EvidenceJson)=1),
        PRIMARY KEY (RunId,Ordinal), UNIQUE(RunId,CatalogId)
      );
    IF OBJECT_ID('dbo.RulesV2RunActions','U') IS NULL
      CREATE TABLE dbo.RulesV2RunActions (
        RunId varchar(50) NOT NULL,
        CatalogId varchar(50) NOT NULL,
        ActionKind varchar(12) COLLATE Latin1_General_100_BIN2 NOT NULL CHECK (ActionKind='REPORT'),
        CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        PRIMARY KEY(RunId,CatalogId,ActionKind),
        FOREIGN KEY(RunId,CatalogId) REFERENCES dbo.RulesV2RunItems(RunId,CatalogId)
      );
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.RulesV2Runs') AND name='IX_RulesV2Runs_RuleCreated')
      CREATE INDEX IX_RulesV2Runs_RuleCreated ON dbo.RulesV2Runs(RuleId,CreatedAtUtc DESC,Id) INCLUDE(RuleVersion);
  `);

  await pool.request().query(`CREATE OR ALTER TRIGGER dbo.${guards.RulesV2Runs}
    ON dbo.RulesV2Runs AFTER INSERT,UPDATE,DELETE AS
    BEGIN
      SET NOCOUNT ON;
      IF EXISTS (SELECT 1 FROM deleted) BEGIN
        IF UPDATE(Id) OR UPDATE(RuleId) OR UPDATE(RuleRevision) OR UPDATE(RuleVersion) OR
           UPDATE(ConfigHash) OR UPDATE(ActorId) OR UPDATE(RequestId) OR UPDATE(CreatedAtUtc)
          THROW 54010, 'Run identity is immutable.', 1;
        IF EXISTS (SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id
          WHERE i.Id IS NULL OR
            (i.Status='RUNNING' AND (i.Attempts<>d.Attempts+1 OR i.LeaseToken=d.LeaseToken OR
              (d.Status='RUNNING' AND d.LeaseUntilUtc>SYSUTCDATETIME()) OR
              (d.Status<>'RUNNING' AND (d.Status<>'FAILED' OR d.Retryable=0)))) OR
            (i.Status<>'RUNNING' AND (d.Status<>'RUNNING' OR i.Attempts<>d.Attempts)))
          THROW 54011, 'Invalid run transition.', 1;
      END;
      IF EXISTS (SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
        LEFT JOIN dbo.RulesV2Versions v ON v.RuleId=i.RuleId AND v.Version=i.RuleVersion
        LEFT JOIN dbo.RulesV2Rules r ON r.Id=i.RuleId
        WHERE d.Id IS NULL AND (i.Status<>'RUNNING' OR i.Attempts<>1 OR v.ConfigHash<>i.ConfigHash
          OR r.State<>'ACTIVE' OR r.PublishedVersion<>i.RuleVersion OR r.Revision<>i.RuleRevision))
        THROW 54012, 'Run must pin the current active published version.', 1;
      IF EXISTS (SELECT 1 FROM inserted i CROSS APPLY (
          SELECT COUNT(*) total,COUNT(CASE WHEN t.Verdict='MATCHED' THEN 1 END) matches,
            COUNT(CASE WHEN t.Verdict='UNKNOWN' THEN 1 END) unknowns
          FROM dbo.RulesV2RunItems t WHERE t.RunId=i.Id
        ) totals WHERE i.Status='SUCCEEDED' AND (i.Evaluated<>totals.total OR i.Matched<>totals.matches
          OR i.UnknownCount<>totals.unknowns OR i.Matched<>(SELECT COUNT(*) FROM dbo.RulesV2RunActions a WHERE a.RunId=i.Id)))
        THROW 54013, 'Run totals must agree with its results and report receipts.', 1;
      IF EXISTS (SELECT 1 FROM inserted i JOIN dbo.RulesV2RunItems t ON t.RunId=i.Id WHERE i.Status<>'SUCCEEDED')
        THROW 54014, 'Incomplete runs cannot retain partial results.', 1;
    END;`);

  await pool.request().query(`CREATE OR ALTER TRIGGER dbo.${guards.RulesV2RunItems}
    ON dbo.RulesV2RunItems AFTER INSERT,UPDATE,DELETE AS
    BEGIN
      SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM deleted) THROW 54015, 'Run items are immutable.', 1;
      IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.RulesV2Runs r ON r.Id=i.RunId WHERE r.Status<>'RUNNING')
        THROW 54016, 'Run is closed to new items.', 1;
    END;`);
  await pool.request().query(`CREATE OR ALTER TRIGGER dbo.${guards.RulesV2RunActions}
    ON dbo.RulesV2RunActions AFTER INSERT,UPDATE,DELETE AS
    BEGIN
      SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM deleted) THROW 54017, 'Run action receipts are immutable.', 1;
      IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.RulesV2Runs r ON r.Id=i.RunId
        JOIN dbo.RulesV2RunItems t ON t.RunId=i.RunId AND t.CatalogId=i.CatalogId
        WHERE r.Status<>'RUNNING' OR t.Verdict<>'MATCHED')
        THROW 54018, 'Report receipts require an open run and matched item.', 1;
    END;`);
}

module.exports = { up, guards };
