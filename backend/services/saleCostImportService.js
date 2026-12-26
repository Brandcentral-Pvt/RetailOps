'use strict';

const { sql, generateId } = require('../database/db');
const { parseSheet } = require('./saleCostSheetParser');
const { badRequest, forbidden, notFound, conflict, paging, pageInfo } = require('./saleCostErrors');
const logger = require('../utils/logger');
const SystemLogService = require('./SystemLogService');

/**
 * Sale Cost Margin import pipeline (two steps: preview -> confirm).
 *
 * Preview parses and validates the sheet and stores the rows that passed in
 * SaleCostUploadBatches.PreviewData. Confirm writes exactly those rows, so the
 * file is never read twice and the confirm step works from any API worker.
 *
 * Every confirmed upload inserts its own rows (UploadBatchId), so earlier
 * uploads stay as history. The current value for a product is the most recent
 * row per natural key:
 *   Sale Cost  -> Master SKU + ASIN
 *   PO/DF Cost -> Vendor code (which carries PO/DF) + ASIN
 */

const BATCH_TYPES = { SALE_COST: 'SALE_COST', PO_DF_COST: 'PO_DF_COST' };
const CODE_TYPES = ['PO', 'DF'];
const PREVIEW_TTL_HOURS = 24;
const INSERT_CHUNK = 1000;
const LOOKUP_CHUNK = 5000;
const MAX_STORED_ISSUES = 500;
const SAMPLE_ROWS = 20;

