'use strict';

const { sql, generateId } = require('../database/db');
const { badRequest, notFound, containsPattern, paging, pageInfo, orderBy } = require('./saleCostErrors');
const SystemLogService = require('./SystemLogService');

/**
 * Global GST tax slab configuration.
 * Active slabs must have non-overlapping inclusive [FromPrice, ToPrice] ranges.
 */

const COLUMNS = `
  t.Id AS id, t.Name AS name, t.FromPrice AS fromPrice, t.ToPrice AS toPrice,
  t.TaxPct AS taxPct, t.IsActive AS isActive, t.Notes AS notes,
  t.CreatedBy AS createdBy, t.UpdatedBy AS updatedBy, t.CreatedAt AS createdAt, t.UpdatedAt AS updatedAt`;

const SORT = {
  name: 't.Name',
  fromPrice: 't.FromPrice',
  toPrice: 't.ToPrice',
  taxPct: 't.TaxPct',
  isActive: 't.IsActive',
  createdAt: 't.CreatedAt',
  updatedAt: 't.UpdatedAt',
};

const round = (val, scale) => {
  const f = 10 ** scale;
  return Math.round(Number(val) * f) / f;
};

function assertValidRange(fromPrice, toPrice, taxPct) {
  const from = Number(fromPrice);
  const to = Number(toPrice);
  const pct = Number(taxPct);
  if (!Number.isFinite(from) || from < 0) throw badRequest('From price must be a number >= 0', 'invalid_tax_range');
  if (!Number.isFinite(to) || to < from) throw badRequest('To price must be greater than or equal to From price', 'invalid_tax_range');
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw badRequest('Tax % must be between 0 and 100', 'invalid_tax_pct');
  return { fromPrice: round(from, 2), toPrice: round(to, 2), taxPct: round(pct, 4) };
}

async function ensureNoActiveOverlap(pool, { fromPrice, toPrice, excludeId = null }) {
  const req = pool.request()
    .input('fromPrice', sql.Decimal(18, 2), fromPrice)
    .input('toPrice', sql.Decimal(18, 2), toPrice);
  let excludeClause = '';
  if (excludeId) {
    req.input('excludeId', sql.VarChar(50), excludeId);
    excludeClause = 'AND Id <> @excludeId';
  }
  const conflictRes = await req.query(`
    SELECT TOP 1 Id, Name, FromPrice, ToPrice, TaxPct
    FROM dbo.SaleCostTaxSlabs
    WHERE IsActive = 1
      ${excludeClause}
      AND FromPrice <= @toPrice
      AND ToPrice >= @fromPrice
    ORDER BY FromPrice
  `);
  const clash = conflictRes.recordset[0];
  if (clash) {
    const label = clash.Name ? `"${clash.Name}" ` : '';
    throw badRequest(
      `Active tax slab ${label}(₹${Number(clash.FromPrice)}–₹${Number(clash.ToPrice)} at ${Number(clash.TaxPct)}%) overlaps with ₹${fromPrice}–₹${toPrice}.`,
      'overlapping_tax_slab_ranges'
    );
  }
}

function present(row) {
  if (!row) return null;
  return {
    ...row,
    fromPrice: Number(row.fromPrice),
    toPrice: Number(row.toPrice),
    taxPct: Number(row.taxPct),
    isActive: Boolean(row.isActive),
  };
}

