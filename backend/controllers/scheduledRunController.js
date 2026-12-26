const { sql, getPool } = require('../database/db');
const SchedulerService = require('../services/schedulerService');
const { isGlobalUserRole } = require('../utils/roleUtils');

const VALID_MARKETPLACES = new Set(['amazon', 'ajio']);

function getUserScope(user) {
    const roleName = user?.role?.name || user?.role?.Name || user?.role;
    const global = isGlobalUserRole(roleName);
    const sellerIds = new Set(
        (user?.assignedSellers || [])
            .map(s => String(s?._id || s?.id || s || '').trim())
            .filter(Boolean)
    );
    return { global, sellerIds };
}

function parseDetailsArray(raw) {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

/**
 * Scheduled Run Controller
 * Handles reporting, analytics, and manual triggering of the enterprise pipeline runs.
 */
class ScheduledRunController {
    async getScheduledRuns(req, res) {
        try {
            const { global, sellerIds } = getUserScope(req.user);
            const pool = await getPool();
            const result = await pool.request().query(`
                SELECT Id, StartTime, EndTime, Status, Details, CreatedAt, UpdatedAt
                FROM ScheduledRuns
                ORDER BY StartTime DESC
            `);

            const runs = result.recordset.map(run => {
                let totalInserted = 0;
                let totalExpected = 0;
                const details = parseDetailsArray(run.Details);
                for (const d of details) {
                    if (!global && (!d.sellerId || !sellerIds.has(String(d.sellerId)))) continue;
                    totalInserted += (d.count || 0);
                    totalExpected += (d.asinsCount || 0);
                }
                const { Details, ...rest } = run;
                return {
                    ...rest,
                    totalInserted,
                    totalExpected
                };
            });

            res.json({
                success: true,
                data: runs
            });
        } catch (err) {
            console.error('❌ Failed to get scheduled runs:', err.message);
            res.status(500).json({
                success: false,
                message: 'Failed to fetch scheduled runs',
            });
        }
    }

    /**
     * Get details (seller-wise metrics) for a specific run
     */
    async getScheduledRunDetails(req, res) {
        const { id } = req.params;
        try {
            const { global, sellerIds } = getUserScope(req.user);
            const pool = await getPool();
            const result = await pool.request()
                .input('id', sql.VarChar, id)
                .query(`
                    SELECT Id, StartTime, EndTime, Status, Details, CreatedAt, UpdatedAt
                    FROM ScheduledRuns
                    WHERE Id = @id
                `);

            if (result.recordset.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: 'Scheduled run not found'
                });
            }

            const run = result.recordset[0];
            const parsedDetails = parseDetailsArray(run.Details);
            const scopedDetails = global
                ? parsedDetails
                : parsedDetails.filter(d => d && d.sellerId && sellerIds.has(String(d.sellerId)));

            res.json({
                success: true,
                data: {
                    ...run,
                    Details: scopedDetails
                }
            });
        } catch (err) {
            console.error(`❌ Failed to get scheduled run details for ${id}:`, err.message);
            res.status(500).json({
                success: false,
                message: 'Failed to fetch scheduled run details',
            });
        }
    }

    /**
     * Manually triggers the enterprise automation pipeline (global operators only)
     */
    async triggerScheduledRun(req, res) {
        try {
            const { global } = getUserScope(req.user);
            if (!global) {
                return res.status(403).json({
                    success: false,
                    message: 'Only global administrators can trigger full marketplace pipelines',
                });
            }

            const rawMp = req.query?.marketplace ?? req.body?.marketplace ?? 'amazon';
            if (typeof rawMp !== 'string') {
                return res.status(400).json({ success: false, message: 'Invalid marketplace parameter' });
            }
            const marketplace = rawMp.trim().toLowerCase();
            if (!VALID_MARKETPLACES.has(marketplace)) {
                return res.status(400).json({ success: false, message: 'Marketplace must be amazon or ajio' });
            }

            console.log(`🚀 [MANUAL TRIGGER] ${marketplace.toUpperCase()} Enterprise Pipeline requested by user ${req.user?.Id || req.userId || 'unknown'}...`);

            // Trigger in the background to avoid HTTP timeout
            SchedulerService.runEnterprisePipeline(marketplace).catch(err => {
                console.error(`❌ Manual enterprise pipeline failed in background for ${marketplace}:`, err.message);
            });

            res.status(202).json({
                success: true,
                message: `${marketplace.toUpperCase()} pipeline manually triggered in background. Monitor progress below.`
            });
        } catch (err) {
            console.error('❌ Failed to trigger scheduled run:', err.message);
            res.status(500).json({
                success: false,
                message: 'Failed to trigger enterprise pipeline',
            });
        }
    }

    /**
     * Get seller-level metrics aggregated from all scheduled runs
     */
    async getSellerMetrics(req, res) {
        try {
            const { global, sellerIds } = getUserScope(req.user);
            if (!global && sellerIds.size === 0) {
                return res.json({ success: true, data: [] });
            }
            const pool = await getPool();
            const result = await pool.request().query(`
                SELECT Details
                FROM ScheduledRuns
                ORDER BY StartTime ASC
            `);

            const metrics = {};

            for (const row of result.recordset) {
                const details = parseDetailsArray(row.Details);
                for (const seller of details) {
                    if (!seller || !seller.sellerId) continue;
                    if (!global && !sellerIds.has(String(seller.sellerId))) continue;

                    if (!metrics[seller.sellerId]) {
                        metrics[seller.sellerId] = {
                            sellerId: seller.sellerId,
                            name: seller.name || 'Unknown',
                            totalRuns: 0,
                            totalInserted: 0,
                            totalExpected: 0,
                            failedRuns: 0,
                            completedRuns: 0,
                            runningRuns: 0,
                            lastRunDate: null,
                            lastRunStatus: null,
                            lastRunDuration: null
                        };
                    }

                    const sm = metrics[seller.sellerId];
                    sm.totalRuns++;
                    sm.totalInserted += (seller.count || 0);
                    sm.totalExpected += (seller.asinsCount || 0);

                    if (seller.status === 'FAILED') sm.failedRuns++;
                    else if (seller.status === 'COMPLETED') sm.completedRuns++;
                    else if (seller.status === 'RUNNING') sm.runningRuns++;

                    // Update last run since query is sorted ASC (oldest to newest)
                    sm.lastRunDate = seller.startTime || sm.lastRunDate;
                    sm.lastRunStatus = seller.status || sm.lastRunStatus;
                    if (seller.startTime && seller.endTime) {
                        sm.lastRunDuration = new Date(seller.endTime) - new Date(seller.startTime);
                    }
                }
            }

            res.json({
                success: true,
                data: Object.values(metrics)
            });
        } catch (err) {
            console.error('❌ Failed to get seller metrics:', err.message);
            res.status(500).json({
                success: false,
                message: 'Failed to fetch seller metrics',
            });
        }
    }

    /**
     * Get detailed task logs for a specific seller from historical runs
     */
    async getSellerLogs(req, res) {
        const { sellerId } = req.params;
        try {
            const { global, sellerIds } = getUserScope(req.user);
            if (!global && !sellerIds.has(String(sellerId))) {
                return res.status(403).json({ success: false, message: 'Seller access denied' });
            }

            const pool = await getPool();
            const result = await pool.request().query(`
                SELECT Id AS runId, Details, CreatedAt
                FROM ScheduledRuns
                ORDER BY StartTime DESC
            `);
            
            const logs = [];
            
            for (const row of result.recordset) {
                const details = parseDetailsArray(row.Details);
                const sellerData = details.find(d => d && d.sellerId === sellerId);
                if (sellerData) {
                    logs.push({
                        runId: row.runId,
                        createdAt: row.CreatedAt,
                        startTime: sellerData.startTime,
                        endTime: sellerData.endTime,
                        status: sellerData.status,
                        asinsCount: sellerData.asinsCount,
                        count: sellerData.count,
                        error: sellerData.error
                    });
                }
            }
            
            // Sort from newest to oldest based on startTime or createdAt
            logs.sort((a, b) => new Date(b.startTime || b.createdAt) - new Date(a.startTime || a.createdAt));

            res.json({
                success: true,
                data: logs
            });
        } catch (err) {
            console.error(`❌ Failed to get seller logs for ${sellerId}:`, err.message);
            res.status(500).json({
                success: false,
                message: 'Failed to fetch seller logs',
            });
        }
    }
}

module.exports = new ScheduledRunController();
