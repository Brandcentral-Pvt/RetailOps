'use strict';
// Draft identities must not be reachable by the legacy scheduler or run API.
async function up(pool,sql){
  const tx=new sql.Transaction(pool);await tx.begin();
  try{
    await tx.request().query("IF OBJECT_ID('dbo.PemsTaskTemplateVersions','U') IS NULL THROW 51600,'Tasks replacement migration 115 is required.',1;");
    await tx.request().query(`CREATE OR ALTER TRIGGER dbo.TR_PemsTemplate_Retention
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
          ON v.TemplateId=i.Id
          WHERE i.IsActive=1 OR ISNULL(i.AutoAssign,0)=1)
          THROW 51505, 'Legacy scheduling cannot activate a replacement template.', 1;
      END;`);
    await tx.request().query(`CREATE OR ALTER TRIGGER dbo.TR_PemsInstance_ReplacementGuard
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
  }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up};
