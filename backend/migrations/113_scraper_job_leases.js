'use strict';

// Add ownership metadata to the existing durable job tables. Historical rows
// remain readable and unclaimed jobs can be recovered by the new runner.
async function up(providedPool) {
  const pool = providedPool || await require('../database/db').getPool();
  await pool.request().query(`
    IF OBJECT_ID(N'dbo.ScrapeJobHistory',N'U') IS NULL OR OBJECT_ID(N'dbo.ScrapeJobDetails',N'U') IS NULL
      THROW 51000, 'Scraper history migrations must be applied before migration 113.', 1;
    IF COL_LENGTH('dbo.ScrapeJobHistory','ScopeKey') IS NULL
      ALTER TABLE dbo.ScrapeJobHistory ADD ScopeKey nvarchar(100) NULL;
    IF COL_LENGTH('dbo.ScrapeJobHistory','LeaseToken') IS NULL
      ALTER TABLE dbo.ScrapeJobHistory ADD LeaseToken nvarchar(50) NULL;
    IF COL_LENGTH('dbo.ScrapeJobHistory','LeaseExpiresAt') IS NULL
      ALTER TABLE dbo.ScrapeJobHistory ADD LeaseExpiresAt datetime2 NULL;
    IF COL_LENGTH('dbo.ScrapeJobHistory','CancelRequested') IS NULL
      ALTER TABLE dbo.ScrapeJobHistory ADD CancelRequested bit NOT NULL CONSTRAINT DF_ScrapeJobHistory_CancelRequested DEFAULT(0);
    IF COL_LENGTH('dbo.ScrapeJobHistory','SkippedAsins') IS NULL
      ALTER TABLE dbo.ScrapeJobHistory ADD SkippedAsins int NOT NULL CONSTRAINT DF_ScrapeJobHistory_SkippedAsins DEFAULT(0);
    IF COL_LENGTH('dbo.ScrapeJobHistory','CancelledAsins') IS NULL
      ALTER TABLE dbo.ScrapeJobHistory ADD CancelledAsins int NOT NULL CONSTRAINT DF_ScrapeJobHistory_CancelledAsins DEFAULT(0);
    IF COL_LENGTH('dbo.ScrapeJobDetails','SellerId') IS NULL
      ALTER TABLE dbo.ScrapeJobDetails ADD SellerId nvarchar(50) NULL;
    IF COL_LENGTH('dbo.ScrapeJobDetails','AttemptToken') IS NULL
      ALTER TABLE dbo.ScrapeJobDetails ADD AttemptToken nvarchar(50) NULL;
    IF COL_LENGTH('dbo.ScrapeJobDetails','LegacyScraping') IS NULL
      ALTER TABLE dbo.ScrapeJobDetails ADD LegacyScraping bit NOT NULL CONSTRAINT DF_ScrapeJobDetails_LegacyScraping DEFAULT(0);
  `);
  // Separate batch: SQL Server compiles column references before ALTER TABLE.
  await pool.request().query(`
    IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.ScrapeJobHistory') AND name='IX_ScrapeJobHistory_Claim')
      CREATE INDEX IX_ScrapeJobHistory_Claim ON dbo.ScrapeJobHistory(Status,LeaseExpiresAt) INCLUDE(TargetType,TargetId,ScopeKey,CancelRequested);
    IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.ScrapeJobHistory') AND name='IX_ScrapeJobHistory_Scope')
      CREATE INDEX IX_ScrapeJobHistory_Scope ON dbo.ScrapeJobHistory(ScopeKey,Status) INCLUDE(TargetId,TargetType,CreatedAt);
    IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.ScrapeJobDetails') AND name='IX_ScrapeJobDetails_Commit')
      CREATE INDEX IX_ScrapeJobDetails_Commit ON dbo.ScrapeJobDetails(JobId,AsinId,Status) INCLUDE(SellerId,AttemptToken);
  `);
}

module.exports = { up };
