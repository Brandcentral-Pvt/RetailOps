'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { commandInput, historyFilters } = require('../services/pems/replacementReviewPersistence');
const { input: eventInput } = require('../services/pems/replacementOutbox');
const { reviewEnabled } = require('../services/pems/replacementFoundation');
const oversight = require('../services/pems/replacementOversightService');
const base = { requestId: 'request', expectedRevision: 7, submissionId: 'submission', submissionRevision: 6, decision: 'APPROVE' };

test('review command pins exact submission and task revisions and rejects forged authority', () => {
  assert.equal(commandInput(base).raw.decision, 'APPROVE');
  for (const bad of [{ ...base, actorId: 'admin' }, { ...base, expectedRevision: '7' }, { ...base, submissionRevision: 8 },
    { ...base, submissionRevision: 0 }, { ...base, submissionId: 'all' }, { ...base, itemId: 'foreign' }, { ...base, decision: 'RECOVERED' }]) {
    assert.throws(() => commandInput(bad), { code: 'TASK_REVIEW_INPUT_INVALID', status: 400 });
  }
});
test('returns require feedback, approvals remain execution decisions and item scope is explicit', () => {
  for (const decision of ['REWORK', 'REJECT', 'RETURN_ITEM']) {
    const input = { ...base, decision, ...(decision === 'RETURN_ITEM' ? { itemId: 'item' } : {}) };
    for (const feedback of [undefined, '', '  ', 123]) assert.throws(() => commandInput({ ...input, feedback }), { status: 400 });
    assert.equal(commandInput({ ...input, feedback: '  Correct the cited action.  ' }).raw.feedback, 'Correct the cited action.');
  }
  assert.throws(() => commandInput({ ...base, decision: 'ACCEPT_ITEM' }), { status: 400 });
  assert.throws(() => commandInput({ ...base, feedback: 'x'.repeat(2001) }), { status: 400 });
  assert.equal(commandInput({ ...base, decision: 'ACCEPT_ITEM', itemId: 'item' }).raw.itemId, 'item');
});
test('review retry hashes canonical content, but bind feedback and exact item identity', () => {
  const reordered = Object.fromEntries(Object.entries(base).reverse());
  assert.equal(commandInput(base).commandHash, commandInput(reordered).commandHash);
  assert.notEqual(commandInput(base).commandHash, commandInput({ ...base, feedback: 'Different decision detail' }).commandHash);
  const item = { ...base, decision: 'ACCEPT_ITEM', itemId: 'first' };
  assert.notEqual(commandInput(item).commandHash, commandInput({ ...item, itemId: 'second' }).commandHash);
});
test('review history and invalidation pagination reject overflow and coercion', () => {
  assert.deepEqual(historyFilters({ page: '2', limit: '25' }), { page: 2, limit: 25 });
  for (const input of [{ page: true }, { limit: 101 }, { submissionId: 'foreign' }, { page: '1e2' }]) assert.throws(() => historyFilters(input), { status: 400 });
  assert.deepEqual(eventInput('9223372036854775807', '25'), { cursor: '9223372036854775807', limit: 25 });
  for (const cursor of [0, -1, '01', '1e3', '9223372036854775808', ['1']]) assert.throws(() => eventInput(cursor), { code: 'TASK_EVENTS_INVALID' });
  for (const limit of [0, 101, true, '1e2']) assert.throws(() => eventInput('0', limit), { code: 'TASK_EVENTS_INVALID' });
});
test('review rollout requires all existing gates and a separate flag, with production always denied', () => {
  const keys = ['NODE_ENV', 'PEMS_REPLACEMENT_FOUNDATION_ENABLED', 'PEMS_PIN_VIEW_SNAPSHOTS', 'PEMS_STRICT_ACTIVITY_GATES', 'PEMS_V2_EXECUTION_ENABLED', 'PEMS_REPLACEMENT_EXECUTION_ENABLED', 'PEMS_REPLACEMENT_REVIEW_ENABLED'];
  const old = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    keys.slice(1).forEach(key => process.env[key] = 'true');process.env.NODE_ENV = 'production';assert.equal(reviewEnabled(), false);
    process.env.NODE_ENV = 'test';assert.equal(reviewEnabled(), true);
    for (const key of keys.slice(1)) { delete process.env[key];assert.equal(reviewEnabled(), false);process.env[key] = 'true'; }
  } finally { for (const key of keys) { if (old[key] === undefined) delete process.env[key];else process.env[key] = old[key]; } }
});
test('disabled review writes never access the database even while inspection is enabled', async () => {
  const service = oversight.makeOversight({ isEnabled: () => true, isReviewEnabled: () => false, getPool: async () => { throw new Error('Database must not be reached'); } });
  await assert.rejects(service.reviewDecision({ actorId: 'admin', taskId: 'task', command: base }), { code: 'TASK_REVIEW_DISABLED' });
});
