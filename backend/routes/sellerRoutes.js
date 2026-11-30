const express = require('express');
const router = express.Router();
const sellerController = require('../controllers/sellerController');
const { authenticate, requirePermission } = require('../middleware/auth');

// Scope is enforced afresh inside the controller. Do not use the generic
// route cache or sanitizing validation middleware for credential writes.
router.get('/', authenticate, requirePermission('seller_view'), sellerController.getSellers);
router.get('/stats', authenticate, requirePermission('seller_view'), sellerController.getSellerStats);
router.get('/options', authenticate, requirePermission('seller_view'), sellerController.getSellerOptions);
router.get('/:id', authenticate, requirePermission('seller_view'), sellerController.getSeller);
router.post('/', authenticate, requirePermission('seller_manage'), sellerController.createSeller);
router.put('/:id', authenticate, requirePermission('seller_manage'), sellerController.updateSeller);
router.delete('/:id', authenticate, requirePermission('seller_manage'), sellerController.deleteSeller);
router.post('/import', authenticate, requirePermission('seller_manage'), sellerController.importSellers);
module.exports=router;
