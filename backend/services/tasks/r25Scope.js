'use strict';
const {invalid,conflict,forbidden,error}=require('./corePersistence');
const {grant,assertCapability}=require('./currentAccess');
const contracts=require('./canonicalContracts');
const routing=require('./r25RoutingPolicy');
const {teamDiagnostics}=require('./routingDiagnostics');
const {MIGRATION,GUARDS}=require('../../migrations/144_tasks_scope_routing');
async function schema(tx,sql,{optional=false}={}){
 const r=(await tx.request().input('migration',sql.NVarChar(200),MIGRATION).input('guards',sql.NVarChar(sql.MAX),JSON.stringify(GUARDS.map(([table,name])=>({table,name})))).query(
  "SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration) THEN 1 ELSE 0 END installed,"+
  "CASE WHEN OBJECT_ID('dbo.PemsTaskInternalScopes','U') IS NOT NULL OR OBJECT_ID('dbo.PemsTaskRoutingGrants','U') IS NOT NULL OR OBJECT_ID('dbo.PemsTaskAssignmentPauses','U') IS NOT NULL OR OBJECT_ID('dbo.PemsTaskRoutingEvents','U') IS NOT NULL THEN 1 ELSE 0 END present,"+
  "CASE WHEN OBJECT_ID('dbo.PemsTaskAssignmentPauses','U') IS NOT NULL AND OBJECT_ID('dbo.PemsTaskRoutingGrants','U') IS NOT NULL AND CHARINDEX('R25_SUPERVISOR_POLICY',COALESCE(OBJECT_DEFINITION(OBJECT_ID('dbo.TR_TaskCanonicalVersion')),''))>0 AND NOT EXISTS(SELECT 1 FROM OPENJSON(@guards) WITH([table] sysname,name sysname) g LEFT JOIN sys.triggers t ON t.name=g.name AND t.parent_id=OBJECT_ID('dbo.'+g.[table],'U') WHERE t.object_id IS NULL OR t.is_disabled=1) THEN 1 ELSE 0 END guarded;")).recordset[0];
 if(r?.installed===1&&r.guarded===1)return true;
 if(optional&&r?.installed===0&&r.present===0)return false;
 throw error('TASKS_SCOPE_SCHEMA_UNAVAILABLE','Task scope storage is unavailable.',503);
}
async function assertSupervisor(tx,sql,worker,reviewer){
 const rows=(await tx.request().input('worker',sql.VarChar(50),worker).input('reviewer',sql.VarChar(50),reviewer).query(
  "SELECT UserId,SupervisorId FROM dbo.UserSupervisors WITH(HOLDLOCK) WHERE UserId=@worker AND SupervisorId=@reviewer;")).recordset;
 if(worker===reviewer||!rows.some(r=>r.UserId===worker&&r.SupervisorId===reviewer))throw forbidden();
}
async function assertAvailable(tx,sql,ids){
 if(!await schema(tx,sql,{optional:true}))return;
 const rows=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(ids)).query(
  "SELECT UserId FROM dbo.PemsTaskAssignmentPauses WITH(HOLDLOCK) WHERE UntilUtc>SYSUTCDATETIME() AND UserId IN(SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@ids));")).recordset;
 if(rows.length)throw conflict('An employee or supervisor is temporarily unavailable for new assignments.');
}
async function team(tx,sql,teamId){
 await schema(tx,sql);contracts.id(teamId);
 const row=(await tx.request().input('team',sql.VarChar(50),teamId).query("SELECT Id,Name,ManagerId FROM dbo.Teams WITH(HOLDLOCK) WHERE Id=@team;")).recordset[0];
 if(!row||row.Id!==teamId)throw forbidden();
 return {id:row.Id,name:row.Name,managerId:row.ManagerId};
}
async function assertMember(tx,sql,teamId,userId){
 const rows=(await tx.request().input('team',sql.VarChar(50),teamId).input('user',sql.VarChar(50),userId).query(
  "SELECT TeamId,UserId FROM dbo.TeamMembers WITH(HOLDLOCK) WHERE TeamId=@team AND UserId=@user;")).recordset;
 if(!rows.some(r=>r.TeamId===teamId&&r.UserId===userId))throw forbidden();
}
async function assertTeamRouting(tx,sql,teamId,worker,reviewer){
 const t=await team(tx,sql,teamId);
 await assertMember(tx,sql,teamId,worker);await assertMember(tx,sql,teamId,reviewer);
 await assertSupervisor(tx,sql,worker,reviewer);await assertAvailable(tx,sql,[worker,reviewer]);return t;
}
// No implicit empty-seller access: only a positive immutable team binding on
// a canonical R4 task is admitted. Other specialist/core paths stay unchanged.
async function internalTask(tx,sql,task,sellers){
 if(sellers.length)return null;
 await schema(tx,sql);
 const row=(await tx.request().input('task',sql.VarChar(50),task.Id).query(
  "SELECT s.TeamId id,s.TeamName name FROM dbo.PemsTaskInternalScopes s JOIN dbo.PemsTaskInstances t ON t.Id=s.TaskId JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId AND v.TemplateId=t.TemplateId "+
  "WHERE s.TaskId=@task AND t.SellerId IS NULL AND v.ProfileKey='MANAGEMENT_REQUEST' AND v.ContractSchemaVersion=1 AND v.Status='PUBLISHED' AND JSON_VALUE(v.PolicyJson,'$.assignment.strategy')='MANAGER_ASSIGNMENT' AND JSON_VALUE(v.PolicyJson,'$.review.routing')='SUPERVISOR' AND JSON_VALUE(t.ViewDefinitionSnapshot,'$.teamId')=s.TeamId;")).recordset[0];
 if(!row)throw forbidden();await team(tx,sql,row.id);return row;
}
async function assertInternalAccess(tx,sql,user,task,scope,mode,security){
 assertCapability(user,'tasks_view');
 if(mode==='execute'){assertCapability(user,'tasks_execute');if(user.Id!==task.AssignedTo)throw forbidden();await assertMember(tx,sql,scope.id,user.Id);return;}
 if(mode==='review'||(mode==='view'&&user.Id===task.ReviewerId&&user.Id!==task.AssignedTo)){
  assertCapability(user,'tasks_approve');if(user.Id!==task.ReviewerId||user.Id===task.AssignedTo||!['SUBMITTED','APPROVED','REWORK','UNDER_REVIEW'].includes(task.Status))throw forbidden();
  await assertMember(tx,sql,scope.id,user.Id);await assertMember(tx,sql,scope.id,task.AssignedTo);await assertSupervisor(tx,sql,task.AssignedTo,user.Id);return;
 }
 if(mode==='view'&&user.Id===task.AssignedTo){await assertMember(tx,sql,scope.id,user.Id);return;}
 if(mode==='view'&&security.globalUser(user)&&grant(user,'tasks_manage'))return;
 throw forbidden();
}
async function teamCandidates(tx,sql,access,manager,teamId,definition=null,{diagnose=false}={}){
 const t=await team(tx,sql,teamId);
 if(definition&&!routing.internal(definition.policy))throw invalid('Choose an internal team task template.');
 const rows=(await tx.request().input('team',sql.VarChar(50),t.id).query(
  "SELECT DISTINCT TOP(201) w.Id assigneeId,w.FirstName firstName,w.LastName lastName,r.Id reviewerId,r.FirstName reviewerFirst,r.LastName reviewerLast "+
  "FROM dbo.TeamMembers m JOIN dbo.Users w ON w.Id=m.UserId JOIN dbo.UserSupervisors s ON s.UserId=w.Id JOIN dbo.TeamMembers rm ON rm.TeamId=m.TeamId AND rm.UserId=s.SupervisorId JOIN dbo.Users r ON r.Id=rm.UserId "+
  "WHERE m.TeamId=@team AND w.IsActive=1 AND r.IsActive=1 AND w.Id<>r.Id AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskAssignmentPauses p WHERE p.UserId IN(w.Id,r.Id) AND p.UntilUtc>SYSUTCDATETIME()) ORDER BY assigneeId,reviewerId;")).recordset;
 if(rows.length>200)throw conflict('Team has too many eligible people; narrow the team.');
 const routes=[];
 for(const r of rows){
  try{
   const worker=await access.actor(tx,r.assigneeId),reviewer=await access.actor(tx,r.reviewerId);
   assertCapability(worker,'tasks_view');assertCapability(worker,'tasks_execute');assertCapability(reviewer,'tasks_view');assertCapability(reviewer,'tasks_approve');
   if(worker.Id!==r.assigneeId||reviewer.Id!==r.reviewerId)continue;
   routes.push({assigneeId:worker.Id,assigneeName:[r.firstName,r.lastName].filter(Boolean).join(' ')||worker.Id,reviewerId:reviewer.Id,reviewerName:[r.reviewerFirst,r.reviewerLast].filter(Boolean).join(' ')||reviewer.Id});
  }catch(e){if(e.status!==403)throw e;}
 }
 const result={team:{id:t.id,name:t.name},sellers:[],routes};
 if(diagnose&&!routes.length)result.diagnostics=await teamDiagnostics({tx,sql,access,teamId:t.id,assertAvailable:ids=>assertAvailable(tx,sql,ids)});
 return result;
}
module.exports={schema,team,assertMember,assertSupervisor,assertAvailable,assertTeamRouting,internalTask,assertInternalAccess,teamCandidates};
