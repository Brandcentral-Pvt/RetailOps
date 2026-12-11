'use strict';

const { invalid, forbidden } = require('./corePersistence');

const catalogPins = `
  SELECT p.AsinCode asin, a.Sku sku
  FROM dbo.PemsTaskCatalogItems p
  LEFT JOIN dbo.Asins a ON a.Id=p.CatalogId AND a.SellerId=p.SellerId AND a.AsinCode=p.AsinCode
  WHERE p.TaskInstanceId=@task AND p.SellerId=@seller AND p.Marketplace='amazon.in'`;
const performancePins = `
  SELECT JSON_VALUE(r.RowJson,'$.catalog.asin') asin, JSON_VALUE(r.RowJson,'$.catalog.sku') sku
  FROM dbo.PemsR12Rows r
  WHERE r.TaskInstanceId=@task AND r.SellerId=@seller AND r.Marketplace='amazon.in' AND r.SubjectKind='CATALOG'
    AND r.SnapshotId=(SELECT TOP(1) s.Id FROM dbo.PemsR12Snapshots s
      WHERE s.TaskInstanceId=@task ORDER BY s.TaskRevision DESC)`;
const purchaseOrderPins = `
  SELECT l.AsinCode asin, a.Sku sku
  FROM dbo.PemsR10TaskBindings b JOIN dbo.PemsR10Lines l ON l.Id=b.LineId
    AND l.SellerId=b.SellerId AND l.Marketplace=b.Marketplace
  LEFT JOIN dbo.Asins a ON a.Id=l.CatalogId AND a.SellerId=l.SellerId AND a.AsinCode=l.AsinCode
  WHERE b.TaskInstanceId=@task AND b.SellerId=@seller AND b.Marketplace='amazon.in'
  UNION ALL
  SELECT JSON_VALUE(f.RequestJson,'$.asin'), CAST(NULL AS nvarchar(255))
  FROM dbo.PemsR10FollowupBindings b JOIN dbo.PemsR10Followups f ON f.Id=b.FollowupId
  WHERE b.TaskInstanceId=@task AND f.SellerId=@seller AND f.Marketplace='amazon.in' AND f.RequestKind='MANUAL_PO'`;
const communicationPins = `
  SELECT p.AsinCode asin, a.Sku sku
  FROM dbo.PemsR8TaskBindings b JOIN dbo.PemsR8IssueLinks l
    ON l.SellerId=b.SellerId AND l.Marketplace=b.Marketplace
    AND ((l.CaseId=b.CaseId AND b.Kind='CASE') OR (l.ConversationId=b.ConversationId AND b.Kind='CONVERSATION'))
  JOIN dbo.PemsTaskCatalogItems p ON p.Id=l.LinkedItemId AND p.TaskInstanceId=l.LinkedTaskId
    AND p.SellerId=l.SellerId AND p.Marketplace=l.Marketplace
  LEFT JOIN dbo.Asins a ON a.Id=p.CatalogId AND a.SellerId=p.SellerId AND a.AsinCode=p.AsinCode
  WHERE b.TaskInstanceId=@task AND b.SellerId=@seller AND b.Marketplace='amazon.in'`;

const businessItemPins = `
  SELECT COALESCE(JSON_VALUE(b.AttributesJson,'$.asinCode'),a.AsinCode) asin,
    COALESCE(NULLIF(JSON_VALUE(b.AttributesJson,'$.sku'),N''),a.Sku) sku
  FROM dbo.PemsTaskBusinessItems b LEFT JOIN dbo.Asins a
    ON a.Id=JSON_VALUE(b.IdentityJson,'$.catalogId') AND a.SellerId=b.SellerId
  WHERE b.TaskInstanceId=@task AND b.SellerId=@seller AND b.Marketplace='amazon.in' AND b.Kind='CATALOG_ITEM'`;

const policies = new Map([
  ['OOS_REPLENISHMENT', { pins: catalogPins }],
  ['BUY_BOX_RECOVERY', { pins: catalogPins }],
  ['ASP_RECONCILIATION', { pins: catalogPins }],
  ['TOP_ASIN_MONITORING', { pins: performancePins }],
  ['GMS_ANALYSIS', { pins: performancePins }],
  ['PO_LIFECYCLE', { pins: purchaseOrderPins }],
  ['MANAGEMENT_REQUEST', { pins: businessItemPins, sellerWhenUnbound: true }],
  ['SUPPORT_CASES', { pins: communicationPins }],
  ['SELLER_COMMUNICATION', { pins: communicationPins, sellerWhenUnbound: true }],
  ['DF_ORDER_OPERATIONS', {}],
  ['GMS_DAILY_REPORT', {}],
]);

function available({ profile, portfolio, scope, definition }) {
  if (profile.profileKey === 'MANAGEMENT_REQUEST' && !definition?.activities?.some(a =>
      /\b(inventory|replenishment|out of stock)\b/i.test(a.title))) return false;
  return !scope && policies.has(profile.profileKey) && portfolio.some(s => s.MarketplaceSnapshot === 'amazon.in');
}

