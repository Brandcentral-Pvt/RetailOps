'use strict';

const { dailyMetrics } = require('./dailyMetrics');

const totals = {
  OrderedRevenue: { label: 'Ordered revenue (INR)' },
  OrderedUnits: { label: 'Ordered units' },
  ShippedRevenue: { label: 'Shipped revenue (INR)' },
  ShippedCOGS: { label: 'Shipped cost of goods (INR)' },
  ShippedUnits: { label: 'Shipped units' },
  CustomerReturns: { label: 'Customer returns' }
};

// Unassigned legacy facts can only inherit an ASIN's owner when the entire
// catalog agrees, including inactive or unselected sellers. Stored ownership
// is authoritative and cannot follow the ASIN to a different seller.
const ratios = {
  OrderedRevenuePerUnit: { label: 'Ordered revenue per unit (INR)', numerator: 'OrderedRevenue', denominator: 'OrderedUnits', factor: 1 },
  ShippedRevenuePerUnit: { label: 'Shipped revenue per unit (INR)', numerator: 'ShippedRevenue', denominator: 'ShippedUnits', factor: 1 },
  ReturnsToShippedUnitsPct: { label: 'Customer returns / shipped units in period (%)', numerator: 'CustomerReturns', denominator: 'ShippedUnits', factor: 100 },
};

const facts = `
, gmsUniqueOwners AS (
  SELECT k.asin, MAX(c.SellerId) AS sellerId
  FROM (SELECT DISTINCT asin FROM metricKeys) k
  JOIN dbo.Asins c ON UPPER(LTRIM(RTRIM(c.AsinCode))) = k.asin
  GROUP BY k.asin
  HAVING COUNT(DISTINCT c.SellerId) = 1
    AND COUNT_BIG(NULLIF(LTRIM(RTRIM(c.SellerId)), '')) = COUNT_BIG(*)
), metricFacts AS (
  SELECT k.sellerId, k.asin, CONVERT(date, g.[Date]) AS reportDate,
    g.OrderedRevenue, g.OrderedUnits, g.ShippedRevenue, g.ShippedCOGS, g.ShippedUnits, g.CustomerReturns
  FROM dbo.GmsDailyPerformance g
  JOIN metricKeys k ON k.asin = UPPER(LTRIM(RTRIM(g.Asin)))
  LEFT JOIN gmsUniqueOwners owner ON owner.asin = k.asin
  WHERE (g.SellerId = k.sellerId OR (g.SellerId IS NULL AND owner.sellerId = k.sellerId))
    AND LOWER(LTRIM(RTRIM(g.StoreCode))) IN ('in', 'india', 'amazon.in', 'amazon_in', 'amazon india')
    AND g.[Date] >= COALESCE(@previousStartDate, @startDate)
    AND g.[Date] < DATEADD(day, 1, @endDate)
)`;

module.exports = {
  key: 'GMS_SALES',
  label: 'GMS sales',
  capabilities: ['gms_tracker_view'],
  temporal: 'window',
  description: 'India GMS reports by seller and ASIN. Catalog SKUs under the same seller and ASIN share the metrics. Totals require exactly one stored value per day. GMS import policy records blank numeric spreadsheet cells as zero. Historical windows reflect the currently stored report revisions. Percentage change requires a complete, nonzero prior baseline.',
  ...dailyMetrics({ prefix: 'gms', totals, ratios, facts })
};
