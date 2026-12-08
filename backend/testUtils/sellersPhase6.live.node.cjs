'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

function load(relative, stubs = {}) {
  const filename = path.resolve(__dirname, relative);
  const module = new Module(filename);
  const requireFrom = Module.createRequire(filename);
  module.require = name => Object.hasOwn(stubs, name) ? stubs[name] : requireFrom(name);
  module._compile(fs.readFileSync(filename, 'utf8'), filename);
  return module.exports;
}
const syncError = (code, message, status = 403) => Object.assign(new Error(message), { code, status, statusCode: status });
const storeModule = load('../services/sellerLiveSyncStore.js', {
  './sellerSyncExecutionAccess': { syncError, assertSyncExecutionAccess: async () => ({ seller: {} }) },
});
const { terminalStatus, runId, SellerLiveSyncStore } = storeModule;
const type = () => ({});
const sql = { VarChar: type, NVarChar: type, Int: type, Bit: type, MAX: -1 };
function fakePool(rows = []) {
  const queries = [];
  return { queries, request() { return { input() { return this; }, async query(query) { queries.push(query); return { recordset: rows, rowsAffected: [1] }; } }; } };
}
function serviceHarness({ pool = fakePool(), gate = {}, sdk = {}, tracker = {}, completeness = {}, scraper = {}, credentials = [] } = {}) {
  const service = load('../services/liveDataSyncService.js', {
    '../database/db': { sql, getPool: async () => pool, generateId: () => 'id' },
    '../lib/creatorsapi-sdk/index': sdk,
    './creatorsApiRateGate': gate,
    './creatorsApiCredentials': { credentials },
    './SystemLogService': { log: async () => {} },
    '../controllers/notificationController': {},
    './listingQualityService': {}, './playwrightScraperRunner': scraper, './asinCompletenessService': completeness,
    './syncTracker': { LiveSyncTracker: tracker },
    './sellerLiveSyncStore': storeModule,
    './sellerSyncExecutionAccess': { syncError },
    './socketService': { getIo: () => null },
  });
  service._logSync = async () => {};
  service._notifySyncResult = async () => {};
  return service;
}
function controllerHarness(service, pool = fakePool()) {
  return load('../controllers/marketDataSyncController.js', {
    '../database/db': { sql, getPool: async () => pool },
    '../services/marketDataSyncService': {},
    '../services/sellerScrapeAdmission': {},
    '../services/liveDataSyncService': service,
    './asinController': {},
    '../services/sellerSyncExecutionAccess': { syncError, assertSyncExecutionAccess: async () => ({ seller: {} }) },
    '../services/sellerLiveSyncStore': storeModule,
  });
}
function response() {
  return { statusCode: 200, payload: null, status(value) { this.statusCode = value; return this; }, json(value) { this.payload = value; return this; } };
}
const actor = { Id: 'manager', role: 'admin', assignedSellers: ['s1'] };

test('terminal live states reconcile successes, failures, skipped and every pending item', () => {
  const cases = [
    [{ success: 12, failed: 0, skipped: 0, pending: 0 }, null, 'COMPLETED'],
    [{ success: 10, failed: 0, skipped: 0, pending: 2 }, 'CREATORS_TPD', 'PARTIAL'],
    [{ success: 1, failed: 1, skipped: 0, pending: 0 }, null, 'PARTIAL'],
    [{ success: 1, failed: 0, skipped: 1, pending: 0 }, null, 'PARTIAL'],
    [{ success: 0, failed: 0, skipped: 0, pending: 12 }, 'NO_CREDENTIAL', 'DEFERRED'],
    [{ success: 0, failed: 2, skipped: 0, pending: 0 }, null, 'FAILED'],
    [{ success: 0, failed: 0, skipped: 2, pending: 0 }, null, 'SKIPPED'],
    [{ success: 0, failed: 0, skipped: 0, pending: 0 }, null, 'SKIPPED'],
    [{ success: 1, failed: 0, skipped: 0, pending: 1 }, 'seller_sync_paused', 'CANCELLED'],
    [{ success: 1, failed: 0, skipped: 0, pending: 1 }, 'seller_sync_access_changed', 'CANCELLED'],
    [{ success: 1, failed: 0, skipped: 0, pending: 1 }, 'seller_sync_interrupted', 'INTERRUPTED'],
  ];
  for (const [counts, reason, expected] of cases) assert.equal(terminalStatus(counts, reason), expected);
});

