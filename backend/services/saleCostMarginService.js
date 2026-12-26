'use strict';

const { sql } = require('../database/db');
const { notFound, containsPattern, paging, pageInfo, orderBy } = require('./saleCostErrors');
const marginRuleService = require('./marginRuleService');
const taxSlabService = require('./taxSlabService');
const { calculateRowMargins } = require('./saleCostFormula');
const { asinScopeClause, sellerIdInClause, bindInputs } = require('./saleCostScope');

/**
 * Sale Cost Margin query service: sale cost grid, margin analytics and the
 * unified Master SKU / Sale Cost / PO / DF view.
 *
 * Uploads are kept as history, so "current" figures always come from the most
 * recent row per Master SKU + ASIN (rn = 1 below). Listing a specific upload
 * batch, or passing latestOnly=false, shows the stored rows as they are.
 */

const SALE_COST_SOURCE = `(
  SELECT x.*, ROW_NUMBER() OVER (
    PARTITION BY x.MasterSkuId, x.AsinCode ORDER BY x.CreatedAt DESC, x.Id DESC
  ) AS rn
  FROM dbo.SaleCostData x
)`;

/** Most recent PO and DF cost per ASIN (one row per ASIN + code type). */
const PO_DF_LATEST_PER_ASIN = `(
  SELECT p.AsinCode, p.CodeType, p.CostPrice, p.CurrentCost, p.CostCurrency, p.ProposedEffectiveDate,
         p.ReplenishmentStatus, vc.VendorCode, vc.VendorName,
         ROW_NUMBER() OVER (
           PARTITION BY p.AsinCode, p.CodeType ORDER BY p.CreatedAt DESC, p.ProposedEffectiveDate DESC, p.Id DESC
         ) AS rn
  FROM dbo.PoDfCostData p
  JOIN dbo.VendorCodes vc ON vc.Id = p.VendorCodeId
)`;

const SALE_COST_COLUMNS = `
  sc.Id AS id, sc.MasterSkuId AS masterSkuId, ms.MasterSku AS masterSku, ms.ProductName AS productName,
  ms.Brand AS brand, ms.Category AS category, ms.Type AS type, ms.HsnCode AS hsnCode,
  sc.AsinCode AS asinCode, sc.SellerSku AS sellerSku, sc.SellerName AS sellerName,
  sc.MrpPrice AS mrpPrice, sc.ChannelPrice AS channelPrice,
  sc.PurchaseMarginPct AS purchaseMarginPct, sc.PurchaseCost AS purchaseCost, sc.PurchaseTaxPct AS purchaseTaxPct,
  sc.PurchaseTaxAmt AS purchaseTaxAmt, sc.FinalPurchaseCost AS finalPurchaseCost,
  sc.SaleMarginPct AS saleMarginPct, sc.SaleCost AS saleCost, sc.SaleTaxPct AS saleTaxPct,
  sc.SaleTaxAmt AS saleTaxAmt, sc.FinalSaleCost AS finalSaleCost,
  sc.UploadBatchId AS uploadBatchId, sc.SourceFileName AS sourceFileName, sc.SourceRowNumber AS sourceRowNumber,
  sc.CreatedAt AS createdAt, sc.UpdatedAt AS updatedAt`;

const SALE_COST_SORT = {
  createdAt: 'sc.CreatedAt', updatedAt: 'sc.UpdatedAt', masterSku: 'ms.MasterSku', productName: 'ms.ProductName',
  brand: 'ms.Brand', category: 'ms.Category', asinCode: 'sc.AsinCode', sellerName: 'sc.SellerName',
  mrpPrice: 'sc.MrpPrice', channelPrice: 'sc.ChannelPrice',
  purchaseMarginPct: 'sc.PurchaseMarginPct', purchaseCost: 'sc.PurchaseCost', finalPurchaseCost: 'sc.FinalPurchaseCost',
  saleMarginPct: 'sc.SaleMarginPct', saleCost: 'sc.SaleCost', finalSaleCost: 'sc.FinalSaleCost',
};

const isFalse = value => value === false || value === 'false' || value === '0';

/**
 * WHERE clause + parameter binder shared by the grid, the export and the
 * analytics, so they always describe the same set of rows.
 */
