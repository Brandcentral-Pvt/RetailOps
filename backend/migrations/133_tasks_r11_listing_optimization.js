'use strict';
const TABLES=Object.freeze(['PemsR11ListingPolicies','PemsR11Batches','PemsR11Rows','PemsR11Reports','PemsR11Events','PemsR11Submissions','PemsR11Reviews']);
const IMMUTABLE=TABLES;
const GUARDS=[['PemsR11Batches','TR_R11Batch'],['PemsR11Rows','TR_R11Row'],['PemsR11Events','TR_R11Event'],['PemsR11Reports','TR_R11Report'],['PemsR11Submissions','TR_R11Submission'],['PemsR11Reviews','TR_R11Review']];
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
 const q=s=>tx.request().query(s);
 await q(`
 IF OBJECT_ID('dbo.PemsR10Lines','U') IS NULL THROW 53300,'R11 requires R10 migration.',1;
 IF OBJECT_ID('dbo.PemsR11ListingPolicies','U') IS NULL CREATE TABLE dbo.PemsR11ListingPolicies(
 VersionId varchar(50) PRIMARY KEY REFERENCES dbo.PemsTaskTemplateVersions(Id),ConfigJson nvarchar(max) NOT NULL CHECK(ISJSON(ConfigJson)=1),ConfigHash char(64) NOT NULL,PublishedBy varchar(50) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 IF OBJECT_ID('dbo.PemsR11Batches','U') IS NULL CREATE TABLE dbo.PemsR11Batches(
 Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
 SellerId varchar(50) NOT NULL,Marketplace varchar(50) NOT NULL,SourceAccountId nvarchar(100) COLLATE Latin1_General_100_BIN2 NOT NULL,
 ProfileKey varchar(50) NOT NULL CHECK(ProfileKey IN('LISTING_MANUAL','LISTING_BULK')),
 SourceHash char(64) NOT NULL,DiffHash char(64) NOT NULL,BatchJson nvarchar(max) NOT NULL CHECK(ISJSON(BatchJson)=1 AND DATALENGTH(BatchJson)<=900000),
 SourceText nvarchar(max) NULL,CorrectionOf varchar(50) NULL REFERENCES dbo.PemsR11Batches(Id),CreatedBy varchar(50) NOT NULL,TaskRevision int NOT NULL,
 CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),CONSTRAINT UQ_R11BatchTaskRevision UNIQUE(TaskInstanceId,TaskRevision));
 IF OBJECT_ID('dbo.PemsR11Rows','U') IS NULL CREATE TABLE dbo.PemsR11Rows(
 Id varchar(50) PRIMARY KEY REFERENCES dbo.PemsTaskBusinessItems(Id),BatchId varchar(50) NOT NULL REFERENCES dbo.PemsR11Batches(Id),TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
 SellerId varchar(50) NOT NULL,Marketplace varchar(50) NOT NULL,CatalogId varchar(50) NOT NULL,AsinCode nvarchar(10) NOT NULL,SKU nvarchar(150) COLLATE Latin1_General_100_BIN2 NOT NULL,RowNo int NOT NULL CHECK(RowNo BETWEEN 1 AND 50),CreatedBy varchar(50) NOT NULL,
 CONSTRAINT UQ_R11Row UNIQUE(BatchId,RowNo),CONSTRAINT UQ_R11Catalog UNIQUE(BatchId,CatalogId));
IF OBJECT_ID('dbo.PemsR11Reports','U') IS NULL CREATE TABLE dbo.PemsR11Reports(
  Id varchar(50) PRIMARY KEY,BatchId varchar(50) NOT NULL REFERENCES dbo.PemsR11Batches(Id),TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
  SourceHash char(64) NOT NULL,ReportReceipt nvarchar(250) COLLATE Latin1_General_100_BIN2 NOT NULL,SubmissionReceipt nvarchar(250) COLLATE Latin1_General_100_BIN2 NOT NULL,
  SourceText nvarchar(max) NOT NULL,OccurredAtUtc datetime2(3) NOT NULL,[RowCount] int NOT NULL CHECK([RowCount] BETWEEN 1 AND 50),ActorId varchar(50) NOT NULL,TaskRevision int NOT NULL,
  CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),CONSTRAINT UQ_R11ReportReceipt UNIQUE(BatchId,ReportReceipt),CONSTRAINT UQ_R11ReportHash UNIQUE(BatchId,SourceHash));
 IF OBJECT_ID('dbo.PemsR11Events','U') IS NULL CREATE TABLE dbo.PemsR11Events(
 Id varchar(50) PRIMARY KEY,BatchId varchar(50) NOT NULL REFERENCES dbo.PemsR11Batches(Id),TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
 EventKind varchar(30) NOT NULL,RowNo int NULL,ReportId varchar(50) NULL REFERENCES dbo.PemsR11Reports(Id),EventJson nvarchar(max) NOT NULL CHECK(ISJSON(EventJson)=1),
 ReceiptHash char(64) NOT NULL,ActorId varchar(50) NOT NULL,TaskRevision int NOT NULL,
 SequenceNo bigint IDENTITY(1,1) UNIQUE,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT UQ_R11EventReceipt UNIQUE(BatchId,ReceiptHash));
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR11Events') AND name='IX_R11EventBatch') CREATE INDEX IX_R11EventBatch ON dbo.PemsR11Events(BatchId,SequenceNo);
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR11Batches') AND name='IX_R11TaskBatch') CREATE INDEX IX_R11TaskBatch ON dbo.PemsR11Batches(TaskInstanceId,TaskRevision);
    IF OBJECT_ID('dbo.PemsR11Submissions','U') IS NULL
      CREATE TABLE dbo.PemsR11Submissions(
        Id varchar(50) NOT NULL PRIMARY KEY,
        TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
        VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
        TaskRevision int NOT NULL CHECK(TaskRevision>0),
        SnapshotJson nvarchar(max) NOT NULL CHECK(ISJSON(SnapshotJson)=1 AND DATALENGTH(SnapshotJson)<=524288),
        SnapshotHash char(64) NOT NULL CHECK(LEN(SnapshotHash)=64),
        SubmittedBy varchar(50) NOT NULL,
        SubmittedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R11Submission_TaskRevision UNIQUE(TaskInstanceId,TaskRevision),
        CONSTRAINT UQ_R11Submission_TaskId UNIQUE(TaskInstanceId,Id)
      );
    IF OBJECT_ID('dbo.PemsR11Reviews','U') IS NULL
      CREATE TABLE dbo.PemsR11Reviews(
        Id varchar(50) NOT NULL PRIMARY KEY,
        TaskInstanceId varchar(50) NOT NULL,
        SubmissionId varchar(50) NOT NULL,
        TaskRevision int NOT NULL,
        ReviewerId varchar(50) NOT NULL,
        Decision varchar(20) NOT NULL CHECK(Decision IN('APPROVE_WORK','RETURN_REWORK')),
        Feedback nvarchar(1500) NULL,
        ReviewedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R11Review_Submission UNIQUE(SubmissionId),
        CONSTRAINT FK_R11Review_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
          REFERENCES dbo.PemsR11Submissions(TaskInstanceId,Id)
      );
  `);


  await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskCanonicalVersion
      ON dbo.PemsTaskTemplateVersions AFTER INSERT,UPDATE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=i.TemplateId
          WHERE d.Id IS NULL AND i.ContractSchemaVersion IS NULL)
          THROW 52102,'Profile-bound templates require a canonical contract version.',1;
        IF EXISTS(SELECT 1 FROM inserted i
          WHERE i.ContractSchemaVersion IS NOT NULL AND i.Status<>'DRAFT'
            AND NOT ((i.Status='PUBLISHED' AND i.ProfileKey='MANAGEMENT_REQUEST'
              AND JSON_VALUE(i.PolicyJson,'$.schedule.frequency')='MANUAL'
              AND JSON_VALUE(i.PolicyJson,'$.review.mode')='HUMAN'
              AND JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NOT NULL
              AND JSON_VALUE(i.PolicyJson,'$.completion.mode')='DELIVERABLES'
              AND JSON_VALUE(i.PolicyJson,'$.assignment.strategy')='EXPLICIT'
              AND JSON_VALUE(i.PolicyJson,'$.completion.criteria') IS NOT NULL)
              OR (i.Status='PUBLISHED' AND i.ProfileKey='BUY_BOX_RECOVERY'
              AND JSON_VALUE(i.PolicyJson,'$.review.mode')='SYSTEM_FIRST'
              AND JSON_VALUE(i.PolicyJson,'$.completion.mode')='VERIFIED_RECOVERY'
              AND TRY_CONVERT(int,JSON_VALUE(i.PolicyJson,'$.sources.maxAgeMinutes')) BETWEEN 5 AND 1440)
              OR (i.Status='PUBLISHED' AND i.ProfileKey='OOS_REPLENISHMENT'
              AND JSON_VALUE(i.PolicyJson,'$.schedule.frequency')='MANUAL'
              AND JSON_VALUE(i.PolicyJson,'$.review.mode')='HUMAN'
              AND JSON_VALUE(i.PolicyJson,'$.completion.mode')='MONITORING_DISPOSITION'
              AND JSON_VALUE(i.PolicyJson,'$.assignment.strategy')='EXPLICIT'
              AND JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NOT NULL)
              OR (i.Status='PUBLISHED' AND i.ProfileKey='ASP_RECONCILIATION'
                AND JSON_VALUE(i.PolicyJson,'$.schedule.frequency')='MANUAL'
                AND JSON_VALUE(i.PolicyJson,'$.review.mode')='HUMAN'
                AND JSON_VALUE(i.PolicyJson,'$.completion.mode')='MONITORING_DISPOSITION'
                AND JSON_VALUE(i.PolicyJson,'$.assignment.strategy')='EXPLICIT'
                AND JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NOT NULL)
              OR (i.Status='PUBLISHED' AND i.ProfileKey IN('SUPPORT_CASES','SELLER_COMMUNICATION')
                AND JSON_VALUE(i.PolicyJson,'$.schedule.frequency')='MANUAL'
                AND JSON_VALUE(i.PolicyJson,'$.review.mode')='HUMAN'
                AND JSON_VALUE(i.PolicyJson,'$.completion.mode')='MONITORING_DISPOSITION'
                AND JSON_VALUE(i.PolicyJson,'$.assignment.strategy')='EXPLICIT'
                AND JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NOT NULL)
              OR (i.Status='PUBLISHED' AND i.ProfileKey IN('DF_ORDER_OPERATIONS','PO_LIFECYCLE','LISTING_MANUAL','LISTING_BULK')
                AND JSON_VALUE(i.PolicyJson,'$.schedule.frequency')='MANUAL'
                AND JSON_VALUE(i.PolicyJson,'$.assignment.strategy')='EXPLICIT'
                AND JSON_VALUE(i.PolicyJson,'$.review.mode')='HUMAN'
                AND JSON_VALUE(i.PolicyJson,'$.completion.mode')='MONITORING_DISPOSITION'
                AND JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NOT NULL)))
          THROW 52103,'Only reviewed R4-R11 profiles may publish.',1;
        IF EXISTS(SELECT 1 FROM inserted i WHERE i.ProfileKey IN('LISTING_MANUAL','LISTING_BULK') AND i.Status='PUBLISHED' AND NOT EXISTS(SELECT 1 FROM dbo.PemsR11ListingPolicies p WHERE p.VersionId=i.Id)) THROW 53301,'Listing publication requires reviewed immutable policy.',1;
        IF EXISTS(SELECT 1 FROM inserted i WHERE i.ProfileKey='PO_LIFECYCLE' AND i.Status='PUBLISHED' AND NOT EXISTS(SELECT 1 FROM dbo.PemsR10PoPolicies p WHERE p.VersionId=i.Id)) THROW 53208,'PO publication requires reviewed immutable policy.',1;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          WHERE i.ContractSchemaVersion=1 AND i.Status='PUBLISHED'
            AND (d.Id IS NULL OR d.Status<>'PUBLISHED')
            AND NOT EXISTS(SELECT 1 FROM dbo.TasksRuntimeControl WHERE ControlId=1 AND Mode='OPEN'))
          THROW 52001,'Canonical publication is paused.',1;
        IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id
          WHERE (i.ContractSchemaVersion IS NOT NULL OR d.ContractSchemaVersion IS NOT NULL)
            AND (i.ContractSchemaVersion IS NULL OR i.Revision<>d.Revision+1
              OR ISNULL(i.ProfileKey,'')<>ISNULL(d.ProfileKey,'')))
          THROW 52104,'Canonical version edits require the next revision and same profile.',1;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          WHERE d.Id IS NULL AND i.ContractSchemaVersion IS NOT NULL AND i.Revision<>0)
          THROW 52104,'A canonical draft starts at revision zero.',1;
      END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskCanonicalInstance_NoAdmission
      ON dbo.PemsTaskInstances AFTER INSERT AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i
          JOIN dbo.PemsTaskTemplateProfiles p WITH(HOLDLOCK) ON p.TemplateId=i.TemplateId
          LEFT JOIN dbo.PemsTaskTemplateVersions v ON v.Id=i.ReplacementVersionId AND v.TemplateId=i.TemplateId
          WHERE p.ProfileKey NOT IN('MANAGEMENT_REQUEST','BUY_BOX_RECOVERY','OOS_REPLENISHMENT','ASP_RECONCILIATION','SUPPORT_CASES','SELLER_COMMUNICATION','DF_ORDER_OPERATIONS','PO_LIFECYCLE','LISTING_MANUAL','LISTING_BULK')
            OR v.Id IS NULL OR v.Status<>'PUBLISHED' OR v.ContractSchemaVersion<>1
            OR v.ProfileKey<>p.ProfileKey OR i.Status<>'DRAFT'
            OR (p.ProfileKey='MANAGEMENT_REQUEST' AND
              ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>'MANAGEMENT_REQUEST_V1')
            OR (p.ProfileKey='BUY_BOX_RECOVERY' AND
              ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>'BUY_BOX_RECOVERY_V1')
            OR (p.ProfileKey='OOS_REPLENISHMENT' AND
              ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>'OOS_REPLENISHMENT_V1')
            OR (p.ProfileKey='ASP_RECONCILIATION' AND
              ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>'ASP_RECONCILIATION_V1')
            OR (p.ProfileKey='SUPPORT_CASES' AND
              ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>'SUPPORT_CASES_V1')
            OR (p.ProfileKey='SELLER_COMMUNICATION' AND
              ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>'SELLER_COMMUNICATION_V1')
            OR (p.ProfileKey='DF_ORDER_OPERATIONS' AND
              ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>'DF_ORDER_OPERATIONS_V1')
            OR (p.ProfileKey='PO_LIFECYCLE' AND (ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>'PO_LIFECYCLE_V1' OR NOT EXISTS(SELECT 1 FROM dbo.PemsR10PoPolicies po WHERE po.VersionId=v.Id)))
            OR (p.ProfileKey IN('LISTING_MANUAL','LISTING_BULK') AND (ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>CASE WHEN p.ProfileKey='LISTING_MANUAL' THEN 'LISTING_CHANGE_V1' ELSE 'LISTING_BATCH_V1' END OR NOT EXISTS(SELECT 1 FROM dbo.PemsR11ListingPolicies lp WHERE lp.VersionId=v.Id)))
            OR NOT EXISTS(SELECT 1 FROM dbo.PemsR4AdmissionGrants g
              WHERE g.TransactionId=CURRENT_TRANSACTION_ID()
                AND g.TemplateId=i.TemplateId AND g.VersionId=i.ReplacementVersionId))
          THROW 52111,'Canonical task requires a pinned approved renderer and transaction grant.',1;
      END;`);


 for(const table of TABLES){
 await q('CREATE OR ALTER TRIGGER dbo.TR_TasksControl_'+table+' ON dbo.'+table+" AFTER INSERT,UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF NOT EXISTS(SELECT 1 FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1 AND Mode IN('OPEN','DRAINING')) THROW 52002,'R11 runtime paused.',1; END;");
 await q('CREATE OR ALTER TRIGGER dbo.TR_R11Immutable_'+table+' ON dbo.'+table+" AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 53302,'Listing evidence is append-only.',1; END;");
 }
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R11Batch ON dbo.PemsR11Batches AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted b JOIN dbo.PemsTaskInstances t ON t.Id=b.TaskInstanceId JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId
 LEFT JOIN dbo.PemsR11ListingPolicies p ON p.VersionId=v.Id LEFT JOIN dbo.PemsR11Batches prior ON prior.Id=b.CorrectionOf
 LEFT JOIN dbo.Sellers s ON s.Id=b.SellerId
 WHERE p.VersionId IS NULL OR b.VersionId<>v.Id OR b.ProfileKey<>v.ProfileKey OR t.Status<>'IN_PROGRESS' OR t.AssignedTo<>b.CreatedBy OR t.ReplacementRevision+1<>b.TaskRevision
 OR s.Id IS NULL OR s.IsActive=0 OR s.Marketplace<>b.Marketplace OR (b.CorrectionOf IS NOT NULL AND (prior.TaskInstanceId<>b.TaskInstanceId OR prior.SellerId<>b.SellerId OR prior.Marketplace<>b.Marketplace OR prior.SourceAccountId<>b.SourceAccountId))
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands x WHERE x.TaskInstanceId=t.Id AND x.SellerId=b.SellerId AND x.MarketplaceSnapshot=b.Marketplace)
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53303,'Listing batch requires exact assigned seller and canonical grant.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R11Row ON dbo.PemsR11Rows AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted r JOIN dbo.PemsR11Batches b ON b.Id=r.BatchId
 JOIN dbo.PemsTaskInstances t ON t.Id=r.TaskInstanceId LEFT JOIN dbo.PemsTaskBusinessItems x ON x.Id=r.Id AND x.TaskInstanceId=t.Id AND x.Kind='CONTENT_CHANGE'
 LEFT JOIN dbo.Asins a ON a.Id=r.CatalogId AND a.SellerId=r.SellerId AND a.AsinCode COLLATE Latin1_General_100_BIN2=r.AsinCode COLLATE Latin1_General_100_BIN2 AND a.Sku COLLATE Latin1_General_100_BIN2=r.SKU
 WHERE x.Id IS NULL OR x.SellerId<>r.SellerId OR x.Marketplace<>r.Marketplace OR x.SourceAccountId COLLATE Latin1_General_100_BIN2<>b.SourceAccountId OR b.TaskInstanceId<>r.TaskInstanceId OR b.SellerId<>r.SellerId OR b.Marketplace<>r.Marketplace OR a.Id IS NULL OR a.Status<>'Active'
 OR t.AssignedTo<>r.CreatedBy OR t.Status<>'IN_PROGRESS'
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53304,'Listing row requires exact active seller catalog, SKU and scoped item.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R11Report ON dbo.PemsR11Reports AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted r JOIN dbo.PemsR11Batches b ON b.Id=r.BatchId JOIN dbo.PemsTaskInstances t ON t.Id=r.TaskInstanceId
 WHERE b.TaskInstanceId<>t.Id OR b.ProfileKey<>'LISTING_BULK' OR t.Status<>'IN_PROGRESS' OR t.AssignedTo<>r.ActorId OR t.ReplacementRevision+1<>r.TaskRevision
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsR11Events e WHERE e.BatchId=b.Id AND e.EventKind='SUBMITTED_EXTERNAL' AND JSON_VALUE(e.EventJson,'$.externalReceipt') COLLATE Latin1_General_100_BIN2=r.SubmissionReceipt)
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53306,'Processing report must match the exact submitted bulk batch and assigned worker.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R11Event ON dbo.PemsR11Events AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted e JOIN dbo.PemsR11Batches b ON b.Id=e.BatchId JOIN dbo.PemsTaskInstances t ON t.Id=e.TaskInstanceId
 WHERE b.TaskInstanceId<>t.Id OR t.Status<>'IN_PROGRESS' OR t.ReplacementRevision+1<>e.TaskRevision OR JSON_VALUE(e.EventJson,'$.kind')<>e.EventKind
 OR e.EventKind NOT IN('APPROVE_DIFF','RETURN_DIFF','SUBMITTED_EXTERNAL','PROCESSING_RESULT','OBSERVE','FOLLOW_UP')
 OR (e.EventKind IN('APPROVE_DIFF','RETURN_DIFF') AND (e.ActorId<>t.ReviewerId OR e.ActorId=t.AssignedTo OR JSON_VALUE(e.EventJson,'$.snapshotHash')<>b.DiffHash))
 OR (e.EventKind NOT IN('APPROVE_DIFF','RETURN_DIFF') AND (e.ActorId<>t.AssignedTo OR NULLIF(JSON_VALUE(e.EventJson,'$.externalReceipt'),'') IS NULL))
 OR (e.ReportId IS NOT NULL AND (e.EventKind<>'PROCESSING_RESULT' OR NOT EXISTS(SELECT 1 FROM dbo.PemsR11Reports r WHERE r.Id=e.ReportId AND r.BatchId=e.BatchId AND r.TaskInstanceId=e.TaskInstanceId AND r.TaskRevision=e.TaskRevision)))
 OR (e.EventKind IN('PROCESSING_RESULT','OBSERVE','FOLLOW_UP') AND NOT EXISTS(SELECT 1 FROM dbo.PemsR11Rows r WHERE r.BatchId=b.Id AND r.RowNo=e.RowNo))
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53305,'Listing event needs correct independent reviewer or worker and exact row grant.',1; END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R11Submission
    ON dbo.PemsR11Submissions AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted s
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=s.TaskInstanceId
        WHERE t.Id IS NULL OR t.Status<>'SUBMITTED'
          OR t.AssignedTo<>s.SubmittedBy
          OR t.ReplacementVersionId<>s.VersionId
          OR t.ReplacementRevision<>s.TaskRevision
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=s.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53116,'Listing work submission must seal exact task and current source facts.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R11Review
    ON dbo.PemsR11Reviews AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted r
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=r.TaskInstanceId
        WHERE t.Id IS NULL OR t.Status NOT IN('APPROVED','REWORK')
          OR t.ReviewerId<>r.ReviewerId OR t.AssignedTo=r.ReviewerId
          OR t.ReplacementRevision<>r.TaskRevision
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=r.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53117,'Listing work acceptance requires the current independent reviewer.',1;
    END;`);


 await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,TABLES,IMMUTABLE,GUARDS};
