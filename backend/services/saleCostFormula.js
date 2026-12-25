'use strict';

/**
 * Pure margin & GST calculation engine for Complete Mapped View.
 *
 * Formulas (per user specification):
 *   Step 1 — Match margin slab on Channel Price (inclusive range [fromPrice, toPrice]):
 *     - RUPEE   : withTaxAmount = ChannelPrice - marginValue
 *     - PERCENT : withTaxAmount = ChannelPrice * (100 - marginValue) / 100
 *
 *   Step 2 — Match active GST tax slab on Step 1 `withTaxAmount` (GST-inclusive extraction):
 *     - If a slab matches : taxAmt = withTaxAmount * (taxPct / (100 + taxPct)),
 *                           baseAmount (ex-GST) = withTaxAmount - taxAmt,
 *                           finalAmount (with tax) = withTaxAmount
 *     - If no slab matches: GST is not applicable (taxPct = 0, taxAmt = 0,
 *                           baseAmount = withTaxAmount, finalAmount = withTaxAmount)
 *
 *   Differences:
 *     - calcMarginDiff          = calcSaleWithTax - calcPurchaseWithTax
 *     - calcPurchaseVsFinalDiff = calcPurchaseWithTax - FinalPurchaseCost
 *     - calcSaleVsFinalDiff     = calcSaleWithTax - FinalSaleCost
 *     - calcSaleBaseMinusPo     = calcSaleBase - poCostPrice
 *     - calcSaleBaseMinusDf     = calcSaleBase - dfCostPrice
 *     - calcPurchaseBaseMinusPo = calcPurchaseBase - poCostPrice
 *     - calcPurchaseBaseMinusDf = calcPurchaseBase - dfCostPrice
 */

const round2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const toFinite = value => {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
};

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

function computeOneStage(channelPrice, stageSlabs, taxSlabs) {
  const cp = toFinite(channelPrice);
  const empty = {
    matched: false,
    metricType: null,
    marginValue: null,
    baseAmount: null,
    taxApplicable: false,
    taxSlabName: null,
    taxPct: null,
    taxAmt: null,
    finalAmount: null,
  };
  if (cp === null) return empty;

  const marginSlab = findMatchingSlab(stageSlabs, cp);
  if (!marginSlab) return empty;

  const metricType = String(marginSlab.metricType || '').toUpperCase();
  const marginValue = toFinite(marginSlab.marginValue);
  if (marginValue === null) return empty;

  let withTaxAmount;
  if (metricType === 'RUPEE') {
    withTaxAmount = round2(cp - marginValue);
  } else if (metricType === 'PERCENT') {
    withTaxAmount = round2(cp * (100 - marginValue) / 100);
  } else {
    return empty;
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

function diffOrNull(a, b) {
  const na = toFinite(a);
  const nb = toFinite(b);
  if (na === null || nb === null) return null;
  return round2(na - nb);
}

function calculateRowMargins({
  channelPrice,
  finalPurchaseCost,
  finalSaleCost,
  poCostPrice = null,
  dfCostPrice = null,
  marginRule,
  taxSlabs,
}) {
  const purchase = computeOneStage(channelPrice, marginRule?.purchaseSlabs, taxSlabs);
  const sale = computeOneStage(channelPrice, marginRule?.saleSlabs, taxSlabs);

  return {
    calcMarginRuleId: marginRule?.id || null,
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

    calcMarginDiff: diffOrNull(sale.finalAmount, purchase.finalAmount),
    calcPurchaseVsFinalDiff: diffOrNull(purchase.finalAmount, finalPurchaseCost),
    calcSaleVsFinalDiff: diffOrNull(sale.finalAmount, finalSaleCost),

    calcSaleBaseMinusPo: diffOrNull(sale.baseAmount, poCostPrice),
    calcSaleBaseMinusDf: diffOrNull(sale.baseAmount, dfCostPrice),
    calcPurchaseBaseMinusPo: diffOrNull(purchase.baseAmount, poCostPrice),
    calcPurchaseBaseMinusDf: diffOrNull(purchase.baseAmount, dfCostPrice),
  };
}

module.exports = {
  round2,
  findMatchingSlab,
  computeOneStage,
  calculateRowMargins,
};
