'use strict';

const path = require('path');
const { sql, generateId } = require('../database/db');
const XLSX = require('xlsx');
const masterSkuService = require('./masterSkuService');
const vendorCodeService = require('./vendorCodeService');
const SystemLogService = require('./SystemLogService');

/**
 * Sale Cost Import Service
 * Handles parsing, previewing, and importing both Sale Cost sheets (accounting panel)
 * and PO/DF Cost sheets (Amazon vendor cost sheets).
 */

function findValue(row, fields) {
  const keys = Object.keys(row);
  const lowerFields = fields.map(f => f.toLowerCase());
  const key = keys.find(k => lowerFields.includes(k.trim().toLowerCase()));
  if (!key) return null;
  const raw = row[key];
  if (raw === null || raw === undefined) return null;
  const str = raw.toString().trim();
  return str === '' ? null : str;
}

function parseNumber(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  const cleaned = val.toString().replace(/[^0-9.-]/g, '');
  if (cleaned === '' || cleaned === '-' || cleaned === '.') return null;
  const parsed = parseFloat(cleaned);
  return Number.isNaN(parsed) ? null : parsed;
}

function parseDateValue(val) {
  if (!val) return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val;
  if (typeof val === 'number' && Number.isFinite(val)) {
    // Excel serial date (1900 epoch with Lotus 1-2-3 leap-year bug offset)
    const utcDays = Math.floor(val - 25569);
    const date = new Date(utcDays * 86400 * 1000);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const str = val.toString().trim();
  const ddmmyyyy = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (ddmmyyyy) {
    const day = parseInt(ddmmyyyy[1], 10);
    const month = parseInt(ddmmyyyy[2], 10) - 1;
    const year = parseInt(ddmmyyyy[3], 10);
    const date = new Date(Date.UTC(year, month, day));
    if (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month &&
      date.getUTCDate() === day
    ) {
      return date;
    }
    return null;
  }
  const iso = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    const year = parseInt(iso[1], 10);
    const month = parseInt(iso[2], 10) - 1;
    const day = parseInt(iso[3], 10);
    const date = new Date(Date.UTC(year, month, day));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function isRowEmpty(row) {
  return Object.values(row).every(v => v === null || v === undefined || v.toString().trim() === '');
}

/**
 * Parse Sale Cost sheet. Row 0 is headers (sheet_to_json consumes it automatically).
 * Returns [{ data, rowNumber }] preserving Excel 1-indexed row numbers.
 */
function parseSaleCostSheetRows(filePath) {
  const workbook = XLSX.readFile(filePath, { cellDates: true });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new Error('Workbook contains no sheets');
  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  const result = [];
  for (let i = 0; i < rows.length; i++) {
    if (isRowEmpty(rows[i])) continue;
    result.push({ data: rows[i], rowNumber: i + 2 });
  }
  return result;
}

/**
 * Parse Amazon PO/DF Cost sheet. Prefers sheet named "Cost"; otherwise falls back to
 * the first sheet that contains both "Vendor" and "ASIN" headers. Dynamically detects
 * the header row so both Amazon row-4 templates and flat row-1 sheets work cleanly.
 */
function parsePoDfSheetRows(filePath) {
  const workbook = XLSX.readFile(filePath, { cellDates: true });
  if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
    throw new Error('Workbook contains no sheets');
  }

  const candidateNames = workbook.SheetNames.includes('Cost')
    ? ['Cost', ...workbook.SheetNames.filter(n => n !== 'Cost')]
    : workbook.SheetNames;

  for (const name of candidateNames) {
    const sheet = workbook.Sheets[name];
    const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    const maxHeaderScan = Math.min(matrix.length, 15);

    for (let r = 0; r < maxHeaderScan; r++) {
      const headers = (matrix[r] || []).map(h => (h ?? '').toString().trim());
      const lower = headers.map(h => h.toLowerCase());
      const hasVendor = lower.some(h => ['vendor', 'vendorcode', 'vendor code'].includes(h));
      const hasAsin = lower.some(h => ['asin', 'asincode', 'asin number'].includes(h));
      if (!hasVendor || !hasAsin) continue;

      const result = [];
      for (let i = r + 1; i < matrix.length; i++) {
        const arr = matrix[i] || [];
        const obj = {};
        let nonEmpty = false;
        for (let c = 0; c < headers.length; c++) {
          if (!headers[c]) continue;
          const val = arr[c] ?? '';
          if (val !== null && val !== undefined && val.toString().trim() !== '') {
            nonEmpty = true;
          }
          obj[headers[c]] = val;
        }
        if (nonEmpty) {
          result.push({ data: obj, rowNumber: i + 1 });
        }
      }
      return result;
    }
  }

  throw new Error(
    `Could not locate Vendor and ASIN headers. Available sheets: ${workbook.SheetNames.join(', ')}`
  );
}

/**
 * Batch-verify ASIN existence against dbo.Asins (avoids N+1 queries on large files).
 */
async function loadExistingAsins(asinCodes, pool) {
  const unique = Array.from(new Set(asinCodes.filter(Boolean).map(a => a.trim().toUpperCase())));
  const existing = new Set();
  const CHUNK_SIZE = 500;

  for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
    const chunk = unique.slice(i, i + CHUNK_SIZE);
    const request = pool.request();
    const params = chunk.map((code, idx) => {
      const pName = `a${idx}`;
      request.input(pName, sql.VarChar(50), code);
      return `@${pName}`;
    });
    const res = await request.query(
      `SELECT DISTINCT UPPER(LTRIM(RTRIM(AsinCode))) AS AsinCode FROM Asins WHERE UPPER(LTRIM(RTRIM(AsinCode))) IN (${params.join(',')})`
    );
    for (const row of res.recordset) {
      if (row.AsinCode) existing.add(row.AsinCode);
    }
  }

  return existing;
}

