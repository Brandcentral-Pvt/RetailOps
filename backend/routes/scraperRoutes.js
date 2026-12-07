'use strict';
const express = require('express');
const router = express.Router();
const { sql, getPool } = require('../database/db');
const playwrightScraperService = require('../services/playwrightScraperService');
const scraperRunner = require('../services/playwrightScraperRunner');
const ajioScraperService = require('../services/ajioScraperService');
const { authenticate, requirePermission, requireAnyPermission } = require('../middleware/auth');
const access = require('../middleware/sellerSyncAccess');
const security = require('../services/sellerSecurity');
const { checkedScraperJob, listScraperJobs, publicDetail, scopedScraperStats, scopedSellerSummary } = require('../services/scraperJobAccess');

router.use((_req, res, next) => { res.set?.('Cache-Control', 'private, no-store'); next(); });

const canRead = requireAnyPermission(['scraping_view', 'scraping_manage']);
const canManage = requirePermission('scraping_manage');
function actorId(req) {
    const id = req.user?.Id || req.user?._id;
    if (typeof id !== 'string' || !id) throw security.deny('A synchronization account is required.');
    return id;
}
function sendError(res, err) {
    const status = Number(err.status || err.statusCode);
    if ([400, 403, 404, 409, 429].includes(status) && typeof err.code === 'string') {
        return res.status(status).json({ success: false, error: err.message, code: err.code });
    }
    console.error('[scraper operation failed]', err.code || err.name || 'unknown');
    return res.status(500).json({ success: false, error: 'Synchronization is unavailable. Please try again.' });
}
async function authorizedJob(req, pool) {
    return checkedScraperJob({ pool, sql, user: req.user, jobId: req.params.jobId });
}

// Ajio keeps its existing provider workflow. It does not return an Amazon job
// identifier or claim completion; durable Amazon status is a separate contract.
function startAjioScrape(seller, res) {
    ajioScraperService.scrapeAllSellerProducts(seller.Id, {
        maxProducts: parseInt(process.env.AJIO_SCRAPER_CRON_MAX_PRODUCTS_PER_SELLER || '10000', 10),
        delayMs: parseInt(process.env.AJIO_SCRAPER_CRON_DELAY_MS || '600', 10),
        concurrency: parseInt(process.env.AJIO_SCRAPER_CONCURRENT_PAGES || '2', 10),
        full: false,
    })
        .then(r => console.log(`[scraper] Ajio scrape finished: ${r.scraped} succeeded, ${r.failed} failed`))
        .catch(e => console.error('[scraper] Ajio scrape failed:', e.code || e.name));
    return res.json({ success: true, provider: 'ajio', durable: false, accepted: true, status: 'REQUESTED', message: 'Ajio synchronization requested. Progress is available in its provider workflow.' });
}

async function startSeller(req, res, sellerId) {
    const pool = await getPool();
    const seller = await security.checkedSeller({ pool, sql, user: req.user, id: sellerId, active: true });
    const { asinIds = [], onlyMissing = false } = req.body || {};
    if (!Array.isArray(asinIds) || typeof onlyMissing !== 'boolean') throw security.invalid('Invalid catalog selection.');
    if (security.market(seller.Marketplace) === 'ajio') {
        if (asinIds.length) throw security.invalid('Selected-record synchronization is not supported by this Ajio endpoint.');
        return startAjioScrape(seller, res);
    }
    if (!/^amazon(?:[._ -]|$)/i.test(seller.Marketplace || '')) throw security.invalid('This marketplace has no configured scraper.');
    let asins;
    if (asinIds.length) {
        await access.checkAsinRows(req, asinIds);
        const ids = [...new Set(asinIds)];
        asins = (await pool.request().input('ids', sql.NVarChar(sql.MAX), JSON.stringify(ids))
            .input('sellerId', sql.VarChar(50), sellerId)
            .query('SELECT Id,AsinCode,SellerId FROM dbo.Asins WHERE SellerId=@sellerId AND Id IN (SELECT value FROM OPENJSON(@ids))')).recordset;
        if (asins.length !== ids.length) throw security.deny('Every selected catalog record must belong to this seller.');
    } else {
        asins = await scraperRunner.getSellerAsins(sellerId, { onlyMissing });
    }
    if (!asins.length) return res.json({ success: true, status: 'SKIPPED', message: 'No eligible catalog records to synchronize.', total: 0 });
    const result = await scraperRunner.startJob({ sellerId, asins, userId: actorId(req) });
    return res.json({ success: true, ...result });
}

// Browser health requires the same permission as the scraper workspace.
router.get('/health', authenticate, canRead, async (req, res) => {
    try {
        const browser = await playwrightScraperService.getBrowser();
        res.json({ success: true, ready: true, browserVersion: browser.version(), headless: playwrightScraperService.headless });
    } catch (err) {
        res.status(503).json({ success: false, ready: false, error: 'Scraper browser is unavailable.' });
    }
});

// Arbitrary provider queries are reserved for unrestricted operators.
router.post('/test', authenticate, canManage, access.globalSync, async (req, res) => {
    try {
        const asin = req.body?.asin;
        if (typeof asin !== 'string' || !/^[A-Z0-9]{10}$/.test(asin)) throw security.invalid('One valid Amazon ASIN is required.');
        res.json({ success: true, data: await playwrightScraperService.scrapeAsin(asin) });
    } catch (err) { sendError(res, err); }
});

