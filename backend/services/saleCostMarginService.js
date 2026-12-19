'use strict';

const { sql, getPool, executeWithRetry } = require('../database/db');
const { buildInClause } = require('../utils/sqlHelpers');

/**
 * Sale Cost Margin Query Service
 * Handles querying and analytics for sale cost data
 */

// Query sale cost data with filters
async function querySaleCostData({
  page = 1,
  limit = 100,
  masterSku,
  asinCode,
  sellerName,
  brand,
  category,
  dateFrom,
  dateTo,
  sortBy = 'CreatedAt',
  sortOrder = 'DESC'
}, pool) {
  const offset = (page - 1) * limit;
  const request = pool.request();

  let whereClause = 'WHERE 1=1';

  if (masterSku) {
    whereClause += ' AND ms.MasterSku LIKE @masterSku';
    request.input('masterSku', sql.NVarChar, `%${masterSku}%`);
  }
  if (asinCode) {
    whereClause += ' AND sc.AsinCode = @asinCode';
    request.input('asinCode', sql.VarChar, asinCode);
  }
  if (sellerName) {
    whereClause += ' AND sc.SellerName LIKE @sellerName';
    request.input('sellerName', sql.NVarChar, `%${sellerName}%`);
  }
  if (brand) {
    whereClause += ' AND ms.Brand = @brand';
    request.input('brand', sql.NVarChar, brand);
  }
  if (category) {
    whereClause += ' AND ms.Category = @category';
    request.input('category', sql.NVarChar, category);
  }
  if (dateFrom) {
    whereClause += ' AND sc.CreatedAt >= @dateFrom';
    request.input('dateFrom', sql.DateTime2, dateFrom);
  }
  if (dateTo) {
    whereClause += ' AND sc.CreatedAt < DATEADD(day, 1, @dateTo)';
    request.input('dateTo', sql.Date, dateTo);
  }

  const allowedSort = ['CreatedAt', 'UpdatedAt', 'mrpPrice', 'channelPrice', 'finalSaleCost', 'saleMarginPct', 'finalPurchaseCost', 'purchaseMarginPct'];
  const safeSortBy = allowedSort.includes(sortBy) ? sortBy : 'CreatedAt';
  const safeSortOrder = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

  // Count total
  const countResult = await request.query(`
    SELECT COUNT(*) as total
    FROM SaleCostData sc
    JOIN MasterSkus ms ON sc.MasterSkuId = ms.Id
    ${whereClause}
  `);
  const total = countResult.recordset[0].total;

  // Get data with Master SKU info
  const dataResult = await request
    .input('offset', sql.Int, offset)
    .input('limit', sql.Int, limit)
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
        ms.WeightUnit
      FROM SaleCostData sc
      JOIN MasterSkus ms ON sc.MasterSkuId = ms.Id
      ${whereClause}
      ORDER BY sc.${safeSortBy} ${safeSortOrder}
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);

  return {
    data: dataResult.recordset,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
  };
}

