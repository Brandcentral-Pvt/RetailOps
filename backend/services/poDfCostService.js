'use strict';

const { sql } = require('../database/db');
const { buildInClause } = require('../utils/sqlHelpers');
const { notFound, containsPattern, paging, pageInfo, orderBy } = require('./saleCostErrors');

/**
 * PO/DF Cost query service.
 *
 * The same ASIN can carry a PO cost and a DF cost at the same time; the vendor
 * code decides which one a row is. Uploads are kept as history, so "current"
 * figures come from the most recent row per vendor code + ASIN (rn = 1).
 */

const PO_DF_SOURCE = `(
  SELECT x.*, ROW_NUMBER() OVER (
    PARTITION BY x.VendorCodeId, x.AsinCode, x.CodeType ORDER BY x.CreatedAt DESC, x.Id DESC
  ) AS rn
  FROM dbo.PoDfCostData x
)`;

// The catalog holds one row per seller for an ASIN; take a single title.
const ASIN_TITLE = '(SELECT TOP 1 a.Title FROM dbo.Asins a WHERE a.AsinCode = p.AsinCode ORDER BY a.Id)';

const PO_DF_COLUMNS = `
  p.Id AS id, p.AsinCode AS asinCode, p.CodeType AS codeType,
  p.VendorCodeId AS vendorCodeId, vc.VendorCode AS vendorCode, vc.VendorName AS vendorName,
  p.ExternalId AS externalId, p.ModelNumber AS modelNumber, p.ProductDescription AS productDescription,
  p.ReplenishmentStatus AS replenishmentStatus, p.ProposedEffectiveDate AS proposedEffectiveDate,
  p.CurrentCost AS currentCost, p.CostPrice AS costPrice,
  p.CurrentCostCurrency AS currentCostCurrency, p.CostCurrency AS costCurrency,
  p.UploadBatchId AS uploadBatchId, p.SourceFileName AS sourceFileName, p.SourceRowNumber AS sourceRowNumber,
  p.CreatedAt AS createdAt, p.UpdatedAt AS updatedAt`;

const PO_DF_SORT = {
  createdAt: 'p.CreatedAt', updatedAt: 'p.UpdatedAt', asinCode: 'p.AsinCode', codeType: 'p.CodeType',
  vendorCode: 'vc.VendorCode', vendorName: 'vc.VendorName', modelNumber: 'p.ModelNumber', externalId: 'p.ExternalId',
  costPrice: 'p.CostPrice', currentCost: 'p.CurrentCost', proposedEffectiveDate: 'p.ProposedEffectiveDate',
  replenishmentStatus: 'p.ReplenishmentStatus',
};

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

const isFalse = value => value === false || value === 'false' || value === '0';
const upper = value => String(value).trim().toUpperCase();

function poDfFilter(filters = {}) {
  const where = [];
  const inputs = [];
  const add = (clause, name, type, value) => { where.push(clause); inputs.push([name, type, value]); return add; };

  if (filters.search) {
    add(`(p.AsinCode LIKE @search ESCAPE '\\' OR vc.VendorCode LIKE @search ESCAPE '\\' OR p.ModelNumber LIKE @search ESCAPE '\\' OR p.ExternalId LIKE @search ESCAPE '\\' OR p.ProductDescription LIKE @search ESCAPE '\\')`,
      'search', sql.NVarChar(300), containsPattern(filters.search));
  }
  if (filters.asinCode) add('p.AsinCode = @asinCode', 'asinCode', sql.VarChar(50), upper(filters.asinCode));
  if (Array.isArray(filters.asinCodes) && filters.asinCodes.length > 0) {
    add('p.AsinCode IN (SELECT CAST(j.[value] AS VARCHAR(50)) COLLATE DATABASE_DEFAULT FROM OPENJSON(@asinCodes) j)',
      'asinCodes', sql.NVarChar(sql.MAX), JSON.stringify(filters.asinCodes.map(upper)));
  }
  if (filters.vendorCode) add('vc.VendorCode = @vendorCode', 'vendorCode', sql.NVarChar(50), upper(filters.vendorCode));
  if (filters.vendorCodeId) add('p.VendorCodeId = @vendorCodeId', 'vendorCodeId', sql.VarChar(100), filters.vendorCodeId);
  if (filters.codeType) add('p.CodeType = @codeType', 'codeType', sql.NVarChar(10), upper(filters.codeType));
  if (filters.replenishmentStatus) add('p.ReplenishmentStatus = @replenishmentStatus', 'replenishmentStatus', sql.NVarChar(100), filters.replenishmentStatus);
  if (filters.batchId) add('p.UploadBatchId = @batchId', 'batchId', sql.VarChar(50), filters.batchId);
  if (filters.dateFrom) add('p.ProposedEffectiveDate >= @dateFrom', 'dateFrom', sql.Date, new Date(filters.dateFrom));
  if (filters.dateTo) add('p.ProposedEffectiveDate <= @dateTo', 'dateTo', sql.Date, new Date(filters.dateTo));

  const latestOnly = !filters.batchId && !isFalse(filters.latestOnly);
  if (latestOnly) where.push('p.rn = 1');

  return {
    from: `FROM ${PO_DF_SOURCE} p JOIN dbo.VendorCodes vc ON vc.Id = p.VendorCodeId`,
    where: where.length ? `WHERE ${where.join(' AND ')}` : '',
    bind: request => { for (const [name, type, value] of inputs) request.input(name, type, value); return request; },
  };
}