function saleCostFilter(filters = {}, scope = null) {
  const where = [];
  const inputs = [];
  const add = (clause, name, type, value) => { where.push(clause); inputs.push([name, type, value]); };

  const scopeSql = asinScopeClause('sc.AsinCode', scope, 'scAsin');
  if (scopeSql) {
    where.push(scopeSql.clause);
    inputs.push(...scopeSql.inputs);
  }

  if (filters.search) {
    add(`(ms.MasterSku LIKE @search ESCAPE '\\' OR ms.ProductName LIKE @search ESCAPE '\\' OR sc.AsinCode LIKE @search ESCAPE '\\' OR sc.SellerSku LIKE @search ESCAPE '\\')`,
      'search', sql.NVarChar(300), containsPattern(filters.search));
  }
  if (filters.masterSku) add(`ms.MasterSku LIKE @masterSku ESCAPE '\\'`, 'masterSku', sql.NVarChar(300), containsPattern(filters.masterSku));
  if (filters.masterSkuId) add('sc.MasterSkuId = @masterSkuId', 'masterSkuId', sql.VarChar(100), filters.masterSkuId);
  if (filters.asinCode) add('sc.AsinCode = @asinCode', 'asinCode', sql.VarChar(50), String(filters.asinCode).trim().toUpperCase());
  if (filters.sellerName) add(`sc.SellerName LIKE @sellerName ESCAPE '\\'`, 'sellerName', sql.NVarChar(300), containsPattern(filters.sellerName));
  if (filters.brand) add('ms.Brand = @brand', 'brand', sql.NVarChar(255), filters.brand);
  if (filters.category) add('ms.Category = @category', 'category', sql.NVarChar(255), filters.category);
  if (filters.batchId) add('sc.UploadBatchId = @batchId', 'batchId', sql.VarChar(50), filters.batchId);
  if (filters.dateFrom) add('sc.CreatedAt >= @dateFrom', 'dateFrom', sql.DateTime2, new Date(filters.dateFrom));
  if (filters.dateTo) add('sc.CreatedAt < DATEADD(DAY, 1, CAST(@dateTo AS DATE))', 'dateTo', sql.DateTime2, new Date(filters.dateTo));

  // A specific batch is shown as uploaded; everything else defaults to current values.
  const latestOnly = !filters.batchId && !isFalse(filters.latestOnly);
  if (latestOnly) where.push('sc.rn = 1');

  return {
    from: `FROM ${SALE_COST_SOURCE} sc JOIN dbo.MasterSkus ms ON ms.Id = sc.MasterSkuId`,
    where: where.length ? `WHERE ${where.join(' AND ')}` : '',
    bind: request => { for (const [name, type, value] of inputs) request.input(name, type, value); return request; },
  };
}