async function loadExistingMasterSkus(skuCodes, pool) {
  const unique = Array.from(new Set(skuCodes.filter(Boolean)));
  const existing = new Set();
  const CHUNK_SIZE = 500;

  for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
    const chunk = unique.slice(i, i + CHUNK_SIZE);
    const request = pool.request();
    const params = chunk.map((code, idx) => {
      const pName = `s${idx}`;
      request.input(pName, sql.NVarChar, code);
      return `@${pName}`;
    });
    const res = await request.query(
      `SELECT MasterSku FROM MasterSkus WHERE MasterSku IN (${params.join(',')})`
    );
    for (const row of res.recordset) {
      if (row.MasterSku) existing.add(row.MasterSku);
    }
  }

  return existing;
}

async function createUploadBatch({ batchType, fileName, uploadedBy, totalRows, status = 'PREVIEW' }, pool) {
  const id = generateId();
  await pool.request()
    .input('id', sql.VarChar, id)
    .input('batchType', sql.NVarChar, batchType)
    .input('fileName', sql.NVarChar, fileName || null)
    .input('uploadedBy', sql.VarChar, uploadedBy || null)
    .input('totalRows', sql.Int, totalRows)
    .input('status', sql.NVarChar, status)
    .query(`
      INSERT INTO SaleCostUploadBatches (Id, BatchType, FileName, UploadedBy, TotalRows, Status)
      VALUES (@id, @batchType, @fileName, @uploadedBy, @totalRows, @status)
    `);
  return id;
}

async function updateUploadBatch(batchId, updates, pool) {
  const fields = [];
  const request = pool.request().input('id', sql.VarChar, batchId);

  if (updates.status) {
    fields.push('Status = @status');
    request.input('status', sql.NVarChar, updates.status);
  }
  if (updates.fileName !== undefined) {
    fields.push('FileName = @fileName');
    request.input('fileName', sql.NVarChar, updates.fileName);
  }
  if (updates.totalRows !== undefined) {
    fields.push('TotalRows = @totalRows');
    request.input('totalRows', sql.Int, updates.totalRows);
  }
  if (updates.processedRows !== undefined) {
    fields.push('ProcessedRows = @processedRows');
    request.input('processedRows', sql.Int, updates.processedRows);
  }
  if (updates.skippedRows !== undefined) {
    fields.push('SkippedRows = @skippedRows');
    request.input('skippedRows', sql.Int, updates.skippedRows);
  }
  if (updates.errorRows !== undefined) {
    fields.push('ErrorRows = @errorRows');
    request.input('errorRows', sql.Int, updates.errorRows);
  }
  if (updates.errorDetails !== undefined) {
    fields.push('ErrorDetails = @errorDetails');
    request.input('errorDetails', sql.NVarChar, JSON.stringify(updates.errorDetails));
  }
  if (updates.previewData !== undefined) {
    fields.push('PreviewData = @previewData');
    request.input('previewData', sql.NVarChar, JSON.stringify(updates.previewData));
  }
  if (updates.completedAt) {
    fields.push('CompletedAt = @completedAt');
    request.input('completedAt', sql.DateTime2, updates.completedAt);
  }

  if (fields.length > 0) {
    await request.query(`UPDATE SaleCostUploadBatches SET ${fields.join(', ')} WHERE Id = @id`);
  }
}

async function getUploadBatch(batchId, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar, batchId)
    .query('SELECT * FROM SaleCostUploadBatches WHERE Id = @id');
  return result.recordset[0] || null;
}

