const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const { randomUUID } = require('node:crypto');
const asinController = require('../controllers/asinController');
const tagController = require('../controllers/tagController');
const { authenticate: protect, requirePermission } = require('../middleware/auth');
const { invalidateCache } = require('../middleware/cache');
const sellerAccess=require('../middleware/sellerSyncAccess');
const security = require('../services/sellerSecurity');
const catalogAccess = require('../services/asinCatalogAccess');
const guard = fn => async (req, res, next) => {
  try { await fn(req); next(); } catch (error) { security.sendError(res, error); }
};
const record = (field, active = false) => guard(req => sellerAccess.checkAsinRows(req, [req.params[field]], { active }));
const batch = (field) => guard(req => sellerAccess.checkAsinRows(req, catalogAccess.idsOf(req.body[field])));
const allCatalog = guard(req => security.assertGlobal(req.user));
const { getTagsHistory, getTagsSummary } = require('../controllers/tagsHistoryController');

// Configure multer for CSV uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, 'uploads/');
  },
  filename: (req, file, cb) => {
    cb(null, `asin-import-${randomUUID()}${path.extname(file.originalname).toLowerCase()}`);
  }
});

const upload = multer({ 
  storage,
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === '.csv' || ext === '.txt' || ext === '.xlsx' || ext === '.xls') {
      cb(null, true);
    } else {
      cb(new Error('Only CSV, TXT, XLS, and XLSX files are allowed'));
    }
  },
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 8 }
});
const receiveImportFile = (req, res, next) => upload.single('file')(req, res, error => {
  if (error) return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ success: false, error: error.code === 'LIMIT_FILE_SIZE' ? 'Catalog import files must be 10 MB or smaller.' : 'Invalid catalog import upload.' });
  next();
});

// Priority Actions
router.get('/health-check/tags', (req, res) => res.json({ success: true, message: 'Tags routes are definitely active' }));
router.get('/:asinId/tags-history', protect, requirePermission('asinmanager_view'), record('asinId'), getTagsHistory);
router.get('/:asinId/tags-summary', protect, requirePermission('asinmanager_view'), record('asinId'), getTagsSummary);
router.put('/:asinId/tags', protect, requirePermission('asinmanager_manage'), record('asinId', true), tagController.updateAsinTags);

router.post('/:id/generate-images', protect, requirePermission('asinmanager_manage'), record('id', true), asinController.generateImages);

// Search and stats
router.get('/search', protect, requirePermission('asinmanager_view'), asinController.searchAsins);
router.get('/stats', protect, requirePermission('asinmanager_view'), asinController.getAsinStats);
router.get('/filters', protect, requirePermission('asinmanager_view'), asinController.getAsinFilterOptions);
router.get('/brands', protect, requirePermission('asinmanager_view'), asinController.getAsinBrands);
router.get('/lqs-top', protect, requirePermission('asinmanager_view'), asinController.getAsinsByLQS);

// Parent view & auto-tags — must be before /:id to avoid conflict
router.get('/parent-view', protect, requirePermission('asinmanager_view'), asinController.getParentView);
router.get('/parent-view/children/:parentAsin', protect, requirePermission('asinmanager_view'), asinController.getParentChildren);
router.post('/auto-tags/run', protect, requirePermission('asinmanager_manage'), allCatalog, asinController.runAutoTags);

// Main routes
router.get('/', protect, requirePermission('asinmanager_view'), asinController.getAsins);
router.get('/all', protect, requirePermission('asinmanager_view'), asinController.getAllAsinsWithHistory);
router.get('/seller/:sellerId', protect, requirePermission('asinmanager_view'), sellerAccess.singleSeller(false), asinController.getAsinsBySeller);
router.get('/repair-status/:sellerId', protect, requirePermission('asinmanager_view'), sellerAccess.singleSeller(false), asinController.getRepairJobStatus);
router.post('/repair/:sellerId', protect, requirePermission('asinmanager_manage'), requirePermission('scraping_manage'), sellerAccess.singleSeller(true), asinController.repairIncompleteAsins);


