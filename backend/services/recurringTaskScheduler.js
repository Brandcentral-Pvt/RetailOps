const cron = require('node-cron');
const { sql, getPool, generateId, withTransaction } = require('../database/db');
const taskRuntimeControl = require('./taskRuntimeControl');
const OBJECTIVE_LINKS = ['GoalId', 'ObjectiveId', 'KeyResultId'];
const isObjectiveAction = action => OBJECTIVE_LINKS.some(key => action[key] != null);
const passwordExpiryNotificationService = require('./passwordExpiryNotificationService');

class RecurringTaskScheduler {
    constructor() {
        this.job = null;
        this.jobs = [];
        this.objectiveOnly = false;
    }

    start({objectiveOnly=false}={}) {
        this.objectiveOnly=objectiveOnly;
        const cronOptions = { scheduled: true, timezone: process.env.AUTOMATION_TIMEZONE || 'Asia/Kolkata' };
        // Run every hour to check for recurring tasks
        this.job = cron.schedule('0 * * * *', async () => {
            try {
                await this.processRecurringTasks();
                await this.checkAndNotifyOverdueTasks();
            } catch (err) {
                console.error('Recurring task cycle failed:', err.message);
            }
        }, cronOptions);

        // Run daily at 9 AM to check for expiring passwords
        const passwordJob = cron.schedule('0 9 * * *', async () => {
            try {
                console.log('[PasswordExpiry] Running scheduled password expiry check...');
                await passwordExpiryNotificationService.checkAndNotifyExpiringPasswords();
            } catch (err) {
                console.error('[PasswordExpiry] Scheduled check failed:', err.message);
            }
        }, cronOptions);

        // Run Keepa Seller ASIN auto-discovery every 12 hours
        const keepaJob = cron.schedule('0 */12 * * *', async () => {
            console.log('[Keepa] Running scheduled seller ASIN sync...');
            try {
                if (!process.env.KEEPA_API_KEY) {
                    console.log('[Keepa] Skipping: KEEPA_API_KEY not set');
                    return;
                }
                const { syncSellerFromKeepaInternal } = require('../controllers/sellerAsinTrackerController');
                const pool = await getPool();
                const sellersResult = await pool.request().query("SELECT * FROM Sellers WHERE IsActive = 1");
                const sellers = sellersResult.recordset;

                for (const seller of sellers) {
                    try {
                        const r = await syncSellerFromKeepaInternal(seller);
                        if (r.added > 0) {
                            console.log(`[Keepa] ${seller.Name}: +${r.added} new ASINs auto-added`);
                        }
                    } catch (e) {
                        console.error(`[Keepa] Failed for ${seller.Name}:`, e.message);
                    }
                }
                console.log('[Keepa] Scheduled sync complete');
            } catch (err) {
                console.error('[Keepa] Scheduled sync error:', err.message);
            }
        }, cronOptions);

        this.jobs = [this.job, passwordJob, keepaJob];
        console.log('Recurring task scheduler started');
    }

    stop() {
        for (const job of this.jobs) {
            try { job?.stop(); } catch { /* ignore */ }
        }
        this.jobs = [];
        this.job = null;
        console.log('Recurring task scheduler stopped');
    }

