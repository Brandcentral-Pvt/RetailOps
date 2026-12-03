'use strict';
// Separate legacy admission from the shared runtime fence. Never retire the
// canonical writer by changing the module-wide runtime state.
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
 const q=s=>tx.request().query(s);
 await q(`
 IF OBJECT_ID('dbo.TasksLegacyAdmission','U') IS NULL BEGIN
 CREATE TABLE dbo.TasksLegacyAdmission(Id tinyint PRIMARY KEY CHECK(Id=1),Mode varchar(12) NOT NULL CHECK(Mode IN('COMPATIBLE','PAUSED')),Epoch int NOT NULL CHECK(Epoch>=0),Actor nvarchar(200) NOT NULL,Reason nvarchar(1000) NOT NULL,ChangedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 INSERT dbo.TasksLegacyAdmission(Id,Mode,Epoch,Actor,Reason) VALUES(1,'COMPATIBLE',0,'migration:137','Initial compatible deployment');
 END;
 IF OBJECT_ID('dbo.TasksLegacyAdmissionAudit','U') IS NULL CREATE TABLE dbo.TasksLegacyAdmissionAudit(Epoch int PRIMARY KEY,PreviousMode varchar(12) NOT NULL,Mode varchar(12) NOT NULL,Actor nvarchar(200) NOT NULL,Reason nvarchar(1000) NOT NULL,ChangedAtUtc datetime2(3) NOT NULL);
 `);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R15LegacyControl ON dbo.TasksLegacyAdmission AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted i FULL JOIN deleted d ON i.Id=d.Id WHERE i.Id IS NULL OR d.Id IS NULL OR i.Mode=d.Mode OR i.Epoch<>d.Epoch+1 OR LEN(LTRIM(RTRIM(i.Actor)))=0 OR LEN(LTRIM(RTRIM(i.Reason)))<5) THROW 53702,'Invalid legacy admission transition.',1;
 INSERT dbo.TasksLegacyAdmissionAudit SELECT i.Epoch,d.Mode,i.Mode,i.Actor,i.Reason,i.ChangedAtUtc FROM inserted i JOIN deleted d ON d.Id=i.Id;
 END;`);
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R15LegacyPemsAdmission ON dbo.PemsTaskInstances AFTER INSERT AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN dbo.PemsTaskTemplateVersions v ON v.Id=i.ReplacementVersionId WHERE ISNULL(v.ContractSchemaVersion,0)<>1)
 AND NOT EXISTS(SELECT 1 FROM dbo.TasksLegacyAdmission WITH(HOLDLOCK) WHERE Id=1 AND Mode='COMPATIBLE') THROW 53701,'Legacy task admission paused.',1;
 END;`);
 await q(`IF OBJECT_ID('dbo.Tasks','U') IS NOT NULL EXEC(N'CREATE OR ALTER TRIGGER dbo.TR_R15LegacyTasksAdmission ON dbo.Tasks AFTER INSERT AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM dbo.TasksLegacyAdmission WITH(HOLDLOCK) WHERE Id=1 AND Mode=''COMPATIBLE'') THROW 53701,''Legacy task admission paused.'',1; END;');`);
 await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up};
