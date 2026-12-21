'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');

const {
  parseSaleCostSheetRows,
  parsePoDfSheetRows,
  parseNumber,
  parseDateValue
} = require('../services/saleCostImportService');
const saleCostMarginService = require('../services/saleCostMarginService');
const poDfCostService = require('../services/poDfCostService');
const router = require('../routes/saleCostMarginRoutes');
const controller = require('../controllers/saleCostMarginController');

function writeTempWorkbook(sheets) {
  const wb = XLSX.utils.book_new();
  for (const [name, aoa] of Object.entries(sheets)) {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  const filePath = path.join(os.tmpdir(), `salecost-test-${Date.now()}-${Math.random().toString(36).slice(2)}.xlsx`);
  XLSX.writeFile(wb, filePath);
  return filePath;
}

function makeMockPool(handler) {
  const queries = [];
  const pool = {
    queries,
    request() {
      const inputs = {};
      const req = {
        input(name, _type, val) {
          inputs[name] = val;
          return req;
        },
        async query(sqlText) {
          queries.push({ sqlText, inputs: { ...inputs } });
          return handler(sqlText, inputs);
        }
      };
      return req;
    }
  };
  return pool;
}

test('parseSaleCostSheetRows preserves first data row and skips blank rows', () => {
  const file = writeTempWorkbook({
    Sheet1: [
      ['Master SKU', 'ASIN Number', 'MRP Price', 'Channel Price'],
      ['SKU-001', 'B000000001', 999, 799],
      ['', '', '', ''],
      ['SKU-002', 'B000000002', 500, 400]
    ]
  });
  try {
    const rows = parseSaleCostSheetRows(file);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].data['Master SKU'], 'SKU-001');
    assert.equal(rows[0].rowNumber, 2);
    assert.equal(rows[1].data['Master SKU'], 'SKU-002');
    assert.equal(rows[1].rowNumber, 4);
  } finally {
    fs.unlinkSync(file);
  }
});

test('parsePoDfSheetRows supports Amazon Cost sheet with row-4 headers and flat row-1 sheets', () => {
  const amazonFile = writeTempWorkbook({
    Instructions: [['Ignore me']],
    Cost: [
      ['Amazon Vendor Cost Sheet'],
      ['Do not edit rows 1-3'],
      [''],
      ['Vendor', 'ASIN', 'EAN/UPC', 'Cost', 'Proposed Effective Date (dd/MM/yyyy)'],
      ['VEND1', 'B000000001', '123456', 250.5, '15/06/2026'],
      ['VEND2', 'B000000002', '789012', 310, '20/06/2026']
    ]
  });
  const flatFile = writeTempWorkbook({
    Sheet1: [
      ['Vendor', 'ASIN', 'Cost'],
      ['VEND3', 'B000000003', 199]
    ]
  });
  const badFile = writeTempWorkbook({
    Sheet1: [['Foo', 'Bar'], ['1', '2']]
  });
  try {
    const amazonRows = parsePoDfSheetRows(amazonFile);
    assert.equal(amazonRows.length, 2);
    assert.equal(amazonRows[0].data.Vendor, 'VEND1');
    assert.equal(amazonRows[0].rowNumber, 5);

    const flatRows = parsePoDfSheetRows(flatFile);
    assert.equal(flatRows.length, 1);
    assert.equal(flatRows[0].data.Vendor, 'VEND3');

    assert.throws(() => parsePoDfSheetRows(badFile), /Could not locate Vendor and ASIN headers/);
  } finally {
    fs.unlinkSync(amazonFile);
    fs.unlinkSync(flatFile);
    fs.unlinkSync(badFile);
  }
});

test('parseNumber and parseDateValue handle currency strings and multiple date formats', () => {
  assert.equal(parseNumber('₹1,234.50'), 1234.5);
  assert.equal(parseNumber(''), null);
  assert.equal(parseNumber(null), null);
  assert.equal(parseNumber(0), 0);

  const d1 = parseDateValue('25/12/2026');
  assert.equal(d1.toISOString().slice(0, 10), '2026-12-25');

  const d2 = parseDateValue('2026-03-04');
  assert.equal(d2.toISOString().slice(0, 10), '2026-03-04');

  assert.equal(parseDateValue('31/02/2026'), null);
});

