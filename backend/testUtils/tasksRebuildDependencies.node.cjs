'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const catalog = require('../services/catalog/buyBoxObservation');
const policy = require('../services/taskAccess/policy');

// Load actual entry points with external effects replaced. Any dependency on
// the retired PEMS directory fails, so a working stub cannot conceal that edge.
function load(relative, stubs = {}) {
  const filename = path.resolve(__dirname, relative);
  const entry = new Module(filename);
  const requireFrom = Module.createRequire(filename);
  entry.require = name => {
    assert.ok(!/(^|\/)pems(\/|$)/.test(name), `Shared entry point still imports ${name}`);
    return Object.hasOwn(stubs, name) ? stubs[name] : requireFrom(name);
  };
  entry._compile(fs.readFileSync(filename, 'utf8'), filename);
  return entry.exports;
}
function response() {
  return { statusCode: 200, payload: null, status(value) { this.statusCode = value; return this; }, json(value) { this.payload = value; return this; } };
}
function rowsPool(results) {
  const queries = [];
  return { queries, request() {
    const inputs = {};
    return { input(name, type, value) { inputs[name] = value; return this; }, async query(query) {
      queries.push({ query, inputs });
      assert.ok(results.length, 'Unexpected database request');
      return { recordset: results.shift() };
    } };
  } };
}
function withEnvironment(values, fn) {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  return Promise.resolve().then(fn).finally(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}
const type = () => ({});
const sql = { VarChar: type, NVarChar: type, Decimal: type, DateTime2: type, Char: type };

test('compatibility imports share policy and raw observation functions without a second authority', () => {
  assert.equal(require('../services/pems/pemsPolicy'), policy);
  assert.equal(require('../services/pems/sellerScope'), require('../services/taskAccess/sellerScope'));
  const prior = require('../services/pems/replacementBuyBoxContract');
  for (const name of ['normalizeRawOffer', 'captureEnabled', 'captureCreatorObservation']) assert.equal(prior[name], catalog[name]);
});

test('shared capture preserves raw candidate, exact identity and unknown observation freshness', async () => {
  await withEnvironment({ NODE_ENV: 'test', PEMS_REPLACEMENT_FOUNDATION_ENABLED: 'true', PEMS_REPLACEMENT_BBX_CAPTURE_ENABLED: 'true' }, async () => {
    const pool = rowsPool([[]]);
    const input = { runId: 'run-1', requestId: 'request-1', sellerId: 'seller-1', catalogId: 'catalog-1', asinCode: 'B000000001', marketplace: 'amazon.in', receivedAt: '2026-12-02T10:00:00Z', rawItem: { asin: 'B000000001', offersV2: { listings: [{ isBuyBoxWinner: true, merchantInfo: { id: 'MERCHANT1' }, price: { money: { amount: 123, currency: 'INR' } } }] } } };
    assert.equal(await catalog.captureCreatorObservation(pool, sql, input), true);
    assert.equal(pool.queries[0].inputs.seller, 'seller-1');
    assert.equal(pool.queries[0].inputs.catalog, 'catalog-1');
    assert.equal(pool.queries[0].inputs.merchant, 'MERCHANT1');
    assert.equal(pool.queries[0].inputs.diagnostic, 'FRESHNESS_NOT_ESTABLISHED');
    assert.match(pool.queries[0].query, /@received,NULL,@hash/);
    assert.equal(await catalog.captureCreatorObservation(pool, sql, { ...input, asinCode: 'B000000002' }), false);
    assert.equal(await catalog.captureCreatorObservation(pool, sql, { ...input, marketplace: 'amazon.com' }), false);
    assert.equal(pool.queries.length, 1);
  });
});

test('shared capture remains disabled in production even with both capture flags enabled', async () => {
  await withEnvironment({ NODE_ENV: 'production', PEMS_REPLACEMENT_FOUNDATION_ENABLED: 'true', PEMS_REPLACEMENT_BBX_CAPTURE_ENABLED: 'true' }, async () => {
    const pool = rowsPool([]);
    assert.equal(await catalog.captureCreatorObservation(pool, sql, {}), false);
    assert.equal(pool.queries.length, 0);
  });
});

const actor = { Id: 'employee', role: 'brand_manager', assignedSellers: ['seller-1'] };
const task = { Id: 'task-1', AssignedTo: 'employee', ReviewerId: 'reviewer', SellerId: 'seller-1' };

test('extracted access policy retains seller revocation, assignment and review independence', () => {
  assert.equal(policy.canViewTask(actor, task), true);
  assert.equal(policy.canActOnTask(actor, task), true);
  assert.equal(policy.canActOnTask({ ...actor, assignedSellers: [] }, task), false);
  assert.equal(policy.canActOnTask({ ...actor, Id: 'stranger' }, task), false);
  assert.equal(policy.canReviewTask({ ...actor, role: 'admin' }, task), false);
  assert.equal(policy.canReviewTask({ ...actor, Id: 'reviewer' }, task), true);
  assert.equal(policy.canViewTask(null, task), false);
});

test('OOS run authorization still binds run, task and current seller scope after extraction', async () => {
  for (const [user, seller, expected] of [[actor, 'seller-1', 200], [{ ...actor, assignedSellers: [] }, 'seller-1', 403], [actor, 'seller-2', 403]]) {
    const pool = rowsPool([
      [{ Id: 'run-1', SellerId: seller }],
      [{ Id: 'binding-1', TaskInstanceId: 'task-1', SellerId: 'seller-1', OosRunId: 'run-1' }],
      [task],
    ]);
    const middleware = load('../middleware/oosTaskAccess.js', { '../database/db': { getPool: async () => pool, sql } });
    const req = { params: { id: 'run-1' }, query: {}, body: {}, user };
    const res = response();
    let next = false;
    await middleware.requireOosRunAccess()(req, res, () => { next = true; });
    assert.equal(res.statusCode, expected);
    assert.equal(next, expected === 200);
    if (next) { assert.equal(req.oosTask.Id, 'task-1'); assert.equal(req.oosBinding.Id, 'binding-1'); }
  }
});

test('OOS historical exports retain binding and seller authorization', async () => {
  for (const [user, expected] of [[actor, 200], [{ ...actor, assignedSellers: [] }, 403]]) {
    const pool = rowsPool([
      [{ Id: 'export-1', RunId: 'run-1', TaskInstanceId: 'task-1', SellerId: 'seller-1' }],
      [{ Id: 'binding-1', TaskInstanceId: 'task-1', SellerId: 'seller-1', OosRunId: 'run-1' }],
      [task],
    ]);
    const middleware = load('../middleware/oosTaskAccess.js', { '../database/db': { getPool: async () => pool, sql } });
    const req = { params: { exportId: 'export-1' }, query: {}, body: {}, user };
    const res = response();
    let next = false;
    await middleware.requireOosExportAccess({ mode: 'view' })(req, res, () => { next = true; });
    assert.equal(res.statusCode, expected);
    assert.equal(next, expected === 200);
  }
});

function routeHarness(name) {
  const routes = [];
  const router = Object.fromEntries(['get', 'post'].map(method => [method, (url, ...handlers) => routes.push({ method, url, handlers })]));
  const ctrl = new Proxy({}, { get: (target, key) => target[key] ||= (() => key) });
  const auth = () => {};
  const multer = () => ({ single: () => () => {} });
  multer.memoryStorage = () => ({});
  load(`../routes/catalog/${name}.js`, {
    express: { Router: () => router }, multer,
    '../../middleware/auth': { auth },
    '../../controllers/catalog/liveDataController': ctrl,
    '../../controllers/catalog/liveSyncTrackerController': ctrl,
    '../../services/creatorsApiCredentials': { getStats: () => ({}) },
  });
  return { routes, ctrl, auth };
}

test('catalog route extraction preserves live-data API versions and disabled V1 handling', async () => {
  for (const enabled of ['false', 'true']) await withEnvironment({ LIVE_DATA_V1_ENABLED: enabled }, () => {
    const { routes, ctrl, auth } = routeHarness('liveDataRoutes');
    assert.equal(routes.length, 21);
    const fetch = routes.find(route => route.url === '/fetch');
    assert.equal(fetch.handlers[0], auth);
    assert.equal(fetch.handlers.at(-1), enabled === 'true' ? ctrl.fetchLiveData : ctrl.disabledV1);
    assert.equal(routes.find(route => route.url === '/v2/fetch').handlers.at(-1), ctrl.fetchLiveDataV2);
    assert.equal(routes.find(route => route.url === '/v3/fetch').handlers.at(-1), ctrl.fetchLiveDataV3);
  });
});

test('catalog tracker preserves route names and authentication', () => {
  const { routes, auth } = routeHarness('liveSyncTrackerRoutes');
  assert.deepEqual(routes.map(route => [route.method, route.url]), [['get', '/overview'], ['get', '/sellers'], ['get', '/seller/:sellerId'], ['get', '/activity'], ['post', '/trigger']]);
  for (const route of routes) assert.equal(route.handlers[0], auth);
});

function trackerHarness({ accepted = true, deniedSeller, currentUser = { Id: 'operator', role: 'admin', permissions: ['scraping_manage'] }, failUpdate = false } = {}) {
  const events = [];
  const calls = [];
  const accessChecks = [];
  const syncError = (code, message, status) => Object.assign(new Error(message), { code, status });
  class Transaction {
    async begin(isolation) { events.push(['begin', isolation]); }
    async commit() { events.push(['commit']); }
    async rollback() { events.push(['rollback']); }
    request() {
      const values = {};
      return { input(name, type, value) { values[name] = value; return this; }, async query(query) {
        events.push(['update', values.sid]);
        assert.match(query, /^UPDATE Sellers SET LiveSyncEnabled = 1/);
        if (failUpdate) throw new Error('Simulated SQL failure');
        return { rowsAffected: [1] };
      } };
    }
  }
  const controller = load('../controllers/catalog/liveSyncTrackerController.js', {
    '../../database/db': { getPool: async () => { events.push(['pool']); return {}; }, sql: { ...sql, Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 'SERIALIZABLE' } } },
    '../../services/sellerSyncExecutionAccess': { syncError, assertSyncExecutionAccess: async options => {
      accessChecks.push(options);
      events.push(['access', options.sellerId]);
      if (options.sellerId === deniedSeller) throw syncError('seller_sync_access_changed', 'Seller access changed.', 403);
      return { user: currentUser };
    } },
    '../../services/liveDataSyncService': { startGlobalSync: async options => { events.push(['start']); calls.push(options); return { accepted, status: 'IN_PROGRESS' }; } },
  });
  return { controller, events, calls, accessChecks };
}

