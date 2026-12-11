'use strict';
const contracts=require('./canonicalContracts');
const {invalid,conflict,boundedText,error}=require('./corePersistence');
const migration='162_automation_failure_resolution.js';
async function ready(tx,sql){
 const result=await tx.request().input('migration',sql.NVarChar(200),migration).query(`
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration)
 AND OBJECT_ID('dbo.PemsR18FailureActions','U') IS NOT NULL
 AND EXISTS(SELECT 1 FROM sys.triggers WHERE parent_id=OBJECT_ID('dbo.PemsR18FailureActions') AND name='TR_R18FailureAction' AND is_disabled=0)
 AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR18FailureActions') AND name='UX_R18FailureTask' AND is_unique=1 AND is_disabled=0)
 THEN 1 ELSE 0 END ready;`);
 return result.recordset[0]?.ready===1;
}
async function requireReady(tx,sql){
 if(!await ready(tx,sql))throw error('TASKS_R18_FAILURE_SCHEMA_UNAVAILABLE','Deploy migration 162 before recording failure actions.',503);
}
function command(input){
 const {requestId,expectedRevision,expectedAttempts,action,reason,taskId}=input;
 if(!['RETRY_NOW','RECOVER','REVIEWED','LINK_TASK'].includes(action)||!Number.isInteger(expectedAttempts)||expectedAttempts<0||expectedAttempts>3)throw invalid('Review the exact seller failure and its attempt count.');
 if(action==='LINK_TASK'&&typeof taskId!=='string'||action!=='LINK_TASK'&&taskId!==undefined)throw invalid('Select a canonical resolution task only for the link action.');
 return {...contracts.command({requestId,expectedRevision}),expectedAttempts,action,reason:boundedText(reason,'failure action reason',{min:5,max:1000}),...(action==='LINK_TASK'&&{taskId:contracts.id(taskId)})};
}
function withinWindow(run,config,now){
 const at=new Date(run.AtUtc).getTime(),due=new Date(run.DueAtUtc).getTime(),n=now.getTime();
 return Number.isFinite(at)&&Number.isFinite(due)&&n>=at&&n<=at+config.graceMinutes*60000&&n<due;
}
function retryDue(alias='x',available=true){
 return `(${alias}.NextAttemptAtUtc<=@now${available?` OR (${alias}.AttemptCount BETWEEN 1 AND 2 AND EXISTS(SELECT 1 FROM dbo.PemsR18FailureActions fa WHERE fa.RunId=${alias}.RunId AND fa.SellerId=${alias}.SellerId AND fa.AttemptCount=${alias}.AttemptCount AND fa.Action='RETRY_NOW'))`:''})`;
}
async function append(tx,sql,{runId,sellerId,attempts,actorId,requestId,action,reason,taskId=null}){
 await tx.request().input('run',sql.VarChar(50),runId).input('seller',sql.VarChar(50),sellerId)
 .input('attempts',sql.Int,attempts).input('actor',sql.VarChar(50),actorId).input('request',sql.VarChar(50),requestId)
 .input('action',sql.VarChar(16),action).input('reason',sql.NVarChar(1000),reason).input('task',sql.VarChar(50),taskId).query(`
 INSERT dbo.PemsR18FailureActions(RunId,SellerId,Action,AttemptCount,ActorId,RequestId,Reason,TaskId)
 VALUES(@run,@seller,@action,@attempts,@actor,@request,@reason,@task);`);
}
async function actions(tx,sql,runId,sellerId){
 return (await tx.request().input('run',sql.VarChar(50),runId).input('seller',sql.VarChar(50),sellerId).query(`
 SELECT Action action,AttemptCount attempts,ActorId actorId,Reason reason,TaskId taskId,
 CONVERT(varchar(23),CreatedAtUtc,126)+'Z' createdAtUtc
 FROM dbo.PemsR18FailureActions WITH(UPDLOCK,HOLDLOCK) WHERE RunId=@run AND SellerId=@seller
 ORDER BY CreatedAtUtc,Action,AttemptCount;`)).recordset;
}
function checkAction(work,cmd,history,now){
 if(work.AttemptCount!==cmd.expectedAttempts)throw conflict('Seller attempts changed. Refresh the failure queue.');
 if(cmd.action==='RETRY_NOW'){
  if(work.State!=='PENDING'||work.AttemptCount<1||work.AttemptCount>=3||new Date(work.NextAttemptAtUtc)<=now||history.some(h=>h.action==='RETRY_NOW'&&h.attempts===work.AttemptCount))throw conflict('This seller retry is no longer waiting.');
 }else{
  if(work.State!=='BLOCKED')throw conflict('Only blocked seller receipts can be reviewed or recovered.');
  if(cmd.action==='REVIEWED'&&history.some(h=>h.action==='REVIEWED'))throw conflict('This seller failure has already been reviewed.');
  if(cmd.action!=='REVIEWED'&&history.some(h=>h.taskId))throw conflict('A canonical task is already linked to this failure.');
 }
}
module.exports={ready,requireReady,command,withinWindow,retryDue,append,actions,checkAction};
