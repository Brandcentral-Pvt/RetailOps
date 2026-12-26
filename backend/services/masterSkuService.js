'use strict';

const XLSX = require('xlsx');
const { sql, generateId } = require('../database/db');
const { badRequest, notFound, conflict, containsPattern, paging, pageInfo, orderBy, isUniqueViolation } = require('./saleCostErrors');
const SystemLogService = require('./SystemLogService');
const { masterSkuScopeClause, bindInputs } = require('./saleCostScope');

/**
 * Master SKU registry: the cross-marketplace product identifier that sale
 * cost rows hang off. Sale cost imports create and enrich Master SKUs
 * themselves (saleCostImportService); this service handles manual CRUD,
 * bulk import and export.
 */

const EXPORT_LIMIT = 100000;
const MAX_BULK_ROWS = 5000;

const COLUMNS = `
  m.Id AS id, m.MasterSku AS masterSku, m.ProductName AS productName, m.Brand AS brand, m.Category AS category,
  m.Type AS type, m.HsnCode AS hsnCode, m.Color AS color, m.Weight AS weight, m.WeightUnit AS weightUnit,
  m.Dimensions AS dimensions, m.CreatedAt AS createdAt, m.UpdatedAt AS updatedAt`;

const SORT = {
  masterSku: 'm.MasterSku', productName: 'm.ProductName', brand: 'm.Brand', category: 'm.Category',
  type: 'm.Type', createdAt: 'm.CreatedAt', updatedAt: 'm.UpdatedAt',
};

const FIELDS = {
  productName: ['ProductName', () => sql.NVarChar(sql.MAX)],
  brand: ['Brand', () => sql.NVarChar(255)],
  category: ['Category', () => sql.NVarChar(255)],
  type: ['Type', () => sql.NVarChar(100)],
  hsnCode: ['HsnCode', () => sql.NVarChar(50)],
  color: ['Color', () => sql.NVarChar(100)],
  weight: ['Weight', () => sql.Decimal(10, 2)],
  weightUnit: ['WeightUnit', () => sql.NVarChar(20)],
  dimensions: ['Dimensions', () => sql.NVarChar(sql.MAX)],
};

const blankToNull = value => (value === '' || value === undefined ? null : value);
const storedValue = (field, value) => {
  const clean = blankToNull(value);
  if (field === 'dimensions' && clean !== null && typeof clean !== 'string') return JSON.stringify(clean);
  return clean;
};

function present(row) {
  if (!row) return null;
  if (row.dimensions) { try { row.dimensions = JSON.parse(row.dimensions); } catch { /* keep stored text */ } }
  return row;
}

function findValue(row, fields) {
  const keys = Object.keys(row);
  const lowerFields = fields.map(f => f.toLowerCase());
  const key = keys.find(k => lowerFields.includes(k.trim().toLowerCase()));
  return key ? (row[key] ?? '').toString().trim() : '';
}

function buildFilterClause(filters = {}, scope = null) {
  const where = [];
  const inputs = [];
  const scopeSql = masterSkuScopeClause('m.Id', scope, 'msScope');
  if (scopeSql) {
    where.push(scopeSql.clause);
    inputs.push(...scopeSql.inputs);
  }
  if (filters.search) {
    where.push(`(m.MasterSku LIKE @search ESCAPE '\\' OR m.ProductName LIKE @search ESCAPE '\\' OR m.Brand LIKE @search ESCAPE '\\' OR m.Category LIKE @search ESCAPE '\\')`);
    inputs.push(['search', sql.NVarChar(300), containsPattern(filters.search)]);
  }
  if (filters.brand) {
    where.push('m.Brand = @brand');
    inputs.push(['brand', sql.NVarChar(255), filters.brand]);
  }
  if (filters.category) {
    where.push('m.Category = @category');
    inputs.push(['category', sql.NVarChar(255), filters.category]);
  }
  return {
    whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
    bind: request => {
      for (const [name, type, value] of inputs) request.input(name, type, value);
      return request;
    },
  };
}

async function getMasterSkuById(id, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar(100), id)
    .query(`
      SELECT ${COLUMNS},
        (SELECT COUNT(*) FROM dbo.SaleCostData sc WHERE sc.MasterSkuId = m.Id) AS saleCostRecords
      FROM dbo.MasterSkus m WHERE m.Id = @id
    `);
  return present(result.recordset[0]);
}

