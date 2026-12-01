'use strict';

// Additive foundation only. No template activation, backfill or data deletion.
async function up(pool, sql) {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const q = text => tx.request().query(text);
    await q(`
      DECLARE @lock int;
      EXEC @lock = sys.sp_getapplock @Resource='pems:replacement:115',
        @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=15000;
      IF @lock < 0 THROW 51500, 'Unable to acquire task foundation migration lock.', 1;
      IF OBJECT_ID('dbo.PemsTaskTemplates','U') IS NULL OR
         OBJECT_ID('dbo.PemsTaskInstances','U') IS NULL OR
         OBJECT_ID('dbo.PemsTaskBrands','U') IS NULL OR
         COL_LENGTH('dbo.PemsTaskInstances','ViewDefinitionSnapshot') IS NULL OR
         COL_LENGTH('dbo.PemsActivities','WorkflowActivityKey') IS NULL OR
         COL_LENGTH('dbo.Asins','SellerPauseOwned') IS NULL
        THROW 51501, 'Required PEMS and catalog migrations are missing.', 1;
      IF COL_LENGTH('dbo.PemsTaskTemplates','RetiredAt') IS NULL
        ALTER TABLE dbo.PemsTaskTemplates ADD RetiredAt datetime2(3) NULL;
      IF COL_LENGTH('dbo.PemsTaskTemplates','RetiredBy') IS NULL
        ALTER TABLE dbo.PemsTaskTemplates ADD RetiredBy varchar(50) NULL;
      IF COL_LENGTH('dbo.PemsTaskBrands','MarketplaceSnapshot') IS NULL
        ALTER TABLE dbo.PemsTaskBrands ADD MarketplaceSnapshot varchar(50) NULL;
      IF COL_LENGTH('dbo.PemsTaskInstances','ReplacementVersionId') IS NULL
        ALTER TABLE dbo.PemsTaskInstances ADD ReplacementVersionId varchar(50) NULL;
      IF COL_LENGTH('dbo.PemsTaskInstances','ReplacementOccurrenceUtc') IS NULL
        ALTER TABLE dbo.PemsTaskInstances ADD ReplacementOccurrenceUtc datetime2(3) NULL;
      IF COL_LENGTH('dbo.PemsTaskInstances','ReplacementOriginalAssigneeId') IS NULL
        ALTER TABLE dbo.PemsTaskInstances ADD ReplacementOriginalAssigneeId varchar(50) NULL;
    `);
    await q(`
      IF OBJECT_ID('dbo.PemsTaskTemplateVersions','U') IS NULL
      BEGIN
        CREATE TABLE dbo.PemsTaskTemplateVersions(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TemplateId varchar(50) NOT NULL,
          VersionNumber int NOT NULL CHECK(VersionNumber>0),
          Revision int NOT NULL DEFAULT 0 CHECK(Revision>=0),
          Status varchar(12) NOT NULL DEFAULT 'DRAFT' CHECK(Status IN('DRAFT','PUBLISHED')),
          DefinitionJson nvarchar(max) NOT NULL CHECK(ISJSON(DefinitionJson)=1),
          DefinitionHash char(64) NOT NULL,
          CreatedBy varchar(50) NOT NULL,
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          PublishedBy varchar(50) NULL,
          PublishedAtUtc datetime2(3) NULL,
          CONSTRAINT FK_PemsVersion_Template FOREIGN KEY(TemplateId) REFERENCES dbo.PemsTaskTemplates(Id),
          CONSTRAINT UQ_PemsVersion_Number UNIQUE(TemplateId,VersionNumber),
          CONSTRAINT UQ_PemsVersion_Owner UNIQUE(TemplateId,Id),
          CONSTRAINT CK_PemsVersion_Publication CHECK(
            (Status='DRAFT' AND PublishedBy IS NULL AND PublishedAtUtc IS NULL)
            OR (Status='PUBLISHED' AND PublishedBy IS NOT NULL AND PublishedAtUtc IS NOT NULL))
        );
      END;
      IF NOT EXISTS(SELECT 1 FROM sys.foreign_keys WHERE name='FK_PemsInstance_ReplacementVersion')
        ALTER TABLE dbo.PemsTaskInstances ADD CONSTRAINT FK_PemsInstance_ReplacementVersion
          FOREIGN KEY(TemplateId,ReplacementVersionId) REFERENCES dbo.PemsTaskTemplateVersions(TemplateId,Id);
      IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE name='CK_PemsInstance_ReplacementPin')
        ALTER TABLE dbo.PemsTaskInstances ADD CONSTRAINT CK_PemsInstance_ReplacementPin CHECK(
          (ReplacementVersionId IS NULL AND ReplacementOccurrenceUtc IS NULL AND ReplacementOriginalAssigneeId IS NULL)
          OR (ReplacementVersionId IS NOT NULL AND ReplacementOccurrenceUtc IS NOT NULL
              AND ReplacementOriginalAssigneeId IS NOT NULL AND ViewDefinitionSnapshot IS NOT NULL));
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskInstances') AND name='UX_PemsInstance_ReplacementOccurrence')
        CREATE UNIQUE INDEX UX_PemsInstance_ReplacementOccurrence
          ON dbo.PemsTaskInstances(TemplateId,ReplacementOccurrenceUtc,ReplacementOriginalAssigneeId)
          WHERE ReplacementVersionId IS NOT NULL;
      IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskBrands') AND name='UX_PemsTaskBrands_OwnerMarket')
        CREATE UNIQUE INDEX UX_PemsTaskBrands_OwnerMarket ON dbo.PemsTaskBrands(TaskInstanceId,SellerId,MarketplaceSnapshot);
      IF OBJECT_ID('dbo.PemsTaskCatalogItems','U') IS NULL
      BEGIN
        CREATE TABLE dbo.PemsTaskCatalogItems(
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          SellerId varchar(50) NOT NULL,
          Marketplace varchar(50) NOT NULL,
          CatalogId varchar(50) NOT NULL,
          AsinCode nvarchar(100) NOT NULL,
          Brand nvarchar(255) NULL,
          SignalCode varchar(40) NOT NULL,
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT FK_PemsCatalogItem_Portfolio FOREIGN KEY(TaskInstanceId,SellerId,Marketplace)
            REFERENCES dbo.PemsTaskBrands(TaskInstanceId,SellerId,MarketplaceSnapshot),
          CONSTRAINT UQ_PemsCatalogItem_Identity UNIQUE(TaskInstanceId,SellerId,Marketplace,CatalogId,SignalCode),
          CONSTRAINT UQ_PemsCatalogItem_IncidentOwner UNIQUE(Id,SellerId,Marketplace,CatalogId,SignalCode)
        );
        CREATE INDEX IX_PemsCatalogItem_Page ON dbo.PemsTaskCatalogItems(TaskInstanceId,SellerId,Id)
          INCLUDE(Marketplace,CatalogId,AsinCode,Brand,SignalCode);
      END;
      IF OBJECT_ID('dbo.PemsTaskIncidents','U') IS NULL
      BEGIN
        CREATE TABLE dbo.PemsTaskIncidents(
          Id varchar(50) NOT NULL PRIMARY KEY,
          OpeningItemId varchar(50) NOT NULL,
          SellerId varchar(50) NOT NULL,
          Marketplace varchar(50) NOT NULL,
          CatalogId varchar(50) NOT NULL,
          SignalCode varchar(40) NOT NULL,
          OpenedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          ClosedAtUtc datetime2(3) NULL,
          CONSTRAINT FK_PemsIncident_OpeningItem FOREIGN KEY(OpeningItemId,SellerId,Marketplace,CatalogId,SignalCode)
            REFERENCES dbo.PemsTaskCatalogItems(Id,SellerId,Marketplace,CatalogId,SignalCode),
          CONSTRAINT CK_PemsIncident_Times CHECK(ClosedAtUtc IS NULL OR ClosedAtUtc>=OpenedAtUtc)
        );
        CREATE UNIQUE INDEX UX_PemsIncident_Open ON dbo.PemsTaskIncidents(SellerId,Marketplace,CatalogId,SignalCode)
          WHERE ClosedAtUtc IS NULL;
      END;
    `);
    // These guards apply to older application entrypoints as well. Existing
    // records have NULL replacement pins/retirement, so are left unchanged.
    await q(`CREATE OR ALTER TRIGGER dbo.TR_PemsTemplate_Retention
      ON dbo.PemsTaskTemplates AFTER UPDATE, DELETE AS
      BEGIN
        SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id WHERE i.Id IS NULL)
          THROW 51502, 'Task templates must be retired, never deleted.', 1;
        IF EXISTS(SELECT 1 FROM deleted d WHERE d.RetiredAt IS NOT NULL)
          THROW 51503, 'A retired task template is immutable.', 1;
        IF EXISTS(SELECT 1 FROM inserted i WHERE i.RetiredAt IS NOT NULL
          AND (i.IsActive=1 OR ISNULL(i.AutoAssign,0)=1 OR i.RetiredBy IS NULL))
          THROW 51504, 'Retirement must stop new task generation.', 1;
        IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsTaskTemplateVersions v
          ON v.TemplateId=i.Id AND v.Status='PUBLISHED'
          WHERE i.IsActive=1 OR ISNULL(i.AutoAssign,0)=1)
          THROW 51505, 'Legacy scheduling cannot activate a replacement template.', 1;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_PemsVersion_Immutable
      ON dbo.PemsTaskTemplateVersions AFTER UPDATE, DELETE AS
      BEGIN
        SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id
          WHERE i.Id IS NULL OR d.Status='PUBLISHED' OR d.TemplateId<>i.TemplateId OR d.VersionNumber<>i.VersionNumber)
          THROW 51506, 'Published template versions and version identities are immutable.', 1;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_PemsInstance_ReplacementGuard
      ON dbo.PemsTaskInstances AFTER INSERT, UPDATE, DELETE AS
      BEGIN
        SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          JOIN dbo.PemsTaskTemplates t WITH(UPDLOCK,HOLDLOCK) ON t.Id=i.TemplateId
          WHERE d.Id IS NULL AND t.RetiredAt IS NOT NULL)
          THROW 51507, 'Retired templates cannot create new instances.', 1;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          JOIN dbo.PemsTaskTemplateVersions v ON v.TemplateId=i.TemplateId AND v.Status='PUBLISHED'
          WHERE d.Id IS NULL AND i.ReplacementVersionId IS NULL)
          THROW 51508, 'Replacement templates require a pinned occurrence.', 1;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          LEFT JOIN dbo.PemsTaskTemplateVersions v ON v.Id=i.ReplacementVersionId
          WHERE d.Id IS NULL AND i.ReplacementVersionId IS NOT NULL
            AND (v.Status IS NULL OR v.Status<>'PUBLISHED' OR i.Status<>'DRAFT'))
          THROW 51509, 'Foundation occurrences require a published version and draft state.', 1;
        IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id
          WHERE d.ReplacementVersionId IS NOT NULL AND
            (i.Id IS NULL OR ISNULL(i.ReplacementVersionId,'')<>d.ReplacementVersionId
             OR i.TemplateId<>d.TemplateId OR i.ReplacementOccurrenceUtc<>d.ReplacementOccurrenceUtc
             OR i.ReplacementOriginalAssigneeId<>d.ReplacementOriginalAssigneeId
             OR ISNULL(i.AssignedTo,'')<>ISNULL(d.AssignedTo,'')
             OR ISNULL(i.ReviewerId,'')<>ISNULL(d.ReviewerId,'')
             OR i.Status<>d.Status
             OR ISNULL(i.ViewDefinitionSnapshot,'')<>ISNULL(d.ViewDefinitionSnapshot,'')))
          THROW 51510, 'Foundation task identity, snapshot and draft lifecycle are frozen.', 1;
        IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id
          WHERE d.ReplacementVersionId IS NULL AND i.ReplacementVersionId IS NOT NULL)
          THROW 51511, 'Existing tasks cannot be converted to replacement occurrences.', 1;
      END;`);
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  }
}
module.exports = { up };
