const { isGlobalUserRole } = require('../utils/roleUtils');
const { sql, getPool } = require('../database/db');
const marketDataSyncService = require('../services/marketDataSyncService');
const liveDataSyncService = require('../services/liveDataSyncService');
const { updateSellerAsinCount } = require('./asinController');
const { assertSyncExecutionAccess, syncError } = require('../services/sellerSyncExecutionAccess');
const { runId: validateLiveRunId } = require('../services/sellerLiveSyncStore');

function syncActorId(req) {
    const id = req.user?.Id || req.user?._id;
    if (typeof id !== 'string' || !id || id.length > 50) throw syncError('seller_sync_actor_required', 'A current authenticated account is required.', 401);
    return id;
}

function syncFailure(res, error) {
    const known = /^(seller_sync_|scraper_|invalid_)/.test(error.code || '');
    const status = known ? error.statusCode || error.status || 500 : 500;
    return res.status(status >= 400 && status < 600 ? status : 500).json({
        success: false, code: known ? error.code : 'seller_sync_failed',
        error: known ? error.message : 'Synchronization could not be accepted. Try again.',
    });
}

async function startInHouseScrape(seller, userId, selectedIds = null) {
    const marketplace = String(seller.Marketplace || '').toLowerCase();
    if (marketplace === 'ajio') {
        const result = await require('../services/ajioScraperService').scrapeAllSellerProducts(seller.Id, {
            maxProducts: parseInt(process.env.AJIO_SCRAPER_CRON_MAX_PRODUCTS_PER_SELLER || '10000', 10),
            delayMs: parseInt(process.env.AJIO_SCRAPER_CRON_DELAY_MS || '600', 10),
            concurrency: parseInt(process.env.AJIO_SCRAPER_CONCURRENT_PAGES || '2', 10), full: false,
        });
        return { provider: 'ajio', durable: false, status: result.skipped ? 'IN_PROGRESS' : 'FINISHED', result };
    }
    if (!marketplace.startsWith('amazon')) throw syncError('seller_sync_marketplace', 'This seller marketplace has no configured scraper.', 400);
    const runner = require('../services/playwrightScraperRunner');
    let asins = await runner.getSellerAsins(seller.Id);
    if (selectedIds) {
        const selected = new Set(selectedIds);
        asins = asins.filter(a => selected.has(a.Id));
    }
    if (!asins.length) throw syncError('seller_sync_empty', 'There are no eligible ASINs to synchronize.', 409);
    const result = await runner.startJob({ sellerId: seller.Id, asins, userId, jobType: 'SCRAPE', targetType: 'SELLER' });
    if (!result?.jobId || result.accepted === false) throw syncError('seller_sync_not_accepted', 'The scraper did not accept this job.', 409);
    return { provider: 'playwright', durable: true, ...result };
}

async function admitSellerScrape(sellerId, userId, options = {}) {
    const pool = await getPool();
    await assertSyncExecutionAccess({ pool, sql, sellerId, userId });
    const seller = (await pool.request().input('id', sql.VarChar(50), sellerId)
        .query('SELECT * FROM dbo.Sellers WHERE Id=@id;')).recordset[0];
    const rows = (await pool.request().input('sellerId', sql.VarChar(50), sellerId)
        .query(`SELECT Id,AsinCode FROM dbo.Asins WHERE SellerId=@sellerId AND SellerPauseOwned=0
            AND (Status IS NULL OR Status NOT IN('Archived','Inactive','Paused'));`)).recordset;
    const selected = options.targetAsins ? rows.filter(a => options.targetAsins.includes(a.Id)) : rows;
    if (!selected.length) throw syncError('seller_sync_empty', 'There are no eligible ASINs to synchronize.', 409);
    if (marketDataSyncService.isConfigured() && process.env.AUTOMATION_ENABLED === 'true') {
        // This provider retains its own task monitoring. Its response must not
        // pretend to be a durable Playwright/live run or rewrite lifecycle.
        await assertSyncExecutionAccess({ pool, sql, sellerId, userId });
        const accepted = await marketDataSyncService.syncSellerAsinsToOctoparse(sellerId, {
            triggerScrape: true, fullSync: options.fullSync === true, forceReRun: options.forceReRun === true,
            targetAsins: selected.map(a => a.Id), userId,
        });
        if (!accepted) throw syncError('seller_sync_not_accepted', 'The provider did not accept this synchronization request.', 409);
        return { sellerId, provider: 'octoparse', durable: false, status: 'REQUESTED', accepted: true };
    }
    return { sellerId, accepted: true, ...await startInHouseScrape(seller, userId, selected.map(a => a.Id)) };
}

/**
 * Helper to validate identifiers and generate correct marketplace URLs,
 * filtering out mismatched cross-market patterns to protect tracker pipelines.
 */
