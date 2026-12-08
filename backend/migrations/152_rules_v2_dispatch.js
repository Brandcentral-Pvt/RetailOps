'use strict';

async function up(pool) {
  await pool.request().query(`
    IF OBJECT_ID('dbo.RulesV2SyncEvents','U') IS NULL
      CREATE TABLE dbo.RulesV2SyncEvents (
        Seq bigint IDENTITY PRIMARY KEY, SourceKey varchar(50) NOT NULL, SellerId varchar(50) NOT NULL,
        EventId varchar(100) COLLATE Latin1_General_100_BIN2 NOT NULL, ReceivedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        UNIQUE(SourceKey,SellerId,EventId)
      );
    IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.RulesV2SyncEvents') AND name='IX_RulesV2SyncEvents_Latest')
      CREATE INDEX IX_RulesV2SyncEvents_Latest ON dbo.RulesV2SyncEvents(SourceKey,SellerId,Seq DESC) INCLUDE(EventId,ReceivedAtUtc);

    IF OBJECT_ID('dbo.RulesV2Bindings','U') IS NULL
      CREATE TABLE dbo.RulesV2Bindings (
        Id uniqueidentifier NOT NULL PRIMARY KEY, RuleId varchar(50) NOT NULL UNIQUE,
        Generation int NOT NULL CHECK(Generation>=1), Enabled bit NOT NULL,
        ActorId varchar(50) NOT NULL, RuleVersion int NOT NULL, ActivationRevision int NOT NULL CHECK(ActivationRevision>=1),
        Kind varchar(12) NOT NULL CHECK(Kind IN('SCHEDULE','POST_SYNC')), SourceKey varchar(50) NOT NULL,
        SellerId varchar(50) NULL, ConfigJson nvarchar(max) NOT NULL CHECK(ISJSON(ConfigJson)=1),
        SyncCursor bigint NOT NULL DEFAULT 0, UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        FOREIGN KEY (RuleId,RuleVersion) REFERENCES dbo.RulesV2Versions(RuleId,Version),
        CHECK(Kind='SCHEDULE' OR SellerId IS NOT NULL)
      );
    IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.RulesV2Bindings') AND name='IX_RulesV2Bindings_Sync')
      CREATE INDEX IX_RulesV2Bindings_Sync ON dbo.RulesV2Bindings(Kind,Enabled,SourceKey,SellerId) INCLUDE(SyncCursor,Generation);

    IF OBJECT_ID('dbo.RulesV2Occurrences','U') IS NULL
      CREATE TABLE dbo.RulesV2Occurrences (
        Id uniqueidentifier NOT NULL PRIMARY KEY, BindingId uniqueidentifier NOT NULL REFERENCES dbo.RulesV2Bindings(Id),
        Generation int NOT NULL CHECK(Generation>=1), OccurrenceKey varchar(50) COLLATE Latin1_General_100_BIN2 NOT NULL,
        RequestId varchar(50) COLLATE Latin1_General_100_BIN2 NOT NULL UNIQUE, LocalDate date NULL,
        EventId varchar(100) COLLATE Latin1_General_100_BIN2 NULL, AtUtc datetime2(3) NOT NULL,
        DeadlineUtc datetime2(3) NULL, AvailableAtUtc datetime2(3) NOT NULL, Status varchar(10) NOT NULL,
        Attempts int NOT NULL DEFAULT 0 CHECK(Attempts BETWEEN 0 AND 6), FailureCode varchar(100) NULL,
        RunId varchar(50) NULL REFERENCES dbo.RulesV2Runs(Id), LeaseToken uniqueidentifier NULL, LeaseUntilUtc datetime2(3) NULL,
        UNIQUE(BindingId,Generation,OccurrenceKey),
        CHECK(Status IN('PENDING','RUNNING','SUCCEEDED','FAILED','SKIPPED','MISSED')),
        CHECK((Status='RUNNING' AND LeaseToken IS NOT NULL AND LeaseUntilUtc IS NOT NULL)
          OR (Status<>'RUNNING' AND LeaseToken IS NULL AND LeaseUntilUtc IS NULL)),
        CHECK(Status<>'SUCCEEDED' OR RunId IS NOT NULL),
        CHECK((LocalDate IS NULL AND EventId IS NOT NULL) OR (LocalDate IS NOT NULL AND EventId IS NULL))
      );
    IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.RulesV2Occurrences') AND name='IX_RulesV2Occurrences_Due')
      CREATE INDEX IX_RulesV2Occurrences_Due ON dbo.RulesV2Occurrences(Status,AvailableAtUtc,Id) INCLUDE(LeaseUntilUtc,BindingId,Generation);
    IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.RulesV2Occurrences') AND name='IX_RulesV2Occurrences_Binding')
      CREATE INDEX IX_RulesV2Occurrences_Binding ON dbo.RulesV2Occurrences(BindingId,Generation,Status,AtUtc) INCLUDE(RunId);
  `);
}
module.exports = { up };
