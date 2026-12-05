'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkHealth } = require('../scripts/dockerHealthcheck');
const healthy = { status: 'ok', checks: { database: { status: 'connected' }, redis: { status: 'connected' } } };

test('container probe calls the exact local deep health route without following redirects', async () => {
  const result = await checkHealth(async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:3001/api/health');
    assert.equal(options.headers['X-Forwarded-Proto'], 'https');
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    return new Response(JSON.stringify(healthy), { status: 200 });
  });
  assert.equal(result, true);
});
test('container probe rejects redirects, partial or degraded dependencies and misleading responses', async () => {
  for (const status of [301, 302, 204, 503]) {
    assert.equal(await checkHealth(async () => new Response(null, { status })), false);
  }
  for (const body of [
    { status: 'ok' },
    { ...healthy, status: 'degraded' },
    { ...healthy, checks: { ...healthy.checks, redis: { status: 'disconnected' } } },
    { ...healthy, checks: { ...healthy.checks, database: { status: 'disconnected' } } },
    null,
  ]) {
    assert.equal(await checkHealth(async () => new Response(JSON.stringify(body), { status: 200 })), false);
  }
  await assert.rejects(checkHealth(async () => new Response('Moved Permanently', { status: 200 })));
  await assert.rejects(checkHealth(async () => { throw new Error('offline'); }), /offline/);
});
