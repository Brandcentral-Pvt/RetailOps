'use strict';

const multer = require('multer');
const { sql, getPool, generateId, executeWithRetry } = require('../database/db');
const { authenticate, requirePermission } = require('../middleware/auth');
const masterSkuService = require('../services/masterSkuService');
const vendorCodeService = require('../services/vendorCodeService');
const saleCostMarginService = require('../services/saleCostMarginService');
const poDfCostService = require('../services/poDfCostService');
const saleCostImportService = require('../services/saleCostImportService');
const SystemLogService = require('../services/SystemLogService');
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');
const { randomUUID } = require('crypto');

// Multer configuration for file uploads
const uploadStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, os.tmpdir()),
  filename: (req, file, cb) => cb(null, `retailops-salecost-${randomUUID()}`)
});

const fileFilter = (req, file, cb) => {
  const ext = file.originalname.toLowerCase();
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
        message: code === 'file_too_large' ? 'File exceeds 100 MB. Split the file.' : 'Invalid file upload'
      });
    }
    if (!req.file) return res.status(400).json({ success: false, code: 'file_required', message: 'No file received' });
    next();
  });
};

exports.receiveFile = receiveFile;

/**
 * ========== MASTER SKU ENDPOINTS ==========
 */

// List Master SKUs
exports.listMasterSkus = async (req, res) => {
  try {
    const pool = await getPool();
    const { page = 1, limit = 50, search, brand, category, sortBy = 'CreatedAt', sortOrder = 'DESC' } = req.query;

    const result = await masterSkuService.listMasterSkus({
      page: parseInt(page),
      limit: parseInt(limit),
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

// Get Master SKU by ID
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

// Create Master SKU
exports.createMasterSku = async (req, res) => {
  try {
    const pool = await getPool();
    const { masterSku, productName, brand, category, type, hsnCode, color, weight, weightUnit, dimensions } = req.body;

    if (!masterSku) return res.status(400).json({ success: false, message: 'Master SKU is required' });

    const result = await masterSkuService.findOrCreateMasterSku(masterSku, {
      productName, brand, category, type, hsnCode, color, weight, weightUnit, dimensions
    }, pool);

    await SystemLogService.log({
      type: 'CREATE', entityType: 'MASTER_SKU', entityId: result.id,
      user: req.userId, description: `Created Master SKU: ${masterSku}`
    });

    res.status(201).json({ success: true, data: { ...result, masterSku } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update Master SKU
exports.updateMasterSku = async (req, res) => {
  try {
    const pool = await getPool();
    const result = await masterSkuService.updateMasterSku(req.params.id, req.body, req.userId, pool);
    res.json({ success: true, data: result });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Delete Master SKU
exports.deleteMasterSku = async (req, res) => {
  try {
    const pool = await getPool();
    await masterSkuService.deleteMasterSku(req.params.id, req.userId, pool);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Get brands for filter
exports.getMasterSkuBrands = async (req, res) => {
  try {
    const pool = await getPool();
    const brands = await masterSkuService.getAllBrands(pool);
    res.json({ success: true, data: brands });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Get categories for filter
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

// List Vendor Codes
exports.listVendorCodes = async (req, res) => {
  try {
    const pool = await getPool();
    const { page = 1, limit = 100, codeType, isActive, search, sortBy = 'CreatedAt', sortOrder = 'DESC' } = req.query;

    const result = await vendorCodeService.listVendorCodes({
      page: parseInt(page),
      limit: parseInt(limit),
      codeType,
      isActive: isActive !== undefined ? isActive === 'true' : undefined,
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

// Get Vendor Code by ID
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

// Create Vendor Code
exports.createVendorCode = async (req, res) => {
  try {
    const pool = await getPool();
    const { vendorCode, vendorName, codeType } = req.body;

    if (!vendorCode || !codeType) {
      return res.status(400).json({ success: false, message: 'VendorCode and CodeType (PO/DF) are required' });
    }

    const result = await vendorCodeService.createVendorCode({ vendorCode, vendorName, codeType }, req.userId, pool);
    res.status(201).json({ success: true, data: result });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Bulk import Vendor Codes
exports.bulkImportVendorCodes = async (req, res) => {
  try {
    const pool = await getPool();
    const filePath = req.file.path;

    const result = await vendorCodeService.bulkImportVendorCodes(filePath, req.userId, pool);

    // Clean up temp file
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

    await SystemLogService.log({
      type: 'IMPORT', entityType: 'VENDOR_CODES', user: req.userId,
      description: `Bulk imported vendor codes: ${result.created} created, ${result.updated} updated`,
      metadata: result
    });

    res.json({ success: true, ...result });
  } catch (error) {
    if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update Vendor Code
exports.updateVendorCode = async (req, res) => {
  try {
    const pool = await getPool();
    const result = await vendorCodeService.updateVendorCode(req.params.id, req.body, req.userId, pool);
    res.json({ success: true, data: result });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Delete Vendor Code
exports.deleteVendorCode = async (req, res) => {
  try {
    const pool = await getPool();
    await vendorCodeService.deleteVendorCode(req.params.id, req.userId, pool);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Get vendor codes grouped by type (for dropdowns)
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

// Query Sale Cost Data
exports.querySaleCostData = async (req, res) => {
  try {
    const pool = await getPool();
    const {
      page = 1, limit = 100, masterSku, asinCode, sellerName, brand, category,
      dateFrom, dateTo, sortBy = 'CreatedAt', sortOrder = 'DESC'
    } = req.query;

    const result = await saleCostMarginService.querySaleCostData({
      page: parseInt(page),
      limit: parseInt(limit),
      masterSku,
      asinCode,
      sellerName,
      brand,
      category,
      dateFrom,
      dateTo,
      sortBy,
      sortOrder
    }, pool);

    res.json({ success: true, ...result });
  } catch (error) {
    console.error('[SaleCostMargin] querySaleCostData error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// Get Sale Cost by ID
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

// Update Sale Cost
exports.updateSaleCost = async (req, res) => {
  try {
    const pool = await getPool();
    const record = await saleCostMarginService.updateSaleCost(req.params.id, req.body, pool);
    res.json({ success: true, data: record });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Delete Sale Cost
exports.deleteSaleCost = async (req, res) => {
  try {
    const pool = await getPool();
    await saleCostMarginService.deleteSaleCost(req.params.id, pool);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Preview Sale Cost Sheet Upload
exports.previewSaleCostUpload = async (req, res) => {
  try {
    const pool = await getPool();
    const filePath = req.file.path;

    const preview = await saleCostImportService.previewSaleCostSheet(filePath, req.userId, pool);

    // Clean up temp file
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

    const { validRows: _stagedRows, ...publicPreview } = preview;
    res.json({ success: true, ...publicPreview });
  } catch (error) {
    if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    console.error('[SaleCostMargin] previewSaleCostUpload error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// Confirm a staged sale-cost preview without re-uploading the source file.
exports.confirmSaleCostUpload = async (req, res) => {
  try {
    const { batchId } = req.body || {};
    if (!batchId) return res.status(400).json({ success: false, message: 'batchId is required' });
    const pool = await getPool();
    const result = await saleCostImportService.confirmSaleCostImport(batchId, req.userId, pool);
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// Import Sale Cost Sheet (Full import from file)
exports.importSaleCost = async (req, res) => {
  try {
    const pool = await getPool();
    const filePath = req.file.path;

    const result = await saleCostImportService.importSaleCostFromFile(filePath, req.userId, pool);

    // Clean up temp file
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

    res.json({ success: true, ...result });
  } catch (error) {
    if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    console.error('[SaleCostMargin] importSaleCost error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// Margin Analysis Analytics
exports.getMarginAnalysis = async (req, res) => {
  try {
    const pool = await getPool();
    const { masterSku, asinCode, sellerName, brand, category, dateFrom, dateTo } = req.query;

    const analysis = await saleCostMarginService.getMarginAnalysis({
      masterSku, asinCode, sellerName, brand, category, dateFrom, dateTo
    }, pool);

    res.json({ success: true, data: analysis });
  } catch (error) {
    console.error('[SaleCostMargin] getMarginAnalysis error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// Master SKU Profitability
exports.getMasterSkuProfitability = async (req, res) => {
  try {
    const pool = await getPool();
    const { masterSku, brand, category, dateFrom, dateTo } = req.query;

    const profitability = await saleCostMarginService.getMasterSkuProfitability({
      masterSku, brand, category, dateFrom, dateTo
    }, pool);

    res.json({ success: true, data: profitability });
  } catch (error) {
    console.error('[SaleCostMargin] getMasterSkuProfitability error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// Export Sale Cost Data
exports.exportSaleCostData = async (req, res) => {
  try {
    const pool = await getPool();
    const filters = req.query || {};
    const data = await saleCostMarginService.exportSaleCostData(filters, pool);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(data), 'Sale Cost');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="sale-cost-export.xlsx"');
    res.send(buffer);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * ========== PO/DF COST DATA ENDPOINTS ==========
 */

// Query PO/DF Cost Data
exports.queryPoDfCostData = async (req, res) => {
  try {
    const pool = await getPool();
    const {
      page = 1, limit = 100, asinCode, vendorCode, codeType,
      replenishmentStatus, dateFrom, dateTo, sortBy = 'CreatedAt', sortOrder = 'DESC'
    } = req.query;

    const result = await poDfCostService.queryPoDfCostData({
      page: parseInt(page),
      limit: parseInt(limit),
      asinCode,
      vendorCode,
      codeType,
      replenishmentStatus,
      dateFrom,
      dateTo,
      sortBy,
      sortOrder
    }, pool);

    res.json({ success: true, ...result });
  } catch (error) {
    console.error('[SaleCostMargin] queryPoDfCostData error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// Get PO/DF Cost by ID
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

// Get PO and DF for a specific ASIN (Critical: shows both PO and DF for same ASIN)
exports.getPoDfForAsin = async (req, res) => {
  try {
    const pool = await getPool();
    const { asinCode } = req.params;

    const result = await poDfCostService.getPoDfForAsin(asinCode, pool);
    res.json({ success: true, data: result });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update PO/DF Cost
exports.updatePoDfCost = async (req, res) => {
  try {
    const pool = await getPool();
    const record = await poDfCostService.updatePoDfCost(req.params.id, req.body, pool);
    res.json({ success: true, data: record });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Delete PO/DF Cost
exports.deletePoDfCost = async (req, res) => {
  try {
    const pool = await getPool();
    await poDfCostService.deletePoDfCost(req.params.id, pool);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Preview PO/DF Cost Sheet Upload
exports.previewPoDfCostUpload = async (req, res) => {
  try {
    const pool = await getPool();
    const filePath = req.file.path;

    const preview = await saleCostImportService.previewPoDfCostSheet(filePath, req.userId, pool);

    // Clean up temp file
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

    const { validRows: _stagedRows, ...publicPreview } = preview;
    res.json({ success: true, ...publicPreview });
  } catch (error) {
    if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    console.error('[SaleCostMargin] previewPoDfCostUpload error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// Confirm a staged PO/DF preview.
exports.confirmPoDfCostUpload = async (req, res) => {
  try {
    const { batchId, codeType } = req.body || {};
    if (!batchId || !['PO', 'DF'].includes(String(codeType || '').toUpperCase())) {
      return res.status(400).json({ success: false, message: 'batchId and codeType (PO or DF) are required' });
    }
    const pool = await getPool();
    const result = await saleCostImportService.confirmPoDfCostImport(batchId, codeType, req.userId, pool);
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// Import PO/DF Cost Sheet (requires codeType: PO or DF)
exports.importPoDfCost = async (req, res) => {
  try {
    const pool = await getPool();
    const filePath = req.file.path;
    const { codeType } = req.body;

    if (!codeType || !['PO', 'DF'].includes(codeType.toUpperCase())) {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      return res.status(400).json({ success: false, message: 'codeType (PO or DF) is required' });
    }

    const result = await saleCostImportService.importPoDfCostFromFile(filePath, codeType, req.userId, pool);

    // Clean up temp file
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

    res.json({ success: true, ...result });
  } catch (error) {
    if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    console.error('[SaleCostMargin] importPoDfCost error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// PO/DF Comparison Analytics
exports.getPoDfComparison = async (req, res) => {
  try {
    const pool = await getPool();
    const { asinCodes, vendorCode, dateFrom, dateTo } = req.query;

    const asinArray = asinCodes ? asinCodes.split(',') : [];

    const comparison = await poDfCostService.getPoDfComparison({
      asinCodes: asinArray,
      vendorCode,
      dateFrom,
      dateTo
    }, pool);

    res.json({ success: true, data: comparison });
  } catch (error) {
    console.error('[SaleCostMargin] getPoDfComparison error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// PO/DF Analytics
exports.getPoDfAnalytics = async (req, res) => {
  try {
    const pool = await getPool();
    const { vendorCode, codeType, dateFrom, dateTo } = req.query;

    const analytics = await poDfCostService.getPoDfAnalytics({
      vendorCode, codeType, dateFrom, dateTo
    }, pool);

    res.json({ success: true, data: analytics });
  } catch (error) {
    console.error('[SaleCostMargin] getPoDfAnalytics error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// Export PO/DF Cost Data
exports.exportPoDfCostData = async (req, res) => {
  try {
    const pool = await getPool();
    const filters = req.query || {};
    const data = await poDfCostService.exportPoDfCostData(filters, pool);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(data), 'PO DF Cost');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="po-df-cost-export.xlsx"');
    res.send(buffer);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Get ASINs that have both PO and DF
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

// List Upload Batches
exports.listUploadBatches = async (req, res) => {
  try {
    const pool = await getPool();
    const { page = 1, limit = 50, batchType, status } = req.query;
    const offset = (page - 1) * limit;
    const request = pool.request();

    let whereClause = 'WHERE 1=1';
    if (batchType) {
      whereClause += ' AND BatchType = @batchType';
      request.input('batchType', sql.NVarChar, batchType);
    }
    if (status) {
      whereClause += ' AND Status = @status';
      request.input('status', sql.NVarChar, status);
    }

    const countResult = await request.query(`SELECT COUNT(*) as total FROM SaleCostUploadBatches ${whereClause}`);
    const total = countResult.recordset[0].total;

    const dataResult = await request
      .input('offset', sql.Int, offset)
      .input('limit', sql.Int, limit)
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
      pagination: { page: parseInt(page), limit: parseInt(limit), total, totalPages: Math.ceil(total / limit) }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Get Upload Batch Details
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

// Unified view: SaleCost + PO/DF + MasterSku
exports.getCompleteMappedView = async (req, res) => {
  try {
    const pool = await getPool();
    const { masterSku, asinCode, vendorCode, page = 1, limit = 100 } = req.query;
    const offset = (page - 1) * limit;
    const request = pool.request();

    let whereClause = 'WHERE 1=1';
    if (masterSku) {
      whereClause += ' AND ms.MasterSku LIKE @masterSku';
      request.input('masterSku', sql.NVarChar, `%${masterSku}%`);
    }
    if (asinCode) {
      whereClause += ' AND sc.AsinCode = @asinCode';
      request.input('asinCode', sql.VarChar, asinCode);
    }
    if (vendorCode) {
      whereClause += ` AND EXISTS (SELECT 1 FROM PoDfCostData pv JOIN VendorCodes vv ON vv.Id = pv.VendorCodeId WHERE pv.AsinCode = sc.AsinCode AND vv.VendorCode = @vendorCode)`;
      request.input('vendorCode', sql.NVarChar, vendorCode.toUpperCase());
    }

    // This is a complex query joining all three main tables
    const countResult = await request.query(`
      SELECT COUNT(DISTINCT ms.Id) as total
      FROM MasterSkus ms
      LEFT JOIN SaleCostData sc ON ms.Id = sc.MasterSkuId
      LEFT JOIN PoDfCostData p ON sc.AsinCode = p.AsinCode
      LEFT JOIN VendorCodes vc ON p.VendorCodeId = vc.Id
      ${whereClause}
    `);
    const total = countResult.recordset[0].total;

    const dataResult = await request
      .input('offset', sql.Int, offset)
      .input('limit', sql.Int, limit)
      .query(`
        SELECT
          ms.Id as masterSkuId,
          ms.MasterSku,
          ms.ProductName,
          ms.Brand,
          ms.Category,
          ms.Type,
          -- Sale Cost Data (latest)
          sc.MrpPrice,
          sc.ChannelPrice as ASP,
          sc.FinalPurchaseCost,
          sc.FinalSaleCost,
          sc.SaleMarginPct,
          sc.PurchaseMarginPct,
          sc.AsinCode as SaleCostAsin,
          sc.SellerName,
          sc.CreatedAt as SaleCostCreatedAt,
          -- PO Data
          po.CostPrice as PoCostPrice,
          po.CurrentCost as PoCurrentCost,
          po.ProposedEffectiveDate as PoEffectiveDate,
          po.ReplenishmentStatus as PoStatus,
          vc_po.VendorCode as PoVendorCode,
          vc_po.VendorName as PoVendorName,
          -- DF Data
          df.CostPrice as DfCostPrice,
          df.CurrentCost as DfCurrentCost,
          df.ProposedEffectiveDate as DfEffectiveDate,
          df.ReplenishmentStatus as DfStatus,
          vc_df.VendorCode as DfVendorCode,
          vc_df.VendorName as DfVendorName
        FROM MasterSkus ms
        LEFT JOIN (
          SELECT ranked.* FROM (
            SELECT sc0.*, ROW_NUMBER() OVER (PARTITION BY sc0.MasterSkuId, sc0.AsinCode ORDER BY sc0.CreatedAt DESC, sc0.UpdatedAt DESC, sc0.Id DESC) AS rn
            FROM SaleCostData sc0
          ) ranked WHERE ranked.rn = 1
        ) sc ON ms.Id = sc.MasterSkuId
        OUTER APPLY (
          SELECT TOP 1 p0.* FROM PoDfCostData p0
          WHERE p0.AsinCode = sc.AsinCode AND p0.CodeType = 'PO'
          ORDER BY p0.ProposedEffectiveDate DESC, p0.CreatedAt DESC, p0.Id DESC
        ) po
        LEFT JOIN VendorCodes vc_po ON po.VendorCodeId = vc_po.Id
        OUTER APPLY (
          SELECT TOP 1 d0.* FROM PoDfCostData d0
          WHERE d0.AsinCode = sc.AsinCode AND d0.CodeType = 'DF'
          ORDER BY d0.ProposedEffectiveDate DESC, d0.CreatedAt DESC, d0.Id DESC
        ) df
        LEFT JOIN VendorCodes vc_df ON df.VendorCodeId = vc_df.Id
        ${whereClause}
        ORDER BY ms.MasterSku
        OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
      `);

    res.json({
      success: true,
      data: dataResult.recordset,
      pagination: { page: parseInt(page), limit: parseInt(limit), total, totalPages: Math.ceil(total / limit) }
    });
  } catch (error) {
    console.error('[SaleCostMargin] getCompleteMappedView error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};