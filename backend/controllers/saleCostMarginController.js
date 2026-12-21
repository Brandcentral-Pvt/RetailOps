'use strict';

const multer = require('multer');
const XLSX = require('xlsx');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');
const { sql, getPool } = require('../database/db');
const masterSkuService = require('../services/masterSkuService');
const vendorCodeService = require('../services/vendorCodeService');
const saleCostMarginService = require('../services/saleCostMarginService');
const poDfCostService = require('../services/poDfCostService');
const saleCostImportService = require('../services/saleCostImportService');
const SystemLogService = require('../services/SystemLogService');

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
    cb(new Error('Only Excel (.xlsx, .xls) and CSV files are accepted'), false);
  }
};

const upload = multer({
  storage: uploadStorage,
  fileFilter,
  limits: { fileSize: 100 * 1024 * 1024 } // 100MB
});

const receiveFile = (req, res, next) => {
  req.setTimeout(900000);
  res.setTimeout(900000);
  upload.single('file')(req, res, err => {
    if (err) {
      const code = err.code === 'LIMIT_FILE_SIZE' ? 'file_too_large' : 'invalid_multipart';
      return res.status(code === 'file_too_large' ? 413 : 400).json({
        success: false,
        code,
        message: code === 'file_too_large' ? 'File exceeds 100 MB. Split the file.' : (err.message || 'Invalid file upload')
      });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, code: 'file_required', message: 'No file received' });
    }
    next();
  });
};

exports.receiveFile = receiveFile;

function cleanupTempFile(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Best-effort cleanup
  }
}

function sendWorkbook(res, rows, sheetName, filenamePrefix) {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows || []);
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const dateStamp = new Date().toISOString().split('T')[0];
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filenamePrefix}-${dateStamp}.xlsx"`);
  return res.send(buffer);
}

/**
 * ========== MASTER SKU ENDPOINTS ==========
 */

