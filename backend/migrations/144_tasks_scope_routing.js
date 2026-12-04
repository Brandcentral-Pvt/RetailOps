'use strict';
const MIGRATION='144_tasks_scope_routing.js';
const GUARDS=Object.freeze([['PemsTaskInternalScopes','TR_TaskInternalScope_Identity'],['PemsTaskInstances','TR_TaskR25ScopeRelease'],['PemsTaskRoutingEvents','TR_TaskRoutingEvent_Immutable'],['PemsTaskAssignmentPauses','TR_TaskAssignmentPause_Integrity'],['PemsTaskInstances','TR_PemsInstance_ReplacementGuard'],['PemsTaskTemplateVersions','TR_TaskCanonicalVersion'],['PemsTaskInstances','TR_TaskEvidenceSealOnSubmit']]);
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
  const q=s=>tx.request().query(s);
  await q(`
   IF OBJECT_ID('dbo.Teams','U') IS NULL OR OBJECT_ID('dbo.TeamMembers','U') IS NULL OR OBJECT_ID('dbo.UserSupervisors','U') IS NULL THROW 53901,'Organization mapping tables are required.',1;
   IF OBJECT_ID('dbo.PemsTaskInternalScopes','U') IS NULL CREATE TABLE dbo.PemsTaskInternalScopes(
    TaskId varchar(50) NOT NULL PRIMARY KEY REFERENCES dbo.PemsTaskInstances(Id),TeamId varchar(50) NOT NULL,TeamName nvarchar(200) NOT NULL,
    CreatedBy varchar(50) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
   IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskInternalScopes') AND name='IX_TaskInternalScope_Team')
    CREATE INDEX IX_TaskInternalScope_Team ON dbo.PemsTaskInternalScopes(TeamId,TaskId);
   IF OBJECT_ID('dbo.PemsTaskRoutingGrants','U') IS NULL CREATE TABLE dbo.PemsTaskRoutingGrants(
    TransactionId bigint NOT NULL,TaskId varchar(50) NOT NULL,OldRevision int NOT NULL,Action varchar(10) NOT NULL CHECK(Action IN('TRANSFER','CANCEL')),
    NewAssigneeId varchar(50) NULL,NewReviewerId varchar(50) NULL,PRIMARY KEY(TransactionId,TaskId));
   IF OBJECT_ID('dbo.PemsTaskRoutingEvents','U') IS NULL CREATE TABLE dbo.PemsTaskRoutingEvents(
    TaskId varchar(50) NOT NULL REFERENCES dbo.PemsTaskInstances(Id),TaskRevision int NOT NULL,Action varchar(10) NOT NULL CHECK(Action IN('TRANSFER','CANCEL')),
    PreviousAssigneeId varchar(50) NOT NULL,PreviousReviewerId varchar(50) NOT NULL,NewAssigneeId varchar(50) NULL,NewReviewerId varchar(50) NULL,
    ActorId varchar(50) NOT NULL,Reason nvarchar(1000) NOT NULL,CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),PRIMARY KEY(TaskId,TaskRevision));
   IF OBJECT_ID('dbo.PemsTaskAssignmentPauses','U') IS NULL CREATE TABLE dbo.PemsTaskAssignmentPauses(
    UserId varchar(50) NOT NULL PRIMARY KEY,UntilUtc datetime2(3) NOT NULL,Revision int NOT NULL CHECK(Revision>=1),UpdatedBy varchar(50) NOT NULL,UpdatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
  `);
  // Upgrade only the narrow existing publication envelope, preserving every
  // profile-specific condition and supporting installations at the R4 fixture
  // stage. Refuse unknown trigger definitions rather than silently weakening it.
  const row=(await q("SELECT OBJECT_DEFINITION(OBJECT_ID('dbo.TR_TaskCanonicalVersion')) definition;")).recordset[0];
  let publication=row?.definition;
  if(typeof publication!=='string')throw Error('Canonical publication trigger missing.');
  if(!publication.includes('R25_SUPERVISOR_POLICY')){
   const reviewer="JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NOT NULL";
   const strategy="JSON_VALUE(i.PolicyJson,'$.assignment.strategy')='EXPLICIT'";
   if(!publication.includes(reviewer)||!publication.includes(strategy))throw Error('Unexpected canonical publication guard.');
   const dynamic="(JSON_VALUE(i.PolicyJson,'$.review.routing')='SUPERVISOR' AND (JSON_VALUE(i.PolicyJson,'$.assignment.strategy')='SELLER_OWNER' OR (i.ProfileKey='MANAGEMENT_REQUEST' AND JSON_VALUE(i.PolicyJson,'$.assignment.strategy')='MANAGER_ASSIGNMENT')) AND JSON_VALUE(i.PolicyJson,'$.review.reviewerId') IS NULL AND NOT EXISTS(SELECT 1 FROM OPENJSON(i.PolicyJson,'$.assignment.assigneeIds')))";
   publication=publication.split(reviewer).join('('+reviewer+' OR '+dynamic+')').split(strategy).join('('+strategy+' OR '+dynamic+')');
   publication=publication.replace(/^\s*CREATE(?:\s+OR\s+ALTER)?\s+TRIGGER/i,'CREATE OR ALTER TRIGGER');
   if(!/^CREATE OR ALTER TRIGGER/i.test(publication))throw Error('Unexpected trigger declaration.');
   publication=publication.replace('SET NOCOUNT ON;','SET NOCOUNT ON; /* R25_SUPERVISOR_POLICY */');
   await q(publication);
  }
  await q(`CREATE OR ALTER TRIGGER dbo.TR_PemsInstance_ReplacementGuard
      ON dbo.PemsTaskInstances AFTER INSERT, UPDATE, DELETE AS
      BEGIN
        SET NOCOUNT ON;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          JOIN dbo.PemsTaskTemplates t WITH(UPDLOCK,HOLDLOCK) ON t.Id=i.TemplateId
          WHERE d.Id IS NULL AND t.RetiredAt IS NOT NULL)
          THROW 51507, 'Retired templates cannot create new instances.', 1;
        IF EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.Id=i.Id
          JOIN dbo.PemsTaskTemplateVersions v ON v.TemplateId=i.TemplateId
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
             OR ((ISNULL(i.AssignedTo,'')<>ISNULL(d.AssignedTo,'') OR ISNULL(i.ReviewerId,'')<>ISNULL(d.ReviewerId,'')) AND NOT EXISTS(
               SELECT 1 FROM dbo.PemsTaskRoutingGrants g WHERE g.TransactionId=CURRENT_TRANSACTION_ID() AND g.TaskId=d.Id
                 AND g.OldRevision=d.ReplacementRevision AND g.Action='TRANSFER' AND g.NewAssigneeId=i.AssignedTo AND g.NewReviewerId=i.ReviewerId
                 AND d.Status IN('ASSIGNED','ACCEPTED') AND i.Status='ASSIGNED' AND i.ReplacementRevision=d.ReplacementRevision+1))
             OR ISNULL(i.ViewDefinitionSnapshot,'')<>ISNULL(d.ViewDefinitionSnapshot,'')))
          THROW 51510, 'Replacement task identity and snapshot are immutable.', 1;
        IF EXISTS(SELECT 1 FROM deleted d JOIN inserted i ON i.Id=d.Id WHERE d.ReplacementVersionId IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=d.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
          THROW 51701, 'Replacement task writes require the authorized execution transaction.', 1;
        IF EXISTS(SELECT 1 FROM deleted d JOIN inserted i ON i.Id=d.Id WHERE d.ReplacementVersionId IS NOT NULL AND i.Status<>d.Status AND (i.ReplacementRevision<>d.ReplacementRevision+1 OR NOT ((d.Status='DRAFT' AND i.Status='ASSIGNED') OR (d.Status='ASSIGNED' AND i.Status='ACCEPTED') OR (d.Status='ACCEPTED' AND i.Status='IN_PROGRESS') OR (d.Status='IN_PROGRESS' AND i.Status='SUBMITTED') OR (d.Status IN ('SUBMITTED','UNDER_REVIEW') AND i.Status IN ('UNDER_REVIEW','APPROVED','REWORK','REJECTED')) OR (d.Status IN ('REWORK','REJECTED') AND i.Status='IN_PROGRESS') OR (d.Status IN('ASSIGNED','ACCEPTED') AND i.Status IN('ASSIGNED','CANCELLED') AND EXISTS(SELECT 1 FROM dbo.PemsTaskRoutingGrants g WHERE g.TaskId=d.Id AND g.TransactionId=CURRENT_TRANSACTION_ID() AND g.OldRevision=d.ReplacementRevision AND ((g.Action='TRANSFER' AND i.Status='ASSIGNED') OR (g.Action='CANCEL' AND i.Status='CANCELLED')))))))
          THROW 51702, 'Invalid replacement execution transition.', 1;
        IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id
          WHERE d.ReplacementVersionId IS NULL AND i.ReplacementVersionId IS NOT NULL)
          THROW 51511, 'Existing tasks cannot be converted to replacement occurrences.', 1;
      END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskInternalScope_Identity ON dbo.PemsTaskInternalScopes AFTER INSERT,UPDATE,DELETE AS
   BEGIN SET NOCOUNT ON;
    IF EXISTS(SELECT 1 FROM deleted) THROW 53901,'Internal task scope is immutable.',1;
    IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsTaskInstances t ON t.Id=i.TaskId
     JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId
     WHERE t.Status<>'DRAFT' OR v.ProfileKey<>'MANAGEMENT_REQUEST' OR t.SellerId IS NOT NULL
      OR ISNULL(JSON_VALUE(t.ViewDefinitionSnapshot,'$.teamId'),'')<>i.TeamId
      OR JSON_VALUE(v.PolicyJson,'$.assignment.strategy')<>'MANAGER_ASSIGNMENT' OR JSON_VALUE(v.PolicyJson,'$.review.routing')<>'SUPERVISOR'
      OR NOT EXISTS(SELECT 1 FROM dbo.Teams x WHERE x.Id=i.TeamId)
      OR NOT EXISTS(SELECT 1 FROM dbo.TeamMembers m WHERE m.TeamId=i.TeamId AND m.UserId=t.AssignedTo)
      OR NOT EXISTS(SELECT 1 FROM dbo.TeamMembers m WHERE m.TeamId=i.TeamId AND m.UserId=t.ReviewerId)
      OR NOT EXISTS(SELECT 1 FROM dbo.UserSupervisors s WHERE s.UserId=t.AssignedTo AND s.SupervisorId=t.ReviewerId)
      OR NOT EXISTS(SELECT 1 FROM dbo.PemsReplacementWriteGrants g WHERE g.TaskInstanceId=t.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()))
      THROW 53901,'Internal task requires an authorized team and supervisor binding.',1;
   END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskR25ScopeRelease ON dbo.PemsTaskInstances AFTER UPDATE AS
   BEGIN SET NOCOUNT ON;
    IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id JOIN dbo.PemsTaskTemplateVersions v ON v.Id=i.ReplacementVersionId AND v.ContractSchemaVersion=1
     WHERE d.Status='DRAFT' AND i.Status='ASSIGNED' AND (
      (JSON_VALUE(v.PolicyJson,'$.assignment.strategy')='MANAGER_ASSIGNMENT' AND
       (NOT EXISTS(SELECT 1 FROM dbo.PemsTaskInternalScopes s WHERE s.TaskId=i.Id) OR EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=i.Id)))
      OR (ISNULL(JSON_VALUE(v.PolicyJson,'$.assignment.strategy'),'')<>'MANAGER_ASSIGNMENT' AND
       (EXISTS(SELECT 1 FROM dbo.PemsTaskInternalScopes s WHERE s.TaskId=i.Id) OR NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=i.Id)))))
     THROW 53901,'Canonical assignment requires exactly one authorized task scope.',1;
    IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id JOIN dbo.PemsTaskRoutingGrants g ON g.TaskId=i.Id AND g.TransactionId=CURRENT_TRANSACTION_ID()
     WHERE g.Action='TRANSFER' AND (i.Status<>'ASSIGNED' OR i.ReplacementRevision<>d.ReplacementRevision+1 OR d.Status NOT IN('ASSIGNED','ACCEPTED')
      OR i.AssignedTo<>g.NewAssigneeId OR i.ReviewerId<>g.NewReviewerId OR i.AssignedTo=i.ReviewerId
      OR NOT EXISTS(SELECT 1 FROM dbo.UserSupervisors s WHERE s.UserId=i.AssignedTo AND s.SupervisorId=i.ReviewerId)
      OR EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=i.Id AND NOT EXISTS(SELECT 1 FROM dbo.UserSellers us WHERE us.UserId=i.AssignedTo AND us.SellerId=b.SellerId))
      OR EXISTS(SELECT 1 FROM dbo.PemsTaskInternalScopes s WHERE s.TaskId=i.Id AND (NOT EXISTS(SELECT 1 FROM dbo.TeamMembers m WHERE m.TeamId=s.TeamId AND m.UserId=i.AssignedTo) OR NOT EXISTS(SELECT 1 FROM dbo.TeamMembers m WHERE m.TeamId=s.TeamId AND m.UserId=i.ReviewerId)))))
     THROW 53901,'Task transfer must preserve scope and current supervisor routing.',1;
   END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskRoutingEvent_Immutable ON dbo.PemsTaskRoutingEvents AFTER INSERT,UPDATE,DELETE AS
   BEGIN SET NOCOUNT ON;
    IF EXISTS(SELECT 1 FROM deleted) THROW 53901,'Task routing history is immutable.',1;
    IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsTaskInstances t ON t.Id=i.TaskId
     WHERE i.TaskRevision<>t.ReplacementRevision OR NOT EXISTS(SELECT 1 FROM dbo.PemsTaskRoutingGrants g WHERE g.TaskId=i.TaskId AND g.TransactionId=CURRENT_TRANSACTION_ID() AND g.OldRevision+1=i.TaskRevision AND g.Action=i.Action))
     THROW 53901,'Task routing event must match authorized transition.',1;
   END;`);
  await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskAssignmentPause_Integrity ON dbo.PemsTaskAssignmentPauses AFTER INSERT,UPDATE,DELETE AS
   BEGIN SET NOCOUNT ON;
    IF NOT EXISTS(SELECT 1 FROM dbo.TasksRuntimeControl WITH(HOLDLOCK) WHERE ControlId=1 AND Mode<>'RETIRED') THROW 53901,'Assignment availability writes unavailable.',1;
    IF EXISTS(SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.UserId=d.UserId WHERE i.UserId IS NULL OR i.Revision<>d.Revision+1)
     OR EXISTS(SELECT 1 FROM inserted i LEFT JOIN deleted d ON d.UserId=i.UserId WHERE d.UserId IS NULL AND i.Revision<>1)
     THROW 53901,'Assignment availability requires a monotonic revision.',1;
   END;`);
  // R24 may already be installed in production. Repair its submission trigger
  // in this forward migration instead of rewriting historical migration 143.
  // SQL Server returns NULL for an empty nested FOR JSON PATH result.
  await q(`CREATE OR ALTER TRIGGER dbo.TR_TaskEvidenceSealOnSubmit ON dbo.PemsTaskInstances AFTER UPDATE AS
   BEGIN SET NOCOUNT ON;
    IF NOT UPDATE(Status) RETURN;
    IF EXISTS(SELECT 1 FROM inserted i JOIN deleted d ON d.Id=i.Id
     JOIN dbo.PemsTaskTemplateVersions v ON v.Id=i.ReplacementVersionId AND v.ContractSchemaVersion=1
     WHERE i.Status='SUBMITTED' AND d.Status='IN_PROGRESS'
     AND COALESCE(TRY_CONVERT(int,JSON_VALUE(v.PolicyJson,'$.evidence.sharedFileMinimum')),0)>
      (SELECT COUNT(DISTINCT f.ContentHash) FROM dbo.PemsTaskEvidenceFiles f
       WHERE f.TaskInstanceId=i.Id AND f.VersionId=i.ReplacementVersionId AND f.UploadedBy=i.AssignedTo
       AND f.TaskRevision>=ISNULL((SELECT MAX(s.TaskRevision) FROM dbo.PemsTaskEvidenceSeals s WHERE s.TaskInstanceId=i.Id),0)
       AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskEvidenceWithdrawals w WHERE w.EvidenceId=f.Id)))
     THROW 53901,'Required shared evidence files are missing.',1;
    INSERT dbo.PemsTaskEvidenceSeals(TaskInstanceId,TaskRevision,VersionId,FileIdsJson)
    SELECT i.Id,i.ReplacementRevision,i.ReplacementVersionId,
      COALESCE((SELECT f.Id id FROM dbo.PemsTaskEvidenceFiles f
       WHERE f.TaskInstanceId=i.Id AND f.VersionId=i.ReplacementVersionId AND f.UploadedBy=i.AssignedTo
       AND f.TaskRevision>=ISNULL((SELECT MAX(s.TaskRevision) FROM dbo.PemsTaskEvidenceSeals s WHERE s.TaskInstanceId=i.Id),0)
       AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskEvidenceWithdrawals w WHERE w.EvidenceId=f.Id)
       ORDER BY f.Id FOR JSON PATH),N'[]')
    FROM inserted i JOIN deleted d ON d.Id=i.Id JOIN dbo.PemsTaskTemplateVersions v ON v.Id=i.ReplacementVersionId AND v.ContractSchemaVersion=1
    WHERE i.Status='SUBMITTED' AND d.Status='IN_PROGRESS';
   END;`);
  await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,MIGRATION,GUARDS};
