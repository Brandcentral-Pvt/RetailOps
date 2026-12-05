'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const cert=require('../services/tasks/r21Certification');
const {profiles}=require('../services/tasks/r14OperationsPolicy');
const {sameLegacyPopulation}=require('../services/tasks/r20Retirement');
const sha='a'.repeat(40);
const fixture=()=>({migrations:[...cert.MIGRATIONS],tables:[...new Set([...cert.GUARDS,...cert.INDEXES].map(x=>x[0]))],guards:cert.GUARDS.map(([table,name])=>({table,name,disabled:false})),indexes:cert.INDEXES.map(([table,name])=>({table,name,disabled:false,hypothetical:false})),profileKeys:profiles.map(p=>p.profileKey),coreReady:true});
test('required migration receipts, profiles, guard parents and indexes are checked',()=>{
 assert.equal(cert.MIGRATIONS.length,26);assert.equal(cert.schemaAssessment(fixture()).ready,true);
 for(const patch of [f=>f.migrations.pop(),f=>f.tables.pop(),f=>f.guards[0].disabled=true,f=>f.guards[0].table='Unrelated',f=>f.indexes[0].hypothetical=true,f=>f.indexes.pop(),f=>f.profileKeys.pop(),f=>f.profileKeys.push('FOREIGN_PROFILE'),f=>f.coreReady=false]){
  const f=fixture();patch(f);assert.equal(cert.schemaAssessment(f).ready,false);
 }
});
test('queue counts must be present and pending jobs block readiness',()=>{
 const q=cert.QUEUES.map(name=>({name,waiting:0,active:0,delayed:0,paused:0,failed:7}));
 assert.equal(cert.queueAssessment(q).ready,true);
 for(const value of [1,'2',null,undefined,'',false,-1,Infinity]){
  const changed=structuredClone(q);changed[0].waiting=value;assert.equal(cert.queueAssessment(changed).ready,false);
 }
 assert.equal(cert.queueAssessment(q.slice(1)).ready,false);
});
test('Redis count inspection closes the connection on success and failure',async()=>{
 const calls=[];
 const redis={on(){},async connect(){calls.push('connect');},async llen(key){calls.push(['llen',key]);return 0;},async zcard(key){calls.push(['zcard',key]);return 0;},disconnect(){calls.push('disconnect');}};
 const result=await cert.inspectQueues({env:{QUEUE_PREFIX:'fixture'},makeRedis:()=>redis});
 assert.equal(result.ready,true);assert.equal(calls.filter(Array.isArray).length,10);assert.equal(calls.at(-1),'disconnect');
 redis.llen=async()=>{throw Error('fixture failure');};
 assert.equal((await cert.inspectQueues({makeRedis:()=>redis})).ready,false);assert.equal(calls.at(-1),'disconnect');
});
test('feature flags do not establish actual provider availability',()=>{
 assert.equal(cert.providerAssessment({installed:false,adapterKey:null},true).ready,false);
 assert.equal(cert.providerAssessment({installed:true,adapterKey:'reviewed'},false).ready,false);
 assert.equal(cert.providerAssessment({installed:true,adapterKey:'reviewed'},true).ready,true);
 assert.equal(cert.featureAssessment(Object.fromEntries(cert.FLAGS.map(k=>[k,'true']))).ready,true);
 assert.equal(cert.featureAssessment({}).ready,false);
 const current=Object.fromEntries(cert.FLAGS.filter(k=>k!=='TASKS_R14_OPERATIONS_ENABLED').map(k=>[k,'true']));
 assert.equal(cert.featureAssessment(current).ready,true);
 assert.equal(cert.featureAssessment({...current,TASKS_R14_OPERATIONS_ENABLED:'false'}).ready,false);
 assert.equal(cert.revisionAssessment({expected:sha,actual:sha,clean:true}).ready,true);
 assert.equal(cert.revisionAssessment({expected:sha,actual:sha,clean:false}).ready,false);
});
test('archive identity drift blocks retirement; canonical changes do not',()=>{
 const row={total:3,unresolved:0,digest:'a'.repeat(64)};
 const before={legacyPems:row,Tasks:row,Actions:row,canonicalPems:row};
 assert.equal(sameLegacyPopulation(before,{...before,canonicalPems:{...row,total:7}}),true);
 assert.equal(sameLegacyPopulation(before,{...before,Tasks:{...row,total:4}}),false);
 assert.equal(sameLegacyPopulation(before,{...before,legacyPems:{...row,digest:'b'.repeat(64)}}),false);
 assert.equal(sameLegacyPopulation(before,undefined),false);
});
test('even a successful machine inspection does not establish operator certification',async()=>{
 const env=Object.fromEntries(cert.FLAGS.map(k=>[k,'true']));
 const good=async()=>({ready:true});
 const dependencies={database:{},runtime:async()=>({ready:true,mode:'OPEN',epoch:1}),schema:good,archive:good,queues:good,buyBoxProvider:()=>({installed:true,adapterKey:'fixture-r5'}),stockProvider:()=>({installed:true,adapterKey:'fixture-r6'}),evidenceScan:async()=>true};
 const input={env,revision:{expected:sha,actual:sha,clean:true},cleanBuild:{ready:true},dependencies};
 const report=await cert.inspect(input);assert.equal(report.machineReady,true);assert.equal(report.certified,false);
 const blocked=await cert.inspect({...input,dependencies:{...dependencies,buyBoxProvider:()=>({installed:false}),schema:async()=>{throw Error('fixture failure');}}});
 assert.deepEqual(blocked.blockers,['schema','buyBoxProvider']);assert.equal(blocked.certified,false);
});
