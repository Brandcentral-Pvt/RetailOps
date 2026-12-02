'use strict';

// Additive contracts over the existing PEMS identity, version and task tables.
// Only reference metadata is seeded. No template, occurrence or work is started.
const PROFILES = Object.freeze([
  ['TOP_ASIN_MONITORING', 'DLY-001', '', 'Top ASIN Performance Monitoring', 'P1', 12],
  ['BUY_BOX_RECOVERY', 'DLY-002', '', 'Buy Box Monitoring & Suppression Check', 'P1', 5],
  ['ASP_RECONCILIATION', 'DLY-003', '', 'ASP Monitoring & Mismatch Check', 'P2', 7],
  ['OOS_REPLENISHMENT', 'DLY-004', '', 'OOS Data Monitoring', 'P1', 6],
  ['DF_ORDER_OPERATIONS', 'DLY-005', '', 'Order Management (DF)', 'P1', 9],
  ['PO_LIFECYCLE', 'DLY-006', '', 'PO Related Activities', 'P3', 10],
  ['SUPPORT_CASES', 'DLY-007', '', 'Ticket Raise & Follow-up', 'P1', 8],
  ['SELLER_COMMUNICATION', 'DLY-008', '', 'Seller Communication & Query Resolution', 'P2', 8],
  ['MANAGEMENT_REQUEST', 'DLY-009', '', 'Priority Based Tasks', 'P1', 4],
  ['LISTING_MANUAL', 'DLY-0010A', '', 'Catalogue & Listing Optimization (Manual Process)', 'P4', 11],
  ['GMS_ANALYSIS', 'DLY-0011', '', 'GMS Analyis', 'P3', 12],
  ['ADS_WALLET_REPORT', 'DLY-0012', 'ADS_WALLET_REPORT', 'Daily Business Report (1)\nTL-SWAGAT', 'P2', 13],
  ['GMS_DAILY_REPORT', 'DLY-0012', 'GMS_DAILY_REPORT', 'Daily Business Report (2)\nTL-Chintan, Jay, Anjali', 'P2', 13],
  ['LISTING_BULK', 'DLY-0010B', '', 'Catalogue & Listing Optimization (Bulk Process)', 'P2', 11],
]);

const TABLES = Object.freeze([
  'PemsTaskProfiles', 'PemsTaskTemplateProfiles', 'PemsTaskSourceAliases',
  'PemsTaskOccurrenceIdentities', 'PemsTaskBusinessItems', 'PemsTaskHandoffs',
  'PemsTaskHandoffEvents', 'PemsTaskCoreCommandReceipts', 'PemsTaskCoreAudit',
]);
const WRITE_TABLES = TABLES;
const ITEM_KINDS = Object.freeze([
  'CATALOG_ITEM', 'PRICE_ROW', 'ORDER_SHIPMENT', 'PO_LINE', 'CASE',
  'COMMUNICATION', 'CONTENT_CHANGE', 'REPORT_SECTION', 'ATTACHMENT',
]);
const childTables = ['PemsTaskBusinessItems', 'PemsTaskHandoffs', 'PemsTaskHandoffEvents'];
const immutableTables = [
  'PemsTaskProfiles', 'PemsTaskTemplateProfiles', 'PemsTaskSourceAliases',
  'PemsTaskOccurrenceIdentities', 'PemsTaskHandoffEvents', 'PemsTaskCoreCommandReceipts', 'PemsTaskCoreAudit',
];
const INTEGRITY_TRIGGERS = Object.freeze([
  ['PemsTaskTemplateProfiles', 'TR_TaskTemplateProfile_Inactive'],
  ['PemsTaskTemplates', 'TR_TaskCanonicalTemplate_Inactive'],
  ['PemsTaskInstances', 'TR_TaskCanonicalInstance_NoAdmission'],
  ['PemsTaskTemplateVersions', 'TR_TaskCanonicalVersion'],
  ['PemsTaskOccurrenceIdentities', 'TR_TaskOccurrenceLink'],
  ...childTables.map(table => [table, `TR_TaskCoreOwner_${table}`]),
  ['PemsTaskBusinessItems', 'TR_TaskBusinessItem_Identity'],
  ['PemsTaskHandoffs', 'TR_TaskHandoff_Identity'],
  ['PemsTaskHandoffEvents', 'TR_TaskHandoffEvent_Current'],
  ...immutableTables.map(table => [table, `TR_TaskCoreImmutable_${table}`]),
].map(pair => Object.freeze(pair)));