// Get sale cost by ID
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
        ms.Dimensions
      FROM SaleCostData sc
      JOIN MasterSkus ms ON sc.MasterSkuId = ms.Id
      WHERE sc.Id = @id
    `);
  return result.recordset[0] || null;
}

// Update sale cost record
async function updateSaleCost(id, updateData, pool) {
  const allowedFields = [
    'sellerName', 'sellerSku', 'mrpPrice', 'channelPrice',
    'purchaseMarginPct', 'purchaseCost', 'purchaseTaxPct', 'purchaseTaxAmt', 'finalPurchaseCost',
    'saleMarginPct', 'saleCost', 'saleTaxPct', 'saleTaxAmt', 'finalSaleCost'
  ];

  const updateFields = [];
  const request = pool.request().input('id', sql.VarChar, id);
  const numericFields = allowedFields.filter(field => field !== 'sellerName' && field !== 'sellerSku');
  for (const field of numericFields) {
    const value = updateData[field];
    if (value === undefined || value === null) continue;
    if (!Number.isFinite(Number(value))) throw new Error(`${field} must be numeric`);
    if (!field.toLowerCase().includes('margin') && !field.toLowerCase().includes('pct') && Number(value) < 0) {
      throw new Error(`${field} cannot be negative`);
    }
  }

  for (const field of allowedFields) {
    if (updateData[field] !== undefined) {
      const columnMap = {
        sellerName: 'SellerName', sellerSku: 'SellerSku', mrpPrice: 'MrpPrice',
        channelPrice: 'ChannelPrice', purchaseMarginPct: 'PurchaseMarginPct',
        purchaseCost: 'PurchaseCost', purchaseTaxPct: 'PurchaseTaxPct',
        purchaseTaxAmt: 'PurchaseTaxAmt', finalPurchaseCost: 'FinalPurchaseCost',
        saleMarginPct: 'SaleMarginPct', saleCost: 'SaleCost', saleTaxPct: 'SaleTaxPct',
        saleTaxAmt: 'SaleTaxAmt', finalSaleCost: 'FinalSaleCost'
      };
      updateFields.push(`${columnMap[field]} = @${field}`);
      if (field.includes('Price') || field.includes('Cost') || field.includes('Amt') || field.includes('Final')) {
        request.input(field, sql.Decimal(18,2), updateData[field]);
      } else if (field.includes('Margin') || field.includes('Tax') || field.includes('Pct')) {
        request.input(field, sql.Decimal(8,4), updateData[field]);
      } else {
        request.input(field, sql.NVarChar, updateData[field]);
      }
    }
  }

  if (updateFields.length === 0) return getSaleCostById(id, pool);

  updateFields.push('UpdatedAt = dbo.GetEnvDate()');
  await request.query(`UPDATE SaleCostData SET ${updateFields.join(', ')} WHERE Id = @id`);

  return getSaleCostById(id, pool);
}

// Delete sale cost record
async function deleteSaleCost(id, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar, id)
    .query('DELETE FROM SaleCostData WHERE Id = @id');
  return result.rowsAffected[0] > 0;
}

// Get margin analysis analytics
async function getMarginAnalysis({
  masterSku,
  asinCode,
  sellerName,
  brand,
  category,
  dateFrom,
  dateTo
}, pool) {
  const request = pool.request();

  let whereClause = 'WHERE 1=1';

  if (masterSku) {
    whereClause += ' AND ms.MasterSku LIKE @masterSku';
    request.input('masterSku', sql.NVarChar, `%${masterSku}%`);
  }
  if (asinCode) {
    whereClause += ' AND sc.AsinCode = @asinCode';
    request.input('asinCode', sql.VarChar, asinCode);
  }
  if (sellerName) {
    whereClause += ' AND sc.SellerName LIKE @sellerName';
    request.input('sellerName', sql.NVarChar, `%${sellerName}%`);
  }
  if (brand) {
    whereClause += ' AND ms.Brand = @brand';
    request.input('brand', sql.NVarChar, brand);
  }
  if (category) {
    whereClause += ' AND ms.Category = @category';
    request.input('category', sql.NVarChar, category);
  }
  if (dateFrom) {
    whereClause += ' AND sc.CreatedAt >= @dateFrom';
    request.input('dateFrom', sql.DateTime2, dateFrom);
  }
  if (dateTo) {
    whereClause += ' AND sc.CreatedAt < DATEADD(day, 1, @dateTo)';
    request.input('dateTo', sql.Date, dateTo);
  }

  // Overall summary
  const summaryResult = await request.query(`
    SELECT
      COUNT(*) as totalRecords,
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

  // By Brand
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

  // By Category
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

  // Margin distribution
  const marginDistResult = await request.query(`
    SELECT
      CASE
        WHEN sc.SaleMarginPct < 0 THEN '< 0%'
        WHEN sc.SaleMarginPct < 10 THEN '0-10%'
        WHEN sc.SaleMarginPct < 20 THEN '10-20%'
        WHEN sc.SaleMarginPct < 30 THEN '20-30%'
        WHEN sc.SaleMarginPct < 40 THEN '30-40%'
        ELSE '40%+'
      END as marginBand,
      COUNT(*) as count
    FROM SaleCostData sc
    JOIN MasterSkus ms ON sc.MasterSkuId = ms.Id
    ${whereClause}
    AND sc.SaleMarginPct IS NOT NULL
    GROUP BY
      CASE
        WHEN sc.SaleMarginPct < 0 THEN '< 0%'
        WHEN sc.SaleMarginPct < 10 THEN '0-10%'
        WHEN sc.SaleMarginPct < 20 THEN '10-20%'
        WHEN sc.SaleMarginPct < 30 THEN '20-30%'
        WHEN sc.SaleMarginPct < 40 THEN '30-40%'
        ELSE '40%+'
      END
    ORDER BY marginBand
  `);

  return {
    summary: summaryResult.recordset[0],
    byBrand: byBrandResult.recordset,
    byCategory: byCategoryResult.recordset,
    marginDistribution: marginDistResult.recordset
  };
}

