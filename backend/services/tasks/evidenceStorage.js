'use strict';
const contracts=require('./canonicalContracts');
const {error,invalid,conflict}=require('./corePersistence');
const {MIGRATION,GUARDS}=require('../../migrations/143_tasks_private_evidence');
const currentPredicate="f.TaskInstanceId=@task AND f.VersionId=@version AND f.UploadedBy=@worker AND f.TaskRevision>=ISNULL((SELECT MAX(s.TaskRevision) FROM dbo.PemsTaskEvidenceSeals s WHERE s.TaskInstanceId=@task),0) AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskEvidenceWithdrawals w WHERE w.EvidenceId=f.Id)";
async function schema(tx,sql,{legacyAllowed=false}={}){
 const r=(await tx.request().input('migration',sql.NVarChar(200),MIGRATION).input('guards',sql.NVarChar(sql.MAX),JSON.stringify(GUARDS.map(([table,name])=>({table,name})))).query(
  "SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration) THEN 1 ELSE 0 END installed,"+
  "CASE WHEN OBJECT_ID('dbo.PemsTaskEvidenceFiles','U') IS NOT NULL OR OBJECT_ID('dbo.PemsTaskEvidenceSeals','U') IS NOT NULL OR OBJECT_ID('dbo.PemsTaskEvidenceWithdrawals','U') IS NOT NULL THEN 1 ELSE 0 END present,"+
  "CASE WHEN NOT EXISTS(SELECT 1 FROM OPENJSON(@guards) WITH([table] sysname,name sysname) j LEFT JOIN sys.triggers tr ON tr.name=j.name AND tr.parent_id=OBJECT_ID('dbo.'+j.[table],'U') WHERE tr.object_id IS NULL OR tr.is_disabled=1) THEN 1 ELSE 0 END guarded;")).recordset[0];
 if(r?.installed===1&&r.guarded===1)return true;
 if(legacyAllowed&&r?.installed===0&&r.present===0)return false;
 throw error('TASKS_EVIDENCE_SCHEMA_UNAVAILABLE','Private evidence storage is not ready.',503);
}
function req(tx,sql,task){return tx.request().input('task',sql.VarChar(50),task.Id).input('version',sql.VarChar(50),task.ReplacementVersionId).input('worker',sql.VarChar(50),task.AssignedTo);}
async function current(tx,sql,task){
 return (await req(tx,sql,task).query("SELECT f.Id id,f.ContentHash hash,f.ByteSize size,f.ActivityKey activityKey FROM dbo.PemsTaskEvidenceFiles f WHERE "+currentPredicate+" ORDER BY f.Id;")).recordset;
}
async function r4Count(tx,sql,task,legacy){
 if(!await schema(tx,sql,{legacyAllowed:true}))return legacy.length;
 const shared=await current(tx,sql,task);
 return new Set([...legacy,...shared].map(f=>f.hash)).size;
}
async function requireSharedMinimum(tx,sql,task){
 // Always read the pinned policy, never rely on a client-side requirement.
 const v=(await tx.request().input('version',sql.VarChar(50),task.ReplacementVersionId).input('template',sql.VarChar(50),task.TemplateId).query(
  "SELECT DefinitionJson,DefinitionHash FROM dbo.PemsTaskTemplateVersions WHERE Id=@version AND TemplateId=@template AND Status='PUBLISHED';")).recordset[0];
 let d;try{d=contracts.definition(JSON.parse(v.DefinitionJson));}catch{throw conflict('Pinned task evidence policy is unavailable.');}
 if(d.hash!==v.DefinitionHash)throw conflict('Pinned task evidence policy failed its integrity check.');
 const min=d.value.policy.evidence?.sharedFileMinimum||0;
 if(!min)return;
 await schema(tx,sql);
 const files=await current(tx,sql,task);
 if(new Set(files.map(f=>f.hash)).size<min)throw invalid('Attach the required proof files before submitting.');
}
module.exports={schema,req,current,currentPredicate,r4Count,requireSharedMinimum};
