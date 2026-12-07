'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeRuleTasks } = require('../services/rulesV2/ruleTasks');

const config = { action: 'CREATE_TASK', task: { templateVersionId: 'approved-version' },
  sellerIds: ['seller-a', 'seller-b'] };
const actorId = 'manager';
const run = { id: 'run-7', ruleId: 'rule-2', version: 3, revision: 5, admittedAtMs: 1700000000000 };
const item = (sellerId, catalogId, verdict = 'MATCHED') => ({
  sellerId, catalogId, asin: 'B000000001', sku: catalogId, verdict,
  evidence: { stock: verdict === 'UNKNOWN' ? null : verdict === 'MATCHED' ? 0 : 1 },
  action: verdict === 'MATCHED' ? 'CREATE_TASK' : null,
});

function fixture(open = [], failure = null) {
  const tx = {};
  const calls = [], prepared = { definition: {}, row: { Id: 'approved-version' } };
  const check = (currentTx, operation) => {
    assert.equal(currentTx, tx);
    calls.push(operation);
    if (operation === failure) throw Object.assign(new Error(operation), { status: 409 });
  };
  const admission = {
    async prepare(t, actor, versionId) {
      check(t, 'prepare');
      assert.equal(actor, actorId);
      assert.equal(versionId, config.task.templateVersionId);
      return prepared;
    },
    async admit(t, args) {
      check(t, 'admit');
      assert.equal(args.actorId, actorId);
      assert.equal(args.ruleId, run.ruleId);
      assert.equal(args.runId, run.id);
      assert.equal(args.versionId, config.task.templateVersionId);
      assert.equal(args.prepared, prepared);
      assert.ok(args.items.length > 0 && args.items.length <= 200);
      for (const row of args.items) {
        assert.equal(row.sellerId, args.sellerId);
        assert.equal(row.verdict, 'MATCHED');
      }
      const id = 'task-' + calls.length;
      calls.push({ id, seller: args.sellerId, items: args.items.map(i => i.catalogId) });
      return { id };
    },
  };
  const incidents = {
    async ready(t) { check(t, 'ready'); },
    async assertOrdered(t, ruleId, runId) {
      check(t, 'ordered'); assert.equal(ruleId, run.ruleId); assert.equal(runId, run.id);
    },
    async existing(t, ruleId) { check(t, 'existing'); assert.equal(ruleId, run.ruleId); return open; },
  };
  const tasks = makeRuleTasks({ sql: {}, admission, incidents });
  return { tx, calls, apply: items => tasks.apply(tx, { actorId, run, config, items }) };
}

test('run tasks group only new matching catalog identities by seller and bounded batch', async () => {
  const already = { sellerId: 'seller-a', catalogId: 'existing', taskId: 'prior-task', incidentId: 'prior-incident' };
  const f = fixture([already]);
  const first = Array.from({ length: 201 }, (_, i) => item('seller-a', 'catalog-' + String(i).padStart(3, '0')));
  const newItems = [...first, item('seller-b', 'another-catalog-id')];
  const output = await f.apply([
    item('seller-a', 'missing', 'UNKNOWN'), item('seller-a', 'in-stock', 'UNMATCHED'),
    item('seller-a', 'existing'), ...newItems,
  ]);
  const batches = f.calls.filter(c => c?.items);
  assert.deepEqual(batches.map(b => b.items.length).sort((a, b) => a - b), [1, 1, 200]);
  assert.equal(output.newTaskLinks.length, newItems.length);
  assert.equal(new Set(output.newTaskLinks.map(l => l.catalogId)).size, newItems.length);
  for (const row of newItems) {
    const link = output.newTaskLinks.find(l => l.catalogId === row.catalogId);
    assert.equal(link.sellerId, row.sellerId);
    assert.ok(batches.some(b => b.id === link.taskId && b.seller === row.sellerId && b.items.includes(row.catalogId)));
  }
});

test('a repeat match and observations without new matches require no new admission', async () => {
  const f = fixture([{ catalogId: 'a', sellerId: 'seller-a', taskId: 'prior', incidentId: 'active' }]);
  const result = await f.apply([item('seller-a', 'a'), item('seller-b', 'b', 'UNKNOWN'),
    item('seller-a', 'c', 'UNMATCHED')]);
  assert.deepEqual(result.newTaskLinks, []);
  assert.equal(f.calls.includes('admit'), false);
});

test('stale execution and failed task preparation stop before an employee receives work', async () => {
  for (const failAt of ['ordered', 'prepare']) {
    const f = fixture([], failAt);
    await assert.rejects(f.apply([item('seller-a', 'a')]), { status: 409 });
    assert.equal(f.calls.includes('admit'), false);
  }
});
