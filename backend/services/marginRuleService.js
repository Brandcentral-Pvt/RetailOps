'use strict';

const XLSX = require('xlsx');
const { sql, generateId } = require('../database/db');
const { badRequest, notFound, containsPattern, paging, pageInfo, orderBy } = require('./saleCostErrors');
const SystemLogService = require('./SystemLogService');
const { sellerIdInClause } = require('./saleCostScope');

/**
 * Seller-wise margin rules and price-range slabs.
 *
 * Each rule holds two independent stages: PURCHASE and SALE. Each stage stores
 * one or more non-overlapping price ranges ([fromPrice, toPrice]) where the
 * margin metric is strictly either RUPEE or PERCENT (never both together).
 *
 * Rules are stored independently (DRAFT while being saved step-by-step,
 * SUBMITTED on final submit). No cost formulas are applied to SaleCostData.
 */

const STAGES = ['PURCHASE', 'SALE'];
const METRICS = ['RUPEE', 'PERCENT'];
const STATUSES = ['DRAFT', 'SUBMITTED'];
const RULE_TYPES = ['MANUAL', 'TP'];
const MAX_BULK_ROWS = 5000;

const SORT = {
  sellerName: 'r.SellerName',
  ruleType: 'r.RuleType',
  status: 'r.Status',
  purchaseSavedAt: 'r.PurchaseSavedAt',
  saleSavedAt: 'r.SaleSavedAt',
  submittedAt: 'r.SubmittedAt',
  createdAt: 'r.CreatedAt',
  updatedAt: 'r.UpdatedAt',
};

const normalizeUpper = value => String(value ?? '').trim().toUpperCase();

function normalizeStage(value) {
  const stage = normalizeUpper(value);
  if (stage === 'PURCHASE MARGIN') return 'PURCHASE';
  if (stage === 'SALE MARGIN') return 'SALE';
  return stage;
}

function normalizeMetric(value) {
  const metric = normalizeUpper(value).replace(/\s+/g, '');
  if (['RUPEE', 'RUPEES', 'RS', 'RS.', 'INR', '₹', 'FLAT', 'FIXED', 'AMOUNT'].includes(metric)) return 'RUPEE';
  if (['PERCENT', 'PERCENTAGE', 'PCT', '%'].includes(metric)) return 'PERCENT';
  return metric;
}

function parseNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  const cleaned = String(value).trim().replace(/[,\s₹$€£%]|rs\.?|inr/gi, '');
  if (!cleaned) return null;
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return NaN;
  return Number(cleaned);
}

const isBlank = value => value === null || value === undefined || String(value).trim() === '';

function roundTo(num, scale) {
  const factor = 10 ** scale;
  return Math.round(num * factor) / factor;
}

/**
 * Validate and normalise a list of slabs for one stage.
 * Enforces non-empty list, valid bounds, strictly RUPEE or PERCENT, non-negative
 * values, and zero overlapping price ranges (inclusive endpoints).
 */
function validateSlabs(slabs, stageLabel = 'margin') {
  if (!Array.isArray(slabs) || slabs.length === 0) {
    throw badRequest(`Add at least one price range for ${stageLabel}.`, 'slabs_required');
  }

  const normalized = [];
  for (let i = 0; i < slabs.length; i++) {
    const raw = slabs[i] || {};
    const label = `${stageLabel} range #${i + 1}`;

    const hasBothFields = !isBlank(raw.rupeeValue) && !isBlank(raw.percentValue);
    if (hasBothFields) {
      throw badRequest(`${label}: enter either rupee or %, not both.`, 'invalid_slab_metric');
    }

    const fromPrice = parseNumber(raw.fromPrice);
    const toPrice = parseNumber(raw.toPrice);
    if (fromPrice === null || Number.isNaN(fromPrice) || fromPrice < 0) {
      throw badRequest(`${label}: "From" price must be a number >= 0.`, 'invalid_slab_range');
    }
    if (toPrice === null || Number.isNaN(toPrice) || toPrice < fromPrice) {
      throw badRequest(`${label}: "To" price must be greater than or equal to "From" price.`, 'invalid_slab_range');
    }

    const metricType = normalizeMetric(raw.metricType);
    if (!METRICS.includes(metricType)) {
      throw badRequest(`${label}: choose either RUPEE or PERCENT.`, 'invalid_slab_metric');
    }

    const marginValue = parseNumber(raw.marginValue);
    if (marginValue === null || Number.isNaN(marginValue) || marginValue < 0) {
      throw badRequest(`${label}: margin value must be a number >= 0.`, 'invalid_slab_value');
    }
    const maxVal = metricType === 'PERCENT' ? 9999.9999 : 1e14;
    if (marginValue > maxVal) {
      throw badRequest(`${label}: margin value exceeds allowed limit.`, 'invalid_slab_value');
    }

    normalized.push({
      fromPrice: roundTo(fromPrice, 2),
      toPrice: roundTo(toPrice, 2),
      metricType,
      marginValue: roundTo(marginValue, 4),
    });
  }

  const sorted = [...normalized].sort((a, b) => a.fromPrice - b.fromPrice || a.toPrice - b.toPrice);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (curr.fromPrice <= prev.toPrice) {
      throw badRequest(
        `${stageLabel}: price ranges ${prev.fromPrice}–${prev.toPrice} and ${curr.fromPrice}–${curr.toPrice} overlap.`,
        'overlapping_slab_ranges'
      );
    }
  }

  return sorted.map((slab, idx) => ({ ...slab, sortOrder: idx }));
}

