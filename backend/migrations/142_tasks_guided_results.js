'use strict';
const MIGRATION='142_tasks_guided_results.js',GUARD='TR_TaskActivityUpdate_GuidedResult';
async function up(pool,sql){
 const tx=new sql.Transaction(pool);await tx.begin();
 try{
  await tx.request().query(`IF OBJECT_ID('dbo.PemsTaskActivityUpdates','U') IS NULL THROW 53901,'Task activity storage required.',1;
   IF COL_LENGTH('dbo.PemsTaskActivityUpdates','ResultJson') IS NULL ALTER TABLE dbo.PemsTaskActivityUpdates ADD ResultJson nvarchar(3000) NULL;`);
  await tx.request().query(`IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID('dbo.PemsTaskActivityUpdates') AND name='CK_TaskActivityResultJson')
   ALTER TABLE dbo.PemsTaskActivityUpdates WITH CHECK ADD CONSTRAINT CK_TaskActivityResultJson CHECK(ResultJson IS NULL OR ISJSON(ResultJson)=1);`);
  await tx.request().query(`CREATE OR ALTER TRIGGER dbo.TR_TaskActivityUpdate_GuidedResult ON dbo.PemsTaskActivityUpdates AFTER INSERT AS
   BEGIN SET NOCOUNT ON;
    IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.PemsTaskTemplateVersions v ON v.Id=i.VersionId
     WHERE (ISNULL(JSON_VALUE(v.DefinitionJson,'$.activityExecution'),'')='GUIDED_V1' AND i.WorkStatus='DONE' AND (i.ResultJson IS NULL OR JSON_VALUE(i.ResultJson,'$.value') IS NULL))
       OR (ISNULL(JSON_VALUE(v.DefinitionJson,'$.activityExecution'),'')<>'GUIDED_V1' AND i.ResultJson IS NOT NULL))
    THROW 53901,'Guided activity result must match the saved execution mode.',1;
   END;`);
  await tx.commit();
 }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
module.exports={up,MIGRATION,GUARD};