// Get Master SKU profitability (cross-marketplace)
async function getMasterSkuProfitability({
  masterSku,
  brand,
  category,
  dateFrom,
  dateTo
}, pool) {
  const request = pool.request();

  let whereClause = 'WHERE 1=1';

  if (masterSku) {
    whereClause += ' AND ms.MasterSku LIKE @masterSku';
    request.input('masterSku', sql.NVarChar, `%${masterSku}%`);
  }
  if (brand) {
    whereClause += ' AND ms.Brand = @brand';
    request.input('brand', sql.NVarChar, brand);
  }
  if (category) {
    whereClause += ' AND ms.Category = @category';
    request.input('category', sql.NVarChar, category);
  }
  if (dateFrom) {
    whereClause += ' AND sc.CreatedAt >= @dateFrom';
    request.input('dateFrom', sql.DateTime2, dateFrom);
  }
  if (dateTo) {
    whereClause += ' AND sc.CreatedAt < DATEADD(day, 1, @dateTo)';
    request.input('dateTo', sql.Date, dateTo);
  }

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
      -- Count distinct ASINs (marketplaces)
      COUNT(DISTINCT sc.AsinCode) as marketplaceCount
    FROM MasterSkus ms
    LEFT JOIN SaleCostData sc ON ms.Id = sc.MasterSkuId ${whereClause.replace('WHERE 1=1', '').trim() ? 'AND' : ''} ${whereClause.replace('WHERE 1=1', '')}
    GROUP BY ms.Id, ms.MasterSku, ms.ProductName, ms.Brand, ms.Category, ms.Type
    HAVING COUNT(sc.Id) > 0
    ORDER BY avgSaleMarginPct DESC
  `);

  return result.recordset;
}

// Export sale cost data
async function exportSaleCostData(filters, pool) {
  const request = pool.request();

  let whereClause = 'WHERE 1=1';
  if (filters.masterSku) { whereClause += ' AND ms.MasterSku LIKE @masterSku'; request.input('masterSku', sql.NVarChar, `%${filters.masterSku}%`); }
  if (filters.asinCode) { whereClause += ' AND sc.AsinCode = @asinCode'; request.input('asinCode', sql.VarChar, filters.asinCode); }
  if (filters.sellerName) { whereClause += ' AND sc.SellerName LIKE @sellerName'; request.input('sellerName', sql.NVarChar, `%${filters.sellerName}%`); }
  if (filters.brand) { whereClause += ' AND ms.Brand = @brand'; request.input('brand', sql.NVarChar, filters.brand); }
  if (filters.category) { whereClause += ' AND ms.Category = @category'; request.input('category', sql.NVarChar, filters.category); }
  if (filters.batchId) { whereClause += ' AND sc.UploadBatchId = @batchId'; request.input('batchId', sql.VarChar, filters.batchId); }
  if (filters.dateFrom) { whereClause += ' AND sc.CreatedAt >= @dateFrom'; request.input('dateFrom', sql.DateTime2, filters.dateFrom); }
  if (filters.dateTo) { whereClause += ' AND sc.CreatedAt < DATEADD(day, 1, @dateTo)'; request.input('dateTo', sql.Date, filters.dateTo); }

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