async function queryPoDfCostData(filters = {}, pool) {
  const pg = paging(filters, { defaultLimit: 50 });
  const { from, where, bind } = poDfFilter(filters);

  const count = await bind(pool.request()).query(`SELECT COUNT(*) AS total ${from} ${where}`);
  const data = await bind(pool.request())
    .input('offset', sql.Int, pg.offset)
    .input('limit', sql.Int, pg.limit)
    .query(`
      SELECT page.*, ${ASIN_TITLE.replace(/p\.AsinCode/g, 'page.asinCode')} AS asinTitle
      FROM (
        SELECT ${PO_DF_COLUMNS}, ROW_NUMBER() OVER (
          ORDER BY ${orderBy(filters.sortBy, filters.sortOrder, PO_DF_SORT, 'createdAt')}, p.Id
        ) AS position
        ${from} ${where}
        ORDER BY position
        OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
      ) page
      ORDER BY page.position
    `);
  return {
    data: data.recordset.map(({ position, ...row }) => row),
    pagination: pageInfo(pg, count.recordset[0].total),
  };
}

async function getPoDfCostById(id, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar(50), id)
    .query(`
      SELECT ${PO_DF_COLUMNS}, ${ASIN_TITLE} AS asinTitle
      FROM ${PO_DF_SOURCE} p
      JOIN dbo.VendorCodes vc ON vc.Id = p.VendorCodeId
      WHERE p.Id = @id
    `);
  const row = result.recordset[0];
  if (!row) return null;
  return row;
}

/** Current PO and DF records of one ASIN, side by side. */
async function getPoDfForAsin(asinCode, pool) {
  const code = upper(asinCode);
  const result = await pool.request()
    .input('asinCode', sql.VarChar(50), code)
    .query(`
      SELECT ${PO_DF_COLUMNS}
      FROM ${PO_DF_SOURCE} p
      JOIN dbo.VendorCodes vc ON vc.Id = p.VendorCodeId
      WHERE p.AsinCode = @asinCode AND p.rn = 1
      ORDER BY p.CodeType, p.CreatedAt DESC, vc.VendorCode;
      SELECT TOP 1 a.Title AS asinTitle FROM dbo.Asins a WHERE a.AsinCode = @asinCode ORDER BY a.Id;
    `);
  const po = result.recordsets[0].filter(row => row.codeType === 'PO');
  const df = result.recordsets[0].filter(row => row.codeType === 'DF');
  const poCost = po[0]?.costPrice ?? null;
  const dfCost = df[0]?.costPrice ?? null;
  const difference = poCost !== null && dfCost !== null ? Math.round((dfCost - poCost) * 10000) / 10000 : null;
  return {
    asinCode: code,
    asinTitle: result.recordsets[1][0]?.asinTitle || null,
    po,
    df,
    hasBoth: po.length > 0 && df.length > 0,
    poCost,
    dfCost,
    difference,
    differencePct: difference !== null && poCost > 0 ? (difference / poCost) * 100 : null,
  };
}

/**
 * PO vs DF comparison: one row per ASIN with its current PO cost and DF cost.
 * When several vendors quote the same ASIN and type, the most recent upload is used.
 */