test('exact run identifiers reject ambiguous query values', () => {
  assert.equal(runId('live-a2fc1'), 'live-a2fc1');
  for (const invalid of [null, undefined, [], ['live-a'], {}, 1, '', 'a,b', ' a', 'a b', 'a'.repeat(51)]) {
    assert.throws(() => runId(invalid), error => error.code === 'invalid_run_id' && error.status === 400);
  }
});

test('RS06 records one seller completion event inside the same transaction, only for a successful enabled sync', async t => {
  const flags = ['AUTOMATION_ENABLED', 'RULES_V2_DISPATCH_ENABLED'];
  const previous = flags.map(k => process.env[k]);
  t.after(() => flags.forEach((k, i) => {
    if (previous[i] === undefined) delete process.env[k];
    else process.env[k] = previous[i];
  }));
  flags.forEach(k => { process.env[k] = 'true'; });
  const run = { runId: 'sync-1', sellerId: 'seller-1', userId: 'worker', marketplace: 'amazon.in' };
  const db = fakePool([{ Id: run.runId, SellerScopeId: run.sellerId, ActorUserId: run.userId }]);
  const tx = {};
  let counts = { success: 2, failed: 0, skipped: 0, pending: 0 };
  const events = [];
  const store = new SellerLiveSyncStore({ sql, enqueueRuleSync: async (handle, event) => {
    assert.equal(handle, tx);
    assert.match(db.queries.at(-1), /UPDATE dbo.LiveSyncRuns SET Status=@status/);
    events.push(event);
  } });
  store.transaction = fn => fn(tx, db);
  store.fence = async () => {};
  store.snapshot = async () => ({ lastResult: counts });
  assert.equal((await store.finish(run)).status, 'COMPLETED');
  assert.deepEqual(events, [{ source: 'AMAZON_CATALOG', sellerId: run.sellerId, eventId: run.runId }]);
  await store.finish({ ...run, marketplace: 'amazon.com' });
  for (const reason of ['seller_sync_access_changed', 'seller_sync_timeout', 'seller_sync_failed']) {
    await store.finish(run, reason);
  }
  counts = { success: 1, failed: 1, skipped: 0, pending: 0 };
  assert.equal((await store.finish(run)).status, 'PARTIAL');
  counts = { ...counts, failed: 0 };
  process.env.RULES_V2_DISPATCH_ENABLED = 'false';
  await store.finish(run);
  assert.equal(events.length, 1);
  process.env.RULES_V2_DISPATCH_ENABLED = 'true';
  store.enqueueRuleSync = async () => { throw new Error('inbox unavailable'); };
  await assert.rejects(store.finish(run), /inbox unavailable/);
});

test('SQL schema absence refuses admission and never invokes a memory fallback', async () => {
  const store = new SellerLiveSyncStore({ sql, getPool: async () => fakePool([{ Ready: 0 }]) });
  let transactions = 0;
  store.transaction = async () => { transactions++; };
  await assert.rejects(store.admit({ sellerId: 's1', userId: 'manager' }), error => error.code === 'seller_sync_schema_unavailable' && error.status === 503);
  assert.equal(transactions, 0);
});

test('HTTP acceptance waits for durable admission, strips ownership and deduplicates execution', async () => {
  const service = serviceHarness();
  let resolveAdmission;
  let executed = 0;
  service._sellerRuns.admit = () => new Promise(resolve => { resolveAdmission = resolve; });
  service._executeSellerRun = async () => { executed++; return {}; };
  let returned = false;
  const pending = service.startSellerLiveSync('s1', { userId: 'manager' }).then(value => { returned = true; return value; });
  await new Promise(setImmediate);
  assert.equal(returned, false);
  assert.equal(executed, 0);
  resolveAdmission({ reused: false, run: { runId: 'live-1', sellerId: 's1', token: 'private-owner' }, snapshot: { status: 'QUEUED' } });
  assert.deepEqual(await pending, { accepted: true, sellerId: 's1', runId: 'live-1', status: 'QUEUED', reused: false });
  await new Promise(setImmediate);
  assert.equal(executed, 1);
  service._sellerRuns.admit = async () => ({ reused: true, run: { runId: 'live-1', token: 'private-owner' }, snapshot: { status: 'RUNNING' } });
  assert.equal((await service.startSellerLiveSync('s1')).reused, true);
  await new Promise(setImmediate);
  assert.equal(executed, 1);
});

