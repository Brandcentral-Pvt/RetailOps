'use strict';
const TABLES=Object.freeze(['PemsR13ReportPolicies','PemsR13Assignments','PemsR13Brands','PemsR13Captures','PemsR13SourceRows','PemsR13WalletEvents','PemsR13Narratives','PemsR13Submissions','PemsR13Artifacts','PemsR13Reviews','PemsR13DeliveryEvents']);
const IMMUTABLE=TABLES;
const GUARDS=[['PemsR13Assignments','TR_R13Assignment'],['PemsR13Brands','TR_R13Brand'],['PemsR13Captures','TR_R13Capture'],['PemsR13SourceRows','TR_R13SourceRow'],['PemsR13WalletEvents','TR_R13Wallet'],['PemsR13Narratives','TR_R13Narrative'],['PemsR13Submissions','TR_R13Submission'],['PemsR13Artifacts','TR_R13Artifact'],['PemsR13Reviews','TR_R13Review'],['PemsR13DeliveryEvents','TR_R13Delivery']];
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
 const q=s=>tx.request().query(s);
 await q(`
 IF OBJECT_ID('dbo.PemsR12Snapshots','U') IS NULL THROW 53500,'R13 requires R12 migration.',1;
 IF OBJECT_ID('dbo.PemsR13ReportPolicies','U') IS NULL CREATE TABLE dbo.PemsR13ReportPolicies(
 VersionId varchar(50) PRIMARY KEY REFERENCES dbo.PemsTaskTemplateVersions(Id),ConfigJson nvarchar(max) NOT NULL CHECK(ISJSON(ConfigJson)=1),ConfigHash char(64) NOT NULL,PublishedBy varchar(50) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 IF OBJECT_ID('dbo.PemsR13Assignments','U') IS NULL CREATE TABLE dbo.PemsR13Assignments(
 TaskInstanceId varchar(50) PRIMARY KEY REFERENCES dbo.PemsTaskInstances(Id),ProfileKey varchar(50) NOT NULL CHECK(ProfileKey IN('ADS_WALLET_REPORT','GMS_DAILY_REPORT')),
 ReportDate date NOT NULL,CorrectionOfTaskId varchar(50) NULL REFERENCES dbo.PemsR13Assignments(TaskInstanceId),CreatedBy varchar(50) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT UQ_R13AssignmentIdentity UNIQUE(TaskInstanceId,ProfileKey,ReportDate));
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR13Assignments') AND name='UX_R13CorrectionParent')
 CREATE UNIQUE INDEX UX_R13CorrectionParent ON dbo.PemsR13Assignments(CorrectionOfTaskId) WHERE CorrectionOfTaskId IS NOT NULL;
 IF OBJECT_ID('dbo.PemsR13Brands','U') IS NULL CREATE TABLE dbo.PemsR13Brands(
 Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL,ProfileKey varchar(50) NOT NULL,ReportDate date NOT NULL,SellerId varchar(50) NOT NULL,Marketplace varchar(50) NOT NULL,
 SellerName nvarchar(200) NOT NULL,IsCorrection bit NOT NULL,WalletAccountRef nvarchar(100) COLLATE Latin1_General_100_BIN2 NULL,WalletThresholdMinor bigint NULL CHECK(WalletThresholdMinor>=0),
 DestinationId varchar(50) NULL REFERENCES dbo.PemsR8Conversations(Id),DestinationHash char(64) NULL,DestinationLabel nvarchar(200) NULL,DestinationChannel varchar(15) NULL,
 CreatedBy varchar(50) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT UQ_R13BrandTask UNIQUE(TaskInstanceId,SellerId),CONSTRAINT UQ_R13BrandIdTask UNIQUE(Id,TaskInstanceId),
 CONSTRAINT FK_R13BrandAssignment FOREIGN KEY(TaskInstanceId,ProfileKey,ReportDate) REFERENCES dbo.PemsR13Assignments(TaskInstanceId,ProfileKey,ReportDate),
 CONSTRAINT FK_R13BrandPortfolio FOREIGN KEY(TaskInstanceId,SellerId,Marketplace) REFERENCES dbo.PemsTaskBrands(TaskInstanceId,SellerId,MarketplaceSnapshot),
 CONSTRAINT CK_R13Route CHECK((DestinationId IS NULL AND DestinationHash IS NULL AND DestinationLabel IS NULL AND DestinationChannel IS NULL) OR (DestinationId IS NOT NULL AND DestinationHash IS NOT NULL AND DestinationLabel IS NOT NULL AND DestinationChannel IN('WHATSAPP','EMAIL'))));
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR13Brands') AND name='UX_R13InitialDailyBrand')
 CREATE UNIQUE INDEX UX_R13InitialDailyBrand ON dbo.PemsR13Brands(ProfileKey,ReportDate,SellerId) WHERE IsCorrection=0;
 IF OBJECT_ID('dbo.PemsR13Captures','U') IS NULL CREATE TABLE dbo.PemsR13Captures(
 Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsR13Assignments(TaskInstanceId),VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
 SourceHash char(64) NOT NULL,MetaJson nvarchar(max) NOT NULL CHECK(ISJSON(MetaJson)=1 AND DATALENGTH(MetaJson)<=262144),RawAdsText nvarchar(max) NULL CHECK(DATALENGTH(RawAdsText)<=800000),
 BrandCount int NOT NULL CHECK(BrandCount BETWEEN 1 AND 20),CreatedBy varchar(50) NOT NULL,TaskRevision int NOT NULL,CapturedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT UQ_R13CaptureRevision UNIQUE(TaskInstanceId,TaskRevision),CONSTRAINT UQ_R13CaptureTask UNIQUE(Id,TaskInstanceId));
 IF OBJECT_ID('dbo.PemsR13SourceRows','U') IS NULL CREATE TABLE dbo.PemsR13SourceRows(
 Id varchar(50) PRIMARY KEY,CaptureId varchar(50) NOT NULL,TaskInstanceId varchar(50) NOT NULL,BrandId varchar(50) NOT NULL,BusinessItemId varchar(50) NOT NULL REFERENCES dbo.PemsTaskBusinessItems(Id),
 SourceJson nvarchar(max) NOT NULL CHECK(ISJSON(SourceJson)=1 AND DATALENGTH(SourceJson)<=1000000),SourceHash char(64) NOT NULL,
 CONSTRAINT UQ_R13SourceBrand UNIQUE(CaptureId,BrandId),
 CONSTRAINT FK_R13SourceCapture FOREIGN KEY(CaptureId,TaskInstanceId) REFERENCES dbo.PemsR13Captures(Id,TaskInstanceId),
 CONSTRAINT FK_R13SourceBrand FOREIGN KEY(BrandId,TaskInstanceId) REFERENCES dbo.PemsR13Brands(Id,TaskInstanceId));
 IF OBJECT_ID('dbo.PemsR13WalletEvents','U') IS NULL CREATE TABLE dbo.PemsR13WalletEvents(
 Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL,BrandId varchar(50) NOT NULL,
 Kind varchar(20) NOT NULL CHECK(Kind IN('BALANCE_OBSERVED','RECHARGE_CLAIMED')),EventJson nvarchar(max) NOT NULL CHECK(ISJSON(EventJson)=1),
 EventHash char(64) NOT NULL,ReceiptHash char(64) NOT NULL,ObservedAtUtc datetime2(3) NOT NULL,ActorId varchar(50) NOT NULL,TaskRevision int NOT NULL,
 CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT FK_R13WalletBrand FOREIGN KEY(BrandId,TaskInstanceId) REFERENCES dbo.PemsR13Brands(Id,TaskInstanceId),
 CONSTRAINT UQ_R13WalletReceipt UNIQUE(BrandId,ReceiptHash),CONSTRAINT UQ_R13WalletRevision UNIQUE(TaskInstanceId,TaskRevision));
 IF OBJECT_ID('dbo.PemsR13Narratives','U') IS NULL CREATE TABLE dbo.PemsR13Narratives(
 Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL,BrandId varchar(50) NOT NULL,CaptureId varchar(50) NOT NULL,
 NarrativeJson nvarchar(max) NOT NULL CHECK(ISJSON(NarrativeJson)=1 AND DATALENGTH(NarrativeJson)<=262144),NarrativeHash char(64) NOT NULL,WalletStateHash char(64) NOT NULL,
 ActorId varchar(50) NOT NULL,TaskRevision int NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT FK_R13NarrativeBrand FOREIGN KEY(BrandId,TaskInstanceId) REFERENCES dbo.PemsR13Brands(Id,TaskInstanceId),
 CONSTRAINT FK_R13NarrativeCapture FOREIGN KEY(CaptureId,TaskInstanceId) REFERENCES dbo.PemsR13Captures(Id,TaskInstanceId),
 CONSTRAINT UQ_R13NarrativeRevision UNIQUE(TaskInstanceId,TaskRevision));
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR13Narratives') AND name='IX_R13NarrativeBrand') CREATE INDEX IX_R13NarrativeBrand ON dbo.PemsR13Narratives(BrandId,TaskRevision DESC);
    IF OBJECT_ID('dbo.PemsR13Submissions','U') IS NULL
      CREATE TABLE dbo.PemsR13Submissions(
        Id varchar(50) NOT NULL PRIMARY KEY,
        TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
        VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
        TaskRevision int NOT NULL CHECK(TaskRevision>0),
        SnapshotJson nvarchar(max) NOT NULL CHECK(ISJSON(SnapshotJson)=1 AND DATALENGTH(SnapshotJson)<=4000000),
        SnapshotHash char(64) NOT NULL CHECK(LEN(SnapshotHash)=64),
        SubmittedBy varchar(50) NOT NULL,
        SubmittedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R13Submission_TaskRevision UNIQUE(TaskInstanceId,TaskRevision),
        CONSTRAINT UQ_R13Submission_TaskId UNIQUE(TaskInstanceId,Id)
      );
    IF OBJECT_ID('dbo.PemsR13Reviews','U') IS NULL
      CREATE TABLE dbo.PemsR13Reviews(
        Id varchar(50) NOT NULL PRIMARY KEY,
        TaskInstanceId varchar(50) NOT NULL,
        SubmissionId varchar(50) NOT NULL,
        TaskRevision int NOT NULL,
        ReviewerId varchar(50) NOT NULL,
        Decision varchar(20) NOT NULL CHECK(Decision IN('APPROVE_WORK','RETURN_REWORK')),
        Feedback nvarchar(1500) NULL,
        ReviewedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R13Review_Submission UNIQUE(SubmissionId),
        CONSTRAINT FK_R13Review_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
          REFERENCES dbo.PemsR13Submissions(TaskInstanceId,Id)
      );

 IF OBJECT_ID('dbo.PemsR13Artifacts','U') IS NULL CREATE TABLE dbo.PemsR13Artifacts(
 Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL,SubmissionId varchar(50) NOT NULL,BrandId varchar(50) NOT NULL,
 ArtifactHash char(64) NOT NULL,Html nvarchar(max) NOT NULL CHECK(DATALENGTH(Html)<=2000000),FileName nvarchar(200) NOT NULL,
 CreatedBy varchar(50) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT UQ_R13ArtifactBrand UNIQUE(SubmissionId,BrandId),CONSTRAINT UQ_R13ArtifactTask UNIQUE(Id,TaskInstanceId),
 CONSTRAINT FK_R13ArtifactSubmission FOREIGN KEY(TaskInstanceId,SubmissionId) REFERENCES dbo.PemsR13Submissions(TaskInstanceId,Id),
 CONSTRAINT FK_R13ArtifactBrand FOREIGN KEY(BrandId,TaskInstanceId) REFERENCES dbo.PemsR13Brands(Id,TaskInstanceId));
 IF OBJECT_ID('dbo.PemsR13DeliveryEvents','U') IS NULL CREATE TABLE dbo.PemsR13DeliveryEvents(
 Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL,ArtifactId varchar(50) NOT NULL,DestinationId varchar(50) NOT NULL REFERENCES dbo.PemsR8Conversations(Id),
 SequenceNumber int NOT NULL CHECK(SequenceNumber>0),Kind varchar(20) NOT NULL CHECK(Kind IN('ATTEMPTED','FAILED','CONFIRMED_MANUAL')),
 EventJson nvarchar(max) NOT NULL CHECK(ISJSON(EventJson)=1),EventHash char(64) NOT NULL,ReceiptHash char(64) NOT NULL,ActorId varchar(50) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT FK_R13DeliveryArtifact FOREIGN KEY(ArtifactId,TaskInstanceId) REFERENCES dbo.PemsR13Artifacts(Id,TaskInstanceId),
 CONSTRAINT UQ_R13DeliverySequence UNIQUE(ArtifactId,SequenceNumber),CONSTRAINT UQ_R13DeliveryReceipt UNIQUE(ArtifactId,ReceiptHash));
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
              OR (i.Status='PUBLISHED' AND i.ProfileKey IN('DF_ORDER_OPERATIONS','PO_LIFECYCLE','LISTING_MANUAL','LISTING_BULK','TOP_ASIN_MONITORING','GMS_ANALYSIS','ADS_WALLET_REPORT','GMS_DAILY_REPORT')
                AND JSON_VALUE(i.PolicyJson,'$.schedule.frequency')='MANUAL'
                AND JSON_VALUE(i.PolicyJson,'$.assignment.strategy')='EXPLICIT'
                AND JSON_VALUE(i.PolicyJson,'$.review.mode')='HUMAN'
                AND JSON_VALUE(i.PolicyJson,'$.completion.mode')='MONITORING_DISPOSITION'
                AND JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NOT NULL)))
          THROW 52103,'Only reviewed R4-R13 profiles may publish.',1;
        IF EXISTS(SELECT 1 FROM inserted i WHERE i.ProfileKey IN('ADS_WALLET_REPORT','GMS_DAILY_REPORT') AND i.Status='PUBLISHED' AND NOT EXISTS(SELECT 1 FROM dbo.PemsR13ReportPolicies p WHERE p.VersionId=i.Id AND JSON_VALUE(p.ConfigJson,'$.profileKey')=i.ProfileKey)) THROW 53501,'Daily report publication requires reviewed variant policy.',1;
        IF EXISTS(SELECT 1 FROM inserted i WHERE i.ProfileKey IN('TOP_ASIN_MONITORING','GMS_ANALYSIS') AND i.Status='PUBLISHED' AND NOT EXISTS(SELECT 1 FROM dbo.PemsR12PerformancePolicies p WHERE p.VersionId=i.Id)) THROW 53401,'Performance publication requires reviewed immutable policy.',1;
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
          WHERE p.ProfileKey NOT IN('MANAGEMENT_REQUEST','BUY_BOX_RECOVERY','OOS_REPLENISHMENT','ASP_RECONCILIATION','SUPPORT_CASES','SELLER_COMMUNICATION','DF_ORDER_OPERATIONS','PO_LIFECYCLE','LISTING_MANUAL','LISTING_BULK','TOP_ASIN_MONITORING','GMS_ANALYSIS','ADS_WALLET_REPORT','GMS_DAILY_REPORT')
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
            OR (p.ProfileKey IN('TOP_ASIN_MONITORING','GMS_ANALYSIS') AND (ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>CASE WHEN p.ProfileKey='TOP_ASIN_MONITORING' THEN 'TOP_ASIN_MONITORING_V1' ELSE 'PERFORMANCE_ANALYSIS_V1' END OR NOT EXISTS(SELECT 1 FROM dbo.PemsR12PerformancePolicies rp WHERE rp.VersionId=v.Id)))
            OR (p.ProfileKey IN('ADS_WALLET_REPORT','GMS_DAILY_REPORT') AND (ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>'BUSINESS_REPORT_V1' OR ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.profileKey'),'')<>p.ProfileKey OR NOT EXISTS(SELECT 1 FROM dbo.PemsR13ReportPolicies rp WHERE rp.VersionId=v.Id)))
            OR NOT EXISTS(SELECT 1 FROM dbo.PemsR4AdmissionGrants g
              WHERE g.TransactionId=CURRENT_TRANSACTION_ID()
                AND g.TemplateId=i.TemplateId AND g.VersionId=i.ReplacementVersionId))
          THROW 52111,'Canonical task requires a pinned approved renderer and transaction grant.',1;
      END;`);




 for(const table of TABLES){
 await q('CREATE OR ALTER TRIGGER dbo.TR_TasksControl_'+table+' ON dbo.'+table+" AFTER INSERT,UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF NOT EXISTS(SELECT 1 FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1 AND Mode IN('OPEN','DRAINING')) THROW 52002,'R13 runtime paused.',1; END;");
 await q('CREATE OR ALTER TRIGGER dbo.TR_R13Immutable_'+table+' ON dbo.'+table+" AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 53502,'Daily report evidence is append-only.',1; END;");
 }
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R13Assignment ON dbo.PemsR13Assignments AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted a JOIN dbo.PemsTaskInstances t ON t.Id=a.TaskInstanceId JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId
 LEFT JOIN dbo.PemsR13Assignments prior ON prior.TaskInstanceId=a.CorrectionOfTaskId LEFT JOIN dbo.PemsTaskInstances old ON old.Id=prior.TaskInstanceId
 WHERE t.Status<>'DRAFT' OR v.ProfileKey<>a.ProfileKey OR (a.CorrectionOfTaskId IS NOT NULL AND (prior.ProfileKey<>a.ProfileKey OR prior.ReportDate<>a.ReportDate OR old.Status<>'APPROVED'))
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsR4AdmissionGrants g WHERE g.TransactionId=CURRENT_TRANSACTION_ID() AND g.VersionId=v.Id AND g.GrantedBy=a.CreatedBy)
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53503,'Report assignment needs canonical admission, exact profile and approved correction lineage.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R13Brand ON dbo.PemsR13Brands AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted b JOIN dbo.PemsR13Assignments a ON a.TaskInstanceId=b.TaskInstanceId JOIN dbo.PemsTaskInstances t ON t.Id=b.TaskInstanceId
 LEFT JOIN dbo.PemsR8Conversations c ON c.Id=b.DestinationId
 WHERE t.Status<>'DRAFT' OR b.CreatedBy<>a.CreatedBy OR b.IsCorrection<>CASE WHEN a.CorrectionOfTaskId IS NULL THEN 0 ELSE 1 END
 OR (b.IsCorrection=1 AND NOT EXISTS(SELECT 1 FROM dbo.PemsR13Brands old WHERE old.TaskInstanceId=a.CorrectionOfTaskId AND old.SellerId=b.SellerId AND old.Marketplace=b.Marketplace))
 OR (a.ProfileKey='ADS_WALLET_REPORT' AND b.WalletAccountRef IS NULL) OR (a.ProfileKey='GMS_DAILY_REPORT' AND (b.WalletAccountRef IS NOT NULL OR b.WalletThresholdMinor IS NOT NULL))
 OR (b.DestinationId IS NOT NULL AND (c.SellerId<>b.SellerId OR c.Marketplace<>b.Marketplace OR c.Channel<>b.DestinationChannel))
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53504,'Report brand must match exact assigned seller and reviewed destination.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R13Capture ON dbo.PemsR13Captures AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted c JOIN dbo.PemsTaskInstances t ON t.Id=c.TaskInstanceId
 WHERE t.Status<>'IN_PROGRESS' OR t.AssignedTo<>c.CreatedBy OR t.ReplacementVersionId<>c.VersionId OR t.ReplacementRevision+1<>c.TaskRevision
 OR c.BrandCount<>(SELECT COUNT(*) FROM dbo.PemsR13Brands b WHERE b.TaskInstanceId=t.Id)
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53505,'Capture requires current assigned worker and complete brand population.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R13SourceRow ON dbo.PemsR13SourceRows AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted r JOIN dbo.PemsR13Captures c ON c.Id=r.CaptureId JOIN dbo.PemsR13Brands b ON b.Id=r.BrandId JOIN dbo.PemsTaskInstances t ON t.Id=r.TaskInstanceId
 JOIN dbo.PemsTaskBusinessItems i ON i.Id=r.BusinessItemId
 WHERE t.Status<>'IN_PROGRESS' OR t.ReplacementRevision+1<>c.TaskRevision OR i.TaskInstanceId<>t.Id OR i.SellerId<>b.SellerId OR i.Marketplace<>b.Marketplace OR i.Kind<>'REPORT_SECTION'
 OR ISNULL(JSON_VALUE(r.SourceJson,'$.sellerId'),'')<>b.SellerId OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53506,'Report section must match the exact captured brand and current worker grant.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R13Wallet ON dbo.PemsR13WalletEvents AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted e JOIN dbo.PemsR13Brands b ON b.Id=e.BrandId JOIN dbo.PemsTaskInstances t ON t.Id=e.TaskInstanceId
 WHERE b.ProfileKey<>'ADS_WALLET_REPORT' OR t.Status<>'IN_PROGRESS' OR t.AssignedTo<>e.ActorId OR t.ReplacementRevision+1<>e.TaskRevision
 OR ISNULL(JSON_VALUE(e.EventJson,'$.kind'),'')<>e.Kind OR JSON_VALUE(e.EventJson,'$.accountRef') COLLATE Latin1_General_100_BIN2<>b.WalletAccountRef
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53507,'Wallet evidence requires exact reviewed account and current worker grant.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R13Narrative ON dbo.PemsR13Narratives AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted n JOIN dbo.PemsR13Captures c ON c.Id=n.CaptureId JOIN dbo.PemsTaskInstances t ON t.Id=n.TaskInstanceId
 WHERE t.Status<>'IN_PROGRESS' OR t.AssignedTo<>n.ActorId OR t.ReplacementRevision+1<>n.TaskRevision
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsR13SourceRows r WHERE r.CaptureId=n.CaptureId AND r.BrandId=n.BrandId)
 OR EXISTS(SELECT 1 FROM dbo.PemsR13Captures newer WHERE newer.TaskInstanceId=t.Id AND newer.TaskRevision>c.TaskRevision)
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53508,'Narrative requires current captured brand and worker grant.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R13Artifact ON dbo.PemsR13Artifacts AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted a JOIN dbo.PemsR13Submissions s ON s.Id=a.SubmissionId JOIN dbo.PemsTaskInstances t ON t.Id=a.TaskInstanceId
 WHERE t.Status<>'SUBMITTED' OR t.AssignedTo<>a.CreatedBy OR s.TaskRevision<>t.ReplacementRevision
 OR NOT EXISTS(SELECT 1 FROM OPENJSON(s.SnapshotJson,'$.brands') WITH(artifactId varchar(50),artifactHash char(64),brandId varchar(50)) x WHERE x.artifactId=a.Id AND x.artifactHash=a.ArtifactHash AND x.brandId=a.BrandId)
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53509,'Report artifact must match exact sealed submission manifest.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R13Delivery ON dbo.PemsR13DeliveryEvents AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted e JOIN dbo.PemsR13Artifacts a ON a.Id=e.ArtifactId JOIN dbo.PemsR13Brands b ON b.Id=a.BrandId
 JOIN dbo.PemsTaskInstances t ON t.Id=e.TaskInstanceId LEFT JOIN dbo.PemsR13Reviews r ON r.SubmissionId=a.SubmissionId AND r.Decision='APPROVE_WORK'
 LEFT JOIN dbo.PemsR13DeliveryEvents prior ON prior.ArtifactId=e.ArtifactId AND prior.SequenceNumber=e.SequenceNumber-1
 JOIN dbo.PemsR8Conversations c ON c.Id=e.DestinationId
 WHERE t.Status<>'APPROVED' OR t.AssignedTo<>e.ActorId OR r.Id IS NULL OR b.DestinationId IS NULL OR e.DestinationId<>b.DestinationId OR c.SellerId<>b.SellerId OR c.Marketplace<>b.Marketplace OR c.Channel<>b.DestinationChannel
 OR JSON_VALUE(e.EventJson,'$.artifactHash')<>a.ArtifactHash OR JSON_VALUE(e.EventJson,'$.kind')<>e.Kind
 OR (e.SequenceNumber=1 AND e.Kind<>'ATTEMPTED') OR (e.SequenceNumber>1 AND (prior.Id IS NULL OR (e.Kind='ATTEMPTED' AND prior.Kind<>'FAILED') OR (e.Kind<>'ATTEMPTED' AND prior.Kind<>'ATTEMPTED')))
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53510,'Delivery evidence requires approved artifact, exact recipient, allowed transition and worker grant.',1; END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R13Submission
    ON dbo.PemsR13Submissions AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted s
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=s.TaskInstanceId
        WHERE t.Id IS NULL OR t.Status<>'SUBMITTED'
          OR t.AssignedTo<>s.SubmittedBy
          OR t.ReplacementVersionId<>s.VersionId
          OR t.ReplacementRevision<>s.TaskRevision
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=s.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53116,'Daily report submission must seal exact task and current source facts.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R13Review
    ON dbo.PemsR13Reviews AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted r
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=r.TaskInstanceId
        WHERE t.Id IS NULL OR t.Status NOT IN('APPROVED','REWORK')
          OR t.ReviewerId<>r.ReviewerId OR t.AssignedTo=r.ReviewerId
          OR t.ReplacementRevision<>r.TaskRevision
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=r.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53117,'Daily report acceptance requires the current independent reviewer.',1;
    END;`);




 await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,TABLES,IMMUTABLE,GUARDS};
