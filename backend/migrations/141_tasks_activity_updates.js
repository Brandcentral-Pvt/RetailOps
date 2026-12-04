'use strict';
const MIGRATION='141_tasks_activity_updates.js',TABLE='PemsTaskActivityUpdates',GUARD='TR_TaskActivityUpdate_Integrity';
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
 const q=s=>tx.request().query(s);
 await q(`
 IF OBJECT_ID('dbo.PemsTaskTemplateProfiles','U') IS NULL OR OBJECT_ID('dbo.TasksRuntimeControl','U') IS NULL THROW 53901,'Canonical task activity prerequisites missing.',1;
 IF OBJECT_ID('dbo.PemsTaskActivityUpdates','U') IS NULL CREATE TABLE dbo.PemsTaskActivityUpdates(
  Id varchar(50) NOT NULL PRIMARY KEY,
  TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
  VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
  ActivityKey nvarchar(64) COLLATE Latin1_General_100_BIN2 NOT NULL CHECK(LEN(ActivityKey)>0),
  ActivityRevision int NOT NULL CHECK(ActivityRevision BETWEEN 1 AND 100000),
  TaskRevision int NOT NULL CHECK(TaskRevision>=0),
  WorkStatus varchar(16) NOT NULL CHECK(WorkStatus IN('NOT_STARTED','WORKING','DONE','BLOCKED','SKIPPED')),
  Note nvarchar(2000) NOT NULL,
  ActorId varchar(50) NOT NULL,
  CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  CONSTRAINT UQ_TaskActivityUpdateRevision UNIQUE(TaskInstanceId,ActivityKey,ActivityRevision),
  CONSTRAINT CK_TaskActivityUpdateNote CHECK(WorkStatus NOT IN('DONE','BLOCKED','SKIPPED') OR LEN(LTRIM(RTRIM(Note)))>=5));
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskActivityUpdates') AND name='IX_TaskActivityUpdateLatest')
 CREATE INDEX IX_TaskActivityUpdateLatest ON dbo.PemsTaskActivityUpdates(TaskInstanceId,ActivityKey,ActivityRevision DESC) INCLUDE(VersionId,TaskRevision,WorkStatus,ActorId,CreatedAtUtc);
 `);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskActivityUpdate_Integrity ON dbo.PemsTaskActivityUpdates AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM deleted) THROW 53901,'Activity update history cannot be modified or deleted.',1;
 DECLARE @mode varchar(12);
 SELECT @mode=Mode FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1;
 IF @mode IS NULL THROW 52003,'Task runtime unavailable.',1;
 IF @mode='RETIRED' THROW 52002,'Task writes retired.',1;
 IF EXISTS(SELECT 1 FROM inserted i
 LEFT JOIN dbo.PemsTaskInstances t WITH(UPDLOCK,HOLDLOCK) ON t.Id=i.TaskInstanceId
 LEFT JOIN dbo.PemsTaskTemplateVersions v ON v.Id=i.VersionId AND v.TemplateId=t.TemplateId
 WHERE t.Id IS NULL OR t.Status<>'IN_PROGRESS' OR t.AssignedTo IS NULL OR t.AssignedTo<>i.ActorId OR t.ReplacementVersionId IS NULL
 OR t.ReplacementVersionId<>i.VersionId OR t.ReplacementRevision<>i.TaskRevision OR v.Id IS NULL OR v.Status<>'PUBLISHED' OR v.ContractSchemaVersion<>1
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TransactionId=CURRENT_TRANSACTION_ID() AND g.TaskInstanceId=i.TaskInstanceId)
 OR NOT EXISTS(SELECT 1 FROM OPENJSON(CASE WHEN ISJSON(v.DefinitionJson)=1 THEN v.DefinitionJson ELSE '{}' END,'$.activities')
 WITH(activityKey nvarchar(64) '$.key',required bit '$.required') a
 WHERE a.activityKey COLLATE Latin1_General_100_BIN2=i.ActivityKey AND (i.WorkStatus<>'SKIPPED' OR a.required=0))
 OR (i.ActivityRevision>1 AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskActivityUpdates p WHERE p.TaskInstanceId=i.TaskInstanceId AND p.ActivityKey=i.ActivityKey AND p.ActivityRevision=i.ActivityRevision-1)))
 THROW 53901,'Activity update must match current assigned task, saved activity, revision and execution grant.',1;
 END;`);
 await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,MIGRATION,TABLE,GUARD};
