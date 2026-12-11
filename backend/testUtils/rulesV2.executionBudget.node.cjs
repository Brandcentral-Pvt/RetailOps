'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {withExecutionBudget}=require('../services/rulesV2/executionBudget');
test('budget cancels the active SQL request, waits for settlement, and restores the transaction',async()=>{
 let cancelled=false,settled=false;
 const request={query(){return new Promise((_resolve,reject)=>{
   request.cancel=()=>{cancelled=true;setTimeout(()=>{settled=true;reject(new Error('SQL cancelled'));},5);};
 });}};
 const tx={request(){return request;}},original=tx.request;
 await assert.rejects(withExecutionBudget(tx,async transaction=>{
   assert.equal(transaction,tx);
   return transaction.request().query('SELECT blocked');
 },{timeoutMs:15}),{code:'RULES_RUN_TIMEOUT'});
 assert.equal(cancelled,true);assert.equal(settled,true);assert.equal(tx.request,original);
});
test('successful execution preserves results, and a budget failure cannot reach a later request',async()=>{
 let now=0,queries=0;
 const tx={request(){return {query:async()=>{queries++;return 42;}};}};
 assert.equal(await withExecutionBudget(tx,(transaction,check)=>{
   assert.equal(transaction,tx);check();return transaction.request().query('SELECT 42');
 },{timeoutMs:100,clock:()=>now}),42);
 await assert.rejects(withExecutionBudget(tx,async transaction=>{
   now=101;await transaction.request().query('SELECT never');
 },{timeoutMs:100,clock:()=>now}),{code:'RULES_RUN_TIMEOUT'});
 assert.equal(queries,1);
});

test('budget passes the exact transaction even when the store uses in-memory state',async()=>{
 const tx={runs:new Map([['run-1',{status:'RUNNING'}]])};
 const original=tx.runs;
 const result=await withExecutionBudget(tx,(transaction,check)=>{
   assert.equal(transaction,tx);assert.equal(transaction.runs,original);check();
   return transaction.runs.get('run-1');
 });
 assert.deepEqual(result,{status:'RUNNING'});
 assert.equal(tx.request,undefined);
});