async function parseAndValidateSaleCost(filePath, pool) {
  const rawRows = parseSaleCostSheetRows(filePath);
  const allAsins = rawRows.map(r => findValue(r.data, ['ASIN Number', 'asinCode', 'ASINNumber', 'ASIN']));
  const allSkus = rawRows.map(r => findValue(r.data, ['Master SKU', 'masterSku', 'MasterSku']));

  const [existingAsins, existingSkus] = await Promise.all([
    loadExistingAsins(allAsins, pool),
    loadExistingMasterSkus(allSkus, pool)
  ]);

  const errors = [];
  const validRows = [];
  const masterSkusToCreate = new Set();

  for (const { data: row, rowNumber: rowNum } of rawRows) {
    try {
      const masterSku = findValue(row, ['Master SKU', 'masterSku', 'MasterSku']);
      if (!masterSku) {
        errors.push({ row: rowNum, field: 'masterSku', message: 'Master SKU is required' });
        continue;
      }

      const rawAsin = findValue(row, ['ASIN Number', 'asinCode', 'ASINNumber', 'ASIN']);
      const asinCode = rawAsin ? rawAsin.toUpperCase() : null;
      if (asinCode && !existingAsins.has(asinCode)) {
        errors.push({ row: rowNum, field: 'asinCode', message: `ASIN ${asinCode} not found in catalog` });
        continue;
      }

      const lengthVal = parseNumber(findValue(row, ['Length', 'length']));
      const widthVal = parseNumber(findValue(row, ['Width', 'width']));
      const heightVal = parseNumber(findValue(row, ['Height', 'height']));
      const hasDims = lengthVal !== null || widthVal !== null || heightVal !== null;

      const parsedRow = {
        rowNumber: rowNum,
        sellerName: findValue(row, ['Seller Name', 'sellerName', 'SellerName']),
        productName: findValue(row, ['Item Name', 'productName', 'ItemName', 'ProductName']),
        category: findValue(row, ['Category', 'category']),
        brand: findValue(row, ['Brand', 'brand']),
        type: findValue(row, ['Type', 'type']),
        masterSku,
        asinCode,
        sellerSku: findValue(row, ['SKU Number', 'sellerSku', 'SKUNumber']),
        hsnCode: findValue(row, ['HSN Number', 'hsnCode', 'HSNNumber']),
        color: findValue(row, ['Item Color', 'Color', 'color']),
        weight: parseNumber(findValue(row, ['Weight', 'weight'])),
        weightUnit: findValue(row, ['Weight Unit', 'weightUnit', 'WeightUnit']),
        dimensions: hasDims ? {
          length: lengthVal,
          lengthUnit: findValue(row, ['Length Unit', 'lengthUnit', 'LengthUnit']),
          width: widthVal,
          widthUnit: findValue(row, ['Width Unit', 'widthUnit', 'WidthUnit']),
          height: heightVal,
          heightUnit: findValue(row, ['Height Unit', 'heightUnit', 'HeightUnit'])
        } : null,
        mrpPrice: parseNumber(findValue(row, ['MRP Price', 'mrpPrice', 'MRPPrice'])),
        channelPrice: parseNumber(findValue(row, ['Channel Price', 'channelPrice', 'ChannelPrice'])),
        purchaseMarginPct: parseNumber(findValue(row, ['Purchase Margin(%)', 'Purchase Margin %', 'purchaseMarginPct', 'PurchaseMarginPct'])),
        purchaseCost: parseNumber(findValue(row, ['Purchase Cost', 'purchaseCost', 'PurchaseCost'])),
        purchaseTaxPct: parseNumber(findValue(row, ['Purchase Tax(%)', 'Purchase Tax %', 'purchaseTaxPct', 'PurchaseTaxPct'])),
        purchaseTaxAmt: parseNumber(findValue(row, ['Purchase Tax Amt', 'Purchase Tax Amount', 'purchaseTaxAmt', 'PurchaseTaxAmt'])),
        finalPurchaseCost: parseNumber(findValue(row, ['Final Purchase Cost', 'Purchase Landed Cost', 'finalPurchaseCost', 'FinalPurchaseCost'])),
        saleMarginPct: parseNumber(findValue(row, ['Sale Margin(%)', 'Sale Margin %', 'saleMarginPct', 'SaleMarginPct'])),
        saleCost: parseNumber(findValue(row, ['Sale Cost', 'saleCost', 'SaleCost'])),
        saleTaxPct: parseNumber(findValue(row, ['Sale Tax(%)', 'Sale Tax %', 'saleTaxPct', 'SaleTaxPct'])),
        saleTaxAmt: parseNumber(findValue(row, ['Sale Tax Amt', 'Sale Tax Amount', 'saleTaxAmt', 'SaleTaxAmt'])),
        finalSaleCost: parseNumber(findValue(row, ['Final Sale Cost', 'Sale Landed Cost', 'finalSaleCost', 'FinalSaleCost']))
      };

      // Warn on calculation mismatch (still valid to inspect/import)
      if (parsedRow.purchaseCost !== null && parsedRow.purchaseTaxAmt !== null && parsedRow.finalPurchaseCost !== null) {
        const expected = parsedRow.purchaseCost + parsedRow.purchaseTaxAmt;
        if (Math.abs(expected - parsedRow.finalPurchaseCost) > 0.01) {
          errors.push({
            row: rowNum,
            field: 'finalPurchaseCost',
            severity: 'warning',
            message: `Purchase Cost + Tax (${expected.toFixed(2)}) != Final Purchase Cost (${parsedRow.finalPurchaseCost.toFixed(2)})`
          });
        }
      }
      if (parsedRow.saleCost !== null && parsedRow.saleTaxAmt !== null && parsedRow.finalSaleCost !== null) {
        const expected = parsedRow.saleCost + parsedRow.saleTaxAmt;
        if (Math.abs(expected - parsedRow.finalSaleCost) > 0.01) {
          errors.push({
            row: rowNum,
            field: 'finalSaleCost',
            severity: 'warning',
            message: `Sale Cost + Tax (${expected.toFixed(2)}) != Final Sale Cost (${parsedRow.finalSaleCost.toFixed(2)})`
          });
        }
      }

      if (!existingSkus.has(masterSku)) {
        masterSkusToCreate.add(masterSku);
      }
      validRows.push(parsedRow);
    } catch (e) {
      errors.push({ row: rowNum, field: 'general', message: e.message });
    }
  }

  return {
    totalRows: rawRows.length,
    validRows,
    errors,
    masterSkusToCreate: Array.from(masterSkusToCreate)
  };
}

