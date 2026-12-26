const { isGlobalUserRole } = require('../utils/roleUtils');
const { sql, getPool, generateId } = require('../database/db');
const { buildInClause } = require('../utils/sqlHelpers');
const { createNotification } = require('../controllers/notificationController');
const WebhookService = require('../services/WebhookService');

/**
 * Get alerts for current user
 */
exports.getAlerts = async (req, res) => {
    try {
        res.set?.('Cache-Control','private, no-store');
        const pool=await getPool();
        const scope=await require('../services/dashboardScope').resolveDashboardScope({pool,sql,user:req.user,sellerId:req.query?.sellerId,managerId:req.query?.managerId});
        if(scope.empty)return res.json({success:true,data:[]});
        const request=pool.request();
        const whereClause=scope.unrestricted?'WHERE 1=1':'WHERE a.SellerId IN ('+buildInClause(request,'alertSeller',scope.sellerIds)+')';

        const result = await request.query(`
            SELECT a.*, r.Name as RuleName, r.Type as RuleType,
                   asin.AsinCode, asin.Title as AsinTitle,
                   s.Name as SellerName
            FROM Alerts a
            LEFT JOIN AlertRules r ON a.RuleId = r.Id
            LEFT JOIN Asins asin ON a.AsinId = asin.Id AND a.SellerId=asin.SellerId
            LEFT JOIN Sellers s ON a.SellerId = s.Id
            ${whereClause}
            ORDER BY a.CreatedAt DESC
        `);

        const alerts = result.recordset.map(a => ({
            ...a,
            _id: a.Id,
            ruleId: a.RuleId,
            rule: a.RuleId ? { _id: a.RuleId, name: a.RuleName, type: a.RuleType } : null,
            asin: a.AsinId ? { _id: a.AsinId, asinCode: a.AsinCode, title: a.AsinTitle } : null,
            seller: a.SellerId ? { _id: a.SellerId, name: a.SellerName } : null,
            createdAt: a.CreatedAt,
            acknowledged: Boolean(a.Acknowledged),
            acknowledgedBy: a.AcknowledgedBy,
            acknowledgedAt: a.AcknowledgedAt
        }));

        res.json({ success: true, data: alerts });
    } catch (error) {
        console.error('Error fetching alerts:', error);
        const {AdsScopeError}=require('../services/adsCanonicalScope');
        res.status(error instanceof AdsScopeError?error.status:500).json({success:false,message:error instanceof AdsScopeError?error.message:'Alerts unavailable.'});
    }
};

function safeJsonParse(raw, fallback) {
    if (!raw) return fallback;
    if (typeof raw !== 'string') return raw;
    try { return JSON.parse(raw); } catch { return fallback; }
}

function getActorDisplayName(user) {
    const full = `${user?.FirstName || ''} ${user?.LastName || ''}`.trim();
    return full || user?.Email || user?.Id || user?._id || 'unknown';
}

function getAssignedSellerIds(user) {
    return (user?.assignedSellers || [])
        .map(s => String(s?._id || s?.id || s || '').trim())
        .filter(Boolean);
}

/**
 * Get alert rules
 */
exports.getAlertRules = async (req, res) => {
    try {
        const roleName = req.user?.role?.name || req.user?.role;
        const isGlobalUser = isGlobalUserRole(roleName);
        const pool = await getPool();

        const request = pool.request();
        let whereClause = '';
        if (!isGlobalUser) {
            const assignedSellerIds = getAssignedSellerIds(req.user);
            if (assignedSellerIds.length === 0) {
                return res.json({ success: true, data: [] });
            }
            const inClause = buildInClause(request, 'arSeller', assignedSellerIds);
            whereClause = `WHERE ar.SellerId IN (${inClause})`;
        }

        const result = await request.query(`
            SELECT ar.*, u.FirstName + ' ' + u.LastName as CreatedByName, s.Name as SellerName
            FROM AlertRules ar
            LEFT JOIN Users u ON ar.CreatedBy = u.Id
            LEFT JOIN Sellers s ON ar.SellerId = s.Id
            ${whereClause}
            ORDER BY ar.CreatedAt DESC
        `);

        const rules = result.recordset.map(r => ({
            ...r,
            _id: r.Id,
            creator: r.CreatedBy,
            createdAt: r.CreatedAt,
            updatedAt: r.UpdatedAt,
            condition: safeJsonParse(r.Condition, {}),
            actions: safeJsonParse(r.Actions, [])
        }));

        res.json({ success: true, data: rules });
    } catch (error) {
        console.error('Error fetching alert rules:', error.message);
        res.status(500).json({ success: false, message: 'Unable to load alert rules' });
    }
};

