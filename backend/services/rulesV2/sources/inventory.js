'use strict';

const fields = {
  brandQuantity: { type: 'number', label: 'Brand Central recorded units', compareWith: ['vcQuantity'] },
  vcQuantity: { type: 'number', label: 'Vendor Central available units', compareWith: ['brandQuantity'] },
  matchStatus: {
    type: 'enum', label: 'Inventory reconciliation',
    values: ['MATCHED', 'QUANTITY_DIFF', 'BRAND_ONLY', 'VC_ONLY', 'IDENTITY_CONFLICT'],
  },
  reportDate: { type: 'text', label: 'Inventory report date (YYYY-MM-DD)' },
  reportRevision: { type: 'number', label: 'Published inventory revision' },
  reportAgeDays: { type: 'number', label: 'Inventory report age in days' },
};

const query = `
  , portfolio AS (
    SELECT DISTINCT sellerId FROM eligible
  ), publications AS (
    SELECT p.sellerId, d.Id, d.ReportDate, d.Revision
    FROM portfolio p CROSS APPLY (
      SELECT TOP (1) d.Id, d.ReportDate, d.Revision
      FROM dbo.DailyInventorySnapshots d
      WHERE d.SellerId = p.sellerId
        AND d.ReportDate <= @asOfDate AND DATEDIFF(day, d.ReportDate, @asOfDate) <= @maxAgeDays
        -- Next local midnight in UTC for Amazon India (UTC+05:30).
        AND d.PublishedAtUtc < DATEADD(minute, -330, DATEADD(day, 1, CONVERT(datetime2, @asOfDate)))
        AND d.PublishedAtUtc <= SYSUTCDATETIME()
      ORDER BY d.ReportDate DESC, d.Revision DESC
    ) d
  ), itemKeys AS (
    SELECT catalogId, sellerId,
      UPPER(LTRIM(RTRIM(asin))) COLLATE Latin1_General_100_BIN2 AS asinKey,
      NULLIF(LTRIM(RTRIM(sku)), '') COLLATE Latin1_General_100_BIN2 AS skuKey
    FROM eligible
  ), uniqueItems AS (
    SELECT MIN(catalogId) AS catalogId, sellerId, asinKey, skuKey FROM itemKeys
    WHERE skuKey IS NOT NULL
    GROUP BY sellerId, asinKey, skuKey HAVING COUNT_BIG(*) = 1
  )
  SELECT i.catalogId, CONVERT(char(10), d.ReportDate, 23) AS reportDate,
    d.Revision AS reportRevision, DATEDIFF(day, d.ReportDate, @asOfDate) AS reportAgeDays,
    MAX(r.MatchStatus) AS matchStatus,
    MAX(CASE WHEN r.MatchStatus <> 'IDENTITY_CONFLICT' AND r.BrandQuantity <= 9007199254740991 THEN r.BrandQuantity END) AS brandQuantity,
    MAX(CASE WHEN r.MatchStatus <> 'IDENTITY_CONFLICT' AND r.VcQuantity <= 9007199254740991 THEN r.VcQuantity END) AS vcQuantity
  FROM uniqueItems i JOIN publications d ON d.sellerId = i.sellerId
  JOIN dbo.DailyInventoryRows r ON r.SnapshotId = d.Id
    AND r.Asin = i.asinKey COLLATE Latin1_General_100_BIN2
    AND r.Sku = i.skuKey COLLATE Latin1_General_100_BIN2
  GROUP BY i.catalogId, d.ReportDate, d.Revision
  HAVING COUNT_BIG(*) = 1`;

module.exports = {
  key: 'PUBLISHED_INVENTORY', label: 'Published Brand Central and Vendor Central inventory',
  capabilities: ['inventoryreport_view'], temporal: 'snapshot', fields, query,
  description: 'Latest seller report published by the end of the selected India business day, within the allowed report age. Rows require a unique catalog match on seller, ASIN and case-sensitive SKU. A missing side or conflicting identity has unknown units.',
};
