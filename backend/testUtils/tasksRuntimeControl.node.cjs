'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { assertState, makeControl, normalizeError, isControlError } = require('../services/taskRuntimeControl');
const { parseArgs } = require('../scripts/tasksRuntimeControl');

function fakeDatabase({ state = { mode: 'OPEN', epoch: 0 }, enabled = true, failure } = {}) {
  const events = [];
  const sql = { Int: 'int', VarChar: n => `varchar:${n}`, NVarChar: n => `nvarchar:${n}` };
  function request() {
    const params = {};
    return {
      input(name, _type, value) { params[name] = value; return this; },
      async query(query) {
        events.push({ query, params });
        if (failure) throw failure;
        if (query.includes('DECLARE @currentMode')) {
          if (!state) throw { number: 52003 };
          if (params.epoch !== state.epoch) throw { number: 52004 };
          if (state.mode !== params.mode) state = { mode: params.mode, epoch: state.epoch + 1 };
        }
        return { recordset: state ? [{ Mode: state.mode, Epoch: state.epoch }] : [] };
      },
    };
  }
  const pool = { request };
  sql.Transaction = class {
    constructor(actualPool) { assert.equal(actualPool, pool); }
    async begin() { events.push('begin'); }
    async commit() { events.push('commit'); }
    async rollback() { events.push('rollback'); }
    request() { return request(); }
  };
  return { events, pool, controls: makeControl({ sql, getPool: async () => pool, isEnabled: () => enabled }) };
}

test('OPEN permits work; DRAINING stops admission but allows existing work; RETIRED stops writes and delivery', () => {
  for (const operation of ['admit', 'write', 'deliver']) assert.equal(assertState({ mode: 'OPEN', epoch: 0 }, operation).epoch, 0);
  assert.throws(() => assertState({ mode: 'DRAINING', epoch: 1 }, 'admit'), { code: 'TASKS_ADMISSION_PAUSED', status: 409 });
  for (const operation of ['write', 'deliver']) assert.equal(assertState({ mode: 'DRAINING', epoch: 1 }, operation).mode, 'DRAINING');
  for (const operation of ['admit', 'write', 'deliver']) assert.throws(() => assertState({ mode: 'RETIRED', epoch: 2 }, operation), { code: 'TASKS_RETIRED', status: 410 });
});

test('an old or unversioned queue entry cannot revive after a pause and reopen', () => {
  assert.equal(assertState({ mode: 'OPEN', epoch: 0 }, 'deliver', { requireEpoch: true }).epoch, 0);
  for (const state of [{ mode: 'DRAINING', epoch: 1 }, { mode: 'OPEN', epoch: 3 }]) {
    assert.throws(() => assertState(state, 'deliver', { requireEpoch: true }), { code: 'TASKS_JOB_STALE' });
    assert.throws(() => assertState(state, 'deliver', { expectedEpoch: 0, requireEpoch: true }), { code: 'TASKS_JOB_STALE' });
    assert.equal(assertState(state, 'deliver', { expectedEpoch: state.epoch, requireEpoch: true }), state);
  }
  for (const expectedEpoch of [-1, '0', 0.1, NaN, 2147483648]) {
    assert.throws(() => assertState({ mode: 'OPEN', epoch: 0 }, 'deliver', { expectedEpoch }), { code: 'TASKS_JOB_STALE' });
  }
});

test('missing and malformed control state fails closed', () => {
  for (const state of [null, {}, { mode: 'OPEN', epoch: '0' }, { mode: 'UNRECOGNIZED', epoch: 0 }]) {
    assert.throws(() => assertState(state, 'write'), { code: 'TASKS_CONTROL_UNAVAILABLE' });
  }
  assert.throws(() => assertState({ mode: 'OPEN', epoch: 0 }, 'unknown'), TypeError);
});

test('disabled preflight does not initialize database dependencies; forced delivery still sees durable retirement', async () => {
  const { controls, events } = fakeDatabase({ state: { mode: 'RETIRED', epoch: 2 }, enabled: false });
  assert.deepEqual(await controls.assertAllowed('admit'), { mode: 'OPEN', epoch: 0 });
  assert.equal(events.length, 0);
  await assert.rejects(() => controls.assertAllowed('deliver', { force: true, expectedEpoch: 2, requireEpoch: true }), { code: 'TASKS_RETIRED' });
  assert.equal(events.length, 1);
});

