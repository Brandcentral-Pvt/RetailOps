'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assess, summarize } = require('../services/rulesV2/legacyMapping');
const { evaluate } = require('../services/rulesV2/contract');

const stock = { attribute: 'stockLevel', operator: '=', value: '0' };
const brand = { attribute: 'brand', operator: '=', value: 'Acme' };
const action = { actionType: 'create_task', priority: 'Medium' };
const branch = conditions => ({ isActive: true, conditions, action });
const row = (...rules) => ({ Name: 'Stock exceptions', SellerId: 's1', Type: 'ASIN',
  Scope: '{"applyTo":"all"}', Rules: JSON.stringify(rules) });
const options = { templateVersionId: 'template-v3' };

test('RS08 maps deployed serialized and double-serialized rules, ignores disabled branches, and requires a human template choice', () => {
  const legacy = row(branch([stock]), { isActive: false, action: { actionType: 'flag_review' } });
  legacy.Rules = JSON.stringify(legacy.Rules);
  assert.equal(assess(legacy).status, 'NEEDS_TEMPLATE');
  assert.deepEqual(assess(legacy).mappedCondition,{field:'stock',operator:'eq',value:0});
  assert.deepEqual(assess(legacy, options).config, {
    name: legacy.Name, source: 'AMAZON_CATALOG', sellerIds: ['s1'],
    condition: { field: 'stock', operator: 'eq', value: 0 },
    action: 'CREATE_TASK', task: { templateVersionId: 'template-v3' },
  });
});

test('RS08 preserves left-to-right mixed AND/OR and OR across equivalent active actions', () => {
  const price = { attribute: 'currentPrice', operator: '<', value: '99', logicalOp: 'AND' };
  const projected = assess(row(branch([stock, { ...brand, logicalOp: 'OR' }, price]),
    branch([{ attribute: 'category', operator: '=', value: 'Emergency' }])), options);
  assert.equal(projected.status, 'READY');
  const decision = values => evaluate(projected.config.condition, values);
  assert.equal(decision({ stock: 0, brand: 'Different', currentPrice: 100, category: 'Normal' }), false);
  assert.equal(decision({ stock: 3, brand: 'ACME', currentPrice: 12, category: 'Normal' }), true);
  assert.equal(decision({ stock: 3, brand: 'Different', currentPrice: 100, category: 'Emergency' }), true);
});

test('RS08 admits a mandatory seller guard and rejects open, mixed or contradictory portfolios', () => {
  const guard = { attribute: 'seller', operator: '=', value: 's1' };
  const global = (...branches) => ({ ...row(...branches), SellerId: null });
  assert.deepEqual(assess(global(branch([guard, stock])), options).config.sellerIds, ['s1']);
  for (const legacy of [
    global(branch([stock])),
    global(branch([guard, { ...stock, logicalOp: 'OR' }])),
    global(branch([guard, stock]), branch([{ ...guard, value: 's2' }, brand])),
    row(branch([{ ...guard, value: 's2' }, stock])),
  ]) assert.equal(assess(legacy, options).status, 'BLOCKED');
});

test('RS08 never substitutes a different measure, action, priority, operator, or metadata scope', () => {
  const base = row(branch([stock]));
  const bad = [
    { ...base, Rules: 'broken' }, { ...base, Scope: '{"applyTo":"brand"}' }, { ...base, EmailOnRun: 1 },
    { ...base, Actions: '[{"actionType":"add_tag"}]' },
    ...['create_group_task', 'send_email', 'flag_review', 'create_task_high', 'REPORT', 'unknown'].map(actionType =>
      row({ ...branch([stock]), action: { actionType } })),
    row({ ...branch([stock]), action: { ...action, priority: 'High' } }),
    row(branch([{ attribute: 'buyBoxWin', operator: '=', value: 'true' }])),
    row(branch([{ ...stock, operator: 'is empty' }])),
    row(branch([{ ...stock, operator: '<', value: 1 }])),
    row(branch([{ ...stock, value: '' }])),
    row(branch([{ ...stock, value: '0.00001' }])),
    row(branch([{ ...brand, value: ' padded ' }])),
    row(branch([stock, { ...brand, logicalOp: 'custom' }])),
  ];
  for (const item of bad) {
    const result = assess(item, options);
    assert.equal(result.status, 'BLOCKED', JSON.stringify(item));
    assert.equal(result.config, null);
    assert.ok(result.reasons.length);
  }
});

test('RS08 compares complete seller/catalog identities after the display limit and binds the review digest to evidence', () => {
  const legacy = Array.from({ length: 116 }, (_, n) => ({
    sellerId: 's1', catalogId: 'c' + n, asin: 'REPEATED', candidate: true, matched: n < 58,
  }));
  const next = legacy.map((item, n) => ({ ...item, sku: 'sku-' + n,
    verdict: n < 58 ? 'UNMATCHED' : 'MATCHED', evidence: { stock: n } }));
  const result = summarize(legacy, next);
  assert.equal(result.legacyMatched, 58);
  assert.equal(result.v2Matched, 58);
  assert.equal(result.legacyOnly, 58);
  assert.equal(result.v2Only, 58);
  assert.equal(result.equal, false);
  assert.equal(result.differences.length, 50);
  assert.equal(summarize([...legacy].reverse(), [...next].reverse()).digest, result.digest);
  next[115].evidence.stock++;
  assert.notEqual(summarize(legacy, next).digest, result.digest);
  const scoped = summarize(legacy, []);
  assert.equal(scoped.scopeOnlyLegacy, 116);
  assert.equal(scoped.equal, false);
});
