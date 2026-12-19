'use strict';

const { sql, getPool, generateId, executeWithRetry, withTransaction } = require('../database/db');
const SystemLogService = require('./SystemLogService');

/**
 * Master SKU Service
 * Manages the cross-marketplace product identifier registry
 */

// Find or create Master SKU by masterSku code
async function findOrCreateMasterSku(masterSkuCode, productData = {}, pool) {
  const masterSkuCodeTrimmed = masterSkuCode?.trim();
  if (!masterSkuCodeTrimmed) {
    throw new Error('Master SKU code is required');
  }

  // Try to find existing
  const existing = await pool.request()
    .input('masterSku', sql.NVarChar, masterSkuCodeTrimmed)
    .query('SELECT Id FROM MasterSkus WHERE MasterSku = @masterSku');

  if (existing.recordset.length > 0) {
    // Update with any new product data if provided
    const updateFields = [];
    const request = pool.request().input('id', sql.VarChar, existing.recordset[0].Id);

    if (productData.productName) {
      updateFields.push('ProductName = @productName');
      request.input('productName', sql.NVarChar, productData.productName);
    }
    if (productData.brand) {
      updateFields.push('Brand = @brand');
      request.input('brand', sql.NVarChar, productData.brand);
    }
    if (productData.category) {
      updateFields.push('Category = @category');
      request.input('category', sql.NVarChar, productData.category);
    }
    if (productData.type) {
      updateFields.push('Type = @type');
      request.input('type', sql.NVarChar, productData.type);
    }
    if (productData.hsnCode) {
      updateFields.push('HsnCode = @hsnCode');
      request.input('hsnCode', sql.NVarChar, productData.hsnCode);
    }
    if (productData.color) {
      updateFields.push('Color = @color');
      request.input('color', sql.NVarChar, productData.color);
    }
    if (productData.weight) {
      updateFields.push('Weight = @weight');
      request.input('weight', sql.Decimal(10,2), productData.weight);
    }
    if (productData.weightUnit) {
      updateFields.push('WeightUnit = @weightUnit');
      request.input('weightUnit', sql.NVarChar, productData.weightUnit);
    }
    if (productData.dimensions) {
      updateFields.push('Dimensions = @dimensions');
      request.input('dimensions', sql.NVarChar, JSON.stringify(productData.dimensions));
    }

    if (updateFields.length > 0) {
      updateFields.push('UpdatedAt = dbo.GetEnvDate()');
      await request.query(`
        UPDATE MasterSkus SET ${updateFields.join(', ')} WHERE Id = @id
      `);
    }

    return { id: existing.recordset[0].Id, created: false };
  }

  // Create new
  const id = generateId();
  const dimensionsJson = productData.dimensions ? JSON.stringify(productData.dimensions) : null;

  await pool.request()
    .input('id', sql.VarChar, id)
    .input('masterSku', sql.NVarChar, masterSkuCodeTrimmed)
    .input('productName', sql.NVarChar, productData.productName || null)
    .input('brand', sql.NVarChar, productData.brand || null)
    .input('category', sql.NVarChar, productData.category || null)
    .input('type', sql.NVarChar, productData.type || null)
    .input('hsnCode', sql.NVarChar, productData.hsnCode || null)
    .input('color', sql.NVarChar, productData.color || null)
    .input('weight', sql.Decimal(10,2), productData.weight || null)
    .input('weightUnit', sql.NVarChar, productData.weightUnit || null)
    .input('dimensions', sql.NVarChar, dimensionsJson)
    .query(`
      INSERT INTO MasterSkus (Id, MasterSku, ProductName, Brand, Category, Type, HsnCode, Color, Weight, WeightUnit, Dimensions)
      VALUES (@id, @masterSku, @productName, @brand, @category, @type, @hsnCode, @color, @weight, @weightUnit, @dimensions)
    `);

  return { id, created: true };
}

// Get Master SKU by ID
async function getMasterSkuById(id, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar, id)
    .query('SELECT * FROM MasterSkus WHERE Id = @id');
  return result.recordset[0] || null;
}

// Get Master SKU by MasterSku code
async function getMasterSkuByCode(masterSku, pool) {
  const result = await pool.request()
    .input('masterSku', sql.NVarChar, masterSku)
    .query('SELECT * FROM MasterSkus WHERE MasterSku = @masterSku');
  return result.recordset[0] || null;
}

