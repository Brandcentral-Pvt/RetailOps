'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');
const multer = require('multer');
const XLSX = require('xlsx');
const { sql, getPool } = require('../database/db');
const logger = require('../utils/logger');
const { notFound, forbidden } = require('../services/saleCostErrors');
const SystemLogService = require('../services/SystemLogService');

const masterSkuService = require('../services/masterSkuService');
const vendorCodeService = require('../services/vendorCodeService');
const saleCostMarginService = require('../services/saleCostMarginService');
const poDfCostService = require('../services/poDfCostService');
const saleCostImportService = require('../services/saleCostImportService');
const marginRuleService = require('../services/marginRuleService');
const taxSlabService = require('../services/taxSlabService');
const {
  resolveSaleCostScope,
  assertSellerAllowed,
  assertAsinAllowed,
  assertPoDfAllowed,
  assertMasterSkuAllowed,
  assertVendorCodeAllowed,
} = require('../services/saleCostScope');

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// Multer configuration for file uploads
const uploadStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, os.tmpdir()),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ['.xlsx', '.xls', '.csv'].includes(ext) ? ext : '';
    cb(null, `retailops-salecost-${randomUUID()}${safeExt}`);
  }
});

const fileFilter = (req, file, cb) => {
  const ext = (file.originalname || '').toLowerCase();
  if (ext.endsWith('.xlsx') || ext.endsWith('.xls') || ext.endsWith('.csv')) {
    cb(null, true);
  } else {
    const err = new Error('Only Excel (.xlsx, .xls) and CSV files are accepted');
    err.code = 'UNSUPPORTED_FILE_TYPE';
    cb(err, false);
  }
};

const upload = multer({
  storage: uploadStorage,
  fileFilter,
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
});

/** Multipart middleware for the single "file" field of the upload endpoints. */
exports.receiveFile = (req, res, next) => {
  upload.single('file')(req, res, err => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ success: false, code: 'file_too_large', message: 'File exceeds 20 MB. Split the file and upload it in parts.' });
      }
      const message = err.code === 'UNSUPPORTED_FILE_TYPE' ? err.message : 'Invalid file upload';
      return res.status(400).json({ success: false, code: 'invalid_upload', message });
    }
    if (!req.file) return res.status(400).json({ success: false, code: 'file_required', message: 'No file received' });
    res.on('close', () => removeUpload(req));
    next();
  });
};

const removeUpload = req => {
  if (req.file?.path) fs.promises.unlink(req.file.path).catch(() => {});
};

function cleanupTempFile(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Best-effort cleanup
  }
}

const EXPORT_LIMIT = 100000;

function sendWorkbook(res, rows, sheetName, filePrefix) {
  const sheet = rows.length > 0
    ? XLSX.utils.json_to_sheet(rows)
    : XLSX.utils.aoa_to_sheet([['No records match the selected filters']]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, sheetName);
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  const date = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${filePrefix}-${date}.xlsx"`);
  res.setHeader('X-Row-Count', String(rows.length));
  if (rows.length >= EXPORT_LIMIT) res.setHeader('X-Export-Truncated', 'true');
  res.send(buffer);
}

/* -------------------------------------------------------------- wrapper */

const handle = (name, fn) => async (req, res) => {
  try {
    const pool = await getPool();
    await fn(req, res, pool);
  } catch (error) {
    const status = error.status && error.status < 500 ? error.status : 500;
    if (status === 500) {
      logger.error(`[SaleCostMargin] ${name} failed`, { error: error.message, stack: error.stack });
    }
    if (!res.headersSent) {
      res.status(status).json({
        success: false,
        code: status === 500 ? 'internal_error' : error.code,
        message: status === 500 ? 'Something went wrong while processing this request.' : error.message,
        ...(status !== 500 && error.details ? { details: error.details } : {}),
      });
    }
  } finally {
    removeUpload(req);
  }
};

