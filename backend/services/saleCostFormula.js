'use strict';

/**
 * Pure margin & GST calculation engine for Complete Mapped View.
 *
 * Modes (configured per seller in Margins tab — applies to Purchase Margin only;
 * Sale Margin always uses manual price-range slabs):
 *   - MANUAL: match seller's latest SUBMITTED purchase price-range slab on Channel Price.
 *             RUPEE   : withTaxAmount = ChannelPrice - marginValue
 *             PERCENT : withTaxAmount = ChannelPrice * (100 - marginValue) / 100
 *   - TP    : sheet-derived mode for Purchase Margin only — no manual purchase slabs;
 *             uses PurchaseMarginPct directly from the uploaded cost sheet row:
 *             withTaxAmount = ChannelPrice * (100 - purchaseMarginPct) / 100
 *
 * Step 2 — Match active GST tax slab on Step 1 `withTaxAmount` (GST-inclusive extraction):
 *   - If a slab matches : taxAmt = withTaxAmount * (taxPct / (100 + taxPct)),
 *                         baseAmount (ex-GST) = withTaxAmount - taxAmt,
 *                         finalAmount (with tax) = withTaxAmount
 *   - If no slab matches: GST is not applicable (taxPct = 0, taxAmt = 0,
 *                         baseAmount = withTaxAmount, finalAmount = withTaxAmount)
 *
 * Differences (all ex-GST):
 *   - calcMarginDiff          = calcSaleBase - calcPurchaseBase
 *   - calcPurchaseVsFinalDiff = calcPurchaseBase - purchaseCost
 *   - calcSaleVsFinalDiff     = calcSaleBase - saleCost
 *   - calcSaleBaseMinusPo     = calcSaleBase - poCostPrice
 *   - calcSaleBaseMinusDf     = calcSaleBase - dfCostPrice
 */

const round2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const toFinite = value => {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
};

const EMPTY_STAGE = Object.freeze({
  matched: false,
  metricType: null,
  marginValue: null,
  baseAmount: null,
  taxApplicable: false,
  taxSlabName: null,
  taxPct: null,
  taxAmt: null,
  finalAmount: null,
});

function findMatchingSlab(slabs, price) {
  if (!Array.isArray(slabs) || slabs.length === 0 || price === null) return null;
  for (const slab of slabs) {
    const from = Number(slab.fromPrice);
    const to = Number(slab.toPrice);
    if (Number.isFinite(from) && Number.isFinite(to) && price >= from && price <= to) {
      return slab;
    }
  }
  return null;
}

function finalizeStage(cp, metricType, marginValue, taxSlabs) {
  let withTaxAmount;
  if (metricType === 'RUPEE') {
    withTaxAmount = round2(cp - marginValue);
  } else if (metricType === 'PERCENT') {
    withTaxAmount = round2(cp * (100 - marginValue) / 100);
  } else {
    return { ...EMPTY_STAGE };
  }

  const taxSlab = findMatchingSlab(taxSlabs, withTaxAmount);
  const taxApplicable = Boolean(taxSlab);
  const taxPct = taxSlab ? round2(toFinite(taxSlab.taxPct) ?? 0) : 0;
  const taxAmt = taxApplicable ? round2(withTaxAmount * (taxPct / (100 + taxPct))) : 0;
  const baseAmount = round2(withTaxAmount - taxAmt);

  return {
    matched: true,
    metricType,
    marginValue,
    baseAmount,
    taxApplicable,
    taxSlabName: taxSlab?.name || null,
    taxPct,
    taxAmt,
    finalAmount: withTaxAmount,
  };
}

function computeOneStage(channelPrice, stageSlabs, taxSlabs) {
  const cp = toFinite(channelPrice);
  if (cp === null) return { ...EMPTY_STAGE };

  const marginSlab = findMatchingSlab(stageSlabs, cp);
  if (!marginSlab) return { ...EMPTY_STAGE };

  const metricType = String(marginSlab.metricType || '').toUpperCase();
  const marginValue = toFinite(marginSlab.marginValue);
  if (marginValue === null) return { ...EMPTY_STAGE };

  return finalizeStage(cp, metricType, marginValue, taxSlabs);
}

function computeTpStage(channelPrice, sheetMarginPct, taxSlabs) {
  const cp = toFinite(channelPrice);
  const pct = toFinite(sheetMarginPct);
  if (cp === null || pct === null) return { ...EMPTY_STAGE };
  return finalizeStage(cp, 'PERCENT', pct, taxSlabs);
}

function diffOrNull(a, b) {
  const na = toFinite(a);
  const nb = toFinite(b);
  if (na === null || nb === null) return null;
  return round2(na - nb);
}

function calculateRowMargins({
  channelPrice,
  purchaseCost = null,
  saleCost = null,
  purchaseMarginPct = null,
  saleMarginPct = null,
  poCostPrice = null,
  dfCostPrice = null,
  marginRule,
  taxSlabs,
}) {
  const ruleType = marginRule ? (String(marginRule.ruleType || '').toUpperCase() === 'TP' ? 'TP' : 'MANUAL') : null;
  const purchase = ruleType === 'TP'
    ? computeTpStage(channelPrice, purchaseMarginPct, taxSlabs)
    : computeOneStage(channelPrice, marginRule?.purchaseSlabs, taxSlabs);
  const sale = computeOneStage(channelPrice, marginRule?.saleSlabs, taxSlabs);

  return {
    calcMarginRuleId: marginRule?.id || null,
    calcMarginRuleType: ruleType,

    calcPurchaseMatched: purchase.matched,
    calcPurchaseMetricType: purchase.metricType,
    calcPurchaseMarginValue: purchase.marginValue,
    calcPurchaseBase: purchase.baseAmount,
    calcPurchaseTaxApplicable: purchase.taxApplicable,
    calcPurchaseTaxSlabName: purchase.taxSlabName,
    calcPurchaseTaxPct: purchase.taxPct,
    calcPurchaseTaxAmt: purchase.taxAmt,
    calcPurchaseWithTax: purchase.finalAmount,

    calcSaleMatched: sale.matched,
    calcSaleMetricType: sale.metricType,
    calcSaleMarginValue: sale.marginValue,
    calcSaleBase: sale.baseAmount,
    calcSaleTaxApplicable: sale.taxApplicable,
    calcSaleTaxSlabName: sale.taxSlabName,
    calcSaleTaxPct: sale.taxPct,
    calcSaleTaxAmt: sale.taxAmt,
    calcSaleWithTax: sale.finalAmount,

    calcMarginDiff: diffOrNull(sale.baseAmount, purchase.baseAmount),
    calcPurchaseVsFinalDiff: diffOrNull(purchase.baseAmount, purchaseCost),
    calcSaleVsFinalDiff: diffOrNull(sale.baseAmount, saleCost),

    calcSaleBaseMinusPo: diffOrNull(sale.baseAmount, poCostPrice),
    calcSaleBaseMinusDf: diffOrNull(sale.baseAmount, dfCostPrice),
  };
}

module.exports = {
  round2,
  findMatchingSlab,
  computeOneStage,
  computeTpStage,
  calculateRowMargins,
};
