'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeInput, deriveStatus, safeError } = require('../services/scraperJobStore');
const { PlaywrightScraperRunner } = require('../services/playwrightScraperRunner');
const socket = { getIo: () => null };
const runner = options => new PlaywrightScraperRunner({ autoRun: false, socket, interChunkDelay: 0, interBatchDelay: 0, ...options });

test('scraper admission canonicalizes persisted IDs and rejects invalid or unbounded selections', () => {
  const a = normalizeInput({ targetType: 'BULK', asins: [{ Id: 'b', AsinCode: 'SPOOF' }, { AsinId: 'a' }, { Id: 'a' }] });
  const b = normalizeInput({ targetType: 'BULK', asins: [{ Id: 'a' }, { Id: 'b' }] });
  assert.deepEqual(a.ids, ['a', 'b']);
  assert.equal(a.scopeKey, b.scopeKey);
  assert.equal(a.userId, null);
  for (const asins of [[], ['a'], [{ Id: '' }], [{ Id: 'a\nprivate' }], Array(100001).fill({ Id: 'a' })]) {
    assert.throws(() => normalizeInput({ sellerId: 'seller', asins }), error => error.status === 400);
  }
  assert.throws(() => normalizeInput({ sellerId: 'seller', asins: [{ Id: 'a' }], targetType: 'ALL' }));
});

test('durable result classification never calls failed, skipped or unfinished work completed', () => {
  const states = [
    [{ completed: 2 }, false, 'COMPLETED'],
    [{ completed: 1, failed: 1 }, false, 'PARTIAL'],
    [{ completed: 1, skipped: 1 }, false, 'PARTIAL'],
    [{ failed: 2 }, false, 'FAILED'],
    [{ skipped: 2 }, false, 'SKIPPED'],
    [{ pending: 1 }, false, 'QUEUED'],
    [{ completed: 1, cancelled: 1 }, true, 'CANCELLED'],
    [{ cancelled: 2 }, false, 'CANCELLED'],
  ];
  for (const [counts, cancelled, expected] of states) {
    assert.equal(deriveStatus({ total: 2, completed: 0, failed: 0, skipped: 0, pending: 0, cancelled: 0, ...counts }, cancelled), expected);
  }
});

test('provider and historical errors cannot expose secrets in public responses', async () => {
  const secret = 'https://provider.invalid/?key=private-token;Password=secret';
  assert.ok(!safeError(new Error(secret)).includes('private-token'));
  assert.match(safeError(new Error(`CAPTCHA ${secret}`)), /verification challenge/);
  const app = runner({ store: {
    get: async () => ({ Id: 'job', Status: 'RUNNING', TotalAsins: 8, CompletedAsins: 2, FailedAsins: 1,
      SkippedAsins: 1, CancelledAsins: 1, CancelRequested: true, LeaseToken: secret, InitiatedBy: 'private-user', Error: secret }),
    details: async () => [{ Id: 'detail', AsinId: 'a', Status: 'FAILED', Error: secret, AttemptToken: secret, LegacyScraping: true }],
  } });
  app.activeJobs.set('job', { total: 999, completed: 999 });
  assert.deepEqual(await app.getJobStatus('job'), { jobId: 'job', status: 'CANCELLING', totalAsins: 8,
    completedAsins: 2, failedAsins: 1, skippedAsins: 1, cancelledAsins: 1, pendingAsins: 3,
    error: safeError(new Error(secret)), startedAt: null, finishedAt: null, recoveryPending: false, live: false });
  const publicOutput = JSON.stringify([await app.getJob('job'), await app.getJobDetails('job')]);
  for (const key of ['private-token', 'private-user', 'LeaseToken', 'AttemptToken', 'LegacyScraping']) assert.ok(!publicOutput.includes(key));
});

test('resumed execution uses the persisted item identity and propagates failed writes', async () => {
  const calls = [];
  const store = {
    prepare: async (...args) => { calls.push(['prepare', ...args]); return { Id: 'persisted-id', AsinCode: 'CANONICAL', DetailId: 'detail' }; },
    commitItem: async (...args) => { calls.push(['commit', ...args]); throw Object.assign(new Error('zero affected rows'), { code: 'SCRAPER_WRITE_MISMATCH' }); },
  };
  const app = runner({ store, provider: { scrapeAsin: async code => { calls.push(['provider', code]); return { title: 'Fixture product', rating: 4.5, reviewCount: 12 }; } } });
  await assert.rejects(app._scrapeOne(store, { Id: 'job', LeaseToken: 'token' }, { DetailId: 'detail', AsinId: 'stale-id', AsinCode: 'SPOOF' }, () => {}), { code: 'SCRAPER_WRITE_MISMATCH' });
  assert.deepEqual(calls[0], ['prepare', 'job', 'token', 'detail']);
  assert.deepEqual(calls[1], ['provider', 'CANONICAL']);
  assert.deepEqual(calls[2].slice(0, 4), ['commit', 'job', 'token', 'detail']);
});

