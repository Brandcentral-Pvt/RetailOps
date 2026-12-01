'use strict';

// Pure execution projection. This module does not mutate task state.
// Only completed, currently visible, valid upstream output can drive a condition.
const {validateWorkflowDefinition,validateActivityOutput,resolveActivityVisibility}=require('./templateWorkflow');
const conflict=message=>Object.assign(new Error(message),{code:'TASK_EXECUTION_STATE_INVALID',status:409});
const invalid=(message,validation)=>Object.assign(new Error(message),{code:'TASK_EXECUTION_INPUT_INVALID',status:400,validation});
function validateReplacementConditions(workflow){
  const prior=new Map();
  const matches=(f,v)=>f.type==='boolean'?typeof v==='boolean':f.type==='number'?typeof v==='number'&&Number.isFinite(v):f.type==='select'?typeof v==='string'&&f.options.includes(v):typeof v==='string';
  for(const p of workflow.phases)for(const a of p.activities){
    if(a.visibleWhen){
      const c=a.visibleWhen,f=prior.get(c.field);
      if(!f||!f.required||!f.activityRequired)throw invalid('Conditions must reference a required field of an earlier required activity.');
      if(c.operator!=='truthy'&&!(c.operator==='in'?c.value.every(v=>matches(f,v)):matches(f,c.value)))throw invalid('Condition values must match the referenced field type.');
    }
    for(const field of a.fields)prior.set(a.key+'.'+field.key,{...field,activityRequired:a.required});
  }
}
function snapshotWorkflow(snapshot){
  let parsed;
  try{parsed=typeof snapshot==='string'?JSON.parse(snapshot):snapshot;}catch{throw conflict('Pinned task snapshot is malformed.');}
  if(!parsed||!['STANDARD_V1','GUIDED_V1','BUY_BOX_V1'].includes(parsed.viewKey)||parsed.schemaVersion!=='2.0'||!Number.isInteger(parsed.definitionVersion)||parsed.definitionVersion<1)throw conflict('Pinned task view identity is invalid.');
  const validation=validateWorkflowDefinition(parsed.workflow);
  if(!validation.ok)throw conflict('Pinned workflow definition is invalid.');
  validateReplacementConditions(parsed.workflow);
  if(parsed.viewKey==='BUY_BOX_V1')require('./replacementBuyBoxContract').policy(parsed.buyBox);
  return parsed;
}
function parseOutput(value){
  if(value==null||value==='')return null;
  let out;
  try{out=typeof value==='string'?JSON.parse(value):value;}catch{throw conflict('Stored activity output is malformed.');}
  if(!out||typeof out!=='object'||Array.isArray(out))throw conflict('Stored activity output is invalid.');
  return out;
}
function projectExecution(snapshot,rows){
  const {workflow,viewKey,definitionVersion}=snapshotWorkflow(snapshot);
  if(!Array.isArray(rows))throw conflict('Activity rows are missing.');
  const byKey=new Map();
  const ids=new Set();
  for(const r of rows){
    if(!r.Id||!r.WorkflowActivityKey||byKey.has(r.WorkflowActivityKey)||ids.has(r.Id))throw conflict('Duplicate or missing activity identity.');
    byKey.set(r.WorkflowActivityKey,r);ids.add(r.Id);
  }
  if(byKey.size!==workflow.phases.reduce((n,p)=>n+p.activities.length,0))throw conflict('Persisted activities do not match pinned definition.');
  const completedOutputs=Object.create(null),states=new Map();
  const phases=workflow.phases.map(phase=>{
    const activities=phase.activities.map(def=>{
      const r=byKey.get(def.key);
      if(!r||r.ActivityType!==def.type||r.WorkflowPhaseKey!==phase.key)throw conflict('Persisted activity does not match its pinned phase and type.');
      const output=parseOutput(r.OutputJson),revision=Number(r.OutputRevision??0),evidenceCount=Number(r.EvidenceCount??0);
      if(!Number.isSafeInteger(revision)||revision<0||!Number.isSafeInteger(evidenceCount)||evidenceCount<0)throw conflict('Stored activity counters are invalid.');
      const prerequisite=def.visibleWhen?.field.split('.')[0];
      let visibility='VISIBLE';
      if(prerequisite){
        const dependency=states.get(prerequisite);
        if(!dependency)throw conflict('Missing earlier dependency.');
        if(dependency.visibility==='SKIPPED')visibility='SKIPPED';
        else if(!dependency.completed)visibility='WAITING';
        else visibility=resolveActivityVisibility(def,completedOutputs)==='HIDDEN'?'SKIPPED':resolveActivityVisibility(def,completedOutputs);
      }
      const validation=output===null?{ok:false,errors:[]} : validateActivityOutput(def,output,evidenceCount);
      const completed=visibility==='VISIBLE'&&Boolean(r.IsCompleted)&&validation.ok;
      const requiresReopen=Boolean(r.IsCompleted)&&!completed;
      const a={...def,activityId:r.Id,visibility,completed,requiresReopen,revision,evidenceCount,output:visibility==='VISIBLE'?output:null};
      states.set(def.key,a);
      if(completed)completedOutputs[def.key]=output;
      return a;
    });
    const required=activities.filter(a=>a.required&&a.visibility!=='SKIPPED');
    const pending=required.filter(a=>!a.completed).length;
    const ready=pending===0&&activities.every(a=>!a.requiresReopen)&&
      (required.length>0||activities.every(a=>a.visibility==='SKIPPED'||a.completed));
    return {key:phase.key,title:phase.title,description:phase.description||'',activities,ready};
  });
  const all=phases.flatMap(p=>p.activities);
  const required=all.filter(a=>a.required&&a.visibility!=='SKIPPED');
  const completed=required.filter(a=>a.completed).length;
  const skipped=all.filter(a=>a.visibility==='SKIPPED').length;
  const waiting=all.filter(a=>a.visibility==='WAITING').length;
  const reopen=all.filter(a=>a.requiresReopen).length;
  const ready=phases.every(p=>p.ready)&&waiting===0&&reopen===0;
  return {viewKey,definitionVersion,phases,progress:{required:required.length,completed,skipped,waiting,reopen,percent:required.length?Math.round(completed*100/required.length):0,readyForSubmission:ready}};
}
function assertRevision(a,expectedRevision){
  if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0)throw invalid('Provide a non-negative activity revision.');
  if(a.revision!==expectedRevision)throw Object.assign(new Error('Activity revision changed. Refresh before editing.'),{code:'TASK_EXECUTION_REVISION_CONFLICT',status:409});
}
function dependents(plan,key){
  const affected=new Set([key]);
  for(const a of plan.phases.flatMap(p=>p.activities)){
    const dependency=a.visibleWhen?.field.split('.')[0];
    if(dependency&&affected.has(dependency))affected.add(a.key);
  }
  affected.delete(key);
  return [...affected];
}
// Return a proposed transaction write-set, never apply it. Completing a step
// does not save new inputs; changing a saved output requires explicit reopen.
function planActivityCommand(plan,{activityId,expectedRevision,command,output}){
  const all=plan.phases.flatMap(p=>p.activities),a=all.find(x=>x.activityId===activityId);
  if(!a)throw Object.assign(new Error('Activity not found on task.'),{code:'TASK_EXECUTION_ACTIVITY_NOT_FOUND',status:404});
  assertRevision(a,expectedRevision);
  if(a.visibility!=='VISIBLE')throw conflict('Activity is not currently visible.');
  if(command==='SAVE'){
    if(a.completed||a.requiresReopen)throw conflict('Reopen the activity before editing.');
    const validation=validateActivityOutput(a,output,0,{requireEvidence:false});
    if(!validation.ok)throw invalid('Activity output is invalid.',validation);
    return {activityId,expectedRevision,output,complete:false,reopenKeys:dependents(plan,a.key)};
  }
  if(command==='COMPLETE'){
    if(a.requiresReopen)throw conflict('Reopen the inconsistent activity before completing.');
    if(a.completed)return {activityId,expectedRevision,alreadyCompleted:true};
    if(a.output===null)throw invalid('Save the activity output first.');
    const validation=validateActivityOutput(a,a.output,a.evidenceCount);
    if(!validation.ok)throw invalid('Required input or linked evidence is missing.',validation);
    return {activityId,expectedRevision,complete:true,reopenKeys:[]};
  }
  if(command==='REOPEN')return {activityId,expectedRevision,complete:false,reopenKeys:dependents(plan,a.key)};
  throw invalid('Unsupported activity command.');
}
module.exports={snapshotWorkflow,projectExecution,planActivityCommand,validateReplacementConditions};
