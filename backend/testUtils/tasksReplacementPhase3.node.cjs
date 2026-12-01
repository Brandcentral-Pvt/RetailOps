'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {projectExecution,planActivityCommand}=require('../services/pems/replacementExecutionPlan');
const activity=(key,field,condition)=>({key,title:key,instructions:'Record an observation.',type:'FORM_INPUT',required:true,evidenceRequired:false,validatorKey:'FIELDS_VALID',fields:[field],...(condition?{visibleWhen:condition}:{})});
const bool={key:'lost',label:'Lost',type:'boolean',required:true};
const text={key:'reason',label:'Reason',type:'text',required:true};
const one=activity('inspect',bool),two=activity('investigate',text,{field:'inspect.lost',operator:'equals',value:true}),three=activity('followup',text,{field:'investigate.reason',operator:'truthy',value:true});
const snapshot={viewKey:'GUIDED_V1',schemaVersion:'2.0',definitionVersion:1,workflow:{schemaVersion:'2.0',phases:[{key:'check',title:'Check',activities:[one,two,three]}]}};
const row=(a,output=null,done=false,evidence=0)=>({Id:'id_'+a.key,WorkflowActivityKey:a.key,WorkflowPhaseKey:'check',ActivityType:a.type,OutputJson:output===null?null:JSON.stringify(output),OutputRevision:0,IsCompleted:done,EvidenceCount:evidence});
const project=(a,b,c)=>projectExecution(snapshot,[a,b,c]);
test('uncompleted upstream output never unlocks descendants',()=>{
  const p=project(row(one,{lost:true}),row(two),row(three));
  assert.deepEqual(p.phases[0].activities.map(a=>a.visibility),['VISIBLE','WAITING','WAITING']);
  assert.equal(p.progress.completed,0);assert.equal(p.progress.readyForSubmission,false);
});
test('valid completed false result skips its descendants without pretending they were completed',()=>{
  const p=project(row(one,{lost:false},true),row(two),row(three));
  assert.deepEqual(p.phases[0].activities.map(a=>a.visibility),['VISIBLE','SKIPPED','SKIPPED']);
  assert.equal(p.progress.completed,1);assert.equal(p.progress.skipped,2);assert.equal(p.progress.readyForSubmission,true);
});
test('true result requires investigation and follow-up',()=>{
  const p=project(row(one,{lost:true},true),row(two,{reason:'inventory'},true),row(three));
  assert.equal(p.progress.required,3);assert.equal(p.progress.completed,2);assert.equal(p.progress.readyForSubmission,false);
});
test('stored invalid completion cannot unlock conditions and must reopen',()=>{
  const p=project(row(one,{lost:'false'},true),row(two,{reason:'old'},true),row(three));
  assert.equal(p.progress.completed,0);assert.equal(p.progress.reopen,2);assert.equal(p.progress.readyForSubmission,false);
});
test('save, complete and reopen are separate commands with revision and evidence checks',()=>{
  const p=project(row(one),row(two),row(three));
  assert.throws(()=>planActivityCommand(p,{activityId:'id_inspect',expectedRevision:1,command:'SAVE',output:{lost:true}}),{code:'TASK_EXECUTION_REVISION_CONFLICT'});
  const change=planActivityCommand(p,{activityId:'id_inspect',expectedRevision:0,command:'SAVE',output:{lost:false}});
  assert.equal(change.complete,false);assert.deepEqual(change.reopenKeys,['investigate','followup']);
  assert.throws(()=>planActivityCommand(p,{activityId:'id_investigate',expectedRevision:0,command:'SAVE',output:{reason:'x'}}));
  assert.throws(()=>planActivityCommand(p,{activityId:'foreign',expectedRevision:0,command:'COMPLETE'}),{status:404});
  assert.throws(()=>planActivityCommand(p,{activityId:'id_inspect',expectedRevision:0,command:'COMPLETE'}));
  const saved=project(row(one,{lost:false}),row(two),row(three));
  assert.equal(planActivityCommand(saved,{activityId:'id_inspect',expectedRevision:0,command:'COMPLETE'}).complete,true);
  const proof={...one,evidenceRequired:true};
  const s={...snapshot,workflow:{...snapshot.workflow,phases:[{key:'check',title:'Check',activities:[proof]}]}};
  const missing=projectExecution(s,[row(proof,{lost:false},false,0)]);
  assert.throws(()=>planActivityCommand(missing,{activityId:'id_inspect',expectedRevision:0,command:'COMPLETE'}),{status:400});
  const attached=projectExecution(s,[row(proof,{lost:false},false,1)]);
  assert.equal(planActivityCommand(attached,{activityId:'id_inspect',expectedRevision:0,command:'COMPLETE'}).complete,true);
});
test('reopen produces transitive downstream invalidation plan',()=>{
  const p=project(row(one,{lost:true},true),row(two,{reason:'old'},true),row(three,{reason:'old'},true));
  assert.deepEqual(planActivityCommand(p,{activityId:'id_inspect',expectedRevision:0,command:'REOPEN'}).reopenKeys,['investigate','followup']);
});
test('missing, duplicate, wrong phase and wrong type rows fail closed',()=>{
  for(const rows of [[row(one)],[row(one),row(two),row(two)],[row(one),{...row(two),WorkflowPhaseKey:'foreign'},row(three)],[row(one),{...row(two),ActivityType:'CHECKLIST'},row(three)]])assert.throws(()=>projectExecution(snapshot,rows),{code:'TASK_EXECUTION_STATE_INVALID'});
});
