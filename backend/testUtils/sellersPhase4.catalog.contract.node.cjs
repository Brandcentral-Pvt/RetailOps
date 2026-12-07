'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const imports = require('../services/catalogImportSecurity');

const admin = { Id: 'operator', role: { name: 'admin' }, permissions: ['*'] };
const restricted = { Id: 'manager', role: { name: 'brand_manager' }, permissions: ['asinmanager_import', 'marketplace_amazon'], assignedSellers: ['seller-a'] };
const sellers = [
  { Id: 'seller-a', SellerId: 'MERCHANT-A', Name: 'Store A', Marketplace: 'amazon.in', IsActive: true },
  { Id: 'seller-b', SellerId: 'MERCHANT-B', Name: 'Foreign Brand', Marketplace: 'amazon.in', IsActive: true },
  { Id: 'seller-paused', SellerId: 'PAUSED', Name: 'Paused', Marketplace: 'amazon.in', IsActive: false },
  { Id: 'seller-ajio', SellerId: 'AJIO', Name: 'Ajio Store', Marketplace: 'ajio', IsActive: true },
];

// Execute real import handlers with only file decoding and external SQL/network
// transports replaced. Assertions concern authorization and committed effects.
function harness({ rows = [{ ASIN: 'B000000001', SKU: 'SKU-1', Price: '0' }], auditFailure = false, writeFailure = false, global = false, extraSellers = [] } = {}) {
  const state = { reads: 0, fileReads: 0, removed: 0, commits: 0, rollbacks: 0, queries: [], writes: [], providerCalls: [] };
  const catalog = [
    { Id: 'a1', SellerId: 'seller-a', AsinCode: 'B000000005', Tags: '[]' },
    { Id: 'b1', SellerId: 'seller-b', AsinCode: 'B000000005', Tags: '["foreign"]' },
  ];
  function request(pending) {
    const params = {};
    return {
      input(name, type, value) { params[name] = value; return this; },
      async query(statement) {
        state.queries.push({ statement, params: { ...params } });
        if (/COUNT\(\*\) as total/i.test(statement)) return { recordset: [{ total: 1, active: 1 }] };
        if (/SELECT.*FROM\s+(?:dbo\.)?Sellers\b/i.test(statement)) {
          const all = [...sellers, ...extraSellers];
          return { recordset: params.id || params.sellerId ? all.filter(row => row.Id === params.id || row.Id === params.sellerId) : all };
        }
        if (/SELECT.*FROM\s+(?:dbo\.)?Asins\b/i.test(statement)) {
          const codes = params.codes ? JSON.parse(params.codes) : [params.asin];
          return { recordset: catalog.filter(row => row.SellerId === params.sellerId && codes.includes(row.AsinCode)) };
        }
        if (/\b(?:INSERT|UPDATE)\s+(?:INTO\s+)?(?:dbo\.)?Asins\b/i.test(statement)) {
          if (writeFailure) throw Object.assign(new Error('private SQL transport detail'), { number: 50001 });
          pending.push({ statement, params: { ...params } });
        }
        return { recordset: [], rowsAffected: [1] };
      },
    };
  }
  const pool = { request: () => request(state.writes) };
  const sql = {
    VarChar: () => 'varchar', NVarChar: () => 'nvarchar', Decimal: () => 'decimal',
    Int: 'int', Bit: 'bit', Date: 'date', DateTime: 'datetime', DateTime2: 'datetime2', MAX: -1,
    ISOLATION_LEVEL: { SERIALIZABLE: 'serializable' },
    Transaction: class {
      constructor() { this.pending = []; }
      async begin() {}
      request() { return request(this.pending); }
      async commit() { state.writes.push(...this.pending); state.commits++; }
      async rollback() { this.pending = []; state.rollbacks++; }
    },
  };
  const stubs = {
    '../database/db': { sql, getPool: async () => { state.reads++; return pool; }, generateId: () => 'new-asin', executeWithRetry: operation => operation() },
    xlsx: {
      readFile() { state.fileReads++; return { SheetNames: ['Catalog'], Sheets: { Catalog: {} } }; },
      utils: { sheet_to_json: () => rows },
    },
    fs: { existsSync: () => true, unlinkSync: () => { state.removed++; }, readFileSync: () => JSON.stringify(rows) },
    '../services/autoTagService': { calculateAgeTags: () => [], mergeTags: tags => tags },
    '../services/SystemLogService': { async log() { if (auditFailure) throw new Error('audit offline'); } },
    '../services/marketDataSyncService': { async processBatchResults(id, data, options) { state.providerCalls.push({ id, data, options }); return { updatedCount: 1, createdCount: 0, skippedNoCode: 0, skippedNoMatch: 0, total: data.length }; } },
    '../utils/sqlHelpers': { buildInClause: () => '' },
    '../utils/buyBoxUtils': require('../utils/buyBoxUtils'),
    '../services/sellerScrapeAdmission': { admitSellerScrape: async () => ({}) },
    '../services/imageGenerationService': {},
    '../services/asinDataParser': {},
    '../utils/lqs': {},
    './sellerController': { clearSellerCache() {} },
    './asinController': { clearAsinStatsCache() {} },
  };
  const filename = path.resolve(__dirname, global ? '../controllers/asinController.js' : '../controllers/bulkUploadController.js');
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = loaded.require.bind(loaded);
  loaded.require = name => Object.hasOwn(stubs, name) ? stubs[name] : originalRequire(name);
  loaded._compile(fs.readFileSync(filename, 'utf8'), filename);
  async function call(method, { user = restricted, sellerId = 'seller-a', body = {} } = {}) {
    const response = { statusCode: 200, headersSent: false, headers: {}, body: null,
      status(code) { this.statusCode = code; return this; }, set(name, value) { this.headers[name] = value; return this; },
      json(value) { this.body = value; this.headersSent = true; return this; },
    };
    await loaded.exports[method]({ user, body: { sellerId, ...body }, query: {}, file: { path: 'fixture.csv', originalname: 'fixture.csv' } }, response);
    return response;
  }
  return { state, call };
}