const query = req => req.validatedQuery || {};
const uploadInfo = req => ({ filePath: req.file.path, fileName: req.file.originalname, userId: req.userId });
const scopeOf = req => resolveSaleCostScope(req.user);
const hasPerm = (req, name) => {
  const perms = Array.isArray(req.user?.permissions) ? req.user.permissions : [];
  return perms.includes('*') || perms.includes(name);
};
const canViewSaleCost = req => hasPerm(req, 'sale_cost_margin_view');
const canViewPoDf = req => hasPerm(req, 'po_df_cost_view');
const canAccessVendorCodes = req => hasPerm(req, 'vendor_codes_view') || canViewPoDf(req);
const canViewBatchType = (req, batchType) => (
  batchType === saleCostImportService.BATCH_TYPES.SALE_COST
    ? hasPerm(req, 'sale_cost_margin_view') || hasPerm(req, 'sale_cost_margin_import')
    : hasPerm(req, 'po_df_cost_view') || hasPerm(req, 'po_df_cost_import')
);
const canImportBatchType = (req, batchType) => (
  batchType === saleCostImportService.BATCH_TYPES.SALE_COST
    ? hasPerm(req, 'sale_cost_margin_import')
    : hasPerm(req, 'po_df_cost_import')
);

/* -------------------------------------------------------------- master SKUs */

exports.listMasterSkus = handle('listMasterSkus', async (req, res, pool) => {
  res.json({ success: true, ...(await masterSkuService.listMasterSkus(query(req), pool, scopeOf(req))) });
});

exports.getMasterSku = handle('getMasterSku', async (req, res, pool) => {
  const scope = scopeOf(req);
  const masterSku = await masterSkuService.getMasterSkuById(req.params.id, pool);
  if (!masterSku) throw notFound('Master SKU not found');
  await assertMasterSkuAllowed(scope, req.params.id, pool);
  res.json({ success: true, data: masterSku });
});

exports.getMasterSkuMapping = handle('getMasterSkuMapping', async (req, res, pool) => {
  const scope = scopeOf(req);
  const masterSku = await masterSkuService.getMasterSkuById(req.params.id, pool);
  if (!masterSku) throw notFound('Master SKU not found');
  await assertMasterSkuAllowed(scope, req.params.id, pool);
  const includeSaleCost = canViewSaleCost(req);
  const includePoDf = canViewPoDf(req);
  const rawMappings = await saleCostMarginService.getMasterSkuMapping(req.params.id, pool, scope);
  const mappings = rawMappings.map(row => ({
    saleCostId: row.saleCostId,
    asinCode: row.asinCode,
    sellerName: row.sellerName,
    sellerSku: row.sellerSku,
    uploadedAt: row.uploadedAt,
    asinTitle: row.asinTitle,
    ...(includeSaleCost ? {
      mrpPrice: row.mrpPrice,
      channelPrice: row.channelPrice,
      finalPurchaseCost: row.finalPurchaseCost,
      finalSaleCost: row.finalSaleCost,
      saleMarginPct: row.saleMarginPct,
    } : {}),
    ...(includePoDf ? {
      poVendorCode: row.poVendorCode,
      poCostPrice: row.poCostPrice,
      dfVendorCode: row.dfVendorCode,
      dfCostPrice: row.dfCostPrice,
    } : {}),
  }));
  res.json({ success: true, data: { masterSku, mappings } });
});

exports.listSellerCodes = handle('listSellerCodes', async (req, res, pool) => {
  const data = await saleCostMarginService.listSellerCodes(pool, scopeOf(req));
  res.json({ success: true, data });
});

exports.listSellersWithCodes = handle('listSellersWithCodes', async (req, res, pool) => {
  const includeCodes = canAccessVendorCodes(req);
  const rows = await saleCostMarginService.listSellersWithCodes(pool, scopeOf(req));
  const data = includeCodes
    ? rows
    : rows.map(({ id, name, sellerId, marketplace, isActive }) => ({ id, name, sellerId, marketplace, isActive }));
  res.json({ success: true, data });
});

exports.createMasterSku = handle('createMasterSku', async (req, res, pool) => {
  const scope = scopeOf(req);
  if (!scope.isGlobal) throw forbidden('Only Super Admin, Operations Manager, or Supervisor can create unlinked Master SKUs.');
  const result = await masterSkuService.createMasterSku(req.body, req.userId, pool);
  await SystemLogService.log({
    type: 'CREATE',
    entityType: 'MASTER_SKU',
    entityId: result.id,
    user: req.userId,
    description: `Created Master SKU: ${result.masterSku}`,
  });
  res.status(201).json({ success: true, data: result });
});

