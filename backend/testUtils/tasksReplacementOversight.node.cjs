'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const oversight = require('../services/pems/replacementOversightService');
const security = require('../services/sellerSecurity');
const { strictScope } = require('../services/adsCanonicalScope');
const actor = (permissions, assignedSellers = ['s1', 's2'], role = 'brand_manager') => ({ Id: 'actor', permissions, assignedSellers, role: { name: role } });
const fakeSql = { VarChar: () => 'varchar', NVarChar: () => 'nvarchar', Bit: 'bit', MAX: 'max' };
const binding = () => ({ values: {}, input(name, type, value) { this.values[name] = value; return this; } });

test('oversight modes require explicit manager or reviewer capability, even for global roles', () => {
  assert.doesNotThrow(() => oversight.assertMode(actor(['tasks_view', 'tasks_manage']), 'operations'));
  assert.doesNotThrow(() => oversight.assertMode(actor(['tasks_view', 'tasks_manage']), 'reports'));
  assert.doesNotThrow(() => oversight.assertMode(actor(['tasks_view', 'tasks_approve']), 'reviews'));
  for (const view of ['operations', 'reports', 'reviews']) {
    assert.throws(() => oversight.assertMode(actor(['tasks_view'], [], 'admin'), view), { status: 403 });
  }
  assert.throws(() => oversight.assertMode(actor(['tasks_approve']), 'reviews'), { status: 403 });
  assert.throws(() => oversight.assertMode(actor(['tasks_view', 'tasks_execute']), 'operations'), { status: 403 });
});

test('bounded filters reject arrays, unexpected fields, invalid states and coercion tricks', () => {
  assert.deepEqual(oversight.filters({ mode: 'reviews', page: '2', limit: '50', search: '  Buy Box ' }),
    { mode: 'reviews', page: 2, limit: 50, search: 'Buy Box', status: null, sellerId: null });
  assert.equal(oversight.filters({ sellerId: 'seller_1' }).sellerId, 'seller_1');
  for (const input of [{ page: true }, { limit: '1e2' }, { page: '1.0' }, { page: 0 }, { limit: 101 }, { mode: ['reviews'] },
    { status: 'RECOVERED' }, { mode: 'reviews', status: 'DRAFT' }, { actorId: 'admin' }, { search: ['private'] }, { sellerId: 'all' }, { sellerId: ['s1'] }, []]) {
    assert.throws(() => oversight.filters(input), { code: 'TASK_OVERSIGHT_INVALID', status: 400 });
  }
});

