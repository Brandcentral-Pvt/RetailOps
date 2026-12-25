'use strict';

const { round2, findMatchingSlab, computeOneStage, computeTpStage, calculateRowMargins } = require('../../services/saleCostFormula');

describe('saleCostFormula', () => {
  const taxSlabs = [
    { name: 'GST 5%', fromPrice: 0, toPrice: 1000, taxPct: 5 },
    { name: 'GST 12%', fromPrice: 1000.01, toPrice: 5000, taxPct: 12 },
  ];

  test('round2 handles floating-point edges cleanly', () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(809.57 * (5 / 105))).toBe(38.55);
  });

  test('findMatchingSlab uses inclusive bounds and handles missing/empty lists', () => {
    expect(findMatchingSlab(taxSlabs, 1000).name).toBe('GST 5%');
    expect(findMatchingSlab(taxSlabs, 1000.01).name).toBe('GST 12%');
    expect(findMatchingSlab(taxSlabs, 5000.01)).toBeNull();
    expect(findMatchingSlab([], 500)).toBeNull();
    expect(findMatchingSlab(taxSlabs, null)).toBeNull();
  });

  test('PERCENT margin + GST-inclusive extraction on live B0H2FBBBJV numbers (1109, 27% -> 809.57, 5% -> GST 38.55, ex-GST 771.02)', () => {
    const res = computeOneStage(
      1109,
      [{ fromPrice: 500, toPrice: 2000, metricType: 'PERCENT', marginValue: 27 }],
      taxSlabs
    );
    expect(res).toEqual({
      matched: true,
      metricType: 'PERCENT',
      marginValue: 27,
      baseAmount: 771.02,
      taxApplicable: true,
      taxSlabName: 'GST 5%',
      taxPct: 5,
      taxAmt: 38.55,
      finalAmount: 809.57,
    });
  });

  test('matches GST slab on post-margin with-tax amount, NOT raw ChannelPrice', () => {
    const res = computeOneStage(
      1200,
      [{ fromPrice: 0, toPrice: 2000, metricType: 'RUPEE', marginValue: 250 }],
      taxSlabs
    );
    expect(res.finalAmount).toBe(950);
    expect(res.taxPct).toBe(5);
    expect(res.taxAmt).toBe(45.24);
    expect(res.baseAmount).toBe(904.76);
  });

  test('treats GST as not applicable (0%) when no tax slab matches post-margin with-tax amount', () => {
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

  test('computeTpStage derives margin from sheet % and extracts GST', () => {
    const res = computeTpStage(899, 53.17, taxSlabs);
    expect(res).toEqual({
      matched: true,
      metricType: 'PERCENT',
      marginValue: 53.17,
      finalAmount: 421,
      taxApplicable: true,
      taxSlabName: 'GST 5%',
      taxPct: 5,
      taxAmt: 20.05,
      baseAmount: 400.95,
    });
    expect(computeTpStage(899, null, taxSlabs).matched).toBe(false);
  });

  test('calculateRowMargins uses ex-GST values for all diffs and omits calcPurchaseBaseMinusPo/Df', () => {
    const unmatched = calculateRowMargins({
      channelPrice: 1109,
      purchaseCost: 666.67,
      saleCost: 771.02,
      marginRule: null,
      taxSlabs,
    });
    expect(unmatched.calcMarginRuleType).toBeNull();
    expect(unmatched.calcPurchaseMatched).toBe(false);
    expect(unmatched.calcSaleMatched).toBe(false);
    expect(unmatched.calcMarginDiff).toBeNull();
    expect(unmatched.calcPurchaseVsFinalDiff).toBeNull();
    expect(unmatched.calcSaleVsFinalDiff).toBeNull();

    const matched = calculateRowMargins({
      channelPrice: 1109,
      purchaseCost: 660,
      saleCost: 771.02,
      poCostPrice: 700,
      dfCostPrice: 680,
      marginRule: {
        id: 'mr1',
        ruleType: 'MANUAL',
        purchaseSlabs: [{ fromPrice: 0, toPrice: 2000, metricType: 'RUPEE', marginValue: 409 }], // withTax 700 -> GST 33.33, ex-GST 666.67
        saleSlabs: [{ fromPrice: 0, toPrice: 2000, metricType: 'PERCENT', marginValue: 27 }], // withTax 809.57 -> GST 38.55, ex-GST 771.02
      },
      taxSlabs,
    });
    expect(matched.calcMarginRuleId).toBe('mr1');
    expect(matched.calcMarginRuleType).toBe('MANUAL');
    expect(matched.calcPurchaseBase).toBe(666.67);
    expect(matched.calcSaleBase).toBe(771.02);
    expect(matched.calcMarginDiff).toBe(104.35); // 771.02 - 666.67 (ex-GST)
    expect(matched.calcPurchaseVsFinalDiff).toBe(6.67); // 666.67 - 660 (ex-GST vs purchaseCost)
    expect(matched.calcSaleVsFinalDiff).toBe(0); // 771.02 - 771.02 (ex-GST vs saleCost)
    expect(matched.calcSaleBaseMinusPo).toBe(71.02);
    expect(matched.calcSaleBaseMinusDf).toBe(91.02);
    expect(matched).not.toHaveProperty('calcPurchaseBaseMinusPo');
    expect(matched).not.toHaveProperty('calcPurchaseBaseMinusDf');
  });

  test('TP rule auto-uses uploaded sheet purchaseMarginPct for Purchase only; Sale still uses manual saleSlabs', () => {
    const row = calculateRowMargins({
      channelPrice: 899,
      purchaseCost: 400.95,
      saleCost: 625.02,
      purchaseMarginPct: 53.17,
      saleMarginPct: 10, // ignored in TP mode — Sale must use manual saleSlabs below
      poCostPrice: 625.02,
      dfCostPrice: 625.02,
      marginRule: {
        id: 'tp1',
        ruleType: 'TP',
        purchaseSlabs: [],
        saleSlabs: [{ fromPrice: 0, toPrice: 2000, metricType: 'PERCENT', marginValue: 27 }],
      },
      taxSlabs,
    });
    expect(row.calcMarginRuleType).toBe('TP');
    expect(row.calcPurchaseWithTax).toBe(421);
    expect(row.calcPurchaseTaxAmt).toBe(20.05);
    expect(row.calcPurchaseBase).toBe(400.95);
    expect(row.calcSaleMarginValue).toBe(27);
    expect(row.calcSaleWithTax).toBe(656.27);
    expect(row.calcSaleTaxAmt).toBe(31.25);
    expect(row.calcSaleBase).toBe(625.02);
    expect(row.calcMarginDiff).toBe(224.07);
    expect(row.calcPurchaseVsFinalDiff).toBe(0);
    expect(row.calcSaleVsFinalDiff).toBe(0);
    expect(row.calcSaleBaseMinusPo).toBe(0);
    expect(row.calcSaleBaseMinusDf).toBe(0);

    // If a TP rule has no manual saleSlabs yet, Sale remains unmatched
    const withoutSaleSlabs = calculateRowMargins({
      channelPrice: 899,
      purchaseMarginPct: 53.17,
      saleMarginPct: 27,
      marginRule: { id: 'tp2', ruleType: 'TP', purchaseSlabs: [], saleSlabs: [] },
      taxSlabs,
    });
    expect(withoutSaleSlabs.calcPurchaseMatched).toBe(true);
    expect(withoutSaleSlabs.calcSaleMatched).toBe(false);
  });
});