test('seller trigger preserves actor and exact retry scope, surfaces admission failures', async () => {
  const calls = [];
  const controller = controllerHarness({ startSellerLiveSync: async (...args) => {
    calls.push(args); return { accepted: true, sellerId: 's1', runId: 'live-new', status: 'QUEUED', reused: false };
  } });
  const res = response();
  await controller.triggerLiveSync({ params: { sellerId: 's1' }, user: actor, body: { retryRunId: 'live-prior' } }, res);
  assert.deepEqual(calls, [['s1', { userId: 'manager', retryRunId: 'live-prior' }]]);
  assert.equal(res.payload.runId, 'live-new');
  const denied = response();
  await controller.triggerLiveSync({ params: { sellerId: 's1' }, user: { role: 'admin' } }, denied);
  assert.equal(denied.statusCode, 401);
  const failing = controllerHarness({ startSellerLiveSync: async () => { throw syncError('seller_sync_schema_unavailable', 'Migration required.', 503); } });
  const failed = response();
  await failing.triggerLiveSync({ params: { sellerId: 's1' }, user: actor }, failed);
  assert.equal(failed.statusCode, 503);
  assert.equal(failed.payload.success, false);
});

test('status uses the exact durable run and never promotes a missing local entry or old log', async () => {
  const calls = [];
  const pool = fakePool([]);
  const controller = controllerHarness({
    activeSyncs: { get() { throw new Error('Process map must not answer status'); } },
    getSellerLiveSyncStatus: async (...args) => {
      calls.push(args);
      return { runId: 'live-old', status: 'INTERRUPTED', terminal: true, lastResult: { success: 1, pending: 4 } };
    },
  }, pool);
  const res = response();
  await controller.getSellerSyncStatus({ params: { sellerId: 's1' }, query: { runId: 'live-old' }, user: actor }, res);
  assert.deepEqual(calls, [['s1', 'live-old']]);
  assert.equal(res.payload.liveSync.status, 'INTERRUPTED');
  assert.ok(!pool.queries.some(q => /SystemLogs/.test(q)));
  const bad = response();
  await controller.getSellerSyncStatus({ params: { sellerId: 's1' }, query: { runId: ['live-old'] }, user: actor }, bad);
  assert.equal(bad.statusCode, 400);
});

