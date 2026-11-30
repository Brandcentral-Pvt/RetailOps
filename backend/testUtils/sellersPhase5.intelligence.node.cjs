'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const intelligence = require('../services/sellerIntelligenceService');
const adsMetrics = require('../services/dashboardAdsMetrics');

const period = { startDate: '2026-11-28', endDate: '2026-11-29', days: 2 };
const previous = { startDate: '2026-11-26', endDate: '2026-11-27', days: 2 };
const freshness = { LatestDate: '2026-11-29', ObservedDays: 7 };
const seller = { Id: 'seller-a', Name: 'Store A', Marketplace: 'amazon.in', SellerId: 'EXTERNAL-A', IsActive: true };
const actor = { Id: 'manager', role: { name: 'brand_manager' }, assignedSellers: ['seller-a'], permissions: ['seller_view'] };
const sql = { VarChar: () => 'varchar', NVarChar: () => 'nvarchar', Char: () => 'char', Int: 'int' };
const gmsRow = (Date, Revenue, Units = '1', ShippedRevenue = '1.00', Returns = '0') => ({ Date, Revenue, Units, ShippedRevenue, Returns });
function adsRow(Date, overrides = {}) {
  const row = { Date, FactRows: 1 };
  const values = { AdSpend: '10', AdSales: '50', TotalSales: '100', OrganicSales: '50', Orders: '1', Impressions: '100', Clicks: '10', Conversions: '1', TotalUnits: '1', ...overrides };
  for (const key of adsMetrics.FIELDS) { row[key] = values[key]; row[key + 'Count'] = values[key] == null ? 0 : 1; }
  for (const [key, [n, d]] of Object.entries(adsMetrics.RATIOS)) row[key + 'PairCount'] = values[n] != null && values[d] != null ? 1 : 0;
  return row;
}

test('seller intelligence defaults to completed business days and validates bounded exact date windows', () => {
  const parsed = intelligence.parseQuery({}, '2026-11-30');
  assert.deepEqual(parsed.period, { startDate: '2026-10-31', endDate: '2026-11-29', days: 30 });
  assert.deepEqual(parsed.comparisonPeriod, { startDate: '2026-10-01', endDate: '2026-10-30', days: 30 });
  assert.equal(intelligence.parseQuery({ startDate: '2024-01-01', endDate: '2024-12-31' }, '2026-11-30').period.days, 366);
  for (const query of [
    { startDate: '2026-02-31', endDate: '2026-03-03' }, { startDate: '2026-11-28' },
    { startDate: '2026-11-30', endDate: '2026-11-29' }, { startDate: '2024-01-01', endDate: '2025-01-01' },
    { startDate: ['2026-11-28'], endDate: '2026-11-29' }, { targetPage: ['1'] }, { targetPage: '0' }, { targetPage: '1.5' },
    { targetPage: '1000001' }, { targetPage: 1 }, { currency: 'USD' }, { sellerId: 'another' },
  ]) assert.throws(() => intelligence.parseQuery(query, '2026-11-30'), error => error.status === 400, JSON.stringify(query));
});

test('seller intelligence source grants are explicit and a role name never supplies missing grants', () => {
  assert.deepEqual(intelligence.permissionsFor({ role: { name: 'admin' }, permissions: ['seller_view'] }), { gms: false, ads: false, targets: false, catalog: false, tasks: false });
  assert.ok(Object.values(intelligence.permissionsFor({ permissions: ['*'] })).every(Boolean));
  assert.deepEqual(intelligence.permissionsFor({ permissions: ['gms_tracker_view', 'adsreport_view', 'monthlyreport_view'] }), { gms: true, ads: true, targets: false, catalog: false, tasks: false });
});

test('GMS exact cents, negative adjustments and observed zero remain distinct from missing days', () => {
  const rows = [gmsRow('2026-11-26', '10.00'), gmsRow('2026-11-27', '10.00'), gmsRow('2026-11-28', '10.01'), gmsRow('2026-11-29', '-0.02')];
  const result = intelligence.shapeGms(rows, freshness, period, previous, '2026-11-30');
  assert.equal(result.status, 'ready');
  assert.equal(result.data.totals.orderedRevenue, 9.99);
  assert.equal(result.data.previous.orderedRevenue, 20);
  assert.equal(result.data.changePct.orderedRevenue, -50.05);
  assert.equal(result.data.freshness.state, 'current');
  const partial = intelligence.shapeGms([gmsRow('2026-11-28', '0.00')], freshness, period, previous, '2026-11-30');
  assert.equal(partial.status, 'partial');
  assert.equal(partial.data.totals.orderedRevenue, 0);
  assert.equal(partial.data.changePct.orderedRevenue, null);
  assert.deepEqual(partial.data.trend.map(row => row.orderedRevenue), [0, null]);
  const empty = intelligence.shapeGms([], null, period, previous, '2026-11-30');
  assert.equal(empty.status, 'empty');
  assert.equal(empty.data.totals.orderedRevenue, null);
  assert.equal(empty.data.freshness.state, 'unknown');
});

