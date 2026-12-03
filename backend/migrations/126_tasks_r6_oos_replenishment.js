'use strict';
// Additive canonical OOS monitoring. Older OOS runs, incidents and reviews remain
// authoritative historical objects. No task is published or assigned on migration.
const TABLES=Object.freeze([
  'PemsR6OosPolicies','PemsR6OosItems','PemsR6OosActions',
  'PemsR6OosSubmissions','PemsR6OosReviews'
]);
const IMMUTABLE=Object.freeze([
  'PemsR6OosPolicies','PemsR6OosItems','PemsR6OosActions',
  'PemsR6OosSubmissions','PemsR6OosReviews'
]);
async function up(pool,sql){
 const tx=new sql.Transaction(pool);
 await tx.begin();
 try{
  const q=statement=>tx.request().query(statement);
  await q(`
    IF OBJECT_ID('dbo.PemsR5BuyBoxPolicies','U') IS NULL
       OR OBJECT_ID('dbo.OosIncidents','U') IS NULL
       OR OBJECT_ID('dbo.PemsTaskOccurrenceIdentities','U') IS NULL
       OR OBJECT_ID('dbo.PemsR4AdmissionGrants','U') IS NULL
       THROW 52600,'R6 requires canonical R5 and legacy OOS history migrations.',1;
    IF NOT EXISTS(SELECT 1 FROM dbo.PemsTaskProfiles WHERE ProfileKey='OOS_REPLENISHMENT')
       THROW 52601,'Canonical DLY-004 profile must be installed before R6.',1;
    IF OBJECT_ID('dbo.PemsR6OosPolicies','U') IS NULL
      CREATE TABLE dbo.PemsR6OosPolicies(
        VersionId varchar(50) NOT NULL PRIMARY KEY REFERENCES dbo.PemsTaskTemplateVersions(Id),
        ConfigJson nvarchar(max) NOT NULL CHECK(ISJSON(ConfigJson)=1 AND DATALENGTH(ConfigJson)<=65536),
        ConfigHash char(64) NOT NULL CHECK(LEN(ConfigHash)=64),
        CreatedBy varchar(50) NOT NULL,
        CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
      );
    IF OBJECT_ID('dbo.PemsR6OosItems','U') IS NULL
      CREATE TABLE dbo.PemsR6OosItems(
        Id varchar(50) NOT NULL PRIMARY KEY REFERENCES dbo.PemsTaskCatalogItems(Id),
        TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
        SellerId varchar(50) NOT NULL,
        Marketplace varchar(50) NOT NULL,
        CatalogId varchar(50) NOT NULL,
        AsinCode nvarchar(100) NOT NULL,
        LegacyIncidentId varchar(50) NOT NULL,
        OpenedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R6Item_Task UNIQUE(TaskInstanceId,Id),
        CONSTRAINT UQ_R6Item_LegacyIncident UNIQUE(TaskInstanceId,LegacyIncidentId)
      );
    IF OBJECT_ID('dbo.PemsR6OosActions','U') IS NULL
      CREATE TABLE dbo.PemsR6OosActions(
        Id varchar(50) NOT NULL PRIMARY KEY,
        TaskInstanceId varchar(50) NOT NULL,
        ItemId varchar(50) NOT NULL,
        Disposition varchar(30) NOT NULL CHECK(Disposition IN(
          'INVESTIGATING','SELLER_CONTACTED','WAITING_FOR_STOCK',
          'REPLENISHMENT_CONFIRMED','ESCALATION_REQUESTED')),
        Note nvarchar(2000) NOT NULL CHECK(LEN(LTRIM(RTRIM(Note)))>=5),
        SourceKey varchar(30) NOT NULL CHECK(SourceKey IN(
          'RETAILOPS','BRAND_CENTRAL','VENDOR_CENTRAL','MANUAL')),
        ExternalReceipt nvarchar(200) NULL,
        EtaDate date NULL,FollowUpDate date NULL,
        ActorId varchar(50) NOT NULL,
        TaskRevision int NOT NULL CHECK(TaskRevision>0),
        CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT FK_R6Action_Item FOREIGN KEY(TaskInstanceId,ItemId)
          REFERENCES dbo.PemsR6OosItems(TaskInstanceId,Id)
      );
    IF OBJECT_ID('dbo.PemsR6OosSubmissions','U') IS NULL
      CREATE TABLE dbo.PemsR6OosSubmissions(
        Id varchar(50) NOT NULL PRIMARY KEY,
        TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
        VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
        TaskRevision int NOT NULL CHECK(TaskRevision>0),
        SnapshotJson nvarchar(max) NOT NULL CHECK(ISJSON(SnapshotJson)=1 AND DATALENGTH(SnapshotJson)<=524288),
        SnapshotHash char(64) NOT NULL CHECK(LEN(SnapshotHash)=64),
        SubmittedBy varchar(50) NOT NULL,
        SubmittedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R6Submission_Revision UNIQUE(TaskInstanceId,TaskRevision),
        CONSTRAINT UQ_R6Submission_Task UNIQUE(TaskInstanceId,Id)
      );
    IF OBJECT_ID('dbo.PemsR6OosReviews','U') IS NULL
      CREATE TABLE dbo.PemsR6OosReviews(
        Id varchar(50) NOT NULL PRIMARY KEY,
        TaskInstanceId varchar(50) NOT NULL,
        SubmissionId varchar(50) NOT NULL,
        ReviewerId varchar(50) NOT NULL,
        TaskRevision int NOT NULL CHECK(TaskRevision>0),
        Decision varchar(20) NOT NULL CHECK(Decision IN('APPROVE_WORK','RETURN_REWORK')),
        Feedback nvarchar(2000) NULL,
        CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_R6Review_Submission UNIQUE(SubmissionId),
        CONSTRAINT FK_R6Review_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
          REFERENCES dbo.PemsR6OosSubmissions(TaskInstanceId,Id)
      );
    IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR6OosItems') AND name='IX_R6Items_Scope')
      CREATE INDEX IX_R6Items_Scope ON dbo.PemsR6OosItems(TaskInstanceId,SellerId,AsinCode);
    IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR6OosActions') AND name='IX_R6Actions_Work')
      CREATE INDEX IX_R6Actions_Work ON dbo.PemsR6OosActions(TaskInstanceId,ItemId,TaskRevision DESC);
  `);
  // Preserve the existing R4 management and R5 Buy Box publication/admission
  // cases verbatim. R7+ continue to be denied by SQL.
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
              AND JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NOT NULL)))
          THROW 52103,'Only approved R4, R5 and R6 profiles may publish.',1;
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
          WHERE p.ProfileKey NOT IN('MANAGEMENT_REQUEST','BUY_BOX_RECOVERY','OOS_REPLENISHMENT')
            OR v.Id IS NULL OR v.Status<>'PUBLISHED' OR v.ContractSchemaVersion<>1
            OR v.ProfileKey<>p.ProfileKey OR i.Status<>'DRAFT'
            OR (p.ProfileKey='MANAGEMENT_REQUEST' AND
              ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>'MANAGEMENT_REQUEST_V1')
            OR (p.ProfileKey='BUY_BOX_RECOVERY' AND
              ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>'BUY_BOX_RECOVERY_V1')
            OR (p.ProfileKey='OOS_REPLENISHMENT' AND
              ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>'OOS_REPLENISHMENT_V1')
            OR NOT EXISTS(SELECT 1 FROM dbo.PemsR4AdmissionGrants g
              WHERE g.TransactionId=CURRENT_TRANSACTION_ID()
                AND g.TemplateId=i.TemplateId AND g.VersionId=i.ReplacementVersionId))
          THROW 52111,'Canonical task requires a pinned approved renderer and transaction grant.',1;
      END;`);
  for(const table of TABLES){
    await q(`CREATE OR ALTER TRIGGER dbo.TR_TasksControl_${table}
      ON dbo.${table} AFTER INSERT,UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN;
        IF NOT EXISTS(SELECT 1 FROM dbo.TasksRuntimeControl WITH(HOLDLOCK)
          WHERE ControlId=1 AND Mode IN('OPEN','DRAINING'))
          THROW 52002,'R6 writes retired or control unavailable.',1;
      END;`);
  }
  for(const table of IMMUTABLE){
    await q(`CREATE OR ALTER TRIGGER dbo.TR_R6Immutable_${table}
      ON dbo.${table} AFTER UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted)
          THROW 52610,'R6 historical policy, items, actions, submissions and reviews are immutable.',1;
      END;`);
  }
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R6ItemIdentity
    ON dbo.PemsR6OosItems AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted i
        LEFT JOIN dbo.PemsTaskCatalogItems c ON c.Id=i.Id
        LEFT JOIN dbo.OosIncidents old ON old.Id=i.LegacyIncidentId
        WHERE c.Id IS NULL OR c.TaskInstanceId<>i.TaskInstanceId OR
          c.SellerId<>i.SellerId OR c.Marketplace<>i.Marketplace OR
          c.CatalogId<>i.CatalogId OR c.AsinCode<>i.AsinCode OR
          c.SignalCode<>'OOS' OR old.Id IS NULL OR
          old.SellerId<>i.SellerId OR old.Channel<>i.Marketplace OR
          old.AsinCode<>i.AsinCode OR old.Status<>'OPEN')
        THROW 52611,'R6 items must pin the exact current open legacy incident and catalog identity.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R6ActionWrite
    ON dbo.PemsR6OosActions AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted a JOIN dbo.PemsTaskInstances t ON t.Id=a.TaskInstanceId
        WHERE t.Status<>'IN_PROGRESS' OR a.TaskRevision<>t.ReplacementRevision+1
          OR a.ActorId<>t.AssignedTo OR NOT EXISTS(
            SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 52612,'R6 action requires current executor, revision and transaction write grant.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R6SubmissionWrite
    ON dbo.PemsR6OosSubmissions AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted s JOIN dbo.PemsTaskInstances t ON t.Id=s.TaskInstanceId
        WHERE t.Status<>'SUBMITTED' OR t.ReplacementVersionId<>s.VersionId OR
          t.ReplacementRevision<>s.TaskRevision OR t.AssignedTo<>s.SubmittedBy
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 52613,'R6 submission must match sealed current execution.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R6ReviewWrite
    ON dbo.PemsR6OosReviews AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted r JOIN dbo.PemsTaskInstances t ON t.Id=r.TaskInstanceId
        WHERE t.Status NOT IN('APPROVED','REWORK') OR t.ReplacementRevision<>r.TaskRevision
          OR r.ReviewerId<>t.ReviewerId OR r.ReviewerId=t.AssignedTo
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 52614,'R6 review requires the independent reviewer and current transaction.',1;
    END;`);
  await tx.commit();
 } catch(err){await tx.rollback().catch(()=>{});throw err;}
}
module.exports={up,TABLES,IMMUTABLE};
