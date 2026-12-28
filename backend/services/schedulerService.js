const cron = require('node-cron');
const { sql, getPool, generateId, executeWithRetry } = require('../database/db');
const { admitSellerScrape } = require('./sellerScrapeAdmission');
const { market, marketplaceSql } = require('./sellerSecurity');
const { syncSellerFromKeepaInternal } = require('../controllers/sellerAsinTrackerController');
const AutoTagService = require('./autoTagService');
const logger = require('../utils/logger').service('scheduler');
const WebhookService = require('./WebhookService');
const queueService = require('./queueService');
const creatorsApiRateGate = require('./creatorsApiRateGate');
const { QUEUES } = require('../jobs/queueDefinitions');
const taskRuntimeControl = require('./taskRuntimeControl');
const { ScraperTracker } = require('./syncTracker');

/**
 * Scheduler Service
 * Manages background jobs for the dashboard.
 */
function buildDailyCronExpr(timeStr, fallback) {
    if (typeof timeStr === 'string' && /^\d{1,2}:\d{2}$/.test(timeStr.trim())) {
        const [hStr, mStr] = timeStr.trim().split(':');
        const hour = Number.parseInt(hStr, 10);
        const minute = Number.parseInt(mStr, 10);
        if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
            return `${minute} ${hour} * * *`;
        }
    }
    return fallback;
}

class SchedulerService {
    constructor() {
        this.jobs = {};
        this.taskSchedulesReady = false;
        this.taskCronOptions = { scheduled: true, timezone: 'Asia/Kolkata' };
        this.ensureTablesExist().catch(err => {
            logger.error('❌ ScheduledRuns table verification failed on startup:', err.message);
        });
    }

    /**
     * Run a scheduled callback exactly once ACROSS ALL PM2 instances. Every
     * instance has its own copy of node-cron, so without a Redis lock each cron
     * tick would execute on every worker → N× the load against one account.
     * With maxWaitMs:0, a worker that finds the lock held simply skips the tick.
     */
    async _runExclusive(jobKey, ttlMs, fn) {
        const lock = await creatorsApiRateGate.acquireLock(jobKey, { ttlMs, maxWaitMs: 0, retryMs: 500 });
        if (!lock) {
            logger.info(`[Scheduler] ${jobKey} is already running on another instance — skipping this tick`);
            return false;
        }
        try {
            await fn();
            return true;
        } finally {
            await creatorsApiRateGate.releaseLock(jobKey, lock);
        }
    }

    /**
     * Initialize all scheduled jobs
     */
    async init() {
        try {
            await this.scheduleJobs();
            logger.info('✅ Background tasks successfully initialized.');
            
            // Resume any interrupted active scheduled runs
            await this.resumeInterruptedRuns().catch(err => logger.error('Resume failed:', err.message));

            // Resume any interrupted Playwright scraper jobs so their remaining
            // ASINs continue after a restart instead of being abandoned.
            const scraperRunner = require('./playwrightScraperRunner');
            await scraperRunner.resumeInterruptedJobs().catch(err => logger.error('Scraper resume failed:', err.message));
        } catch (error) {
            logger.error('❌ Scheduler initialization error:', error.message);
        }
    }

    async scheduleJobs() {
        this.scheduleUpdate = (this.scheduleUpdate || Promise.resolve())
            .catch(() => {}).then(() => this._replaceSchedules());
        return this.scheduleUpdate;
    }

