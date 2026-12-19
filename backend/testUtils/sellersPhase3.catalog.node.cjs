'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

// Execute the actual catalog controller with only its external services and SQL
// transport replaced. This exercises its response paths and SQL parameters,
// including the populated path's catalog enrichment, without a live database.
function controllerHarness({ filteredTotal = 43, rawTotal = 127, rowValues = [] } = {}) {
  const queries = [];
  let poolReads = 0;
  const rows = Array.from({ length: filteredTotal }, (_, index) => ({
    Id: `asin-${String(index + 1).padStart(4, '0')}`,
    AsinCode: `B${String(index + 1).padStart(9, '0')}`,
    SellerId: 'seller-a', Status: 'Active', Sku: `SKU-${index + 1}`,
    Title: 'Matching product', sellerName: 'Scoped seller', sellerMarketplace: 'amazon.in', ...rowValues[index],
  }));
  const pool = {
    request() {
      const inputs = {};
      return {
        input(name, _type, value) { inputs[name] = value; return this; },
        async query(statement) {
          queries.push({ statement, inputs: { ...inputs } });
          if (/SELECT COUNT\(\*\) as total FROM Asins a JOIN Sellers s/i.test(statement)) return { recordset: [{ total: filteredTotal }] };
          if (/SELECT COUNT\(\*\) as total FROM Asins a\s+WHERE/i.test(statement)) return { recordset: [{ total: rawTotal }] };
          if (/s\.Marketplace AS SellerMarketplace,\s*a\.AvailabilityStatus/i.test(statement)) return { recordset: rows };
          if (/SELECT a\.\*, s\.Name as sellerName/i.test(statement)) return { recordset: rows.slice(inputs.offset, inputs.offset + inputs.limit) };
          return { recordset: [] };
        },
      };
    },
  };
  const sql = {
    VarChar: 'varchar', NVarChar: 'nvarchar', Int: 'int', Bit: 'bit', Float: 'float',
    Decimal: () => 'decimal', DateTime2: 'datetime2', Date: 'date', MAX: -1,
  };
  sql.NVarChar = () => 'nvarchar';
  let exportRows;
  const stubs = {
    '../database/db': { sql, getPool: async () => { poolReads++; return pool; }, generateId: () => 'fixture-id', executeWithRetry: operation => operation() },
    '../utils/sqlHelpers': {
      buildInClause(request, prefix, values) {
        return values.map((value, index) => { request.input(`${prefix}_${index}`, sql.VarChar, value); return `@${prefix}_${index}`; }).join(',');
      },
    },
    '../utils/buyBoxUtils': require('../utils/buyBoxUtils'),
    '../services/sellerScrapeAdmission': { admitSellerScrape: async () => ({}) },
    '../services/marketDataSyncService': {},
    '../services/imageGenerationService': {},
    '../services/asinDataParser': {},
    '../utils/lqs': {},
    '../services/SystemLogService': {},
    xlsx: {utils: {json_to_sheet(rows) { exportRows = rows; }, book_new: () => ({}), book_append_sheet() {}}, write: () => Buffer.alloc(0)},
  };
  const filename = path.resolve(__dirname, '../controllers/asinController.js');
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = loaded.require.bind(loaded);
  loaded.require = name => Object.hasOwn(stubs, name) ? stubs[name] : originalRequire(name);
  loaded._compile(fs.readFileSync(filename, 'utf8'), filename);

  async function read(query = {}, { sellerRoute = true, user = { Id: 'admin', role: { name: 'admin' }, assignedSellers: [] } } = {}) {
    const response = {
      statusCode: 200, headersSent: false, headers: {}, body: null,
      status(code) { this.statusCode = code; return this; },
      setHeader(name, value) { this.headers[name.toLowerCase()] = value; return this; },
      json(value) { this.body = value; this.headersSent = true; return this; },
    };
    const request = { query, params: sellerRoute ? { sellerId: 'seller-a' } : {}, user };
    await (sellerRoute ? loaded.exports.getAsinsBySeller : loaded.exports.getAsins)(request, response);
    return response;
  }
  async function fullExport(user, query = {}) {
    const response = {statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; }, setHeader() {}, send() {}};
    await loaded.exports.fullExport({user, query}, response);
    return {status: response.statusCode, rows: exportRows};
  }
  return { read, fullExport, queries, poolReads: () => poolReads };
}

