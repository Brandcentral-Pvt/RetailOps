const cron = require('node-cron');
const { sql, getPool, generateId, executeWithRetry } = require('../database/db');
const MarketSyncService = require('./marketDataSyncService');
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
            
            // Check completed tasks and recover status on startup
            await this.runOctoparseTaskRecovery().catch(err => logger.error('Recovery failed:', err.message));
            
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
        // Stop existing jobs if they exist to prevent duplicates on reschedule
        if (this.jobs.enterprisePipeline) {
            this.jobs.enterprisePipeline.stop();
            delete this.jobs.enterprisePipeline;
        }
        if (this.jobs.enterpriseAjioPipeline) {
            this.jobs.enterpriseAjioPipeline.stop();
            delete this.jobs.enterpriseAjioPipeline;
        }
        if (this.jobs.integrityRepair) {
            this.jobs.integrityRepair.stop();
            delete this.jobs.integrityRepair;
        }
        if (this.jobs.weeklyBackup) {
            this.jobs.weeklyBackup.stop();
            delete this.jobs.weeklyBackup;
        }
        if (this.jobs.ageTagRefresh) {
            this.jobs.ageTagRefresh.stop();
            delete this.jobs.ageTagRefresh;
        }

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
            let amazonCronExpr = '0 0 * * *';
            if (scheduleTime && scheduleTime.includes(':')) {
                const [hour, minute] = scheduleTime.split(':');
                amazonCronExpr = `${parseInt(minute, 10)} ${parseInt(hour, 10)} * * *`;
            }

            this.jobs.enterprisePipeline = cron.schedule(amazonCronExpr, async () => {
                logger.info(`Cron triggering Amazon pipeline`);
                await queueService.add(QUEUES.PIPELINE_RUN, { marketplace: 'amazon', options: {} });
            }, cronOptions);
            logger.info(`Amazon Enterprise Pipeline scheduled at ${scheduleTime} in ${automationTimezone}`);
        } else {
            logger.info('Amazon Automation is DISABLED');
        }

        if (ajioEnabled) {
            let ajioCronExpr = '0 0 * * *';
            if (ajioScheduleTime && ajioScheduleTime.includes(':')) {
                const [hour, minute] = ajioScheduleTime.split(':');
                ajioCronExpr = `${parseInt(minute, 10)} ${parseInt(hour, 10)} * * *`;
            }

            this.jobs.enterpriseAjioPipeline = cron.schedule(ajioCronExpr, async () => {
                logger.info(`Cron triggering Ajio pipeline`);
                await queueService.add(QUEUES.PIPELINE_RUN, { marketplace: 'ajio', options: {} });
            }, cronOptions);
            logger.info(`Ajio Enterprise Pipeline scheduled at ${ajioScheduleTime} in ${automationTimezone}`);
        } else {
            logger.info('Ajio Automation is DISABLED');
        }

        logger.info(`Live Sync schedule: ${liveSyncTime} (enabled: ${liveSyncEnabled}, concurrency: ${liveSyncConcurrency})`);
        
        if (liveSyncEnabled) {
            let liveSyncCronExpr = '0 6 * * *';
            if (liveSyncTime && liveSyncTime.includes(':')) {
                const [hour, minute] = liveSyncTime.split(':');
                liveSyncCronExpr = `${parseInt(minute, 10)} ${parseInt(hour, 10)} * * *`;
            }
            
            this.jobs.liveDataSync = cron.schedule(liveSyncCronExpr, async () => {
                await this._runExclusive('cron:liveDataSync', 30 * 60 * 1000, async () => {
                    logger.info('Cron triggering Live Data Sync');
                    await queueService.add(QUEUES.MARKET_SYNC, { type: 'live', sellerId: '*', options: { concurrency: 1, maxRetries: 2 } });
                });
            }, cronOptions);
            logger.info(`Live Data Sync scheduled at ${liveSyncTime} in ${automationTimezone}`);
        } else {
            logger.info('🛑 [Scheduler] Live Data Sync is DISABLED.');
        }

        // ── Playwright Scraper Sync (at same time as live sync: 00:05) ──
        const scraperEnabled = process.env.SCRAPER_CRON_ENABLED !== 'false';
        const scraperTime = process.env.SCRAPER_CRON_TIME || liveSyncTime || '00:05';
        
        logger.info(`Scraper Sync schedule: ${scraperTime} (enabled: ${scraperEnabled})`);
        
        if (scraperEnabled) {
            let scraperCronExpr = '5 0 * * *';
            if (scraperTime && scraperTime.includes(':')) {
                const [hour, minute] = scraperTime.split(':');
                scraperCronExpr = `${parseInt(minute, 10)} ${parseInt(hour, 10)} * * *`;
            }
            
            this.jobs.playwrightScraperSync = cron.schedule(scraperCronExpr, async () => {
                // Whole sweep is exclusive: only ONE instance runs it. The lock TTL
                // (12h) exceeds the longest possible day-1 sweep (every seller needs
                // completion passes) so two instances can never overlap a sweep.
                await this._runExclusive('cron:playwrightScraperSync', 12 * 60 * 60 * 1000, async () => {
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
                        .query("SELECT Id FROM Sellers WHERE IsActive = 1 AND LOWER(Marketplace) = 'amazon.in'");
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
        const ajioScraperEnabled = process.env.AJIO_SCRAPER_CRON_ENABLED !== 'false';
        const ajioScraperTime = process.env.AJIO_SCRAPER_CRON_TIME || scraperTime || '00:05';
        
        logger.info(`Ajio Scraper Sync schedule: ${ajioScraperTime} (enabled: ${ajioScraperEnabled})`);
        
        if (ajioScraperEnabled) {
            let ajioScraperCronExpr = '5 0 * * *';
            if (ajioScraperTime && ajioScraperTime.includes(':')) {
                const [hour, minute] = ajioScraperTime.split(':');
                ajioScraperCronExpr = `${parseInt(minute, 10)} ${parseInt(hour, 10)} * * *`;
            }
            
            this.jobs.ajioScraperSync = cron.schedule(ajioScraperCronExpr, async () => {
                logger.info('Cron triggering Ajio Playwright Scraper Sync');
                try {
                    const ajioScraperService = require('./ajioScraperService');
                    const maxProductsPerSeller = parseInt(process.env.AJIO_SCRAPER_CRON_MAX_PRODUCTS_PER_SELLER || '10000', 10);
                    const pool = await getPool();
                    const sellersResult = await pool.request()
                        .query("SELECT Id FROM Sellers WHERE IsActive = 1 AND LOWER(Marketplace) = 'ajio'");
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
            }, cronOptions);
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

        // 4. Automated Weekly Database Backup (Every Sunday at 00:00)
        if (this.jobs.weeklyBackup) {
            this.jobs.weeklyBackup.stop();
        }
        this.jobs.weeklyBackup = cron.schedule('0 0 * * 0', async () => {
            logger.info('🕒 [Cron] Starting Automated Weekly Database Backup...');
            try {
                const { execFile } = require('child_process');
                const path = require('path');
                const backupScript = path.join(__dirname, '../backup_db.cjs');
                execFile('node', [backupScript], (error, stdout, stderr) => {
                    if (error) {
                        logger.error('Weekly backup failed:', error.message);
                        return;
                    }
                    logger.info('Weekly database backup completed successfully.');
                });
            } catch (err) {
                logger.error('Error executing weekly backup:', err.message);
            }
        }, cronOptions);
        logger.info(`🕒 Database Weekly Backup scheduled (Sundays at 00:00) in ${automationTimezone}`);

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

    async runOctoparseTaskRecovery() {
        logger.info('🔄 [RECOVERY] Starting Octoparse task status check on startup...');
        
        try {
            const pool = await getPool();
            const sellersResult = await executeWithRetry(async () => {
                return await pool.request()
                    .query("SELECT * FROM Sellers WHERE IsActive = 1 AND OctoparseId IS NOT NULL AND OctoparseId != ''");
            });
            const sellers = sellersResult.recordset;

            logger.info(`🔄 [RECOVERY] Found ${sellers.length} sellers - running with concurrency limit...`);
            
            const CONCURRENCY_LIMIT = 3;
            const results = [];
            
            for (let i = 0; i < sellers.length; i += CONCURRENCY_LIMIT) {
                const batch = sellers.slice(i, i + CONCURRENCY_LIMIT);
                
                const batchResults = await Promise.all(batch.map(async (seller) => {
                    try {
                        const taskId = seller.OctoparseId;
                        // logger.info(`🔄 [RECOVERY] Checking task ${taskId} for seller ${seller.Name}...`);
                        
                        const status = await MarketSyncService.getStatus(taskId);
                    
                        if (!status) {
                            logger.info(`⚠️ [RECOVERY] Could not get status for task ${taskId}`);
                            return { seller, success: false, reason: 'No status' };
                        }

                        const normalized = MarketSyncService.normalizeStatus(status);
                        // Octoparse status can be numbers (1: Running, 0: Stopped)
                        if (normalized === 'COMPLETED' || normalized === 'STOPPED' || normalized === 'IDLE') {
                            logger.info(`📥 [RECOVERY] Fetching data for completed/idle task ${taskId}...`);
                            
                            const rawData = await MarketSyncService.retrieveResults(taskId);
                            if (rawData && rawData.length > 0) {
                                const processedCount = await MarketSyncService.processBatchResults(seller.Id, rawData);
                                const updated = processedCount?.updatedCount !== undefined ? processedCount.updatedCount : 0;
                                logger.info(`✅ [RECOVERY] Saved ${updated} ASINs for seller ${seller.Name}`);
                                
                                // Clean up the task data so it doesn't get extracted again
                                await MarketSyncService.clearTaskData(taskId).catch(() => {});
                                
                                return { seller, success: true, count: updated };
                            }
                        }
                        return { seller, success: true, status: normalized };
                    } catch (err) {
                        logger.error(`❌ [RECOVERY] Failed to check task for seller ${seller.Name}:`, err.message);
                        return { seller, success: false, error: err.message };
                    }
                }));
                
                results.push(...batchResults);
            }
            
            logger.info(`✅ [RECOVERY] Initial check completed: ${results.filter(r => r.success).length}/${sellers.length} sellers`);
        } catch (error) {
            logger.error('❌ [RECOVERY] Critical error:', error.message);
        }
    }

    async resumeInterruptedRuns() {
        try {
            logger.info('🔄 [RESUME] Checking for interrupted scheduled runs...');
            const pool = await getPool();
            const activeRunsResult = await executeWithRetry(async () => {
                return await pool.request()
                    .query("SELECT TOP 1 * FROM ScheduledRuns WHERE Status = 'RUNNING' ORDER BY StartTime DESC");
            });
            
            const activeRun = activeRunsResult.recordset[0];
            if (!activeRun) {
                logger.info('ℹ️ [RESUME] No interrupted scheduled runs to resume.');
                return;
            }

            logger.info(`🏢 [RESUME] Found interrupted scheduled run: ${activeRun.Id} (Started at: ${activeRun.StartTime})`);
            
            let details = [];
            if (activeRun.Details) {
                try {
                    details = JSON.parse(activeRun.Details);
                } catch (e) {
                    details = activeRun.Details;
                }
            }

            // Determine marketplace from details if possible, default to amazon
            let marketplace = 'amazon';
            if (details.length > 0) {
                const firstSellerId = details[0].sellerId;
                const sellerRes = await pool.request()
                    .input('id', sql.VarChar, firstSellerId)
                    .query("SELECT Marketplace FROM Sellers WHERE Id = @id");
                const mkt = sellerRes.recordset[0]?.Marketplace?.toLowerCase();
                if (mkt === 'ajio') marketplace = 'ajio';
            }

            logger.info(`🏢 [RESUME] Resuming ${marketplace} pipeline for run ${activeRun.Id} in background...`);
            
            // Resume the pipeline in the background
            this.runEnterprisePipeline(marketplace, { resumeRunId: activeRun.Id, existingDetails: details }).catch(err => {
                logger.error(`❌ Interrupted pipeline resume failed in background:`, err.message);
            });

        } catch (err) {
            logger.error('❌ [RESUME] Error in resumeInterruptedRuns:', err.message);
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
        try {
            const pool = await getPool();
            const detailsJson = JSON.stringify(details);
            const request = pool.request()
                .input('id', sql.VarChar, runId)
                .input('status', sql.VarChar, status)
                .input('details', sql.NVarChar, detailsJson);
            
            if (isEnd) {
                await executeWithRetry(async () => {
                    await request.query(`
                        UPDATE ScheduledRuns 
                        SET Status = @status, Details = @details, EndTime = dbo.GetEnvDate(), UpdatedAt = dbo.GetEnvDate()
                        WHERE Id = @id
                    `);
                });
            } else {
                await executeWithRetry(async () => {
                    await request.query(`
                        UPDATE ScheduledRuns 
                        SET Status = @status, Details = @details, UpdatedAt = dbo.GetEnvDate()
                        WHERE Id = @id
                    `);
                });
            }
        } catch (err) {
            logger.error(`❌ Failed to update ScheduledRuns details for run ${runId}:`, err.message);
        }
    }

    async runEnterprisePipeline(marketplace = 'amazon', options = {}) {
        options = options || {};
        const isAjio = marketplace === 'ajio';
        const isResuming = !!options.resumeRunId;
        const runId = isResuming ? options.resumeRunId : generateId();
        const details = isResuming ? (options.existingDetails || []) : [];
        const startTime = new Date();

        logger.info(`🏢 [ENTERPRISE] ${isResuming ? 'Resuming' : 'Starting'} full ${marketplace} automation pipeline (Dynamic worker pool with concurrency limit)...`);

        try {
            const pool = await getPool();

            if (!isResuming) {
                // Insert initial run record
                await executeWithRetry(async () => {
                    await pool.request()
                        .input('id', sql.VarChar, runId)
                        .input('startTime', sql.DateTime2, startTime)
                        .input('status', sql.VarChar, 'RUNNING')
                        .input('details', sql.NVarChar, JSON.stringify([]))
                        .query(`
                            INSERT INTO ScheduledRuns (Id, StartTime, Status, Details, CreatedAt, UpdatedAt)
                            VALUES (@id, @startTime, @status, @details, dbo.GetEnvDate(), dbo.GetEnvDate())
                        `);
                });

                // 1. FIRST: Stop all active tasks to ensure a fresh state
                logger.info(`🏢 [ENTERPRISE] Phase 1: Stopping all active Octoparse ${marketplace} tasks...`);
                await MarketSyncService.stopAllActiveTasks(marketplace);
                await new Promise(r => setTimeout(r, 15000)); // Allow time for stop commands to propagate
            } else {
                logger.info(`🏢 [ENTERPRISE] Phase 1 (Resuming): Skipping stop commands to preserve running tasks.`);
            }

            const queryStr = isAjio
                ? "SELECT * FROM Sellers WHERE IsActive = 1 AND OctoparseId IS NOT NULL AND OctoparseId != '' AND LOWER(Marketplace) = 'ajio'"
                : "SELECT * FROM Sellers WHERE IsActive = 1 AND OctoparseId IS NOT NULL AND OctoparseId != '' AND (Marketplace IS NULL OR LOWER(Marketplace) != 'ajio')";
            const sellersResult = await executeWithRetry(async () => {
                return await pool.request().query(queryStr);
            });
            const sellers = sellersResult.recordset;

            if (sellers.length === 0) {
                if (!isResuming) {
                    await this.updateRunDetails(runId, [], 'COMPLETED', true);
                }
                return { success: true, totalSellers: 0 };
            }

            // Populate completed sellers set if resuming
            let successful = 0;
            const completedSellers = new Set();
            details.forEach(d => {
                if (d.status === 'COMPLETED') {
                    completedSellers.add(d.sellerId);
                    successful++;
                }
            });

            const pendingSellers = sellers.filter(s => !completedSellers.has(s.Id));

            if (pendingSellers.length === 0) {
                logger.info(`🏢 [ENTERPRISE] All sellers already completed in run ${runId}. Completing run.`);
                await this.updateRunDetails(runId, details, 'COMPLETED', true);
                return { success: true, totalSellers: sellers.length, successful };
            }

            // Bulk fetch ASIN counts for sorting small -> large
            const countsResult = await pool.request().query(`
                SELECT SellerId, COUNT(*) as activeCount 
                FROM Asins 
                WHERE Status IS NULL OR Status != 'Inactive'
                GROUP BY SellerId
            `);
            const asinCountMap = {};
            countsResult.recordset.forEach(row => {
                asinCountMap[row.SellerId] = row.activeCount;
            });

            // Sort pending sellers purely by ASIN count (smallest first)
            pendingSellers.sort((a, b) => {
                const countA = asinCountMap[a.Id] || 0;
                const countB = asinCountMap[b.Id] || 0;
                
                if (countA !== countB) {
                    return countA - countB; // smallest first
                }
                
                const nameA = (a.Name || '').toString().trim();
                const nameB = (b.Name || '').toString().trim();
                return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: 'base' });
            });

            logger.info(`🏢 [ENTERPRISE] Sorted ${pendingSellers.length} tasks in configured order: small first and large in ends.`);

            let CONCURRENCY_LIMIT = 10;
            if (!isAjio) {
                try {
                    const settingsResult = await pool.request().query("SELECT Value FROM SystemSettings WHERE [Key] = 'AUTOMATION_AJIO_ENABLED'");
                    if (settingsResult.recordset.length > 0) {
                        const ajioEnabled = settingsResult.recordset[0].Value === 'true';
                        if (!ajioEnabled) {
                            CONCURRENCY_LIMIT = 20; // Reallocate Ajio's 10 workers to Amazon
                        }
                    }
                } catch(e) {}
            }

            logger.info(`🏢 [ENTERPRISE] Found ${sellers.length} sellers total (${pendingSellers.length} pending). Processing with concurrency limit of ${CONCURRENCY_LIMIT}.`);
            
            let currentIndex = 0;

            const runWorker = async () => {
                while (currentIndex < pendingSellers.length) {
                    const index = currentIndex++;
                    const seller = pendingSellers[index];
                    if (!seller) break;

                    logger.info(`🚀 [ENTERPRISE] Worker starting seller: ${seller.Name} (${index + 1} of ${pendingSellers.length})...`);
                    await SystemLogService.log({
                        type: 'AUTOMATION_TASK',
                        entityType: 'SELLER',
                        entityId: seller.Id,
                        entityTitle: seller.Name,
                        description: `Automation task started for seller ${seller.Name}`
                    }).catch(() => {});

                    let activeAsinsCount = asinCountMap[seller.Id] || 0;

                    let sellerStat = details.find(d => d.sellerId === seller.Id);
                    if (!sellerStat) {
                        sellerStat = {
                            sellerId: seller.Id,
                            name: seller.Name,
                            startTime: new Date(),
                            endTime: null,
                            status: 'RUNNING',
                            asinsCount: activeAsinsCount,
                            count: 0,
                            error: null
                        };
                        details.push(sellerStat);
                    } else {
                        sellerStat.status = 'RUNNING';
                        sellerStat.error = null;
                        sellerStat.startTime = new Date();
                    }
                    await this.updateRunDetails(runId, details);

                    try {
                        const taskId = seller.OctoparseId;

                        // Check status of task on Octoparse cloud first
                        logger.info(`🔍 [ENTERPRISE] Checking status of active task ${taskId} for ${seller.Name}...`);
                        const status = await MarketSyncService.getStatus(taskId).catch(() => null);
                        const normalized = MarketSyncService.normalizeStatus(status);

                        let syncResult;
                        if (normalized === 'RUNNING') {
                            logger.info(`📡 [ENTERPRISE] Task is already running on Octoparse cloud. Joining active execution...`);
                            // Poll and ingest results from the already running execution
                            const count = await MarketSyncService.pollAndAutomate(seller.Id, taskId, { 
                                fullSync: true,
                                returnCount: true
                            });
                            syncResult = { success: true, count, asinsCount: activeAsinsCount };
                        } else {
                            // Clear previous data from Octoparse cloud before starting
                            logger.info(`🧹 [ENTERPRISE] First run compulsory: Clearing previous data for ${seller.Name}...`);
                            await MarketSyncService.clearTaskData(taskId).catch(() => {});
                            
                            // Trigger sync and await complete scrape + polling
                            syncResult = await MarketSyncService.syncSellerAsinsToOctoparse(seller.Id, { 
                                triggerScrape: true,
                                fullSync: true,
                                forceReRun: true,
                                awaitCompletion: true
                            });
                        }

                        sellerStat.status = 'COMPLETED';
                        if (syncResult && typeof syncResult === 'object') {
                            sellerStat.asinsCount = syncResult.asinsCount || 0;
                            sellerStat.count = syncResult.count || 0;
                        }
                        successful++;
                        completedSellers.add(seller.Id);
                        logger.info(`✅ [ENTERPRISE] Successfully completed and exported data for ${seller.Name}!`);
                        await SystemLogService.log({
                            type: 'AUTOMATION_TASK',
                            entityType: 'SELLER',
                            entityId: seller.Id,
                            entityTitle: seller.Name,
                            description: `Automation task completed for seller ${seller.Name}. Records ingested: ${sellerStat.count}`
                        }).catch(() => {});
                    } catch (err) {
                        sellerStat.status = 'FAILED';
                        sellerStat.error = err.message;
                        logger.error(`❌ [ENTERPRISE] Failed for ${seller.Name}:`, err.message);
                        await SystemLogService.log({
                            type: 'AUTOMATION_TASK',
                            entityType: 'SELLER',
                            entityId: seller.Id,
                            entityTitle: seller.Name,
                            description: `Automation task failed for seller ${seller.Name}. Error: ${err.message}`
                        }).catch(() => {});
                    } finally {
                        sellerStat.endTime = new Date();
                        await this.updateRunDetails(runId, details);
                    }

                    // Stability delay after a worker finishes a task before picking up the next one
                    if (currentIndex < pendingSellers.length) {
                        await new Promise(r => setTimeout(r, 2000));
                    }
                }
            };

            // Start up to CONCURRENCY_LIMIT workers in parallel
            const workers = [];
            const activeWorkersCount = Math.min(CONCURRENCY_LIMIT, sellers.length);
            for (let w = 0; w < activeWorkersCount; w++) {
                workers.push(runWorker());
                // Stagger starting the workers slightly for Octoparse API rate-limiting stability
                if (w < activeWorkersCount - 1) {
                    await new Promise(r => setTimeout(r, 3000));
                }
            }

            // Wait for all workers to finish processing the entire queue
            await Promise.all(workers);

            // After completed, stop all active tasks completely as requested
            logger.info(`🏢 [ENTERPRISE] Stopping all active ${marketplace} tasks after pipeline completion to prevent concurrency...`);
            await MarketSyncService.stopAllActiveTasks(marketplace).catch(() => {});
            
            // RUN SELF-HEALING IMMEDIATELY AFTER ALL SELLERS ARE PROCESSED
            logger.info(`🏢 [ENTERPRISE] Phase 2: Running Self-Healing after main pipeline completes...`);
            await this.runMissingDataRecovery();

            const totalDurationSecs = Math.round((Date.now() - startTime) / 1000);
            const result = {
                totalSellers: sellers.length,
                successful,
                duration: `${totalDurationSecs}s`
            };

            logger.info('🏢 [ENTERPRISE] Pipeline fully completed:', result);
            await this.updateRunDetails(runId, details, 'COMPLETED', true);

            // Create notification for admin
            try {
                const adminsResult = await pool.request()
                    .query("SELECT u.Id FROM Users u JOIN Roles r ON u.RoleId = r.Id WHERE r.Name = 'admin'");
                
                const { createNotification } = require('../controllers/notificationController');
                for (const admin of adminsResult.recordset) {
                    await createNotification(
                        admin.Id,
                        'SYSTEM',
                        'System',
                        admin.Id,
                        `🏢 Scheduled Run Complete: ${result.successful}/${result.totalSellers} sellers synced successfully in ${result.duration}.`
                    );
                }
            } catch (notifErr) {
                logger.error('Failed to create notification:', notifErr.message);
            }

            // Pabbly webhook — report.asin_sync_complete
            WebhookService.fire('report.asin_sync_complete', {
                runId,
                marketplace,
                totalSellers: result.totalSellers,
                successful: result.successful,
                duration: result.duration,
                timestamp: new Date().toISOString(),
                dashboardUrl: `${process.env.FRONTEND_URL || 'https://data.brandcentral.in'}/scheduled-runs`,
            });

            return result;
        } catch (error) {
            logger.error('🏢 [ENTERPRISE] Pipeline failed:', error.message);
            await this.updateRunDetails(runId, details, 'FAILED', true);
            return { success: false, error: error.message };
        }
    }

    /**
     * Identifies ASINs with missing critical data (Title, Price, Image)
     * across all active sellers and triggers concurrent scrapes.
     */
    async runMissingDataRecovery() {
        try {
            logger.info('🔍 [MISSING DATA] Starting concurrent recovery for incomplete ASINs...');
            const pool = await getPool();
            const sellersResult = await pool.request().query("SELECT Id, Name FROM Sellers WHERE IsActive = 1 AND LastScrapedAt IS NOT NULL AND OctoparseId IS NOT NULL AND OctoparseId != ''");
            const sellers = sellersResult.recordset;

            if (sellers.length === 0) return { success: true, count: 0 };

            const CONCURRENCY_LIMIT = 2; // Low concurrency for recovery
            let totalTriggered = 0;
            const startTime = Date.now();

            for (let i = 0; i < sellers.length; i += CONCURRENCY_LIMIT) {
                const batch = sellers.slice(i, i + CONCURRENCY_LIMIT);
                
                await Promise.all(batch.map(async (seller) => {
                    try {
                        const result = await MarketSyncService.syncSellerAsinsToOctoparse(seller.Id, { 
                            onlyMissing: true,
                            triggerScrape: true 
                        });
                        if (result) totalTriggered++;
                    } catch (err) {
                        logger.error(`❌ [MISSING DATA] Failed for ${seller.Name}:`, err.message);
                    }
                }));

                // Delay between batches
                if (i + CONCURRENCY_LIMIT < sellers.length) {
                    await new Promise(r => setTimeout(r, 8000));
                }
            }

            const duration = Math.round((Date.now() - startTime) / 1000);
            logger.info(`✅ [MISSING DATA] Recovery cycle completed. Triggered ${totalTriggered} sellers in ${duration}s`);
            
            return { success: true, triggered: totalTriggered, duration };
        } catch (error) {
            logger.error('❌ [MISSING DATA] Critical failure:', error.message);
            return { success: false, error: error.message };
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

    async runOctoparseTrigger() {
        try {
            const pool = await getPool();
            const sellersResult = await pool.request()
                .query("SELECT * FROM Sellers WHERE IsActive = 1 AND OctoparseId IS NOT NULL AND OctoparseId != ''");
            const sellers = sellersResult.recordset;

            logger.info(`[Scheduler] 🚀 Starting Nightly Octoparse Sync for ${sellers.length} sellers...`);

            const BATCH_SIZE = 5;
            for (let i = 0; i < sellers.length; i += BATCH_SIZE) {
                const batch = sellers.slice(i, i + BATCH_SIZE);
                await Promise.all(batch.map(async (seller) => {
                    try {
                        logger.info(`[Scheduler] 🤖 Launching sync for ${seller.Name}...`);
                        await MarketSyncService.syncSellerAsinsToOctoparse(seller.Id, { triggerScrape: true });
                    } catch (err) {
                        logger.error(`[Scheduler] ❌ Failed to trigger Octoparse for seller ${seller.Name}:`, err.message);
                    }
                }));
                if (i + BATCH_SIZE < sellers.length) await new Promise(resolve => setTimeout(resolve, 5000));
            }
        } catch (error) {
            logger.error('[Scheduler] Critical Octoparse Trigger error:', error.message);
        }
    }

    async runOctoparseResultFetch() {
        try {
            const pool = await getPool();
            const sellersResult = await pool.request()
                .query("SELECT * FROM Sellers WHERE IsActive = 1 AND OctoparseId IS NOT NULL AND OctoparseId != ''");
            const sellers = sellersResult.recordset;

            for (const seller of sellers) {
                try {
                    const rawData = await MarketSyncService.retrieveResults(seller.OctoparseId);
                    if (rawData && rawData.length > 0) {
                        const batchResult = await MarketSyncService.processBatchResults(seller.Id, rawData);
                        const updated = batchResult?.updatedCount !== undefined ? batchResult.updatedCount : (batchResult || 0);
                        logger.info(`[Scheduler] ✅ Successfully bulk-linked ${updated} results for ${seller.Name}`);
                        
                        // Clean up the task data so it doesn't get extracted again
                        await MarketSyncService.clearTaskData(seller.OctoparseId).catch(() => {});
                    }
                } catch (err) {
                    logger.error(`[Scheduler] ❌ Failed to fetch result for ${seller.Name}:`, err.message);
                }
                await new Promise(resolve => setTimeout(resolve, 2000));
            }
        } catch (error) {
            logger.error('[Scheduler] Critical Octoparse Fetch error:', error.message);
        }
    }

}

module.exports = new SchedulerService();
