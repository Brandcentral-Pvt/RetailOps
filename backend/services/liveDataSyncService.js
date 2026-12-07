const { sql, getPool, generateId } = require('../database/db');
const CreatorsApiSdk = require('../lib/creatorsapi-sdk/index');
const creatorsApiRateGate = require('./creatorsApiRateGate');
const SystemLogService = require('./SystemLogService');
const notificationController = require('../controllers/notificationController');
const listingQualityService = require('./listingQualityService');
const playwrightScraperService = require('./playwrightScraperService');
const asinCompletenessService = require('./asinCompletenessService');
const { isBuyBoxWinner } = require('../utils/buyBoxUtils');
const {randomUUID}=require('node:crypto');
const bbxObservation=require('./catalog/buyBoxObservation');
const { asinUsableSqlFor } = require('../utils/asinUtils');
const EventEmitter = require('events');
const { LiveSyncTracker, LiveSyncTrackerClass } = require('./syncTracker');
const { AsyncLocalStorage } = require('node:async_hooks');
const { SellerLiveSyncStore, safeMessage, ACCESS_ERRORS } = require('./sellerLiveSyncStore');
const { syncError } = require('./sellerSyncExecutionAccess');

// Transient account-level Creators API conditions (TPD exhausted, throttled,
// no healthy credential). These must NOT count batches as 'failed' — the
// caller pauses the seller and lets the completeness loop resume it later.
function creatorsTransient(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
}

function omitZero(obj) {
    const out = {};
    for (const [k, v] of Object.entries(obj || {})) {
        if (v > 0) out[k] = v;
    }
    return out;
}

// Amazon Creators API `itemIds` members must match:
//   [0-9]{9}[0-9X]  (ISBN-10 style)  OR  [A-Z][A-Z0-9]{9}  (ASIN)
// A single bad value (e.g. a product title accidentally stored in
// AsinCode) fails the WHOLE batch with a 400 ValidationException.
const ASIN_CODE_REGEX = /^(?:[0-9]{9}[0-9X]|[A-Z][A-Z0-9]{9})$/;
function isValidAsinCode(code) {
    return typeof code === 'string' && ASIN_CODE_REGEX.test(code);
}

class LiveDataSyncService extends EventEmitter {
    constructor() {
        super();

        this._config = {
            maxPerRequest: 10,             // Amazon API allows max 10 ASINs per request
            concurrency: 1,               // One seller at a time
            requestDelay: 1100,            // 1.1s between requests (API limit = 1 TPS)
            sellerDelay: 2000,            // 2s between sellers
            maxRetries: 3,
            retryDelay: 3000,
            rateLimitPerSecond: 1,        // API rate = 1 TPS per account
            tpdLimit: 8600,               // Daily limit = 8640 TPD, leave 40 buffer
            maxConcurrency: 1,            // One seller at a time
            scraperEnrichment: process.env.LIVE_SYNC_SCRAPER_ENRICHMENT === 'true',
            scraperTimeout: parseInt(process.env.LIVE_SYNC_SCRAPER_TIMEOUT || '25000', 10),
            fallbackToScraperOnTpd: process.env.LIVE_SYNC_FALLBACK_TO_SCRAPER === 'true',
        };

        this._sdkClients = new Map();          // credId -> DefaultApi instance (cached SDK client)
        this._credThrottledUntil = new Map();  // credId -> timestamp when throttling ends
        this.activeSyncs = new Map();
        this._globalSyncRunning = false;
        this._globalSyncProgress = null;       // progress tracking for global sync
        this._globalSyncAborted = false;       // abort flag for global sync
        this._globalSyncAbortReason = null;    // why the run was stopped, if aborted
        this._abortCheckAt = 0;                // throttle clock for the shared abort poll
        this._lastGlobalSummary = null;        // summary of the last finished global run
        this._sellerRuns = new SellerLiveSyncStore({ getPool, sql });
        this._runContext = new AsyncLocalStorage();
        this._runPromises = new Map(); // Local lifetime only. Never used to answer status.
    }

    // Rate limiter — 1 req/sec per account, coordinated across ALL processes
    // and callers by the shared creatorsApiRateGate (Redis token bucket).
    // Keyed by the credential's ACCOUNT, so a credential that belongs to a
    // separate Amazon account (v3) is not charged against primary's budget.
    async _rateLimit(credId) {
        await creatorsApiRateGate.waitForTps(creatorsApiRateGate.accountKeyFor(credId));
    }

    /**
     * Publish the current global-sync snapshot to Redis so any PM2 worker can
     * answer the status endpoint. Fire-and-forget: a Redis hiccup must never
     * break the sync itself, and the in-process fields remain the fallback.
     */
    _publishGlobalSyncState(ttlSeconds = 4 * 60 * 60) {
        if (!this._globalSyncProgress) return;
        const snapshot = {
            ...this._globalSyncProgress,
            running: this._globalSyncRunning,
            activeSyncs: this.activeSyncs.size,
            owner: this._globalSyncProgress.owner || process.pid,
            updatedAt: new Date().toISOString(),
        };
        Promise.resolve(creatorsApiRateGate.setGlobalSyncState(snapshot, ttlSeconds))
            .catch(() => { /* best effort */ });
    }

    /**
     * Request an abort of the running global sync from ANY worker.
     *
     * Sets the local flag immediately (so the owner stops at its next check)
     * and publishes the request to Redis so it reaches whichever worker owns
     * the run. Returns false when nothing is running to abort.
     */
    async requestGlobalSyncAbort(reason = 'Cancelled by user') {
        if (!this._globalSyncRunning && !this._globalSyncProgress?.running) {
            // No local run — but another worker may own one, so still publish.
            const shared = await creatorsApiRateGate.getGlobalSyncState();
            if (!shared?.running) {
                return { accepted: false, error: 'No global live sync is running' };
            }
        }

        this._globalSyncAborted = true;
        this._globalSyncAbortReason = reason;
        await creatorsApiRateGate.requestGlobalSyncAbort(reason);

        this._globalSyncProgress = {
            ...this._globalSyncProgress,
            abortRequested: true,
            abortReason: reason,
        };
        this._publishGlobalSyncState();
        console.warn(`[liveDataSync] Global sync abort requested: ${reason}`);
        return { accepted: true, reason };
    }

    /**
     * Has the run been aborted? Local flag short-circuits (no Redis round-trip);
     * otherwise the shared abort signal is polled at most once per second so a
     * remote request is honoured promptly without hammering Redis per batch.
     */
    async _isGlobalSyncAborted() {
        if (this._globalSyncAborted) return true;

        const now = Date.now();
        if (now < this._abortCheckAt) return false;
        this._abortCheckAt = now + 1000;

        const signal = await creatorsApiRateGate.getGlobalSyncAbort();
        if (signal) {
            this._globalSyncAborted = true;
            this._globalSyncAbortReason = signal.reason || 'Cancelled remotely';
            console.warn(`[liveDataSync] Global sync aborted remotely: ${this._globalSyncAbortReason}`);
            return true;
        }
        return false;
    }

    // Track TPD in the durable daily ledger and adapt TPS if API lowers it
    _updateRateFromHeader(headers, credId) {
        creatorsApiRateGate.setPolicyFromHeader(headers);
    }

    // ============================================
    // Internal: Get or create cached SDK client per credential
    // ============================================
    _getSdkApi(credId) {
        const cached = this._sdkClients.get(credId);
        if (cached) return cached;

        const Credentials = require('./creatorsApiCredentials');
        const cred = Credentials.credentials.find(c => c.id === credId);
        if (!cred) throw new Error(`Credential '${credId}' not found`);

        const { ApiClient, DefaultApi } = CreatorsApiSdk;
        const apiClient = new ApiClient();
        apiClient.credentialId = cred.clientId;
        apiClient.credentialSecret = cred.clientSecret;
        apiClient.version = cred.version;
        const api = new DefaultApi(apiClient);
        this._sdkClients.set(credId, api);
        return api;
    }

    // ============================================
    // 🚀 MAIN: Live Sync for Seller (Public Method)
    // ============================================
    async startSellerLiveSync(sellerId, options = {}) {
        const admitted = await this._sellerRuns.admit({ sellerId, ...options });
        if (!admitted.reused) {
            // Admission is durable before an HTTP caller sees a run identifier.
            // A crash in this handoff expires as INTERRUPTED, never completed.
            const promise = new Promise(resolve => setImmediate(resolve))
                .then(() => this._executeSellerRun(admitted.run, options));
            this._runPromises.set(admitted.run.runId, promise);
            promise.catch(error => console.error('[liveDataSync] Seller run stopped:', error.code || 'seller_sync_failed'))
                .finally(() => this._runPromises.delete(admitted.run.runId));
        }
        return {
            accepted: true, sellerId, runId: admitted.run.runId,
            status: admitted.snapshot.status, reused: admitted.reused,
        };
    }

    async getSellerLiveSyncStatus(sellerId, runId = null) {
        return this._sellerRuns.get(sellerId, runId);
    }

    async syncSellerLiveData(sellerId, options = {}) {
        const admitted = await this._sellerRuns.admit({ sellerId, ...options });
        if (admitted.reused) return this._sellerResult(admitted.snapshot, { reused: true });
        return this._executeSellerRun(admitted.run, options);
    }

    _sellerResult(snapshot, extra = {}) {
        const counts = snapshot.lastResult;
        return {
            accepted: true, success: snapshot.status === 'COMPLETED', sellerId: snapshot.sellerId,
            runId: snapshot.runId, status: snapshot.status, terminal: snapshot.terminal,
            totalAsins: counts.totalAsins, updatedAsins: counts.success, failedAsins: counts.failed,
            skippedAsins: counts.skipped, pendingAsinsCount: counts.pending,
            pausedReason: snapshot.reason || (snapshot.terminal ? null : 'IN_PROGRESS'),
            pausedMessage: snapshot.error, duration: counts.duration,
            ...extra,
        };
    }

    async _assertRun() {
        const context = this._runContext.getStore();
        if (!context || context.stopped) throw syncError(context?.stopCode || 'seller_sync_lease_lost', 'Synchronization ownership is unavailable.', 409);
        await this._sellerRuns.fence(context.run);
        if (context.global && await this._isGlobalSyncAborted()) {
            throw syncError('seller_sync_cancelled', safeMessage('seller_sync_cancelled'), 409);
        }
        return context;
    }