test('portfolio scope remains whole-task and marketplace-narrowed for lists and summaries', () => {
  const req = binding();
  const predicate = oversight.scopePredicate(req, fakeSql, actor(['tasks_view', 'tasks_manage', 'marketplace_amazon']), 'reports', security, strictScope);
  assert.equal(req.values.unrestricted, false);
  assert.deepEqual(JSON.parse(req.values.allowedSellers), ['s1', 's2']);
  assert.deepEqual(JSON.parse(req.values.allowedMarkets), ['amazon.in']);
  assert.match(predicate, /NOT EXISTS\(SELECT 1 FROM dbo.PemsTaskBrands/);
  assert.match(predicate, /s.Id IS NULL/);
  assert.match(predicate, /s.Marketplace IS NULL/);
  assert.match(predicate, /MarketplaceSnapshot/);
  const empty = binding();
  oversight.scopePredicate(empty, fakeSql, actor(['tasks_view', 'tasks_manage'], []), 'operations', security, strictScope);
  assert.equal(empty.values.unrestricted, false);
  assert.equal(empty.values.allowedSellers, '[]');
});

test('submitted item pagination is bounded and cannot select a foreign submission or inject row filters', () => {
  assert.equal(oversight.itemFilters({ mode: 'reviews', page: '2', limit: '1' }).page, 2);
  for (const query of [{ submissionId: 'foreign' }, { taskId: 'foreign' }, { sellerId: 's1' }, { limit: 101 }, { page: -1 }, { mode: ['reviews'] }]) {
    assert.throws(() => oversight.itemFilters(query), { code: 'TASK_OVERSIGHT_INVALID' });
  }
});

test('review scope requires assigned reviewer and excludes self work, including global admins', () => {
  const req = binding();
  const predicate = oversight.scopePredicate(req, fakeSql, actor(['*'], [], 'admin'), 'reviews', security, strictScope);
  assert.match(predicate, /i.ReviewerId=@actor/);
  assert.match(predicate, /i.AssignedTo<>@actor/);
  assert.match(predicate, /EXISTS\(SELECT 1 FROM dbo.PemsReplacementSubmissions/);
});

test('immutable submission hash, version and revision are checked before disclosure', () => {
  const snapshotJson = JSON.stringify({ versionId: 'v1', revision: 8, activities: [] });
  const row = { id: 'submission', versionId: 'v1', revision: 8, snapshotJson, snapshotHash: createHash('sha256').update(snapshotJson).digest('hex') };
  assert.equal(oversight.submission(row, { versionId: 'v1' }).revision, 8);
  for (const bad of [{ ...row, snapshotJson: snapshotJson.replace('8', '9') }, { ...row, versionId: 'v2' }, { ...row, revision: 7 }]) {
    assert.throws(() => oversight.submission(bad, { versionId: 'v1' }), { code: 'TASK_OVERSIGHT_STATE_INVALID' });
  }
});

test('review evidence must belong to a completed sealed activity and have matching content hash', () => {
  const file = { id: 'proof', activityId: 'activity', hash: 'a'.repeat(64) };
  const saved = { snapshot: { activities: [{ id: 'activity', completed: true, evidence: [file] }] } };
  assert.deepEqual(oversight.sealedEvidence(saved), [file]);
  for (const activity of [{ id: 'foreign', completed: true, evidence: [file] }, { id: 'activity', completed: false, evidence: [file] },
    { id: 'activity', completed: true, evidence: [file, file] }, { id: 'activity', completed: true, evidence: [{ ...file, hash: 'invalid' }] }]) {
    assert.throws(() => oversight.sealedEvidence({ snapshot: { activities: [activity] } }), { code: 'TASK_OVERSIGHT_STATE_INVALID' });
  }
});

test('review projection uses submitted output, never a later mutable activity draft', () => {
  const snapshot = { viewKey: 'STANDARD_V1', schemaVersion: '2.0', definitionVersion: 1, workflow: { schemaVersion: '2.0', phases: [{
    key: 'check', title: 'Check', activities: [{ key: 'verify', title: 'Verify', instructions: 'Inspect evidence.', type: 'CHECKLIST', required: true,
      evidenceRequired: false, validatorKey: 'BOOLEAN_CONFIRMED', fields: [{ key: 'done', label: 'Done', type: 'boolean', required: true }] }]
  }] } };
  const rows = [{ Id: 'a1', WorkflowActivityKey: 'verify', WorkflowPhaseKey: 'check', ActivityType: 'CHECKLIST', OutputJson: '{"done":false}',
    OutputRevision: 9, IsCompleted: false, EvidenceCount: 0 }];
  const saved = { snapshot: { activities: [{ id: 'a1', key: 'verify', output: { done: true }, revision: 2, completed: true, evidence: [] }] } };
  const plan = oversight.submittedPlan(snapshot, rows, saved);
  assert.equal(plan.phases[0].activities[0].completed, true);
  assert.equal(plan.phases[0].activities[0].revision, 2);
  assert.deepEqual(plan.phases[0].activities[0].output, { done: true });
  assert.throws(() => oversight.submittedPlan(snapshot, [{ ...rows[0], Id: 'foreign' }], saved), { code: 'TASK_OVERSIGHT_STATE_INVALID' });
});

test('disabled rollout performs no database access and exposes no review or verification capability', async () => {
  const service = oversight.makeOversight({ isEnabled: () => false, getPool: async () => { throw new Error('Unexpected database access'); } });
  assert.deepEqual(await service.status({ actorId: 'manager', mode: 'operations' }), {
    enabled: false, decisionsEnabled: false, verificationEnabled: false, capabilities: { write: false, reviewDecisions: false, verification: false }
  });
  await assert.rejects(service.list({ actorId: 'manager' }), { code: 'TASK_FOUNDATION_DISABLED' });
  await assert.rejects(service.detail({ actorId: 'manager', taskId: 'task' }), { code: 'TASK_FOUNDATION_DISABLED' });
  await assert.rejects(service.submissionItems({ actorId: 'manager', taskId: 'task' }), { code: 'TASK_FOUNDATION_DISABLED' });
});
