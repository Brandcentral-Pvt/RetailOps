'use strict';

const { market } = require('./sellerSecurity');

async function admitSellerScrape(sellerId, userId, { asinIds, asinCodes, automatic = false } = {}) {
    const { getPool, sql } = require('../database/db');
    const { assertSyncExecutionAccess, syncError } = require('./sellerSyncExecutionAccess');
    const pool = await getPool();
    const { seller } = await assertSyncExecutionAccess({ pool, sql, sellerId, userId });
    const marketplace = market(seller.Marketplace);
    const selected = asinIds !== undefined || asinCodes !== undefined;
    if (automatic && process.env.AUTOMATION_ENABLED !== 'true') {
        return { sellerId, accepted: false, status: 'SKIPPED', total: 0 };
    }
    if (marketplace === 'ajio') {
        if (selected) throw syncError('seller_sync_marketplace', 'Ajio synchronization requires a whole-seller request.', 400);
        const result = await require('./ajioScraperService').scrapeAllSellerProducts(sellerId, {
            maxProducts: Number(process.env.AJIO_SCRAPER_CRON_MAX_PRODUCTS_PER_SELLER) || 10000,
            delayMs: Number(process.env.AJIO_SCRAPER_CRON_DELAY_MS) || 600,
            concurrency: Number(process.env.AJIO_SCRAPER_CONCURRENT_PAGES) || 2, full: false,
        });
        return { sellerId, provider: 'ajio', durable: false, accepted: true, status: result.skipped ? 'IN_PROGRESS' : 'FINISHED', result };
    }
    if (marketplace !== 'amazon.in') throw syncError('seller_sync_marketplace', 'This marketplace has no configured scraper.', 400);
    const runner = require('./playwrightScraperRunner');
    let asins = await runner.getSellerAsins(sellerId);
    if (selected) {
        const ids = new Set(asinIds || []);
        const codes = new Set((asinCodes || []).map(c => String(c).trim().toUpperCase()));
        asins = asins.filter(a => ids.has(a.Id) || codes.has(a.AsinCode));
    }
    if (!asins.length) throw syncError('seller_sync_empty', 'There are no eligible ASINs to synchronize.', 409);
    const receipt = await runner.startJob({ sellerId, asins, userId, jobType: 'SCRAPE', targetType: selected ? 'BULK' : 'SELLER' });
    if (!receipt?.jobId || receipt.accepted === false) throw syncError('seller_sync_not_accepted', 'The scraper did not accept this job.', 409);
    return { sellerId, provider: 'playwright', durable: true, ...receipt };
}

module.exports = { admitSellerScrape };