    async _executeSellerRun(run, options) {
        const context = { run, global: options.global === true, stopped: false };
        return this._runContext.run(context, async () => {
            const started = Date.now();
            let sellerLock = null;
            let heartbeat = null;
            let deadline = null;
            let reason = null;
            let snapshot;
            let heartbeatBusy = false;
            let rejectStop;
            const stop = new Promise((_, reject) => { rejectStop = reject; });
            // Both provider calls and a stalled worker have a bounded lifetime.
            const stopRun = code => {
                if (context.stopped) return;
                context.stopped = true;
                context.stopCode = code;
                rejectStop(syncError(code, safeMessage(code), 409));
            };
            const work = async () => {
                await this._sellerRuns.claim(run);
                sellerLock = await creatorsApiRateGate.acquireLock(`syncseller:${run.sellerId}`, {
                    ttlMs: 120000, maxWaitMs: 3000, retryMs: 800,
                });
                if (!sellerLock) throw syncError('seller_sync_provider_busy', safeMessage('seller_sync_provider_busy'), 409);
                await this._assertRun();
                const initial = await this._sellerRuns.items(run);
                this.activeSyncs.set(run.sellerId, { runId: run.runId, status: 'RUNNING', totalAsins: initial.length });
                this.emit('liveSync:started', { sellerId: run.sellerId, runId: run.runId, totalAsins: initial.length });
                const batches = this._createBatches(initial, this._config.maxPerRequest);
                for (const original of batches) {
                    await this._assertRun();
                    const batch = await this._freshLiveBatch(original);
                    if (!batch.length) continue;
                    const credId = this._selectBestCred();
                    if (!credId) { reason = 'NO_CREDENTIAL'; break; }
                    try {
                        await this._processBatch(run.sellerId, batch, credId, null, run.sellerName);
                    } catch (error) {
                        if (this._isRunStop(error)) throw error;
                        if (['CREATORS_TPD', 'CREATORS_THROTTLED'].includes(error.code)) {
                            reason = error.code;
                            break;
                        }
                        for (const asin of batch) await this._sellerRuns.mark(run, asin.Id, 'FAILED', 'seller_sync_failed');
                    }
                    const progress = await this._sellerRuns.get(run.sellerId, run.runId);
                    this.emit('liveSync:progress', { sellerId: run.sellerId, runId: run.runId, ...progress.progress });
                }
                if (reason && this._config.fallbackToScraperOnTpd) {
                    const pending = (await this._sellerRuns.items(run)).filter(a => a.Status === 'PENDING').map(a => a.AsinCode);
                    await this._scrapeFallbackForSeller(run.sellerId, pending, null, run.sellerName);
                    const remaining = await this._sellerRuns.items(run);
                    if (!remaining.some(item => item.Status === 'PENDING')) {
                        reason = remaining.some(item => item.Status === 'FAILED') ? 'seller_sync_failed' : null;
                    }
                }
                await this._assertRun();
                const completed = (await this._sellerRuns.items(run)).filter(a => a.Status === 'COMPLETED');
                await this._triggerPostSync(run.sellerId, completed);
            };
            try {
                heartbeat = setInterval(async () => {
                    if (heartbeatBusy || context.stopped) return;
                    heartbeatBusy = true;
                    try { await this._sellerRuns.heartbeat(run); }
                    catch { stopRun('seller_sync_lease_lost'); }
                    finally { heartbeatBusy = false; }
                }, 20000);
                heartbeat.unref?.();
                deadline = setTimeout(() => stopRun('seller_sync_timeout'), this._config.sellerTimeoutMs || 2 * 60 * 60 * 1000);
                deadline.unref?.();
                await Promise.race([work(), stop]);
            } catch (error) {
                reason = this._isRunStop(error) || ['NO_CREDENTIAL','CREATORS_TPD','CREATORS_THROTTLED','seller_sync_provider_busy'].includes(error.code)
                    ? error.code : 'seller_sync_failed';
            } finally {
                clearInterval(heartbeat);
                clearTimeout(deadline);
                context.stopped = true;
                // Finishing uses the token fence but intentionally does not
                // require revoked actor access just to record cancellation.
                try {
                    try { snapshot = await this._sellerRuns.finish(run, reason); }
                    catch (error) {
                        if (error.code !== 'seller_sync_lease_lost') throw error;
                        snapshot = await this._sellerRuns.get(run.sellerId, run.runId);
                    }
                } finally {
                    if (this.activeSyncs.get(run.sellerId)?.runId === run.runId) this.activeSyncs.delete(run.sellerId);
                    await creatorsApiRateGate.releaseLock(`syncseller:${run.sellerId}`, sellerLock);
                }
            }
            const result = this._sellerResult(snapshot);
            result.duration = Date.now() - started;
            // Legacy global callers retain their counts; the durable item
            // ledger is the only source for seller UI state and completion.
            const items = await (await getPool()).request().input('runId', sql.VarChar(50), run.runId)
                .query('SELECT AsinId,AsinCode,Status FROM dbo.SellerLiveSyncItems WHERE RunId=@runId;');
            result.failedAsinCodes = items.recordset.filter(a => a.Status === 'FAILED').map(a => a.AsinCode);
            result.pendingAsinCodes = items.recordset.filter(a => a.Status === 'PENDING').map(a => a.AsinCode);
            const stats = { ...result, successCount: result.updatedAsins, failedCount: result.failedAsins, pendingAsinCodes: result.pendingAsinCodes };
            await this._logSync(run.sellerId, stats);
            await this._notifySyncResult(run.sellerId, stats, run.userId);
            this.emit('liveSync:completed', stats);
            try {
                const io = require('./socketService').getIo();
                io?.emit('liveSync:completed', { runId: run.runId, status: result.status });
                if (result.updatedAsins) io?.emit('ASINS_UPDATED', { runId: run.runId });
            } catch { /* Event transport does not determine completion. */ }
            if (options.global) result.itemResults = items.recordset.map(item => ({ asinId: item.AsinId, status: item.Status }));
            // Persist the live sync timestamp on the seller record so the Sellers
            // page "LAST SYNC" column reflects the most recent live sync activity.
            try {
                await (await getPool()).request()
                    .input('sellerId', sql.VarChar(50), run.sellerId)
                    .input('lastSync', sql.DateTime2, new Date())
                    .input('syncStatus', sql.NVarChar(50), result.status)
                    .query('UPDATE dbo.Sellers SET LastSyncAt = @lastSync, LastScrapedAt = @lastSync, SyncStatus = @syncStatus, UpdatedAt = dbo.GetEnvDate() WHERE Id = @sellerId');
            } catch { /* non-fatal — UI can still show run status from tracker */ }
            return result;
        });
    }

    _isRunStop(error) {
        return ACCESS_ERRORS.has(error.code) || ['seller_sync_lease_lost','seller_sync_cancelled','seller_sync_timeout'].includes(error.code);
    }

    async _freshLiveBatch(original) {
        const { run } = await this._assertRun();
        const found = await (await getPool()).request().input('sellerId', sql.VarChar(50), run.sellerId)
            .input('ids', sql.NVarChar(sql.MAX), JSON.stringify(original.map(a => a.Id)))
            .query(`SELECT Id,AsinCode,UploadedPrice FROM dbo.Asins WHERE SellerId=@sellerId
                AND Id IN(SELECT value FROM OPENJSON(@ids)) AND SellerPauseOwned=0
                AND (Status IS NULL OR Status NOT IN('Archived','Inactive','Paused'))
                AND (Marketplace IS NULL OR LOWER(Marketplace) LIKE 'amazon%');`);
        const batch = [];
        for (const asin of original) {
            const row = found.recordset.find(a => a.Id === asin.Id && a.AsinCode === asin.AsinCode);
            if (row) batch.push(row);
            else await this._sellerRuns.mark(run, asin.Id, 'SKIPPED', 'seller_sync_item_ineligible');
        }
        return batch;
    }

    async _withLiveWrite(asinId, sellerId, write, { complete = true } = {}) {
        const { run } = await this._assertRun();
        if (run.sellerId !== sellerId) throw syncError('seller_sync_scope_changed', 'Synchronization seller scope changed.', 409);
        return this._sellerRuns.transaction(async (tx, db) => {
            await this._sellerRuns.fence(run, tx, { lock: true });
            const item = await this._sellerRuns.item(run, asinId, tx);
            if ((complete && item.Status !== 'PENDING') || (!complete && item.Status !== 'COMPLETED')) return false;
            const eligible = (await db.request().input('asinId', sql.VarChar(50), asinId)
                .input('sellerId', sql.VarChar(50), sellerId).input('code', sql.NVarChar(100), item.AsinCode)
                .query(`SELECT * FROM dbo.Asins WITH(UPDLOCK,HOLDLOCK) WHERE Id=@asinId AND SellerId=@sellerId
                    AND AsinCode=@code AND SellerPauseOwned=0 AND (Status IS NULL OR Status NOT IN('Archived','Inactive','Paused'))
                    AND (Marketplace IS NULL OR LOWER(Marketplace) LIKE 'amazon%');`)).recordset[0];
            if (!eligible) {
                if (complete) await this._sellerRuns.mark(run, asinId, 'SKIPPED', 'seller_sync_item_ineligible', tx);
                return false;
            }
            await write(tx, db, eligible);
            if (complete) await this._sellerRuns.mark(run, asinId, 'COMPLETED', null, tx);
            else await this._sellerRuns.fence(run, tx, { lock: true });
            return true;
        });
    }