test('a null GMS fact invalidates that metric and never turns an incomplete sum into a total', () => {
  const result = intelligence.shapeGms([gmsRow('2026-11-28', '20'), gmsRow('2026-11-29', null)], freshness, period, previous, '2026-11-30');
  assert.equal(result.status, 'partial');
  assert.equal(result.data.totals.orderedRevenue, null);
  assert.equal(result.data.totals.orderedUnits, 2);
  assert.equal(result.data.coverage.current.complete, true);
  assert.throws(() => intelligence.shapeGms([gmsRow('2026-11-28', '99999999999999999.99')], freshness, period, previous, '2026-11-30'), /safe display precision/);
});

test('Ads uses canonical total sales for TACoS and paired aggregate coverage for ratios', () => {
  const rows = ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'].map(date => adsRow(date));
  const result = intelligence.shapeAds(rows, freshness, period, previous, '2026-11-30', { currency: 'INR', marketplace: 'amazon.in' });
  assert.equal(result.status, 'ready');
  assert.equal(result.data.totals.spend, 20);
  assert.equal(result.data.exactTotals.spend, '20');
  assert.equal(result.data.ratios.tacos, 10);
  assert.equal(result.data.ratios.acos, 20);
  assert.equal(result.data.ratios.roas, 5);
  assert.equal(result.data.changePct.spend, 0);
  assert.match(result.data.definitions.tacos, /canonical total sales/);
  const mismatched = intelligence.shapeAds([adsRow('2026-11-28', { AdSpend: null }), adsRow('2026-11-29')], freshness, period, previous, '2026-11-30', { currency: 'INR' });
  assert.equal(mismatched.status, 'partial');
  assert.equal(mismatched.data.ratios.tacos, null);
  assert.equal(mismatched.data.ratioCoverage.tacos, 'incompatible_coverage');
  assert.equal(mismatched.data.totals.spend, 10);
  assert.equal(mismatched.data.metricCoverage.spend.missing, 1);
});

test('Ads zero denominators and absent dates stay unknown instead of manufactured zero ratios', () => {
  const result = intelligence.shapeAds([adsRow('2026-11-28', { AdSpend: '0', AdSales: '0', TotalSales: '0' })], null, period, previous, '2026-11-30', { currency: 'INR' });
  assert.equal(result.data.totals.spend, 0);
  assert.equal(result.data.ratios.tacos, null);
  assert.equal(result.data.ratios.roas, null);
  assert.deepEqual(result.data.trend.map(row => row.spend), [0, null]);
  assert.equal(result.data.changePct.spend, null);
  const empty = intelligence.shapeAds([], null, period, previous, '2026-11-30', { currency: 'INR' });
  assert.equal(empty.status, 'empty');
  assert.equal(empty.data.totals.spend, null);
});

test('target decimal text is preserved when cents exceed safe arithmetic precision', () => {
  assert.deepEqual(intelligence.targetAmount('3000.01'), { exact: '3000.01', numeric: 3000.01 });
  assert.deepEqual(intelligence.targetAmount('9999999999999999.99'), { exact: '9999999999999999.99', numeric: null });
  assert.deepEqual(intelligence.targetAmount('0.00'), { exact: '0.00', numeric: 0 });
  assert.deepEqual(intelligence.targetAmount(null), { exact: null, numeric: null });
});

test('target money uses its source currency while ACOS stays a percentage and unknown currency stays unknown', () => {
  const usd = { currency: 'USD', marketplace: 'amazon.com' };
  assert.deepEqual(intelligence.targetContext('GMS', usd), { unit: 'money', currency: 'INR', marketplace: null });
  assert.deepEqual(intelligence.targetContext('ADS', usd), { unit: 'money', currency: 'USD', marketplace: 'amazon.com' });
  assert.deepEqual(intelligence.targetContext('ACOS', usd), { unit: 'percent', currency: null, marketplace: 'amazon.com' });
  assert.deepEqual(intelligence.targetContext('ADS', null), { unit: 'money', currency: null, marketplace: null });
  assert.deepEqual(intelligence.targetContext('ADS', { currency: 'INR', marketplace: 'amazon.in' }), { unit: 'money', currency: 'INR', marketplace: 'amazon.in' });
});

