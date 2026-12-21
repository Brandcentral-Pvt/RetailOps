'use strict';

const { sql, generateId } = require('../database/db');
const { badRequest, notFound, conflict, containsPattern, paging, pageInfo, orderBy, isUniqueViolation } = require('./saleCostErrors');
const SystemLogService = require('./SystemLogService');
const XLSX = require('xlsx');

/**
 * Vendor code registry.
 *
 * A vendor code is registered once per code type (PO or DF). PO/DF cost
 * uploads are validated against this registry, and it is what tells a PO row
 * from a DF row when the same ASIN appears twice in the Amazon cost sheet.
 */

const CODE_TYPES = ['PO', 'DF'];
const MAX_BULK_ROWS = 5000;

const COLUMNS = `
  v.Id AS id, v.VendorCode AS vendorCode, v.VendorName AS vendorName, v.CodeType AS codeType,
  v.IsActive AS isActive, v.CreatedAt AS createdAt, v.UpdatedAt AS updatedAt`;

const SORT = {
  vendorCode: 'v.VendorCode', vendorName: 'v.VendorName', codeType: 'v.CodeType',
  isActive: 'v.IsActive', createdAt: 'v.CreatedAt', updatedAt: 'v.UpdatedAt',
};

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

const normalizeCode = value => String(value ?? '').trim().toUpperCase();

