'use strict';

const { sql, generateId } = require('../database/db');
const { badRequest, notFound, conflict, containsPattern, paging, pageInfo, orderBy, isUniqueViolation } = require('./saleCostErrors');
const SystemLogService = require('./SystemLogService');

/**
 * Master SKU registry: the cross-marketplace product identifier that sale
 * cost rows hang off. Sale cost imports create and enrich Master SKUs
 * themselves (saleCostImportService); this service is the manual CRUD.
 */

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
  if (row.dimensions) { try { row.dimensions = JSON.parse(row.dimensions); } catch { /* keep the stored text */ } }
  return row;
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

async function listMasterSkus(filters = {}, pool) {
  const pg = paging(filters, { defaultLimit: 50 });
  const where = [];
  const inputs = [];
  if (filters.search) {
    where.push(`(m.MasterSku LIKE @search ESCAPE '\\' OR m.ProductName LIKE @search ESCAPE '\\' OR m.Brand LIKE @search ESCAPE '\\' OR m.Category LIKE @search ESCAPE '\\')`);
    inputs.push(['search', sql.NVarChar(300), containsPattern(filters.search)]);
  }
  if (filters.brand) { where.push('m.Brand = @brand'); inputs.push(['brand', sql.NVarChar(255), filters.brand]); }
  if (filters.category) { where.push('m.Category = @category'); inputs.push(['category', sql.NVarChar(255), filters.category]); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const bind = request => { for (const [name, type, value] of inputs) request.input(name, type, value); return request; };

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
    // A sale cost row arrived between the check and the delete.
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

async function getAllBrands(pool) {
  const result = await pool.request().query("SELECT DISTINCT Brand FROM dbo.MasterSkus WHERE Brand IS NOT NULL AND Brand <> '' ORDER BY Brand");
  return result.recordset.map(row => row.Brand);
}

async function getAllCategories(pool) {
  const result = await pool.request().query("SELECT DISTINCT Category FROM dbo.MasterSkus WHERE Category IS NOT NULL AND Category <> '' ORDER BY Category");
  return result.recordset.map(row => row.Category);
}

module.exports = {
  getMasterSkuById,
  listMasterSkus,
  createMasterSku,
  updateMasterSku,
  deleteMasterSku,
  getAllBrands,
  getAllCategories,
};