const generateAndValidateMarketplaceUrls = (asins, seller) => {
    const isAjio = seller.Marketplace && seller.Marketplace.toLowerCase() === 'ajio';
    const urls = [];
    let skipped = 0;

    for (const a of asins) {
        const rawCode = (a.AsinCode || '').trim();
        if (!rawCode) continue;

        const isUrl = rawCode.startsWith('http://') || rawCode.startsWith('https://');
        let skip = false;

        if (isAjio) {
            if (isUrl && (rawCode.includes('amazon') || rawCode.includes('/dp/'))) {
                skip = true;
            } else if (!isUrl) {
                // Amazon ASIN pattern (usually starts with B)
                if (/^B[0-9A-Z]{9}$/i.test(rawCode)) {
                    skip = true;
                }
            }
        } else {
            if (isUrl && rawCode.includes('ajio')) {
                skip = true;
            } else if (!isUrl) {
                // Ajio numeric identifier pattern (12 digits)
                if (/^\d{12}$/.test(rawCode)) {
                    skip = true;
                }
            }
        }

        if (skip) {
            skipped++;
            continue;
        }

        if (isUrl) {
            urls.push(rawCode);
        } else {
            urls.push(isAjio ? `https://www.ajio.com/p/${rawCode}` : `https://www.amazon.in/dp/${rawCode}`);
        }
    }
    return { urls, skipped, isAjio };
};

/**
 * Controller for discreet Market Data Synchronization.
 */
exports.syncAsin = async (req, res) => {
    try {
        const userId = syncActorId(req);
        const pool = await getPool();
        const asin = (await pool.request().input('id', sql.VarChar(50), req.params.id)
            .query('SELECT Id,SellerId FROM dbo.Asins WHERE Id=@id;')).recordset[0];
        if (!asin?.SellerId) throw syncError('seller_sync_asin_not_found', 'ASIN not found.', 404);
        const accepted = await admitSellerScrape(asin.SellerId, userId, { targetAsins: [asin.Id] });
        return res.json({ success: true, ...accepted });
    } catch (error) { return syncFailure(res, error); }
};

/**
 * Handle manual completion/webhooks for sync completion.
 */
exports.handleSyncComplete = async (req, res) => {
    try {
        const { asinId, rawData } = req.body || {};

        // This would typically be a webhook from the provider
        // but can be triggered manually for direct API updates.
        const updatedAsin = await marketDataSyncService.updateAsinMetrics(asinId, rawData);

        res.json({
            success: true,
            message: 'Market metrics updated successfully',
            data: updatedAsin
        });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * Trigger batch sync for all active ASINs of a seller.
 */
exports.syncSellerAsins = async (req, res) => {
    try {
        const accepted = await admitSellerScrape(req.params.sellerId, syncActorId(req), {
            fullSync: req.body?.fullSync === true || req.query?.fullSync === 'true',
            forceReRun: req.body?.forceReRun === true || req.query?.forceReRun === 'true',
        });
        return res.json({ success: true, ...accepted });
    } catch (error) { return syncFailure(res, error); }
};

/** Admit each eligible seller before reporting its accepted job. */
exports.syncAllAsins = async (req, res) => {
    try {
        const userId = syncActorId(req);
        const pool = await getPool();
        const role = req.user?.role?.Name || req.user?.role?.name || req.user?.role;
        const sellers = (await pool.request()
            .input('global', sql.Bit, isGlobalUserRole(role))
            .input('assigned', sql.NVarChar(sql.MAX), JSON.stringify(req.user?.assignedSellers || []))
            .query(`SELECT s.Id FROM dbo.Sellers s WHERE s.IsActive=1
                AND (@global=1 OR s.Id IN(SELECT value FROM OPENJSON(@assigned)))
                AND EXISTS(SELECT 1 FROM dbo.Asins a WHERE a.SellerId=s.Id AND a.SellerPauseOwned=0
                    AND (a.Status IS NULL OR a.Status NOT IN('Archived','Inactive','Paused')));`)).recordset;
        const results = [];
        // Bounded admission preserves each provider's own rate and task locks.
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(2, sellers.length) }, async () => {
            while (next < sellers.length) {
                const sellerId = sellers[next++].Id;
                try { results.push({ success: true, ...await admitSellerScrape(sellerId, userId, { fullSync: true }) }); }
                catch (error) { results.push({ sellerId, success: false, code: error.code || 'seller_sync_failed', error: 'Synchronization was not accepted for this seller.' }); }
            }
        }));
        const accepted = results.filter(r => r.success);
        return res.json({ success: accepted.length > 0 || !sellers.length, accepted: accepted.length,
            failed: results.length - accepted.length, count: accepted.reduce((n, r) => n + (r.total || 0), 0), results });
    } catch (error) { return syncFailure(res, error); }
};

/**
 * Fetch results from provider and apply to ASINs.
 */
exports.fetchAndApplyResults = async (req, res) => {
    try {
        const { sellerId } = req.params;
        const pool = await getPool();

        // 1. Fetch Seller
        const sellerResult = await pool.request()
            .input('id', sql.VarChar, sellerId)
            .query("SELECT OctoparseId FROM Sellers WHERE Id = @id");

        const seller = sellerResult.recordset[0];
        if (!seller || !seller.OctoparseId) {
            return res.status(404).json({ success: false, error: 'Seller or Sync Task not found' });
        }

        // 2. Retrieve results from Octoparse
        const data = await marketDataSyncService.retrieveResults(seller.OctoparseId);

        if (!data || data.length === 0) {
            return res.json({ success: true, message: 'No new data found from provider' });
        }

        // 3. Process batch results
        const batchResult = await marketDataSyncService.processBatchResults(sellerId, data);
        const updatedCount = typeof batchResult === 'object' && batchResult !== null ? (batchResult.updatedCount || 0) : (batchResult || 0);
        
        // Update seller counts
        await updateSellerAsinCount(sellerId);

        res.json({
            success: true,
            message: `Processed ${data.length} items, updated ${updatedCount} ASINs via high-performance bulk link.`,
            count: updatedCount
        });
    } catch (error) {
        console.error('Fetch Results Error:', error.message);
        res.status(500).json({ success: false, error: 'Failed to fetch and apply results: ' + error.message });
    }
};