    // ============================================
    // GLOBAL: Sync All Sellers (parallel batching)
    // ============================================
    /**
     * Non-blocking entry point for the global live sync.
     *
     * Returns as soon as the run is CLAIMED (so the HTTP handler can answer
     * truthfully), then keeps syncing in the background. Distinguishes
     * "started" from "already running" without waiting hours for completion.
     */
    async startGlobalSync(options = {}) {
        if (this._globalSyncRunning) return { accepted: false, status: 'IN_PROGRESS', error: 'Global live sync already in progress' };
        let settled = false;
        let resolveAdmission;
        let rejectAdmission;
        const admission = new Promise((resolve, reject) => { resolveAdmission = resolve; rejectAdmission = reject; });
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            rejectAdmission(syncError('seller_sync_admission_timeout', 'Global synchronization admission timed out. Check run status before retrying.', 503));
        }, this._config.globalAdmissionMs || 45000);
        const onAdmitted = receipt => {
            if (settled) return false;
            settled = true;
            clearTimeout(timer);
            resolveAdmission(receipt);
            return true;
        };
        // The existing owner keeps its global lock from acquisition through
        // completion. HTTP acceptance follows the persisted manifest, not a
        // probe lock or a timing guess about another asynchronous operation.
        Promise.resolve(this.syncAllSellers({ ...options, _onAdmitted: onAdmitted }))
            .then(result => {
                if (!settled) onAdmitted({ accepted: false, status: result?.status || 'FAILED', error: result?.error || 'Global synchronization was not accepted.' });
            })
            .catch(error => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    rejectAdmission(error);
                } else console.error('[liveDataSync] Global run stopped:', error.code || 'global_sync_failed');
            });
        return admission;
    }

    _reconcileSellerAttempts(attempts) {
        const items = new Map();
        for (const result of attempts) {
            for (const item of result.itemResults || []) items.set(item.asinId, item.status);
        }
        if (!items.size) {
            const result = attempts.at(-1) || {};
            return { totalAsins: result.totalAsins || 0, updated: result.updatedAsins || 0,
                failed: result.failedAsins || 0, skipped: result.skippedAsins || 0, pending: result.pendingAsinsCount || 0 };
        }
        const statuses = [...items.values()];
        return { totalAsins: items.size, updated: statuses.filter(s => s === 'COMPLETED').length,
            failed: statuses.filter(s => s === 'FAILED').length, skipped: statuses.filter(s => s === 'SKIPPED').length,
            pending: statuses.filter(s => s === 'PENDING').length };
    }

    async syncAllSellers(options = {}) {
        const {
            concurrency = this._config.maxConcurrency,
            sellerIds = null,
            maxRetries = 2,
            globalTimeoutMs = 2 * 60 * 60 * 1000 // 2 hours default
        } = options;
        const startTime = Date.now();

        // Prevent duplicate global sync (in-process).
        if (this._globalSyncRunning) {
            return { error: 'Global live sync already in progress', status: 'IN_PROGRESS' };
        }
        this._globalSyncRunning = true;

        // Cross-PM2-instance guard: only ONE worker may run the global sync —
        // otherwise every PM2 instance runs the same seller list -> N× RPM.
        // The lock MUST outlive the run: a TTL shorter than globalTimeoutMs would
        // silently expire mid-run and let a second worker start a concurrent sync.
        let globalLock;
        let sellers = [];
        let runId;
        try {
        globalLock = await creatorsApiRateGate.acquireLock('syncAllSellers', {
            ttlMs: globalTimeoutMs + 5 * 60 * 1000,
            maxWaitMs: 3000,
            retryMs: 1000,
        });
        if (!globalLock) {
            this._globalSyncRunning = false;
            return { error: 'Global live sync already in progress (another instance)', status: 'IN_PROGRESS' };
        }

        this._globalSyncProgress = null;
        this._lastGlobalSummary = null;
        this._globalSyncAborted = false;
        this._globalSyncAbortReason = null;
        this._abortCheckAt = 0;
        await creatorsApiRateGate.clearGlobalSyncAbort().catch(() => {});

        // Build the seller list FIRST so we can create the durable run record
        const pool = await getPool();
        const hardPredicate = asinCompletenessService.buildHardPredicate();
        let sellersQuery = `
            SELECT s.Id, s.Name,
                   COUNT(a.Id) as AsinCount,
                   COUNT(a.Id) - ISNULL(SUM(CASE WHEN (${hardPredicate}) THEN 1 ELSE 0 END), 0) AS IncompleteCount
            FROM Sellers s
            JOIN Asins a ON a.SellerId = s.Id
            WHERE s.IsActive = 1 AND a.SellerPauseOwned=0 AND a.Status = 'Active' AND a.AsinCode LIKE 'B0%'
            GROUP BY s.Id, s.Name, s.SyncPriority
            HAVING COUNT(a.Id) > 0
        `;
        const request = pool.request();
        if (sellerIds && sellerIds.length > 0) {
            sellersQuery += ` AND s.Id IN (${sellerIds.map((_, i) => `@sellerId${i}`).join(',')})`;
            sellerIds.forEach((id, i) => request.input(`sellerId${i}`, sql.VarChar, id));
        }
        sellersQuery += `
            ORDER BY ISNULL(s.SyncPriority, 999), s.Name
        `;

        const sellersResult = await request.query(sellersQuery);
        sellers = sellersResult.recordset;

        console.log(`⚡ Live sync all: ${sellers.length} sellers (${sellers.reduce((s, v) => s + v.AsinCount, 0)} ASINs)`);
        console.log(`   Config: concurrency=${concurrency}, retries=${maxRetries}, delay=${this._config.sellerDelay}ms, timeout=${globalTimeoutMs}ms`);
        this.emit('liveSyncAll:started', { totalSellers: sellers.length });

        // Create durable run record with expected seller manifest
        runId = await LiveSyncTracker.startRun({
            triggerType: 'MANUAL',
            totalSellers: sellers.length,
            totalAsins: sellers.reduce((s, v) => s + v.AsinCount, 0),
            createdBy: options.userId || 'system',
            sellers: sellers.map(s => ({
                sellerId: s.Id,
                sellerName: s.Name,
                marketplace: 'amazon.in',
                asinCount: s.AsinCount
            }))
        });

        // Global progress tracking (for status endpoint). Published to Redis so
        // EVERY PM2 worker can serve it — the process that answers /status is
        // usually not the one running the sync.
        this._globalSyncProgress = {
            runId,
            totalSellers: sellers.length,
            processedSellers: 0,
            currentSeller: null,
            startTime,
            status: 'RUNNING',
            owner: process.pid,
        };
        this._publishGlobalSyncState();

        if (options._onAdmitted && options._onAdmitted({ accepted: true, status: 'STARTED', runId }) === false) {
            throw syncError('seller_sync_admission_timeout', 'Global synchronization admission timed out.', 503);
        }
        } catch (error) {
            this._globalSyncRunning = false;
            if (globalLock) {
                if (LiveSyncTracker.currentRunId) {
                    await LiveSyncTracker.completeRun('FAILED', { errorMessage: 'Global synchronization could not complete admission.' }).catch(() => {});
                }
                await creatorsApiRateGate.releaseLock('syncAllSellers', globalLock);
            }
            if (this._globalSyncProgress) {
                this._globalSyncProgress = { ...this._globalSyncProgress, status: 'FAILED', running: false };
                this._publishGlobalSyncState();
            }
            throw error;
        }

        // Global timeout safety net. Must stay referenced until the run ends —
        // a GC'd timeout would silently stop working. Cleared in finally.
        let globalTimeout = setTimeout(() => {
            console.error('⚡ Global live sync TIMEOUT — aborting');
            this._globalSyncAborted = true;
            this._globalSyncProgress = {
                ...this._globalSyncProgress,
                status: 'TIMEOUT',
                timedOut: true,
            };
            this._publishGlobalSyncState();
        }, globalTimeoutMs);

        let runCompletedNormally = false;
        let runError = null;

        try {
            const results = [];

            // ── One seller at a time, COMPLETENESS-GATED ───────────────────
            // Each seller is synced until every active ASIN meets the completeness
            // predicate (or the bounded per-seller attempt cap is hit), and only
            // then do we move to the next seller. Concurrency is forced to 1
            // (config default) so RPM is never multiplied across sellers.
            const maxSellerAttempts = parseInt(process.env.LIVE_SYNC_MAX_SELLER_ATTEMPTS || '2', 10);
            const sellerDelay = this._config.sellerDelay;
            const hardCapReached = globalTimeoutMs ? startTime + globalTimeoutMs : null;

            let processedSellers = 0;
            for (const seller of sellers) {
                if (await this._isGlobalSyncAborted()) {
                    console.warn('⚡ Global sync aborted — stopping seller loop');
                    break;
                }
                if (hardCapReached && Date.now() > hardCapReached) {
                    console.warn(`⚡ Global sync timeout (${(globalTimeoutMs / 60000).toFixed(0)}min) reached — stopping seller loop`);
                    break;
                }

                if (processedSellers > 0) {
                    await this._delay(sellerDelay); // 2s breathing room between sellers
                }

                processedSellers++;
                const progress = `[${processedSellers}/${sellers.length}]`;
                this._globalSyncProgress.processedSellers = processedSellers;
                this._globalSyncProgress.currentSeller = { name: seller.Name, id: seller.Id, asinCount: seller.AsinCount, attempt: 0 };
                this._publishGlobalSyncState();

                // Mark seller as RUNNING in durable tracker
                await LiveSyncTracker.startSeller(seller.Id, 1, maxRetries + maxSellerAttempts);

                // 1) The main live sync pass (with retry-on-fatal).
                let sellerResult = null;
                let lastError = null;
                for (let attempt = 0; attempt <= maxRetries; attempt++) {
                    try {
                        if (attempt > 0) {
                            console.log(`  ${progress} 🔄 ${seller.Name} — retry ${attempt}/${maxRetries}`);
                            this._globalSyncProgress.currentSeller.attempt = attempt;
                            await this._delay(this._config.retryDelay);
                        }
                        sellerResult = await this.syncSellerLiveData(seller.Id, { global: true, userId: options.userId ?? null });
                        break;
                    } catch (err) {
                        lastError = err;
                        console.warn(`  ${progress} ⚠️  ${seller.Name}: attempt ${attempt + 1}/${maxRetries} failed — ${err.message}`);
                    }
                }

                if (!sellerResult) {
                    await LiveSyncTracker.completeSeller(seller.Id, 'FAILED', lastError?.message);
                    results.push({ sellerId: seller.Id, name: seller.Name, status: 'FAILED', error: lastError?.message, retries: maxRetries });
                    continue;
                }

                const attempts = [sellerResult];
                let aggregate = this._reconcileSellerAttempts(attempts);
                // Update seller progress with results so far
                await LiveSyncTracker.updateSellerProgress(seller.Id, {
                    updatedAsins: aggregate.updated,
                    failedAsins: aggregate.failed,
                    skippedAsins: aggregate.skipped,
                });

                // TPD is permanent for the day — don't waste completeness retries.
                // 429 throttle is temporary but can last hours — skip completeness retries
                // and defer to next run rather than burning retries on same throttle.
                if (sellerResult.pausedReason || !sellerResult.success) {
                    console.log(`  ${progress} ⏸️  ${seller.Name}: ${sellerResult.pausedReason}, deferring remaining ${sellerResult.pendingAsinsCount || 0} ASIN(s) to a later run.`);
                    const failed = ['FAILED','CANCELLED','INTERRUPTED'].includes(sellerResult.status) && !aggregate.updated;
                    const status = failed ? 'FAILED' : sellerResult.status === 'SKIPPED' ? 'SKIPPED' : 'PARTIAL';
                    await LiveSyncTracker.completeSeller(seller.Id, status, sellerResult.pausedReason);
                    results.push({ sellerId: seller.Id, name: seller.Name, status,
                        pausedReason: sellerResult.pausedReason, ...aggregate, duration: sellerResult.duration || 0 });
                    continue;
                }

                // 2) Completeness gate: keep refining THIS seller (only its gaps)
                //    until complete or the attempt cap is exhausted.
                const completenessScope = { scopeWhere: "SellerPauseOwned=0 AND (Status IS NULL OR Status NOT IN('Archived','Inactive','Paused')) AND (Marketplace IS NULL OR LOWER(Marketplace) LIKE 'amazon%')" };
                let completeness = await asinCompletenessService.getSellerCompleteness(seller.Id, completenessScope);
                let completenessAttempt = 0;
                while (completeness.incomplete > 0 && completenessAttempt < maxSellerAttempts) {
                    if (await this._isGlobalSyncAborted()) break;
                    if (hardCapReached && Date.now() > hardCapReached) break;
                    completenessAttempt++;
                    this._globalSyncProgress.currentSeller.attempt = maxRetries + completenessAttempt;

                    const incompleteAsins = await asinCompletenessService.listIncompleteAsins(seller.Id, { limit: 500, ...completenessScope });
                    if (incompleteAsins.length === 0) break;

                    console.log(`  ${progress} 🔁 ${seller.Name} — completeness pass ${completenessAttempt}/${maxSellerAttempts}: re-syncing ${incompleteAsins.length} incomplete ASIN(s)`);
                    try {
                        sellerResult = await this.syncSellerLiveData(seller.Id, { asinCodes: incompleteAsins.map((a) => a.AsinCode), global: true, userId: options.userId ?? null });
                        attempts.push(sellerResult);
                        if (sellerResult.status !== 'COMPLETED' || !sellerResult.terminal || !sellerResult.success) break;
                    } catch (err) {
                        lastError = err;
                        console.warn(`  ${progress} Completeness pass could not finish: ${err.code || 'seller_sync_failed'}`);
                        break;
                    }
                    completeness = await asinCompletenessService.getSellerCompleteness(seller.Id, completenessScope);
                }

                const missing = await asinCompletenessService.getMissingFieldBreakdown(seller.Id, completenessScope);
                console.log(`  ${progress} ${completeness.incomplete === 0 ? '✅' : '⚠️'} ${seller.Name}: ${completeness.complete}/${completeness.total} ASINs complete (${completeness.percent}%)${completeness.incomplete > 0 ? `, ${completeness.incomplete} still incomplete; missing ${JSON.stringify(omitZero(missing))}` : ''} in ${((sellerResult.duration || 0) / 1000).toFixed(1)}s`);

                aggregate = this._reconcileSellerAttempts(attempts);
                const freshlyComplete = !lastError && sellerResult.terminal && sellerResult.status === 'COMPLETED' && sellerResult.success
                    && !aggregate.failed && !aggregate.pending && !aggregate.skipped;
                const sellerStatus = completeness.incomplete > 0 || !freshlyComplete ? 'PARTIAL' : 'SUCCESS';
                await LiveSyncTracker.completeSeller(seller.Id, sellerStatus, completeness.incomplete > 0 ? `Incomplete ASINs: ${completeness.incomplete}` : null);
                await LiveSyncTracker.updateSellerProgress(seller.Id, {
                    updatedAsins: aggregate.updated,
                    failedAsins: aggregate.failed,
                    skippedAsins: aggregate.skipped,
                    completeAsins: completeness.complete,
                    totalAsins: completeness.total,
                    incompleteAsins: completeness.incomplete,
                    completePercent: completeness.percent,
                    missingFieldsJson: missing
                });

                results.push({
                    sellerId: seller.Id,
                    name: seller.Name,
                    status: sellerStatus,
                    ...aggregate,
                    pausedReason: sellerResult.pausedReason || null,
                    completeAsins: completeness.complete,
                    incompleteAsins: completeness.incomplete,
                    completePercent: completeness.percent,
                    missingFields: missing,
                    duration: sellerResult.duration || 0
                });
            }

            runCompletedNormally = true;

            const totalDuration = Date.now() - startTime;
            const totalAsinsAll = results.reduce((sum, r) => sum + (r.totalAsins || 0), 0);
            const completeAsinsAll = results.reduce((sum, r) => sum + (r.completeAsins || 0), 0);
            const summary = {
                totalSellers: sellers.length,
                success: results.filter(r => r.status === 'SUCCESS').length,
                partial: results.filter(r => r.status === 'PARTIAL').length,
                failed: results.filter(r => r.status === 'FAILED').length,
                skipped: results.filter(r => r.status === 'SKIPPED').length,
                totalAsinsUpdated: results.reduce((sum, r) => sum + (r.updated || 0), 0),
                totalAsinsFailed: results.reduce((sum, r) => sum + (r.failed || 0), 0),
                totalAsinsSkipped: results.reduce((sum, r) => sum + (r.skipped || 0), 0),
                totalAsins: totalAsinsAll,
                totalAsinsComplete: completeAsinsAll,
                completenessPercent: totalAsinsAll > 0 ? +((completeAsinsAll / totalAsinsAll) * 100).toFixed(1) : 100,
                duration: totalDuration,
                aborted: this._globalSyncAborted,
                abortReason: this._globalSyncAborted ? this._globalSyncAbortReason : null,
                sellersProcessed: results.length,
                completedAt: new Date().toISOString()
            };

            console.log(`${summary.aborted ? '⛔ Live sync ABORTED' : '⚡ Live sync complete'}: ${summary.success}/${summary.totalSellers} sellers complete, ${summary.partial} partial, ${summary.failed} failed, ${completeAsinsAll}/${totalAsinsAll} ASINs complete (${summary.completenessPercent}%), ${summary.totalAsinsUpdated} updated in ${(totalDuration / 1000).toFixed(1)}s`);

            if (summary.aborted) {
                try {
                    const SocketService = require('./socketService');
                    const io = SocketService.getIo();
                    if (io) io.emit('liveSyncAll:aborted', { runId });
                } catch (e) { /* socket not critical */ }
            }

            this.emit('liveSyncAll:completed', summary);

            this._lastGlobalSummary = summary;

            // Emit socket event for real-time UI updates
            try {
                const SocketService = require('./socketService');
                const io = SocketService.getIo();
                if (io) {
                    io.emit('liveSyncAll:completed', { runId });
                    io.emit('ASINS_UPDATED', { runId });
                }
            } catch (e) { /* socket not critical */ }

            return { success: true, summary, results, runId };
        } catch (runErr) {
            runError = runErr;
            console.error('⚡ Global live sync FATAL ERROR:', runErr);
            throw runErr;
        } finally {
            clearTimeout(globalTimeout);
            this._globalSyncRunning = false;
            const wasAborted = this._globalSyncAborted;
            this._globalSyncAborted = false;
            this._globalSyncAbortReason = null;
            this._abortCheckAt = 0;
            // Clear the shared abort signal so it cannot leak into a later run.
            await creatorsApiRateGate.clearGlobalSyncAbort().catch(() => {});
            await creatorsApiRateGate.releaseLock('syncAllSellers', globalLock);

            // Determine terminal run status
            let terminalStatus;
            if (this._globalSyncProgress?.status === 'TIMEOUT') {
                terminalStatus = 'TIMEOUT';
            } else if (wasAborted) {
                terminalStatus = 'ABORTED';
            } else if (runError) {
                terminalStatus = 'FAILED';
            } else if (runCompletedNormally) {
                const summary = this._lastGlobalSummary;
                terminalStatus = summary.failed && !summary.success && !summary.partial ? 'FAILED'
                    : summary.partial || summary.failed || summary.skipped || summary.sellersProcessed < summary.totalSellers ? 'PARTIAL' : 'COMPLETED';
            } else {
                terminalStatus = 'FAILED';
            }

            // Complete the durable run record
            const finalSummary = this._lastGlobalSummary || {
                totalSellers: sellers.length,
                success: 0,
                partial: 0,
                failed: sellers.length,
                totalAsins: 0,
                totalAsinsComplete: 0,
                completenessPercent: 0,
                duration: Date.now() - startTime,
                aborted: wasAborted,
                abortReason: wasAborted ? this._globalSyncAbortReason : null,
                sellersProcessed: 0,
                completedAt: new Date().toISOString()
            };
            await LiveSyncTracker.completeRun(terminalStatus, {
                ...finalSummary,
                processedSellers: finalSummary.sellersProcessed || 0,
                successfulSellers: finalSummary.success || 0,
                failedSellers: finalSummary.failed || 0,
                updatedAsins: finalSummary.totalAsinsUpdated || 0,
                failedAsins: finalSummary.totalAsinsFailed || 0,
                skippedAsins: finalSummary.totalAsinsSkipped || 0,
                errorMessage: runError ? 'Global synchronization failed.' : (wasAborted ? 'Global synchronization was cancelled.' : null)
            });

            this._globalSyncProgress = {
                ...this._globalSyncProgress,
                status: terminalStatus,
                running: false,
                summary: finalSummary,
                abortRequested: false,
                currentSeller: null,
                completedAt: new Date().toISOString(),
            };
            // Keep the terminal snapshot readable by every worker for a while so a
            // late poll still sees "finished" instead of "never ran".
            this._publishGlobalSyncState(30 * 60);
        }
    }

    /**
     * Status snapshot for the global live sync, safe to call from ANY worker.
     *
     * Reads the Redis-published snapshot first (written by the worker that owns
     * the run) and falls back to local fields when Redis is unavailable. Local
     * values are always authoritative for the running worker itself.
     */
    async getGlobalSyncStatus() {
        let shared = null;
        try {
            shared = await creatorsApiRateGate.getGlobalSyncState();
        } catch (e) { /* fall through to local */ }

        const localRunning = this._globalSyncRunning;
        const localProgress = this._globalSyncProgress;
        // Prefer whichever view says "running" — a running worker must never be
        // reported as idle just because its state write failed or expired.
        const isRunning = localRunning || !!(shared && shared.running);
        const progress = (localRunning ? localProgress || shared : shared || localProgress) || null;

        const syncs = Array.from(this.activeSyncs.values()).map(s => ({
            sellerId: s.sellerId,
            status: s.status || 'RUNNING',
            processed: s.successCount,
            total: s.totalAsins,
        }));
        // Other workers know how many sellers are in flight, not which ones.
        const activeSyncs = Math.max(this.activeSyncs.size, shared?.activeSyncs || 0);

        // Abort state must be visible from any worker: the local flag covers the
        // owner, the shared signal covers everyone else (and races where the
        // progress snapshot hasn't caught up yet).
        let abortRequested = !!(this._globalSyncAborted || progress?.abortRequested);
        if (!abortRequested && isRunning) {
            try {
                abortRequested = !!(await creatorsApiRateGate.getGlobalSyncAbort());
            } catch (e) { /* best effort */ }
        }

        return {
            isRunning,
            activeSyncs,
            syncs,
            globalProgress: progress,
            abortRequested,
            abortReason: this._globalSyncAbortReason || progress?.abortReason || null,
            lastSummary: this._lastGlobalSummary || shared?.summary || null,
            stale: !!(shared && shared.running && !localRunning && progress?.status === 'COMPLETED'),
        };
    }

    /**
     * Get global live sync status by runId from durable tracker.
     * Works from ANY worker — reads from database, not process memory.
     */
    async getGlobalSyncStatusByRunId(runId) {
        if (!runId) return null;
        try {
            const run = await LiveSyncTrackerClass.getRun(runId);
            if (!run) return null;

            const sellers = run.sellers || [];
            const totalSellers = sellers.length;
            const completedSellers = sellers.filter(s => ['SUCCESS', 'COMPLETED', 'PARTIAL', 'FAILED', 'SKIPPED', 'CANCELLED'].includes(s.Status)).length;
            const runningSellers = sellers.filter(s => s.Status === 'RUNNING').length;
            const pendingSellers = sellers.filter(s => s.Status === 'PENDING').length;

            const isRunning = run.Status === 'RUNNING' || run.Status === 'STARTING';

            return {
                runId,
                isRunning,
                status: run.Status,
                totalSellers,
                completedSellers,
                runningSellers,
                pendingSellers,
                processedSellers: completedSellers,
                currentSeller: sellers.find(s => s.Status === 'RUNNING')?.SellerName || null,
                startTime: run.StartTime,
                endTime: run.EndTime,
                summary: {
                    totalSellers: run.TotalSellers,
                    success: run.SuccessfulSellers,
                    partial: sellers.filter(s => s.Status === 'PARTIAL').length,
                    skipped: sellers.filter(s => s.Status === 'SKIPPED').length,
                    failed: run.FailedSellers,
                    totalAsins: run.TotalAsins,
                    updatedAsins: run.UpdatedAsins,
                    totalAsinsUpdated: run.UpdatedAsins,
                    failedAsins: run.FailedAsins,
                    completenessPercent: run.TotalAsins > 0 ? +((run.TotalAsinsComplete || 0) / run.TotalAsins * 100).toFixed(1) : 100,
                    duration: run.EndTime ? new Date(run.EndTime) - new Date(run.StartTime) : Date.now() - new Date(run.StartTime),
                    aborted: run.Status === 'ABORTED',
                    abortReason: run.ErrorMessage,
                    completedAt: run.EndTime
                },
                sellers: sellers.map(s => ({
                    sellerId: s.SellerId,
                    name: s.SellerName,
                    status: s.Status,
                    updatedAsins: s.UpdatedAsins,
                    failedAsins: s.FailedAsins,
                    completeAsins: s.CompleteAsins,
                    totalAsins: s.TotalAsins,
                    incompleteAsins: s.IncompleteAsins,
                    completePercent: s.TotalAsins > 0 ? +((s.CompleteAsins || 0) / s.TotalAsins * 100).toFixed(1) : 100,
                    duration: s.EndTime && s.StartTime ? new Date(s.EndTime) - new Date(s.StartTime) : 0,
                    error: s.ErrorMessage
                }))
            };
        } catch (e) {
            console.warn('[liveDataSync] Global run status unavailable:', e.code || e.name);
            throw syncError('seller_sync_status_unavailable', 'Recorded synchronization status is unavailable. Try again.', 503);
        }
    }

    _getAvailableCredIds() {
        const CreatorsApiCredentials = require('./creatorsApiCredentials');
        return CreatorsApiCredentials.credentials
            .filter(c => c.clientId && c.clientSecret && c.consecutiveErrors < 5)
            .map(c => c.id);
    }

    _getCredInfo(credId) {
        const CreatorsApiCredentials = require('./creatorsApiCredentials');
        const cred = CreatorsApiCredentials.credentials.find(c => c.id === credId);
        if (!cred) throw new Error(`Credential '${credId}' not found`);
        return {
            marketplace: cred.marketplace || 'www.amazon.in',
            partnerTag: cred.partnerTag,
        };
    }

    _selectBestCred() {
        const CreatorsApiCredentials = require('./creatorsApiCredentials');
        const healthy = CreatorsApiCredentials.credentials
            .filter(c => c.clientId && c.clientSecret && c.consecutiveErrors < 5);
        if (healthy.length === 0) return null;

        // Prefer non-throttled credentials (TPD is account-wide, tracked by the rate gate)
        const now = Date.now();
        let best = null;
        let bestTpd = Infinity;

        for (const cred of healthy) {
            if (this._credThrottledUntil.get(cred.id) === Infinity) continue; // TPD exhausted permanently
            if ((this._credThrottledUntil.get(cred.id) || 0) > now) continue; // Temporarily throttled

            // Prefer least recently used healthy cred; TPD is shared account-wide.
            const tpd = now - (cred.lastUsed || 0);
            if (tpd < bestTpd) {
                bestTpd = tpd;
                best = cred.id;
            }
        }

        return best;
    }

    _isCredThrottled(credId) {
        const until = this._credThrottledUntil.get(credId);
        if (!until) return false;
        if (until === Infinity) return true;
        return Date.now() < until;
    }

    // ============================================
    // Internal: Playwright Scraper Enrichment for a batch
    // Scrapes rating, reviewCount, hasAplus concurrently (or FULL product data
    // when opts.full=true) for API-inaccessible ASINs. Concurrency is capped by
    // the scraper service semaphore (SCRAPER_CONCURRENT_PAGES). Never throws —
    // failures are collected as missing entries. Returns Map<asinCode, data>.
    // ============================================
    async _scrapeEnrichmentBatch(codes, opts = {}) {
        const results = new Map();
        const errors = new Map();
        await Promise.allSettled(
            codes.map(async (code) => {
                try {
                    await this._assertRun();
                    const r = await playwrightScraperService.scrapeAsin(code, opts);
                    if (r && r.title) {
                        results.set(code, opts.full ? r : {
                            rating: r.rating ?? null,
                            reviewCount: r.reviewCount ?? null,
                            hasAplus: r.hasAplus ?? false,
                        });
                    } else {
                        errors.set(code, 'NO_TITLE');
                    }
                } catch (e) {
                    errors.set(code, e.message);
                }
            }),
        );
        await this._assertRun();
        return { results, errors };
    }

    // ============================================
    // Internal: Apply scraped rating/review/hasAplus to Asins + today's history
    // Runs AFTER the API batch write, so scraped values always win without
    // clobbering API-provided fields.
    // ============================================
    async _applyScrapeEnrichment(results, ownerSellerId) {
        if (!(results instanceof Map) || !results.size) return;
        const { run } = await this._assertRun();
        const items = (await this._sellerRuns.items(run)).filter(a => a.Status === 'COMPLETED');
        for (const item of items) {
            const d = results.get(item.AsinCode);
            if (!d) continue;
            try {
                await this._withLiveWrite(item.Id, ownerSellerId, async (tx, db) => {
                    const updated = await db.request().input('id', sql.VarChar(50), item.Id)
                        .input('rating', sql.Decimal(3, 2), d.rating)
                        .input('reviewCount', sql.Int, d.reviewCount).input('hasAplus', sql.Bit, d.hasAplus)
                        .query(`UPDATE dbo.Asins SET Rating=ISNULL(@rating,Rating),ReviewCount=ISNULL(@reviewCount,ReviewCount),
                            HasAplus=ISNULL(@hasAplus,HasAplus),UpdatedAt=dbo.GetEnvDate() WHERE Id=@id;`);
                    if (updated.rowsAffected[0] !== 1) throw syncError('seller_sync_write_conflict', 'The catalog item could not be committed.', 409);
                    await this._upsertAsinHistory(tx, item.Id, { rating: d.rating, reviewCount: d.reviewCount, source: 'LIVE' });
                }, { complete: false });
            } catch (error) {
                if (this._isRunStop(error)) throw error;
                // Optional rating enrichment does not undo the already
                // committed API result or claim that an enrichment write won.
                console.warn('[liveDataSync] Optional enrichment was not applied');
            }
        }
    }

    // ============================================
    // Internal: Write FULL scraped product data (API-inaccessible ASINs)
    // ============================================
    async _applyFullScrape(results,ownerSellerId) {
        if (!(results instanceof Map) || results.size === 0) return;
        const { run } = await this._assertRun();
        const items = (await this._sellerRuns.items(run)).filter(a => a.Status === 'PENDING');
        for (const item of items) {
            const code = item.AsinCode;
            const d = results.get(code);
            if (!d) continue;
            try {
                await this._withLiveWrite(item.Id, ownerSellerId, async (transaction, pool) => {
                const hasDeal = !!(d.dealBadge && d.dealBadge.trim() && !/no deal/i.test(d.dealBadge));
                const dealBadge = (d.dealBadge ?? '').toString().trim().slice(0, 100);
                const updated = await pool.request()
                    .input('id', sql.VarChar, item.Id)
                    .input('title', sql.NVarChar(sql.MAX), d.title)
                    .input('currentPrice', sql.Decimal(18, 2), d.currentPrice)
                    .input('mrp', sql.Decimal(18, 2), d.mrp)
                    .input('discount', sql.Int, d.discountPercentage)
                    .input('rating', sql.Decimal(3, 2), d.rating)
                    .input('reviewCount', sql.Int, d.reviewCount)
                    .input('hasAplus', sql.Bit, d.hasAplus ? 1 : 0)
                    .input('mainImage', sql.NVarChar(sql.MAX), d.imageUrl)
                    .input('imageCount', sql.Int, d.imagesCount)
                    .input('mainCategory', sql.NVarChar, d.category)
                    .input('brand', sql.NVarChar, d.brand)
                    .input('availability', sql.NVarChar, d.availability)
                    .input('soldBy', sql.NVarChar, d.soldBy)
                    .input('hasDeal', sql.Bit, hasDeal ? 1 : 0)
                    .input('dealBadge', sql.NVarChar, dealBadge)
                    .input('dealType', sql.NVarChar, dealBadge.slice(0, 50))
                    .input('mainBSR', sql.Int, d.bsr)
                    .input('subBSR', sql.Int, d.subBsr)
                    .input('subBSRCategory', sql.NVarChar(255), d.subBsrCategory)
                    .input('bulletPointCount', sql.Int, Array.isArray(d.bulletPoints) ? d.bulletPoints.length : 0)
                    .input('bulletPoints', sql.NVarChar(sql.MAX), Array.isArray(d.bulletPoints) ? JSON.stringify(d.bulletPoints) : (d.bulletPointsText || null))
                    .input('description', sql.NVarChar(sql.MAX), d.description || null)
                    .query(`
                        UPDATE Asins SET
                            Title = ISNULL(@title, Title),
                            CurrentPrice = ISNULL(NULLIF(@currentPrice, 0), CurrentPrice),
                            Mrp = ISNULL(@mrp, Mrp),
                            DiscountPercentage = ISNULL(@discount, DiscountPercentage),
                            Rating = ISNULL(NULLIF(@rating, 0), Rating),
                            ReviewCount = ISNULL(@reviewCount, ReviewCount),
                            HasAplus = ISNULL(@hasAplus, HasAplus),
                            ImageUrl = ISNULL(@mainImage, ImageUrl),
                            ImagesCount = ISNULL(@imageCount, ImagesCount),
                            Category = ISNULL(@mainCategory, Category),
                            Brand = ISNULL(@brand, Brand),
                            AvailabilityStatus = ISNULL(@availability, AvailabilityStatus),
                            SoldBy = ISNULL(@soldBy, SoldBy),
                            HasDeal = ISNULL(@hasDeal, HasDeal),
                            DealBadge = ISNULL(@dealBadge, DealBadge),
                            DealType = ISNULL(@dealType, DealType),
                            BSR = ISNULL(NULLIF(@mainBSR, 0), BSR),
                            SubBSR = ISNULL(NULLIF(@subBSR, 0), SubBSR),
                            SubBSRCategory = ISNULL(@subBSRCategory, SubBSRCategory),
                            BulletPoints = ISNULL(NULLIF(@bulletPointCount, 0), BulletPoints),
                            BulletPointsText = ISNULL(@bulletPoints, BulletPointsText),
                            ProductDescription = ISNULL(NULLIF(@description, ''), ProductDescription),
                            ScrapeStatus = 'COMPLETED',
                            LastScrapeStatus = 'COMPLETED',
                            LastScrapedAt = dbo.GetEnvDate(),
                            LastSyncSource = 'SCRAPER',
                            UpdatedAt = dbo.GetEnvDate()
                        WHERE Id = @id
                    `);

                if (updated.rowsAffected[0] !== 1) throw syncError('seller_sync_write_conflict', 'The catalog item could not be committed.', 409);

                // Record today's history snapshot for the full-scraped ASIN
                await this._upsertAsinHistory(transaction, item.Id, {
                    price: d.currentPrice,
                    mrp: d.mrp,
                    bsr: d.bsr,
                    subBsr: d.subBsr,
                    rating: d.rating,
                    reviewCount: d.reviewCount,
                    source: 'SCRAPER'
                });
                });
            } catch (error) {
                if (this._isRunStop(error)) throw error;
                await this._sellerRuns.mark(run, item.Id, 'FAILED', 'seller_sync_write_failed');
            }
        }
    }

    // ============================================
    // Internal: Upsert today's AsinHistory snapshot
    // One row per ASIN per day — price, MRP, BSR, SubBSR, rating, reviews.
    // ============================================
    async _upsertAsinHistory(parent, asinId, data) {
        const { price, mrp, bsr, subBsr, rating, reviewCount, source } = data;
        await new sql.Request(parent)
            .input('asinId', sql.VarChar, asinId)
            .input('price', sql.Decimal(18, 2), price ?? null)
            .input('mrp', sql.Decimal(18, 2), mrp ?? null)
            .input('bsr', sql.Int, bsr ?? null)
            .input('subBSR', sql.Int, subBsr ?? null)
            .input('rating', sql.Decimal(3, 2), rating ?? null)
            .input('reviewCount', sql.Int, reviewCount ?? null)
            .input('source', sql.NVarChar, source)
            .query(`
                MERGE AsinHistory AS target
                USING (SELECT @asinId AS AsinId, CAST(dbo.GetEnvDate() AS DATE) AS [Date]) AS source
                ON target.AsinId = source.AsinId AND target.[Date] = source.[Date]
                WHEN MATCHED THEN
                    UPDATE SET
                        Price = ISNULL(@price, target.Price),
                        Mrp = ISNULL(@mrp, target.Mrp),
                        BSR = ISNULL(@bsr, target.BSR),
                        SubBSR = ISNULL(@subBSR, target.SubBSR),
                        Rating = ISNULL(@rating, target.Rating),
                        ReviewCount = ISNULL(@reviewCount, target.ReviewCount),
                        Source = @source
                WHEN NOT MATCHED THEN
                    INSERT (AsinId, [Date], Price, Mrp, BSR, SubBSR, Rating, ReviewCount, Source)
                    VALUES (source.AsinId, source.[Date], @price, @mrp, @bsr, @subBSR, @rating, @reviewCount, @source);
            `);
    }

    // ============================================
    // Internal: Process Batch
    // ============================================
    async _processBatch(sellerId, batch, credId, _stats, sellerName = null) {
        const { run } = await this._assertRun();
        for (const asin of batch.filter(a => !isValidAsinCode(a.AsinCode))) {
            await this._sellerRuns.mark(run, asin.Id, 'FAILED', 'invalid_asin_code');
        }
        batch = batch.filter(a => isValidAsinCode(a.AsinCode));
        if (!batch.length) return;
        const codes = [...new Set(batch.map(a => a.AsinCode))];
        let lastError;
        let data,offerCapture=null;
        // A credential rotation shares this bounded retry budget. Recursive
        // retries previously reset the attempt limit after every rotation.
        for (let attempt = 0; attempt <= this._config.maxRetries; attempt++) {
            try {
                await this._assertRun();
                const accountKey = creatorsApiRateGate.accountKeyFor(credId);
                if (await creatorsApiRateGate.getRemaining(accountKey) <= 0) {
                    throw creatorsTransient('CREATORS_TPD', 'Provider daily quota exhausted');
                }
                const credInfo = this._getCredInfo(credId);
                const api = this._getSdkApi(credId);
                await this._rateLimit(credId);
                await this._assertRun();
                if (!await creatorsApiRateGate.recordRequest(accountKey)) {
                    throw creatorsTransient('CREATORS_TPD', 'Provider daily quota exhausted');
                }
                await this._sellerRuns.attempt(run, batch.map(a => a.Id));
                const request = new CreatorsApiSdk.GetItemsRequestContent();
                request.partnerTag = credInfo.partnerTag;
                request.itemIds = codes;
                request.resources = this._getResources();
                request.itemIdType = 'ASIN';
                request.marketplace = credInfo.marketplace;
                const result = await api.getItemsWithHttpInfo(credInfo.marketplace, request);
                data = result.data;
                if(bbxObservation.captureEnabled())offerCapture={runId:run.runId,requestId:randomUUID(),marketplace:credInfo.marketplace,receivedAt:new Date(),rawItems:result.response?.body?.itemsResult?.items};
                this._updateRateFromHeader(result.response?.headers || {}, credId);
                break;
            } catch (error) {
                if (this._isRunStop(error) || error.code === 'CREATORS_TPD') throw error;
                lastError = error;
                const status = error.status || error.response?.status;
                if (status === 429 || error.code === 'CREATORS_THROTTLED') {
                    const retryAfter = parseInt(error.response?.headers?.['retry-after'] || '0', 10);
                    const backoff = retryAfter > 0 ? Math.min(retryAfter * 1000, 5 * 60 * 1000) : Math.min(10000 * (2 ** attempt), 80000);
                    this._credThrottledUntil.set(credId, Date.now() + backoff);
                    await creatorsApiRateGate.cooldownAfter429(creatorsApiRateGate.accountKeyFor(credId), backoff);
                    lastError = creatorsTransient('CREATORS_THROTTLED', 'Provider request throttled');
                } else if (status === 400 || status === 401) {
                    this._sdkClients.delete(credId);
                    credId = this._selectBestCred() || credId;
                }
                if (attempt < this._config.maxRetries) await this._delay(this._config.retryDelay);
            }
        }
        if (!data) throw lastError || new Error('Provider response unavailable');
        await this._assertRun();
        const items = data.itemsResult?.items || [];
        const fallback = [];
        const updated = [];
        for (const asin of batch) {
            const item = items.find(i => i.asin === asin.AsinCode);
            if (!item) { fallback.push(asin); continue; }
            try {
                if (await this._updateAsinFromLiveSync(asin.Id, sellerId, item, asin, null, sellerName,offerCapture)) updated.push(asin.AsinCode);
            } catch (error) {
                if (this._isRunStop(error)) throw error;
                await this._sellerRuns.mark(run, asin.Id, 'FAILED', 'seller_sync_write_failed');
            }
        }
        // All applies finish before the run can become terminal. Each write
        // repeats actor, seller, lifecycle, item scope and lease validation.
        if (this._config.scraperEnrichment && updated.length) {
            const { results } = await this._scrapeEnrichmentBatch([...new Set(updated)]);
            await this._applyScrapeEnrichment(results, sellerId);
        }
        if (fallback.length) {
            const { results } = await this._scrapeEnrichmentBatch([...new Set(fallback.map(a => a.AsinCode))], { full: true });
            await this._applyFullScrape(results, sellerId);
            for (const asin of fallback) {
                if (!results.has(asin.AsinCode)) await this._sellerRuns.mark(run, asin.Id, 'FAILED', 'seller_sync_provider_missing');
            }
        }
    }

    // Mark an ASIN as not accessible via API (permanent failure)

    // ============================================
    // 🔥 KEY: Update ALL Fields EXCEPT A+ and Rating Breakdown
    // ============================================
    async _updateAsinFromLiveSync(asinId, sellerId, item, asinRecord = null, scrapeData = null, sellerName = null,offerCapture=null) {
        return this._withLiveWrite(asinId, sellerId, async (transaction, _db, current) => {
            asinRecord = current;

            const extracted = this._extractFields(item, sellerName);

            // Scraper enrichment overrides API rating/reviewCount when available
            const rating = (scrapeData && scrapeData.rating != null) ? scrapeData.rating : extracted.rating;
            const reviewCount = (scrapeData && scrapeData.reviewCount != null) ? scrapeData.reviewCount : extracted.reviewCount;
            // HasAplus comes ONLY from scraper (API never returns it). Null = leave existing value.
            const hasAplus = (scrapeData && scrapeData.hasAplus != null) ? (scrapeData.hasAplus ? 1 : 0) : null;

            // Price Dispute Calculation — read UploadedPrice from DB record (passed from batch query)
            const uploadedPrice = asinRecord?.UploadedPrice || 0;
            const currentPrice = extracted.priceAmount || 0;
            const dealBadge = extracted.dealBadge || '';

            // Any deal badge present → suppress dispute (deals change prices frequently)
            // Includes: Lightning Deal, Limited Time Deal, Prime Day, Coupon, % off, Ends in, etc.
            const hasDeal = dealBadge && dealBadge !== 'No deal found' && dealBadge.trim().length > 0;

            let priceDispute = false;
            if (uploadedPrice > 0 && currentPrice > 0) {
                const priceDiff = Math.abs(uploadedPrice - currentPrice);
                if (!hasDeal && priceDiff > 5) {
                    priceDispute = true;
                }
            }

            // ⚠️ Update ALL fields EXCEPT:
            // - HasAplus, AplusContent, AplusModuleCount (from Octoparse)
            // - RatingBreakdown (from Octoparse)

            const updated = await new sql.Request(transaction)
                .input('asinId', sql.VarChar, asinId)
                .input('ownerSellerId', sql.VarChar(50), sellerId)
                .input('title', sql.NVarChar(sql.MAX), extracted.title)
                .input('parentAsin', sql.NVarChar, extracted.parentAsin)
                .input('currentPrice', sql.Decimal(18, 2), extracted.priceAmount)
                .input('mrp', sql.Decimal(18, 2), extracted.mrpAmount)
                .input('discount', sql.Int, extracted.discountPercent)
                .input('mainImage', sql.NVarChar(sql.MAX), extracted.mainImage)
                .input('rating', sql.Decimal(3, 2), rating)
                .input('reviewCount', sql.Int, reviewCount)
                .input('hasAplus', sql.Bit, hasAplus)
                .input('mainBSR', sql.Int, extracted.mainBSR)
                .input('subBSR', sql.Int, extracted.subBSR)
                .input('subBSRCategory', sql.NVarChar(255), extracted.subBSRCategory)
                .input('mainCategory', sql.NVarChar, extracted.mainCategory)
                .input('subCategory', sql.NVarChar, extracted.subCategory)
                .input('categoryPath', sql.NVarChar(500), extracted.categoryPath)
                .input('brand', sql.NVarChar, extracted.brand)
                .input('seller', sql.NVarChar, extracted.seller)
                .input('sellerId', sql.NVarChar, extracted.sellerId)
                .input('availability', sql.NVarChar, extracted.availability)
                .input('imageCount', sql.Int, extracted.imageCount)
                .input('bulletPointCount', sql.Int, extracted.bulletPointCount)
                .input('bulletPoints', sql.NVarChar(sql.MAX), JSON.stringify(extracted.bulletPoints))
                .input('imagesJson', sql.NVarChar(sql.MAX), JSON.stringify([extracted.mainImage, ...extracted.variantImages].filter(Boolean)))
                .input('hasDeal', sql.Bit, extracted.hasDeal ? 1 : 0)
                .input('dealType', sql.NVarChar, extracted.dealType)
                .input('dealStartTime', sql.DateTime, extracted.dealStartTime)
                .input('dealEndTime', sql.DateTime, extracted.dealEndTime)
                .input('dealAccessType', sql.NVarChar, extracted.dealAccessType)
                .input('dealPercentClaimed', sql.NVarChar, extracted.dealPercentClaimed)
                .input('manufacturer', sql.NVarChar, extracted.manufacturer)
                .input('priceDispute', sql.Bit, priceDispute ? 1 : 0)
                .input('variantImages', sql.NVarChar(sql.MAX), JSON.stringify(extracted.variantImages))
                .input('dimensions', sql.NVarChar(sql.MAX), JSON.stringify(extracted.dimensions))
                .input('buyBoxes', sql.NVarChar(sql.MAX), JSON.stringify(extracted.buyBoxes))
                .input('soldBy', sql.NVarChar, extracted.soldBy)
                .input('soldBySec', sql.NVarChar, extracted.soldBySec)
                .input('buyBoxWin', sql.Bit, extracted.buyBoxWin ? 1 : 0)
                .input('allOffersJson', sql.NVarChar(sql.MAX), JSON.stringify(extracted.allOffers))
                .query(`
                    UPDATE Asins SET
                        Title = @title,
                        ParentAsin = @parentAsin,
                        CurrentPrice = ISNULL(NULLIF(@currentPrice, 0), CurrentPrice),
                        Mrp = ISNULL(@mrp, Mrp),
                        Category = ISNULL(@mainCategory, Category),
                        Brand = ISNULL(@brand, Brand),
                        BSR = ISNULL(@mainBSR, BSR),
                        SubBSR = ISNULL(@subBSR, SubBSR),
                        SubBSRCategory = ISNULL(@subBSRCategory, SubBSRCategory),
                        Rating = ISNULL(@rating, Rating),
                        ReviewCount = ISNULL(@reviewCount, ReviewCount),
                        HasAplus = ISNULL(@hasAplus, HasAplus),
                        ImageUrl = @mainImage,
                        ImagesCount = @imageCount,
                        Images = @imagesJson,
                        BulletPoints = @bulletPointCount,
                        BulletPointsText = @bulletPoints,

                        SoldBy = ISNULL(@soldBy, SoldBy),
                        SoldBySec = ISNULL(@soldBySec, SoldBySec),
                        BuyBoxWin = ISNULL(@buyBoxWin, BuyBoxWin),
                        AllOffers = @allOffersJson,
                        SellerExternalId = ISNULL(@sellerId, SellerExternalId),
                        CategoryPath = ISNULL(@categoryPath, CategoryPath),
                        VariantImages = @variantImages,
                        Dimensions = @dimensions,
                        BuyBoxes = @buyBoxes,
                        HasDeal = ISNULL(@hasDeal, HasDeal),
                        DealBadge = ISNULL(@dealType, DealBadge),
                        DealType = ISNULL(@dealType, DealType),
                        DealStartTime = ISNULL(@dealStartTime, DealStartTime),
                        DealEndTime = ISNULL(@dealEndTime, DealEndTime),
                        DealAccessType = @dealAccessType,
                        DealPercentClaimed = ISNULL(@dealPercentClaimed, DealPercentClaimed),
                        Manufacturer = ISNULL(@manufacturer, Manufacturer),
                        PriceDispute = @priceDispute,
                        DiscountPercentage = ISNULL(@discount, DiscountPercentage),
                        LastScrapedAt = dbo.GetEnvDate(),
                        LastSyncSource = 'LIVE',
                        ScrapeStatus = 'COMPLETED',
                        LastScrapeStatus = 'COMPLETED',
                        UpdatedAt = dbo.GetEnvDate(),
                        AvailabilityStatus = ISNULL(@availability, AvailabilityStatus)
                    WHERE Id = @asinId AND SellerId=@ownerSellerId AND SellerPauseOwned=0
                      AND (Status IS NULL OR Status NOT IN('Archived','Inactive','Paused'))
                `);

            if (updated.rowsAffected[0] !== 1) throw syncError('seller_sync_write_conflict', 'The catalog item could not be committed.', 409);
            if(offerCapture&&Array.isArray(offerCapture.rawItems)){
                const matches=offerCapture.rawItems.filter(x=>x?.asin===current.AsinCode);
                if(matches.length===1)await bbxObservation.captureCreatorObservation(transaction,sql,{...offerCapture,sellerId,catalogId:asinId,asinCode:current.AsinCode,rawItem:matches[0]});
            }

            // Upsert today's AsinHistory snapshot (price/mrp/bsr/subBSR/rating/reviews).
            // MERGE keyed on (AsinId, Date) — re-syncs update the same-day row
            // instead of creating duplicates, and nulls preserve existing values.
            await this._upsertAsinHistory(transaction, asinId, {
                price: extracted.priceAmount,
                mrp: extracted.mrpAmount,
                bsr: extracted.mainBSR,
                subBsr: extracted.subBSR,
                rating,
                reviewCount,
                source: 'LIVE'
            });

        });
    }

    // ============================================
    // Internal: Extract Fields from API response
    // Maps the actual Creators API JSON response format
    // ============================================
    _extractFields(item, sellerName = null) {
        // ── Buy Box / Listing (Creators API uses offersV2.listings) ─────
        const listing = item.offersV2?.listings?.find(l => l.isBuyBoxWinner)
            || item.offersV2?.listings?.[0]
            || item.buyBoxes?.find(b => b.isBuyBoxWinner)
            || item.buyBoxes?.[0];

        // ── Price (Creators API: offersV2.listings[].price.money.amount) ─
        const priceMoney = listing?.price?.money;
        const savingBasis = listing?.price?.savingBasis?.money;
        const savings = listing?.price?.savings;

        const priceAmount = priceMoney?.amount
            || listing?.priceAmount
            || this._parsePrice(item.price);
        const mrpAmount = savingBasis?.amount
            || listing?.mrpAmount
            || this._parsePrice(item.mrp);
        const discountPercent = savings?.percentage
            || this._parseDiscount(item.discount);

        // ── BSR (Creators API: rankings array format) ─────────────────────
        // API returns: ["#467556 in Unknown", "#578 in Washer Floor Trays"]
        // First = main BSR (website-wide), Second = sub BSR (category-specific)
        const rankings = item.rankings || [];
        const browseNodes = item.browseNodeInfo?.browseNodes || [];

        let mainBSR = null;
        let subBSR = null;
        let subBSRCategory = null;

        // Primary: Parse from rankings array (most reliable)
        if (rankings.length >= 2) {
            mainBSR = this._parseBSR(rankings[0]);
            subBSR = this._parseBSR(rankings[1]);
            subBSRCategory = this._parseBSRCategory(rankings[1]);
        } else if (rankings.length === 1) {
            mainBSR = this._parseBSR(rankings[0]);
        }

        // Fallback: Use browseNodeInfo.websiteSalesRank for main BSR
        if (!mainBSR && item.browseNodeInfo?.websiteSalesRank?.salesRank) {
            mainBSR = item.browseNodeInfo.websiteSalesRank.salesRank;
        }

        // Fallback: Use browseNodes for sub BSR
        if (!subBSR && browseNodes.length > 1) {
            for (const node of browseNodes) {
                if (node.salesRank && node.salesRank !== mainBSR && !subBSR) {
                    subBSR = node.salesRank;
                    subBSRCategory = node.contextFreeName;
                }
            }
        }

        // ── Category ────────────────────────────────────────────────────
        const categoryPath = item.category || browseNodes[0]?.contextFreeName || '';
        const pathParts = categoryPath.split(/[›>]/).filter(Boolean);

        // ── Customer Reviews ────────────────────────────────────────────
        const customerReviews = item.customerReviews || {};
        const rating = this._parseRating(customerReviews.starRating);
        const reviewCount = this._parseReviewCount(customerReviews.count);

        // ── Images (Creators API: images.primary.large.url) ─────────────
        const primaryImage = item.images?.primary?.large?.url
            || item.images?.primary?.medium?.url
            || item.images?.primary?.small?.url
            || item.mainImage
            || null;
        const variantImages = (item.images?.variants || []).map(v => v?.large?.url || v?.medium?.url || v?.url).filter(Boolean)
            || item.variantImages
            || [];

        // ── Deals (Creators API: from listing.dealDetails, NOT item.deals) ──
        const listingDealDetails = listing?.dealDetails || null;

        // Fallback: item.deals array (Octoparse format or alternative API)
        const itemDeals = item.deals || [];
        const itemDeal = Array.isArray(itemDeals) && itemDeals.length > 0 ? itemDeals[0] : null;

        // Use listing.dealDetails if present, else item.deals[0]
        const activeDeal = listingDealDetails || itemDeal;
        const hasDeal = !!(activeDeal && (
            activeDeal.badge || activeDeal.type || activeDeal.hasDeal ||
            activeDeal.dealType || activeDeal.dealBadge ||
            (activeDeal.startDate && activeDeal.endDate) ||
            (activeDeal.startTime && activeDeal.endTime)
        ));

        // ── Manufacturer ──────────────────────────────────────────────
        const manufacturer = item.itemInfo?.byLineInfo?.manufacturer?.displayValue
            || item.itemInfo?.byLineInfo?.brand?.displayValue
            || null;

        // ── Deal details with dates ──────────────────────────────────
        const dealBadge = (activeDeal?.badge || activeDeal?.type || activeDeal?.dealType || activeDeal?.dealBadge || itemDeal?.badge || null);

        let dealStartTime = null;
        let dealEndTime = null;

        if (hasDeal) {
            dealStartTime = activeDeal?.startDate ? new Date(activeDeal.startDate)
                : activeDeal?.startTime ? new Date(activeDeal.startTime)
                    : null;
            dealEndTime = activeDeal?.endDate ? new Date(activeDeal.endDate)
                : activeDeal?.endTime ? new Date(activeDeal.endTime)
                    : null;
        }

        const dealAccessType = activeDeal?.accessType || null;
        const dealPercentClaimed = activeDeal?.percentClaimed != null ? `${activeDeal.percentClaimed}%` : null;

        // ── Availability ────────────────────────────────────────────
        const availability = listing?.availability?.message
            || listing?.availability?.type
            || item.stock?.status
            || 'Unknown';

        const buyBoxes = (item.offersV2?.listings || item.buyBoxes || []).map(l => ({
            buyBoxNumber: l.buyBoxNumber || 1,
            isBuyBoxWinner: l.isBuyBoxWinner || false,
            seller: l.merchantInfo?.name || l.seller || null,
            sellerId: l.merchantInfo?.id || l.sellerId || null,
            price: l.price?.money?.displayAmount || l.price,
            priceAmount: l.price?.money?.amount || l.priceAmount,
            currency: l.price?.money?.currency || l.currency || 'INR',
            mrp: l.price?.savingBasis?.money?.displayAmount || l.mrp,
            mrpAmount: l.price?.savingBasis?.money?.amount || l.mrpAmount,
            savingsAmount: l.price?.savings?.money?.amount || l.savingsAmount,
            savingsPercentage: l.price?.savings?.percentage || l.savingsPercentage,
            condition: l.condition,
            conditionSub: l.condition?.subCondition || null,
            availability: l.availability?.type || l.availability,
            availabilityType: l.availabilityType,
            maxOrderQuantity: l.maxOrderQuantity,
            minOrderQuantity: l.minOrderQuantity,
            violatesMAP: l.violatesMAP || false,
            loyaltyPoints: l.loyaltyPoints?.points || null,
            type: l.type
        }));

        const buyBoxWinner = buyBoxes.find(b => b.isBuyBoxWinner) || buyBoxes[0];

        // ── New SDK fields ─────────────────────────────────────────
        const pi = item.itemInfo?.productInfo || {};
        const byLine = item.itemInfo?.byLineInfo || {};

        const brand = byLine.brand?.displayValue || null;
        const detailPageURL = item.detailPageURL || null;
        const score = item.score || null;
        const variationAttributes = (item.variationAttributes || []).map(v => ({
            name: v.name || null,
            value: v.value || null
        }));
        const externalIds = item.itemInfo?.externalIds || null;
        const color = pi.color?.displayValue || null;
        const size = pi.size?.displayValue || null;
        const releaseDate = pi.releaseDate?.displayValue || null;
        const unitCount = pi.unitCount?.value != null ? pi.unitCount.value : null;
        const isAdultProduct = pi.isAdultProduct?.value === true;

        const classifications = item.itemInfo?.classifications || null;
        const contentInfo = item.itemInfo?.contentInfo || null;
        const contentRating = item.itemInfo?.contentRating || null;
        const techInfo = item.itemInfo?.technicalInfo || null;

        // Build structured external IDs
        const extIds = externalIds ? {
            upcs: externalIds.upcs?.displayValues || [],
            eans: externalIds.eans?.displayValues || [],
            isbns: externalIds.isbns?.displayValues || []
        } : null;

        return {
            title: item.itemInfo?.title?.displayValue || item.productName || null,
            parentAsin: item.parentASIN || item.parentAsin || null,
            priceAmount,
            mrpAmount,
            discountPercent,
            availability,
            seller: listing?.merchantInfo?.name || listing?.seller || null,
            sellerId: listing?.merchantInfo?.id || listing?.sellerId || null,
            rating,
            reviewCount,
            mainCategory: pathParts[0] || null,
            subCategory: pathParts[pathParts.length - 1] || null,
            categoryPath,
            mainBSR,
            subBSR,
            subBSRCategory,
            mainImage: primaryImage,
            imageCount: variantImages.length + (primaryImage ? 1 : 0),
            bulletPoints: item.itemInfo?.features?.displayValues || item.bulletPoints || [],
            bulletPointCount: item.itemInfo?.features?.displayValues?.length || item.bulletPointsCount || item.bulletPoints?.length || 0,
            hasDeal,
            dealType: dealBadge,
            dealStartTime,
            dealEndTime,
            dealAccessType,
            dealPercentClaimed,
            manufacturer,
            brand,
            variantImages,
            dimensions: item.dimensions || null,
            buyBoxes,
            soldBy: buyBoxWinner?.seller || listing?.merchantInfo?.name || null,
            soldBySec: buyBoxes.find(b => !b.isBuyBoxWinner && b.seller)?.seller || null,
            buyBoxWin: isBuyBoxWinner(buyBoxWinner?.seller || listing?.merchantInfo?.name || null, sellerName),
            allOffers: buyBoxes.map(b => ({
                seller: b.seller,
                price: b.priceAmount || 0,
                isBuyBoxWinner: b.isBuyBoxWinner
            })),
            detailPageURL,
            score,
            variationAttributes,
            externalIds: extIds,
            color,
            size,
            releaseDate,
            unitCount,
            isAdultProduct,
            classifications,
            contentInfo,
            contentRating,
            technicalInfo: techInfo
        };
    }

    // Parse BSR from ranking string like "#367 in Unknown"
    _parseBSR(rankStr) {
        if (!rankStr) return null;
        const match = rankStr.match(/#([\d,]+)/);
        if (!match) return null;
        return parseInt(match[1].replace(/,/g, ''), 10) || null;
    }

    // Parse category name from ranking string like "#578 in Washer Floor Trays"
    _parseBSRCategory(rankStr) {
        if (!rankStr) return null;
        const match = rankStr.match(/in\s+(.+)$/);
        return match ? match[1].trim() : null;
    }

    // Parse price from "₹599.00" format
    _parsePrice(priceStr) {
        if (!priceStr) return null;
        if (typeof priceStr === 'number') return priceStr;
        const match = priceStr.replace(/,/g, '').match(/([\d.]+)/);
        return match ? parseFloat(match[1]) : null;
    }

    // Parse discount from "-88%" format
    _parseDiscount(discountStr) {
        if (!discountStr) return null;
        const match = discountStr.match(/(-?\d+)/);
        return match ? Math.abs(parseInt(match[1], 10)) : null;
    }

    // Parse rating from Amazon API response (can be number, string, or object with value)
    _parseRating(ratingData) {
        if (!ratingData) return null;
        if (typeof ratingData === 'number') return ratingData;
        if (typeof ratingData === 'string') {
            const parsed = parseFloat(ratingData);
            return isNaN(parsed) ? null : parsed;
        }
        if (ratingData.value !== undefined) return parseFloat(ratingData.value) || null;
        if (ratingData.starRating !== undefined) return parseFloat(ratingData.starRating) || null;
        return null;
    }

    // Parse review count from Amazon API response (can be number, string, or object with value)
    _parseReviewCount(countData) {
        if (!countData) return null;
        if (typeof countData === 'number') return Math.round(countData);
        if (typeof countData === 'string') {
            const cleaned = countData.replace(/[,]/g, '');
            const parsed = parseInt(cleaned, 10);
            return isNaN(parsed) ? null : parsed;
        }
        if (countData.value !== undefined) return Math.round(parseFloat(countData.value)) || null;
        if (countData.count !== undefined) return Math.round(parseFloat(countData.count)) || null;
        return null;
    }

    _getResources() {
        return [
            'itemInfo.title',
            'itemInfo.features',
            'itemInfo.productInfo',
            'itemInfo.byLineInfo',
            'itemInfo.classifications',
            'itemInfo.contentInfo',
            'itemInfo.contentRating',
            'itemInfo.externalIds',
            'itemInfo.manufactureInfo',
            'itemInfo.technicalInfo',
            'itemInfo.tradeInInfo',
            'images.primary.small',
            'images.primary.medium',
            'images.primary.large',
            'images.primary.highRes',
            'images.variants.small',
            'images.variants.medium',
            'images.variants.large',
            'images.variants.highRes',
            'offersV2.listings.price',
            'offersV2.listings.availability',
            'offersV2.listings.condition',
            'offersV2.listings.merchantInfo',
            'offersV2.listings.dealDetails',
            'offersV2.listings.isBuyBoxWinner',
            'offersV2.listings.loyaltyPoints',
            'offersV2.listings.type',
            'customerReviews.count',
            'customerReviews.starRating',
            'browseNodeInfo.browseNodes',
            'browseNodeInfo.browseNodes.ancestor',
            'browseNodeInfo.browseNodes.salesRank',
            'browseNodeInfo.websiteSalesRank',
            'parentASIN'
        ];
    }

    async _triggerPostSync(sellerId, completedAsins) {
        // LQS is local derived data. Keep its writes behind exactly the same
        // actor, lifecycle and lease fence as the provider data it analyzes.
        for (const asin of completedAsins) {
            try {
                await this._withLiveWrite(asin.Id, sellerId, async (_tx, db) => {
                    await listingQualityService.analyzeAndSaveFull(asin.Id, { pool: db });
                }, { complete: false });
            } catch (error) {
                if (this._isRunStop(error)) throw error;
                console.warn('[liveDataSync] Optional listing quality analysis was not applied');
            }
        }
        // Automated rules have their own scheduler. Calling runForSeller here
        // also evaluated global rulesets outside the selected seller's scope.
    }

    async _logSync(sellerId, stats) {
        try {
            // Fetch seller name for human-readable log
            let sellerName = sellerId;
            try {
                const pool = await getPool();
                const nameResult = await pool.request()
                    .input('id', sql.VarChar, sellerId)
                    .query('SELECT Name FROM Sellers WHERE Id = @id');
                if (nameResult.recordset.length > 0) {
                    sellerName = nameResult.recordset[0].Name;
                }
            } catch (e) { /* use sellerId as fallback */ }

            await SystemLogService.log({
                type: 'LIVE_SYNC',
                entityType: 'SELLER',
                entityId: sellerId,
                entityTitle: sellerName,
                description: `Live data sync ${String(stats.status || 'UNKNOWN').toLowerCase()} for ${sellerName}. Total: ${stats.totalAsins}, Updated: ${stats.successCount}, Failed: ${stats.failedCount}, Skipped: ${stats.skippedAsins || 0}, Pending: ${stats.pendingAsinsCount || 0}, Duration: ${(stats.duration / 1000).toFixed(1)}s`,
                metadata: { ...stats, sellerName }
            });
        } catch (e) {
            console.error('Logging sync failed:', e);
        }
    }

    // ============================================
    // Re-sync only failed ASINs (called after main sync)
    // ============================================
    async _resyncFailedAsins(sellerId, failedCodes, options = {}) {
        return this.syncSellerLiveData(sellerId, { ...options, asinCodes: failedCodes });
    }

    // ============================================
    // Notify users about sync result
    // ============================================
    async _notifySyncResult(sellerId, stats, userId = null) {
        try {
            let sellerName = sellerId;
            try {
                const pool = await getPool();
                const nameResult = await pool.request()
                    .input('id', sql.VarChar, sellerId)
                    .query('SELECT Name FROM Sellers WHERE Id = @id');
                if (nameResult.recordset.length > 0) {
                    sellerName = nameResult.recordset[0].Name;
                }
            } catch (e) { /* fallback */ }

            const message = `Live sync ${stats.status.toLowerCase()} for ${sellerName}: ${stats.successCount} updated, ${stats.failedCount} failed, ${stats.skippedAsins || 0} skipped, ${stats.pendingAsinsCount || 0} pending.`;
            if (userId) {
                await notificationController.createNotification(userId, 'LIVE_SYNC', 'Seller', sellerId, message);
            }

        } catch (e) {
            console.error('Failed to send sync notification:', e.message);
        }
    }

    /**
   * Full scraper fallback when TPD/throttle hits — scrapes all pending ASINs
   * using the in-house Playwright scraper (same as Ajio flow).
   */
  async _scrapeFallbackForSeller(sellerId, pendingAsinCodes, _stats, _sellerName = null) {
    const { run } = await this._assertRun();
    const pendingCodes = new Set(pendingAsinCodes);
    const items = (await this._sellerRuns.items(run)).filter(a => a.Status === 'PENDING' && pendingCodes.has(a.AsinCode));
    // Full fallback remains inside the parent's run and ownership fence. A
    // separate rating-only scraper job is not proof of a live data refresh.
    for (const original of this._createBatches(items, this._config.maxPerRequest)) {
      const batch = await this._freshLiveBatch(original);
      if (!batch.length) continue;
      await this._sellerRuns.attempt(run, batch.map(a => a.Id));
      const { results } = await this._scrapeEnrichmentBatch([...new Set(batch.map(a => a.AsinCode))], { full: true });
      await this._applyFullScrape(results, sellerId);
      for (const item of batch) {
        if (!results.has(item.AsinCode)) await this._sellerRuns.mark(run, item.Id, 'FAILED', 'seller_sync_scraper_failed');
      }
    }
  }

  _createBatches(items, size) {
        const batches = [];
        for (let i = 0; i < items.length; i += size) {
            batches.push(items.slice(i, i + size));
        }
        return batches;
    }

    _delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}

module.exports = new LiveDataSyncService();
module.exports.LiveDataSyncService = LiveDataSyncService;
