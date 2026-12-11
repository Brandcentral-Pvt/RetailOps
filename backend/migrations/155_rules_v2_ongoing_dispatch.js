'use strict';

// A rule approval never expires. This bounded planning cursor allows the
// dispatcher to extend upcoming occurrences without unbounded writes per poll.
// Existing finite schedules retain their approved end dates until reapproved.
async function up(pool) {
  await pool.request().query(`
    IF OBJECT_ID('dbo.RulesV2Bindings','U') IS NULL
      THROW 54155,'Rules V2 dispatch must be installed before perpetual planning.',1;
    IF COL_LENGTH('dbo.RulesV2Bindings','LastPlanAttemptUtc') IS NULL
      ALTER TABLE dbo.RulesV2Bindings ADD LastPlanAttemptUtc datetime2(3) NULL;
    IF COL_LENGTH('dbo.RulesV2Bindings','PlanFailureCode') IS NULL
      ALTER TABLE dbo.RulesV2Bindings ADD PlanFailureCode varchar(80) NULL;
  `);
}
module.exports = { up };
