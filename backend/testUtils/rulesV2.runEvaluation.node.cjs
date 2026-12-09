'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalize } = require('../services/rulesV2/contract');
const { preview, evaluateRun, MAX, SAMPLE } = require('../services/rulesV2/catalog');

const sql = { NVarChar: () => 'nvarchar', Char: () => 'char', Int: 'int' };
const fixedTime = new Date('2024-03-01T18:30:00.000Z');
const stock = normalize({ name: 'Zero stock', source: 'AMAZON_CATALOG', sellerIds: ['s1'], action: 'REPORT',
  condition: { mode: 'ALL', children: [
    { field: 'stock', operator: 'eq', value: 0 },
    { mode: 'ANY', children: [
      { field: 'buyBox', operator: 'eq', value: 'LOST' },
      { field: 'stock', operator: 'lt', value: 0 },
    ] },
  ] } });
const sales = normalize({ name: 'Sales', source: 'GMS_SALES', sellerIds: ['s1'], action: 'REPORT',
  window: { days: 2 }, condition: { field: 'gmsOrderedUnits', operator: 'eq', value: 0 } });

function transaction(rows, evidence = []) {
  const calls = [];
  return {
    calls,
    request() {
      const params = {};
      return {
        input(name, _type, value) { params[name] = value; return this; },
        async query(statement) {
          calls.push({ statement, params });
          const limit = statement.match(/SELECT TOP \((\d+)\)/)?.[1];
          if (limit && [500, MAX + 1].includes(Number(limit))) {
            assert.match(statement, /ORDER BY a\.SellerId, a\.Id/);
            return { recordset: rows.slice(0,Number(limit)).map(row => ({ ...row })) };
          }
          if (statement.includes('WITH eligible AS')) return { recordset: evidence };
          assert.fail('Unexpected evaluation SQL');
        },
      };
    },
  };
}

function catalogRow(n) {
  return { catalogId: 'c' + String(n).padStart(5, '0'), sellerId: 's1',
    asin: 'A' + n, sku: null, stock: 0, buyBox: 'LOST', title: 'Unused field' };
}

test('execution preserves every verdict beyond the preview sample and stores only referenced evidence', async () => {
  const rows = Array.from({ length: 127 }, (_, i) => catalogRow(i));
  rows[123].stock = 1;
  rows[124].stock = null;
  rows[125].buyBox = 'UNKNOWN';
  rows[126].stock = null;
  const p = await preview(transaction(rows), sql, stock, fixedTime);
  const tx = transaction(rows);
  const run = await evaluateRun(tx, sql, stock, fixedTime);
  const expected = { evaluated: 127, matched: 123, unknown: 3, unmatched: 1 };
  for (const [key, n] of Object.entries(expected)) {
    assert.equal(p[key], n);
    assert.equal(run[key], n);
  }
  assert.equal(run.items.length, 127);
  assert.equal(p.sample.length, SAMPLE);
  assert.deepEqual(p.sample.map(row => row.catalogId), run.items.slice(0, SAMPLE).map(row => row.catalogId));
  assert.deepEqual(run.items.map(row => row.catalogId), rows.map(row => row.catalogId));
  assert.deepEqual(run.items[0], { catalogId: 'c00000', sellerId: 's1', asin: 'A0', sku: null,
    verdict: 'MATCHED', evidence: { stock: 0, buyBox: 'LOST' }, action: 'REPORT' });
  assert.deepEqual(run.items.slice(123).map(r => [r.verdict, r.action]),
    [['UNMATCHED', null], ['UNKNOWN', null], ['UNKNOWN', null], ['UNKNOWN', null]]);
  assert.deepEqual(run.items[124].evidence, { stock: null, buyBox: 'LOST' });
  assert.equal(run.items[125].evidence.buyBox, 'UNKNOWN');
  assert.equal(run.items.filter(row => row.action === 'REPORT').length, run.matched);
  assert.equal(tx.calls.length, 1, 'report planning is side-effect free');
  assert.doesNotMatch(tx.calls[0].statement, /a\.Title|a\.CurrentPrice/);
  const stockOnly = { ...stock, condition: stock.condition.children[0] };
  const stockTx = transaction(rows);
  await evaluateRun(stockTx, sql, stockOnly, fixedTime);
  assert.doesNotMatch(stockTx.calls[0].statement, /FeaturedOfferMerchantId| AS buyBox/i);
  const sampleTx = transaction(rows);
  await preview(sampleTx, sql, stockOnly, fixedTime);
  assert.match(sampleTx.calls[0].statement, / AS buyBox/i);
  assert.deepEqual(run.metadata, { source: p.source, liveProof: p.liveProof, temporal: p.temporal, timeZone: p.timeZone });
});