    async processRecurringTasks() {
        const summary = { created: 0, skipped: 0, blocked: 0, failed: 0 };
        const now = new Date();
        const pool = await getPool();
        const result = await pool.request().query(`SELECT * FROM Actions WHERE Status = 'COMPLETED'`);
        // Shared Objective recurrence remains active. Never clone standalone
        // Actions after retirement, including a candidate reclassified in SQL.
        for (const candidate of result.recordset) {
            if(this.objectiveOnly&&!isObjectiveAction(candidate)){summary.skipped++;continue;}
            try {
                const hint = JSON.parse(candidate.Recurring || '{}');
                if (!hint.enabled || !hint.nextOccurrence || new Date(hint.nextOccurrence) > now) continue;
                const clone = async (tx) => {
                    const rows = await tx.request().input('id', sql.VarChar, candidate.Id)
                        .query("SELECT * FROM Actions WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id AND Status = 'COMPLETED'");
                    const action = rows.recordset[0];
                    if (!action||this.objectiveOnly&&!isObjectiveAction(action)) return false;
                    const recurring = JSON.parse(action.Recurring || '{}');
                    if (!recurring.enabled || !recurring.nextOccurrence || !Number.isFinite(new Date(recurring.nextOccurrence).valueOf()) || new Date(recurring.nextOccurrence) > now) return false;
                    if (!isObjectiveAction(action)) { await require('./legacyTaskAdmission').assertAllowed(tx); await taskRuntimeControl.assertAllowed('admit', { transaction: tx, force: true }); }
                    const newId = generateId();
                    const nextOccurrence = this.calculateNextOccurrence(recurring);
                    const timeTracking = JSON.parse(action.TimeTracking || '{}');
                    const newRecurring = JSON.stringify({ ...recurring, parentActionId: action.Id, nextOccurrence });
                    const request = tx.request()
                        .input('Id', sql.VarChar, newId).input('Title', sql.NVarChar, action.Title)
                        .input('Description', sql.NVarChar, action.Description).input('Type', sql.NVarChar, action.Type)
                        .input('Priority', sql.NVarChar, action.Priority).input('Status', sql.NVarChar, 'PENDING')
                        .input('Asins', sql.NVarChar, action.Asins).input('SellerId', sql.VarChar, action.SellerId)
                        .input('AssignedTo', sql.VarChar, action.AssignedTo).input('CreatedBy', sql.VarChar, action.CreatedBy)
                        .input('TimeTracking', sql.NVarChar, JSON.stringify({ timeLimit: timeTracking.timeLimit }))
                        .input('Recurring', sql.NVarChar, newRecurring)
                        .input('AutoGenerated', sql.NVarChar, JSON.stringify({ isAuto: true, source: 'RECURRING', confidence: 100 }));
                    // Actions also belongs to Objectives. Preserve whichever link
                    // columns this deployment has instead of creating an orphan
                    // clone that would be misclassified as a standalone task.
                    const linkColumns = OBJECTIVE_LINKS.filter(key => Object.prototype.hasOwnProperty.call(action, key));
                    for (const key of linkColumns) request.input(key, sql.VarChar, action[key]);
                    const columns = linkColumns.map(key => `, ${key}`).join('');
                    const values = linkColumns.map(key => `, @${key}`).join('');
                    await request.query(`INSERT INTO Actions
                        (Id, Title, Description, Type, Priority, Status, Asins, SellerId, AssignedTo, CreatedBy, TimeTracking, Recurring, AutoGenerated${columns}, CreatedAt, UpdatedAt)
                        VALUES (@Id, @Title, @Description, @Type, @Priority, @Status, @Asins, @SellerId, @AssignedTo, @CreatedBy, @TimeTracking, @Recurring, @AutoGenerated${values}, dbo.GetEnvDate(), dbo.GetEnvDate())`);
                    await tx.request().input('id', sql.VarChar, action.Id)
                        .input('recurring', sql.NVarChar, JSON.stringify({ ...recurring, nextOccurrence }))
                        .query('UPDATE Actions SET Recurring = @recurring, UpdatedAt = dbo.GetEnvDate() WHERE Id = @id');
                    return true;
                };
                const created = isObjectiveAction(candidate)
                    ? await withTransaction(clone)
                    : await taskRuntimeControl.withControl('admit', clone, { force: true });
                if (created) summary.created++; else summary.skipped++;
            } catch (err) {
                if (taskRuntimeControl.isControlError(err)) {
                    summary.blocked++;
                    console.info('Recurring task blocked by runtime control', { actionId: candidate.Id, code: taskRuntimeControl.normalizeError(err).code });
                } else {
                    summary.failed++;
                    console.error(`Failed to create recurring instance for action ${candidate.Id}:`, err.message);
                }
            }
        }
        return summary;
    }

