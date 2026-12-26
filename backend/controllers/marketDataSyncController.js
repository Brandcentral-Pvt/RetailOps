const { isGlobalUserRole } = require('../utils/roleUtils');
const { sql, getPool } = require('../database/db');
const marketDataSyncService = require('../services/marketDataSyncService');
const liveDataSyncService = require('../services/liveDataSyncService');
const { updateSellerAsinCount } = require('./asinController');
const { admitSellerScrape } = require('../services/sellerScrapeAdmission');
const { syncError } = require('../services/sellerSyncExecutionAccess');
const { runId: validateLiveRunId } = require('../services/sellerLiveSyncStore');

// For a bulk job, a seller's progress and outcome include only that seller's detail rows.
const latestSellerScrapeSql = `
    SELECT TOP (1) h.Id,h.StartedAt,h.FinishedAt,MAX(d.ScrapedAt) AS lastSync,COUNT(*) AS total,
        SUM(CASE WHEN d.Status IN ('COMPLETED','FAILED','SKIPPED','CANCELLED') THEN 1 ELSE 0 END) AS processed,
        CASE WHEN SUM(CASE WHEN d.Status IN ('PENDING','RUNNING') THEN 1 ELSE 0 END)>0 THEN
            CASE WHEN h.CancelRequested=1 THEN 'CANCELLING'
                 WHEN h.Status='RUNNING' AND h.LeaseExpiresAt>SYSUTCDATETIME() THEN 'RUNNING' ELSE 'QUEUED' END
            WHEN MIN(d.Status)=MAX(d.Status) THEN MAX(d.Status)
            WHEN SUM(CASE WHEN d.Status='COMPLETED' THEN 1 ELSE 0 END)>0 THEN 'PARTIAL'
            WHEN SUM(CASE WHEN d.Status='FAILED' THEN 1 ELSE 0 END)>0 THEN 'FAILED'
            ELSE 'SKIPPED' END AS status
    FROM dbo.ScrapeJobDetails d JOIN dbo.ScrapeJobHistory h ON h.Id=d.JobId
    WHERE d.SellerId=s.Id
    GROUP BY h.Id,h.Status,h.CancelRequested,h.LeaseExpiresAt,h.CreatedAt,h.StartedAt,h.FinishedAt
    ORDER BY h.CreatedAt DESC,h.Id DESC`;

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

exports.syncAsin = async (req, res) => {
    try {
        const userId = syncActorId(req);
        const pool = await getPool();
        const asin = (await pool.request().input('id', sql.VarChar(50), req.params.id)
            .query('SELECT Id,SellerId FROM dbo.Asins WHERE Id=@id;')).recordset[0];
        if (!asin?.SellerId) throw syncError('seller_sync_asin_not_found', 'ASIN not found.', 404);
        const accepted = await admitSellerScrape(asin.SellerId, userId, { asinIds: [asin.Id] });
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
        console.error('handleSyncComplete error:', error.message);
        res.status(500).json({ success: false, error: 'Unable to update market metrics' });
    }
};

/**
 * Trigger batch sync for all active ASINs of a seller.
 */
exports.syncSellerAsins = async (req, res) => {
    try {
        const accepted = await admitSellerScrape(req.params.sellerId, syncActorId(req));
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
                try { results.push({ success: true, ...await admitSellerScrape(sellerId, userId) }); }
                catch (error) { results.push({ sellerId, success: false, code: error.code || 'seller_sync_failed', error: 'Synchronization was not accepted for this seller.' }); }
            }
        }));
        const accepted = results.filter(r => r.success);
        return res.json({ success: accepted.length > 0 || !sellers.length, accepted: accepted.length,
            failed: results.length - accepted.length, count: accepted.reduce((n, r) => n + (r.total || 0), 0), results });
    } catch (error) { return syncFailure(res, error); }
};

exports.getSyncStatus = async (req, res) => {
    res.json({ success: true, service: 'Configured', provider: 'playwright' });
};

/**
 * Get the synchronization status details for a specific seller.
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
        const result = await pool.request().input('sellerId', sql.VarChar(50), sellerId).query(`
            SELECT job.Id AS jobId,job.status,job.StartedAt AS startedAt,job.FinishedAt AS finishedAt
            FROM dbo.Sellers s CROSS APPLY (${latestSellerScrapeSql}) job WHERE s.Id=@sellerId;`);
        return res.json({ sellerId, liveSync, scraperSync: result.recordset[0] || null });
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
        const request = pool.request();
        const access = require('../services/sellerSecurity');
        const predicates = ["LOWER(s.Marketplace) LIKE 'amazon%'"];
        if (!scope.unrestricted) {
            request.input('assignedSellersJson', sql.NVarChar(sql.MAX), JSON.stringify(scope.sellerIds));
            predicates.push('s.Id IN (SELECT value FROM OPENJSON(@assignedSellersJson))');
        }
        const markets = access.marketScope(req.user);
        if (markets) {
            request.input('markets', sql.NVarChar(sql.MAX), JSON.stringify(markets));
            predicates.push(access.marketplaceSql('s') + ' IN (SELECT value FROM OPENJSON(@markets))');
        }
        const { recordset } = await request.query(`
            SELECT s.Id AS sellerId,s.Name AS sellerName,s.Marketplace AS marketplace,s.IsActive AS isActive,
                job.Id AS jobId,job.status,job.lastSync,
                COALESCE(job.total,0) AS asinCount,COALESCE(job.processed,0) AS processed
            FROM dbo.Sellers s
            OUTER APPLY (${latestSellerScrapeSql}) job WHERE ${predicates.join(' AND ')} ORDER BY s.Name,s.Id;`);
        const tasks = recordset.map(row => ({
            ...row, provider: 'playwright', taskId: row.jobId, status: row.status || 'UNKNOWN',
            progress: row.asinCount ? Math.round(100 * row.processed / row.asinCount) : null,
            statusObserved: Boolean(row.jobId),
        }));
        res.json({ success: true, tasks });
    } catch (error) {
        console.error('Get Global Sync Tasks Error:', error.message);
        res.status(error instanceof require('../services/adsCanonicalScope').AdsScopeError?error.status:500).json({success:false,error:error instanceof require('../services/adsCanonicalScope').AdsScopeError?error.message:'Failed to fetch sync tasks'});
    }
};

/**
 * Apply a catalog export uploaded for one seller.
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
        console.error('Manual JSON Ingestion Error:', error.message);
        res.status(500).json({ success: false, error: 'Manual ingestion failed' });
    }
};

/**
 * Start the global live synchronization run.
 */
exports.syncAllLiveSync = async (req, res) => {
    try {
        const { sellerIds } = req.body || {};
        if (sellerIds !== undefined && sellerIds !== null) {
            if (!Array.isArray(sellerIds) || sellerIds.length > 500 || sellerIds.some(id => typeof id !== 'string' || !id.trim())) {
                return res.status(400).json({ success: false, error: 'sellerIds must be an array of up to 500 valid seller IDs' });
            }
        }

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
        console.error('getCreatorsRateStatus error:', error.message);
        res.status(500).json({ success: false, error: 'Unable to load API rate status' });
    }
};


