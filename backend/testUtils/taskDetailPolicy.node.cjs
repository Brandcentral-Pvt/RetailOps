'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {activityUpdate,project}=require('../services/tasks/taskDetailService');
const definition={activities:[{key:'ROW_21',title:'Buy Box analysis',required:true},{key:'ROW_22',title:'Optional check',required:false}]};
const input={activityKey:'ROW_21',status:'DONE',note:'Checked the exact seller.',taskRevision:2};
test('only pinned activities, explicit allowed statuses and meaningful notes can be recorded',()=>{
 assert.deepEqual(activityUpdate(input,definition),input);
 for(const patch of [{activityKey:'unknown'},{status:'SKIPPED'},{note:''},{taskRevision:-1},{status:'APPROVED'}])assert.throws(()=>activityUpdate({...input,...patch},definition));
 assert.equal(activityUpdate({...input,activityKey:'ROW_22',status:'SKIPPED'},definition).status,'SKIPPED');
});
test('activity projection preserves order and rejects foreign or duplicate updates',()=>{
 const u={activityKey:'ROW_22',versionId:'v1',status:'DONE'};
 assert.deepEqual(project({ReplacementVersionId:'v1'},definition,[u]).map(a=>a.update),[null,u]);
 assert.throws(()=>project({ReplacementVersionId:'v1'},definition,[{...u,versionId:'v2'}]));
 assert.throws(()=>project({ReplacementVersionId:'v1'},definition,[u,u]));
});
