'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {transitionInput,assess,hash}=require('../services/tasks/r15CutoverService');
const legacy=require('../services/legacyTaskAdmission');
const {profiles}=require('../services/tasks/r14OperationsPolicy');
const refs={revision:'a'.repeat(40),ciRun:'fixture-ci',backupRestore:'fixture-restore',rollbackRehearsal:'fixture-rollback',operationsApproval:'fixture-approval',scopeReconciliation:'fixture-reconciliation',sourceAcceptance:'fixture-source',buyBoxLiveProof:'fixture-proof-reference',schedulerDrain:'fixture-drain',historyAcceptance:'fixture-history'};
const state={mode:'PAUSED',epoch:2,installed:true};
const manifest={control:state,runtime:{mode:'OPEN',epoch:0},groups:{},openLegacy:0,guardsReady:true,allProfilesPresent:true};
const env={TASKS_R14_OPERATIONS_ENABLED:'true',...Object.fromEntries(profiles.map(p=>[p.flag,'true']))};
const req=(m=manifest,mode='ARCHIVED',more={})=>({mode,epoch:m.control.epoch,manifestHash:hash(m),actor:'fixture-operator',reason:'Reviewed fixture release',evidence:refs,...more});
test('all release references are explicit, exact SHA and digest are required',()=>{
 assert.equal(transitionInput(req()).mode,'ARCHIVED');
 assert.throws(()=>transitionInput(req(manifest,'ARCHIVED',{evidence:{...refs,buyBoxLiveProof:''}})),/Missing reviewed reference/);
 assert.throws(()=>transitionInput(req(manifest,'ARCHIVED',{manifestHash:'fake'})),/Exact inspected/);
 assert.throws(()=>transitionInput(req(manifest,'ARCHIVED',{evidence:{...refs,revision:'main-branch'}})),/Exact deployed/);
});
test('archive requires pause, current revision, zero unresolved work and enabled profiles',()=>{
 assert.equal(assess(state,manifest,req(),env),true);
 assert.throws(()=>assess(state,manifest,req(manifest,'ARCHIVED',{epoch:1}),env),/stale/);
 const open={...manifest,openLegacy:1};assert.throws(()=>assess(state,open,req(open),env),/Unresolved/);
 assert.throws(()=>assess(state,manifest,req(),{}),/enabled/);
 const retired={...manifest,runtime:{mode:'RETIRED',epoch:2}};assert.throws(()=>assess(state,retired,req(retired),env),/OPEN/);
 assert.throws(()=>assess({...state,mode:'COMPATIBLE'},manifest,req(),env),/Invalid transition/);
});
test('reconciliation manifest drift and unsafe direct rollback are refused',()=>{
 assert.throws(()=>assess(state,{...manifest,openLegacy:2},req(),env),/Reconciliation changed/);
 const archived={...manifest,control:{mode:'ARCHIVED',epoch:3,installed:true}};
 assert.throws(()=>assess(archived.control,archived,req(archived,'COMPATIBLE'),env),/Invalid transition/);
 assert.equal(assess(archived.control,archived,req(archived,'PAUSED'),env),true);
});
const db=(mode,epoch)=>({request:()=>({query:async()=>({recordset:[{mode,epoch}]})})});
test('legacy state preserves compatibility and fails closed when missing after migration',async()=>{
 assert.equal((await legacy.current(db('PRE_MIGRATION',0))).installed,false);
 await assert.rejects(legacy.current(db('PRE_MIGRATION',0),{required:true}),/unavailable/);
 await assert.rejects(legacy.current(db('MISSING',0)),/unavailable/);
 assert.equal((await legacy.assertAllowed(db('COMPATIBLE',0))).mode,'COMPATIBLE');
});
test('pause blocks admission but preserves drain writes; archive blocks writes and stale delivery',async()=>{
 await assert.rejects(legacy.assertAllowed(db('PAUSED',1)),e=>e.status===409);
 assert.equal((await legacy.assertWrite(db('PAUSED',1))).mode,'PAUSED');
 await assert.rejects(legacy.assertWrite(db('ARCHIVED',2)),e=>e.status===410);
 await assert.rejects(legacy.assertDelivery(db('COMPATIBLE',3),{expectedEpoch:1}),e=>e.code==='TASKS_JOB_STALE');
 await assert.rejects(legacy.assertDelivery(db('COMPATIBLE',3),{requireEpoch:true}),e=>e.code==='TASKS_JOB_STALE');
 assert.equal((await legacy.assertDelivery(db('COMPATIBLE',0),{requireEpoch:true})).epoch,0);
});

test('pause requires retention guards before legacy reconciliation begins',()=>{
 const compatible={...manifest,control:{mode:'COMPATIBLE',epoch:0,installed:true},guardsReady:false};
 assert.throws(()=>assess(compatible.control,compatible,req(compatible,'PAUSED'),env),/retention guards/);
 const ready={...compatible,guardsReady:true};
 assert.equal(assess(ready.control,ready,req(ready,'PAUSED'),env),true);
});
