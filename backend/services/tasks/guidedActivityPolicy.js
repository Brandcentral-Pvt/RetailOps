'use strict';
// Guided results are employee reports, not approval or marketplace proof.
// This module has no data access and is shared by the canonical definition,
// activity writer and the R4 submission gate.
const MODE='GUIDED_V1';
const KINDS=Object.freeze(['TEXT','DECIMAL','BOOLEAN','DATE','LINK']);
const invalid=message=>Object.assign(new Error(message),{code:'TASKS_CONTRACT_INVALID',status:400});
const conflict=message=>Object.assign(new Error(message),{code:'TASKS_CORE_CONFLICT',status:409});
const guided=d=>d?.activityExecution===MODE;
function validateDefinition(d){
 if(!guided(d))return;
 if(d.profileKey!=='MANAGEMENT_REQUEST')throw invalid('Guided results are available for general daily work only.');
 if(!d.activities.length||!d.activities.some(a=>a.required))throw invalid('Add at least one required activity.');
 if(d.activities.some(a=>!KINDS.includes(a.outputKind)))throw invalid('Choose text, number, yes/no, date or link for every guided activity.');
 const e=d.policy.evidence;
 if(e?.requiredKinds?.some(k=>k!=='FILE')||e?.minimumCount>5||e?.maxAgeMinutes!=null)
  throw invalid('Guided work supports up to five required files. Other proof policies need a specialist workflow.');
}
function resultValue(kind,value,required=false){
 if(value===null||value===undefined){if(required)throw invalid('Enter the activity result before marking it done.');return null;}
 if(kind==='BOOLEAN'&&typeof value==='boolean')return value;
 if(kind==='DECIMAL'&&typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=1e15)return value;
 if(kind==='DATE'&&typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)){
  const date=new Date(value+'T00:00:00.000Z');if(Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value)return value;
 }
 if(['TEXT','LINK'].includes(kind)&&typeof value==='string'&&value.trim()&&value.length<=1500&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)){
  const v=value.trim();
  if(kind==='TEXT')return v;
  try{if(!/^https:\/\//i.test(v)||/\s/.test(v))throw Error('Invalid link');const u=new URL(v);if(u.protocol==='https:'&&!u.username&&!u.password&&u.hostname)return v;}catch{}
 }
 throw invalid('Enter a valid '+({TEXT:'text',DECIMAL:'number',BOOLEAN:'yes or no result',DATE:'calendar date',LINK:'HTTPS link'}[kind]||'activity result')+'.');
}
// A required group means at least one alternative is complete. A named
// prerequisite is exact; skipped or blocked prerequisites never count.
function assess(d,updates,{assigneeId,afterRevision=-1}={}){
 const byKey=new Map(updates.map(u=>[u.activityKey,u]));
 const fresh=u=>u&&u.actorId===assigneeId&&u.taskRevision>afterRevision;
 const complete=new Set(),visiting=new Set();
 const byActivity=new Map(d.activities.map(a=>[a.key,a]));
 function done(key){
  if(complete.has(key))return true;
  const a=byActivity.get(key),u=byKey.get(key);
  if(!a||!fresh(u)||u.status!=='DONE'||visiting.has(key))return false;
  try{resultValue(a.outputKind,u.result,true);}catch{return false;}
  visiting.add(key);const ok=(a.dependsOn||[]).every(done);visiting.delete(key);
  if(ok)complete.add(key);return ok;
 }
 d.activities.forEach(a=>done(a.key));
 const requiredKeys=new Set(d.policy.completion?.requiredOutputKeys||[]);
 const required=d.activities.filter(a=>a.required||requiredKeys.has(a.key));
 const missing=new Set(),seen=new Set();
 // Explicit output keys are exact even inside an alternative group.
 for(const key of requiredKeys)if(!complete.has(key))missing.add(key);
 for(const a of required){
  if(!a.required)continue;
  const group=a.alternativeGroup;
  if(group){
   if(seen.has(group))continue;seen.add(group);
   if(!d.activities.some(b=>b.alternativeGroup===group&&complete.has(b.key)))missing.add(a.key);
  }else if(!complete.has(a.key))missing.add(a.key);
 }
 return {ready:required.length>0&&missing.size===0,missing:[...missing],done:[...complete],
  activities:d.activities.map(a=>{const u=byKey.get(a.key);return {key:a.key,revision:u?.revision||0,
   update:fresh(u)?u:null,waitingFor:(a.dependsOn||[]).filter(k=>!complete.has(k)),complete:complete.has(a.key)};})};
}
function assertReady(progress){if(!progress.ready)throw conflict('Complete all required activities and their prerequisites before submitting.');}
module.exports={MODE,KINDS,guided,validateDefinition,resultValue,assess,assertReady};
