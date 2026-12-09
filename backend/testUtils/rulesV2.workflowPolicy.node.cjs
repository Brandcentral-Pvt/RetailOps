'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const policy=require('../services/tasks/ruleWorkflowPolicy');
const {PROFILE_LIST}=require('../services/tasks/profileRegistry');
const {sources}=require('../services/rulesV2/sources/registry');
const {exactCandidates,ruleScope}=require('../services/tasks/ruleTaskScope');
test('all fourteen workflows have an explicit product-match compatibility decision',()=>{
 assert.equal(PROFILE_LIST.length,14);
 assert.equal(policy.supported.length,6);
 assert.equal(Object.keys(policy.blocked).length,8);
 for(const source of sources){
   const matrix=policy.workflowMatrix(source.key);
   assert.equal(matrix.length,14);
   assert.equal(new Set(matrix.map(row=>row.profileKey)).size,14);
   for(const row of matrix){
     const prepared={profileKey:row.profileKey,versionId:'v1'};
     const config={source:source.key,baselineVersionId:'v1'};
     if(row.eligible)assert.doesNotThrow(()=>policy.assertProfile(config,prepared));
     else {assert.ok(row.reason);assert.throws(()=>policy.assertProfile(config,prepared),{code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});}
   }
 }
 assert.deepEqual(policy.profilesForSource('CATALOG_INVENTORY_QUALITY'),['MANAGEMENT_REQUEST','OOS_REPLENISHMENT','LISTING_MANUAL','LISTING_BULK']);
 assert.throws(()=>policy.assertProfile({source:'ACCOUNTING_PRICING',baselineVersionId:'v2'},{profileKey:'ASP_RECONCILIATION',versionId:'v1'}),{status:409});
 assert.deepEqual(policy.batchLimits('LISTING_MANUAL'),{items:10,sellers:1});
 assert.deepEqual(policy.batchLimits('OOS_REPLENISHMENT'),{items:200,sellers:20});
});
test('native evidence cannot admit missing, duplicate, foreign, or changed approved identities',()=>{
 const pin={catalogId:'a1',sellerId:'s1',asin:'B000000001',approvedBaselineId:'base1'};
 const candidate={...pin,baselineId:'base1'};
 assert.deepEqual(exactCandidates([pin],[candidate],{baseline:true}),[candidate]);
 for(const rows of [[],[candidate,candidate],[{...candidate,sellerId:'s2'}],[{...candidate,asin:'B000000002'}],[{...candidate,baselineId:'base2'}]])
   assert.throws(()=>exactCandidates([pin],rows,{baseline:true}),{code:'RULES_TASK_SCOPE_CHANGED'});
 const args={ruleId:'r1',runId:'run1',versionId:'v1',sellerId:'s1',items:[{...pin,verdict:'MATCHED',evidence:{approvedBaselineId:'base1'}}]};
 const scope=ruleScope(args);
 assert.equal(scope.catalog[0].approvedBaselineId,'base1');
 assert.notEqual(scope.requestId,ruleScope({...args,items:[{...args.items[0],evidence:{approvedBaselineId:'base2'}}]}).requestId);
});
