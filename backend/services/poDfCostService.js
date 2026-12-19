'use strict';

const { sql, getPool, executeWithRetry } = require('../database/db');
const { buildInClause } = require('../utils/sqlHelpers');

/**
 * PO/DF Cost Query Service
 * Handles querying and analytics for PO/DF cost data
 */

// Query PO/DF cost data with filters
async function queryPoDfCostData({
  page = 1,
  limit = 100,
  asinCode,
  vendorCode,
  codeType, // 'PO' or 'DF'
  replenishmentStatus,
  dateFrom,
  dateTo,
  sortBy = 'CreatedAt',
  sortOrder = 'DESC'
}, pool) {
  const offset = (page - 1) * limit;
  const request = pool.request();

  let whereClause = 'WHERE 1=1';

  if (asinCode) {
    whereClause += ' AND p.AsinCode = @asinCode';
    request.input('asinCode', sql.VarChar, asinCode);
  }
  if (vendorCode) {
    whereClause += ' AND vc.VendorCode = @vendorCode';
    request.input('vendorCode', sql.NVarChar, vendorCode.toUpperCase());
  }
  if (codeType) {
    whereClause += ' AND p.CodeType = @codeType';
    request.input('codeType', sql.NVarChar, codeType.toUpperCase());
  }
  if (replenishmentStatus) {
    whereClause += ' AND p.ReplenishmentStatus = @replenishmentStatus';
    request.input('replenishmentStatus', sql.NVarChar, replenishmentStatus);
  }
  if (dateFrom) {
    whereClause += ' AND p.ProposedEffectiveDate >= @dateFrom';
    request.input('dateFrom', sql.Date, dateFrom);
  }
  if (dateTo) {
    whereClause += ' AND p.ProposedEffectiveDate <= @dateTo';
    request.input('dateTo', sql.Date, dateTo);
  }

  const allowedSort = ['CreatedAt', 'UpdatedAt', 'ProposedEffectiveDate', 'CostPrice', 'CurrentCost', 'AsinCode', 'VendorCode'];
  const safeSortBy = allowedSort.includes(sortBy) ? sortBy : 'CreatedAt';
  const safeSortOrder = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

  // Count total
  const countResult = await request.query(`
    SELECT COUNT(*) as total
    FROM PoDfCostData p
    JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
    ${whereClause}
  `);
  const total = countResult.recordset[0].total;

  // Get data with Vendor Code info
  const dataResult = await request
    .input('offset', sql.Int, offset)
    .input('limit', sql.Int, limit)
    .query(`
      SELECT
        p.*,
        vc.VendorCode,
        vc.VendorName,
        vc.CodeType as VendorCodeType,
        a.Title as AsinTitle,
        a.SellerId
      FROM PoDfCostData p
      JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
      LEFT JOIN Asins a ON p.AsinCode = a.AsinCode
      ${whereClause}
      ORDER BY p.${safeSortBy} ${safeSortOrder}
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);

  return {
    data: dataResult.recordset,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
  };
}

// Get PO/DF cost by ID
async function getPoDfCostById(id, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar, id)
    .query(`
      SELECT
        p.*,
        vc.VendorCode,
        vc.VendorName,
        vc.CodeType as VendorCodeType,
        a.Title as AsinTitle,
        a.SellerId
      FROM PoDfCostData p
      JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
      LEFT JOIN Asins a ON p.AsinCode = a.AsinCode
      WHERE p.Id = @id
    `);
  return result.recordset[0] || null;
}

// Get both PO and DF for a specific ASIN (critical feature!)
async function getPoDfForAsin(asinCode, pool) {
  const result = await pool.request()
    .input('asinCode', sql.VarChar, asinCode)
    .query(`
      SELECT
        p.*,
        vc.VendorCode,
        vc.VendorName,
        vc.CodeType as VendorCodeType
      FROM PoDfCostData p
      JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
      WHERE p.AsinCode = @asinCode
      ORDER BY p.CodeType, vc.VendorCode
    `);

  const poRecords = result.recordset.filter(r => r.CodeType === 'PO');
  const dfRecords = result.recordset.filter(r => r.CodeType === 'DF');

  return {
    asinCode,
    po: poRecords,
    df: dfRecords,
    hasBoth: poRecords.length > 0 && dfRecords.length > 0
  };
}

// Get PO vs DF comparison for ASINs
async function getPoDfComparison({
  asinCodes,
  vendorCode,
  dateFrom,
  dateTo
}, pool) {
  const request = pool.request();

  let whereClause = 'WHERE 1=1';

  if (asinCodes && asinCodes.length > 0) {
    const inClause = buildInClause(request, 'asin', asinCodes);
    whereClause += ` AND p.AsinCode IN (${inClause})`;
  }
  if (vendorCode) {
    whereClause += ' AND vc.VendorCode = @vendorCode';
    request.input('vendorCode', sql.NVarChar, vendorCode.toUpperCase());
  }
  if (dateFrom) {
    whereClause += ' AND p.ProposedEffectiveDate >= @dateFrom';
    request.input('dateFrom', sql.Date, dateFrom);
  }
  if (dateTo) {
    whereClause += ' AND p.ProposedEffectiveDate <= @dateTo';
    request.input('dateTo', sql.Date, dateTo);
  }

  // Get PO and DF side by side for comparison
  const result = await request.query(`
    SELECT
      p.AsinCode,
      a.Title as AsinTitle,
      vc.VendorCode,
      vc.VendorName,
      p.CodeType,
      p.CostPrice,
      p.CurrentCost,
      p.ProposedEffectiveDate,
      p.ReplenishmentStatus,
      p.ModelNumber,
      p.ExternalId
    FROM PoDfCostData p
    JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
    LEFT JOIN Asins a ON p.AsinCode = a.AsinCode
    ${whereClause}
    ORDER BY p.AsinCode, p.CodeType, vc.VendorCode
  `);

  // Group by ASIN for comparison
  const comparison = {};
  for (const row of result.recordset) {
    if (!comparison[row.AsinCode]) {
      comparison[row.AsinCode] = {
        asinCode: row.AsinCode,
        asinTitle: row.AsinTitle,
        po: [],
        df: []
      };
    }
    if (row.CodeType === 'PO') {
      comparison[row.AsinCode].po.push(row);
    } else {
      comparison[row.AsinCode].df.push(row);
    }
  }

  // Calculate differences
  const comparisonArray = Object.values(comparison).map(item => {
    const poCost = item.po.reduce((sum, p) => sum + (p.CostPrice || 0), 0) / (item.po.length || 1);
    const dfCost = item.df.reduce((sum, p) => sum + (p.CostPrice || 0), 0) / (item.df.length || 1);

    return {
      ...item,
      avgPoCost: poCost,
      avgDfCost: dfCost,
      costDifference: dfCost - poCost,
      costDifferencePct: poCost > 0 ? ((dfCost - poCost) / poCost) * 100 : null,
      hasPo: item.po.length > 0,
      hasDf: item.df.length > 0
    };
  });

  return comparisonArray;
}

// Update PO/DF cost record
async function updatePoDfCost(id, updateData, pool) {
  const allowedFields = [
    'externalId', 'modelNumber', 'productDescription', 'replenishmentStatus',
    'proposedEffectiveDate', 'currentCost', 'costPrice',
    'currentCostCurrency', 'costCurrency'
  ];

  const updateFields = [];
  const request = pool.request().input('id', sql.VarChar, id);

  for (const field of allowedFields) {
    if (updateData[field] !== undefined) {
      updateFields.push(`${field} = @${field}`);
      if (field === 'proposedEffectiveDate') {
        request.input(field, sql.Date, updateData[field]);
      } else if (field === 'currentCost' || field === 'costPrice') {
        request.input(field, sql.Decimal(18,4), updateData[field]);
      } else if (field === 'currentCostCurrency' || field === 'costCurrency') {
        request.input(field, sql.Char(3), updateData[field]);
      } else {
        request.input(field, sql.NVarChar, updateData[field]);
      }
    }
  }

  // Note: vendorCodeId, asinCode, codeType are immutable

  if (updateFields.length === 0) return getPoDfCostById(id, pool);

  updateFields.push('UpdatedAt = dbo.GetEnvDate()');
  await request.query(`UPDATE PoDfCostData SET ${updateFields.join(', ')} WHERE Id = @id`);

  return getPoDfCostById(id, pool);
}

// Delete PO/DF cost record
async function deletePoDfCost(id, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar, id)
    .query('DELETE FROM PoDfCostData WHERE Id = @id');
  return result.rowsAffected[0] > 0;
}

// Get PO/DF analytics
async function getPoDfAnalytics({
  vendorCode,
  codeType,
  dateFrom,
  dateTo
}, pool) {
  const request = pool.request();

  let whereClause = 'WHERE 1=1';

  if (vendorCode) {
    whereClause += ' AND vc.VendorCode = @vendorCode';
    request.input('vendorCode', sql.NVarChar, vendorCode.toUpperCase());
  }
  if (codeType) {
    whereClause += ' AND p.CodeType = @codeType';
    request.input('codeType', sql.NVarChar, codeType.toUpperCase());
  }
  if (dateFrom) {
    whereClause += ' AND p.ProposedEffectiveDate >= @dateFrom';
    request.input('dateFrom', sql.Date, dateFrom);
  }
  if (dateTo) {
    whereClause += ' AND p.ProposedEffectiveDate <= @dateTo';
    request.input('dateTo', sql.Date, dateTo);
  }

  // Summary by code type
  const summaryResult = await request.query(`
    SELECT
      p.CodeType,
      COUNT(*) as recordCount,
      COUNT(DISTINCT p.AsinCode) as uniqueAsins,
      COUNT(DISTINCT vc.VendorCode) as uniqueVendors,
      AVG(CAST(p.CostPrice AS FLOAT)) as avgCostPrice,
      AVG(CAST(p.CurrentCost AS FLOAT)) as avgCurrentCost,
      MIN(CAST(p.CostPrice AS FLOAT)) as minCostPrice,
      MAX(CAST(p.CostPrice AS FLOAT)) as maxCostPrice,
      SUM(CAST(p.CostPrice AS FLOAT)) as totalCostPrice
    FROM PoDfCostData p
    JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
    ${whereClause}
    GROUP BY p.CodeType
  `);

  // By vendor
  const byVendorResult = await request.query(`
    SELECT
      vc.VendorCode,
      vc.VendorName,
      p.CodeType,
      COUNT(*) as recordCount,
      COUNT(DISTINCT p.AsinCode) as uniqueAsins,
      AVG(CAST(p.CostPrice AS FLOAT)) as avgCostPrice,
      SUM(CAST(p.CostPrice AS FLOAT)) as totalCostPrice
    FROM PoDfCostData p
    JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
    ${whereClause}
    GROUP BY vc.VendorCode, vc.VendorName, p.CodeType
    ORDER BY p.CodeType, totalCostPrice DESC
  `);

  // By replenishment status
  const byStatusResult = await request.query(`
    SELECT
      p.ReplenishmentStatus,
      p.CodeType,
      COUNT(*) as recordCount,
      AVG(CAST(p.CostPrice AS FLOAT)) as avgCostPrice
    FROM PoDfCostData p
    JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
    ${whereClause}
    AND p.ReplenishmentStatus IS NOT NULL
    GROUP BY p.ReplenishmentStatus, p.CodeType
    ORDER BY p.CodeType, recordCount DESC
  `);

  // Cost distribution
  const costDistResult = await request.query(`
    SELECT
      p.CodeType,
      CASE
        WHEN p.CostPrice < 100 THEN '< 100'
        WHEN p.CostPrice < 500 THEN '100-500'
        WHEN p.CostPrice < 1000 THEN '500-1000'
        WHEN p.CostPrice < 2000 THEN '1000-2000'
        ELSE '2000+'
      END as costBand,
      COUNT(*) as count
    FROM PoDfCostData p
    JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
    ${whereClause}
    AND p.CostPrice IS NOT NULL
    GROUP BY p.CodeType,
      CASE
        WHEN p.CostPrice < 100 THEN '< 100'
        WHEN p.CostPrice < 500 THEN '100-500'
        WHEN p.CostPrice < 1000 THEN '500-1000'
        WHEN p.CostPrice < 2000 THEN '1000-2000'
        ELSE '2000+'
      END
    ORDER BY p.CodeType, costBand
  `);

  return {
    summary: summaryResult.recordset,
    byVendor: byVendorResult.recordset,
    byReplenishmentStatus: byStatusResult.recordset,
    costDistribution: costDistResult.recordset
  };
}

// Export PO/DF cost data
async function exportPoDfCostData(filters, pool) {
  const request = pool.request();

  let whereClause = 'WHERE 1=1';
  if (filters.asinCode) { whereClause += ' AND p.AsinCode = @asinCode'; request.input('asinCode', sql.VarChar, filters.asinCode); }
  if (filters.vendorCode) { whereClause += ' AND vc.VendorCode = @vendorCode'; request.input('vendorCode', sql.NVarChar, filters.vendorCode.toUpperCase()); }
  if (filters.codeType) { whereClause += ' AND p.CodeType = @codeType'; request.input('codeType', sql.NVarChar, filters.codeType.toUpperCase()); }
  if (filters.replenishmentStatus) { whereClause += ' AND p.ReplenishmentStatus = @replenishmentStatus'; request.input('replenishmentStatus', sql.NVarChar, filters.replenishmentStatus); }
  if (filters.batchId) { whereClause += ' AND p.UploadBatchId = @batchId'; request.input('batchId', sql.VarChar, filters.batchId); }
  if (filters.dateFrom) { whereClause += ' AND p.ProposedEffectiveDate >= @dateFrom'; request.input('dateFrom', sql.Date, filters.dateFrom); }
  if (filters.dateTo) { whereClause += ' AND p.ProposedEffectiveDate <= @dateTo'; request.input('dateTo', sql.Date, filters.dateTo); }

  const result = await request.query(`
    SELECT
      p.AsinCode,
      a.Title as AsinTitle,
      vc.VendorCode,
      vc.VendorName,
      p.CodeType,
      p.ExternalId,
      p.ModelNumber,
      p.ProductDescription,
      p.ReplenishmentStatus,
      p.ProposedEffectiveDate,
      p.CurrentCost,
      p.CostPrice,
      p.CurrentCostCurrency,
      p.CostCurrency,
      p.UploadBatchId,
      p.CreatedAt
    FROM PoDfCostData p
    JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
    LEFT JOIN Asins a ON p.AsinCode = a.AsinCode
    ${whereClause}
    ORDER BY p.AsinCode, p.CodeType, vc.VendorCode
  `);

  return result.recordset;
}

// Get ASINs that have both PO and DF (for validation)
async function getAsinsWithBothPoAndDf(pool) {
  const result = await pool.request().query(`
    SELECT
      p.AsinCode,
      a.Title as AsinTitle,
      COUNT(CASE WHEN p.CodeType = 'PO' THEN 1 END) as poCount,
      COUNT(CASE WHEN p.CodeType = 'DF' THEN 1 END) as dfCount
    FROM PoDfCostData p
    LEFT JOIN Asins a ON p.AsinCode = a.AsinCode
    GROUP BY p.AsinCode, a.Title
    HAVING COUNT(CASE WHEN p.CodeType = 'PO' THEN 1 END) > 0
       AND COUNT(CASE WHEN p.CodeType = 'DF' THEN 1 END) > 0
    ORDER BY p.AsinCode
  `);
  return result.recordset;
}

module.exports = {
  queryPoDfCostData,
  getPoDfCostById,
  getPoDfForAsin,
  getPoDfComparison,
  updatePoDfCost,
  deletePoDfCost,
  getPoDfAnalytics,
  exportPoDfCostData,
  getAsinsWithBothPoAndDf
};