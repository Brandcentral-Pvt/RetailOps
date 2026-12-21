'use strict';

const express = require('express');
const router = express.Router();
const controller = require('../controllers/saleCostMarginController');
const { authenticate, requirePermission } = require('../middleware/auth');

// Apply authentication to all routes
router.use(authenticate);

/**
 * ========== MASTER SKU ROUTES ==========
 * Permissions: sale_cost_margin_view (read), sale_cost_margin_manage_master_sku (write)
 */

router.get('/master-skus',
  requirePermission('sale_cost_margin_view'),
  controller.listMasterSkus
);

router.get('/master-skus/brands',
  requirePermission('sale_cost_margin_view'),
  controller.getMasterSkuBrands
);

router.get('/master-skus/categories',
  requirePermission('sale_cost_margin_view'),
  controller.getMasterSkuCategories
);

router.get('/master-skus/export',
  requirePermission('sale_cost_margin_export'),
  controller.exportMasterSkus
);

router.post('/master-skus/bulk',
  requirePermission('sale_cost_margin_manage_master_sku'),
  controller.receiveFile,
  controller.bulkImportMasterSkus
);

router.get('/master-skus/:id',
  requirePermission('sale_cost_margin_view'),
  controller.getMasterSku
);

router.post('/master-skus',
  requirePermission('sale_cost_margin_manage_master_sku'),
  controller.createMasterSku
);

router.put('/master-skus/:id',
  requirePermission('sale_cost_margin_manage_master_sku'),
  controller.updateMasterSku
);

router.delete('/master-skus/:id',
  requirePermission('sale_cost_margin_manage_master_sku'),
  controller.deleteMasterSku
);

/**
 * ========== VENDOR CODE ROUTES ==========
 * Permissions: po_df_cost_manage_vendor_codes (write), po_df_cost_view (read)
 */

router.get('/vendor-codes',
  requirePermission('po_df_cost_view'),
  controller.listVendorCodes
);

router.get('/vendor-codes/by-type',
  requirePermission('po_df_cost_view'),
  controller.getVendorCodesByType
);

router.get('/vendor-codes/export',
  requirePermission('po_df_cost_export'),
  controller.exportVendorCodes
);

router.post('/vendor-codes/bulk',
  requirePermission('po_df_cost_manage_vendor_codes'),
  controller.receiveFile,
  controller.bulkImportVendorCodes
);

router.get('/vendor-codes/:id',
  requirePermission('po_df_cost_view'),
  controller.getVendorCode
);

router.post('/vendor-codes',
  requirePermission('po_df_cost_manage_vendor_codes'),
  controller.createVendorCode
);

router.put('/vendor-codes/:id',
  requirePermission('po_df_cost_manage_vendor_codes'),
  controller.updateVendorCode
);

router.delete('/vendor-codes/:id',
  requirePermission('po_df_cost_manage_vendor_codes'),
  controller.deleteVendorCode
);

/**
 * ========== SALE COST DATA ROUTES ==========
 * Permissions: sale_cost_margin_view (read), sale_cost_margin_import (write), sale_cost_margin_delete
 */

router.get('/sale-cost',
  requirePermission('sale_cost_margin_view'),
  controller.querySaleCostData
);

router.get('/sale-cost/export',
  requirePermission('sale_cost_margin_export'),
  controller.exportSaleCostData
);

router.post('/sale-cost/export',
  requirePermission('sale_cost_margin_export'),
  controller.exportSaleCostData
);

router.get('/sale-cost/:id',
  requirePermission('sale_cost_margin_view'),
  controller.getSaleCost
);

router.put('/sale-cost/:id',
  requirePermission('sale_cost_margin_import'),
  controller.updateSaleCost
);

router.delete('/sale-cost/:id',
  requirePermission('sale_cost_margin_delete'),
  controller.deleteSaleCost
);

// Sale Cost upload endpoints
router.post('/upload/sale-cost/preview',
  requirePermission('sale_cost_margin_import'),
  controller.receiveFile,
  controller.previewSaleCostUpload
);

router.post('/upload/sale-cost',
  requirePermission('sale_cost_margin_import'),
  controller.receiveFile,
  controller.importSaleCost
);

/**
 * ========== PO/DF COST DATA ROUTES ==========
 * Permissions: po_df_cost_view (read), po_df_cost_import (write), po_df_cost_delete
 */

router.get('/po-df-cost',
  requirePermission('po_df_cost_view'),
  controller.queryPoDfCostData
);

router.get('/po-df-cost/export',
  requirePermission('po_df_cost_export'),
  controller.exportPoDfCostData
);

router.post('/po-df-cost/export',
  requirePermission('po_df_cost_export'),
  controller.exportPoDfCostData
);

// Critical endpoint: Get both PO and DF for an ASIN
router.get('/po-df-cost/asin/:asinCode',
  requirePermission('po_df_cost_view'),
  controller.getPoDfForAsin
);

router.get('/po-df-cost/:id',
  requirePermission('po_df_cost_view'),
  controller.getPoDfCost
);

router.put('/po-df-cost/:id',
  requirePermission('po_df_cost_import'),
  controller.updatePoDfCost
);

router.delete('/po-df-cost/:id',
  requirePermission('po_df_cost_delete'),
  controller.deletePoDfCost
);

// PO/DF upload endpoints
router.post('/upload/po-df-cost/preview',
  requirePermission('po_df_cost_import'),
  controller.receiveFile,
  controller.previewPoDfCostUpload
);

router.post('/upload/po-df-cost',
  requirePermission('po_df_cost_import'),
  controller.receiveFile,
  controller.importPoDfCost
);

/**
 * ========== ANALYTICS ROUTES ==========
 */

router.get('/analytics/margin-analysis',
  requirePermission('sale_cost_analytics_view'),
  controller.getMarginAnalysis
);

router.get('/analytics/master-sku-profitability',
  requirePermission('sale_cost_analytics_view'),
  controller.getMasterSkuProfitability
);

router.get('/analytics/po-df-comparison',
  requirePermission('sale_cost_analytics_view'),
  controller.getPoDfComparison
);

router.get('/analytics/po-df',
  requirePermission('sale_cost_analytics_view'),
  controller.getPoDfAnalytics
);

router.get('/analytics/asins-with-both-po-df',
  requirePermission('sale_cost_analytics_view'),
  controller.getAsinsWithBothPoAndDf
);

/**
 * ========== UPLOAD BATCHES ROUTES ==========
 */

router.get('/upload/batches',
  requirePermission('sale_cost_margin_view'),
  controller.listUploadBatches
);

router.get('/upload/batches/:id',
  requirePermission('sale_cost_margin_view'),
  controller.getUploadBatch
);

/**
 * ========== COMPLETE MAPPED VIEW ==========
 * Permissions: sale_cost_analytics_view
 */

router.get('/mapped/complete-view',
  requirePermission('sale_cost_analytics_view'),
  controller.getCompleteMappedView
);

module.exports = router;