    async _replaceSchedules() {
        for (const job of Object.values(this.jobs)) job.stop();
        this.jobs = {};

        let scheduleTime = '00:00';
        let ajioScheduleTime = '00:00';
        let automationTimezone = 'Asia/Kolkata'; // Align with IST by default
        
        // Automation is strictly opt-in via UI Settings now.
        let amazonEnabled = false;
        let ajioEnabled = false;
        
        // Live Data Sync defaults
        let liveSyncEnabled = false;
        let liveSyncTime = '00:05';
        let liveSyncConcurrency = 3;

        logger.info('[SCHEDULER CONFIG] Loading from database settings');

        try {
            const pool = await getPool();
            const settingsResult = await pool.request().query("SELECT [Key], Value FROM SystemSettings WHERE [Key] IN ('AUTOMATION_SCHEDULE_TIME', 'AUTOMATION_AJIO_SCHEDULE_TIME', 'AUTOMATION_TIMEZONE', 'AUTOMATION_AMAZON_ENABLED', 'AUTOMATION_AJIO_ENABLED', 'LIVE_SYNC_ENABLED', 'LIVE_SYNC_SCHEDULE_TIME', 'LIVE_SYNC_CONCURRENCY')");
            const settingsMap = {};
            settingsResult.recordset.forEach(s => {
                settingsMap[s.Key] = s.Value;
            });

            if (settingsMap['AUTOMATION_SCHEDULE_TIME']) {
                scheduleTime = settingsMap['AUTOMATION_SCHEDULE_TIME'];
            }
            if (settingsMap['AUTOMATION_AJIO_SCHEDULE_TIME']) {
                ajioScheduleTime = settingsMap['AUTOMATION_AJIO_SCHEDULE_TIME'];
            }
            if (settingsMap['AUTOMATION_TIMEZONE']) {
                automationTimezone = settingsMap['AUTOMATION_TIMEZONE'];
            }
            if (settingsMap['AUTOMATION_AMAZON_ENABLED'] !== undefined) {
                amazonEnabled = settingsMap['AUTOMATION_AMAZON_ENABLED'] === 'true';
            }
            if (settingsMap['AUTOMATION_AJIO_ENABLED'] !== undefined) {
                ajioEnabled = settingsMap['AUTOMATION_AJIO_ENABLED'] === 'true';
            }
            
            // Live Data Sync settings
            if (settingsMap['LIVE_SYNC_ENABLED']) {
                liveSyncEnabled = settingsMap['LIVE_SYNC_ENABLED'] === 'true';
            }
            if (settingsMap['LIVE_SYNC_SCHEDULE_TIME']) {
                liveSyncTime = settingsMap['LIVE_SYNC_SCHEDULE_TIME'];
            }
            if (settingsMap['LIVE_SYNC_CONCURRENCY']) {
                liveSyncConcurrency = parseInt(settingsMap['LIVE_SYNC_CONCURRENCY']) || 3;
            }
        } catch (dbErr) {
            console.warn('⚠️ [Scheduler] Could not query SystemSettings:', dbErr.message);
        }

        logger.info(`Amazon schedule: ${scheduleTime} (enabled: ${amazonEnabled})`);
        logger.info(`Ajio schedule: ${ajioScheduleTime} (enabled: ${ajioEnabled})`);
        logger.info(`Timezone: ${automationTimezone}`);

        const cronOptions = {
            scheduled: true,
            timezone: automationTimezone
        };

        // 1. Amazon Enterprise Pipeline
        if (amazonEnabled) {
            const amazonCronExpr = buildDailyCronExpr(scheduleTime, '0 0 * * *');

            this.jobs.enterprisePipeline = cron.schedule(amazonCronExpr, async () => {
                try {
                    logger.info(`Cron triggering Amazon pipeline`);
                    await queueService.add(QUEUES.PIPELINE_RUN, { marketplace: 'amazon', options: {} }, {
                        jobId: 'scheduled-amazon-' + Math.floor(Date.now() / 60000),
                    });
                } catch (err) {
                    logger.error('Failed to enqueue scheduled Amazon pipeline:', err.message);
                }
            }, cronOptions);
            logger.info(`Amazon Enterprise Pipeline scheduled at ${scheduleTime} (${amazonCronExpr}) in ${automationTimezone}`);
        } else {
            logger.info('Amazon Automation is DISABLED');
        }

        if (ajioEnabled) {
            const ajioCronExpr = buildDailyCronExpr(ajioScheduleTime, '0 0 * * *');

            this.jobs.enterpriseAjioPipeline = cron.schedule(ajioCronExpr, async () => {
                try {
                    logger.info(`Cron triggering Ajio pipeline`);
                    await queueService.add(QUEUES.PIPELINE_RUN, { marketplace: 'ajio', options: {} }, {
                        jobId: 'scheduled-ajio-' + Math.floor(Date.now() / 60000),
                    });
                } catch (err) {
                    logger.error('Failed to enqueue scheduled Ajio pipeline:', err.message);
                }
            }, cronOptions);
            logger.info(`Ajio Enterprise Pipeline scheduled at ${ajioScheduleTime} (${ajioCronExpr}) in ${automationTimezone}`);
        } else {
            logger.info('Ajio Automation is DISABLED');
        }

        logger.info(`Live Sync schedule: ${liveSyncTime} (enabled: ${liveSyncEnabled}, concurrency: ${liveSyncConcurrency})`);
        
        if (liveSyncEnabled) {
            const liveSyncCronExpr = buildDailyCronExpr(liveSyncTime, '0 6 * * *');
            
            this.jobs.liveDataSync = cron.schedule(liveSyncCronExpr, async () => {
                try {
                    await this._runExclusive('cron:liveDataSync', 30 * 60 * 1000, async () => {
                        logger.info('Cron triggering Live Data Sync');
                        await queueService.add(QUEUES.MARKET_SYNC, { type: 'live', sellerId: '*', options: { concurrency: 1, maxRetries: 2 } });
                    });
                } catch (err) {
                    logger.error('Failed to enqueue scheduled Live Data Sync:', err.message);
                }
            }, cronOptions);
            logger.info(`Live Data Sync scheduled at ${liveSyncTime} (${liveSyncCronExpr}) in ${automationTimezone}`);
        } else {
            logger.info('🛑 [Scheduler] Live Data Sync is DISABLED.');
        }

        // ── Playwright Scraper Sync (at same time as live sync: 00:05) ──
        const scraperEnabled = process.env.SCRAPER_CRON_ENABLED === undefined ? !amazonEnabled : process.env.SCRAPER_CRON_ENABLED !== 'false';
        const scraperTime = process.env.SCRAPER_CRON_TIME || liveSyncTime || '00:05';
        
        logger.info(`Scraper Sync schedule: ${scraperTime} (enabled: ${scraperEnabled})`);
        
        if (scraperEnabled && !(amazonEnabled && scraperTime === scheduleTime)) {
            const scraperCronExpr = buildDailyCronExpr(scraperTime, '5 0 * * *');
            
            this.jobs.playwrightScraperSync = cron.schedule(scraperCronExpr, async () => {
                await this._withScrapeLock('amazon', async () => {
                logger.info('Cron triggering Playwright Scraper Sync');
                try {
                    const scraperRunner = require('./playwrightScraperRunner');
                    const asinCompletenessService = require('./asinCompletenessService');
                    const maxAsinsPerSeller = parseInt(process.env.SCRAPER_CRON_MAX_ASINS_PER_SELLER || '500', 10);
                    const maxAttemptsPerSeller = parseInt(process.env.SCRAPER_CRON_MAX_ATTEMPTS_PER_SELLER || '3', 10);
                    const pool = await getPool();

                    // Worst-first: sellers with the most incomplete ASINs go first,
                    // so a shortened run still fixes the biggest gaps.
                    const sellersResult = await pool.request()
                        .query("SELECT Id FROM Sellers s WHERE s.IsActive = 1 AND "+marketplaceSql('s')+"='amazon.in'");
                    const sellerIds = sellersResult.recordset.map(s => s.Id);
                    const ordered = await asinCompletenessService.getSellersOrderedByIncompleteness({ marketplace: 'amazon.in' });
                    const orderedMap = new Map(ordered.map(s => [s.id, s]));
                    const sortedSellerIds = sellerIds.slice().sort((a, b) => {
                        const ia = orderedMap.get(a)?.incompleteAsins || 0;
                        const ib = orderedMap.get(b)?.incompleteAsins || 0;
                        return ib - ia;
                    });

                    // Initialize Scraper Tracker
                    await ScraperTracker.startRun({
                        triggerType: 'CRON',
                        marketplace: 'amazon.in',
                        totalSellers: sortedSellerIds.length,
                        createdBy: 'system',
                        sellers: sortedSellerIds.map(id => {
                            const s = orderedMap.get(id);
                            return { sellerId: id, sellerName: s?.name || '', marketplace: 'amazon.in' };
                        })
                    });

                    let totals = { sellers: 0, sellersIncomplete: 0, sellersFailed: 0, jobs: 0, asinsScraped: 0 };

                    for (const sellerId of sortedSellerIds) {
                        try {
                            let sellerDone = false;
                            let priorProgress = -1;
                            let attempt = 0;
                            const sellerInfo = orderedMap.get(sellerId) || {};
                            totals.sellers++;

                            // Track seller start
                            await ScraperTracker.startSeller(sellerId, 1, maxAttemptsPerSeller);

                            while (attempt < maxAttemptsPerSeller && !sellerDone) {
                                attempt++;
                                const canMoveOn = async (asins) => {
                                    if (!asins.length) {
                                        logger.info(`Scraper sync: no ASINs to scrape for seller ${sellerId}`);
                                        return true;
                                    }
                                    const result = await scraperRunner.startJob({ sellerId, asins, userId: null });
                                    // Track job start
                                    await ScraperTracker.startJob(sellerId, result.jobId, asins.length);
                                    await ScraperTracker.updateJob(result.jobId, { status: 'RUNNING' });
                                    
                                    logger.info(`Scraper sync seller ${sellerId} attempt ${attempt}: job ${result.jobId} (${asins.length} ASINs)`);
                                    totals.jobs++;
                                    const final = await scraperRunner.waitForJob(result.jobId, { timeoutMs: 60 * 60 * 1000 });
                                    logger.info(`Scraper sync seller ${sellerId} attempt ${attempt}: job ${result.jobId} ended ${final.status} (${final.completedAsins || 0} ok, ${final.failedAsins || 0} failed)`);
                                    
                                    // Update job and seller progress
                                    await ScraperTracker.updateJob(result.jobId, { 
                                        status: final.status, 
                                        asinsCompleted: final.completedAsins || 0, 
                                        asinsFailed: final.failedAsins || 0 
                                    });
                                    await ScraperTracker.updateSellerProgress(sellerId, {
                                        scrapedAsins: final.completedAsins || 0,
                                        failedAsins: final.failedAsins || 0,
                                        jobsCount: totals.jobs
                                    });
                                    
                                    totals.asinsScraped += final.completedAsins || 0;
                                    // A user cancellation or newly ineligible
                                    // seller must not be restarted by the next
                                    // completeness retry in this same sweep.
                                    if (['CANCELLED', 'SKIPPED', 'NOT_FOUND'].includes(final.status)) {
                                        throw Object.assign(new Error(`Seller synchronization stopped with status ${final.status}.`), {
                                            syncStatus: final.status === 'NOT_FOUND' ? 'FAILED' : final.status,
                                        });
                                    }
                                    return true;
                                };

                                if (attempt === 1) {
                                    // First wave: the seller's full active list (capped).
                                    const allAsins = await scraperRunner.getSellerAsins(sellerId);
                                    const scoped = allAsins.slice(0, maxAsinsPerSeller);
                                    await canMoveOn(scoped);
                                } else {
                                    // Later waves: ONLY the still-incomplete ASINs.
                                    const incomplete = await asinCompletenessService.listIncompleteAsins(sellerId, { limit: maxAsinsPerSeller });
                                    await canMoveOn(incomplete);
                                }

                                const completeness = await asinCompletenessService.getSellerCompleteness(sellerId);
                                if (completeness.incomplete === 0) {
                                    sellerDone = true;
                                    logger.info(`Scraper sync seller ${sellerId} COMPLETE: ${completeness.complete}/${completeness.total} ASINs (${completeness.percent}%) after ${attempt} attempt(s)`);
                                } else {
                                    if (completeness.incomplete === priorProgress && attempt < maxAttemptsPerSeller) {
                                        logger.warn(`Scraper sync seller ${sellerId}: no progress (${completeness.incomplete} still incomplete) — moving on to avoid infinite loop`);
                                        sellerDone = true;
                                    }
                                    priorProgress = completeness.incomplete;
                                }
                            }

                            const finalCompleteness = await asinCompletenessService.getSellerCompleteness(sellerId);
                            if (finalCompleteness.incomplete > 0) {
                                totals.sellersIncomplete++;
                                const missing = await asinCompletenessService.getMissingFieldBreakdown(sellerId);
                                logger.warn(`Scraper sync seller ${sellerId} STILL INCOMPLETE — missing ${JSON.stringify(missing)}`);
                                
                                // Update seller with missing fields
                                await ScraperTracker.updateSellerProgress(sellerId, {
                                    completeAsins: finalCompleteness.complete,
                                    incompleteAsins: finalCompleteness.incomplete,
                                    missingFieldsJson: missing
                                });
                                await ScraperTracker.completeSeller(sellerId, 'INCOMPLETE');
                            } else {
                                await ScraperTracker.updateSellerProgress(sellerId, {
                                    completeAsins: finalCompleteness.complete,
                                    incompleteAsins: 0
                                });
                                await ScraperTracker.completeSeller(sellerId, 'COMPLETED');
                            }
                            logger.info(`Scraper sync seller ${sellerId}: ${finalCompleteness.complete}/${finalCompleteness.total} ASINs complete (${finalCompleteness.percent}%)`);
                            if (sellerInfo.totalAsins) logger.info(`   (started day at ${sellerInfo.completeAsins}/${sellerInfo.totalAsins} ASINs complete)`);
                        } catch (err) {
                            totals.sellersFailed++;
                            logger.error(`Scraper sync failed for seller ${sellerId}:`, err.message, { stack: err.stack });
                            await ScraperTracker.completeSeller(sellerId, err.syncStatus || 'FAILED', err.message);
                        }
                    }

                    // Complete the run
                    const completeSellers = totals.sellers - totals.sellersIncomplete - totals.sellersFailed;
                    const runStatus = totals.sellersIncomplete || totals.sellersFailed
                        ? (completeSellers > 0 || totals.asinsScraped > 0 ? 'PARTIAL' : 'FAILED') : 'COMPLETED';
                    await ScraperTracker.completeRun(runStatus, {
                        processedSellers: totals.sellers,
                        completeSellers,
                        incompleteSellers: totals.sellersIncomplete + totals.sellersFailed,
                        totalJobs: totals.jobs,
                        totalAsinsScraped: totals.asinsScraped
                    });

                    logger.info(`Playwright Scraper Sync complete: ${totals.sellers} sellers (${totals.sellersIncomplete} still incomplete), ${totals.jobs} jobs, ${totals.asinsScraped} ASINs scraped`);
            } catch (err) {
                logger.error('Playwright Scraper Sync cron failed:', err.message, { stack: err.stack });
            }
                });
            }, cronOptions);
            logger.info(`Playwright Scraper Sync scheduled at ${scraperTime} in ${automationTimezone}`);
        } else {
            logger.info('🛑 [Scheduler] Playwright Scraper Sync is DISABLED.');
        }

        // ── Ajio Playwright Scraper Sync (at same time) ──
        const ajioScraperEnabled = process.env.AJIO_SCRAPER_CRON_ENABLED === undefined ? !ajioEnabled : process.env.AJIO_SCRAPER_CRON_ENABLED !== 'false';
        const ajioScraperTime = process.env.AJIO_SCRAPER_CRON_TIME || scraperTime || '00:05';
        
        logger.info(`Ajio Scraper Sync schedule: ${ajioScraperTime} (enabled: ${ajioScraperEnabled})`);
        
        if (ajioScraperEnabled && !(ajioEnabled && ajioScraperTime === ajioScheduleTime)) {
            let ajioScraperCronExpr = '5 0 * * *';
            if (ajioScraperTime && ajioScraperTime.includes(':')) {
                const [hour, minute] = ajioScraperTime.split(':');
                ajioScraperCronExpr = `${parseInt(minute, 10)} ${parseInt(hour, 10)} * * *`;
            }
            
            this.jobs.ajioScraperSync = cron.schedule(ajioScraperCronExpr, () => this._withScrapeLock('ajio', async () => {
                logger.info('Cron triggering Ajio Playwright Scraper Sync');
                try {
                    const ajioScraperService = require('./ajioScraperService');
                    const maxProductsPerSeller = parseInt(process.env.AJIO_SCRAPER_CRON_MAX_PRODUCTS_PER_SELLER || '10000', 10);
                    const pool = await getPool();
                    const sellersResult = await pool.request()
                        .query("SELECT Id FROM Sellers s WHERE s.IsActive = 1 AND "+marketplaceSql('s')+"='ajio'");
                    const sellerIds = sellersResult.recordset.map(s => s.Id);
                    
                    for (const sellerId of sellerIds) {
                        try {
                            const result = await ajioScraperService.scrapeAllSellerProducts(sellerId, {
                                maxProducts: maxProductsPerSeller,
                                delayMs: parseInt(process.env.AJIO_SCRAPER_CRON_DELAY_MS || '600', 10),
                                full: false
                            });
                            logger.info(`Ajio Scraper Sync completed for seller ${sellerId}: ${result.scraped} scraped, ${result.failed} failed`);
                        } catch (err) {
                            logger.error(`Ajio Scraper Sync failed for seller ${sellerId}:`, err.message);
                        }
                    }
                } catch (err) {
                    logger.error('Ajio Playwright Scraper Sync cron failed:', err.message);
                }
            }), cronOptions);
            logger.info(`Ajio Playwright Scraper Sync scheduled at ${ajioScraperTime} in ${automationTimezone}`);
        } else {
            logger.info('🛑 [Scheduler] Ajio Playwright Scraper Sync is DISABLED.');
        }

        // 3b. Scraper job safety-net resume: reattach any job left QUEUED/RUNNING
        // by a process that died mid-run, so it continues from remaining ASINs.
        this.jobs.scraperResume = cron.schedule('15 * * * *', async () => {
            try {
                const scraperRunner = require('./playwrightScraperRunner');
                const { resumed } = await scraperRunner.resumeInterruptedJobs();
                await this.resumeInterruptedRuns();
                if (resumed) logger.info(`[SCRAPER] Safety-net resume reattached ${resumed} job(s)`);
            } catch (err) {
                logger.error('[SCRAPER] Safety-net resume failed:', err.message);
            }
        }, cronOptions);
        logger.info('🛡️ [Scheduler] Scraper job safety-net resume scheduled (hourly at :15).');

        // 4. Database Integrity Repair (Every 6 hours)
        this.jobs.integrityRepair = cron.schedule('0 */6 * * *', async () => {
            logger.info('🕒 Starting Global Database Integrity Repair Check...');
            logger.info('ℹ️ Repair task skipped (Refactoring in progress)');
        }, cronOptions);

        // Weekly SQL backup, Drive verification and cleanup are one host cron job,
        // independent of application automation settings and PM2 worker count.

        this.jobs.ageTagRefresh = cron.schedule('0 2 * * *', async () => {
            logger.info('Cron triggering age tag refresh');
            await queueService.add(QUEUES.AUTO_TAG, { type: 'age' });
        }, cronOptions);

        this.jobs.autoTags = cron.schedule('0 3 * * *', async () => {
            logger.info('Cron triggering full auto-tag run');
            await queueService.add(QUEUES.AUTO_TAG, { type: 'full' });
        }, cronOptions);
        logger.info('Auto-Tags scheduled daily at 3:00 AM');

        this.taskCronOptions = cronOptions;
        if (this.taskSchedulesReady) this.scheduleTaskJobs();
    }