async function parseAndValidatePoDf(filePath, pool, codeType = null) {
  const rawRows = parsePoDfSheetRows(filePath);
  const allAsins = rawRows.map(r => findValue(r.data, ['ASIN', 'asinCode', 'ASINNumber']));
  const existingAsins = await loadExistingAsins(allAsins, pool);

  const normalizedType = codeType && ['PO', 'DF'].includes(String(codeType).toUpperCase())
    ? String(codeType).toUpperCase()
    : null;

  const vendorCache = new Map();
  const knownVendors = new Set();
  const unknownVendors = new Set();

  if (normalizedType) {
    const vRes = await pool.request()
      .input('codeType', sql.NVarChar, normalizedType)
      .query('SELECT Id, VendorCode, VendorName, IsActive FROM VendorCodes WHERE CodeType = @codeType');
    for (const v of vRes.recordset) {
      vendorCache.set(v.VendorCode.toUpperCase(), v);
    }
  }

  const errors = [];
  const validRows = [];

  for (const { data: row, rowNumber: rowNum } of rawRows) {
    try {
      const rawVendor = findValue(row, ['Vendor', 'vendorCode', 'VendorCode']);
      const rawAsin = findValue(row, ['ASIN', 'asinCode', 'ASINNumber']);
      const externalId = findValue(row, ['EAN/UPC', 'externalId', 'EANUPC', 'EAN']);
      const modelNumber = findValue(row, ['Model #', 'modelNumber', 'ModelNumber', 'Model']);
      const productDescription = findValue(row, ['Product Description', 'productDescription', 'ProductDescription', 'Description']);
      const replenishmentStatus = findValue(row, ['Replenishment Status', 'replenishmentStatus', 'ReplenishmentStatus', 'Status']);
      const proposedEffectiveDate = parseDateValue(
        findValue(row, ['Proposed Effective Date (dd/MM/yyyy)', 'Proposed Effective Date', 'proposedEffectiveDate', 'ProposedEffectiveDate', 'EffectiveDate'])
      );
      const currentCost = parseNumber(findValue(row, ['Current Cost', 'currentCost', 'CurrentCost']));
      const costPrice = parseNumber(findValue(row, ['Cost', 'costPrice', 'CostPrice']));
      const currentCostCurrency = findValue(row, ['Current Cost Currency', 'currentCostCurrency', 'CurrentCostCurrency']);
      const costCurrency = findValue(row, ['Cost Currency', 'costCurrency', 'CostCurrency']);

      if (!rawVendor) {
        errors.push({ row: rowNum, field: 'vendorCode', message: 'Vendor code is required' });
        continue;
      }
      if (!rawAsin) {
        errors.push({ row: rowNum, field: 'asinCode', message: 'ASIN is required' });
        continue;
      }
      if (costPrice === null) {
        errors.push({ row: rowNum, field: 'costPrice', message: 'Cost is required' });
        continue;
      }

      const vendorCode = rawVendor.toUpperCase();
      const asinCode = rawAsin.toUpperCase();

      if (!existingAsins.has(asinCode)) {
        errors.push({ row: rowNum, field: 'asinCode', message: `ASIN ${asinCode} not found in catalog` });
        continue;
      }

      if (normalizedType) {
        const vendor = vendorCache.get(vendorCode);
        if (!vendor) {
          unknownVendors.add(vendorCode);
          errors.push({ row: rowNum, field: 'vendorCode', message: `Vendor code ${vendorCode} not registered for ${normalizedType}` });
          continue;
        }
        if (!vendor.IsActive) {
          errors.push({ row: rowNum, field: 'vendorCode', message: `Vendor code ${vendorCode} is inactive` });
          continue;
        }
        knownVendors.add(vendorCode);
      }

      validRows.push({
        rowNumber: rowNum,
        vendorCode,
        asinCode,
        externalId,
        modelNumber,
        productDescription,
        replenishmentStatus,
        proposedEffectiveDate,
        currentCost,
        costPrice,
        currentCostCurrency: currentCostCurrency ? currentCostCurrency.slice(0, 3).toUpperCase() : null,
        costCurrency: costCurrency ? costCurrency.slice(0, 3).toUpperCase() : null
      });
    } catch (e) {
      errors.push({ row: rowNum, field: 'general', message: e.message });
    }
  }

  return {
    totalRows: rawRows.length,
    validRows,
    errors,
    poCount: normalizedType === 'PO' ? validRows.length : 0,
    dfCount: normalizedType === 'DF' ? validRows.length : 0,
    unknownVendors: Array.from(unknownVendors),
    knownVendors: Array.from(knownVendors)
  };
}