async function querySaleCostData(filters = {}, pool, scope = null) {
  const pg = paging(filters, { defaultLimit: 50 });
  const { from, where, bind } = saleCostFilter(filters, scope);

  const count = await bind(pool.request()).query(`SELECT COUNT(*) AS total ${from} ${where}`);
  const data = await bind(pool.request())
    .input('offset', sql.Int, pg.offset)
    .input('limit', sql.Int, pg.limit)
    .query(`
      SELECT ${SALE_COST_COLUMNS}
      ${from} ${where}
      ORDER BY ${orderBy(filters.sortBy, filters.sortOrder, SALE_COST_SORT, 'createdAt')}, sc.Id
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);
  return { data: data.recordset, pagination: pageInfo(pg, count.recordset[0].total) };
}

async function getSaleCostById(id, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar(50), id)
    .query(`
      SELECT ${SALE_COST_COLUMNS}, ms.Color AS color, ms.Weight AS weight, ms.WeightUnit AS weightUnit,
             ms.Dimensions AS dimensions, sc.RawRow AS rawRow
      FROM dbo.SaleCostData sc
      JOIN dbo.MasterSkus ms ON ms.Id = sc.MasterSkuId
      WHERE sc.Id = @id
    `);
  const row = result.recordset[0];
  if (!row) return null;
  for (const key of ['dimensions', 'rawRow']) {
    if (row[key]) { try { row[key] = JSON.parse(row[key]); } catch { /* keep the stored text */ } }
  }
  return row;
}

const SALE_COST_UPDATABLE = {
  sellerName: ['SellerName', () => sql.NVarChar(255)],
  sellerSku: ['SellerSku', () => sql.VarChar(100)],
  mrpPrice: ['MrpPrice', () => sql.Decimal(18, 2)],
  channelPrice: ['ChannelPrice', () => sql.Decimal(18, 2)],
  purchaseMarginPct: ['PurchaseMarginPct', () => sql.Decimal(8, 4)],
  purchaseCost: ['PurchaseCost', () => sql.Decimal(18, 2)],
  purchaseTaxPct: ['PurchaseTaxPct', () => sql.Decimal(8, 4)],
  purchaseTaxAmt: ['PurchaseTaxAmt', () => sql.Decimal(18, 2)],
  finalPurchaseCost: ['FinalPurchaseCost', () => sql.Decimal(18, 2)],
  saleMarginPct: ['SaleMarginPct', () => sql.Decimal(8, 4)],
  saleCost: ['SaleCost', () => sql.Decimal(18, 2)],
  saleTaxPct: ['SaleTaxPct', () => sql.Decimal(8, 4)],
  saleTaxAmt: ['SaleTaxAmt', () => sql.Decimal(18, 2)],
  finalSaleCost: ['FinalSaleCost', () => sql.Decimal(18, 2)],
};

async function updateSaleCost(id, updateData, pool) {
  const request = pool.request().input('id', sql.VarChar(50), id);
  const sets = [];
  for (const [field, [column, type]] of Object.entries(SALE_COST_UPDATABLE)) {
    if (updateData[field] === undefined) continue;
    sets.push(`${column} = @${field}`);
    request.input(field, type(), updateData[field] === '' ? null : updateData[field]);
  }
  if (sets.length > 0) {
    const result = await request.query(`UPDATE dbo.SaleCostData SET ${sets.join(', ')}, UpdatedAt = dbo.GetEnvDate() WHERE Id = @id`);
    if (result.rowsAffected[0] === 0) throw notFound('Sale cost record not found');
  }
  const record = await getSaleCostById(id, pool);
  if (!record) throw notFound('Sale cost record not found');
  return record;
}

async function deleteSaleCost(id, pool) {
  const result = await pool.request().input('id', sql.VarChar(50), id).query('DELETE FROM dbo.SaleCostData WHERE Id = @id');
  if (result.rowsAffected[0] === 0) throw notFound('Sale cost record not found');
  return true;
}

const MARGIN_BANDS = `CASE
  WHEN sc.SaleMarginPct < 0 THEN 1 WHEN sc.SaleMarginPct < 10 THEN 2 WHEN sc.SaleMarginPct < 20 THEN 3
  WHEN sc.SaleMarginPct < 30 THEN 4 WHEN sc.SaleMarginPct < 40 THEN 5 ELSE 6 END`;
const MARGIN_BAND_LABELS = { 1: '< 0%', 2: '0-10%', 3: '10-20%', 4: '20-30%', 5: '30-40%', 6: '40%+' };

/** Margin analysis over current sale cost rows: MRP vs ASP vs costs. */
async function getMarginAnalysis(filters = {}, pool, scope = null) {
  const { from, where, bind } = saleCostFilter({ ...filters, latestOnly: true, batchId: undefined }, scope);
  const run = query => bind(pool.request()).query(query);
  const averages = `
    AVG(CAST(sc.MrpPrice AS FLOAT)) AS avgMrp,
    AVG(CAST(sc.ChannelPrice AS FLOAT)) AS avgAsp,
    AVG(CAST(sc.FinalPurchaseCost AS FLOAT)) AS avgFinalPurchaseCost,
    AVG(CAST(sc.FinalSaleCost AS FLOAT)) AS avgFinalSaleCost,
    AVG(CAST(sc.PurchaseMarginPct AS FLOAT)) AS avgPurchaseMarginPct,
    AVG(CAST(sc.SaleMarginPct AS FLOAT)) AS avgSaleMarginPct`;

  const [summary, byBrand, byCategory, distribution] = await Promise.all([
    run(`
      SELECT COUNT(*) AS totalRecords, COUNT(DISTINCT sc.MasterSkuId) AS totalMasterSkus,
             COUNT(DISTINCT sc.AsinCode) AS totalAsins, ${averages}
      ${from} ${where}`),
    run(`
      SELECT COALESCE(ms.Brand, N'(No brand)') AS brand, COUNT(*) AS recordCount, ${averages}
      ${from} ${where}
      GROUP BY ms.Brand ORDER BY recordCount DESC`),
    run(`
      SELECT COALESCE(ms.Category, N'(No category)') AS category, COUNT(*) AS recordCount, ${averages}
      ${from} ${where}
      GROUP BY ms.Category ORDER BY recordCount DESC`),
    run(`
      SELECT ${MARGIN_BANDS} AS band, COUNT(*) AS count
      ${from} ${where ? `${where} AND` : 'WHERE'} sc.SaleMarginPct IS NOT NULL
      GROUP BY ${MARGIN_BANDS} ORDER BY band`),
  ]);

  return {
    summary: summary.recordset[0],
    byBrand: byBrand.recordset,
    byCategory: byCategory.recordset,
    marginDistribution: distribution.recordset.map(row => ({ marginBand: MARGIN_BAND_LABELS[row.band], count: row.count })),
  };
}

/** Profitability per Master SKU across its ASINs, with current PO/DF costs alongside. */
async function getMasterSkuProfitability(filters = {}, pool, scope = null) {
  const { from, where, bind } = saleCostFilter({ ...filters, latestOnly: true, batchId: undefined }, scope);
  const limit = Math.min(5000, Math.max(1, Number.parseInt(filters.limit, 10) || 1000));
  const result = await bind(pool.request())
    .input('limit', sql.Int, limit)
    .query(`
      SELECT TOP (@limit)
        ms.Id AS masterSkuId, ms.MasterSku AS masterSku, ms.ProductName AS productName,
        ms.Brand AS brand, ms.Category AS category, ms.Type AS type,
        COUNT(*) AS saleCostRecords,
        COUNT(DISTINCT sc.AsinCode) AS asinCount,
        COUNT(DISTINCT sc.SellerName) AS sellerCount,
        AVG(CAST(sc.MrpPrice AS FLOAT)) AS avgMrp,
        AVG(CAST(sc.ChannelPrice AS FLOAT)) AS avgAsp,
        MIN(CAST(sc.ChannelPrice AS FLOAT)) AS minAsp,
        MAX(CAST(sc.ChannelPrice AS FLOAT)) AS maxAsp,
        AVG(CAST(sc.FinalPurchaseCost AS FLOAT)) AS avgFinalPurchaseCost,
        AVG(CAST(sc.FinalSaleCost AS FLOAT)) AS avgFinalSaleCost,
        AVG(CAST(sc.PurchaseMarginPct AS FLOAT)) AS avgPurchaseMarginPct,
        AVG(CAST(sc.SaleMarginPct AS FLOAT)) AS avgSaleMarginPct,
        AVG(CAST(po.CostPrice AS FLOAT)) AS avgPoCost,
        AVG(CAST(df.CostPrice AS FLOAT)) AS avgDfCost
      ${from}
      LEFT JOIN ${PO_DF_LATEST_PER_ASIN} po ON po.AsinCode = sc.AsinCode AND po.CodeType = 'PO' AND po.rn = 1
      LEFT JOIN ${PO_DF_LATEST_PER_ASIN} df ON df.AsinCode = sc.AsinCode AND df.CodeType = 'DF' AND df.rn = 1
      ${where}
      GROUP BY ms.Id, ms.MasterSku, ms.ProductName, ms.Brand, ms.Category, ms.Type
      ORDER BY avgSaleMarginPct DESC, ms.MasterSku
    `);
  return result.recordset;
}

const EXPORT_LIMIT = 100000;

/** Rows for the Excel export: the same filter as the grid, with sheet-style headers. */
async function exportSaleCostData(filters = {}, pool, scope = null) {
  const { from, where, bind } = saleCostFilter(filters, scope);
  const result = await bind(pool.request()).query(`
    SELECT TOP (${EXPORT_LIMIT})
      sc.SellerName AS [Seller Name], ms.ProductName AS [Item Name], ms.Category AS [Category], ms.Brand AS [Brand],
      ms.Type AS [Type], ms.MasterSku AS [Master SKU], sc.AsinCode AS [ASIN Number], sc.SellerSku AS [SKU Number],
      ms.HsnCode AS [HSN Number], sc.MrpPrice AS [MRP Price], sc.ChannelPrice AS [Channel Price],
      sc.PurchaseMarginPct AS [Purchase Margin(%)], sc.PurchaseCost AS [Purchase Cost],
      sc.PurchaseTaxPct AS [Purchase Tax(%)], sc.PurchaseTaxAmt AS [Purchase Tax Amt],
      sc.FinalPurchaseCost AS [Final Purchase Cost], sc.SaleMarginPct AS [Sale Margin(%)], sc.SaleCost AS [Sale Cost],
      sc.SaleTaxPct AS [Sale Tax(%)], sc.SaleTaxAmt AS [Sale Tax Amt], sc.FinalSaleCost AS [Final Sale Cost],
      sc.SourceFileName AS [Source File], sc.UploadBatchId AS [Upload Batch], sc.CreatedAt AS [Uploaded At]
    ${from} ${where}
    ORDER BY ms.MasterSku, sc.AsinCode, sc.CreatedAt DESC
  `);
  return result.recordset;
}

const MAPPED_SORT = {
  masterSku: 'ms.MasterSku', productName: 'ms.ProductName', brand: 'ms.Brand', category: 'ms.Category',
  asinCode: 'sc.AsinCode', mappedSellerName: 'mappedSeller.sellerName', channelPrice: 'sc.ChannelPrice',
  purchaseMarginPct: 'sc.PurchaseMarginPct', purchaseCost: 'sc.PurchaseCost',
  purchaseTaxPct: 'sc.PurchaseTaxPct', purchaseTaxAmt: 'sc.PurchaseTaxAmt', finalPurchaseCost: 'sc.FinalPurchaseCost',
  finalSaleCost: 'sc.FinalSaleCost', saleMarginPct: 'sc.SaleMarginPct', poCostPrice: 'po.CostPrice', dfCostPrice: 'df.CostPrice',
  dfMinusPo: 'CASE WHEN po.CostPrice IS NOT NULL AND df.CostPrice IS NOT NULL THEN df.CostPrice - po.CostPrice END',
  saleCostMinusPo: 'CASE WHEN sc.SaleCost IS NOT NULL AND po.CostPrice IS NOT NULL THEN sc.SaleCost - po.CostPrice END',
  saleCostMinusDf: 'CASE WHEN sc.SaleCost IS NOT NULL AND df.CostPrice IS NOT NULL THEN sc.SaleCost - df.CostPrice END',
};

const MAPPED_SELECT = `
  ms.Id AS masterSkuId, ms.MasterSku AS masterSku, ms.ProductName AS productName,
  ms.Brand AS brand, ms.Category AS category, ms.Type AS type,
  sc.Id AS saleCostId, sc.AsinCode AS asinCode, sc.SellerName AS sellerName, sc.SellerSku AS sellerSku,
  mappedSeller.sellerId AS mappedSellerId, mappedSeller.sellerName AS mappedSellerName, mappedSeller.marketplace AS mappedMarketplace,
  sc.MrpPrice AS mrpPrice, sc.ChannelPrice AS channelPrice,
  sc.PurchaseMarginPct AS purchaseMarginPct, sc.PurchaseCost AS purchaseCost,
  sc.PurchaseTaxPct AS purchaseTaxPct, sc.PurchaseTaxAmt AS purchaseTaxAmt,
  sc.FinalPurchaseCost AS finalPurchaseCost,
  sc.SaleMarginPct AS saleMarginPct, sc.SaleCost AS saleCost, sc.FinalSaleCost AS finalSaleCost,
  sc.CreatedAt AS saleCostUploadedAt,
  po.VendorCode AS poVendorCode, po.VendorName AS poVendorName, po.CostPrice AS poCostPrice,
  po.CurrentCost AS poCurrentCost, po.ProposedEffectiveDate AS poEffectiveDate, po.ReplenishmentStatus AS poStatus,
  df.VendorCode AS dfVendorCode, df.VendorName AS dfVendorName, df.CostPrice AS dfCostPrice,
  df.CurrentCost AS dfCurrentCost, df.ProposedEffectiveDate AS dfEffectiveDate, df.ReplenishmentStatus AS dfStatus,
  CASE WHEN po.CostPrice IS NOT NULL AND df.CostPrice IS NOT NULL THEN df.CostPrice - po.CostPrice END AS dfMinusPo,
  CASE WHEN sc.SaleCost IS NOT NULL AND po.CostPrice IS NOT NULL THEN sc.SaleCost - po.CostPrice END AS saleCostMinusPo,
  CASE WHEN sc.SaleCost IS NOT NULL AND df.CostPrice IS NOT NULL THEN sc.SaleCost - df.CostPrice END AS saleCostMinusDf`;

function buildMappedViewQuery(filters = {}, scope = null) {
  const where = [];
  const inputs = [];
  const add = (clause, name, type, value) => { where.push(clause); inputs.push([name, type, value]); };

  const scopeSql = asinScopeClause('sc.AsinCode', scope, 'mvAsin');
  if (scopeSql) {
    where.push(scopeSql.clause);
    inputs.push(...scopeSql.inputs);
  }

  if (filters.search) {
    add(`(ms.MasterSku LIKE @search ESCAPE '\\' OR ms.ProductName LIKE @search ESCAPE '\\' OR sc.AsinCode LIKE @search ESCAPE '\\' OR mappedSeller.sellerName LIKE @search ESCAPE '\\')`,
      'search', sql.NVarChar(300), containsPattern(filters.search));
  }
  if (filters.masterSku) add(`ms.MasterSku LIKE @masterSku ESCAPE '\\'`, 'masterSku', sql.NVarChar(300), containsPattern(filters.masterSku));
  if (filters.asinCode) add('sc.AsinCode = @asinCode', 'asinCode', sql.VarChar(50), String(filters.asinCode).trim().toUpperCase());
  if (filters.brand) add('ms.Brand = @brand', 'brand', sql.NVarChar(255), filters.brand);
  if (filters.category) add('ms.Category = @category', 'category', sql.NVarChar(255), filters.category);
  if (filters.vendorCode) {
    add('(po.VendorCode = @vendorCode OR df.VendorCode = @vendorCode)', 'vendorCode', sql.NVarChar(50), String(filters.vendorCode).trim().toUpperCase());
  }
  const bind = request => { for (const [name, type, value] of inputs) request.input(name, type, value); return request; };
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const from = `
    FROM dbo.MasterSkus ms
    LEFT JOIN ${SALE_COST_SOURCE} sc ON sc.MasterSkuId = ms.Id AND sc.rn = 1
    OUTER APPLY (
      SELECT TOP 1 s.Id AS sellerId, s.Name AS sellerName, a.Marketplace AS marketplace
      FROM dbo.Asins a
      JOIN dbo.Sellers s ON s.Id = a.SellerId
      WHERE a.AsinCode = sc.AsinCode
      ORDER BY CASE WHEN LOWER(a.Marketplace) = 'amazon.in' THEN 0 ELSE 1 END,
               s.IsActive DESC,
               a.Id
    ) mappedSeller
    LEFT JOIN ${PO_DF_LATEST_PER_ASIN} po ON po.AsinCode = sc.AsinCode AND po.CodeType = 'PO' AND po.rn = 1
    LEFT JOIN ${PO_DF_LATEST_PER_ASIN} df ON df.AsinCode = sc.AsinCode AND df.CodeType = 'DF' AND df.rn = 1`;
  return { from, whereSql, bind };
}

async function enrichMappedRows(rows, pool) {
  const sellerIds = [...new Set(rows.map(r => r.mappedSellerId).filter(Boolean))];
  const [rulesBySeller, taxSlabs] = await Promise.all([
    sellerIds.length > 0 ? marginRuleService.getLatestSubmittedRulesBySellerIds(sellerIds, pool) : Promise.resolve(new Map()),
    rows.length > 0 ? taxSlabService.listActiveTaxSlabs(pool) : Promise.resolve([]),
  ]);

  return rows.map(row => ({
    ...row,
    ...calculateRowMargins({
      channelPrice: row.channelPrice,
      purchaseCost: row.purchaseCost,
      saleCost: row.saleCost,
      purchaseMarginPct: row.purchaseMarginPct,
      saleMarginPct: row.saleMarginPct,
      poCostPrice: row.poCostPrice,
      dfCostPrice: row.dfCostPrice,
      marginRule: row.mappedSellerId ? rulesBySeller.get(row.mappedSellerId) : null,
      taxSlabs,
    }),
  }));
}

const MAPPED_EXPORT_COLUMNS = [
  ['masterSku', 'Master SKU'],
  ['productName', 'Product'],
  ['brand', 'Brand'],
  ['asinCode', 'ASIN'],
  ['mappedSellerName', 'Seller Name'],
  ['mappedMarketplace', 'Marketplace'],
  ['calcMarginRuleType', 'Purchase Margin Mode'],
  ['sellerName', 'Sheet Seller'],
  ['mrpPrice', 'MRP'],
  ['channelPrice', 'Channel Price'],
  ['purchaseMarginPct', 'Purchase Margin (%)'],
  ['purchaseCost', 'Purchase Cost'],
  ['purchaseTaxPct', 'Purchase Tax (%)'],
  ['purchaseTaxAmt', 'Purchase Tax Amt'],
  ['finalPurchaseCost', 'Final Purchase Cost'],
  ['saleMarginPct', 'Sale Margin (%)'],
  ['saleCost', 'Sale Cost'],
  ['finalSaleCost', 'Final Sale Cost'],
  ['poVendorCode', 'PO Vendor'],
  ['poCostPrice', 'PO Cost'],
  ['dfVendorCode', 'DF Vendor'],
  ['dfCostPrice', 'DF Cost'],
  ['dfMinusPo', 'DF - PO'],
  ['saleCostMinusPo', 'Sale Cost - PO'],
  ['saleCostMinusDf', 'Sale Cost - DF'],
  ['calcPurchaseWithTax', 'Calc Purchase (With Tax)'],
  ['calcPurchaseTaxPct', 'Purchase GST (%)'],
  ['calcPurchaseTaxAmt', 'Purchase GST Amt'],
  ['calcPurchaseBase', 'Calc Purchase (Ex-GST)'],
  ['calcSaleWithTax', 'Calc Sale (With Tax)'],
  ['calcSaleTaxPct', 'Sale GST (%)'],
  ['calcSaleTaxAmt', 'Sale GST Amt'],
  ['calcSaleBase', 'Calc Sale (Ex-GST)'],
  ['calcMarginDiff', 'Calc Sale - Calc Pur (Ex-GST)'],
  ['calcPurchaseVsFinalDiff', 'Calc Pur - Pur Cost (Ex-GST)'],
  ['calcSaleVsFinalDiff', 'Calc Sale - Sale Cost (Ex-GST)'],
  ['calcSaleBaseMinusPo', 'Calc Sale - PO (Ex-GST)'],
  ['calcSaleBaseMinusDf', 'Calc Sale - DF (Ex-GST)'],
];

/**
 * Unified view: every Master SKU with its current sale cost row(s), the
 * current PO and DF cost of the same ASIN, ASIN-mapped seller, and live
 * calculated Purchase/Sale Margin + GST columns (GST-inclusive extraction:
 * taxAmt = withTax * GST% / (100 + GST%), ex-GST = withTax - taxAmt).
 * Master SKUs without sale cost data stay visible.
 */
async function getCompleteMappedView(filters = {}, pool, scope = null) {
  const pg = paging(filters, { defaultLimit: 100 });
  const { from, whereSql, bind } = buildMappedViewQuery(filters, scope);

  const count = await bind(pool.request()).query(`SELECT COUNT(*) AS total ${from} ${whereSql}`);
  const data = await bind(pool.request())
    .input('offset', sql.Int, pg.offset)
    .input('limit', sql.Int, pg.limit)
    .query(`
      SELECT ${MAPPED_SELECT}
      ${from} ${whereSql}
      ORDER BY ${orderBy(filters.sortBy, filters.sortOrder || 'asc', MAPPED_SORT, 'masterSku')}, ms.Id, sc.AsinCode
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);

  const enriched = await enrichMappedRows(data.recordset, pool);
  return { data: enriched, pagination: pageInfo(pg, count.recordset[0].total) };
}

