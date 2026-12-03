'use strict';
const {canonical,standalone}=require('../services/tasks/r15CutoverPolicy');
// Optional legacy tables are discovered from the deployed schema. Do not
// fabricate a missing legacy table. Shared Objectives and unbound OOS
// sources are explicitly preserved.
const LEGACY_TASK_TABLES=Object.freeze(['Tasks','TaskInstances']);
const LEGACY_CONFIG=Object.freeze(['TaskTemplates','TaskSlaPolicies','TaskEscalationPolicies','TaskRecurrenceLog','PemsRecurrenceLog','PemsTemplateViewDefinitions','PemsAssignmentRules','PemsEscalationRules']);
const LEGACY_CHILDREN=Object.freeze(['TaskSubTasks','TaskActivities','TaskAttachments','TaskComments','TaskAuditLogs','TaskWatchers','TaskEscalations','TaskNotifications']);
const PEMS_CHILDREN=Object.freeze(['PemsSubTasks','PemsActivities','PemsTaskBrands','PemsTaskAsins','PemsTaskCatalogItems','PemsTaskReviews','PemsEvidence','PemsTaskAuditLogs','PemsTaskEvents','PemsConditionalDecisions','PemsScorecards','PemsReplacementSubmissions','PemsReplacementCommandReceipts','PemsReplacementOutbox','PemsBbxItemActions','PemsBbxSubmissionItems']);
const OOS_CHILDREN=Object.freeze(['OosImports','OosObservations','OosDecisions','OosResyncJobs','OosExports','OosSubmissionReviews','OosIncidentEvents']);
const guardName=t=>'TR_R15Legacy_'+t;
const qid=x=>'['+x.replace(/]/g,']]')+']';
const modeRead=`DECLARE @legacyMode varchar(20);
 SELECT @legacyMode=Mode FROM dbo.TasksLegacyCutover WITH(HOLDLOCK) WHERE ControlId=1;
 IF @legacyMode IS NULL THROW 53703,'Legacy cutover control unavailable.',1;
 IF @legacyMode='COMPATIBLE' RETURN;`;