const chunk = (items, size) => {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

const flattenIssues = (rows, kind) => rows.flatMap(row => row[kind].map(issue => ({ row: row.rowNumber, ...issue })));

/* ------------------------------------------------------------------ lookups */

/** ASIN codes (upper-cased) from `codes` that exist in the catalog for any seller. */
async function findCatalogAsins(pool, codes) {
  const known = new Set();
  for (const part of chunk([...new Set(codes)], LOOKUP_CHUNK)) {
    const result = await pool.request()
      .input('json', sql.NVarChar(sql.MAX), JSON.stringify(part))
      .query(`
        SELECT DISTINCT a.AsinCode
        FROM OPENJSON(@json) j
        JOIN dbo.Asins a ON a.AsinCode = CAST(j.[value] AS VARCHAR(50)) COLLATE DATABASE_DEFAULT
      `);
    for (const row of result.recordset) known.add(String(row.AsinCode).toUpperCase());
  }
  return known;
}

async function findExistingMasterSkus(pool, codes) {
  const known = new Set();
  for (const part of chunk([...new Set(codes)], LOOKUP_CHUNK)) {
    const result = await pool.request()
      .input('json', sql.NVarChar(sql.MAX), JSON.stringify(part))
      .query(`
        SELECT DISTINCT m.MasterSku
        FROM OPENJSON(@json) j
        JOIN dbo.MasterSkus m ON m.MasterSku = CAST(j.[value] AS NVARCHAR(255)) COLLATE DATABASE_DEFAULT
      `);
    for (const row of result.recordset) known.add(String(row.MasterSku).toLowerCase());
  }
  return known;
}

/** Vendor registry as Map<VENDORCODE, { PO?: row, DF?: row }>. */
async function loadVendorRegistry(pool) {
  const result = await pool.request().query('SELECT Id, VendorCode, VendorName, CodeType, IsActive FROM dbo.VendorCodes');
  const registry = new Map();
  for (const row of result.recordset) {
    const code = String(row.VendorCode).trim().toUpperCase();
    if (!registry.has(code)) registry.set(code, {});
    registry.get(code)[row.CodeType] = row;
  }
  // Also accept PO/DF codes configured on Sellers (seller master is the source of truth).
  try {
    const sellers = await pool.request().query(`
      SELECT Name, PoCode, DfCode FROM dbo.Sellers
      WHERE IsActive = 1 AND (NULLIF(LTRIM(RTRIM(PoCode)), '') IS NOT NULL OR NULLIF(LTRIM(RTRIM(DfCode)), '') IS NOT NULL)
    `);
    for (const seller of sellers.recordset) {
      for (const [field, type] of [['PoCode', 'PO'], ['DfCode', 'DF']]) {
        const raw = seller[field];
        if (!raw) continue;
        // allow comma/space separated codes
        for (const part of String(raw).split(/[\s,]+/)) {
          const code = part.trim().toUpperCase();
          if (!code) continue;
          if (!registry.has(code)) registry.set(code, {});
          if (!registry.get(code)[type]) {
            // synthetic entry; resolved during confirm by ensuring VendorCode row exists
            registry.get(code)[type] = { Id: null, VendorCode: code, VendorName: seller.Name || null, CodeType: type, IsActive: true, _fromSeller: true };
          }
        }
      }
    }
  } catch (e) {
    // Sellers PO/DF columns may not exist before migration 167 (SQL error 207).
    if (e.number !== 207) {
      logger.warn('[SaleCostImport] Failed reading seller PO/DF codes', { error: e.message });
    }
  }
  return registry;
}

/** Resolve the VendorCodes row for a sheet row, or the reason it cannot be used. */
function resolveVendor(registry, vendorCode, codeType) {
  const entry = registry.get(vendorCode) || {};
  if (codeType !== 'AUTO') {
    const vendor = entry[codeType];
    if (!vendor) return { error: `Vendor code ${vendorCode} not registered for ${codeType} type` };
    if (!vendor.IsActive) return { error: `Vendor code ${vendorCode} (${codeType}) is inactive` };
    return { vendor };
  }
  const active = CODE_TYPES.map(type => entry[type]).filter(vendor => vendor && vendor.IsActive);
  if (active.length === 1) return { vendor: active[0] };
  if (active.length === 2) {
    return { error: `Vendor code ${vendorCode} is registered for both PO and DF; choose PO or DF for this upload` };
  }
  if (entry.PO || entry.DF) return { error: `Vendor code ${vendorCode} is inactive` };
  return { error: `Vendor code ${vendorCode} is not registered for PO or DF` };
}

async function ensureVendorCode(pool, codeValue, codeType, vendorName) {
  const code = String(codeValue || '').trim().toUpperCase();
  const type = String(codeType || '').toUpperCase();
  const existing = await pool.request()
    .input('code', sql.NVarChar(50), code)
    .input('type', sql.NVarChar(10), type)
    .query('SELECT Id FROM dbo.VendorCodes WHERE VendorCode = @code AND CodeType = @type');
  if (existing.recordset[0]) return { id: existing.recordset[0].Id };
  const id = generateId();
  await pool.request()
    .input('id', sql.VarChar(50), id)
    .input('code', sql.NVarChar(50), code)
    .input('name', sql.NVarChar(255), String(vendorName || '').trim() || null)
    .input('type', sql.NVarChar(10), type)
    .query('INSERT dbo.VendorCodes (Id, VendorCode, VendorName, CodeType) VALUES (@id, @code, @name, @type)');
  return { id };
}

/* ------------------------------------------------------------------ batches */

const BATCH_COLUMNS = `
  b.Id AS id, b.BatchType AS batchType, b.FileName AS fileName, b.UploadedBy AS uploadedBy,
  b.Status AS status, b.TotalRows AS totalRows, b.ProcessedRows AS processedRows,
  b.SkippedRows AS skippedRows, b.ErrorRows AS errorRows, b.StartedAt AS startedAt, b.CompletedAt AS completedAt`;

const parseJson = (value, fallback) => {
  if (!value) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
};

/** Previews nobody confirmed keep the whole sheet in PreviewData; release them. */
async function expireStalePreviews(pool) {
  await pool.request()
    .input('hours', sql.Int, PREVIEW_TTL_HOURS)
    .input('details', sql.NVarChar(sql.MAX), JSON.stringify({ message: 'Preview expired before it was confirmed.' }))
    .query(`
      UPDATE dbo.SaleCostUploadBatches
      SET Status = 'FAILED', PreviewData = NULL, ErrorDetails = @details, CompletedAt = dbo.GetEnvDate()
      WHERE Status = 'PREVIEW' AND StartedAt < DATEADD(HOUR, -@hours, dbo.GetEnvDate())
    `);
}

async function createPreviewBatch(pool, { batchType, fileName, userId, summary, stagedRows, issues }) {
  const id = generateId();
  await pool.request()
    .input('id', sql.VarChar(50), id)
    .input('batchType', sql.NVarChar(20), batchType)
    .input('fileName', sql.NVarChar(255), String(fileName || '').slice(0, 255) || null)
    .input('uploadedBy', sql.VarChar(100), userId || null)
    .input('totalRows', sql.Int, summary.totalRows)
    .input('processedRows', sql.Int, 0)
    .input('skippedRows', sql.Int, summary.invalidRows + summary.duplicateRows)
    .input('errorRows', sql.Int, summary.invalidRows)
    .input('errorDetails', sql.NVarChar(sql.MAX), JSON.stringify(issues))
    .input('previewData', sql.NVarChar(sql.MAX), JSON.stringify({ summary, rows: stagedRows }))
    .query(`
      INSERT dbo.SaleCostUploadBatches
        (Id, BatchType, FileName, UploadedBy, Status, TotalRows, ProcessedRows, SkippedRows, ErrorRows, ErrorDetails, PreviewData)
      VALUES
        (@id, @batchType, @fileName, @uploadedBy, 'PREVIEW', @totalRows, @processedRows, @skippedRows, @errorRows, @errorDetails, @previewData)
    `);
  return id;
}

async function listUploadBatches({ page, limit, batchType, status } = {}, pool, scope = null) {
  const pg = paging({ page, limit });
  const where = ['1 = 1'];
  const bind = request => {
    if (batchType) request.input('batchType', sql.NVarChar(20), batchType);
    if (status) request.input('status', sql.NVarChar(20), status);
    if (scope && !scope.isGlobal) request.input('scopeUserId', sql.VarChar(100), scope.userId || '__none__');
    return request;
  };
  if (batchType) where.push('b.BatchType = @batchType');
  if (status) where.push('b.Status = @status');
  if (scope && !scope.isGlobal) where.push('b.UploadedBy = @scopeUserId');

  const count = await bind(pool.request()).query(`SELECT COUNT(*) AS total FROM dbo.SaleCostUploadBatches b WHERE ${where.join(' AND ')}`);
  const data = await bind(pool.request())
    .input('offset', sql.Int, pg.offset)
    .input('limit', sql.Int, pg.limit)
    .query(`
      SELECT ${BATCH_COLUMNS}, u.Email AS uploadedByEmail
      FROM dbo.SaleCostUploadBatches b
      LEFT JOIN dbo.Users u ON u.Id = b.UploadedBy
      WHERE ${where.join(' AND ')}
      ORDER BY b.StartedAt DESC, b.Id DESC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);
  return { data: data.recordset, pagination: pageInfo(pg, count.recordset[0].total) };
}

async function getUploadBatch(batchId, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar(50), batchId)
    .query(`
      SELECT ${BATCH_COLUMNS}, u.Email AS uploadedByEmail, b.ErrorDetails AS errorDetails,
             JSON_QUERY(b.PreviewData, '$.summary') AS summary
      FROM dbo.SaleCostUploadBatches b
      LEFT JOIN dbo.Users u ON u.Id = b.UploadedBy
      WHERE b.Id = @id
    `);
  const row = result.recordset[0];
  if (!row) return null;
  const details = parseJson(row.errorDetails, {});
  return {
    ...row,
    errorDetails: undefined,
    summary: parseJson(row.summary, null),
    message: details.message || null,
    errors: details.errors || [],
    warnings: details.warnings || [],
  };
}

/** Discard an unconfirmed preview. Confirmed batches are the audit trail and stay. */
async function cancelPreview(batchId, userId, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar(50), batchId)
    .input('userId', sql.VarChar(100), userId)
    .query(`
      DELETE FROM dbo.SaleCostUploadBatches
      OUTPUT deleted.Id
      WHERE Id = @id AND Status = 'PREVIEW' AND UploadedBy = @userId
    `);
  if (result.recordset.length > 0) return { cancelled: true };
  const batch = await getUploadBatch(batchId, pool);
  if (!batch) throw notFound('Upload batch not found');
  if (batch.status !== 'PREVIEW') throw conflict('Only an unconfirmed preview can be cancelled');
  throw forbidden('Only the user who uploaded this file can cancel it');
}

/* ------------------------------------------------------------------ preview */

function issueReport(rows) {
  const errors = flattenIssues(rows, 'errors');
  const warnings = flattenIssues(rows, 'warnings');
  return {
    errors, warnings,
    stored: { errors: errors.slice(0, MAX_STORED_ISSUES), warnings: warnings.slice(0, MAX_STORED_ISSUES) },
  };
}

/** Keep the last row per key; earlier rows with the same key are reported as superseded. */
function dedupeLastWins(rows, keyOf, describe) {
  const lastByKey = new Map();
  for (const row of rows) lastByKey.set(keyOf(row), row);
  const kept = [];
  let duplicates = 0;
  for (const row of rows) {
    const winner = lastByKey.get(keyOf(row));
    if (winner === row) { kept.push(row); continue; }
    duplicates += 1;
    row.warnings.push({ field: 'duplicate', message: `Skipped: row ${winner.rowNumber} has the same ${describe} and is used instead` });
  }
  return { kept, duplicates };
}

function previewResponse(batchId, fileName, parsed, summary, report, sampleRows) {
  return {
    batchId,
    fileName,
    sheetName: parsed.sheetName,
    headerRowNumber: parsed.headerRowNumber,
    mappedColumns: parsed.mappedColumns,
    unmappedHeaders: parsed.unmappedHeaders,
    preview: {
      ...summary,
      errors: report.stored.errors,
      warnings: report.stored.warnings,
      sampleValidRows: sampleRows,
    },
  };
}

async function previewSaleCostSheet({ filePath, fileName, userId }, pool) {
  const parsed = parseSheet(filePath, 'SALE_COST', { fileName });
  await expireStalePreviews(pool);

  const catalog = await findCatalogAsins(pool, parsed.rows.map(row => row.data.asinCode).filter(Boolean));
  for (const row of parsed.rows) {
    const { asinCode } = row.data;
    if (asinCode && !catalog.has(asinCode)) {
      row.errors.push({ field: 'asinCode', message: `ASIN ${asinCode} not found in catalog` });
    }
  }

  const valid = parsed.rows.filter(row => row.errors.length === 0);
  const { kept, duplicates } = dedupeLastWins(
    valid,
    row => `${row.data.masterSku.toLowerCase()}|${row.data.asinCode || ''}`,
    'Master SKU and ASIN'
  );

  const sheetSkus = [...new Set(kept.map(row => row.data.masterSku))];
  const existingSkus = await findExistingMasterSkus(pool, sheetSkus);
  const newSkus = new Set(sheetSkus.map(sku => sku.toLowerCase()).filter(sku => !existingSkus.has(sku)));

  const report = issueReport(parsed.rows);
  const summary = {
    totalRows: parsed.totalRows,
    validRows: kept.length,
    invalidRows: parsed.rows.length - valid.length,
    duplicateRows: duplicates,
    errorCount: report.errors.length,
    warningCount: report.warnings.length,
    newMasterSkus: newSkus.size,
    existingMasterSkus: sheetSkus.length - newSkus.size,
  };

  const stagedRows = kept.map(row => ({ rowNumber: row.rowNumber, ...row.data, raw: row.raw }));
  const batchId = await createPreviewBatch(pool, {
    batchType: BATCH_TYPES.SALE_COST, fileName, userId, summary, stagedRows, issues: report.stored,
  });
  const sample = kept.slice(0, SAMPLE_ROWS).map(row => ({ rowNumber: row.rowNumber, ...row.data }));
  return previewResponse(batchId, fileName, parsed, summary, report, sample);
}

async function previewPoDfCostSheet({ filePath, fileName, userId, codeType = 'AUTO' }, pool) {
  const type = String(codeType || 'AUTO').toUpperCase();
  if (type !== 'AUTO' && !CODE_TYPES.includes(type)) throw badRequest('codeType must be PO, DF or AUTO');

  const parsed = parseSheet(filePath, 'PO_DF_COST', { fileName });
  await expireStalePreviews(pool);

  const [catalog, registry] = await Promise.all([
    findCatalogAsins(pool, parsed.rows.map(row => row.data.asinCode).filter(Boolean)),
    loadVendorRegistry(pool),
  ]);

  for (const row of parsed.rows) {
    const { vendorCode, asinCode } = row.data;
    if (vendorCode) {
      const resolved = resolveVendor(registry, vendorCode, type);
      if (resolved.error) row.errors.push({ field: 'vendorCode', message: resolved.error });
      else {
        row.data.vendorCodeId = resolved.vendor.Id; // may be null for seller-derived codes; ensured at confirm
        row.data.codeType = resolved.vendor.CodeType;
        row.data.vendorName = resolved.vendor.VendorName || null;
        row.data.vendorCodeValue = vendorCode;
      }
    }
    if (asinCode && !catalog.has(asinCode)) {
      row.errors.push({ field: 'asinCode', message: `ASIN ${asinCode} not found in catalog` });
    }
  }

  const valid = parsed.rows.filter(row => row.errors.length === 0);
  const { kept, duplicates } = dedupeLastWins(
    valid,
    row => `${row.data.vendorCodeId || `seller:${row.data.codeType}:${row.data.vendorCodeValue}`}|${row.data.asinCode}`,
    'vendor code, PO/DF type and ASIN'
  );

  const report = issueReport(parsed.rows);
  const asinTypes = new Map();
  for (const row of kept) {
    if (!asinTypes.has(row.data.asinCode)) asinTypes.set(row.data.asinCode, new Set());
    asinTypes.get(row.data.asinCode).add(row.data.codeType);
  }
  const summary = {
    codeType: type,
    totalRows: parsed.totalRows,
    validRows: kept.length,
    invalidRows: parsed.rows.length - valid.length,
    duplicateRows: duplicates,
    errorCount: report.errors.length,
    warningCount: report.warnings.length,
    poCount: kept.filter(row => row.data.codeType === 'PO').length,
    dfCount: kept.filter(row => row.data.codeType === 'DF').length,
    asinsWithBoth: [...asinTypes.values()].filter(types => types.size === 2).length,
  };

  const stagedRows = kept.map(row => ({ rowNumber: row.rowNumber, ...row.data, raw: row.raw }));
  const batchId = await createPreviewBatch(pool, {
    batchType: BATCH_TYPES.PO_DF_COST, fileName, userId, summary, stagedRows, issues: report.stored,
  });
  const sample = kept.slice(0, SAMPLE_ROWS).map(row => ({ rowNumber: row.rowNumber, ...row.data }));
  return previewResponse(batchId, fileName, parsed, summary, report, sample);
}

/* ------------------------------------------------------------------ confirm */

/** Atomically move a preview to PROCESSING and return its staged rows. */
async function claimPreview(pool, { batchId, batchType, userId }) {
  const claimed = await pool.request()
    .input('id', sql.VarChar(50), batchId)
    .input('batchType', sql.NVarChar(20), batchType)
    .input('userId', sql.VarChar(100), userId)
    .input('hours', sql.Int, PREVIEW_TTL_HOURS)
    .query(`
      UPDATE dbo.SaleCostUploadBatches
      SET Status = 'PROCESSING'
      OUTPUT inserted.Id AS id, inserted.FileName AS fileName, inserted.PreviewData AS previewData,
             inserted.SkippedRows AS skippedRows
      WHERE Id = @id AND BatchType = @batchType AND Status = 'PREVIEW' AND UploadedBy = @userId
        AND StartedAt >= DATEADD(HOUR, -@hours, dbo.GetEnvDate())
    `);
  if (claimed.recordset.length > 0) {
    const row = claimed.recordset[0];
    const staged = parseJson(row.previewData, null);
    if (!staged || !Array.isArray(staged.rows)) {
      await failBatch(pool, batchId, 'The stored preview could not be read. Upload the file again.');
      throw conflict('The stored preview could not be read. Upload the file again.', 'preview_unreadable');
    }
    return { fileName: row.fileName, skippedRows: row.skippedRows, summary: staged.summary || {}, rows: staged.rows };
  }

  const batch = await getUploadBatch(batchId, pool);
  if (!batch || batch.batchType !== batchType) throw notFound('Upload batch not found');
  if (batch.status !== 'PREVIEW') throw conflict(`This upload is already ${batch.status.toLowerCase()}`, 'batch_not_in_preview');
  if (batch.uploadedBy !== userId) throw forbidden('Only the user who uploaded this file can confirm it');
  throw conflict('This preview has expired. Upload the file again.', 'preview_expired');
}

async function failBatch(pool, batchId, message) {
  await pool.request()
    .input('id', sql.VarChar(50), batchId)
    .input('details', sql.NVarChar(sql.MAX), JSON.stringify({ message }))
    .query(`
      UPDATE dbo.SaleCostUploadBatches
      SET Status = 'FAILED', PreviewData = NULL, ErrorDetails = @details, CompletedAt = dbo.GetEnvDate()
      WHERE Id = @id
    `)
    .catch(() => {});
}

async function completeBatch(transaction, batchId, processedRows, summary) {
  await transaction.request()
    .input('id', sql.VarChar(50), batchId)
    .input('processedRows', sql.Int, processedRows)
    .input('previewData', sql.NVarChar(sql.MAX), JSON.stringify({ summary }))
    .query(`
      UPDATE dbo.SaleCostUploadBatches
      SET Status = 'COMPLETED', ProcessedRows = @processedRows, PreviewData = @previewData, CompletedAt = dbo.GetEnvDate()
      WHERE Id = @id
    `);
}

/** Run `work(transaction)`; any failure rolls every row back and marks the batch FAILED. */
async function runImport(pool, batchId, work) {
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const result = await work(transaction);
    await transaction.commit();
    return result;
  } catch (error) {
    await transaction.rollback().catch(() => {});
    await failBatch(pool, batchId, 'The import failed and no rows were saved. Upload the file again.');
    throw error;
  }
}

/** One Master SKU record per code in the sheet; the last non-empty value of each attribute wins. */
function collectMasterSkus(rows) {
  const masters = new Map();
  for (const row of rows) {
    const key = row.masterSku.toLowerCase();
    if (!masters.has(key)) masters.set(key, { id: generateId(), masterSku: row.masterSku });
    const master = masters.get(key);
    for (const field of ['productName', 'brand', 'category', 'type', 'hsnCode', 'color', 'weight', 'weightUnit']) {
      if (row[field] !== null && row[field] !== undefined) master[field] = row[field];
    }
    if (row.length !== null || row.width !== null || row.height !== null) {
      master.dimensions = JSON.stringify({
        length: row.length, lengthUnit: row.lengthUnit,
        width: row.width, widthUnit: row.widthUnit,
        height: row.height, heightUnit: row.heightUnit,
      });
    }
  }
  return masters;
}

async function upsertMasterSkus(transaction, masters) {
  const idBySku = new Map();
  let created = 0;
  let updated = 0;
  for (const part of chunk([...masters.values()], INSERT_CHUNK)) {
    const result = await transaction.request()
      .input('json', sql.NVarChar(sql.MAX), JSON.stringify(part))
      .query(`
        DECLARE @src TABLE (
          Id VARCHAR(50) COLLATE DATABASE_DEFAULT NOT NULL,
          MasterSku NVARCHAR(255) COLLATE DATABASE_DEFAULT NOT NULL,
          ProductName NVARCHAR(MAX), Brand NVARCHAR(255), Category NVARCHAR(255), Type NVARCHAR(100),
          HsnCode NVARCHAR(50), Color NVARCHAR(100), Weight DECIMAL(10,2), WeightUnit NVARCHAR(20), Dimensions NVARCHAR(MAX)
        );
        INSERT @src
        SELECT id, masterSku, productName, brand, category, type, hsnCode, color, weight, weightUnit, dimensions
        FROM OPENJSON(@json) WITH (
          id VARCHAR(50), masterSku NVARCHAR(255), productName NVARCHAR(MAX), brand NVARCHAR(255),
          category NVARCHAR(255), type NVARCHAR(100), hsnCode NVARCHAR(50), color NVARCHAR(100),
          weight DECIMAL(10,2), weightUnit NVARCHAR(20), dimensions NVARCHAR(MAX)
        );

        UPDATE m SET
          ProductName = COALESCE(s.ProductName, m.ProductName),
          Brand = COALESCE(s.Brand, m.Brand),
          Category = COALESCE(s.Category, m.Category),
          Type = COALESCE(s.Type, m.Type),
          HsnCode = COALESCE(s.HsnCode, m.HsnCode),
          Color = COALESCE(s.Color, m.Color),
          Weight = COALESCE(s.Weight, m.Weight),
          WeightUnit = COALESCE(s.WeightUnit, m.WeightUnit),
          Dimensions = COALESCE(s.Dimensions, m.Dimensions),
          UpdatedAt = dbo.GetEnvDate()
        FROM dbo.MasterSkus m
        JOIN @src s ON s.MasterSku = m.MasterSku;
        DECLARE @updated INT = @@ROWCOUNT;

        INSERT dbo.MasterSkus (Id, MasterSku, ProductName, Brand, Category, Type, HsnCode, Color, Weight, WeightUnit, Dimensions)
        SELECT s.Id, s.MasterSku, s.ProductName, s.Brand, s.Category, s.Type, s.HsnCode, s.Color, s.Weight, s.WeightUnit, s.Dimensions
        FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY MasterSku ORDER BY Id) AS rn FROM @src) s
        WHERE s.rn = 1
          AND NOT EXISTS (SELECT 1 FROM dbo.MasterSkus m WITH (UPDLOCK, HOLDLOCK) WHERE m.MasterSku = s.MasterSku);
        DECLARE @created INT = @@ROWCOUNT;

        SELECT @created AS created, @updated AS updated;
        SELECT s.Id AS sheetId, m.Id AS id FROM @src s JOIN dbo.MasterSkus m ON m.MasterSku = s.MasterSku;
      `);
    created += result.recordsets[0][0].created;
    updated += result.recordsets[0][0].updated;
    const idBySheetId = new Map(result.recordsets[1].map(row => [row.sheetId, row.id]));
    for (const master of part) idBySku.set(master.masterSku.toLowerCase(), idBySheetId.get(master.id));
  }
  return { idBySku, created, updated };
}

async function confirmSaleCostImport({ batchId, userId }, pool) {
  const staged = await claimPreview(pool, { batchId, batchType: BATCH_TYPES.SALE_COST, userId });

  const result = await runImport(pool, batchId, async transaction => {
    const masters = await upsertMasterSkus(transaction, collectMasterSkus(staged.rows));
    let inserted = 0;
    let superseded = 0;

    for (const part of chunk(staged.rows, INSERT_CHUNK)) {
      const payload = part.map(row => {
        const masterSkuId = masters.idBySku.get(row.masterSku.toLowerCase());
        if (!masterSkuId) throw new Error(`Master SKU ${row.masterSku} could not be resolved`);
        return { ...row, id: generateId(), masterSkuId };
      });
      const written = await transaction.request()
        .input('json', sql.NVarChar(sql.MAX), JSON.stringify(payload))
        .input('batchId', sql.VarChar(50), batchId)
        .input('fileName', sql.NVarChar(255), staged.fileName)
        .query(`
          DECLARE @rows TABLE (
            id VARCHAR(50) COLLATE DATABASE_DEFAULT, masterSkuId VARCHAR(100) COLLATE DATABASE_DEFAULT,
            asinCode VARCHAR(50) COLLATE DATABASE_DEFAULT, sellerSku NVARCHAR(100), sellerName NVARCHAR(255),
            mrpPrice DECIMAL(18,2), channelPrice DECIMAL(18,2),
            purchaseMarginPct DECIMAL(8,4), purchaseCost DECIMAL(18,2), purchaseTaxPct DECIMAL(8,4),
            purchaseTaxAmt DECIMAL(18,2), finalPurchaseCost DECIMAL(18,2),
            saleMarginPct DECIMAL(8,4), saleCost DECIMAL(18,2), saleTaxPct DECIMAL(8,4),
            saleTaxAmt DECIMAL(18,2), finalSaleCost DECIMAL(18,2), rowNumber INT, raw NVARCHAR(MAX)
          );
          INSERT @rows
          SELECT * FROM OPENJSON(@json) WITH (
            id VARCHAR(50), masterSkuId VARCHAR(100), asinCode VARCHAR(50), sellerSku NVARCHAR(100), sellerName NVARCHAR(255),
            mrpPrice DECIMAL(18,2), channelPrice DECIMAL(18,2),
            purchaseMarginPct DECIMAL(8,4), purchaseCost DECIMAL(18,2), purchaseTaxPct DECIMAL(8,4),
            purchaseTaxAmt DECIMAL(18,2), finalPurchaseCost DECIMAL(18,2),
            saleMarginPct DECIMAL(8,4), saleCost DECIMAL(18,2), saleTaxPct DECIMAL(8,4),
            saleTaxAmt DECIMAL(18,2), finalSaleCost DECIMAL(18,2), rowNumber INT, raw NVARCHAR(MAX) AS JSON
          );

          SELECT COUNT(*) AS superseded
          FROM @rows r
          WHERE EXISTS (
            SELECT 1 FROM dbo.SaleCostData sc
            WHERE sc.MasterSkuId = r.masterSkuId
              AND ((sc.AsinCode IS NULL AND r.asinCode IS NULL) OR sc.AsinCode = r.asinCode)
          );

          INSERT dbo.SaleCostData (
            Id, MasterSkuId, AsinCode, SellerSku, SellerName, MrpPrice, ChannelPrice,
            PurchaseMarginPct, PurchaseCost, PurchaseTaxPct, PurchaseTaxAmt, FinalPurchaseCost,
            SaleMarginPct, SaleCost, SaleTaxPct, SaleTaxAmt, FinalSaleCost,
            UploadBatchId, SourceFileName, SourceRowNumber, RawRow
          )
          SELECT
            r.id, r.masterSkuId, r.asinCode, r.sellerSku, r.sellerName, r.mrpPrice, r.channelPrice,
            r.purchaseMarginPct, r.purchaseCost, r.purchaseTaxPct, r.purchaseTaxAmt, r.finalPurchaseCost,
            r.saleMarginPct, r.saleCost, r.saleTaxPct, r.saleTaxAmt, r.finalSaleCost,
            @batchId, @fileName, r.rowNumber, r.raw
          FROM @rows r;
        `);
      superseded += written.recordset[0].superseded;
      inserted += part.length;
    }

    const summary = {
      ...staged.summary,
      processed: inserted,
      skipped: staged.skippedRows,
      masterSkusCreated: masters.created,
      masterSkusUpdated: masters.updated,
      saleCostRecordsCreated: inserted - superseded,
      saleCostRecordsUpdated: superseded,
    };
    await completeBatch(transaction, batchId, inserted, summary);
    return summary;
  });

  await SystemLogService.log({
    type: 'IMPORT', entityType: 'SALE_COST_DATA', entityId: batchId, user: userId,
    description: `Imported sale cost data from ${staged.fileName}`,
    metadata: { batchId, processed: result.processed, skipped: result.skipped, masterSkusCreated: result.masterSkusCreated },
  });

  return {
    batchId,
    processed: result.processed,
    skipped: result.skipped,
    masterSkusCreated: result.masterSkusCreated,
    masterSkusUpdated: result.masterSkusUpdated,
    saleCostRecordsCreated: result.saleCostRecordsCreated,
    saleCostRecordsUpdated: result.saleCostRecordsUpdated,
  };
}

async function confirmPoDfCostImport({ batchId, userId }, pool) {
  const staged = await claimPreview(pool, { batchId, batchType: BATCH_TYPES.PO_DF_COST, userId });

  const result = await runImport(pool, batchId, async transaction => {
    let inserted = 0;
    let superseded = 0;

    for (const part of chunk(staged.rows, INSERT_CHUNK)) {
      // Seller-derived codes can be previewed before a VendorCodes row exists.
      // Insert any missing registry rows inside the confirm transaction.
      const sellerRows = part.filter(row => !row.vendorCodeId && row.vendorCodeValue && row.codeType);
      for (const row of sellerRows) {
        const saved = await ensureVendorCode(transaction, row.vendorCodeValue, row.codeType, row.vendorName);
        for (const stagedRow of part) {
          if (stagedRow.vendorCodeValue === row.vendorCodeValue && stagedRow.codeType === row.codeType) stagedRow.vendorCodeId = saved.id;
        }
      }
      const payload = part.map(row => ({ ...row, id: generateId() }));
      const written = await transaction.request()
        .input('json', sql.NVarChar(sql.MAX), JSON.stringify(payload))
        .input('batchId', sql.VarChar(50), batchId)
        .input('fileName', sql.NVarChar(255), staged.fileName)
        .query(`
          DECLARE @rows TABLE (
            id VARCHAR(50) COLLATE DATABASE_DEFAULT, vendorCodeId VARCHAR(100) COLLATE DATABASE_DEFAULT,
            asinCode VARCHAR(50) COLLATE DATABASE_DEFAULT, codeType NVARCHAR(10) COLLATE DATABASE_DEFAULT,
            externalId NVARCHAR(100), modelNumber NVARCHAR(100), productDescription NVARCHAR(MAX),
            replenishmentStatus NVARCHAR(100), proposedEffectiveDate DATE,
            currentCost DECIMAL(18,4), costPrice DECIMAL(18,4),
            currentCostCurrency CHAR(3), costCurrency CHAR(3), rowNumber INT, raw NVARCHAR(MAX)
          );
          INSERT @rows
          SELECT * FROM OPENJSON(@json) WITH (
            id VARCHAR(50), vendorCodeId VARCHAR(100), asinCode VARCHAR(50), codeType NVARCHAR(10),
            externalId NVARCHAR(100), modelNumber NVARCHAR(100), productDescription NVARCHAR(MAX),
            replenishmentStatus NVARCHAR(100), proposedEffectiveDate DATE,
            currentCost DECIMAL(18,4), costPrice DECIMAL(18,4),
            currentCostCurrency CHAR(3), costCurrency CHAR(3), rowNumber INT, raw NVARCHAR(MAX) AS JSON
          );

          SELECT COUNT(*) AS superseded
          FROM @rows r
          WHERE EXISTS (
            SELECT 1 FROM dbo.PoDfCostData p
            WHERE p.VendorCodeId = r.vendorCodeId AND p.AsinCode = r.asinCode AND p.CodeType = r.codeType
          );

          INSERT dbo.PoDfCostData (
            Id, VendorCodeId, AsinCode, ExternalId, ModelNumber, ProductDescription, ReplenishmentStatus,
            ProposedEffectiveDate, CurrentCost, CostPrice, CurrentCostCurrency, CostCurrency,
            CodeType, UploadBatchId, SourceFileName, SourceRowNumber, RawRow
          )
          SELECT
            r.id, r.vendorCodeId, r.asinCode, r.externalId, r.modelNumber, r.productDescription, r.replenishmentStatus,
            r.proposedEffectiveDate, r.currentCost, r.costPrice, r.currentCostCurrency, r.costCurrency,
            r.codeType, @batchId, @fileName, r.rowNumber, r.raw
          FROM @rows r;
        `);
      superseded += written.recordset[0].superseded;
      inserted += part.length;
    }

    const summary = {
      ...staged.summary,
      processed: inserted,
      skipped: staged.skippedRows,
      poDfRecordsCreated: inserted - superseded,
      poDfRecordsUpdated: superseded,
    };
    await completeBatch(transaction, batchId, inserted, summary);
    return summary;
  });

  await SystemLogService.log({
    type: 'IMPORT', entityType: 'PO_DF_COST_DATA', entityId: batchId, user: userId,
    description: `Imported PO/DF cost data from ${staged.fileName}`,
    metadata: { batchId, processed: result.processed, skipped: result.skipped, poCount: result.poCount, dfCount: result.dfCount },
  });

  return {
    batchId,
    processed: result.processed,
    skipped: result.skipped,
    poCount: result.poCount,
    dfCount: result.dfCount,
    poDfRecordsCreated: result.poDfRecordsCreated,
    poDfRecordsUpdated: result.poDfRecordsUpdated,
  };
}

module.exports = {
  BATCH_TYPES,
  PREVIEW_TTL_HOURS,
  previewSaleCostSheet,
  previewPoDfCostSheet,
  confirmSaleCostImport,
  confirmPoDfCostImport,
  listUploadBatches,
  getUploadBatch,
  cancelPreview,
  // exported for tests
  _internal: { resolveVendor, dedupeLastWins, collectMasterSkus },
};
