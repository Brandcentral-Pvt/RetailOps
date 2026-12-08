'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { makeTick } = require('../services/rulesV2/automaticRuntime');
const { makeDispatchService } = require('../services/rulesV2/dispatchService');

function runner(results, enabled = () => true) {
  const finished = [];
  let claims = 0;
  return { finished, claims: () => claims, tick: makeTick({
    db: { transaction: fn => fn({}) }, enabled,
    store: {
      claim: async () => results.length ? { id: ++claims } : null,
      finish: async (_tx, c, result) => { finished.push([c.id, result]); return true; },
    },
    execute: async () => { const result = results.shift(); if (result instanceof Error) throw result; return result; },
  }) };
}
const error = (code, status, number) => Object.assign(new Error(code), { code, status, number });

test('dispatch budgets limit work on each tick and a disabled worker takes no claims', async () => {
  const results = Array.from({ length: 7 }, (_, i) => ({ id: String(i), status: 'SUCCEEDED' }));
  const off = runner(results, () => false);
  assert.deepEqual(await off.tick(), { processed: 0 });
  assert.equal(off.claims(), 0);
  const on = runner(results);
  assert.deepEqual(await on.tick(), { processed: 5 });
  assert.deepEqual(await on.tick(), { processed: 2 });
  assert.equal(on.finished.length, 7);
});

test('lease loss, missed schedules, revocation, deadlocks and interrupted commits have distinct outcomes', async () => {
  const r = runner([error('RULES_DISPATCH_LEASE_LOST', 409), error('RULES_SCHEDULE_MISSED', 409),
    error('DENIED', 403), error('TASKS_CORE_CONFLICT', 409, 1205), { id: 'r', status: 'RUNNING' },
    error('TASKS_COMMIT_OUTCOME_UNKNOWN', 503)]);
  await r.tick();
  assert.deepEqual(r.finished.map(([id, v]) => [id, v.status]), [[2,'MISSED'],[3,'FAILED'],[4,'RETRY'],[5,'RETRY']]);
  assert.equal(r.finished.at(-1)[1].delaySeconds, 125);
  await assert.rejects(r.tick(), { code: 'TASKS_COMMIT_OUTCOME_UNKNOWN' });
  assert.equal(r.finished.length, 4);
});

test('trigger approval pins the active version, rejects multi-seller syncs and checks historical grants before listing', async () => {
  const rule = { r: { State: 'ACTIVE', Revision: 4, LastActivationRevision: 3 },
    published: { version: 1, config: { source: 'AMAZON_CATALOG', sellerIds: ['s1'] } } };
  let binding = null, listed = 0, authorized = 0;
  const svc = makeDispatchService({ db: { transaction: fn => fn({}) }, enabled: () => false,
    authorize: async (_tx, id, write) => { assert.equal(write, true); return { Id: id }; },
    loadRule: async () => rule,
    loadVersion: async () => ({ config: { source: 'AMAZON_ADS' } }),
    portfolio: async (_tx, _user, config) => { if (config.source === 'AMAZON_ADS') throw error('DENIED',403); },
    definitionPortfolio: async () => { authorized++; },
    store: { get: async () => binding, put: async (_tx, args) => (binding = { ...args, enabled: true, generation: 1 }),
      listOccurrences: async () => { listed++; } },
  });
  const p = { actorId: 'u', ruleId: 'r' };
  const input = { expectedGeneration: 0, expectedRevision: 4, expectedVersion: 1, trigger: { kind: 'POST_SYNC' } };
  rule.published.config.sellerIds.push('s2');
  await assert.rejects(svc.setDispatch({ ...p, input }), { status: 400 });
  rule.published.config.sellerIds.pop();
  await assert.rejects(svc.setDispatch({ ...p, input: { ...input, expectedVersion: 2 } }), { status: 409 });
  const saved = await svc.setDispatch({ ...p, input });
  assert.equal(saved.activationRevision, 3);
  assert.equal(authorized, 2);
  assert.equal((await svc.getDispatch(p)).ruleApprovalCurrent, true);
  await assert.rejects(svc.setDispatch({ ...p, input }), { status: 409 });
  rule.published.version++;
  await assert.rejects(svc.listDispatch(p), { status: 403 });
  assert.equal(listed, 0);
});