function shapeRule(header, slabs = []) {
  const purchaseSlabs = slabs
    .filter(s => s.marginStage === 'PURCHASE')
    .sort((a, b) => a.sortOrder - b.sortOrder || a.fromPrice - b.fromPrice);
  const saleSlabs = slabs
    .filter(s => s.marginStage === 'SALE')
    .sort((a, b) => a.sortOrder - b.sortOrder || a.fromPrice - b.fromPrice);
  return {
    ...header,
    ruleType: normalizeUpper(header.ruleType) === 'TP' ? 'TP' : 'MANUAL',
    purchaseSlabs,
    saleSlabs,
    purchaseSlabCount: purchaseSlabs.length,
    saleSlabCount: saleSlabs.length,
  };
}

async function replaceStageSlabs(executor, ruleId, stage, slabs) {
  await executor.request()
    .input('ruleId', sql.VarChar(50), ruleId)
    .input('stage', sql.NVarChar(20), stage)
    .query('DELETE FROM dbo.SaleCostMarginSlabs WHERE MarginRuleId = @ruleId AND MarginStage = @stage');

  for (const slab of slabs) {
    await executor.request()
      .input('id', sql.VarChar(50), generateId())
      .input('ruleId', sql.VarChar(50), ruleId)
      .input('stage', sql.NVarChar(20), stage)
      .input('fromPrice', sql.Decimal(18, 2), slab.fromPrice)
      .input('toPrice', sql.Decimal(18, 2), slab.toPrice)
      .input('metricType', sql.NVarChar(10), slab.metricType)
      .input('marginValue', sql.Decimal(18, 4), slab.marginValue)
      .input('sortOrder', sql.Int, slab.sortOrder)
      .query(`
        INSERT INTO dbo.SaleCostMarginSlabs
          (Id, MarginRuleId, MarginStage, FromPrice, ToPrice, MetricType, MarginValue, SortOrder)
        VALUES
          (@id, @ruleId, @stage, @fromPrice, @toPrice, @metricType, @marginValue, @sortOrder)
      `);
  }
}

async function findSellerById(sellerId, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar(100), sellerId)
    .query('SELECT Id AS id, Name AS name, SellerId AS sellerCode FROM dbo.Sellers WHERE Id = @id');
  return result.recordset[0] || null;
}

async function fetchSlabsForRules(ruleIds, pool) {
  if (!ruleIds.length) return new Map();
  const result = await pool.request()
    .input('json', sql.NVarChar(sql.MAX), JSON.stringify(ruleIds))
    .query(`
      SELECT
        s.Id AS id, s.MarginRuleId AS marginRuleId, s.MarginStage AS marginStage,
        s.FromPrice AS fromPrice, s.ToPrice AS toPrice, s.MetricType AS metricType,
        s.MarginValue AS marginValue, s.SortOrder AS sortOrder
      FROM dbo.SaleCostMarginSlabs s
      JOIN OPENJSON(@json) j ON s.MarginRuleId = CAST(j.[value] AS VARCHAR(50)) COLLATE DATABASE_DEFAULT
      ORDER BY s.MarginStage, s.SortOrder, s.FromPrice
    `);
  const byRule = new Map();
  for (const row of result.recordset) {
    if (!byRule.has(row.marginRuleId)) byRule.set(row.marginRuleId, []);
    byRule.get(row.marginRuleId).push({
      id: row.id,
      marginRuleId: row.marginRuleId,
      marginStage: row.marginStage,
      fromPrice: Number(row.fromPrice),
      toPrice: Number(row.toPrice),
      metricType: row.metricType,
      marginValue: Number(row.marginValue),
      sortOrder: row.sortOrder,
    });
  }
  return byRule;
}

