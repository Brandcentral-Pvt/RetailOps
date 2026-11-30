const express = require('express');
const router = express.Router();
const marketSyncController = require('../controllers/marketDataSyncController');
const { authenticate, requirePermission, requireAnyPermission } = require('../middleware/auth');
const access=require('../middleware/sellerSyncAccess');

/**
 * Routes for Discreet Market Data Synchronization.
 * Uses 'market-sync' namespace to avoid provider exposure.
 */

// Basic health check for service
router.get('/status', authenticate, requirePermission('scraping_view'), marketSyncController.getSyncStatus);

// Sync status for specific seller
router.get('/sync/status/:sellerId', authenticate, requireAnyPermission(['scraping_view', 'scraping_manage']), access.singleSeller(false), marketSyncController.getSellerSyncStatus);

// Trigger Live Sync for specific seller
router.post('/sync/live/:sellerId', authenticate, requirePermission('scraping_manage'), access.singleSeller(), marketSyncController.triggerLiveSync);

// Diagnostic route
router.get('/ping', (req, res) => res.json({ message: 'market-sync router is active' }));

// Trigger sync for a specific ASIN
router.post('/sync/:id', authenticate, requirePermission('scraping_manage'), access.singleAsin, marketSyncController.syncAsin);

// Trigger global sync for all ASINs across all sellers
router.post('/sync-all', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.syncAllAsins);

// Trigger batch sync for all ASINs of a seller
router.post('/sync-all/:sellerId', authenticate, requirePermission('scraping_manage'), access.singleSeller(), marketSyncController.syncSellerAsins);

// Fetch and apply results for a task
router.post('/fetch-results/:sellerId', authenticate, requirePermission('scraping_manage'), access.singleSeller(), marketSyncController.fetchAndApplyResults);

// Ingest results from a specific task or latest task execution
router.post('/ingest-task', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.ingestTaskResults);

// Global ingestion trigger for all sellers
router.post('/ingest-all', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.syncAllSellersResults);

// Setup a new Octoparse Sync Task for a seller by duplicating the master template
router.post('/setup-task/:sellerId', authenticate, requirePermission('scraping_manage'), access.singleSeller(), marketSyncController.setupSellerTask);

// Handle sync data updates (e.g., from webhooks or manual updates)
router.post('/update', authenticate, requirePermission('scraping_manage'), access.bodyAsin, marketSyncController.handleSyncComplete);

// Task Pool Management
router.get('/pool-status', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.getPoolStatus);
router.post('/pool-tasks', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.uploadTaskPool);
router.post('/sync-pool', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.syncTaskPool);

// Real-time task status for all sellers
router.get('/tasks', authenticate, requirePermission('scraping_view'), marketSyncController.getGlobalSyncTasks);

// Bulk update seller task IDs
router.post('/bulk-update-tasks', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.bulkUpdateSellerTasks);

// Bulk inject ASIN URLs into associated Octoparse tasks
router.post('/bulk-inject-asins', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.bulkInjectAsinsToTasks);

// Start cloud extraction for a seller's task
router.post('/start-task/:sellerId', authenticate, requirePermission('scraping_manage'), access.singleSeller(), marketSyncController.startTask);

// Fetch and map results for a seller

// Bulk inject raw JSON data manually
router.post('/bulk-inject-json', authenticate, requirePermission('scraping_manage'), access.bodySeller, marketSyncController.bulkInjectJson);

// Global database integrity repair
router.post('/repair', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.triggerRepair);

// Global Live Sync - sync all sellers via Amazon Creators API
router.post('/sync-all-live', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.syncAllLiveSync);
router.get('/sync-all-live/status', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.getGlobalLiveSyncStatus);
router.post('/sync-all-live/abort', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.abortGlobalLiveSync);

// Live Sync an explicit set of ASINs (ASIN Manager selection) via the Creators API
router.post('/sync-asins-live', authenticate, requirePermission('scraping_manage'), access.bulkAsins, marketSyncController.syncAsinsLive);

// Creators API rate gate status + live daily quota remaining
router.get('/creators-rate/status', authenticate, requirePermission('scraping_view'), marketSyncController.getCreatorsRateStatus);

// Restart all Octoparse tasks: stop → clear locks → re-inject → start fresh
router.post('/restart-all', authenticate, requirePermission('scraping_manage'), access.globalSync, marketSyncController.restartAllOctoparseTasks);

module.exports = router;
