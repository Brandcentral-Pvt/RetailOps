'use strict';

const express = require('express');
const router = express.Router();
const controller = require('../controllers/saleCostMarginController');
const { authenticate, requirePermission, requireAnyPermission } = require('../middleware/auth');
const { validate } = require('../validation/saleCostValidation');

/**
 * Sale Cost Margin & PO/DF Cost module — mounted at /api/sale-cost-margin.
 *
 * Static paths are declared before "/:id" routes of the same prefix.
 * Permission checks run before the multipart body is read.
 */

router.use(authenticate);

const VIEW_ANY = ['sale_cost_margin_view', 'po_df_cost_view'];
const IMPORT_ANY = ['sale_cost_margin_import', 'po_df_cost_import'];

/* ---------- Master SKUs: sale_cost_margin_view / sale_cost_margin_manage_master_sku ---------- */

router.get('/master-skus', requirePermission('sale_cost_margin_view'), validate('masterSkuList', 'query'), controller.listMasterSkus);
router.get('/master-skus/brands', requirePermission('sale_cost_margin_view'), controller.getMasterSkuBrands);
router.get('/master-skus/categories', requirePermission('sale_cost_margin_view'), controller.getMasterSkuCategories);
router.get('/master-skus/export', requirePermission('sale_cost_margin_export'), validate('masterSkuExport', 'query'), controller.exportMasterSkus);
router.post('/master-skus/bulk', requirePermission('sale_cost_margin_manage_master_sku'), controller.receiveFile, controller.bulkImportMasterSkus);
router.get('/master-skus/:id/mapping', requirePermission('sale_cost_margin_view'), validate('idParam', 'params'), controller.getMasterSkuMapping);
router.get('/master-skus/:id', requirePermission('sale_cost_margin_view'), validate('idParam', 'params'), controller.getMasterSku);
router.post('/master-skus', requirePermission('sale_cost_margin_manage_master_sku'), validate('masterSkuCreate'), controller.createMasterSku);
router.put('/master-skus/:id', requirePermission('sale_cost_margin_manage_master_sku'), validate('idParam', 'params'), validate('masterSkuUpdate'), controller.updateMasterSku);
router.delete('/master-skus/:id', requirePermission('sale_cost_margin_manage_master_sku'), validate('idParam', 'params'), controller.deleteMasterSku);

/* ---------- Seller codes & sellers (cross-cutting read) ---------- */

router.get('/seller-codes', requireAnyPermission(VIEW_ANY), controller.listSellerCodes);
router.get('/sellers', requireAnyPermission(VIEW_ANY), controller.listSellersWithCodes);

/* ---------- Margin rules (seller-wise purchase & sale slabs) ---------- */

router.get('/margins/template', requirePermission('sale_cost_margin_view'), controller.downloadMarginTemplate);
router.post('/margins/bulk', requirePermission('sale_cost_margin_import'), controller.receiveFile, controller.bulkImportMarginRules);
router.post('/margins/stage', requirePermission('sale_cost_margin_import'), validate('marginStageSave'), controller.saveMarginStage);
router.post('/margins/tp', requirePermission('sale_cost_margin_import'), validate('marginTpSave'), controller.saveMarginTpRule);
router.get('/margins', requirePermission('sale_cost_margin_view'), validate('marginList', 'query'), controller.listMarginRules);
router.get('/margins/:id', requirePermission('sale_cost_margin_view'), validate('idParam', 'params'), controller.getMarginRule);
router.post('/margins/:id/submit', requirePermission('sale_cost_margin_import'), validate('idParam', 'params'), validate('marginSubmit'), controller.submitMarginRule);
router.delete('/margins/:id', requirePermission('sale_cost_margin_delete'), validate('idParam', 'params'), controller.deleteMarginRule);

/* ---------- GST Tax Configuration slabs ---------- */

router.get('/tax-slabs', requirePermission('sale_cost_margin_view'), validate('taxSlabList', 'query'), controller.listTaxSlabs);
router.get('/tax-slabs/:id', requirePermission('sale_cost_margin_view'), validate('idParam', 'params'), controller.getTaxSlab);
router.post('/tax-slabs', requirePermission('sale_cost_margin_import'), validate('taxSlabCreate'), controller.createTaxSlab);
router.put('/tax-slabs/:id', requirePermission('sale_cost_margin_import'), validate('idParam', 'params'), validate('taxSlabUpdate'), controller.updateTaxSlab);
router.delete('/tax-slabs/:id', requirePermission('sale_cost_margin_delete'), validate('idParam', 'params'), controller.deleteTaxSlab);

/* ---------- Vendor codes: po_df_cost_view / po_df_cost_manage_vendor_codes ---------- */