/**
 * Ingest all results from a specific task or latest task execution.
 * This is used for bulk discovery and adding new ASINs.
 */
exports.ingestTaskResults = async (req, res) => {
    try {
        const { taskId, executionId, sellerId } = req.body || {};
        const pool = await getPool();

        if (!taskId && !executionId) {
            return res.status(400).json({ success: false, error: 'Task ID or Execution ID required' });
        }

        // 1. Identify Seller
        let seller;
        if (sellerId) {
            const result = await pool.request()
                .input('id', sql.VarChar, sellerId)
                .query("SELECT * FROM Sellers WHERE Id = @id");
            seller = result.recordset[0];
        } else if (taskId) {
            const result = await pool.request()
                .input('taskId', sql.NVarChar, taskId)
                .query("SELECT * FROM Sellers WHERE OctoparseId = @taskId");
            seller = result.recordset[0];
        }

        if (!seller) {
            return res.status(404).json({ success: false, error: 'Target Seller not found for this task' });
        }

        // 2. Resolve Execution ID
        let targetExecutionId = executionId;
        if (!targetExecutionId && (taskId || seller.OctoparseId)) {
            // Silent execution lookup
            targetExecutionId = await marketDataSyncService.getLatestExecutionId(taskId || seller.OctoparseId);
        }

        if (!targetExecutionId) {
            return res.status(404).json({ success: false, error: 'No execution ID found for this task' });
        }

        // 3. Fetch Data
        // Silent ingestion
        const data = await marketDataSyncService.retrieveResults(taskId || seller.OctoparseId, targetExecutionId);

        if (!data || data.length === 0) {
            return res.json({ success: true, message: 'No data found in execution', count: 0 });
        }

        // 4. Process & Discover ASINs
        const batchResult = await marketDataSyncService.processBatchResults(seller.Id, data);
        const updatedCount = typeof batchResult === 'object' && batchResult !== null ? (batchResult.updatedCount || 0) : (batchResult || 0);
        
        res.json({
            success: true,
            message: `Successfully processed ${data.length} records and updated ${updatedCount} existing ASINs.`,
            count: updatedCount
        });
    } catch (error) {
        console.error('Ingest Results Error:', error.message);
        res.status(500).json({ success: false, error: 'Failed to ingest results: ' + error.message });
    }
};

/**
 * Setup a new Octoparse Sync Task for a seller by duplicating the master template.
 */
exports.setupSellerTask = async (req, res) => {
    try {
        const { sellerId } = req.params;
        const pool = await getPool();

        const sellerResult = await pool.request()
            .input('id', sql.VarChar, sellerId)
            .query("SELECT * FROM Sellers WHERE Id = @id");

        const seller = sellerResult.recordset[0];
        if (!seller) {
            return res.status(404).json({ success: false, error: 'Seller not found' });
        }

        // 1. Assign from Pool (Fallback to duplication if pool empty - but pool is preferred now)
        console.log(`🤖 Setting up auto-sync task for ${seller.Name}...`);
        
        let newTaskId = await marketDataSyncService.assignTaskFromPool(sellerId);
        
        if (!newTaskId) {
            // Attempt Duplication
            try {
                newTaskId = await marketDataSyncService.duplicateTask(seller.Name);
                
                // Update Seller with Task ID
                await pool.request()
                    .input('id', sql.VarChar, sellerId)
                    .input('taskId', sql.NVarChar, newTaskId)
                    .query("UPDATE Sellers SET OctoparseId = @taskId WHERE Id = @id");
            } catch (dupError) {
                return res.status(400).json({ 
                    success: false, 
                    error: 'Auto-duplication failed and no available tasks in the pool. Please upload more Task IDs to the management pool.' 
                });
            }
        }
        
        // 2. Initial URL Injection (Fetch active/error/pending ASINs)
        const asinsResult = await pool.request()
            .input('sellerId', sql.VarChar, sellerId)
            .query("SELECT AsinCode FROM Asins WHERE SellerId = @sellerId AND (Status IS NULL OR Status != 'Inactive')");
        
        const asins = asinsResult.recordset;
        if (asins.length > 0) {
            const { urls, skipped, isAjio } = generateAndValidateMarketplaceUrls(asins, seller);
            if (urls.length > 0) {
                await marketDataSyncService.updateTaskUrlsWithFile(newTaskId, urls, isAjio);
                console.log(`✅ Injected ${urls.length} marketplace URLs into new task: ${newTaskId}${skipped > 0 ? ` (${skipped} skipped)` : ''}`);
            } else {
                console.warn(`⚠️ No valid identifiers aligned with marketplace for ${seller.Name} during initial injection.`);
            }
        }

        res.json({
            success: true,
            message: `Market sync task successfully linked/allocated for ${seller.Name}`,
            taskId: newTaskId,
            asinsLinked: asins.length
        });
    } catch (error) {
        console.error('Setup Seller Task Error:', error.message);
        res.status(500).json({ success: false, error: 'Failed to setup market sync task: ' + error.message });
    }
};

/**
 * Bulk upload task IDs to the pool.
 */
