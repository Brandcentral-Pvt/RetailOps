'use strict';

const { ScraperJobStore, TERMINAL, safeError, validId } = require('./scraperJobStore');
const { marketplaceSql } = require('./sellerSecurity');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const publicFields = ['Id', 'JobType', 'Status', 'TargetType', 'TargetId', 'TotalAsins', 'CompletedAsins',
    'FailedAsins', 'SkippedAsins', 'CancelledAsins', 'StartedAt', 'FinishedAt', 'CreatedAt', 'UpdatedAt', 'RecoveryPending'];
const detailFields = ['Id', 'JobId', 'AsinId', 'AsinCode', 'SellerId', 'Status', 'Attempts', 'ScrapedAt', 'CreatedAt', 'UpdatedAt'];

/**
 * SQL is the authority for admission, ownership, cancellation and progress.
 * Local maps only schedule work. Provider reads may repeat after a crash, but
 * the catalog write and one terminal detail result commit together once.
 */
class PlaywrightScraperRunner {
    constructor(options = {}) {
        this.options = options;
        this.activeJobs = new Map();
        this.pendingJobs = new Set();
        this.maxConcurrentJobs = Math.max(1, Math.min(16, Number(options.maxConcurrentJobs ?? process.env.SCRAPER_MAX_CONCURRENT_JOBS) || 2));
        this.batchSize = Math.max(1, Math.min(100, Number(options.batchSize ?? process.env.SCRAPER_BATCH_SIZE) || 30));
        this.interBatchDelay = Math.max(0, Number(options.interBatchDelay ?? process.env.SCRAPER_INTER_BATCH_DELAY ?? 8000));
        this.interChunkDelay = Math.max(0, Number(options.interChunkDelay ?? process.env.SCRAPER_INTER_CHUNK_DELAY ?? 2000));
        this.pumpIntervalMs = options.pumpIntervalMs ?? 2000;
        this.autoRun = options.autoRun !== false;
        this._storePromise = null;
        this._pumpTimer = null;
        this._pumping = false;
    }

    async _store() {
        if (this.options.store) return this.options.store;
        if (!this._storePromise) {
            this._storePromise = (async () => {
                const db = this.options.sql && this.options.pool ? this.options : require('../database/db');
                const pool = this.options.pool || await db.getPool();
                const assertAccess = this.options.assertAccess || require('./sellerSyncExecutionAccess').assertSyncExecutionAccess;
                return new ScraperJobStore({ pool, sql: this.options.sql || db.sql, assertAccess,
                    maxConcurrentJobs: this.maxConcurrentJobs, leaseSeconds: this.options.leaseSeconds });
            })().catch(error => { this._storePromise = null; throw error; });
        }
        return this._storePromise;
    }

    _provider() { return this.options.provider || require('./playwrightScraperService'); }
    _logger() { return this.options.logger || require('../utils/logger'); }
    _getAdaptiveConcurrency() {
        return Math.max(1, Math.min(8, Number(this._provider().getCurrentConcurrency?.()) || 1));
    }

    async getSellerAsins(sellerId, { onlyMissing = false } = {}) {
        validId(sellerId, 'seller');
        const { pool, sql } = await this._store();
        const result = await pool.request().input('seller', sql.VarChar(50), sellerId).query(`
            SELECT a.Id,a.AsinCode,a.SellerId,a.Title,a.CurrentPrice,a.BSR,a.Rating,a.ReviewCount,a.LastScrapedAt
            FROM dbo.Asins a JOIN dbo.Sellers s ON s.Id=a.SellerId
            WHERE a.SellerId=@seller AND s.IsActive=1 AND ${marketplaceSql('s')}='amazon.in'
              AND (NULLIF(LTRIM(RTRIM(a.Marketplace)),'') IS NULL OR ${marketplaceSql('a')}='amazon.in')
              AND a.AsinCode IS NOT NULL AND a.AsinCode<>'' AND a.SellerPauseOwned=0
              AND (a.Status IS NULL OR a.Status NOT IN ('Archived','Inactive','Paused'))
              ${onlyMissing ? "AND (a.Title IS NULL OR a.Title='' OR a.Title LIKE '%Amazon Product%' OR a.CurrentPrice=0 OR a.BSR=0 OR a.Rating IS NULL OR a.ImageUrl IS NULL OR a.ImageUrl='')" : ''}
            ORDER BY a.Id;`);
        return result.recordset;
    }

    async startJob(input) {
        const result = await (await this._store()).create(input);
        if (this.autoRun) this._schedule(result.jobId);
        return result;
    }