exports.updateMasterSku = handle('updateMasterSku', async (req, res, pool) => {
  await assertMasterSkuAllowed(scopeOf(req), req.params.id, pool);
  res.json({ success: true, data: await masterSkuService.updateMasterSku(req.params.id, req.body, req.userId, pool) });
});

exports.deleteMasterSku = handle('deleteMasterSku', async (req, res, pool) => {
  await assertMasterSkuAllowed(scopeOf(req), req.params.id, pool);
  await masterSkuService.deleteMasterSku(req.params.id, req.userId, pool);
  res.json({ success: true });
});

exports.getMasterSkuBrands = handle('getMasterSkuBrands', async (req, res, pool) => {
  res.json({ success: true, data: await masterSkuService.getAllBrands(pool, scopeOf(req)) });
});

exports.getMasterSkuCategories = handle('getMasterSkuCategories', async (req, res, pool) => {
  res.json({ success: true, data: await masterSkuService.getAllCategories(pool, scopeOf(req)) });
});

exports.exportMasterSkus = handle('exportMasterSkus', async (req, res, pool) => {
  const rows = await masterSkuService.exportMasterSkus(query(req), pool, scopeOf(req));
  return sendWorkbook(res, rows, 'Master SKUs', 'master-skus');
});

/* ------------------------------------------------------------- vendor codes */

exports.listVendorCodes = handle('listVendorCodes', async (req, res, pool) => {
  res.json({ success: true, ...(await vendorCodeService.listVendorCodes(query(req), pool, scopeOf(req))) });
});

exports.getVendorCode = handle('getVendorCode', async (req, res, pool) => {
  const vendorCode = await vendorCodeService.getVendorCodeById(req.params.id, pool);
  if (!vendorCode) throw notFound('Vendor code not found');
  await assertVendorCodeAllowed(scopeOf(req), vendorCode.vendorCode, pool);
  res.json({ success: true, data: vendorCode });
});

exports.getVendorCodesByType = handle('getVendorCodesByType', async (req, res, pool) => {
  res.json({ success: true, data: await vendorCodeService.getVendorCodesByType(pool, scopeOf(req)) });
});

exports.createVendorCode = handle('createVendorCode', async (req, res, pool) => {
  const scope = scopeOf(req);
  if (!scope.isGlobal) {
    assertSellerAllowed(scope, req.body?.sellerId);
  }
  const result = await vendorCodeService.createVendorCode(req.body, req.userId, pool);
  res.status(201).json({ success: true, data: result });
});

exports.bulkImportVendorCodes = handle('bulkImportVendorCodes', async (req, res, pool) => {
  const scope = scopeOf(req);
  if (!scope.isGlobal) throw forbidden('Only Super Admin, Operations Manager, or Supervisor can bulk import vendor codes.');
  const result = await vendorCodeService.bulkImportVendorCodes(req.file.path, req.userId, pool);
  cleanupTempFile(req.file.path);
  await SystemLogService.log({
    type: 'IMPORT',
    entityType: 'VENDOR_CODES',
    user: req.userId,
    description: `Bulk imported vendor codes: ${result.created} created, ${result.updated} updated`,
    metadata: result,
  });
  res.json({ success: true, ...result });
});

exports.updateVendorCode = handle('updateVendorCode', async (req, res, pool) => {
  const existing = await vendorCodeService.getVendorCodeById(req.params.id, pool);
  if (!existing) throw notFound('Vendor code not found');
  await assertVendorCodeAllowed(scopeOf(req), existing.vendorCode, pool);
  res.json({ success: true, data: await vendorCodeService.updateVendorCode(req.params.id, req.body, req.userId, pool) });
});

exports.deleteVendorCode = handle('deleteVendorCode', async (req, res, pool) => {
  const existing = await vendorCodeService.getVendorCodeById(req.params.id, pool);
  if (!existing) throw notFound('Vendor code not found');
  await assertVendorCodeAllowed(scopeOf(req), existing.vendorCode, pool);
  await vendorCodeService.deleteVendorCode(req.params.id, req.userId, pool);
  res.json({ success: true });
});

