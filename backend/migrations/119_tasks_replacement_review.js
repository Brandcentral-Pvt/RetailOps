'use strict';
// Human execution decisions never update marketplace incidents or observations.
// All new receipts, review rows and invalidations commit with the canonical task.
async function up(pool,sql) {
  const tx=new sql.Transaction(pool);await tx.begin();
  try {
    const q=s=>tx.request().query(s);
    await q(`
      IF OBJECT_ID('dbo.PemsBbxSubmissionItems','U') IS NULL OR OBJECT_ID('dbo.PemsReplacementWriteGrants','U') IS NULL
        THROW 51900,'Tasks replacement migrations 117 and 118 are required.',1;
      IF COL_LENGTH('dbo.PemsTaskInstances','ReplacementReworkAfterRevision') IS NULL
        ALTER TABLE dbo.PemsTaskInstances ADD ReplacementReworkAfterRevision int NOT NULL DEFAULT 0 CHECK(ReplacementReworkAfterRevision>=0);
      IF COL_LENGTH('dbo.PemsTaskReviews','ReplacementSubmissionId') IS NULL BEGIN
        ALTER TABLE dbo.PemsTaskReviews ADD ReplacementSubmissionId varchar(50) NULL,ReplacementSubmissionRevision int NULL,
          ReplacementTaskRevision int NULL,ReplacementItemId varchar(50) NULL,ReplacementRequestId varchar(50) NULL,
          ReplacementCreatedAtUtc datetime2(3) NULL;
      END;
      IF OBJECT_ID('dbo.PemsReplacementOutbox','U') IS NULL BEGIN
        CREATE TABLE dbo.PemsReplacementOutbox(
          Id bigint IDENTITY(1,1) NOT NULL PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL,
          Revision int NOT NULL,EventType varchar(40) NOT NULL,RecipientId varchar(50) NOT NULL,
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          UNIQUE(TaskInstanceId,Revision,EventType,RecipientId),
          FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsTaskInstances(Id));
        CREATE INDEX IX_PemsReplacementOutbox_Recipient ON dbo.PemsReplacementOutbox(RecipientId,Id)
          INCLUDE(TaskInstanceId,Revision,EventType);
      END;
    `);
    await q(`
      IF NOT EXISTS(SELECT 1 FROM sys.foreign_keys WHERE name='FK_PemsReview_ReplacementSubmission')
        ALTER TABLE dbo.PemsTaskReviews ADD CONSTRAINT FK_PemsReview_ReplacementSubmission FOREIGN KEY(ReplacementSubmissionId) REFERENCES dbo.PemsReplacementSubmissions(Id);
      IF NOT EXISTS(SELECT 1 FROM sys.foreign_keys WHERE name='FK_PemsReview_ReplacementItem')
        ALTER TABLE dbo.PemsTaskReviews ADD CONSTRAINT FK_PemsReview_ReplacementItem FOREIGN KEY(ReplacementItemId) REFERENCES dbo.PemsTaskCatalogItems(Id);
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskReviews') AND name='UX_PemsReview_ReplacementFinal')
        CREATE UNIQUE INDEX UX_PemsReview_ReplacementFinal ON dbo.PemsTaskReviews(ReplacementSubmissionId)
          WHERE ReplacementSubmissionId IS NOT NULL AND ReplacementItemId IS NULL;
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskReviews') AND name='UX_PemsReview_ReplacementRequest')
        CREATE UNIQUE INDEX UX_PemsReview_ReplacementRequest ON dbo.PemsTaskReviews(TaskInstanceId,ReplacementRequestId)
          WHERE ReplacementRequestId IS NOT NULL;
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskReviews') AND name='IX_PemsReview_ReplacementItems')
        CREATE INDEX IX_PemsReview_ReplacementItems ON dbo.PemsTaskReviews(ReplacementSubmissionId,ReplacementItemId,ReplacementTaskRevision DESC)
          INCLUDE(Decision);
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
        IF EXISTS(SELECT 1 FROM deleted d JOIN inserted i ON i.Id=d.Id WHERE d.ReplacementVersionId IS NOT NULL AND i.Status<>d.Status AND (i.ReplacementRevision<>d.ReplacementRevision+1 OR NOT ((d.Status='DRAFT' AND i.Status='ASSIGNED') OR (d.Status='ASSIGNED' AND i.Status='ACCEPTED') OR (d.Status='ACCEPTED' AND i.Status='IN_PROGRESS') OR (d.Status='IN_PROGRESS' AND i.Status='SUBMITTED') OR (d.Status IN ('SUBMITTED','UNDER_REVIEW') AND i.Status IN ('UNDER_REVIEW','APPROVED','REWORK','REJECTED')) OR (d.Status IN ('REWORK','REJECTED') AND i.Status='IN_PROGRESS'))))
          THROW 51702, 'Invalid replacement execution transition.', 1;
        IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id
          WHERE d.ReplacementVersionId IS NULL AND i.ReplacementVersionId IS NOT NULL)
          THROW 51511, 'Existing tasks cannot be converted to replacement occurrences.', 1;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_ReplacementGuard_Reviews ON dbo.PemsTaskReviews AFTER INSERT,UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted d JOIN dbo.PemsTaskInstances t ON t.Id=d.TaskInstanceId WHERE t.ReplacementVersionId IS NOT NULL)
          THROW 51901,'Replacement reviews are immutable.',1;
        IF EXISTS(SELECT 1 FROM inserted r JOIN dbo.PemsTaskInstances t ON t.Id=r.TaskInstanceId
          LEFT JOIN dbo.PemsReplacementSubmissions s ON s.Id=r.ReplacementSubmissionId AND s.TaskInstanceId=r.TaskInstanceId
          LEFT JOIN dbo.PemsBbxSubmissionItems si ON si.SubmissionId=r.ReplacementSubmissionId AND si.TaskInstanceId=r.TaskInstanceId AND si.ItemId=r.ReplacementItemId
          WHERE t.ReplacementVersionId IS NOT NULL AND (
            s.Id IS NULL OR s.VersionId<>t.ReplacementVersionId OR r.ReplacementSubmissionRevision IS NULL OR r.ReplacementSubmissionRevision<>s.Revision
            OR r.ReplacementTaskRevision IS NULL OR r.ReplacementTaskRevision<>t.ReplacementRevision+1
            OR r.ReplacementRequestId IS NULL OR r.ReplacementCreatedAtUtc IS NULL
            OR r.ReviewerId IS NULL OR r.ReviewerId<>t.ReviewerId OR r.ReviewerId=t.AssignedTo
            OR t.Status NOT IN('SUBMITTED','UNDER_REVIEW')
            OR EXISTS(SELECT 1 FROM dbo.PemsReplacementSubmissions newer WHERE newer.TaskInstanceId=t.Id AND newer.Revision>s.Revision)
            OR (r.ReplacementItemId IS NULL AND r.Decision NOT IN('APPROVE','REWORK','REJECT'))
            OR (r.ReplacementItemId IS NOT NULL AND (si.ItemId IS NULL OR si.Outcome IN('WON','EXCLUDED') OR r.Decision NOT IN('ACCEPT_ITEM','RETURN_ITEM')))
            OR (r.Decision IN('REWORK','REJECT','RETURN_ITEM') AND LEN(LTRIM(RTRIM(ISNULL(r.Feedback,''))))=0)
            OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=r.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID())))
          THROW 51902,'Replacement review identity or transaction invalid.',1;
        IF EXISTS(SELECT 1 FROM inserted r JOIN dbo.PemsTaskInstances t ON t.Id=r.TaskInstanceId
          WHERE t.ReplacementVersionId IS NULL AND r.ReplacementSubmissionId IS NOT NULL)
          THROW 51903,'Historical reviews cannot use replacement submission identities.',1;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_ReplacementOutbox_Immutable ON dbo.PemsReplacementOutbox AFTER INSERT,UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted) THROW 51904,'Replacement invalidations are immutable.',1;
        IF EXISTS(SELECT 1 FROM inserted e JOIN dbo.PemsTaskInstances t ON t.Id=e.TaskInstanceId
          WHERE t.ReplacementVersionId IS NULL OR e.Revision<>t.ReplacementRevision
            OR e.RecipientId NOT IN(t.AssignedTo,t.ReviewerId)
            OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=e.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
          THROW 51905,'Replacement invalidation identity or transaction invalid.',1;
      END;`);
    await tx.commit();
  } catch(e) { await tx.rollback().catch(()=>{});throw e; }
}
module.exports={up};
