'use strict';

const { round2, findMatchingSlab, computeOneStage, calculateRowMargins } = require('../../services/saleCostFormula');

describe('saleCostFormula', () => {
  const taxSlabs = [
    { name: 'GST 5%', fromPrice: 0, toPrice: 1000, taxPct: 5 },
    { name: 'GST 12%', fromPrice: 1000.01, toPrice: 5000, taxPct: 12 },
  ];

  test('round2 handles floating-point edges cleanly', () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(809.57 * 5 / 100)).toBe(40.48);
  });

  test('findMatchingSlab uses inclusive bounds and handles missing/empty lists', () => {
    expect(findMatchingSlab(taxSlabs, 1000).name).toBe('GST 5%');
    expect(findMatchingSlab(taxSlabs, 1000.01).name).toBe('GST 12%');
    expect(findMatchingSlab(taxSlabs, 5000.01)).toBeNull();
    expect(findMatchingSlab([], 500)).toBeNull();
    expect(findMatchingSlab(taxSlabs, null)).toBeNull();
  });

  test('PERCENT margin + Option A GST on live B0H2FBBBJV numbers (1109, 27% -> 809.57, +5% -> 850.05)', () => {
    const res = computeOneStage(
      1109,
      [{ fromPrice: 500, toPrice: 2000, metricType: 'PERCENT', marginValue: 27 }],
      taxSlabs
    );
    expect(res).toEqual({
      matched: true,
      metricType: 'PERCENT',
      marginValue: 27,
      baseAmount: 809.57,
      taxApplicable: true,
      taxSlabName: 'GST 5%',
      taxPct: 5,
      taxAmt: 40.48,
      finalAmount: 850.05,
    });
  });

  test('matches GST slab on post-margin amount, NOT raw ChannelPrice', () => {
    // ChannelPrice 1200 would hit GST 12%, but after subtracting ₹250 margin -> 950 hits GST 5%
    const res = computeOneStage(
      1200,
      [{ fromPrice: 0, toPrice: 2000, metricType: 'RUPEE', marginValue: 250 }],
      taxSlabs
    );
    expect(res.baseAmount).toBe(950);
    expect(res.taxPct).toBe(5);
    expect(res.taxAmt).toBe(47.5);
    expect(res.finalAmount).toBe(997.5);
  });

  test('treats GST as not applicable (0%) when no tax slab matches post-margin amount', () => {
    const res = computeOneStage(
      10000,
      [{ fromPrice: 0, toPrice: 20000, metricType: 'RUPEE', marginValue: 1000 }],
      taxSlabs
    );
    expect(res.matched).toBe(true);
    expect(res.baseAmount).toBe(9000);
    expect(res.taxApplicable).toBe(false);
    expect(res.taxSlabName).toBeNull();
    expect(res.taxPct).toBe(0);
    expect(res.taxAmt).toBe(0);
    expect(res.finalAmount).toBe(9000);
  });

  test('calculateRowMargins returns nulls when no margin rule matches and computes all 3 diffs when matched', () => {
    const unmatched = calculateRowMargins({
      channelPrice: 1109,
      finalPurchaseCost: 700,
      finalSaleCost: 809.57,
      marginRule: null,
      taxSlabs,
    });
    expect(unmatched.calcPurchaseMatched).toBe(false);
    expect(unmatched.calcSaleMatched).toBe(false);
    expect(unmatched.calcMarginDiff).toBeNull();
    expect(unmatched.calcPurchaseVsFinalDiff).toBeNull();
    expect(unmatched.calcSaleVsFinalDiff).toBeNull();

    const matched = calculateRowMargins({
      channelPrice: 1109,
      finalPurchaseCost: 700,
      finalSaleCost: 809.57,
      marginRule: {
        id: 'mr1',
        purchaseSlabs: [{ fromPrice: 0, toPrice: 2000, metricType: 'RUPEE', marginValue: 409 }], // base 700 -> +5% = 735
        saleSlabs: [{ fromPrice: 0, toPrice: 2000, metricType: 'PERCENT', marginValue: 27 }], // base 809.57 -> +5% = 850.05
      },
      taxSlabs,
    });
    expect(matched.calcMarginRuleId).toBe('mr1');
    expect(matched.calcPurchaseWithTax).toBe(735);
    expect(matched.calcSaleWithTax).toBe(850.05);
    expect(matched.calcMarginDiff).toBe(115.05);
    expect(matched.calcPurchaseVsFinalDiff).toBe(35);
    expect(matched.calcSaleVsFinalDiff).toBe(40.48);
  });
});