async function exportCompleteMappedView(filters = {}, pool, scope = null) {
  const { from, whereSql, bind } = buildMappedViewQuery(filters, scope);
  const data = await bind(pool.request()).query(`
    SELECT TOP (${EXPORT_LIMIT}) ${MAPPED_SELECT}
    ${from} ${whereSql}
    ORDER BY ${orderBy(filters.sortBy, filters.sortOrder || 'asc', MAPPED_SORT, 'masterSku')}, ms.Id, sc.AsinCode
  `);

  const enriched = await enrichMappedRows(data.recordset, pool);
  const allowedKeys = new Set(Array.isArray(filters.columns) && filters.columns.length > 0 ? filters.columns : MAPPED_EXPORT_COLUMNS.map(([k]) => k));
  const selectedColumns = MAPPED_EXPORT_COLUMNS.filter(([key]) => allowedKeys.has(key));
  const finalColumns = selectedColumns.length > 0 ? selectedColumns : MAPPED_EXPORT_COLUMNS;

  return enriched.map(row => {
    const out = {};
    for (const [key, label] of finalColumns) {
      out[label] = row[key] === undefined ? null : row[key];
    }
    return out;
  });
}

/** Current sale cost rows of one Master SKU with the PO/DF cost of each ASIN. */
async function getMasterSkuMapping(masterSkuId, pool, scope = null) {
  const scopeSql = asinScopeClause('sc.AsinCode', scope, 'mapAsin');
  const req = pool.request().input('masterSkuId', sql.VarChar(100), masterSkuId);
  if (scopeSql) bindInputs(req, scopeSql.inputs);
  const result = await req.query(`
      SELECT
        sc.Id AS saleCostId, sc.AsinCode AS asinCode, sc.SellerName AS sellerName, sc.SellerSku AS sellerSku,
        sc.MrpPrice AS mrpPrice, sc.ChannelPrice AS channelPrice,
        sc.FinalPurchaseCost AS finalPurchaseCost, sc.FinalSaleCost AS finalSaleCost,
        sc.SaleMarginPct AS saleMarginPct, sc.CreatedAt AS uploadedAt,
        title.Title AS asinTitle,
        po.VendorCode AS poVendorCode, po.CostPrice AS poCostPrice,
        df.VendorCode AS dfVendorCode, df.CostPrice AS dfCostPrice
      FROM ${SALE_COST_SOURCE} sc
      OUTER APPLY (SELECT TOP 1 a.Title FROM dbo.Asins a WHERE a.AsinCode = sc.AsinCode ORDER BY a.Id) title
      LEFT JOIN ${PO_DF_LATEST_PER_ASIN} po ON po.AsinCode = sc.AsinCode AND po.CodeType = 'PO' AND po.rn = 1
      LEFT JOIN ${PO_DF_LATEST_PER_ASIN} df ON df.AsinCode = sc.AsinCode AND df.CodeType = 'DF' AND df.rn = 1
      WHERE sc.MasterSkuId = @masterSkuId AND sc.rn = 1${scopeSql ? ` AND ${scopeSql.clause}` : ''}
      ORDER BY sc.AsinCode
    `);
  return result.recordset;
}

