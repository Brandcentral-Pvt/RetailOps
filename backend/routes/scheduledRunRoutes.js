const express = require('express');
const router = express.Router();
const ScheduledRunController = require('../controllers/scheduledRunController');
const { authenticate: protect, requirePermission } = require('../middleware/auth');
const { createLimiter } = require('../middleware/rateLimiter');

const strictLimiter = createLimiter('STRICT');

// All scheduled runs endpoints are protected by authentication + RBAC
router.get('/', protect, requirePermission('scraping_view'), ScheduledRunController.getScheduledRuns);
router.get('/seller-logs/:sellerId', protect, requirePermission('scraping_view'), ScheduledRunController.getSellerLogs);
router.get('/seller-metrics', protect, requirePermission('scraping_view'), ScheduledRunController.getSellerMetrics);
router.get('/:id', protect, requirePermission('scraping_view'), ScheduledRunController.getScheduledRunDetails);
router.post('/trigger', protect, requirePermission('scraping_manage'), strictLimiter, ScheduledRunController.triggerScheduledRun);

module.exports = router;
