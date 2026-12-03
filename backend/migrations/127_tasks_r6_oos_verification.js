'use strict';

// R6.3 is additive. Existing OOS incident IDs, submitted actions and R4/R5
// review history are preserved. No jobs are seeded by this migration.
const TABLES=Object.freeze([
  'PemsR6VerificationJobs','PemsR6TrustedStockProofs',
  'PemsR6VerificationAttempts','PemsR6ItemOutcomes','PemsR6VerificationEscalations'
]);
const IMMUTABLE=Object.freeze([
  'PemsR6TrustedStockProofs','PemsR6VerificationAttempts','PemsR6VerificationEscalations'
]);
async function up(pool,sql){
  const tx=new sql.Transaction(pool);
  await tx.begin();
  try{
    const q=statement=>tx.request().query(statement);
    await q(\`
      IF OBJECT_ID('dbo.PemsR6OosSubmissions','U') IS NULL
         OR OBJECT_ID('dbo.PemsR6OosItems','U') IS NULL
         OR OBJECT_ID('dbo.TasksRuntimeControl','U') IS NULL
         THROW 52700,'R6.3 requires the canonical R6.2 execution migration.',1;
      IF OBJECT_ID('dbo.PemsR6VerificationJobs','U') IS NULL
        CREATE TABLE dbo.PemsR6VerificationJobs(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          ItemId varchar(50) NOT NULL,
          SubmissionId varchar(50) NOT NULL,
          VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
          RuntimeEpoch int NOT NULL CHECK(RuntimeEpoch>=0),
          PolicyHash char(64) NOT NULL CHECK(LEN(PolicyHash)=64),
          State varchar(15) NOT NULL CHECK(State IN('PENDING','LEASED','RETRY',
            'RECOVERED','ESCALATED','CANCELLED')),
          DueAtUtc datetime2(3) NOT NULL,
          DeadlineAtUtc datetime2(3) NOT NULL,
          NextAttemptAtUtc datetime2(3) NOT NULL,
          AttemptCount int NOT NULL DEFAULT 0 CHECK(AttemptCount BETWEEN 0 AND 50),
          MaxAttempts int NOT NULL CHECK(MaxAttempts BETWEEN 1 AND 50),
          LeaseToken varchar(50) NULL,
          LeaseUntilUtc datetime2(3) NULL,
          LastDiagnostic varchar(100) NULL,
          VerifiedProofId varchar(50) NULL,
          UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT FK_R6VerificationJob_Item FOREIGN KEY(TaskInstanceId,ItemId)
            REFERENCES dbo.PemsR6OosItems(TaskInstanceId,Id),
          CONSTRAINT FK_R6VerificationJob_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
            REFERENCES dbo.PemsR6OosSubmissions(TaskInstanceId,Id),
          CONSTRAINT UQ_R6VerificationJob_SubmissionItem UNIQUE(SubmissionId,ItemId),
          CONSTRAINT CK_R6Job_Lease CHECK (
            (State='LEASED' AND LeaseToken IS NOT NULL AND LeaseUntilUtc IS NOT NULL)
            OR (State<>'LEASED' AND LeaseToken IS NULL AND LeaseUntilUtc IS NULL)),
          CONSTRAINT CK_R6Job_Deadline CHECK(DeadlineAtUtc>=DueAtUtc)
        );
      IF OBJECT_ID('dbo.PemsR6TrustedStockProofs','U') IS NULL
        CREATE TABLE dbo.PemsR6TrustedStockProofs(
          Id varchar(50) NOT NULL PRIMARY KEY,
          JobId varchar(50) NOT NULL REFERENCES dbo.PemsR6VerificationJobs(Id),
          AdapterKey varchar(50) NOT NULL,
          ProviderRequestId varchar(100) NOT NULL,
          SourceKey varchar(30) NOT NULL CHECK(SourceKey IN(
            'RETAILOPS','BRAND_CENTRAL','VENDOR_CENTRAL')),
          SellerId varchar(50) NOT NULL,
          Marketplace varchar(50) NOT NULL,
          CatalogId varchar(50) NOT NULL,
          AsinCode nvarchar(100) NOT NULL,
          Quantity decimal(18,4) NULL,
          Availability varchar(20) NOT NULL CHECK(Availability IN(
            'AVAILABLE','UNAVAILABLE','LOW_STOCK','UNKNOWN')),
          RequestStartedAtUtc datetime2(3) NOT NULL,
          ObservedAtUtc datetime2(3) NOT NULL,
          ReceivedAtUtc datetime2(3) NOT NULL,
          PolicyHash char(64) NOT NULL,
          PayloadHash char(64) NOT NULL,
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT UQ_R6Proof_ProviderRequest UNIQUE(JobId,AdapterKey,ProviderRequestId),
          CONSTRAINT CK_R6Proof_Time CHECK(
            RequestStartedAtUtc<=ObservedAtUtc AND ObservedAtUtc<=ReceivedAtUtc),
          CONSTRAINT CK_R6Proof_Quantity CHECK(Quantity IS NULL OR Quantity>=0)
        );
      IF OBJECT_ID('dbo.PemsR6VerificationAttempts','U') IS NULL
        CREATE TABLE dbo.PemsR6VerificationAttempts(
          Id varchar(50) NOT NULL PRIMARY KEY,
          JobId varchar(50) NOT NULL REFERENCES dbo.PemsR6VerificationJobs(Id),
          AttemptNumber int NOT NULL CHECK(AttemptNumber BETWEEN 1 AND 50),
          Decision varchar(25) NOT NULL CHECK(Decision IN(
            'VERIFIED_RECOVERED','NOT_RECOVERED','UNVERIFIED')),
          Diagnostic varchar(100) NOT NULL,
          ProofId varchar(50) NULL REFERENCES dbo.PemsR6TrustedStockProofs(Id),
          CheckedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT UQ_R6VerificationAttempt_Number UNIQUE(JobId,AttemptNumber)
        );
      IF OBJECT_ID('dbo.PemsR6ItemOutcomes','U') IS NULL
        CREATE TABLE dbo.PemsR6ItemOutcomes(
          ItemId varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          State varchar(15) NOT NULL DEFAULT 'OPEN'
            CHECK(State IN('OPEN','VERIFIED','ESCALATED')),
          VerifiedProofId varchar(50) NULL REFERENCES dbo.PemsR6TrustedStockProofs(Id),
          LastDiagnostic varchar(100) NULL,
          UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT FK_R6Outcome_Item FOREIGN KEY(TaskInstanceId,ItemId)
            REFERENCES dbo.PemsR6OosItems(TaskInstanceId,Id),
          CONSTRAINT CK_R6Outcome_Proof CHECK (
            (State='VERIFIED' AND VerifiedProofId IS NOT NULL)
            OR (State<>'VERIFIED' AND VerifiedProofId IS NULL))
        );
      IF OBJECT_ID('dbo.PemsR6VerificationEscalations','U') IS NULL
        CREATE TABLE dbo.PemsR6VerificationEscalations(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          ItemId varchar(50) NOT NULL,
          SubmissionId varchar(50) NOT NULL,
          Reason varchar(35) NOT NULL CHECK(Reason IN(
            'STILL_OUT_OF_STOCK','VERIFICATION_UNAVAILABLE',
            'ROUTING_REQUIRED','POLICY_UNAVAILABLE')),
          ReviewerId varchar(50) NULL,
          FallbackQueue varchar(100) NOT NULL,
          DetailsJson nvarchar(max) NOT NULL CHECK(ISJSON(DetailsJson)=1),
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT UQ_R6Escalation_SubmissionItem UNIQUE(SubmissionId,ItemId),
          CONSTRAINT FK_R6Escalation_Item FOREIGN KEY(TaskInstanceId,ItemId)
            REFERENCES dbo.PemsR6OosItems(TaskInstanceId,Id),
          CONSTRAINT FK_R6Escalation_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
            REFERENCES dbo.PemsR6OosSubmissions(TaskInstanceId,Id)
        );
      IF NOT EXISTS(SELECT 1 FROM sys.foreign_keys WHERE name='FK_R6Job_VerifiedProof')
        ALTER TABLE dbo.PemsR6VerificationJobs ADD CONSTRAINT FK_R6Job_VerifiedProof
        FOREIGN KEY(VerifiedProofId) REFERENCES dbo.PemsR6TrustedStockProofs(Id);
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR6VerificationJobs')
        AND name='IX_R6Jobs_Due')
        CREATE INDEX IX_R6Jobs_Due ON dbo.PemsR6VerificationJobs(State,NextAttemptAtUtc,LeaseUntilUtc)
        INCLUDE(TaskInstanceId,ItemId,SubmissionId,DueAtUtc,DeadlineAtUtc,AttemptCount);
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR6VerificationEscalations')
        AND name='IX_R6Escalations_Task')
        CREATE INDEX IX_R6Escalations_Task ON dbo.PemsR6VerificationEscalations(TaskInstanceId,CreatedAtUtc DESC);
    \`);
    for(const table of TABLES){
      await q('CREATE OR ALTER TRIGGER dbo.TR_TasksControl_'+table+
        ' ON dbo.'+table+' AFTER INSERT,UPDATE,DELETE AS BEGIN SET NOCOUNT ON; '+
        'IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN; '+
        "IF NOT EXISTS(SELECT 1 FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) "+
        "WHERE ControlId=1 AND Mode IN('OPEN','DRAINING')) "+
        "THROW 52002,'R6 verification writes require an active task runtime.',1; END;");
    }
    for(const table of IMMUTABLE){
      await q('CREATE OR ALTER TRIGGER dbo.TR_R6VerificationImmutable_'+table+
        ' ON dbo.'+table+' AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; '+
        "IF EXISTS(SELECT 1 FROM deleted) THROW 52710,'R6 verification evidence is immutable.',1; END;");
    }
    await q(\`CREATE OR ALTER TRIGGER dbo.TR_R6VerificationJobGuard
      ON dbo.PemsR6VerificationJobs AFTER INSERT,UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id
          WHERE i.Id IS NULL OR i.TaskInstanceId<>d.TaskInstanceId OR i.ItemId<>d.ItemId
            OR i.SubmissionId<>d.SubmissionId OR i.VersionId<>d.VersionId
            OR i.RuntimeEpoch<>d.RuntimeEpoch OR i.PolicyHash<>d.PolicyHash
            OR i.DueAtUtc<>d.DueAtUtc OR i.DeadlineAtUtc<>d.DeadlineAtUtc
            OR i.MaxAttempts<>d.MaxAttempts OR i.AttemptCount<d.AttemptCount
            OR (d.State IN('RECOVERED','ESCALATED','CANCELLED') AND i.State<>d.State))
          THROW 52711,'R6 job identity and terminal states are immutable.',1;
        IF EXISTS(SELECT 1 FROM inserted j
          LEFT JOIN dbo.PemsR6OosSubmissions s ON s.Id=j.SubmissionId
          LEFT JOIN dbo.PemsR6OosItems i ON i.Id=j.ItemId
          WHERE s.Id IS NULL OR i.Id IS NULL OR j.TaskInstanceId<>s.TaskInstanceId
            OR j.TaskInstanceId<>i.TaskInstanceId OR j.VersionId<>s.VersionId
            OR j.DueAtUtc<s.SubmittedAtUtc OR j.DeadlineAtUtc<j.DueAtUtc)
          THROW 52712,'R6 verification must reference the exact submitted occurrence.',1;
        IF EXISTS(SELECT 1 FROM inserted j
          LEFT JOIN dbo.PemsR6TrustedStockProofs p ON p.Id=j.VerifiedProofId
          WHERE j.State='RECOVERED' AND (p.Id IS NULL OR p.JobId<>j.Id))
          THROW 52713,'R6 recovery requires matching immutable provider evidence.',1;
      END;\`);
    await q(\`CREATE OR ALTER TRIGGER dbo.TR_R6TrustedStockProofGuard
      ON dbo.PemsR6TrustedStockProofs AFTER INSERT AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted p
          LEFT JOIN dbo.PemsR6VerificationJobs j ON j.Id=p.JobId
          LEFT JOIN dbo.PemsR6OosItems i ON i.Id=j.ItemId
          LEFT JOIN dbo.PemsR6OosSubmissions s ON s.Id=j.SubmissionId
          WHERE j.Id IS NULL OR i.Id IS NULL OR s.Id IS NULL
            OR j.State<>'LEASED' OR j.LeaseToken IS NULL OR
            p.SellerId<>i.SellerId OR p.Marketplace<>i.Marketplace OR
            p.CatalogId<>i.CatalogId OR p.AsinCode<>i.AsinCode
            OR p.PolicyHash<>j.PolicyHash OR
            p.RequestStartedAtUtc<s.SubmittedAtUtc OR
            p.ObservedAtUtc<=s.SubmittedAtUtc)
          THROW 52714,'R6 trusted stock proof must match the currently leased item, submission and source.',1;
      END;\`);
    await q(\`CREATE OR ALTER TRIGGER dbo.TR_R6OutcomeProofGuard
      ON dbo.PemsR6ItemOutcomes AFTER INSERT,UPDATE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.ItemId=i.ItemId
          WHERE (d.State='VERIFIED' AND (i.State<>'VERIFIED' OR i.VerifiedProofId<>d.VerifiedProofId))
            OR (d.ItemId IS NOT NULL AND i.TaskInstanceId<>d.TaskInstanceId))
          THROW 52715,'Verified inventory outcomes and their identity cannot be rewritten.',1;
        IF EXISTS(SELECT 1 FROM inserted i
          LEFT JOIN dbo.PemsR6TrustedStockProofs p ON p.Id=i.VerifiedProofId
          LEFT JOIN dbo.PemsR6VerificationJobs j ON j.Id=p.JobId
            AND j.ItemId=i.ItemId AND j.TaskInstanceId=i.TaskInstanceId
          WHERE i.State='VERIFIED' AND (p.Id IS NULL OR j.Id IS NULL
            OR p.SellerId<> (SELECT SellerId FROM dbo.PemsR6OosItems WHERE Id=i.ItemId)
            OR p.PolicyHash<>j.PolicyHash))
          THROW 52716,'Verified inventory must have an exact immutable source proof.',1;
      END;\`);
    await q(\`CREATE OR ALTER TRIGGER dbo.TR_R6AttemptGuard
      ON dbo.PemsR6VerificationAttempts AFTER INSERT AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted a
          LEFT JOIN dbo.PemsR6VerificationJobs j ON j.Id=a.JobId
          LEFT JOIN dbo.PemsR6TrustedStockProofs p ON p.Id=a.ProofId
          WHERE j.Id IS NULL OR j.State<>'LEASED' OR a.AttemptNumber<>j.AttemptCount
            OR (a.ProofId IS NOT NULL AND (p.Id IS NULL OR p.JobId<>j.Id)))
          THROW 52717,'R6 attempt requires the current leased job and its matching proof.',1;
      END;\`);
    await tx.commit();
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
}
module.exports={up,TABLES,IMMUTABLE};