    // Startup enables these only after migration and control-guard readiness.
    // A settings reschedule cannot accidentally activate an unavailable Tasks
    // runtime, and repeated enables replace the two timers instead of cloning.
    enableTaskSchedules() {
        if(require('./tasks/r20Retirement').enabled())return;
        this.taskSchedulesReady = true;
        this.scheduleTaskJobs();
    }

    scheduleTaskJobs() {
        if (!this.taskSchedulesReady) return;
        for (const name of ['pemsRecurrence', 'pemsSlaEscalation']) {
            if (this.jobs[name]) this.jobs[name].stop();
            delete this.jobs[name];
        }
        if(require('./tasks/r20Retirement').enabled())return;
        // ── PEMS: recurring task template materialization (hourly) ──
        this.jobs.pemsRecurrence = cron.schedule('0 * * * *', async () => {
            if (process.env.PEMS_RECURRENCE_ENABLED === 'false') return;
            logger.info('Cron triggering PEMS recurrence check');
            try {
                await require('./legacyTaskAdmission').assertAllowed();
                await taskRuntimeControl.assertAllowed('admit', { force: true });
                const { generateDueOccurrences } = require('./pems/recurrenceService');
                const result = await generateDueOccurrences();
                logger.info(`PEMS recurrence: ${result.created} instance(s) created (scanned ${result.scanned})`);
            } catch (err) {
                if (taskRuntimeControl.isControlError(err)) {
                    logger.info('PEMS recurrence blocked by runtime control', { code: taskRuntimeControl.normalizeError(err).code });
                    return;
                }
                logger.error('PEMS recurrence job failed', { error: err.message });
            }
        }, this.taskCronOptions);
        logger.info(`PEMS recurrence scheduled hourly (${process.env.PEMS_RECURRENCE_ENABLED === 'false' ? 'DISABLED' : 'ENABLED'})`);

        // ── PEMS: SLA escalation check (every 30 minutes) ──
        this.jobs.pemsSlaEscalation = cron.schedule('*/30 * * * *', async () => {
            if (process.env.PEMS_SLA_ESCALATION_ENABLED === 'false') return;
            logger.info('Cron triggering PEMS SLA escalation check');
            try {
                const legacyToken=await require('./legacyTaskAdmission').assertWrite();
                const token = await taskRuntimeControl.assertAllowed('write', { force: true });
                await queueService.add(QUEUES.SLA_ESCALATION, { taskControlEpoch: token.epoch,legacyControlEpoch:legacyToken.epoch });
            } catch (err) {
                if (taskRuntimeControl.isControlError(err)) {
                    logger.info('PEMS SLA escalation blocked by runtime control', { code: taskRuntimeControl.normalizeError(err).code });
                    return;
                }
                logger.error('PEMS SLA escalation enqueue failed', { error: err.message });
            }
        }, this.taskCronOptions);
        logger.info(`PEMS SLA escalation scheduled every 30 min (${process.env.PEMS_SLA_ESCALATION_ENABLED === 'false' ? 'DISABLED' : 'ENABLED'})`);
    }

