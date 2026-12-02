'use strict';

// R4 is an additive, opt-in Management Request vertical. The existing task
// instance is the single lifecycle authority. The tables below store only
// immutable request data, employee drafts, sealed submissions, evidence,
// independent decisions and append-only events. No row is seeded or scheduled.
const TABLES = Object.freeze([
  'PemsR4ManagementRequests', 'PemsR4ManagementDrafts', 'PemsR4ManagementEvidence',
  'PemsR4ManagementSubmissions', 'PemsR4ManagementReviews', 'PemsR4ManagementEvents',
  'PemsR4AdmissionGrants',
]);
const IMMUTABLE = Object.freeze(TABLES.filter(name => !['PemsR4ManagementDrafts','PemsR4AdmissionGrants'].includes(name)));


async function up(pool, sql) {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const q = statement => tx.request().query(statement);
    await q(`
      IF OBJECT_ID('dbo.PemsTaskProfiles','U') IS NULL OR
         OBJECT_ID('dbo.PemsTaskCoreCommandReceipts','U') IS NULL OR
         OBJECT_ID('dbo.PemsReplacementWriteGrants','U') IS NULL OR
         OBJECT_ID('dbo.PemsTaskTemplateVersions','U') IS NULL
        THROW 52301,'R4 requires completed task rebuild migrations 115 through 122.',1;
      IF NOT EXISTS(SELECT 1 FROM dbo.PemsTaskProfiles WHERE ProfileKey='MANAGEMENT_REQUEST')
        THROW 52302,'R4 DLY-009 profile identity is missing.',1;
      IF OBJECT_ID('dbo.PemsR4AdmissionGrants','U') IS NULL
        CREATE TABLE dbo.PemsR4AdmissionGrants(
          TransactionId bigint NOT NULL PRIMARY KEY,
          TemplateId varchar(50) NOT NULL,
          VersionId varchar(50) NOT NULL,
          GrantedBy varchar(50) NOT NULL,
          CONSTRAINT FK_R4Grant_Template FOREIGN KEY(TemplateId) REFERENCES dbo.PemsTaskTemplates(Id),
          CONSTRAINT FK_R4Grant_Version FOREIGN KEY(TemplateId,VersionId)
            REFERENCES dbo.PemsTaskTemplateVersions(TemplateId,Id)
        );
      IF OBJECT_ID('dbo.PemsR4ManagementRequests','U') IS NULL
        CREATE TABLE dbo.PemsR4ManagementRequests(
          TaskInstanceId varchar(50) NOT NULL PRIMARY KEY,
          Category varchar(40) NOT NULL,
          Objective nvarchar(1500) NOT NULL CHECK(LEN(LTRIM(RTRIM(Objective)))>=8),
          SuccessCriteria nvarchar(3000) NOT NULL CHECK(LEN(LTRIM(RTRIM(SuccessCriteria)))>=8),
          DeliverableKind varchar(12) NOT NULL CHECK(DeliverableKind IN('TEXT','DATE','BOOLEAN','DECIMAL')),
          DeliverableLabel nvarchar(180) NOT NULL,
          MinimumEvidence tinyint NOT NULL DEFAULT 0 CHECK(MinimumEvidence BETWEEN 0 AND 5),
          CreatedBy varchar(50) NOT NULL,
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT FK_R4Request_Task FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsTaskInstances(Id)
        );
      IF OBJECT_ID('dbo.PemsR4ManagementDrafts','U') IS NULL
        CREATE TABLE dbo.PemsR4ManagementDrafts(
          TaskInstanceId varchar(50) NOT NULL PRIMARY KEY,
          Revision int NOT NULL DEFAULT 0 CHECK(Revision>=0),
          OutputJson nvarchar(max) NULL CHECK(OutputJson IS NULL OR (ISJSON(OutputJson)=1 AND DATALENGTH(OutputJson)<=32768)),
          Blocker nvarchar(2000) NULL,
          UpdatedBy varchar(50) NULL,
          UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT FK_R4Draft_Task FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsR4ManagementRequests(TaskInstanceId)
        );
      IF OBJECT_ID('dbo.PemsR4ManagementEvidence','U') IS NULL
        CREATE TABLE dbo.PemsR4ManagementEvidence(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          FileName nvarchar(160) NOT NULL,
          TaskRevision int NOT NULL CHECK(TaskRevision>0),
          MimeType varchar(30) NOT NULL CHECK(MimeType IN('application/pdf','image/png','image/jpeg')),
          Content varbinary(max) NOT NULL CHECK(DATALENGTH(Content) BETWEEN 1 AND 524288),
          ContentHash char(64) NOT NULL,
          UploadedBy varchar(50) NOT NULL,
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT FK_R4Evidence_Task FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsR4ManagementRequests(TaskInstanceId)
        );
      IF OBJECT_ID('dbo.PemsR4ManagementSubmissions','U') IS NULL
        CREATE TABLE dbo.PemsR4ManagementSubmissions(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          TaskRevision int NOT NULL CHECK(TaskRevision>0),
          OutputJson nvarchar(max) NOT NULL CHECK(ISJSON(OutputJson)=1 AND DATALENGTH(OutputJson)<=32768),
          OutputHash char(64) NOT NULL,
          EvidenceIdsJson nvarchar(max) NOT NULL CHECK(ISJSON(EvidenceIdsJson)=1),
          SubmittedBy varchar(50) NOT NULL,
          SubmittedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT UQ_R4Submission_Revision UNIQUE(TaskInstanceId,TaskRevision),
          CONSTRAINT UQ_R4Submission_Task UNIQUE(TaskInstanceId,Id),
          CONSTRAINT FK_R4Submission_Task FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsR4ManagementRequests(TaskInstanceId)
        );
      IF OBJECT_ID('dbo.PemsR4ManagementReviews','U') IS NULL
        CREATE TABLE dbo.PemsR4ManagementReviews(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          SubmissionId varchar(50) NOT NULL UNIQUE,
          ReviewerId varchar(50) NOT NULL,
          Decision varchar(10) NOT NULL CHECK(Decision IN('APPROVE','REWORK')),
          Feedback nvarchar(2000) NULL,
          ReviewedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT FK_R4Review_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
            REFERENCES dbo.PemsR4ManagementSubmissions(TaskInstanceId,Id)
        );
      IF OBJECT_ID('dbo.PemsR4ManagementEvents','U') IS NULL
        CREATE TABLE dbo.PemsR4ManagementEvents(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          Revision int NOT NULL CHECK(Revision>=0),
          Action varchar(30) NOT NULL,
          ActorId varchar(50) NOT NULL,
          DetailsJson nvarchar(max) NOT NULL CHECK(ISJSON(DetailsJson)=1 AND DATALENGTH(DetailsJson)<=32768),
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT UQ_R4Event_Revision UNIQUE(TaskInstanceId,Revision),
          CONSTRAINT FK_R4Event_Task FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsR4ManagementRequests(TaskInstanceId)
        );
    `);
    await q(`
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR4ManagementSubmissions') AND name='IX_R4Submission_Task')
        CREATE INDEX IX_R4Submission_Task ON dbo.PemsR4ManagementSubmissions(TaskInstanceId,TaskRevision DESC);
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR4ManagementEvidence') AND name='IX_R4Evidence_Task')
        CREATE INDEX IX_R4Evidence_Task ON dbo.PemsR4ManagementEvidence(TaskInstanceId,CreatedAtUtc);
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR4ManagementEvents') AND name='IX_R4Event_Task')
        CREATE INDEX IX_R4Event_Task ON dbo.PemsR4ManagementEvents(TaskInstanceId,CreatedAtUtc);
    `);
    // Preserve every R2 invariant except the explicit DLY-009 publication
    // exception. The allowed envelope is narrow and still requires a separate
    // manager command, active account, policy validation and seller scope.
    await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskCanonicalVersion
      ON dbo.PemsTaskTemplateVersions AFTER INSERT,UPDATE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=i.TemplateId
          WHERE d.Id IS NULL AND i.ContractSchemaVersion IS NULL)
          THROW 52102,'Profile-bound templates require a canonical contract version.',1;
        IF EXISTS(SELECT 1 FROM inserted i
          WHERE i.ContractSchemaVersion IS NOT NULL AND i.Status<>'DRAFT'
            AND NOT (i.Status='PUBLISHED' AND i.ProfileKey='MANAGEMENT_REQUEST'
              AND JSON_VALUE(i.PolicyJson,'$.schedule.frequency')='MANUAL'
              AND JSON_VALUE(i.PolicyJson,'$.review.mode')='HUMAN'
              AND JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NOT NULL
              AND JSON_VALUE(i.PolicyJson,'$.completion.mode')='DELIVERABLES'
              AND JSON_VALUE(i.PolicyJson,'$.assignment.strategy')='EXPLICIT'
              AND JSON_VALUE(i.PolicyJson,'$.completion.criteria') IS NOT NULL))
          THROW 52103,'Only approved R4 management profiles may publish.',1;
        IF EXISTS(SELECT 1 FROM inserted i
          LEFT JOIN deleted d ON d.Id=i.Id
          WHERE i.ContractSchemaVersion=1 AND i.Status='PUBLISHED'
            AND (d.Id IS NULL OR d.Status<>'PUBLISHED')
            AND NOT EXISTS(SELECT 1 FROM dbo.TasksRuntimeControl
              WHERE ControlId=1 AND Mode='OPEN'))
          THROW 52001,'Canonical publishing is paused by task runtime controls.',1;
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
          WHERE p.ProfileKey<>'MANAGEMENT_REQUEST'
             OR v.Id IS NULL OR v.Status<>'PUBLISHED' OR v.ContractSchemaVersion<>1
             OR v.ProfileKey<>p.ProfileKey OR i.Status<>'DRAFT'
             OR JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer')<>'MANAGEMENT_REQUEST_V1'
             OR NOT EXISTS(SELECT 1 FROM dbo.PemsR4AdmissionGrants g
               WHERE g.TransactionId=CURRENT_TRANSACTION_ID()
                 AND g.TemplateId=i.TemplateId AND g.VersionId=i.ReplacementVersionId))
          THROW 52111,'Canonical task admission requires the approved R4 renderer and pinned version.',1;
      END;`);
    for (const table of TABLES) {
      await q(`CREATE OR ALTER TRIGGER dbo.TR_TasksControl_${table}
        ON dbo.${table} AFTER INSERT,UPDATE,DELETE AS
        BEGIN SET NOCOUNT ON;
          IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN;
          DECLARE @mode varchar(12);
          SELECT @mode=Mode FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1;
          IF @mode IS NULL OR @mode='RETIRED' OR @mode NOT IN('OPEN','DRAINING')
            THROW 52002,'R4 task writes are not permitted by current runtime controls.',1;
          IF '${table}'='PemsR4AdmissionGrants' AND @mode<>'OPEN'
            AND EXISTS(SELECT 1 FROM inserted)
            THROW 52001,'New management admissions are paused.',1;
        END;`);
    }
    for (const table of IMMUTABLE) {
      await q(`CREATE OR ALTER TRIGGER dbo.TR_R4Immutable_${table}
        ON dbo.${table} AFTER UPDATE,DELETE AS
        BEGIN SET NOCOUNT ON;
          IF EXISTS(SELECT 1 FROM deleted)
            THROW 52310,'R4 submitted history and request definitions are immutable.',1;
        END;`);
    }
    await q(`CREATE OR ALTER TRIGGER dbo.TR_R4DraftIdentity
      ON dbo.PemsR4ManagementDrafts AFTER UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.TaskInstanceId=d.TaskInstanceId
          WHERE i.TaskInstanceId IS NULL OR i.Revision<>d.Revision+1)
          THROW 52311,'R4 draft identity or revision cannot change.',1;
      END;`);
    await tx.commit();
  } catch (error) { await tx.rollback().catch(() => {}); throw error; }
}

module.exports = { up, TABLES, IMMUTABLE };
