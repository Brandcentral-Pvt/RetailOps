'use strict';

const { sql } = require('../database/db');

/**
 * Sale Cost Margin Query Service
 * Handles querying and analytics for sale cost data
 */

const SORT_COLUMN_MAP = {
  createdAt: 'sc.CreatedAt',
  CreatedAt: 'sc.CreatedAt',
  updatedAt: 'sc.UpdatedAt',
  UpdatedAt: 'sc.UpdatedAt',
  masterSku: 'ms.MasterSku',
  MasterSku: 'ms.MasterSku',
  masterSkuCode: 'ms.MasterSku',
  asinCode: 'sc.AsinCode',
  AsinCode: 'sc.AsinCode',
  mrpPrice: 'sc.MrpPrice',
  MrpPrice: 'sc.MrpPrice',
  channelPrice: 'sc.ChannelPrice',
  ChannelPrice: 'sc.ChannelPrice',
  purchaseMarginPct: 'sc.PurchaseMarginPct',
  purchaseMarginPercent: 'sc.PurchaseMarginPct',
  PurchaseMarginPct: 'sc.PurchaseMarginPct',
  purchaseCost: 'sc.PurchaseCost',
  PurchaseCost: 'sc.PurchaseCost',
  purchaseTaxPct: 'sc.PurchaseTaxPct',
  purchaseTaxPercent: 'sc.PurchaseTaxPct',
  PurchaseTaxPct: 'sc.PurchaseTaxPct',
  finalPurchaseCost: 'sc.FinalPurchaseCost',
  purchaseLandedCost: 'sc.FinalPurchaseCost',
  FinalPurchaseCost: 'sc.FinalPurchaseCost',
  saleMarginPct: 'sc.SaleMarginPct',
  saleMarginPercent: 'sc.SaleMarginPct',
  SaleMarginPct: 'sc.SaleMarginPct',
  saleCost: 'sc.SaleCost',
  SaleCost: 'sc.SaleCost',
  saleTaxPct: 'sc.SaleTaxPct',
  saleTaxPercent: 'sc.SaleTaxPct',
  SaleTaxPct: 'sc.SaleTaxPct',
  finalSaleCost: 'sc.FinalSaleCost',
  saleLandedCost: 'sc.FinalSaleCost',
  FinalSaleCost: 'sc.FinalSaleCost',
  batchId: 'sc.UploadBatchId',
  batchNumber: 'sc.UploadBatchId',
  UploadBatchId: 'sc.UploadBatchId'
};

const UPDATE_FIELD_MAP = {
  sellerName: { col: 'SellerName', type: sql.NVarChar },
  sellerSku: { col: 'SellerSku', type: sql.VarChar },
  mrpPrice: { col: 'MrpPrice', type: sql.Decimal(18, 2) },
  channelPrice: { col: 'ChannelPrice', type: sql.Decimal(18, 2) },
  purchaseMarginPct: { col: 'PurchaseMarginPct', type: sql.Decimal(8, 4) },
  purchaseCost: { col: 'PurchaseCost', type: sql.Decimal(18, 2) },
  purchaseTaxPct: { col: 'PurchaseTaxPct', type: sql.Decimal(8, 4) },
  purchaseTaxAmt: { col: 'PurchaseTaxAmt', type: sql.Decimal(18, 2) },
  finalPurchaseCost: { col: 'FinalPurchaseCost', type: sql.Decimal(18, 2) },
  saleMarginPct: { col: 'SaleMarginPct', type: sql.Decimal(8, 4) },
  saleCost: { col: 'SaleCost', type: sql.Decimal(18, 2) },
  saleTaxPct: { col: 'SaleTaxPct', type: sql.Decimal(8, 4) },
  saleTaxAmt: { col: 'SaleTaxAmt', type: sql.Decimal(8, 4) },
  finalSaleCost: { col: 'FinalSaleCost', type: sql.Decimal(18, 2) }
};
UPDATE_FIELD_MAP.saleTaxAmt.type = sql.Decimal(18, 2);