test('extracted tracker authorizes the full selection, commits it and propagates actor to background sync', async () => {
  for (const accepted of [true, false]) {
    const { controller, calls, accessChecks, events } = trackerHarness({ accepted });
    const res = response();
    await controller.triggerSync({ body: { sellerIds: ['seller-2', 'seller-1', 'seller-2'] }, user: { Id: 'operator' } }, res);
    assert.deepEqual(calls, [{ sellerIds: ['seller-2', 'seller-1'], userId: 'operator' }]);
    assert.deepEqual(events, [['pool'], ['begin', 'SERIALIZABLE'], ['access', 'seller-1'], ['access', 'seller-2'], ['update', 'seller-1'], ['update', 'seller-2'], ['commit'], ['start']]);
    assert.ok(accessChecks.every(check => check.userId === 'operator' && check.active === true && check.lock === true));
    assert.equal(res.statusCode, accepted ? 200 : 409);
    assert.equal(res.payload.success, accepted);
  }
});

test('tracker denies mixed seller scope before the first configuration write', async () => {
  const { controller, events, calls } = trackerHarness({ deniedSeller: 'seller-2' });
  const res = response();
  await controller.triggerSync({ body: { sellerIds: ['seller-1', 'seller-2'] }, user: { Id: 'operator', permissions: ['*'] } }, res);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(events, [['pool'], ['begin', 'SERIALIZABLE'], ['access', 'seller-1'], ['access', 'seller-2'], ['rollback']]);
  assert.equal(calls.length, 0);
});

