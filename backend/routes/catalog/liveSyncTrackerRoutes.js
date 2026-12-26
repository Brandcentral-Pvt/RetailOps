const express = require('express');
const router = express.Router();
const { auth, requirePermission } = require('../../middleware/auth');
const ctrl = require('../../controllers/catalog/liveSyncTrackerController');

router.get('/overview', auth, requirePermission('scraping_view'), ctrl.getOverview);
router.get('/sellers', auth, requirePermission('scraping_view'), ctrl.getSellers);
router.get('/seller/:sellerId', auth, requirePermission('scraping_view'), ctrl.getSellerDetail);
router.get('/activity', auth, requirePermission('scraping_view'), ctrl.getActivity);
router.post('/trigger', auth, requirePermission('scraping_manage'), ctrl.triggerSync);

module.exports = router;
