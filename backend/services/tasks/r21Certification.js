'use strict';
// Read-only release inspection. Never changes feature switches, queues, task
// state, provider credentials or operator evidence. CI is not live certification.
const {profiles}=require('./r14OperationsPolicy');
const {makePersistence}=require('./corePersistence');
const {OPERATIONS_FLAG,operationsEnabled}=require('./workspaceAvailability');
const MIGRATIONS=Object.freeze([
'120_tasks_runtime_control.js','121_tasks_canonical_contracts.js','122_tasks_workbook_import.js',
'123_tasks_r4_management.js','124_tasks_business_calendars.js','125_tasks_r5_buy_box_recovery.js',
'126_tasks_r6_oos_replenishment.js','127_tasks_r6_oos_verification.js','128_tasks_r6_legacy_reconciliation.js',
'129_tasks_r7_asp_reconciliation.js','130_tasks_r8_cases_communications.js','131_tasks_r9_df_order_operations.js',
'132_tasks_r10_po_lifecycle.js','133_tasks_r11_listing_optimization.js','134_tasks_r12_performance_monitoring.js',
'135_tasks_r13_daily_business_reports.js','136_tasks_r14_operations_indexes.js','137_tasks_r15_legacy_admission.js',
'138_tasks_r15_retain_legacy_records.js','139_tasks_r18_recurring_dispatch.js','140_tasks_r18_schedule_collation_repair.js','141_tasks_activity_updates.js','142_tasks_guided_results.js','143_tasks_private_evidence.js','144_tasks_scope_routing.js','145_tasks_attention.js'
]);
const INDEXES=Object.freeze([
 ['PemsTaskInstances','IX_R14CanonicalAssignee'],['PemsTaskInstances','IX_R14CanonicalReviewer'],['PemsTaskInstances','IX_R14CanonicalVersion'],
 ['PemsR5VerificationJobs','IX_R14R5TaskState'],['PemsR6VerificationJobs','IX_R14R6TaskState'],
 ['PemsR10FollowupEvents','IX_R14PoLatest'],['PemsR13DeliveryEvents','IX_R14ReportDeliveryLatest'],
 ['PemsR18ScheduleSlots','IX_R18Due'],['PemsR18ScheduleSlots','UX_R18LinkedTask'],['PemsTaskActivityUpdates','IX_TaskActivityUpdateLatest'],['PemsTaskEvidenceFiles','IX_TaskEvidenceFiles_Task'],['PemsTaskInternalScopes','IX_TaskInternalScope_Team'],...require('../../migrations/145_tasks_attention').INDEXES
].map(Object.freeze));
const GUARDS=Object.freeze([...new Map([...profiles.map(p=>[p.table,p.guard]),['PemsR18SchedulePlans','TR_R18SchedulePlan'],['PemsR18ScheduleSlots','TR_R18ScheduleSlot'],['PemsTaskActivityUpdates','TR_TaskActivityUpdate_Integrity'],['PemsTaskActivityUpdates','TR_TaskActivityUpdate_GuidedResult'],...require('../../migrations/143_tasks_private_evidence').GUARDS,...require('../../migrations/144_tasks_scope_routing').GUARDS,...require('../../migrations/145_tasks_attention').GUARDS].map(x=>[x.join(':'),x])).values()].map(Object.freeze));
const FLAGS=Object.freeze([...new Set([...profiles.map(p=>p.flag),'TASKS_R14_OPERATIONS_ENABLED','TASKS_R18_RECURRENCE_ENABLED','TASKS_R6_VERIFICATION_ENABLED','TASKS_R5_TRUSTED_PROVIDER_ENABLED','TASKS_R6_TRUSTED_STOCK_ENABLED','TASKS_R20_LEGACY_RETIRED','TASKS_R26_ATTENTION_ENABLED'])]);
const QUEUES=Object.freeze(['sla-escalation','pems-notification']);
const CHECKS=Object.freeze(['exactRevision','cleanBuild','runtime','schema','featureConfiguration','archive','queueDrain','buyBoxProvider','stockProvider','evidenceScanner']);
const count=v=>(typeof v==='number'||typeof v==='bigint'||typeof v==='string'&&/^\d+$/.test(v))&&Number.isSafeInteger(Number(v))&&Number(v)>=0?Number(v):null;
function schemaAssessment({migrations=[],tables=[],guards=[],indexes=[],profileKeys=[],coreReady=false}={}){
 const migrationSet=new Set(migrations),tableSet=new Set(tables);
 const guardSet=new Set(guards.filter(g=>!g.disabled).map(g=>g.table+':'+g.name));
 const indexSet=new Set(indexes.filter(g=>!g.disabled&&!g.hypothetical).map(g=>g.table+':'+g.name));
 const actualProfiles=new Set(profileKeys),expectedProfiles=profiles.map(p=>p.profileKey);
 const missing={
  migrations:MIGRATIONS.filter(m=>!migrationSet.has(m)),
  tables:[...new Set([...GUARDS,...INDEXES].map(([t])=>t))].filter(t=>!tableSet.has(t)),
  guards:GUARDS.filter(x=>!guardSet.has(x.join(':'))).map(x=>x.join(':')),
  indexes:INDEXES.filter(x=>!indexSet.has(x.join(':'))).map(x=>x.join(':')),
  profiles:expectedProfiles.filter(p=>!actualProfiles.has(p))
 };
 return {ready:coreReady&&Object.values(missing).every(a=>a.length===0)&&actualProfiles.size===expectedProfiles.length,coreReady,missing,registeredProfiles:actualProfiles.size};
}
async function inspectSchema({sql,getPool}){
 const db=makePersistence({sql,getPool});
 return db.transaction(async tx=>{
  let coreReady=false;
  try{await db.schemaReady(tx);coreReady=true;}catch(e){if(e.code!=='TASKS_CORE_SCHEMA_UNAVAILABLE')throw e;}
  const r=await tx.request().query(
   "SELECT Name FROM dbo.SchemaMigrations;"+
   "SELECT t.name Name FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id WHERE s.name='dbo';"+
   "SELECT t.name [table],tr.name name,tr.is_disabled disabled FROM sys.triggers tr JOIN sys.tables t ON t.object_id=tr.parent_id JOIN sys.schemas s ON s.schema_id=t.schema_id WHERE s.name='dbo';"+
   "SELECT t.name [table],i.name name,i.is_disabled disabled,i.is_hypothetical hypothetical FROM sys.indexes i JOIN sys.tables t ON t.object_id=i.object_id JOIN sys.schemas s ON s.schema_id=t.schema_id WHERE s.name='dbo' AND i.name IS NOT NULL;"+
   "SELECT ProfileKey FROM dbo.PemsTaskProfiles;");
  const [m,t,g,i,p]=r.recordsets;
  const schema=schemaAssessment({migrations:m.map(x=>x.Name),tables:t.map(x=>x.Name),guards:g,indexes:i,profileKeys:p.map(x=>x.ProfileKey),coreReady});
  // Do not query missing tables or convert absent counts into zero.
  if(!schema.ready)return {...schema,work:null};
  const q=await tx.request().query(
   "SELECT 'R5' phase,State state,COUNT_BIG(*) total FROM dbo.PemsR5VerificationJobs GROUP BY State;"+
   "SELECT 'R6' phase,State state,COUNT_BIG(*) total FROM dbo.PemsR6VerificationJobs GROUP BY State;"+
   "SELECT State state,COUNT_BIG(*) total FROM dbo.PemsR18ScheduleSlots GROUP BY State;"+
   "SELECT COUNT_BIG(*) expiredLeases FROM dbo.PemsR5VerificationJobs WHERE State='LEASED' AND LeaseUntilUtc<=SYSUTCDATETIME();"+
   "SELECT COUNT_BIG(*) expiredLeases FROM dbo.PemsR6VerificationJobs WHERE State='LEASED' AND LeaseUntilUtc<=SYSUTCDATETIME();"+
   "SELECT COUNT_BIG(*) stalePlans FROM dbo.PemsR18SchedulePlans p JOIN dbo.TasksRuntimeControl c ON c.ControlId=1 WHERE p.State='ACTIVE' AND p.RuntimeEpoch<>c.Epoch;");
  const [r5,r6,slots,l5,l6,stale]=q.recordsets;
  const rows=a=>a.map(x=>({...x,total:count(x.total)}));
  return {...schema,work:{verification:rows([...r5,...r6]),scheduleSlots:rows(slots),expiredR5Leases:count(l5[0]?.expiredLeases),expiredR6Leases:count(l6[0]?.expiredLeases),stalePlans:count(stale[0]?.stalePlans)}};
 });
}
function queueAssessment(rows){
 if(!Array.isArray(rows)||rows.length!==QUEUES.length)return {ready:false,queues:[],reason:'QUEUE_COUNTS_UNAVAILABLE'};
 const fields=['waiting','active','delayed','paused','failed'];
 const normalized=QUEUES.map(name=>{
  const r=rows.find(x=>x.name===name);
  return {name,...Object.fromEntries(fields.map(k=>[k,count(r?.[k])]))};
 });
 const ready=normalized.every(q=>fields.every(k=>q[k]!==null)&&['waiting','active','delayed','paused'].every(k=>q[k]===0));
 return {ready,queues:normalized,reason:ready?'NO_PENDING_LEGACY_JOBS':'LEGACY_QUEUE_NOT_DRAINED_OR_UNAVAILABLE'};
}
// Read the Bull lists and delayed/failed sorted sets through the configured
// Redis connection; do not register processors, initialize queues, pause,
// remove, retry, or acknowledge jobs. Failed history is reported separately.
async function inspectQueues({env=process.env,makeRedis}={}){
 const factory=makeRedis||((url,options)=>new (require('ioredis'))(url,options));
 const redis=factory(env.REDIS_URL||'redis://localhost:6379',{lazyConnect:true,enableOfflineQueue:false,maxRetriesPerRequest:0,connectTimeout:5000,commandTimeout:5000,retryStrategy:()=>null});
 redis.on?.('error',()=>{});
 try{
  await redis.connect();
  const prefix=env.QUEUE_PREFIX||'retailops:queue';
  const rows=[];
  for(const name of QUEUES){
   const base=prefix+':'+name+':';
   const keys=[['waiting','wait','llen'],['active','active','llen'],['delayed','delayed','zcard'],['paused','paused','llen'],['failed','failed','zcard']];
   const results=await Promise.all(keys.map(([,suffix,command])=>redis[command](base+suffix)));
   rows.push({name,...Object.fromEntries(keys.map(([key],i)=>[key,results[i]]))});
  }
  return queueAssessment(rows);
 }catch{return queueAssessment(null);}
 finally{redis.disconnect();}
}
function featureAssessment(env){
 const missing=FLAGS.filter(f=>f===OPERATIONS_FLAG?!operationsEnabled(env):env[f]!=='true');
 if(env.TASKS_TEMPLATE_STUDIO_ENABLED==='false')missing.push('TASKS_TEMPLATE_STUDIO_ENABLED');
 return {ready:missing.length===0,missing};
}
function revisionAssessment({expected,actual,clean}={}){
 return {ready:typeof expected==='string'&&/^[a-f0-9]{40}$/.test(expected)&&expected===actual&&clean===true,actual:typeof actual==='string'&&/^[a-f0-9]{40}$/.test(actual)?actual:null};
}
function providerAssessment(configuration,flag){
 return {ready:configuration?.installed===true&&typeof configuration.adapterKey==='string'&&configuration.adapterKey.length>0&&flag===true,installed:configuration?.installed===true,enabled:flag===true,adapterKey:configuration?.installed===true?configuration.adapterKey:null,reason:configuration?.installed===true?'LIVE_ACCOUNT_PROOF_REQUIRED':'NO_APPROVED_PRODUCTION_ADAPTER'};
}
function summarize(checks){
 const blockers=CHECKS.filter(key=>checks[key]?.ready!==true);
 return {machineReady:blockers.length===0,certified:false,blockers,
  certification:'LIVE_OPERATOR_ACCEPTANCE_REQUIRED',
  operatorAcceptanceRequired:['exact deployed frontend and backend','CI on deployed revision','backup restoration and rollback rehearsal','all 14 seller-scoped workflow UAT','intended merchant and stock live proof','R6 incident reconciliation','scheduled dispatch and escalation','production latency and load','dependency and historical attachment acceptance','malware screening, archive limits and private reviewer downloads'],
  checks};
}
async function inspect({env=process.env,revision,cleanBuild,dependencies={}}={}){
 const safe=async(fn)=>{try{return await fn();}catch{return {ready:false,reason:'CHECK_UNAVAILABLE'};}};
 const db=dependencies.database||require('../../database/db');
 const checks={exactRevision:revisionAssessment(revision),cleanBuild:cleanBuild||{ready:false,reason:'CLEAN_BUILD_NOT_VERIFIED'},featureConfiguration:featureAssessment(env)};
 checks.runtime=await safe(async()=>{
  const r=await (dependencies.runtime||require('../taskRuntimeStartup').inspectReadiness)({database:db});
  return {ready:r.ready===true&&r.mode==='OPEN',mode:r.mode??null,epoch:r.epoch??null,missing:r.missing||[]};
 });
 checks.schema=await safe(()=> (dependencies.schema||inspectSchema)(db));
 checks.archive=await safe(()=> (dependencies.archive||require('./r20Retirement').inspect)({...db,env}));
 checks.queueDrain=await safe(()=> (dependencies.queues||inspectQueues)({env}));
 const r5=dependencies.buyBoxProvider||require('./r5VerificationWorker').providerConfiguration;
 const r6=dependencies.stockProvider||require('./r6VerificationWorker').providerConfiguration;
 checks.buyBoxProvider=providerAssessment(r5(),env.TASKS_R5_TRUSTED_PROVIDER_ENABLED==='true');
 checks.stockProvider=providerAssessment(r6(),env.TASKS_R6_TRUSTED_STOCK_ENABLED==='true');
 checks.evidenceScanner=await safe(async()=>({ready:await (dependencies.evidenceScan||require('./evidenceScanner').scanEvidence)(Buffer.from('RetailOps evidence screening health probe\n'),env)===true,reason:'LIVE_MALWARE_AND_ARCHIVE_ACCEPTANCE_REQUIRED'}));
 return {checkedAtUtc:new Date().toISOString(),...summarize(checks)};
}
module.exports={MIGRATIONS,INDEXES,GUARDS,FLAGS,QUEUES,CHECKS,schemaAssessment,inspectSchema,queueAssessment,inspectQueues,featureAssessment,revisionAssessment,providerAssessment,summarize,inspect};