// List Master SKUs with pagination and filters
async function listMasterSkus({ page = 1, limit = 50, search, brand, category, sortBy = 'CreatedAt', sortOrder = 'DESC' }, pool) {
  const offset = (page - 1) * limit;
  const request = pool.request();

  let whereClause = 'WHERE 1=1';
  const params = [];

  if (search) {
    whereClause += ' AND (MasterSku LIKE @search OR ProductName LIKE @search OR Brand LIKE @search)';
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

  // Validate sortBy
  const allowedSort = ['MasterSku', 'ProductName', 'Brand', 'Category', 'Type', 'CreatedAt', 'UpdatedAt'];
  const safeSortBy = allowedSort.includes(sortBy) ? sortBy : 'CreatedAt';
  const safeSortOrder = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

  // Count total
  const countResult = await request.query(`SELECT COUNT(*) as total FROM MasterSkus ${whereClause}`);
  const total = countResult.recordset[0].total;

  // Get data
  const dataResult = await request
    .input('offset', sql.Int, offset)
    .input('limit', sql.Int, limit)
    .query(`
      SELECT * FROM MasterSkus
      ${whereClause}
      ORDER BY ${safeSortBy} ${safeSortOrder}
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);

  return {
    data: dataResult.recordset,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
}

// Update Master SKU
async function updateMasterSku(id, updateData, userId, pool) {
  const existing = await getMasterSkuById(id, pool);
  if (!existing) {
    throw new Error('Master SKU not found');
  }

  const updateFields = [];
  const request = pool.request().input('id', sql.VarChar, id);

  const allowedFields = ['ProductName', 'Brand', 'Category', 'Type', 'HsnCode', 'Color', 'Weight', 'WeightUnit', 'Dimensions'];

  for (const field of allowedFields) {
    const camelField = field.charAt(0).toLowerCase() + field.slice(1);
    if (updateData[camelField] !== undefined) {
      updateFields.push(`${field} = @${camelField}`);
      if (field === 'Dimensions') {
        request.input(camelField, sql.NVarChar, updateData[camelField] ? JSON.stringify(updateData[camelField]) : null);
      } else if (field === 'Weight') {
        request.input(camelField, sql.Decimal(10,2), updateData[camelField]);
      } else {
        request.input(camelField, sql.NVarChar, updateData[camelField]);
      }
    }
  }

  if (updateFields.length === 0) {
    return existing;
  }

  updateFields.push('UpdatedAt = dbo.GetEnvDate()');
  await request.query(`
    UPDATE MasterSkus SET ${updateFields.join(', ')} WHERE Id = @id
  `);

  // Log activity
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

// Delete Master SKU
async function deleteMasterSku(id, userId, pool) {
  const existing = await getMasterSkuById(id, pool);
  if (!existing) {
    throw new Error('Master SKU not found');
  }

  // Check if referenced in SaleCostData
  const refCheck = await pool.request()
    .input('id', sql.VarChar, id)
    .query('SELECT COUNT(*) as cnt FROM SaleCostData WHERE MasterSkuId = @id');

  if (refCheck.recordset[0].cnt > 0) {
    throw new Error(`Cannot delete: Master SKU is referenced by ${refCheck.recordset[0].cnt} sale cost records`);
  }

  await pool.request()
    .input('id', sql.VarChar, id)
    .query('DELETE FROM MasterSkus WHERE Id = @id');

  // Log activity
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

// Get all brands (for filter dropdown)
async function getAllBrands(pool) {
  const result = await pool.request().query('SELECT DISTINCT Brand FROM MasterSkus WHERE Brand IS NOT NULL ORDER BY Brand');
  return result.recordset.map(r => r.Brand);
}

// Get all categories (for filter dropdown)
async function getAllCategories(pool) {
  const result = await pool.request().query('SELECT DISTINCT Category FROM MasterSkus WHERE Category IS NOT NULL ORDER BY Category');
  return result.recordset.map(r => r.Category);
}

// Bulk create/update Master SKUs from sale cost data
async function bulkUpsertFromSaleCost(saleCostRows, pool) {
  const results = { created: 0, updated: 0, errors: [] };

  for (const row of saleCostRows) {
    try {
      const masterSku = row['Master SKU'] || row['masterSku'] || row['MasterSku'];
      if (!masterSku) {
        results.errors.push({ row, error: 'Missing Master SKU' });
        continue;
      }

      const productData = {
        productName: row['Item Name'] || row['itemName'] || row['ProductName'],
        brand: row['Brand'] || row['brand'],
        category: row['Category'] || row['category'],
        type: row['Type'] || row['type'],
        hsnCode: row['HSN Number'] || row['hsnCode'] || row['HSNNumber'],
        color: row['Item Color'] || row['itemColor'] || row['Color'],
        weight: parseFloat(row['Weight'] || row['weight']) || null,
        weightUnit: row['Weight Unit'] || row['weightUnit'] || row['WeightUnit'],
        dimensions: (row['Length'] || row['Width'] || row['Height']) ? {
          length: parseFloat(row['Length'] || row['length']) || null,
          lengthUnit: row['Length Unit'] || row['lengthUnit'] || row['LengthUnit'],
          width: parseFloat(row['Width'] || row['width']) || null,
          widthUnit: row['Width Unit'] || row['widthUnit'] || row['WidthUnit'],
          height: parseFloat(row['Height'] || row['height']) || null,
          heightUnit: row['Height Unit'] || row['heightUnit'] || row['HeightUnit']
        } : null
      };

      const result = await findOrCreateMasterSku(masterSku, productData, pool);
      if (result.created) results.created++;
      else results.updated++;
    } catch (e) {
      results.errors.push({ row, error: e.message });
    }
  }

  return results;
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
  bulkUpsertFromSaleCost
};