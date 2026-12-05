'use strict';

// R29 made this read workspace the only operational UI. An omitted read flag
// must no longer disable the application. Explicit maintenance pauses and
// malformed values still fail closed. No write/worker flag inherits this default.
const OPERATIONS_FLAG='TASKS_R14_OPERATIONS_ENABLED';
function operationsEnabled(env=process.env){
 const value=env[OPERATIONS_FLAG];
 return value===undefined||value==='true';
}
function operationsPauseReason(env=process.env){
 return env[OPERATIONS_FLAG]==='false'?'OPERATOR_PAUSED':'INVALID_CONFIGURATION';
}
const MANUAL_FLAGS=Object.freeze([
 OPERATIONS_FLAG,'TASKS_RUNTIME_CONTROL_ENABLED','TASKS_TEMPLATE_STUDIO_ENABLED',
 'TASKS_R4_MANAGEMENT_ENABLED','TASKS_R4_CALENDAR_ENABLED'
]);
const SPECIALIST_FLAGS=Object.freeze([
 'TASKS_R4_MANAGEMENT_ENABLED','TASKS_R5_BUY_BOX_ENABLED','TASKS_R6_OOS_ENABLED',
 'TASKS_R7_ASP_ENABLED','TASKS_R8_CASES_COMMUNICATIONS_ENABLED','TASKS_R9_DF_ENABLED',
 'TASKS_R10_PO_ENABLED','TASKS_R11_LISTING_ENABLED','TASKS_R12_PERFORMANCE_ENABLED',
 'TASKS_R13_REPORTS_ENABLED'
]);
const RECURRING_FLAGS=Object.freeze(['TASKS_R18_RECURRENCE_ENABLED','TASKS_R26_ATTENTION_ENABLED']);
const MODES=Object.freeze(['workspace','manual','recurring','all-manual','all-recurring']);
function requestedFlags(mode){
 if(!MODES.includes(mode))throw Error('Unknown workspace configuration mode.');
 if(mode==='workspace')return [OPERATIONS_FLAG];
 return [...new Set([...MANUAL_FLAGS,...(mode.startsWith('all-')?SPECIALIST_FLAGS:[]),...(mode.endsWith('recurring')?RECURRING_FLAGS:[])])];
}
function configurationAssessment(env,mode){
 const flags=requestedFlags(mode);
 const states=Object.fromEntries(flags.map(key=>[key,env[key]===undefined?'unset':env[key]==='true'?'enabled':env[key]==='false'?'disabled':'invalid']));
 const missing=flags.filter(key=>key===OPERATIONS_FLAG?!operationsEnabled(env):env[key]!=='true');
 return {mode,ready:missing.length===0,states,missing};
}
function activationAssessment({mode,env,schema,runtime,evidenceReady=false,approvePending=false}){
 const flags=requestedFlags(mode),blockers=[];
 if(schema?.ready!==true)blockers.push('TASK_SCHEMA_NOT_READY');
 if(runtime?.ready!==true)blockers.push('TASK_RUNTIME_NOT_READY');
 if(mode!=='workspace'&&runtime?.mode!=='OPEN')blockers.push('TASK_RUNTIME_NOT_OPEN');
 if(mode!=='workspace'&&evidenceReady!==true)blockers.push('TASK_EVIDENCE_SCANNER_NOT_READY');
 const pendingSchedules=(schema?.work?.scheduleSlots||[]).filter(row=>row.state==='PENDING').reduce((n,row)=>n+(Number.isSafeInteger(row.total)&&row.total>=0?row.total:Infinity),0);
 const pendingBuyBox=(schema?.work?.verification||[]).filter(row=>row.phase==='R5'&&['PENDING','RETRY','LEASED'].includes(row.state)).reduce((n,row)=>n+(Number.isSafeInteger(row.total)&&row.total>=0?row.total:Infinity),0);
 if(!schema?.work&&mode!=='workspace')blockers.push('PENDING_WORK_COUNTS_UNAVAILABLE');
 if(!approvePending&&mode.endsWith('recurring')&&env.TASKS_R18_RECURRENCE_ENABLED!=='true'&&pendingSchedules>0)blockers.push('EXISTING_SCHEDULES_REQUIRE_REVIEW');
 if(!approvePending&&mode.startsWith('all-')&&env.TASKS_R5_BUY_BOX_ENABLED!=='true'&&pendingBuyBox>0)blockers.push('EXISTING_BUY_BOX_JOBS_REQUIRE_REVIEW');
 if(flags.some(key=>env[key]!==undefined&&!['true','false'].includes(env[key])))blockers.push('INVALID_FEATURE_SETTING');
 return {ready:blockers.length===0,blockers,pendingSchedules:Number.isFinite(pendingSchedules)?pendingSchedules:null,pendingBuyBox:Number.isFinite(pendingBuyBox)?pendingBuyBox:null,flags};
}
module.exports={OPERATIONS_FLAG,MANUAL_FLAGS,SPECIALIST_FLAGS,RECURRING_FLAGS,MODES,operationsEnabled,operationsPauseReason,requestedFlags,configurationAssessment,activationAssessment};