/**
 * Create alert rule
 */
exports.createAlertRule = async (req, res) => {
    try {
        const { name, type, condition, actions, sellerId } = req.body || {};
        if (!String(name || '').trim() || !String(type || '').trim()) {
            return res.status(400).json({ success: false, message: 'Rule name and type are required' });
        }
        const roleName = req.user?.role?.name || req.user?.role;
        const isGlobalUser = isGlobalUserRole(roleName);
        const cleanSellerId = sellerId ? String(sellerId).trim() : null;

        if (!isGlobalUser) {
            const assignedSellerIds = getAssignedSellerIds(req.user);
            if (!cleanSellerId || !assignedSellerIds.includes(cleanSellerId)) {
                return res.status(403).json({ success: false, message: 'Seller access denied' });
            }
        }

        const userId = req.user.Id || req.user._id;
        const pool = await getPool();
        const id = generateId();

        await pool.request()
            .input('Id', sql.VarChar, id)
            .input('Name', sql.NVarChar, String(name).trim())
            .input('Type', sql.NVarChar, String(type).trim())
            .input('Condition', sql.NVarChar, JSON.stringify(condition || {}))
            .input('Actions', sql.NVarChar, JSON.stringify(Array.isArray(actions) ? actions : []))
            .input('SellerId', sql.VarChar, cleanSellerId)
            .input('IsActive', sql.Bit, 1)
            .input('CreatedBy', sql.VarChar, userId)
            .query(`
                INSERT INTO AlertRules (Id, Name, Type, Condition, Actions, SellerId, IsActive, CreatedBy, CreatedAt, UpdatedAt)
                VALUES (@Id, @Name, @Type, @Condition, @Actions, @SellerId, @IsActive, @CreatedBy, dbo.GetEnvDate(), dbo.GetEnvDate())
            `);

        const result = await pool.request()
            .input('id', sql.VarChar, id)
            .query("SELECT * FROM AlertRules WHERE Id = @id");

        const rule = result.recordset[0];
        res.status(201).json({
            success: true,
            data: {
                ...rule,
                _id: rule.Id,
                condition: safeJsonParse(rule.Condition, {}),
                actions: safeJsonParse(rule.Actions, []),
                createdAt: rule.CreatedAt,
                updatedAt: rule.UpdatedAt,
            }
        });
    } catch (error) {
        console.error('Error creating alert rule:', error.message);
        res.status(500).json({ success: false, message: 'Unable to create alert rule' });
    }
};

/**
 * Update alert rule
 */
exports.updateAlertRule = async (req, res) => {
    try {
        const { id } = req.params;
        const { name, type, condition, actions, sellerId, isActive } = req.body || {};
        const roleName = req.user?.role?.name || req.user?.role;
        const isGlobalUser = isGlobalUserRole(roleName);
        const pool = await getPool();

        const existingRes = await pool.request()
            .input('id', sql.VarChar, id)
            .query('SELECT Id, SellerId FROM AlertRules WHERE Id = @id');
        const existing = existingRes.recordset[0];
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Rule not found' });
        }

        if (!isGlobalUser) {
            const assignedSellerIds = getAssignedSellerIds(req.user);
            if (!existing.SellerId || !assignedSellerIds.includes(String(existing.SellerId))) {
                return res.status(403).json({ success: false, message: 'Unauthorized to update this rule' });
            }
            if (sellerId !== undefined && (!sellerId || !assignedSellerIds.includes(String(sellerId)))) {
                return res.status(403).json({ success: false, message: 'Seller access denied' });
            }
        }

        const updates = [];
        const request = pool.request();
        let idx = 0;

        if (name !== undefined) { updates.push(`Name = @p${idx++}`); request.input(`p${idx-1}`, sql.NVarChar, String(name).trim()); }
        if (type !== undefined) { updates.push(`Type = @p${idx++}`); request.input(`p${idx-1}`, sql.NVarChar, String(type).trim()); }
        if (condition !== undefined) { updates.push(`Condition = @p${idx++}`); request.input(`p${idx-1}`, sql.NVarChar, JSON.stringify(condition)); }
        if (actions !== undefined) { updates.push(`Actions = @p${idx++}`); request.input(`p${idx-1}`, sql.NVarChar, JSON.stringify(Array.isArray(actions) ? actions : [])); }
        if (sellerId !== undefined) { updates.push(`SellerId = @p${idx++}`); request.input(`p${idx-1}`, sql.VarChar, sellerId || null); }
        if (isActive !== undefined) { updates.push(`IsActive = @p${idx++}`); request.input(`p${idx-1}`, sql.Bit, isActive ? 1 : 0); }

        if (updates.length === 0) return res.status(400).json({ success: false, message: 'No updates' });

        updates.push('UpdatedAt = dbo.GetEnvDate()');
        request.input('id', sql.VarChar, id);
        const result = await request.query(`
            UPDATE AlertRules SET ${updates.join(', ')} WHERE Id = @id;
            SELECT * FROM AlertRules WHERE Id = @id;
        `);

        const records = result.recordsets && result.recordsets.length > 1 
            ? result.recordsets[1] 
            : result.recordset;

        const rule = records && records[0];
        if (!rule) {
            return res.status(404).json({ success: false, message: 'Rule not found' });
        }

        res.json({
            success: true,
            data: {
                ...rule,
                _id: rule.Id,
                condition: safeJsonParse(rule.Condition, {}),
                actions: safeJsonParse(rule.Actions, []),
            },
        });
    } catch (error) {
        console.error('Error updating alert rule:', error.message);
        res.status(500).json({ success: false, message: 'Unable to update alert rule' });
    }
};