exports.exportVendorCodes = handle('exportVendorCodes', async (req, res, pool) => {
  const rows = await vendorCodeService.exportVendorCodes(query(req), pool, scopeOf(req));
  return sendWorkbook(res, rows, 'Vendor Codes', 'vendor-codes');
});

/* ---------------------------------------------------------------- sale cost */

exports.querySaleCostData = handle('querySaleCostData', async (req, res, pool) => {
  res.json({ success: true, ...(await saleCostMarginService.querySaleCostData(query(req), pool, scopeOf(req))) });
});

exports.getSaleCost = handle('getSaleCost', async (req, res, pool) => {
  const record = await saleCostMarginService.getSaleCostById(req.params.id, pool);
  if (!record) throw notFound('Sale cost record not found');
  await assertAsinAllowed(scopeOf(req), record.asinCode, pool);
  res.json({ success: true, data: record });
});

exports.updateSaleCost = handle('updateSaleCost', async (req, res, pool) => {
  const existing = await saleCostMarginService.getSaleCostById(req.params.id, pool);
  if (!existing) throw notFound('Sale cost record not found');
  await assertAsinAllowed(scopeOf(req), existing.asinCode, pool);
  const updated = await saleCostMarginService.updateSaleCost(req.params.id, req.body, pool);
  await SystemLogService.log({
    type: 'UPDATE',
    entityType: 'SALE_COST_DATA',
    entityId: req.params.id,
    user: req.userId,
    description: `Updated sale cost record: ${updated.masterSku || req.params.id}`,
    metadata: { changes: req.body },
  });
  res.json({ success: true, data: updated });
});

exports.deleteSaleCost = handle('deleteSaleCost', async (req, res, pool) => {
  const existing = await saleCostMarginService.getSaleCostById(req.params.id, pool);
  if (!existing) throw notFound('Sale cost record not found');
  await assertAsinAllowed(scopeOf(req), existing.asinCode, pool);
  await saleCostMarginService.deleteSaleCost(req.params.id, pool);
  await SystemLogService.log({
    type: 'DELETE',
    entityType: 'SALE_COST_DATA',
    entityId: req.params.id,
    user: req.userId,
    description: `Deleted sale cost record: ${req.params.id}`,
  });
  res.json({ success: true });
});

exports.exportSaleCostData = handle('exportSaleCostData', async (req, res, pool) => {
  sendWorkbook(res, await saleCostMarginService.exportSaleCostData(req.body, pool, scopeOf(req)), 'Sale Cost', 'sale-cost-data');
});

exports.previewSaleCostUpload = handle('previewSaleCostUpload', async (req, res, pool) => {
  res.json({ success: true, ...(await saleCostImportService.previewSaleCostSheet(uploadInfo(req), pool)) });
});

exports.confirmSaleCostImport = handle('confirmSaleCostImport', async (req, res, pool) => {
  const result = await saleCostImportService.confirmSaleCostImport({ batchId: req.body.batchId, userId: req.userId }, pool);
  res.json({ success: true, ...result });
});

/** One call: validate the sheet and import every valid row. */
exports.importSaleCost = handle('importSaleCost', async (req, res, pool) => {
  const preview = await saleCostImportService.previewSaleCostSheet(uploadInfo(req), pool);
  if (preview.preview.validRows === 0) {
    await saleCostImportService.cancelPreview(preview.batchId, req.userId, pool);
    return res.status(422).json({ success: false, code: 'no_valid_rows', message: 'No valid rows to import', preview: preview.preview });
  }
  const result = await saleCostImportService.confirmSaleCostImport({ batchId: preview.batchId, userId: req.userId }, pool);
  res.json({ success: true, ...result, errors: preview.preview.errors, warnings: preview.preview.warnings });
});

/* --------------------------------------------------------------- PO/DF cost */

exports.queryPoDfCostData = handle('queryPoDfCostData', async (req, res, pool) => {
  res.json({ success: true, ...(await poDfCostService.queryPoDfCostData(query(req), pool, scopeOf(req))) });
});

exports.getPoDfCost = handle('getPoDfCost', async (req, res, pool) => {
  const record = await poDfCostService.getPoDfCostById(req.params.id, pool);
  if (!record) throw notFound('PO/DF cost record not found');
  await assertPoDfAllowed(scopeOf(req), record.asinCode, record.vendorCode, pool);
  res.json({ success: true, data: record });
});

