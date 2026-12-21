'use strict';

const { sql } = require('../database/db');
const { buildInClause } = require('../utils/sqlHelpers');

/**
 * PO/DF Cost Query Service
 * Handles querying and analytics for PO/DF cost data
 */

const SORT_COLUMN_MAP = {
  createdAt: 'p.CreatedAt',
  CreatedAt: 'p.CreatedAt',
  updatedAt: 'p.UpdatedAt',
  UpdatedAt: 'p.UpdatedAt',
  proposedEffectiveDate: 'p.ProposedEffectiveDate',
  ProposedEffectiveDate: 'p.ProposedEffectiveDate',
  cost: 'p.CostPrice',
  costPrice: 'p.CostPrice',
  CostPrice: 'p.CostPrice',
  currentCost: 'p.CurrentCost',
  CurrentCost: 'p.CurrentCost',
  asinCode: 'p.AsinCode',
  AsinCode: 'p.AsinCode',
  codeType: 'p.CodeType',
  CodeType: 'p.CodeType',
  vendorCode: 'vc.VendorCode',
  VendorCode: 'vc.VendorCode',
  vendorName: 'vc.VendorName',
  VendorName: 'vc.VendorName',
  eanUpc: 'p.ExternalId',
  ExternalId: 'p.ExternalId',
  modelNumber: 'p.ModelNumber',
  ModelNumber: 'p.ModelNumber',
  batchId: 'p.UploadBatchId',
  batchNumber: 'p.UploadBatchId',
  UploadBatchId: 'p.UploadBatchId'
};

function applyPoDfFilters({
  search,
  asinCode,
  asinCodes,
  vendorCode,
  vendorCodeId,
  codeType,
  replenishmentStatus,
  batchId,
  dateFrom,
  dateTo
}, request) {
  const conditions = [];

  if (search) {
    conditions.push('(p.AsinCode LIKE @search OR vc.VendorCode LIKE @search OR vc.VendorName LIKE @search OR p.ModelNumber LIKE @search OR p.ExternalId LIKE @search)');
    request.input('search', sql.NVarChar, `%${search}%`);
  }
  if (asinCode) {
    conditions.push('p.AsinCode = @asinCode');
    request.input('asinCode', sql.VarChar, asinCode);
  }
  if (Array.isArray(asinCodes) && asinCodes.length > 0) {
    const inClause = buildInClause(request, 'asin', asinCodes);
    conditions.push(`p.AsinCode IN (${inClause})`);
  }
  if (vendorCode) {
    conditions.push('vc.VendorCode = @vendorCode');
    request.input('vendorCode', sql.NVarChar, String(vendorCode).toUpperCase());
  }
  if (vendorCodeId) {
    conditions.push('p.VendorCodeId = @vendorCodeId');
    request.input('vendorCodeId', sql.VarChar, vendorCodeId);
  }
  if (codeType) {
    conditions.push('p.CodeType = @codeType');
    request.input('codeType', sql.NVarChar, String(codeType).toUpperCase());
  }
  if (replenishmentStatus) {
    conditions.push('p.ReplenishmentStatus = @replenishmentStatus');
    request.input('replenishmentStatus', sql.NVarChar, replenishmentStatus);
  }
  if (batchId) {
    conditions.push('p.UploadBatchId = @batchId');
    request.input('batchId', sql.VarChar, batchId);
  }
  if (dateFrom) {
    conditions.push('p.ProposedEffectiveDate >= @dateFrom');
    request.input('dateFrom', sql.Date, dateFrom);
  }
  if (dateTo) {
    conditions.push('p.ProposedEffectiveDate <= @dateTo');
    request.input('dateTo', sql.Date, dateTo);
  }

  return conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : 'WHERE 1=1';
}