    async retryJob(previousId, userId) {
        const store = await this._store();
        const job = await store.get(previousId);
        if (!job) throw Object.assign(new Error('Synchronization job not found.'), { status: 404 });
        if (!TERMINAL.includes(job.Status)) throw Object.assign(new Error('Wait for the current synchronization to finish before retrying.'), { status: 409 });
        if (job.JobType === 'API_FALLBACK') throw Object.assign(new Error('Retry this ASIN through live synchronization.'), {status: 409, code: 'retry_live_sync'});
        const details = await store.details(previousId);
        const completedIds = new Set(details.filter(row => row.Status === 'COMPLETED').map(row => row.AsinId));
        const asins = details.filter(row => !completedIds.has(row.AsinId) && ['FAILED', 'PENDING', 'RUNNING', 'CANCELLED'].includes(row.Status))
            .map(row => ({ Id: row.AsinId, AsinCode: row.AsinCode }));
        if (!asins.length) return { accepted: false, count: 0, message: 'There are no failed or unfinished records to retry.' };
        return this.startJob({ sellerId: job.TargetId, asins, userId, jobType: 'RETRY', targetType: job.TargetType });
    }

    async _resumeJob(jobId) {
        const status = await this.getJobStatus(jobId);
        const resumed = ['QUEUED', 'RUNNING', 'CANCELLING'].includes(status.status);
        if (resumed && this.autoRun) this._schedule(jobId);
        return { jobId, resumed, status: status.status, total: status.totalAsins };
    }

    async resumeInterruptedJobs({ limit = 100 } = {}) {
        const rows = await (await this._store()).recoverable(limit);
        for (const row of rows) if (this.autoRun) this._schedule(row.Id);
        return { resumed: rows.length, found: rows.length };
    }

    _schedule(jobId) {
        if (!this.activeJobs.has(jobId)) this.pendingJobs.add(jobId);
        if (this._pumpTimer || this._pumping) return;
        this._pumpTimer = setTimeout(() => {
            this._pumpTimer = null;
            this._pump().catch(error => this._logger().error('[SCRAPER] Job scheduling failed:', safeError(error)));
        }, this.activeJobs.size ? this.pumpIntervalMs : 0);
        this._pumpTimer.unref?.();
    }

    async _pump() {
        if (this._pumping) return;
        this._pumping = true;
        try {
            const store = await this._store();
            // Bounded polling keeps a large seller schedule from flooding SQL
            // while another PM2 worker owns the shared execution slots.
            for (const jobId of [...this.pendingJobs].slice(0, 10)) {
                if (this.activeJobs.size >= this.maxConcurrentJobs) break;
                const job = await store.claim(jobId);
                this.pendingJobs.delete(jobId);
                if (!job) {
                    const row = await store.get(jobId);
                    if (row && !TERMINAL.includes(row.Status)) this.pendingJobs.add(jobId);
                    continue;
                }
                const promise = this._runClaimed(job).catch(error => {
                    this._logger().error('[SCRAPER] Job execution interrupted:', safeError(error));
                    // A failed database connection must not invent a terminal
                    // result. The expired SQL lease makes it recoverable.
                    this.pendingJobs.add(jobId);
                }).finally(() => {
                    this.activeJobs.delete(jobId);
                    if (this.pendingJobs.size) this._schedule(this.pendingJobs.values().next().value);
                });
                this.activeJobs.set(jobId, promise);
            }
        } finally {
            this._pumping = false;
            if (this.pendingJobs.size && !this._pumpTimer) {
                this._pumpTimer = setTimeout(() => {
                    this._pumpTimer = null;
                    this._pump().catch(error => this._logger().error('[SCRAPER] Job scheduling failed:', safeError(error)));
                }, this.pumpIntervalMs);
                this._pumpTimer.unref?.();
            }
        }
    }

    // Awaitable execution seam for integration tests and controlled recovery.
    // It still obtains the same shared SQL lease as automatic execution.
    async runJob(jobId) {
        const job = await (await this._store()).claim(jobId);
        return job ? this._runClaimed(job) : this.getJobStatus(jobId);
    }

