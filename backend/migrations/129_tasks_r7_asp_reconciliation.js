'use strict';
// Additive DLY-003 ASP reconciliation. No prices or tasks are seeded.
// Price cases, approved source snapshots, handoffs and reviews retain their
// own immutable identities. R4/R5/R6 publication/admission rules survive.
const TABLES=Object.freeze([
 'PemsR7AspPolicies','PemsR7ApprovedBaselines','PemsR7AspItems',
 'PemsR7Observations','PemsR7PriceCases','PemsR7Submissions',
 'PemsR7ReviewRows','PemsR7VendorHandoffs','PemsR7VendorEvents',
 'PemsR7Rechecks'
]);
const IMMUTABLE=Object.freeze(TABLES.filter(x=>x!=='PemsR7VendorHandoffs'));
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
  const q=s=>tx.request().query(s);
  await q(`
  IF OBJECT_ID('dbo.PemsR6OosPolicies','U') IS NULL
    OR OBJECT_ID('dbo.PemsR4AdmissionGrants','U') IS NULL
    OR OBJECT_ID('dbo.PemsTaskOccurrenceIdentities','U') IS NULL
    OR OBJECT_ID('dbo.PemsTaskCatalogItems','U') IS NULL
    THROW 52900,'R7 requires installed canonical R4-R6 schema.',1;
  IF NOT EXISTS(SELECT 1 FROM dbo.PemsTaskProfiles WHERE ProfileKey='ASP_RECONCILIATION')
    THROW 52901,'DLY-003 canonical profile metadata is missing.',1;
  IF OBJECT_ID('dbo.PemsR7AspPolicies','U') IS NULL
    CREATE TABLE dbo.PemsR7AspPolicies(
      VersionId varchar(50) PRIMARY KEY REFERENCES dbo.PemsTaskTemplateVersions(Id),
      ConfigJson nvarchar(max) NOT NULL CHECK(ISJSON(ConfigJson)=1 AND DATALENGTH(ConfigJson)<=65536),
      ConfigHash char(64) NOT NULL CHECK(LEN(ConfigHash)=64),
      PublishedBy varchar(50) NOT NULL,
      CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
    );
  IF OBJECT_ID('dbo.PemsR7ApprovedBaselines','U') IS NULL
    CREATE TABLE dbo.PemsR7ApprovedBaselines(
      Id varchar(50) NOT NULL PRIMARY KEY,
      VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
      SellerId varchar(50) NOT NULL,
      Marketplace varchar(50) NOT NULL,
      CatalogId varchar(50) NOT NULL,
      AsinCode nvarchar(100) NOT NULL,
      ApprovedPaise bigint NOT NULL CHECK(ApprovedPaise BETWEEN 0 AND 999999999999),
      Currency varchar(3) NOT NULL CHECK(Currency='INR'),
      TaxBasis varchar(12) NOT NULL CHECK(TaxBasis IN('INCLUSIVE','EXCLUSIVE')),
      UnitBasis varchar(8) NOT NULL CHECK(UnitBasis IN('EACH','PACK')),
      EffectiveAtUtc datetime2(3) NOT NULL,
      ApprovedVersion nvarchar(100) NOT NULL,
      AccountingReceipt nvarchar(200) NOT NULL,
      DocumentHash char(64) NOT NULL CHECK(LEN(DocumentHash)=64),
      ApprovedBy varchar(50) NOT NULL,
      CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
      CONSTRAINT UQ_R7Baseline_ScopeEffective UNIQUE(VersionId,SellerId,CatalogId,EffectiveAtUtc)
    );
  IF OBJECT_ID('dbo.PemsR7AspItems','U') IS NULL
    CREATE TABLE dbo.PemsR7AspItems(
      Id varchar(50) NOT NULL PRIMARY KEY REFERENCES dbo.PemsTaskCatalogItems(Id),
      TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
      SellerId varchar(50) NOT NULL,
      Marketplace varchar(50) NOT NULL,
      CatalogId varchar(50) NOT NULL,
      AsinCode nvarchar(100) NOT NULL,
      BaselineId varchar(50) NOT NULL REFERENCES dbo.PemsR7ApprovedBaselines(Id),
      CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
      CONSTRAINT UQ_R7AspItem_Task UNIQUE(TaskInstanceId,Id),
      CONSTRAINT UQ_R7AspItem_Scope UNIQUE(TaskInstanceId,SellerId,CatalogId)
    );
  IF OBJECT_ID('dbo.PemsR7Observations','U') IS NULL
    CREATE TABLE dbo.PemsR7Observations(
      Id varchar(50) NOT NULL PRIMARY KEY,
      TaskInstanceId varchar(50) NOT NULL,
      ItemId varchar(50) NOT NULL,
      PricePaise bigint NOT NULL CHECK(PricePaise BETWEEN 0 AND 999999999999),
      Currency varchar(3) NOT NULL CHECK(Currency='INR'),
      TaxBasis varchar(12) NOT NULL CHECK(TaxBasis IN('INCLUSIVE','EXCLUSIVE')),
      UnitBasis varchar(8) NOT NULL CHECK(UnitBasis IN('EACH','PACK')),
      SourceKey varchar(30) NOT NULL CHECK(SourceKey IN('BRAND_CENTRAL','RETAILOPS','VENDOR_CENTRAL')),
      SourceProvenance varchar(12) NOT NULL CHECK(SourceProvenance IN('REPORT','MANUAL')),
      SourceReceipt nvarchar(200) NOT NULL,
      ObservedAtUtc datetime2(3) NOT NULL,
      Note nvarchar(1200) NOT NULL,
      ComparisonStatus varchar(20) NOT NULL CHECK(ComparisonStatus IN(
        'UNAVAILABLE','IN_TOLERANCE','EXCEPTION')),
      ComparisonReason varchar(70) NOT NULL,
      DeltaPaise bigint NULL,
      AbsoluteVariancePaise bigint NULL,
      ActorId varchar(50) NOT NULL,
      TaskRevision int NOT NULL CHECK(TaskRevision>0),
      CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
      CONSTRAINT FK_R7Observation_Item FOREIGN KEY(TaskInstanceId,ItemId)
        REFERENCES dbo.PemsR7AspItems(TaskInstanceId,Id),
      CONSTRAINT UQ_R7Observation_ItemRevision UNIQUE(TaskInstanceId,ItemId,TaskRevision)
    );
  IF OBJECT_ID('dbo.PemsR7PriceCases','U') IS NULL
    CREATE TABLE dbo.PemsR7PriceCases(
      Id varchar(50) NOT NULL PRIMARY KEY,
      SellerId varchar(50) NOT NULL,
      Marketplace varchar(50) NOT NULL,
      CatalogId varchar(50) NOT NULL,
      AsinCode nvarchar(100) NOT NULL,
      FirstTaskInstanceId varchar(50) NOT NULL,
      FirstItemId varchar(50) NOT NULL,
      Status varchar(18) NOT NULL DEFAULT 'OPEN' CHECK(Status='OPEN'),
      CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
      CONSTRAINT UQ_R7PriceCase_Scope UNIQUE(SellerId,Marketplace,CatalogId),
      CONSTRAINT FK_R7PriceCase_FirstItem FOREIGN KEY(FirstTaskInstanceId,FirstItemId)
        REFERENCES dbo.PemsR7AspItems(TaskInstanceId,Id)
    );
  IF OBJECT_ID('dbo.PemsR7Submissions','U') IS NULL
    CREATE TABLE dbo.PemsR7Submissions(
      Id varchar(50) NOT NULL PRIMARY KEY,
      TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
      VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
      TaskRevision int NOT NULL CHECK(TaskRevision>0),
      SnapshotJson nvarchar(max) NOT NULL CHECK(ISJSON(SnapshotJson)=1 AND DATALENGTH(SnapshotJson)<=524288),
      SnapshotHash char(64) NOT NULL CHECK(LEN(SnapshotHash)=64),
      SubmittedBy varchar(50) NOT NULL,
      SubmittedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
      CONSTRAINT UQ_R7Submission_Revision UNIQUE(TaskInstanceId,TaskRevision),
      CONSTRAINT UQ_R7Submission_Item UNIQUE(TaskInstanceId,Id)
    );
  IF OBJECT_ID('dbo.PemsR7ReviewRows','U') IS NULL
    CREATE TABLE dbo.PemsR7ReviewRows(
      Id varchar(50) NOT NULL PRIMARY KEY,
      TaskInstanceId varchar(50) NOT NULL,
      SubmissionId varchar(50) NOT NULL,
      ItemId varchar(50) NOT NULL,
      Decision varchar(25) NOT NULL CHECK(Decision IN('APPROVE_DISPUTE','RETURN_REWORK')),
      Feedback nvarchar(1200) NULL,
      ReviewerId varchar(50) NOT NULL,
      ReviewRevision int NOT NULL,
      CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
      CONSTRAINT UQ_R7Review_SubmissionItem UNIQUE(SubmissionId,ItemId),
      CONSTRAINT UQ_R7Review_TaskItem UNIQUE(TaskInstanceId,Id),
      CONSTRAINT FK_R7Review_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
        REFERENCES dbo.PemsR7Submissions(TaskInstanceId,Id),
      CONSTRAINT FK_R7Review_Item FOREIGN KEY(TaskInstanceId,ItemId)
        REFERENCES dbo.PemsR7AspItems(TaskInstanceId,Id)
    );
  IF OBJECT_ID('dbo.PemsR7VendorHandoffs','U') IS NULL
    CREATE TABLE dbo.PemsR7VendorHandoffs(
      Id varchar(50) NOT NULL PRIMARY KEY,
      TaskInstanceId varchar(50) NOT NULL,
      ItemId varchar(50) NOT NULL,
      ReviewId varchar(50) NOT NULL REFERENCES dbo.PemsR7ReviewRows(Id),
      PriceCaseId varchar(50) NOT NULL REFERENCES dbo.PemsR7PriceCases(Id),
      OwnerId varchar(50) NOT NULL,
      RecipientName nvarchar(200) NOT NULL,
      ExternalReference nvarchar(200) NOT NULL,
      RequestedCorrectionPaise bigint NOT NULL,
      DeadlineAtUtc datetime2(3) NOT NULL,
      State varchar(20) NOT NULL DEFAULT 'REQUESTED'
        CHECK(State IN('REQUESTED','CORRECTION_REPORTED')),
      LatestReceipt nvarchar(200) NULL,
      LatestReportedAtUtc datetime2(3) NULL,
      CreatedBy varchar(50) NOT NULL,
      CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
      UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
      CONSTRAINT FK_R7Handoff_Item FOREIGN KEY(TaskInstanceId,ItemId)
        REFERENCES dbo.PemsR7AspItems(TaskInstanceId,Id),
      CONSTRAINT UQ_R7Handoff_ApprovedReview UNIQUE(ReviewId)
    );
  IF OBJECT_ID('dbo.PemsR7VendorEvents','U') IS NULL
    CREATE TABLE dbo.PemsR7VendorEvents(
      Id varchar(50) NOT NULL PRIMARY KEY,
      HandoffId varchar(50) NOT NULL REFERENCES dbo.PemsR7VendorHandoffs(Id),
      ActorId varchar(50) NOT NULL,
      EventType varchar(30) NOT NULL CHECK(EventType IN('HANDOFF_REQUESTED','CORRECTION_REPORTED')),
      ExternalReceipt nvarchar(200) NULL,
      Note nvarchar(1200) NOT NULL,
      CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
    );
  IF OBJECT_ID('dbo.PemsR7Rechecks','U') IS NULL
    CREATE TABLE dbo.PemsR7Rechecks(
      Id varchar(50) NOT NULL PRIMARY KEY,
      HandoffId varchar(50) NOT NULL REFERENCES dbo.PemsR7VendorHandoffs(Id),
      TaskInstanceId varchar(50) NOT NULL,
      ItemId varchar(50) NOT NULL,
      PricePaise bigint NOT NULL CHECK(PricePaise BETWEEN 0 AND 999999999999),
      Currency varchar(3) NOT NULL CHECK(Currency='INR'),
      TaxBasis varchar(12) NOT NULL CHECK(TaxBasis IN('INCLUSIVE','EXCLUSIVE')),
      UnitBasis varchar(8) NOT NULL CHECK(UnitBasis IN('EACH','PACK')),
      SourceKey varchar(30) NOT NULL CHECK(SourceKey IN('BRAND_CENTRAL','RETAILOPS','VENDOR_CENTRAL')),
      SourceProvenance varchar(12) NOT NULL CHECK(SourceProvenance IN('REPORT','MANUAL')),
      SourceReceipt nvarchar(200) NOT NULL,
      ObservedAtUtc datetime2(3) NOT NULL,
      Status varchar(45) NOT NULL,
      ComparisonReason varchar(70) NOT NULL,
      DeltaPaise bigint NULL,
      AbsoluteVariancePaise bigint NULL,
      ActorId varchar(50) NOT NULL,
      CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
      CONSTRAINT FK_R7Recheck_Item FOREIGN KEY(TaskInstanceId,ItemId)
        REFERENCES dbo.PemsR7AspItems(TaskInstanceId,Id)
    );
  IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR7AspItems')
    AND name='IX_R7AspItems_TaskSeller')
    CREATE INDEX IX_R7AspItems_TaskSeller ON dbo.PemsR7AspItems(TaskInstanceId,SellerId,Id);
  IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR7Observations')
    AND name='IX_R7Obs_TaskItemRevision')
    CREATE INDEX IX_R7Obs_TaskItemRevision ON dbo.PemsR7Observations(TaskInstanceId,ItemId,TaskRevision DESC);
  `);
  // Deliberate narrow extension of existing R4/R5/R6 admission guards.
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
                AND JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NOT NULL)))
          THROW 52103,'Only reviewed R4, R5, R6 and R7 profiles may publish.',1;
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
          WHERE p.ProfileKey NOT IN('MANAGEMENT_REQUEST','BUY_BOX_RECOVERY','OOS_REPLENISHMENT','ASP_RECONCILIATION')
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
            OR NOT EXISTS(SELECT 1 FROM dbo.PemsR4AdmissionGrants g
              WHERE g.TransactionId=CURRENT_TRANSACTION_ID()
                AND g.TemplateId=i.TemplateId AND g.VersionId=i.ReplacementVersionId))
          THROW 52111,'Canonical task requires a pinned approved renderer and transaction grant.',1;
      END;`);
  for(const table of TABLES){
    await q('CREATE OR ALTER TRIGGER dbo.TR_TasksControl_'+table+
      ' ON dbo.'+table+' AFTER INSERT,UPDATE,DELETE AS BEGIN SET NOCOUNT ON; '+
      'IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN; '+
      "IF NOT EXISTS(SELECT 1 FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) "+
      "WHERE ControlId=1 AND Mode IN('OPEN','DRAINING')) "+
      "THROW 52002,'R7 ASP writes are blocked by retired task controls.',1; END;");
  }
  for(const table of IMMUTABLE){
    await q('CREATE OR ALTER TRIGGER dbo.TR_R7Immutable_'+table+
      ' ON dbo.'+table+' AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; '+
      "IF EXISTS(SELECT 1 FROM deleted) THROW 52910,'R7 price source and review history is immutable.',1; END;");
  }
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R7BaselineIntegrity
    ON dbo.PemsR7ApprovedBaselines AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted x
        LEFT JOIN dbo.Asins a ON a.Id=x.CatalogId AND a.SellerId=x.SellerId
          AND a.AsinCode=x.AsinCode
        LEFT JOIN dbo.Sellers s ON s.Id=x.SellerId
        LEFT JOIN dbo.PemsR7AspPolicies p ON p.VersionId=x.VersionId
        WHERE a.Id IS NULL OR s.Id IS NULL OR p.VersionId IS NULL
          OR s.Marketplace<>x.Marketplace OR s.IsActive=0)
        THROW 52911,'R7 baseline must match current seller, ASIN, marketplace and published policy.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R7ItemIntegrity
    ON dbo.PemsR7AspItems AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted i
        LEFT JOIN dbo.PemsTaskCatalogItems c ON c.Id=i.Id
          AND c.TaskInstanceId=i.TaskInstanceId
          AND c.SellerId=i.SellerId AND c.Marketplace=i.Marketplace
          AND c.CatalogId=i.CatalogId AND c.AsinCode=i.AsinCode
          AND c.SignalCode='ASP'
        LEFT JOIN dbo.PemsR7ApprovedBaselines b ON b.Id=i.BaselineId
          AND b.SellerId=i.SellerId AND b.Marketplace=i.Marketplace
          AND b.CatalogId=i.CatalogId AND b.AsinCode=i.AsinCode
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=i.TaskInstanceId
        WHERE c.Id IS NULL OR b.Id IS NULL OR t.Id IS NULL
          OR t.ReplacementVersionId<>b.VersionId)
        THROW 52912,'R7 pinned task and approved price identities differ.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R7ObservationGuard
    ON dbo.PemsR7Observations AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted o
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=o.TaskInstanceId
        WHERE t.Id IS NULL OR t.Status<>'IN_PROGRESS'
          OR o.ActorId<>t.AssignedTo OR o.TaskRevision<>t.ReplacementRevision+1
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=o.TaskInstanceId
            AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 52913,'R7 observation requires the assigned user, current revision and task grant.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R7SubmissionGuard
    ON dbo.PemsR7Submissions AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted s
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=s.TaskInstanceId
        WHERE t.Id IS NULL OR t.Status<>'SUBMITTED'
          OR t.ReplacementVersionId<>s.VersionId
          OR t.ReplacementRevision<>s.TaskRevision OR t.AssignedTo<>s.SubmittedBy
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=s.TaskInstanceId
            AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 52914,'R7 sealed dispute sheet requires the current submitted task.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R7ReviewGuard
    ON dbo.PemsR7ReviewRows AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted r
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=r.TaskInstanceId
        LEFT JOIN dbo.PemsR7AspItems i ON i.Id=r.ItemId AND i.TaskInstanceId=r.TaskInstanceId
        WHERE t.Id IS NULL OR i.Id IS NULL
          OR t.ReviewerId<>r.ReviewerId OR r.ReviewerId=t.AssignedTo
          OR t.Status NOT IN('APPROVED','REWORK') OR t.ReplacementRevision<>r.ReviewRevision
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=r.TaskInstanceId
            AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 52915,'R7 review needs the independent reviewer and approved task revision.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R7VendorGuard
    ON dbo.PemsR7VendorHandoffs AFTER INSERT,UPDATE AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted h LEFT JOIN deleted d ON d.Id=h.Id
        LEFT JOIN dbo.PemsR7ReviewRows r ON r.Id=h.ReviewId
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=h.TaskInstanceId
        LEFT JOIN dbo.PemsR7PriceCases c ON c.Id=h.PriceCaseId
        WHERE t.Id IS NULL OR r.Id IS NULL OR c.Id IS NULL
          OR h.ItemId<>r.ItemId OR h.TaskInstanceId<>r.TaskInstanceId
          OR c.SellerId<>(SELECT SellerId FROM dbo.PemsR7AspItems WHERE Id=h.ItemId)
          OR r.Decision<>'APPROVE_DISPUTE' OR t.Status<>'APPROVED'
          OR (d.Id IS NOT NULL AND (
            d.TaskInstanceId<>h.TaskInstanceId OR d.ItemId<>h.ItemId
            OR d.ReviewId<>h.ReviewId OR d.PriceCaseId<>h.PriceCaseId
            OR d.OwnerId<>h.OwnerId OR d.RecipientName<>h.RecipientName
            OR d.ExternalReference<>h.ExternalReference
            OR d.RequestedCorrectionPaise<>h.RequestedCorrectionPaise
            OR d.DeadlineAtUtc<>h.DeadlineAtUtc
            OR d.State='CORRECTION_REPORTED'))
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=h.TaskInstanceId
            AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 52916,'R7 vendor handoff must preserve approved exact item and owner.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R7RecheckGuard
    ON dbo.PemsR7Rechecks AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted rc
        LEFT JOIN dbo.PemsR7VendorHandoffs h ON h.Id=rc.HandoffId
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=rc.TaskInstanceId
        WHERE h.Id IS NULL OR t.Id IS NULL
          OR h.ItemId<>rc.ItemId OR h.TaskInstanceId<>rc.TaskInstanceId
          OR h.State<>'CORRECTION_REPORTED'
          OR rc.ObservedAtUtc<=h.LatestReportedAtUtc
          OR t.AssignedTo<>rc.ActorId
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=rc.TaskInstanceId
            AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 52917,'R7 recheck needs later evidence and exact vendor handoff.',1;
    END;`);
  await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,TABLES,IMMUTABLE};