async function queryPoDfCostData({
  page = 1,
  limit = 100,
  search,
  asinCode,
  vendorCode,
  vendorCodeId,
  codeType,
  replenishmentStatus,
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

  const whereClause = applyPoDfFilters({
    search, asinCode, vendorCode, vendorCodeId, codeType, replenishmentStatus, batchId, dateFrom, dateTo
  }, request);

  const safeSortCol = SORT_COLUMN_MAP[sortBy] || 'p.CreatedAt';
  const safeSortOrder = String(sortOrder).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

  const countResult = await request.query(`
    SELECT COUNT(*) as total
    FROM PoDfCostData p
    JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
    ${whereClause}
  `);
  const total = countResult.recordset[0].total;

  const dataResult = await request
    .input('offset', sql.Int, offset)
    .input('limit', sql.Int, safeLimit)
    .query(`
      SELECT
        p.*,
        vc.VendorCode,
        vc.VendorName,
        vc.CodeType as VendorCodeType,
        a.Title as AsinTitle,
        a.SellerId,
        b.FileName as BatchFileName
      FROM PoDfCostData p
      JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
      OUTER APPLY (
        SELECT TOP 1 Title, SellerId
        FROM Asins a
        WHERE a.AsinCode = p.AsinCode
        ORDER BY a.Id
      ) a
      LEFT JOIN SaleCostUploadBatches b ON p.UploadBatchId = b.Id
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
      OUTER APPLY (
        SELECT TOP 1 Title, SellerId
        FROM Asins a
        WHERE a.AsinCode = p.AsinCode
        ORDER BY a.Id
      ) a
      WHERE p.Id = @id
    `);
  return result.recordset[0] || null;
}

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
      ORDER BY p.CodeType, p.ProposedEffectiveDate DESC, p.CreatedAt DESC, vc.VendorCode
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

async function getPoDfComparison({
  asinCode,
  asinCodes,
  vendorCode,
  vendorCodeId,
  codeType,
  dateFrom,
  dateTo
}, pool) {
  const request = pool.request();
  const whereClause = applyPoDfFilters({
    asinCode, asinCodes, vendorCode, vendorCodeId, codeType, dateFrom, dateTo
  }, request);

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
      p.ExternalId,
      p.CreatedAt
    FROM PoDfCostData p
    JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
    OUTER APPLY (
      SELECT TOP 1 Title
      FROM Asins a
      WHERE a.AsinCode = p.AsinCode
      ORDER BY a.Id
    ) a
    ${whereClause}
    ORDER BY p.AsinCode, p.CodeType, p.ProposedEffectiveDate DESC, p.CreatedAt DESC, vc.VendorCode
  `);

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

  return Object.values(comparison).map(item => {
    const poCosts = item.po.map(p => Number(p.CostPrice)).filter(v => Number.isFinite(v));
    const dfCosts = item.df.map(d => Number(d.CostPrice)).filter(v => Number.isFinite(v));
    const avgPoCost = poCosts.length > 0 ? poCosts.reduce((s, v) => s + v, 0) / poCosts.length : null;
    const avgDfCost = dfCosts.length > 0 ? dfCosts.reduce((s, v) => s + v, 0) / dfCosts.length : null;
    const hasBoth = avgPoCost !== null && avgDfCost !== null;
    const costDifference = hasBoth ? avgDfCost - avgPoCost : null;
    const costDifferencePct = hasBoth && avgPoCost > 0 ? ((avgDfCost - avgPoCost) / avgPoCost) * 100 : null;

    return {
      ...item,
      avgPoCost,
      avgDfCost,
      costDifference,
      costDifferencePct,
      hasPo: item.po.length > 0,
      hasDf: item.df.length > 0,
      hasBoth
    };
  });
}

async function updatePoDfCost(id, updateData, pool) {
  const fieldSpecs = {
    externalId: { col: 'ExternalId', type: sql.NVarChar },
    modelNumber: { col: 'ModelNumber', type: sql.NVarChar },
    productDescription: { col: 'ProductDescription', type: sql.NVarChar },
    replenishmentStatus: { col: 'ReplenishmentStatus', type: sql.NVarChar },
    proposedEffectiveDate: { col: 'ProposedEffectiveDate', type: sql.Date },
    currentCost: { col: 'CurrentCost', type: sql.Decimal(18, 4) },
    costPrice: { col: 'CostPrice', type: sql.Decimal(18, 4) },
    currentCostCurrency: { col: 'CurrentCostCurrency', type: sql.Char(3) },
    costCurrency: { col: 'CostCurrency', type: sql.Char(3) }
  };

  const updateFields = [];
  const request = pool.request().input('id', sql.VarChar, id);

  for (const [field, spec] of Object.entries(fieldSpecs)) {
    if (updateData[field] !== undefined) {
      updateFields.push(`${spec.col} = @${field}`);
      request.input(field, spec.type, updateData[field]);
    }
  }

  if (updateFields.length === 0) return getPoDfCostById(id, pool);

  updateFields.push('UpdatedAt = dbo.GetEnvDate()');
  await request.query(`UPDATE PoDfCostData SET ${updateFields.join(', ')} WHERE Id = @id`);

  return getPoDfCostById(id, pool);
}

async function deletePoDfCost(id, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar, id)
    .query('DELETE FROM PoDfCostData WHERE Id = @id');
  return result.rowsAffected[0] > 0;
}

async function getPoDfAnalytics({
  vendorCode,
  codeType,
  dateFrom,
  dateTo
}, pool) {
  const request = pool.request();
  const whereClause = applyPoDfFilters({ vendorCode, codeType, dateFrom, dateTo }, request);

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

  const costDistResult = await request.query(`
    SELECT
      p.CodeType,
      band.costBand,
      COUNT(*) as count
    FROM PoDfCostData p
    JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
    CROSS APPLY (
      SELECT
        CASE
          WHEN p.CostPrice < 100 THEN '< 100'
          WHEN p.CostPrice < 500 THEN '100-500'
          WHEN p.CostPrice < 1000 THEN '500-1000'
          WHEN p.CostPrice < 2000 THEN '1000-2000'
          ELSE '2000+'
        END as costBand,
        CASE
          WHEN p.CostPrice < 100 THEN 1
          WHEN p.CostPrice < 500 THEN 2
          WHEN p.CostPrice < 1000 THEN 3
          WHEN p.CostPrice < 2000 THEN 4
          ELSE 5
        END as bandOrder
    ) band
    ${whereClause}
    AND p.CostPrice IS NOT NULL
    GROUP BY p.CodeType, band.costBand, band.bandOrder
    ORDER BY p.CodeType, band.bandOrder
  `);

  return {
    summary: summaryResult.recordset,
    byVendor: byVendorResult.recordset,
    byReplenishmentStatus: byStatusResult.recordset,
    costDistribution: costDistResult.recordset
  };
}

async function exportPoDfCostData(filters = {}, pool) {
  const request = pool.request();
  const whereClause = applyPoDfFilters({
    search: filters.search,
    asinCode: filters.asinCode,
    vendorCode: filters.vendorCode,
    vendorCodeId: filters.vendorCodeId,
    codeType: filters.codeType,
    replenishmentStatus: filters.replenishmentStatus,
    batchId: filters.batchId,
    dateFrom: filters.dateFrom || filters.startDate,
    dateTo: filters.dateTo || filters.endDate
  }, request);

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
      p.SourceFileName,
      p.CreatedAt
    FROM PoDfCostData p
    JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
    OUTER APPLY (
      SELECT TOP 1 Title
      FROM Asins a
      WHERE a.AsinCode = p.AsinCode
      ORDER BY a.Id
    ) a
    ${whereClause}
    ORDER BY p.AsinCode, p.CodeType, vc.VendorCode
  `);

  return result.recordset;
}

async function getAsinsWithBothPoAndDf(pool) {
  const result = await pool.request().query(`
    SELECT
      p.AsinCode,
      a.Title as AsinTitle,
      COUNT(CASE WHEN p.CodeType = 'PO' THEN 1 END) as poCount,
      COUNT(CASE WHEN p.CodeType = 'DF' THEN 1 END) as dfCount
    FROM PoDfCostData p
    OUTER APPLY (
      SELECT TOP 1 Title
      FROM Asins a
      WHERE a.AsinCode = p.AsinCode
      ORDER BY a.Id
    ) a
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