test('a missing migration, missing singleton or failed database never becomes OPEN when forced', async () => {
  for (const settings of [{ state: null }, { failure: new Error('connection detail must not appear publicly') }]) {
    const { controls } = fakeDatabase({ ...settings, enabled: false });
    await assert.rejects(() => controls.currentState({ force: true }), err => {
      assert.equal(err.code, 'TASKS_CONTROL_UNAVAILABLE');
      assert.equal(err.status, 503);
      assert.doesNotMatch(err.message, /connection detail/);
      return true;
    });
  }
});

test('withControl checks and invokes the callback in the same transaction and commits only success', async () => {
  const { controls, events } = fakeDatabase();
  const value = await controls.withControl('write', async (tx, token) => {
    assert.ok(tx.request);
    assert.deepEqual(token, { mode: 'OPEN', epoch: 0 });
    events.push('business-write');
    return 42;
  });
  assert.equal(value, 42);
  assert.equal(events[0], 'begin');
  assert.match(events[1].query, /WITH \(HOLDLOCK\)/);
  assert.deepEqual(events.slice(2), ['business-write', 'commit']);
});

test('a denied or stale operation rolls back without calling the business callback', async () => {
  const { controls, events } = fakeDatabase({ state: { mode: 'DRAINING', epoch: 1 } });
  let called = false;
  await assert.rejects(() => controls.withControl('admit', async () => { called = true; }), { code: 'TASKS_ADMISSION_PAUSED' });
  assert.equal(called, false);
  assert.equal(events.at(-1), 'rollback');
  assert.ok(!events.includes('commit'));
});

test('an existing transaction is reused, with no nested commit or rollback ownership', async () => {
  const { controls, events, pool } = fakeDatabase();
  const supplied = { request: pool.request };
  await controls.withControl('write', async tx => assert.equal(tx, supplied), { transaction: supplied });
  assert.equal(events.length, 1);
  assert.ok(!events.includes('begin'));
});

test('SQL guard rejections are normalized across driver error shapes and never treated as fallback success', async () => {
  for (const [number, code] of [[52001, 'TASKS_ADMISSION_PAUSED'], [52002, 'TASKS_RETIRED'], [52003, 'TASKS_CONTROL_UNAVAILABLE'], [52004, 'TASKS_JOB_STALE']]) {
    for (const err of [{ number }, { precedingErrors: [{ number }] }, { originalError: { info: { number } } }]) {
      assert.equal(normalizeError(err).code, code);
      assert.equal(isControlError(err), true);
    }
  }
  const { controls, events } = fakeDatabase();
  await assert.rejects(() => controls.withControl('write', async () => { throw { number: 52002 }; }), { code: 'TASKS_RETIRED' });
  assert.equal(events.at(-1), 'rollback');
  assert.equal(isControlError(new Error('ordinary provider failure')), false);
});

test('operator transitions require explicit CAS revision, identity and reason', async () => {
  const { controls, events } = fakeDatabase();
  const change = { mode: 'DRAINING', expectedEpoch: 0, actor: 'operator', reason: 'Controlled cutover rehearsal' };
  assert.deepEqual(await controls.transition(change), { mode: 'DRAINING', epoch: 1 });
  assert.match(events.find(event => event.query)?.query, /UPDLOCK, HOLDLOCK/);
  await assert.rejects(() => controls.transition({ ...change, mode: 'OPEN' }), { code: 'TASKS_JOB_STALE' });
  assert.deepEqual(await controls.transition({ ...change, expectedEpoch: 1 }), { mode: 'DRAINING', epoch: 1 });
  await assert.rejects(() => controls.transition({ ...change, actor: '' }), TypeError);
  await assert.rejects(() => controls.transition({ ...change, reason: 'no' }), TypeError);
});

test('CLI rejects ambiguous operations and requires all transition arguments', () => {
  assert.deepEqual(parseArgs(['status']), { command: 'status' });
  assert.deepEqual(parseArgs(['set', 'DRAINING', '--expected-epoch', '0', '--actor', 'op', '--reason', 'Pause admissions']),
    { command: 'set', mode: 'DRAINING', expectedEpoch: 0, actor: 'op', reason: 'Pause admissions' });
  for (const args of [[], ['status', 'anything'], ['set', 'OPEN'], ['set', 'RETIRED', '--force', 'true'],
    ['set', 'OPEN', '--expected-epoch', '0', '--expected-epoch', '1']]) assert.throws(() => parseArgs(args));
});