async function listMarginRules(filters = {}, pool, scope = null) {
  const pg = paging(filters, { defaultLimit: 50 });
  const where = [];
  const inputs = [];

  const scopeSql = sellerIdInClause('r.SellerId', scope, 'mrScope');
  if (scopeSql) {
    where.push(scopeSql.clause);
    inputs.push(...scopeSql.inputs);
  }

  if (filters.search) {
    where.push(`r.SellerName LIKE @search ESCAPE '\\'`);
    inputs.push(['search', sql.NVarChar(300), containsPattern(filters.search)]);
  }
  if (filters.sellerId) {
    where.push('r.SellerId = @sellerId');
    inputs.push(['sellerId', sql.VarChar(100), filters.sellerId]);
  }
  if (filters.status && STATUSES.includes(normalizeUpper(filters.status))) {
    where.push('r.Status = @status');
    inputs.push(['status', sql.NVarChar(20), normalizeUpper(filters.status)]);
  }
  if (filters.ruleType && RULE_TYPES.includes(normalizeUpper(filters.ruleType))) {
    where.push('r.RuleType = @ruleType');
    inputs.push(['ruleType', sql.NVarChar(20), normalizeUpper(filters.ruleType)]);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const bind = req => {
    for (const [name, type, value] of inputs) req.input(name, type, value);
    return req;
  };

  const countRes = await bind(pool.request()).query(`SELECT COUNT(*) AS total FROM dbo.SaleCostMarginRules r ${whereSql}`);
  const dataRes = await bind(pool.request())
    .input('offset', sql.Int, pg.offset)
    .input('limit', sql.Int, pg.limit)
    .query(`
      SELECT
        r.Id AS id, r.SellerId AS sellerId, r.SellerName AS sellerName, r.RuleType AS ruleType, r.Status AS status,
        r.PurchaseSavedAt AS purchaseSavedAt, r.SaleSavedAt AS saleSavedAt, r.SubmittedAt AS submittedAt,
        r.CreatedBy AS createdBy, r.UpdatedBy AS updatedBy, r.CreatedAt AS createdAt, r.UpdatedAt AS updatedAt
      FROM dbo.SaleCostMarginRules r
      ${whereSql}
      ORDER BY ${orderBy(filters.sortBy, filters.sortOrder, SORT, 'updatedAt')}, r.Id
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);

  const rules = dataRes.recordset;
  const slabsByRule = await fetchSlabsForRules(rules.map(r => r.id), pool);
  return {
    data: rules.map(r => shapeRule(r, slabsByRule.get(r.id) || [])),
    pagination: pageInfo(pg, countRes.recordset[0].total),
  };
}

async function getMarginRuleById(id, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar(50), id)
    .query(`
      SELECT
        r.Id AS id, r.SellerId AS sellerId, r.SellerName AS sellerName, r.RuleType AS ruleType, r.Status AS status,
        r.PurchaseSavedAt AS purchaseSavedAt, r.SaleSavedAt AS saleSavedAt, r.SubmittedAt AS submittedAt,
        r.CreatedBy AS createdBy, r.UpdatedBy AS updatedBy, r.CreatedAt AS createdAt, r.UpdatedAt AS updatedAt
      FROM dbo.SaleCostMarginRules r
      WHERE r.Id = @id
    `);
  const header = result.recordset[0];
  if (!header) return null;
  const slabsByRule = await fetchSlabsForRules([header.id], pool);
  return shapeRule(header, slabsByRule.get(header.id) || []);
}

async function runInTransaction(pool, work) {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const out = await work(tx);
    await tx.commit();
    return out;
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
}

/**
 * Save progress for one stage (PURCHASE or SALE) inside the modal wizard.
 * Creates a new DRAFT record if no rule `id` is supplied; otherwise updates
 * only that stage's slabs on the existing record.
 */
async function saveMarginStage({ id, sellerId, stage, slabs }, userId, pool) {
  const normalizedStage = normalizeStage(stage);
  if (!STAGES.includes(normalizedStage)) {
    throw badRequest('stage must be PURCHASE or SALE', 'invalid_stage');
  }
  const validatedSlabs = validateSlabs(slabs, normalizedStage === 'PURCHASE' ? 'Purchase margin' : 'Sale margin');

  let ruleId = id || null;
  let seller = null;
  if (ruleId) {
    const existing = await getMarginRuleById(ruleId, pool);
    if (!existing) throw notFound('Margin rule not found');
    seller = { id: existing.sellerId, name: existing.sellerName };
  } else {
    if (!sellerId) throw badRequest('Seller is required', 'seller_required');
    seller = await findSellerById(sellerId, pool);
    if (!seller) throw notFound('Selected seller not found');
    ruleId = generateId();
  }

  const savedAtColumn = normalizedStage === 'PURCHASE' ? 'PurchaseSavedAt' : 'SaleSavedAt';
  const isNew = !id;

  await runInTransaction(pool, async tx => {
    if (isNew) {
      await tx.request()
        .input('id', sql.VarChar(50), ruleId)
        .input('sellerId', sql.VarChar(100), seller.id)
        .input('sellerName', sql.NVarChar(255), seller.name)
        .input('userId', sql.VarChar(100), userId || null)
        .query(`
          INSERT INTO dbo.SaleCostMarginRules
            (Id, SellerId, SellerName, RuleType, Status, ${savedAtColumn}, CreatedBy, UpdatedBy)
          VALUES
            (@id, @sellerId, @sellerName, 'MANUAL', 'DRAFT', dbo.GetEnvDate(), @userId, @userId)
        `);
    } else {
      await tx.request()
        .input('id', sql.VarChar(50), ruleId)
        .input('userId', sql.VarChar(100), userId || null)
        .query(`
          UPDATE dbo.SaleCostMarginRules
          SET RuleType = 'MANUAL', ${savedAtColumn} = dbo.GetEnvDate(), UpdatedBy = @userId, UpdatedAt = dbo.GetEnvDate()
          WHERE Id = @id
        `);
    }
    await replaceStageSlabs(tx, ruleId, normalizedStage, validatedSlabs);
  });

  await SystemLogService.log({
    type: isNew ? 'CREATE' : 'UPDATE',
    entityType: 'SALE_COST_MARGIN_RULE',
    entityId: ruleId,
    user: userId,
    description: `Saved ${normalizedStage} margin slabs for ${seller.name} (${validatedSlabs.length} ranges)`,
    metadata: { sellerId: seller.id, stage: normalizedStage, slabCount: validatedSlabs.length },
  });

  return getMarginRuleById(ruleId, pool);
}

/**
 * Final submit: optionally saves the latest Sale Margin slabs in the same
 * transaction, verifies both PURCHASE and SALE slabs exist, and marks the
 * margin record SUBMITTED. Does NOT modify SaleCostData.
 */
async function submitMarginRule(id, { purchaseSlabs, saleSlabs } = {}, userId, pool) {
  const existing = await getMarginRuleById(id, pool);
  if (!existing) throw notFound('Margin rule not found');

  const validatedPurchase = purchaseSlabs ? validateSlabs(purchaseSlabs, 'Purchase margin') : null;
  const validatedSale = saleSlabs ? validateSlabs(saleSlabs, 'Sale margin') : null;

  const isTpPurchase = existing.ruleType === 'TP' && !validatedPurchase;
  const purchaseCount = validatedPurchase ? validatedPurchase.length : existing.purchaseSlabs.length;
  const saleCount = validatedSale ? validatedSale.length : existing.saleSlabs.length;

  if (!isTpPurchase && purchaseCount === 0) {
    throw badRequest('Save Purchase margin ranges before final submit.', 'purchase_stage_missing');
  }
  if (saleCount === 0) {
    throw badRequest('Save Sale margin ranges before final submit.', 'sale_stage_missing');
  }

  const nextRuleType = isTpPurchase ? 'TP' : 'MANUAL';

  await runInTransaction(pool, async tx => {
    if (validatedPurchase) {
      await replaceStageSlabs(tx, id, 'PURCHASE', validatedPurchase);
    }
    if (validatedSale) {
      await replaceStageSlabs(tx, id, 'SALE', validatedSale);
    }
    const sets = [
      'RuleType = @ruleType',
      "Status = 'SUBMITTED'",
      'SubmittedAt = dbo.GetEnvDate()',
      'UpdatedBy = @userId',
      'UpdatedAt = dbo.GetEnvDate()',
    ];
    if (validatedPurchase) sets.push('PurchaseSavedAt = dbo.GetEnvDate()');
    if (validatedSale) sets.push('SaleSavedAt = dbo.GetEnvDate()');

    await tx.request()
      .input('id', sql.VarChar(50), id)
      .input('ruleType', sql.NVarChar(20), nextRuleType)
      .input('userId', sql.VarChar(100), userId || null)
      .query(`UPDATE dbo.SaleCostMarginRules SET ${sets.join(', ')} WHERE Id = @id`);
  });

  await SystemLogService.log({
    type: 'UPDATE',
    entityType: 'SALE_COST_MARGIN_RULE',
    entityId: id,
    user: userId,
    description: `Submitted margin rule for ${existing.sellerName} (purchase: ${nextRuleType})`,
    metadata: { sellerId: existing.sellerId, ruleType: nextRuleType, purchaseSlabs: purchaseCount, saleSlabs: saleCount },
  });

  return getMarginRuleById(id, pool);
}

async function saveTpRule({ id, sellerId }, userId, pool) {
  let ruleId = id || null;
  let seller = null;
  const isNew = !id;

  if (ruleId) {
    const existing = await getMarginRuleById(ruleId, pool);
    if (!existing) throw notFound('Margin rule not found');
    seller = { id: existing.sellerId, name: existing.sellerName };
    const nextStatus = existing.status === 'SUBMITTED' && existing.saleSlabs.length > 0 ? 'SUBMITTED' : 'DRAFT';
    await pool.request()
      .input('id', sql.VarChar(50), ruleId)
      .input('status', sql.NVarChar(20), nextStatus)
      .input('userId', sql.VarChar(100), userId || null)
      .query(`
        UPDATE dbo.SaleCostMarginRules
        SET RuleType = 'TP', Status = @status, PurchaseSavedAt = dbo.GetEnvDate(),
            UpdatedBy = @userId, UpdatedAt = dbo.GetEnvDate()
        WHERE Id = @id
      `);
  } else {
    if (!sellerId) throw badRequest('Seller is required', 'seller_required');
    seller = await findSellerById(sellerId, pool);
    if (!seller) throw notFound('Selected seller not found');
    ruleId = generateId();
    await pool.request()
      .input('id', sql.VarChar(50), ruleId)
      .input('sellerId', sql.VarChar(100), seller.id)
      .input('sellerName', sql.NVarChar(255), seller.name)
      .input('userId', sql.VarChar(100), userId || null)
      .query(`
        INSERT INTO dbo.SaleCostMarginRules
          (Id, SellerId, SellerName, RuleType, Status, PurchaseSavedAt, CreatedBy, UpdatedBy)
        VALUES
          (@id, @sellerId, @sellerName, 'TP', 'DRAFT', dbo.GetEnvDate(), @userId, @userId)
      `);
  }

  await SystemLogService.log({
    type: isNew ? 'CREATE' : 'UPDATE',
    entityType: 'SALE_COST_MARGIN_RULE',
    entityId: ruleId,
    user: userId,
    description: `Set purchase margin for ${seller.name} to TP (auto from cost sheet)`,
    metadata: { sellerId: seller.id, ruleType: 'TP' },
  });

  return getMarginRuleById(ruleId, pool);
}

async function deleteMarginRule(id, userId, pool) {
  const existing = await getMarginRuleById(id, pool);
  if (!existing) throw notFound('Margin rule not found');

  await pool.request()
    .input('id', sql.VarChar(50), id)
    .query('DELETE FROM dbo.SaleCostMarginRules WHERE Id = @id');

  await SystemLogService.log({
    type: 'DELETE',
    entityType: 'SALE_COST_MARGIN_RULE',
    entityId: id,
    user: userId,
    description: `Deleted margin rule for ${existing.sellerName}`,
    metadata: { sellerId: existing.sellerId, status: existing.status },
  });

  return { success: true };
}

/* ----------------------------------------------------- template & bulk import */

const TEMPLATE_HEADERS = ['Seller Name', 'Margin Stage', 'From Price', 'To Price', 'Metric', 'Value'];

function buildMarginTemplateBuffer(sampleSellerName = 'Example Seller') {
  const wb = XLSX.utils.book_new();
  const sampleRows = [
    TEMPLATE_HEADERS,
    [sampleSellerName, 'PURCHASE', 0, 500, 'RUPEE', 50],
    [sampleSellerName, 'PURCHASE', 501, 1000, 'PERCENT', 12],
    [sampleSellerName, 'SALE', 0, 500, 'RUPEE', 80],
    [sampleSellerName, 'SALE', 501, 1000, 'PERCENT', 18],
  ];
  const dataSheet = XLSX.utils.aoa_to_sheet(sampleRows);
  dataSheet['!cols'] = [
    { wch: 24 }, { wch: 15 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 },
  ];
  XLSX.utils.book_append_sheet(wb, dataSheet, 'Margins');

  const instructions = [
    ['Column', 'Required', 'Allowed Values / Notes'],
    ['Seller Name', 'Yes', 'Exact name of an active Seller in RetailOps (case-insensitive).'],
    ['Margin Stage', 'Yes', 'PURCHASE or SALE.'],
    ['From Price', 'Yes', 'Lower bound of the channel price range (>= 0).'],
    ['To Price', 'Yes', 'Upper bound of the channel price range (>= From Price). Ranges for the same Seller + Stage must not overlap.'],
    ['Metric', 'Yes', 'Either RUPEE or PERCENT (one metric per row — never both).'],
    ['Value', 'Yes', 'Numeric margin value (>= 0) corresponding to Metric (e.g. 50 for ₹50, or 12 for 12%).'],
    ['', '', ''],
    ['Note', '', 'Delete or replace the sample rows in the Margins sheet before uploading.'],
  ];
  const infoSheet = XLSX.utils.aoa_to_sheet(instructions);
  infoSheet['!cols'] = [{ wch: 18 }, { wch: 10 }, { wch: 78 }];
  XLSX.utils.book_append_sheet(wb, infoSheet, 'Instructions');

  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

async function generateMarginTemplate(pool) {
  let sampleName = 'Example Seller';
  try {
    const res = await pool.request().query('SELECT TOP 1 Name FROM dbo.Sellers WHERE IsActive = 1 ORDER BY Name');
    if (res.recordset[0]?.Name) sampleName = res.recordset[0].Name;
  } catch {
    // Fall back to placeholder name
  }
  return buildMarginTemplateBuffer(sampleName);
}

const normHeader = key => String(key ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

function getRowField(row, aliases, { excludePercentSymbol = false } = {}) {
  const keys = Object.keys(row);
  const found = keys.find(k => {
    if (excludePercentSymbol && String(k ?? '').includes('%')) return false;
    return aliases.includes(normHeader(k));
  });
  return found !== undefined ? row[found] : undefined;
}

function getPercentField(row) {
  const keys = Object.keys(row);
  const found = keys.find(k => {
    const raw = String(k ?? '').trim().toLowerCase();
    const norm = normHeader(k);
    return (
      ['marginpct', 'marginpercent', 'percentvalue', 'percent'].includes(norm) ||
      /margin\s*%/.test(raw) ||
      raw === '%'
    );
  });
  return found !== undefined ? row[found] : undefined;
}

/**
 * Parse a bulk margin Excel/CSV sheet into validated seller groups.
 * Supports either (Metric, Value) columns or separate (Margin Rs, Margin %) columns,
 * rejecting any row where both rupee and % values are provided.
 */
function parseMarginBulkRows(rows, sellersByKey) {
  const errors = [];
  let skipped = 0;
  const groups = new Map(); // sellerId -> { seller, stages: { PURCHASE?: [], SALE?: [] } }

  for (let i = 0; i < rows.length; i++) {
    const rowNumber = i + 2;
    const row = rows[i] || {};

    const sellerRaw = getRowField(row, ['sellername', 'seller', 'brand', 'brandname']);
    const stageRaw = getRowField(row, ['marginstage', 'stage', 'margintype', 'type']);
    const fromRaw = getRowField(row, ['fromprice', 'from', 'rangefrom', 'minprice']);
    const toRaw = getRowField(row, ['toprice', 'to', 'rangeto', 'maxprice']);
    const metricRaw = getRowField(row, ['metric', 'metrictype', 'marginmetric', 'unit']);
    const valueRaw = getRowField(row, ['value', 'marginvalue', 'margin'], { excludePercentSymbol: true });
    const rupeeCol = getRowField(row, ['marginrs', 'marginrupee', 'rupeevalue', 'rupee', 'margininr']);
    const percentCol = getPercentField(row);

    if ([sellerRaw, stageRaw, fromRaw, toRaw, metricRaw, valueRaw, rupeeCol, percentCol].every(isBlank)) {
      skipped += 1;
      continue;
    }

    const sellerKey = String(sellerRaw ?? '').trim().toLowerCase();
    const seller = sellersByKey.get(sellerKey);
    if (!seller) {
      errors.push({ row: rowNumber, message: sellerKey ? `Seller "${String(sellerRaw).trim()}" not found` : 'Seller Name is required' });
      continue;
    }

    const stage = normalizeStage(stageRaw);
    if (!STAGES.includes(stage)) {
      errors.push({ row: rowNumber, message: `Invalid Margin Stage "${String(stageRaw ?? '').trim()}". Use PURCHASE or SALE.` });
      continue;
    }

    const fromPrice = parseNumber(fromRaw);
    const toPrice = parseNumber(toRaw);
    if (fromPrice === null || Number.isNaN(fromPrice) || fromPrice < 0) {
      errors.push({ row: rowNumber, message: 'From Price must be a number >= 0.' });
      continue;
    }
    if (toPrice === null || Number.isNaN(toPrice) || toPrice < fromPrice) {
      errors.push({ row: rowNumber, message: 'To Price must be >= From Price.' });
      continue;
    }

    let metricType;
    let marginValue;
    if (!isBlank(rupeeCol) || !isBlank(percentCol)) {
      if (!isBlank(rupeeCol) && !isBlank(percentCol)) {
        errors.push({ row: rowNumber, message: 'Provide either rupee or %, not both.' });
        continue;
      }
      if (!isBlank(rupeeCol)) {
        metricType = 'RUPEE';
        marginValue = parseNumber(rupeeCol);
      } else {
        metricType = 'PERCENT';
        marginValue = parseNumber(percentCol);
      }
    } else {
      metricType = normalizeMetric(metricRaw);
      marginValue = parseNumber(valueRaw);
    }

    if (!METRICS.includes(metricType)) {
      errors.push({ row: rowNumber, message: `Invalid Metric "${String(metricRaw ?? '').trim()}". Use RUPEE or PERCENT.` });
      continue;
    }
    if (marginValue === null || Number.isNaN(marginValue) || marginValue < 0) {
      errors.push({ row: rowNumber, message: 'Margin Value must be a number >= 0.' });
      continue;
    }

    if (!groups.has(seller.id)) {
      groups.set(seller.id, { seller, stages: {} });
    }
    const group = groups.get(seller.id);
    if (!group.stages[stage]) group.stages[stage] = [];
    group.stages[stage].push({
      rowNumber,
      fromPrice: roundTo(fromPrice, 2),
      toPrice: roundTo(toPrice, 2),
      metricType,
      marginValue: roundTo(marginValue, 4),
    });
  }

  return { groups, errors, skipped };
}

async function bulkImportMarginRules(filePath, userId, pool) {
  let rows;
  try {
    const workbook = XLSX.readFile(filePath);
    const sheetName = workbook.SheetNames.includes('Margins') ? 'Margins' : workbook.SheetNames[0];
    rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' });
  } catch {
    throw badRequest('The file could not be read as an Excel or CSV sheet.', 'invalid_sheet');
  }
  if (rows.length === 0) {
    throw badRequest('The sheet has no data rows. Download the template and fill in at least one row.', 'invalid_sheet');
  }
  if (rows.length > MAX_BULK_ROWS) {
    throw badRequest(`The sheet has more than ${MAX_BULK_ROWS} rows. Split the file and upload in parts.`, 'invalid_sheet');
  }

  const sellerRes = await pool.request().query('SELECT Id AS id, Name AS name, SellerId AS sellerCode FROM dbo.Sellers WHERE IsActive = 1');
  const sellersByKey = new Map();
  for (const s of sellerRes.recordset) {
    if (s.name) sellersByKey.set(String(s.name).trim().toLowerCase(), s);
    if (s.sellerCode) sellersByKey.set(String(s.sellerCode).trim().toLowerCase(), s);
    sellersByKey.set(String(s.id).trim().toLowerCase(), s);
  }

  const { groups, errors, skipped } = parseMarginBulkRows(rows, sellersByKey);
  let created = 0;
  let updated = 0;
  let slabsSaved = 0;

  for (const { seller, stages } of groups.values()) {
    const validatedStages = {};
    let groupFailed = false;
    for (const [stage, rawSlabs] of Object.entries(stages)) {
      try {
        validatedStages[stage] = validateSlabs(rawSlabs, `${seller.name} (${stage})`);
      } catch (err) {
        groupFailed = true;
        errors.push({ row: rawSlabs[0]?.rowNumber || 0, message: err.message });
      }
    }
    if (groupFailed) continue;

    const existingRes = await pool.request()
      .input('sellerId', sql.VarChar(100), seller.id)
      .query('SELECT TOP 1 Id, PurchaseSavedAt, SaleSavedAt, Status FROM dbo.SaleCostMarginRules WHERE SellerId = @sellerId ORDER BY UpdatedAt DESC, Id DESC');
    const existing = existingRes.recordset[0] || null;
    const ruleId = existing ? existing.Id : generateId();

    const hasPurchase = Boolean(validatedStages.PURCHASE) || Boolean(existing?.PurchaseSavedAt);
    const hasSale = Boolean(validatedStages.SALE) || Boolean(existing?.SaleSavedAt);
    const nextStatus = hasPurchase && hasSale ? 'SUBMITTED' : 'DRAFT';

    await runInTransaction(pool, async tx => {
      if (!existing) {
        await tx.request()
          .input('id', sql.VarChar(50), ruleId)
          .input('sellerId', sql.VarChar(100), seller.id)
          .input('sellerName', sql.NVarChar(255), seller.name)
          .input('status', sql.NVarChar(20), nextStatus)
          .input('userId', sql.VarChar(100), userId || null)
          .input('purchaseSet', sql.Bit, validatedStages.PURCHASE ? 1 : 0)
          .input('saleSet', sql.Bit, validatedStages.SALE ? 1 : 0)
          .input('submittedSet', sql.Bit, nextStatus === 'SUBMITTED' ? 1 : 0)
          .query(`
            INSERT INTO dbo.SaleCostMarginRules
              (Id, SellerId, SellerName, Status, PurchaseSavedAt, SaleSavedAt, SubmittedAt, CreatedBy, UpdatedBy)
            VALUES (
              @id, @sellerId, @sellerName, @status,
              CASE WHEN @purchaseSet = 1 THEN dbo.GetEnvDate() ELSE NULL END,
              CASE WHEN @saleSet = 1 THEN dbo.GetEnvDate() ELSE NULL END,
              CASE WHEN @submittedSet = 1 THEN dbo.GetEnvDate() ELSE NULL END,
              @userId, @userId
            )
          `);
      } else {
        const sets = [
          'SellerName = @sellerName',
          'Status = @status',
          'UpdatedBy = @userId',
          'UpdatedAt = dbo.GetEnvDate()',
        ];
        if (validatedStages.PURCHASE) sets.push('PurchaseSavedAt = dbo.GetEnvDate()');
        if (validatedStages.SALE) sets.push('SaleSavedAt = dbo.GetEnvDate()');
        if (nextStatus === 'SUBMITTED' && existing.Status !== 'SUBMITTED') {
          sets.push('SubmittedAt = dbo.GetEnvDate()');
        }
        await tx.request()
          .input('id', sql.VarChar(50), ruleId)
          .input('sellerName', sql.NVarChar(255), seller.name)
          .input('status', sql.NVarChar(20), nextStatus)
          .input('userId', sql.VarChar(100), userId || null)
          .query(`UPDATE dbo.SaleCostMarginRules SET ${sets.join(', ')} WHERE Id = @id`);
      }

      for (const [stage, slabs] of Object.entries(validatedStages)) {
        await replaceStageSlabs(tx, ruleId, stage, slabs);
        slabsSaved += slabs.length;
      }
    });

    if (existing) updated += 1;
    else created += 1;
  }

  await SystemLogService.log({
    type: 'IMPORT',
    entityType: 'SALE_COST_MARGIN_RULES',
    user: userId,
    description: `Bulk imported margin rules: ${created} created, ${updated} updated, ${slabsSaved} slabs`,
    metadata: { totalRows: rows.length, created, updated, skipped, slabsSaved, errors: errors.length },
  });

  return {
    totalRows: rows.length,
    created,
    updated,
    skipped,
    slabsSaved,
    errors,
  };
}

async function getLatestSubmittedRulesBySellerIds(sellerIds, pool) {
  const uniqueIds = [...new Set((sellerIds || []).filter(Boolean))];
  if (uniqueIds.length === 0) return new Map();

  const res = await pool.request()
    .input('json', sql.NVarChar(sql.MAX), JSON.stringify(uniqueIds))
    .query(`
      WITH ranked AS (
        SELECT
          r.Id AS id, r.SellerId AS sellerId, r.SellerName AS sellerName, r.RuleType AS ruleType, r.Status AS status,
          r.PurchaseSavedAt AS purchaseSavedAt, r.SaleSavedAt AS saleSavedAt, r.SubmittedAt AS submittedAt,
          r.CreatedAt AS createdAt, r.UpdatedAt AS updatedAt,
          ROW_NUMBER() OVER (
            PARTITION BY r.SellerId ORDER BY r.SubmittedAt DESC, r.UpdatedAt DESC, r.Id DESC
          ) AS rn
        FROM dbo.SaleCostMarginRules r
        JOIN OPENJSON(@json) j ON r.SellerId = CAST(j.[value] AS VARCHAR(100)) COLLATE DATABASE_DEFAULT
        WHERE r.Status = 'SUBMITTED'
      )
      SELECT id, sellerId, sellerName, ruleType, status, purchaseSavedAt, saleSavedAt, submittedAt, createdAt, updatedAt
      FROM ranked
      WHERE rn = 1
    `);

  const rules = res.recordset;
  if (rules.length === 0) return new Map();
  const slabsByRule = await fetchSlabsForRules(rules.map(r => r.id), pool);
  const bySeller = new Map();
  for (const r of rules) {
    bySeller.set(r.sellerId, shapeRule(r, slabsByRule.get(r.id) || []));
  }
  return bySeller;
}

module.exports = {
  STAGES,
  METRICS,
  STATUSES,
  RULE_TYPES,
  TEMPLATE_HEADERS,
  listMarginRules,
  getMarginRuleById,
  getLatestSubmittedRulesBySellerIds,
  saveMarginStage,
  saveTpRule,
  submitMarginRule,
  deleteMarginRule,
  generateMarginTemplate,
  bulkImportMarginRules,
  // exported for tests
  _internal: { validateSlabs, normalizeStage, normalizeMetric, parseMarginBulkRows, buildMarginTemplateBuffer },
};
