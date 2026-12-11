'use strict';

// Migration 129 enforces the scope, INR and integer-paise constraints. R7
// imports accounting evidence against an immutable, reviewed policy version.
// Several versions can hold prices for the same product at the same time.
const fields = {
  approvedPaise: { type: 'number', label: 'Approved price (INR paise)' },
  currency: { type: 'enum', label: 'Approved currency', values: ['INR'] },
  taxBasis: { type: 'enum', label: 'Tax basis', values: ['INCLUSIVE', 'EXCLUSIVE'] },
  unitBasis: { type: 'enum', label: 'Unit basis', values: ['EACH', 'PACK'] },
  approvedVersion: { type: 'text', label: 'Accounting price list version' },
  effectiveOn: { type: 'text', label: 'Price effective date (India, YYYY-MM-DD)' },
  importedOn: { type: 'text', label: 'Baseline import date (India, YYYY-MM-DD)' },
};

const query = `
, pricingBounds AS (
  SELECT DATEADD(minute, -330, DATEADD(day, 1, CONVERT(datetime2, @asOfDate))) AS endUtc,
         DATEADD(minute, -330, DATEADD(day, -@maxAgeDays, CONVERT(datetime2, @asOfDate))) AS oldestUtc,
         SYSUTCDATETIME() AS nowUtc
)
SELECT e.catalogId,b.Id AS approvedBaselineId,
       CONVERT(decimal(12,0), b.ApprovedPaise) AS approvedPaise,
       b.Currency AS currency, b.TaxBasis AS taxBasis, b.UnitBasis AS unitBasis,
       b.ApprovedVersion AS approvedVersion,
       CONVERT(char(10), DATEADD(minute, 330, b.EffectiveAtUtc), 23) AS effectiveOn,
       CONVERT(char(10), DATEADD(minute, 330, b.CreatedAtUtc), 23) AS importedOn
FROM eligible e
CROSS JOIN pricingBounds cutoff
JOIN dbo.PemsR7AspPolicies p ON p.VersionId = @baselineVersionId
CROSS APPLY (
  SELECT TOP (1) price.*
  FROM dbo.PemsR7ApprovedBaselines price
  WHERE price.VersionId = p.VersionId
    AND price.SellerId = e.sellerId AND price.CatalogId = e.catalogId
    AND price.AsinCode = e.asin AND price.Marketplace = 'amazon.in'
    AND price.EffectiveAtUtc >= cutoff.oldestUtc AND price.EffectiveAtUtc < cutoff.endUtc
    AND price.CreatedAtUtc < cutoff.endUtc
    AND price.EffectiveAtUtc <= cutoff.nowUtc AND price.CreatedAtUtc <= cutoff.nowUtc
  ORDER BY price.EffectiveAtUtc DESC
) b
WHERE JSON_VALUE(p.ConfigJson, '$.baselineSource') = 'ACCOUNTING_CENTRAL'
  AND b.Currency = 'INR' AND b.Currency = JSON_VALUE(p.ConfigJson, '$.currency')
  AND b.TaxBasis = JSON_VALUE(p.ConfigJson, '$.taxBasis')
  AND b.UnitBasis = JSON_VALUE(p.ConfigJson, '$.unitBasis')`;

module.exports = {
  key: 'ACCOUNTING_PRICING',
  label: 'Accounting Central approved pricing',
  capabilities: ['tasks_view', 'tasks_manage'],
  temporal: 'snapshot',
  description: 'Requires baselineVersionId, the R7 ASP template version ID. Reads the latest effective approved INR price imported by the requested India date. Age is measured from the effective date. Evidence comes from reviewed imports.',
  fields,
  query,
};
