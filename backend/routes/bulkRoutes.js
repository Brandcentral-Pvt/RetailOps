const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const upload = multer({ dest: 'uploads/temp/', limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 8 },
    fileFilter: (req, file, next) => {
        const accepted = req.path === '/octoparse-json' ? ['.json'] : ['.csv', '.xlsx', '.xls'];
        next(accepted.includes(path.extname(file.originalname).toLowerCase()) ? null : new Error('Unsupported catalog import file type.'), true);
    }
});
const { authenticate: protect, requirePermission } = require('../middleware/auth');
const receiveFile = (req, res, next) => upload.single('file')(req, res, error => {
    if (error) return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ success: false, error: error.code === 'LIMIT_FILE_SIZE' ? 'Catalog import files must be 10 MB or smaller.' : 'Invalid catalog import upload.' });
    next();
});

const {
    catalogSync,
    ajioBulkImport,
    tagsImport,
    downloadCatalogTemplate,
    octoparseJsonUpload
} = require('../controllers/bulkUploadController');

// Catalog sync - upload CSV with Parent ASIN, Child ASIN, SKU
router.post('/catalog-sync', protect, requirePermission('asinmanager_import'), receiveFile, catalogSync);

// Ajio specialized catalog import
router.post('/ajio-catalog-sync', protect, requirePermission('asinmanager_import'), receiveFile, ajioBulkImport);

// Tags import - upload CSV with ASIN codes and tags
router.post('/tags-import', protect, requirePermission('asinmanager_import'), receiveFile, tagsImport);

// Historical file import. Current scraper jobs publish their results directly.
router.post('/octoparse-json', protect, requirePermission('asinmanager_import'), receiveFile, octoparseJsonUpload);

// Download empty catalog template
router.get('/catalog-template', protect, requirePermission('asinmanager_import'), downloadCatalogTemplate);

module.exports = router;