exports.getPoDfForAsin = handle('getPoDfForAsin', async (req, res, pool) => {
  res.json({ success: true, data: await poDfCostService.getPoDfForAsin(req.params.asinCode, pool, scopeOf(req)) });
});

exports.updatePoDfCost = handle('updatePoDfCost', async (req, res, pool) => {
  const existing = await poDfCostService.getPoDfCostById(req.params.id, pool);
  if (!existing) throw notFound('PO/DF cost record not found');
  await assertPoDfAllowed(scopeOf(req), existing.asinCode, existing.vendorCode, pool);
  const updated = await poDfCostService.updatePoDfCost(req.params.id, req.body, pool);
  await SystemLogService.log({
    type: 'UPDATE',
    entityType: 'PO_DF_COST_DATA',
    entityId: req.params.id,
    user: req.userId,
    description: `Updated PO/DF cost record: ${updated.asinCode || req.params.id} (${updated.codeType || ''})`,
    metadata: { changes: req.body },
  });
  res.json({ success: true, data: updated });
});

exports.deletePoDfCost = handle('deletePoDfCost', async (req, res, pool) => {
  const existing = await poDfCostService.getPoDfCostById(req.params.id, pool);
  if (!existing) throw notFound('PO/DF cost record not found');
  await assertPoDfAllowed(scopeOf(req), existing.asinCode, existing.vendorCode, pool);
  await poDfCostService.deletePoDfCost(req.params.id, pool);
  await SystemLogService.log({
    type: 'DELETE',
    entityType: 'PO_DF_COST_DATA',
    entityId: req.params.id,
    user: req.userId,
    description: `Deleted PO/DF cost record: ${req.params.id}`,
  });
  res.json({ success: true });
});

exports.exportPoDfCostData = handle('exportPoDfCostData', async (req, res, pool) => {
  sendWorkbook(res, await poDfCostService.exportPoDfCostData(req.body, pool, scopeOf(req)), 'PO-DF Cost', 'po-df-cost-data');
});

exports.previewPoDfCostUpload = handle('previewPoDfCostUpload', async (req, res, pool) => {
  const preview = await saleCostImportService.previewPoDfCostSheet({ ...uploadInfo(req), codeType: req.body.codeType }, pool);
  res.json({ success: true, ...preview });
});

exports.confirmPoDfCostImport = handle('confirmPoDfCostImport', async (req, res, pool) => {
  const result = await saleCostImportService.confirmPoDfCostImport({ batchId: req.body.batchId, userId: req.userId }, pool);
  res.json({ success: true, ...result });
});

/** One call: validate the sheet and import every valid row. */
exports.importPoDfCost = handle('importPoDfCost', async (req, res, pool) => {
  const preview = await saleCostImportService.previewPoDfCostSheet({ ...uploadInfo(req), codeType: req.body.codeType }, pool);
  if (preview.preview.validRows === 0) {
    await saleCostImportService.cancelPreview(preview.batchId, req.userId, pool);
    return res.status(422).json({ success: false, code: 'no_valid_rows', message: 'No valid rows to import', preview: preview.preview });
  }
  const result = await saleCostImportService.confirmPoDfCostImport({ batchId: preview.batchId, userId: req.userId }, pool);
  res.json({ success: true, ...result, errors: preview.preview.errors, warnings: preview.preview.warnings });
});

exports.getPoDfComparison = handle('getPoDfComparison', async (req, res, pool) => {
  const { asinCodes, ...filters } = query(req);
  const list = asinCodes ? asinCodes.split(',').map(code => code.trim()).filter(Boolean) : [];
  res.json({ success: true, data: await poDfCostService.getPoDfComparison({ ...filters, asinCodes: list }, pool, scopeOf(req)) });
});

exports.getPoDfAnalytics = handle('getPoDfAnalytics', async (req, res, pool) => {
  res.json({ success: true, data: await poDfCostService.getPoDfAnalytics(query(req), pool, scopeOf(req)) });
});