test('tracker refuses configuration changes by restricted or newly revoked users', async () => {
  for (const currentUser of [{ Id: 'operator', role: 'brand_manager', permissions: ['scraping_manage'] }, { Id: 'operator', role: 'admin', permissions: [] }]) {
    const { controller, events, calls } = trackerHarness({ currentUser });
    const res = response();
    await controller.triggerSync({ body: { sellerIds: ['seller-1'] }, user: { Id: 'operator', permissions: ['*'], role: 'admin' } }, res);
    assert.equal(res.statusCode, 403);
    assert.equal(events.some(event => event[0] === 'update'), false);
    assert.equal(events.at(-1)[0], 'rollback');
    assert.equal(calls.length, 0);
  }
});

test('tracker rejects ambiguous selections and missing actors without touching SQL', async () => {
  for (const selected of [[], ['all'], ['*'], ['seller-1,seller-2'], ['seller 1'], [null], Array(501).fill('seller-1')]) {
    const { controller, events } = trackerHarness();
    const res = response();
    await controller.triggerSync({ body: { sellerIds: selected }, user: { Id: 'operator' } }, res);
    assert.equal(res.statusCode, 400);
    assert.deepEqual(events, []);
  }
  const { controller, events } = trackerHarness();
  const res = response();
  await controller.triggerSync({ body: { sellerIds: ['seller-1'] }, user: {} }, res);
  assert.equal(res.statusCode, 401);
  assert.deepEqual(events, []);
});

test('tracker rolls back configuration failures and never launches uncommitted work', async () => {
  const { controller, events, calls } = trackerHarness({ failUpdate: true });
  const res = response();
  await controller.triggerSync({ body: { sellerIds: ['seller-1'] }, user: { Id: 'operator' } }, res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.payload.error, 'Failed to trigger live synchronization.');
  assert.equal(events.at(-1)[0], 'rollback');
  assert.equal(events.some(event => event[0] === 'commit'), false);
  assert.equal(calls.length, 0);
});

test('live-data controller loads independently with the same upload directory and read endpoint', () => {
  const checkedPaths = [];
  const controller = load('../controllers/catalog/liveDataController.js', {
    '../../database/db': { sql, getPool() { throw new Error('No startup SQL'); } },
    axios: {}, xlsx: {},
    fs: { existsSync(value) { checkedPaths.push(value); return true; } },
    '../../services/SystemLogService': {}, '../../services/aiLqsService': {},
    '../../services/playwrightScraperService': {}, '../../utils/lqs': {},
    '../../utils/titleAnalyzer': {}, '../../utils/bulletPointsAnalyzer': {}, '../../utils/imageAnalyzer': {},
    '../../services/creatorsApiCredentials': {}, '../../services/creatorsApiRateGate': {},
  });
  assert.deepEqual(checkedPaths, [path.resolve(__dirname, '../uploads/live-data')]);
  const res = response();
  controller.getMetrics({}, res);
  assert.equal(res.payload.success, true);
  assert.ok(Array.isArray(res.payload.data));
});
