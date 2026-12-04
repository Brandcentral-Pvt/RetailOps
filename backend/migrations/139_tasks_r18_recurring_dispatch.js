'use strict';
const MIGRATION='139_tasks_r18_recurring_dispatch.js';
const GUARDS=['TR_R18SchedulePlan','TR_R18ScheduleSlot'];
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
 const q=text=>tx.request().query(text);
 await q("IF OBJECT_ID('dbo.PemsTaskOccurrenceIdentities','U') IS NULL OR OBJECT_ID('dbo.PemsTaskCalendarVersions','U') IS NULL OR OBJECT_ID('dbo.TasksRuntimeControl','U') IS NULL THROW 52003,'Canonical recurrence prerequisites missing.',1;");
 await q(`
 IF OBJECT_ID('dbo.PemsR18SchedulePlans','U') IS NULL CREATE TABLE dbo.PemsR18SchedulePlans(
  Id varchar(50) PRIMARY KEY,TemplateId varchar(50) NOT NULL,ProfileKey varchar(50) NOT NULL,VersionId varchar(50) NOT NULL,
  AssigneeId varchar(50) NOT NULL,ReviewerId varchar(50) NOT NULL,CalendarId varchar(50) NOT NULL,CalendarRevision int NOT NULL,
  ConfigJson nvarchar(max) NOT NULL CHECK(ISJSON(ConfigJson)=1 AND DATALENGTH(ConfigJson)<=65536),ConfigHash char(64) NOT NULL,
  CalendarHash char(64) NOT NULL,DefinitionHash char(64) NOT NULL,RuntimeEpoch int NOT NULL CHECK(RuntimeEpoch>=0),
  State varchar(12) NOT NULL CHECK(State IN('ACTIVE','STOPPED')),Revision int NOT NULL CHECK(Revision IN(0,1)),
  CreatedBy varchar(50) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  StoppedBy varchar(50) NULL,StoppedAtUtc datetime2(3) NULL,StopReason nvarchar(1000) NULL,
  CONSTRAINT FK_R18PlanProfile FOREIGN KEY(TemplateId,ProfileKey) REFERENCES dbo.PemsTaskTemplateProfiles(TemplateId,ProfileKey),
  CONSTRAINT FK_R18PlanVersion FOREIGN KEY(TemplateId,VersionId) REFERENCES dbo.PemsTaskTemplateVersions(TemplateId,Id),
  CONSTRAINT FK_R18PlanCalendar FOREIGN KEY(CalendarId,CalendarRevision) REFERENCES dbo.PemsTaskCalendarVersions(CalendarId,Revision),
  CONSTRAINT UQ_R18PlanBinding UNIQUE(Id,TemplateId,AssigneeId),
  CONSTRAINT CK_R18PlanState CHECK((State='ACTIVE' AND Revision=0 AND StoppedBy IS NULL AND StoppedAtUtc IS NULL AND StopReason IS NULL)
   OR(State='STOPPED' AND Revision=1 AND StoppedBy IS NOT NULL AND StoppedAtUtc IS NOT NULL AND StopReason IS NOT NULL)),
  CHECK(AssigneeId<>ReviewerId));
 IF OBJECT_ID('dbo.PemsR18ScheduleSlots','U') IS NULL CREATE TABLE dbo.PemsR18ScheduleSlots(
  Id varchar(50) PRIMARY KEY,PlanId varchar(50) NOT NULL,TemplateId varchar(50) NOT NULL,AssigneeId varchar(50) NOT NULL,
  LocalDate date NOT NULL,ScheduledAtUtc datetime2(3) NOT NULL,DueAtUtc datetime2(3) NOT NULL,
  RequestId varchar(50) NOT NULL UNIQUE,State varchar(12) NOT NULL CHECK(State IN('PENDING','LINKED','MISSED','DEFERRED','BLOCKED')),
  AttemptCount int NOT NULL DEFAULT 0 CHECK(AttemptCount BETWEEN 0 AND 3),NextAttemptAtUtc datetime2(3) NOT NULL,
  Diagnostic varchar(100) NULL,TaskInstanceId varchar(50) NULL,UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  CONSTRAINT FK_R18SlotPlan FOREIGN KEY(PlanId,TemplateId,AssigneeId) REFERENCES dbo.PemsR18SchedulePlans(Id,TemplateId,AssigneeId),
  CONSTRAINT FK_R18SlotTask FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsTaskInstances(Id),
  CONSTRAINT UQ_R18SlotBusinessIdentity UNIQUE(TemplateId,AssigneeId,LocalDate),
  CHECK(DueAtUtc>ScheduledAtUtc),CHECK((State='LINKED' AND TaskInstanceId IS NOT NULL) OR(State<>'LINKED' AND TaskInstanceId IS NULL)));
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR18ScheduleSlots') AND name='IX_R18Due')
 CREATE INDEX IX_R18Due ON dbo.PemsR18ScheduleSlots(State,NextAttemptAtUtc,ScheduledAtUtc,Id) INCLUDE(PlanId,AttemptCount);
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR18ScheduleSlots') AND name='UX_R18LinkedTask')
 CREATE UNIQUE INDEX UX_R18LinkedTask ON dbo.PemsR18ScheduleSlots(TaskInstanceId) WHERE TaskInstanceId IS NOT NULL;
 `);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R18SchedulePlan ON dbo.PemsR18SchedulePlans AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 DECLARE @mode varchar(12),@epoch int;
 SELECT @mode=Mode,@epoch=Epoch FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1;
 IF @mode IS NULL THROW 52003,'Task runtime unavailable.',1;
 IF @mode='RETIRED' THROW 52002,'Task writes retired.',1;
 IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id WHERE i.Id IS NULL) THROW 53901,'Schedule history cannot be deleted.',1;
 IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id WHERE d.Id IS NULL AND (@mode<>'OPEN' OR i.RuntimeEpoch<>@epoch OR i.State<>'ACTIVE')) THROW 52001,'Schedule admission unavailable.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id WHERE d.State<>'ACTIVE' OR i.State<>'STOPPED'
 OR i.TemplateId<>d.TemplateId OR i.ProfileKey<>d.ProfileKey OR i.VersionId<>d.VersionId OR i.AssigneeId<>d.AssigneeId OR i.ReviewerId<>d.ReviewerId
 OR i.CalendarId<>d.CalendarId OR i.CalendarRevision<>d.CalendarRevision OR i.ConfigHash<>d.ConfigHash OR i.ConfigJson COLLATE Latin1_General_100_BIN2<>d.ConfigJson COLLATE Latin1_General_100_BIN2
 OR i.CalendarHash<>d.CalendarHash OR i.DefinitionHash<>d.DefinitionHash OR i.RuntimeEpoch<>d.RuntimeEpoch OR i.CreatedBy<>d.CreatedBy OR i.CreatedAtUtc<>d.CreatedAtUtc)
 THROW 53901,'Schedule identity and approved policy are immutable.',1;
 END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R18ScheduleSlot ON dbo.PemsR18ScheduleSlots AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 DECLARE @mode varchar(12),@epoch int;
 SELECT @mode=Mode,@epoch=Epoch FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1;
 IF @mode IS NULL THROW 52003,'Task runtime unavailable.',1;
 IF @mode='RETIRED' THROW 52002,'Task writes retired.',1;
 IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id WHERE i.Id IS NULL) THROW 53901,'Schedule history cannot be deleted.',1;
 IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id JOIN dbo.PemsR18SchedulePlans p ON p.Id=i.PlanId WHERE d.Id IS NULL
 AND (@mode<>'OPEN' OR p.State<>'ACTIVE' OR p.RuntimeEpoch<>@epoch OR i.State NOT IN('PENDING','MISSED','DEFERRED') OR i.AttemptCount<>0)) THROW 52001,'New slot admission unavailable.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id WHERE d.State<>'PENDING' OR i.PlanId<>d.PlanId OR i.TemplateId<>d.TemplateId
 OR i.AssigneeId<>d.AssigneeId OR i.LocalDate<>d.LocalDate OR i.ScheduledAtUtc<>d.ScheduledAtUtc OR i.DueAtUtc<>d.DueAtUtc OR i.RequestId<>d.RequestId
 OR i.AttemptCount<d.AttemptCount OR i.AttemptCount>d.AttemptCount+1 OR(i.State='PENDING' AND i.AttemptCount<>d.AttemptCount+1))
 THROW 53901,'Schedule slot history is immutable.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsR18SchedulePlans p ON p.Id=i.PlanId WHERE i.State='LINKED' AND
 (@mode<>'OPEN' OR p.State<>'ACTIVE' OR p.RuntimeEpoch<>@epoch OR NOT EXISTS(SELECT 1 FROM dbo.PemsTaskOccurrenceIdentities o
 WHERE o.TemplateId=p.TemplateId AND o.ProfileKey=p.ProfileKey AND o.VersionId=p.VersionId AND o.GroupKey=p.AssigneeId COLLATE Latin1_General_100_BIN2
 AND o.OccurrenceKey=CONCAT('schedule:',CONVERT(char(10),i.LocalDate,23)) COLLATE Latin1_General_100_BIN2 AND o.ScheduledAtUtc=i.ScheduledAtUtc AND o.TaskInstanceId=i.TaskInstanceId AND o.Disposition='LINKED')))
 THROW 53901,'Schedule link must match the exact canonical occurrence.',1;
 END;`);
 await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,MIGRATION,GUARDS};