exports.getAsinsWithBothPoAndDf = handle('getAsinsWithBothPoAndDf', async (req, res, pool) => {
  res.json({ success: true, data: await poDfCostService.getAsinsWithBothPoAndDf(pool, scopeOf(req)) });
});

exports.getMarginAnalysis = handle('getMarginAnalysis', async (req, res, pool) => {
  res.json({ success: true, data: await saleCostMarginService.getMarginAnalysis(query(req), pool, scopeOf(req)) });
});

exports.getMasterSkuProfitability = handle('getMasterSkuProfitability', async (req, res, pool) => {
  res.json({ success: true, data: await saleCostMarginService.getMasterSkuProfitability(query(req), pool, scopeOf(req)) });
});

exports.getCompleteMappedView = handle('getCompleteMappedView', async (req, res, pool) => {
  res.json({ success: true, ...(await saleCostMarginService.getCompleteMappedView(query(req), pool, scopeOf(req))) });
});

exports.exportCompleteMappedView = handle('exportCompleteMappedView', async (req, res, pool) => {
  const rows = await saleCostMarginService.exportCompleteMappedView(req.body || {}, pool, scopeOf(req));
  sendWorkbook(res, rows, 'Complete Mapped View', 'complete-mapped-view');
});

/* ----------------------------------------------------------- upload batches */

const listBatches = batchType => handle('listUploadBatches', async (req, res, pool) => {
  const q = query(req);
  const scope = scopeOf(req);
  const effectiveType = batchType || q.batchType || null;
  if (effectiveType) {
    if (!canViewBatchType(req, effectiveType)) throw forbidden('Missing permission for this upload batch type');
    return res.json({ success: true, ...(await saleCostImportService.listUploadBatches({ ...q, batchType: effectiveType }, pool, scope)) });
  }
  const allowSale = canViewBatchType(req, saleCostImportService.BATCH_TYPES.SALE_COST);
  const allowPoDf = canViewBatchType(req, saleCostImportService.BATCH_TYPES.PO_DF_COST);
  const scopedType = allowSale && !allowPoDf
    ? saleCostImportService.BATCH_TYPES.SALE_COST
    : (!allowSale && allowPoDf ? saleCostImportService.BATCH_TYPES.PO_DF_COST : undefined);
  res.json({ success: true, ...(await saleCostImportService.listUploadBatches({ ...q, ...(scopedType ? { batchType: scopedType } : {}) }, pool, scope)) });
});

exports.listUploadBatches = listBatches(null);
exports.listSaleCostBatches = listBatches(saleCostImportService.BATCH_TYPES.SALE_COST);
exports.listPoDfBatches = listBatches(saleCostImportService.BATCH_TYPES.PO_DF_COST);

exports.getUploadBatch = handle('getUploadBatch', async (req, res, pool) => {
  const scope = scopeOf(req);
  const batch = await saleCostImportService.getUploadBatch(req.params.id, pool);
  if (!batch) throw notFound('Upload batch not found');
  if (!canViewBatchType(req, batch.batchType)) throw forbidden('Missing permission for this upload batch type');
  if (!scope.isGlobal && batch.uploadedBy !== scope.userId) throw forbidden('You do not have access to this upload batch.');
  res.json({ success: true, data: batch });
});

exports.cancelUploadPreview = handle('cancelUploadPreview', async (req, res, pool) => {
  const scope = scopeOf(req);
  const batch = await saleCostImportService.getUploadBatch(req.params.id, pool);
  if (!batch) throw notFound('Upload batch not found');
  if (!canImportBatchType(req, batch.batchType)) throw forbidden('Missing permission to cancel this upload batch type');
  if (!scope.isGlobal && batch.uploadedBy !== scope.userId) throw forbidden('You do not have access to this upload batch.');
  res.json({ success: true, ...(await saleCostImportService.cancelPreview(req.params.id, req.userId, pool)) });
});

/* ------------------------------------------------------------- margin rules */

exports.listMarginRules = handle('listMarginRules', async (req, res, pool) => {
  res.json({ success: true, ...(await marginRuleService.listMarginRules(query(req), pool, scopeOf(req))) });
});

exports.getMarginRule = handle('getMarginRule', async (req, res, pool) => {
  const rule = await marginRuleService.getMarginRuleById(req.params.id, pool);
  if (!rule) throw notFound('Margin rule not found');
  assertSellerAllowed(scopeOf(req), rule.sellerId);
  res.json({ success: true, data: rule });
});