test('windowed execution uses the same bound India dates, handles missing evidence, and retains exact zero', async () => {
  const rows = [catalogRow(1), catalogRow(2), catalogRow(3)];
  const evidence = [{ catalogId: 'c00002', gmsOrderedUnits: 7 }, { catalogId: 'c00001', gmsOrderedUnits: 0 }];
  const tx = transaction(rows, evidence);
  const run = await evaluateRun(tx, sql, sales, fixedTime);
  const p = await preview(transaction(rows, evidence), sql, sales, fixedTime);
  assert.deepEqual(run.metadata, { source: 'GMS_SALES', liveProof: false, temporal: 'window', timeZone: 'Asia/Kolkata',
    startDate: '2024-02-29', endDate: '2024-03-01', previousStartDate: '2024-02-27', previousEndDate: '2024-02-28' });
  for (const [key, value] of Object.entries(run.metadata)) assert.equal(p[key], value);
  assert.equal(tx.calls[1].params.endDateIso, '2024-03-01');
  assert.deepEqual(run.items.map(item => [item.verdict, item.evidence.gmsOrderedUnits, item.action]),
    [['MATCHED', 0, 'REPORT'], ['UNMATCHED', 7, null], ['UNKNOWN', null, null]]);
  assert.equal(p.matched, run.matched);
  assert.equal(p.unknown, run.unknown);
});

test('empty, exactly-at-cap and oversized portfolios have no hidden sampling', async () => {
  const zero = await evaluateRun(transaction([]), sql, sales, fixedTime);
  assert.deepEqual(zero.items, []);
  assert.equal(zero.evaluated, 0);
  const rows = Array.from({ length: MAX }, (_, i) => catalogRow(i));
  const full = await evaluateRun(transaction(rows), sql, stock, fixedTime);
  assert.equal(full.matched, MAX);
  assert.equal(full.items.length, MAX);
  const large = transaction([...rows, catalogRow(MAX)]);
  await assert.rejects(evaluateRun(large, sql, sales, fixedTime), { code: 'RULES_PORTFOLIO_LIMIT' });
  assert.equal(large.calls.length, 1, 'the source aggregation must not start for an oversized portfolio');
});

test('duplicate identities, ambiguous adapter evidence, and unknown actions cannot produce a run', async () => {
  const row = catalogRow(1);
  for (const fn of [evaluateRun, preview]) {
    await assert.rejects(fn(transaction([row, row]), sql, stock, fixedTime), { code: 'RULES_SOURCE_INTEGRITY' });
    await assert.rejects(fn(transaction([row], [row, row]), sql, sales, fixedTime), { code: 'RULES_SOURCE_INTEGRITY' });
    await assert.rejects(fn(transaction([row], [catalogRow(2)]), sql, sales, fixedTime), { code: 'RULES_SOURCE_INTEGRITY' });
  }
  await assert.rejects(evaluateRun(transaction([{ ...row, stock: Infinity }]), sql, stock, fixedTime), { code: 'RULES_SOURCE_INTEGRITY' });
  const noIO = transaction([row]);
  await assert.rejects(evaluateRun(noIO, sql, { ...stock, action: 'CREATE_TASK' }, fixedTime), { code: 'RULES_INVALID' });
  assert.equal(noIO.calls.length, 0);
});

