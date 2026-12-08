'use strict';

// Match the existing 50,000-row application boundary without weakening
// count consistency, ordinal uniqueness or immutable run/evidence guards.
async function up(pool) {
  await pool.request().query(`
    SET XACT_ABORT ON;
    BEGIN TRANSACTION;
    IF OBJECT_ID('dbo.RulesV2Runs','U') IS NULL OR OBJECT_ID('dbo.RulesV2RunItems','U') IS NULL
      THROW 54157,'Install Rulesets execution before extending run capacity.',1;

    DECLARE @oldRuns sysname, @oldItems sysname;
    SELECT @oldRuns=name FROM sys.check_constraints
      WHERE parent_object_id=OBJECT_ID('dbo.RulesV2Runs') AND definition LIKE '%10000%'
        AND definition LIKE '%Evaluated%' AND definition LIKE '%Matched%' AND definition LIKE '%UnknownCount%';
    SELECT @oldItems=name FROM sys.check_constraints
      WHERE parent_object_id=OBJECT_ID('dbo.RulesV2RunItems') AND definition LIKE '%10000%' AND definition LIKE '%Ordinal%';
    IF @oldRuns IS NULL AND NOT EXISTS(SELECT 1 FROM sys.check_constraints
      WHERE parent_object_id=OBJECT_ID('dbo.RulesV2Runs') AND name='CK_RulesV2Runs_Capacity')
      THROW 54157,'Original Rulesets run capacity constraint not found.',1;
    IF @oldItems IS NULL AND NOT EXISTS(SELECT 1 FROM sys.check_constraints
      WHERE parent_object_id=OBJECT_ID('dbo.RulesV2RunItems') AND name='CK_RulesV2RunItems_OrdinalCapacity')
      THROW 54157,'Original Rulesets item capacity constraint not found.',1;

    IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID('dbo.RulesV2Runs') AND name='CK_RulesV2Runs_Capacity')
      ALTER TABLE dbo.RulesV2Runs WITH CHECK ADD CONSTRAINT CK_RulesV2Runs_Capacity
        CHECK (Matched>=0 AND Unmatched>=0 AND UnknownCount>=0
          AND Evaluated=Matched+Unmatched+UnknownCount AND Evaluated BETWEEN 0 AND 50000);
    IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID('dbo.RulesV2RunItems') AND name='CK_RulesV2RunItems_OrdinalCapacity')
      ALTER TABLE dbo.RulesV2RunItems WITH CHECK ADD CONSTRAINT CK_RulesV2RunItems_OrdinalCapacity
        CHECK (Ordinal BETWEEN 1 AND 50000);
    ALTER TABLE dbo.RulesV2Runs WITH CHECK CHECK CONSTRAINT CK_RulesV2Runs_Capacity;
    ALTER TABLE dbo.RulesV2RunItems WITH CHECK CHECK CONSTRAINT CK_RulesV2RunItems_OrdinalCapacity;
    IF @oldRuns IS NOT NULL BEGIN
      DECLARE @dropRuns nvarchar(max)=N'ALTER TABLE dbo.RulesV2Runs DROP CONSTRAINT '+QUOTENAME(@oldRuns);
      EXEC sys.sp_executesql @dropRuns;
    END;
    IF @oldItems IS NOT NULL BEGIN
      DECLARE @dropItems nvarchar(max)=N'ALTER TABLE dbo.RulesV2RunItems DROP CONSTRAINT '+QUOTENAME(@oldItems);
      EXEC sys.sp_executesql @dropItems;
    END;
    COMMIT TRANSACTION;
  `);
}
module.exports={up};
