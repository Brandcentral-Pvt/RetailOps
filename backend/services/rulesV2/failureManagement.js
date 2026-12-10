'use strict';
const {createHash}=require('node:crypto');
const migration='162_automation_failure_resolution.js';
const unavailable=()=>Object.assign(Error('Rule failure audit storage unavailable. Deploy migration 162.'),{status:503,code:'RULES_FAILURE_SCHEMA_UNAVAILABLE'});
async function ready(tx,sql){
 const r=(await tx.request().input('migration',sql.NVarChar(200),migration).query(`
 IF OBJECT_ID('dbo.SchemaMigrations','U') IS NULL SELECT 0 ready;
 ELSE SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration)
 AND OBJECT_ID('dbo.RulesV2FailureActions','U') IS NOT NULL
 AND OBJECT_ID('dbo.RulesV2FailureNotices','U') IS NOT NULL
 AND (SELECT COUNT(*) FROM sys.triggers WHERE is_disabled=0 AND
 ((name='TR_RulesV2FailureAction' AND parent_id=OBJECT_ID('dbo.RulesV2FailureActions'))
 OR (name='TR_RulesV2FailureNotice' AND parent_id=OBJECT_ID('dbo.RulesV2FailureNotices'))
 OR (name='TR_RulesV2OccurrenceFailureNotice' AND parent_id=OBJECT_ID('dbo.RulesV2Occurrences'))))=3
 THEN 1 ELSE 0 END ready;`)).recordset[0];
 return r?.ready===1;
}
const partial=alias=>`(${alias}.Status='SUCCEEDED' AND EXISTS(SELECT 1 FROM dbo.RulesV2Runs fr CROSS APPLY OPENJSON(fr.MetadataJson,'$.taskRouting.skippedSellers') fs WHERE fr.Id=${alias}.RunId AND fr.Status='SUCCEEDED'))`;
const terminal=alias=>`(${alias}.Status='FAILED' OR (${alias}.Status='MISSED' AND ${alias}.FailureCode='RULES_SCHEDULE_MISSED') OR ${partial(alias)})`;
async function recordAction(tx,sql,{occurrenceId,generation,attempts,actorId,action,reason=null}){
 if(!await ready(tx,sql))throw unavailable();
 const q=tx.request().input('id',sql.UniqueIdentifier,occurrenceId).input('generation',sql.Int,generation).input('attempts',sql.Int,attempts)
 .input('actor',sql.VarChar(50),actorId).input('action',sql.VarChar(12),action).input('reason',sql.NVarChar(1000),reason);
 const r=await q.query(`
 DECLARE @replayed bit=0;
 IF EXISTS(SELECT 1 FROM dbo.RulesV2FailureActions WITH(UPDLOCK,HOLDLOCK)
 WHERE OccurrenceId=@id AND Generation=@generation AND Attempts=@attempts AND Action=@action)
 BEGIN
  IF @action='REVIEWED' AND NOT EXISTS(SELECT 1 FROM dbo.RulesV2FailureActions
   WHERE OccurrenceId=@id AND Generation=@generation AND Attempts=@attempts AND Action=@action
    AND ActorId=@actor AND Reason COLLATE Latin1_General_100_BIN2=@reason COLLATE Latin1_General_100_BIN2)
  SELECT 0 accepted,0 replayed;
  ELSE SELECT 1 accepted,1 replayed;
 END
 ELSE BEGIN
  INSERT dbo.RulesV2FailureActions(OccurrenceId,Generation,Attempts,Action,ActorId,Reason)
  VALUES(@id,@generation,@attempts,@action,@actor,@reason);
  SELECT 1 accepted,0 replayed;
 END;`);
 if(!r.recordset[0]?.accepted)throw Object.assign(Error('This occurrence was already reviewed. Refresh history.'),{status:409,code:'RULES_DISPATCH_CONFLICT'});
 return {replayed:Boolean(r.recordset[0].replayed)};
}
function historySql(alias,enabled){
 if(!enabled)return "CAST(NULL AS nvarchar(max)) actionHistory,CAST(NULL AS varchar(16)) escalationStatus,CAST(NULL AS varchar(100)) escalationReason";
 return `(SELECT a.Action action,a.Attempts attempts,a.ActorId actorId,a.Reason reason,
 CONVERT(varchar(23),a.CreatedAtUtc,126)+'Z' createdAtUtc FROM dbo.RulesV2FailureActions a
 WHERE a.OccurrenceId=${alias}.Id AND a.Generation=${alias}.Generation ORDER BY a.CreatedAtUtc,a.Attempts,a.Action FOR JSON PATH,INCLUDE_NULL_VALUES) actionHistory,
 (SELECT n.Status FROM dbo.RulesV2FailureNotices n WHERE n.OccurrenceId=${alias}.Id) escalationStatus,
 (SELECT n.Reason FROM dbo.RulesV2FailureNotices n WHERE n.OccurrenceId=${alias}.Id) escalationReason`;
}
// Product failures can be run-wide and may have no attributable seller.
// Notify only the current authorized approving manager. Partial seller results
// still require review; never infer a supervisor from a failed evaluation.
async function processOne(tx,sql,authorizeReceipt){
 if(!await ready(tx,sql))return {processed:false};
 const lock=(await tx.request().query(`DECLARE @r int; EXEC @r=sys.sp_getapplock
 @Resource=N'RulesV2.FailureEscalation',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=0;
 SELECT @r result;`)).recordset[0].result;
 if(lock===-1)return {processed:false};
 if(lock<0)throw Error('Rule escalation lock unavailable.');
 const row=(await tx.request().query(`
 SELECT TOP(1) OccurrenceId occurrenceId,RuleId ruleId,Generation generation,RuleVersion version,ApproverId actorId,Kind kind
 FROM dbo.RulesV2FailureNotices WITH(UPDLOCK,HOLDLOCK)
 WHERE Status='PENDING' ORDER BY CreatedAtUtc,OccurrenceId;`)).recordset[0];
 if(!row)return {processed:false};
 const outcome=await authorizeReceipt(row);
 let notification=null,status='MANAGER_REVIEW',reason=outcome.reason||'APPROVER_ACCESS_CHANGED';
 if(outcome.allowed===true){
  notification='pf_'+createHash('sha256').update(String(row.occurrenceId).toLowerCase()).digest('hex').slice(0,40);
  await tx.request().input('id',sql.VarChar(50),notification).input('actor',sql.VarChar(50),row.actorId)
   .input('rule',sql.VarChar(50),row.ruleId).input('message',sql.NVarChar(255),row.kind==='PARTIAL'?'An automated rule completed with seller coverage exceptions. Open Rulesets to review authorized results.':'An automatic rule could not complete. Open Rulesets to review the execution.')
   .query("INSERT dbo.Notifications(Id,RecipientId,Type,ReferenceModel,ReferenceId,Message,CreatedAt) VALUES(@id,@actor,'RULESET_EXECUTION_FAILURE','RulesetFailure',@rule,@message,dbo.GetEnvDate());");
  status='DELIVERED';reason=null;
 }
 await tx.request().input('id',sql.UniqueIdentifier,row.occurrenceId).input('status',sql.VarChar(16),status)
 .input('notification',sql.VarChar(50),notification).input('reason',sql.VarChar(100),reason)
 .query("UPDATE dbo.RulesV2FailureNotices SET Status=@status,NotificationId=@notification,Reason=@reason,SettledAtUtc=SYSUTCDATETIME() WHERE OccurrenceId=@id AND Status='PENDING'; IF @@ROWCOUNT<>1 THROW 54162,'Escalation receipt changed.',1;");
 return {processed:true,status};
}
module.exports={ready,unavailable,partial,terminal,recordAction,historySql,processOne};
