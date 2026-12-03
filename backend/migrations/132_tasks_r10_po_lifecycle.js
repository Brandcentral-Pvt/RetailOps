'use strict';
const TABLES=Object.freeze(['PemsR10PoPolicies','PemsR10Lines','PemsR10TaskBindings','PemsR10Events','PemsR10ImportBatches','PemsR10Followups','PemsR10FollowupBindings','PemsR10FollowupEvents','PemsR10Submissions','PemsR10Reviews']);
const IMMUTABLE=TABLES;
const GUARDS=[['PemsR10TaskBindings','TR_R10Binding'],['PemsR10Events','TR_R10Event'],['PemsR10Submissions','TR_R10Submission'],['PemsR10Reviews','TR_R10Review'],['PemsR10Lines','TR_R10LineIdentity'],['PemsR10ImportBatches','TR_R10ImportBatch'],['PemsR10FollowupBindings','TR_R10FollowupBinding'],['PemsR10FollowupEvents','TR_R10FollowupEvent'],['PemsR10Followups','TR_R10FollowupIdentity']];
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
 const q=s=>tx.request().query(s);
 await q(`
 IF OBJECT_ID('dbo.PemsR9Orders','U') IS NULL THROW 53200,'R10 requires R9 migration.',1;
 IF OBJECT_ID('dbo.PemsR10PoPolicies','U') IS NULL
 CREATE TABLE dbo.PemsR10PoPolicies(
 VersionId varchar(50) PRIMARY KEY REFERENCES dbo.PemsTaskTemplateVersions(Id),
 ConfigJson nvarchar(max) NOT NULL CHECK(ISJSON(ConfigJson)=1),
 ConfigHash char(64) NOT NULL,PublishedBy varchar(50) NOT NULL,
 CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 IF OBJECT_ID('dbo.PemsR10Lines','U') IS NULL
 CREATE TABLE dbo.PemsR10Lines(
 Id varchar(50) PRIMARY KEY, SellerId varchar(50) NOT NULL,
 Marketplace varchar(50) NOT NULL, SourceAccountId nvarchar(100) COLLATE Latin1_General_100_BIN2 NOT NULL,
 ExternalPoId nvarchar(120) COLLATE Latin1_General_100_BIN2 NOT NULL,
 ExternalLineId nvarchar(120) COLLATE Latin1_General_100_BIN2 NOT NULL,
 CatalogId varchar(50) NOT NULL,AsinCode nvarchar(30) NOT NULL,FCCode nvarchar(24) NOT NULL,
 IdentityHash char(64) NOT NULL UNIQUE,LineJson nvarchar(max) NOT NULL CHECK(ISJSON(LineJson)=1),
 CreatedBy varchar(50) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT UQ_R10Line UNIQUE(SellerId,Marketplace,SourceAccountId,ExternalPoId,ExternalLineId));
 IF OBJECT_ID('dbo.PemsR10TaskBindings','U') IS NULL
 CREATE TABLE dbo.PemsR10TaskBindings(
 Id varchar(50) PRIMARY KEY REFERENCES dbo.PemsTaskBusinessItems(Id),
 TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
 LineId varchar(50) NOT NULL REFERENCES dbo.PemsR10Lines(Id),SellerId varchar(50) NOT NULL,
 Marketplace varchar(50) NOT NULL,CreatedBy varchar(50) NOT NULL,
 CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT UQ_R10Binding UNIQUE(TaskInstanceId,LineId));
 IF OBJECT_ID('dbo.PemsR10Events','U') IS NULL
 CREATE TABLE dbo.PemsR10Events(
 Id varchar(50) PRIMARY KEY, LineId varchar(50) NOT NULL REFERENCES dbo.PemsR10Lines(Id),
 TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
 EventKind varchar(40) NOT NULL,EventJson nvarchar(max) NOT NULL CHECK(ISJSON(EventJson)=1),
 ReceiptHash char(64) NOT NULL,ActorId varchar(50) NOT NULL,
 TaskRevision int NOT NULL,OccurredAtUtc datetime2(3) NOT NULL,
 SequenceNo bigint IDENTITY(1,1) NOT NULL UNIQUE,RecordedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT UQ_R10EventReceipt UNIQUE(LineId,ReceiptHash));
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR10Events') AND name='IX_R10EventLine')
 CREATE INDEX IX_R10EventLine ON dbo.PemsR10Events(LineId,SequenceNo);
 IF OBJECT_ID('dbo.PemsR10ImportBatches','U') IS NULL
 CREATE TABLE dbo.PemsR10ImportBatches(
 Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
 ActorId varchar(50) NOT NULL,TaskRevision int NOT NULL,
 ResultJson nvarchar(max) NOT NULL CHECK(ISJSON(ResultJson)=1),
 CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT UQ_R10ImportBatch UNIQUE(TaskInstanceId,TaskRevision));
 IF OBJECT_ID('dbo.PemsR10Followups','U') IS NULL
 CREATE TABLE dbo.PemsR10Followups(
 Id varchar(50) PRIMARY KEY,SellerId varchar(50) NOT NULL,Marketplace varchar(50) NOT NULL,
 RequestKind varchar(20) NOT NULL CHECK(RequestKind IN('MANUAL_PO','IMPORT_ROW')),
 IdentityHash char(64) NOT NULL UNIQUE,RequestJson nvarchar(max) NOT NULL CHECK(ISJSON(RequestJson)=1),
 CreatedBy varchar(50) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 IF OBJECT_ID('dbo.PemsR10FollowupBindings','U') IS NULL
 CREATE TABLE dbo.PemsR10FollowupBindings(
 TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
 FollowupId varchar(50) NOT NULL REFERENCES dbo.PemsR10Followups(Id),CreatedBy varchar(50) NOT NULL,
 CONSTRAINT PK_R10FollowupBinding PRIMARY KEY(TaskInstanceId,FollowupId));
 IF OBJECT_ID('dbo.PemsR10FollowupEvents','U') IS NULL
 CREATE TABLE dbo.PemsR10FollowupEvents(
 Id varchar(50) PRIMARY KEY,FollowupId varchar(50) NOT NULL REFERENCES dbo.PemsR10Followups(Id),
 TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
 EventJson nvarchar(max) NOT NULL CHECK(ISJSON(EventJson)=1),ActorId varchar(50) NOT NULL,
 TaskRevision int NOT NULL,SequenceNo bigint IDENTITY(1,1) NOT NULL UNIQUE,
 ReceiptHash char(64) NOT NULL,CONSTRAINT UQ_R10FollowupReceipt UNIQUE(FollowupId,ReceiptHash));
    IF OBJECT_ID('dbo.PemsR10Submissions','U') IS NULL
      CREATE TABLE dbo.PemsR10Submissions(
        Id varchar(50) NOT NULL PRIMARY KEY,
        TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
        VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
        TaskRevision int NOT NULL CHECK(TaskRevision>0),
        SnapshotJson nvarchar(max) NOT NULL CHECK(ISJSON(SnapshotJson)=1 AND DATALENGTH(SnapshotJson)<=524288),
        SnapshotHash char(64) NOT NULL CHECK(LEN(SnapshotHash)=64),
        SubmittedBy varchar(50) NOT NULL,
        SubmittedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R10Submission_TaskRevision UNIQUE(TaskInstanceId,TaskRevision),
        CONSTRAINT UQ_R10Submission_TaskId UNIQUE(TaskInstanceId,Id)
      );
    IF OBJECT_ID('dbo.PemsR10Reviews','U') IS NULL
      CREATE TABLE dbo.PemsR10Reviews(
        Id varchar(50) NOT NULL PRIMARY KEY,
        TaskInstanceId varchar(50) NOT NULL,
        SubmissionId varchar(50) NOT NULL,
        TaskRevision int NOT NULL,
        ReviewerId varchar(50) NOT NULL,
        Decision varchar(20) NOT NULL CHECK(Decision IN('APPROVE_WORK','RETURN_REWORK')),
        Feedback nvarchar(1500) NULL,
        ReviewedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R10Review_Submission UNIQUE(SubmissionId),
        CONSTRAINT FK_R10Review_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
          REFERENCES dbo.PemsR10Submissions(TaskInstanceId,Id)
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
              OR (i.Status='PUBLISHED' AND i.ProfileKey IN('DF_ORDER_OPERATIONS','PO_LIFECYCLE')
                AND JSON_VALUE(i.PolicyJson,'$.schedule.frequency')='MANUAL'
                AND JSON_VALUE(i.PolicyJson,'$.assignment.strategy')='EXPLICIT'
                AND JSON_VALUE(i.PolicyJson,'$.review.mode')='HUMAN'
                AND JSON_VALUE(i.PolicyJson,'$.completion.mode')='MONITORING_DISPOSITION'
                AND JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NOT NULL)))
          THROW 52103,'Only reviewed R4-R10 profiles may publish.',1;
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
          WHERE p.ProfileKey NOT IN('MANAGEMENT_REQUEST','BUY_BOX_RECOVERY','OOS_REPLENISHMENT','ASP_RECONCILIATION','SUPPORT_CASES','SELLER_COMMUNICATION','DF_ORDER_OPERATIONS','PO_LIFECYCLE')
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
            OR NOT EXISTS(SELECT 1 FROM dbo.PemsR4AdmissionGrants g
              WHERE g.TransactionId=CURRENT_TRANSACTION_ID()
                AND g.TemplateId=i.TemplateId AND g.VersionId=i.ReplacementVersionId))
          THROW 52111,'Canonical task requires a pinned approved renderer and transaction grant.',1;
      END;`);

 for(const table of TABLES){
 await q('CREATE OR ALTER TRIGGER dbo.TR_TasksControl_'+table+' ON dbo.'+table+
 ' AFTER INSERT,UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF NOT EXISTS(SELECT 1 FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1 AND Mode IN('+"'OPEN','DRAINING'"+')) THROW 52002,\'R10 runtime is paused.\',1; END;');
 await q('CREATE OR ALTER TRIGGER dbo.TR_R10Immutable_'+table+' ON dbo.'+table+
 ' AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 53201,\'R10 evidence is append-only.\',1; END;');
 }
