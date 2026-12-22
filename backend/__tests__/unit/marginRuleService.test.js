'use strict';

const XLSX = require('xlsx');
const { _internal } = require('../../services/marginRuleService');

const { validateSlabs, normalizeStage, normalizeMetric, parseMarginBulkRows, buildMarginTemplateBuffer } = _internal;

describe('marginRuleService helpers', () => {
  test('validateSlabs accepts non-overlapping RUPEE and PERCENT slabs and sorts them', () => {
    const out = validateSlabs([
      { fromPrice: 501, toPrice: 1000, metricType: 'PERCENT', marginValue: 12.5 },
      { fromPrice: 0, toPrice: 500, metricType: 'rupee', marginValue: '50' },
    ], 'Purchase margin');

    expect(out).toEqual([
      { fromPrice: 0, toPrice: 500, metricType: 'RUPEE', marginValue: 50, sortOrder: 0 },
      { fromPrice: 501, toPrice: 1000, metricType: 'PERCENT', marginValue: 12.5, sortOrder: 1 },
    ]);
  });

  test('validateSlabs rejects overlapping ranges, reversed bounds, empty list, and both metrics together', () => {
    expect(() => validateSlabs([], 'Purchase margin')).toThrow(/at least one/i);
    expect(() => validateSlabs([
      { fromPrice: 0, toPrice: 500, metricType: 'RUPEE', marginValue: 20 },
      { fromPrice: 500, toPrice: 1000, metricType: 'PERCENT', marginValue: 10 },
    ], 'Purchase margin')).toThrow(/overlap/i);
    expect(() => validateSlabs([
      { fromPrice: 600, toPrice: 500, metricType: 'RUPEE', marginValue: 20 },
    ], 'Sale margin')).toThrow(/greater than or equal/i);
    expect(() => validateSlabs([
      { fromPrice: 0, toPrice: 500, metricType: 'RUPEE', marginValue: 20, rupeeValue: 20, percentValue: 5 },
    ], 'Sale margin')).toThrow(/either rupee or %/i);
    expect(() => validateSlabs([
      { fromPrice: 0, toPrice: 500, metricType: 'BOTH', marginValue: 10 },
    ], 'Sale margin')).toThrow(/RUPEE or PERCENT/i);
  });

  test('normalizeStage and normalizeMetric recognise common aliases', () => {
    expect(normalizeStage('purchase margin')).toBe('PURCHASE');
    expect(normalizeStage('Sale')).toBe('SALE');
    expect(normalizeMetric('₹')).toBe('RUPEE');
    expect(normalizeMetric('Rs.')).toBe('RUPEE');
    expect(normalizeMetric('%')).toBe('PERCENT');
    expect(normalizeMetric('pct')).toBe('PERCENT');
  });

  test('buildMarginTemplateBuffer produces Margins and Instructions sheets with expected headers', () => {
    const buffer = buildMarginTemplateBuffer('BrandCentral');
    const wb = XLSX.read(buffer, { type: 'buffer' });
    expect(wb.SheetNames).toEqual(['Margins', 'Instructions']);
    const rows = XLSX.utils.sheet_to_json(wb.Sheets.Margins);
    expect(rows.length).toBe(4);
    expect(rows[0]).toEqual({
      'Seller Name': 'BrandCentral',
      'Margin Stage': 'PURCHASE',
      'From Price': 0,
      'To Price': 500,
      Metric: 'RUPEE',
      Value: 50,
    });
    expect(rows[3].Metric).toBe('PERCENT');
  });

  test('parseMarginBulkRows groups by seller/stage and rejects rows with both rupee and %', () => {
    const sellersByKey = new Map([['acme', { id: 's1', name: 'Acme' }]]);
    const { groups, errors, skipped } = parseMarginBulkRows([
      { 'Seller Name': 'Acme', 'Margin Stage': 'PURCHASE', 'From Price': 0, 'To Price': 500, Metric: 'RUPEE', Value: 40 },
      { 'Seller Name': 'Acme', 'Margin Stage': 'SALE', 'From Price': 0, 'To Price': 500, Metric: 'PERCENT', Value: 15 },
      { 'Seller Name': 'Acme', 'Margin Stage': 'SALE', 'From Price': 501, 'To Price': 900, 'Margin Rs': 20, 'Margin %': 10 },
      { 'Seller Name': 'Unknown', 'Margin Stage': 'PURCHASE', 'From Price': 0, 'To Price': 100, Metric: 'RUPEE', Value: 5 },
      { 'Seller Name': '', 'Margin Stage': '', 'From Price': '', 'To Price': '', Metric: '', Value: '' },
    ], sellersByKey);

    expect(skipped).toBe(1);
    expect(errors).toHaveLength(2);
    expect(errors[0].message).toMatch(/either rupee or %/i);
    expect(errors[1].message).toMatch(/not found/i);
    expect(groups.get('s1').stages.PURCHASE).toHaveLength(1);
    expect(groups.get('s1').stages.SALE).toHaveLength(1);
  });
});