    async _runClaimed(job) {
        const store = await this._store();
        let leaseLost = false, beating = false;
        const heartbeat = setInterval(async () => {
            if (beating) return;
            beating = true;
            try { if (!await store.heartbeat(job.Id, job.LeaseToken)) leaseLost = true; }
            catch { leaseLost = true; }
            finally { beating = false; }
        }, Math.max(1000, Math.min(30000, store.leaseSeconds * 1000 / 3)));
        heartbeat.unref?.();
        const assertLease = () => {
            if (leaseLost) throw Object.assign(new Error('The synchronization worker was replaced.'), { code: 'SCRAPER_LEASE_LOST' });
        };
        this._emit(job.Id, 'scraper_job_started', 'RUNNING');
        let fatalError = null;
        try {
            const pending = await store.pending(job.Id);
            for (let offset = 0; offset < pending.length;) {
                assertLease();
                if ((await store.get(job.Id))?.CancelRequested) break;
                const width = this._getAdaptiveConcurrency();
                const chunk = pending.slice(offset, offset + width);
                const outcomes = await Promise.allSettled(chunk.map(item => this._scrapeOne(store, job, item, assertLease)));
                const rejected = outcomes.find(result => result.status === 'rejected');
                if (rejected) throw rejected.reason;
                offset += chunk.length;
                this._emit(job.Id, 'scraper_progress', 'RUNNING');
                if (offset < pending.length) {
                    const delay = offset % this.batchSize < width ? this.interBatchDelay : this.interChunkDelay;
                    if (delay) await sleep(delay);
                }
            }
            assertLease();
        } catch (error) { fatalError = error; }
        try {
            if (fatalError?.code === 'SCRAPER_LEASE_LOST' || leaseLost) throw fatalError || Object.assign(new Error('The synchronization worker was replaced.'), { code: 'SCRAPER_LEASE_LOST' });
            const result = await store.finish(job.Id, job.LeaseToken, fatalError);
            this._emit(job.Id, 'scraper_job_finished', result.status);
            return this.getJobStatus(job.Id);
        } finally { clearInterval(heartbeat); }
    }

    async _scrapeOne(store, job, item, assertLease) {
        assertLease();
        const prepared = await store.prepare(job.Id, job.LeaseToken, item.DetailId);
        if (!prepared) return;
        assertLease();
        let data = null, providerError = null;
        try {
            data = await this._provider().scrapeAsin(prepared.AsinCode, {full: true});
            if (!data?.title || (data.rating != null && (!Number.isFinite(data.rating) || data.rating < 0 || data.rating > 5)) ||
                (data.reviewCount != null && (!Number.isInteger(data.reviewCount) || data.reviewCount < 0 || data.reviewCount > 2147483647))) {
                throw new Error('The provider returned invalid product metrics.');
            }
        } catch (error) { providerError = error; }
        assertLease();
        await store.commitItem(job.Id, job.LeaseToken, prepared.DetailId, data, providerError);
    }

    async cancelJob(jobId, userId = null) {
        const result = await (await this._store()).cancel(jobId, userId);
        this._emit(jobId, 'scraper_progress', result.status);
        if (this.autoRun && result.status === 'CANCELLING') this._schedule(jobId);
        return result;
    }