await q(`CREATE OR ALTER TRIGGER dbo.TR_R10LineIdentity ON dbo.PemsR10Lines AFTER INSERT AS
BEGIN SET NOCOUNT ON;
IF EXISTS(SELECT 1 FROM inserted l LEFT JOIN dbo.Sellers s ON s.Id=l.SellerId
LEFT JOIN dbo.Asins a ON a.Id=l.CatalogId AND a.SellerId=l.SellerId AND a.AsinCode COLLATE Latin1_General_100_BIN2 = l.AsinCode
WHERE s.Id IS NULL OR s.IsActive=0 OR s.Marketplace<>l.Marketplace OR a.Id IS NULL OR a.Status<>'Active'
OR JSON_VALUE(l.LineJson,'$.sellerId')<>l.SellerId OR JSON_VALUE(l.LineJson,'$.externalPoId') COLLATE Latin1_General_100_BIN2 <> l.ExternalPoId
OR JSON_VALUE(l.LineJson,'$.externalLineId') COLLATE Latin1_General_100_BIN2 <> l.ExternalLineId
OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g JOIN dbo.PemsTaskInstances t ON t.Id=g.TaskInstanceId JOIN dbo.PemsR10PoPolicies p ON p.VersionId=t.ReplacementVersionId JOIN dbo.PemsTaskBrands b ON b.TaskInstanceId=t.Id AND b.SellerId=l.SellerId AND b.MarketplaceSnapshot=l.Marketplace WHERE g.TransactionId=CURRENT_TRANSACTION_ID() AND t.AssignedTo=l.CreatedBy AND t.Status='IN_PROGRESS'))
THROW 53204,'PO lines require exact active seller catalog identity.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R10ImportBatch ON dbo.PemsR10ImportBatches AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted b JOIN dbo.PemsTaskInstances t ON t.Id=b.TaskInstanceId
 WHERE t.AssignedTo<>b.ActorId OR t.Status<>'IN_PROGRESS' OR t.ReplacementRevision+1<>b.TaskRevision
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53205,'PO import results require current assigned worker and transaction grant.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R10FollowupIdentity ON dbo.PemsR10Followups AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted f LEFT JOIN dbo.Sellers s ON s.Id=f.SellerId
 WHERE s.Id IS NULL OR s.IsActive=0 OR s.Marketplace<>f.Marketplace
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g JOIN dbo.PemsTaskInstances t ON t.Id=g.TaskInstanceId JOIN dbo.PemsR10PoPolicies p ON p.VersionId=t.ReplacementVersionId JOIN dbo.PemsTaskBrands b ON b.TaskInstanceId=t.Id AND b.SellerId=f.SellerId AND b.MarketplaceSnapshot=f.Marketplace WHERE g.TransactionId=CURRENT_TRANSACTION_ID() AND t.AssignedTo=f.CreatedBy AND t.Status='IN_PROGRESS'))
 THROW 53209,'PO request requires active assigned seller and canonical grant.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R10FollowupBinding ON dbo.PemsR10FollowupBindings AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted b JOIN dbo.PemsR10Followups f ON f.Id=b.FollowupId
 JOIN dbo.PemsTaskInstances t ON t.Id=b.TaskInstanceId
 LEFT JOIN dbo.PemsR10PoPolicies p ON p.VersionId=t.ReplacementVersionId
 WHERE p.VersionId IS NULL OR t.AssignedTo<>b.CreatedBy OR t.Status<>'IN_PROGRESS'
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands s WHERE s.TaskInstanceId=t.Id AND s.SellerId=f.SellerId AND s.MarketplaceSnapshot=f.Marketplace)
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53206,'PO followup requires exact assigned seller and grant.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R10FollowupEvent ON dbo.PemsR10FollowupEvents AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted e JOIN dbo.PemsTaskInstances t ON t.Id=e.TaskInstanceId
 WHERE t.AssignedTo<>e.ActorId OR t.Status<>'IN_PROGRESS' OR t.ReplacementRevision+1<>e.TaskRevision
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsR10FollowupBindings b WHERE b.TaskInstanceId=t.Id AND b.FollowupId=e.FollowupId)
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53207,'PO followup event requires current bound task and worker grant.',1; END;`);
await q(`CREATE OR ALTER TRIGGER dbo.TR_R10Binding ON dbo.PemsR10TaskBindings AFTER INSERT AS
BEGIN SET NOCOUNT ON;
IF EXISTS(SELECT 1 FROM inserted b
LEFT JOIN dbo.PemsTaskBusinessItems x ON x.Id=b.Id AND x.TaskInstanceId=b.TaskInstanceId AND x.Kind='PO_LINE' AND x.SellerId=b.SellerId AND x.Marketplace=b.Marketplace
LEFT JOIN dbo.PemsR10Lines l ON l.Id=b.LineId AND l.SellerId=b.SellerId AND l.Marketplace=b.Marketplace
LEFT JOIN dbo.PemsTaskInstances t ON t.Id=b.TaskInstanceId
LEFT JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId
WHERE x.Id IS NULL OR l.Id IS NULL OR t.Id IS NULL OR x.SourceAccountId COLLATE Latin1_General_100_BIN2 <> l.SourceAccountId OR JSON_VALUE(x.IdentityJson,'$.poId') COLLATE Latin1_General_100_BIN2 <> l.ExternalPoId OR JSON_VALUE(x.IdentityJson,'$.lineId') COLLATE Latin1_General_100_BIN2 <> l.ExternalLineId
OR v.ProfileKey<>'PO_LIFECYCLE' OR t.AssignedTo<>b.CreatedBy
OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=b.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
THROW 53202,'PO binding requires exact scoped canonical item.',1;
END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R10Event ON dbo.PemsR10Events AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted e
 LEFT JOIN dbo.PemsTaskInstances t ON t.Id=e.TaskInstanceId
 LEFT JOIN dbo.PemsR10TaskBindings b ON b.TaskInstanceId=e.TaskInstanceId AND b.LineId=e.LineId
 WHERE t.Id IS NULL OR b.Id IS NULL OR t.Status<>'IN_PROGRESS' OR t.AssignedTo<>e.ActorId
 OR e.TaskRevision<>t.ReplacementRevision+1 OR JSON_VALUE(e.EventJson,'$.kind')<>e.EventKind
 OR JSON_VALUE(e.EventJson,'$.actorId')<>e.ActorId OR NULLIF(JSON_VALUE(e.EventJson,'$.externalReceipt'),'') IS NULL
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=e.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53203,'PO event requires assigned worker, receipt and transaction grant.',1;
 END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R10Submission
    ON dbo.PemsR10Submissions AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted s
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=s.TaskInstanceId
        WHERE t.Id IS NULL OR t.Status<>'SUBMITTED'
          OR t.AssignedTo<>s.SubmittedBy
          OR t.ReplacementVersionId<>s.VersionId
          OR t.ReplacementRevision<>s.TaskRevision
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=s.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53116,'PO work submission must seal exact task and current source facts.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R10Review
    ON dbo.PemsR10Reviews AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted r
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=r.TaskInstanceId
        WHERE t.Id IS NULL OR t.Status NOT IN('APPROVED','REWORK')
          OR t.ReviewerId<>r.ReviewerId OR t.AssignedTo=r.ReviewerId
          OR t.ReplacementRevision<>r.TaskRevision
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=r.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53117,'PO work acceptance requires the current independent reviewer.',1;
    END;`);

 await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,TABLES,IMMUTABLE,GUARDS};
