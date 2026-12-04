'use strict';
const {profiles}=require('./r14OperationsPolicy');
const {error}=require('./corePersistence');
const {transitionInput}=require('./r15CutoverService');
const FLAG='TASKS_R20_LEGACY_RETIRED';
const enabled=(env=process.env)=>env[FLAG]==='true';
const retired=()=>error('TASKS_LEGACY_ARCHIVED','Legacy task execution is retired. Use the canonical Tasks workspace or historical archive.',410);
const unavailable=()=>error('TASKS_R20_NOT_READY','Legacy runtime retirement requires verified archive state and release evidence.',503);
const evidenceRequired=['revision','ciRun','backupRestore','rollbackRehearsal','operationsApproval','scopeReconciliation','sourceAcceptance','buyBoxLiveProof','schedulerDrain','historyAcceptance'];
function sameLegacyPopulation(before,after){
 // Existing minimal policy fixtures omit groups; live inspection always
 // includes legacyPems. A partially supplied manifest must fail closed.
 if(before===undefined&&after===undefined)return true;
 if(!before?.legacyPems||!after?.legacyPems)return false;
 return ['legacyPems','Tasks','Actions'].every(key=>{
  const a=before[key],b=after[key];
  return !a&&!b||Boolean(a&&b&&Number.isSafeInteger(a.total)&&a.total===b.total&&a.unresolved===0&&b.unresolved===0&&/^[a-f0-9]{64}$/.test(a.digest||'')&&a.digest===b.digest);
 });
}
function assess({manifest,receipt,guardedScheduleRepair,env=process.env}){
 const blockers=[];
 if(manifest?.control?.mode!=='ARCHIVED'||manifest.control.installed!==true)blockers.push('R15_ARCHIVE_REQUIRED');
 if(manifest?.openLegacy!==0)blockers.push('UNRESOLVED_LEGACY_WORK');
 if(manifest?.guardsReady!==true||manifest?.allProfilesPresent!==true)blockers.push('LEGACY_OR_CANONICAL_GUARDS_MISSING');
 if(manifest?.runtime?.mode!=='OPEN')blockers.push('CANONICAL_RUNTIME_NOT_OPEN');
 if(guardedScheduleRepair!==true)blockers.push('RECURRING_SCHEMA_REPAIR_REQUIRED');
 if(env.TASKS_R14_OPERATIONS_ENABLED!=='true'||env.TASKS_R18_RECURRENCE_ENABLED!=='true'||env.TASKS_TEMPLATE_STUDIO_ENABLED==='false'||profiles.some(p=>env[p.flag]!=='true'))blockers.push('CANONICAL_FEATURES_NOT_READY');
 let evidence;
 try{
  if(receipt?.Epoch!==manifest?.control?.epoch||receipt?.FromMode!=='PAUSED'||receipt?.ToMode!=='ARCHIVED')throw Error('Receipt mismatch.');
  const stored=JSON.parse(receipt.ManifestJson);
  if(stored.control?.mode!=='PAUSED'||stored.control.epoch!==receipt.Epoch-1||stored.openLegacy!==0||stored.guardsReady!==true||stored.allProfilesPresent!==true)throw Error('Prearchive state mismatch.');
  const hash=require('./r15CutoverService').hash(stored);
  if(hash!==receipt.ManifestHash)throw Error('Manifest mismatch.');
  // Canonical and objective populations may change after archival. The
  // retired identities and final states must still equal the archived ledger.
  if(!sameLegacyPopulation(stored.groups,manifest.groups))throw Error('Archived population changed.');
  evidence=JSON.parse(receipt.EvidenceJson);
  transitionInput({mode:'ARCHIVED',epoch:receipt.Epoch-1,manifestHash:receipt.ManifestHash,actor:receipt.Actor,reason:'Recorded archive evidence',evidence});
  if(evidenceRequired.some(k=>!evidence[k]))throw Error('Release evidence incomplete.');
 }catch{blockers.push('ARCHIVE_RELEASE_RECEIPT_INVALID');}
 return {ready:blockers.length===0,blockers,mode:manifest?.control?.mode??null,epoch:manifest?.control?.epoch??null,operatorEvidenceOnly:true};
}
// Read-only preflight: a startup flag cannot itself authorize archival.
// The R15 operator transaction and all live source attestations remain separate.
async function inspect({inspectCutover=require('./r15CutoverService').inspect,getPool,sql,env=process.env}={}){
 try{
  if(!getPool||!sql)({getPool,sql}=require('../../database/db'));
  const {manifest}=await inspectCutover();
  const pool=await getPool();
  const r=await pool.request().input('epoch',sql.Int,manifest.control.epoch).query(
   "SELECT Epoch,FromMode,ToMode,Actor,ManifestHash,ManifestJson,EvidenceJson FROM dbo.TasksR15ReleaseEvidence WHERE Epoch=@epoch;"+
   "SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name='140_tasks_r18_schedule_collation_repair.js') "+
   "AND EXISTS(SELECT 1 FROM sys.triggers WHERE name='TR_R18SchedulePlan' AND parent_id=OBJECT_ID('dbo.PemsR18SchedulePlans') AND is_disabled=0) "+
   "AND EXISTS(SELECT 1 FROM sys.triggers WHERE name='TR_R18ScheduleSlot' AND parent_id=OBJECT_ID('dbo.PemsR18ScheduleSlots') AND is_disabled=0) THEN 1 ELSE 0 END ready;"+
   "SELECT Mode mode,Epoch epoch FROM dbo.TasksLegacyAdmission WHERE Id=1;");
  const current=r.recordsets[2]?.[0];
  if(current?.mode!==manifest.control.mode||current?.epoch!==manifest.control.epoch)throw unavailable();
  return assess({manifest,receipt:r.recordsets[0]?.[0],guardedScheduleRepair:r.recordsets[1]?.[0]?.ready===1,env});
 }catch{return {ready:false,blockers:['RETIREMENT_PREFLIGHT_UNAVAILABLE'],mode:null,epoch:null,operatorEvidenceOnly:true};}
}
async function assertStartup({env=process.env,probe=inspect}={}){
 if(!enabled(env))return {enabled:false};
 const result=await probe({env});
 if(!result.ready)throw Object.assign(unavailable(),{blockers:result.blockers});
 return {enabled:true,...result};
}
module.exports={FLAG,enabled,retired,assess,inspect,assertStartup,sameLegacyPopulation};