router.get('/vendor-codes', requirePermission('po_df_cost_view'), validate('vendorCodeList', 'query'), controller.listVendorCodes);
router.get('/vendor-codes/by-type', requirePermission('po_df_cost_view'), controller.getVendorCodesByType);
router.get('/vendor-codes/export', requirePermission('po_df_cost_export'), validate('vendorCodeExport', 'query'), controller.exportVendorCodes);
router.post('/vendor-codes/bulk', requirePermission('po_df_cost_manage_vendor_codes'), controller.receiveFile, controller.bulkImportVendorCodes);
router.get('/vendor-codes/:id', requirePermission('po_df_cost_view'), validate('idParam', 'params'), controller.getVendorCode);
router.post('/vendor-codes', requirePermission('po_df_cost_manage_vendor_codes'), validate('vendorCodeCreate'), controller.createVendorCode);
router.put('/vendor-codes/:id', requirePermission('po_df_cost_manage_vendor_codes'), validate('idParam', 'params'), validate('vendorCodeUpdate'), controller.updateVendorCode);
router.delete('/vendor-codes/:id', requirePermission('po_df_cost_manage_vendor_codes'), validate('idParam', 'params'), controller.deleteVendorCode);

/* ---------- Sale cost data: sale_cost_margin_view / _import / _export / _delete ---------- */

router.get('/sale-cost', requirePermission('sale_cost_margin_view'), validate('saleCostList', 'query'), controller.querySaleCostData);
router.get('/sale-cost/batches', requirePermission('sale_cost_margin_view'), validate('batchList', 'query'), controller.listSaleCostBatches);
router.post('/sale-cost/export', requirePermission('sale_cost_margin_export'), validate('saleCostExport'), controller.exportSaleCostData);
router.get('/sale-cost/:id', requirePermission('sale_cost_margin_view'), validate('idParam', 'params'), controller.getSaleCost);
router.put('/sale-cost/:id', requirePermission('sale_cost_margin_import'), validate('idParam', 'params'), validate('saleCostUpdate'), controller.updateSaleCost);
router.delete('/sale-cost/:id', requirePermission('sale_cost_margin_delete'), validate('idParam', 'params'), controller.deleteSaleCost);

/* ---------- PO/DF cost data: po_df_cost_view / _import / _export / _delete ---------- */

router.get('/po-df-cost', requirePermission('po_df_cost_view'), validate('poDfList', 'query'), controller.queryPoDfCostData);
router.get('/po-df-cost/batches', requirePermission('po_df_cost_view'), validate('batchList', 'query'), controller.listPoDfBatches);
router.post('/po-df-cost/export', requirePermission('po_df_cost_export'), validate('poDfExport'), controller.exportPoDfCostData);
// Both the PO and the DF record of one ASIN.
router.get('/po-df-cost/asin/:asinCode', requirePermission('po_df_cost_view'), validate('asinParam', 'params'), controller.getPoDfForAsin);
router.get('/po-df-cost/:id', requirePermission('po_df_cost_view'), validate('idParam', 'params'), controller.getPoDfCost);
router.put('/po-df-cost/:id', requirePermission('po_df_cost_import'), validate('idParam', 'params'), validate('poDfUpdate'), controller.updatePoDfCost);
router.delete('/po-df-cost/:id', requirePermission('po_df_cost_delete'), validate('idParam', 'params'), controller.deletePoDfCost);

/* ---------- Uploads: preview -> confirm ---------- */

router.post('/upload/sale-cost/preview', requirePermission('sale_cost_margin_import'), controller.receiveFile, controller.previewSaleCostUpload);
router.post('/upload/sale-cost/confirm', requirePermission('sale_cost_margin_import'), validate('confirmImport'), controller.confirmSaleCostImport);
router.post('/upload/sale-cost', requirePermission('sale_cost_margin_import'), controller.receiveFile, controller.importSaleCost);

router.post('/upload/po-df-cost/preview', requirePermission('po_df_cost_import'), controller.receiveFile, validate('poDfUpload'), controller.previewPoDfCostUpload);
router.post('/upload/po-df-cost/confirm', requirePermission('po_df_cost_import'), validate('confirmImport'), controller.confirmPoDfCostImport);
router.post('/upload/po-df-cost', requirePermission('po_df_cost_import'), controller.receiveFile, validate('poDfUpload'), controller.importPoDfCost);

/* ---------- Upload batches ---------- */

router.get('/upload/batches', requireAnyPermission(VIEW_ANY), validate('batchList', 'query'), controller.listUploadBatches);
router.get('/upload/batches/:id', requireAnyPermission(VIEW_ANY), validate('idParam', 'params'), controller.getUploadBatch);
router.delete('/upload/batches/:id', requireAnyPermission(IMPORT_ANY), validate('idParam', 'params'), controller.cancelUploadPreview);

/* ---------- Analytics & mapped view: sale_cost_analytics_view ---------- */

router.get('/analytics/margin-analysis', requirePermission('sale_cost_analytics_view'), validate('saleCostAnalytics', 'query'), controller.getMarginAnalysis);
router.get('/analytics/master-sku-profitability', requirePermission('sale_cost_analytics_view'), validate('saleCostAnalytics', 'query'), controller.getMasterSkuProfitability);
router.get('/analytics/po-df-comparison', requirePermission('sale_cost_analytics_view'), validate('poDfAnalytics', 'query'), controller.getPoDfComparison);
router.get('/analytics/po-df', requirePermission('sale_cost_analytics_view'), validate('poDfAnalytics', 'query'), controller.getPoDfAnalytics);
router.get('/analytics/asins-with-both-po-df', requirePermission('sale_cost_analytics_view'), controller.getAsinsWithBothPoAndDf);
router.get('/mapped/complete-view', requirePermission('sale_cost_analytics_view'), validate('mappedView', 'query'), controller.getCompleteMappedView);

module.exports = router;
