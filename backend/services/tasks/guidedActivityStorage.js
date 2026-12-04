'use strict';
const contracts=require('./canonicalContracts');
const policy=require('./guidedActivityPolicy');
const {error,conflict}=require('./corePersistence');
const {MIGRATION,GUARD}=require('../../migrations/142_tasks_guided_results');
async function schema(tx,sql){
 const q=await tx.request().input('migration',sql.NVarChar(200),MIGRATION).input('guard',sql.NVarChar(128),GUARD).query(
  "SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration) "+
  "AND EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name='141_tasks_activity_updates.js') "+
  "AND COL_LENGTH('dbo.PemsTaskActivityUpdates','ResultJson') IS NOT NULL "+
  "AND EXISTS(SELECT 1 FROM sys.triggers WHERE name=@guard AND parent_id=OBJECT_ID('dbo.PemsTaskActivityUpdates') AND is_disabled=0) "+
  "AND EXISTS(SELECT 1 FROM sys.triggers WHERE name='TR_TaskActivityUpdate_Integrity' AND parent_id=OBJECT_ID('dbo.PemsTaskActivityUpdates') AND is_disabled=0) THEN 1 ELSE 0 END ready");
 if(q.recordset[0]?.ready!==1)throw error('TASKS_GUIDED_SCHEMA_UNAVAILABLE','Guided task storage is unavailable.',503);
}
async function read(tx,sql,task,definition){
 await schema(tx,sql);
 const r=await tx.request().input('task',sql.VarChar(50),task.Id).query(
  "WITH u AS(SELECT *,ROW_NUMBER() OVER(PARTITION BY ActivityKey ORDER BY ActivityRevision DESC) rn FROM dbo.PemsTaskActivityUpdates WITH(HOLDLOCK) WHERE TaskInstanceId=@task) "+
  "SELECT Id id,VersionId versionId,ActivityKey activityKey,ActivityRevision revision,TaskRevision taskRevision,WorkStatus status,Note note,ActorId actorId,CreatedAtUtc createdAtUtc,ResultJson resultJson FROM u WHERE rn=1;"+
  "SELECT ISNULL(MAX(s.TaskRevision),-1) floor FROM dbo.PemsR4ManagementReviews r JOIN dbo.PemsR4ManagementSubmissions s ON s.Id=r.SubmissionId AND s.TaskInstanceId=r.TaskInstanceId WHERE r.TaskInstanceId=@task AND r.Decision='REWORK';");
 const [rows,floor]=r.recordsets;
 const keys=new Set(definition.activities.map(a=>a.key));
 if(rows.some(u=>u.versionId!==task.ReplacementVersionId||!keys.has(u.activityKey)))throw conflict('Saved activity history does not match the task template.');
 const updates=rows.map(({resultJson,...u})=>{
  let result=null;try{if(resultJson!==null&&resultJson!==undefined)result=JSON.parse(resultJson).value;}catch{throw conflict('Saved activity result could not be read.');}
  return {...u,result};
 });
 const options={assigneeId:task.AssignedTo,afterRevision:floor[0].floor};
 return {updates,options,progress:policy.assess(definition,updates,options)};
}
async function pinned(tx,sql,task){
 const row=(await tx.request().input('id',sql.VarChar(50),task.ReplacementVersionId).input('template',sql.VarChar(50),task.TemplateId).query(
  "SELECT DefinitionJson,DefinitionHash FROM dbo.PemsTaskTemplateVersions WHERE Id=@id AND TemplateId=@template AND Status='PUBLISHED' AND ContractSchemaVersion=1;")).recordset[0];
 let d;try{d=contracts.definition(JSON.parse(row.DefinitionJson));}catch{throw conflict('Pinned task definition is unavailable.');}
 if(d.hash!==row.DefinitionHash||d.value.profileKey!=='MANAGEMENT_REQUEST')throw conflict('Pinned task definition does not match.');
 return d.value;
}
module.exports={schema,read,pinned};