router.post('/scrape/start', authenticate, canManage, access.bodySeller, async (req, res) => {
    try { await startSeller(req, res, req.body.sellerId); }
    catch (err) { sendError(res, err); }
});

router.post('/scrape/start-bulk', authenticate, canManage, access.bulkAsins, async (req, res) => {
    try {
        const pool = await getPool(), ids = [...new Set(req.body.asinIds)];
        const asins = (await pool.request().input('ids', sql.NVarChar(sql.MAX), JSON.stringify(ids))
            .query('SELECT Id,AsinCode,SellerId FROM dbo.Asins WHERE Id IN (SELECT value FROM OPENJSON(@ids))')).recordset;
        if (asins.length !== ids.length) throw security.deny('A selected catalog record is no longer available.');
        const result = await scraperRunner.startJob({ asins, userId: actorId(req), jobType: 'SCRAPE', targetType: 'BULK' });
        res.json({ success: true, ...result });
    } catch (err) { sendError(res, err); }
});

router.get('/scrape/status/:jobId', authenticate, canRead, async (req, res) => {
    try { res.json({ success: true, job: await authorizedJob(req, await getPool()) }); }
    catch (err) { sendError(res, err); }
});

router.post('/scrape/cancel/:jobId', authenticate, canManage, async (req, res) => {
    try {
        await authorizedJob(req, await getPool());
        const result = await scraperRunner.cancelJob(req.params.jobId, actorId(req));
        res.json({ success: true, ...result });
    } catch (err) { sendError(res, err); }
});

router.post('/scrape/retry/:jobId', authenticate, canManage, async (req, res) => {
    try {
        await authorizedJob(req, await getPool());
        const result = await scraperRunner.retryJob(req.params.jobId, actorId(req));
        res.json({ success: true, ...result });
    } catch (err) { sendError(res, err); }
});

router.get('/jobs', authenticate, canRead, async (req, res) => {
    try {
        const raw = req.query.limit;
        if (raw !== undefined && (typeof raw !== 'string' || !/^\d+$/.test(raw))) throw security.invalid('Invalid job history limit.');
        const jobs = await listScraperJobs({ pool: await getPool(), sql, user: req.user, limit: raw === undefined ? 20 : Number(raw), status: req.query.status });
        res.json({ success: true, jobs });
    } catch (err) { sendError(res, err); }
});

router.get('/jobs/:jobId/details', authenticate, canRead, async (req, res) => {
    try {
        await authorizedJob(req, await getPool());
        const details = await scraperRunner.getJobDetails(req.params.jobId);
        res.json({ success: true, details: details.map(publicDetail) });
    } catch (err) { sendError(res, err); }
});

router.get('/stats', authenticate, canRead, async (req, res) => {
    try {
        const stats = await scopedScraperStats({ pool: await getPool(), sql, user: req.user });
        res.json({ success: true, stats });
    } catch (err) { sendError(res, err); }
});

router.get('/adaptive-concurrency', authenticate, canRead, access.globalSync, async (req, res) => {
    try { res.json({ success: true, adaptive: playwrightScraperService.getAdaptiveStats() }); }
    catch (err) { sendError(res, err); }
});

router.get('/sellers/summary', authenticate, canRead, async (req, res) => {
    try { res.json({ success: true, sellers: await scopedSellerSummary({ pool: await getPool(), sql, user: req.user }) }); }
    catch (err) { sendError(res, err); }
});

router.post('/sync-seller/:sellerId', authenticate, canManage, access.singleSeller(), async (req, res) => {
    try { await startSeller(req, res, req.params.sellerId); }
    catch (err) { sendError(res, err); }
});

router.get('/sync-status/:sellerId', authenticate, canRead, access.singleSeller(false), async (req, res) => {
    try {
        const pool = await getPool(), sellerId = req.params.sellerId;
        const [seller, jobs, counts] = await Promise.all([
            pool.request().input('id', sql.VarChar(50), sellerId)
                .query('SELECT Id,Name,Marketplace FROM dbo.Sellers WHERE Id=@id'),
            listScraperJobs({ pool, sql, user: req.user, sellerId, limit: 1 }),
            pool.request().input('sellerId', sql.VarChar(50), sellerId).query(`SELECT COUNT(*) AS TotalAsins,
                SUM(CASE WHEN LastSyncSource='SCRAPER' THEN 1 ELSE 0 END) AS scraperSynced,
                SUM(CASE WHEN LastSyncSource='LIVE' THEN 1 ELSE 0 END) AS liveSynced,
                SUM(CASE WHEN ScrapeStatus='COMPLETED' THEN 1 ELSE 0 END) AS scrapedOk,
                SUM(CASE WHEN ScrapeStatus='FAILED' THEN 1 ELSE 0 END) AS scrapedFailed,
                MAX(LastScrapedAt) AS lastScrapedAt FROM dbo.Asins WHERE SellerId=@sellerId`),
        ]);
        const row = counts.recordset[0] || {};
        res.json({ success: true, seller: seller.recordset[0] || null, lastJob: jobs[0] || null,
            summary: { totalAsins: row.TotalAsins || 0, scraperSynced: row.scraperSynced || 0,
                liveSynced: row.liveSynced || 0,
                scrapedOk: row.scrapedOk || 0, scrapedFailed: row.scrapedFailed || 0, lastScrapedAt: row.lastScrapedAt || null } });
    } catch (err) { sendError(res, err); }
});

module.exports = router;