test('all catalog ingestion handlers require import permission before file decoding or seller access', async () => {
  for (const method of ['catalogSync', 'ajioBulkImport', 'tagsImport', 'octoparseJsonUpload']) {
    const h = harness();
    const result = await h.call(method, { user: { ...restricted, permissions: ['seller_view'] } });
    assert.equal(result.statusCode, 403, method);
    assert.equal(h.state.reads, 0, method);
    assert.equal(h.state.fileReads, 0, method);
    assert.equal(h.state.writes.length, 0, method);
    assert.equal(h.state.providerCalls.length, 0, method);
  }
});

test('selected catalog imports reject foreign, paused and incompatible sellers without mutation', async () => {
  for (const [method, actor, sellerId, status] of [
    ['catalogSync', restricted, 'seller-b', 403],
    ['tagsImport', restricted, 'seller-b', 403],
    ['octoparseJsonUpload', restricted, 'seller-b', 403],
    ['catalogSync', admin, 'seller-paused', 409],
    ['ajioBulkImport', admin, 'seller-a', 400],
    ['tagsImport', admin, '', 400],
    ['catalogSync', admin, 'all', 400],
  ]) {
    const h = harness();
    const result = await h.call(method, { user: actor, sellerId });
    assert.equal(result.statusCode, status, method + ':' + sellerId);
    assert.equal(h.state.writes.length, 0);
    assert.equal(h.state.providerCalls.length, 0);
    assert.ok(h.state.removed > 0);
  }
});

test('a product Brand cannot redirect selected-seller catalog writes and a zero price is preserved', async () => {
  const h = harness({ rows: [{ ASIN: 'B000000001', Brand: 'Foreign Brand', Price: '0' }] });
  const result = await h.call('catalogSync');
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.created, 1);
  assert.equal(h.state.commits, 1);
  assert.equal(h.state.writes.length, 1);
  assert.equal(h.state.writes[0].params.sellerId, 'seller-a');
  assert.equal(h.state.writes[0].params.uploadedPrice, 0);
  assert.equal(h.state.writes[0].params.marketplace, 'amazon.in');
  assert.ok(h.state.queries.filter(q => /FROM\s+dbo.Sellers/i.test(q.statement)).every(q => q.params.id === 'seller-a'));
  assert.ok(h.state.queries.some(q => /Sellers WITH \(UPDLOCK,HOLDLOCK\)/i.test(q.statement)));
  assert.ok(h.state.removed > 0);
});