function applySaleCostFilters({
  search,
  masterSku,
  masterSkuId,
  asinCode,
  sellerName,
  brand,
  category,
  batchId,
  dateFrom,
  dateTo
}, request) {
  const conditions = [];

  if (search) {
    conditions.push('(ms.MasterSku LIKE @search OR ms.ProductName LIKE @search OR sc.AsinCode LIKE @search OR sc.SellerSku LIKE @search OR sc.SellerName LIKE @search)');
    request.input('search', sql.NVarChar, `%${search}%`);
  }
  if (masterSku) {
    conditions.push('ms.MasterSku LIKE @masterSku');
    request.input('masterSku', sql.NVarChar, `%${masterSku}%`);
  }
  if (masterSkuId) {
    conditions.push('sc.MasterSkuId = @masterSkuId');
    request.input('masterSkuId', sql.VarChar, masterSkuId);
  }
  if (asinCode) {
    conditions.push('sc.AsinCode = @asinCode');
    request.input('asinCode', sql.VarChar, asinCode);
  }
  if (sellerName) {
    conditions.push('sc.SellerName LIKE @sellerName');
    request.input('sellerName', sql.NVarChar, `%${sellerName}%`);
  }
  if (brand) {
    conditions.push('ms.Brand = @brand');
    request.input('brand', sql.NVarChar, brand);
  }
  if (category) {
    conditions.push('ms.Category = @category');
    request.input('category', sql.NVarChar, category);
  }
  if (batchId) {
    conditions.push('sc.UploadBatchId = @batchId');
    request.input('batchId', sql.VarChar, batchId);
  }
  if (dateFrom) {
    conditions.push('sc.CreatedAt >= @dateFrom');
    request.input('dateFrom', sql.DateTime2, dateFrom);
  }
  if (dateTo) {
    conditions.push('sc.CreatedAt <= @dateTo');
    request.input('dateTo', sql.DateTime2, dateTo);
  }

  return conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : 'WHERE 1=1';
}

