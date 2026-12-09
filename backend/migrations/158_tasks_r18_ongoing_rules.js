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
 await pool.request().query(`CREATE OR ALTER TRIGGER dbo.TR_R18SchedulePlanning ON dbo.PemsR18SchedulePlanning AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 DECLARE @mode varchar(12),@epoch int;
 SELECT @mode=Mode,@epoch=Epoch FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1;
 IF @mode IS NULL OR @mode<>'OPEN' THROW 52001,'Continuous workflow planning unavailable.',1;
 IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.PlanId=d.PlanId WHERE i.PlanId IS NULL)
   THROW 53901,'Continuous workflow planning history cannot be removed.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsR18SchedulePlans p ON p.Id=i.PlanId
   WHERE p.State<>'ACTIVE' OR p.RuntimeEpoch<>@epoch OR JSON_QUERY(p.ConfigJson,'$.taskRule') IS NULL
     OR JSON_VALUE(p.ConfigJson,'$.endDate') IS NOT NULL OR TRY_CONVERT(date,JSON_VALUE(p.ConfigJson,'$.startDate'),23) IS NULL
     OR i.PlannedThrough<TRY_CONVERT(date,JSON_VALUE(p.ConfigJson,'$.startDate'),23))
   THROW 53901,'Planning requires an active ongoing approved schedule.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON i.PlanId=d.PlanId
   WHERE i.LastAttemptUtc<=d.LastAttemptUtc OR i.PlannedThrough<d.PlannedThrough
     OR (i.FailureCode IS NOT NULL AND i.PlannedThrough<>d.PlannedThrough))
   THROW 53901,'Planning progress must be monotonic and failures cannot advance it.',1;
 END;`);
}
module.exports={up,MIGRATION};
