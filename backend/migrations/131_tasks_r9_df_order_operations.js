'use strict';
// DLY-005 R9: additive DF order and shipment evidence, not a marketplace
// dispatch writer or an invoice/label generation engine. Prior canonical
// R4-R8 publication/admission boundaries remain in effect.
const TABLES=Object.freeze([
 'PemsR9DfPolicies','PemsR9Orders','PemsR9TaskBindings',
 'PemsR9Manifests','PemsR9OrderEvents','PemsR9ManifestEvents',
 'PemsR9LabelBatches','PemsR9LabelBatchResults',
 'PemsR9Submissions','PemsR9Reviews'
]);
const IMMUTABLE=Object.freeze(TABLES.filter(Boolean));
const GUARDS=Object.freeze([
 ['PemsR9Orders','TR_R9OrderIdentity'],
 ['PemsR9TaskBindings','TR_R9OrderBinding'],
 ['PemsR9OrderEvents','TR_R9OrderEvent'],
 ['PemsR9ManifestEvents','TR_R9ManifestEvent'],
 ['PemsR9LabelBatchResults','TR_R9LabelBatchResult'],
 ['PemsR9Submissions','TR_R9Submission'],
 ['PemsR9Reviews','TR_R9Review']
]);
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
  const q=statement=>tx.request().query(statement);
  await q(`
    IF OBJECT_ID('dbo.PemsR8Cases','U') IS NULL
      OR OBJECT_ID('dbo.PemsTaskBusinessItems','U') IS NULL
      OR OBJECT_ID('dbo.PemsR4AdmissionGrants','U') IS NULL
      OR OBJECT_ID('dbo.PemsTaskOccurrenceIdentities','U') IS NULL
      OR OBJECT_ID('dbo.PemsReplacementWriteGrants','U') IS NULL
      THROW 53100,'R9 requires canonical R4-R8 task, scope and receipt migrations.',1;
    IF NOT EXISTS(SELECT 1 FROM dbo.PemsTaskProfiles WHERE ProfileKey='DF_ORDER_OPERATIONS')
      THROW 53101,'DF order profile metadata is not installed.',1;
    IF OBJECT_ID('dbo.PemsR9DfPolicies','U') IS NULL
      CREATE TABLE dbo.PemsR9DfPolicies(
        VersionId varchar(50) NOT NULL PRIMARY KEY REFERENCES dbo.PemsTaskTemplateVersions(Id),
        ConfigJson nvarchar(max) NOT NULL CHECK(ISJSON(ConfigJson)=1 AND DATALENGTH(ConfigJson)<=65536),
        ConfigHash char(64) NOT NULL CHECK(LEN(ConfigHash)=64),
        PublishedBy varchar(50) NOT NULL,
        CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
      );
    IF OBJECT_ID('dbo.PemsR9Orders','U') IS NULL
      CREATE TABLE dbo.PemsR9Orders(
        Id varchar(50) NOT NULL PRIMARY KEY,
        SellerId varchar(50) NOT NULL,
        Marketplace varchar(50) NOT NULL,
        SourceAccountId nvarchar(100) COLLATE Latin1_General_100_BIN2 NOT NULL,
        ExternalOrderId nvarchar(120) COLLATE Latin1_General_100_BIN2 NOT NULL,
        ShipmentId nvarchar(120) COLLATE Latin1_General_100_BIN2 NOT NULL,
        WarehouseId nvarchar(100) NOT NULL,
        Carrier nvarchar(100) NOT NULL,
        SourcePath varchar(25) NOT NULL CHECK(SourcePath IN('BRAND_CENTRAL','VENDOR_CENTRAL')),
        FallbackReason nvarchar(1200) NULL,
        PrinterReady bit NOT NULL,
        QzTrayReady bit NOT NULL,
        ObservedAtUtc datetime2(3) NOT NULL,
        ProcessingDueAtUtc datetime2(3) NOT NULL,
        SourceReceipt nvarchar(200) NOT NULL,
        SourceProvenance varchar(35) NOT NULL,
        CreatedBy varchar(50) NOT NULL,
        CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R9Order_Business UNIQUE(
          SellerId,Marketplace,SourceAccountId,ExternalOrderId,ShipmentId),
        CONSTRAINT CK_R9Order_Fallback CHECK(
          (SourcePath='BRAND_CENTRAL' AND FallbackReason IS NULL AND QzTrayReady=0)
          OR (SourcePath='VENDOR_CENTRAL' AND FallbackReason IS NOT NULL
            AND LEN(LTRIM(RTRIM(FallbackReason)))>=8 AND PrinterReady=1 AND QzTrayReady=1)),
        CONSTRAINT CK_R9Order_Due CHECK(ProcessingDueAtUtc>=ObservedAtUtc)
      );
    IF OBJECT_ID('dbo.PemsR9TaskBindings','U') IS NULL
      CREATE TABLE dbo.PemsR9TaskBindings(
        Id varchar(50) NOT NULL PRIMARY KEY REFERENCES dbo.PemsTaskBusinessItems(Id),
        TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
        OrderId varchar(50) NOT NULL REFERENCES dbo.PemsR9Orders(Id),
        SellerId varchar(50) NOT NULL,
        Marketplace varchar(50) NOT NULL,
        CreatedBy varchar(50) NOT NULL,
        CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R9TaskBinding_Order UNIQUE(TaskInstanceId,OrderId),
        CONSTRAINT UQ_R9TaskBinding_Identity UNIQUE(TaskInstanceId,Id)
      );
    IF NOT EXISTS(SELECT 1 FROM sys.indexes
      WHERE object_id=OBJECT_ID('dbo.PemsR9TaskBindings') AND name='IX_R9TaskBinding_Seller')
      CREATE INDEX IX_R9TaskBinding_Seller
        ON dbo.PemsR9TaskBindings(TaskInstanceId,SellerId,CreatedAtUtc,Id);
    IF OBJECT_ID('dbo.PemsR9Manifests','U') IS NULL
      CREATE TABLE dbo.PemsR9Manifests(
        Id varchar(50) NOT NULL PRIMARY KEY,
        SellerId varchar(50) NOT NULL,
        Marketplace varchar(50) NOT NULL,
        SourceAccountId nvarchar(100) COLLATE Latin1_General_100_BIN2 NOT NULL,
        WarehouseId nvarchar(100) NOT NULL,
        Carrier nvarchar(100) NOT NULL,
        ExternalManifestId nvarchar(120) COLLATE Latin1_General_100_BIN2 NOT NULL,
        Method varchar(20) NOT NULL CHECK(Method IN('MANUAL_SCAN','BULK_SELECTION')),
        ExternalReceipt nvarchar(200) NOT NULL,
        RecordedAtUtc datetime2(3) NOT NULL,
        CreatedBy varchar(50) NOT NULL,
        CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R9Manifest_Identity UNIQUE(
          SellerId,Marketplace,SourceAccountId,WarehouseId,Carrier,ExternalManifestId)
      );
    IF OBJECT_ID('dbo.PemsR9LabelBatches','U') IS NULL
      CREATE TABLE dbo.PemsR9LabelBatches(
        Id varchar(50) NOT NULL PRIMARY KEY,
        TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
        VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
        BatchReference nvarchar(120) NOT NULL,
        SourcePath varchar(25) NOT NULL,
        SellerId varchar(50) NOT NULL,
        SourceAccountId nvarchar(100) COLLATE Latin1_General_100_BIN2 NOT NULL,
        WarehouseId nvarchar(100) NOT NULL,
        Attempted int NOT NULL CHECK(Attempted BETWEEN 1 AND 50),
        Succeeded int NOT NULL CHECK(Succeeded BETWEEN 0 AND 50),
        Failed int NOT NULL CHECK(Failed BETWEEN 0 AND 50),
        RecordedAtUtc datetime2(3) NOT NULL,
        ActorId varchar(50) NOT NULL,
        CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT CK_R9BatchCounts CHECK(Attempted=Succeeded+Failed),
        CONSTRAINT UQ_R9Batch_Reference UNIQUE(TaskInstanceId,BatchReference)
      );
    IF OBJECT_ID('dbo.PemsR9OrderEvents','U') IS NULL
      CREATE TABLE dbo.PemsR9OrderEvents(
        Id varchar(50) NOT NULL PRIMARY KEY,
        OrderId varchar(50) NOT NULL REFERENCES dbo.PemsR9Orders(Id),
        TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
        EventType varchar(35) NOT NULL CHECK(EventType IN(
          'INVOICE_RECORDED','LABEL_DOWNLOADED','PRINT_CONFIRMED','PACKED_CONFIRMED',
          'RTD_RECORDED','MANIFEST_ASSOCIATED','PICKUP_READY_RECORDED',
          'DISPATCH_RECORDED','EXCEPTION_RECORDED','EXCEPTION_CLEARED')),
        SourceProvenance varchar(35) NOT NULL,
        ExternalReceipt nvarchar(200) NULL,
        StaffKind varchar(15) NOT NULL CHECK(StaffKind IN('EMPLOYEE','WAREHOUSE','SELLER','CARRIER')),
        PerformedBy nvarchar(200) NOT NULL,
        BatchRunId varchar(50) NULL REFERENCES dbo.PemsR9LabelBatches(Id),
        ManifestId varchar(50) NULL REFERENCES dbo.PemsR9Manifests(Id),
        OccurredAtUtc datetime2(3) NOT NULL,
        Note nvarchar(1200) NOT NULL,
        NextAction nvarchar(1200) NULL,
        NextFollowUpAtUtc datetime2(3) NULL,
        CutoffClassification varchar(30) NULL CHECK(CutoffClassification IS NULL OR
          CutoffClassification IN('BEFORE_CUTOFF','AT_OR_AFTER_CUTOFF','NON_WORKDAY')),
        ActorId varchar(50) NOT NULL,
        TaskRevision int NOT NULL CHECK(TaskRevision>0),
        RecordedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R9OrderEvent_TaskRevision UNIQUE(TaskInstanceId,OrderId,TaskRevision),
        CONSTRAINT CK_R9OrderEvent_Manifest CHECK(
          (EventType='MANIFEST_ASSOCIATED' AND ManifestId IS NOT NULL)
          OR (EventType<>'MANIFEST_ASSOCIATED' AND ManifestId IS NULL)),
        CONSTRAINT CK_R9OrderEvent_Label CHECK(
          (EventType='LABEL_DOWNLOADED' AND BatchRunId IS NOT NULL
            AND CutoffClassification IS NOT NULL)
          OR (EventType<>'LABEL_DOWNLOADED' AND BatchRunId IS NULL
            AND CutoffClassification IS NULL)),
        CONSTRAINT CK_R9OrderEvent_Staff CHECK(
          (EventType='PACKED_CONFIRMED' AND StaffKind IN('WAREHOUSE','SELLER')
            AND ExternalReceipt IS NOT NULL)
          OR (EventType='DISPATCH_RECORDED' AND StaffKind='CARRIER'
            AND ExternalReceipt IS NOT NULL)
          OR (EventType='PICKUP_READY_RECORDED' AND StaffKind IN('WAREHOUSE','SELLER')
            AND ExternalReceipt IS NOT NULL)
          OR (EventType='PRINT_CONFIRMED' AND ExternalReceipt IS NOT NULL)
          OR EventType NOT IN('PACKED_CONFIRMED','DISPATCH_RECORDED',
            'PICKUP_READY_RECORDED','PRINT_CONFIRMED'))
      );
    IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR9OrderEvents')
      AND name='IX_R9OrderEvent_History')
      CREATE INDEX IX_R9OrderEvent_History ON dbo.PemsR9OrderEvents(OrderId,OccurredAtUtc,Id)
        INCLUDE(EventType,TaskInstanceId,NextFollowUpAtUtc);
    IF OBJECT_ID('dbo.PemsR9LabelBatchResults','U') IS NULL
      CREATE TABLE dbo.PemsR9LabelBatchResults(
        Id varchar(50) NOT NULL PRIMARY KEY,
        BatchRunId varchar(50) NOT NULL REFERENCES dbo.PemsR9LabelBatches(Id),
        OrderId varchar(50) NOT NULL REFERENCES dbo.PemsR9Orders(Id),
        Outcome varchar(12) NOT NULL CHECK(Outcome IN('SUCCEEDED','FAILED')),
        ExternalReceipt nvarchar(200) NULL,
        FailureCode nvarchar(80) NULL,
        OccurredAtUtc datetime2(3) NOT NULL,
        Note nvarchar(1200) NOT NULL,
        OrderEventId varchar(50) NULL REFERENCES dbo.PemsR9OrderEvents(Id),
        RecordedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R9BatchResult_Order UNIQUE(BatchRunId,OrderId),
        CONSTRAINT CK_R9BatchResult_Source CHECK(
          (Outcome='SUCCEEDED' AND ExternalReceipt IS NOT NULL
            AND OrderEventId IS NOT NULL AND FailureCode IS NULL)
          OR (Outcome='FAILED' AND FailureCode IS NOT NULL
            AND OrderEventId IS NULL))
      );
    IF OBJECT_ID('dbo.PemsR9ManifestEvents','U') IS NULL
      CREATE TABLE dbo.PemsR9ManifestEvents(
        Id varchar(50) NOT NULL PRIMARY KEY,
        ManifestId varchar(50) NOT NULL REFERENCES dbo.PemsR9Manifests(Id),
        TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
        EventType varchar(24) NOT NULL CHECK(EventType IN('MANIFEST_RECORDED','MANIFEST_CLOSED')),
        SourceProvenance varchar(35) NOT NULL,
        ExternalReceipt nvarchar(200) NOT NULL,
        OccurredAtUtc datetime2(3) NOT NULL,
        Note nvarchar(1200) NOT NULL,
        ActorId varchar(50) NOT NULL,
        RecordedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R9ManifestEvent_Type UNIQUE(ManifestId,EventType)
      );
    IF OBJECT_ID('dbo.PemsR9Submissions','U') IS NULL
      CREATE TABLE dbo.PemsR9Submissions(
        Id varchar(50) NOT NULL PRIMARY KEY,
        TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
        VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
        TaskRevision int NOT NULL CHECK(TaskRevision>0),
        SnapshotJson nvarchar(max) NOT NULL CHECK(ISJSON(SnapshotJson)=1 AND DATALENGTH(SnapshotJson)<=524288),
        SnapshotHash char(64) NOT NULL CHECK(LEN(SnapshotHash)=64),
        SubmittedBy varchar(50) NOT NULL,
        SubmittedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R9Submission_TaskRevision UNIQUE(TaskInstanceId,TaskRevision),
        CONSTRAINT UQ_R9Submission_TaskId UNIQUE(TaskInstanceId,Id)
      );
    IF OBJECT_ID('dbo.PemsR9Reviews','U') IS NULL
      CREATE TABLE dbo.PemsR9Reviews(
        Id varchar(50) NOT NULL PRIMARY KEY,
        TaskInstanceId varchar(50) NOT NULL,
        SubmissionId varchar(50) NOT NULL,
        TaskRevision int NOT NULL,
        ReviewerId varchar(50) NOT NULL,
        Decision varchar(20) NOT NULL CHECK(Decision IN('APPROVE_WORK','RETURN_REWORK')),
        Feedback nvarchar(1500) NULL,
        ReviewedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R9Review_Submission UNIQUE(SubmissionId),
        CONSTRAINT FK_R9Review_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
          REFERENCES dbo.PemsR9Submissions(TaskInstanceId,Id)
      );
  `);
  // Keep previously reviewed R4-R8 profiles and widen only DF admission.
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
              OR (i.Status='PUBLISHED' AND i.ProfileKey='DF_ORDER_OPERATIONS'
                AND JSON_VALUE(i.PolicyJson,'$.schedule.frequency')='MANUAL'
                AND JSON_VALUE(i.PolicyJson,'$.assignment.strategy')='EXPLICIT'
                AND JSON_VALUE(i.PolicyJson,'$.review.mode')='HUMAN'
                AND JSON_VALUE(i.PolicyJson,'$.completion.mode')='MONITORING_DISPOSITION'
                AND JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NOT NULL)))
          THROW 52103,'Only reviewed R4-R9 profiles may publish.',1;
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
          WHERE p.ProfileKey NOT IN('MANAGEMENT_REQUEST','BUY_BOX_RECOVERY','OOS_REPLENISHMENT','ASP_RECONCILIATION','SUPPORT_CASES','SELLER_COMMUNICATION','DF_ORDER_OPERATIONS')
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
      "THROW 52002,'R9 DF changes require active task runtime.',1; END;");
  }
  for(const table of IMMUTABLE){
    await q('CREATE OR ALTER TRIGGER dbo.TR_R9Immutable_'+table+
      ' ON dbo.'+table+' AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; '+
      "IF EXISTS(SELECT 1 FROM deleted) THROW 53110,'R9 order, label and manifest evidence is append only.',1; END;");
  }
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R9OrderIdentity
    ON dbo.PemsR9Orders AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted i
        LEFT JOIN dbo.Sellers s ON s.Id=i.SellerId
        WHERE s.Id IS NULL OR s.IsActive=0 OR s.Marketplace<>i.Marketplace)
        THROW 53111,'A DF order must belong to a current exact seller marketplace.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R9OrderBinding
    ON dbo.PemsR9TaskBindings AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted b
        LEFT JOIN dbo.PemsTaskBusinessItems x ON x.Id=b.Id
          AND x.TaskInstanceId=b.TaskInstanceId AND x.Kind='ORDER_SHIPMENT'
          AND x.SellerId=b.SellerId AND x.Marketplace=b.Marketplace
        LEFT JOIN dbo.PemsR9Orders o ON o.Id=b.OrderId
          AND o.SellerId=b.SellerId AND o.Marketplace=b.Marketplace
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=b.TaskInstanceId
        LEFT JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId
        WHERE x.Id IS NULL OR o.Id IS NULL OR t.Id IS NULL
          OR x.SourceAccountId<>o.SourceAccountId
          OR v.ProfileKey<>'DF_ORDER_OPERATIONS' OR t.AssignedTo<>b.CreatedBy
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=b.TaskInstanceId
              AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53112,'DF order assignment must match approved seller, source and task grant.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R9OrderEvent
    ON dbo.PemsR9OrderEvents AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted e
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=e.TaskInstanceId
        LEFT JOIN dbo.PemsR9TaskBindings b
          ON b.TaskInstanceId=e.TaskInstanceId AND b.OrderId=e.OrderId
        LEFT JOIN dbo.PemsR9Orders o ON o.Id=e.OrderId
        LEFT JOIN dbo.PemsR9Manifests m ON m.Id=e.ManifestId
        LEFT JOIN dbo.PemsR9LabelBatches batch ON batch.Id=e.BatchRunId
        WHERE t.Id IS NULL OR b.Id IS NULL OR o.Id IS NULL
          OR NOT(t.Status='IN_PROGRESS' OR
            (t.Status='APPROVED' AND e.EventType='DISPATCH_RECORDED'))
          OR t.AssignedTo<>e.ActorId
          OR e.TaskRevision<>t.ReplacementRevision+1
          OR (e.EventType IN('INVOICE_RECORDED','RTD_RECORDED',
            'MANIFEST_ASSOCIATED','PRINT_CONFIRMED','PACKED_CONFIRMED',
            'PICKUP_READY_RECORDED','DISPATCH_RECORDED') AND
            (e.ExternalReceipt IS NULL OR LEN(LTRIM(RTRIM(e.ExternalReceipt)))<4))
          OR (e.EventType IN('PRINT_CONFIRMED','PACKED_CONFIRMED',
            'PICKUP_READY_RECORDED') AND e.SourceProvenance<>'WAREHOUSE_ATTESTATION')
          OR (e.EventType='DISPATCH_RECORDED' AND
            (e.SourceProvenance<>'CARRIER_RECEIPT' OR e.StaffKind<>'CARRIER'))
          OR (e.EventType='MANIFEST_ASSOCIATED' AND (
            m.Id IS NULL OR m.SellerId<>o.SellerId
            OR m.Marketplace<>o.Marketplace OR m.SourceAccountId<>o.SourceAccountId
            OR m.WarehouseId<>o.WarehouseId OR m.Carrier<>o.Carrier))
          OR (e.EventType='LABEL_DOWNLOADED' AND (
            batch.Id IS NULL OR batch.TaskInstanceId<>t.Id
            OR batch.SourcePath<>o.SourcePath OR batch.SellerId<>o.SellerId))
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=e.TaskInstanceId
              AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53113,'DF order stage requires assigned worker, exact item and receipt grant.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R9ManifestEvent
    ON dbo.PemsR9ManifestEvents AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted e
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=e.TaskInstanceId
        LEFT JOIN dbo.PemsR9Manifests m ON m.Id=e.ManifestId
        WHERE t.Id IS NULL OR m.Id IS NULL
          OR NOT(t.Status='IN_PROGRESS' OR
            (t.Status='APPROVED' AND e.EventType='MANIFEST_CLOSED'))
          OR t.AssignedTo<>e.ActorId
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b
            WHERE b.TaskInstanceId=t.Id AND b.SellerId=m.SellerId
              AND b.MarketplaceSnapshot=m.Marketplace)
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=e.TaskInstanceId
              AND g.TransactionId=CURRENT_TRANSACTION_ID())
          OR (e.EventType='MANIFEST_CLOSED' AND (
            NOT EXISTS(SELECT 1 FROM dbo.PemsR9OrderEvents assoc
              WHERE assoc.ManifestId=e.ManifestId AND assoc.EventType='MANIFEST_ASSOCIATED')
            OR EXISTS(SELECT 1 FROM dbo.PemsR9OrderEvents assoc
              WHERE assoc.ManifestId=e.ManifestId AND assoc.EventType='MANIFEST_ASSOCIATED'
              AND NOT EXISTS(SELECT 1 FROM dbo.PemsR9OrderEvents dispatched
                WHERE dispatched.OrderId=assoc.OrderId AND dispatched.EventType='DISPATCH_RECORDED'
                  AND dispatched.OccurredAtUtc>=assoc.OccurredAtUtc)))))
        THROW 53114,'A manifest close must follow evidenced dispatch of every associated order.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R9LabelBatchResult
    ON dbo.PemsR9LabelBatchResults AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted r
        LEFT JOIN dbo.PemsR9LabelBatches b ON b.Id=r.BatchRunId
        LEFT JOIN dbo.PemsR9Orders o ON o.Id=r.OrderId
        LEFT JOIN dbo.PemsR9OrderEvents e ON e.Id=r.OrderEventId
        WHERE b.Id IS NULL OR o.Id IS NULL OR o.SellerId<>b.SellerId
          OR o.SourceAccountId<>b.SourceAccountId OR o.WarehouseId<>b.WarehouseId
          OR o.SourcePath<>b.SourcePath
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsR9TaskBindings bound
            WHERE bound.TaskInstanceId=b.TaskInstanceId
              AND bound.OrderId=r.OrderId
              AND bound.SellerId=b.SellerId)
          OR (r.Outcome='SUCCEEDED' AND (e.Id IS NULL
            OR e.OrderId<>r.OrderId OR e.TaskInstanceId<>b.TaskInstanceId
            OR e.BatchRunId<>b.Id OR e.EventType<>'LABEL_DOWNLOADED'))
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=b.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53115,'Every DF label batch result must match its exact source order and recorded event.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R9Submission
    ON dbo.PemsR9Submissions AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted s
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=s.TaskInstanceId
        WHERE t.Id IS NULL OR t.Status<>'SUBMITTED'
          OR t.AssignedTo<>s.SubmittedBy
          OR t.ReplacementVersionId<>s.VersionId
          OR t.ReplacementRevision<>s.TaskRevision
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=s.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53116,'DF work submission must seal exact task and current source facts.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R9Review
    ON dbo.PemsR9Reviews AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted r
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=r.TaskInstanceId
        WHERE t.Id IS NULL OR t.Status NOT IN('APPROVED','REWORK')
          OR t.ReviewerId<>r.ReviewerId OR t.AssignedTo=r.ReviewerId
          OR t.ReplacementRevision<>r.TaskRevision
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=r.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53117,'DF work acceptance requires the current independent reviewer.',1;
    END;`);
  await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,TABLES,IMMUTABLE,GUARDS};
