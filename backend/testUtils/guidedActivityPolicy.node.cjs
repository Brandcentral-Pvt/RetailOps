'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const p=require('../services/tasks/guidedActivityPolicy');
const a=(key,other={})=>({key,required:true,outputKind:'TEXT',dependsOn:[],...other});
const d={profileKey:'MANAGEMENT_REQUEST',activityExecution:p.MODE,policy:{},activities:[a('first'),a('second',{dependsOn:['first']}),a('alternate1',{alternativeGroup:'group'}),a('alternate2',{alternativeGroup:'group',required:false})]};
const u=(key,other={})=>({activityKey:key,revision:1,actorId:'worker',taskRevision:3,status:'DONE',result:'Saved result',...other});
const evaluate=(updates,opts={})=>p.assess(d,updates,{assigneeId:'worker',...opts});
test('required results, exact dependencies and alternatives govern submission',()=>{
 assert.equal(evaluate([u('second'),u('alternate2')]).ready,false);
 assert.equal(evaluate([u('first'),u('second'),u('alternate2')]).ready,true);
 assert.equal(evaluate([u('first',{status:'BLOCKED'}),u('second'),u('alternate2')]).ready,false);
 assert.throws(()=>p.assertReady(evaluate([])),{status:409});
});
test('other employee updates and prior rework reports cannot satisfy submission',()=>{
 const updates=[u('first',{actorId:'other'}),u('second'),u('alternate2')];
 assert.equal(evaluate(updates).ready,false);
 assert.equal(evaluate(updates).activities[0].update,null);
 assert.equal(evaluate([u('first'),u('second'),u('alternate2')],{afterRevision:3}).ready,false);
});
test('typed results preserve false and zero, reject invalid dates and unsafe URLs',()=>{
 assert.equal(p.resultValue('BOOLEAN',false,true),false);
 assert.equal(p.resultValue('DECIMAL',0,true),0);
 assert.equal(p.resultValue('DATE','2024-02-29',true),'2024-02-29');
 assert.equal(p.resultValue('LINK','https://example.com/work',true),'https://example.com/work');
 for(const [k,v] of [['BOOLEAN','false'],['DECIMAL',Infinity],['DATE','2026-02-30'],['LINK','javascript:alert(1)'],['LINK','https://user:password@example.com'],['TEXT',null]])assert.throws(()=>p.resultValue(k,v,true));
});
test('only guided general work with explicit valid types is admitted',()=>{
 assert.doesNotThrow(()=>p.validateDefinition(d));
 assert.throws(()=>p.validateDefinition({...d,profileKey:'BUY_BOX_RECOVERY'}));
 assert.throws(()=>p.validateDefinition({...d,activities:[a('file',{outputKind:'EVIDENCE'})]}));
 assert.throws(()=>p.validateDefinition({...d,policy:{evidence:{minimumCount:6}}}));
});

test('explicit required outputs cannot be replaced by an alternative activity',()=>{
 const result=p.assess({...d,policy:{completion:{requiredOutputKeys:['alternate1']}}},[u('first'),u('second'),u('alternate2')],{assigneeId:'worker'});
 assert.equal(result.ready,false);assert.ok(result.missing.includes('alternate1'));
});