test('explicit row seller or marketplace conflicts reject the file before its first write', async () => {
  for (const conflict of [{ 'Seller ID': 'MERCHANT-B' }, { 'Seller Name': 'Foreign Brand' }, { Marketplace: 'ajio' }]) {
    const h = harness({ rows: [{ ASIN: 'B000000001' }, { ASIN: 'B000000002', ...conflict }] });
    const result = await h.call('catalogSync');
    assert.equal(result.statusCode, 400);
    assert.match(result.body.error, /Row 3/);
    assert.equal(h.state.writes.length, 0);
    assert.equal(h.state.commits, 0);
  }
});

test('duplicate and malformed price rows are explicitly reported without repeat writes', async () => {
  const h = harness({ rows: [
    { ASIN: 'B000000001', Price: '0' }, { ASIN: 'B000000001', Price: '99' }, { ASIN: 'B000000002', Price: '12oops' },
  ] });
  const result = await h.call('catalogSync');
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.created, 1);
  assert.equal(result.body.skipped, 2);
  assert.equal(result.body.errors.length, 2);
  assert.deepEqual(result.body.errors.map(row => row.row), [3, 4]);
  assert.equal(h.state.writes.length, 1);
});

test('an import database failure rolls back and never exposes SQL details', async () => {
  const h = harness({ writeFailure: true });
  const result = await h.call('catalogSync');
  assert.equal(result.statusCode, 500);
  assert.equal(h.state.commits, 0);
  assert.equal(h.state.rollbacks, 1);
  assert.equal(h.state.writes.length, 0);
  assert.doesNotMatch(JSON.stringify(result.body), /private SQL/);
  assert.ok(h.state.removed > 0);
});

test('audit failure after a committed import still returns the committed result', async () => {
  const h = harness({ auditFailure: true });
  const result = await h.call('catalogSync');
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.created, 1);
  assert.equal(h.state.commits, 1);
});

test('tag import targets only the selected seller even when another seller has the same ASIN', async () => {
  const h = harness({ rows: [{ ASIN: 'B000000005', Tags: 'new;new;priority' }] });
  const result = await h.call('tagsImport');
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.updated, 1);
  assert.equal(h.state.writes.length, 1);
  assert.equal(h.state.writes[0].params.id, 'a1');
  assert.equal(h.state.writes[0].params.sellerId, 'seller-a');
  assert.deepEqual(JSON.parse(h.state.writes[0].params.tags), ['new', 'priority']);
  assert.ok(h.state.removed > 0);
});

test('global seller resolution rejects ambiguous names and paused targets, and accepts unique external IDs', () => {
  const resolve = imports.globalSellerIndex([...sellers, { ...sellers[1], Id: 'duplicate', SellerId: 'OTHER', Name: 'Store A' }]);
  assert.throws(() => resolve('Store A'), e => e.status === 400 && /ambiguous/.test(e.message));
  assert.throws(() => resolve('PAUSED'), e => e.status === 409);
  assert.equal(resolve('merchant-a').Id, 'seller-a');
  const collision = imports.globalSellerIndex([...sellers, { ...sellers[1], Id: 'id-collision', SellerId: 'EXTERNAL-C', Name: 'MERCHANT-A' }]);
  assert.equal(collision('MERCHANT-A', '', { byId: true }).Id, 'seller-a');
  assert.throws(() => imports.requireImport(restricted, { global: true }), e => e.status === 403);
  assert.throws(() => imports.requireImport({ ...admin, permissions: ['asinmanager_import', 'marketplace_amazon'] }, { global: true }), e => e.status === 403);
  assert.doesNotThrow(() => imports.requireImport(admin, { global: true }));
});

test('global catalog writes require unrestricted import authority before reading the file', async () => {
  const h = harness({ global: true });
  const result = await h.call('bulkUploadAllSellers');
  assert.equal(result.statusCode, 403);
  assert.equal(h.state.reads, 0);
  assert.equal(h.state.fileReads, 0);
  assert.equal(h.state.writes.length, 0);
});

test('global catalog commits only explicit eligible identities and reports every rejected row', async () => {
  const h = harness({ global: true, rows: [
    { 'Seller ID': 'MERCHANT-A', ASIN: 'B000000001', Price: '0' },
    { 'Seller ID': 'PAUSED', ASIN: 'B000000002' },
    { 'Seller ID': 'MERCHANT-A', 'Seller Name': 'Foreign Brand', ASIN: 'B000000003' },
    { 'Seller ID': 'MERCHANT-B', ASIN: 'B000000004' },
    { 'Seller ID': 'MERCHANT-B', ASIN: 'B000000004' },
  ] });
  const result = await h.call('bulkUploadAllSellers', { user: admin });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.created, 1);
  assert.equal(result.body.skipped, 4);
  assert.equal(result.body.errors.length, 4);
  assert.equal(h.state.commits, 1);
  assert.equal(h.state.writes.length, 1);
  assert.equal(h.state.writes[0].params.sellerId, 'seller-a');
  assert.equal(h.state.writes[0].params.price, 0);
  assert.equal(h.state.writes[0].params.marketplace, 'amazon.in');
  assert.equal(h.state.providerCalls.length, 0);
});

