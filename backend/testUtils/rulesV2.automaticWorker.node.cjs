'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { dispatchEnabled, startWorker, stopWorker } = require('../services/rulesV2/automaticWorker');

test('automatic dispatch needs both switches and never overlaps a slow polling cycle', async t => {
  assert.equal(dispatchEnabled({ RULES_V2_DISPATCH_ENABLED: 'true' }), false);
  assert.equal(dispatchEnabled({ AUTOMATION_ENABLED: 'true' }), false);
  const before = { ...process.env };
  t.after(() => {
    stopWorker();
    for (const key of ['AUTOMATION_ENABLED', 'RULES_V2_DISPATCH_ENABLED']) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  });
  process.env.AUTOMATION_ENABLED = 'true';
  process.env.RULES_V2_DISPATCH_ENABLED = 'false';
  let poll;
  t.mock.method(global, 'setInterval', fn => { poll = fn; return { unref() {} }; });
  t.mock.method(global, 'clearInterval', () => {});
  let calls = 0, release;
  const errors = [];
  const options = { logger: { error: (msg, detail) => errors.push(detail.code) }, tick: async () => {
    calls++;
    if (calls === 1) await new Promise(resolve => { release = resolve; });
    if (calls === 2) throw Object.assign(new Error('Database temporarily unavailable'), { code: 'ETIMEOUT' });
  } };
  assert.equal(startWorker(options), false);
  process.env.RULES_V2_DISPATCH_ENABLED = 'true';
  assert.equal(startWorker(options), true);
  assert.equal(startWorker(options), false);
  await poll();
  assert.equal(calls, 1);
  release();
  await new Promise(resolve => setImmediate(resolve));
  process.env.AUTOMATION_ENABLED = 'false';
  await poll();
  assert.equal(calls, 1);
  process.env.AUTOMATION_ENABLED = 'true';
  await poll();
  await poll();
  assert.deepEqual(errors, ['ETIMEOUT']);
  assert.equal(calls, 3);
});
