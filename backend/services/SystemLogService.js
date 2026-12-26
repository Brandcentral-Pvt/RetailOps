const { sql, getPool, generateId } = require('../database/db');
const asyncLocalStorage = require('../utils/asyncStorage');

const VALID_SEVERITIES = new Set(['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);

function inferSeverity(type, explicitSeverity) {
    if (explicitSeverity) {
        const upper = String(explicitSeverity).toUpperCase();
        if (VALID_SEVERITIES.has(upper)) return upper;
    }
    const upperType = String(type || '').toUpperCase();
    if (upperType === 'SYSTEM_ERROR' || upperType === 'CRITICAL') return 'HIGH';
    if (upperType === 'AUTH_FAILURE' || upperType === 'DELETE' || upperType === 'TARGET_DELETE') return 'MEDIUM';
    return 'INFO';
}

class SystemLogService {
    async log({ type, severity, entityType, entityId, entityTitle, user, description, metadata }) {
        try {
            const store = asyncLocalStorage.getStore();
            if (store) {
                store.logged = true;
            }
            const pool = await getPool();
            const id = generateId();
            const userId = user?.Id || user?._id || user;
            const resolvedSeverity = inferSeverity(type, severity);

            await pool.request()
                .input('Id', sql.VarChar, id)
                .input('Type', sql.NVarChar, type)
                .input('Severity', sql.NVarChar, resolvedSeverity)
                .input('EntityType', sql.NVarChar, entityType)
                .input('EntityId', sql.VarChar, entityId)
                .input('EntityTitle', sql.NVarChar, entityTitle)
                .input('UserId', sql.VarChar, userId)
                .input('Description', sql.NVarChar, description)
                .input('Metadata', sql.NVarChar, metadata ? JSON.stringify(metadata) : null)
                .query(`
                    INSERT INTO SystemLogs (Id, Type, Severity, EntityType, EntityId, EntityTitle, UserId, Description, Metadata, CreatedAt)
                    VALUES (@Id, @Type, @Severity, @EntityType, @EntityId, @EntityTitle, @UserId, @Description, @Metadata, dbo.GetEnvDate())
                `);

            // Emit log event through SocketService in real-time
            try {
                const SocketService = require('./socketService');
                const io = SocketService.getIo();
                if (io) {
                    // Invalidation only: raw audit entries contain cross-seller
                    // data and cannot be broadcast to arbitrary socket clients.
                    io.emit('system_log_changed');
                }
            } catch (err) {
                console.warn('[SystemLogService] Failed to emit socket event:', err.message);
            }

            return { Id: id };
        } catch (error) {
            console.error('[SystemLogService] Failed to create log:', error);
        }
    }

    async getLogs(filter = {}, limit = 100) {
        try {
            const rawLimit = Number.parseInt(limit, 10);
            const safeLimit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 500) : 100;
            const pool = await getPool();
            const result = await pool.request()
                .input('limit', sql.Int, safeLimit)
                .query(`
                    SELECT TOP (@limit) l.*, u.FirstName, u.LastName, u.Email,
                           s.Name as SellerName
                    FROM SystemLogs l
                    LEFT JOIN Users u ON l.UserId = u.Id
                    LEFT JOIN Sellers s ON l.EntityId = s.Id AND l.EntityType = 'SELLER'
                    ORDER BY l.CreatedAt DESC
                `);

            return result.recordset.map(log => ({
                ...log,
                // Use SellerName if EntityTitle is empty and EntityType is SELLER
                EntityTitle: log.EntityTitle || (log.EntityType === 'SELLER' ? log.SellerName : null) || log.EntityTitle,
                user: {
                    Id: log.UserId,
                    firstName: log.FirstName,
                    lastName: log.LastName,
                    email: log.Email
                }
            }));
        } catch (error) {
            console.error('[SystemLogService] Failed to fetch logs:', error);
            return [];
        }
    }
}

module.exports = new SystemLogService();