test('selected live admission excludes lifecycle-protected rows and returns each accepted run', async () => {
  const rows = [
    { Id: 'a1', SellerId: 's1', AsinCode: 'B000000001', Marketplace: 'amazon.in', Status: 'Active' },
    ...['Archived', 'Inactive', 'Paused'].map((Status, i) => ({ Id: `a${i + 2}`, SellerId: 's1', AsinCode: `B00000000${i + 2}`, Marketplace: 'amazon.in', Status })),
    { Id: 'a5', SellerId: 's1', AsinCode: 'B000000005', Marketplace: 'amazon.in', Status: 'Active', SellerPauseOwned: 1 },
  ];
  const calls = [];
  const controller = controllerHarness({ startSellerLiveSync: async (sellerId, options) => {
    calls.push(options); return { accepted: true, sellerId, runId: 'live-accepted', status: 'QUEUED' };
  } }, fakePool(rows));
  const res = response();
  await controller.syncAsinsLive({ user: actor, body: { asinIds: rows.map(r => r.Id) } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls, [{ asinCodes: ['B000000001'], userId: 'manager' }]);
  assert.equal(res.payload.syncing, 1);
  assert.equal(res.payload.runs[0].runId, 'live-accepted');
});

test('provider retries have one bounded budget and quota denial makes no provider call', async () => {
  let providerCalls = 0;
  let remaining = 10;
  const service = serviceHarness({
    gate: { accountKeyFor: id => id, getRemaining: async () => remaining, recordRequest: async () => true },
    sdk: { GetItemsRequestContent: class {} },
  });
  service._assertRun = async () => ({ run: { runId: 'live-test' } });
  service._sellerRuns.attempt = async () => {};
  service._rateLimit = async () => {};
  service._getCredInfo = () => ({ marketplace: 'amazon.in', partnerTag: 'test' });
  service._getSdkApi = () => ({ getItemsWithHttpInfo: async () => { providerCalls++; throw Object.assign(new Error('private provider body'), { status: 400 }); } });
  let credential = 0;
  service._selectBestCred = () => `alternate-${credential++}`;
  service._config.maxRetries = 2;
  service._config.retryDelay = 0;
  const batch = [{ Id: 'a1', AsinCode: 'B000000001' }];
  await assert.rejects(service._processBatch('s1', batch, 'first', null), /private provider body/);
  assert.equal(providerCalls, 3);
  remaining = 0;
  await assert.rejects(service._processBatch('s1', batch, 'first', null), error => error.code === 'CREATORS_TPD');
  assert.equal(providerCalls, 3);
});

test('seller sync only rotates private credentials for its admitted marketplace', () => {
  const template = { clientId: 'id', clientSecret: 'secret', consecutiveErrors: 0, lastUsed: 0 };
  const service = serviceHarness({ credentials: [
    { ...template, id: 'public-v3', marketplace: 'www.amazon.in', excludeFromRotation: true, lastUsed: Date.now() },
    { ...template, id: 'us', marketplace: 'www.amazon.com' },
    { ...template, id: 'india', marketplace: 'www.amazon.in' },
  ] });
  assert.equal(service._selectBestCred('amazon.in'), 'india');
  assert.equal(service._selectBestCred('amazon.com'), 'us');
  assert.equal(service._selectBestCred('amazon.co.uk'), null);
});

test('all pending batches remain deferred when no credential is available', async () => {
  const items = Array.from({ length: 24 }, (_, i) => ({ Id: `a${i}`, AsinCode: `B${String(i).padStart(9, '0')}`, Status: 'PENDING' }));
  const service = serviceHarness({ pool: fakePool(items), gate: { acquireLock: async () => ({ owner: 'owner' }), releaseLock: async () => {} } });
  const counts = { totalAsins: items.length, success: 0, failed: 0, skipped: 0, pending: items.length, duration: 0 };
  service._sellerRuns = {
    claim: async () => {}, fence: async () => {}, items: async () => items,
    finish: async (run, reason) => ({ runId: run.runId, sellerId: run.sellerId, status: terminalStatus(counts, reason), reason, terminal: true, lastResult: counts }),
  };
  service._freshLiveBatch = async rows => rows;
  service._selectBestCred = () => null;
  service._triggerPostSync = async () => {};
  const result = await service._executeSellerRun({ runId: 'live-all', sellerId: 's1', userId: 'manager' }, {});
  assert.equal(result.status, 'DEFERRED');
  assert.equal(result.success, false);
  assert.equal(result.pendingAsinsCount, 24);
  assert.equal(result.pendingAsinCodes.length, 24);
  assert.equal(service.activeSyncs.size, 0);
});

test('provider writes cannot run outside an admitted context', async () => {
  const service = serviceHarness();
  await assert.rejects(service._updateAsinFromLiveSync('a1', 's1', {}), error => error.code === 'seller_sync_lease_lost');
});

test('global start waits for its own persisted run and refuses contention or late admission', async () => {
  const service = serviceHarness();
  service._globalSyncProgress = { runId: 'previous-run', status: 'COMPLETED' };
  let accept;
  service.syncAllSellers = options => { accept = options._onAdmitted; return new Promise(() => {}); };
  let returned = false;
  const pending = service.startGlobalSync({ userId: 'manager' }).then(value => { returned = true; return value; });
  await new Promise(setImmediate);
  assert.equal(returned, false);
  assert.equal(accept({ accepted: true, runId: 'new-run', status: 'STARTED' }), true);
  assert.equal((await pending).runId, 'new-run');
  service.syncAllSellers = async () => ({ status: 'IN_PROGRESS', error: 'Another worker owns the run' });
  const duplicate = await service.startGlobalSync();
  assert.equal(duplicate.accepted, false);
  assert.equal(duplicate.runId, undefined);
  service._config.globalAdmissionMs = 5;
  service.syncAllSellers = options => { accept = options._onAdmitted; return new Promise(() => {}); };
  await assert.rejects(service.startGlobalSync(), error => error.code === 'seller_sync_admission_timeout');
  assert.equal(accept({ accepted: true, runId: 'too-late' }), false);
});

test('global SQL setup failure rejects admission without using an old run', async () => {
  const service = serviceHarness();
  service._globalSyncProgress = { runId: 'previous-run' };
  service.syncAllSellers = async () => { throw syncError('seller_sync_schema_unavailable', 'Migration required.', 503); };
  await assert.rejects(service.startGlobalSync(), error => error.status === 503);
});

test('global execution retains one lock and persists counters from actual fresh outcomes', async () => {
  let acquires = 0;
  let releases = 0;
  let saved;
  let finished;
  const done = new Promise(resolve => { finished = resolve; });
  const tracker = {
    startRun: async () => 'global-fresh', startSeller: async () => {},
    updateSellerProgress: async () => {}, completeSeller: async () => {},
    completeRun: async (status, counts) => { saved = { status, counts }; finished(); },
  };
  const service = serviceHarness({
    pool: fakePool([{ Id: 's1', Name: 'Seller', AsinCount: 2, IncompleteCount: 0 }]), tracker,
    gate: {
      acquireLock: async () => { acquires++; return { owner: 'single-owner' }; },
      releaseLock: async () => { releases++; }, clearGlobalSyncAbort: async () => {},
      getGlobalSyncAbort: async () => null, setGlobalSyncState: async () => {},
    },
    completeness: { buildHardPredicate: () => '1=1', getSellerCompleteness: async () => ({ total: 2, complete: 2, incomplete: 0 }), getMissingFieldBreakdown: async () => ({}) },
  });
  service.syncSellerLiveData = async (_seller, options) => {
    assert.equal(options.userId, 'manager');
    return { status: 'FAILED', terminal: true, success: false, totalAsins: 2, updatedAsins: 0, failedAsins: 2,
      pendingAsinsCount: 0, pausedReason: 'seller_sync_failed', itemResults: [{ asinId: 'a1', status: 'FAILED' }, { asinId: 'a2', status: 'FAILED' }] };
  };
  const accepted = await service.startGlobalSync({ userId: 'manager' });
  assert.equal(accepted.runId, 'global-fresh');
  await done;
  assert.equal(acquires, 1);
  assert.equal(releases, 1);
  assert.equal(saved.status, 'FAILED');
  assert.equal(saved.counts.processedSellers, 1);
  assert.equal(saved.counts.successfulSellers, 0);
  assert.equal(saved.counts.failedSellers, 1);
  assert.equal(saved.counts.failedAsins, 2);
  assert.equal(saved.counts.updatedAsins, 0);
});

test('completeness attempts reconcile unique item states and cannot promote failed refresh to success', () => {
  const service = serviceHarness();
  const counts = service._reconcileSellerAttempts([
    { itemResults: [{ asinId: 'a1', status: 'COMPLETED' }, { asinId: 'a2', status: 'COMPLETED' }] },
    { itemResults: [{ asinId: 'a1', status: 'FAILED' }] },
  ]);
  assert.deepEqual(counts, { totalAsins: 2, updated: 1, failed: 1, skipped: 0, pending: 0 });
});

test('SQL deadlocks retry only a bounded transaction, not an external operation', async () => {
  let attempts = 0;
  let commits = 0;
  class Transaction { async begin() {} async rollback() {} async commit() { commits++; } }
  const store = new SellerLiveSyncStore({ sql: { Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 4 }, Request: class {} }, getPool: async () => ({}) });
  const value = await store.transaction(async () => {
    attempts++;
    if (attempts < 3) throw Object.assign(new Error('deadlock'), { number: 1205 });
    return 'committed';
  });
  assert.equal(value, 'committed');
  assert.equal(attempts, 3);
  assert.equal(commits, 1);
  attempts = 0;
  await assert.rejects(store.transaction(async () => { attempts++; throw Object.assign(new Error('deadlock'), { number: 1205 }); }));
  assert.equal(attempts, 3);
});