const dataQuery = harness => harness.queries.find(query => /SELECT a\.\*, s\.Name as sellerName/i.test(query.statement));

test('seller catalog validates invalid pagination before acquiring a database connection', async () => {
  for (const query of [
    { page: '0' }, { page: '-1' }, { page: '1.5' }, { page: '1x' }, { page: '1000001' },
    { page: ['1', '2'] }, { page: {} }, { limit: '0' }, { limit: '-1' }, { limit: 'NaN' },
    { limit: '50x' }, { limit: '100001' }, { limit: ['50'] }, { limit: {} },
  ]) {
    const harness = controllerHarness();
    const response = await harness.read(query);
    assert.equal(response.statusCode, 400, JSON.stringify(query));
    assert.equal(harness.poolReads(), 0, JSON.stringify(query));
    assert.equal(harness.queries.length, 0, JSON.stringify(query));
    assert.ok(response.body.error, JSON.stringify(query));
  }
});

test('seller catalog bounds requested page sizes and reports the effective pagination', async () => {
  const defaultHarness = controllerHarness({ filteredTotal: 350, rawTotal: 700 });
  const defaults = await defaultHarness.read();
  assert.equal(defaults.statusCode, 200);
  assert.deepEqual(defaults.body.pagination, { page: 1, limit: 50, total: 350, totalPages: 7 });
  assert.equal(defaults.body.asins.length, 50);
  const harness = controllerHarness({ filteredTotal: 350, rawTotal: 700 });
  const response = await harness.read({ limit: '5000' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.pagination, { page: 1, limit: 200, total: 350, totalPages: 2 });
  assert.equal(response.body.catalogTotal, 700);
  assert.equal(response.body.asins.length, 200);
  assert.equal(dataQuery(harness).inputs.limit, 200);
});

test('seller catalog pagination uses the filtered count and clamps an obsolete page before querying', async () => {
  const harness = controllerHarness();
  const response = await harness.read({ page: '999', limit: '25', status: 'Active', search: 'Matching', sortBy: 'title', sortOrder: 'asc' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.pagination, { page: 2, limit: 25, total: 43, totalPages: 2 });
  assert.equal(response.body.catalogTotal, 127);
  assert.equal(response.body.asins.length, 18);
  assert.equal(response.body.asins[0]._id, 'asin-0026');
  const query = dataQuery(harness);
  assert.equal(query.inputs.offset, 25);
  assert.equal(query.inputs.limit, 25);
  assert.deepEqual(JSON.parse(query.inputs.catalogIds), ['seller-a']);
  assert.match(query.statement, /cs.Id=a.SellerId/);
  assert.equal(query.inputs.status, 'Active');
  assert.equal(query.inputs.search, '%Matching%');
  assert.match(query.statement, /ORDER BY a\.Title ASC,\s*a\.Id ASC/);
});

test('an empty catalog search reports zero matches while retaining the raw catalog size separately', async () => {
  const harness = controllerHarness({ filteredTotal: 0, rawTotal: 127 });
  const response = await harness.read({ page: '6', limit: '50', search: 'no match' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.asins, []);
  assert.deepEqual(response.body.pagination, { page: 1, limit: 50, total: 0, totalPages: 0 });
  assert.equal(response.body.catalogTotal, 127);
  const query = dataQuery(harness);
  if (query) assert.equal(query.inputs.offset, 0);
});

test('seller catalog sort ties use immutable IDs in both ordering directions', async () => {
  for (const [sortBy, sqlColumn] of [['asinCode', 'AsinCode'], ['currentPrice', 'CurrentPrice'], ['status', 'Status'], ['lastScraped', 'LastScrapedAt']]) {
    for (const sortOrder of ['asc', 'desc']) {
      const harness = controllerHarness({ filteredTotal: 2, rawTotal: 2 });
      const response = await harness.read({ sortBy, sortOrder });
      assert.equal(response.statusCode, 200);
      assert.match(dataQuery(harness).statement, new RegExp(`ORDER BY a\\.${sqlColumn} ${sortOrder.toUpperCase()},\\s*a\\.Id ASC`));
    }
  }
});

test('seller path identity remains authoritative over a conflicting query seller', async () => {
  const harness = controllerHarness({ filteredTotal: 1, rawTotal: 1 });
  const response = await harness.read({ seller: 'foreign-seller', sellerId: 'foreign-seller' }, { user: { Id: 'manager', role: { name: 'brand_manager' }, assignedSellers: ['seller-a'] } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(dataQuery(harness).inputs.catalogIds), ['seller-a']);
  assert.equal(response.body.asins[0].seller._id, 'seller-a');
});

test('global catalog consumers retain their existing pagination contract', async () => {
  const harness = controllerHarness({ filteredTotal: 43, rawTotal: 127 });
  const response = await harness.read({ page: '1', limit: '500', sortBy: 'title', sortOrder: 'asc' }, { sellerRoute: false });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.pagination, { page: 1, limit: 500, total: 127, totalPages: 1 });
  assert.equal(Object.hasOwn(response.body, 'catalogTotal'), false);
  assert.equal(dataQuery(harness).inputs.limit, 500);
  assert.doesNotMatch(dataQuery(harness).statement, /a\.Title ASC,\s*a\.Id ASC/);
});

test('catalog filters and DTO use verified merchant IDs and leave price-only rows unknown', async () => {
  const harness = controllerHarness({ filteredTotal: 4, rawTotal: 4, rowValues: [
    { FeaturedOfferMerchantId: 'A1WYWER0W24N8S', SoldBy: 'Display Alias' },
    { FeaturedOfferMerchantId: 'ANOTHERSELLER', SoldBy: 'Cocoblu Retail' },
    { SoldBy: 'Cocoblu Retail' },
    { CurrentPrice: 599, BuyBoxWin: true, SoldBySec: 'Cocoblu Retail' },
  ] });
  const response = await harness.read({ buyBoxWin: 'true' });
  assert.deepEqual(response.body.asins.map(a => a.buyBoxWin), [true, false, true, null]);
  assert.equal(response.body.asins[0].buyBoxSellerId, 'A1WYWER0W24N8S');
  assert.ok(!response.body.asins[3].allOffers.some(offer => offer.isBuyBoxWinner));
  assert.match(dataQuery(harness).statement, /a\.FeaturedOfferMerchantId/);
  assert.doesNotMatch(dataQuery(harness).statement, /\$\[0\]\.seller/);
});


test('full export scopes results to assigned sellers and marketplaces and uses the current sold-by name', async () => {
  const owned = 'A1WYWER0W24N8S';
  const row = {FeaturedOfferMerchantId: owned, SoldBy: 'Cocoblu Retail', BuyBoxWin: 1, SellerMarketplace: 'amazon.in'};
  const stale = {isBuyBoxWinner: true, sellerId: owned, seller: 'Stale name', priceAmount: 149};
  const harness = controllerHarness({filteredTotal: 2, rowValues: [
    {...row, BuyBoxes: JSON.stringify([stale])},
    {...row, BuyBoxes: JSON.stringify([{...stale, seller: row.SoldBy}])}
  ]});
  const user = {role: {name: 'employee'}, permissions: ['marketplace_amazon'], assignedSellers: ['seller-a']};
  const exported = await harness.fullExport(user);
  assert.equal(exported.status, 200);
  assert.deepEqual(exported.rows.map(r => [r.BuyBoxSeller, r.BuyBoxPrice]), [['Cocoblu Retail', ''], ['Cocoblu Retail', 149]]);
  assert.match(harness.queries[0].statement, /cs\.Id IN \(SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON\(@catalogIds/);
  assert.match(harness.queries[0].statement, /OPENJSON\(@catalogMarkets/);
  assert.equal(harness.queries[0].inputs.catalogIds, '["seller-a"]');
  assert.equal(harness.queries[0].inputs.catalogMarkets, '["amazon.in"]');
  assert.equal((await harness.fullExport(user, {sellerId:'other'})).status, 403);
  assert.equal(harness.queries.length, 1);
  await harness.fullExport({...user, assignedSellers: []});
  assert.match(harness.queries[1].statement, /WHERE 1=1 AND 1=0/);
  await harness.fullExport({role:{name:'admin'},permissions:['*']});
  assert.doesNotMatch(harness.queries[2].statement, /@catalogIds|@catalogMarkets/);
});