    _publicRow(row) {
        if (!row) return null;
        const output = Object.fromEntries(publicFields.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]));
        output.Status = row.CancelRequested && ['QUEUED', 'RUNNING'].includes(row.Status) ? 'CANCELLING' : row.Status;
        output.Error = row.Error ? safeError(new Error(row.Error)) : null;
        output.jobId = row.Id;
        output.status = output.Status;
        return output;
    }

    async getJob(jobId) { return this._publicRow(await (await this._store()).get(jobId)); }

    async getJobStatus(jobId) {
        const row = await this.getJob(jobId);
        if (!row) return { jobId, status: 'NOT_FOUND' };
        const totalAsins = Number(row.TotalAsins || 0), completedAsins = Number(row.CompletedAsins || 0);
        const failedAsins = Number(row.FailedAsins || 0), skippedAsins = Number(row.SkippedAsins || 0), cancelledAsins = Number(row.CancelledAsins || 0);
        return { jobId, status: row.Status, totalAsins, completedAsins, failedAsins, skippedAsins, cancelledAsins,
            pendingAsins: Math.max(0, totalAsins - completedAsins - failedAsins - skippedAsins - cancelledAsins),
            error: row.Error, startedAt: row.StartedAt || null, finishedAt: row.FinishedAt || null, recoveryPending: Boolean(row.RecoveryPending), live: false };
    }

    async getJobDetails(jobId) {
        return (await (await this._store()).details(jobId)).map(row => ({
            ...Object.fromEntries(detailFields.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]])),
            Error: row.Error ? safeError(new Error(row.Error)) : null,
        }));
    }

    async getJobs({ limit = 20, status } = {}) {
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw Object.assign(new Error('Invalid history limit.'), { status: 400 });
        if (status && !['QUEUED', 'RUNNING', 'CANCELLING', ...TERMINAL].includes(status)) throw Object.assign(new Error('Invalid synchronization status.'), { status: 400 });
        const { pool, sql } = await this._store();
        const request = pool.request().input('limit', sql.Int, limit);
        if (status) request.input('status', sql.NVarChar(20), status);
        const projection = publicFields.map(field => field === 'Status'
            ? "CASE WHEN Status='RUNNING' AND (LeaseExpiresAt IS NULL OR LeaseExpiresAt<=SYSUTCDATETIME()) THEN 'QUEUED' ELSE Status END AS Status"
            : field === 'RecoveryPending'
                ? "CASE WHEN Status='RUNNING' AND (LeaseExpiresAt IS NULL OR LeaseExpiresAt<=SYSUTCDATETIME()) THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END AS RecoveryPending"
                : field).join(',');
        const rows = (await request.query(`SELECT TOP(@limit) ${projection},Error,CancelRequested FROM dbo.ScrapeJobHistory
            ${status === 'CANCELLING' ? "WHERE Status IN ('QUEUED','RUNNING') AND CancelRequested=1" : status ? 'WHERE Status=@status' : ''}
            ORDER BY CreatedAt DESC,Id DESC;`)).recordset;
        return rows.map(row => this._publicRow(row));
    }

    async waitForJob(jobId, { timeoutMs = 45 * 60 * 1000, pollMs = 5000 } = {}) {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            const status = await this.getJobStatus(jobId);
            if (!['QUEUED', 'RUNNING', 'CANCELLING'].includes(status.status)) return status;
            if (Date.now() >= deadline) throw Object.assign(new Error('Synchronization is still running. Check its status again shortly.'), { code: 'SCRAPER_WAIT_TIMEOUT', status: 504 });
            await sleep(pollMs);
        }
    }

    async getStats() {
        const { pool } = await this._store();
        const [jobs, asins, last] = await Promise.all([
            pool.request().query(`SELECT COUNT(*) AS totalJobs,COALESCE(SUM(CompletedAsins),0) AS totalScraped,
                COALESCE(SUM(FailedAsins),0) AS totalFailed,COALESCE(SUM(CASE WHEN Status IN ('QUEUED','RUNNING') THEN 1 ELSE 0 END),0) AS activeJobs,
                COALESCE(SUM(CASE WHEN Status='RUNNING' AND LeaseExpiresAt>SYSUTCDATETIME() THEN 1 ELSE 0 END),0) AS running FROM dbo.ScrapeJobHistory;`),
            pool.request().query("SELECT COUNT(*) AS c FROM dbo.Asins WHERE ScrapeStatus='COMPLETED' OR LastScrapeStatus='COMPLETED';"),
            this.getJobs({ limit: 1 }),
        ]);
        return { ...jobs.recordset[0], asinsScraped: asins.recordset[0].c, lastJob: last[0] || null,
            adaptiveConcurrency: this._provider().getAdaptiveStats?.() || null };
    }

    async getSellerSummary() {
        const { pool } = await this._store();
        const rows = (await pool.request().query(`SELECT TOP(10) s.Id,s.Name,COUNT(a.Id) AS TotalAsins,
            SUM(CASE WHEN a.ScrapeStatus='COMPLETED' OR a.LastScrapeStatus='COMPLETED' THEN 1 ELSE 0 END) AS ScrapedCount,
            MAX(a.LastScrapedAt) AS LastScrapedAt FROM dbo.Sellers s LEFT JOIN dbo.Asins a ON a.SellerId=s.Id
            GROUP BY s.Id,s.Name ORDER BY LastScrapedAt DESC;`)).recordset;
        return rows.map(row => ({ sellerId: row.Id, sellerName: row.Name, totalAsins: row.TotalAsins || 0,
            scrapedCount: row.ScrapedCount || 0, lastScrapedAt: row.LastScrapedAt || null }));
    }

    _emit(jobId, event, status) {
        // All users may receive invalidation. Sensitive details must be fetched
        // through the current user's scoped API, even after access revocation.
        const socket = this.options.socket || require('./socketService');
        const io = socket.getIo?.();
        if (!io) return;
        const payload = { jobId, status };
        io.emit(`scraper:${event}`, payload);
        io.emit('scraper:event', { event, data: payload });
    }
}

module.exports = new PlaywrightScraperRunner();
module.exports.PlaywrightScraperRunner = PlaywrightScraperRunner;