    async reschedule() {
        logger.info('🔄 [Scheduler] Settings updated, rescheduling all jobs...');
        await this.scheduleJobs();
    }

    async _withScrapeLock(marketplace, work) {
        const resource = 'RetailOps:scheduled-scrape:' + marketplace;
        const mainPool = await getPool();
        const lockPool = new sql.ConnectionPool({
            ...mainPool.config,
            pool: { ...(mainPool.config.pool || {}), min: 0, max: 1 }
        });
        await lockPool.connect();
        let acquired = false;
        let timedOut = false;
        let timer;
        try {
            const result = await lockPool.request().input('resource', sql.NVarChar(255), resource).query(`
                DECLARE @rc int;
                EXEC @rc=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Session',@LockTimeout=0;
                SELECT @rc result;`);
            if (result.recordset[0].result === -1) return { success: false, skipped: true, reason: 'marketplace_busy' };
            if (result.recordset[0].result < 0) throw new Error('Could not acquire the scheduled scrape lock.');
            acquired = true;
            const maxMs = Math.max(1000, Number.parseInt(process.env.SCRAPE_LOCK_MAX_MS || '14400000', 10) || 14400000);
            const timeout = new Promise((_, reject) => {
                timer = setTimeout(() => {
                    timedOut = true;
                    reject(new Error(`Scheduled scrape lock timed out after ${maxMs}ms (${resource})`));
                }, maxMs);
            });
            return await Promise.race([Promise.resolve().then(work), timeout]);
        } catch (err) {
            if (timedOut) logger.error('Scheduled scrape lock watchdog fired; work may still be running:', err.message);
            throw err;
        } finally {
            clearTimeout(timer);
            if (acquired && !timedOut) {
                try {
                    await lockPool.request().input('resource', sql.NVarChar(255), resource)
                        .query("EXEC sys.sp_releaseapplock @Resource=@resource,@LockOwner='Session';");
                } catch (err) {
                    logger.warn('Scheduled scrape lock release failed:', err.message);
                }
            }
            try {
                await lockPool.close();
            } catch (err) {
                logger.warn('Scheduled scrape lock connection close failed:', err.message);
            }
        }
    }

