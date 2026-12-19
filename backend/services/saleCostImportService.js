'use strict';

const { sql, getPool, generateId, executeWithRetry, withTransaction } = require('../database/db');
const XLSX = require('xlsx');
const masterSkuService = require('./masterSkuService');
const vendorCodeService = require('./vendorCodeService');
const SystemLogService = require('./SystemLogService');

/**
 * Sale Cost Import Service
 * Handles parsing and importing both Sale Cost sheets (accounting panel) and PO/DF Cost sheets (Amazon)
 */

// Column mappings for Sale Cost sheet (Accounting Panel)
const SALE_COST_COLUMN_MAP = {
  'No.': 'rowNumber',
  'Seller Name': 'sellerName',
  'Item Name': 'productName',
  'Category': 'category',
  'Brand': 'brand',
  'Type': 'type',
  'Master SKU': 'masterSku',
  'ASIN Number': 'asinCode',
  'SKU Number': 'sellerSku',
  'HSN Number': 'hsnCode',
  'MRP Price': 'mrpPrice',
  'Channel Price': 'channelPrice',
  'Purchase Margin(%)': 'purchaseMarginPct',
  'Purchase Cost': 'purchaseCost',
  'Purchase Tax(%)': 'purchaseTaxPct',
  'Purchase Tax Amt': 'purchaseTaxAmt',
  'Final Purchase Cost': 'finalPurchaseCost',
  'Sale Margin(%)': 'saleMarginPct',
  'Sale Cost': 'saleCost',
  'Sale Tax(%)': 'saleTaxPct',
  'Sale Tax Amt': 'saleTaxAmt',
  'Final Sale Cost': 'finalSaleCost'
};

// Column mappings for PO/DF Cost sheet (Amazon Cost Sheet)
const PO_DF_COLUMN_MAP = {
  'Vendor': 'vendorCode',
  'ASIN': 'asinCode',
  'EAN/UPC': 'externalId',
  'Model #': 'modelNumber',
  'Product Description': 'productDescription',
  'Replenishment Status': 'replenishmentStatus',
  'Proposed Effective Date (dd/MM/yyyy)': 'proposedEffectiveDate',
  'Current Cost': 'currentCost',
  'Cost': 'costPrice',
  'Current Cost Currency': 'currentCostCurrency',
  'Cost Currency': 'costCurrency'
};

// Parse Excel file and return raw rows
function parseExcelFile(filePath, sheetName = 0) {
  const workbook = XLSX.readFile(filePath);
  const resolvedName = typeof sheetName === 'number' ? workbook.SheetNames[sheetName] : sheetName;
  const sheet = workbook.Sheets[resolvedName];
  if (!sheet) throw new Error(`Worksheet not found: ${resolvedName}`);
  return XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false });
}

// Helper to find value in row by multiple possible keys
function findValue(row, fields) {
  const keys = Object.keys(row);
  const normalize = value => String(value).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const normalizedFields = new Set(fields.map(normalize));
  const key = keys.find(k => normalizedFields.has(normalize(k)));
  return key ? (row[key] ?? '').toString().trim() : null;
}

// Parse number from various formats
function parseNumber(val) {
  if (val === null || val === undefined || val === '') return null;
  const text = String(val).trim();
  if (!text) return null;
  const normalized = text.replace(/[₹$€£,\s]/g, '').replace(/%$/, '');
  if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return NaN;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : NaN;
}

// Parse integer
function parseIntSafe(val) {
  if (val === null || val === undefined || val === '') return null;
  const parsed = parseInt(val.toString().replace(/[^0-9-]/g, ''), 10);
  return isNaN(parsed) ? null : parsed;
}

