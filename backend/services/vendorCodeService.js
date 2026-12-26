'use strict';

const { sql, generateId } = require('../database/db');
const { badRequest, notFound, conflict, containsPattern, paging, pageInfo, orderBy, isUniqueViolation } = require('./saleCostErrors');
const SystemLogService = require('./SystemLogService');
const { vendorCodeScopeClause, bindInputs } = require('./saleCostScope');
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
const EXPORT_LIMIT = 100000;

const COLUMNS = `
  v.Id AS id, v.VendorCode AS vendorCode, v.VendorName AS vendorName, v.Description AS description,
  v.CodeType AS codeType, v.IsActive AS isActive, v.CreatedAt AS createdAt, v.UpdatedAt AS updatedAt`;

const SORT = {
  vendorCode: 'v.VendorCode', vendorName: 'v.VendorName', codeType: 'v.CodeType',
  isActive: 'v.IsActive', createdAt: 'v.CreatedAt', updatedAt: 'v.UpdatedAt',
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

function appendCodeToken(existingRaw, code) {
  const tokens = String(existingRaw || '')
    .split(',')
    .map(c => c.trim())
    .filter(Boolean);
  if (!tokens.some(t => t.toUpperCase() === code.toUpperCase())) {
    tokens.push(code);
  }
  return tokens.join(',');
}

function buildFilterClause(filters = {}, scope = null) {
  const where = [];
  const inputs = [];
  const scopeSql = vendorCodeScopeClause('v.VendorCode', scope, 'vcScope');
  if (scopeSql) {
    where.push(scopeSql.clause);
    inputs.push(...scopeSql.inputs);
  }
  if (filters.codeType) {
    where.push('v.CodeType = @codeType');
    inputs.push(['codeType', sql.NVarChar(10), normalizeCode(filters.codeType)]);
  }
  if (filters.isActive !== undefined && filters.isActive !== '') {
    where.push('v.IsActive = @isActive');
    inputs.push(['isActive', sql.Bit, filters.isActive === true || filters.isActive === 'true' ? 1 : 0]);
  }
  if (filters.search) {
    where.push(`(v.VendorCode LIKE @search ESCAPE '\\' OR v.VendorName LIKE @search ESCAPE '\\' OR v.Description LIKE @search ESCAPE '\\')`);
    inputs.push(['search', sql.NVarChar(300), containsPattern(filters.search)]);
  }
  return {
    whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
    bind: request => {
      for (const [name, type, value] of inputs) request.input(name, type, value);
      return request;
    },
  };
}

async function createVendorCode({ vendorCode, vendorName, description, codeType, isActive, sellerId, warehouseCode }, userId, pool) {
  const { code, type } = requireCodeAndType(vendorCode, codeType);

  const existing = await pool.request()
    .input('vendorCode', sql.NVarChar(50), code)
    .input('codeType', sql.NVarChar(10), type)
    .query('SELECT Id FROM dbo.VendorCodes WHERE VendorCode = @vendorCode AND CodeType = @codeType');

  if (existing.recordset.length > 0) {
    throw conflict(`Vendor code ${code} already exists for ${type}`, 'vendor_code_exists');
  }

  const id = generateId();
  try {
    await pool.request()
      .input('id', sql.VarChar(50), id)
      .input('vendorCode', sql.NVarChar(50), code)
      .input('vendorName', sql.NVarChar(255), String(vendorName || '').trim() || null)
      .input('description', sql.NVarChar(sql.MAX), String(description || '').trim() || null)
      .input('codeType', sql.NVarChar(10), type)
      .input('isActive', sql.Bit, isActive === undefined ? 1 : (isActive ? 1 : 0))
      .query(`
        INSERT INTO dbo.VendorCodes (Id, VendorCode, VendorName, Description, CodeType, IsActive)
        VALUES (@id, @vendorCode, @vendorName, @description, @codeType, @isActive)
      `);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict(`Vendor code ${code} already exists for ${type}`, 'vendor_code_exists');
    }
    throw error;
  }

  if (sellerId) {
    const sellerResult = await pool.request()
      .input('id', sql.VarChar(100), sellerId)
      .query('SELECT PoCode, DfCode, WarehouseCode FROM dbo.Sellers WHERE Id = @id');
    const seller = sellerResult.recordset[0];
    if (seller) {
      const nextPo = type === 'PO' ? appendCodeToken(seller.PoCode, code) : seller.PoCode;
      const nextDf = type === 'DF' ? appendCodeToken(seller.DfCode, code) : seller.DfCode;
      const nextWh = warehouseCode !== undefined && String(warehouseCode).trim() !== ''
        ? String(warehouseCode).trim()
        : seller.WarehouseCode;
      if (nextPo !== seller.PoCode || nextDf !== seller.DfCode || nextWh !== seller.WarehouseCode) {
        await pool.request()
          .input('id', sql.VarChar(100), sellerId)
          .input('poCode', sql.NVarChar(100), nextPo ? nextPo.slice(0, 100) : null)
          .input('dfCode', sql.NVarChar(100), nextDf ? nextDf.slice(0, 100) : null)
          .input('warehouseCode', sql.NVarChar(255), nextWh ? nextWh.slice(0, 255) : null)
          .query('UPDATE dbo.Sellers SET PoCode = @poCode, DfCode = @dfCode, WarehouseCode = @warehouseCode, UpdatedAt = dbo.GetEnvDate() WHERE Id = @id');
      }
    }
  }

  await SystemLogService.log({
    type: 'CREATE', entityType: 'VENDOR_CODE', entityId: id, user: userId,
    description: `Created vendor code: ${code} (${type})`,
    metadata: { vendorCode: code, vendorName, codeType: type, sellerId, warehouseCode },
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
  const code = normalizeCode(vendorCode);
  const type = normalizeCode(codeType);

  if (!code || !type) return { valid: false, error: 'Vendor code and type required' };
  if (!CODE_TYPES.includes(type)) return { valid: false, error: 'CodeType must be PO or DF' };

  const vendor = await getVendorCodeByCodeAndType(code, type, pool);
  if (!vendor) {
    return { valid: false, error: `Vendor code ${code} not registered for ${type}` };
  }
  if (!vendor.isActive) {
    return { valid: false, error: `Vendor code ${code} (${type}) is inactive` };
  }
  return { valid: true, vendor };
}

async function listVendorCodes(filters = {}, pool, scope = null) {
  const pg = paging(filters, { defaultLimit: 100 });
  const { whereSql, bind } = buildFilterClause(filters, scope);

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
    request.input('description', sql.NVarChar(sql.MAX), String(updateData.description || '').trim() || null);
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
  } catch {
    throw badRequest('The file could not be read as an Excel or CSV sheet.', 'invalid_sheet');
  }
  if (rows.length === 0) throw badRequest('The sheet has no rows. Expected columns: Vendor Code, Vendor Name, Code Type.', 'invalid_sheet');
  if (rows.length > MAX_BULK_ROWS) throw badRequest(`The sheet has more than ${MAX_BULK_ROWS} rows.`, 'invalid_sheet');

  const results = { totalRows: rows.length, created: 0, updated: 0, skipped: 0, errors: [] };
  for (let i = 0; i < rows.length; i++) {
    const rowNumber = i + 2;
    try {
      const row = rows[i];
      const vendorCode = findValue(row, ['VendorCode', 'Vendor Code', 'Vendor', 'Code']);
      const vendorName = findValue(row, ['VendorName', 'Vendor Name', 'Name']);
      const description = findValue(row, ['Description', 'description']);
      const codeType = findValue(row, ['CodeType', 'Code Type', 'Type']);
      const statusRaw = findValue(row, ['IsActive', 'Active', 'Status']);
      if (!vendorCode && !vendorName && !codeType) { results.skipped += 1; continue; }

      const { code, type } = requireCodeAndType(vendorCode, codeType);
      const isActive = statusRaw ? !['false', '0', 'inactive', 'no'].includes(statusRaw.toLowerCase()) : undefined;
      const existing = await getVendorCodeByCodeAndType(code, type, pool);

      if (!existing) {
        await pool.request()
          .input('id', sql.VarChar(50), generateId())
          .input('vendorCode', sql.NVarChar(50), code)
          .input('vendorName', sql.NVarChar(255), vendorName || null)
          .input('description', sql.NVarChar(sql.MAX), description || null)
          .input('codeType', sql.NVarChar(10), type)
          .input('isActive', sql.Bit, isActive === undefined ? 1 : (isActive ? 1 : 0))
          .query(`
            INSERT INTO dbo.VendorCodes (Id, VendorCode, VendorName, Description, CodeType, IsActive)
            VALUES (@id, @vendorCode, @vendorName, @description, @codeType, @isActive)
          `);
        results.created += 1;
      } else {
        const sets = [];
        const req = pool.request().input('id', sql.VarChar(100), existing.id);
        if (vendorName && vendorName !== existing.vendorName) {
          sets.push('VendorName = @vendorName');
          req.input('vendorName', sql.NVarChar(255), vendorName);
        }
        if (description && description !== existing.description) {
          sets.push('Description = @description');
          req.input('description', sql.NVarChar(sql.MAX), description);
        }
        if (isActive !== undefined && Boolean(isActive) !== Boolean(existing.isActive)) {
          sets.push('IsActive = @isActive');
          req.input('isActive', sql.Bit, isActive ? 1 : 0);
        }
        if (sets.length > 0) {
          await req.query(`UPDATE dbo.VendorCodes SET ${sets.join(', ')}, UpdatedAt = dbo.GetEnvDate() WHERE Id = @id`);
          results.updated += 1;
        } else {
          results.skipped += 1;
        }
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
async function getVendorCodesByType(pool, scope = null) {
  const scopeSql = vendorCodeScopeClause('VendorCode', scope, 'vcType');
  const req = pool.request();
  if (scopeSql) bindInputs(req, scopeSql.inputs);
  const result = await req.query(`
    SELECT Id, VendorCode, VendorName, CodeType FROM dbo.VendorCodes
    WHERE IsActive = 1${scopeSql ? ` AND ${scopeSql.clause}` : ''}
    ORDER BY CodeType, VendorCode
  `);
  const grouped = { PO: [], DF: [] };
  for (const row of result.recordset) {
    if (grouped[row.CodeType]) {
      grouped[row.CodeType].push({ id: row.Id, vendorCode: row.VendorCode, vendorName: row.VendorName });
    }
  }
  return grouped;
}

async function exportVendorCodes(filters = {}, pool, scope = null) {
  const { whereSql, bind } = buildFilterClause(filters, scope);
  const result = await bind(pool.request()).query(`
    SELECT TOP (${EXPORT_LIMIT})
      v.VendorCode AS [Vendor Code],
      v.VendorName AS [Vendor Name],
      v.CodeType AS [Code Type],
      v.Description AS [Description],
      CASE WHEN v.IsActive = 1 THEN 'Active' ELSE 'Inactive' END AS [Status],
      v.CreatedAt AS [Created At],
      v.UpdatedAt AS [Updated At]
    FROM dbo.VendorCodes v
    ${whereSql}
    ORDER BY v.CodeType, v.VendorCode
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
  exportVendorCodes,
};