const retired="THROW 53702,'Legacy task writes are retired.',1;";
const draining="THROW 53701,'Legacy task admission and automated delivery are paused.',1;";
function guard(table,body){return `CREATE OR ALTER TRIGGER dbo.${qid(guardName(table))} ON dbo.${qid(table)} AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON; IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN; ${modeRead} ${body} END;`;}
const notCanonical=a=>'NOT '+canonical(a);
function plans(schema){
 const out=new Map();
 const has=(t,k)=>schema.get(t)?.has(k);
 const add=(t,body)=>{if(schema.has(t))out.set(t,guard(t,body));};
 add('PemsTaskInstances',`
 IF @legacyMode='CANONICAL_ONLY' AND (EXISTS(SELECT 1 FROM inserted i WHERE ${notCanonical('i')}) OR EXISTS(SELECT 1 FROM deleted d WHERE ${notCanonical('d')})) ${retired}
 IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id WHERE ${notCanonical('i')} AND (d.Id IS NULL OR (d.Status='DRAFT' AND i.Status<>'DRAFT' AND i.Status<>'CANCELLED'))) ${draining}
 IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id WHERE i.Id IS NULL AND ${notCanonical('d')}) ${retired}`);
 add('PemsTaskTemplates',`
 IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id LEFT JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=i.Id
 WHERE p.TemplateId IS NULL AND NOT(d.Id IS NULL AND ISNULL(i.IsActive,0)=0 AND ISNULL(i.AutoAssign,0)=0 AND EXISTS(SELECT 1 FROM dbo.TasksR15TemplateGrants g WHERE g.TransactionId=CURRENT_TRANSACTION_ID() AND g.TemplateId=i.Id))) ${draining}
 IF EXISTS(SELECT 1 FROM deleted d WHERE NOT EXISTS(SELECT 1 FROM dbo.PemsTaskTemplateProfiles p WHERE p.TemplateId=d.Id)) ${retired}`);
 add('PemsTaskTemplateVersions',`
 IF EXISTS(SELECT 1 FROM inserted WHERE ISNULL(ContractSchemaVersion,0)<>1) OR EXISTS(SELECT 1 FROM deleted WHERE ISNULL(ContractSchemaVersion,0)<>1) ${retired}`);
 for(const table of LEGACY_TASK_TABLES) if(has(table,'Id'))add(table,`
 IF @legacyMode='CANONICAL_ONLY' ${retired}
 IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id WHERE d.Id IS NULL) ${draining}
 IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id WHERE i.Id IS NULL) ${retired}`);
 for(const table of LEGACY_CONFIG)add(table,draining);
 for(const table of LEGACY_CHILDREN)if(schema.has(table))add(table,`IF @legacyMode='CANONICAL_ONLY' ${retired}`);
 for(const table of PEMS_CHILDREN)if(has(table,'TaskInstanceId'))add(table,`
 IF @legacyMode='CANONICAL_ONLY' AND EXISTS(SELECT 1 FROM (SELECT TaskInstanceId FROM inserted UNION SELECT TaskInstanceId FROM deleted) x
 LEFT JOIN dbo.PemsTaskInstances t ON t.Id=x.TaskInstanceId WHERE t.Id IS NULL OR ${notCanonical('t')}) ${retired}`);
 if(has('PemsReplacementEvidenceBlobs','EvidenceId'))add('PemsReplacementEvidenceBlobs',`
 IF @legacyMode='CANONICAL_ONLY' AND EXISTS(SELECT 1 FROM (SELECT EvidenceId FROM inserted UNION SELECT EvidenceId FROM deleted) x LEFT JOIN dbo.PemsEvidence e ON e.Id=x.EvidenceId LEFT JOIN dbo.PemsTaskInstances t ON t.Id=e.TaskInstanceId WHERE t.Id IS NULL OR ${notCanonical('t')}) ${retired}`);
 if(has('Actions','Id')){
   const cols=schema.get('Actions'),s=a=>standalone(a,cols);
   add('Actions',`
 IF @legacyMode='CANONICAL_ONLY' AND (EXISTS(SELECT 1 FROM inserted i WHERE ${s('i')}) OR EXISTS(SELECT 1 FROM deleted d WHERE ${s('d')})) ${retired}
 IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id WHERE (${s('i')}) AND (d.Id IS NULL OR NOT(${s('d')}))) ${draining}
 IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.Id=d.Id WHERE (${s('d')}) AND (i.Id IS NULL OR NOT(${s('i')}))) ${retired}
 ${cols.has('Recurring')?"IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id WHERE ("+s('i')+") AND ISNULL(i.Recurring,'')<>ISNULL(d.Recurring,'')) "+draining:''}`);
 }
 // Preserve standalone shared OOS runs; freeze only historical task-bound
 // records. An old binding is never reclassified based on current catalog.
 if(has('OosTaskBindings','TaskInstanceId'))add('OosTaskBindings',`IF @legacyMode='CANONICAL_ONLY' ${retired}`);
 if(has('OosRuns','TaskInstanceId')){
   const bound=a=>a+'.TaskInstanceId IS NOT NULL'+(has('OosTaskBindings','OosRunId')?' OR EXISTS(SELECT 1 FROM dbo.OosTaskBindings b WHERE b.OosRunId='+a+'.Id)':'');
   add('OosRuns',`IF @legacyMode='CANONICAL_ONLY' AND (EXISTS(SELECT 1 FROM inserted i WHERE ${bound('i')}) OR EXISTS(SELECT 1 FROM deleted d WHERE ${bound('d')})) ${retired}`);
   for(const table of OOS_CHILDREN)if(has(table,'RunId'))add(table,`IF @legacyMode='CANONICAL_ONLY' AND EXISTS(SELECT 1 FROM (SELECT RunId FROM inserted UNION SELECT RunId FROM deleted) x JOIN dbo.OosRuns r ON r.Id=x.RunId WHERE ${bound('r')}) ${retired}`);
 }
 // Existing in-app notification read marks remain available, but no old
 // producer can enqueue fresh notifications during drain or after cutover.
 if(has('PemsNotifications','TaskInstanceId')){
   const cols=schema.get('PemsNotifications');
   const readMark=cols.has('IsRead')?`IF EXISTS(SELECT 1 FROM inserted) AND EXISTS(SELECT 1 FROM deleted) AND UPDATE(IsRead) ${[...cols].filter(k=>k!=='IsRead').map(k=>'AND NOT UPDATE('+qid(k)+')').join(' ')} RETURN;`:'';
   add('PemsNotifications',`${readMark} IF EXISTS(SELECT 1 FROM (SELECT TaskInstanceId FROM inserted UNION SELECT TaskInstanceId FROM deleted) x LEFT JOIN dbo.PemsTaskInstances t ON t.Id=x.TaskInstanceId WHERE t.Id IS NULL OR ${notCanonical('t')}) ${draining}`);
 }
 return out;
}
async function readSchema(connection){
 const r=await connection.request().query("SELECT t.name TableName,c.name ColumnName FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id JOIN sys.columns c ON c.object_id=t.object_id WHERE s.name='dbo'");
 const schema=new Map();for(const x of r.recordset){if(!schema.has(x.TableName))schema.set(x.TableName,new Set());schema.get(x.TableName).add(x.ColumnName);}return schema;
}
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
   const q=s=>tx.request().query(s);
   await q(`
 IF OBJECT_ID('dbo.PemsR13Assignments','U') IS NULL OR NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskInstances') AND name='IX_R14CanonicalAssignee') THROW 53703,'R15 requires migrations through 136.',1;
 IF OBJECT_ID('dbo.TasksLegacyCutover','U') IS NULL BEGIN
 CREATE TABLE dbo.TasksLegacyCutover(ControlId tinyint PRIMARY KEY CHECK(ControlId=1),Mode varchar(20) NOT NULL CHECK(Mode IN('COMPATIBLE','DRAINING','CANONICAL_ONLY')),Epoch int NOT NULL CHECK(Epoch>=0),UpdatedBy nvarchar(100) NOT NULL,Reason nvarchar(1000) NOT NULL,UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 INSERT dbo.TasksLegacyCutover(ControlId,Mode,Epoch,UpdatedBy,Reason) VALUES(1,'COMPATIBLE',0,'migration:137','Compatibility preserved until explicit reviewed operator cutover');
 END;
 IF OBJECT_ID('dbo.TasksR15CutoverAudit','U') IS NULL CREATE TABLE dbo.TasksR15CutoverAudit(
 Epoch int PRIMARY KEY,PreviousMode varchar(20) NOT NULL,Mode varchar(20) NOT NULL,Actor nvarchar(100) NOT NULL,Reason nvarchar(1000) NOT NULL,
 CommitSha char(40) NOT NULL,InventoryHash char(64) NOT NULL,InventoryJson nvarchar(max) NOT NULL CHECK(ISJSON(InventoryJson)=1),AcceptanceJson nvarchar(max) NULL CHECK(AcceptanceJson IS NULL OR ISJSON(AcceptanceJson)=1),
 RollbackReceipt nvarchar(250) NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 IF OBJECT_ID('dbo.TasksR15TransitionGrants','U') IS NULL CREATE TABLE dbo.TasksR15TransitionGrants(TransactionId bigint PRIMARY KEY,Epoch int NOT NULL,NextMode varchar(20) NOT NULL);
 IF OBJECT_ID('dbo.TasksR15TemplateGrants','U') IS NULL CREATE TABLE dbo.TasksR15TemplateGrants(TransactionId bigint NOT NULL,TemplateId varchar(50) NOT NULL,PRIMARY KEY(TransactionId,TemplateId));
 `);
   await q(`CREATE OR ALTER TRIGGER dbo.TR_R15CutoverAudit_Immutable ON dbo.TasksR15CutoverAudit AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON;IF EXISTS(SELECT 1 FROM deleted) THROW 53702,'Cutover history is immutable.',1;END;`);
   await q(`CREATE OR ALTER TRIGGER dbo.TR_R15Cutover_Transition ON dbo.TasksLegacyCutover AFTER INSERT,UPDATE,DELETE AS
 BEGIN SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON i.ControlId=d.ControlId WHERE d.ControlId IS NULL) OR EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.ControlId=d.ControlId WHERE i.ControlId IS NULL) THROW 53703,'Cutover control cannot be replaced.',1;
 IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.ControlId=i.ControlId WHERE i.Epoch<>d.Epoch+1 OR NOT((d.Mode='COMPATIBLE' AND i.Mode='DRAINING') OR (d.Mode='DRAINING' AND i.Mode IN('COMPATIBLE','CANONICAL_ONLY')) OR (d.Mode='CANONICAL_ONLY' AND i.Mode='DRAINING'))
 OR NOT EXISTS(SELECT 1 FROM dbo.TasksR15TransitionGrants g WHERE g.TransactionId=CURRENT_TRANSACTION_ID() AND g.Epoch=i.Epoch AND g.NextMode=i.Mode)
 OR NOT EXISTS(SELECT 1 FROM dbo.TasksR15CutoverAudit a WHERE a.Epoch=i.Epoch AND a.PreviousMode=d.Mode AND a.Mode=i.Mode AND a.Actor=i.UpdatedBy AND a.Reason=i.Reason AND (i.Mode<>'CANONICAL_ONLY' OR a.AcceptanceJson IS NOT NULL)))
 THROW 53704,'A reviewed next-epoch cutover audit and transaction grant are required.',1; END;`);
   const schema=await readSchema(tx);
   for(const sqlText of plans(schema).values())await q(sqlText);
   await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,plans,readSchema,guardName,LEGACY_TASK_TABLES,LEGACY_CONFIG,LEGACY_CHILDREN,PEMS_CHILDREN,OOS_CHILDREN};