function requireCodeAndType(vendorCode, codeType) {
  const code = normalizeCode(vendorCode);
  const type = normalizeCode(codeType);
  if (!code) throw badRequest('Vendor code is required');
  if (code.length > 50) throw badRequest('Vendor code is longer than 50 characters');
  if (!CODE_TYPES.includes(type)) throw badRequest('CodeType must be PO or DF');
  return { code, type };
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

async function createVendorCode({ vendorCode, vendorName, description, codeType, isActive, sellerId }, userId, pool) {
  const { code, type } = requireCodeAndType(vendorCode, codeType);

  const existing = await pool.request()
    .input('vendorCode', sql.NVarChar, code)
    .input('codeType', sql.NVarChar, type)
    .query('SELECT Id FROM VendorCodes WHERE VendorCode = @vendorCode AND CodeType = @codeType');

  if (existing.recordset.length > 0) {
    throw conflict(`Vendor code ${code} already exists for ${type}`, 'vendor_code_exists');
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

  if (sellerId) {
    const sellerResult = await pool.request()
      .input('id', sql.VarChar(100), sellerId)
      .query('SELECT PoCode, DfCode FROM dbo.Sellers WHERE Id = @id');
    const seller = sellerResult.recordset[0];
    if (seller) {
      const currentPo = seller.PoCode || '';
      const currentDf = seller.DfCode || '';
      let newPo = currentPo, newDf = currentDf;
      if (type === 'PO' && !currentPo.split(',').map(c => c.trim()).includes(code)) {
        newPo = currentPo ? `${currentPo}, ${code}` : code;
      }
      if (type === 'DF' && !currentDf.split(',').map(c => c.trim()).includes(code)) {
        newDf = currentDf ? `${currentDf}, ${code}` : code;
      }
      if (newPo !== currentPo || newDf !== currentDf) {
        await pool.request()
          .input('id', sql.VarChar(100), sellerId)
          .input('poCode', sql.NVarChar(100), newPo)
          .input('dfCode', sql.NVarChar(100), newDf)
          .query('UPDATE dbo.Sellers SET PoCode = @poCode, DfCode = @dfCode, UpdatedAt = dbo.GetEnvDate() WHERE Id = @id');
      }
    }
  }

  await SystemLogService.log({
    type: 'CREATE', entityType: 'VENDOR_CODE', entityId: id, user: userId,
    description: `Created vendor code: ${code} (${type})`,
    metadata: { vendorCode: code, vendorName, codeType: type, sellerId },
  });

  return getVendorCodeById(id, pool);
}

async function getVendorCodeById(id, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar(100), id)
    .query(`SELECT ${COLUMNS} FROM dbo.VendorCodes v WHERE v.Id = @id`);
  return result.recordset[0] || null;
}

async function getVendorCodeByCodeAndType(vendorCode, codeType, pool) {
  const result = await pool.request()
    .input('vendorCode', sql.NVarChar(50), normalizeCode(vendorCode))
    .input('codeType', sql.NVarChar(10), normalizeCode(codeType))
    .query(`SELECT ${COLUMNS} FROM dbo.VendorCodes v WHERE v.VendorCode = @vendorCode AND v.CodeType = @codeType`);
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
  return { valid: true, vendor };
}

async function listVendorCodes(filters = {}, pool) {
  const pg = paging(filters, { defaultLimit: 100 });
  const where = [];
  const inputs = [];
  if (filters.codeType) { where.push('v.CodeType = @codeType'); inputs.push(['codeType', sql.NVarChar(10), normalizeCode(filters.codeType)]); }
  if (filters.isActive !== undefined && filters.isActive !== '') {
    where.push('v.IsActive = @isActive');
    inputs.push(['isActive', sql.Bit, filters.isActive === true || filters.isActive === 'true' ? 1 : 0]);
  }
  if (filters.search) {
    where.push(`(v.VendorCode LIKE @search ESCAPE '\\' OR v.VendorName LIKE @search ESCAPE '\\')`);
    inputs.push(['search', sql.NVarChar(300), containsPattern(filters.search)]);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const bind = request => { for (const [name, type, value] of inputs) request.input(name, type, value); return request; };

  const count = await bind(pool.request()).query(`SELECT COUNT(*) AS total FROM dbo.VendorCodes v ${whereSql}`);
  const data = await bind(pool.request())
    .input('offset', sql.Int, pg.offset)
    .input('limit', sql.Int, pg.limit)
    .query(`
      SELECT ${COLUMNS},
        (SELECT COUNT(*) FROM dbo.PoDfCostData p WHERE p.VendorCodeId = v.Id) AS costRecords
      FROM dbo.VendorCodes v
      ${whereSql}
      ORDER BY ${orderBy(filters.sortBy, filters.sortOrder, SORT, 'createdAt')}, v.Id
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);
  return { data: data.recordset, pagination: pageInfo(pg, count.recordset[0].total) };
}

/** Vendor code and code type identify the registration and cannot be edited. */
async function updateVendorCode(id, updateData, userId, pool) {
  const existing = await getVendorCodeById(id, pool);
  if (!existing) throw notFound('Vendor code not found');

  const request = pool.request().input('id', sql.VarChar(100), id);
  const sets = [];
  if (updateData.vendorName !== undefined) {
    sets.push('VendorName = @vendorName');
    request.input('vendorName', sql.NVarChar(255), String(updateData.vendorName || '').trim() || null);
  }
  if (updateData.description !== undefined) {
    sets.push('Description = @description');
    request.input('description', sql.NVarChar, updateData.description || null);
  }
  if (updateData.isActive !== undefined) {
    sets.push('IsActive = @isActive');
    request.input('isActive', sql.Bit, updateData.isActive ? 1 : 0);
  }
  if (sets.length === 0) return existing;

  await request.query(`UPDATE dbo.VendorCodes SET ${sets.join(', ')}, UpdatedAt = dbo.GetEnvDate() WHERE Id = @id`);
  await SystemLogService.log({
    type: 'UPDATE', entityType: 'VENDOR_CODE', entityId: id, user: userId,
    description: `Updated vendor code: ${existing.vendorCode} (${existing.codeType})`,
    metadata: { changes: updateData },
  });
  return getVendorCodeById(id, pool);
}

async function deleteVendorCode(id, userId, pool) {
  const existing = await getVendorCodeById(id, pool);
  if (!existing) throw notFound('Vendor code not found');

  const references = await pool.request()
    .input('id', sql.VarChar(100), id)
    .query('SELECT COUNT(*) AS cnt FROM dbo.PoDfCostData WHERE VendorCodeId = @id');
  const inUse = () => conflict('Cannot delete: vendor code is used by PO/DF cost records. Deactivate it instead.', 'vendor_code_in_use');
  if (references.recordset[0].cnt > 0) throw inUse();

  try {
    await pool.request().input('id', sql.VarChar(100), id).query('DELETE FROM dbo.VendorCodes WHERE Id = @id');
  } catch (error) {
    if (error.number === 547) throw inUse();
    throw error;
  }
  await SystemLogService.log({
    type: 'DELETE', entityType: 'VENDOR_CODE', entityId: id, user: userId,
    description: `Deleted vendor code: ${existing.vendorCode} (${existing.codeType})`,
    metadata: { vendorCode: existing.vendorCode, codeType: existing.codeType },
  });
  return { success: true };
}

async function bulkImportVendorCodes(filePath, userId, pool) {
  let rows;
  try {
    const workbook = XLSX.readFile(filePath);
    rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { defval: '' });
  } catch (error) {
    throw badRequest('The file could not be read as an Excel or CSV sheet.', 'invalid_sheet');
  }
  if (rows.length === 0) throw badRequest('The sheet has no rows. Expected columns: Vendor Code, Vendor Name, Code Type.', 'invalid_sheet');
  if (rows.length > MAX_BULK_ROWS) throw badRequest(`The sheet has more than ${MAX_BULK_ROWS} rows.`, 'invalid_sheet');

  const results = { totalRows: rows.length, created: 0, updated: 0, skipped: 0, errors: [] };
  for (let i = 0; i < rows.length; i++) {
    const rowNumber = i + 2; // header is row 1
    try {
      const row = rows[i];
      const vendorCode = findValue(row, ['VendorCode', 'Vendor', 'Code']);
      const vendorName = findValue(row, ['VendorName', 'Name']);
      const description = findValue(row, ['Description', 'description']);
      const codeType = findValue(row, ['CodeType', 'Type']);
      if (!vendorCode && !vendorName && !codeType) { results.skipped += 1; continue; }

      const { code, type } = requireCodeAndType(vendorCode, codeType);
      const existing = await getVendorCodeByCodeAndType(code, type, pool);

      if (!existing) {
        await pool.request()
          .input('id', sql.VarChar, generateId())
          .input('vendorCode', sql.NVarChar, code)
          .input('vendorName', sql.NVarChar, vendorName || null)
          .input('description', sql.NVarChar, description || null)
          .input('codeType', sql.NVarChar, type)
          .input('isActive', sql.Bit, 1)
          .query(`
            INSERT INTO VendorCodes (Id, VendorCode, VendorName, Description, CodeType, IsActive)
            VALUES (@id, @vendorCode, @vendorName, @description, @codeType, @isActive)
          `);
        results.created += 1;
      } else if (vendorName && vendorName !== existing.vendorName) {
        await pool.request()
          .input('id', sql.VarChar(100), existing.id)
          .input('vendorName', sql.NVarChar(255), vendorName)
          .query('UPDATE dbo.VendorCodes SET VendorName = @vendorName, UpdatedAt = dbo.GetEnvDate() WHERE Id = @id');
        results.updated += 1;
      } else {
        results.skipped += 1;
      }
    } catch (error) {
      if (!error.status || error.status >= 500) throw error;
      results.errors.push({ row: rowNumber, message: error.message });
    }
  }

  await SystemLogService.log({
    type: 'IMPORT', entityType: 'VENDOR_CODES', user: userId,
    description: `Bulk imported vendor codes: ${results.created} created, ${results.updated} updated`,
    metadata: { created: results.created, updated: results.updated, skipped: results.skipped, errors: results.errors.length },
  });
  return results;
}

/** Active vendor codes grouped by type, for dropdowns. */
async function getVendorCodesByType(pool) {
  const result = await pool.request().query(`
    SELECT Id, VendorCode, VendorName, CodeType FROM dbo.VendorCodes
    WHERE IsActive = 1
    ORDER BY CodeType, VendorCode
  `);
  const grouped = { PO: [], DF: [] };
  for (const row of result.recordset) {
    if (grouped[row.CodeType]) grouped[row.CodeType].push({ id: row.Id, vendorCode: row.VendorCode, vendorName: row.VendorName });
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
  CODE_TYPES,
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
