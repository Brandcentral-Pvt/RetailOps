'use strict';
// Planning progress is separate from immutable schedule approvals and slots.
// Existing finite schedules are unaffected and are never silently extended.
const MIGRATION='158_tasks_r18_ongoing_rules.js';
async function up(pool){
 await pool.request().query(`
 IF OBJECT_ID('dbo.PemsR18SchedulePlans','U') IS NULL THROW 52003,'Canonical schedule plans are required.',1;
 IF OBJECT_ID('dbo.PemsR18SchedulePlanning','U') IS NULL CREATE TABLE dbo.PemsR18SchedulePlanning(
   PlanId varchar(50) NOT NULL PRIMARY KEY REFERENCES dbo.PemsR18SchedulePlans(Id),
   PlannedThrough date NOT NULL,LastAttemptUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
   FailureCode varchar(100) NULL
 );
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR18SchedulePlanning') AND name='IX_R18PlanningDue')
 CREATE INDEX IX_R18PlanningDue ON dbo.PemsR18SchedulePlanning(LastAttemptUtc,PlannedThrough,PlanId);
 `);
}
module.exports={up,MIGRATION};