// Parse date from DD/MM/YYYY format
function parseDateDDMMYYYY(val) {
  if (!val) return null;
  const str = val.toString().trim();
  const match = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (!match) return null;
  const day = parseInt(match[1], 10);
  const month = parseInt(match[2], 10) - 1;
  const year = parseInt(match[3], 10);
  const date = new Date(year, month, day);
  if (isNaN(date.getTime()) || date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null;
  return date;
}

// Create upload batch record
async function createUploadBatch({ batchType, fileName, uploadedBy, totalRows }, pool) {
  const id = generateId();
  await pool.request()
    .input('id', sql.VarChar, id)
    .input('batchType', sql.NVarChar, batchType)
    .input('fileName', sql.NVarChar, fileName)
    .input('uploadedBy', sql.VarChar, uploadedBy)
    .input('totalRows', sql.Int, totalRows)
    .input('status', sql.NVarChar, 'PREVIEW')
    .query(`
      INSERT INTO SaleCostUploadBatches (Id, BatchType, FileName, UploadedBy, TotalRows, Status)
      VALUES (@id, @batchType, @fileName, @uploadedBy, @totalRows, @status)
    `);
  return id;
}

// Update upload batch status
async function updateUploadBatch(batchId, updates, pool) {
  const fields = [];
  const request = pool.request().input('id', sql.VarChar, batchId);

  if (updates.status) {
    fields.push('Status = @status');
    request.input('status', sql.NVarChar, updates.status);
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
  if (updates.errorDetails) {
    fields.push('ErrorDetails = @errorDetails');
    request.input('errorDetails', sql.NVarChar, JSON.stringify(updates.errorDetails));
  }
  if (updates.previewData) {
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

async function claimPreviewBatch(batchId, batchType, userId, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar, batchId)
    .input('batchType', sql.NVarChar, batchType)
    .input('userId', sql.VarChar, userId)
    .query(`UPDATE SaleCostUploadBatches SET Status = 'PROCESSING'
      WHERE Id = @id AND BatchType = @batchType AND Status = 'PREVIEW'
      AND (UploadedBy IS NULL OR UploadedBy = @userId)`);
  if (!result.rowsAffected?.[0]) throw new Error('Preview batch is unavailable, already confirmed, or not owned by this user');
}

// Get upload batch
async function getUploadBatch(batchId, pool) {
  const result = await pool.request()
    .input('id', sql.VarChar, batchId)
    .query('SELECT * FROM SaleCostUploadBatches WHERE Id = @id');
  return result.recordset[0] || null;
}

/**
 * SALE COST SHEET PREVIEW
 */
async function previewSaleCostSheet(filePath, userId, pool) {
  const rawRows = parseExcelFile(filePath);

  // sheet_to_json already consumes the first row as column headers.
  const dataRows = rawRows;

  const batchId = await createUploadBatch({
    batchType: 'SALE_COST',
    fileName: filePath.split(/[\\/]/).pop(),
    uploadedBy: userId,
    totalRows: dataRows.length
  }, pool);

  const errors = [];
  const validRows = [];
  const masterSkusToCreate = new Set();

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const rowNum = i + 2; // Excel row number (1-indexed + header)

    try {
      const masterSku = findValue(row, ['Master SKU', 'masterSku', 'MasterSku']);
      if (!masterSku) {
        errors.push({ row: rowNum, field: 'masterSku', message: 'Master SKU is required' });
        continue;
      }
      const productName = findValue(row, ['Item Name', 'productName', 'ItemName']);
      if (!productName) {
        errors.push({ row: rowNum, field: 'productName', message: 'Item Name is required' });
        continue;
      }

      const asinCode = findValue(row, ['ASIN Number', 'asinCode', 'ASINNumber', 'ASIN']);

      // Validate ASIN if provided
      let asinValid = true;
      if (asinCode) {
        const asinCheck = await pool.request()
          .input('asin', sql.VarChar, asinCode)
          .query('SELECT AsinCode FROM Asins WHERE AsinCode = @asin');
        if (asinCheck.recordset.length === 0) {
          errors.push({ row: rowNum, field: 'asinCode', message: `ASIN ${asinCode} not found in catalog` });
          asinValid = false;
        }
      }

      // Collect master SKU for creation
      masterSkusToCreate.add(masterSku);

      // Parse numeric fields
      const parsedRow = {
        rowNumber: rowNum,
        sellerName: findValue(row, ['Seller Name', 'sellerName', 'SellerName']),
        productName,
        category: findValue(row, ['Category', 'category']),
        brand: findValue(row, ['Brand', 'brand']),
        type: findValue(row, ['Type', 'type']),
        masterSku,
        asinCode: asinValid ? asinCode : null,
        sellerSku: findValue(row, ['SKU Number', 'sellerSku', 'SKUNumber']),
        hsnCode: findValue(row, ['HSN Number', 'hsnCode', 'HSNNumber']),
        mrpPrice: parseNumber(findValue(row, ['MRP Price', 'mrpPrice', 'MRPPrice'])),
        channelPrice: parseNumber(findValue(row, ['Channel Price', 'channelPrice', 'ChannelPrice'])),
        purchaseMarginPct: parseNumber(findValue(row, ['Purchase Margin(%)', 'purchaseMarginPct', 'PurchaseMarginPct'])),
        purchaseCost: parseNumber(findValue(row, ['Purchase Cost', 'purchaseCost', 'PurchaseCost'])),
        purchaseTaxPct: parseNumber(findValue(row, ['Purchase Tax(%)', 'purchaseTaxPct', 'PurchaseTaxPct'])),
        purchaseTaxAmt: parseNumber(findValue(row, ['Purchase Tax Amt', 'purchaseTaxAmt', 'PurchaseTaxAmt'])),
        finalPurchaseCost: parseNumber(findValue(row, ['Final Purchase Cost', 'finalPurchaseCost', 'FinalPurchaseCost'])),
        saleMarginPct: parseNumber(findValue(row, ['Sale Margin(%)', 'saleMarginPct', 'SaleMarginPct'])),
        saleCost: parseNumber(findValue(row, ['Sale Cost', 'saleCost', 'SaleCost'])),
        saleTaxPct: parseNumber(findValue(row, ['Sale Tax(%)', 'saleTaxPct', 'SaleTaxPct'])),
        saleTaxAmt: parseNumber(findValue(row, ['Sale Tax Amt', 'saleTaxAmt', 'SaleTaxAmt'])),
        finalSaleCost: parseNumber(findValue(row, ['Final Sale Cost', 'finalSaleCost', 'FinalSaleCost']))
      };

      // Verify calculations
      let rowInvalid = !asinValid;
      for (const field of ['mrpPrice', 'channelPrice', 'purchaseMarginPct', 'purchaseCost', 'purchaseTaxPct', 'purchaseTaxAmt', 'finalPurchaseCost', 'saleMarginPct', 'saleCost', 'saleTaxPct', 'saleTaxAmt', 'finalSaleCost']) {
        if (Number.isNaN(parsedRow[field])) {
          errors.push({ row: rowNum, field, message: 'Value must be a valid number' });
          rowInvalid = true;
        }
      }
      if (parsedRow.purchaseCost !== null && parsedRow.purchaseTaxAmt !== null && parsedRow.finalPurchaseCost !== null) {
        const expected = (parsedRow.purchaseCost || 0) + (parsedRow.purchaseTaxAmt || 0);
        if (Math.abs(expected - parsedRow.finalPurchaseCost) > 0.01) {
          errors.push({ row: rowNum, field: 'finalPurchaseCost', message: `Calculation mismatch: Purchase Cost + Purchase Tax Amt (${expected}) != Final Purchase Cost (${parsedRow.finalPurchaseCost})` });
          rowInvalid = true;
        }
      }
      if (parsedRow.saleCost !== null && parsedRow.saleTaxAmt !== null && parsedRow.finalSaleCost !== null) {
        const expected = (parsedRow.saleCost || 0) + (parsedRow.saleTaxAmt || 0);
        if (Math.abs(expected - parsedRow.finalSaleCost) > 0.01) {
          errors.push({ row: rowNum, field: 'finalSaleCost', message: `Calculation mismatch: Sale Cost + Sale Tax Amt (${expected}) != Final Sale Cost (${parsedRow.finalSaleCost})` });
          rowInvalid = true;
        }
      }

      if (rowInvalid) continue;
      validRows.push(parsedRow);
    } catch (e) {
      errors.push({ row: rowNum, field: 'general', message: e.message });
    }
  }

  await updateUploadBatch(batchId, {
    status: 'PREVIEW',
    processedRows: validRows.length,
    skippedRows: errors.length,
    errorRows: errors.length,
    errorDetails: errors,
    previewData: { validRows, masterSkusToCreate: Array.from(masterSkusToCreate) }
  }, pool);

  return {
    batchId,
    totalRows: dataRows.length,
    validRows: validRows.length,
    invalidRows: errors.length,
    errors: errors.slice(0, 50), // Limit error list
    sampleValidRows: validRows.slice(0, 10),
    masterSkusToCreate: Array.from(masterSkusToCreate),
    validRows
  };
}

/**
 * PO/DF COST SHEET PREVIEW
 */
async function previewPoDfCostSheet(filePath, userId, pool) {
  // Amazon workbooks often include introductory rows before the column header;
  // CSV exports usually start directly with that header. Detect it rather than
  // assuming a fixed row offset.
  const workbook = XLSX.readFile(filePath);
  const sheet = workbook.Sheets.Cost || workbook.Sheets[workbook.SheetNames[1]] || workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error('Cost worksheet not found');
  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
  const headerIndex = matrix.findIndex(row => {
    const headers = row.map(value => String(value).trim().toLowerCase());
    return headers.includes('vendor') && headers.includes('asin') && headers.includes('cost');
  });
  if (headerIndex < 0) throw new Error('Could not find PO/DF column headers (Vendor, ASIN, Cost)');
  const dataRows = XLSX.utils.sheet_to_json(sheet, { range: headerIndex, defval: '', raw: false });

  const batchId = await createUploadBatch({
    batchType: 'PO_DF_COST',
    fileName: filePath.split(/[\\/]/).pop(),
    uploadedBy: userId,
    totalRows: dataRows.length
  }, pool);

  const errors = [];
  const validRows = [];

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const rowNum = headerIndex + i + 2; // Excel row number following detected header

    try {
      const vendorCode = findValue(row, ['Vendor', 'vendorCode', 'VendorCode']);
      const asinCode = findValue(row, ['ASIN', 'asinCode', 'ASINNumber']);
      const externalId = findValue(row, ['EAN/UPC', 'externalId', 'EANUPC', 'EAN']);
      const modelNumber = findValue(row, ['Model #', 'modelNumber', 'ModelNumber', 'Model']);
      const productDescription = findValue(row, ['Product Description', 'productDescription', 'ProductDescription', 'Description']);
      const replenishmentStatus = findValue(row, ['Replenishment Status', 'replenishmentStatus', 'ReplenishmentStatus', 'Status']);
      const effectiveDateRaw = findValue(row, ['Proposed Effective Date (dd/MM/yyyy)', 'proposedEffectiveDate', 'ProposedEffectiveDate', 'EffectiveDate']);
      const proposedEffectiveDate = parseDateDDMMYYYY(effectiveDateRaw);
      const currentCost = parseNumber(findValue(row, ['Current Cost', 'currentCost', 'CurrentCost']));
      const costPrice = parseNumber(findValue(row, ['Cost', 'costPrice', 'CostPrice']));
      const currentCostCurrency = findValue(row, ['Current Cost Currency', 'currentCostCurrency', 'CurrentCostCurrency']);
      const costCurrency = findValue(row, ['Cost Currency', 'costCurrency', 'CostCurrency']);

      if (!vendorCode) {
        errors.push({ row: rowNum, field: 'vendorCode', message: 'Vendor code is required' });
        continue;
      }
      if (!asinCode) {
        errors.push({ row: rowNum, field: 'asinCode', message: 'ASIN is required' });
        continue;
      }
      if (costPrice === null || Number.isNaN(costPrice)) {
        errors.push({ row: rowNum, field: 'costPrice', message: 'Cost is required and must be numeric' });
        continue;
      }
      if (Number.isNaN(currentCost)) {
        errors.push({ row: rowNum, field: 'currentCost', message: 'Current Cost must be numeric' });
        continue;
      }
      if (effectiveDateRaw && !proposedEffectiveDate) {
        errors.push({ row: rowNum, field: 'proposedEffectiveDate', message: 'Date must be a valid DD/MM/YYYY date' });
        continue;
      }
      const invalidCurrency = [currentCostCurrency, costCurrency].some(currency => currency && !/^[A-Za-z]{3}$/.test(currency.trim()));
      if (invalidCurrency) {
        errors.push({ row: rowNum, field: 'currency', message: 'Currency must be a three-letter ISO code' });
        continue;
      }

      // Validate ASIN exists
      const asinCheck = await pool.request()
        .input('asin', sql.VarChar, asinCode)
        .query('SELECT AsinCode FROM Asins WHERE AsinCode = @asin');
      if (asinCheck.recordset.length === 0) {
        errors.push({ row: rowNum, field: 'asinCode', message: `ASIN ${asinCode} not found in catalog` });
        continue;
      }

      // Note: We don't validate vendor code here because we don't know PO vs DF type yet
      // The user must specify codeType during confirm step, or we infer from vendor code registry

      validRows.push({
        rowNumber: rowNum,
        vendorCode: vendorCode.toUpperCase(),
        asinCode,
        externalId,
        modelNumber,
        productDescription,
        replenishmentStatus,
        proposedEffectiveDate,
        currentCost,
        costPrice,
        currentCostCurrency: currentCostCurrency?.toUpperCase() || null,
        costCurrency: costCurrency?.toUpperCase() || null
      });
    } catch (e) {
      errors.push({ row: rowNum, field: 'general', message: e.message });
    }
  }

  await updateUploadBatch(batchId, {
    status: 'PREVIEW',
    processedRows: validRows.length,
    skippedRows: errors.length,
    errorRows: errors.length,
    errorDetails: errors,
    previewData: { validRows }
  }, pool);

  return {
    batchId,
    totalRows: dataRows.length,
    validRows: validRows.length,
    invalidRows: errors.length,
    errors: errors.slice(0, 50),
    sampleValidRows: validRows.slice(0, 10),
    validRows
  };
}

/**
 * CONFIRM SALE COST IMPORT
 * Requires codeType for each vendor code (PO or DF) - but for sale cost sheet, we don't have PO/DF
 * This is for the accounting panel sheet which doesn't have PO/DF distinction
 */
async function confirmSaleCostImport(batchId, userId, pool) {
  return importSaleCostFromFile(null, userId, pool, batchId);
}

async function confirmPoDfCostImport(batchId, codeType, userId, pool) {
  return importPoDfCostFromFile(null, codeType, userId, pool, batchId);
}

/**
 * Full import with file re-processing (for when we don't store preview data)
 */
async function importSaleCostFromFile(filePath, userId, pool, existingBatchId = null) {
  let preview;
  let batch;
  if (existingBatchId) {
    batch = await getUploadBatch(existingBatchId, pool);
    if (!batch || batch.BatchType !== 'SALE_COST') throw new Error('Sale cost preview batch not found');
    if (batch.UploadedBy && batch.UploadedBy !== userId) throw new Error('You cannot confirm another user’s upload');
    if (batch.Status !== 'PREVIEW') throw new Error('Batch is not in preview state');
    const staged = JSON.parse(batch.PreviewData || '{}');
    preview = { batchId: batch.Id, validRows: staged.validRows || [], invalidRows: batch.ErrorRows || 0, errors: JSON.parse(batch.ErrorDetails || '[]') };
  } else {
    preview = await previewSaleCostSheet(filePath, userId, pool);
    batch = await getUploadBatch(preview.batchId, pool);
  }
  const batchId = preview.batchId;

  if (preview.validRows === 0) {
    await updateUploadBatch(batchId, { status: 'FAILED', errorDetails: preview.errors }, pool);
    return { success: false, ...preview };
  }

  await claimPreviewBatch(batchId, 'SALE_COST', userId, pool);

  // Process valid rows
  let created = 0;
  let updated = 0;
  let masterSkusCreated = 0;
  const errors = [];

  for (const row of preview.validRows) {
    try {
      // Find or create Master SKU
      const productData = {
        productName: row.productName,
        brand: row.brand,
        category: row.category,
        type: row.type,
        hsnCode: row.hsnCode,
        color: row.color,
        weight: row.weight,
        weightUnit: row.weightUnit,
        dimensions: row.dimensions
      };

      const masterSkuResult = await masterSkuService.findOrCreateMasterSku(row.masterSku, productData, pool);
      if (masterSkuResult.created) masterSkusCreated++;

      // Upsert SaleCostData
      const existing = await pool.request()
        .input('masterSkuId', sql.VarChar, masterSkuResult.id)
        .input('asinCode', sql.VarChar, row.asinCode)
        .input('batchId', sql.VarChar, batchId)
        .query('SELECT Id FROM SaleCostData WHERE MasterSkuId = @masterSkuId AND (AsinCode = @asinCode OR (@asinCode IS NULL AND AsinCode IS NULL)) AND UploadBatchId = @batchId');

      const saleCostId = generateId();
      if (existing.recordset.length > 0) {
        await pool.request()
          .input('id', sql.VarChar, existing.recordset[0].Id)
          .input('sellerName', sql.NVarChar, row.sellerName)
          .input('sellerSku', sql.VarChar, row.sellerSku)
          .input('mrpPrice', sql.Decimal(18,2), row.mrpPrice)
          .input('channelPrice', sql.Decimal(18,2), row.channelPrice)
          .input('purchaseMarginPct', sql.Decimal(8,4), row.purchaseMarginPct)
          .input('purchaseCost', sql.Decimal(18,2), row.purchaseCost)
          .input('purchaseTaxPct', sql.Decimal(8,4), row.purchaseTaxPct)
          .input('purchaseTaxAmt', sql.Decimal(18,2), row.purchaseTaxAmt)
          .input('finalPurchaseCost', sql.Decimal(18,2), row.finalPurchaseCost)
          .input('saleMarginPct', sql.Decimal(8,4), row.saleMarginPct)
          .input('saleCost', sql.Decimal(18,2), row.saleCost)
          .input('saleTaxPct', sql.Decimal(8,4), row.saleTaxPct)
          .input('saleTaxAmt', sql.Decimal(18,2), row.saleTaxAmt)
          .input('finalSaleCost', sql.Decimal(18,2), row.finalSaleCost)
          .input('sourceFileName', sql.NVarChar, batch.FileName)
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
          .input('id', sql.VarChar, saleCostId)
          .input('masterSkuId', sql.VarChar, masterSkuResult.id)
          .input('asinCode', sql.VarChar, row.asinCode)
          .input('sellerName', sql.NVarChar, row.sellerName)
          .input('sellerSku', sql.VarChar, row.sellerSku)
          .input('mrpPrice', sql.Decimal(18,2), row.mrpPrice)
          .input('channelPrice', sql.Decimal(18,2), row.channelPrice)
          .input('purchaseMarginPct', sql.Decimal(8,4), row.purchaseMarginPct)
          .input('purchaseCost', sql.Decimal(18,2), row.purchaseCost)
          .input('purchaseTaxPct', sql.Decimal(8,4), row.purchaseTaxPct)
          .input('purchaseTaxAmt', sql.Decimal(18,2), row.purchaseTaxAmt)
          .input('finalPurchaseCost', sql.Decimal(18,2), row.finalPurchaseCost)
          .input('saleMarginPct', sql.Decimal(8,4), row.saleMarginPct)
          .input('saleCost', sql.Decimal(18,2), row.saleCost)
          .input('saleTaxPct', sql.Decimal(8,4), row.saleTaxPct)
          .input('saleTaxAmt', sql.Decimal(18,2), row.saleTaxAmt)
          .input('finalSaleCost', sql.Decimal(18,2), row.finalSaleCost)
          .input('batchId', sql.VarChar, batchId)
          .input('sourceFileName', sql.NVarChar, batch.FileName)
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
      errors.push({ row: row.rowNumber, error: e.message });
    }
  }

  await updateUploadBatch(batchId, {
    status: errors.length > 0 || preview.invalidRows > 0 ? 'PARTIAL' : 'COMPLETED',
    processedRows: created + updated,
    skippedRows: preview.invalidRows + errors.length,
    errorRows: preview.invalidRows + errors.length,
    errorDetails: [...preview.errors, ...errors],
    completedAt: new Date()
  }, pool);

  await SystemLogService.log({
    type: 'IMPORT',
    entityType: 'SALE_COST_DATA',
    user: userId,
    description: `Imported sale cost data from ${batch.FileName}`,
    metadata: { batchId, created, updated, masterSkusCreated, errors: errors.length }
  });

  return { success: true, batchId, created, updated, masterSkusCreated, errors: errors.length };
}

async function importPoDfCostFromFile(filePath, codeType, userId, pool, existingBatchId = null) {
  let preview;
  let batch;
  if (existingBatchId) {
    batch = await getUploadBatch(existingBatchId, pool);
    if (!batch || batch.BatchType !== 'PO_DF_COST') throw new Error('PO/DF preview batch not found');
    if (batch.UploadedBy && batch.UploadedBy !== userId) throw new Error('You cannot confirm another user’s upload');
    if (batch.Status !== 'PREVIEW') throw new Error('Batch is not in preview state');
    const staged = JSON.parse(batch.PreviewData || '{}');
    preview = { batchId: batch.Id, validRows: staged.validRows || [], invalidRows: batch.ErrorRows || 0, errors: JSON.parse(batch.ErrorDetails || '[]') };
  } else {
    preview = await previewPoDfCostSheet(filePath, userId, pool);
    batch = await getUploadBatch(preview.batchId, pool);
  }
  const batchId = preview.batchId;

  if (preview.validRows === 0) {
    await updateUploadBatch(batchId, { status: 'FAILED', errorDetails: preview.errors }, pool);
    return { success: false, ...preview };
  }

  const type = String(codeType || '').toUpperCase();
  if (type && !['PO', 'DF'].includes(type)) throw new Error('codeType must be PO or DF');
  await claimPreviewBatch(batchId, 'PO_DF_COST', userId, pool);
  let created = 0;
  let updated = 0;
  const errors = [];

  for (const row of preview.validRows) {
    try {
      // Validate vendor code for this type
      let rowType = type;
      if (!rowType) {
        const po = await vendorCodeService.validateVendorCode(row.vendorCode, 'PO', pool);
        const df = await vendorCodeService.validateVendorCode(row.vendorCode, 'DF', pool);
        if (po.valid === df.valid) {
          errors.push({ row: row.rowNumber, error: po.valid ? 'Vendor code is registered for both PO and DF; choose a code type' : 'Vendor code not registered for PO/DF' });
          continue;
        }
        rowType = po.valid ? 'PO' : 'DF';
      }
      const vendorValidation = await vendorCodeService.validateVendorCode(row.vendorCode, rowType, pool);
      if (!vendorValidation.valid) { errors.push({ row: row.rowNumber, error: vendorValidation.error }); continue; }

      // Upsert PoDfCostData (unique: VendorCodeId + AsinCode + CodeType + UploadBatchId)
      const existing = await pool.request()
        .input('vendorCodeId', sql.VarChar, vendorValidation.vendor.Id)
        .input('asinCode', sql.VarChar, row.asinCode)
        .input('codeType', sql.NVarChar, rowType)
        .input('batchId', sql.VarChar, batchId)
        .query('SELECT Id FROM PoDfCostData WHERE VendorCodeId = @vendorCodeId AND AsinCode = @asinCode AND CodeType = @codeType AND UploadBatchId = @batchId');

      const poDfId = generateId();
      if (existing.recordset.length > 0) {
        await pool.request()
          .input('id', sql.VarChar, existing.recordset[0].Id)
          .input('externalId', sql.NVarChar, row.externalId)
          .input('modelNumber', sql.NVarChar, row.modelNumber)
          .input('productDescription', sql.NVarChar, row.productDescription)
          .input('replenishmentStatus', sql.NVarChar, row.replenishmentStatus)
          .input('proposedEffectiveDate', sql.Date, row.proposedEffectiveDate)
          .input('currentCost', sql.Decimal(18,4), row.currentCost)
          .input('costPrice', sql.Decimal(18,4), row.costPrice)
          .input('currentCostCurrency', sql.Char(3), row.currentCostCurrency)
          .input('costCurrency', sql.Char(3), row.costCurrency)
          .input('sourceFileName', sql.NVarChar, batch.FileName)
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
          .input('id', sql.VarChar, poDfId)
          .input('vendorCodeId', sql.VarChar, vendorValidation.vendor.Id)
          .input('asinCode', sql.VarChar, row.asinCode)
          .input('externalId', sql.NVarChar, row.externalId)
          .input('modelNumber', sql.NVarChar, row.modelNumber)
          .input('productDescription', sql.NVarChar, row.productDescription)
          .input('replenishmentStatus', sql.NVarChar, row.replenishmentStatus)
          .input('proposedEffectiveDate', sql.Date, row.proposedEffectiveDate)
          .input('currentCost', sql.Decimal(18,4), row.currentCost)
          .input('costPrice', sql.Decimal(18,4), row.costPrice)
          .input('currentCostCurrency', sql.Char(3), row.currentCostCurrency)
          .input('costCurrency', sql.Char(3), row.costCurrency)
          .input('codeType', sql.NVarChar, rowType)
          .input('batchId', sql.VarChar, batchId)
          .input('sourceFileName', sql.NVarChar, batch.FileName)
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
      errors.push({ row: row.rowNumber, error: e.message });
    }
  }

  await updateUploadBatch(batchId, {
    status: errors.length > 0 || preview.invalidRows > 0 ? 'PARTIAL' : 'COMPLETED',
    processedRows: created + updated,
    skippedRows: preview.invalidRows + errors.length,
    errorRows: preview.invalidRows + errors.length,
    errorDetails: [...preview.errors, ...errors],
    completedAt: new Date()
  }, pool);

  await SystemLogService.log({
    type: 'IMPORT',
    entityType: 'PO_DF_COST_DATA',
    user: userId,
    description: `Imported ${type} cost data from ${batch.FileName}`,
    metadata: { batchId, codeType: type, created, updated, errors: errors.length }
  });

  return { success: true, batchId, codeType: type, created, updated, errors: errors.length };
}

module.exports = {
  previewSaleCostSheet,
  previewPoDfCostSheet,
  confirmSaleCostImport,
  confirmPoDfCostImport,
  importSaleCostFromFile,
  importPoDfCostFromFile,
  getUploadBatch,
  createUploadBatch,
  updateUploadBatch
};