/**
 * SALE COST SHEET PREVIEW
 */
async function previewSaleCostSheet(filePath, userId, pool, originalFileName = null) {
  const fileName = originalFileName || path.basename(filePath);
  const parsed = await parseAndValidateSaleCost(filePath, pool);
  const invalidRowCount = parsed.totalRows - parsed.validRows.length;

  const batchId = await createUploadBatch({
    batchType: 'SALE_COST',
    fileName,
    uploadedBy: userId,
    totalRows: parsed.totalRows,
    status: 'PREVIEW'
  }, pool);

  const sampleRows = parsed.validRows.slice(0, 20);
  await updateUploadBatch(batchId, {
    status: 'PREVIEW',
    processedRows: parsed.validRows.length,
    skippedRows: invalidRowCount,
    errorRows: parsed.errors.length,
    errorDetails: parsed.errors.slice(0, 200),
    previewData: { sampleRows, masterSkusToCreate: parsed.masterSkusToCreate }
  }, pool);

  return {
    batchId,
    fileName,
    totalRows: parsed.totalRows,
    validRows: parsed.validRows.length,
    invalidRows: invalidRowCount,
    errors: parsed.errors.slice(0, 100),
    sampleValidRows: sampleRows,
    preview: sampleRows,
    masterSkusToCreate: parsed.masterSkusToCreate,
    newMasterSkus: parsed.masterSkusToCreate.length
  };
}

/**
 * PO/DF COST SHEET PREVIEW
 */
async function previewPoDfCostSheet(filePath, userId, pool, originalFileName = null, codeType = null) {
  const fileName = originalFileName || path.basename(filePath);
  const parsed = await parseAndValidatePoDf(filePath, pool, codeType);
  const invalidRowCount = parsed.totalRows - parsed.validRows.length;

  const batchId = await createUploadBatch({
    batchType: 'PO_DF_COST',
    fileName,
    uploadedBy: userId,
    totalRows: parsed.totalRows,
    status: 'PREVIEW'
  }, pool);

  const sampleRows = parsed.validRows.slice(0, 20);
  await updateUploadBatch(batchId, {
    status: 'PREVIEW',
    processedRows: parsed.validRows.length,
    skippedRows: invalidRowCount,
    errorRows: parsed.errors.length,
    errorDetails: parsed.errors.slice(0, 200),
    previewData: { sampleRows, unknownVendors: parsed.unknownVendors }
  }, pool);

  return {
    batchId,
    fileName,
    totalRows: parsed.totalRows,
    validRows: parsed.validRows.length,
    invalidRows: invalidRowCount,
    errors: parsed.errors.slice(0, 100),
    sampleValidRows: sampleRows,
    preview: sampleRows,
    poCount: parsed.poCount,
    dfCount: parsed.dfCount,
    unknownVendors: parsed.unknownVendors,
    newVendorCodes: parsed.unknownVendors.length
  };
}

/**
 * FULL SALE COST IMPORT
 */