const healthySections = () => ({
  catalog: { status: 'ready', data: { totalRows: 10, activeRows: 10, knownStockRows: 10, outOfStockRows: 0, refreshObservedRows: 10, freshRows: 10, staleRows: 0, unknownStockRows: 0, unknownRefreshRows: 0 } },
  gms: { status: 'ready', data: { freshness: { latestDate: '2026-11-29', observedDays: 7, state: 'current' } } },
  ads: { status: 'ready', data: { freshness: { latestDate: '2026-11-29', observedDays: 7, state: 'current' } } },
  tasks: { status: 'empty', data: { total: 0, open: 0, overdue: 0, slaBreached: 0, completed30d: 0, completedWithDue30d: 0, onTime30d: 0, reworked30d: 0 } },
});
test('health reuses operations-v1 and never infers a score or source risk from restricted evidence', () => {
  const sections = healthySections();
  const healthy = intelligence.shapeHealth(seller, sections, '2026-11-30', { currency: 'INR' });
  assert.equal(healthy.policyVersion, 'operations-v1');
  assert.equal(healthy.score, 100);
  assert.equal(healthy.status, 'healthy');
  assert.equal(healthy.assessmentComplete, true);
  for (const key of ['gms', 'ads', 'catalog']) {
    const changed = { ...sections, [key]: { status: 'restricted', data: null } };
    const result = intelligence.shapeHealth(seller, changed, '2026-11-30', { currency: 'INR' });
    assert.equal(result.score, null);
    assert.equal(result.status, 'unknown');
    assert.equal(result.assessmentComplete, false);
    assert.ok(result.missingSections.includes(key));
    assert.ok(!result.risks.some(risk => risk.code.startsWith(key + '_') || (key === 'catalog' && risk.code === 'stock')));
  }
});

test('health distinguishes known operational risk, missing observations and paused sellers', () => {
  const sections = healthySections();
  sections.catalog.data.outOfStockRows = 3;
  sections.tasks.data.slaBreached = 1;
  const critical = intelligence.shapeHealth(seller, sections, '2026-11-30', { currency: 'INR' });
  assert.equal(critical.status, 'critical');
  assert.ok(critical.risks.some(risk => risk.code === 'stock' && risk.severity === 'critical'));
  assert.ok(critical.risks.some(risk => risk.code === 'sla_breached'));
  const paused = intelligence.shapeHealth({ ...seller, IsActive: false }, sections, '2026-11-30', { currency: 'INR' });
  assert.equal(paused.status, 'paused'); assert.equal(paused.score, null);
  const ajio = intelligence.shapeHealth({ ...seller, Marketplace: 'ajio' }, { ...healthySections(), ads: { status: 'not_applicable', data: null } }, '2026-11-30', null);
  assert.equal(ajio.maxWeight, 85); assert.equal(ajio.score, 100);
  assert.ok(!ajio.risks.some(risk => risk.code.startsWith('ads_')));
});

test('bounded seller reads cancel driver work and reject completed late data after disconnect', async () => {
  const controller = new AbortController();
  let resolve, cancellations = 0, calls = 0;
  const original = { query() { calls++; return new Promise(done => { resolve = done; }); }, cancel() { cancellations++; } };
  const pool = intelligence.boundedPool({ request: () => original }, controller.signal);
  const pending = pool.request().query('SELECT authorized snapshot');
  controller.abort(); resolve({ recordset: [{ sensitive: true }] });
  await assert.rejects(pending, error => error.code === 'ECANCEL');
  assert.equal(cancellations, 1); assert.equal(calls, 1);
  assert.throws(() => pool.request(), error => error.code === 'ECANCEL');
});

async function withProfile(profile, work) {
  const path = require.resolve('../services/accessProfileService');
  const previousModule = require.cache[path];
  require.cache[path] = { id: path, filename: path, loaded: true, exports: { resolveAccessProfile: async () => typeof profile === 'function' ? profile() : profile } };
  try { return await work(); } finally { if (previousModule) require.cache[path] = previousModule; else delete require.cache[path]; }
}
function fakePool({ onQuery, sourceFailure = false } = {}) {
  const queries = [];
  const pool = { request() {
    const values = {};
    return {
      input(name, _type, value) { values[name] = value; return this; },
      async query(text) {
        queries.push(text); await onQuery?.(text, values);
        if (text.includes('FROM dbo.Users U')) return { recordset: [{ Id: 'manager', RoleId: 'role', IsActive: true, RoleActive: true }] };
        if (text.includes('FROM dbo.Sellers')) return { recordset: [seller] };
        if (text.includes('dbo.GetEnvDate')) return { recordset: [{ Today: '2026-11-30', AsOf: '2026-11-30T10:00:00.000' }] };
        if (sourceFailure) throw Object.assign(new Error('SQL private error with SECRET'), { code: 'EREQUEST' });
        throw new Error('Unexpected query: ' + text);
      }
    };
  } };
  return { pool, queries };
}

