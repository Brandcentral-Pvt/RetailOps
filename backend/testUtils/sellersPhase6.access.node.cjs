'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const security = require('../services/sellerSecurity');
const jobAccess = require('../services/scraperJobAccess');
const sqlType = () => 'sql-type';
const sql = { VarChar: sqlType, NVarChar: sqlType, Int: sqlType, Bit: sqlType, MAX: -1 };
function isolated(file, overrides, globals = {}, globalName = null) {
  const filename = path.resolve(__dirname, file), nativeRequire = createRequire(filename), module = { exports: {} };
  const sandbox = { module, exports: module.exports, require: id => Object.hasOwn(overrides, id) ? overrides[id] : nativeRequire(id), console, Buffer, process, Date, setTimeout, clearTimeout, ...globals };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  return globalName ? sandbox[globalName] : module.exports;
}
function executionFixture() {
  const state = {
    account: { Id: 'manager', RoleId: 'manager-role', IsActive: true, RoleActive: true, RoleName: 'brand_manager', SetupCompletedAt: new Date(), IsFirstLogin: false },
    permissions: ['scraping_manage', 'marketplace_amazon'], assigned: ['seller-a'],
    seller: { Id: 'seller-a', Name: 'Seller A', Marketplace: 'amazon.in', IsActive: true },
  };
  const pool = { request() { return { input() { return this; }, async query(query) {
    if (query.includes('FROM dbo.Users')) return { recordset: state.account ? [state.account] : [] };
    if (query.includes('FROM Permissions P')) return { recordset: state.permissions.map(Name => ({ Name })) };
    if (query.includes('SELECT Id, Name FROM Permissions')) return { recordset: ['scraping_manage', 'marketplace_amazon', 'marketplace_ajio'].map(Name => ({ Id: Name, Name })) };
    if (query.includes('FROM UserSellers')) return { recordset: state.assigned.map(SellerId => ({ SellerId })) };
    if (query.includes('FROM dbo.Sellers')) return { recordset: state.seller ? [state.seller] : [] };
    throw new Error('Unexpected execution-access query');
  } }; } };
  const profiles = isolated('../services/accessProfileService.js', { '../database/db': { sql } });
  const access = isolated('../services/sellerSyncExecutionAccess.js', { './accessProfileService': profiles });
  return { state, pool, check: opts => access.assertSyncExecutionAccess({ pool, sql, sellerId: 'seller-a', userId: 'manager', ...opts }) };
}

test('background commits reread the effective permission and assignment after acceptance', async () => {
  const f = executionFixture();
  assert.equal((await f.check()).user.Id, 'manager');
  f.state.permissions = ['marketplace_amazon'];
  await assert.rejects(f.check(), e => e.code === 'seller_sync_access_changed');
  f.state.permissions = ['scraping_manage', 'marketplace_amazon'];
  f.state.assigned = [];
  await assert.rejects(f.check(), e => e.code === 'seller_sync_access_changed');
  f.state.assigned = ['seller-a'];
  f.state.account.ExcludedPermissions = '["scraping_manage"]';
  await assert.rejects(f.check(), e => e.code === 'seller_sync_access_changed');
});

test('background execution stops for disabled accounts, roles and expired or reset sessions', async () => {
  for (const update of [{ IsActive: false }, { RoleActive: false }, { ForcePasswordReset: true },
    { PasswordExpiresAt: new Date('2000-01-01') }, { IsFirstLogin: true, SetupCompletedAt: null }]) {
    const f = executionFixture();
    Object.assign(f.state.account, update);
    await assert.rejects(f.check(), e => e.code === 'seller_sync_access_changed');
  }
  const missing = executionFixture(); missing.state.account = null;
  await assert.rejects(missing.check(), e => e.code === 'seller_sync_access_changed');
});