    async resumeInterruptedRuns() {
        const pool = await getPool();
        const { recordset } = await pool.request().query(`
            SELECT r.Id,COALESCE(JSON_VALUE(j.payload,'$[0].marketplace'),s.Marketplace) marketplace
            FROM dbo.ScheduledRuns r
            CROSS APPLY(SELECT CASE WHEN ISJSON(r.Details)=1 THEN r.Details ELSE '[]' END payload) j
            LEFT JOIN dbo.Sellers s ON s.Id=JSON_VALUE(j.payload,'$[0].sellerId')
            WHERE r.Status='RUNNING' ORDER BY r.StartTime,r.Id;`);
        for (const marketplace of ['amazon', 'ajio']) {
            const runs = recordset.filter(r => market(r.marketplace) === market(marketplace));
            if (!runs.length) continue;
            await this._withScrapeLock(marketplace, async () => {
                for (const run of runs) await this._executeEnterpriseRun(marketplace, run.Id);
            }).catch(error => logger.error('Interrupted ' + marketplace + ' run could not resume:', error.message));
        }
    }

    async refreshAgeTags() {
        try {
            // logger.info('🔄 [AutoTag] Starting daily age tag refresh...');
            const pool = await getPool();
            const result = await AutoTagService.batchUpdateAgeTags(pool);
            logger.info(`✅ [AutoTag] Refresh complete: ${result.updated} updated, ${result.skipped} skipped`);
            return result;
        } catch (error) {
            logger.error('❌ [AutoTag] Refresh failed:', error.message);
        }
    }

