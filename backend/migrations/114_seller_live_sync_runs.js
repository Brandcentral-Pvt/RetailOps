'use strict';

const { getPool } = require('../database/db');

// Global runs retain their existing tracker. Seller runs share its history
// table, with independent ownership and an atomic per-item completion ledger.
async function up() {
  const pool = await getPool();
  await pool.request().query(`
    IF OBJECT_ID('dbo.LiveSyncRuns','U') IS NULL
      THROW 51140, 'LiveSyncRuns migration is required before seller live runs.', 1;
    IF COL_LENGTH('dbo.LiveSyncRuns','SellerScopeId') IS NULL
      ALTER TABLE dbo.LiveSyncRuns ADD SellerScopeId varchar(50) NULL;
    IF COL_LENGTH('dbo.LiveSyncRuns','ActorUserId') IS NULL
      ALTER TABLE dbo.LiveSyncRuns ADD ActorUserId varchar(50) NULL;
    IF COL_LENGTH('dbo.LiveSyncRuns','LeaseToken') IS NULL
      ALTER TABLE dbo.LiveSyncRuns ADD LeaseToken varchar(50) NULL;
    IF COL_LENGTH('dbo.LiveSyncRuns','LeaseExpiresAt') IS NULL
      ALTER TABLE dbo.LiveSyncRuns ADD LeaseExpiresAt datetime2 NULL;
    IF COL_LENGTH('dbo.LiveSyncRuns','HeartbeatAt') IS NULL
      ALTER TABLE dbo.LiveSyncRuns ADD HeartbeatAt datetime2 NULL;
    IF COL_LENGTH('dbo.LiveSyncRuns','FailureCode') IS NULL
      ALTER TABLE dbo.LiveSyncRuns ADD FailureCode varchar(80) NULL;
    IF COL_LENGTH('dbo.LiveSyncRuns','DeferredAsins') IS NULL
      ALTER TABLE dbo.LiveSyncRuns ADD DeferredAsins int NOT NULL
        CONSTRAINT DF_LiveSyncRuns_DeferredAsins DEFAULT 0;
  `);
  // Separate batches are required: SQL Server compiles column references
  // before executing the ALTER statements in the preceding batch.
  await pool.request().query(`
    IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.LiveSyncRuns') AND name='IX_LiveSyncRuns_SellerScope')
      CREATE INDEX IX_LiveSyncRuns_SellerScope ON dbo.LiveSyncRuns(SellerScopeId,CreatedAt DESC,Id)
        INCLUDE(Status,LeaseExpiresAt);
    IF OBJECT_ID('dbo.SellerLiveSyncItems','U') IS NULL
    BEGIN
      CREATE TABLE dbo.SellerLiveSyncItems(
        RunId varchar(50) NOT NULL,
        AsinId varchar(50) NOT NULL,
        AsinCode nvarchar(100) NOT NULL,
        Status varchar(20) NOT NULL CONSTRAINT DF_SellerLiveSyncItems_Status DEFAULT 'PENDING',
        Attempts int NOT NULL CONSTRAINT DF_SellerLiveSyncItems_Attempts DEFAULT 0,
        ErrorCode varchar(80) NULL,
        UpdatedAt datetime2 NOT NULL CONSTRAINT DF_SellerLiveSyncItems_UpdatedAt DEFAULT SYSUTCDATETIME(),
        CONSTRAINT PK_SellerLiveSyncItems PRIMARY KEY(RunId,AsinId),
        CONSTRAINT FK_SellerLiveSyncItems_Run FOREIGN KEY(RunId) REFERENCES dbo.LiveSyncRuns(Id) ON DELETE CASCADE,
        CONSTRAINT CK_SellerLiveSyncItems_Status CHECK(Status IN('PENDING','COMPLETED','FAILED','SKIPPED'))
      );
      CREATE INDEX IX_SellerLiveSyncItems_Status ON dbo.SellerLiveSyncItems(RunId,Status) INCLUDE(AsinCode);
    END;
  `);
}

module.exports = { up };
