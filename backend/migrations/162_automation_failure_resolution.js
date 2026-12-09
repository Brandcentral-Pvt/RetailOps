'use strict';
// Recovery and review history are additive. Never rewrite a terminal native
// seller receipt or reopen an exhausted product-rule occurrence.
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
 await tx.request().query(`
 IF OBJECT_ID('dbo.PemsR18FailureActions','U') IS NULL
 CREATE TABLE dbo.PemsR18FailureActions(
  RunId varchar(50) NOT NULL,SellerId varchar(50) NOT NULL,
  Action varchar(16) NOT NULL CHECK(Action IN('RETRY_NOW','RECOVERED','REVIEWED','LINKED_TASK')),
  AttemptCount int NOT NULL CHECK(AttemptCount BETWEEN 0 AND 3),
  ActorId varchar(50) NOT NULL,RequestId varchar(50) NOT NULL,Reason nvarchar(1000) NOT NULL,
  TaskId varchar(50) NULL REFERENCES dbo.PemsTaskInstances(Id),
  CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  PRIMARY KEY(RunId,SellerId,Action,AttemptCount),
  FOREIGN KEY(RunId,SellerId) REFERENCES dbo.PemsR18PortfolioWork(RunId,SellerId),
  CHECK((Action IN('RECOVERED','LINKED_TASK') AND TaskId IS NOT NULL) OR (Action IN('RETRY_NOW','REVIEWED') AND TaskId IS NULL)),
  CHECK(Action<>'RETRY_NOW' OR AttemptCount BETWEEN 1 AND 2)
 );
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR18FailureActions') AND name='UX_R18FailureTask')
 CREATE UNIQUE INDEX UX_R18FailureTask ON dbo.PemsR18FailureActions(RunId,SellerId) WHERE TaskId IS NOT NULL;
 IF OBJECT_ID('dbo.RulesV2FailureActions','U') IS NULL
 CREATE TABLE dbo.RulesV2FailureActions(
  OccurrenceId uniqueidentifier NOT NULL REFERENCES dbo.RulesV2Occurrences(Id),
  Generation int NOT NULL,Attempts int NOT NULL,
  Action varchar(12) NOT NULL CHECK(Action IN('RETRY_NOW','REVIEWED')),
  ActorId varchar(50) NOT NULL,Reason nvarchar(1000) NULL,
  CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  PRIMARY KEY(OccurrenceId,Generation,Attempts,Action),
  CHECK((Action='REVIEWED' AND Reason IS NOT NULL) OR (Action='RETRY_NOW' AND Reason IS NULL))
 );
 IF OBJECT_ID('dbo.RulesV2FailureNotices','U') IS NULL
 CREATE TABLE dbo.RulesV2FailureNotices(
  OccurrenceId uniqueidentifier NOT NULL PRIMARY KEY REFERENCES dbo.RulesV2Occurrences(Id),
  RuleId varchar(50) NOT NULL,Generation int NOT NULL,RuleVersion int NOT NULL,ApproverId varchar(50) NOT NULL,
  Kind varchar(12) NOT NULL CHECK(Kind IN('FAILED','MISSED','PARTIAL')),
  Status varchar(16) NOT NULL DEFAULT 'PENDING' CHECK(Status IN('PENDING','DELIVERED','MANAGER_REVIEW')),
  NotificationId varchar(50) NULL,Reason varchar(100) NULL,
  CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),SettledAtUtc datetime2(3) NULL,
  FOREIGN KEY(RuleId,RuleVersion) REFERENCES dbo.RulesV2Versions(RuleId,Version),
  CHECK((Status='PENDING' AND NotificationId IS NULL AND Reason IS NULL AND SettledAtUtc IS NULL)
   OR (Status='DELIVERED' AND NotificationId IS NOT NULL AND Reason IS NULL AND SettledAtUtc IS NOT NULL)
   OR (Status='MANAGER_REVIEW' AND NotificationId IS NULL AND Reason IS NOT NULL AND SettledAtUtc IS NOT NULL))
 );
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.RulesV2FailureNotices') AND name='IX_RulesV2FailureNoticesPending')
 CREATE INDEX IX_RulesV2FailureNoticesPending ON dbo.RulesV2FailureNotices(Status,CreatedAtUtc,OccurrenceId);
 `);
 await tx.request().query(`CREATE OR ALTER TRIGGER dbo.TR_R18FailureAction ON dbo.PemsR18FailureActions AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM deleted) THROW 53901,'Seller failure action history is immutable.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsR18PortfolioWork w ON w.RunId=i.RunId AND w.SellerId=i.SellerId
 WHERE i.AttemptCount<>w.AttemptCount OR (i.Action='RETRY_NOW' AND w.State<>'PENDING')
 OR (i.Action<>'RETRY_NOW' AND w.State<>'BLOCKED'))
 THROW 53901,'Failure action must match the original seller outcome.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsR18PortfolioRuns r ON r.Id=i.RunId
 JOIN dbo.PemsR18PortfolioRules p ON p.Id=r.RuleId WHERE i.TaskId IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM dbo.PemsTaskInstances t JOIN dbo.PemsTaskBrands b ON b.TaskInstanceId=t.Id
 JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId AND v.TemplateId=t.TemplateId
 WHERE t.Id=i.TaskId AND b.SellerId=i.SellerId AND v.ProfileKey=p.ProfileKey AND v.ContractSchemaVersion=1
 AND (i.Action<>'RECOVERED' OR (v.Id=p.VersionId AND t.Status='ASSIGNED'
 AND EXISTS(SELECT 1 FROM dbo.PemsTaskOccurrenceIdentities o WHERE o.TaskInstanceId=t.Id AND o.OccurrenceKey LIKE 'portfolio:%')))))
 THROW 53901,'Recovery task must match its seller and canonical workflow.',1;
 END;`);
 await tx.request().query(`CREATE OR ALTER TRIGGER dbo.TR_RulesV2FailureAction ON dbo.RulesV2FailureActions AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM deleted) THROW 54162,'Rule failure action history is immutable.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.RulesV2Occurrences o ON o.Id=i.OccurrenceId
 WHERE o.Generation<>i.Generation OR o.Attempts<>i.Attempts
 OR (i.Action='RETRY_NOW' AND o.Status<>'PENDING')
 OR (i.Action='REVIEWED' AND o.Status NOT IN('FAILED','MISSED','SUCCEEDED')))
 THROW 54162,'Rule failure action must match its original occurrence.',1;
 END;`);
 await tx.request().query(`CREATE OR ALTER TRIGGER dbo.TR_RulesV2FailureNotice ON dbo.RulesV2FailureNotices AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.OccurrenceId=d.OccurrenceId WHERE i.OccurrenceId IS NULL)
 THROW 54162,'Rule escalation history cannot be deleted.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON i.OccurrenceId=d.OccurrenceId
 WHERE d.Status<>'PENDING' OR i.Status='PENDING' OR i.RuleId<>d.RuleId OR i.Generation<>d.Generation OR i.RuleVersion<>d.RuleVersion
 OR i.ApproverId<>d.ApproverId OR i.Kind<>d.Kind OR i.CreatedAtUtc<>d.CreatedAtUtc)
 THROW 54162,'Settled rule escalation is immutable.',1;
 IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.OccurrenceId=i.OccurrenceId
 JOIN dbo.RulesV2Occurrences o ON o.Id=i.OccurrenceId JOIN dbo.RulesV2Bindings b ON b.Id=o.BindingId
 WHERE d.OccurrenceId IS NULL AND (i.Status<>'PENDING' OR i.Generation<>o.Generation OR b.Generation<>o.Generation
 OR i.RuleId<>b.RuleId OR i.RuleVersion<>b.RuleVersion OR i.ApproverId<>b.ActorId
 OR (i.Kind='PARTIAL' AND o.Status<>'SUCCEEDED') OR (i.Kind<>'PARTIAL' AND o.Status<>i.Kind)))
 THROW 54162,'Escalation must match current occurrence identity.',1;
 IF EXISTS(SELECT 1 FROM inserted i WHERE i.Status='DELIVERED' AND NOT EXISTS(
 SELECT 1 FROM dbo.Notifications n WHERE n.Id=i.NotificationId AND n.RecipientId=i.ApproverId
 AND n.ReferenceModel='RulesetFailure' AND n.ReferenceId=i.RuleId))
 THROW 54162,'Escalation must match the private inbox receipt.',1;
 END;`);
 // Capture newly settled automatic outcomes, including lease exhaustion and
 // missed deadlines. Successful evaluations with skipped sellers are partial,
 // not fabricated complete seller coverage. No historical backfill.
 await tx.request().query(`CREATE OR ALTER TRIGGER dbo.TR_RulesV2OccurrenceFailureNotice ON dbo.RulesV2Occurrences AFTER UPDATE AS
 BEGIN SET NOCOUNT ON;
 INSERT dbo.RulesV2FailureNotices(OccurrenceId,RuleId,Generation,RuleVersion,ApproverId,Kind)
 SELECT i.Id,b.RuleId,i.Generation,b.RuleVersion,b.ActorId,CASE WHEN i.Status='SUCCEEDED' THEN 'PARTIAL' ELSE i.Status END
 FROM inserted i JOIN deleted d ON d.Id=i.Id
 JOIN dbo.RulesV2Bindings b ON b.Id=i.BindingId AND b.Generation=i.Generation
 WHERE i.Status<>d.Status AND (i.Status='FAILED' AND ISNULL(i.FailureCode,'')<>'RULES_DISPATCH_SUPERSEDED'
 OR (i.Status='MISSED' AND i.FailureCode='RULES_SCHEDULE_MISSED')
 OR (i.Status='SUCCEEDED' AND EXISTS(SELECT 1 FROM dbo.RulesV2Runs r CROSS APPLY OPENJSON(r.MetadataJson,'$.taskRouting.skippedSellers') j WHERE r.Id=i.RunId AND r.Status='SUCCEEDED')))
 AND NOT EXISTS(SELECT 1 FROM dbo.RulesV2FailureNotices n WHERE n.OccurrenceId=i.Id);
 END;`);
 await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up};
