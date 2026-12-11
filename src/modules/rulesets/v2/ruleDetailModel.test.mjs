import test from 'node:test';
import assert from 'node:assert/strict';
import { allowedCommands, conditionLabel, evidenceValue, failureLabel, manualRetry, named, ruleTime, runNeedsRecovery, runStatusLabel } from './ruleDetailModel.mjs';

test('lifecycle actions follow both publication and activation, including an edited active rule', () => {
  const permitted = (state, draftVersion, publishedVersion) => allowedCommands({ state, draftVersion, publishedVersion });
  assert.deepEqual(permitted('DRAFT', 1, null), ['publish']);
  assert.deepEqual(permitted('PAUSED', 1, 1), ['activate']);
  assert.deepEqual(permitted('PAUSED', 2, 1), ['publish']);
  assert.deepEqual(permitted('ACTIVE', 1, 1), ['pause', 'run']);
  assert.deepEqual(permitted('ACTIVE', 2, 1), ['publish', 'pause', 'run']);
});

test('manual recovery reuses actor-scoped request identity and the original revision and version', () => {
  const run = { requestId: 'manual_45', revision: 8, version: 3, status: 'FAILED', retryable: true };
  const original = { requestId: run.requestId, expectedRevision: 8, expectedVersion: 3 };
  assert.deepEqual(manualRetry(run), original);
  for (const requestId of [undefined, null, 123, 'rs06.automatic-run', 'ALL']) {
    assert.equal(manualRetry({ ...run, requestId }), null);
  }
  assert.equal(manualRetry({ ...run, retryable: false }), null);
  assert.equal(manualRetry({ ...run, status: 'SUCCEEDED' }), null);
  const leased = { ...run, status: 'RUNNING', retryable: false, leaseUntilUtc: '2026-12-08T12:01:00Z' };
  const expires = Date.parse(leased.leaseUntilUtc);
  assert.equal(manualRetry(leased, expires - 1), null);
  assert.deepEqual(manualRetry(leased, expires), original);
  assert.equal(manualRetry({ ...leased, leaseUntilUtc: null }, expires), null);
});

test('stored evidence preserves zero, boolean values and unknowns independently', () => {
  assert.equal(evidenceValue(0), '0');
  assert.equal(evidenceValue(null), 'Unavailable');
  assert.equal(evidenceValue(false), 'No');
  assert.equal(conditionLabel({ field: 'stock', operator: 'missing' }, { stock: { label: 'Recorded stock' } }), 'Recorded stock is missing');
  assert.equal(conditionLabel({ field: 'stock', operator: 'between', value: 0, value2: 10 }), 'stock is between 0 and 10');
});

test('resolved names fall back to the stored identity for a retired or inaccessible option', () => {
  assert.equal(named({ a: 'Seller A' }, 'a'), 'Seller A');
  assert.equal(named({}, 'constructor'), 'constructor');
  assert.equal(named(undefined, 'old-version-1'), 'old-version-1');
  assert.equal(named(new Map([['a', 'Acme']]), 'a'), 'Acme');
});

test('run timestamps use the India calendar date and unknown failures keep their code available', () => {
  assert.match(ruleTime('2026-12-31T21:00:00Z'), /1 Jan 2027/);
  assert.equal(ruleTime(null), 'Unavailable');
  assert.match(failureLabel('RULES_TASK_ROUTE_UNAVAILABLE'), /employee and supervisor/);
  assert.match(failureLabel('RULES_ATTEMPTS_EXHAUSTED'), /exhausted/);
  assert.equal(failureLabel('constructor'), 'The rule could not finish.');
});

test('run history distinguishes an expired lease from a verified failure',()=>{
 const run={status:'RUNNING',leaseExpired:true,requestId:'manual_1',revision:3,version:2};
 assert.equal(runStatusLabel(run),'Recovery required');assert.equal(runNeedsRecovery(run),true);
 assert.equal(runStatusLabel({...run,leaseExpired:false}),'Running');
 assert.equal(runStatusLabel({...run,status:'SUCCEEDED'}),'Completed');
 assert.equal(manualRetry({...run,requestId:undefined}),null);
 assert.deepEqual(manualRetry(run),{requestId:'manual_1',expectedRevision:3,expectedVersion:2});
});

test('saved condition labels identify both compared metrics rather than an undefined fixed value',()=>{
  const fields={units:{label:'Current ordered units'},previous:{label:'Previous ordered units'}};
  assert.equal(conditionLabel({field:'units',operator:'gt',valueField:'previous'},fields),'Current ordered units is greater than Previous ordered units');
});
