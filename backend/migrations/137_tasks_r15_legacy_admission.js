'use strict';
// Legacy lifecycle is independent of the global canonical runtime. Initial
// deployment remains compatible; explicit reviewed operator transitions only.
const MIGRATION='137_tasks_r15_legacy_admission.js';
const CHILDREN=['PemsSubTasks','PemsActivities','PemsEvidence','PemsTaskReviews','PemsTaskAuditLogs','PemsTaskEvents','PemsTaskBrands','PemsTaskAsins','PemsTaskCatalogItems','PemsConditionalDecisions','PemsReplacementCommandReceipts','PemsReplacementSubmissions','PemsReplacementOutbox','PemsBbxItemActions','PemsBbxSubmissionItems'];
const standalone=(alias,links)=>links.length?links.map(k=>alias+'.['+k+'] IS NULL').join(' AND '):'1=1';
const canonical=(alias)=>"EXISTS(SELECT 1 FROM dbo.PemsTaskTemplateVersions v WHERE v.Id="+alias+".ReplacementVersionId AND v.ContractSchemaVersion=1)";
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
 const q=s=>tx.request().query(s);
 await q(`
 IF OBJECT_ID('dbo.PemsR13Assignments','U') IS NULL THROW 53703,'R15 requires the canonical task schema.',1;
 IF OBJECT_ID('dbo.TasksLegacyAdmission','U') IS NULL BEGIN
 CREATE TABLE dbo.TasksLegacyAdmission(Id tinyint PRIMARY KEY CHECK(Id=1),Mode varchar(12) NOT NULL CHECK(Mode IN('COMPATIBLE','PAUSED','ARCHIVED')),Epoch int NOT NULL CHECK(Epoch>=0),Actor nvarchar(200) NOT NULL,Reason nvarchar(1000) NOT NULL,ChangedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 INSERT dbo.TasksLegacyAdmission(Id,Mode,Epoch,Actor,Reason) VALUES(1,'COMPATIBLE',0,'migration:137','Initial compatible deployment');
 END;
 IF OBJECT_ID('dbo.TasksLegacyAdmissionAudit','U') IS NULL CREATE TABLE dbo.TasksLegacyAdmissionAudit(Epoch int PRIMARY KEY,PreviousMode varchar(12) NOT NULL,Mode varchar(12) NOT NULL,Actor nvarchar(200) NOT NULL,Reason nvarchar(1000) NOT NULL,ChangedAtUtc datetime2(3) NOT NULL);
 IF OBJECT_ID('dbo.TasksR15ReleaseEvidence','U') IS NULL CREATE TABLE dbo.TasksR15ReleaseEvidence(
 Epoch int PRIMARY KEY CHECK(Epoch>0),FromMode varchar(12) NOT NULL,ToMode varchar(12) NOT NULL,Actor nvarchar(200) NOT NULL,
 ManifestHash char(64) NOT NULL,ManifestJson nvarchar(max) NOT NULL CHECK(ISJSON(ManifestJson)=1),
 EvidenceJson nvarchar(max) NOT NULL CHECK(ISJSON(EvidenceJson)=1),CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 `);
 const schema=(await q("SELECT t.name TableName,c.name ColumnName FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id JOIN sys.columns c ON c.object_id=t.object_id WHERE s.name='dbo'")).recordset;
 const tables=new Map();for(const r of schema){if(!tables.has(r.TableName))tables.set(r.TableName,new Set());tables.get(r.TableName).add(r.ColumnName);}
 const links=['GoalId','ObjectiveId','KeyResultId'].filter(k=>tables.get('Actions')?.has(k));
 const openPems="EXISTS(SELECT 1 FROM dbo.PemsTaskInstances t WHERE NOT "+canonical('t')+" AND (t.Status IS NULL OR UPPER(t.Status) NOT IN('APPROVED','CANCELLED','COMPLETED','RETIRED')))";
 const openTasks=tables.has('Tasks')?" OR EXISTS(SELECT 1 FROM dbo.Tasks WHERE Status IS NULL OR UPPER(Status) NOT IN('COMPLETED','CANCELLED','APPROVED','RETIRED'))":"";
 const openActions=tables.has('Actions')?" OR EXISTS(SELECT 1 FROM dbo.Actions a WHERE "+standalone('a',links)+" AND (a.Status IS NULL OR UPPER(a.Status) NOT IN('COMPLETED','CANCELLED','APPROVED','RETIRED')))":"";
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R15LegacyControl ON dbo.TasksLegacyAdmission AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted i FULL JOIN deleted d ON i.Id=d.Id WHERE i.Id IS NULL OR d.Id IS NULL OR i.Mode=d.Mode OR i.Epoch<>d.Epoch+1 OR LEN(LTRIM(RTRIM(i.Actor)))=0 OR LEN(LTRIM(RTRIM(i.Reason)))<5 OR (i.Mode='ARCHIVED' AND d.Mode<>'PAUSED') OR (d.Mode='ARCHIVED' AND i.Mode<>'PAUSED')) THROW 53702,'Invalid legacy admission transition.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON i.Id=d.Id WHERE NOT EXISTS(SELECT 1 FROM dbo.TasksR15ReleaseEvidence e WHERE e.Epoch=i.Epoch AND e.FromMode=d.Mode AND e.ToMode=i.Mode AND e.Actor=i.Actor)) THROW 53702,'Recorded release evidence is required.',1;
 IF EXISTS(SELECT 1 FROM inserted WHERE Mode='ARCHIVED') AND (`+openPems+openTasks+openActions+`) THROW 53704,'Unresolved legacy work blocks archival.',1;
 INSERT dbo.TasksLegacyAdmissionAudit SELECT i.Epoch,d.Mode,i.Mode,i.Actor,i.Reason,i.ChangedAtUtc FROM inserted i JOIN deleted d ON d.Id=i.Id;
 END;`);
 for(const table of ['TasksLegacyAdmissionAudit','TasksR15ReleaseEvidence'])await q("CREATE OR ALTER TRIGGER dbo.TR_R15Immutable_"+table+" ON dbo."+table+" AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 53702,'Release history is immutable.',1; END;");
 const state="DECLARE @mode varchar(12); SELECT @mode=Mode FROM dbo.TasksLegacyAdmission WITH(HOLDLOCK) WHERE Id=1; IF @mode IS NULL THROW 53703,'Legacy control unavailable.',1;";
 await q(`CREATE OR ALTER TRIGGER dbo.TR_R15LegacyPemsAdmission ON dbo.PemsTaskInstances AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 IF NOT EXISTS(SELECT 1 FROM inserted i WHERE NOT `+canonical('i')+`) AND NOT EXISTS(SELECT 1 FROM deleted d WHERE NOT `+canonical('d')+`) RETURN;
 `+state+`
 IF @mode='ARCHIVED' THROW 53705,'Legacy tasks are archived.',1;
 IF @mode='PAUSED' AND EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id WHERE i.Id IS NULL AND NOT `+canonical('d')+`) THROW 53701,'Legacy records must be retained during reconciliation.',1; IF @mode='PAUSED' AND EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id WHERE NOT `+canonical('i')+` AND (d.Id IS NULL OR (d.Status='DRAFT' AND i.Status IN('ASSIGNED','ACCEPTED','IN_PROGRESS')))) THROW 53701,'Legacy task admission paused.',1;
 END;`);
 if(tables.has('Tasks'))await q("CREATE OR ALTER TRIGGER dbo.TR_R15LegacyTasksAdmission ON dbo.Tasks AFTER INSERT,UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN; "+state+" IF @mode='ARCHIVED' THROW 53705,'Legacy tasks are archived.',1; IF @mode='PAUSED' AND EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id WHERE d.Id IS NULL) THROW 53701,'Legacy task admission paused.',1; END;");
 if(tables.has('Actions'))await q("CREATE OR ALTER TRIGGER dbo.TR_R15LegacyActionsAdmission ON dbo.Actions AFTER INSERT,UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF NOT EXISTS(SELECT 1 FROM inserted i WHERE "+standalone('i',links)+") AND NOT EXISTS(SELECT 1 FROM deleted d WHERE "+standalone('d',links)+") RETURN; "+state+" IF @mode='ARCHIVED' THROW 53705,'Legacy standalone task actions are archived.',1; IF @mode='PAUSED' AND EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id WHERE "+standalone('i',links)+" AND (d.Id IS NULL OR NOT ("+standalone('d',links)+"))) THROW 53701,'Legacy task action admission paused.',1; END;");
 for(const table of CHILDREN.filter(t=>tables.get(t)?.has('TaskInstanceId')))await q("CREATE OR ALTER TRIGGER dbo.TR_R15Archived_"+table+" ON dbo."+table+" AFTER INSERT,UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF NOT EXISTS(SELECT 1 FROM (SELECT TaskInstanceId FROM inserted UNION SELECT TaskInstanceId FROM deleted) x JOIN dbo.PemsTaskInstances t ON t.Id=x.TaskInstanceId WHERE NOT "+canonical('t')+") RETURN; "+state+" IF @mode='ARCHIVED' THROW 53705,'Legacy task history is archived.',1; END;");
 // Legacy template updates are fenced after archival. The canonical Studio
 // creates an unbound draft before binding its profile in the same transaction,
 // so never reject all template INSERTs based on temporary binding absence.
 await q("CREATE OR ALTER TRIGGER dbo.TR_R15ArchivedLegacyTemplates ON dbo.PemsTaskTemplates AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF NOT EXISTS(SELECT 1 FROM deleted d WHERE NOT EXISTS(SELECT 1 FROM dbo.PemsTaskTemplateProfiles p WHERE p.TemplateId=d.Id)) RETURN; "+state+" IF @mode='ARCHIVED' THROW 53705,'Legacy template history is archived.',1; END;");
 await q("CREATE OR ALTER TRIGGER dbo.TR_R15ArchivedLegacyVersions ON dbo.PemsTaskTemplateVersions AFTER INSERT,UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF NOT EXISTS(SELECT 1 FROM inserted i WHERE ISNULL(i.ContractSchemaVersion,0)<>1) AND NOT EXISTS(SELECT 1 FROM deleted d WHERE ISNULL(d.ContractSchemaVersion,0)<>1) RETURN; "+state+" IF @mode='ARCHIVED' THROW 53705,'Legacy version history is archived.',1; END;");
 // A recurrence receipt and its task admission must not diverge after pause.
 if(tables.has('PemsRecurrenceLog'))await q("CREATE OR ALTER TRIGGER dbo.TR_R15LegacyRecurrence ON dbo.PemsRecurrenceLog AFTER INSERT,UPDATE,DELETE AS BEGIN SET NOCOUNT ON; IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN; "+state+" IF @mode<>'COMPATIBLE' THROW 53701,'Legacy recurrence paused.',1; END;");
 await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,MIGRATION,CHILDREN,standalone,canonical};