test('marketplace revocation and paused or removed sellers stop background catalog writes', async () => {
  const f = executionFixture();
  f.state.permissions = ['scraping_manage', 'marketplace_ajio'];
  await assert.rejects(f.check(), e => e.code === 'seller_sync_access_changed');
  f.state.permissions = ['scraping_manage'];
  f.state.seller.IsActive = false;
  await assert.rejects(f.check(), e => e.code === 'seller_sync_paused' && e.status === 409);
  assert.equal((await f.check({ active: false })).seller.IsActive, false);
  f.state.seller = null;
  await assert.rejects(f.check(), e => e.status === 404);
});

test('trusted schedules still require an explicit active seller and malformed identities fail closed', async () => {
  const f = executionFixture();
  f.state.account = null;
  assert.equal((await f.check({ userId: null })).seller.Id, 'seller-a');
  for (const sellerId of ['', '*', 'all', 'seller-a,seller-b', ' seller-a', 'seller-a\n', ['seller-a']]) {
    await assert.rejects(f.check({ sellerId, userId: null }), e => e.status === 400);
  }
  f.state.seller.IsActive = false;
  await assert.rejects(f.check({ userId: null }), e => e.code === 'seller_sync_paused');
});

test('public job records never expose lease tokens, actor context or provider errors', () => {
  const secret = 'provider-token-secret';
  const job = jobAccess.publicJob({ Id: 'job-a', Status: 'PARTIAL', TotalAsins: 3, CompletedAsins: 1, FailedAsins: 1, SkippedAsins: 1,
    LeaseToken: secret, LeaseExpiresAt: 'private', ActorContext: secret, Error: `credential ${secret}` });
  assert.equal(job.Status, 'PARTIAL'); assert.equal(job.SkippedAsins, 1);
  assert.ok(!JSON.stringify(job).includes(secret));
  assert.ok(!Object.hasOwn(job, 'LeaseToken'));
  const detail = jobAccess.publicDetail({ Id: 'item-a', AsinId: 'asin-a', Status: 'FAILED', AttemptToken: secret, Error: secret });
  assert.equal(detail.Status, 'FAILED'); assert.ok(!JSON.stringify(detail).includes(secret));
});

test('history refuses unbounded limits, unknown status and malformed job IDs before querying', async () => {
  let reads = 0;
  const pool = { request() { reads++; throw new Error('Must not query'); } };
  for (const limit of [0, -1, 101, Infinity, 1.5, '20']) await assert.rejects(jobAccess.listScraperJobs({ pool, sql, limit }), e => e.status === 400);
  for (const status of ['IDLE', '', ['RUNNING']]) await assert.rejects(jobAccess.listScraperJobs({ pool, sql, status }), e => e.status === 400);
  for (const jobId of ['', '*', 'job one', 'job1,job2', ['job']]) await assert.rejects(jobAccess.checkedScraperJob({ pool, sql, jobId }), e => e.status === 400);
  assert.equal(reads, 0);
});

