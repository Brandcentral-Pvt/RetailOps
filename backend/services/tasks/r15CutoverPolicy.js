'use strict';
// This is a legacy-only fence. The existing R1 runtime control remains the
// independent emergency stop for both generations.
const MODES=Object.freeze(['COMPATIBLE','DRAINING','CANONICAL_ONLY']);
const OPS=Object.freeze(['admit','write','deliver']);
const TRANSITIONS=Object.freeze({COMPATIBLE:['DRAINING'],DRAINING:['CANONICAL_ONLY','COMPATIBLE'],CANONICAL_ONLY:['DRAINING']});
const GATES=Object.freeze(Object.entries({SRC:4,SEC:5,LIF:5,WF:14,JOB:4,UX:4,REL:6}).flatMap(([k,n])=>Array.from({length:n},(_,i)=>k+'-'+String(i+1).padStart(2,'0'))));
const error=(code,message,status=409)=>Object.assign(Error(message),{code,status});
const invalid=m=>error('TASKS_R15_INVALID',m,400);
const unavailable=()=>error('TASKS_CONTROL_UNAVAILABLE','Legacy cutover control is unavailable.',503);
function state(row){if(!row||!MODES.includes(row.mode)||!Number.isSafeInteger(row.epoch)||row.epoch<0)throw unavailable();return row;}
function assertLegacy(s,operation,{expectedEpoch,requireEpoch=false}={}){
 state(s);if(!OPS.includes(operation))throw invalid('Unsupported legacy operation.');
 if(expectedEpoch!==undefined&&expectedEpoch!==null){
   if(!Number.isSafeInteger(expectedEpoch)||expectedEpoch!==s.epoch)throw error('TASKS_JOB_STALE','Legacy task generation changed.');
 }else if(requireEpoch&&!(s.mode==='COMPATIBLE'&&s.epoch===0))throw error('TASKS_JOB_STALE','Unversioned legacy job is fenced.');
 if(s.mode==='CANONICAL_ONLY')throw error('TASKS_LEGACY_RETIRED','Legacy task writes are retired. Use the canonical workspace or archive.',410);
 if(s.mode==='DRAINING'&&operation!=='write')throw error('TASKS_LEGACY_DRAINING','Legacy admission and automatic delivery are paused.');
 return s;
}
function exact(x,keys,label){if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!keys.includes(k)))throw invalid('Unexpected '+label+' properties.');return x;}
function text(x,label,max=200,min=1){if(typeof x!=='string'||x.trim().length<min||x.length>max||/[\u0000-\u001f\u007f]/.test(x))throw invalid('Invalid '+label+'.');return x.trim();}
function digest(x,label){if(typeof x!=='string'||!/^[a-f0-9]{64}$/.test(x))throw invalid('Exact SHA-256 '+label+' required.');return x;}
function revision(x){if(typeof x!=='string'||!/^[a-f0-9]{40}$/.test(x))throw invalid('Exact deployed Git commit required.');return x;}
function instant(x,now){if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(x)||!Number.isFinite(Date.parse(x))||new Date(x).toISOString()!==x||Date.parse(x)>Date.parse(now))throw invalid('Actual past or current UTC evidence time required.');return x;}
function manifest(raw,commit,now){
 exact(raw,['commit','checks','backupReceipt','restoreReceipt','rollbackReceipt','queueDrainReceipt','dependencyAuditReceipt','operator','approvedBy','approvedAtUtc'],'release manifest');
 if(revision(raw.commit)!==revision(commit))throw invalid('Evidence must target the exact deployed commit.');
 const operator=text(raw.operator,'operator ID',100),approvedBy=text(raw.approvedBy,'independent release approver',100);
 if(operator.toLowerCase()===approvedBy.toLowerCase())throw invalid('Release acceptance must be independently reviewed.');
 if(!Array.isArray(raw.checks)||raw.checks.length!==GATES.length||new Set(raw.checks.map(x=>x?.id)).size!==GATES.length)throw invalid('All 42 unique acceptance gates require evidence.');
 const checks=GATES.map(id=>{
   const x=raw.checks.find(c=>c.id===id);exact(x,['id','result','evidenceRef','verifiedBy','verifiedAtUtc','commit'],'acceptance gate');
   if(x.result!=='PASS'||revision(x.commit)!==commit)throw invalid(id+' is not accepted at the exact release revision.');
   return {id,result:'PASS',evidenceRef:text(x.evidenceRef,'evidence reference',250,5),verifiedBy:text(x.verifiedBy,'verification owner',100),verifiedAtUtc:instant(x.verifiedAtUtc,now),commit};
 });
 const result={commit,operator,approvedBy,approvedAtUtc:instant(raw.approvedAtUtc,now),checks};
 for(const k of ['backupReceipt','restoreReceipt','rollbackReceipt','queueDrainReceipt','dependencyAuditReceipt'])result[k]=text(raw[k],k,250,5);
 return result;
}
function transitionInput(raw,current,inventory,now){
 exact(raw,['mode','expectedEpoch','actor','reason','expectedInventoryHash','commit','manifest','rollbackReceipt'],'cutover transition');
 state(current);
 if(!Number.isSafeInteger(raw.expectedEpoch)||raw.expectedEpoch!==current.epoch)throw error('TASKS_JOB_STALE','Refresh the exact cutover epoch.');
 if(!TRANSITIONS[current.mode].includes(raw.mode))throw invalid('Use an allowed staged cutover transition; no direct legacy reopen from canonical-only.');
 const out={mode:raw.mode,expectedEpoch:raw.expectedEpoch,actor:text(raw.actor,'operator ID',100),reason:text(raw.reason,'reason',1000,8),inventoryHash:digest(raw.expectedInventoryHash,'inventory'),commit:revision(raw.commit),manifest:null,rollbackReceipt:null};
 if(out.inventoryHash!==inventory.hash)throw error('TASKS_R15_INVENTORY_CHANGED','Legacy inventory changed since review. Capture a fresh preflight.');
 if(raw.mode==='CANONICAL_ONLY'){
   if(inventory.blockers.length)throw error('TASKS_R15_OPEN_WORK','Legacy work or release readiness is unresolved; retirement is blocked.');
   out.manifest=manifest(raw.manifest,out.commit,now);
   if(out.manifest.operator!==out.actor)throw invalid('Manifest operator must match the transition operator.');
 }else if(current.mode==='CANONICAL_ONLY'||raw.mode==='COMPATIBLE'){
   out.rollbackReceipt=text(raw.rollbackReceipt,'reviewed rollback and reconciliation receipt',250,5);
 }
 return out;
}
const canonical=(alias)=>"EXISTS(SELECT 1 FROM dbo.PemsTaskTemplateVersions v JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=v.TemplateId AND p.ProfileKey=v.ProfileKey WHERE v.Id="+alias+".ReplacementVersionId AND v.TemplateId="+alias+".TemplateId AND v.ContractSchemaVersion=1 AND v.Status='PUBLISHED')";
const OBJECTIVE_LINKS=Object.freeze(['GoalId','ObjectiveId','KeyResultId']);
const standalone=(alias,columns)=>OBJECTIVE_LINKS.filter(k=>columns.has(k)).map(k=>alias+'.['+k+'] IS NULL').join(' AND ')||'1=1';
module.exports={MODES,OPS,TRANSITIONS,GATES,OBJECTIVE_LINKS,canonical,standalone,error,invalid,unavailable,state,assertLegacy,manifest,transitionInput};