    async runAutoTags() {
        try {
            logger.info('🔄 [AutoTag] Starting daily full auto-tag run (Pareto 80/20 + Age)...');
            const pool = await getPool();
            const result = await AutoTagService.runAllAutoTags(pool);
            logger.info(`✅ [AutoTag] Full run complete:`, JSON.stringify(result));
            return result;
        } catch (error) {
            logger.error('❌ [AutoTag] Full run failed:', error.message);
        }
    }

    async ensureTablesExist() {
        try {
            const pool = await getPool();
            await pool.request().query(`
                IF OBJECT_ID(N'dbo.ScheduledRuns', N'U') IS NULL
                BEGIN
                    CREATE TABLE ScheduledRuns (
                        Id VARCHAR(50) PRIMARY KEY,
                        StartTime DATETIME2 NOT NULL,
                        EndTime DATETIME2,
                        Status VARCHAR(50) NOT NULL, -- 'RUNNING', 'COMPLETED', 'FAILED'
                        Details NVARCHAR(MAX), -- JSON string with seller-wise stats
                        CreatedAt DATETIME2 DEFAULT dbo.GetEnvDate(),
                        UpdatedAt DATETIME2 DEFAULT dbo.GetEnvDate()
                    );
                END

                IF OBJECT_ID(N'dbo.TaskTemplates', N'U') IS NULL
                BEGIN
                    CREATE TABLE TaskTemplates (
                        Id VARCHAR(24) PRIMARY KEY,
                        Title NVARCHAR(255) NOT NULL,
                        Description NVARCHAR(MAX),
                        Category NVARCHAR(100) DEFAULT 'GENERAL',
                        Priority NVARCHAR(50) DEFAULT 'MEDIUM',
                        Type NVARCHAR(100),
                        TimeLimit INT DEFAULT 60,
                        IsActive BIT DEFAULT 1,
                        CreatedAt DATETIME2 DEFAULT dbo.GetEnvDate(),
                        UpdatedAt DATETIME2 DEFAULT dbo.GetEnvDate()
                    );
                    CREATE INDEX IX_TaskTemplates_Category ON TaskTemplates(Category);
                    CREATE INDEX IX_TaskTemplates_IsActive ON TaskTemplates(IsActive);
                END

                IF OBJECT_ID(N'dbo.GoalTemplates', N'U') IS NULL
                BEGIN
                    CREATE TABLE GoalTemplates (
                        Id VARCHAR(24) PRIMARY KEY,
                        Name NVARCHAR(255) NOT NULL,
                        Description NVARCHAR(MAX),
                        OwnerId VARCHAR(24),
                        CreatedAt DATETIME2 DEFAULT dbo.GetEnvDate(),
                        UpdatedAt DATETIME2 DEFAULT dbo.GetEnvDate(),
                        CONSTRAINT FK_GoalTemplates_Owner FOREIGN KEY (OwnerId) REFERENCES Users(Id)
                    );
                    CREATE INDEX IX_GoalTemplates_OwnerId ON GoalTemplates(OwnerId);
                END

                IF OBJECT_ID(N'dbo.Webhooks', N'U') IS NULL
                BEGIN
                    CREATE TABLE Webhooks (
                        Id VARCHAR(24) PRIMARY KEY,
                        Name NVARCHAR(255) NOT NULL,
                        Url NVARCHAR(1000) NOT NULL,
                        Events NVARCHAR(MAX) DEFAULT '["*"]',
                        Description NVARCHAR(MAX),
                        IsActive BIT DEFAULT 1,
                        CreatedBy VARCHAR(24),
                        CreatedAt DATETIME2 DEFAULT dbo.GetEnvDate(),
                        UpdatedAt DATETIME2 DEFAULT dbo.GetEnvDate()
                    );
                    CREATE INDEX IX_Webhooks_IsActive ON Webhooks(IsActive);
                END

                IF OBJECT_ID(N'dbo.WebhookLogs', N'U') IS NULL
                BEGIN
                    CREATE TABLE WebhookLogs (
                        Id VARCHAR(50) PRIMARY KEY,
                        WebhookId VARCHAR(24),
                        Event NVARCHAR(100),
                        HttpStatus INT,
                        DurationMs INT,
                        Response NVARCHAR(MAX),
                        Attempt INT DEFAULT 1,
                        Success BIT DEFAULT 0,
                        CreatedAt DATETIME2 DEFAULT dbo.GetEnvDate()
                    );
                    CREATE INDEX IX_WebhookLogs_WebhookId ON WebhookLogs(WebhookId);
                    CREATE INDEX IX_WebhookLogs_CreatedAt ON WebhookLogs(CreatedAt);
                END
            `);
            logger.info('✅ ScheduledRuns, TaskTemplates, GoalTemplates, Webhooks, WebhookLogs tables verified/created successfully.');
        } catch (err) {
            logger.error('❌ Failed to ensure required database tables exist:', err.message);
        }
    }

