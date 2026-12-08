'use strict';

async function up(pool) {
  await pool.request().query(`
    IF OBJECT_ID('dbo.RulesV2LegacyReviews','U') IS NULL
      CREATE TABLE dbo.RulesV2LegacyReviews (
        Id uniqueidentifier NOT NULL PRIMARY KEY,
        LegacyRuleId varchar(50) COLLATE Latin1_General_100_BIN2 NOT NULL, ReviewedBy varchar(50) COLLATE Latin1_General_100_BIN2 NOT NULL,
        SourceHash char(64) NOT NULL, ConfigHash char(64) NOT NULL, ComparisonHash char(64) NOT NULL,
        ConfigJson nvarchar(max) NOT NULL CHECK (ISJSON(ConfigJson)=1),
        ComparisonJson nvarchar(max) NOT NULL CHECK (ISJSON(ComparisonJson)=1),
        EqualResults bit NOT NULL, WasActive bit NOT NULL, WasAutomated bit NOT NULL,
        ReviewedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
      );
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.RulesV2LegacyReviews')
      AND name='UX_RulesV2LegacyReviews_Evidence')
      CREATE UNIQUE INDEX UX_RulesV2LegacyReviews_Evidence ON dbo.RulesV2LegacyReviews
        (LegacyRuleId,ReviewedBy,SourceHash,ConfigHash,ComparisonHash);
    IF OBJECT_ID('dbo.RulesV2LegacyActiveRuns','U') IS NULL
      CREATE TABLE dbo.RulesV2LegacyActiveRuns (
        RunId uniqueidentifier NOT NULL PRIMARY KEY, LegacyRuleId varchar(50) COLLATE Latin1_General_100_BIN2 NOT NULL,
        StartedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
      );
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.RulesV2LegacyActiveRuns')
      AND name='IX_RulesV2LegacyActiveRuns_Source')
      CREATE INDEX IX_RulesV2LegacyActiveRuns_Source ON dbo.RulesV2LegacyActiveRuns(LegacyRuleId);
    IF OBJECT_ID('dbo.RulesV2LegacyCutovers','U') IS NULL
      CREATE TABLE dbo.RulesV2LegacyCutovers (
        LegacyRuleId varchar(50) COLLATE Latin1_General_100_BIN2 NOT NULL PRIMARY KEY,
        TargetRuleId varchar(50) NOT NULL UNIQUE REFERENCES dbo.RulesV2Rules(Id),
        ReviewId uniqueidentifier NOT NULL UNIQUE REFERENCES dbo.RulesV2LegacyReviews(Id),
        AppliedBy varchar(50) COLLATE Latin1_General_100_BIN2 NOT NULL, AppliedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
      );
  `);

  await pool.request().query(`CREATE OR ALTER TRIGGER dbo.TR_RulesV2LegacyReviews_Immutable
    ON dbo.RulesV2LegacyReviews AFTER UPDATE,DELETE AS
    BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 54080,'Migration reviews are immutable.',1; END;`);

  // Some clean installs have no legacy Rulesets table. There is nothing to migrate there.
  const legacy = (await pool.request().query(`SELECT CASE WHEN COL_LENGTH('dbo.Rulesets','Id') IS NOT NULL
    AND COL_LENGTH('dbo.Rulesets','IsActive') IS NOT NULL AND COL_LENGTH('dbo.Rulesets','IsAutomated') IS NOT NULL
    THEN 1 ELSE 0 END AS present`)).recordset[0].present;
  if (legacy) {
    await pool.request().query(`CREATE OR ALTER TRIGGER dbo.TR_Rulesets_RetiredGuard
      ON dbo.Rulesets AFTER UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted d JOIN dbo.RulesV2LegacyCutovers c WITH(UPDLOCK,HOLDLOCK)
          ON c.LegacyRuleId=d.Id COLLATE Latin1_General_100_BIN2)
          THROW 54080,'This legacy rule has moved. Open its new rule.',1;
      END;`);
  }
  const checkInsert = legacy ? `
    IF EXISTS(SELECT 1 FROM inserted i
      LEFT JOIN dbo.Rulesets s WITH(UPDLOCK,HOLDLOCK) ON s.Id COLLATE Latin1_General_100_BIN2=i.LegacyRuleId
      JOIN dbo.RulesV2LegacyReviews v ON v.Id=i.ReviewId
      JOIN dbo.RulesV2Rules t ON t.Id=i.TargetRuleId
      LEFT JOIN dbo.RulesV2Versions d ON d.RuleId=t.Id AND d.Version=1
      WHERE s.Id IS NULL OR ISNULL(s.IsActive,1)<>0 OR ISNULL(s.IsAutomated,1)<>0
        OR v.LegacyRuleId<>i.LegacyRuleId OR v.ReviewedBy<>i.AppliedBy OR v.EqualResults<>1
        OR t.CreatedBy COLLATE Latin1_General_100_BIN2<>i.AppliedBy OR t.State<>'DRAFT' OR t.Revision<>1 OR t.DraftVersion<>1
        OR t.PublishedVersion IS NOT NULL OR d.ConfigHash IS NULL OR d.ConfigHash<>v.ConfigHash
        OR EXISTS(SELECT 1 FROM dbo.RulesV2LegacyActiveRuns a WITH(UPDLOCK,HOLDLOCK) WHERE a.LegacyRuleId=i.LegacyRuleId))
      THROW 54080,'A reviewed draft and a stopped, idle legacy rule are required.',1;`
    : "IF EXISTS(SELECT 1 FROM inserted) THROW 54080,'Legacy schema is unavailable.',1;";
  await pool.request().query(`CREATE OR ALTER TRIGGER dbo.TR_RulesV2LegacyCutovers_Guard
    ON dbo.RulesV2LegacyCutovers AFTER INSERT,UPDATE,DELETE AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM deleted) THROW 54080,'Legacy cutover records are permanent.',1;
      ${checkInsert}
    END;`);
}
module.exports = { up };
