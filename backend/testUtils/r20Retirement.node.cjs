'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const retirement=require('../services/tasks/r20Retirement'),{hash}=require('../services/tasks/r15CutoverService'),{profiles}=require('../services/tasks/r14OperationsPolicy');
const env={TASKS_R20_LEGACY_RETIRED:'true',TASKS_R14_OPERATIONS_ENABLED:'true',TASKS_R18_RECURRENCE_ENABLED:'true',...Object.fromEntries(profiles.map(p=>[p.flag,'true']))};
const manifest={control:{mode:'ARCHIVED',epoch:2,installed:true},runtime:{mode:'OPEN',epoch:0},openLegacy:0,guardsReady:true,allProfilesPresent:true};
function fixture(){
 const before={...structuredClone(manifest),control:{mode:'PAUSED',epoch:1,installed:true}};
 const evidence={revision:'a'.repeat(40),ciRun:'reviewed CI reference',backupRestore:'reviewed restore',rollbackRehearsal:'reviewed rollback',operationsApproval:'reviewed approvals',scopeReconciliation:'reviewed scope',sourceAcceptance:'reviewed source',buyBoxLiveProof:'reviewed Buy Box proof reference',schedulerDrain:'reviewed drain',historyAcceptance:'reviewed history'};
 return {manifest:structuredClone(manifest),receipt:{Epoch:2,FromMode:'PAUSED',ToMode:'ARCHIVED',Actor:'fixture-operator',ManifestHash:hash(before),ManifestJson:JSON.stringify(before),EvidenceJson:JSON.stringify(evidence)},guardedScheduleRepair:true,env:{...env}};
}
test('retirement does not activate by default and requires the explicit verified archive state',async()=>{
 const no=await retirement.assertStartup({env:{},probe:async()=>{throw Error('must not probe');}});assert.deepEqual(no,{enabled:false});
 const f=fixture();assert.deepEqual(retirement.assess(f),{ready:true,blockers:[],mode:'ARCHIVED',epoch:2,operatorEvidenceOnly:true});
 assert.equal((await retirement.assertStartup({env,probe:async()=>retirement.assess(f)})).enabled,true);
 for(const patch of [{control:{...manifest.control,mode:'PAUSED'}},{openLegacy:1},{guardsReady:false},{allProfilesPresent:false},{runtime:{mode:'DRAINING',epoch:1}}]){
  const f=fixture();Object.assign(f.manifest,patch);assert.equal(retirement.assess(f).ready,false);
 }
 await assert.rejects(retirement.assertStartup({env,probe:async()=>({ready:false,blockers:['R15_ARCHIVE_REQUIRED']})}),{code:'TASKS_R20_NOT_READY',status:503});
});
test('missing feature, stale release receipt, changed manifest, incomplete evidence or missing schedule guards prevent startup',()=>{
 for(const change of [
  f=>delete f.env.TASKS_R18_RECURRENCE_ENABLED,
  f=>delete f.env[profiles[0].flag],
  f=>f.guardedScheduleRepair=false,
  f=>f.receipt.Epoch=1,
  f=>f.receipt.ManifestHash='0'.repeat(64),
  f=>f.receipt.ManifestJson='{}',
  f=>{const evidence=JSON.parse(f.receipt.EvidenceJson);delete evidence.buyBoxLiveProof;f.receipt.EvidenceJson=JSON.stringify(evidence);},
  f=>f.receipt=null
 ]){const f=fixture();change(f);assert.equal(retirement.assess(f).ready,false);}
});
test('retirement preflight never fabricates a ready state on unavailable database or a changing control epoch',async()=>{
 const f=fixture();const sql={Int:0};
 const db={sql,getPool:async()=>({request:()=>({input(){return this;},async query(){return {recordsets:[[f.receipt],[{ready:1}],[{mode:'PAUSED',epoch:3}]]};}})})};
 const r=await retirement.inspect({...db,inspectCutover:async()=>({manifest:f.manifest}),env});
 assert.equal(r.ready,false);
 const down=await retirement.inspect({...db,inspectCutover:async()=>{throw Error('private SQL details');},env});
 assert.deepEqual(down.blockers,['RETIREMENT_PREFLIGHT_UNAVAILABLE']);assert.equal(JSON.stringify(down).includes('private SQL'),false);
});