    async updateRunDetails(runId, details, status = 'RUNNING', isEnd = false) {
        const pool = await getPool();
        await executeWithRetry(() => pool.request()
            .input('id', sql.VarChar, runId).input('status', sql.VarChar, status)
            .input('details', sql.NVarChar(sql.MAX), JSON.stringify(details)).input('finished', sql.Bit, isEnd)
            .query(`UPDATE dbo.ScheduledRuns SET Status=@status,Details=@details,UpdatedAt=dbo.GetEnvDate(),
                    EndTime=CASE WHEN @finished=1 THEN dbo.GetEnvDate() ELSE EndTime END WHERE Id=@id;`));
    }

    async runEnterprisePipeline(marketplace = 'amazon', options = {}) {
        if (!['amazon','ajio'].includes(marketplace)) throw new Error('Choose Amazon or Ajio for a scheduled run.');
        return this._withScrapeLock(marketplace, () => this._executeEnterpriseRun(marketplace, options?.resumeRunId));
    }

    async _executeEnterpriseRun(marketplace, resumeRunId) {
        const pool = await getPool();
        const runId = resumeRunId || generateId();
        let details;
        const started = Date.now();
        if (resumeRunId) {
            const run = (await pool.request().input('id', sql.VarChar, runId)
                .query("SELECT Details FROM dbo.ScheduledRuns WHERE Id=@id AND Status='RUNNING';")).recordset[0];
            if (!run) return { skipped: true, reason: 'run_finished' };
            try {
                details = run.Details ? JSON.parse(run.Details) : [];
            } catch {
                details = [];
            }
            if (!Array.isArray(details)) details = [];
        }
        const sellers = (await pool.request().input('market', sql.VarChar, market(marketplace)).query(`
            SELECT s.Id,s.Name FROM dbo.Sellers s WHERE s.IsActive=1 AND ${marketplaceSql('s')}=@market
            ORDER BY s.Name,s.Id;`)).recordset;
        // Earlier runs recorded sellers only as they started. Preserve that history and
        // fill the original whole-market workflow before resuming it.
        if (!details || details.some(d => !d.marketplace)) {
            details = details || [];
            const recorded = new Set(details.map(d => d.sellerId));
            for (const seller of sellers) {
                if (!recorded.has(seller.Id)) details.push({sellerId:seller.Id,name:seller.Name,marketplace,
                    status:'PENDING',asinsCount:0,count:0,error:null});
            }
            for (const detail of details) detail.marketplace = marketplace;
        }
        if (!resumeRunId) {
            await pool.request().input('id', sql.VarChar, runId).input('details', sql.NVarChar(sql.MAX), JSON.stringify(details))
                .query(`INSERT dbo.ScheduledRuns(Id,StartTime,EndTime,Status,Details,CreatedAt,UpdatedAt)
                    VALUES(@id,dbo.GetEnvDate(),CASE WHEN @details='[]' THEN dbo.GetEnvDate() END,
                        CASE WHEN @details='[]' THEN 'COMPLETED' ELSE 'RUNNING' END,@details,dbo.GetEnvDate(),dbo.GetEnvDate());`);
        }
        const active = new Set(sellers.map(seller => seller.Id));
        // Serialize history writes from the bounded seller workers. Each write sees
        // the latest progress across the run, including newly admitted native job IDs.
        let saving = Promise.resolve();
        const save = () => {
            saving = saving.then(() => this.updateRunDetails(runId, details));
            return saving;
        };
        const processSeller = async detail => {
            detail.startTime ||= new Date();
            detail.error = null;
            if (!active.has(detail.sellerId)) {
                Object.assign(detail, {status:'SKIPPED',error:'Seller is no longer eligible.',endTime:new Date()});
                await save();
                return;
            }
            detail.status = 'RUNNING';
            await save();
            try {
                await this._syncEnterpriseSeller(detail, save);
            } catch (error) {
                if (error.resumeRun) throw error;
                if (error.code === 'seller_sync_empty') {
                    detail.status = 'COMPLETED';
                    detail.asinsCount = 0;
                    detail.count = 0;
                } else {
                    detail.status = 'FAILED';
                    detail.error = error.message;
                }
            }
            detail.endTime = new Date();
            await save();
        };
        const pending = details.filter(d => ['PENDING','RUNNING'].includes(d.status));
        const concurrency = marketplace === 'amazon' ? require('./playwrightScraperRunner').maxConcurrentJobs : 1;
        let cursor = 0, interrupted;
        const work = async () => {
            while (!interrupted && cursor < pending.length) {
                try { await processSeller(pending[cursor++]); }
                catch (error) { interrupted = error; }
            }
        };
        await Promise.all(Array.from({length:Math.min(concurrency,pending.length)}, work));
        if (interrupted) throw interrupted;
        const successful = details.filter(d => d.status === 'COMPLETED').length;
        const success = details.length === successful;
        const result = {runId,marketplace,success,totalSellers:details.length,successful,duration:Math.round((Date.now()-started)/1000)+'s'};
        await this.updateRunDetails(runId, details, success ? 'COMPLETED' : 'FAILED', true);
        try {
            const admins = await pool.request().query("SELECT u.Id FROM dbo.Users u JOIN dbo.Roles r ON u.RoleId=r.Id WHERE r.Name='admin'");
            const { createNotification } = require('../controllers/notificationController');
            for (const admin of admins.recordset) await createNotification(admin.Id, 'SYSTEM', 'System', admin.Id,
                `Scheduled run finished. ${successful}/${details.length} sellers synced in ${result.duration}.`);
        } catch (error) {
            logger.error('Failed to create scheduled run notification:', error.message);
        }
        WebhookService.fire('report.asin_sync_complete', {...result,timestamp:new Date().toISOString(),
            dashboardUrl:`${process.env.FRONTEND_URL || 'https://data.brandcentral.in'}/scheduled-runs`});
        return result;
    }