async function listTaxSlabs(filters = {}, pool) {
  const pg = paging(filters, { defaultLimit: 50 });
  const where = [];
  const inputs = [];
  if (filters.search) {
    where.push(`(t.Name LIKE @search ESCAPE '\\' OR t.Notes LIKE @search ESCAPE '\\')`);
    inputs.push(['search', sql.NVarChar(300), containsPattern(filters.search)]);
  }
  if (filters.isActive !== undefined && filters.isActive !== '') {
    where.push('t.IsActive = @isActive');
    inputs.push(['isActive', sql.Bit, filters.isActive === true || filters.isActive === 'true' ? 1 : 0]);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const bind = req => {
    for (const [name, type, value] of inputs) req.input(name, type, value);
    return req;
  };

  const count = await bind(pool.request()).query(`SELECT COUNT(*) AS total FROM dbo.SaleCostTaxSlabs t ${whereSql}`);
  const data = await bind(pool.request())
    .input('offset', sql.Int, pg.offset)
    .input('limit', sql.Int, pg.limit)
    .query(`
      SELECT ${COLUMNS}
      FROM dbo.SaleCostTaxSlabs t
      ${whereSql}
      ORDER BY ${orderBy(filters.sortBy, filters.sortOrder || 'asc', SORT, 'fromPrice')}, t.Id
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);
  return { data: data.recordset.map(present), pagination: pageInfo(pg, count.recordset[0].total) };
}

async function listActiveTaxSlabs(pool) {
  const result = await pool.request().query(`
    SELECT ${COLUMNS}
    FROM dbo.SaleCostTaxSlabs t
    WHERE t.IsActive = 1
    ORDER BY t.FromPrice ASC, t.ToPrice ASC
  `);
  return result.recordset.map(present);
}

async function getTaxSlabById(id, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar(50), id)
    .query(`SELECT ${COLUMNS} FROM dbo.SaleCostTaxSlabs t WHERE t.Id = @id`);
  return present(result.recordset[0]);
}

async function createTaxSlab(input, userId, pool) {
  const { fromPrice, toPrice, taxPct } = assertValidRange(input.fromPrice, input.toPrice, input.taxPct);
  const isActive = input.isActive === undefined ? true : Boolean(input.isActive);
  if (isActive) {
    await ensureNoActiveOverlap(pool, { fromPrice, toPrice });
  }

  const id = generateId();
  await pool.request()
    .input('id', sql.VarChar(50), id)
    .input('name', sql.NVarChar(120), String(input.name || '').trim() || null)
    .input('fromPrice', sql.Decimal(18, 2), fromPrice)
    .input('toPrice', sql.Decimal(18, 2), toPrice)
    .input('taxPct', sql.Decimal(8, 4), taxPct)
    .input('isActive', sql.Bit, isActive ? 1 : 0)
    .input('notes', sql.NVarChar(sql.MAX), String(input.notes || '').trim() || null)
    .input('userId', sql.VarChar(100), userId || null)
    .query(`
      INSERT INTO dbo.SaleCostTaxSlabs
        (Id, Name, FromPrice, ToPrice, TaxPct, IsActive, Notes, CreatedBy, UpdatedBy)
      VALUES
        (@id, @name, @fromPrice, @toPrice, @taxPct, @isActive, @notes, @userId, @userId)
    `);

  await SystemLogService.log({
    type: 'CREATE',
    entityType: 'SALE_COST_TAX_SLAB',
    entityId: id,
    user: userId,
    description: `Created GST tax slab: ${fromPrice}–${toPrice} at ${taxPct}%`,
    metadata: { name: input.name, fromPrice, toPrice, taxPct, isActive },
  });

  return getTaxSlabById(id, pool);
}

async function updateTaxSlab(id, input, userId, pool) {
  const existing = await getTaxSlabById(id, pool);
  if (!existing) throw notFound('Tax slab not found');

  const nextFrom = input.fromPrice !== undefined ? input.fromPrice : existing.fromPrice;
  const nextTo = input.toPrice !== undefined ? input.toPrice : existing.toPrice;
  const nextPct = input.taxPct !== undefined ? input.taxPct : existing.taxPct;
  const nextActive = input.isActive !== undefined ? Boolean(input.isActive) : existing.isActive;

  const { fromPrice, toPrice, taxPct } = assertValidRange(nextFrom, nextTo, nextPct);
  if (nextActive) {
    await ensureNoActiveOverlap(pool, { fromPrice, toPrice, excludeId: id });
  }

  await pool.request()
    .input('id', sql.VarChar(50), id)
    .input('name', sql.NVarChar(120), input.name !== undefined ? (String(input.name || '').trim() || null) : existing.name)
    .input('fromPrice', sql.Decimal(18, 2), fromPrice)
    .input('toPrice', sql.Decimal(18, 2), toPrice)
    .input('taxPct', sql.Decimal(8, 4), taxPct)
    .input('isActive', sql.Bit, nextActive ? 1 : 0)
    .input('notes', sql.NVarChar(sql.MAX), input.notes !== undefined ? (String(input.notes || '').trim() || null) : existing.notes)
    .input('userId', sql.VarChar(100), userId || null)
    .query(`
      UPDATE dbo.SaleCostTaxSlabs
      SET Name = @name, FromPrice = @fromPrice, ToPrice = @toPrice, TaxPct = @taxPct,
          IsActive = @isActive, Notes = @notes, UpdatedBy = @userId, UpdatedAt = dbo.GetEnvDate()
      WHERE Id = @id
    `);

  await SystemLogService.log({
    type: 'UPDATE',
    entityType: 'SALE_COST_TAX_SLAB',
    entityId: id,
    user: userId,
    description: `Updated GST tax slab: ${fromPrice}–${toPrice} at ${taxPct}%`,
    metadata: { changes: input },
  });

  return getTaxSlabById(id, pool);
}

async function deleteTaxSlab(id, userId, pool) {
  const existing = await getTaxSlabById(id, pool);
  if (!existing) throw notFound('Tax slab not found');

  await pool.request().input('id', sql.VarChar(50), id).query('DELETE FROM dbo.SaleCostTaxSlabs WHERE Id = @id');

  await SystemLogService.log({
    type: 'DELETE',
    entityType: 'SALE_COST_TAX_SLAB',
    entityId: id,
    user: userId,
    description: `Deleted GST tax slab: ${existing.fromPrice}–${existing.toPrice} at ${existing.taxPct}%`,
    metadata: { deleted: existing },
  });

  return { success: true };
}

module.exports = {
  listTaxSlabs,
  listActiveTaxSlabs,
  getTaxSlabById,
  createTaxSlab,
  updateTaxSlab,
  deleteTaxSlab,
  _internal: { assertValidRange },
};