exports.uploadTaskPool = async (req, res) => {
    try {
        const userRole = req.user.role?.Name || req.user.role?.name || req.user.role;
        const isGlobalUser = isGlobalUserRole(userRole);
        if (!isGlobalUser) {
            return res.status(403).json({ success: false, error: 'Unauthorized to upload task pool' });
        }

        const { taskIds } = req.body || {};
        
        if (!taskIds || !Array.isArray(taskIds)) {
            return res.status(400).json({ success: false, error: 'Invalid Task IDs list. Expected an array of strings.' });
        }

        const result = await marketDataSyncService.importTaskPool(taskIds);
        
        res.json({
            success: true,
            message: `Successfully updated task pool. ${result.added} new tasks added.`,
            stats: result.stats
        });
    } catch (error) {
        console.error('Upload Task Pool Error:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * Get the current status of the task pool.
 */
exports.getPoolStatus = async (req, res) => {
    try {
        const stats = await marketDataSyncService.getPoolStats();
        res.json({ success: true, stats });
    } catch (error) {
        console.error('Get Pool Status Controller Error:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * Sync all tasks from Octoparse API to the local task pool.
 */
exports.syncTaskPool = async (req, res) => {
    try {
        const userRole = req.user.role?.Name || req.user.role?.name || req.user.role;
        const isGlobalUser = isGlobalUserRole(userRole);
        if (!isGlobalUser) {
            return res.status(403).json({ success: false, error: 'Unauthorized to sync task pool' });
        }

        const result = await marketDataSyncService.syncOctoparseTasksToPool();
        
        res.json({
            success: true,
            ...result
        });
    } catch (error) {
        console.error('Sync Task Pool Error:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * Trigger concurrent recovery for ASINs with missing critical data.
 */
exports.recoverMissingData = async (req, res) => {
    try {
        const userRole = req.user.role?.Name || req.user.role?.name || req.user.role;
        const isGlobalUser = isGlobalUserRole(userRole);
        if (!isGlobalUser) {
            return res.status(403).json({ success: false, error: 'Unauthorized to trigger missing data recovery' });
        }

        console.log('🔍 Manual trigger: Missing Data Recovery...');
        const SchedulerService = require('../services/schedulerService');
        
        // Fire and forget background process
        setTimeout(async () => {
            await SchedulerService.runMissingDataRecovery();
        }, 0);

        res.json({
            success: true,
            message: 'Concurrent missing data recovery initiated in the background'
        });
    } catch (error) {
        console.error('Missing Data Recovery Trigger Error:', error.message);
        res.status(500).json({ success: false, error: 'Failed to initiate recovery' });
    }
};

/**
 * Global ingestion trigger: Checks and imports results for ALL active sellers in the background.
 */
exports.syncAllSellersResults = async (req, res) => {
    try {
        const userRole = req.user.role?.Name || req.user.role?.name || req.user.role;
        const isGlobalUser = isGlobalUserRole(userRole);
        if (!isGlobalUser) {
            return res.status(403).json({ success: false, error: 'Unauthorized to trigger global results ingestion' });
        }

        console.log('🗳️ Global ingestion triggered (Fetch all Octoparse results)...');
        
        const SchedulerService = require('../services/schedulerService');
        
        // Fire and forget background process
        setTimeout(async () => {
            await SchedulerService.runOctoparseResultFetch();
            console.log('✅ Global ingestion cycle finished.');
        }, 0);

        res.json({
            success: true,
            message: 'Global results ingestion initiated in the background'
        });
    } catch (error) {
        console.error('Global Ingest Error:', error.message);
        res.status(500).json({ success: false, error: 'Failed to initiate global ingestion' });
    }
};

/**
 * Provide general status of sync capabilities.
 */
/**
 * Provide general status of sync capabilities.
 */
exports.getSyncStatus = async (req, res) => {
    try {
        await marketDataSyncService.authenticate();
        res.json({ success: true, service: 'Operational', provider: 'Connected' });
    } catch (error) {
        res.json({ success: true, service: 'Maintenance', provider: 'Disconnected' });
    }
};

/**
 * Get the sync status details (Live & Octoparse) for a specific seller.
 */
exports.getSellerSyncStatus = async (req, res) => {
    try {
        const { sellerId } = req.params;
        const role = req.user?.role?.Name || req.user?.role?.name || req.user?.role;
        if (!isGlobalUserRole(role) && !(req.user?.assignedSellers || []).includes(sellerId)) {
            throw syncError('seller_sync_access_changed', 'Seller access is unavailable.', 403);
        }
        const requestedRunId = req.query?.runId == null ? null : validateLiveRunId(req.query.runId);
        const liveSync = await liveDataSyncService.getSellerLiveSyncStatus(sellerId, requestedRunId);
        const pool = await getPool();
        const octo = (await pool.request().input('sellerId', sql.VarChar(50), sellerId)
            .query(`SELECT MAX(LastScrapedAt) AS lastOcto FROM dbo.Asins
                WHERE SellerId=@sellerId AND LastSyncSource='OCTOPARSE';`)).recordset[0];
        return res.json({ sellerId, liveSync, octoparseSync: {
            status: 'UNKNOWN', lastRun: octo?.lastOcto || null, nextRun: null,
        } });
    } catch (error) { return syncFailure(res, error); }
};

exports.triggerLiveSync = async (req, res) => {
    try {
        const { sellerId } = req.params;
        const userId = syncActorId(req);
        const retryRunId = req.body?.retryRunId == null ? null : validateLiveRunId(req.body.retryRunId);
        const accepted = await liveDataSyncService.startSellerLiveSync(sellerId, { userId, retryRunId });
        return res.json({ success: true, ...accepted });
    } catch (error) { return syncFailure(res, error); }
};

/**
 * Live-sync an explicit set of ASINs via the Amazon Creators API.
 *
 * ASIN Manager works on individual rows and its selection can span several
 * sellers, while the sync engine (LiveDataSyncService) is seller-scoped. So we
 * resolve the requested ASIN ids to their owning sellers, then run the normal
 * seller sync once per seller with `asinCodes` scoping it to just those ASINs.
 * That reuses the existing rate gate, per-seller lock, batching and completeness
 * handling instead of duplicating any of it.
 *
 * Runs in the background; progress/completion arrive over Socket.IO
 * (`liveSync:started` / `liveSync:progress` / `liveSync:completed`).
 */
exports.syncAsinsLive = async (req, res) => {
    try {
        const rawIds = Array.isArray(req.body?.asinIds) ? req.body.asinIds : [];
        const asinIds = [...new Set(rawIds.filter((v) => v != null && String(v).trim() !== ''))]
            .map((v) => String(v));

        if (asinIds.length === 0) {
            return res.status(400).json({ success: false, error: 'asinIds array is required' });
        }

        // Cap the fan-out so one request can't queue the whole table by accident.
        const maxAsins = parseInt(process.env.LIVE_SYNC_MAX_LIVE_ASINS_PER_REQUEST || '500', 10);
        if (asinIds.length > maxAsins) {
            return res.status(400).json({
                success: false,
                error: `Too many ASINs (${asinIds.length}). Maximum ${maxAsins} per live sync request.`,
            });
        }

        const pool = await getPool();
        const request = pool.request();
        const placeholders = asinIds.map((_, i) => `@id${i}`).join(',');
        asinIds.forEach((id, i) => request.input(`id${i}`, sql.VarChar, id));

        const found = await request.query(`
            SELECT Id, AsinCode, SellerId, Status, Marketplace, SellerPauseOwned
            FROM Asins
            WHERE Id IN (${placeholders})
        `);

        const rows = found.recordset;
        if (rows.length === 0) {
            return res.status(404).json({ success: false, error: 'No matching ASINs found' });
        }

        // Seller-scope guard: a non-global user may only live-sync ASINs that
        // belong to sellers assigned to them.
        const roleName = req.user?.role?.Name || req.user?.role?.name || req.user?.role;
        const isGlobalUser = isGlobalUserRole(roleName);
        const assigned = new Set(req.user?.assignedSellers || []);
        const allowed = isGlobalUser ? rows : rows.filter((r) => assigned.has(r.SellerId));

        if (allowed.length === 0) {
            return res.status(403).json({ success: false, error: 'Unauthorized access to live sync for these ASINs' });
        }

        // Creators API covers Amazon only — Ajio rows are scraped in-house.
        const isAmazon = (r) => !r.Marketplace || String(r.Marketplace).toLowerCase().startsWith('amazon');
        const syncable = allowed.filter(r => isAmazon(r) && !r.SellerPauseOwned && !['Archived','Inactive','Paused'].includes(r.Status));
        const skippedMarketplace = allowed.length - syncable.length;

        // Group by seller: the sync engine is seller-scoped.
        const bySeller = new Map();
        for (const r of syncable) {
            if (!r.SellerId || !r.AsinCode) continue;
            if (!bySeller.has(r.SellerId)) bySeller.set(r.SellerId, []);
            bySeller.get(r.SellerId).push(r.AsinCode);
        }

        const skippedNoAsin = syncable.length - [...bySeller.values()].reduce((s, v) => s + v.length, 0);

        if (bySeller.size === 0) {
            return res.status(400).json({
                success: false,
                error: 'None of the selected ASINs can be live-synced (missing ASIN code or marketplace not supported by the Creators API)',
            });
        }

        const userId = syncActorId(req);
        const runs = [];
        for (const [sellerId, asinCodes] of bySeller) {
            try {
                const admitted = await liveDataSyncService.startSellerLiveSync(sellerId, { asinCodes, userId });
                runs.push({ ...admitted, requestedAsins: asinCodes.length });
            } catch (error) {
                runs.push({ sellerId, accepted: false, code: error.code || 'seller_sync_failed', error: 'Synchronization was not accepted for this seller.' });
            }
        }
        const accepted = runs.filter(r => r.accepted);
        return res.status(accepted.length ? 200 : 409).json({
            success: accepted.length > 0, runs, requested: asinIds.length, matched: rows.length,
            syncing: accepted.reduce((n, r) => n + r.requestedAsins, 0), sellers: accepted.length,
            skipped: { unauthorized: rows.length - allowed.length, notAmazon: skippedMarketplace, missingAsinCode: skippedNoAsin },
        });
    } catch (error) { return syncFailure(res, error); }
};

/**
 * Get the status of all sync tasks associated with sellers.
 */
exports.getGlobalSyncTasks = async (req, res) => {
    try {
        const pool = await getPool();
        const scope=await require('../services/dashboardScope').resolveDashboardScope({pool,sql,user:req.user,sellerId:req.query?.sellerId,managerId:req.query?.managerId});
        res.set?.('Cache-Control','private, no-store');
        if(scope.empty)return res.json({success:true,tasks:[]});
        let query="SELECT Id, Name, Marketplace, OctoparseId FROM Sellers WHERE OctoparseId IS NOT NULL AND OctoparseId <> ''";
        const request=pool.request();
        if(!scope.unrestricted){
            request.input('assignedSellersJson',sql.NVarChar(sql.MAX),JSON.stringify(scope.sellerIds));
            query+=' AND Id IN (SELECT value FROM OPENJSON(@assignedSellersJson))';
        }

        const sellersResult = await request.query(query);
        const access=require('../services/sellerSecurity');
        const permitted=access.marketScope(req.user);
        const sellers=sellersResult.recordset.filter(s=>!permitted||permitted.includes(access.market(s.Marketplace)));
        
        if (sellers.length === 0) {
            return res.json({ success: true, tasks: [] });
        }

        const taskIds = [...new Set(sellers.map(s => s.OctoparseId))];
        const statuses = await marketDataSyncService.getBulkStatuses(taskIds);
        const statusMap = new Map(statuses.map(s => [s.taskId, s]));

        // N+1 Fix: Get all stats in a single query
        const sellerIdsArray = sellers.map(s => s.Id);
        const asinStatsResult = await pool.request()
            .input('sellerIdsJson', sql.NVarChar, JSON.stringify(sellerIdsArray))
            .query(`
                SELECT 
                    SellerId,
                    COUNT(*) as count, 
                    MAX(LastScrapedAt) as lastScraped 
                FROM Asins 
                WHERE Status = 'Active' AND SellerId IN (SELECT value FROM OPENJSON(@sellerIdsJson))
                GROUP BY SellerId
            `);
            
        const statsMap = new Map();
        for (const row of asinStatsResult.recordset) {
            statsMap.set(row.SellerId, { count: row.count, lastScraped: row.lastScraped });
        }

        const tasks = sellers.map((seller) => {
            const asinStats = statsMap.get(seller.Id) || { count: 0, lastScraped: null };
            const remoteStatus = statusMap.get(seller.OctoparseId);
            
            // Map Octoparse status (1: Running, 0: Stopped/Paused, etc)
            let status = 'UNKNOWN';
            if (remoteStatus) {
                if (remoteStatus.status === 1) status = 'RUNNING';
                else if (remoteStatus.status === 2) status = 'PAUSED';
                else if (remoteStatus.status === 0) status = 'STOPPED';
            }

            return {
                sellerId: seller.Id,
                sellerName: seller.Name,
                marketplace: seller.Marketplace,
                taskId: seller.OctoparseId,
                asinCount: asinStats.count,
                lastSync: asinStats.lastScraped,
                status: status,
                progress: remoteStatus?.progress??null,
                statusObserved: status!=='UNKNOWN'
            };
        });

        res.json({ success: true, tasks });
    } catch (error) {
        console.error('Get Global Sync Tasks Error:', error.message);
        res.status(error instanceof require('../services/adsCanonicalScope').AdsScopeError?error.status:500).json({success:false,error:error instanceof require('../services/adsCanonicalScope').AdsScopeError?error.message:'Failed to fetch sync tasks'});
    }
};

/**
 * Bulk create/update dedicated Octoparse tasks for sellers.
 */
exports.bulkUpdateSellerTasks = async (req, res) => {
    try {
        const { sellerIds } = req.body || {};
        const pool = await getPool();

        let query = "SELECT Id, Name, Marketplace, OctoparseId FROM Sellers";
        const request = pool.request();
        if (sellerIds && Array.isArray(sellerIds) && sellerIds.length > 0) {
            request.input('sellerIdsJson', sql.NVarChar, JSON.stringify(sellerIds));
            query += ` WHERE Id IN (SELECT value FROM OPENJSON(@sellerIdsJson))`;
        }

        const sellersResult = await request.query(query);
        const targetSellers = sellersResult.recordset;

        if (targetSellers.length === 0) {
            return res.status(404).json({ success: false, error: 'No sellers found.' });
        }

        console.log(`🚀 Starting Dedicated Task Creation for ${targetSellers.length} sellers...`);
        const summary = [];

        for (const seller of targetSellers) {
            try {
                // 1. Assign from Pool or Duplicate
                let newTaskId = await marketDataSyncService.assignTaskFromPool(seller.Id);
                if (!newTaskId) {
                    newTaskId = await marketDataSyncService.duplicateTask(seller.Name);
                    
                    await pool.request()
                        .input('id', sql.VarChar, seller.Id)
                        .input('taskId', sql.NVarChar, newTaskId)
                        .query("UPDATE Sellers SET OctoparseId = @taskId WHERE Id = @id");
                }

                // 2. Auto-inject ASINs
                const asinsResult = await pool.request()
                    .input('sellerId', sql.VarChar, seller.Id)
                    .query("SELECT AsinCode FROM Asins WHERE SellerId = @sellerId AND Status IN ('Active', 'Error', 'Pending')");
                
                const asins = asinsResult.recordset;
                let injectStatus = 'No ASINs';
                
                if (asins.length > 0) {
                    const { urls, skipped, isAjio } = generateAndValidateMarketplaceUrls(asins, seller);
                    if (urls.length > 0) {
                        await marketDataSyncService.updateTaskUrlsWithFile(newTaskId, urls, isAjio);
                        injectStatus = `Success (${urls.length} injected${skipped > 0 ? `, ${skipped} skipped` : ''})`;
                    } else {
                        injectStatus = 'Skipped (Mismatched identifiers)';
                    }
                }

                summary.push({ seller: seller.Name, taskId: newTaskId, status: 'Created', injection: injectStatus });
            } catch (err) {
                console.error(`❌ Setup failed for ${seller.Name}:`, err.message);
                summary.push({ seller: seller.Name, status: 'Failed', error: err.message });
            }
        }

        res.json({
            success: true,
            message: `Processed task setup for ${targetSellers.length} sellers.`,
            summary
        });
    } catch (error) {
        console.error('Bulk Task Setup Error:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * Start a specific Octoparse task.
 */
exports.startTask = async (req, res) => {
    try {
        const { sellerId } = req.params;
        const pool = await getPool();

        const result = await pool.request()
            .input('id', sql.VarChar, sellerId)
            .query("SELECT OctoparseId FROM Sellers WHERE Id = @id");
        
        const seller = result.recordset[0];
        if (!seller || !seller.OctoparseId) {
            return res.status(400).json({ success: false, error: 'Seller has no Task ID assigned.' });
        }

        const startResult = await marketDataSyncService.startCloudExtraction(seller.OctoparseId);
        res.json({ success: true, data: startResult });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * Bulk inject ASIN URLs into associated Octoparse tasks.
 */
exports.bulkInjectAsinsToTasks = async (req, res) => {
    try {
        const { sellerIds } = req.body || {};
        const pool = await getPool();

        let query = "SELECT Id, Name, Marketplace, OctoparseId FROM Sellers WHERE OctoparseId IS NOT NULL AND OctoparseId <> ''";
        const request = pool.request();
        if (sellerIds && Array.isArray(sellerIds) && sellerIds.length > 0) {
            request.input('sellerIdsJson', sql.NVarChar, JSON.stringify(sellerIds));
            query += ` AND Id IN (SELECT value FROM OPENJSON(@sellerIdsJson))`;
        }

        const sellersResult = await request.query(query);
        const sellers = sellersResult.recordset;

        if (sellers.length === 0) {
            return res.status(404).json({ success: false, error: 'No sellers with assigned Task IDs found.' });
        }

        console.log(`🚀 Starting bulk ASIN injection for ${sellers.length} sellers...`);

        const summary = [];
        for (const seller of sellers) {
            try {
                const asinsResult = await pool.request()
                    .input('sellerId', sql.VarChar, seller.Id)
                    .query("SELECT AsinCode FROM Asins WHERE SellerId = @sellerId AND (Status IS NULL OR Status != 'Inactive')");
                
                const asins = asinsResult.recordset;

                if (asins.length === 0) {
                    summary.push({ seller: seller.Name, status: 'No ASINs found', count: 0 });
                    continue;
                }

                const { urls, skipped, isAjio } = generateAndValidateMarketplaceUrls(asins, seller);
                
                if (urls.length === 0) {
                    summary.push({ 
                        seller: seller.Name, 
                        status: 'Skipped (Mismatched identifiers)', 
                        count: 0,
                        skipped
                    });
                    continue;
                }

                await marketDataSyncService.updateTaskUrlsWithFile(seller.OctoparseId, urls, isAjio);

                summary.push({ 
                    seller: seller.Name, 
                    taskId: seller.OctoparseId, 
                    status: skipped > 0 ? `Success (with ${skipped} skipped)` : 'Success', 
                    asinCount: urls.length
                });

            } catch (err) {
                console.error(`❌ ASIN Injection failed for ${seller.Name}:`, err.message);
                summary.push({ seller: seller.Name, status: 'Error', error: err.message });
            }
        }

        res.json({
            success: true,
            message: `Bulk ASIN injection processed for ${sellers.length} sellers.`,
            summary
        });

    } catch (error) {
        console.error('Bulk ASIN Injection Error:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * Bulk inject raw JSON results from Octoparse into the dashboard.
 */
exports.bulkInjectJson = async (req, res) => {
    try {
        const { data, sellerId } = req.body || {};

        if (!data || !Array.isArray(data)) {
            return res.status(400).json({ success: false, error: 'Data array required' });
        }

        if (!sellerId) {
            return res.status(400).json({ success: false, error: 'Seller ID required' });
        }

        const batchResult = await marketDataSyncService.processBatchResults(sellerId, data);
        const updatedCount = typeof batchResult === 'object' && batchResult !== null ? (batchResult.updatedCount || 0) : (batchResult || 0);
        await updateSellerAsinCount(sellerId);

        res.json({
            success: true,
            message: `Successfully injected ${data.length} records manually. Updated ${updatedCount} ASINs.`,
            count: updatedCount
        });
    } catch (error) {
        console.error('Manual JSON Ingestion Error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * Manually trigger the global database integrity repair process.
 */
exports.triggerRepair = async (req, res) => {
    try {
        const roleName = req.user?.role?.Name || req.user?.role?.name || req.user?.role;
        if (roleName !== 'admin') {
            return res.status(403).json({ success: false, error: 'Only admins can trigger global repair' });
        }

        const result = await marketDataSyncService.runBackgroundDatabaseRepair();
        
        res.json({
            success: true,
            message: 'Global database integrity repair initiated',
            details: result
        });
    } catch (error) {
        console.error('Manual Repair Trigger Error:', error.message);
        res.status(500).json({ success: false, error: 'Failed to trigger repair: ' + error.message });
    }
};

/**
 * Global Live Sync: Sync all sellers' data via Amazon Creators API.
 * Runs in background with parallel batching.
 */
exports.syncAllLiveSync = async (req, res) => {
    try {
        const { sellerIds } = req.body || {};

        // The sync engine is the single source of truth for whether a run can
        // start (in-process flag + cross-PM2 lock). Await just the START — the
        // engine returns quickly once it claims the lock and then keeps running
        // in the background — so we can report the truth instead of always
        // claiming success while another instance already owns the run.
        const started = await liveDataSyncService.startGlobalSync({
            sellerIds: sellerIds || null,
            userId: syncActorId(req),
        });

        if (!started.accepted) {
            // 409: the request was understood but conflicts with the current run.
            return res.status(409).json({
                success: false,
                status: started.status || 'IN_PROGRESS',
                error: started.error || 'Global live sync already in progress',
                isRunning: true,
            });
        }

        return res.json({
            success: true,
            message: 'Global live sync accepted. Follow its recorded run progress.',
            runId: started.runId
        });
    } catch (error) {
        return syncFailure(res, error);
    }
};

/**
 * Abort the running global live sync from ANY worker.
 */
exports.abortGlobalLiveSync = async (req, res) => {
    try {
        const result = await liveDataSyncService.requestGlobalSyncAbort(
            req.body?.reason || 'Cancelled by user',
        );
        if (!result.accepted) {
            return res.status(409).json({
                success: false,
                error: result.error || 'No global live sync is running',
            });
        }
        return res.json({
            success: true,
            message: 'Abort requested. The sync stops after the current seller finishes.',
            reason: result.reason,
        });
    } catch (error) {
        return syncFailure(res, error);
    }
};

/**
 * Get Global Live Sync Status
 * Accepts optional runId query parameter to fetch status from durable tracker.
 * Falls back to in-process/Redis status if no runId provided.
 */
exports.getGlobalLiveSyncStatus = async (req, res) => {
    res.set?.('Cache-Control', 'private, no-store');
    try {
        const { runId } = req.query || {};
        if (runId !== undefined) validateLiveRunId(runId);
        let status;

        if (runId) {
            // Use durable tracker for specific run
            status = await liveDataSyncService.getGlobalSyncStatusByRunId(runId);
            if (!status) {
                return res.status(404).json({ success: false, error: 'Run not found' });
            }
        } else {
            // Fall back to in-process/Redis status
            status = await liveDataSyncService.getGlobalSyncStatus();
        }
        res.json({ success: true, ...status });
    } catch (error) {
        return syncFailure(res, error);
    }
};

/**
 * Creators API rate gate status + durable daily quota remaining.
 */
exports.getCreatorsRateStatus = async (req, res) => {
    try {
        const creatorsApiRateGate = require('../services/creatorsApiRateGate');
        const remaining = await creatorsApiRateGate.getRemaining('primary');
        res.json({
            success: true,
            remainingToday: remaining,
            dailyLimit: creatorsApiRateGate.getEffectiveTpdLimit(),
            gate: creatorsApiRateGate.getStatus(),
        });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * Restart all Octoparse tasks: stop all running → clear locks → re-inject → start fresh
 */
exports.restartAllOctoparseTasks = async (req, res) => {
    try {
        const roleName = req.user?.role?.Name || req.user?.role?.name || req.user?.role;
        if (!isGlobalUserRole(roleName)) {
            return res.status(403).json({ success: false, error: 'Admin only' });
        }

        const pool = await getPool();

        // 1. Get all sellers with Octoparse tasks
        const sellersResult = await pool.request()
            .query("SELECT Id, Name, OctoparseId FROM Sellers WHERE IsActive = 1 AND OctoparseId IS NOT NULL AND OctoparseId != ''");
        const sellers = sellersResult.recordset;

        if (sellers.length === 0) {
            return res.json({ success: true, message: 'No sellers with Octoparse tasks found', stopped: 0, restarted: 0 });
        }

        console.log(`🔄 [RESTART] Stopping ${sellers.length} Octoparse tasks...`);

        // 2. Stop all running tasks
        let stopped = 0;
        for (const seller of sellers) {
            try {
                await marketDataSyncService.stopSync(seller.OctoparseId);
                stopped++;
            } catch (e) {
                console.warn(`⚠️ [RESTART] Could not stop task for ${seller.Name}: ${e.message}`);
            }
        }

        // 3. Clear all sync locks
        // Existing provider work retains its lock until its owner releases it.

        // 4. Wait for tasks to stabilize
        await new Promise(r => setTimeout(r, 3000));

        // 5. Re-inject and start all tasks in parallel (fire and forget)
        const results = [];
        for (const seller of sellers) {
            try {
                await admitSellerScrape(seller.Id, syncActorId(req), { fullSync: true, forceReRun: true });
                results.push({ sellerId: seller.Id, name: seller.Name, success: true });
                console.log(`✅ [RESTART] Re-synced: ${seller.Name}`);
            } catch (e) {
                results.push({ sellerId: seller.Id, name: seller.Name, success: false, error: e.message });
                console.error(`❌ [RESTART] Failed: ${seller.Name} — ${e.message}`);
            }
        }

        const restarted = results.filter(r => r.success).length;
        const failed = results.filter(r => !r.success);

        res.json({
            success: true,
            message: `Stopped ${stopped} tasks, restarted ${restarted}${failed.length ? `, ${failed.length} failed` : ''}`,
            stopped,
            restarted,
            failed: failed.length,
            details: results
        });
    } catch (error) {
        console.error('[RESTART] Error:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};