/**
 * Delete alert rule
 */
exports.deleteAlertRule = async (req, res) => {
    try {
        const { id } = req.params;
        const roleName = req.user?.role?.name || req.user?.role;
        const isGlobalUser = isGlobalUserRole(roleName);
        const pool = await getPool();

        const existingRes = await pool.request()
            .input('id', sql.VarChar, id)
            .query('SELECT Id, SellerId FROM AlertRules WHERE Id = @id');
        const existing = existingRes.recordset[0];
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Rule not found' });
        }
        if (!isGlobalUser) {
            const assignedSellerIds = getAssignedSellerIds(req.user);
            if (!existing.SellerId || !assignedSellerIds.includes(String(existing.SellerId))) {
                return res.status(403).json({ success: false, message: 'Unauthorized to delete this rule' });
            }
        }

        await pool.request()
            .input('id', sql.VarChar, id)
            .query("DELETE FROM AlertRules WHERE Id = @id");

        res.json({ success: true, message: 'Alert rule deleted successfully' });
    } catch (error) {
        console.error('Error deleting alert rule:', error.message);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

/**
 * Acknowledge alert
 */
exports.acknowledgeAlert = async (req, res) => {
    try {
        const { id } = req.params;
        const pool = await getPool();

        // Check if alert belongs to user's sellers (if not global)
        const roleName = req.user.role?.name || req.user.role;
        const isGlobalUser = isGlobalUserRole(roleName);

        if (!isGlobalUser) {
            const alertResult = await pool.request()
                .input('id', sql.VarChar, id)
                .query("SELECT SellerId FROM Alerts WHERE Id = @id");

            if (alertResult.recordset.length === 0) {
                return res.status(404).json({ success: false, message: 'Alert not found', error: 'Alert not found' });
            }

            const sellerId = alertResult.recordset[0].SellerId;
            const assignedSellers = getAssignedSellerIds(req.user);
            if (!assignedSellers.includes(String(sellerId))) {
                return res.status(403).json({ success: false, message: 'Unauthorized to acknowledge this alert', error: 'Unauthorized to acknowledge this alert' });
            }
        }

        // Ignore client-supplied acknowledgedBy to prevent audit-trail spoofing.
        const actor = getActorDisplayName(req.user);
        const result = await pool.request()
            .input('id', sql.VarChar, id)
            .input('ackBy', sql.NVarChar, actor)
            .query(`
                UPDATE Alerts 
                SET Acknowledged = 1, AcknowledgedBy = @ackBy, AcknowledgedAt = dbo.GetEnvDate()
                WHERE Id = @id
            `);

        if (result.rowsAffected && result.rowsAffected[0] === 0) {
            return res.status(404).json({ success: false, message: 'Alert not found' });
        }

        res.json({ success: true, message: 'Alert acknowledged' });
    } catch (error) {
        console.error('Error acknowledging alert:', error.message);
        res.status(500).json({ success: false, message: 'Unable to acknowledge alert' });
    }
};

/**
 * Acknowledge all alerts
 */
exports.acknowledgeAllAlerts = async (req, res) => {
    try {
        const roleName = req.user.role?.name || req.user.role;
        const isGlobalUser = isGlobalUserRole(roleName);
        const pool = await getPool();

        let updateSql = "UPDATE Alerts SET Acknowledged = 1, AcknowledgedBy = @ackBy, AcknowledgedAt = dbo.GetEnvDate() WHERE Acknowledged = 0";
        const request = pool.request().input('ackBy', sql.NVarChar, getActorDisplayName(req.user));

        if (!isGlobalUser) {
            const assignedSellerIds = getAssignedSellerIds(req.user);
            if (assignedSellerIds.length === 0) return res.json({ success: true, count: 0 });
            const inClause = buildInClause(request, 'ackSeller', assignedSellerIds);
            updateSql += ` AND SellerId IN (${inClause})`;
        }

        const result = await request.query(updateSql);
        const count = result.rowsAffected[0];

        res.json({ success: true, count });
    } catch (error) {
        console.error('Error acknowledging all alerts:', error.message);
        res.status(500).json({ success: false, message: 'Unable to acknowledge alerts' });
    }
};

/**
 * Get unread alert count
 */
exports.getUnreadAlertCount = async (req, res) => {
    try {
        const roleName = req.user.role?.name || req.user.role;
        const isGlobalUser = isGlobalUserRole(roleName);
        const pool = await getPool();

        let whereClause = 'WHERE Acknowledged = 0';
        const request = pool.request();

        if (!isGlobalUser) {
            const assignedSellerIds = getAssignedSellerIds(req.user);
            if (assignedSellerIds.length === 0) return res.json({ success: true, count: 0 });
            const inClause = buildInClause(request, 'unreadSeller', assignedSellerIds);
            whereClause += ` AND SellerId IN (${inClause})`;
        }

        const result = await request.query(`SELECT COUNT(*) as count FROM Alerts ${whereClause}`);
        res.json({ success: true, count: result.recordset[0].count });
    } catch (error) {
        console.error('Error fetching unread alert count:', error.message);
        res.status(500).json({ success: false, message: 'Unable to load alert count' });
    }
};

/**
 * Create an alert (internal use)
 */
exports.createAlert = async (alertData) => {
    try {
        const pool = await getPool();
        const id = generateId();

        await pool.request()
            .input('Id', sql.VarChar, id)
            .input('SellerId', sql.VarChar, alertData.sellerId)
            .input('AsinId', sql.VarChar, alertData.asinId || null)
            .input('Type', sql.NVarChar, alertData.type)
            .input('Severity', sql.NVarChar, alertData.severity || 'MEDIUM')
            .input('Title', sql.NVarChar, alertData.title)
            .input('Message', sql.NVarChar, alertData.message)
            .input('RuleId', sql.VarChar, alertData.ruleId || null)
            .query(`
                INSERT INTO Alerts (Id, SellerId, AsinId, Type, Severity, Title, Message, RuleId, CreatedAt)
                VALUES (@Id, @SellerId, @AsinId, @Type, @Severity, @Title, @Message, @RuleId, dbo.GetEnvDate())
            `);

        // Notify users?
        if (alertData.recipients) {
            for (const recipientId of alertData.recipients) {
                await createNotification(
                    recipientId,
                    'ALERT',
                    'Alert',
                    id,
                    `Alert: ${alertData.title}`
                );
            }
        }

        // Fire Pabbly webhook
        const eventKey = alertData.severity === 'HIGH' || alertData.severity === 'CRITICAL'
            ? 'alert.critical'
            : 'alert.triggered';
        WebhookService.fire(eventKey, {
            id,
            title: alertData.title,
            message: alertData.message,
            type: alertData.type,
            severity: alertData.severity || 'MEDIUM',
            sellerId: alertData.sellerId,
            asinId: alertData.asinId || null,
            ruleId: alertData.ruleId || null,
            dashboardUrl: `${process.env.FRONTEND_URL || 'https://data.brandcentral.in'}/alerts`,
        });

        return { id, ...alertData };
    } catch (error) {
        console.error('Error creating alert:', error.message);
        throw error;
    }
};

// Stub for rule execution functions (would need ruleExecutionController conversion)
exports.executeRule = async (req, res) => res.json({ success: true, message: 'Not implemented' });
exports.executeAllRules = async (req, res) => res.json({ success: true, message: 'Not implemented' });
exports.toggleAlertRule = async (req, res) => res.json({ success: true, message: 'Not implemented' });
exports.getAlertRuleById = async (req, res) => res.json({ success: true, message: 'Not implemented' });
