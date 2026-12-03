'use strict';

// R6.4 keeps legacy incident ownership and history intact. No closure,
// provider certification, backfill, or task scheduling occurs on migration.
const TABLES=Object.freeze(['PemsR6LegacyReconciliationReviews']);
const GUARDS=Object.freeze([
 ['PemsR6LegacyReconciliationReviews','TR_TasksControl_PemsR6LegacyReconciliationReviews'],
 ['PemsR6LegacyReconciliationReviews','TR_R6LegacyReviewImmutable'],
 ['PemsR6LegacyReconciliationReviews','TR_R6LegacyReviewIntegrity']
]);
async function up(pool,sql){
 const tx=new sql.Transaction(pool);
 await tx.begin();
 try{
  const q=statement=>tx.request().query(statement);
  await q(`
   IF OBJECT_ID(N'dbo.PemsR6ItemOutcomes',N'U') IS NULL
      OR OBJECT_ID(N'dbo.PemsR6TrustedStockProofs',N'U') IS NULL
      OR OBJECT_ID(N'dbo.OosIncidents',N'U') IS NULL
      OR OBJECT_ID(N'dbo.PemsReplacementWriteGrants',N'U') IS NULL
      THROW 52800,'R6.4 requires migrations 115-127 and the unchanged OOS system.',1;
   IF OBJECT_ID(N'dbo.PemsR6LegacyReconciliationReviews',N'U') IS NULL
   BEGIN
     CREATE TABLE dbo.PemsR6LegacyReconciliationReviews (
       Id varchar(50) NOT NULL PRIMARY KEY,
       TaskInstanceId varchar(50) NOT NULL,
       ItemId varchar(50) NOT NULL,
       IncidentId varchar(50) NOT NULL,
       SubmissionId varchar(50) NOT NULL,
       ProofId varchar(50) NULL,
       SnapshotHash char(64) NOT NULL CHECK(LEN(SnapshotHash)=64),
       RequestId varchar(50) NOT NULL,
       Decision varchar(22) NOT NULL CHECK(Decision IN(
         'ACKNOWLEDGED','HOLD','REQUEST_REFRESH')),
       Reason nvarchar(1200) NOT NULL CHECK(LEN(LTRIM(RTRIM(Reason)))>=12),
       DetailsJson nvarchar(max) NOT NULL CHECK(ISJSON(DetailsJson)=1
         AND DATALENGTH(DetailsJson)<=32768),
       ReviewedBy varchar(50) NOT NULL,
       ReviewedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
       CONSTRAINT FK_R6LegacyReview_Item FOREIGN KEY(TaskInstanceId,ItemId)
         REFERENCES dbo.PemsR6OosItems(TaskInstanceId,Id),
       CONSTRAINT FK_R6LegacyReview_Incident FOREIGN KEY(IncidentId)
         REFERENCES dbo.OosIncidents(Id),
       CONSTRAINT FK_R6LegacyReview_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
         REFERENCES dbo.PemsR6OosSubmissions(TaskInstanceId,Id),
       CONSTRAINT FK_R6LegacyReview_Proof FOREIGN KEY(ProofId)
         REFERENCES dbo.PemsR6TrustedStockProofs(Id),
       CONSTRAINT UQ_R6LegacyReview_Command UNIQUE(TaskInstanceId,ReviewedBy,RequestId)
     );
     CREATE INDEX IX_R6LegacyReview_TaskTime
       ON dbo.PemsR6LegacyReconciliationReviews(TaskInstanceId,ReviewedAtUtc DESC,Id DESC);
     CREATE INDEX IX_R6LegacyReview_ItemTime
       ON dbo.PemsR6LegacyReconciliationReviews(ItemId,ReviewedAtUtc DESC,Id DESC);
   END;
  `);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_TasksControl_PemsR6LegacyReconciliationReviews
    ON dbo.PemsR6LegacyReconciliationReviews AFTER INSERT,UPDATE,DELETE AS
    BEGIN
      SET NOCOUNT ON;
      IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN;
      IF NOT EXISTS(SELECT 1 FROM dbo.TasksRuntimeControl WITH(HOLDLOCK)
        WHERE ControlId=1 AND Mode IN('OPEN','DRAINING'))
        THROW 52002,'R6 reconciliation requires an active task runtime.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R6LegacyReviewImmutable
    ON dbo.PemsR6LegacyReconciliationReviews AFTER UPDATE,DELETE AS
    BEGIN
      SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM deleted)
        THROW 52810,'R6 source reviews are append only and cannot be overwritten.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R6LegacyReviewIntegrity
    ON dbo.PemsR6LegacyReconciliationReviews AFTER INSERT AS
    BEGIN
      SET NOCOUNT ON;
      IF EXISTS(
        SELECT 1 FROM inserted r
        LEFT JOIN dbo.PemsR6OosItems i ON i.Id=r.ItemId
          AND i.TaskInstanceId=r.TaskInstanceId AND i.LegacyIncidentId=r.IncidentId
        LEFT JOIN dbo.OosIncidents old ON old.Id=r.IncidentId
        LEFT JOIN dbo.PemsR6OosSubmissions s ON s.Id=r.SubmissionId
          AND s.TaskInstanceId=r.TaskInstanceId
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=r.TaskInstanceId
        LEFT JOIN dbo.PemsR6TrustedStockProofs p ON p.Id=r.ProofId
        LEFT JOIN dbo.PemsR6VerificationJobs j ON j.Id=p.JobId
        WHERE i.Id IS NULL OR old.Id IS NULL OR s.Id IS NULL OR t.Id IS NULL
          OR old.SellerId<>i.SellerId OR old.Channel<>i.Marketplace
          OR old.AsinCode<>i.AsinCode OR s.VersionId<>t.ReplacementVersionId
          OR t.Status NOT IN('SUBMITTED','APPROVED')
          OR t.ReviewerId<>r.ReviewedBy OR t.AssignedTo=r.ReviewedBy
          OR (r.Decision='ACKNOWLEDGED' AND
             (p.Id IS NULL OR j.Id IS NULL OR j.ItemId<>i.Id
               OR j.SubmissionId<>r.SubmissionId OR j.TaskInstanceId<>t.Id
               OR j.State<>'RECOVERED'))
          OR (r.ProofId IS NOT NULL AND
             (p.Id IS NULL OR j.Id IS NULL OR j.ItemId<>i.Id
               OR j.SubmissionId<>r.SubmissionId OR j.TaskInstanceId<>t.Id))
          OR NOT EXISTS(
            SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=r.TaskInstanceId
              AND g.TransactionId=CURRENT_TRANSACTION_ID())
      )
      THROW 52811,'R6 reconciliation review requires exact source, incident, independent reviewer and task grant.',1;
    END;`);
  await tx.commit();
 }catch(error){await tx.rollback().catch(()=>{});throw error;}
}
module.exports={up,TABLES,GUARDS};
