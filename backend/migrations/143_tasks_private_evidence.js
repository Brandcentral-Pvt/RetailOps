'use strict';
const MIGRATION='143_tasks_private_evidence.js';
const GUARDS=Object.freeze([
 ['PemsTaskEvidenceFiles','TR_TaskEvidenceFiles_Integrity'],
 ['PemsTaskEvidenceWithdrawals','TR_TaskEvidenceWithdrawals_Integrity'],
 ['PemsTaskEvidenceSeals','TR_TaskEvidenceSeals_Integrity'],
 ['PemsTaskInstances','TR_TaskEvidenceSealOnSubmit']
]);
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
  const q=s=>tx.request().query(s);
  await q(`
   IF OBJECT_ID('dbo.PemsTaskActivityUpdates','U') IS NULL OR OBJECT_ID('dbo.PemsR4ManagementEvidence','U') IS NULL THROW 53901,'Evidence prerequisites missing.',1;
   IF OBJECT_ID('dbo.PemsTaskEvidenceFiles','U') IS NULL CREATE TABLE dbo.PemsTaskEvidenceFiles(
    Id varchar(50) NOT NULL PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
    VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
    ActivityKey nvarchar(64) COLLATE Latin1_General_100_BIN2 NULL,
    TaskRevision int NOT NULL CHECK(TaskRevision>=0),
    FileName nvarchar(160) NOT NULL, MimeType varchar(100) NOT NULL,
    ByteSize int NOT NULL CHECK(ByteSize BETWEEN 1 AND 20971520),
    Content varbinary(max) NOT NULL,ContentHash char(64) NOT NULL,
    UploadedBy varchar(50) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_TaskEvidenceSize CHECK(DATALENGTH(Content)=ByteSize),
    CONSTRAINT UQ_TaskEvidenceFileIdentity UNIQUE(TaskInstanceId,Id)
   );
   IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE name='IX_TaskEvidenceFiles_Task' AND object_id=OBJECT_ID('dbo.PemsTaskEvidenceFiles'))
    CREATE INDEX IX_TaskEvidenceFiles_Task ON dbo.PemsTaskEvidenceFiles(TaskInstanceId,TaskRevision,Id)
    INCLUDE(ActivityKey,FileName,MimeType,ByteSize,ContentHash,UploadedBy,CreatedAtUtc);
   IF OBJECT_ID('dbo.PemsTaskEvidenceWithdrawals','U') IS NULL CREATE TABLE dbo.PemsTaskEvidenceWithdrawals(
    EvidenceId varchar(50) NOT NULL PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL,
    TaskRevision int NOT NULL,ActorId varchar(50) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT FK_TaskEvidenceWithdrawal FOREIGN KEY(TaskInstanceId,EvidenceId) REFERENCES dbo.PemsTaskEvidenceFiles(TaskInstanceId,Id)
   );
   IF OBJECT_ID('dbo.PemsTaskEvidenceSeals','U') IS NULL CREATE TABLE dbo.PemsTaskEvidenceSeals(
    TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),TaskRevision int NOT NULL,
    VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),FileIdsJson nvarchar(max) NOT NULL CHECK(ISJSON(FileIdsJson)=1),
    CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_TaskEvidenceSeal PRIMARY KEY(TaskInstanceId,TaskRevision)
   );
  `);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskEvidenceFiles_Integrity ON dbo.PemsTaskEvidenceFiles AFTER INSERT,UPDATE,DELETE AS
   BEGIN SET NOCOUNT ON;
    IF EXISTS(SELECT 1 FROM deleted) THROW 53901,'Evidence bytes and metadata are immutable.',1;
    IF NOT EXISTS(SELECT 1 FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1 AND Mode<>'RETIRED') THROW 53901,'Task writes unavailable.',1;
    IF EXISTS(SELECT 1 FROM inserted i
     JOIN dbo.PemsTaskInstances t WITH(UPDLOCK,HOLDLOCK) ON t.Id=i.TaskInstanceId
     JOIN dbo.PemsTaskTemplateVersions v ON v.Id=i.VersionId AND v.TemplateId=t.TemplateId
     WHERE t.Status<>'IN_PROGRESS' OR t.AssignedTo IS NULL OR t.AssignedTo<>i.UploadedBy OR t.ReplacementVersionId IS NULL
       OR t.ReplacementVersionId<>i.VersionId OR t.ReplacementRevision<>i.TaskRevision OR v.Status<>'PUBLISHED' OR v.ContractSchemaVersion<>1
       OR LOWER(CONVERT(varchar(64),HASHBYTES('SHA2_256',i.Content),2))<>i.ContentHash
       OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=i.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID())
       OR (i.ActivityKey IS NOT NULL AND NOT EXISTS(SELECT 1 FROM OPENJSON(v.DefinitionJson,'$.activities')
        WITH(activityKey nvarchar(64) '$.key') a WHERE a.activityKey COLLATE Latin1_General_100_BIN2=i.ActivityKey)))
     THROW 53901,'Evidence must belong to current authorized employee work.',1;
    IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsTaskEvidenceFiles f ON f.TaskInstanceId=i.TaskInstanceId
     GROUP BY i.TaskInstanceId HAVING COUNT_BIG(*)>50 OR SUM(CONVERT(bigint,f.ByteSize))>104857600)
     THROW 53901,'Task evidence storage limit exceeded.',1;
   END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskEvidenceWithdrawals_Integrity ON dbo.PemsTaskEvidenceWithdrawals AFTER INSERT,UPDATE,DELETE AS
   BEGIN SET NOCOUNT ON;
    IF EXISTS(SELECT 1 FROM deleted) THROW 53901,'Evidence withdrawal history is immutable.',1;
    IF NOT EXISTS(SELECT 1 FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1 AND Mode<>'RETIRED') THROW 53901,'Task writes unavailable.',1;
    IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsTaskInstances t WITH(UPDLOCK,HOLDLOCK) ON t.Id=i.TaskInstanceId
     JOIN dbo.PemsTaskEvidenceFiles f ON f.Id=i.EvidenceId AND f.TaskInstanceId=i.TaskInstanceId
     WHERE t.Status<>'IN_PROGRESS' OR t.AssignedTo IS NULL OR t.AssignedTo<>i.ActorId OR f.UploadedBy<>i.ActorId
      OR t.ReplacementRevision<>i.TaskRevision OR t.ReplacementVersionId<>f.VersionId
      OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=i.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID())
      OR EXISTS(SELECT 1 FROM dbo.PemsTaskEvidenceSeals s CROSS APPLY OPENJSON(s.FileIdsJson) WITH(id varchar(50) '$.id') j
       WHERE s.TaskInstanceId=i.TaskInstanceId AND j.id COLLATE DATABASE_DEFAULT=i.EvidenceId))
     THROW 53901,'Only unsubmitted evidence can be withdrawn by its assigned uploader.',1;
   END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskEvidenceSeals_Integrity ON dbo.PemsTaskEvidenceSeals AFTER INSERT,UPDATE,DELETE AS
   BEGIN SET NOCOUNT ON;
    IF EXISTS(SELECT 1 FROM deleted) THROW 53901,'Submitted evidence snapshots are immutable.',1;
    IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsTaskInstances t ON t.Id=i.TaskInstanceId
     WHERE t.Status<>'SUBMITTED' OR t.ReplacementRevision<>i.TaskRevision OR t.ReplacementVersionId<>i.VersionId
      OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=i.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID())
      OR EXISTS(SELECT 1 FROM OPENJSON(i.FileIdsJson) WITH(id varchar(50) '$.id') j
       WHERE NOT EXISTS(SELECT 1 FROM dbo.PemsTaskEvidenceFiles f WHERE f.TaskInstanceId=i.TaskInstanceId AND f.Id=j.id COLLATE DATABASE_DEFAULT
        AND f.VersionId=i.VersionId AND f.UploadedBy=t.AssignedTo AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskEvidenceWithdrawals w WHERE w.EvidenceId=f.Id))))
     THROW 53901,'Evidence seal must match the submitted task revision.',1;
   END;`);
  // Every specialist uses the same task lifecycle. Seal the current round in
  // its existing submission transaction, including an empty immutable snapshot.
  await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskEvidenceSealOnSubmit ON dbo.PemsTaskInstances AFTER UPDATE AS
   BEGIN SET NOCOUNT ON;
    IF NOT UPDATE(Status) RETURN;
    IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id
     JOIN dbo.PemsTaskTemplateVersions v ON v.Id=i.ReplacementVersionId AND v.ContractSchemaVersion=1
     WHERE i.Status='SUBMITTED' AND d.Status='IN_PROGRESS'
     AND COALESCE(TRY_CONVERT(int,JSON_VALUE(v.PolicyJson,'$.evidence.sharedFileMinimum')),0)>
      (SELECT COUNT(DISTINCT f.ContentHash) FROM dbo.PemsTaskEvidenceFiles f
       WHERE f.TaskInstanceId=i.Id AND f.VersionId=i.ReplacementVersionId AND f.UploadedBy=i.AssignedTo
       AND f.TaskRevision>=ISNULL((SELECT MAX(s.TaskRevision) FROM dbo.PemsTaskEvidenceSeals s WHERE s.TaskInstanceId=i.Id),0)
       AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskEvidenceWithdrawals w WHERE w.EvidenceId=f.Id)))
     THROW 53901,'Required shared evidence files are missing.',1;
    INSERT dbo.PemsTaskEvidenceSeals(TaskInstanceId,TaskRevision,VersionId,FileIdsJson)
    SELECT i.Id,i.ReplacementRevision,i.ReplacementVersionId,
      (SELECT f.Id id FROM dbo.PemsTaskEvidenceFiles f
       WHERE f.TaskInstanceId=i.Id AND f.VersionId=i.ReplacementVersionId AND f.UploadedBy=i.AssignedTo
       AND f.TaskRevision>=ISNULL((SELECT MAX(s.TaskRevision) FROM dbo.PemsTaskEvidenceSeals s WHERE s.TaskInstanceId=i.Id),0)
       AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskEvidenceWithdrawals w WHERE w.EvidenceId=f.Id)
       ORDER BY f.Id FOR JSON PATH)
    FROM inserted i JOIN deleted d ON d.Id=i.Id JOIN dbo.PemsTaskTemplateVersions v ON v.Id=i.ReplacementVersionId AND v.ContractSchemaVersion=1
    WHERE i.Status='SUBMITTED' AND d.Status='IN_PROGRESS';
   END;`);
  await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,MIGRATION,GUARDS};
