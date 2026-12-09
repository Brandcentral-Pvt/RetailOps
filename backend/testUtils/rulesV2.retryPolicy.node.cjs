'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {delay,repairCode}=require('../services/rulesV2/retryPolicy');
test('repairable infrastructure faults are terminal while connection loss remains eligible',()=>{
  assert.equal(repairCode({cause:{code:'ELOGIN'}}),'RULES_DATABASE_LOGIN_REJECTED');
  assert.equal(repairCode({cause:{code:'ECONNRESET'}}),null);
  assert.equal(repairCode({code:'TASKS_RETIRED'}),'RULES_TASKS_RETIRED');
  assert.equal(delay(1,()=>0),30);assert.equal(delay(2,()=>0),60);assert.ok(delay(50,()=>0.999)<600);
});