test('full preview evaluates beyond the quick sample and keeps exact per-seller totals without actions',async()=>{
  const rows=Array.from({length:601},(_,i)=>({...catalogRow(i),sellerId:i<500?'s1':'s2'}));
  const matches=new Map();
  const sampled=await preview(transaction(rows),sql,stock,fixedTime);
  assert.equal(sampled.evaluated,500);
  assert.equal(sampled.previewMayBePartial,true);
  const tx=transaction(rows);
  const complete=await preview(tx,sql,stock,fixedTime,matches,'full');
  assert.equal(complete.previewCoverage,'full');
  assert.equal(complete.previewMayBePartial,false);
  assert.equal(complete.matched,601);
  assert.equal(complete.sample.length,SAMPLE);
  assert.deepEqual([...matches],[['s1',500],['s2',101]]);
  assert.equal(tx.calls.length,1);
  await assert.rejects(preview(transaction(Array.from({length:MAX+1},(_,i)=>catalogRow(i))),sql,stock,fixedTime,undefined,'full'),{code:'RULES_PORTFOLIO_LIMIT'});
});

test('combined sources preserve catalog and secondary evidence on the same pinned product',async()=>{
  const config=normalize({name:'Stock with demand',source:'CATALOG_GMS',sellerIds:['s1'],action:'REPORT',window:{days:2},
    condition:{mode:'ALL',children:[{field:'stock',operator:'eq',value:0},{field:'gmsOrderedUnits',operator:'gt',value:0}]}});
  const rows=[catalogRow(1),catalogRow(2),catalogRow(3),{...catalogRow(4),stock:5}];
  const evidence=[{catalogId:'c00002',gmsOrderedUnits:0},{catalogId:'c00001',gmsOrderedUnits:7}];
  const tx=transaction(rows,evidence);
  const run=await evaluateRun(tx,sql,config,fixedTime);
  assert.deepEqual(run.items.map(i=>[i.verdict,i.evidence]),[
    ['MATCHED',{stock:0,gmsOrderedUnits:7}],['UNMATCHED',{stock:0,gmsOrderedUnits:0}],
    ['UNKNOWN',{stock:0,gmsOrderedUnits:null}],['UNMATCHED',{stock:5,gmsOrderedUnits:null}]]);
  assert.equal(run.items[0].action,'REPORT');
  assert.deepEqual(run.metadata.componentSources,['AMAZON_CATALOG','GMS_SALES']);
  assert.equal(run.metadata.catalogObservation,'CURRENT_STORED');
  assert.equal(run.metadata.liveProof,false);
  assert.equal(tx.calls.length,2);
  assert.match(tx.calls[0].statement,/AS stock/);
  assert.doesNotMatch(tx.calls[0].statement,/AS buyBox/);
  assert.deepEqual(JSON.parse(tx.calls[1].params.catalogIds),rows.map(row=>row.catalogId));
  const p=await preview(transaction(rows,evidence),sql,config,fixedTime,undefined,'full');
  for(const key of ['evaluated','matched','unmatched','unknown'])assert.equal(p[key],run[key]);
  assert.deepEqual(p.sample.map(row=>row.catalogId),['c00001']);
  const any=await evaluateRun(transaction(rows,evidence),sql,{...config,condition:{...config.condition,mode:'ANY'}},fixedTime);
  assert.deepEqual(any.items.map(row=>row.verdict),['MATCHED','MATCHED','MATCHED','UNKNOWN']);
  await assert.rejects(evaluateRun(transaction(rows,[evidence[0],evidence[0]]),sql,config,fixedTime),{code:'RULES_SOURCE_INTEGRITY'});
  await assert.rejects(evaluateRun(transaction(rows,[{catalogId:'foreign',gmsOrderedUnits:8}]),sql,config,fixedTime),{code:'RULES_SOURCE_INTEGRITY'});
  const taskConfig=normalize({...config,action:'CREATE_TASK',task:{templateVersionId:'v1'}});
  const taskRun=await evaluateRun(transaction(rows,evidence),sql,taskConfig,fixedTime);
  assert.deepEqual(taskRun.items.map(i=>[i.verdict,i.action]),[['MATCHED','CREATE_TASK'],['UNMATCHED',null],['UNKNOWN',null],['UNMATCHED',null]]);
  assert.deepEqual(taskRun.items.map(i=>i.evidence),run.items.map(i=>i.evidence));
  const noIO=transaction(rows,evidence);
  await assert.rejects(evaluateRun(noIO,sql,{...taskConfig,buyBox:{}},fixedTime),{status:400});
  await assert.rejects(evaluateRun(noIO,sql,{...config,action:'SEND_ALERT'},fixedTime),{status:400});
  assert.equal(noIO.calls.length,0);
});
