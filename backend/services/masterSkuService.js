'use strict';

const { sql, generateId } = require('../database/db');
const { badRequest, notFound, conflict, containsPattern, paging, pageInfo, orderBy, isUniqueViolation } = require('./saleCostErrors');
const SystemLogService = require('./SystemLogService');
const XLSX = require('xlsx');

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

const SORT_COLUMN_MAP = {
  masterSku: 'MasterSku',
  MasterSku: 'MasterSku',
  masterSkuCode: 'MasterSku',
  productName: 'ProductName',
  ProductName: 'ProductName',
  displayName: 'ProductName',
  brand: 'Brand',
  Brand: 'Brand',
  category: 'Category',
  Category: 'Category',
  type: 'Type',
  Type: 'Type',
  defaultMarketplace: 'DefaultMarketplace',
  DefaultMarketplace: 'DefaultMarketplace',
  isActive: 'IsActive',
  IsActive: 'IsActive',
  createdAt: 'CreatedAt',
  CreatedAt: 'CreatedAt',
  updatedAt: 'UpdatedAt',
  UpdatedAt: 'UpdatedAt'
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

function findValue(row, fields) {
  const keys = Object.keys(row);
  const lowerFields = fields.map(f => f.toLowerCase());
  const key = keys.find(k => lowerFields.includes(k.trim().toLowerCase()));
  return key ? (row[key] ?? '').toString().trim() : '';
}

function normalizeProductData(input = {}) {
  const productName = input.productName ?? input.displayName;
  const weightRaw = input.weight;
  const weight = weightRaw === undefined || weightRaw === null || weightRaw === ''
    ? undefined
    : parseFloat(weightRaw);
  return {
    productName: productName !== undefined ? (productName || null) : undefined,
    brand: input.brand !== undefined ? (input.brand || null) : undefined,
    category: input.category !== undefined ? (input.category || null) : undefined,
    type: input.type !== undefined ? (input.type || null) : undefined,
    hsnCode: input.hsnCode !== undefined ? (input.hsnCode || null) : undefined,
    defaultMarketplace: input.defaultMarketplace !== undefined ? (input.defaultMarketplace || null) : undefined,
    description: input.description !== undefined ? (input.description || null) : undefined,
    isActive: input.isActive !== undefined ? Boolean(input.isActive) : undefined,
    color: input.color !== undefined ? (input.color || null) : undefined,
    weight: weight !== undefined ? (Number.isNaN(weight) ? null : weight) : undefined,
    weightUnit: input.weightUnit !== undefined ? (input.weightUnit || null) : undefined,
    dimensions: input.dimensions !== undefined ? input.dimensions : undefined
  };
}

// Find or create Master SKU by masterSku code
async function findOrCreateMasterSku(masterSkuCode, productData = {}, pool) {
  const code = (masterSkuCode || '').toString().trim();
  if (!code) {
    throw new Error('Master SKU code is required');
  }

  const normalized = normalizeProductData(productData);

  const existing = await pool.request()
    .input('masterSku', sql.NVarChar, code)
    .query('SELECT Id FROM MasterSkus WHERE MasterSku = @masterSku');

  if (existing.recordset.length > 0) {
    const updateFields = [];
    const request = pool.request().input('id', sql.VarChar, existing.recordset[0].Id);

    if (normalized.productName) {
      updateFields.push('ProductName = @productName');
      request.input('productName', sql.NVarChar, normalized.productName);
    }
    if (normalized.brand) {
      updateFields.push('Brand = @brand');
      request.input('brand', sql.NVarChar, normalized.brand);
    }
    if (normalized.category) {
      updateFields.push('Category = @category');
      request.input('category', sql.NVarChar, normalized.category);
    }
    if (normalized.type) {
      updateFields.push('Type = @type');
      request.input('type', sql.NVarChar, normalized.type);
    }
    if (normalized.hsnCode) {
      updateFields.push('HsnCode = @hsnCode');
      request.input('hsnCode', sql.NVarChar, normalized.hsnCode);
    }
    if (normalized.defaultMarketplace) {
      updateFields.push('DefaultMarketplace = @defaultMarketplace');
      request.input('defaultMarketplace', sql.NVarChar, normalized.defaultMarketplace);
    }
    if (normalized.description) {
      updateFields.push('Description = @description');
      request.input('description', sql.NVarChar, normalized.description);
    }
    if (normalized.isActive !== undefined) {
      updateFields.push('IsActive = @isActive');
      request.input('isActive', sql.Bit, normalized.isActive ? 1 : 0);
    }
    if (normalized.color) {
      updateFields.push('Color = @color');
      request.input('color', sql.NVarChar, normalized.color);
    }
    if (normalized.weight !== undefined && normalized.weight !== null) {
      updateFields.push('Weight = @weight');
      request.input('weight', sql.Decimal(10, 2), normalized.weight);
    }
    if (normalized.weightUnit) {
      updateFields.push('WeightUnit = @weightUnit');
      request.input('weightUnit', sql.NVarChar, normalized.weightUnit);
    }
    if (normalized.dimensions) {
      updateFields.push('Dimensions = @dimensions');
      request.input('dimensions', sql.NVarChar, JSON.stringify(normalized.dimensions));
    }

    if (updateFields.length > 0) {
      updateFields.push('UpdatedAt = dbo.GetEnvDate()');
      await request.query(`UPDATE MasterSkus SET ${updateFields.join(', ')} WHERE Id = @id`);
    }

    return { id: existing.recordset[0].Id, created: false };
  }

  const id = generateId();
  const dimensionsJson = normalized.dimensions ? JSON.stringify(normalized.dimensions) : null;

  await pool.request()
    .input('id', sql.VarChar, id)
    .input('masterSku', sql.NVarChar, code)
    .input('productName', sql.NVarChar, normalized.productName ?? null)
    .input('brand', sql.NVarChar, normalized.brand ?? null)
    .input('category', sql.NVarChar, normalized.category ?? null)
    .input('type', sql.NVarChar, normalized.type ?? null)
    .input('hsnCode', sql.NVarChar, normalized.hsnCode ?? null)
    .input('defaultMarketplace', sql.NVarChar, normalized.defaultMarketplace ?? null)
    .input('description', sql.NVarChar, normalized.description ?? null)
    .input('isActive', sql.Bit, normalized.isActive === undefined ? 1 : (normalized.isActive ? 1 : 0))
    .input('color', sql.NVarChar, normalized.color ?? null)
    .input('weight', sql.Decimal(10, 2), normalized.weight ?? null)
    .input('weightUnit', sql.NVarChar, normalized.weightUnit ?? null)
    .input('dimensions', sql.NVarChar, dimensionsJson)
    .query(`
      INSERT INTO MasterSkus (
        Id, MasterSku, ProductName, Brand, Category, Type, HsnCode,
        DefaultMarketplace, Description, IsActive, Color, Weight, WeightUnit, Dimensions
      )
      VALUES (
        @id, @masterSku, @productName, @brand, @category, @type, @hsnCode,
        @defaultMarketplace, @description, @isActive, @color, @weight, @weightUnit, @dimensions
      )
    `);

  return { id, created: true };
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

async function getMasterSkuByCode(masterSku, pool) {
  const result = await pool.request()
    .input('masterSku', sql.NVarChar, masterSku)
    .query('SELECT * FROM MasterSkus WHERE MasterSku = @masterSku');
  return result.recordset[0] || null;
}

function buildMasterSkuWhere({ search, brand, category }, request) {
  let whereClause = 'WHERE 1=1';

  if (search) {
    whereClause += ' AND (MasterSku LIKE @search OR ProductName LIKE @search OR Brand LIKE @search OR Category LIKE @search)';
    request.input('search', sql.NVarChar, `%${search}%`);
  }
  if (brand) {
    whereClause += ' AND Brand = @brand';
    request.input('brand', sql.NVarChar, brand);
  }
  if (category) {
    whereClause += ' AND Category = @category';
    request.input('category', sql.NVarChar, category);
  }

  return whereClause;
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

async function bulkUpsertFromSaleCost(saleCostRows, pool) {
  const results = { created: 0, updated: 0, errors: [] };

  for (let i = 0; i < saleCostRows.length; i++) {
    const row = saleCostRows[i];
    try {
      const masterSku = findValue(row, ['Master SKU', 'MasterSku', 'masterSku', 'masterSkuCode', 'Master SKU Code']);
      if (!masterSku) {
        results.errors.push({ row: i + 2, error: 'Missing Master SKU' });
        continue;
      }

      const lengthVal = parseFloat(findValue(row, ['Length', 'length']));
      const widthVal = parseFloat(findValue(row, ['Width', 'width']));
      const heightVal = parseFloat(findValue(row, ['Height', 'height']));
      const hasDims = !Number.isNaN(lengthVal) || !Number.isNaN(widthVal) || !Number.isNaN(heightVal);
      const isActiveRaw = findValue(row, ['IsActive', 'isActive', 'Status', 'status']);
      const isActive = isActiveRaw ? !['false', '0', 'inactive', 'no'].includes(isActiveRaw.toLowerCase()) : undefined;

      const productData = {
        productName: findValue(row, ['Item Name', 'ProductName', 'productName', 'Display Name', 'displayName']) || undefined,
        brand: findValue(row, ['Brand', 'brand']) || undefined,
        category: findValue(row, ['Category', 'category']) || undefined,
        type: findValue(row, ['Type', 'type']) || undefined,
        hsnCode: findValue(row, ['HSN Number', 'HSNNumber', 'hsnCode', 'HSN']) || undefined,
        defaultMarketplace: findValue(row, ['Default Marketplace', 'defaultMarketplace', 'Marketplace']) || undefined,
        description: findValue(row, ['Description', 'description']) || undefined,
        isActive,
        color: findValue(row, ['Item Color', 'itemColor', 'Color', 'color']) || undefined,
        weight: findValue(row, ['Weight', 'weight']) || undefined,
        weightUnit: findValue(row, ['Weight Unit', 'weightUnit', 'WeightUnit']) || undefined,
        dimensions: hasDims ? {
          length: Number.isNaN(lengthVal) ? null : lengthVal,
          lengthUnit: findValue(row, ['Length Unit', 'lengthUnit', 'LengthUnit']) || null,
          width: Number.isNaN(widthVal) ? null : widthVal,
          widthUnit: findValue(row, ['Width Unit', 'widthUnit', 'WidthUnit']) || null,
          height: Number.isNaN(heightVal) ? null : heightVal,
          heightUnit: findValue(row, ['Height Unit', 'heightUnit', 'HeightUnit']) || null
        } : undefined
      };

      const result = await findOrCreateMasterSku(masterSku, productData, pool);
      if (result.created) results.created++;
      else results.updated++;
    } catch (e) {
      results.errors.push({ row: i + 2, error: e.message });
    }
  }

  return results;
}

async function bulkImportMasterSkus(filePath, userId, pool) {
  const workbook = XLSX.readFile(filePath);
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  const results = await bulkUpsertFromSaleCost(rows, pool);

  await SystemLogService.log({
    type: 'IMPORT',
    entityType: 'MASTER_SKUS',
    user: userId,
    description: `Bulk imported Master SKUs: ${results.created} created, ${results.updated} updated`,
    metadata: { created: results.created, updated: results.updated, errors: results.errors.length }
  });

  return results;
}

async function exportMasterSkus(filters = {}, pool) {
  const request = pool.request();
  const whereClause = buildMasterSkuWhere(filters, request);
  const result = await request.query(`
    SELECT
      MasterSku, ProductName, Brand, Category, Type, HsnCode,
      DefaultMarketplace, Description, IsActive, Color, Weight, WeightUnit,
      CreatedAt, UpdatedAt
    FROM MasterSkus
    ${whereClause}
    ORDER BY MasterSku ASC
  `);
  return result.recordset;
}

module.exports = {
  getMasterSkuById,
  getMasterSkuByCode,
  listMasterSkus,
  createMasterSku,
  updateMasterSku,
  deleteMasterSku,
  getAllBrands,
  getAllCategories,
  findOrCreateMasterSku,
  bulkUpsertFromSaleCost,
  bulkImportMasterSkus,
  exportMasterSkus
};