    calculateNextOccurrence(recurring) {
        if (!recurring.enabled) return null;

        const base = recurring.nextOccurrence ? new Date(recurring.nextOccurrence) : new Date();
        const origin = Number.isFinite(base.getTime()) ? base : new Date();
        let nextDate = new Date(origin);

        switch (recurring.frequency) {
            case 'DAILY':
                nextDate.setDate(nextDate.getDate() + 1);
                break;

            case 'WEEKLY':
                if (Array.isArray(recurring.daysOfWeek) && recurring.daysOfWeek.length > 0) {
                    const currentDay = origin.getDay();
                    const sortedDays = [...recurring.daysOfWeek].sort((a, b) => a - b);

                    let nextDay = sortedDays.find(day => day > currentDay);
                    if (nextDay === undefined) {
                        nextDay = sortedDays[0];
                        nextDate.setDate(nextDate.getDate() + 7);
                    }

                    const daysToAdd = nextDay - currentDay;
                    nextDate.setDate(nextDate.getDate() + daysToAdd);
                } else {
                    nextDate.setDate(nextDate.getDate() + 7);
                }
                break;

            case 'MONTHLY': {
                const targetDay = origin.getDate();
                nextDate.setDate(1);
                nextDate.setMonth(nextDate.getMonth() + 1);
                const lastDay = new Date(nextDate.getFullYear(), nextDate.getMonth() + 1, 0).getDate();
                nextDate.setDate(Math.min(targetDay, lastDay));
                break;
            }
        }

        return nextDate;
    }

    async checkAndNotifyOverdueTasks() {
        const emailService = require('./emailService');
        const sendReminder = typeof emailService.sendOverdueReminder === 'function'
            ? (user, action) => emailService.sendOverdueReminder(user, action)
            : async (user, action) => {
                const safeTitle = String(action.Title || action.title || 'Overdue Task')
                    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                const safeName = String(user.firstName || 'Team member')
                    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                return emailService.send({
                    to: user.email,
                    subject: `Overdue Task Reminder: ${String(action.Title || action.title || 'Task').slice(0, 120)}`,
                    html: `<p>Hello ${safeName},</p><p>The task <strong>${safeTitle}</strong> is overdue and requires attention.</p>`,
                });
            };
        const pool = await getPool();
        const result = await pool.request().query(`
            SELECT a.*, u.FirstName, u.LastName, u.Email FROM Actions a
            LEFT JOIN Users u ON a.AssignedTo = u.Id
            WHERE a.Status != 'COMPLETED' AND a.DueDate <= dbo.GetEnvDate()
        `);
        const summary = { sent: 0, blocked: 0, failed: 0 };
        const candidates=this.objectiveOnly?result.recordset.filter(isObjectiveAction):result.recordset;
        // One scan keeps one task-delivery epoch. A cutover cannot revive the
        // remaining reminders in this scan, while Objective reminders remain
        // independent of Tasks control readiness.
        let taskToken,legacyToken;
        let taskControlError;
        if (candidates.some(action => action.Email && !isObjectiveAction(action))) {
            try {
                legacyToken = await require('./legacyTaskAdmission').assertDelivery();
                taskToken = await taskRuntimeControl.assertAllowed('deliver', { force: true });
            } catch (err) {
                if (!taskRuntimeControl.isControlError(err)) throw err;
                taskControlError = err;
            }
        }
        for (const action of candidates) {
            if (!action.Email) continue;
            try {
                if (!isObjectiveAction(action)) {
                    if (taskControlError) throw taskControlError;
                    await require('./legacyTaskAdmission').assertDelivery(null,{expectedEpoch:legacyToken.epoch});
                    await taskRuntimeControl.assertAllowed('deliver', { force: true, expectedEpoch: taskToken.epoch, requireEpoch: true });
                }
                // No database transaction spans the provider request. An
                // already-admitted attempt can finish after a later cutover.
                await sendReminder({ firstName: action.FirstName, lastName: action.LastName, email: action.Email }, action);
                summary.sent++;
            } catch (err) {
                if (taskRuntimeControl.isControlError(err)) {
                    summary.blocked++;
                    console.info('Task reminder blocked by runtime control', { actionId: action.Id, code: taskRuntimeControl.normalizeError(err).code });
                } else {
                    summary.failed++;
                    console.error(`Overdue reminder failed for action ${action.Id}:`, err.message);
                }
            }
        }
        return summary;
    }

    async triggerNow() {
        console.log('Manually triggering recurring task processing...');
        await this.processRecurringTasks();
    }
}

const scheduler = new RecurringTaskScheduler();
module.exports = scheduler;