test('denied modules are not queried and response exposes no internal identity or raw source payload', async () => {
  await withProfile(actor, async () => {
    const { pool, queries } = fakePool();
    const data = await intelligence.getSellerIntelligence({ pool, sql, user: actor, id: 'seller-a', query: { startDate: period.startDate, endDate: period.endDate } });
    assert.ok(Object.values(data.sections).every(value => value.status === 'restricted' && value.data === null));
    assert.ok(!queries.some(text => /dbo\.(GmsDailyPerformance|AdsProductDailyFacts|Asins|GmsTargets|PemsTaskInstances)/.test(text)));
    assert.equal(data.health.score, null); assert.equal(data.health.status, 'unknown');
    assert.equal(data.seller.name, 'Store A');
    assert.ok(!JSON.stringify(data).includes('RoleId'));
    assert.equal(queries.filter(text => text.includes('FROM dbo.Users U')).length, 2);
  });
});

test('a source failure is isolated and sanitized while current identity access is still rechecked', async () => {
  const granted = { ...actor, permissions: ['seller_view', 'gms_tracker_view'] };
  await withProfile(granted, async () => {
    const { pool, queries } = fakePool({ sourceFailure: true });
    const data = await intelligence.getSellerIntelligence({ pool, sql, user: granted, id: 'seller-a', query: { startDate: period.startDate, endDate: period.endDate } });
    assert.equal(data.sections.gms.status, 'unavailable'); assert.equal(data.sections.gms.data, null);
    assert.equal(data.sections.ads.status, 'restricted'); assert.equal(data.health.score, null);
    assert.ok(!JSON.stringify(data).includes('SECRET'));
    assert.equal(queries.filter(text => text.includes('FROM dbo.Users U')).length, 2);
  });
});

test('an access change during a read fails the whole request instead of returning accumulated sections', async () => {
  let resolution = 0;
  await withProfile(() => ++resolution === 1 ? actor : { ...actor, permissions: ['seller_view', 'gms_tracker_view'] }, async () => {
    const { pool } = fakePool();
    await assert.rejects(intelligence.getSellerIntelligence({ pool, sql, user: actor, id: 'seller-a' }), error => error.status === 403 && error.code === 'seller_access_changed');
  });
  await withProfile({ ...actor, assignedSellers: [] }, async () => {
    const { pool, queries } = fakePool();
    await assert.rejects(intelligence.getSellerIntelligence({ pool, sql, user: actor, id: 'seller-a' }), error => error.status === 403);
    assert.ok(!queries.some(text => text.includes('dbo.GetEnvDate')));
  });
});

test('caller cannot request another seller or bypass seller_view with an administrator role', async () => {
  const { pool, queries } = fakePool();
  await assert.rejects(intelligence.getSellerIntelligence({ pool, sql, user: actor, id: 'seller-b' }), error => error.status === 403);
  await assert.rejects(intelligence.getSellerIntelligence({ pool, sql, user: { ...actor, role: { name: 'admin' }, permissions: [] }, id: 'seller-a' }), error => error.status === 403);
  assert.equal(queries.length, 0);
});

test('controller cancels on closure and sends no cancelled response', async () => {
  const dbPath = require.resolve('../database/db'), controllerPath = require.resolve('../controllers/sellerIntelligenceController');
  const oldDb = require.cache[dbPath], oldController = require.cache[controllerPath];
  let resolve, cancels = 0, responses = 0;
  const pool = { request: () => ({ input() { return this; }, query() { return new Promise(done => { resolve = done; }); }, cancel() { cancels++; } }) };
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { sql, getPool: async () => pool } };
  delete require.cache[controllerPath];
  try {
    const handler = require(controllerPath).get;
    const req = Object.assign(new EventEmitter(), { user: actor, params: { id: 'seller-a' }, query: {} });
    const res = Object.assign(new EventEmitter(), { set() {}, status() { return this; }, json() { responses++; }, writableEnded: false });
    const pending = handler(req, res);
    await new Promise(done => setImmediate(done));
    res.emit('close'); resolve({ recordset: [] }); await pending;
    assert.equal(cancels, 1); assert.equal(responses, 0);
    assert.equal(res.listenerCount('close'), 0); assert.equal(req.listenerCount('aborted'), 0);
  } finally {
    if (oldDb) require.cache[dbPath] = oldDb; else delete require.cache[dbPath];
    if (oldController) require.cache[controllerPath] = oldController; else delete require.cache[controllerPath];
  }
});
