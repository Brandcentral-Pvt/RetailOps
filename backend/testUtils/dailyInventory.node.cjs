'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseInventoryPair } = require('../services/inventory/dailyInventoryParser');
const { projectInventory } = require('../services/inventory/dailyInventoryForecast');

const asin = 'B000000001';
const other = 'B000000002';
const inventoryRow = (changes = {}) => ({ asin, sku: '001-x', brandQuantity: 12, vcQuantity: 5, matchStatus: 'QUANTITY_DIFF', ...changes });
const history = (changes = {}) => ({ asin, daysObserved: 28, units: '56', skuCount: 1, catalogSku: '001-x', ...changes });
function pair(brand, vc) {
  return { brandCentral: Buffer.from('Model No,sku,old_quantity,new_quantity,name\r\n' + brand),
    vendorCentral: Buffer.from('\ufeffSKU,ASIN,Warehouse,Warehouse name,Available units,Status\r\n' + vc) };
}
const bc = (sku, units, id = asin) => [id,sku,units,'','shirt'].join(',');
const vendor = (sku, units, warehouse = 'N', id = asin) => [sku,id,warehouse,'North',units,'ACTIVE'].join(',');

test('reads paired source formats, embedded CSV delimiters and leading-zero case-sensitive identifiers', () => {
  const brand = ['\u0060' + asin, '\u0060001-x', 12, '', '"Shirt, ""red""\nsize M"'].join(',');
  const report = parseInventoryPair(pair(brand, vendor('"=""001-x"""', 5)));
  assert.equal(report.rows.length, 1);
  assert.deepEqual(report.rows[0], { ...inventoryRow(), proposedBrandQuantity: null, title: 'Shirt, "red"\nsize M',
    warehouses: [{code:'N',name:'North',quantity:5,status:'ACTIVE'}] });
  assert.equal(report.summary.differentPairs, 1);
});

test('missing source, empty records, blank stock and swapped files cannot create a partial report', () => {
  const valid = pair(bc('a',0),vendor('a',0));
  for (const files of [{}, {...valid, vendorCentral:null},pair('',vendor('a',0)),pair(bc('a',''),vendor('a',0)),
    pair(bc('a',0),vendor('a','')),pair(bc('a',-1),vendor('a',1)),{brandCentral:valid.vendorCentral,vendorCentral:valid.brandCentral},
    {...valid,brandCentral:Buffer.from([0xff,0x9f])},pair(bc('a',0), '"unclosed'),pair(bc('a',0)+',surplus',vendor('a',1))]) {
    assert.throws(() => parseInventoryPair(files), error => error.status === 400);
  }
});

test('sums distinct VC warehouses, rejects duplicate grain and keeps proposed Brand updates separate', () => {
  const brand = [asin,'a',0,80,'abc'].join(',');
  const one = vendor('a',4,'N'), two = vendor('a',5,'S');
  const { rows, summary } = parseInventoryPair(pair(brand,[one,two].join('\n')));
  assert.deepEqual([rows[0].brandQuantity,rows[0].proposedBrandQuantity,rows[0].vcQuantity,rows[0].warehouses.length],[0,80,9,2]);
  assert.deepEqual([summary.brandUnits,summary.vcUnits,summary.vcRows,summary.differentPairs],[0,9,2,1]);
  assert.throws(() => parseInventoryPair(pair(brand,[one,one].join('\n'))), /repeats/);
  assert.throws(() => parseInventoryPair(pair([brand,brand].join('\n'),two)), /repeats/);
});

test('same SKU with different ASINs stays split, separately from source-only stock and true zero', () => {
  const { rows, summary } = parseInventoryPair(pair([bc('A',9),bc('B',0),bc('C',0)].join('\n'),
    [vendor('A',0,'N',other),vendor('b',2),vendor('C',0)].join('\n')));
  assert.deepEqual(rows.filter(r=>r.matchStatus === 'IDENTITY_CONFLICT').map(r=>[r.brandQuantity,r.vcQuantity]), [[9,null],[null,0]]);
  assert.equal(rows.find(r=>r.sku==='B').matchStatus,'BRAND_ONLY');
  assert.equal(rows.find(r=>r.sku==='b').matchStatus,'VC_ONLY');
  assert.equal(rows.find(r=>r.sku==='C').matchStatus,'MATCHED');
  assert.deepEqual([summary.conflictingSkus,summary.brandOnly,summary.vcOnly,summary.equalPairs],[1,1,1,1]);
});

const forecast = (row, demand) => projectInventory([row], demand, '2026-01-30')[0].forecast;
test('28 days of demand yields independent cover and projected dates with calendar rollover', () => {
  const f = forecast(inventoryRow(), [history()]);
  assert.deepEqual([f.status,f.unitsPerDay,f.demand7d,f.brandDaysCover,f.vcDaysCover,f.brandStockoutDate,f.vcStockoutDate],
    ['READY',2,14,6,2.5,'2026-02-05','2026-02-02']);
  const zero = forecast(inventoryRow({brandQuantity:0,vcQuantity:null}),[history()]);
  assert.deepEqual([zero.brandDaysCover,zero.brandStockoutDate,zero.vcDaysCover,zero.vcStockoutDate],[0,'2026-01-30',null,null]);
});

test('missing or incomplete observations and a measured zero demand have distinct outcomes', () => {
  for (const h of [[],[history({daysObserved:27})],[history({units:null})]]) {
    const f = forecast(inventoryRow(),h);
    assert.equal(f.status,'INSUFFICIENT_HISTORY');
    assert.equal(f.demand7d,undefined);
  }
  const f = forecast(inventoryRow(),[history({units:0})]);
  assert.deepEqual([f.status,f.demand7d,f.brandStockoutDate],['NO_DEMAND',0,null]);
});

test('unresolved identity and ambiguous ASIN demand cannot receive a stockout estimate', () => {
  assert.equal(forecast(inventoryRow({matchStatus:'IDENTITY_CONFLICT'}),[history()]).status,'IDENTITY_CONFLICT');
  for (const h of [history({skuCount:2}),history({catalogSku:'different'})]) {
    assert.equal(forecast(inventoryRow(),[h]).status,'AMBIGUOUS_ITEM');
  }
  const rows = projectInventory([inventoryRow(),inventoryRow({sku:'other'})],[history()],'2026-01-30');
  assert.deepEqual(rows.map(r=>r.forecast.status),['AMBIGUOUS_ITEM','AMBIGUOUS_ITEM']);
});
