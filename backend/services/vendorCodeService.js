'use strict';

const { sql, generateId } = require('../database/db');
const SystemLogService = require('./SystemLogService');
const XLSX = require('xlsx');

/**
 * Vendor Code Service
 * Manages PO/DF vendor codes for validation during Amazon cost sheet imports
 */

const SORT_COLUMN_MAP = {
  vendorCode: 'VendorCode',
  VendorCode: 'VendorCode',
  vendorName: 'VendorName',
  VendorName: 'VendorName',
  codeType: 'CodeType',
  CodeType: 'CodeType',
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

function buildVendorWhere({ codeType, isActive, search }, request) {
  let whereClause = 'WHERE 1=1';

  if (codeType) {
    whereClause += ' AND CodeType = @codeType';
    request.input('codeType', sql.NVarChar, String(codeType).toUpperCase());
  }
  if (isActive !== undefined) {
    whereClause += ' AND IsActive = @isActive';
    request.input('isActive', sql.Bit, isActive ? 1 : 0);
  }
  if (search) {
    whereClause += ' AND (VendorCode LIKE @search OR VendorName LIKE @search OR Description LIKE @search)';
    request.input('search', sql.NVarChar, `%${search}%`);
  }

  return whereClause;
}

async function createVendorCode({ vendorCode, vendorName, description, codeType, isActive }, userId, pool) {
  const code = vendorCode?.trim().toUpperCase();
  const type = codeType?.toUpperCase();

  if (!code) throw new Error('Vendor code is required');
  if (!type || !['PO', 'DF'].includes(type)) {
    throw new Error('CodeType must be PO or DF');
  }

  const existing = await pool.request()
    .input('vendorCode', sql.NVarChar, code)
    .input('codeType', sql.NVarChar, type)
    .query('SELECT Id FROM VendorCodes WHERE VendorCode = @vendorCode AND CodeType = @codeType');

  if (existing.recordset.length > 0) {
    throw new Error(`Vendor code ${code} already exists for ${type}`);
  }

  const id = generateId();
  await pool.request()
    .input('id', sql.VarChar, id)
    .input('vendorCode', sql.NVarChar, code)
    .input('vendorName', sql.NVarChar, vendorName || null)
    .input('description', sql.NVarChar, description || null)
    .input('codeType', sql.NVarChar, type)
    .input('isActive', sql.Bit, isActive === undefined ? 1 : (isActive ? 1 : 0))
    .query(`
      INSERT INTO VendorCodes (Id, VendorCode, VendorName, Description, CodeType, IsActive)
      VALUES (@id, @vendorCode, @vendorName, @description, @codeType, @isActive)
    `);

  await SystemLogService.log({
    type: 'CREATE',
    entityType: 'VENDOR_CODE',
    entityId: id,
    user: userId,
    description: `Created vendor code: ${code} (${type})`,
    metadata: { vendorCode: code, vendorName, codeType: type }
  });

  return getVendorCodeById(id, pool);
}

async function getVendorCodeById(id, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar, id)
    .query('SELECT * FROM VendorCodes WHERE Id = @id');
  return result.recordset[0] || null;
}

async function getVendorCodeByCodeAndType(vendorCode, codeType, pool) {
  const result = await pool.request()
    .input('vendorCode', sql.NVarChar, vendorCode.trim().toUpperCase())
    .input('codeType', sql.NVarChar, codeType.toUpperCase())
    .query('SELECT * FROM VendorCodes WHERE VendorCode = @vendorCode AND CodeType = @codeType');
  return result.recordset[0] || null;
}

async function validateVendorCode(vendorCode, codeType, pool) {
  const code = vendorCode?.trim().toUpperCase();
  const type = codeType?.toUpperCase();

  if (!code || !type) return { valid: false, error: 'Vendor code and type required' };
  if (!['PO', 'DF'].includes(type)) return { valid: false, error: 'CodeType must be PO or DF' };

  const vendor = await getVendorCodeByCodeAndType(code, type, pool);
  if (!vendor) {
    return { valid: false, error: `Vendor code ${code} not registered for ${type}` };
  }
  if (!vendor.IsActive) {
    return { valid: false, error: `Vendor code ${code} is inactive` };
  }
  return { valid: true, vendor };
}