function routeFixture() {
  const handlers = new Map(), started = [], cancelled = [], requests = [];
  const catalog = [{ Id: 'asin-a', AsinCode: 'B000000001', SellerId: 'seller-a' }, { Id: 'asin-b', AsinCode: 'B000000002', SellerId: 'seller-b' }];
  const actor = { Id: 'manager', role: { name: 'brand_manager' }, assignedSellers: ['seller-a', 'seller-b'], permissions: ['scraping_manage'] };
  const pool = { request() {
    const bindings = {};
    return { input(k, type, value) { bindings[k] = value; return this; }, async query(query) {
      requests.push({ query, bindings });
      if (query.includes('FROM dbo.Sellers')) return { recordset: [{ Id: bindings.id, Name: 'Seller', Marketplace: 'amazon.in', IsActive: true }] };
      if (query.includes('FROM dbo.Asins')) return { recordset: catalog.filter(row => (!bindings.sellerId || row.SellerId === bindings.sellerId) && JSON.parse(bindings.ids).includes(row.Id)) };
      throw new Error('Unexpected route query');
    } };
  } };
  let unavailable = false;
  const router = { use() {}, get(route, ...middleware) { handlers.set('GET ' + route, middleware.at(-1)); }, post(route, ...middleware) { handlers.set('POST ' + route, middleware.at(-1)); } };
  const pass = (req, res, next) => next();
  isolated('../routes/scraperRoutes.js', {
    express: { Router: () => router }, '../database/db': { getPool: async () => pool, sql },
    '../middleware/auth': { authenticate: pass, requirePermission: () => pass, requireAnyPermission: () => pass },
    '../middleware/sellerSyncAccess': { bodySeller: pass, bulkAsins: pass, singleSeller: () => pass, globalSync: pass, checkAsinRows: async (req, ids) => {
      if (!Array.isArray(ids) || ids.length > 500 || !ids.length || ids.some(id => !catalog.some(row => row.Id === id))) throw security.invalid('Invalid selected records.');
    } },
    '../services/playwrightScraperService': {}, '../services/ajioScraperService': {},
    '../services/playwrightScraperRunner': { getSellerAsins: async () => [], startJob: async value => { started.push(value); return { jobId: 'job-a', accepted: true }; },
      cancelJob: async (...args) => { cancelled.push(args); return { cancelled: true }; } },
    '../services/scraperJobAccess': { ...jobAccess, checkedScraperJob: async () => {
      if (unavailable) throw Object.assign(new Error('Unavailable.'), { status: 404, code: 'sync_job_not_found' });
      return { Id: 'job-a' };
    } },
  });
  return { started, cancelled, requests, catalog, unavailable: () => { unavailable = true; }, async call(route, { body = {}, params = {}, user = actor } = {}) {
    const res = { statusCode: 200, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
    await handlers.get(route)({ body, params, user, query: {} }, res);
    return res;
  } };
}

test('seller-specific synchronization binds the seller and rejects another assigned seller selection', async () => {
  const f = routeFixture();
  const result = await f.call('POST /sync-seller/:sellerId', { params: { sellerId: 'seller-a' }, body: { asinIds: ['asin-a'] } });
  assert.equal(result.statusCode, 200); assert.equal(result.body.jobId, 'job-a');
  assert.equal(f.started[0].asins[0].Id, 'asin-a'); assert.equal(f.started[0].userId, 'manager');
  assert.equal(f.requests.find(item => item.query.includes('FROM dbo.Asins')).bindings.sellerId, 'seller-a');
  const foreign = await f.call('POST /scrape/start', { body: { sellerId: 'seller-a', asinIds: ['asin-b'] } });
  assert.equal(foreign.statusCode, 403); assert.equal(f.started.length, 1);
});

test('HTTP starts cannot acquire trusted-schedule identity and empty selection is honestly skipped', async () => {
  const f = routeFixture();
  const empty = await f.call('POST /scrape/start', { body: { sellerId: 'seller-a' } });
  assert.equal(empty.body.status, 'SKIPPED'); assert.equal(empty.body.jobId, undefined);
  const result = await f.call('POST /scrape/start', { body: { sellerId: 'seller-a', asinIds: ['asin-a'] },
    user: { role: { name: 'admin' }, permissions: ['scraping_manage'] } });
  assert.equal(result.statusCode, 403); assert.equal(f.started.length, 0);
});

test('cancellation checks job visibility first and passes the actor for transactional revalidation', async () => {
  const f = routeFixture();
  const result = await f.call('POST /scrape/cancel/:jobId', { params: { jobId: 'job-a' } });
  assert.equal(result.statusCode, 200); assert.deepEqual(Array.from(f.cancelled[0]), ['job-a', 'manager']);
  f.unavailable();
  const rejected = await f.call('POST /scrape/cancel/:jobId', { params: { jobId: 'job-a' } });
  assert.equal(rejected.statusCode, 404); assert.equal(f.cancelled.length, 1);
});

async function schedulerFixture(statuses) {
  const starts = [], sellerResults = [], runResults = [];
  const log = { info() {}, warn() {}, error() {} };
  const noop = async () => {};
  const tracker = { startRun: noop, startSeller: noop, startJob: noop, updateJob: noop, updateSellerProgress: noop,
    completeSeller: async (...args) => sellerResults.push(args), completeRun: async (...args) => runResults.push(args) };
  const pool = { config: {}, request() { return { async query(query) {
    return { recordset: query.includes('SELECT Id FROM Sellers') ? [{ Id: 'seller-a' }] : [] };
  } }; } };
  const remaining = () => starts.length < statuses.length;
  const scheduler = isolated('../services/schedulerService.js', {
    'node-cron': { schedule: (expression, run) => ({ run, stop() {} }) },
    '../database/db': { sql: { ...sql, ConnectionPool: class {
      async connect() {}
      async close() {}
      request() { return { input() { return this; }, async query() { return { recordset:[{result:0}] }; } }; }
    } }, getPool: async () => pool },
    './sellerScrapeAdmission': {}, '../controllers/sellerAsinTrackerController': {}, './autoTagService': {},
    '../utils/logger': { service: () => log }, './WebhookService': {}, './queueService': {}, '../jobs/queueDefinitions': { QUEUES: {} },
    './creatorsApiRateGate': { acquireLock: async () => 'lock', releaseLock: noop }, './syncTracker': { ScraperTracker: tracker },
    './playwrightScraperRunner': {
      getSellerAsins: async () => [{ Id: 'asin-a', AsinCode: 'B000000001' }],
      startJob: async value => { starts.push(value); return { jobId: 'job-' + starts.length }; },
      waitForJob: async () => ({ status: statuses[starts.length - 1] || 'FAILED', completedAsins: statuses[starts.length - 1] === 'COMPLETED' ? 1 : 0, failedAsins: 0 }),
    },
    './asinCompletenessService': {
      getSellersOrderedByIncompleteness: async () => [{ id: 'seller-a', totalAsins: 1, completeAsins: 0, incompleteAsins: 1 }],
      getSellerCompleteness: async () => ({ total: 1, complete: remaining() ? 0 : 1, incomplete: remaining() ? 1 : 0, percent: remaining() ? 0 : 100 }),
      listIncompleteAsins: async () => [{ Id: 'asin-a', AsinCode: 'B000000001' }], getMissingFieldBreakdown: async () => ({ missingRating: 1 }),
    },
  }, { process: { env: { SCRAPER_CRON_ENABLED: 'true', SCRAPER_CRON_MAX_ATTEMPTS_PER_SELLER: '3', AJIO_SCRAPER_CRON_ENABLED: 'false' } } });
  await scheduler.scheduleJobs();
  await scheduler.jobs.playwrightScraperSync.run();
  return { starts, sellerResults, runResults };
}

test('scheduled scraper cancellation cannot be undone by the next completeness retry', async () => {
  const f = await schedulerFixture(['CANCELLED', 'COMPLETED']);
  assert.equal(f.starts.length, 1);
  assert.equal(f.sellerResults[0][1], 'CANCELLED');
  assert.equal(f.runResults[0][0], 'FAILED');
  assert.equal(f.runResults[0][1].completeSellers, 0);
});

test('scheduled completeness retries retain internal catalog IDs and count only actual completion', async () => {
  const f = await schedulerFixture(['PARTIAL', 'COMPLETED']);
  assert.equal(f.starts.length, 2);
  assert.equal(f.starts[1].asins[0].Id, 'asin-a');
  assert.equal(f.starts[1].asins[0].AsinCode, 'B000000001');
  assert.equal(f.runResults[0][0], 'COMPLETED');
  assert.equal(f.runResults[0][1].totalAsinsScraped, 1);
});

function oosDispatchFixture(result) {
  const job = { Id: 'oos-job', SellerId: 'seller-a', Channel: 'amazon.in', AsinCode: 'B000000001',
    RequestedBy: 'manager', RequestedAt: new Date('2026-11-30T10:00:00Z'), DispatchAttempt: 0 };
  const calls = [], resolved = [], timers = [];
  let observations = 0;
  const pool = { request() { const bindings = {}; return {
    input(key, type, value) { bindings[key] = value; return this; }, async query(query) {
      if (query.includes('SELECT TOP 1 * FROM OosResyncJobs')) return { recordset: [{ ...job }] };
      if (query.startsWith('UPDATE OosResyncJobs')) {
        job.Status = bindings.status;
        if (bindings.dispatchAttempt !== undefined) job.DispatchAttempt = bindings.dispatchAttempt;
        return { recordset: [] };
      }
      if (query.includes('FROM Asins')) { observations++; return { recordset: [{ Availability: 'InStock', LastScrapedAt: new Date('2026-11-30T10:01:00Z') }] }; }
      throw new Error('Unexpected OOS query');
    },
  }; } };
  const dispatch = isolated('../services/oos/oosSyncService.js', {
    '../../database/db': { getPool: async () => pool, sql },
    './oosPolicy': { applyResyncVerification: () => ({ resolved: true, status: 'IN_STOCK' }) },
    './oosPolicyService': {}, './oosReconciliationService': {},
    './oosIncidentService': { resolveForAsin: async value => { resolved.push(value); } },
    '../liveDataSyncService': { syncSellerLiveData: async (...args) => { calls.push(args); if (result instanceof Error) throw result; return result; } },
  }, { console: { error() {} }, setTimeout: callback => { timers.push(callback); return 1; } }, 'dispatchResync');
  return { job, calls, resolved, timers, observations: () => observations,
    run: () => dispatch(job.SellerId, job.AsinCode, job.Channel, job.Id) };
}

test('OOS adapter keeps the requesting actor and verifies only a confirmed successful live run', async () => {
  const f = oosDispatchFixture({ runId: 'live-one', sellerId: 'seller-a', status: 'COMPLETED', terminal: true, success: true });
  await f.run();
  assert.equal(f.calls[0][1].userId, 'manager');
  assert.equal(f.calls[0][1].asinCodes[0], 'B000000001');
  assert.equal(f.job.Status, 'VERIFIED_RECOVERED'); assert.equal(f.resolved.length, 1);
  const missingActor = oosDispatchFixture({}); missingActor.job.RequestedBy = null;
  await missingActor.run();
  assert.equal(missingActor.calls.length, 0); assert.equal(missingActor.job.Status, 'FAILED');
});

test('OOS adapter never resolves an incident from reused or deferred work and keeps retries bounded', async () => {
  for (const status of ['RUNNING', 'DEFERRED', 'PARTIAL']) {
    const f = oosDispatchFixture({ runId: 'live-one', sellerId: 'seller-a', status, terminal: status !== 'RUNNING', success: false });
    await f.run();
    assert.equal(f.job.Status, 'QUEUED'); assert.equal(f.job.DispatchAttempt, 1);
    await f.run(); await f.run();
    assert.equal(f.job.Status, 'FAILED'); assert.equal(f.job.DispatchAttempt, 3);
    assert.equal(f.timers.length, 2); assert.equal(f.observations(), 0); assert.equal(f.resolved.length, 0);
  }
});

test('OOS adapter does not retry a background sync after its actor loses access', async () => {
  const f = oosDispatchFixture(Object.assign(new Error('Access changed'), { code: 'seller_sync_access_changed' }));
  await f.run();
  assert.equal(f.calls.length, 1); assert.equal(f.job.Status, 'FAILED');
  assert.equal(f.timers.length, 0); assert.equal(f.observations(), 0);
});