function dateInIndia(now) {
  return new Date(now.valueOf() + 330 * 60000).toISOString().slice(0, 10);
}

function parseQuery(raw, now = new Date()) {
  const allowed = ['mode', 'sellerId', 'asOfDate', 'page', 'search'];
  if (Object.keys(raw).some(k => !allowed.includes(k)) || Object.values(raw).some(v => typeof v !== 'string')) {
    throw invalid('Unexpected daily inventory query.');
  }
  const today = dateInIndia(now);
  const { mode = 'employee', sellerId, asOfDate = today, page = '1', search = '' } = raw;
  const parsed = new Date(asOfDate + 'T00:00:00Z');
  if (!['employee', 'review', 'management'].includes(mode) || !sellerId || sellerId.length > 50 ||
      !/^\d{4}-\d\d-\d\d$/.test(asOfDate) || !Number.isFinite(parsed.valueOf()) ||
      parsed.toISOString().slice(0, 10) !== asOfDate || asOfDate < '0001-01-01' || asOfDate > today ||
      !/^[1-9]\d{0,5}$/.test(page) || search.length > 100) {
    throw invalid('Choose a seller, a valid inventory date and page.');
  }
  return { mode, sellerId, asOfDate, page: Number(page), search: search.trim() };
}

async function read(tx, sql, context, query) {
  const { row, profile, portfolio } = context;
  const { sellerId, asOfDate, page, search } = query;
  if (!available(context) || !portfolio.some(s => s.Id === sellerId && s.MarketplaceSnapshot === 'amazon.in')) {
    throw forbidden();
  }
  const policy = policies.get(profile.profileKey);
  const pageSize = 25;
  const request = tx.request()
    .input('task', sql.VarChar(50), row.Id)
    .input('seller', sql.VarChar(50), sellerId)
    .input('asOfDate', sql.Date, asOfDate)
    .input('search', sql.NVarChar(100), search)
    .input('offset', sql.Int, (page - 1) * pageSize)
    .input('limit', sql.Int, pageSize);
  const result = await request.query(`
    DECLARE @batch varchar(36), @itemScope bit=0;
    SELECT TOP(1) @batch=Id FROM dbo.DailyInventorySnapshots
      WHERE SellerId=@seller AND ReportDate<=@asOfDate ORDER BY ReportDate DESC,Revision DESC;
    SELECT CONVERT(char(10),ReportDate,23) reportDate,Revision revision,PublishedAtUtc publishedAtUtc
      FROM dbo.DailyInventorySnapshots WHERE Id=@batch;
    CREATE TABLE #InventoryTaskPins (asin nvarchar(100) COLLATE Latin1_General_100_BIN2, sku nvarchar(255) COLLATE Latin1_General_100_BIN2);
    ${policy.pins ? `INSERT #InventoryTaskPins (asin,sku) SELECT DISTINCT UPPER(LTRIM(RTRIM(p.asin))),NULLIF(LTRIM(RTRIM(p.sku)),N'')
      FROM (${policy.pins}) p WHERE p.asin IS NOT NULL;
      SET @itemScope=${policy.sellerWhenUnbound ? 'CASE WHEN EXISTS(SELECT 1 FROM #InventoryTaskPins) THEN 1 ELSE 0 END' : '1'};` : ''}
    CREATE INDEX IX_InventoryTaskPins ON #InventoryTaskPins(asin,sku);
    SELECT r.RowNumber,r.Asin,r.Sku,r.BrandQuantity,r.VcQuantity,r.MatchStatus
      INTO #InventoryTaskMatches FROM dbo.DailyInventoryRows r
      WHERE r.SnapshotId=@batch
        AND (@itemScope=0 OR EXISTS(SELECT 1 FROM #InventoryTaskPins p
          WHERE p.asin=r.Asin COLLATE Latin1_General_100_BIN2 AND (p.sku IS NULL OR p.sku=r.Sku COLLATE Latin1_General_100_BIN2)))
        AND (@search=N'' OR CHARINDEX(@search,r.Asin)>0 OR CHARINDEX(@search,r.Sku)>0);
    SELECT COUNT(*) totalRows, COUNT(CASE WHEN MatchStatus='QUANTITY_DIFF' THEN 1 END) quantityDifferences,
      COUNT(CASE WHEN MatchStatus IN ('BRAND_ONLY','VC_ONLY') THEN 1 END) oneSourceRows,
      COUNT(CASE WHEN MatchStatus='IDENTITY_CONFLICT' THEN 1 END) identityConflicts, @itemScope taskItemsOnly
      FROM #InventoryTaskMatches;
    SELECT RowNumber rowNumber,Asin asin,Sku sku,BrandQuantity brandQuantity,VcQuantity vcQuantity,MatchStatus matchStatus
      FROM #InventoryTaskMatches ORDER BY RowNumber OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY;
    DROP TABLE #InventoryTaskMatches; DROP TABLE #InventoryTaskPins;
  `);
  const [headers, totals, rows] = result.recordsets;
  return { snapshot: headers[0] || null, summary: totals[0], rows, page, pageSize, asOfDate, sellerId };
}

module.exports = { available, parseQuery, read };