exports.saveMarginStage = handle('saveMarginStage', async (req, res, pool) => {
  const scope = scopeOf(req);
  if (req.body.id) {
    const existing = await marginRuleService.getMarginRuleById(req.body.id, pool);
    if (!existing) throw notFound('Margin rule not found');
    assertSellerAllowed(scope, existing.sellerId);
  } else {
    assertSellerAllowed(scope, req.body.sellerId);
  }
  const isCreate = !req.body.id;
  const rule = await marginRuleService.saveMarginStage(req.body, req.userId, pool);
  res.status(isCreate ? 201 : 200).json({ success: true, data: rule });
});

exports.saveMarginTpRule = handle('saveMarginTpRule', async (req, res, pool) => {
  const scope = scopeOf(req);
  if (req.body.id) {
    const existing = await marginRuleService.getMarginRuleById(req.body.id, pool);
    if (!existing) throw notFound('Margin rule not found');
    assertSellerAllowed(scope, existing.sellerId);
  } else {
    assertSellerAllowed(scope, req.body.sellerId);
  }
  const isCreate = !req.body.id;
  const rule = await marginRuleService.saveTpRule(req.body, req.userId, pool);
  res.status(isCreate ? 201 : 200).json({ success: true, data: rule });
});

exports.submitMarginRule = handle('submitMarginRule', async (req, res, pool) => {
  const existing = await marginRuleService.getMarginRuleById(req.params.id, pool);
  if (!existing) throw notFound('Margin rule not found');
  assertSellerAllowed(scopeOf(req), existing.sellerId);
  const rule = await marginRuleService.submitMarginRule(req.params.id, req.body || {}, req.userId, pool);
  res.json({ success: true, data: rule });
});

exports.deleteMarginRule = handle('deleteMarginRule', async (req, res, pool) => {
  const existing = await marginRuleService.getMarginRuleById(req.params.id, pool);
  if (!existing) throw notFound('Margin rule not found');
  assertSellerAllowed(scopeOf(req), existing.sellerId);
  await marginRuleService.deleteMarginRule(req.params.id, req.userId, pool);
  res.json({ success: true });
});

exports.downloadMarginTemplate = handle('downloadMarginTemplate', async (req, res, pool) => {
  const buffer = await marginRuleService.generateMarginTemplate(pool);
  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader('Content-Disposition', 'attachment; filename="margin-rules-template.xlsx"');
  res.send(buffer);
});

exports.bulkImportMarginRules = handle('bulkImportMarginRules', async (req, res, pool) => {
  const scope = scopeOf(req);
  if (!scope.isGlobal) throw forbidden('Only Super Admin, Operations Manager, or Supervisor can bulk import margin rules.');
  const result = await marginRuleService.bulkImportMarginRules(req.file.path, req.userId, pool);
  cleanupTempFile(req.file.path);
  res.json({ success: true, ...result });
});

/* --------------------------------------------------------------- tax slabs */

exports.listTaxSlabs = handle('listTaxSlabs', async (req, res, pool) => {
  res.json({ success: true, ...(await taxSlabService.listTaxSlabs(query(req), pool)) });
});

exports.getTaxSlab = handle('getTaxSlab', async (req, res, pool) => {
  const slab = await taxSlabService.getTaxSlabById(req.params.id, pool);
  if (!slab) throw notFound('Tax slab not found');
  res.json({ success: true, data: slab });
});

exports.createTaxSlab = handle('createTaxSlab', async (req, res, pool) => {
  const slab = await taxSlabService.createTaxSlab(req.body, req.userId, pool);
  res.status(201).json({ success: true, data: slab });
});

exports.updateTaxSlab = handle('updateTaxSlab', async (req, res, pool) => {
  const slab = await taxSlabService.updateTaxSlab(req.params.id, req.body, req.userId, pool);
  res.json({ success: true, data: slab });
});

exports.deleteTaxSlab = handle('deleteTaxSlab', async (req, res, pool) => {
  await taxSlabService.deleteTaxSlab(req.params.id, req.userId, pool);
  res.json({ success: true });
});
