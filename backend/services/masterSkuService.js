'use strict';

const { sql, generateId } = require('../database/db');
const SystemLogService = require('./SystemLogService');
const XLSX = require('xlsx');

/**
 * Master SKU Service
 * Manages the cross-marketplace product identifier registry
 */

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
    .input('id', sql.VarChar, id)
    .query('SELECT * FROM MasterSkus WHERE Id = @id');
  return result.recordset[0] || null;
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

async function listMasterSkus({ page = 1, limit = 50, search, brand, category, sortBy = 'CreatedAt', sortOrder = 'DESC' }, pool) {
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(500, Math.max(1, parseInt(limit, 10) || 50));
  const offset = (safePage - 1) * safeLimit;
  const request = pool.request();
  const whereClause = buildMasterSkuWhere({ search, brand, category }, request);

  const safeSortBy = SORT_COLUMN_MAP[sortBy] || 'CreatedAt';
  const safeSortOrder = String(sortOrder).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

  const countResult = await request.query(`SELECT COUNT(*) as total FROM MasterSkus ${whereClause}`);
  const total = countResult.recordset[0].total;

  const dataResult = await request
    .input('offset', sql.Int, offset)
    .input('limit', sql.Int, safeLimit)
    .query(`
      SELECT * FROM MasterSkus
      ${whereClause}
      ORDER BY ${safeSortBy} ${safeSortOrder}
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

async function updateMasterSku(id, updateData, userId, pool) {
  const existing = await getMasterSkuById(id, pool);
  if (!existing) {
    throw new Error('Master SKU not found');
  }

  const normalized = normalizeProductData(updateData);
  const updateFields = [];
  const request = pool.request().input('id', sql.VarChar, id);

  const fieldSpecs = [
    ['productName', 'ProductName', sql.NVarChar],
    ['brand', 'Brand', sql.NVarChar],
    ['category', 'Category', sql.NVarChar],
    ['type', 'Type', sql.NVarChar],
    ['hsnCode', 'HsnCode', sql.NVarChar],
    ['defaultMarketplace', 'DefaultMarketplace', sql.NVarChar],
    ['description', 'Description', sql.NVarChar],
    ['color', 'Color', sql.NVarChar],
    ['weight', 'Weight', sql.Decimal(10, 2)],
    ['weightUnit', 'WeightUnit', sql.NVarChar]
  ];

  for (const [key, col, type] of fieldSpecs) {
    if (normalized[key] !== undefined) {
      updateFields.push(`${col} = @${key}`);
      request.input(key, type, normalized[key]);
    }
  }

  if (normalized.isActive !== undefined) {
    updateFields.push('IsActive = @isActive');
    request.input('isActive', sql.Bit, normalized.isActive ? 1 : 0);
  }
  if (normalized.dimensions !== undefined) {
    updateFields.push('Dimensions = @dimensions');
    request.input('dimensions', sql.NVarChar, normalized.dimensions ? JSON.stringify(normalized.dimensions) : null);
  }

  if (updateFields.length === 0) {
    return existing;
  }

  updateFields.push('UpdatedAt = dbo.GetEnvDate()');
  await request.query(`UPDATE MasterSkus SET ${updateFields.join(', ')} WHERE Id = @id`);

  await SystemLogService.log({
    type: 'UPDATE',
    entityType: 'MASTER_SKU',
    entityId: id,
    user: userId,
    description: `Updated Master SKU: ${existing.MasterSku}`,
    metadata: { changes: updateData }
  });

  return getMasterSkuById(id, pool);
}

async function deleteMasterSku(id, userId, pool) {
  const existing = await getMasterSkuById(id, pool);
  if (!existing) {
    throw new Error('Master SKU not found');
  }

  const refCheck = await pool.request()
    .input('id', sql.VarChar, id)
    .query('SELECT COUNT(*) as cnt FROM SaleCostData WHERE MasterSkuId = @id');

  if (refCheck.recordset[0].cnt > 0) {
    throw new Error(`Cannot delete: Master SKU is referenced by ${refCheck.recordset[0].cnt} sale cost records`);
  }

  await pool.request()
    .input('id', sql.VarChar, id)
    .query('DELETE FROM MasterSkus WHERE Id = @id');

  await SystemLogService.log({
    type: 'DELETE',
    entityType: 'MASTER_SKU',
    entityId: id,
    user: userId,
    description: `Deleted Master SKU: ${existing.MasterSku}`,
    metadata: { masterSku: existing.MasterSku }
  });

  return { success: true };
}

async function getAllBrands(pool) {
  const result = await pool.request().query('SELECT DISTINCT Brand FROM MasterSkus WHERE Brand IS NOT NULL ORDER BY Brand');
  return result.recordset.map(r => r.Brand);
}

async function getAllCategories(pool) {
  const result = await pool.request().query('SELECT DISTINCT Category FROM MasterSkus WHERE Category IS NOT NULL ORDER BY Category');
  return result.recordset.map(r => r.Category);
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
  findOrCreateMasterSku,
  getMasterSkuById,
  getMasterSkuByCode,
  listMasterSkus,
  updateMasterSku,
  deleteMasterSku,
  getAllBrands,
  getAllCategories,
  bulkUpsertFromSaleCost,
  bulkImportMasterSkus,
  exportMasterSkus
};
