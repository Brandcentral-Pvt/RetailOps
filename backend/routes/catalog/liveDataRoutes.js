const express = require('express');
const router = express.Router();
const multer = require('multer');
const { auth, requirePermission, requireAnyPermission } = require('../../middleware/auth');
const ctrl = require('../../controllers/catalog/liveDataController');
const CreatorsApiCredentials = require('../../services/creatorsApiCredentials');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const SCRAPE_VIEW = requirePermission('scraping_view');
const SCRAPE_MANAGE = requirePermission('scraping_manage');
const CREDS_VIEW = requireAnyPermission(['apikeys_manage', 'settings_manage']);
const noStore = (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
};

// V1 API is disabled by default. Set LIVE_DATA_V1_ENABLED=true to re-enable.
const V1_ENABLED = process.env.LIVE_DATA_V1_ENABLED === 'true';

router.get('/metrics', auth, SCRAPE_VIEW, ctrl.getMetrics);

if (V1_ENABLED) {
    // V1 — legacy endpoints
    router.post('/fetch', auth, SCRAPE_MANAGE, ctrl.fetchLiveData);
    router.post('/upload', auth, SCRAPE_MANAGE, upload.single('file'), ctrl.uploadAndProcess);
    router.get('/progress/:jobId', auth, SCRAPE_VIEW, ctrl.getProgress);
    router.get('/results/:jobId', auth, SCRAPE_VIEW, ctrl.getResults);
    router.get('/download/:jobId', auth, SCRAPE_VIEW, ctrl.downloadResults);
    router.post('/cancel/:jobId', auth, SCRAPE_MANAGE, ctrl.cancelJob);
} else {
    // V1 — disabled, respond with a clear "use v2" message
    router.post('/fetch', auth, SCRAPE_MANAGE, ctrl.disabledV1);
    router.post('/upload', auth, SCRAPE_MANAGE, upload.single('file'), ctrl.disabledV1);
    router.get('/progress/:jobId', auth, SCRAPE_VIEW, ctrl.disabledV1);
    router.get('/results/:jobId', auth, SCRAPE_VIEW, ctrl.disabledV1);
    router.get('/download/:jobId', auth, SCRAPE_VIEW, ctrl.disabledV1);
    router.post('/cancel/:jobId', auth, SCRAPE_MANAGE, ctrl.disabledV1);
}

router.get('/creds-stats', auth, CREDS_VIEW, noStore, (req, res) => res.json({ success: true, data: CreatorsApiCredentials.getStats() }));

// V2 — locked to secondary credential only
router.post('/v2/fetch', auth, SCRAPE_MANAGE, ctrl.fetchLiveDataV2);
router.post('/v2/upload', auth, SCRAPE_MANAGE, upload.single('file'), ctrl.uploadAndProcessV2);
router.get('/v2/progress/:jobId', auth, SCRAPE_VIEW, ctrl.getProgressV2);
router.get('/v2/results/:jobId', auth, SCRAPE_VIEW, ctrl.getResultsV2);
router.get('/v2/download/:jobId', auth, SCRAPE_VIEW, ctrl.downloadResultsV2);
router.post('/v2/cancel/:jobId', auth, SCRAPE_MANAGE, ctrl.cancelJobV2);

// V3 — locked to the tertiary (.env) credential; requires auth + scraping RBAC.
router.get('/v3/metrics', auth, SCRAPE_VIEW, ctrl.getMetrics);
router.post('/v3/fetch', auth, SCRAPE_MANAGE, ctrl.fetchLiveDataV3);
router.post('/v3/upload', auth, SCRAPE_MANAGE, upload.single('file'), ctrl.uploadAndProcessV3);
router.get('/v3/progress/:jobId', auth, SCRAPE_VIEW, ctrl.getProgressV3);
router.get('/v3/results/:jobId', auth, SCRAPE_VIEW, ctrl.getResultsV3);
router.get('/v3/download/:jobId', auth, SCRAPE_VIEW, ctrl.downloadResultsV3);
router.post('/v3/cancel/:jobId', auth, SCRAPE_MANAGE, ctrl.cancelJobV3);

module.exports = router;
