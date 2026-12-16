import {test} from 'node:test';
import assert from 'node:assert/strict';
import {migrationFilters,migrationLink,differenceCount,executionLabel,migrationReviewKey} from './legacyMigrationModel.mjs';

test('archive search and status persist through pagination, detail and back navigation',()=>{
  const filters={search:'Delhi & Co / 100%',state:'MIGRATED'};
  const detail=new URLSearchParams(migrationLink(3,'rule / 5',filters).slice(1));
  assert.deepEqual(migrationFilters(detail),filters);
  assert.equal(detail.get('page'),'3');
  assert.equal(detail.get('legacy'),'rule / 5');
  const back=new URLSearchParams(migrationLink(3,null,migrationFilters(detail)).slice(1));
  assert.equal(back.has('legacy'),false);
  assert.equal(back.get('page'),'3');
  assert.deepEqual(migrationFilters(back),filters);
});

test('invalid filter and oversized or control character search are normalized',()=>{
  const query=new URLSearchParams({legacyState:'UNKNOWN',legacySearch:'  '+String.fromCharCode(0)+'x'.repeat(150)});
  assert.equal(migrationFilters(query).state,'ALL');
  assert.equal(migrationFilters(query).search.length,100);
  assert.deepEqual(migrationFilters(new URLSearchParams(migrationLink().slice(1))),{search:'',state:'ALL'});
});

test('a cutover, not an inactive flag, identifies retirement; count entries not unique products',()=>{
  assert.equal(executionLabel({status:'NEEDS_TEMPLATE',isActive:false}),'Paused');
  assert.equal(executionLabel({status:'MIGRATED',isActive:true}),'Retired');
  assert.equal(executionLabel({status:'BLOCKED',isActive:true}),'Active');
  assert.equal(differenceCount({legacyOnly:12,v2Only:2,scopeOnlyLegacy:4,scopeOnlyV2:3}),21);
});

test('a runtime history update preserves a review; definition or access changes invalidate it',()=>{
  const rule={id:'legacy-a',status:'NEEDS_TEMPLATE',definitionFingerprint:'reviewed',lastRunAt:null,totalRunCount:0};
  const actions=['REPORT','CREATE_TASK'];
  assert.equal(migrationReviewKey(rule,actions),migrationReviewKey({...rule,lastRunAt:'2026-12-16T05:00:00Z',totalRunCount:1},actions));
  assert.notEqual(migrationReviewKey(rule,actions),migrationReviewKey({...rule,definitionFingerprint:'changed'},actions));
  assert.notEqual(migrationReviewKey(rule,actions),migrationReviewKey({...rule,status:'MIGRATED',targetRuleId:'replacement'},actions));
  assert.notEqual(migrationReviewKey(rule,actions),migrationReviewKey(rule,['REPORT']));
});