    async _syncEnterpriseSeller(detail, saveReceipt) {
        if (!detail.jobId) {
            const receipt = await admitSellerScrape(detail.sellerId, null);
            if (receipt.provider === 'ajio') {
                const { scraped, failed } = receipt.result;
                detail.count = scraped;
                detail.asinsCount = scraped + failed;
                detail.status = receipt.status === 'IN_PROGRESS' ? 'SKIPPED' : failed ? 'FAILED' : 'COMPLETED';
                if (detail.status !== 'COMPLETED') detail.error = receipt.status === 'IN_PROGRESS'
                    ? 'Seller synchronization is already in progress.' : failed + ' products failed.';
                return;
            }
            detail.jobId = receipt.jobId;
            detail.asinsCount = receipt.total;
            try { await saveReceipt(); }
            catch (error) { throw Object.assign(error, { resumeRun:true }); }
        }
        const runner = require('./playwrightScraperRunner');
        for (;;) {
            try {
                const final = await runner.waitForJob(detail.jobId, {timeoutMs:60*60*1000});
                detail.count = final.completedAsins || 0;
                detail.asinsCount = final.totalAsins ?? detail.asinsCount;
                detail.status = final.status === 'NOT_FOUND' ? 'FAILED' : final.status;
                if (detail.status !== 'COMPLETED') detail.error = final.error || 'Scraper job ended with status ' + final.status + '.';
                return;
            } catch (error) {
                if (error.code !== 'SCRAPER_WAIT_TIMEOUT') throw Object.assign(error, { resumeRun:true });
            }
        }
    }

    async runKeepaSync() {
        try {
            const pool = await getPool();
            const sellersResult = await pool.request().query("SELECT * FROM Sellers WHERE IsActive = 1");
            const sellers = sellersResult.recordset;

            logger.info(`[Scheduler] syncing ${sellers.length} sellers...`);

            const { createNotification } = require('../controllers/notificationController');
            const adminsResult = await pool.request()
                .query("SELECT u.Id FROM Users u JOIN Roles r ON u.RoleId = r.Id WHERE r.Name = 'admin'");
            const admins = adminsResult.recordset;

            for (const seller of sellers) {
                try {
                    const result = await syncSellerFromKeepaInternal(seller);
                    if (result.added > 0) {
                        logger.info(`[Scheduler] ✅ Added ${result.added} new ASINs for ${seller.Name}`);

                        for (const admin of admins) {
                            await createNotification(
                                admin.Id,
                                'SYSTEM',
                                'System',
                                admin.Id,
                                `🚀 Keepa Sync: Found ${result.added} new ASINs for ${seller.Name}`
                            );
                        }
                    }
                } catch (err) {
                    logger.error(`[Scheduler] ❌ Failed to sync seller ${seller.Name}:`, err.message);
                }
                await new Promise(resolve => setTimeout(resolve, 5000));
            }
            logger.info('[Scheduler] Scheduled Keepa sync completed.');
        } catch (error) {
            logger.error('[Scheduler] Critical sync error:', error.message);
        }
    }


}

module.exports = new SchedulerService();