test('global catalog rollback returns a failure without invented committed counters', async () => {
  const h = harness({ global: true, writeFailure: true, rows: [{ 'Seller ID': 'MERCHANT-A', ASIN: 'B000000001' }] });
  const result = await h.call('bulkUploadAllSellers', { user: admin });
  assert.equal(result.statusCode, 500);
  assert.equal(result.body.created, undefined);
  assert.equal(h.state.commits, 0);
  assert.equal(h.state.rollbacks, 1);
  assert.equal(h.state.writes.length, 0);
  assert.doesNotMatch(JSON.stringify(result.body), /private SQL/);
});

test('catalog work limits and numeric validation reject truncation and preserve genuine zeroes', () => {
  assert.equal(imports.price('0'), 0);
  assert.equal(imports.price('INR 1,23,456.70'), 123456.7);
  assert.equal(imports.price('₹1,234.50'), 1234.5);
  assert.equal(imports.price(''), null);
  for (const value of ['-1', 'Infinity', '1e10', '1,2', '12.001', '12abc']) assert.throws(() => imports.price(value), e => e.status === 400);
  assert.throws(() => imports.checkRows(Array.from({ length: 10001 }, () => ({}))), e => e.status === 400);
});

test('catalog dates reject calendar rollover and preserve supported dates and explicit offsets', () => {
  for (const value of ['2026-02-31', '29/02/2025', '31-Apr-2026', 60, '2026-11-30junk', '2026-11-30T25:00', '2026-11-30T12:00+24:00']) {
    assert.throws(() => imports.parseCatalogDate(value), e => e.status === 400, String(value));
  }
  const calendar = value => { const date = imports.parseCatalogDate(value); return [date.getFullYear(), date.getMonth() + 1, date.getDate()]; };
  assert.deepEqual(calendar('2024-02-29'), [2024, 2, 29]);
  assert.deepEqual(calendar('11/30/26'), [2026, 11, 30]);
  assert.deepEqual(calendar('11/12/26'), [2026, 12, 11]);
  assert.deepEqual(calendar('30-Nov-2026'), [2026, 11, 30]);
  assert.deepEqual(calendar(61), [1900, 3, 1]);
  assert.equal(imports.parseCatalogDate('2026-11-30T12:34:56+05:30').toISOString(), '2026-11-30T07:04:56.000Z');
  assert.equal(imports.parseCatalogDate(''), null);
});

test('an impossible release date is reported and does not displace the first valid identifier row', async () => {
  const h = harness({ rows: [
    { ASIN: 'B000000001', 'Release Date': '31/02/2026' },
    { ASIN: 'B000000001', 'Release Date': '30/11/2026', Price: '0' },
  ] });
  const result = await h.call('catalogSync');
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.created, 1);
  assert.equal(result.body.skipped, 1);
  assert.equal(result.body.errors[0].row, 2);
  assert.match(result.body.errors[0].reason, /Release date is invalid/);
  assert.equal(h.state.writes.length, 1);
  const date = h.state.writes[0].params.releaseDate;
  assert.deepEqual([date.getFullYear(), date.getMonth() + 1, date.getDate()], [2026, 11, 30]);
});

test('nonblank catalog rows missing an identifier are counted and reported instead of silently dropped', async () => {
  for (const [method, sellerId, user] of [['catalogSync', 'seller-a', restricted], ['ajioBulkImport', 'seller-ajio', admin]]) {
    const h = harness({ rows: [{ ASIN: 'B000000001', Price: '0' }, { Price: '10' }] });
    const result = await h.call(method, { sellerId, user });
    assert.equal(result.statusCode, 200, method);
    assert.equal(result.body.total, 2, method);
    assert.equal(result.body.created, 1, method);
    assert.equal(result.body.skipped, 1, method);
    assert.equal(result.body.errors.length, 1, method);
    assert.equal(result.body.errors[0].row, 3, method);
    assert.equal(h.state.writes.length, 1, method);
  }
});