test('a successful partial API batch sends only missing or ambiguous catalog identities to one native fallback', async () => {
  const asins = Array.from({ length: 6 }, (_, i) => ({ Id: `row${i}`, AsinCode: `B00000000${i}` }));
  const run = { sellerId: 's1', userId: 'manager', runId: 'live-test', token: 'lease' };
  const states = new Map(asins.map(a => [a.Id, 'PENDING']));
  const catalogWrites = [];
  const queue = [];
  const service = serviceHarness({
    gate: { accountKeyFor: id => id, getRemaining: async () => 20, recordRequest: async () => true, setPolicyFromHeader() {} },
    sdk: { GetItemsRequestContent: class {} },
    scraper: {
      async startJob(input) { queue.push(input); return { jobId: 'child', accepted: true, status: 'QUEUED' }; },
      async getJobStatus() { return { status: 'PARTIAL' }; },
      async getJobDetails() {
        return queue[0].asins.map(row => ({ AsinId: row.Id, SellerId: 's1', Status: row.Id === 'row4' ? 'FAILED' : 'COMPLETED' }));
      },
    },
  });
  const marked = { isBuyBoxWinner: true, merchantInfo: { id: 'A1' } };
  const items = [
    { asin: asins[0].AsinCode, offersV2: { listings: [marked] } },
    { asin: asins[1].AsinCode, itemInfo: { title: { displayValue: 'Known title' } }, offersV2: { listings: [{ ...marked, isBuyBoxWinner: false }] } },
    { asin: asins[2].AsinCode },
    { asin: asins[3].AsinCode, offersV2: { listings: [marked, marked] } },
    { asin: asins[5].AsinCode, offersV2: { listings: [{ isBuyBoxWinner: true, merchantInfo: { name: 'Cocoblu Retail' } }] } },
    { asin: 'B999999999', offersV2: { listings: [marked] } },
  ];
  service._assertRun = async () => ({run});
  service._freshLiveBatch = async rows => rows;
  service._sellerRuns.attempt = async () => {};
  service._sellerRuns.items = async () => asins.map(a => ({...a, Status: states.get(a.Id)}));
  service._sellerRuns.mark = async (_run, id, status) => { states.set(id, status); };
  service._rateLimit = async () => {};
  service._getCredInfo = () => ({ marketplace: 'amazon.in', partnerTag: 'test' });
  service._getSdkApi = () => ({ getItemsWithHttpInfo: async () => ({ data: { itemsResult: { items } } }) });
  service._updateAsinFromLiveSync = async (id, seller, item, row, scrape, name, capture, options) => {
    catalogWrites.push(id);
    if (options.complete) states.set(id, 'COMPLETED');
  };
  await service._processBatch('s1', asins, 'cred', null);
  assert.deepEqual(catalogWrites, ['row0', 'row1', 'row3', 'row5']);
  await service._runScraperFallback(run, asins.filter(a => states.get(a.Id) === 'PENDING'));
  assert.equal(queue.length, 1);
  assert.deepEqual(queue[0].asins.map(a => a.Id), ['row1', 'row2', 'row3', 'row4', 'row5']);
  assert.equal(queue[0].jobType, 'API_FALLBACK');
  assert.equal(queue[0].parentRunId, run.runId);
  assert.equal(queue[0].parentLeaseToken, run.token);
  assert.equal(queue[0].userId, 'manager');
  assert.deepEqual([...states.values()], ['COMPLETED', 'COMPLETED', 'COMPLETED', 'COMPLETED', 'FAILED', 'COMPLETED']);
});

