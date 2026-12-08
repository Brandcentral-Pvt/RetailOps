'use strict';

// Widen the existing trusted action/incident constraint. Preserve immutable
// run/action receipts and the migration 151 trigger matching action to version.
async function up(pool) {
  await pool.request().query(`
    SET XACT_ABORT ON;
    BEGIN TRANSACTION;
    IF NOT EXISTS (SELECT 1 FROM sys.check_constraints
      WHERE parent_object_id=OBJECT_ID('dbo.RulesV2RunActions') AND name='CK_RulesV2RunActions_KindIncident')
      THROW 54156,'Install Rulesets task receipts before alert actions.',1;
    IF NOT EXISTS (SELECT 1 FROM sys.check_constraints
      WHERE parent_object_id=OBJECT_ID('dbo.RulesV2RunActions')
        AND name='CK_RulesV2RunActions_KindIncident' AND definition LIKE '%SEND_ALERT%'
        AND is_disabled=0 AND is_not_trusted=0)
    BEGIN
      ALTER TABLE dbo.RulesV2RunActions DROP CONSTRAINT CK_RulesV2RunActions_KindIncident;
      ALTER TABLE dbo.RulesV2RunActions WITH CHECK ADD CONSTRAINT CK_RulesV2RunActions_KindIncident
        CHECK ((ActionKind IN ('REPORT','SEND_ALERT') AND IncidentId IS NULL)
          OR (ActionKind='CREATE_TASK' AND IncidentId IS NOT NULL));
    END;
    COMMIT TRANSACTION;
  `);
}
module.exports = { up };
