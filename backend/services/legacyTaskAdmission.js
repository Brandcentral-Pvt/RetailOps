'use strict';
const error=(code,message,status)=>Object.assign(new Error(message),{code,status});
const blocked=()=>error('TASKS_LEGACY_ADMISSION_PAUSED','Legacy task admission is paused; existing work remains available.',409);
const archived=()=>error('TASKS_LEGACY_ARCHIVED','Legacy task history is read-only.',410);
const unavailable=()=>error('TASKS_LEGACY_CONTROL_UNAVAILABLE','Legacy cutover control unavailable.',503);
const MODES=['COMPATIBLE','PAUSED','ARCHIVED'];
async function current(tx,{required=false}={}){
 try{
  const connection=tx||await require('../database/db').getPool();
  const r=(await connection.request().query(`
   IF OBJECT_ID('dbo.TasksLegacyAdmission','U') IS NOT NULL
     EXEC(N'SELECT Mode mode,Epoch epoch FROM dbo.TasksLegacyAdmission WITH(HOLDLOCK) WHERE Id=1');
   ELSE IF OBJECT_ID('dbo.SchemaMigrations','U') IS NOT NULL
     EXEC(N'SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=''137_tasks_r15_legacy_admission.js'') THEN ''MISSING'' ELSE ''PRE_MIGRATION'' END mode,0 epoch');
   ELSE SELECT 'PRE_MIGRATION' mode,0 epoch;
  `)).recordset?.[0];
  if(r?.mode==='PRE_MIGRATION'&&!required)return {mode:'COMPATIBLE',epoch:0,installed:false};
  if(!MODES.includes(r?.mode)||!Number.isSafeInteger(r.epoch)||r.epoch<0)throw unavailable();
  return {mode:r.mode,epoch:r.epoch,installed:true};
 }catch(e){if(e.code==='TASKS_LEGACY_CONTROL_UNAVAILABLE')throw e;throw Object.assign(unavailable(),{cause:e});}
}
async function assertAllowed(tx){const state=await current(tx);if(state.mode==='ARCHIVED')throw archived();if(state.mode!=='COMPATIBLE')throw blocked();return state;}
async function assertWrite(tx){const state=await current(tx);if(state.mode==='ARCHIVED')throw archived();return state;}
async function assertDelivery(tx,{expectedEpoch,requireEpoch=false}={}){const state=await assertWrite(tx);if((expectedEpoch!==undefined&&state.epoch!==expectedEpoch)||(requireEpoch&&expectedEpoch===undefined&&state.epoch!==0))throw error('TASKS_JOB_STALE','Legacy delivery belongs to an obsolete cutover revision.',409);return state;}
module.exports={current,assertAllowed,assertWrite,assertDelivery,blocked,archived,unavailable,MODES};
