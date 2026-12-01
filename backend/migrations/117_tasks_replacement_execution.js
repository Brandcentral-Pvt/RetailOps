'use strict';
// Transaction-local write grants are inserted/deleted in the same SQL transaction.
// The database login is still a privileged application principal; these are
// integrity fences against legacy application paths, not SQL-login isolation.
async function up(pool,sql){
  const tx=new sql.Transaction(pool);await tx.begin();
  try{
    const q=s=>tx.request().query(s);
    await q(`
      IF OBJECT_ID('dbo.PemsTaskTemplateVersions','U') IS NULL OR COL_LENGTH('dbo.PemsActivities','OutputRevision') IS NULL
        THROW 51700,'Tasks replacement migrations 115/116 and typed activity schema are required.',1;
      IF COL_LENGTH('dbo.PemsTaskInstances','ReplacementRevision') IS NULL
        ALTER TABLE dbo.PemsTaskInstances ADD ReplacementRevision int NOT NULL DEFAULT 0 CHECK(ReplacementRevision>=0);
      IF COL_LENGTH('dbo.PemsActivities','ReplacementEvidenceEpoch') IS NULL
        ALTER TABLE dbo.PemsActivities ADD ReplacementEvidenceEpoch int NOT NULL DEFAULT 0 CHECK(ReplacementEvidenceEpoch>=0);
      IF COL_LENGTH('dbo.PemsEvidence','ReplacementEvidenceEpoch') IS NULL
        ALTER TABLE dbo.PemsEvidence ADD ReplacementEvidenceEpoch int NULL;
      IF OBJECT_ID('dbo.PemsReplacementWriteGrants','U') IS NULL
        CREATE TABLE dbo.PemsReplacementWriteGrants(TransactionId bigint NOT NULL,TaskInstanceId varchar(50) NOT NULL,
          PRIMARY KEY(TransactionId,TaskInstanceId),FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsTaskInstances(Id));
      IF OBJECT_ID('dbo.PemsReplacementCommandReceipts','U') IS NULL
        CREATE TABLE dbo.PemsReplacementCommandReceipts(TaskInstanceId varchar(50) NOT NULL,RequestId varchar(50) NOT NULL,
          ActorId varchar(50) NOT NULL,CommandHash char(64) NOT NULL,ResultJson nvarchar(max) NOT NULL CHECK(ISJSON(ResultJson)=1),
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),PRIMARY KEY(TaskInstanceId,RequestId),
          FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsTaskInstances(Id));
      IF OBJECT_ID('dbo.PemsReplacementSubmissions','U') IS NULL
        CREATE TABLE dbo.PemsReplacementSubmissions(Id varchar(50) NOT NULL PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL,
          VersionId varchar(50) NOT NULL,SubmittedBy varchar(50) NOT NULL,Revision int NOT NULL,
          SnapshotJson nvarchar(max) NOT NULL CHECK(ISJSON(SnapshotJson)=1),SnapshotHash char(64) NOT NULL,
          SubmittedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),UNIQUE(TaskInstanceId,Revision),
          FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsTaskInstances(Id),FOREIGN KEY(VersionId) REFERENCES dbo.PemsTaskTemplateVersions(Id));
      IF OBJECT_ID('dbo.PemsReplacementEvidenceBlobs','U') IS NULL
        CREATE TABLE dbo.PemsReplacementEvidenceBlobs(EvidenceId varchar(50) NOT NULL PRIMARY KEY,
          Content varbinary(max) NOT NULL CHECK(DATALENGTH(Content) BETWEEN 1 AND 524288),
          ContentHash char(64) NOT NULL,FOREIGN KEY(EvidenceId) REFERENCES dbo.PemsEvidence(Id));
    `);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_PemsInstance_ReplacementGuard
      ON dbo.PemsTaskInstances AFTER INSERT, UPDATE, DELETE AS
      BEGIN
        SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          JOIN dbo.PemsTaskTemplates t WITH(UPDLOCK,HOLDLOCK) ON t.Id=i.TemplateId
          WHERE d.Id IS NULL AND t.RetiredAt IS NOT NULL)
          THROW 51507, 'Retired templates cannot create new instances.', 1;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          JOIN dbo.PemsTaskTemplateVersions v ON v.TemplateId=i.TemplateId
          WHERE d.Id IS NULL AND i.ReplacementVersionId IS NULL)
          THROW 51508, 'Replacement templates require a pinned occurrence.', 1;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          LEFT JOIN dbo.PemsTaskTemplateVersions v ON v.Id=i.ReplacementVersionId
          WHERE d.Id IS NULL AND i.ReplacementVersionId IS NOT NULL
            AND (v.Status IS NULL OR v.Status<>'PUBLISHED' OR i.Status<>'DRAFT'))
          THROW 51509, 'Foundation occurrences require a published version and draft state.', 1;
        IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id
          WHERE d.ReplacementVersionId IS NOT NULL AND
            (i.Id IS NULL OR ISNULL(i.ReplacementVersionId,'')<>d.ReplacementVersionId
             OR i.TemplateId<>d.TemplateId OR i.ReplacementOccurrenceUtc<>d.ReplacementOccurrenceUtc
             OR i.ReplacementOriginalAssigneeId<>d.ReplacementOriginalAssigneeId
             OR ISNULL(i.AssignedTo,'')<>ISNULL(d.AssignedTo,'')
             OR ISNULL(i.ReviewerId,'')<>ISNULL(d.ReviewerId,'')
             OR ISNULL(i.ViewDefinitionSnapshot,'')<>ISNULL(d.ViewDefinitionSnapshot,'')))
          THROW 51510, 'Replacement task identity and snapshot are immutable.', 1;
        IF EXISTS(SELECT 1 FROM deleted d JOIN inserted i ON i.Id=d.Id WHERE d.ReplacementVersionId IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=d.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
          THROW 51701, 'Replacement task writes require the authorized execution transaction.', 1;
        IF EXISTS(SELECT 1 FROM deleted d JOIN inserted i ON i.Id=d.Id WHERE d.ReplacementVersionId IS NOT NULL AND i.Status<>d.Status AND (i.ReplacementRevision<>d.ReplacementRevision+1 OR NOT ((d.Status='DRAFT' AND i.Status='ASSIGNED') OR (d.Status='ASSIGNED' AND i.Status='ACCEPTED') OR (d.Status='ACCEPTED' AND i.Status='IN_PROGRESS') OR (d.Status='IN_PROGRESS' AND i.Status='SUBMITTED'))))
          THROW 51702, 'Invalid replacement execution transition.', 1;
        IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id
          WHERE d.ReplacementVersionId IS NULL AND i.ReplacementVersionId IS NOT NULL)
          THROW 51511, 'Existing tasks cannot be converted to replacement occurrences.', 1;
      END;`);
    // Both old and new parent identities must be checked on every mutation.
    for(const table of ['PemsActivities','PemsSubTasks','PemsTaskBrands','PemsTaskCatalogItems','PemsEvidence','PemsTaskAuditLogs']){
      await q(`CREATE OR ALTER TRIGGER dbo.TR_ReplacementGuard_${table}
        ON dbo.${table} AFTER INSERT,UPDATE,DELETE AS
        BEGIN SET NOCOUNT ON;
          IF EXISTS(SELECT 1 FROM (SELECT TaskInstanceId FROM inserted UNION SELECT TaskInstanceId FROM deleted) x
            JOIN dbo.PemsTaskInstances i ON i.Id=x.TaskInstanceId WHERE i.ReplacementVersionId IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=x.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
            THROW 51703,'Replacement child writes require the authorized transaction.',1;
          ${['PemsEvidence','PemsTaskAuditLogs','PemsTaskBrands','PemsTaskCatalogItems'].includes(table)?`IF EXISTS(SELECT 1 FROM deleted d JOIN dbo.PemsTaskInstances i ON i.Id=d.TaskInstanceId WHERE i.ReplacementVersionId IS NOT NULL) THROW 51704,'Replacement evidence, audit and portfolio snapshots are immutable.',1;`:''}
        END;`);
    }
    await q(`CREATE OR ALTER TRIGGER dbo.TR_ReplacementGuard_Reviews ON dbo.PemsTaskReviews AFTER INSERT,UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM (SELECT TaskInstanceId FROM inserted UNION SELECT TaskInstanceId FROM deleted) x
          JOIN dbo.PemsTaskInstances i ON i.Id=x.TaskInstanceId WHERE i.ReplacementVersionId IS NOT NULL)
          THROW 51705,'Replacement review is not enabled in Phase 3.',1;
      END;`);
    for(const table of ['PemsReplacementSubmissions','PemsReplacementCommandReceipts']){
      await q(`CREATE OR ALTER TRIGGER dbo.TR_ReplacementImmutable_${table} ON dbo.${table} AFTER INSERT,UPDATE,DELETE AS
        BEGIN SET NOCOUNT ON;
          IF EXISTS(SELECT 1 FROM deleted) THROW 51706,'Replacement receipts are immutable.',1;
          IF EXISTS(SELECT 1 FROM inserted i WHERE NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=i.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
            THROW 51707,'Replacement receipt requires authorized transaction.',1;
        END;`);
    }
    await q(`CREATE OR ALTER TRIGGER dbo.TR_ReplacementImmutable_Blob ON dbo.PemsReplacementEvidenceBlobs AFTER INSERT,UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted) THROW 51708,'Evidence content is immutable.',1;
        IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsEvidence e ON e.Id=i.EvidenceId WHERE NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=e.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
          THROW 51709,'Evidence content requires authorized transaction.',1;
      END;`);
    await tx.commit();
  }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up};
