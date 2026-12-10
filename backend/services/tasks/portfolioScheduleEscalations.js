'use strict';
const {createHash}=require('node:crypto');
const migration='161_tasks_r18_failure_escalations.js';
async function ready(tx,sql){
 const r=(await tx.request().input('migration',sql.NVarChar(200),migration).query(`
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration)
 AND OBJECT_ID('dbo.PemsR18FailureEscalations','U') IS NOT NULL
 AND EXISTS(SELECT 1 FROM sys.triggers WHERE parent_id=OBJECT_ID('dbo.PemsR18FailureEscalations') AND name='TR_R18FailureEscalation' AND is_disabled=0)
 AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR18FailureEscalations') AND name='UX_R18FailureEscalationsRecipient' AND is_unique=1 AND is_disabled=0)
 THEN 1 ELSE 0 END ready;`)).recordset[0];
 return r?.ready===1;
}
// Only invoke after the current transaction has marked the selected seller work
// BLOCKED. No bulk historical backfill, no change to immutable work receipts.
async function enqueue(tx,sql,runId,sellers){
 if(sellers!==undefined&&!sellers.length)return;
 if(!await ready(tx,sql))return;
 await tx.request().input('run',sql.VarChar(50),runId)
 .input('all',sql.Bit,sellers===undefined).input('sellers',sql.NVarChar(sql.MAX),JSON.stringify(sellers||[])).query(`
 INSERT dbo.PemsR18FailureEscalations(RunId,SellerId)
 SELECT w.RunId,w.SellerId FROM dbo.PemsR18PortfolioWork w WHERE w.RunId=@run AND w.State='BLOCKED'
 AND (@all=1 OR w.SellerId IN(SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@sellers)))
 AND NOT EXISTS(SELECT 1 FROM dbo.PemsR18FailureEscalations e WITH(UPDLOCK,HOLDLOCK) WHERE e.RunId=w.RunId AND e.SellerId=w.SellerId);`);
}
function notificationId(runId,recipientId){
 return 'rf_'+createHash('sha256').update(JSON.stringify([runId,recipientId])).digest('hex').slice(0,40);
}
async function processOne(tx,sql,resolveRecipient){
 if(!await ready(tx,sql))return {processed:false};
 // Serialize short delivery transactions across replicas. The lock is
 // independent of native task assignment; delivery never changes seller work.
 const lock=(await tx.request().query(`DECLARE @result int; EXEC @result=sys.sp_getapplock
 @Resource=N'R18.FailureEscalations',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=0;
 SELECT @result result;`)).recordset[0].result;
 if(lock===-1)return {processed:false};
 if(lock<0)throw Error('Failure escalation lock unavailable.');
 const row=(await tx.request().query(`
 SELECT TOP(1) e.RunId runId,e.SellerId sellerId,r.RuleId ruleId
 FROM dbo.PemsR18FailureEscalations e WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.PemsR18PortfolioRuns r ON r.Id=e.RunId
 WHERE e.Status='PENDING' ORDER BY e.CreatedAtUtc,e.RunId,e.SellerId;`)).recordset[0];
 if(!row)return {processed:false};
 const route=await resolveRecipient(row);
 let status='MANAGER_REVIEW',recipientId=null,id=null,reason=route.reason||'NO_AUTHORIZED_SUPERVISOR';
 if(route.recipientId){
  recipientId=route.recipientId;reason=null;
  id=notificationId(row.runId,recipientId);
  const prior=(await tx.request().input('run',sql.VarChar(50),row.runId).input('recipient',sql.VarChar(50),recipientId)
   .query("SELECT NotificationId FROM dbo.PemsR18FailureEscalations WHERE RunId=@run AND RecipientId=@recipient AND Status='DELIVERED'")).recordset[0];
  if(prior){status='COALESCED';id=prior.NotificationId;}
  else{
   await tx.request().input('id',sql.VarChar(50),id).input('recipient',sql.VarChar(50),recipientId)
    .input('run',sql.VarChar(50),row.runId).input('message',sql.NVarChar(255),'An automated seller assignment needs attention. Contact your operations manager to review the assignment issue.')
    .query("INSERT dbo.Notifications(Id,RecipientId,Type,ReferenceModel,ReferenceId,Message,CreatedAt) VALUES(@id,@recipient,'TASK_AUTOMATION_FAILURE','TaskAutomationFailure',@run,@message,dbo.GetEnvDate());");
   status='DELIVERED';
  }
 }
 await tx.request().input('run',sql.VarChar(50),row.runId).input('seller',sql.VarChar(50),row.sellerId)
 .input('status',sql.VarChar(16),status).input('recipient',sql.VarChar(50),recipientId).input('notification',sql.VarChar(50),id).input('reason',sql.VarChar(100),reason)
 .query("UPDATE dbo.PemsR18FailureEscalations SET Status=@status,RecipientId=@recipient,NotificationId=@notification,Reason=@reason,SettledAtUtc=SYSUTCDATETIME() WHERE RunId=@run AND SellerId=@seller AND Status='PENDING'; IF @@ROWCOUNT<>1 THROW 54161,'Escalation receipt changed.',1;");
 return {processed:true,status};
}
module.exports={ready,enqueue,processOne,notificationId};