test('seller admission queues the exact selected Amazon records and preserves automatic opt-in', async () => {
  const starts = [];
  const actors = [];
  const seller = { Id: 's1', Marketplace: 'amazon.in' };
  const runner = {
    getSellerAsins: async () => [{ Id: 'a1', AsinCode: 'B000000001' }, { Id: 'a2', AsinCode: 'B000000002' }],
    startJob: async input => { starts.push(input); return { accepted: true, jobId: 'job1', status: 'QUEUED', total: input.asins.length }; },
  };
  const { admitSellerScrape } = load('../services/sellerScrapeAdmission.js', {
    '../database/db': { getPool: async () => ({}), sql },
    './sellerSyncExecutionAccess': { syncError, assertSyncExecutionAccess: async ctx => { actors.push(ctx.userId); return { seller }; } },
    './playwrightScraperRunner': runner,
    './ajioScraperService': { scrapeAllSellerProducts() { throw Error('Ajio must never run on a selected or Amazon item.'); } },
  });
  const old = process.env.AUTOMATION_ENABLED;
  try {
    delete process.env.AUTOMATION_ENABLED;
    assert.equal((await admitSellerScrape('s1', 'manager', { asinIds: ['a1'], automatic: true })).status, 'SKIPPED');
    const manual = await admitSellerScrape('s1', 'manager', { asinCodes: ['b000000002', 'B000000002'] });
    assert.deepEqual([manual.provider, manual.jobId, manual.status], ['playwright', 'job1', 'QUEUED']);
    assert.deepEqual(starts[0].asins.map(a => a.Id), ['a2']);
    assert.equal(starts[0].targetType, 'BULK');
    process.env.AUTOMATION_ENABLED = 'true';
    assert.equal((await admitSellerScrape('s1', 'manager', { automatic: true })).total, 2);
    assert.equal(starts[1].targetType, 'SELLER');
    seller.Marketplace = 'ajio';
    await assert.rejects(admitSellerScrape('s1', 'manager', { asinIds: ['a1'] }), { code: 'seller_sync_marketplace' });
    assert.deepEqual(actors, ['manager', 'manager', 'manager', 'manager']);
    assert.equal(starts.length, 2);
  } finally {
    if (old === undefined) delete process.env.AUTOMATION_ENABLED;
    else process.env.AUTOMATION_ENABLED = old;
  }
});