async function querySaleCostData({
  page = 1,
  limit = 100,
  search,
  masterSku,
  masterSkuId,
  asinCode,
  sellerName,
  brand,
  category,
  batchId,
  dateFrom,
  dateTo,
  sortBy = 'CreatedAt',
  sortOrder = 'DESC'
}, pool) {
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(500, Math.max(1, parseInt(limit, 10) || 100));
  const offset = (safePage - 1) * safeLimit;
  const request = pool.request();

  const whereClause = applySaleCostFilters({
    search, masterSku, masterSkuId, asinCode, sellerName, brand, category, batchId, dateFrom, dateTo
  }, request);

  const safeSortCol = SORT_COLUMN_MAP[sortBy] || 'sc.CreatedAt';
  const safeSortOrder = String(sortOrder).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

  const countResult = await request.query(`
    SELECT COUNT(*) as total
    FROM SaleCostData sc
    JOIN MasterSkus ms ON sc.MasterSkuId = ms.Id
    ${whereClause}
  `);
  const total = countResult.recordset[0].total;

  const dataResult = await request
    .input('offset', sql.Int, offset)
    .input('limit', sql.Int, safeLimit)
    .query(`
      SELECT
        sc.*,
        ms.MasterSku,
        ms.ProductName,
        ms.Brand,
        ms.Category,
        ms.Type,
        ms.Color,
        ms.Weight,
        ms.WeightUnit,
        b.FileName as BatchFileName
      FROM SaleCostData sc
      JOIN MasterSkus ms ON sc.MasterSkuId = ms.Id
      LEFT JOIN SaleCostUploadBatches b ON sc.UploadBatchId = b.Id
      ${whereClause}
      ORDER BY ${safeSortCol} ${safeSortOrder}
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);

  return {
    data: dataResult.recordset,
    pagination: {
      page: safePage,
      limit: safeLimit,
      pageSize: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit)
    }
  };
}

async function getSaleCostById(id, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar, id)
    .query(`
      SELECT
        sc.*,
        ms.MasterSku,
        ms.ProductName,
        ms.Brand,
        ms.Category,
        ms.Type,
        ms.Color,
        ms.Weight,
        ms.WeightUnit,
        ms.Dimensions,
        b.FileName as BatchFileName
      FROM SaleCostData sc
      JOIN MasterSkus ms ON sc.MasterSkuId = ms.Id
      LEFT JOIN SaleCostUploadBatches b ON sc.UploadBatchId = b.Id
      WHERE sc.Id = @id
    `);
  return result.recordset[0] || null;
}

async function updateSaleCost(id, updateData, pool) {
  const updateFields = [];
  const request = pool.request().input('id', sql.VarChar, id);

  for (const [field, spec] of Object.entries(UPDATE_FIELD_MAP)) {
    if (updateData[field] !== undefined) {
      updateFields.push(`${spec.col} = @${field}`);
      request.input(field, spec.type, updateData[field]);
    }
  }

  if (updateFields.length === 0) return getSaleCostById(id, pool);

  updateFields.push('UpdatedAt = dbo.GetEnvDate()');
  await request.query(`UPDATE SaleCostData SET ${updateFields.join(', ')} WHERE Id = @id`);

  return getSaleCostById(id, pool);
}

async function deleteSaleCost(id, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar, id)
    .query('DELETE FROM SaleCostData WHERE Id = @id');
  return result.rowsAffected[0] > 0;
}

async function getMarginAnalysis({
  masterSku,
  masterSkuId,
  asinCode,
  sellerName,
  brand,
  category,
  dateFrom,
  dateTo
}, pool) {
  const request = pool.request();
  const whereClause = applySaleCostFilters({
    masterSku, masterSkuId, asinCode, sellerName, brand, category, dateFrom, dateTo
  }, request);

  const summaryResult = await request.query(`
    SELECT
      COUNT(*) as totalRecords,
      COUNT(DISTINCT sc.MasterSkuId) as totalMasterSkus,
      COUNT(DISTINCT sc.AsinCode) as totalAsins,
      AVG(CAST(sc.MrpPrice AS FLOAT)) as avgMrp,
      AVG(CAST(sc.ChannelPrice AS FLOAT)) as avgAsp,
      AVG(CAST(sc.FinalPurchaseCost AS FLOAT)) as avgPurchaseCost,
      AVG(CAST(sc.FinalSaleCost AS FLOAT)) as avgSaleCost,
      AVG(CAST(sc.PurchaseMarginPct AS FLOAT)) as avgPurchaseMarginPct,
      AVG(CAST(sc.SaleMarginPct AS FLOAT)) as avgSaleMarginPct,
      SUM(CAST(sc.MrpPrice AS FLOAT)) as totalMrp,
      SUM(CAST(sc.ChannelPrice AS FLOAT)) as totalAsp,
      SUM(CAST(sc.FinalPurchaseCost AS FLOAT)) as totalPurchaseCost,
      SUM(CAST(sc.FinalSaleCost AS FLOAT)) as totalSaleCost
    FROM SaleCostData sc
    JOIN MasterSkus ms ON sc.MasterSkuId = ms.Id
    ${whereClause}
  `);

  const byBrandResult = await request.query(`
    SELECT
      ms.Brand,
      COUNT(*) as recordCount,
      AVG(CAST(sc.MrpPrice AS FLOAT)) as avgMrp,
      AVG(CAST(sc.ChannelPrice AS FLOAT)) as avgAsp,
      AVG(CAST(sc.FinalSaleCost AS FLOAT)) as avgSaleCost,
      AVG(CAST(sc.SaleMarginPct AS FLOAT)) as avgSaleMarginPct,
      SUM(CAST(sc.FinalSaleCost AS FLOAT)) as totalSaleCost
    FROM SaleCostData sc
    JOIN MasterSkus ms ON sc.MasterSkuId = ms.Id
    ${whereClause}
    GROUP BY ms.Brand
    ORDER BY totalSaleCost DESC
  `);

  const byCategoryResult = await request.query(`
    SELECT
      ms.Category,
      COUNT(*) as recordCount,
      AVG(CAST(sc.MrpPrice AS FLOAT)) as avgMrp,
      AVG(CAST(sc.ChannelPrice AS FLOAT)) as avgAsp,
      AVG(CAST(sc.FinalSaleCost AS FLOAT)) as avgSaleCost,
      AVG(CAST(sc.SaleMarginPct AS FLOAT)) as avgSaleMarginPct
    FROM SaleCostData sc
    JOIN MasterSkus ms ON sc.MasterSkuId = ms.Id
    ${whereClause}
    GROUP BY ms.Category
    ORDER BY recordCount DESC
  `);

  const marginDistResult = await request.query(`
    SELECT
      band.marginBand,
      COUNT(*) as count
    FROM SaleCostData sc
    JOIN MasterSkus ms ON sc.MasterSkuId = ms.Id
    CROSS APPLY (
      SELECT
        CASE
          WHEN sc.SaleMarginPct < 0 THEN '< 0%'
          WHEN sc.SaleMarginPct < 10 THEN '0-10%'
          WHEN sc.SaleMarginPct < 20 THEN '10-20%'
          WHEN sc.SaleMarginPct < 30 THEN '20-30%'
          WHEN sc.SaleMarginPct < 40 THEN '30-40%'
          ELSE '40%+'
        END as marginBand,
        CASE
          WHEN sc.SaleMarginPct < 0 THEN 1
          WHEN sc.SaleMarginPct < 10 THEN 2
          WHEN sc.SaleMarginPct < 20 THEN 3
          WHEN sc.SaleMarginPct < 30 THEN 4
          WHEN sc.SaleMarginPct < 40 THEN 5
          ELSE 6
        END as bandOrder
    ) band
    ${whereClause}
    AND sc.SaleMarginPct IS NOT NULL
    GROUP BY band.marginBand, band.bandOrder
    ORDER BY band.bandOrder
  `);

  return {
    summary: summaryResult.recordset[0],
    byBrand: byBrandResult.recordset,
    byCategory: byCategoryResult.recordset,
    marginDistribution: marginDistResult.recordset
  };
}

async function getMasterSkuProfitability({
  masterSku,
  masterSkuId,
  asinCode,
  brand,
  category,
  dateFrom,
  dateTo
}, pool) {
  const request = pool.request();
  const whereClause = applySaleCostFilters({
    masterSku, masterSkuId, asinCode, brand, category, dateFrom, dateTo
  }, request);

  const result = await request.query(`
    SELECT
      ms.Id as masterSkuId,
      ms.MasterSku,
      ms.ProductName,
      ms.Brand,
      ms.Category,
      ms.Type,
      COUNT(sc.Id) as saleCostRecords,
      AVG(CAST(sc.MrpPrice AS FLOAT)) as avgMrp,
      AVG(CAST(sc.ChannelPrice AS FLOAT)) as avgAsp,
      AVG(CAST(sc.FinalPurchaseCost AS FLOAT)) as avgPurchaseCost,
      AVG(CAST(sc.FinalSaleCost AS FLOAT)) as avgSaleCost,
      AVG(CAST(sc.SaleMarginPct AS FLOAT)) as avgSaleMarginPct,
      AVG(CAST(sc.PurchaseMarginPct AS FLOAT)) as avgPurchaseMarginPct,
      MIN(CAST(sc.MrpPrice AS FLOAT)) as minMrp,
      MAX(CAST(sc.MrpPrice AS FLOAT)) as maxMrp,
      MIN(CAST(sc.ChannelPrice AS FLOAT)) as minAsp,
      MAX(CAST(sc.ChannelPrice AS FLOAT)) as maxAsp,
      COUNT(DISTINCT sc.AsinCode) as marketplaceCount
    FROM MasterSkus ms
    INNER JOIN SaleCostData sc ON ms.Id = sc.MasterSkuId
    ${whereClause}
    GROUP BY ms.Id, ms.MasterSku, ms.ProductName, ms.Brand, ms.Category, ms.Type
    ORDER BY avgSaleMarginPct DESC
  `);

  return result.recordset;
}

async function exportSaleCostData(filters = {}, pool) {
  const request = pool.request();
  const whereClause = applySaleCostFilters({
    search: filters.search,
    masterSku: filters.masterSku,
    masterSkuId: filters.masterSkuId,
    asinCode: filters.asinCode,
    sellerName: filters.sellerName,
    brand: filters.brand,
    category: filters.category,
    batchId: filters.batchId,
    dateFrom: filters.dateFrom || filters.startDate,
    dateTo: filters.dateTo || filters.endDate
  }, request);

  const result = await request.query(`
    SELECT
      ms.MasterSku,
      ms.ProductName,
      ms.Brand,
      ms.Category,
      ms.Type,
      sc.SellerName,
      sc.AsinCode,
      sc.SellerSku,
      sc.MrpPrice,
      sc.ChannelPrice,
      sc.PurchaseMarginPct,
      sc.PurchaseCost,
      sc.PurchaseTaxPct,
      sc.PurchaseTaxAmt,
      sc.FinalPurchaseCost,
      sc.SaleMarginPct,
      sc.SaleCost,
      sc.SaleTaxPct,
      sc.SaleTaxAmt,
      sc.FinalSaleCost,
      sc.UploadBatchId,
      sc.SourceFileName,
      sc.CreatedAt
    FROM SaleCostData sc
    JOIN MasterSkus ms ON sc.MasterSkuId = ms.Id
    ${whereClause}
    ORDER BY sc.CreatedAt DESC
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
  exportSaleCostData
};
