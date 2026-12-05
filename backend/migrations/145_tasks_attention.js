'use strict';
// Metadata-only canonical events. Never restart the retired legacy producers.
const MIGRATION='145_tasks_attention.js';
const GUARDS=Object.freeze([['PemsTaskInstances','TR_TaskAttentionCapture'],['PemsTaskAttentionCycles','TR_TaskAttentionCycle_Integrity'],['PemsTaskAttentionEvents','TR_TaskAttentionEvent_Immutable'],['PemsTaskAttentionReads','TR_TaskAttentionRead_Immutable']].map(Object.freeze));
const INDEXES=Object.freeze([['PemsTaskAttentionCycles','IX_TaskAttentionDue'],['PemsTaskAttentionEvents','IX_TaskAttentionRecipient']].map(Object.freeze));
const phase=a=>"CASE WHEN "+a+".Status IN('ASSIGNED','ACCEPTED','IN_PROGRESS','REWORK','REJECTED') THEN 'WORK' WHEN "+a+".Status IN('SUBMITTED','UNDER_REVIEW') THEN 'REVIEW' ELSE 'CLOSED' END";
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
  const q=s=>tx.request().query(s);
  await q(`
   IF OBJECT_ID('dbo.PemsTaskInternalScopes','U') IS NULL THROW 53901,'R26 requires R25 task scope.',1;
   IF OBJECT_ID('dbo.PemsTaskAttentionCycles','U') IS NULL CREATE TABLE dbo.PemsTaskAttentionCycles(
    TaskId varchar(50) NOT NULL PRIMARY KEY REFERENCES dbo.PemsTaskInstances(Id),
    AssignmentRevision int NOT NULL CHECK(AssignmentRevision>=0),CycleRevision int NOT NULL,
    Phase varchar(8) NOT NULL CHECK(Phase IN('WORK','REVIEW','CLOSED')),
    AssigneeId varchar(50) NOT NULL,ReviewerId varchar(50) NOT NULL,DueAtUtc datetime2(3) NULL,OpenedAtUtc datetime2(3) NOT NULL,
    CONSTRAINT CK_TaskAttentionCycle_RevisionOrder CHECK(CycleRevision>=AssignmentRevision),
    CHECK(AssigneeId<>ReviewerId));
   IF OBJECT_ID('dbo.PemsTaskAttentionEvents','U') IS NULL CREATE TABLE dbo.PemsTaskAttentionEvents(
    Id bigint IDENTITY(1,1) NOT NULL PRIMARY KEY,TaskId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),
    AssignmentRevision int NOT NULL,CycleRevision int NOT NULL,AssigneeId varchar(50) NOT NULL,ReviewerId varchar(50) NOT NULL,
    RecipientId varchar(50) NOT NULL,Audience varchar(12) NOT NULL CHECK(Audience IN('EMPLOYEE','SUPERVISOR','MANAGER')),
    Kind varchar(24) NOT NULL CHECK(Kind IN('ASSIGNED','REASSIGNED','SUBMITTED','REWORK','REJECTED','APPROVED','CANCELLED','DUE_SOON','OVERDUE','SLA_ESCALATED')),
    CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UX_TaskAttentionEpisode UNIQUE(TaskId,CycleRevision,Kind,RecipientId),
    CONSTRAINT UX_TaskAttentionRecipientIdentity UNIQUE(Id,RecipientId));
   IF OBJECT_ID('dbo.PemsTaskAttentionReads','U') IS NULL CREATE TABLE dbo.PemsTaskAttentionReads(
    EventId bigint NOT NULL,RecipientId varchar(50) NOT NULL,ReadAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_TaskAttentionRead PRIMARY KEY(EventId,RecipientId),
    CONSTRAINT FK_TaskAttentionRead FOREIGN KEY(EventId,RecipientId) REFERENCES dbo.PemsTaskAttentionEvents(Id,RecipientId));
   IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskAttentionCycles') AND name='IX_TaskAttentionDue')
    CREATE INDEX IX_TaskAttentionDue ON dbo.PemsTaskAttentionCycles(Phase,DueAtUtc,TaskId) INCLUDE(CycleRevision,AssignmentRevision,OpenedAtUtc,AssigneeId,ReviewerId);
   IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskAttentionEvents') AND name='IX_TaskAttentionRecipient')
    CREATE INDEX IX_TaskAttentionRecipient ON dbo.PemsTaskAttentionEvents(RecipientId,Id DESC) INCLUDE(TaskId,AssignmentRevision,CycleRevision,Audience,Kind,AssigneeId,ReviewerId,CreatedAtUtc);
  `);
  // SQL Server requires a table-level CHECK when two columns are involved.
  // The failed original 145 transaction is rolled back and has no receipt.
  // Correct the pending migration itself; a later migration cannot repair a
  // startup that never gets past 145. Validate an existing table too.
  await q("IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID('dbo.PemsTaskAttentionCycles','U') AND name='CK_TaskAttentionCycle_RevisionOrder') ALTER TABLE dbo.PemsTaskAttentionCycles WITH CHECK ADD CONSTRAINT CK_TaskAttentionCycle_RevisionOrder CHECK(CycleRevision>=AssignmentRevision); ALTER TABLE dbo.PemsTaskAttentionCycles WITH CHECK CHECK CONSTRAINT CK_TaskAttentionCycle_RevisionOrder;");
  // Existing open work enters monitoring without fictitious historical alerts.
  await q("INSERT dbo.PemsTaskAttentionCycles(TaskId,AssignmentRevision,CycleRevision,Phase,AssigneeId,ReviewerId,DueAtUtc,OpenedAtUtc) "+
   "SELECT t.Id,t.ReplacementRevision,t.ReplacementRevision,"+phase('t')+",t.AssignedTo,t.ReviewerId,t.DueDate,SYSUTCDATETIME() "+
   "FROM dbo.PemsTaskInstances t JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId AND v.TemplateId=t.TemplateId AND v.ContractSchemaVersion=1 AND v.Status='PUBLISHED' "+
   "WHERE t.Status IN('ASSIGNED','ACCEPTED','IN_PROGRESS','REWORK','REJECTED','SUBMITTED','UNDER_REVIEW') AND t.AssignedTo IS NOT NULL AND t.ReviewerId IS NOT NULL AND t.AssignedTo<>t.ReviewerId "+
   "AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskAttentionCycles c WHERE c.TaskId=t.Id);");
  await q("CREATE OR ALTER TRIGGER dbo.TR_TaskAttentionCycle_Integrity ON dbo.PemsTaskAttentionCycles AFTER INSERT,UPDATE,DELETE AS "+
   "BEGIN SET NOCOUNT ON; "+
   "IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.TaskId=d.TaskId WHERE i.TaskId IS NULL OR i.CycleRevision<=d.CycleRevision OR i.AssignmentRevision<d.AssignmentRevision OR (i.AssignmentRevision=d.AssignmentRevision AND (i.AssigneeId<>d.AssigneeId OR i.ReviewerId<>d.ReviewerId))) THROW 53901,'Task attention cycles cannot be erased or rewound.',1; "+
   "IF EXISTS(SELECT 1 FROM deleted d JOIN inserted i ON i.TaskId=d.TaskId WHERE NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=i.TaskId AND g.TransactionId=CURRENT_TRANSACTION_ID())) THROW 53901,'Attention cycle updates require the authorized task transaction.',1; "+
   "IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsTaskInstances t ON t.Id=i.TaskId WHERE i.CycleRevision<>t.ReplacementRevision OR i.Phase<>"+phase('t')+" OR ISNULL(t.AssignedTo,'')<>i.AssigneeId OR ISNULL(t.ReviewerId,'')<>i.ReviewerId OR ISNULL(i.DueAtUtc,CONVERT(datetime2(3),'19000101'))<>ISNULL(CONVERT(datetime2(3),t.DueDate),CONVERT(datetime2(3),'19000101'))) THROW 53901,'Task attention must match current task identity.',1; END;");
  await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskAttentionEvent_Immutable ON dbo.PemsTaskAttentionEvents AFTER INSERT,UPDATE,DELETE AS
   BEGIN SET NOCOUNT ON;
    IF EXISTS(SELECT 1 FROM deleted) THROW 53901,'Task attention events are immutable.',1;
    IF EXISTS(SELECT 1 FROM inserted i
      JOIN dbo.PemsTaskInstances t ON t.Id=i.TaskId
      LEFT JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId
      LEFT JOIN dbo.PemsTaskAttentionCycles c ON c.TaskId=i.TaskId
      WHERE v.Id IS NULL OR c.TaskId IS NULL OR i.AssignmentRevision<>c.AssignmentRevision OR i.CycleRevision<>c.CycleRevision
       OR i.AssigneeId<>c.AssigneeId OR i.ReviewerId<>c.ReviewerId
       OR (i.Audience='EMPLOYEE' AND i.RecipientId<>c.AssigneeId)
       OR (i.Audience='SUPERVISOR' AND i.RecipientId<>c.ReviewerId)
       OR (i.Audience='MANAGER' AND (i.Kind<>'SLA_ESCALATED' OR ISNULL(JSON_VALUE(v.PolicyJson,'$.escalation.ownerId'),'')<>i.RecipientId)))
      THROW 53901,'Task attention recipient must match the current pinned task route.',1;
   END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskAttentionRead_Immutable ON dbo.PemsTaskAttentionReads AFTER UPDATE,DELETE AS
   BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM deleted) THROW 53901,'Task alert acknowledgements are immutable.',1; END;`);
  // Only a new responsibility/deadline episode resets SLA reminders.
  await q("CREATE OR ALTER TRIGGER dbo.TR_TaskAttentionCapture ON dbo.PemsTaskInstances AFTER UPDATE AS "+
   "BEGIN SET NOCOUNT ON; IF NOT UPDATE(Status) AND NOT UPDATE(AssignedTo) AND NOT UPDATE(ReviewerId) AND NOT UPDATE(DueDate) RETURN; "+
   "DECLARE @changes TABLE(TaskId varchar(50) COLLATE DATABASE_DEFAULT PRIMARY KEY,AssignmentRevision int,CycleRevision int,Phase varchar(8),AssigneeId varchar(50) COLLATE DATABASE_DEFAULT,ReviewerId varchar(50) COLLATE DATABASE_DEFAULT,DueAtUtc datetime2(3),OpenedAtUtc datetime2(3),Kind varchar(24)); "+
   "INSERT @changes SELECT i.Id,CASE WHEN c.TaskId IS NULL OR ISNULL(d.AssignedTo,'')<>i.AssignedTo OR ISNULL(d.ReviewerId,'')<>i.ReviewerId THEN i.ReplacementRevision ELSE c.AssignmentRevision END,i.ReplacementRevision,"+phase('i')+",i.AssignedTo,i.ReviewerId,i.DueDate,SYSUTCDATETIME(),"+
   "CASE WHEN i.Status='ASSIGNED' AND d.Status='DRAFT' THEN 'ASSIGNED' WHEN i.Status='ASSIGNED' AND (ISNULL(d.AssignedTo,'')<>i.AssignedTo OR ISNULL(d.ReviewerId,'')<>i.ReviewerId) THEN 'REASSIGNED' "+
   "WHEN i.Status='SUBMITTED' AND d.Status<>i.Status THEN 'SUBMITTED' WHEN i.Status IN('REWORK','REJECTED','APPROVED','CANCELLED') AND d.Status<>i.Status THEN i.Status ELSE NULL END "+
   "FROM inserted i JOIN deleted d ON d.Id=i.Id JOIN dbo.PemsTaskTemplateVersions v ON v.Id=i.ReplacementVersionId AND v.TemplateId=i.TemplateId AND v.ContractSchemaVersion=1 AND v.Status='PUBLISHED' "+
   "LEFT JOIN dbo.PemsTaskAttentionCycles c ON c.TaskId=i.Id WHERE i.Status<>'DRAFT' AND i.AssignedTo IS NOT NULL AND i.ReviewerId IS NOT NULL AND i.AssignedTo<>i.ReviewerId "+
   "AND (c.TaskId IS NULL OR c.Phase<>"+phase('i')+" OR c.AssigneeId<>i.AssignedTo OR c.ReviewerId<>i.ReviewerId OR ISNULL(c.DueAtUtc,CONVERT(datetime2(3),'19000101'))<>ISNULL(CONVERT(datetime2(3),i.DueDate),CONVERT(datetime2(3),'19000101')) OR (i.Status IN('REWORK','REJECTED') AND d.Status<>i.Status)); "+
   "UPDATE c SET AssignmentRevision=x.AssignmentRevision,CycleRevision=x.CycleRevision,Phase=x.Phase,AssigneeId=x.AssigneeId,ReviewerId=x.ReviewerId,DueAtUtc=x.DueAtUtc,OpenedAtUtc=x.OpenedAtUtc FROM dbo.PemsTaskAttentionCycles c JOIN @changes x ON x.TaskId=c.TaskId; "+
   "INSERT dbo.PemsTaskAttentionCycles(TaskId,AssignmentRevision,CycleRevision,Phase,AssigneeId,ReviewerId,DueAtUtc,OpenedAtUtc) SELECT x.TaskId,x.AssignmentRevision,x.CycleRevision,x.Phase,x.AssigneeId,x.ReviewerId,x.DueAtUtc,x.OpenedAtUtc FROM @changes x WHERE NOT EXISTS(SELECT 1 FROM dbo.PemsTaskAttentionCycles c WHERE c.TaskId=x.TaskId); "+
   "INSERT dbo.PemsTaskAttentionEvents(TaskId,AssignmentRevision,CycleRevision,AssigneeId,ReviewerId,RecipientId,Audience,Kind) SELECT TaskId,AssignmentRevision,CycleRevision,AssigneeId,ReviewerId,CASE WHEN Kind='SUBMITTED' THEN ReviewerId ELSE AssigneeId END,CASE WHEN Kind='SUBMITTED' THEN 'SUPERVISOR' ELSE 'EMPLOYEE' END,Kind FROM @changes WHERE Kind IS NOT NULL; END;");
  await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,MIGRATION,GUARDS,INDEXES,phase};