test('updateSaleCost maps camelCase fields to PascalCase SQL columns', async () => {
  const pool = makeMockPool(async (sqlText) => {
    if (sqlText.startsWith('UPDATE')) return { rowsAffected: [1], recordset: [] };
    return { recordset: [{ Id: 'sc1', MrpPrice: 999, FinalSaleCost: 500 }] };
  });
  const res = await saleCostMarginService.updateSaleCost('sc1', { mrpPrice: 999, finalSaleCost: 500 }, pool);
  assert.equal(res.Id, 'sc1');
  const updateQuery = pool.queries[0].sqlText;
  assert.match(updateQuery, /MrpPrice = @mrpPrice/);
  assert.match(updateQuery, /FinalSaleCost = @finalSaleCost/);
  assert.doesNotMatch(updateQuery, /MRP_PRICE|FINAL_SALE_COST/);
});

test('getMasterSkuProfitability produces valid SQL with filters (no double AND)', async () => {
  const pool = makeMockPool(async () => ({ recordset: [] }));
  await saleCostMarginService.getMasterSkuProfitability({ brand: 'Acme', category: 'Audio' }, pool);
  const query = pool.queries[0].sqlText;
  assert.doesNotMatch(query, /\bAND\s+AND\b/i);
  assert.match(query, /WHERE ms\.Brand = @brand AND ms\.Category = @category/);
});

test('queryPoDfCostData sorts VendorCode using vc.VendorCode alias', async () => {
  const pool = makeMockPool(async (sqlText) => {
    if (sqlText.includes('COUNT(*)')) return { recordset: [{ total: 0 }] };
    return { recordset: [] };
  });
  await poDfCostService.queryPoDfCostData({ sortBy: 'VendorCode', sortOrder: 'ASC' }, pool);
  const dataQuery = pool.queries[1].sqlText;
  assert.match(dataQuery, /ORDER BY vc\.VendorCode ASC/);
  assert.doesNotMatch(dataQuery, /ORDER BY p\.VendorCode/);
});

test('getPoDfComparison returns null diff when only one side exists', async () => {
  const pool = makeMockPool(async () => ({
    recordset: [
      { AsinCode: 'B001', AsinTitle: 'One Side', VendorCode: 'V1', CodeType: 'PO', CostPrice: 100 },
      { AsinCode: 'B002', AsinTitle: 'Both Sides', VendorCode: 'V1', CodeType: 'PO', CostPrice: 100 },
      { AsinCode: 'B002', AsinTitle: 'Both Sides', VendorCode: 'V2', CodeType: 'DF', CostPrice: 120 }
    ]
  }));
  const rows = await poDfCostService.getPoDfComparison({}, pool);
  const one = rows.find(r => r.asinCode === 'B001');
  const both = rows.find(r => r.asinCode === 'B002');
  assert.equal(one.hasBoth, false);
  assert.equal(one.avgDfCost, null);
  assert.equal(one.costDifference, null);
  assert.equal(one.costDifferencePct, null);
  assert.equal(both.hasBoth, true);
  assert.equal(both.costDifference, 20);
  assert.equal(both.costDifferencePct, 20);
});

test('all upload routes attach receiveFile middleware and export routes exist', () => {
  const routes = router.stack
    .filter(layer => layer.route)
    .map(layer => ({
      path: layer.route.path,
      methods: Object.keys(layer.route.methods),
      handlers: layer.route.stack.map(s => s.handle)
    }));

  const uploadPaths = [
    '/master-skus/bulk',
    '/vendor-codes/bulk',
    '/upload/sale-cost/preview',
    '/upload/sale-cost',
    '/upload/po-df-cost/preview',
    '/upload/po-df-cost'
  ];
  for (const p of uploadPaths) {
    const r = routes.find(rt => rt.path === p && rt.methods.includes('post'));
    assert.ok(r, `Missing POST route ${p}`);
    assert.ok(r.handlers.includes(controller.receiveFile), `Route POST ${p} must attach controller.receiveFile`);
  }

  for (const p of ['/master-skus/export', '/vendor-codes/export', '/sale-cost/export', '/po-df-cost/export']) {
    const r = routes.find(rt => rt.path === p && rt.methods.includes('get'));
    assert.ok(r, `Missing GET export route ${p}`);
  }
});
