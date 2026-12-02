'use strict';

// R5 is additive. Prior DLY-009 records, Studio drafts, source observations,
// task history, and R1 worker controls remain intact. Nothing is scheduled
// or published by applying this migration.
const TABLES=Object.freeze([
  'PemsR5BuyBoxPolicies','PemsR5BuyBoxItems','PemsR5BuyBoxActions',
  'PemsR5BuyBoxSubmissions','PemsR5VerificationJobs','PemsR5VerificationAttempts',
  'PemsR5TrustedProofs','PemsR5Escalations','PemsR5WorkReviews'
]);
const IMMUTABLE=Object.freeze([
  'PemsR5BuyBoxPolicies','PemsR5BuyBoxActions','PemsR5BuyBoxSubmissions',
  'PemsR5VerificationAttempts','PemsR5TrustedProofs','PemsR5Escalations','PemsR5WorkReviews'
]);
async function up(pool,sql){
  const tx=new sql.Transaction(pool);await tx.begin();
  try{
    const q=statement=>tx.request().query(statement);
    await q(`
      IF OBJECT_ID('dbo.PemsR4AdmissionGrants','U') IS NULL
        OR OBJECT_ID('dbo.PemsTaskIncidents','U') IS NULL
        OR OBJECT_ID('dbo.PemsBbxObservations','U') IS NULL
        OR OBJECT_ID('dbo.PemsTaskOccurrenceIdentities','U') IS NULL
        THROW 52500,'R5 requires R1-R4, source and observation migrations.',1;
      IF NOT EXISTS(SELECT 1 FROM dbo.PemsTaskProfiles WHERE ProfileKey='BUY_BOX_RECOVERY')
        THROW 52501,'DLY-002 canonical profile is not installed.',1;
      IF OBJECT_ID('dbo.PemsR5BuyBoxPolicies','U') IS NULL
        CREATE TABLE dbo.PemsR5BuyBoxPolicies(
          VersionId varchar(50) NOT NULL PRIMARY KEY REFERENCES dbo.PemsTaskTemplateVersions(Id),
          ConfigJson nvarchar(max) NOT NULL CHECK(ISJSON(ConfigJson)=1 AND DATALENGTH(ConfigJson)<=65536),
          ConfigHash char(64) NOT NULL CHECK(LEN(ConfigHash)=64),
          CreatedBy varchar(50) NOT NULL,
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
        );
      IF OBJECT_ID('dbo.PemsR5BuyBoxItems','U') IS NULL
        CREATE TABLE dbo.PemsR5BuyBoxItems(
          Id varchar(50) NOT NULL PRIMARY KEY REFERENCES dbo.PemsTaskCatalogItems(Id),
          TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
          SellerId varchar(50) NOT NULL,
          Marketplace varchar(50) NOT NULL,
          CatalogId varchar(50) NOT NULL,
          AsinCode nvarchar(100) NOT NULL,
          MerchantIdsJson nvarchar(max) NOT NULL CHECK(ISJSON(MerchantIdsJson)=1),
          IncidentId varchar(50) NULL REFERENCES dbo.PemsTaskIncidents(Id),
          BaselineObservationId varchar(50) NULL REFERENCES dbo.PemsBbxObservations(Id),
          Outcome varchar(18) NOT NULL DEFAULT 'OPEN'
            CHECK(Outcome IN('OPEN','VERIFIED','ESCALATED','EXCLUDED')),
          VerifiedProofId varchar(50) NULL,
          OutcomeUpdatedAtUtc datetime2(3) NULL,
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT UQ_R5Item_Parent UNIQUE(TaskInstanceId,Id)
        );
      IF OBJECT_ID('dbo.PemsR5BuyBoxActions','U') IS NULL
        CREATE TABLE dbo.PemsR5BuyBoxActions(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          ItemId varchar(50) NOT NULL,
          SuspectedCause varchar(16) NOT NULL
            CHECK(SuspectedCause IN('UNKNOWN','INVENTORY','PRICE','LISTING','ELIGIBILITY','FULFILLMENT','OTHER')),
          EvidenceLevel varchar(22) NOT NULL
            CHECK(EvidenceLevel IN('SUSPECTED','OBSERVED_CONDITION','EXTERNALLY_CONFIRMED')),
          Disposition varchar(18) NOT NULL
            CHECK(Disposition IN('ACTION_TAKEN','WAITING_SELLER','WAITING_MANAGER','INVESTIGATING')),
          Note nvarchar(2000) NOT NULL CHECK(LEN(LTRIM(RTRIM(Note)))>=5),
          CaseReference nvarchar(180) NULL,
          ActorId varchar(50) NOT NULL,
          TaskRevision int NOT NULL CHECK(TaskRevision>0),
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT FK_R5Action_Item FOREIGN KEY(TaskInstanceId,ItemId)
            REFERENCES dbo.PemsR5BuyBoxItems(TaskInstanceId,Id)
        );
      IF OBJECT_ID('dbo.PemsR5BuyBoxSubmissions','U') IS NULL
        CREATE TABLE dbo.PemsR5BuyBoxSubmissions(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
          VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
          TaskRevision int NOT NULL CHECK(TaskRevision>0),
          SnapshotJson nvarchar(max) NOT NULL CHECK(ISJSON(SnapshotJson)=1 AND DATALENGTH(SnapshotJson)<=524288),
          SnapshotHash char(64) NOT NULL CHECK(LEN(SnapshotHash)=64),
          SubmittedBy varchar(50) NOT NULL,
          SubmittedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT UQ_R5Submission_TaskRevision UNIQUE(TaskInstanceId,TaskRevision),
          CONSTRAINT UQ_R5Submission_TaskId UNIQUE(TaskInstanceId,Id)
        );
      IF OBJECT_ID('dbo.PemsR5VerificationJobs','U') IS NULL
        CREATE TABLE dbo.PemsR5VerificationJobs(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          ItemId varchar(50) NOT NULL,
          SubmissionId varchar(50) NOT NULL,
          VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
          TaskRevision int NOT NULL,
          RuntimeEpoch int NOT NULL CHECK(RuntimeEpoch>=0),
          PolicyHash char(64) NOT NULL,
          State varchar(14) NOT NULL
            CHECK(State IN('PENDING','LEASED','RETRY','RECOVERED','ESCALATED','CANCELLED')),
          DueAtUtc datetime2(3) NOT NULL,
          DeadlineAtUtc datetime2(3) NOT NULL,
          NextAttemptAtUtc datetime2(3) NOT NULL,
          AttemptCount int NOT NULL DEFAULT 0 CHECK(AttemptCount>=0),
          MaxAttempts int NOT NULL CHECK(MaxAttempts BETWEEN 1 AND 50),
          LeaseToken varchar(50) NULL,
          LeaseUntilUtc datetime2(3) NULL,
          LastDiagnostic varchar(70) NULL,
          VerifiedProofId varchar(50) NULL,
          UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT FK_R5Job_Item FOREIGN KEY(TaskInstanceId,ItemId)
            REFERENCES dbo.PemsR5BuyBoxItems(TaskInstanceId,Id),
          CONSTRAINT FK_R5Job_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
            REFERENCES dbo.PemsR5BuyBoxSubmissions(TaskInstanceId,Id),
          CONSTRAINT UQ_R5Job_Work UNIQUE(SubmissionId,ItemId),
          CONSTRAINT CK_R5Job_Lease CHECK(
            (State='LEASED' AND LeaseToken IS NOT NULL AND LeaseUntilUtc IS NOT NULL)
            OR (State<>'LEASED' AND LeaseToken IS NULL AND LeaseUntilUtc IS NULL))
        );
      IF OBJECT_ID('dbo.PemsR5TrustedProofs','U') IS NULL
        CREATE TABLE dbo.PemsR5TrustedProofs(
          Id varchar(50) NOT NULL PRIMARY KEY,
          JobId varchar(50) NOT NULL REFERENCES dbo.PemsR5VerificationJobs(Id),
          ObservationId varchar(50) NOT NULL UNIQUE REFERENCES dbo.PemsBbxObservations(Id),
          AdapterKey varchar(50) NOT NULL,
          ProviderRequestId varchar(100) NOT NULL,
          ContextKey varchar(40) NOT NULL,
          ObservedAtUtc datetime2(3) NOT NULL,
          RequestStartedAtUtc datetime2(3) NOT NULL,
          CapturedAtUtc datetime2(3) NOT NULL,
          PinnedPolicyHash char(64) NOT NULL,
          PayloadHash char(64) NOT NULL,
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT CK_R5Proof_Times CHECK(ObservedAtUtc>=RequestStartedAtUtc AND ObservedAtUtc<=CapturedAtUtc)
        );
      IF OBJECT_ID('dbo.PemsR5VerificationAttempts','U') IS NULL
        CREATE TABLE dbo.PemsR5VerificationAttempts(
          Id varchar(50) NOT NULL PRIMARY KEY,
          JobId varchar(50) NOT NULL REFERENCES dbo.PemsR5VerificationJobs(Id),
          AttemptNumber int NOT NULL CHECK(AttemptNumber>0),
          Decision varchar(32) NOT NULL,
          Diagnostic varchar(100) NOT NULL,
          ProofId varchar(50) NULL REFERENCES dbo.PemsR5TrustedProofs(Id),
          CheckedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT UQ_R5Attempt_Ordinal UNIQUE(JobId,AttemptNumber)
        );
      IF OBJECT_ID('dbo.PemsR5WorkReviews','U') IS NULL
        CREATE TABLE dbo.PemsR5WorkReviews(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          SubmissionId varchar(50) NOT NULL,
          ReviewerId varchar(50) NOT NULL,
          TaskRevision int NOT NULL CHECK(TaskRevision>0),
          Decision varchar(15) NOT NULL CHECK(Decision IN('APPROVE_WORK','RETURN_REWORK')),
          Feedback nvarchar(2000) NULL,
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT UQ_R5WorkReview_Submission UNIQUE(SubmissionId),
          CONSTRAINT FK_R5WorkReview_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
            REFERENCES dbo.PemsR5BuyBoxSubmissions(TaskInstanceId,Id)
        );
      IF OBJECT_ID('dbo.PemsR5Escalations','U') IS NULL
        CREATE TABLE dbo.PemsR5Escalations(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          ItemId varchar(50) NOT NULL,
          SubmissionId varchar(50) NOT NULL,
          Reason varchar(30) NOT NULL
            CHECK(Reason IN('STILL_LOST','VERIFICATION_UNAVAILABLE','ROUTING_REQUIRED','CONFIGURATION_REQUIRED')),
          ReviewerId varchar(50) NULL,
          FallbackQueue varchar(100) NULL,
          DetailsJson nvarchar(max) NOT NULL CHECK(ISJSON(DetailsJson)=1),
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT UQ_R5Escalation_Work UNIQUE(SubmissionId,ItemId),
          CONSTRAINT FK_R5Escalation_Item FOREIGN KEY(TaskInstanceId,ItemId)
            REFERENCES dbo.PemsR5BuyBoxItems(TaskInstanceId,Id),
          CONSTRAINT FK_R5Escalation_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
            REFERENCES dbo.PemsR5BuyBoxSubmissions(TaskInstanceId,Id)
        );
    `);
    await q(`
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR5VerificationJobs') AND name='IX_R5Jobs_Due')
        CREATE INDEX IX_R5Jobs_Due ON dbo.PemsR5VerificationJobs(State,NextAttemptAtUtc,LeaseUntilUtc)
          INCLUDE(TaskInstanceId,ItemId,SubmissionId,AttemptCount,MaxAttempts,DeadlineAtUtc);
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR5TrustedProofs') AND name='UX_R5ProviderRequest')
        CREATE UNIQUE INDEX UX_R5ProviderRequest ON dbo.PemsR5TrustedProofs(JobId,AdapterKey,ProviderRequestId);
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR5BuyBoxItems') AND name='IX_R5Items_Task')
        CREATE INDEX IX_R5Items_Task ON dbo.PemsR5BuyBoxItems(TaskInstanceId,Outcome,Id);
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR5BuyBoxActions') AND name='IX_R5Actions_Item')
        CREATE INDEX IX_R5Actions_Item ON dbo.PemsR5BuyBoxActions(TaskInstanceId,ItemId,CreatedAtUtc DESC);
    `);
    await q(`
      IF NOT EXISTS(SELECT 1 FROM sys.foreign_keys WHERE name='FK_R5Item_VerifiedProof')
        ALTER TABLE dbo.PemsR5BuyBoxItems ADD CONSTRAINT FK_R5Item_VerifiedProof
        FOREIGN KEY(VerifiedProofId) REFERENCES dbo.PemsR5TrustedProofs(Id);
      IF NOT EXISTS(SELECT 1 FROM sys.foreign_keys WHERE name='FK_R5Job_VerifiedProof')
        ALTER TABLE dbo.PemsR5VerificationJobs ADD CONSTRAINT FK_R5Job_VerifiedProof
        FOREIGN KEY(VerifiedProofId) REFERENCES dbo.PemsR5TrustedProofs(Id);
    `);
    // Keep R4's narrow manager publication and admission exceptions intact.
    // R5 adds only a pinned system-first DLY-002 renderer; R6+ stay denied.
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
              AND TRY_CONVERT(int,JSON_VALUE(i.PolicyJson,'$.sources.maxAgeMinutes')) BETWEEN 5 AND 1440)))
          THROW 52103,'Only explicitly approved R4 and R5 profiles may publish.',1;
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
          WHERE p.ProfileKey NOT IN('MANAGEMENT_REQUEST','BUY_BOX_RECOVERY')
            OR v.Id IS NULL OR v.Status<>'PUBLISHED' OR v.ContractSchemaVersion<>1
            OR v.ProfileKey<>p.ProfileKey OR i.Status<>'DRAFT'
            OR (p.ProfileKey='MANAGEMENT_REQUEST' AND
              ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>'MANAGEMENT_REQUEST_V1')
            OR (p.ProfileKey='BUY_BOX_RECOVERY' AND
              ISNULL(JSON_VALUE(i.ViewDefinitionSnapshot,'$.r4Renderer'),'')<>'BUY_BOX_RECOVERY_V1')
            OR NOT EXISTS(SELECT 1 FROM dbo.PemsR4AdmissionGrants g
              WHERE g.TransactionId=CURRENT_TRANSACTION_ID()
                AND g.TemplateId=i.TemplateId AND g.VersionId=i.ReplacementVersionId))
          THROW 52111,'Canonical task requires a pinned approved renderer and transaction grant.',1;
      END;`);
    // Each new profile table is governed by the durable task mode. Sealed
    // policies, employee submissions, proof and review history are immutable.
    for(const table of TABLES){
      await q(`CREATE OR ALTER TRIGGER dbo.TR_TasksControl_${table}
        ON dbo.${table} AFTER INSERT,UPDATE,DELETE AS
        BEGIN SET NOCOUNT ON;
          IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN;
          DECLARE @mode varchar(12);
          SELECT @mode=Mode FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1;
          IF @mode IS NULL OR @mode NOT IN('OPEN','DRAINING','RETIRED')
            THROW 52003,'Task runtime control is unavailable.',1;
          IF @mode='RETIRED' THROW 52002,'Task writes are retired.',1;
        END;`);
    }
    for(const table of IMMUTABLE){
      await q(`CREATE OR ALTER TRIGGER dbo.TR_R5Immutable_${table}
        ON dbo.${table} AFTER UPDATE,DELETE AS
        BEGIN SET NOCOUNT ON;
          IF EXISTS(SELECT 1 FROM deleted)
            THROW 52510,'Buy Box policy, action, submission or verification history is immutable.',1;
        END;`);
    }
    await q(`CREATE OR ALTER TRIGGER dbo.TR_R5WorkItemGuard
      ON dbo.PemsR5BuyBoxItems AFTER INSERT,UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id
          WHERE i.Id IS NULL OR i.TaskInstanceId<>d.TaskInstanceId OR i.SellerId<>d.SellerId
            OR i.Marketplace<>d.Marketplace OR i.CatalogId<>d.CatalogId
            OR i.AsinCode<>d.AsinCode OR i.MerchantIdsJson<>d.MerchantIdsJson
            OR (d.IncidentId IS NOT NULL AND ISNULL(i.IncidentId,'')<>d.IncidentId)
            OR ISNULL(i.BaselineObservationId,'')<>ISNULL(d.BaselineObservationId,''))
          THROW 52511,'Buy Box item identity and opening evidence are immutable.',1;
        IF EXISTS(SELECT 1 FROM inserted i
          LEFT JOIN dbo.PemsR5TrustedProofs p ON p.Id=i.VerifiedProofId
          LEFT JOIN dbo.PemsR5VerificationJobs j ON j.Id=p.JobId AND j.ItemId=i.Id
             AND j.TaskInstanceId=i.TaskInstanceId
          LEFT JOIN dbo.PemsBbxObservations o ON o.Id=p.ObservationId
          WHERE i.Outcome='VERIFIED' AND
            (p.Id IS NULL OR j.Id IS NULL OR o.Id IS NULL
              OR o.Kind<>'MARKED_WINNER' OR o.ObservedAtUtc IS NULL
              OR o.ContextKey<>p.ContextKey OR o.Marketplace<>i.Marketplace
              OR o.SellerId<>i.SellerId OR o.CatalogId<>i.CatalogId
              OR o.AsinCode<>i.AsinCode
              OR NOT EXISTS(SELECT 1 FROM OPENJSON(i.MerchantIdsJson) m
                WHERE m.value COLLATE Latin1_General_100_BIN2
                  =o.WinnerMerchantId COLLATE Latin1_General_100_BIN2)))
          THROW 52514,'Verified Buy Box recovery requires a matching immutable trusted merchant proof.',1;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN dbo.PemsTaskCatalogItems c ON c.Id=i.Id
          WHERE c.Id IS NULL OR c.TaskInstanceId<>i.TaskInstanceId OR c.SellerId<>i.SellerId
            OR c.CatalogId<>i.CatalogId OR c.Marketplace<>i.Marketplace OR c.AsinCode<>i.AsinCode
            OR c.SignalCode<>'BUY_BOX')
          THROW 52512,'Buy Box work must use the exact pinned catalog item identity.',1;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_R5ProofIntegrity
      ON dbo.PemsR5TrustedProofs AFTER INSERT AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted p
          JOIN dbo.PemsR5VerificationJobs j ON j.Id=p.JobId
          JOIN dbo.PemsR5BuyBoxItems i ON i.Id=j.ItemId AND i.TaskInstanceId=j.TaskInstanceId
          LEFT JOIN dbo.PemsBbxObservations o ON o.Id=p.ObservationId
          WHERE o.Id IS NULL OR o.Provider<>'R5_TRUSTED_ADAPTER'
             OR o.Kind NOT IN('MARKED_WINNER','NO_FEATURED_OFFER')
             OR o.ObservedAtUtc IS NULL OR o.ObservedAtUtc<>p.ObservedAtUtc
             OR o.SellerId<>i.SellerId OR o.CatalogId<>i.CatalogId
             OR o.AsinCode<>i.AsinCode OR o.Marketplace<>i.Marketplace
             OR o.ContextKey<>p.ContextKey OR p.PinnedPolicyHash<>j.PolicyHash
             OR j.State<>'LEASED' OR j.LeaseToken IS NULL)
          THROW 52515,'Trusted proof must match the exact leased job and provider observation.',1;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_R5JobIdentity
      ON dbo.PemsR5VerificationJobs AFTER UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id
          WHERE i.Id IS NULL OR i.TaskInstanceId<>d.TaskInstanceId OR i.ItemId<>d.ItemId
            OR i.SubmissionId<>d.SubmissionId OR i.VersionId<>d.VersionId
            OR i.TaskRevision<>d.TaskRevision OR i.RuntimeEpoch<>d.RuntimeEpoch
            OR i.PolicyHash<>d.PolicyHash OR i.DueAtUtc<>d.DueAtUtc
            OR i.DeadlineAtUtc<>d.DeadlineAtUtc OR i.MaxAttempts<>d.MaxAttempts
            OR i.AttemptCount<d.AttemptCount)
          THROW 52513,'Verification job identity and policy cannot be changed.',1;
        IF EXISTS(SELECT 1 FROM inserted i WHERE i.State='RECOVERED' AND i.VerifiedProofId IS NULL)
          THROW 52516,'Recovered jobs require immutable proof receipts.',1;
      END;`);
    await tx.commit();
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
}
module.exports={up,TABLES,IMMUTABLE};
