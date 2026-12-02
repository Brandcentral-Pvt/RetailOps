'use strict';

// Normalized source facts and import receipts only. Raw ZIP/XML never enters
// these tables, and imported source snapshots cannot rewrite a draft's origin.
const TABLES = Object.freeze(['PemsTaskWorkbookImports', 'PemsTaskVersionSourceSnapshots']);
const WRITE_TABLES = TABLES;
const INTEGRITY_TRIGGERS = Object.freeze([
  ['PemsTaskWorkbookImports', 'TR_TaskWorkbookImport_Immutable'],
  ['PemsTaskVersionSourceSnapshots', 'TR_TaskWorkbookSource_Immutable'],
  ['PemsTaskVersionSourceSnapshots', 'TR_TaskWorkbookSource_Version'],
  ['PemsTaskTemplateVersions', 'TR_TaskWorkbookSource_Provenance'],
].map(pair => Object.freeze(pair)));

async function up(pool, sql) {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const q = statement => tx.request().query(statement);
    await q(`
      DECLARE @lock int;
      EXEC @lock=sys.sp_getapplock @Resource='pems:workbook:122',
        @LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=15000;
      IF @lock<0 THROW 52120,'Unable to acquire task workbook migration lock.',1;
      IF OBJECT_ID('dbo.PemsTaskCoreCommandReceipts','U') IS NULL
        OR OBJECT_ID('dbo.PemsTaskTemplateProfiles','U') IS NULL
        OR OBJECT_ID('dbo.TasksRuntimeControl','U') IS NULL
        OR COL_LENGTH('dbo.PemsTaskTemplateVersions','SourceProvenanceJson') IS NULL
        THROW 52120,'Canonical task migration121 is required.',1;

      IF OBJECT_ID('dbo.PemsTaskWorkbookImports','U') IS NULL
        CREATE TABLE dbo.PemsTaskWorkbookImports(
          Id varchar(50) NOT NULL PRIMARY KEY,
          FileName nvarchar(255) NOT NULL,
          FileHash char(64) NOT NULL CHECK(LEN(FileHash)=64 AND FileHash COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'),
          SheetName nvarchar(128) NOT NULL,
          PreviewHash char(64) NOT NULL CHECK(LEN(PreviewHash)=64 AND PreviewHash COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'),
          MappingHash char(64) NOT NULL CHECK(LEN(MappingHash)=64 AND MappingHash COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'),
          SourceJson nvarchar(max) NOT NULL CHECK(ISJSON(SourceJson)=1 AND DATALENGTH(SourceJson)<=1572864),
          SourceJsonHash char(64) NOT NULL CHECK(LEN(SourceJsonHash)=64 AND SourceJsonHash COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'),
          ManifestJson nvarchar(max) NOT NULL CHECK(ISJSON(ManifestJson)=1 AND DATALENGTH(ManifestJson)<=65536),
          CreatedBy varchar(50) NOT NULL CHECK(LEN(LTRIM(RTRIM(CreatedBy)))>0),
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT CK_TaskWorkbookImport_Source CHECK(
            ISNULL(JSON_VALUE(SourceJson,'$.file.sha256'),'')=FileHash
            AND ISNULL(JSON_VALUE(SourceJson,'$.file.fileName'),'')=FileName
            AND ISNULL(JSON_VALUE(SourceJson,'$.file.sheet'),'')=SheetName
            AND ISNULL(JSON_VALUE(SourceJson,'$.summary.profileCount'),'')='14'
            AND ISNULL(JSON_VALUE(SourceJson,'$.summary.sourceTaskIdCount'),'')='13'
            AND TRY_CONVERT(int,JSON_VALUE(SourceJson,'$.summary.rowCount')) IS NOT NULL
            AND TRY_CONVERT(int,JSON_VALUE(SourceJson,'$.summary.rowCount')) BETWEEN 14 AND 255));

      IF OBJECT_ID('dbo.PemsTaskVersionSourceSnapshots','U') IS NULL
        CREATE TABLE dbo.PemsTaskVersionSourceSnapshots(
          VersionId varchar(50) NOT NULL PRIMARY KEY,
          TemplateId varchar(50) NOT NULL,
          ProfileKey varchar(50) NOT NULL,
          ImportId varchar(50) NOT NULL,
          SourceContentHash char(64) NOT NULL CHECK(LEN(SourceContentHash)=64 AND SourceContentHash COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'),
          SourceJson nvarchar(max) NOT NULL CHECK(ISJSON(SourceJson)=1 AND DATALENGTH(SourceJson)<=393216),
          SourceJsonHash char(64) NOT NULL CHECK(LEN(SourceJsonHash)=64 AND SourceJsonHash COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'),
          ImportedDefinitionHash char(64) NOT NULL CHECK(LEN(ImportedDefinitionHash)=64 AND ImportedDefinitionHash COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'),
          CreatedBy varchar(50) NOT NULL CHECK(LEN(LTRIM(RTRIM(CreatedBy)))>0),
          CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          CONSTRAINT FK_TaskWorkbookSource_Import FOREIGN KEY(ImportId) REFERENCES dbo.PemsTaskWorkbookImports(Id),
          CONSTRAINT FK_TaskWorkbookSource_Version FOREIGN KEY(TemplateId,VersionId) REFERENCES dbo.PemsTaskTemplateVersions(TemplateId,Id),
          CONSTRAINT FK_TaskWorkbookSource_Profile FOREIGN KEY(TemplateId,ProfileKey) REFERENCES dbo.PemsTaskTemplateProfiles(TemplateId,ProfileKey),
          CONSTRAINT UQ_TaskWorkbookSource_Content UNIQUE(TemplateId,SourceContentHash),
          CONSTRAINT CK_TaskWorkbookSource_Contract CHECK(
            ISNULL(JSON_VALUE(SourceJson,'$.profileKey'),'')=ProfileKey
            AND ISNULL(JSON_VALUE(SourceJson,'$.sourceContentHash'),'')=SourceContentHash
            AND JSON_QUERY(SourceJson,'$.sourceRowsDetail') IS NOT NULL
            AND JSON_QUERY(SourceJson,'$.definition.source') IS NOT NULL));
    `);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskWorkbookSource_Version
      ON dbo.PemsTaskVersionSourceSnapshots AFTER INSERT AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i
          JOIN dbo.PemsTaskTemplateVersions v ON v.TemplateId=i.TemplateId AND v.Id=i.VersionId
          JOIN dbo.PemsTaskWorkbookImports b ON b.Id=i.ImportId
          WHERE v.Status<>'DRAFT' OR v.ContractSchemaVersion IS NULL OR v.ContractSchemaVersion<>1
            OR v.ProfileKey<>i.ProfileKey OR v.DefinitionHash<>i.ImportedDefinitionHash
            OR v.SourceProvenanceJson IS NULL
            OR JSON_QUERY(i.SourceJson,'$.definition.source') COLLATE Latin1_General_100_BIN2<>v.SourceProvenanceJson COLLATE Latin1_General_100_BIN2
            OR DATALENGTH(JSON_QUERY(i.SourceJson,'$.definition.source'))<>DATALENGTH(v.SourceProvenanceJson)
            OR ISNULL(JSON_VALUE(i.SourceJson,'$.definition.source.sha256'),'')<>b.FileHash
            OR ISNULL(JSON_VALUE(i.SourceJson,'$.definition.source.fileName'),'')<>b.FileName
            OR ISNULL(JSON_VALUE(i.SourceJson,'$.definition.source.sheet'),'')<>b.SheetName)
          THROW 52121,'Source snapshots require the exact imported canonical draft and workbook provenance.',1;
      END;`);
    await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskWorkbookSource_Provenance
      ON dbo.PemsTaskTemplateVersions AFTER UPDATE AS
      BEGIN SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsTaskVersionSourceSnapshots s ON s.VersionId=i.Id
          WHERE i.SourceProvenanceJson IS NULL OR JSON_QUERY(i.DefinitionJson,'$.source') IS NULL
            OR i.SourceProvenanceJson COLLATE Latin1_General_100_BIN2<>JSON_QUERY(s.SourceJson,'$.definition.source') COLLATE Latin1_General_100_BIN2
            OR DATALENGTH(i.SourceProvenanceJson)<>DATALENGTH(JSON_QUERY(s.SourceJson,'$.definition.source'))
            OR JSON_QUERY(i.DefinitionJson,'$.source') COLLATE Latin1_General_100_BIN2<>JSON_QUERY(s.SourceJson,'$.definition.source') COLLATE Latin1_General_100_BIN2
            OR DATALENGTH(JSON_QUERY(i.DefinitionJson,'$.source'))<>DATALENGTH(JSON_QUERY(s.SourceJson,'$.definition.source')))
          THROW 52122,'Imported source provenance is immutable; use a new draft for a different source.',1;
      END;`);
    for (const [table, trigger] of INTEGRITY_TRIGGERS.slice(0, 2)) {
      await q(`CREATE OR ALTER TRIGGER dbo.${trigger} ON dbo.${table} AFTER UPDATE,DELETE AS
        BEGIN SET NOCOUNT ON;
          IF EXISTS(SELECT 1 FROM deleted) THROW 52123,'Workbook import receipts and version source snapshots are immutable.',1;
        END;`);
    }
    for (const table of WRITE_TABLES) {
      await q(`CREATE OR ALTER TRIGGER dbo.TR_TasksControl_${table} ON dbo.${table} AFTER INSERT,UPDATE,DELETE AS
        BEGIN SET NOCOUNT ON;
          IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN;
          DECLARE @mode varchar(12);
          SELECT @mode=Mode FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1;
          IF @mode IS NULL OR @mode NOT IN('OPEN','DRAINING','RETIRED') THROW 52003,'Task runtime controls are unavailable.',1;
          IF @mode='RETIRED' THROW 52002,'Task writes are retired.',1;
        END;`);
    }
    await tx.commit();
  } catch (error) { await tx.rollback().catch(() => {}); throw error; }
}
module.exports = { up, TABLES, WRITE_TABLES, INTEGRITY_TRIGGERS };
