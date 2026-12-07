const express = require('express');
const router = express.Router();
const marketSyncController = require('../controllers/marketDataSyncController');
const { authenticate, requirePermission, requireAnyPermission } = require('../middleware/auth');
const access=require('../middleware/sellerSyncAccess');

/**
 * Routes for Discreet Market Data Synchronization.
 * Uses 'market-sync' namespace to avoid provider exposure.
 */

router.get('/status', authenticate, requirePermission('scraping_view'), marketSyncController.getSyncStatus);

router.get('/sync/status/:sellerId', authenticate, requireAnyPermission(['scraping_view', 'scraping_manage']), access.singleSeller(false), marketSyncController.getSellerSyncStatus);

router.post('/sync/live/:sellerId', authenticate, requirePermission('scraping_manage'), access.singleSeller(), marketSyncController.triggerLiveSync);

router.get('/ping', (req, res) => res.json({ message: 'market-sync router is active' }));

router.post('/sync/:id', authenticate, requirePermission('scraping_manage'), access.singleAsin, marketSyncController.syncAsin);

router.post('/sync-all', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.syncAllAsins);

router.post('/sync-all/:sellerId', authenticate, requirePermission('scraping_manage'), access.singleSeller(), marketSyncController.syncSellerAsins);



router.post('/update', authenticate, requirePermission('scraping_manage'), access.bodyAsin, marketSyncController.handleSyncComplete);

router.get('/tasks', authenticate, requirePermission('scraping_view'), marketSyncController.getGlobalSyncTasks);



router.post('/bulk-inject-json', authenticate, requirePermission('scraping_manage'), access.bodySeller, marketSyncController.bulkInjectJson);

router.post('/sync-all-live', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.syncAllLiveSync);
router.get('/sync-all-live/status', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.getGlobalLiveSyncStatus);
router.post('/sync-all-live/abort', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.abortGlobalLiveSync);

router.post('/sync-asins-live', authenticate, requirePermission('scraping_manage'), access.bulkAsins, marketSyncController.syncAsinsLive);

router.get('/creators-rate/status', authenticate, requirePermission('scraping_view'), marketSyncController.getCreatorsRateStatus);

module.exports = router;