async function importSaleCostFromFile(filePath, userId, pool, { originalFileName = null, batchId: existingBatchId = null } = {}) {
  const fileName = originalFileName || path.basename(filePath);
  const parsed = await parseAndValidateSaleCost(filePath, pool);

  let batchId = existingBatchId;
  if (batchId) {
    const existingBatch = await getUploadBatch(batchId, pool);
    if (!existingBatch) batchId = null;
  }
  if (!batchId) {
    batchId = await createUploadBatch({
      batchType: 'SALE_COST',
      fileName,
      uploadedBy: userId,
      totalRows: parsed.totalRows,
      status: 'PROCESSING'
    }, pool);
  } else {
    await updateUploadBatch(batchId, {
      status: 'PROCESSING',
      fileName,
      totalRows: parsed.totalRows
    }, pool);
  }

  const invalidRows = parsed.totalRows - parsed.validRows.length;
  if (parsed.validRows.length === 0) {
    await updateUploadBatch(batchId, {
      status: 'FAILED',
      processedRows: 0,
      skippedRows: invalidRows,
      errorRows: parsed.errors.length,
      errorDetails: parsed.errors.slice(0, 200),
      completedAt: new Date()
    }, pool);
    return {
      success: false,
      batchId,
      totalRows: parsed.totalRows,
      created: 0,
      updated: 0,
      skipped: invalidRows,
      masterSkusCreated: 0,
      errors: parsed.errors.slice(0, 100)
    };
  }

  let created = 0;
  let updated = 0;
  let masterSkusCreated = 0;
  const runtimeErrors = [];

  for (const row of parsed.validRows) {
    try {
      const masterSkuResult = await masterSkuService.findOrCreateMasterSku(row.masterSku, {
        productName: row.productName,
        brand: row.brand,
        category: row.category,
        type: row.type,
        hsnCode: row.hsnCode,
        color: row.color,
        weight: row.weight,
        weightUnit: row.weightUnit,
        dimensions: row.dimensions
      }, pool);
      if (masterSkuResult.created) masterSkusCreated++;

      const existing = await pool.request()
        .input('masterSkuId', sql.VarChar, masterSkuResult.id)
        .input('asinCode', sql.VarChar, row.asinCode)
        .input('batchId', sql.VarChar, batchId)
        .query(`
          SELECT Id FROM SaleCostData
          WHERE MasterSkuId = @masterSkuId
            AND (AsinCode = @asinCode OR (@asinCode IS NULL AND AsinCode IS NULL))
            AND UploadBatchId = @batchId
        `);

      if (existing.recordset.length > 0) {
        await pool.request()
          .input('id', sql.VarChar, existing.recordset[0].Id)
          .input('sellerName', sql.NVarChar, row.sellerName)
          .input('sellerSku', sql.VarChar, row.sellerSku)
          .input('mrpPrice', sql.Decimal(18, 2), row.mrpPrice)
          .input('channelPrice', sql.Decimal(18, 2), row.channelPrice)
          .input('purchaseMarginPct', sql.Decimal(8, 4), row.purchaseMarginPct)
          .input('purchaseCost', sql.Decimal(18, 2), row.purchaseCost)
          .input('purchaseTaxPct', sql.Decimal(8, 4), row.purchaseTaxPct)
          .input('purchaseTaxAmt', sql.Decimal(18, 2), row.purchaseTaxAmt)
          .input('finalPurchaseCost', sql.Decimal(18, 2), row.finalPurchaseCost)
          .input('saleMarginPct', sql.Decimal(8, 4), row.saleMarginPct)
          .input('saleCost', sql.Decimal(18, 2), row.saleCost)
          .input('saleTaxPct', sql.Decimal(8, 4), row.saleTaxPct)
          .input('saleTaxAmt', sql.Decimal(18, 2), row.saleTaxAmt)
          .input('finalSaleCost', sql.Decimal(18, 2), row.finalSaleCost)
          .input('sourceFileName', sql.NVarChar, fileName)
          .input('sourceRowNumber', sql.Int, row.rowNumber)
          .query(`
            UPDATE SaleCostData SET
              SellerName = @sellerName, SellerSku = @sellerSku,
              MrpPrice = @mrpPrice, ChannelPrice = @channelPrice,
              PurchaseMarginPct = @purchaseMarginPct, PurchaseCost = @purchaseCost,
              PurchaseTaxPct = @purchaseTaxPct, PurchaseTaxAmt = @purchaseTaxAmt,
              FinalPurchaseCost = @finalPurchaseCost,
              SaleMarginPct = @saleMarginPct, SaleCost = @saleCost,
              SaleTaxPct = @saleTaxPct, SaleTaxAmt = @saleTaxAmt,
              FinalSaleCost = @finalSaleCost,
              SourceFileName = @sourceFileName, SourceRowNumber = @sourceRowNumber,
              UpdatedAt = dbo.GetEnvDate()
            WHERE Id = @id
          `);
        updated++;
      } else {
        await pool.request()
          .input('id', sql.VarChar, generateId())
          .input('masterSkuId', sql.VarChar, masterSkuResult.id)
          .input('asinCode', sql.VarChar, row.asinCode)
          .input('sellerName', sql.NVarChar, row.sellerName)
          .input('sellerSku', sql.VarChar, row.sellerSku)
          .input('mrpPrice', sql.Decimal(18, 2), row.mrpPrice)
          .input('channelPrice', sql.Decimal(18, 2), row.channelPrice)
          .input('purchaseMarginPct', sql.Decimal(8, 4), row.purchaseMarginPct)
          .input('purchaseCost', sql.Decimal(18, 2), row.purchaseCost)
          .input('purchaseTaxPct', sql.Decimal(8, 4), row.purchaseTaxPct)
          .input('purchaseTaxAmt', sql.Decimal(18, 2), row.purchaseTaxAmt)
          .input('finalPurchaseCost', sql.Decimal(18, 2), row.finalPurchaseCost)
          .input('saleMarginPct', sql.Decimal(8, 4), row.saleMarginPct)
          .input('saleCost', sql.Decimal(18, 2), row.saleCost)
          .input('saleTaxPct', sql.Decimal(8, 4), row.saleTaxPct)
          .input('saleTaxAmt', sql.Decimal(18, 2), row.saleTaxAmt)
          .input('finalSaleCost', sql.Decimal(18, 2), row.finalSaleCost)
          .input('batchId', sql.VarChar, batchId)
          .input('sourceFileName', sql.NVarChar, fileName)
          .input('sourceRowNumber', sql.Int, row.rowNumber)
          .query(`
            INSERT INTO SaleCostData (
              Id, MasterSkuId, AsinCode, SellerSku, SellerName,
              MrpPrice, ChannelPrice,
              PurchaseMarginPct, PurchaseCost, PurchaseTaxPct, PurchaseTaxAmt, FinalPurchaseCost,
              SaleMarginPct, SaleCost, SaleTaxPct, SaleTaxAmt, FinalSaleCost,
              UploadBatchId, SourceFileName, SourceRowNumber
            ) VALUES (
              @id, @masterSkuId, @asinCode, @sellerSku, @sellerName,
              @mrpPrice, @channelPrice,
              @purchaseMarginPct, @purchaseCost, @purchaseTaxPct, @purchaseTaxAmt, @finalPurchaseCost,
              @saleMarginPct, @saleCost, @saleTaxPct, @saleTaxAmt, @finalSaleCost,
              @batchId, @sourceFileName, @sourceRowNumber
            )
          `);
        created++;
      }
    } catch (e) {
      runtimeErrors.push({ row: row.rowNumber, field: 'database', message: e.message });
    }
  }

  const allErrors = [...parsed.errors, ...runtimeErrors];
  const processed = created + updated;
  const finalStatus = processed === 0
    ? 'FAILED'
    : (runtimeErrors.length > 0 || invalidRows > 0 ? 'PARTIAL' : 'COMPLETED');

  await updateUploadBatch(batchId, {
    status: finalStatus,
    processedRows: processed,
    skippedRows: invalidRows,
    errorRows: allErrors.length,
    errorDetails: allErrors.slice(0, 200),
    completedAt: new Date()
  }, pool);

  await SystemLogService.log({
    type: 'IMPORT',
    entityType: 'SALE_COST_DATA',
    entityId: batchId,
    user: userId,
    description: `Imported sale cost data from ${fileName}: ${created} created, ${updated} updated`,
    metadata: { batchId, created, updated, skipped: invalidRows, masterSkusCreated, errors: allErrors.length }
  });

  return {
    success: processed > 0,
    batchId,
    totalRows: parsed.totalRows,
    created,
    updated,
    skipped: invalidRows,
    masterSkusCreated,
    errorCount: allErrors.length,
    errors: allErrors.slice(0, 100)
  };
}