// Fixed column lists only. Identity must survive case-insensitive database
// defaults and SQL's padding rules, including null versus an empty string.
function identityChanged(columns) {
  return columns.map(column => `(
    i.${column} COLLATE Latin1_General_100_BIN2<>d.${column} COLLATE Latin1_General_100_BIN2
    OR ISNULL(DATALENGTH(i.${column}),-1)<>ISNULL(DATALENGTH(d.${column}),-1))`).join(' OR ');
}

function runtimeGuard(table) {
  return `CREATE OR ALTER TRIGGER dbo.TR_TasksControl_${table}
    ON dbo.${table} AFTER INSERT,UPDATE,DELETE AS
    BEGIN SET NOCOUNT ON;
      IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN;
      DECLARE @mode varchar(12);
      SELECT @mode=Mode FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1;
      IF @mode IS NULL OR @mode NOT IN('OPEN','DRAINING','RETIRED')
        THROW 52003,'Task runtime controls are unavailable.',1;
      IF @mode='RETIRED' THROW 52002,'Task writes are retired.',1;
      ${table === 'PemsTaskOccurrenceIdentities' ? `
      IF @mode='DRAINING' AND EXISTS(SELECT 1 FROM inserted WHERE Disposition IN('RESERVED','LINKED'))
        THROW 52001,'New task occurrence reservation is paused.',1;` : ''}
    END;`;
}