test('cancelled or ineligible preparation never reaches the provider', async () => {
  let calls = 0;
  const store = { prepare: async () => null, commitItem: async () => calls++ };
  const app = runner({ store, provider: { scrapeAsin: async () => calls++ } });
  await app._scrapeOne(store, { Id: 'job', LeaseToken: 'token' }, { DetailId: 'detail' }, () => {});
  assert.equal(calls, 0);
});

test('invalid provider metrics are recorded as failure and cannot enter a catalog success write', async () => {
  for (const data of [null, { title: '' }, { title: 'Product', rating: 8 }, { title: 'Product', reviewCount: -1 }]) {
    let failure;
    const store = {
      prepare: async () => ({ Id: 'a', AsinCode: 'CODE', DetailId: 'd' }),
      commitItem: async (_job, _token, _id, _data, error) => { failure = error; },
    };
    await runner({ store, provider: { scrapeAsin: async () => data } })._scrapeOne(store, { Id: 'j', LeaseToken: 't' }, { DetailId: 'd' }, () => {});
    assert.ok(failure instanceof Error);
  }
});

test('another worker ownership prevents local provider execution', async () => {
  let calls = 0;
  const app = runner({ store: { claim: async () => null, get: async () => ({ Id: 'j', Status: 'RUNNING', TotalAsins: 1 }) },
    provider: { scrapeAsin: async () => calls++ } });
  assert.equal((await app.runJob('j')).status, 'RUNNING');
  assert.equal(calls, 0);
});

test('a fenced stale worker cannot finalize the replacement worker job', async () => {
  let finishes = 0;
  const store = {
    leaseSeconds: 120, get: async () => ({ Id: 'j', Status: 'RUNNING' }),
    pending: async () => [{ DetailId: 'd' }],
    prepare: async () => { throw Object.assign(new Error('replaced'), { code: 'SCRAPER_LEASE_LOST' }); },
    finish: async () => { finishes++; },
  };
  const app = runner({ store, provider: { getCurrentConcurrency: () => 1, scrapeAsin: async () => assert.fail('provider must not run') } });
  await assert.rejects(app._runClaimed({ Id: 'j', LeaseToken: 'old' }), { code: 'SCRAPER_LEASE_LOST' });
  assert.equal(finishes, 0);
});

test('explicit retry excludes completed and ineligible skipped items and carries the current actor', async () => {
  let admitted;
  const store = {
    get: async () => ({ Id: 'old', Status: 'PARTIAL', TargetId: 's', TargetType: 'SELLER' }),
    details: async () => [
      ...['COMPLETED', 'FAILED', 'CANCELLED', 'SKIPPED', 'PENDING'].map((Status, i) => ({ Status, AsinId: `a${i}`, AsinCode: `CODE${i}` })),
      { Status: 'FAILED', AsinId: 'a0', AsinCode: 'CODE0' },
    ],
    create: async input => { admitted = input; return { jobId: 'new', accepted: true }; },
  };
  await runner({ store }).retryJob('old', 'current-actor');
  assert.deepEqual(admitted.asins.map(row => row.Id), ['a1', 'a2', 'a4']);
  assert.equal(admitted.userId, 'current-actor');
  assert.equal(admitted.jobType, 'RETRY');
});

test('cancellation is persisted with the caller identity and public socket events contain only invalidation', async () => {
  const events = [];
  let actor;
  const app = runner({ store: { cancel: async (jobId, userId) => { actor = userId; return { jobId, status: 'CANCELLING', cancelled: true }; } },
    socket: { getIo: () => ({ emit: (event, payload) => events.push([event, payload]) }) } });
  assert.equal((await app.cancelJob('j', 'manager')).status, 'CANCELLING');
  assert.equal(actor, 'manager');
  assert.deepEqual(events, [
    ['scraper:scraper_progress', { jobId: 'j', status: 'CANCELLING' }],
    ['scraper:event', { event: 'scraper_progress', data: { jobId: 'j', status: 'CANCELLING' } }],
  ]);
});

test('waitForJob treats cancellation acknowledgement as nonterminal', async () => {
  const states = ['CANCELLING', 'CANCELLED'];
  const app = runner({ store: { get: async () => ({ Id: 'j', Status: states.shift(), TotalAsins: 1, CancelledAsins: states.length ? 0 : 1 }) } });
  assert.equal((await app.waitForJob('j', { pollMs: 1, timeoutMs: 1000 })).status, 'CANCELLED');
  assert.equal(states.length, 0);
});
