'use strict';
async function up(pool){
 await pool.request().query(`
 IF OBJECT_ID('dbo.RulesV2Rules','U') IS NULL
 CREATE TABLE dbo.RulesV2Rules(
  Id varchar(50) NOT NULL PRIMARY KEY,
  CreatedBy varchar(50) NOT NULL,
  State varchar(10) NOT NULL CHECK(State IN('DRAFT','PAUSED','ACTIVE')),
  Revision int NOT NULL CHECK(Revision>=1),
  DraftVersion int NOT NULL CHECK(DraftVersion>=1),
  PublishedVersion int NULL,
  CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  CHECK(PublishedVersion IS NULL OR PublishedVersion<=DraftVersion),
  CHECK((State='DRAFT' AND PublishedVersion IS NULL) OR (State IN('PAUSED','ACTIVE') AND PublishedVersion IS NOT NULL))
 );
 IF OBJECT_ID('dbo.RulesV2Versions','U') IS NULL
 CREATE TABLE dbo.RulesV2Versions(
  RuleId varchar(50) NOT NULL REFERENCES dbo.RulesV2Rules(Id),
  Version int NOT NULL CHECK(Version>=1),
  Name nvarchar(120) NOT NULL,
  ConfigJson nvarchar(max) NOT NULL CHECK(ISJSON(ConfigJson)=1),
  ConfigHash char(64) NOT NULL,
  CreatedBy varchar(50) NOT NULL,
  CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  PRIMARY KEY(RuleId,Version)
 );
 IF OBJECT_ID('dbo.RulesV2Audit','U') IS NULL
 CREATE TABLE dbo.RulesV2Audit(
  RuleId varchar(50) NOT NULL REFERENCES dbo.RulesV2Rules(Id),
  Revision int NOT NULL,
  ActorId varchar(50) NOT NULL,
  Event varchar(20) NOT NULL,
  DetailsJson nvarchar(max) NOT NULL CHECK(ISJSON(DetailsJson)=1),
  CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  PRIMARY KEY(RuleId,Revision)
 );
 IF OBJECT_ID('dbo.RulesV2Receipts','U') IS NULL
 CREATE TABLE dbo.RulesV2Receipts(
  ActorId varchar(50) NOT NULL,
  RequestId varchar(50) NOT NULL,
  PayloadHash char(64) NOT NULL,
  RuleId varchar(50) NOT NULL REFERENCES dbo.RulesV2Rules(Id),
  ResultJson nvarchar(max) NOT NULL CHECK(ISJSON(ResultJson)=1),
  CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  PRIMARY KEY(ActorId,RequestId)
 );
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.RulesV2Rules') AND name='IX_RulesV2Updated')
 CREATE INDEX IX_RulesV2Updated ON dbo.RulesV2Rules(UpdatedAtUtc DESC,Id);
 `);
 for(const table of ['RulesV2Versions','RulesV2Audit','RulesV2Receipts']){
  await pool.request().query(`CREATE OR ALTER TRIGGER dbo.TR_${table}_Immutable ON dbo.${table} AFTER UPDATE,DELETE AS
   BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 54001,'Rule history is immutable.',1; END;`);
 }
 await pool.request().query(`CREATE OR ALTER TRIGGER dbo.TR_RulesV2Rules_Guard ON dbo.RulesV2Rules AFTER UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id WHERE i.Id IS NULL OR i.CreatedBy<>d.CreatedBy OR i.CreatedAtUtc<>d.CreatedAtUtc OR i.Revision<>d.Revision+1 OR i.DraftVersion<d.DraftVersion OR i.DraftVersion>d.DraftVersion+1 OR (d.PublishedVersion IS NOT NULL AND (i.PublishedVersion IS NULL OR i.PublishedVersion<d.PublishedVersion)))
 THROW 54002,'Invalid rule lifecycle transition.',1;
 IF EXISTS(SELECT 1 FROM inserted i WHERE NOT EXISTS(SELECT 1 FROM dbo.RulesV2Versions v WHERE v.RuleId=i.Id AND v.Version=i.DraftVersion) OR (i.PublishedVersion IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dbo.RulesV2Versions v WHERE v.RuleId=i.Id AND v.Version=i.PublishedVersion)))
 THROW 54003,'Rule version pointer is invalid.',1;
 END;`);
}
module.exports={up};