async function listSellerCodes(pool, scope = null) {
  const scopeSql = sellerIdInClause('Id', scope, 'slCode');
  const req = pool.request();
  if (scopeSql) bindInputs(req, scopeSql.inputs);
  const result = await req.query(`
    SELECT Id AS id, Name AS name, SellerId AS sellerId, Marketplace AS marketplace,
           PoCode AS poCode, DfCode AS dfCode, WarehouseCode AS warehouseCode, IsActive AS isActive
    FROM dbo.Sellers
    WHERE IsActive = 1
      AND (NULLIF(LTRIM(RTRIM(PoCode)), '') IS NOT NULL
        OR NULLIF(LTRIM(RTRIM(DfCode)), '') IS NOT NULL
        OR NULLIF(LTRIM(RTRIM(WarehouseCode)), '') IS NOT NULL)
      ${scopeSql ? `AND ${scopeSql.clause}` : ''}
    ORDER BY Name
  `);
  return result.recordset;
}

async function listSellersWithCodes(pool, scope = null) {
  const scopeSql = sellerIdInClause('Id', scope, 'slAll');
  const req = pool.request();
  if (scopeSql) bindInputs(req, scopeSql.inputs);
  const result = await req.query(`
    SELECT Id AS id, Name AS name, SellerId AS sellerId, Marketplace AS marketplace,
           PoCode AS poCode, DfCode AS dfCode, WarehouseCode AS warehouseCode, IsActive AS isActive
    FROM dbo.Sellers
    WHERE IsActive = 1
      ${scopeSql ? `AND ${scopeSql.clause}` : ''}
    ORDER BY Name
  `);
  return result.recordset;
}

module.exports = {
  querySaleCostData,
  getSaleCostById,
  updateSaleCost,
  deleteSaleCost,
  getMarginAnalysis,
  getMasterSkuProfitability,
  exportSaleCostData,
  getCompleteMappedView,
  exportCompleteMappedView,
  MAPPED_EXPORT_COLUMNS,
  getMasterSkuMapping,
  listSellerCodes,
  listSellersWithCodes,
};
