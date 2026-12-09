'use strict';
// All-seller approvals are distinct from historical employee/seller-pinned
// schedules. They use the same R18 worker and canonical assignment services.
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
 await tx.request().query(`
 IF OBJECT_ID('dbo.PemsR18PortfolioRules','U') IS NULL CREATE TABLE dbo.PemsR18PortfolioRules(
  Id varchar(50) PRIMARY KEY,TemplateId varchar(50) NOT NULL,VersionId varchar(50) NOT NULL,
  ProfileKey varchar(50) NOT NULL,CalendarId varchar(50) NOT NULL,CalendarRevision int NOT NULL,
  ConfigJson nvarchar(max) NOT NULL CHECK(ISJSON(ConfigJson)=1 AND DATALENGTH(ConfigJson)<=131072),
  ConfigHash char(64) NOT NULL,DefinitionHash char(64) NOT NULL,CalendarHash char(64) NOT NULL,
  RuntimeEpoch int NOT NULL,State varchar(12) NOT NULL CHECK(State IN('ACTIVE','STOPPED')),Revision int NOT NULL DEFAULT 0,
  NextLocalDate date NOT NULL,NextAtUtc datetime2(3) NOT NULL,NextDueAtUtc datetime2(3) NOT NULL,
  LastAttemptUtc datetime2(3) NULL,Diagnostic varchar(100) NULL,
  CreatedBy varchar(50) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  StoppedBy varchar(50) NULL,StoppedAtUtc datetime2(3) NULL,StopReason nvarchar(1000) NULL,
  FOREIGN KEY(TemplateId,ProfileKey) REFERENCES dbo.PemsTaskTemplateProfiles(TemplateId,ProfileKey),
  FOREIGN KEY(TemplateId,VersionId) REFERENCES dbo.PemsTaskTemplateVersions(TemplateId,Id),
  FOREIGN KEY(CalendarId,CalendarRevision) REFERENCES dbo.PemsTaskCalendarVersions(CalendarId,Revision),
  CHECK(NextDueAtUtc>NextAtUtc),
  CHECK((State='ACTIVE' AND Revision=0 AND StoppedAtUtc IS NULL AND StoppedBy IS NULL AND StopReason IS NULL)
    OR (State='STOPPED' AND Revision=1 AND StoppedAtUtc IS NOT NULL AND StoppedBy IS NOT NULL AND StopReason IS NOT NULL)));
 IF OBJECT_ID('dbo.PemsR18PortfolioRuns','U') IS NULL CREATE TABLE dbo.PemsR18PortfolioRuns(
  Id varchar(50) PRIMARY KEY,RuleId varchar(50) NOT NULL REFERENCES dbo.PemsR18PortfolioRules(Id),
  LocalDate date NOT NULL,AtUtc datetime2(3) NOT NULL,DueAtUtc datetime2(3) NOT NULL,
  State varchar(12) NOT NULL CHECK(State IN('RUNNING','COMPLETE','MISSED','BLOCKED','STOPPED')),
  Diagnostic varchar(100) NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),CompletedAtUtc datetime2(3) NULL,
  UNIQUE(RuleId,LocalDate));
 IF OBJECT_ID('dbo.PemsR18PortfolioWork','U') IS NULL CREATE TABLE dbo.PemsR18PortfolioWork(
  RunId varchar(50) NOT NULL REFERENCES dbo.PemsR18PortfolioRuns(Id),SellerId varchar(50) NOT NULL,
  SellerName nvarchar(200) NOT NULL,State varchar(12) NOT NULL CHECK(State IN('PENDING','ASSIGNED','DEFERRED','BLOCKED')),
  Diagnostic varchar(100) NULL,TaskId varchar(50) NULL REFERENCES dbo.PemsTaskInstances(Id),
  AttemptCount int NOT NULL DEFAULT 0 CHECK(AttemptCount BETWEEN 0 AND 3),NextAttemptAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  AssigneeId varchar(50) NULL,ReviewerId varchar(50) NULL,
  PRIMARY KEY(RunId,SellerId),
  CHECK((State='ASSIGNED' AND TaskId IS NOT NULL AND AssigneeId IS NOT NULL AND ReviewerId IS NOT NULL AND AssigneeId<>ReviewerId)
   OR (State<>'ASSIGNED' AND TaskId IS NULL AND AssigneeId IS NULL AND ReviewerId IS NULL)));
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR18PortfolioRules') AND name='UX_R18PortfolioActiveProfile')
  CREATE UNIQUE INDEX UX_R18PortfolioActiveProfile ON dbo.PemsR18PortfolioRules(ProfileKey) WHERE State='ACTIVE';
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR18PortfolioRules') AND name='IX_R18PortfolioDue')
  CREATE INDEX IX_R18PortfolioDue ON dbo.PemsR18PortfolioRules(State,NextAtUtc,Id);
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR18PortfolioWork') AND name='IX_R18PortfolioWorkPending')
  CREATE INDEX IX_R18PortfolioWorkPending ON dbo.PemsR18PortfolioWork(State,NextAttemptAtUtc,RunId,SellerId);
 `);
 await tx.request().query(`CREATE OR ALTER TRIGGER dbo.TR_R18PortfolioRule ON dbo.PemsR18PortfolioRules AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id WHERE i.Id IS NULL)
   THROW 53901,'Portfolio approvals cannot be deleted.',1;
 DECLARE @mode varchar(12),@epoch int;
 SELECT @mode=Mode,@epoch=Epoch FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1;
 IF @mode IS NULL OR @mode='RETIRED' THROW 52002,'Task runtime unavailable.',1;
 IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id WHERE d.Id IS NULL AND
    (@mode<>'OPEN' OR i.RuntimeEpoch<>@epoch OR i.State<>'ACTIVE' OR ISNULL(JSON_VALUE(i.ConfigJson,'$.sellerScope'),'')<>'ALL_ASSIGNED'))
   THROW 53901,'Portfolio approval unavailable.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id WHERE d.State<>'ACTIVE' OR
    i.TemplateId<>d.TemplateId OR i.VersionId<>d.VersionId OR i.ProfileKey<>d.ProfileKey OR i.CalendarId<>d.CalendarId
    OR i.CalendarRevision<>d.CalendarRevision OR i.ConfigHash<>d.ConfigHash
    OR i.ConfigJson COLLATE Latin1_General_100_BIN2<>d.ConfigJson COLLATE Latin1_General_100_BIN2
    OR i.DefinitionHash<>d.DefinitionHash OR i.CalendarHash<>d.CalendarHash OR i.RuntimeEpoch<>d.RuntimeEpoch
    OR i.CreatedBy<>d.CreatedBy OR i.CreatedAtUtc<>d.CreatedAtUtc OR i.NextAtUtc<d.NextAtUtc
    OR (i.State='ACTIVE' AND (@mode<>'OPEN' OR i.Revision<>d.Revision OR i.RuntimeEpoch<>@epoch))
    OR (i.State='STOPPED' AND (i.Revision<>d.Revision+1 OR i.NextAtUtc<>d.NextAtUtc OR i.NextLocalDate<>d.NextLocalDate OR i.NextDueAtUtc<>d.NextDueAtUtc)))
   THROW 53901,'Portfolio approval identity is immutable.',1;
 END;`);
 await tx.request().query(`CREATE OR ALTER TRIGGER dbo.TR_R18PortfolioRun ON dbo.PemsR18PortfolioRuns AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id WHERE i.Id IS NULL) THROW 53901,'Portfolio run history cannot be deleted.',1;
 DECLARE @mode varchar(12),@epoch int;
 SELECT @mode=Mode,@epoch=Epoch FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1;
 IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id JOIN dbo.PemsR18PortfolioRules p ON p.Id=i.RuleId
   WHERE d.Id IS NULL AND (@mode IS NULL OR @mode<>'OPEN' OR p.State<>'ACTIVE' OR p.RuntimeEpoch<>@epoch OR i.State NOT IN('RUNNING','MISSED')
    OR i.LocalDate<>p.NextLocalDate OR i.AtUtc<>p.NextAtUtc OR i.DueAtUtc<>p.NextDueAtUtc))
   THROW 53901,'Portfolio run must match the next approved occurrence.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON i.Id=d.Id WHERE i.State<>'RUNNING' AND EXISTS(SELECT 1 FROM dbo.PemsR18PortfolioWork w WHERE w.RunId=i.Id AND w.State='PENDING'))
   THROW 53901,'Portfolio run cannot finish with pending seller work.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON i.Id=d.Id WHERE d.State<>'RUNNING' OR i.State='RUNNING' OR i.RuleId<>d.RuleId OR i.LocalDate<>d.LocalDate OR i.AtUtc<>d.AtUtc OR i.DueAtUtc<>d.DueAtUtc OR i.CreatedAtUtc<>d.CreatedAtUtc)
  THROW 53901,'Portfolio run identity is immutable.',1;
 END;`);
 await tx.request().query(`CREATE OR ALTER TRIGGER dbo.TR_R18PortfolioWork ON dbo.PemsR18PortfolioWork AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.RunId=d.RunId AND i.SellerId=d.SellerId WHERE i.RunId IS NULL)
  THROW 53901,'Portfolio seller receipts cannot be deleted.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON i.RunId=d.RunId AND i.SellerId=d.SellerId
  WHERE d.State<>'PENDING' OR i.SellerName COLLATE Latin1_General_100_BIN2<>d.SellerName COLLATE Latin1_General_100_BIN2 OR i.AttemptCount<d.AttemptCount OR i.AttemptCount>d.AttemptCount+1 OR (i.State='PENDING' AND i.AttemptCount<>d.AttemptCount+1))
  THROW 53901,'Portfolio seller receipts are immutable after disposition.',1;
 IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON i.RunId=d.RunId AND i.SellerId=d.SellerId
  JOIN dbo.PemsR18PortfolioRuns r ON r.Id=i.RunId WHERE d.RunId IS NULL AND (i.State<>'PENDING' OR r.State<>'RUNNING'))
  THROW 53901,'Portfolio work must start pending.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsR18PortfolioRuns r ON r.Id=i.RunId JOIN dbo.PemsR18PortfolioRules p ON p.Id=r.RuleId
  WHERE i.State='ASSIGNED' AND (r.State<>'RUNNING' OR p.State<>'ACTIVE' OR NOT EXISTS(SELECT 1 FROM dbo.PemsTaskInstances t JOIN dbo.PemsTaskBrands b ON b.TaskInstanceId=t.Id
   JOIN dbo.PemsTaskOccurrenceIdentities o ON o.TaskInstanceId=t.Id AND o.TemplateId=p.TemplateId AND o.VersionId=p.VersionId AND o.OccurrenceKey LIKE 'portfolio:%'
   WHERE t.Id=i.TaskId AND b.SellerId=i.SellerId AND t.ReplacementVersionId=p.VersionId AND t.AssignedTo=i.AssigneeId AND t.ReviewerId=i.ReviewerId)))
  THROW 53901,'Portfolio task receipt must match the native task and seller.',1;
 END;`);
 await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up};
