import test from 'node:test';import assert from 'node:assert/strict';import {workspacePath,responsePayload,withReadDeadline} from './workspaceTransport.mjs';
test('clean routing preserves query and does not expose retained route groups',()=>{for(const path of ["/pems/core/status","/pems/r4/status","/pems/r5/buy-box/status","/pems/r6/oos-work/status","/pems/r7/asp/status","/pems/r8/coordination/status","/pems/r9/df/status","/pems/r10/po/status","/pems/r11/listing/status","/pems/r12/performance/status","/pems/r13/reports/status","/pems/r14/operations/status"])assert.equal(workspacePath(path+'?x=1',true),path.replace('/pems/','/tasks-workspace/')+'?x=1');for(const path of ['/pems/templates','/pems/instances','/pems/replacement/studio','/pems/r6/oos','/pems/r6/reconciliation','/pems/r15/cutover/archive','/pems/corex'])assert.equal(workspacePath(path,true),path);assert.equal(workspacePath('/pems/core/status',false),'/tasks-workspace/core/status');});
test('canonical HTTP success needs a valid response envelope',()=>{for(const body of [null,{},[],{success:true},{success:'true',data:[]}])assert.throws(()=>responsePayload('/pems/core/status',{ok:true,status:200},body),{code:'TASKS_INVALID_RESPONSE',status:502});assert.deepEqual(responsePayload('/tasks-workspace/core/status',{ok:true,status:200},{success:true,data:[]}),{success:true,data:[]});assert.throws(()=>responsePayload('/pems/core/status',{ok:false,status:403},{success:false,error:'Forbidden',code:'TASKS_FORBIDDEN'}),{code:'TASKS_FORBIDDEN',status:403});});

test('interactive deadline cancels a hung fetch and reports a retryable timeout',async()=>{
 let signal;
 await assert.rejects(withReadDeadline(s=>{signal=s;return new Promise(()=>{});},{timeoutMs:15}),{status:503,code:'TASKS_READ_TIMEOUT'});
 assert.equal(signal.aborted,true);
});
test('navigation cancellation is distinct from timeout and successful reads settle normally',async()=>{
 const parent=new AbortController();
 const pending=withReadDeadline(()=>new Promise(()=>{}),{signal:parent.signal,timeoutMs:10000});
 parent.abort(new Error('Navigated away'));
 await assert.rejects(pending,/Navigated away/);
 assert.equal(await withReadDeadline(async()=>42,{timeoutMs:1000}),42);
 let called=false;
 await assert.rejects(withReadDeadline(()=>{called=true;},{signal:parent.signal}),/Navigated away/);
 assert.equal(called,false);
});
