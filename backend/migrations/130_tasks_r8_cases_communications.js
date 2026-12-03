'use strict';
// R8 additive shared external-case and seller-communication work. No data
// seeded, no external API sends, no implicit provider/incident resolution.
const TABLES=Object.freeze([
 'PemsR8Policies','PemsR8Cases','PemsR8CaseEvents',
 'PemsR8Conversations','PemsR8ConversationEvents','PemsR8TaskBindings',
 'PemsR8IssueLinks','PemsR8Submissions','PemsR8Reviews'
]);
const IMMUTABLE=Object.freeze([
 'PemsR8Policies','PemsR8CaseEvents','PemsR8ConversationEvents',
 'PemsR8TaskBindings','PemsR8IssueLinks','PemsR8Submissions','PemsR8Reviews'
]);
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
  const q=s=>tx.request().query(s);
  await q(`
   IF OBJECT_ID('dbo.PemsR7AspPolicies','U') IS NULL
      OR OBJECT_ID('dbo.PemsR4AdmissionGrants','U') IS NULL
      OR OBJECT_ID('dbo.PemsTaskOccurrenceIdentities','U') IS NULL
      OR OBJECT_ID('dbo.PemsReplacementWriteGrants','U') IS NULL
      THROW 53000,'R8 requires additive canonical R4 to R7 migrations.',1;
   IF NOT EXISTS(SELECT 1 FROM dbo.PemsTaskProfiles WHERE ProfileKey='SUPPORT_CASES')
      OR NOT EXISTS(SELECT 1 FROM dbo.PemsTaskProfiles WHERE ProfileKey='SELLER_COMMUNICATION')
      THROW 53001,'Both DLY-007 and DLY-008 canonical profiles must exist.',1;
   IF OBJECT_ID('dbo.PemsR8Policies','U') IS NULL
     CREATE TABLE dbo.PemsR8Policies(
       VersionId varchar(50) NOT NULL PRIMARY KEY REFERENCES dbo.PemsTaskTemplateVersions(Id),
       ProfileKey varchar(50) NOT NULL CHECK(ProfileKey IN('SUPPORT_CASES','SELLER_COMMUNICATION')),
       ConfigJson nvarchar(max) NOT NULL CHECK(ISJSON(ConfigJson)=1 AND DATALENGTH(ConfigJson)<=65536),
       ConfigHash char(64) NOT NULL CHECK(LEN(ConfigHash)=64),
       PublishedBy varchar(50) NOT NULL,
       CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
     );
   IF OBJECT_ID('dbo.PemsR8Cases','U') IS NULL
     CREATE TABLE dbo.PemsR8Cases(
       Id varchar(50) NOT NULL PRIMARY KEY,
       SellerId varchar(50) NOT NULL,
       Marketplace varchar(50) NOT NULL,
       Provider varchar(30) NOT NULL CHECK(Provider IN('AMAZON','FLIPKART','MYNTRA','AJIO','OTHER')),
       ProviderAccountId nvarchar(100) COLLATE Latin1_General_100_BIN2 NOT NULL,
       ExternalCaseId nvarchar(120) COLLATE Latin1_General_100_BIN2 NOT NULL,
       Category varchar(35) NOT NULL,
       Subject nvarchar(250) NOT NULL,
       IssueDescription nvarchar(2400) NOT NULL,
       OwnerId varchar(50) NOT NULL,
       Status varchar(35) NOT NULL CHECK(Status IN('OPEN','ESCALATED','REOPEN_REQUESTED',
         'PROVIDER_CLOSED_UNVERIFIED','FINAL_DISPOSITION_RECORDED')),
       ExternalReceipt nvarchar(200) NOT NULL,
       ReportedAtUtc datetime2(3) NOT NULL,
       NextAction nvarchar(1200) NOT NULL,
       NextFollowUpAtUtc datetime2(3) NOT NULL,
       LastProviderReplyAtUtc datetime2(3) NULL,
       Revision int NOT NULL DEFAULT 0 CHECK(Revision>=0),
       CreatedBy varchar(50) NOT NULL,
       CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
       UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
       CONSTRAINT UQ_R8Case_ProviderIdentity UNIQUE(
         SellerId,Marketplace,Provider,ProviderAccountId,ExternalCaseId)
     );
   IF OBJECT_ID('dbo.PemsR8CaseEvents','U') IS NULL
     CREATE TABLE dbo.PemsR8CaseEvents(
       Id varchar(50) NOT NULL PRIMARY KEY,
       CaseId varchar(50) NOT NULL REFERENCES dbo.PemsR8Cases(Id),
       TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
       EventType varchar(38) NOT NULL CHECK(EventType IN(
         'CREATED','LINKED_EXISTING','REPLY_LOGGED','FOLLOWUP_UPDATED','ESCALATED',
         'REOPEN_REQUESTED','PROVIDER_CLOSED_REPORTED','FINAL_DISPOSITION')),
       SourceKey varchar(30) NOT NULL CHECK(SourceKey IN(
         'MANUAL_PORTAL','EXTERNAL_RECEIPT','MANUAL_CONTACT')),
       EventAtUtc datetime2(3) NOT NULL,
       Note nvarchar(2000) NOT NULL,
       ExternalReceipt nvarchar(200) NULL,
       NextAction nvarchar(1200) NULL,
       NextFollowUpAtUtc datetime2(3) NULL,
       ActorId varchar(50) NOT NULL,
       CaseRevision int NOT NULL CHECK(CaseRevision>=0),
       BusinessVerified bit NOT NULL DEFAULT 0 CHECK(BusinessVerified=0),
       RecordedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
       CONSTRAINT UQ_R8CaseEvent_Revision UNIQUE(CaseId,CaseRevision)
     );
   IF OBJECT_ID('dbo.PemsR8Conversations','U') IS NULL
     CREATE TABLE dbo.PemsR8Conversations(
       Id varchar(50) NOT NULL PRIMARY KEY,
       SellerId varchar(50) NOT NULL,
       Marketplace varchar(50) NOT NULL,
       SourceAccountId nvarchar(100) COLLATE Latin1_General_100_BIN2 NOT NULL,
       ExternalThreadId nvarchar(120) COLLATE Latin1_General_100_BIN2 NOT NULL,
       ContactLabel nvarchar(200) NOT NULL,
       Channel varchar(15) NOT NULL CHECK(Channel IN('WHATSAPP','PHONE','EMAIL','MEETING')),
       Category varchar(35) NOT NULL,
       Subject nvarchar(250) NOT NULL,
       OwnerId varchar(50) NOT NULL,
       ReceivedAtUtc datetime2(3) NOT NULL,
       ResponseDueAtUtc datetime2(3) NOT NULL,
       FirstResponseAtUtc datetime2(3) NULL,
       MeetingAtUtc datetime2(3) NULL,
       Status varchar(22) NOT NULL CHECK(Status IN('OPEN','RESPONDED','ESCALATED','CLOSED_WITH_REASON')),
       NextAction nvarchar(1200) NOT NULL,
       NextFollowUpAtUtc datetime2(3) NOT NULL,
       SourceReceipt nvarchar(200) NOT NULL,
       SourceKey varchar(30) NOT NULL,
       DeliveryConfirmed bit NOT NULL DEFAULT 0 CHECK(DeliveryConfirmed=0),
       BusinessResolved bit NOT NULL DEFAULT 0 CHECK(BusinessResolved=0),
       Revision int NOT NULL DEFAULT 0 CHECK(Revision>=0),
       CreatedBy varchar(50) NOT NULL,
       CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
       UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
       CONSTRAINT UQ_R8Conversation_SellerThread UNIQUE(
         SellerId,Marketplace,SourceAccountId,ExternalThreadId),
       CONSTRAINT CK_R8Conversation_Response CHECK(
         FirstResponseAtUtc IS NULL OR FirstResponseAtUtc>=ReceivedAtUtc)
     );
   IF OBJECT_ID('dbo.PemsR8ConversationEvents','U') IS NULL
     CREATE TABLE dbo.PemsR8ConversationEvents(
       Id varchar(50) NOT NULL PRIMARY KEY,
       ConversationId varchar(50) NOT NULL REFERENCES dbo.PemsR8Conversations(Id),
       TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
       EventType varchar(35) NOT NULL CHECK(EventType IN(
         'RECEIVED','LINKED_EXISTING','RESPONSE_RECORDED','SELLER_ACKNOWLEDGED',
         'CALL_SUMMARY','COMMITMENT','MEETING_SCHEDULED','FOLLOWUP_UPDATED',
         'ESCALATED','CLOSED_WITH_REASON')),
       SourceKey varchar(30) NOT NULL CHECK(SourceKey IN(
         'MANUAL_PORTAL','EXTERNAL_RECEIPT','MANUAL_CONTACT')),
       EventAtUtc datetime2(3) NOT NULL,
       Note nvarchar(2000) NOT NULL,
       ExternalReceipt nvarchar(200) NULL,
       NextAction nvarchar(1200) NULL,
       NextFollowUpAtUtc datetime2(3) NULL,
       ActorId varchar(50) NOT NULL,
       ConversationRevision int NOT NULL CHECK(ConversationRevision>=0),
       DeliveryConfirmed bit NOT NULL DEFAULT 0 CHECK(DeliveryConfirmed=0),
       BusinessResolved bit NOT NULL DEFAULT 0 CHECK(BusinessResolved=0),
       RecordedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
       CONSTRAINT UQ_R8ConversationEvent_Revision UNIQUE(ConversationId,ConversationRevision)
     );
   IF OBJECT_ID('dbo.PemsR8TaskBindings','U') IS NULL
     CREATE TABLE dbo.PemsR8TaskBindings(
       Id varchar(50) NOT NULL PRIMARY KEY,
       TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
       Kind varchar(12) NOT NULL CHECK(Kind IN('CASE','CONVERSATION')),
       CaseId varchar(50) NULL REFERENCES dbo.PemsR8Cases(Id),
       ConversationId varchar(50) NULL REFERENCES dbo.PemsR8Conversations(Id),
       SellerId varchar(50) NOT NULL,
       Marketplace varchar(50) NOT NULL,
       CreatedBy varchar(50) NOT NULL,
       CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
       CONSTRAINT CK_R8Binding_Kind CHECK(
         (Kind='CASE' AND CaseId IS NOT NULL AND ConversationId IS NULL)
         OR (Kind='CONVERSATION' AND ConversationId IS NOT NULL AND CaseId IS NULL))
     );
   IF NOT EXISTS(SELECT 1 FROM sys.indexes
     WHERE object_id=OBJECT_ID('dbo.PemsR8TaskBindings') AND name='UX_R8Binding_Case')
     CREATE UNIQUE INDEX UX_R8Binding_Case
       ON dbo.PemsR8TaskBindings(TaskInstanceId,CaseId) WHERE CaseId IS NOT NULL;
   IF NOT EXISTS(SELECT 1 FROM sys.indexes
     WHERE object_id=OBJECT_ID('dbo.PemsR8TaskBindings') AND name='UX_R8Binding_Conversation')
     CREATE UNIQUE INDEX UX_R8Binding_Conversation
       ON dbo.PemsR8TaskBindings(TaskInstanceId,ConversationId) WHERE ConversationId IS NOT NULL;
   IF NOT EXISTS(SELECT 1 FROM sys.indexes
     WHERE object_id=OBJECT_ID('dbo.PemsR8TaskBindings') AND name='IX_R8Binding_Task')
     CREATE INDEX IX_R8Binding_Task ON dbo.PemsR8TaskBindings(TaskInstanceId,SellerId,Kind);
   IF OBJECT_ID('dbo.PemsR8IssueLinks','U') IS NULL
     CREATE TABLE dbo.PemsR8IssueLinks(
       Id varchar(50) NOT NULL PRIMARY KEY,
       ParentKind varchar(12) NOT NULL CHECK(ParentKind IN('CASE','CONVERSATION')),
       CaseId varchar(50) NULL REFERENCES dbo.PemsR8Cases(Id),
       ConversationId varchar(50) NULL REFERENCES dbo.PemsR8Conversations(Id),
       SellerId varchar(50) NOT NULL,
       Marketplace varchar(50) NOT NULL,
       LinkedTaskId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
       LinkedProfile varchar(50) NOT NULL CHECK(LinkedProfile IN(
         'BUY_BOX_RECOVERY','OOS_REPLENISHMENT','ASP_RECONCILIATION','PO_LIFECYCLE',
         'DF_ORDER_OPERATIONS','SUPPORT_CASES','SELLER_COMMUNICATION')),
       LinkedItemId varchar(50) NULL,
       ActorId varchar(50) NOT NULL,
       CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
       CONSTRAINT CK_R8IssueLink_Parent CHECK(
         (ParentKind='CASE' AND CaseId IS NOT NULL AND ConversationId IS NULL)
         OR (ParentKind='CONVERSATION' AND ConversationId IS NOT NULL AND CaseId IS NULL))
     );
   IF NOT EXISTS(SELECT 1 FROM sys.indexes
     WHERE object_id=OBJECT_ID('dbo.PemsR8IssueLinks') AND name='IX_R8IssueLinks_Source')
     CREATE INDEX IX_R8IssueLinks_Source ON dbo.PemsR8IssueLinks(LinkedTaskId,SellerId);
   IF OBJECT_ID('dbo.PemsR8Submissions','U') IS NULL
     CREATE TABLE dbo.PemsR8Submissions(
       Id varchar(50) NOT NULL PRIMARY KEY,
       TaskInstanceId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
       VersionId varchar(50) NOT NULL REFERENCES dbo.PemsTaskTemplateVersions(Id),
       TaskRevision int NOT NULL,
       SnapshotJson nvarchar(max) NOT NULL CHECK(ISJSON(SnapshotJson)=1 AND DATALENGTH(SnapshotJson)<=524288),
       SnapshotHash char(64) NOT NULL CHECK(LEN(SnapshotHash)=64),
       SubmittedBy varchar(50) NOT NULL,
       SubmittedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
       CONSTRAINT UQ_R8Submission_Revision UNIQUE(TaskInstanceId,TaskRevision),
       CONSTRAINT UQ_R8Submission_Task UNIQUE(TaskInstanceId,Id)
     );
   IF OBJECT_ID('dbo.PemsR8Reviews','U') IS NULL
     CREATE TABLE dbo.PemsR8Reviews(
       Id varchar(50) NOT NULL PRIMARY KEY,
       TaskInstanceId varchar(50) NOT NULL,
       SubmissionId varchar(50) NOT NULL,
       TaskRevision int NOT NULL,
       ReviewerId varchar(50) NOT NULL,
       Decision varchar(20) NOT NULL CHECK(Decision IN('APPROVE_WORK','RETURN_REWORK')),
       Feedback nvarchar(1500) NULL,
       CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
       CONSTRAINT UQ_R8Review_Submission UNIQUE(SubmissionId),
       CONSTRAINT FK_R8Review_Submission FOREIGN KEY(TaskInstanceId,SubmissionId)
         REFERENCES dbo.PemsR8Submissions(TaskInstanceId,Id)
     );
  `);
  // Narrowly add the two R8 profiles without widening earlier phases.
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
                AND JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NOT NULL)))
          THROW 52103,'Only reviewed R4-R8 profiles may publish.',1;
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
          WHERE p.ProfileKey NOT IN('MANAGEMENT_REQUEST','BUY_BOX_RECOVERY','OOS_REPLENISHMENT','ASP_RECONCILIATION','SUPPORT_CASES','SELLER_COMMUNICATION')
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
      "THROW 52002,'R8 writes require a current task runtime.',1; END;");
  }
  for(const table of IMMUTABLE){
    await q('CREATE OR ALTER TRIGGER dbo.TR_R8Immutable_'+table+
      ' ON dbo.'+table+' AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; '+
      "IF EXISTS(SELECT 1 FROM deleted) THROW 53010,'R8 case and communication evidence is immutable.',1; END;");
  }
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R8TaskBindingIntegrity
    ON dbo.PemsR8TaskBindings AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted i
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=i.TaskInstanceId
        LEFT JOIN dbo.PemsTaskBrands b ON b.TaskInstanceId=i.TaskInstanceId
          AND b.SellerId=i.SellerId AND b.MarketplaceSnapshot=i.Marketplace
        LEFT JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId
        LEFT JOIN dbo.PemsR8Cases c ON c.Id=i.CaseId
        LEFT JOIN dbo.PemsR8Conversations x ON x.Id=i.ConversationId
        WHERE t.Id IS NULL OR b.Id IS NULL OR v.Id IS NULL
          OR (i.Kind='CASE' AND (v.ProfileKey<>'SUPPORT_CASES'
            OR c.Id IS NULL OR c.SellerId<>i.SellerId OR c.Marketplace<>i.Marketplace))
          OR (i.Kind='CONVERSATION' AND (v.ProfileKey<>'SELLER_COMMUNICATION'
            OR x.Id IS NULL OR x.SellerId<>i.SellerId OR x.Marketplace<>i.Marketplace))
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=i.TaskInstanceId
              AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53011,'R8 binding requires current task, exact seller, profile and write grant.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R8CaseEventIntegrity
    ON dbo.PemsR8CaseEvents AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted e
        LEFT JOIN dbo.PemsR8Cases c ON c.Id=e.CaseId
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=e.TaskInstanceId
        WHERE c.Id IS NULL OR t.Id IS NULL OR c.Revision<>e.CaseRevision
          OR t.AssignedTo<>e.ActorId OR c.OwnerId<>e.ActorId OR t.Status<>'IN_PROGRESS'
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsR8TaskBindings b
            WHERE b.TaskInstanceId=t.Id AND b.CaseId=e.CaseId)
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53012,'Case events require active assigned task and original shared case identity.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R8ConversationEventIntegrity
    ON dbo.PemsR8ConversationEvents AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted e
        LEFT JOIN dbo.PemsR8Conversations c ON c.Id=e.ConversationId
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=e.TaskInstanceId
        WHERE c.Id IS NULL OR t.Id IS NULL OR c.Revision<>e.ConversationRevision
          OR t.AssignedTo<>e.ActorId OR c.OwnerId<>e.ActorId OR t.Status<>'IN_PROGRESS'
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsR8TaskBindings b
            WHERE b.TaskInstanceId=t.Id AND b.ConversationId=e.ConversationId)
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53013,'Communication events require active assigned task and exact thread.',1;
    END;`);
  // Shared record edits are permitted only by the currently assigned task
  // holding the transaction grant. Identity and response clock stay immutable.
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R8CaseMutationGuard
    ON dbo.PemsR8Cases AFTER UPDATE,DELETE AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id
        WHERE i.Id IS NULL OR i.SellerId<>d.SellerId
          OR i.Marketplace<>d.Marketplace OR i.Provider<>d.Provider
          OR i.ProviderAccountId<>d.ProviderAccountId
          OR i.ExternalCaseId<>d.ExternalCaseId OR i.Category<>d.Category
          OR i.Subject<>d.Subject OR i.IssueDescription<>d.IssueDescription
          OR i.OwnerId<>d.OwnerId OR i.ExternalReceipt<>d.ExternalReceipt
          OR i.ReportedAtUtc<>d.ReportedAtUtc OR i.CreatedBy<>d.CreatedBy
          OR i.CreatedAtUtc<>d.CreatedAtUtc OR i.Revision<>d.Revision+1)
        THROW 53017,'R8 case identity and attribution cannot be rewritten.',1;
      IF EXISTS(SELECT 1 FROM inserted i
        WHERE NOT EXISTS(SELECT 1 FROM dbo.PemsR8TaskBindings b
          JOIN dbo.PemsTaskInstances t ON t.Id=b.TaskInstanceId
          JOIN dbo.PemsReplacementWriteGrants g ON g.TaskInstanceId=t.Id
          WHERE b.CaseId=i.Id AND t.AssignedTo=i.OwnerId
            AND t.Status='IN_PROGRESS' AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53018,'R8 case updates require a current task write grant.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R8ConversationMutationGuard
    ON dbo.PemsR8Conversations AFTER UPDATE,DELETE AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id
        WHERE i.Id IS NULL OR i.SellerId<>d.SellerId
          OR i.Marketplace<>d.Marketplace OR i.SourceAccountId<>d.SourceAccountId
          OR i.ExternalThreadId<>d.ExternalThreadId OR i.ContactLabel<>d.ContactLabel
          OR i.Channel<>d.Channel OR i.Category<>d.Category
          OR i.Subject<>d.Subject OR i.OwnerId<>d.OwnerId
          OR i.ReceivedAtUtc<>d.ReceivedAtUtc
          OR i.ResponseDueAtUtc<>d.ResponseDueAtUtc
          OR ISNULL(i.MeetingAtUtc,'1900-01-01')<>ISNULL(d.MeetingAtUtc,'1900-01-01')
          OR (d.FirstResponseAtUtc IS NOT NULL AND
             (i.FirstResponseAtUtc IS NULL OR i.FirstResponseAtUtc<>d.FirstResponseAtUtc))
          OR i.SourceReceipt<>d.SourceReceipt OR i.SourceKey<>d.SourceKey
          OR i.CreatedBy<>d.CreatedBy OR i.CreatedAtUtc<>d.CreatedAtUtc
          OR i.Revision<>d.Revision+1)
        THROW 53019,'Seller contact and initial response clock cannot be rewritten.',1;
      IF EXISTS(SELECT 1 FROM inserted i
        WHERE NOT EXISTS(SELECT 1 FROM dbo.PemsR8TaskBindings b
          JOIN dbo.PemsTaskInstances t ON t.Id=b.TaskInstanceId
          JOIN dbo.PemsReplacementWriteGrants g ON g.TaskInstanceId=t.Id
          WHERE b.ConversationId=i.Id AND t.AssignedTo=i.OwnerId
            AND t.Status='IN_PROGRESS' AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53020,'Seller conversation updates require current task grant.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R8IssueLinkIntegrity
    ON dbo.PemsR8IssueLinks AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted i
        LEFT JOIN dbo.PemsR8Cases c ON c.Id=i.CaseId
        LEFT JOIN dbo.PemsR8Conversations x ON x.Id=i.ConversationId
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=i.LinkedTaskId
        LEFT JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId
        LEFT JOIN dbo.PemsTaskBrands b ON b.TaskInstanceId=t.Id
          AND b.SellerId=i.SellerId AND b.MarketplaceSnapshot=i.Marketplace
        LEFT JOIN dbo.PemsTaskCatalogItems ci ON ci.Id=i.LinkedItemId
          AND ci.TaskInstanceId=t.Id AND ci.SellerId=i.SellerId
          AND ci.Marketplace=i.Marketplace
        WHERE t.Id IS NULL OR v.Id IS NULL OR b.Id IS NULL
          OR i.LinkedItemId IS NULL OR ci.Id IS NULL
          OR v.ProfileKey<>i.LinkedProfile
          OR (i.ParentKind='CASE' AND (c.Id IS NULL OR c.SellerId<>i.SellerId
             OR c.Marketplace<>i.Marketplace))
          OR (i.ParentKind='CONVERSATION' AND (x.Id IS NULL OR x.SellerId<>i.SellerId
             OR x.Marketplace<>i.Marketplace)))
        THROW 53014,'R8 issue links cannot cross seller scope, marketplace or profile.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R8SubmissionIntegrity
    ON dbo.PemsR8Submissions AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted s
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=s.TaskInstanceId
        WHERE t.Id IS NULL OR t.Status<>'SUBMITTED'
          OR t.ReplacementVersionId<>s.VersionId
          OR t.AssignedTo<>s.SubmittedBy OR t.ReplacementRevision<>s.TaskRevision
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=s.TaskInstanceId
              AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53015,'R8 submitted case or seller-work report must be sealed and attributed.',1;
    END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_R8ReviewIntegrity
    ON dbo.PemsR8Reviews AFTER INSERT AS
    BEGIN SET NOCOUNT ON;
      IF EXISTS(SELECT 1 FROM inserted r
        LEFT JOIN dbo.PemsTaskInstances t ON t.Id=r.TaskInstanceId
        WHERE t.Id IS NULL OR t.Status NOT IN('APPROVED','REWORK')
          OR t.ReviewerId<>r.ReviewerId OR t.AssignedTo=r.ReviewerId
          OR t.ReplacementRevision<>r.TaskRevision
          OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
            WHERE g.TaskInstanceId=r.TaskInstanceId
              AND g.TransactionId=CURRENT_TRANSACTION_ID()))
        THROW 53016,'R8 approval requires current independent reviewer and sealed evidence.',1;
    END;`);
  await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,TABLES,IMMUTABLE};