async function getPoDfComparison(filters = {}, pool) {
  const { from, where, bind } = poDfFilter({ ...filters, latestOnly: true, batchId: undefined });
  const limit = Math.min(5000, Math.max(1, Number.parseInt(filters.limit, 10) || 1000));
  const onlyBoth = filters.onlyBoth === true || filters.onlyBoth === 'true' || filters.onlyBoth === '1';
  const result = await bind(pool.request())
    .input('limit', sql.Int, limit)
    .query(`
      WITH ranked AS (
        SELECT p.AsinCode, p.CodeType, p.CostPrice, p.CostCurrency, p.ProposedEffectiveDate,
               vc.VendorCode, vc.VendorName,
               ROW_NUMBER() OVER (
                 PARTITION BY p.AsinCode, p.CodeType ORDER BY p.CreatedAt DESC, p.ProposedEffectiveDate DESC, p.Id DESC
               ) AS pick,
               COUNT(*) OVER (PARTITION BY p.AsinCode, p.CodeType) AS vendors
        ${from} ${where}
      ),
      asins AS (
        SELECT AsinCode FROM ranked GROUP BY AsinCode
      )
      SELECT TOP (@limit)
        x.AsinCode AS asinCode,
        (SELECT TOP 1 a.Title FROM dbo.Asins a WHERE a.AsinCode = x.AsinCode ORDER BY a.Id) AS asinTitle,
        po.VendorCode AS poVendorCode, po.VendorName AS poVendorName, po.CostPrice AS poCost,
        po.ProposedEffectiveDate AS poEffectiveDate, COALESCE(po.vendors, 0) AS poVendors,
        df.VendorCode AS dfVendorCode, df.VendorName AS dfVendorName, df.CostPrice AS dfCost,
        df.ProposedEffectiveDate AS dfEffectiveDate, COALESCE(df.vendors, 0) AS dfVendors,
        COALESCE(po.CostCurrency, df.CostCurrency) AS currency,
        CASE WHEN po.CostPrice IS NOT NULL AND df.CostPrice IS NOT NULL THEN df.CostPrice - po.CostPrice END AS difference,
        CASE WHEN po.CostPrice > 0 AND df.CostPrice IS NOT NULL
             THEN CAST((df.CostPrice - po.CostPrice) * 100.0 / po.CostPrice AS DECIMAL(18,4)) END AS differencePct
      FROM asins x
      LEFT JOIN ranked po ON po.AsinCode = x.AsinCode AND po.CodeType = 'PO' AND po.pick = 1
      LEFT JOIN ranked df ON df.AsinCode = x.AsinCode AND df.CodeType = 'DF' AND df.pick = 1
      ${onlyBoth ? 'WHERE po.AsinCode IS NOT NULL AND df.AsinCode IS NOT NULL' : ''}
      ORDER BY CASE WHEN po.CostPrice IS NOT NULL AND df.CostPrice IS NOT NULL THEN 0 ELSE 1 END,
               ABS(df.CostPrice - po.CostPrice) DESC, x.AsinCode
    `);
  return result.recordset.map(row => ({ ...row, hasPo: row.poCost !== null, hasDf: row.dfCost !== null }));
}

const PO_DF_UPDATABLE = {
  externalId: ['ExternalId', () => sql.NVarChar(100)],
  modelNumber: ['ModelNumber', () => sql.NVarChar(100)],
  productDescription: ['ProductDescription', () => sql.NVarChar(sql.MAX)],
  replenishmentStatus: ['ReplenishmentStatus', () => sql.NVarChar(100)],
  proposedEffectiveDate: ['ProposedEffectiveDate', () => sql.Date],
  currentCost: ['CurrentCost', () => sql.Decimal(18, 4)],
  costPrice: ['CostPrice', () => sql.Decimal(18, 4)],
  currentCostCurrency: ['CurrentCostCurrency', () => sql.Char(3)],
  costCurrency: ['CostCurrency', () => sql.Char(3)],
};

/** Vendor code, ASIN and PO/DF type identify the record and cannot be edited. */
async function updatePoDfCost(id, updateData, pool) {
  const request = pool.request().input('id', sql.VarChar(50), id);
  const sets = [];
  for (const [field, [column, type]] of Object.entries(PO_DF_UPDATABLE)) {
    if (updateData[field] === undefined) continue;
    let value = updateData[field] === '' ? null : updateData[field];
    if (field === 'proposedEffectiveDate' && value) value = new Date(value);
    sets.push(`${column} = @${field}`);
    request.input(field, type(), value);
  }
  if (sets.length > 0) {
    const result = await request.query(`UPDATE dbo.PoDfCostData SET ${sets.join(', ')}, UpdatedAt = dbo.GetEnvDate() WHERE Id = @id`);
    if (result.rowsAffected[0] === 0) throw notFound('PO/DF cost record not found');
  }
  const record = await getPoDfCostById(id, pool);
  if (!record) throw notFound('PO/DF cost record not found');
  return record;
}

async function deletePoDfCost(id, pool) {
  const result = await pool.request().input('id', sql.VarChar(50), id).query('DELETE FROM dbo.PoDfCostData WHERE Id = @id');
  if (result.rowsAffected[0] === 0) throw notFound('PO/DF cost record not found');
  return true;
}

const COST_BANDS = `CASE
  WHEN p.CostPrice < 100 THEN 1 WHEN p.CostPrice < 500 THEN 2 WHEN p.CostPrice < 1000 THEN 3
  WHEN p.CostPrice < 2000 THEN 4 ELSE 5 END`;