// Trends and week history
router.get('/:id/trends', protect, requirePermission('asinmanager_view'), record('id'), asinController.getAsinTrends);
router.get('/:id/subbsr-trend', protect, requirePermission('asinmanager_view'), record('id'), asinController.getSubBsrTrend);
router.put('/:id/week-history', protect, requirePermission('asinmanager_manage'), record('id', true), asinController.updateWeekHistory);

// CRUD operations — writes invalidate the asin:meta cache (/stats, /filters, /brands)
router.post('/', protect, requirePermission('asinmanager_manage'), sellerAccess.catalogSeller('seller'), invalidateCache('asin:meta'), asinController.createAsin);
router.post('/match', protect, requirePermission('asinmanager_view'), sellerAccess.catalogSeller('sellerId',false), asinController.matchAsins);

router.post('/bulk', protect, requirePermission('asinmanager_manage'), sellerAccess.catalogSeller('sellerId'), invalidateCache('asin:meta'), asinController.createAsins);
router.post('/bulk-delete', protect, requirePermission('asinmanager_manage'), sellerAccess.catalogAsins('ids'), invalidateCache('asin:meta'), asinController.bulkDeleteAsins);
router.post('/bulk-update', protect, requirePermission('asinmanager_manage'), sellerAccess.catalogAsins('ids'), invalidateCache('asin:meta'), asinController.bulkUpdateAsins);
router.post('/bulk-week-history', protect, requirePermission('asinmanager_manage'), asinController.bulkUpdateWeekHistory);
router.post('/import-csv', protect, requirePermission('asinmanager_import'), receiveImportFile, asinController.importFromCsv);
router.post('/bulk-upload-all-sellers', protect, requirePermission('asinmanager_import'), receiveImportFile, asinController.bulkUploadAllSellers);
router.post('/recalculate-lqs', protect, requirePermission('asinmanager_manage'), batch('ids'), asinController.recalculateLqs);

// Raw data upload endpoints (Octoparse format)
router.post('/upload-raw', protect, requirePermission('asinmanager_manage'), asinController.uploadRawAsins);
router.post('/parse-test', protect, requirePermission('asinmanager_manage'), asinController.testParseRaw);

router.post('/export', protect, requirePermission('asinmanager_export'), asinController.exportData);
router.get('/full-export', protect, requirePermission('asinmanager_export'), asinController.fullExport);

// Tags routes — must be before /:id to avoid conflict
router.get('/tags', protect, requirePermission('asinmanager_view'), tagController.getTags);
router.get('/tags/template', protect, requirePermission('asinmanager_export'), tagController.downloadTagsTemplate);
router.post('/bulk-tags', protect, requirePermission('asinmanager_manage'), batch('asinIds'), tagController.bulkUpdateTags);
router.post('/tags/bulk', protect, requirePermission('asinmanager_import'), receiveImportFile, require('../controllers/bulkUploadController').tagsImport);

router.get('/predefined-tags', protect, requirePermission('asinmanager_view'), tagController.getPredefinedTags);
router.post('/predefined-tags', protect, requirePermission('asinmanager_manage'), allCatalog, tagController.addPredefinedTag);
router.put('/predefined-tags/:id', protect, requirePermission('asinmanager_manage'), allCatalog, tagController.updatePredefinedTag);
router.delete('/predefined-tags/:id', protect, requirePermission('asinmanager_manage'), allCatalog, tagController.deletePredefinedTag);

router.get('/:id', protect, requirePermission('asinmanager_view'), record('id'), asinController.getAsin);
router.put('/:id', protect, requirePermission('asinmanager_manage'), sellerAccess.catalogAsins('id'), invalidateCache('asin:meta'), asinController.updateAsin);
router.delete('/:id', protect, requirePermission('asinmanager_manage'), sellerAccess.catalogAsins('id'), invalidateCache('asin:meta'), asinController.deleteAsin);

module.exports = router;