async function up(pool, sql) {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const q = statement => tx.request().query(statement);
    await q(`
      DECLARE @lock int;
      EXEC @lock=sys.sp_getapplock @Resource='pems:canonical:121',
        @LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=15000;
      IF @lock<0 THROW 52100,'Unable to acquire task contract migration lock.',1;
      IF OBJECT_ID('dbo.TasksRuntimeControl','U') IS NULL
        OR OBJECT_ID('dbo.PemsTaskTemplateVersions','U') IS NULL
        OR OBJECT_ID('dbo.PemsReplacementWriteGrants','U') IS NULL
        OR OBJECT_ID('dbo.PemsReplacementOutbox','U') IS NULL
        OR COL_LENGTH('dbo.PemsTaskInstances','ReplacementRevision') IS NULL
        OR COL_LENGTH('dbo.PemsTaskBrands','MarketplaceSnapshot') IS NULL
        THROW 52100,'Task migrations 115 through 120 are required.',1;

      IF OBJECT_ID('dbo.PemsTaskProfiles','U') IS NULL
        CREATE TABLE dbo.PemsTaskProfiles(
          ProfileKey varchar(50) NOT NULL PRIMARY KEY,
          SourceTaskId varchar(80) NOT NULL,
          VariantKey varchar(50) NOT NULL,
          DisplayName nvarchar(200) NOT NULL,
          DefaultPriority varchar(2) NOT NULL CHECK(DefaultPriority IN('P1','P2','P3','P4')),
          DeliveryPhase tinyint NOT NULL CHECK(DeliveryPhase BETWEEN 3 AND 15),
          ContractSchemaVersion int NOT NULL DEFAULT 1 CHECK(ContractSchemaVersion=1),
          UNIQUE(SourceTaskId,VariantKey));
    `);
    // Parameterized fixed reference values; never import the workbook as work.
    for (const [key, source, variant, name, priority, phase] of PROFILES) {
      await tx.request().input('key', sql.VarChar(50), key)
        .input('source', sql.VarChar(80), source).input('variant', sql.VarChar(50), variant)
        .input('name', sql.NVarChar(200), name).input('priority', sql.VarChar(2), priority)
        .input('phase', sql.TinyInt, phase).query(`
          IF EXISTS(SELECT 1 FROM dbo.PemsTaskProfiles WHERE ProfileKey=@key
            AND (SourceTaskId<>@source OR VariantKey<>@variant OR DisplayName<>@name
              OR DefaultPriority<>@priority OR DeliveryPhase<>@phase OR ContractSchemaVersion<>1))
            THROW 52101,'Task profile reference metadata does not match migration 121.',1;
          IF NOT EXISTS(SELECT 1 FROM dbo.PemsTaskProfiles WHERE ProfileKey=@key)
            INSERT dbo.PemsTaskProfiles(ProfileKey,SourceTaskId,VariantKey,DisplayName,DefaultPriority,DeliveryPhase)
            VALUES(@key,@source,@variant,@name,@priority,@phase);
        `);
    }
    await q(`
      IF OBJECT_ID('dbo.PemsTaskTemplateProfiles','U') IS NULL
        CREATE TABLE dbo.PemsTaskTemplateProfiles(
          TemplateId varchar(50) NOT NULL PRIMARY KEY,
          ProfileKey varchar(50) NOT NULL,
          CreatedBy varchar(50) NOT NULL CHECK(LEN(LTRIM(RTRIM(CreatedBy)))>0),
          Reason nvarchar(1000) NOT NULL CHECK(LEN(LTRIM(RTRIM(Reason)))>=5),
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT FK_TaskTemplateProfile_Template FOREIGN KEY(TemplateId) REFERENCES dbo.PemsTaskTemplates(Id),
          CONSTRAINT FK_TaskTemplateProfile_Profile FOREIGN KEY(ProfileKey) REFERENCES dbo.PemsTaskProfiles(ProfileKey),
          CONSTRAINT UQ_TaskTemplateProfile_Owner UNIQUE(TemplateId,ProfileKey));

      IF OBJECT_ID('dbo.PemsTaskSourceAliases','U') IS NULL
        CREATE TABLE dbo.PemsTaskSourceAliases(
          Namespace varchar(60) NOT NULL CHECK(LEN(LTRIM(RTRIM(Namespace)))>0),
          SourceTaskId varchar(80) NOT NULL CHECK(LEN(LTRIM(RTRIM(SourceTaskId)))>0),
          VariantKey varchar(50) NOT NULL DEFAULT '',
          TemplateId varchar(50) NOT NULL,
          ProfileKey varchar(50) NOT NULL,
          CreatedBy varchar(50) NOT NULL CHECK(LEN(LTRIM(RTRIM(CreatedBy)))>0),
          Reason nvarchar(1000) NOT NULL CHECK(LEN(LTRIM(RTRIM(Reason)))>=5),
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT PK_TaskSourceAlias PRIMARY KEY(Namespace,SourceTaskId,VariantKey),
          CONSTRAINT FK_TaskSourceAlias_TemplateProfile FOREIGN KEY(TemplateId,ProfileKey)
            REFERENCES dbo.PemsTaskTemplateProfiles(TemplateId,ProfileKey));

      IF COL_LENGTH('dbo.PemsTaskTemplateVersions','ContractSchemaVersion') IS NULL
        ALTER TABLE dbo.PemsTaskTemplateVersions ADD ContractSchemaVersion int NULL;
      IF COL_LENGTH('dbo.PemsTaskTemplateVersions','ProfileKey') IS NULL
        ALTER TABLE dbo.PemsTaskTemplateVersions ADD ProfileKey varchar(50) NULL;
      IF COL_LENGTH('dbo.PemsTaskTemplateVersions','Priority') IS NULL
        ALTER TABLE dbo.PemsTaskTemplateVersions ADD Priority varchar(2) NULL;
      IF COL_LENGTH('dbo.PemsTaskTemplateVersions','PolicyJson') IS NULL
        ALTER TABLE dbo.PemsTaskTemplateVersions ADD PolicyJson nvarchar(max) NULL;
      IF COL_LENGTH('dbo.PemsTaskTemplateVersions','PolicyHash') IS NULL
        ALTER TABLE dbo.PemsTaskTemplateVersions ADD PolicyHash char(64) NULL;
      IF COL_LENGTH('dbo.PemsTaskTemplateVersions','SourceProvenanceJson') IS NULL
        ALTER TABLE dbo.PemsTaskTemplateVersions ADD SourceProvenanceJson nvarchar(max) NULL;
    `);
    await q(`
      IF NOT EXISTS(SELECT 1 FROM sys.foreign_keys WHERE name='FK_PemsVersion_CanonicalProfile')
        ALTER TABLE dbo.PemsTaskTemplateVersions ADD CONSTRAINT FK_PemsVersion_CanonicalProfile
          FOREIGN KEY(TemplateId,ProfileKey) REFERENCES dbo.PemsTaskTemplateProfiles(TemplateId,ProfileKey);
      IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE name='CK_PemsVersion_CanonicalContract')
        ALTER TABLE dbo.PemsTaskTemplateVersions ADD CONSTRAINT CK_PemsVersion_CanonicalContract CHECK(
          (ContractSchemaVersion IS NULL AND ProfileKey IS NULL AND Priority IS NULL
            AND PolicyJson IS NULL AND PolicyHash IS NULL AND SourceProvenanceJson IS NULL)
          OR (ContractSchemaVersion IS NOT NULL AND ContractSchemaVersion=1 AND ProfileKey IS NOT NULL AND Priority IS NOT NULL
            AND Priority IN('P1','P2','P3','P4') AND PolicyJson IS NOT NULL AND ISJSON(PolicyJson)=1
            AND DATALENGTH(PolicyJson)<=131072 AND PolicyHash IS NOT NULL
            AND LEN(PolicyHash)=64
            AND PolicyHash COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'
            AND (SourceProvenanceJson IS NULL OR (ISJSON(SourceProvenanceJson)=1 AND DATALENGTH(SourceProvenanceJson)<=8192))));
      IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE name='CK_PemsVersion_CanonicalEnvelope')
        ALTER TABLE dbo.PemsTaskTemplateVersions ADD CONSTRAINT CK_PemsVersion_CanonicalEnvelope CHECK(
          ContractSchemaVersion IS NULL OR (
            ISNULL(JSON_VALUE(DefinitionJson,'$.schemaVersion'),'')='1'
            AND ISNULL(JSON_VALUE(DefinitionJson,'$.profileKey'),'')=ProfileKey
            AND ISNULL(JSON_VALUE(DefinitionJson,'$.priority'),'')=Priority
            AND JSON_QUERY(DefinitionJson,'$.policy') IS NOT NULL));

      IF OBJECT_ID('dbo.PemsTaskOccurrenceIdentities','U') IS NULL
        CREATE TABLE dbo.PemsTaskOccurrenceIdentities(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TemplateId varchar(50) NOT NULL,
          ProfileKey varchar(50) NOT NULL,
          OccurrenceKey nvarchar(200) COLLATE Latin1_General_100_BIN2 NOT NULL CHECK(LEN(LTRIM(RTRIM(OccurrenceKey)))>0),
          GroupKey nvarchar(200) COLLATE Latin1_General_100_BIN2 NOT NULL CHECK(LEN(LTRIM(RTRIM(GroupKey)))>0),
          ScheduledAtUtc datetime2(3) NOT NULL,
          VersionId varchar(50) NULL,
          TaskInstanceId varchar(50) NULL,
          Disposition varchar(12) NOT NULL CHECK(Disposition IN('RESERVED','MISSED','DEFERRED','LINKED')),
          Reason nvarchar(1000) NULL,
          CreatedBy varchar(50) NOT NULL CHECK(LEN(LTRIM(RTRIM(CreatedBy)))>0),
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT UQ_TaskOccurrence_BusinessIdentity UNIQUE(TemplateId,ProfileKey,OccurrenceKey,GroupKey),
          CONSTRAINT FK_TaskOccurrence_TemplateProfile FOREIGN KEY(TemplateId,ProfileKey)
            REFERENCES dbo.PemsTaskTemplateProfiles(TemplateId,ProfileKey),
          CONSTRAINT FK_TaskOccurrence_Version FOREIGN KEY(TemplateId,VersionId)
            REFERENCES dbo.PemsTaskTemplateVersions(TemplateId,Id),
          CONSTRAINT FK_TaskOccurrence_Task FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsTaskInstances(Id),
          CONSTRAINT CK_TaskOccurrence_Disposition CHECK(
            (Disposition='LINKED' AND TaskInstanceId IS NOT NULL AND VersionId IS NOT NULL)
            OR (Disposition<>'LINKED' AND TaskInstanceId IS NULL)),
          CONSTRAINT CK_TaskOccurrence_Reason CHECK(Disposition NOT IN('MISSED','DEFERRED')
            OR (Reason IS NOT NULL AND LEN(LTRIM(RTRIM(Reason)))>=5)));
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskOccurrenceIdentities') AND name='UX_TaskOccurrence_LinkedTask')
        CREATE UNIQUE INDEX UX_TaskOccurrence_LinkedTask ON dbo.PemsTaskOccurrenceIdentities(TaskInstanceId)
          WHERE TaskInstanceId IS NOT NULL;

      IF OBJECT_ID('dbo.PemsTaskBusinessItems','U') IS NULL BEGIN
        CREATE TABLE dbo.PemsTaskBusinessItems(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          SellerId varchar(50) NOT NULL,
          Marketplace varchar(50) NOT NULL,
          Kind varchar(40) NOT NULL CHECK(Kind IN(${ITEM_KINDS.map(kind => `'${kind}'`).join(',')})),
          SourceAccountId nvarchar(100) COLLATE Latin1_General_100_BIN2 NOT NULL CHECK(LEN(LTRIM(RTRIM(SourceAccountId)))>0),
          IdentityJson nvarchar(max) NOT NULL CHECK(ISJSON(IdentityJson)=1 AND DATALENGTH(IdentityJson)<=16384),
          IdentityHash char(64) NOT NULL CHECK(LEN(IdentityHash)=64 AND IdentityHash COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'),
          AttributesJson nvarchar(max) NOT NULL CHECK(ISJSON(AttributesJson)=1 AND DATALENGTH(AttributesJson)<=262144),
          Revision int NOT NULL DEFAULT 0 CHECK(Revision>=0),
          CreatedBy varchar(50) NOT NULL,
          UpdatedBy varchar(50) NOT NULL,
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT FK_TaskBusinessItem_Task FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsTaskInstances(Id),
          CONSTRAINT FK_TaskBusinessItem_Portfolio FOREIGN KEY(TaskInstanceId,SellerId,Marketplace)
            REFERENCES dbo.PemsTaskBrands(TaskInstanceId,SellerId,MarketplaceSnapshot),
          CONSTRAINT UQ_TaskBusinessItem_Owner UNIQUE(Id,TaskInstanceId),
          CONSTRAINT UQ_TaskBusinessItem_Identity UNIQUE(TaskInstanceId,SellerId,Marketplace,SourceAccountId,Kind,IdentityHash));
        CREATE INDEX IX_TaskBusinessItem_Page ON dbo.PemsTaskBusinessItems(TaskInstanceId,Id)
          INCLUDE(SellerId,Marketplace,Kind,SourceAccountId,Revision);
      END;

      IF OBJECT_ID('dbo.PemsTaskHandoffs','U') IS NULL BEGIN
        CREATE TABLE dbo.PemsTaskHandoffs(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          ItemId varchar(50) NULL,
          RequestedAction nvarchar(2000) NOT NULL CHECK(LEN(LTRIM(RTRIM(RequestedAction)))>0),
          RecipientKind varchar(8) NOT NULL CHECK(RecipientKind IN('INTERNAL','EXTERNAL')),
          RecipientUserId varchar(50) NULL,
          ExternalName nvarchar(200) NULL,
          ExternalReference nvarchar(200) NULL,
          OwnerId varchar(50) NOT NULL CHECK(LEN(LTRIM(RTRIM(OwnerId)))>0),
          RequestedBy varchar(50) NOT NULL CHECK(LEN(LTRIM(RTRIM(RequestedBy)))>0),
          DueAtUtc datetime2(3) NOT NULL,
          NextAction nvarchar(2000) NOT NULL CHECK(LEN(LTRIM(RTRIM(NextAction)))>0),
          Reason nvarchar(2000) NOT NULL CHECK(LEN(LTRIM(RTRIM(Reason)))>0),
          State varchar(12) NOT NULL DEFAULT 'REQUESTED' CHECK(State IN('REQUESTED','ACCEPTED','RETURNED','COMPLETED','CANCELLED')),
          Revision int NOT NULL DEFAULT 0 CHECK(Revision>=0),
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT UQ_TaskHandoff_Owner UNIQUE(Id,TaskInstanceId),
          CONSTRAINT FK_TaskHandoff_Task FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsTaskInstances(Id),
          CONSTRAINT FK_TaskHandoff_Item FOREIGN KEY(ItemId,TaskInstanceId) REFERENCES dbo.PemsTaskBusinessItems(Id,TaskInstanceId),
          CONSTRAINT CK_TaskHandoff_Recipient CHECK(
            (RecipientKind='INTERNAL' AND RecipientUserId IS NOT NULL AND LEN(LTRIM(RTRIM(RecipientUserId)))>0
              AND ExternalName IS NULL AND ExternalReference IS NULL)
            OR (RecipientKind='EXTERNAL' AND RecipientUserId IS NULL
              AND ExternalName IS NOT NULL AND LEN(LTRIM(RTRIM(ExternalName)))>0
              AND ExternalReference IS NOT NULL AND LEN(LTRIM(RTRIM(ExternalReference)))>0)));
        CREATE INDEX IX_TaskHandoff_Task ON dbo.PemsTaskHandoffs(TaskInstanceId,Id) INCLUDE(State,Revision,OwnerId,DueAtUtc);
      END;

      IF OBJECT_ID('dbo.PemsTaskHandoffEvents','U') IS NULL
        CREATE TABLE dbo.PemsTaskHandoffEvents(
          Id varchar(50) NOT NULL PRIMARY KEY,
          HandoffId varchar(50) NOT NULL,
          TaskInstanceId varchar(50) NOT NULL,
          Revision int NOT NULL CHECK(Revision>=0),
          EventType varchar(40) NOT NULL,
          ActorId varchar(50) NOT NULL,
          FromState varchar(12) NULL,
          ToState varchar(12) NOT NULL,
          DetailsJson nvarchar(max) NOT NULL CHECK(ISJSON(DetailsJson)=1 AND DATALENGTH(DetailsJson)<=262144),
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT UQ_TaskHandoffEvent_Revision UNIQUE(HandoffId,Revision),
          CONSTRAINT FK_TaskHandoffEvent_Owner FOREIGN KEY(HandoffId,TaskInstanceId) REFERENCES dbo.PemsTaskHandoffs(Id,TaskInstanceId));

      IF OBJECT_ID('dbo.PemsTaskCoreCommandReceipts','U') IS NULL
        CREATE TABLE dbo.PemsTaskCoreCommandReceipts(
          ResourceKind varchar(30) NOT NULL CHECK(LEN(LTRIM(RTRIM(ResourceKind)))>0),
          ResourceId varchar(50) NOT NULL CHECK(LEN(LTRIM(RTRIM(ResourceId)))>0),
          RequestId varchar(50) NOT NULL CHECK(LEN(LTRIM(RTRIM(RequestId)))>0),
          ActorId varchar(50) NOT NULL,
          PayloadHash char(64) NOT NULL CHECK(LEN(PayloadHash)=64 AND PayloadHash COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'),
          ResultJson nvarchar(max) NOT NULL CHECK(ISJSON(ResultJson)=1 AND DATALENGTH(ResultJson)<=524288),
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT PK_TaskCoreCommandReceipt PRIMARY KEY(ResourceKind,ResourceId,RequestId));

      IF OBJECT_ID('dbo.PemsTaskCoreAudit','U') IS NULL BEGIN
        CREATE TABLE dbo.PemsTaskCoreAudit(
          Id varchar(50) NOT NULL PRIMARY KEY,
          ResourceKind varchar(30) NOT NULL,
          ResourceId varchar(50) NOT NULL,
          TaskInstanceId varchar(50) NULL,
          ActorId varchar(50) NOT NULL,
          Action varchar(50) NOT NULL,
          DetailsJson nvarchar(max) NOT NULL CHECK(ISJSON(DetailsJson)=1 AND DATALENGTH(DetailsJson)<=524288),
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT FK_TaskCoreAudit_Task FOREIGN KEY(TaskInstanceId) REFERENCES dbo.PemsTaskInstances(Id));
        CREATE INDEX IX_TaskCoreAudit_Resource ON dbo.PemsTaskCoreAudit(ResourceKind,ResourceId,CreatedAtUtc,Id);
      END;
    `);

    await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskTemplateProfile_Inactive
      ON dbo.PemsTaskTemplateProfiles AFTER INSERT AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsTaskTemplates t WITH(UPDLOCK,HOLDLOCK) ON t.Id=i.TemplateId
          WHERE ISNULL(t.IsActive,1)<>0 OR ISNULL(t.AutoAssign,0)<>0 OR t.RetiredAt IS NOT NULL)
          THROW 52112,'Profile binding requires an inactive, nonretired template with automatic assignment disabled.',1;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskCanonicalTemplate_Inactive
      ON dbo.PemsTaskTemplates AFTER INSERT,UPDATE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsTaskTemplateProfiles p WITH(HOLDLOCK) ON p.TemplateId=i.Id
          WHERE ISNULL(i.IsActive,1)<>0 OR ISNULL(i.AutoAssign,0)<>0)
          THROW 52112,'Canonical workflow activation is unavailable until its renderer phase is installed.',1;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskCanonicalInstance_NoAdmission
      ON dbo.PemsTaskInstances AFTER INSERT AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsTaskTemplateProfiles p WITH(HOLDLOCK) ON p.TemplateId=i.TemplateId)
          THROW 52111,'Profile-bound templates cannot admit task instances in this phase.',1;
      END;`);

    await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskCanonicalVersion
      ON dbo.PemsTaskTemplateVersions AFTER INSERT,UPDATE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=i.TemplateId
          WHERE d.Id IS NULL AND i.ContractSchemaVersion IS NULL)
          THROW 52102,'Profile-bound templates require a canonical contract version.',1;
        IF EXISTS(SELECT 1 FROM inserted i WHERE i.ContractSchemaVersion IS NOT NULL AND i.Status<>'DRAFT')
          THROW 52103,'Canonical workflow publication is unavailable until its renderer phase is installed.',1;
        IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id
          WHERE (i.ContractSchemaVersion IS NOT NULL OR d.ContractSchemaVersion IS NOT NULL)
            AND (i.ContractSchemaVersion IS NULL OR i.Revision<>d.Revision+1
              OR ISNULL(i.ProfileKey,'')<>ISNULL(d.ProfileKey,'')))
          THROW 52104,'Canonical draft changes require the next revision and preserve profile identity.',1;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          WHERE d.Id IS NULL AND i.ContractSchemaVersion IS NOT NULL AND i.Revision<>0)
          THROW 52104,'A canonical draft starts at revision zero.',1;
      END;`);

    await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskOccurrenceLink
      ON dbo.PemsTaskOccurrenceIdentities AFTER INSERT AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN dbo.PemsTaskInstances t ON t.Id=i.TaskInstanceId
          WHERE i.Disposition='LINKED' AND (t.Id IS NULL OR t.TemplateId<>i.TemplateId
            OR t.ReplacementVersionId IS NULL OR t.ReplacementVersionId<>i.VersionId
            OR t.ReplacementOccurrenceUtc IS NULL OR t.ReplacementOccurrenceUtc<>i.ScheduledAtUtc))
          THROW 52105,'Occurrence history must match the exact canonical task, version and scheduled instant.',1;
      END;`);

    // Existing write grants fence these child tables against old direct paths.
    // Current user/seller authority is checked by the service within that same
    // transaction, not inferred from a JSON recipient or source account.
    for (const table of childTables) {
      await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskCoreOwner_${table}
        ON dbo.${table} AFTER INSERT,UPDATE,DELETE AS
        BEGIN SET NOCOUNT ON;
          IF EXISTS(SELECT 1 FROM (SELECT TaskInstanceId FROM inserted UNION SELECT TaskInstanceId FROM deleted) x
            LEFT JOIN dbo.PemsTaskInstances t ON t.Id=x.TaskInstanceId
            WHERE t.Id IS NULL OR t.ReplacementVersionId IS NULL
              OR t.Status NOT IN('DRAFT','ASSIGNED','ACCEPTED','IN_PROGRESS')
              OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g
                WHERE g.TaskInstanceId=x.TaskInstanceId AND g.TransactionId=CURRENT_TRANSACTION_ID()))
            THROW 52106,'Typed work changes require a mutable canonical task and authorized transaction.',1;
        END;`);
    }
    await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskBusinessItem_Identity
      ON dbo.PemsTaskBusinessItems AFTER INSERT,UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id
          WHERE i.Id IS NULL OR ${identityChanged(['Id', 'TaskInstanceId', 'SellerId', 'Marketplace', 'Kind', 'SourceAccountId', 'IdentityHash', 'IdentityJson', 'CreatedBy'])}
            OR i.CreatedAtUtc<>d.CreatedAtUtc OR i.Revision<>d.Revision+1)
          THROW 52107,'Typed item identity and history are immutable; attributes require the next revision.',1;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id WHERE d.Id IS NULL AND i.Revision<>0)
          THROW 52107,'Typed items start at revision zero.',1;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskHandoff_Identity
      ON dbo.PemsTaskHandoffs AFTER INSERT,UPDATE,DELETE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id
          WHERE i.Id IS NULL OR ${identityChanged(['Id', 'TaskInstanceId', 'ItemId', 'RequestedBy', 'RecipientKind', 'RecipientUserId', 'ExternalName', 'ExternalReference', 'RequestedAction'])}
            OR i.CreatedAtUtc<>d.CreatedAtUtc OR i.Revision<>d.Revision+1
            OR d.State IN('COMPLETED','CANCELLED')
            OR (i.State<>d.State AND NOT (
              (d.State='REQUESTED' AND i.State IN('ACCEPTED','RETURNED','CANCELLED'))
              OR (d.State='ACCEPTED' AND i.State IN('RETURNED','COMPLETED','CANCELLED'))
              OR (d.State='RETURNED' AND i.State IN('REQUESTED','CANCELLED')))))
          THROW 52108,'Handoff identity and terminal history are immutable; changes require the next revision.',1;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          WHERE d.Id IS NULL AND (i.Revision<>0 OR i.State<>'REQUESTED'))
          THROW 52108,'A handoff starts requested at revision zero.',1;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskHandoffEvent_Current
      ON dbo.PemsTaskHandoffEvents AFTER INSERT AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsTaskHandoffs h ON h.Id=i.HandoffId
          LEFT JOIN dbo.PemsTaskHandoffEvents previous ON previous.HandoffId=i.HandoffId AND previous.Revision=i.Revision-1
          WHERE i.Revision<>h.Revision OR i.ToState<>h.State
            OR (i.Revision=0 AND (i.FromState IS NOT NULL OR i.ToState<>'REQUESTED'))
            OR (i.Revision>0 AND (i.FromState IS NULL OR previous.Id IS NULL OR i.FromState<>previous.ToState)))
          THROW 52109,'A handoff event must identify the current handoff revision and state.',1;
      END;`);

    for (const table of immutableTables) {
      await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskCoreImmutable_${table}
        ON dbo.${table} AFTER ${table === 'PemsTaskProfiles' ? 'INSERT,' : ''}UPDATE,DELETE AS
        BEGIN SET NOCOUNT ON;
          IF EXISTS(SELECT 1 FROM deleted) ${table === 'PemsTaskProfiles' ? 'OR EXISTS(SELECT 1 FROM inserted)' : ''}
            THROW 52110,'Canonical task identities, reference metadata, receipts and history are immutable.',1;
        END;`);
    }
    for (const table of WRITE_TABLES) await q(runtimeGuard(table));
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  }
}

module.exports = { up, PROFILES, TABLES, WRITE_TABLES, INTEGRITY_TRIGGERS, ITEM_KINDS };