exports.listMasterSkus = async (req, res) => {
  try {
    const pool = await getPool();
    const {
      page = 1,
      limit,
      pageSize,
      search,
      brand,
      category,
      sortBy = 'CreatedAt',
      sortOrder = 'DESC'
    } = req.query;

    const result = await masterSkuService.listMasterSkus({
      page: parseInt(page, 10) || 1,
      limit: parseInt(limit || pageSize, 10) || 50,
      search,
      brand,
      category,
      sortBy,
      sortOrder
    }, pool);

    res.json({ success: true, ...result });
  } catch (error) {
    console.error('[SaleCostMargin] listMasterSkus error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getMasterSku = async (req, res) => {
  try {
    const pool = await getPool();
    const masterSku = await masterSkuService.getMasterSkuById(req.params.id, pool);
    if (!masterSku) return res.status(404).json({ success: false, message: 'Master SKU not found' });
    res.json({ success: true, data: masterSku });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.createMasterSku = async (req, res) => {
  try {
    const pool = await getPool();
    const body = req.body || {};
    const masterSku = body.masterSku || body.masterSkuCode;

    if (!masterSku) return res.status(400).json({ success: false, message: 'Master SKU is required' });

    const result = await masterSkuService.findOrCreateMasterSku(masterSku, {
      productName: body.productName ?? body.displayName,
      brand: body.brand,
      category: body.category,
      type: body.type,
      hsnCode: body.hsnCode,
      defaultMarketplace: body.defaultMarketplace,
      description: body.description,
      isActive: body.isActive,
      color: body.color,
      weight: body.weight,
      weightUnit: body.weightUnit,
      dimensions: body.dimensions
    }, pool);

    await SystemLogService.log({
      type: 'CREATE',
      entityType: 'MASTER_SKU',
      entityId: result.id,
      user: req.userId,
      description: `Created Master SKU: ${masterSku}`
    });

    const record = await masterSkuService.getMasterSkuById(result.id, pool);
    res.status(result.created ? 201 : 200).json({ success: true, data: record, created: result.created });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.updateMasterSku = async (req, res) => {
  try {
    const pool = await getPool();
    const result = await masterSkuService.updateMasterSku(req.params.id, req.body || {}, req.userId, pool);
    res.json({ success: true, data: result });
  } catch (error) {
    const status = error.message === 'Master SKU not found' ? 404 : 500;
    res.status(status).json({ success: false, message: error.message });
  }
};

exports.deleteMasterSku = async (req, res) => {
  try {
    const pool = await getPool();
    await masterSkuService.deleteMasterSku(req.params.id, req.userId, pool);
    res.json({ success: true });
  } catch (error) {
    const status = error.message === 'Master SKU not found'
      ? 404
      : (error.message.startsWith('Cannot delete:') ? 409 : 500);
    res.status(status).json({ success: false, message: error.message });
  }
};

exports.bulkImportMasterSkus = async (req, res) => {
  try {
    const pool = await getPool();
    const result = await masterSkuService.bulkImportMasterSkus(req.file.path, req.userId, pool);
    cleanupTempFile(req.file.path);
    res.json({ success: true, ...result });
  } catch (error) {
    cleanupTempFile(req.file?.path);
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.exportMasterSkus = async (req, res) => {
  try {
    const pool = await getPool();
    const filters = { ...(req.query || {}), ...(req.body || {}) };
    const rows = await masterSkuService.exportMasterSkus(filters, pool);
    return sendWorkbook(res, rows, 'Master SKUs', 'master-skus');
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getMasterSkuBrands = async (req, res) => {
  try {
    const pool = await getPool();
    const brands = await masterSkuService.getAllBrands(pool);
    res.json({ success: true, data: brands });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getMasterSkuCategories = async (req, res) => {
  try {
    const pool = await getPool();
    const categories = await masterSkuService.getAllCategories(pool);
    res.json({ success: true, data: categories });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * ========== VENDOR CODE ENDPOINTS ==========
 */

exports.listVendorCodes = async (req, res) => {
  try {
    const pool = await getPool();
    const {
      page = 1,
      limit,
      pageSize,
      codeType,
      isActive,
      search,
      sortBy = 'CreatedAt',
      sortOrder = 'DESC'
    } = req.query;

    const result = await vendorCodeService.listVendorCodes({
      page: parseInt(page, 10) || 1,
      limit: parseInt(limit || pageSize, 10) || 100,
      codeType,
      isActive: isActive !== undefined && isActive !== '' ? isActive === 'true' : undefined,
      search,
      sortBy,
      sortOrder
    }, pool);

    res.json({ success: true, ...result });
  } catch (error) {
    console.error('[SaleCostMargin] listVendorCodes error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getVendorCode = async (req, res) => {
  try {
    const pool = await getPool();
    const vendorCode = await vendorCodeService.getVendorCodeById(req.params.id, pool);
    if (!vendorCode) return res.status(404).json({ success: false, message: 'Vendor code not found' });
    res.json({ success: true, data: vendorCode });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.createVendorCode = async (req, res) => {
  try {
    const pool = await getPool();
    const { vendorCode, vendorName, description, codeType, isActive } = req.body || {};

    if (!vendorCode || !codeType) {
      return res.status(400).json({ success: false, message: 'VendorCode and CodeType (PO/DF) are required' });
    }

    const result = await vendorCodeService.createVendorCode({ vendorCode, vendorName, description, codeType, isActive }, req.userId, pool);
    res.status(201).json({ success: true, data: result });
  } catch (error) {
    const status = error.message.includes('already exists') ? 409 : 400;
    res.status(status).json({ success: false, message: error.message });
  }
};

exports.bulkImportVendorCodes = async (req, res) => {
  try {
    const pool = await getPool();
    const result = await vendorCodeService.bulkImportVendorCodes(req.file.path, req.userId, pool);
    cleanupTempFile(req.file.path);

    await SystemLogService.log({
      type: 'IMPORT',
      entityType: 'VENDOR_CODES',
      user: req.userId,
      description: `Bulk imported vendor codes: ${result.created} created, ${result.updated} updated`,
      metadata: result
    });

    res.json({ success: true, ...result });
  } catch (error) {
    cleanupTempFile(req.file?.path);
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.exportVendorCodes = async (req, res) => {
  try {
    const pool = await getPool();
    const filters = { ...(req.query || {}), ...(req.body || {}) };
    const rows = await vendorCodeService.exportVendorCodes({
      codeType: filters.codeType,
      isActive: filters.isActive !== undefined && filters.isActive !== '' ? String(filters.isActive) === 'true' : undefined,
      search: filters.search
    }, pool);
    return sendWorkbook(res, rows, 'Vendor Codes', 'vendor-codes');
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.updateVendorCode = async (req, res) => {
  try {
    const pool = await getPool();
    const result = await vendorCodeService.updateVendorCode(req.params.id, req.body || {}, req.userId, pool);
    res.json({ success: true, data: result });
  } catch (error) {
    const status = error.message === 'Vendor code not found' ? 404 : 500;
    res.status(status).json({ success: false, message: error.message });
  }
};

exports.deleteVendorCode = async (req, res) => {
  try {
    const pool = await getPool();
    await vendorCodeService.deleteVendorCode(req.params.id, req.userId, pool);
    res.json({ success: true });
  } catch (error) {
    const status = error.message === 'Vendor code not found'
      ? 404
      : (error.message.startsWith('Cannot delete:') ? 409 : 500);
    res.status(status).json({ success: false, message: error.message });
  }
};

exports.getVendorCodesByType = async (req, res) => {
  try {
    const pool = await getPool();
    const grouped = await vendorCodeService.getVendorCodesByType(pool);
    res.json({ success: true, data: grouped });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * ========== SALE COST DATA ENDPOINTS ==========
 */

exports.querySaleCostData = async (req, res) => {
  try {
    const pool = await getPool();
    const {
      page = 1,
      limit,
      pageSize,
      search,
      masterSku,
      masterSkuId,
      asinCode,
      sellerName,
      brand,
      category,
      batchId,
      dateFrom,
      startDate,
      dateTo,
      endDate,
      sortBy = 'CreatedAt',
      sortOrder = 'DESC'
    } = req.query;

    const result = await saleCostMarginService.querySaleCostData({
      page: parseInt(page, 10) || 1,
      limit: parseInt(limit || pageSize, 10) || 100,
      search,
      masterSku,
      masterSkuId,
      asinCode,
      sellerName,
      brand,
      category,
      batchId,
      dateFrom: dateFrom || startDate,
      dateTo: dateTo || endDate,
      sortBy,
      sortOrder
    }, pool);

    res.json({ success: true, ...result });
  } catch (error) {
    console.error('[SaleCostMargin] querySaleCostData error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getSaleCost = async (req, res) => {
  try {
    const pool = await getPool();
    const record = await saleCostMarginService.getSaleCostById(req.params.id, pool);
    if (!record) return res.status(404).json({ success: false, message: 'Record not found' });
    res.json({ success: true, data: record });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.updateSaleCost = async (req, res) => {
  try {
    const pool = await getPool();
    const record = await saleCostMarginService.updateSaleCost(req.params.id, req.body || {}, pool);
    if (!record) return res.status(404).json({ success: false, message: 'Record not found' });
    res.json({ success: true, data: record });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.deleteSaleCost = async (req, res) => {
  try {
    const pool = await getPool();
    const deleted = await saleCostMarginService.deleteSaleCost(req.params.id, pool);
    if (!deleted) return res.status(404).json({ success: false, message: 'Record not found' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.previewSaleCostUpload = async (req, res) => {
  try {
    const pool = await getPool();
    const preview = await saleCostImportService.previewSaleCostSheet(
      req.file.path,
      req.userId,
      pool,
      req.file.originalname
    );
    cleanupTempFile(req.file.path);
    res.json({ success: true, ...preview });
  } catch (error) {
    cleanupTempFile(req.file?.path);
    console.error('[SaleCostMargin] previewSaleCostUpload error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.importSaleCost = async (req, res) => {
  try {
    const pool = await getPool();
    const result = await saleCostImportService.importSaleCostFromFile(
      req.file.path,
      req.userId,
      pool,
      { originalFileName: req.file.originalname, batchId: req.body?.batchId || null }
    );
    cleanupTempFile(req.file.path);
    res.status(result.success ? 200 : 400).json(result);
  } catch (error) {
    cleanupTempFile(req.file?.path);
    console.error('[SaleCostMargin] importSaleCost error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getMarginAnalysis = async (req, res) => {
  try {
    const pool = await getPool();
    const { masterSku, masterSkuId, asinCode, sellerName, brand, category, dateFrom, startDate, dateTo, endDate } = req.query;

    const analysis = await saleCostMarginService.getMarginAnalysis({
      masterSku,
      masterSkuId,
      asinCode,
      sellerName,
      brand,
      category,
      dateFrom: dateFrom || startDate,
      dateTo: dateTo || endDate
    }, pool);

    res.json({ success: true, data: analysis });
  } catch (error) {
    console.error('[SaleCostMargin] getMarginAnalysis error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getMasterSkuProfitability = async (req, res) => {
  try {
    const pool = await getPool();
    const { masterSku, masterSkuId, asinCode, brand, category, dateFrom, startDate, dateTo, endDate } = req.query;

    const profitability = await saleCostMarginService.getMasterSkuProfitability({
      masterSku,
      masterSkuId,
      asinCode,
      brand,
      category,
      dateFrom: dateFrom || startDate,
      dateTo: dateTo || endDate
    }, pool);

    res.json({ success: true, data: profitability });
  } catch (error) {
    console.error('[SaleCostMargin] getMasterSkuProfitability error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.exportSaleCostData = async (req, res) => {
  try {
    const pool = await getPool();
    const filters = { ...(req.query || {}), ...(req.body || {}) };
    const rows = await saleCostMarginService.exportSaleCostData(filters, pool);
    return sendWorkbook(res, rows, 'Sale Cost Data', 'sale-cost-data');
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * ========== PO/DF COST DATA ENDPOINTS ==========
 */

exports.queryPoDfCostData = async (req, res) => {
  try {
    const pool = await getPool();
    const {
      page = 1,
      limit,
      pageSize,
      search,
      asinCode,
      vendorCode,
      vendorCodeId,
      codeType,
      replenishmentStatus,
      batchId,
      dateFrom,
      startDate,
      dateTo,
      endDate,
      sortBy = 'CreatedAt',
      sortOrder = 'DESC'
    } = req.query;

    const result = await poDfCostService.queryPoDfCostData({
      page: parseInt(page, 10) || 1,
      limit: parseInt(limit || pageSize, 10) || 100,
      search,
      asinCode,
      vendorCode,
      vendorCodeId,
      codeType,
      replenishmentStatus,
      batchId,
      dateFrom: dateFrom || startDate,
      dateTo: dateTo || endDate,
      sortBy,
      sortOrder
    }, pool);

    res.json({ success: true, ...result });
  } catch (error) {
    console.error('[SaleCostMargin] queryPoDfCostData error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getPoDfCost = async (req, res) => {
  try {
    const pool = await getPool();
    const record = await poDfCostService.getPoDfCostById(req.params.id, pool);
    if (!record) return res.status(404).json({ success: false, message: 'Record not found' });
    res.json({ success: true, data: record });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getPoDfForAsin = async (req, res) => {
  try {
    const pool = await getPool();
    const result = await poDfCostService.getPoDfForAsin(req.params.asinCode, pool);
    res.json({ success: true, data: result });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.updatePoDfCost = async (req, res) => {
  try {
    const pool = await getPool();
    const record = await poDfCostService.updatePoDfCost(req.params.id, req.body || {}, pool);
    if (!record) return res.status(404).json({ success: false, message: 'Record not found' });
    res.json({ success: true, data: record });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.deletePoDfCost = async (req, res) => {
  try {
    const pool = await getPool();
    const deleted = await poDfCostService.deletePoDfCost(req.params.id, pool);
    if (!deleted) return res.status(404).json({ success: false, message: 'Record not found' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.previewPoDfCostUpload = async (req, res) => {
  try {
    const pool = await getPool();
    const codeType = req.body?.codeType || null;
    const preview = await saleCostImportService.previewPoDfCostSheet(
      req.file.path,
      req.userId,
      pool,
      req.file.originalname,
      codeType
    );
    cleanupTempFile(req.file.path);
    res.json({ success: true, ...preview });
  } catch (error) {
    cleanupTempFile(req.file?.path);
    console.error('[SaleCostMargin] previewPoDfCostUpload error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.importPoDfCost = async (req, res) => {
  try {
    const pool = await getPool();
    const { codeType, batchId } = req.body || {};

    if (!codeType || !['PO', 'DF'].includes(String(codeType).toUpperCase())) {
      cleanupTempFile(req.file.path);
      return res.status(400).json({ success: false, message: 'codeType (PO or DF) is required' });
    }

    const result = await saleCostImportService.importPoDfCostFromFile(
      req.file.path,
      codeType,
      req.userId,
      pool,
      { originalFileName: req.file.originalname, batchId: batchId || null }
    );
    cleanupTempFile(req.file.path);
    res.status(result.success ? 200 : 400).json(result);
  } catch (error) {
    cleanupTempFile(req.file?.path);
    console.error('[SaleCostMargin] importPoDfCost error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getPoDfComparison = async (req, res) => {
  try {
    const pool = await getPool();
    const { asinCode, asinCodes, vendorCode, vendorCodeId, codeType, dateFrom, startDate, dateTo, endDate } = req.query;

    const asinArray = asinCodes ? asinCodes.split(',').map(s => s.trim()).filter(Boolean) : [];
    const comparison = await poDfCostService.getPoDfComparison({
      asinCode,
      asinCodes: asinArray,
      vendorCode,
      vendorCodeId,
      codeType,
      dateFrom: dateFrom || startDate,
      dateTo: dateTo || endDate
    }, pool);

    res.json({ success: true, data: comparison });
  } catch (error) {
    console.error('[SaleCostMargin] getPoDfComparison error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getPoDfAnalytics = async (req, res) => {
  try {
    const pool = await getPool();
    const { vendorCode, codeType, dateFrom, startDate, dateTo, endDate } = req.query;

    const analytics = await poDfCostService.getPoDfAnalytics({
      vendorCode,
      codeType,
      dateFrom: dateFrom || startDate,
      dateTo: dateTo || endDate
    }, pool);

    res.json({ success: true, data: analytics });
  } catch (error) {
    console.error('[SaleCostMargin] getPoDfAnalytics error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.exportPoDfCostData = async (req, res) => {
  try {
    const pool = await getPool();
    const filters = { ...(req.query || {}), ...(req.body || {}) };
    const rows = await poDfCostService.exportPoDfCostData(filters, pool);
    return sendWorkbook(res, rows, 'PO DF Cost Data', 'po-df-cost-data');
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getAsinsWithBothPoAndDf = async (req, res) => {
  try {
    const pool = await getPool();
    const asins = await poDfCostService.getAsinsWithBothPoAndDf(pool);
    res.json({ success: true, data: asins });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * ========== UPLOAD BATCHES ENDPOINTS ==========
 */

exports.listUploadBatches = async (req, res) => {
  try {
    const pool = await getPool();
    const { page = 1, limit, pageSize, batchType, status } = req.query;
    const safePage = Math.max(1, parseInt(page, 10) || 1);
    const safeLimit = Math.min(200, Math.max(1, parseInt(limit || pageSize, 10) || 50));
    const offset = (safePage - 1) * safeLimit;
    const request = pool.request();

    let whereClause = 'WHERE 1=1';
    if (batchType) {
      whereClause += ' AND b.BatchType = @batchType';
      request.input('batchType', sql.NVarChar, String(batchType).toUpperCase());
    }
    if (status) {
      whereClause += ' AND b.Status = @status';
      request.input('status', sql.NVarChar, String(status).toUpperCase());
    }

    const countResult = await request.query(`SELECT COUNT(*) as total FROM SaleCostUploadBatches b ${whereClause}`);
    const total = countResult.recordset[0].total;

    const dataResult = await request
      .input('offset', sql.Int, offset)
      .input('limit', sql.Int, safeLimit)
      .query(`
        SELECT b.*, u.Email as uploadedByEmail
        FROM SaleCostUploadBatches b
        LEFT JOIN Users u ON b.UploadedBy = u.Id
        ${whereClause}
        ORDER BY b.StartedAt DESC
        OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
      `);

    res.json({
      success: true,
      data: dataResult.recordset,
      pagination: { page: safePage, limit: safeLimit, pageSize: safeLimit, total, totalPages: Math.ceil(total / safeLimit) }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getUploadBatch = async (req, res) => {
  try {
    const pool = await getPool();
    const batch = await saleCostImportService.getUploadBatch(req.params.id, pool);
    if (!batch) return res.status(404).json({ success: false, message: 'Batch not found' });
    res.json({ success: true, data: batch });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * ========== COMPLETE MAPPED VIEW ==========
 */

exports.getCompleteMappedView = async (req, res) => {
  try {
    const pool = await getPool();
    const { masterSku, asinCode, vendorCode, page = 1, limit, pageSize } = req.query;
    const safePage = Math.max(1, parseInt(page, 10) || 1);
    const safeLimit = Math.min(500, Math.max(1, parseInt(limit || pageSize, 10) || 100));
    const offset = (safePage - 1) * safeLimit;
    const request = pool.request();

    let whereClause = 'WHERE 1=1';
    if (masterSku) {
      whereClause += ' AND ms.MasterSku LIKE @masterSku';
      request.input('masterSku', sql.NVarChar, `%${masterSku}%`);
    }
    if (asinCode) {
      whereClause += ' AND (sc.AsinCode = @asinCode OR po.AsinCode = @asinCode OR df.AsinCode = @asinCode)';
      request.input('asinCode', sql.VarChar, asinCode);
    }
    if (vendorCode) {
      whereClause += ' AND (vc_po.VendorCode = @vendorCode OR vc_df.VendorCode = @vendorCode)';
      request.input('vendorCode', sql.NVarChar, String(vendorCode).toUpperCase());
    }

    const baseCte = `
      WITH LatestSaleCost AS (
        SELECT *,
          ROW_NUMBER() OVER (PARTITION BY MasterSkuId, AsinCode ORDER BY CreatedAt DESC, Id DESC) AS rn
        FROM SaleCostData
      ),
      LatestPo AS (
        SELECT *,
          ROW_NUMBER() OVER (PARTITION BY AsinCode ORDER BY ProposedEffectiveDate DESC, CreatedAt DESC, Id DESC) AS rn
        FROM PoDfCostData
        WHERE CodeType = 'PO'
      ),
      LatestDf AS (
        SELECT *,
          ROW_NUMBER() OVER (PARTITION BY AsinCode ORDER BY ProposedEffectiveDate DESC, CreatedAt DESC, Id DESC) AS rn
        FROM PoDfCostData
        WHERE CodeType = 'DF'
      )
    `;

    const fromClause = `
      FROM MasterSkus ms
      LEFT JOIN LatestSaleCost sc ON ms.Id = sc.MasterSkuId AND sc.rn = 1
      LEFT JOIN LatestPo po ON sc.AsinCode = po.AsinCode AND po.rn = 1
      LEFT JOIN VendorCodes vc_po ON po.VendorCodeId = vc_po.Id
      LEFT JOIN LatestDf df ON sc.AsinCode = df.AsinCode AND df.rn = 1
      LEFT JOIN VendorCodes vc_df ON df.VendorCodeId = vc_df.Id
      ${whereClause}
    `;

    const countResult = await request.query(`${baseCte} SELECT COUNT(*) as total ${fromClause}`);
    const total = countResult.recordset[0].total;

    const dataResult = await request
      .input('offset', sql.Int, offset)
      .input('limit', sql.Int, safeLimit)
      .query(`
        ${baseCte}
        SELECT
          ms.Id as masterSkuId,
          ms.MasterSku,
          ms.ProductName,
          ms.Brand,
          ms.Category,
          ms.Type,
          sc.MrpPrice,
          sc.ChannelPrice as ASP,
          sc.FinalPurchaseCost,
          sc.FinalSaleCost,
          sc.SaleMarginPct,
          sc.PurchaseMarginPct,
          sc.AsinCode as SaleCostAsin,
          sc.SellerName,
          sc.CreatedAt as SaleCostCreatedAt,
          po.CostPrice as PoCostPrice,
          po.CurrentCost as PoCurrentCost,
          po.ProposedEffectiveDate as PoEffectiveDate,
          po.ReplenishmentStatus as PoStatus,
          vc_po.VendorCode as PoVendorCode,
          vc_po.VendorName as PoVendorName,
          df.CostPrice as DfCostPrice,
          df.CurrentCost as DfCurrentCost,
          df.ProposedEffectiveDate as DfEffectiveDate,
          df.ReplenishmentStatus as DfStatus,
          vc_df.VendorCode as DfVendorCode,
          vc_df.VendorName as DfVendorName
        ${fromClause}
        ORDER BY ms.MasterSku, sc.AsinCode
        OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
      `);

    res.json({
      success: true,
      data: dataResult.recordset,
      pagination: { page: safePage, limit: safeLimit, pageSize: safeLimit, total, totalPages: Math.ceil(total / safeLimit) }
    });
  } catch (error) {
    console.error('[SaleCostMargin] getCompleteMappedView error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};
