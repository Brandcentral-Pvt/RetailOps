const { sql, getPool } = require('../database/db');

/**
 * Get all settings (SQL Version)
 */
exports.getSettings = async (req, res) => {
    try {
        const { group } = req.query;
        let whereClause = 'WHERE 1=1';
        const request = (await getPool()).request();

        if (group) {
            whereClause += " AND [Key] LIKE @groupPattern";
            request.input('groupPattern', sql.NVarChar, `${group}%`);
        }

        const result = await request.query(`
            SELECT * FROM SystemSettings ${whereClause} ORDER BY [Key]
        `);

        const settingsMap = {};
        result.recordset.forEach(s => {
            settingsMap[s.Key] = s.Value;
        });

        res.json({ success: true, data: settingsMap });
    } catch (error) {
        console.error('Get settings error:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

/**
 * Get setting by key
 */
exports.getSettingByKey = async (req, res) => {
    try {
        const { key } = req.params;
        

        const pool = await getPool();
        const result = await pool.request()
            .input('key', sql.NVarChar, key)
            .query("SELECT * FROM SystemSettings WHERE [Key] = @key");

        if (result.recordset.length === 0) {
            if (['AUTOMATION_AMAZON_ENABLED', 'AUTOMATION_AJIO_ENABLED'].includes(key)) {
                return res.json({success: true, data: {Key: key, Value: 'false'}});
            }
            return res.status(404).json({ success: false, message: 'Setting not found' });
        }

        res.json({ success: true, data: result.recordset[0] });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

/**
 * Update settings (upsert)
 */
exports.updateSettings = async (req, res) => {
    try {
        const { settings, group } = req.body;
        if (!settings || typeof settings !== 'object') {
            return res.status(400).json({ success: false, message: 'Invalid settings data' });
        }

        const pool = await getPool();
        const userId = req.user?.Id || req.user?._id;

        for (const [key, value] of Object.entries(settings)) {
            await pool.request()
                .input('key', sql.NVarChar, key)
                .input('val', sql.NVarChar, String(value))
                .input('desc', sql.NVarChar, `${group || 'general'}.${key}`)
                .input('updatedBy', sql.VarChar, userId || null)
                .query(`
                    MERGE SystemSettings AS target
                    USING (SELECT @key AS [Key]) AS source
                    ON target.[Key] = source.[Key]
                    WHEN MATCHED THEN
                        UPDATE SET Value = @val, UpdatedBy = @updatedBy, UpdatedAt = dbo.GetEnvDate()
                    WHEN NOT MATCHED THEN
                        INSERT ([Key], Value, Description, UpdatedBy, CreatedAt, UpdatedAt)
                        VALUES (@key, @val, @desc, @updatedBy, dbo.GetEnvDate(), dbo.GetEnvDate());
                `);
        }

        // Dynamically trigger rescheduling if any schedule setting was updated
        const SCHEDULE_KEYS = new Set([
            'AUTOMATION_SCHEDULE_TIME',
            'AUTOMATION_AJIO_SCHEDULE_TIME',
            'AUTOMATION_AMAZON_ENABLED',
            'AUTOMATION_AJIO_ENABLED',
            'AUTOMATION_TIMEZONE',
            'LIVE_SYNC_ENABLED',
            'LIVE_SYNC_SCHEDULE_TIME',
            'LIVE_SYNC_CONCURRENCY',
        ]);
        if (Object.keys(settings).some(k => SCHEDULE_KEYS.has(k))) {
            const isPrimaryWorker = process.env.NODE_APP_INSTANCE === undefined || process.env.NODE_APP_INSTANCE === '0';
            if (isPrimaryWorker) {
                try {
                    const SchedulerService = require('../services/schedulerService');
                    // Use a non-blocking background invocation so response returns immediately
                    SchedulerService.reschedule().catch(err => {
                        console.error('❌ Error during background dynamic rescheduling:', err.message);
                    });
                } catch (schedErr) {
                    console.error('❌ Scheduler reschedule import failed:', schedErr.message);
                }
            }
        }

        res.json({ success: true, message: 'Settings updated successfully' });
    } catch (error) {
        console.error('Update settings error:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

exports.testEmail = async (req, res) => {
    try {
        const to = String(req.body?.to || req.user?.Email || req.user?.email || '').trim();
        if (!to || !EMAIL_RE.test(to)) {
            return res.status(400).json({ success: false, message: 'A valid recipient email address is required.' });
        }
        const emailService = require('../services/emailService');
        const safeActor = escapeHtml(req.user?.Email || req.user?.email || 'Administrator');
        const result = await emailService.send({
            to,
            subject: 'RetailOps SMTP Test Email',
            html: `<div style="font-family:Arial,sans-serif;max-width:560px"><h3>SMTP Test Successful</h3><p>This test message was sent from RetailOps System Settings by ${safeActor}.</p><p style="color:#64748b;font-size:12px">Timestamp: ${new Date().toISOString()}</p></div>`,
        });
        res.json({ success: true, message: 'Test email dispatched successfully.', data: { messageId: result?.messageId, to } });
    } catch (error) {
        console.error('Test email error:', error.message);
        res.status(502).json({ success: false, message: 'Failed to send test email. Verify SMTP environment configuration.' });
    }
};

/**
 * Get scheduler config (schedule time + automation flag) from DB/Environment
 * GET /api/settings/schedule-config
 */
exports.getScheduleConfig = async (req, res) => {
    try {
        const pool = await getPool();
        const settingsResult = await pool.request().query("SELECT [Key], Value FROM SystemSettings WHERE [Key] IN ('AUTOMATION_SCHEDULE_TIME', 'AUTOMATION_AJIO_SCHEDULE_TIME', 'AUTOMATION_AMAZON_ENABLED', 'AUTOMATION_AJIO_ENABLED')");
        
        const settingsMap = {};
        settingsResult.recordset.forEach(s => {
            settingsMap[s.Key] = s.Value;
        });

        const scheduleTime = settingsMap['AUTOMATION_SCHEDULE_TIME'] || '00:00';
        const ajioScheduleTime = settingsMap['AUTOMATION_AJIO_SCHEDULE_TIME'] || '00:00';
        
        const amazonAutomationEnabled = settingsMap['AUTOMATION_AMAZON_ENABLED'] !== undefined 
            ? settingsMap['AUTOMATION_AMAZON_ENABLED'] === 'true'
            : false;
            
        const ajioAutomationEnabled = settingsMap['AUTOMATION_AJIO_ENABLED'] !== undefined 
            ? settingsMap['AUTOMATION_AJIO_ENABLED'] === 'true'
            : false;

        res.json({
            success: true,
            data: {
                scheduleTime,
                ajioScheduleTime,
                amazonAutomationEnabled,
                ajioAutomationEnabled
            }
        });
    } catch (error) {
        console.error('Error in getScheduleConfig:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};
