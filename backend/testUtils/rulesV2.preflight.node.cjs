'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {makePreflight}=require('../services/rulesV2/taskPreflight');
const ok=async()=>{},denied=Object.assign(Error(),{status:403});
function fixture(overrides){return makePreflight({readDb:{transaction:f=>f({})},authorize:async()=>({Id:'operator'}),loadRule:async()=>({r:{State:'ACTIVE'},published:{version:3,config:{action:'CREATE_TASK',sellerScope:'ALL_ASSIGNED',task:{}}}}),portfolio:ok,ready:ok,admissionState:ok,planAssigned:async()=>({routes:[{}],skippedSellers:[{}]}),binding:async()=>null,...overrides})({actorId:'operator',ruleId:'r'});}
test('manual readiness distinguishes partial seller coverage and a missing automatic trigger from blocked intake',async()=>{
  const report=await fixture({});assert.equal(report.eligible,true);assert.deepEqual(report.checks.map(c=>c.area),['Seller routing','Automatic trigger']);
  const blocked=await fixture({admissionState:async()=>{throw Object.assign(Error('private detail'),{status:410});}});
  assert.equal(blocked.eligible,false);assert.ok(!JSON.stringify(blocked).includes('private detail'));
});
test('a revoked grant never produces a readiness report',async()=>{
  await assert.rejects(fixture({portfolio:async()=>{throw denied;}}),{status:403});
});
