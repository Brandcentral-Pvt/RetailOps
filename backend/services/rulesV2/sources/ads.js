'use strict';

const { dailyMetrics } = require('./dailyMetrics');

const totals = {
  Spend: { column: 'AdSpend', label: 'Ad spend (INR)' },
  Sales: { column: 'AdSales', label: 'Ad-attributed sales (INR)' },
  TotalSales: { column: 'TotalSales', label: 'Total sales (INR)' },
  Orders: { column: 'Orders', label: 'Ad orders' },
  Conversions: { column: 'Conversions', label: 'Ad conversions' },
  Clicks: { column: 'Clicks', label: 'Ad clicks' },
  Impressions: { column: 'Impressions', label: 'Ad impressions' }
};

// These are ratios of complete period totals, using the definitions from
// adsCanonicalMetrics. Raw per-day percentages must never be averaged.
const ratios = {
  AcosPct: { label: 'Advertising cost of sales (%)', numerator: 'Spend', denominator: 'Sales', factor: 100 },
  TacosPct: { label: 'Total advertising cost of sales (%)', numerator: 'Spend', denominator: 'TotalSales', factor: 100 },
  Roas: { label: 'Return on ad spend', numerator: 'Sales', denominator: 'Spend', factor: 1 },
  CtrPct: { label: 'Click-through rate (%)', numerator: 'Clicks', denominator: 'Impressions', factor: 100 },
  CvrPct: { label: 'Conversion rate (%)', numerator: 'Conversions', denominator: 'Clicks', factor: 100 },
  Cpc: { label: 'Cost per click (INR)', numerator: 'Spend', denominator: 'Clicks', factor: 1 },
  CostPerOrder: { label: 'Ad cost per order (INR)', numerator: 'Spend', denominator: 'Orders', factor: 1 }
};

const facts = `
, metricFacts AS (
  SELECT k.sellerId, k.asin, p.[Date] AS reportDate,
    ${Object.entries(totals).map(([name, { column }]) => `p.[${column}] AS [${name}]`).join(', ')}
  FROM dbo.AdsProductDailyFacts p
  JOIN metricKeys k ON k.sellerId = p.SellerId AND k.asin = p.Asin
  WHERE p.ReportType = 'daily' AND p.Marketplace = 'amazon.in' AND p.Currency = 'INR'
    AND p.[Date] >= COALESCE(@previousStartDate, @startDate) AND p.[Date] <= @endDate
)`;

module.exports = {
  key: 'AMAZON_ADS',
  label: 'Amazon Ads',
  capabilities: ['adsreport_view'],
  temporal: 'window',
  description: 'Canonical Amazon.in daily product ads in INR by seller and ASIN, shared across catalog SKUs for that ASIN. Totals require one populated row per day and use the currently stored report revisions. Ratios use complete period totals and positive denominators. Percentage change requires a complete, nonzero prior baseline.',
  ...dailyMetrics({ prefix: 'ads', totals, ratios, facts })
};
