const express = require('express');
const router = express.Router();
const sellerController = require('../controllers/sellerController');
const sellerImports = require('../controllers/sellerImportController');
const sellerIntelligence = require('../controllers/sellerIntelligenceController');
const { authenticate, requirePermission } = require('../middleware/auth');

// Scope is enforced afresh inside the controller. Do not use the generic
// route cache or sanitizing validation middleware for credential writes.
router.get('/', authenticate, requirePermission('seller_view'), sellerController.getSellers);
router.get('/stats', authenticate, requirePermission('seller_view'), sellerController.getSellerStats);
router.get('/options', authenticate, requirePermission('seller_view'), sellerController.getSellerOptions);
// Reserved import routes precede the seller identity route.
router.get('/imports/template', authenticate, requirePermission('seller_manage'), sellerImports.template);
router.get('/imports', authenticate, requirePermission('seller_manage'), sellerImports.list);
router.post('/imports', authenticate, requirePermission('seller_manage'), sellerImports.stage);
router.get('/imports/:importId/errors', authenticate, requirePermission('seller_manage'), sellerImports.errors);
router.post('/imports/:importId/confirm', authenticate, requirePermission('seller_manage'), sellerImports.confirm);
router.post('/imports/:importId/cancel', authenticate, requirePermission('seller_manage'), sellerImports.cancel);
router.get('/imports/:importId', authenticate, requirePermission('seller_manage'), sellerImports.get);
router.get('/:id/task-routing-options', authenticate, requirePermission('seller_manage'), sellerController.getTaskOwnerOptions);
router.get('/:id/intelligence', authenticate, requirePermission('seller_view'), sellerIntelligence.get);
router.get('/:id', authenticate, requirePermission('seller_view'), sellerController.getSeller);
router.post('/', authenticate, requirePermission('seller_manage'), sellerController.createSeller);
router.put('/:id', authenticate, requirePermission('seller_manage'), sellerController.updateSeller);
router.delete('/:id', authenticate, requirePermission('seller_manage'), sellerController.deleteSeller);
router.post('/import', authenticate, requirePermission('seller_manage'), sellerController.importSellers);
module.exports=router;
