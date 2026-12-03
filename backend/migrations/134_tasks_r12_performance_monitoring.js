'use strict';
const TABLES=Object.freeze(['PemsR12PerformancePolicies','PemsR12Snapshots','PemsR12Rows','PemsR12Decisions','PemsR12Submissions','PemsR12Reviews']);
const IMMUTABLE=TABLES;
const GUARDS=[['PemsR12Snapshots','TR_R12Snapshot'],['PemsR12Rows','TR_R12Row'],['PemsR12Decisions','TR_R12Decision'],['PemsR12Submissions','TR_R12Submission'],['PemsR12Reviews','TR_R12Review']];
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
 const q=s=>tx.request().query(s);
 await q(`
 IF OBJECT_ID('dbo.PemsR11Batches','U') IS NULL THROW 53400,'R12 requires R11 migration.',1;
 IF OBJECT_ID('dbo.PemsR12PerformancePolicies','U') IS NULL CREATE TABLE dbo.PemsR12PerformancePolicies(
 VersionId varchar(50) PRIMARY KEY REFERENCES dbo.PemsTaskTemplateVersions(Id),ConfigJson nvarchar(max) NOT NULL CHECK(ISJSON(ConfigJson)=1),ConfigHash char(64) NOT NULL,PublishedBy varchar(50) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 IF OBJECT_ID('dbo.PemsR12Snapshots','U') IS NULL CREATE TABLE dbo.PemsR12Snapshots(
 Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
 ProfileKey varchar(50) NOT NULL CHECK(ProfileKey IN('TOP_ASIN_MONITORING','GMS_ANALYSIS')),SnapshotHash char(64) NOT NULL,
 MetaJson nvarchar(max) NOT NULL CHECK(ISJSON(MetaJson)=1 AND DATALENGTH(MetaJson)<=2000000),
 ItemCount int NOT NULL CHECK(ItemCount BETWEEN 1 AND 5020),CreatedBy varchar(50) NOT NULL,TaskRevision int NOT NULL,
 CapturedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),CONSTRAINT UQ_R12SnapshotRevision UNIQUE(TaskInstanceId,TaskRevision),CONSTRAINT UQ_R12SnapshotTask UNIQUE(Id,TaskInstanceId));
 IF OBJECT_ID('dbo.PemsR12Rows','U') IS NULL CREATE TABLE dbo.PemsR12Rows(
 Id varchar(50) PRIMARY KEY,SnapshotId varchar(50) NOT NULL,TaskInstanceId varchar(50) NOT NULL,
 BusinessItemId varchar(50) NOT NULL REFERENCES dbo.PemsTaskBusinessItems(Id),SubjectKey varchar(100) COLLATE Latin1_General_100_BIN2 NOT NULL,
 SubjectKind varchar(12) NOT NULL CHECK(SubjectKind IN('CATALOG','SELLER')),SellerId varchar(50) NOT NULL,Marketplace varchar(50) NOT NULL,CatalogId varchar(50) NULL,
 RowJson nvarchar(max) NOT NULL CHECK(ISJSON(RowJson)=1 AND DATALENGTH(RowJson)<=262144),RowHash char(64) NOT NULL,
 RankNumber int NULL,FlagCount int NOT NULL CHECK(FlagCount>=0),PriorityItem bit NOT NULL,
 CONSTRAINT CK_R12RowKind CHECK((SubjectKind='CATALOG' AND CatalogId IS NOT NULL) OR (SubjectKind='SELLER' AND CatalogId IS NULL)),
 CONSTRAINT FK_R12RowSnapshot FOREIGN KEY(SnapshotId,TaskInstanceId) REFERENCES dbo.PemsR12Snapshots(Id,TaskInstanceId),
 CONSTRAINT UQ_R12Subject UNIQUE(SnapshotId,SubjectKey),CONSTRAINT UQ_R12RowScope UNIQUE(SnapshotId,Id));
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR12Rows') AND name='IX_R12RowsPage') CREATE INDEX IX_R12RowsPage ON dbo.PemsR12Rows(SnapshotId,PriorityItem DESC,SellerId,RankNumber,SubjectKey) INCLUDE(FlagCount,SubjectKind,CatalogId);
 IF OBJECT_ID('dbo.PemsR12Decisions','U') IS NULL CREATE TABLE dbo.PemsR12Decisions(
 Id varchar(50) PRIMARY KEY,SnapshotId varchar(50) NOT NULL,SnapshotRowId varchar(50) NOT NULL,TaskInstanceId varchar(50) NOT NULL,
 DecisionKind varchar(20) NOT NULL CHECK(DecisionKind IN('NO_ACTION','FOLLOW_UP','LINK_EXISTING','ESCALATE')),
 DecisionJson nvarchar(max) NOT NULL CHECK(ISJSON(DecisionJson)=1 AND DATALENGTH(DecisionJson)<=131072),DecisionHash char(64) NOT NULL,
 OwnerId varchar(50) NULL,DueAtUtc datetime2(3) NULL,ActorId varchar(50) NOT NULL,TaskRevision int NOT NULL,
 CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT FK_R12DecisionRow FOREIGN KEY(SnapshotId,SnapshotRowId) REFERENCES dbo.PemsR12Rows(SnapshotId,Id),
 CONSTRAINT FK_R12DecisionTask FOREIGN KEY(SnapshotId,TaskInstanceId) REFERENCES dbo.PemsR12Snapshots(Id,TaskInstanceId),
 CONSTRAINT CK_R12DecisionOwner CHECK((DecisionKind='NO_ACTION' AND OwnerId IS NULL AND DueAtUtc IS NULL) OR (DecisionKind<>'NO_ACTION' AND OwnerId IS NOT NULL AND DueAtUtc IS NOT NULL)),
 CONSTRAINT UQ_R12DecisionRevision UNIQUE(SnapshotRowId,TaskRevision));
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR12Decisions') AND name='IX_R12DecisionLatest') CREATE INDEX IX_R12DecisionLatest ON dbo.PemsR12Decisions(SnapshotRowId,TaskRevision DESC) INCLUDE(DecisionKind,OwnerId,DueAtUtc);
    IF OBJECT_ID('dbo.PemsR12Submissions','U') IS NULL
      CREATE TABLE dbo.PemsR12Submissions(
        Id varchar(50) NOT NULL PRIMARY KEY,
        TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
        VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
        TaskRevision int NOT NULL CHECK(TaskRevision>0),
        SnapshotJson nvarchar(max) NOT NULL CHECK(ISJSON(SnapshotJson)=1 AND DATALENGTH(SnapshotJson)<=4000000),
        SnapshotHash char(64) NOT NULL CHECK(LEN(SnapshotHash)=64),
        SubmittedBy varchar(50) NOT NULL,
        SubmittedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R12Submission_TaskRevision UNIQUE(TaskInstanceId,TaskRevision),
        CONSTRAINT UQ_R12Submission_TaskId UNIQUE(TaskInstanceId,Id)
      );
    IF OBJECT_ID('dbo.PemsR12Reviews','U') IS NULL
      CREATE TABLE dbo.PemsR12Reviews(
        Id varchar(50) NOT NULL PRIMARY KEY,
        TaskInstanceId varchar(50) NOT NULL,
        SubmissionId varchar(50) NOT NULL,
        TaskRevision int NOT NULL,
        ReviewerId varchar(50) NOT NULL,
        Decision varchar(20) NOT NULL CHECK(Decision IN('APPROVE_WORK','RETURN_REWORK')),
        Feedback nvarchar(1500) NULL,
        ReviewedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R12Review_Submission UNIQUE(SubmissionId),
        CONSTRAINT FK_R12Review_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
          REFERENCES dbo.PemsR12Submissions(TaskInstanceId,Id)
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
              OR (i.Status='PUBLISHED' AND i.ProfileKey IN('DF_ORDER_OPERATIONS','PO_LIFECYCLE','LISTING_MANUAL','LISTING_BULK','TOP_ASIN_MONITORING','GMS_ANALYSIS')
                AND JSON_VALUE(i.PolicyJson,'$.schedule.frequency')='MANUAL'
                AND JSON_VALUE(i.PolicyJson,'$.assignment.strategy')='EXPLICIT'
                AND JSON_VALUE(i.PolicyJson,'$.review.mode')='HUMAN'
                AND JSON_VALUE(i.PolicyJson,'$.completion.mode')='MONITORING_DISPOSITION'
                AND JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NOT NULL)))
          THROW 52103,'Only reviewed R4-R12 profiles may publish.',1;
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
          WHERE p.ProfileKey NOT IN('MANAGEMENT_REQUEST','BUY_BOX_RECOVERY','OOS_REPLENISHMENT','ASP_RECONCILIATION','SUPPORT_CASES','SELLER_COMMUNICATION','DF_ORDER_OPERATIONS','PO_LIFECYCLE','LISTING_MANUAL','LISTING_BULK','TOP_ASIN_MONITORING','GMS_ANALYSIS')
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
            OR NOT EXISTS(SELECT 1 FROM dbo.PemsR4AdmissionGrants g
              WHERE g.TransactionId=CURRENT_TRANSACTION_ID()
                AND g.TemplateId=i.TemplateId AND g.VersionId=i.ReplacementVersionId))
          THROW 52111,'Canonical task requires a pinned approved renderer and transaction grant.',1;
      END;`);



 for(const table of TABLES){
 await q('CREATE OR ALTER TRIGGER dbo.TR_TasksControl_'+table+' ON dbo.'+table+" AFTER INSERT,UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF NOT EXISTS(SELECT 1 FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1 AND Mode IN('OPEN','DRAINING')) THROW 52002,'R12 runtime paused.',1; END;");
 await q('CREATE OR ALTER TRIGGER dbo.TR_R12Immutable_'+table+' ON dbo.'+table+" AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 53402,'Performance source and review evidence is append-only.',1; END;");
 }
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R12Snapshot ON dbo.PemsR12Snapshots AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsTaskInstances t ON t.Id=i.TaskInstanceId
 JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId LEFT JOIN dbo.PemsR12PerformancePolicies p ON p.VersionId=v.Id
 WHERE p.VersionId IS NULL OR i.VersionId<>v.Id OR i.ProfileKey<>v.ProfileKey OR t.Status<>'IN_PROGRESS'
 OR t.AssignedTo<>i.CreatedBy OR t.ReplacementRevision+1<>i.TaskRevision
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53403,'Performance capture requires exact assigned task, pinned policy and grant.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R12Row ON dbo.PemsR12Rows AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsR12Snapshots s ON s.Id=i.SnapshotId
 JOIN dbo.PemsTaskInstances t ON t.Id=i.TaskInstanceId JOIN dbo.PemsTaskBusinessItems b ON b.Id=i.BusinessItemId
 LEFT JOIN dbo.Sellers seller ON seller.Id=i.SellerId LEFT JOIN dbo.Asins a ON a.Id=i.CatalogId AND a.SellerId=i.SellerId
 WHERE s.TaskInstanceId<>t.Id OR b.TaskInstanceId<>t.Id OR b.SellerId<>i.SellerId OR b.Marketplace<>i.Marketplace
 OR seller.Id IS NULL OR seller.IsActive=0 OR seller.Marketplace<>i.Marketplace
 OR (i.SubjectKind='CATALOG' AND (b.Kind<>'CATALOG_ITEM' OR a.Id IS NULL OR a.Status<>'Active' OR ISNULL(a.SellerPauseOwned,0)<>0 OR JSON_VALUE(b.IdentityJson,'$.catalogId')<>i.CatalogId))
 OR (i.SubjectKind='SELLER' AND b.Kind<>'REPORT_SECTION')
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands x WHERE x.TaskInstanceId=t.Id AND x.SellerId=i.SellerId AND x.MarketplaceSnapshot=i.Marketplace)
 OR JSON_VALUE(i.RowJson,'$.subjectKey') COLLATE Latin1_General_100_BIN2<>i.SubjectKey
 OR t.Status<>'IN_PROGRESS' OR t.ReplacementRevision+1<>s.TaskRevision
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53404,'Performance row must bind exact current task and seller catalog.',1; END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R12Decision ON dbo.PemsR12Decisions AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted d JOIN dbo.PemsR12Snapshots s ON s.Id=d.SnapshotId JOIN dbo.PemsR12Rows r ON r.Id=d.SnapshotRowId
 JOIN dbo.PemsTaskInstances t ON t.Id=d.TaskInstanceId
 WHERE s.TaskInstanceId<>t.Id OR r.SnapshotId<>s.Id OR t.Status<>'IN_PROGRESS' OR t.AssignedTo<>d.ActorId
 OR t.ReplacementRevision+1<>d.TaskRevision OR JSON_VALUE(d.DecisionJson,'$.disposition')<>d.DecisionKind
 OR JSON_VALUE(d.DecisionJson,'$.subjectKey') COLLATE Latin1_General_100_BIN2<>r.SubjectKey
 OR EXISTS(SELECT 1 FROM dbo.PemsR12Snapshots newer WHERE newer.TaskInstanceId=t.Id AND newer.TaskRevision>s.TaskRevision)
 OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
 THROW 53405,'Performance decision requires current immutable snapshot, assigned worker and grant.',1; END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R12Submission
    ON dbo.PemsR12Submissions AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted s
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=s.TaskInstanceId
        WHERE t.Id IS NULL OR t.Status<>'SUBMITTED'
          OR t.AssignedTo<>s.SubmittedBy
          OR t.ReplacementVersionId<>s.VersionId
          OR t.ReplacementRevision<>s.TaskRevision
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=s.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53116,'Performance work submission must seal exact task and current source facts.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R12Review
    ON dbo.PemsR12Reviews AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted r
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=r.TaskInstanceId
        WHERE t.Id IS NULL OR t.Status NOT IN('APPROVED','REWORK')
          OR t.ReviewerId<>r.ReviewerId OR t.AssignedTo=r.ReviewerId
          OR t.ReplacementRevision<>r.TaskRevision
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=r.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53117,'Performance work acceptance requires the current independent reviewer.',1;
    END;`);



 await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,TABLES,IMMUTABLE,GUARDS};