const COST_BAND_LABELS = { 1: '< 100', 2: '100-500', 3: '500-1000', 4: '1000-2000', 5: '2000+' };

async function getPoDfAnalytics(filters = {}, pool) {
  const { from, where, bind } = poDfFilter({ ...filters, latestOnly: true, batchId: undefined });
  const run = query => bind(pool.request()).query(query);
  const and = where ? `${where} AND` : 'WHERE';

  const [summary, byVendor, byStatus, distribution] = await Promise.all([
    run(`
      SELECT p.CodeType AS codeType, COUNT(*) AS recordCount, COUNT(DISTINCT p.AsinCode) AS uniqueAsins,
             COUNT(DISTINCT p.VendorCodeId) AS uniqueVendors,
             AVG(CAST(p.CostPrice AS FLOAT)) AS avgCostPrice, AVG(CAST(p.CurrentCost AS FLOAT)) AS avgCurrentCost,
             MIN(CAST(p.CostPrice AS FLOAT)) AS minCostPrice, MAX(CAST(p.CostPrice AS FLOAT)) AS maxCostPrice
      ${from} ${where}
      GROUP BY p.CodeType ORDER BY p.CodeType`),
    run(`
      SELECT vc.VendorCode AS vendorCode, vc.VendorName AS vendorName, p.CodeType AS codeType,
             COUNT(*) AS recordCount, COUNT(DISTINCT p.AsinCode) AS uniqueAsins,
             AVG(CAST(p.CostPrice AS FLOAT)) AS avgCostPrice
      ${from} ${where}
      GROUP BY vc.VendorCode, vc.VendorName, p.CodeType
      ORDER BY p.CodeType, recordCount DESC`),
    run(`
      SELECT p.ReplenishmentStatus AS replenishmentStatus, p.CodeType AS codeType,
             COUNT(*) AS recordCount, AVG(CAST(p.CostPrice AS FLOAT)) AS avgCostPrice
      ${from} ${and} p.ReplenishmentStatus IS NOT NULL
      GROUP BY p.ReplenishmentStatus, p.CodeType
      ORDER BY p.CodeType, recordCount DESC`),
    run(`
      SELECT p.CodeType AS codeType, ${COST_BANDS} AS band, COUNT(*) AS count
      ${from} ${and} p.CostPrice IS NOT NULL
      GROUP BY p.CodeType, ${COST_BANDS}
      ORDER BY p.CodeType, band`),
  ]);

  return {
    summary: summary.recordset,
    byVendor: byVendor.recordset,
    byReplenishmentStatus: byStatus.recordset,
    costDistribution: distribution.recordset.map(row => ({ codeType: row.codeType, costBand: COST_BAND_LABELS[row.band], count: row.count })),
  };
}

const EXPORT_LIMIT = 100000;

/** Rows for the Excel export: the same filter as the grid, with sheet-style headers. */
async function exportPoDfCostData(filters = {}, pool) {
  const { from, where, bind } = poDfFilter(filters);
  const result = await bind(pool.request()).query(`
    SELECT TOP (${EXPORT_LIMIT})
      vc.VendorCode AS [Vendor], vc.VendorName AS [Vendor Name], p.CodeType AS [PO/DF], p.AsinCode AS [ASIN],
      p.ExternalId AS [EAN/UPC], p.ModelNumber AS [Model #], p.ProductDescription AS [Product Description],
      p.ReplenishmentStatus AS [Replenishment Status],
      CONVERT(VARCHAR(10), p.ProposedEffectiveDate, 103) AS [Proposed Effective Date (dd/MM/yyyy)],
      p.CurrentCost AS [Current Cost], p.CostPrice AS [Cost],
      p.CurrentCostCurrency AS [Current Cost Currency], p.CostCurrency AS [Cost Currency],
      p.SourceFileName AS [Source File], p.UploadBatchId AS [Upload Batch], p.CreatedAt AS [Uploaded At]
    ${from} ${where}
    ORDER BY p.AsinCode, p.CodeType, vc.VendorCode, p.CreatedAt DESC
  `);
  return result.recordset;
}

/** ASINs that currently have both a PO and a DF cost. */
async function getAsinsWithBothPoAndDf(pool) {
  const result = await pool.request().query(`
    SELECT p.AsinCode AS asinCode,
           (SELECT TOP 1 a.Title FROM dbo.Asins a WHERE a.AsinCode = p.AsinCode ORDER BY a.Id) AS asinTitle,
           COUNT(CASE WHEN p.CodeType = 'PO' THEN 1 END) AS poCount,
           COUNT(CASE WHEN p.CodeType = 'DF' THEN 1 END) AS dfCount
    FROM ${PO_DF_SOURCE} p
    WHERE p.rn = 1
    GROUP BY p.AsinCode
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