/**
 * FULL PO/DF COST IMPORT
 */
async function importPoDfCostFromFile(filePath, codeType, userId, pool, { originalFileName = null, batchId: existingBatchId = null } = {}) {
  const type = String(codeType || '').toUpperCase();
  if (!['PO', 'DF'].includes(type)) {
    throw new Error('codeType must be PO or DF');
  }

  const fileName = originalFileName || path.basename(filePath);
  const parsed = await parseAndValidatePoDf(filePath, pool, type);

  let batchId = existingBatchId;
  if (batchId) {
    const existingBatch = await getUploadBatch(batchId, pool);
    if (!existingBatch) batchId = null;
  }
  if (!batchId) {
    batchId = await createUploadBatch({
      batchType: 'PO_DF_COST',
      fileName,
      uploadedBy: userId,
      totalRows: parsed.totalRows,
      status: 'PROCESSING'
    }, pool);
  } else {
    await updateUploadBatch(batchId, {
      status: 'PROCESSING',
      fileName,
      totalRows: parsed.totalRows
    }, pool);
  }

  const invalidRows = parsed.totalRows - parsed.validRows.length;
  if (parsed.validRows.length === 0) {
    await updateUploadBatch(batchId, {
      status: 'FAILED',
      processedRows: 0,
      skippedRows: invalidRows,
      errorRows: parsed.errors.length,
      errorDetails: parsed.errors.slice(0, 200),
      completedAt: new Date()
    }, pool);
    return {
      success: false,
      batchId,
      codeType: type,
      totalRows: parsed.totalRows,
      created: 0,
      updated: 0,
      skipped: invalidRows,
      errors: parsed.errors.slice(0, 100)
    };
  }

  let created = 0;
  let updated = 0;
  const runtimeErrors = [];

  for (const row of parsed.validRows) {
    try {
      const vendorValidation = await vendorCodeService.validateVendorCode(row.vendorCode, type, pool);
      if (!vendorValidation.valid) {
        runtimeErrors.push({ row: row.rowNumber, field: 'vendorCode', message: vendorValidation.error });
        continue;
      }

      const existing = await pool.request()
        .input('vendorCodeId', sql.VarChar, vendorValidation.vendor.Id)
        .input('asinCode', sql.VarChar, row.asinCode)
        .input('codeType', sql.NVarChar, type)
        .input('batchId', sql.VarChar, batchId)
        .query(`
          SELECT Id FROM PoDfCostData
          WHERE VendorCodeId = @vendorCodeId
            AND AsinCode = @asinCode
            AND CodeType = @codeType
            AND UploadBatchId = @batchId
        `);

      if (existing.recordset.length > 0) {
        await pool.request()
          .input('id', sql.VarChar, existing.recordset[0].Id)
          .input('externalId', sql.NVarChar, row.externalId)
          .input('modelNumber', sql.NVarChar, row.modelNumber)
          .input('productDescription', sql.NVarChar, row.productDescription)
          .input('replenishmentStatus', sql.NVarChar, row.replenishmentStatus)
          .input('proposedEffectiveDate', sql.Date, row.proposedEffectiveDate)
          .input('currentCost', sql.Decimal(18, 4), row.currentCost)
          .input('costPrice', sql.Decimal(18, 4), row.costPrice)
          .input('currentCostCurrency', sql.Char(3), row.currentCostCurrency)
          .input('costCurrency', sql.Char(3), row.costCurrency)
          .input('sourceFileName', sql.NVarChar, fileName)
          .input('sourceRowNumber', sql.Int, row.rowNumber)
          .query(`
            UPDATE PoDfCostData SET
              ExternalId = @externalId, ModelNumber = @modelNumber,
              ProductDescription = @productDescription, ReplenishmentStatus = @replenishmentStatus,
              ProposedEffectiveDate = @proposedEffectiveDate,
              CurrentCost = @currentCost, CostPrice = @costPrice,
              CurrentCostCurrency = @currentCostCurrency, CostCurrency = @costCurrency,
              SourceFileName = @sourceFileName, SourceRowNumber = @sourceRowNumber,
              UpdatedAt = dbo.GetEnvDate()
            WHERE Id = @id
          `);
        updated++;
      } else {
        await pool.request()
          .input('id', sql.VarChar, generateId())
          .input('vendorCodeId', sql.VarChar, vendorValidation.vendor.Id)
          .input('asinCode', sql.VarChar, row.asinCode)
          .input('externalId', sql.NVarChar, row.externalId)
          .input('modelNumber', sql.NVarChar, row.modelNumber)
          .input('productDescription', sql.NVarChar, row.productDescription)
          .input('replenishmentStatus', sql.NVarChar, row.replenishmentStatus)
          .input('proposedEffectiveDate', sql.Date, row.proposedEffectiveDate)
          .input('currentCost', sql.Decimal(18, 4), row.currentCost)
          .input('costPrice', sql.Decimal(18, 4), row.costPrice)
          .input('currentCostCurrency', sql.Char(3), row.currentCostCurrency)
          .input('costCurrency', sql.Char(3), row.costCurrency)
          .input('codeType', sql.NVarChar, type)
          .input('batchId', sql.VarChar, batchId)
          .input('sourceFileName', sql.NVarChar, fileName)
          .input('sourceRowNumber', sql.Int, row.rowNumber)
          .query(`
            INSERT INTO PoDfCostData (
              Id, VendorCodeId, AsinCode, ExternalId, ModelNumber,
              ProductDescription, ReplenishmentStatus, ProposedEffectiveDate,
              CurrentCost, CostPrice, CurrentCostCurrency, CostCurrency,
              CodeType, UploadBatchId, SourceFileName, SourceRowNumber
            ) VALUES (
              @id, @vendorCodeId, @asinCode, @externalId, @modelNumber,
              @productDescription, @replenishmentStatus, @proposedEffectiveDate,
              @currentCost, @costPrice, @currentCostCurrency, @costCurrency,
              @codeType, @batchId, @sourceFileName, @sourceRowNumber
            )
          `);
        created++;
      }
    } catch (e) {
      runtimeErrors.push({ row: row.rowNumber, field: 'database', message: e.message });
    }
  }

  const allErrors = [...parsed.errors, ...runtimeErrors];
  const processed = created + updated;
  const finalStatus = processed === 0
    ? 'FAILED'
    : (runtimeErrors.length > 0 || invalidRows > 0 ? 'PARTIAL' : 'COMPLETED');

  await updateUploadBatch(batchId, {
    status: finalStatus,
    processedRows: processed,
    skippedRows: invalidRows,
    errorRows: allErrors.length,
    errorDetails: allErrors.slice(0, 200),
    completedAt: new Date()
  }, pool);

  await SystemLogService.log({
    type: 'IMPORT',
    entityType: 'PO_DF_COST_DATA',
    entityId: batchId,
    user: userId,
    description: `Imported ${type} cost data from ${fileName}: ${created} created, ${updated} updated`,
    metadata: { batchId, codeType: type, created, updated, skipped: invalidRows, errors: allErrors.length }
  });

  return {
    success: processed > 0,
    batchId,
    codeType: type,
    totalRows: parsed.totalRows,
    created,
    updated,
    skipped: invalidRows,
    errorCount: allErrors.length,
    errors: allErrors.slice(0, 100)
  };
}

module.exports = {
  parseSaleCostSheetRows,
  parsePoDfSheetRows,
  parseNumber,
  parseDateValue,
  previewSaleCostSheet,
  previewPoDfCostSheet,
  importSaleCostFromFile,
  importPoDfCostFromFile,
  getUploadBatch,
  createUploadBatch,
  updateUploadBatch
};