async function listMasterSkus(filters = {}, pool, scope = null) {
  const pg = paging(filters, { defaultLimit: 50 });
  const { whereSql, bind } = buildFilterClause(filters, scope);

  const count = await bind(pool.request()).query(`SELECT COUNT(*) AS total FROM dbo.MasterSkus m ${whereSql}`);
  const data = await bind(pool.request())
    .input('offset', sql.Int, pg.offset)
    .input('limit', sql.Int, pg.limit)
    .query(`
      SELECT ${COLUMNS},
        (SELECT COUNT(DISTINCT sc.AsinCode) FROM dbo.SaleCostData sc WHERE sc.MasterSkuId = m.Id) AS asinCount
      FROM dbo.MasterSkus m
      ${whereSql}
      ORDER BY ${orderBy(filters.sortBy, filters.sortOrder, SORT, 'createdAt')}, m.Id
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);

  return { data: data.recordset.map(present), pagination: pageInfo(pg, count.recordset[0].total) };
}

async function createMasterSku(input, userId, pool) {
  const masterSku = String(input.masterSku || '').trim();
  if (!masterSku) throw badRequest('Master SKU is required');

  const id = generateId();
  const request = pool.request().input('id', sql.VarChar(50), id).input('masterSku', sql.NVarChar(255), masterSku);
  const columns = ['Id', 'MasterSku'];
  const values = ['@id', '@masterSku'];
  for (const [field, [column, type]] of Object.entries(FIELDS)) {
    columns.push(column);
    values.push(`@${field}`);
    request.input(field, type(), storedValue(field, input[field]));
  }
  try {
    await request.query(`INSERT dbo.MasterSkus (${columns.join(', ')}) VALUES (${values.join(', ')})`);
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict(`Master SKU ${masterSku} already exists`, 'master_sku_exists');
    throw error;
  }

  await SystemLogService.log({
    type: 'CREATE', entityType: 'MASTER_SKU', entityId: id, user: userId,
    description: `Created Master SKU: ${masterSku}`,
  });
  return getMasterSkuById(id, pool);
}

/** The Master SKU code itself is the product's identity and is not editable. */
async function updateMasterSku(id, updateData, userId, pool) {
  const existing = await getMasterSkuById(id, pool);
  if (!existing) throw notFound('Master SKU not found');

  const request = pool.request().input('id', sql.VarChar(100), id);
  const sets = [];
  for (const [field, [column, type]] of Object.entries(FIELDS)) {
    if (updateData[field] === undefined) continue;
    sets.push(`${column} = @${field}`);
    request.input(field, type(), storedValue(field, updateData[field]));
  }
  if (sets.length === 0) return existing;

  await request.query(`UPDATE dbo.MasterSkus SET ${sets.join(', ')}, UpdatedAt = dbo.GetEnvDate() WHERE Id = @id`);
  await SystemLogService.log({
    type: 'UPDATE', entityType: 'MASTER_SKU', entityId: id, user: userId,
    description: `Updated Master SKU: ${existing.masterSku}`,
    metadata: { changes: updateData },
  });
  return getMasterSkuById(id, pool);
}

async function deleteMasterSku(id, userId, pool) {
  const existing = await getMasterSkuById(id, pool);
  if (!existing) throw notFound('Master SKU not found');
  if (existing.saleCostRecords > 0) {
    throw conflict(`Cannot delete: Master SKU is referenced by ${existing.saleCostRecords} sale cost record(s)`, 'master_sku_in_use');
  }

  try {
    await pool.request().input('id', sql.VarChar(100), id).query('DELETE FROM dbo.MasterSkus WHERE Id = @id');
  } catch (error) {
    if (error.number === 547) throw conflict('Cannot delete: Master SKU is referenced by sale cost records', 'master_sku_in_use');
    throw error;
  }

  await SystemLogService.log({
    type: 'DELETE', entityType: 'MASTER_SKU', entityId: id, user: userId,
    description: `Deleted Master SKU: ${existing.masterSku}`,
    metadata: { masterSku: existing.masterSku },
  });
  return { success: true };
}

async function getAllBrands(pool, scope = null) {
  const scopeSql = masterSkuScopeClause('m.Id', scope, 'msBrand');
  const req = pool.request();
  if (scopeSql) bindInputs(req, scopeSql.inputs);
  const result = await req.query(`SELECT DISTINCT m.Brand FROM dbo.MasterSkus m WHERE m.Brand IS NOT NULL AND m.Brand <> ''${scopeSql ? ` AND ${scopeSql.clause}` : ''} ORDER BY m.Brand`);
  return result.recordset.map(row => row.Brand);
}

async function getAllCategories(pool, scope = null) {
  const scopeSql = masterSkuScopeClause('m.Id', scope, 'msCat');
  const req = pool.request();
  if (scopeSql) bindInputs(req, scopeSql.inputs);
  const result = await req.query(`SELECT DISTINCT m.Category FROM dbo.MasterSkus m WHERE m.Category IS NOT NULL AND m.Category <> ''${scopeSql ? ` AND ${scopeSql.clause}` : ''} ORDER BY m.Category`);
  return result.recordset.map(row => row.Category);
}

async function bulkImportMasterSkus(filePath, userId, pool) {
  let rows;
  try {
    const workbook = XLSX.readFile(filePath);
    rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { defval: '' });
  } catch {
    throw badRequest('The file could not be read as an Excel or CSV sheet.', 'invalid_sheet');
  }
  if (rows.length === 0) throw badRequest('The sheet has no rows. Expected column: Master SKU.', 'invalid_sheet');
  if (rows.length > MAX_BULK_ROWS) throw badRequest(`The sheet has more than ${MAX_BULK_ROWS} rows.`, 'invalid_sheet');

  const results = { totalRows: rows.length, created: 0, updated: 0, skipped: 0, errors: [] };
  for (let i = 0; i < rows.length; i++) {
    const rowNumber = i + 2;
    const row = rows[i];
    try {
      const masterSku = findValue(row, ['Master SKU', 'MasterSku', 'masterSku', 'masterSkuCode', 'Master SKU Code']);
      if (!masterSku) {
        results.errors.push({ row: rowNumber, message: 'Missing Master SKU' });
        continue;
      }

      const weightRaw = findValue(row, ['Weight', 'weight']);
      const parsedWeight = weightRaw ? parseFloat(weightRaw) : undefined;
      const productData = {
        productName: findValue(row, ['Item Name', 'Product Name', 'ProductName', 'productName', 'Display Name']) || undefined,
        brand: findValue(row, ['Brand', 'brand']) || undefined,
        category: findValue(row, ['Category', 'category']) || undefined,
        type: findValue(row, ['Type', 'type']) || undefined,
        hsnCode: findValue(row, ['HSN Number', 'HSN Code', 'HSN', 'hsnCode']) || undefined,
        color: findValue(row, ['Item Color', 'Color', 'Colour', 'color']) || undefined,
        weight: parsedWeight !== undefined && Number.isFinite(parsedWeight) ? parsedWeight : undefined,
        weightUnit: findValue(row, ['Weight Unit', 'weightUnit']) || undefined,
      };

      const existing = await pool.request()
        .input('masterSku', sql.NVarChar(255), masterSku)
        .query('SELECT Id FROM dbo.MasterSkus WHERE MasterSku = @masterSku');

      if (existing.recordset[0]) {
        const sets = [];
        const req = pool.request().input('id', sql.VarChar(100), existing.recordset[0].Id);
        for (const [field, [column, type]] of Object.entries(FIELDS)) {
          if (productData[field] === undefined) continue;
          sets.push(`${column} = @${field}`);
          req.input(field, type(), storedValue(field, productData[field]));
        }
        if (sets.length > 0) {
          await req.query(`UPDATE dbo.MasterSkus SET ${sets.join(', ')}, UpdatedAt = dbo.GetEnvDate() WHERE Id = @id`);
          results.updated += 1;
        } else {
          results.skipped += 1;
        }
      } else {
        await createMasterSku({ masterSku, ...productData }, userId, pool);
        results.created += 1;
      }
    } catch (error) {
      if (!error.status || error.status >= 500) throw error;
      results.errors.push({ row: rowNumber, message: error.message });
    }
  }

  await SystemLogService.log({
    type: 'IMPORT', entityType: 'MASTER_SKUS', user: userId,
    description: `Bulk imported Master SKUs: ${results.created} created, ${results.updated} updated`,
    metadata: { created: results.created, updated: results.updated, skipped: results.skipped, errors: results.errors.length },
  });
  return results;
}

async function exportMasterSkus(filters = {}, pool, scope = null) {
  const { whereSql, bind } = buildFilterClause(filters, scope);
  const result = await bind(pool.request()).query(`
    SELECT TOP (${EXPORT_LIMIT})
      m.MasterSku AS [Master SKU],
      m.ProductName AS [Product Name],
      m.Brand AS [Brand],
      m.Category AS [Category],
      m.Type AS [Type],
      m.HsnCode AS [HSN Code],
      m.Color AS [Color],
      m.Weight AS [Weight],
      m.WeightUnit AS [Weight Unit],
      m.CreatedAt AS [Created At],
      m.UpdatedAt AS [Updated At]
    FROM dbo.MasterSkus m
    ${whereSql}
    ORDER BY m.MasterSku ASC
  `);
  return result.recordset;
}

module.exports = {
  getMasterSkuById,
  listMasterSkus,
  createMasterSku,
  updateMasterSku,
  deleteMasterSku,
  getAllBrands,
  getAllCategories,
  bulkImportMasterSkus,
  exportMasterSkus,
};