async function listVendorCodes({ page = 1, limit = 100, codeType, isActive, search, sortBy = 'CreatedAt', sortOrder = 'DESC' }, pool) {
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(500, Math.max(1, parseInt(limit, 10) || 100));
  const offset = (safePage - 1) * safeLimit;
  const request = pool.request();
  const whereClause = buildVendorWhere({ codeType, isActive, search }, request);

  const safeSortBy = SORT_COLUMN_MAP[sortBy] || 'CreatedAt';
  const safeSortOrder = String(sortOrder).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

  const countResult = await request.query(`SELECT COUNT(*) as total FROM VendorCodes ${whereClause}`);
  const total = countResult.recordset[0].total;

  const dataResult = await request
    .input('offset', sql.Int, offset)
    .input('limit', sql.Int, safeLimit)
    .query(`
      SELECT * FROM VendorCodes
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

async function updateVendorCode(id, updateData, userId, pool) {
  const existing = await getVendorCodeById(id, pool);
  if (!existing) throw new Error('Vendor code not found');

  const updateFields = [];
  const request = pool.request().input('id', sql.VarChar, id);

  if (updateData.vendorName !== undefined) {
    updateFields.push('VendorName = @vendorName');
    request.input('vendorName', sql.NVarChar, updateData.vendorName || null);
  }
  if (updateData.description !== undefined) {
    updateFields.push('Description = @description');
    request.input('description', sql.NVarChar, updateData.description || null);
  }
  if (updateData.isActive !== undefined) {
    updateFields.push('IsActive = @isActive');
    request.input('isActive', sql.Bit, updateData.isActive ? 1 : 0);
  }

  if (updateFields.length === 0) return existing;

  updateFields.push('UpdatedAt = dbo.GetEnvDate()');
  await request.query(`UPDATE VendorCodes SET ${updateFields.join(', ')} WHERE Id = @id`);

  await SystemLogService.log({
    type: 'UPDATE',
    entityType: 'VENDOR_CODE',
    entityId: id,
    user: userId,
    description: `Updated vendor code: ${existing.VendorCode} (${existing.CodeType})`,
    metadata: { changes: updateData }
  });

  return getVendorCodeById(id, pool);
}

async function deleteVendorCode(id, userId, pool) {
  const existing = await getVendorCodeById(id, pool);
  if (!existing) throw new Error('Vendor code not found');

  const refCheck = await pool.request()
    .input('id', sql.VarChar, id)
    .query('SELECT COUNT(*) as cnt FROM PoDfCostData WHERE VendorCodeId = @id');

  if (refCheck.recordset[0].cnt > 0) {
    throw new Error(`Cannot delete: Vendor code is referenced by ${refCheck.recordset[0].cnt} PO/DF cost records`);
  }

  await pool.request()
    .input('id', sql.VarChar, id)
    .query('DELETE FROM VendorCodes WHERE Id = @id');

  await SystemLogService.log({
    type: 'DELETE',
    entityType: 'VENDOR_CODE',
    entityId: id,
    user: userId,
    description: `Deleted vendor code: ${existing.VendorCode} (${existing.CodeType})`,
    metadata: { vendorCode: existing.VendorCode, codeType: existing.CodeType }
  });

  return { success: true };
}

async function bulkImportVendorCodes(filePath, userId, pool) {
  const workbook = XLSX.readFile(filePath);
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const jsonData = XLSX.utils.sheet_to_json(sheet, { defval: '' });

  const results = { created: 0, updated: 0, skipped: 0, errors: [] };

  for (let i = 0; i < jsonData.length; i++) {
    const row = jsonData[i];
    try {
      const vendorCode = findValue(row, ['VendorCode', 'vendorCode', 'Vendor Code', 'vendor_code', 'Code']);
      const vendorName = findValue(row, ['VendorName', 'vendorName', 'Vendor Name', 'vendor_name', 'Name']);
      const description = findValue(row, ['Description', 'description']);
      const codeType = findValue(row, ['CodeType', 'codeType', 'Code Type', 'code_type', 'Type']);

      if (!vendorCode || !codeType) {
        results.errors.push({ row: i + 2, error: 'VendorCode and CodeType are required' });
        continue;
      }

      const code = vendorCode.trim().toUpperCase();
      const type = codeType.trim().toUpperCase();

      if (!['PO', 'DF'].includes(type)) {
        results.errors.push({ row: i + 2, error: `Invalid CodeType: ${type}. Must be PO or DF` });
        continue;
      }

      const existing = await getVendorCodeByCodeAndType(code, type, pool);
      if (existing) {
        const updates = {};
        if (vendorName && vendorName !== existing.VendorName) updates.vendorName = vendorName;
        if (description && description !== existing.Description) updates.description = description;
        if (Object.keys(updates).length > 0) {
          await updateVendorCode(existing.Id, updates, userId, pool);
          results.updated++;
        } else {
          results.skipped++;
        }
      } else {
        await createVendorCode({ vendorCode: code, vendorName, description, codeType: type }, userId, pool);
        results.created++;
      }
    } catch (e) {
      results.errors.push({ row: i + 2, error: e.message });
    }
  }

  return results;
}

async function getVendorCodesByType(pool) {
  const result = await pool.request().query(`
    SELECT Id, VendorCode, VendorName, CodeType FROM VendorCodes
    WHERE IsActive = 1
    ORDER BY CodeType, VendorCode
  `);

  const grouped = { PO: [], DF: [] };
  for (const row of result.recordset) {
    if (grouped[row.CodeType]) {
      grouped[row.CodeType].push({
        id: row.Id,
        vendorCode: row.VendorCode,
        vendorName: row.VendorName
      });
    }
  }
  return grouped;
}

async function exportVendorCodes(filters = {}, pool) {
  const request = pool.request();
  const whereClause = buildVendorWhere(filters, request);
  const result = await request.query(`
    SELECT VendorCode, VendorName, CodeType, Description, IsActive, CreatedAt, UpdatedAt
    FROM VendorCodes
    ${whereClause}
    ORDER BY CodeType, VendorCode
  `);
  return result.recordset;
}

module.exports = {
  createVendorCode,
  getVendorCodeById,
  getVendorCodeByCodeAndType,
  validateVendorCode,
  listVendorCodes,
  updateVendorCode,
  deleteVendorCode,
  bulkImportVendorCodes,
  getVendorCodesByType,
  exportVendorCodes
};
