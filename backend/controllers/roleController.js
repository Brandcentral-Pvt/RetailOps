const { sql, getPool, generateId } = require('../database/db');
const { ADS_PERMISSIONS } = require('../database/adsPermissions');
const SystemLogService = require('../services/SystemLogService');
const { isReservedRoleKey, hasWildcardActor, assertPermissionCeiling } = require('../utils/roleUtils');

const auditRoleChange = (type, actor, role, description) => {
  try {
    void SystemLogService.log({
      type,
      entityType: 'ROLE',
      entityId: role?.id || role?.Id || role?.name || role?.Name,
      entityTitle: role?.displayName || role?.DisplayName || role?.name || role?.Name,
      user: actor?.Id || actor?.id || actor?._id || actor,
      description,
    });
  } catch (error) {
    console.warn('[roleController] audit log failed:', error.message);
  }
};

exports.getRoles = async (req, res) => {
  try {
    const rawPage = Number.parseInt(req.query.page, 10);
    const rawLimit = Number.parseInt(req.query.limit, 10);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(200, rawLimit) : 20;
    const offset = (page - 1) * limit;
    const { search, isActive } = req.query;
    const pool = await getPool();

    const whereClauses = [];
    const bindFilters = request => {
      if (search) {
        request.input('search', sql.NVarChar, `%${search}%`);
      }
      if (isActive !== undefined) {
        request.input('isActive', sql.Bit, isActive === 'true' ? 1 : 0);
      }
      return request;
    };
    if (search) whereClauses.push('(Name LIKE @search OR DisplayName LIKE @search)');
    if (isActive !== undefined) whereClauses.push('IsActive = @isActive');

    const whereSql = whereClauses.length > 0 ? 'WHERE ' + whereClauses.join(' AND ') : '';

    const rolesResult = await bindFilters(pool.request())
      .input('offset', sql.Int, offset)
      .input('limit', sql.Int, limit)
      .query(`
        SELECT * FROM Roles
        ${whereSql}
        ORDER BY Level DESC
        OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
      `);

    const totalResult = await bindFilters(pool.request())
      .query(`SELECT COUNT(*) as Total FROM Roles ${whereSql}`);
    const total = totalResult.recordset[0].Total;

    const roles = rolesResult.recordset;
    const permsByRole = {};
    const userCountsByRole = {};

    if (roles.length > 0) {
      const permReq = pool.request();
      const countReq = pool.request();
      const roleIds = roles.map((r, i) => {
        permReq.input(`roleId${i}`, sql.VarChar, r.Id);
        countReq.input(`roleId${i}`, sql.VarChar, r.Id);
        return `@roleId${i}`;
      });
      const inList = roleIds.join(',');
      const allPermsResult = await permReq
        .query(`SELECT P.*, RP.RoleId
                FROM Permissions P
                JOIN RolePermissions RP ON P.Id = RP.PermissionId
                WHERE RP.RoleId IN (${inList})`);

      allPermsResult.recordset.forEach(p => {
        if (!permsByRole[p.RoleId]) permsByRole[p.RoleId] = [];
        permsByRole[p.RoleId].push(p);
      });

      const userCountsResult = await countReq
        .query(`SELECT RoleId,
                       COUNT(*) AS UserCount,
                       SUM(CASE WHEN IsActive = 1 THEN 1 ELSE 0 END) AS ActiveUserCount
                FROM Users
                WHERE RoleId IN (${inList})
                GROUP BY RoleId`);

      userCountsResult.recordset.forEach(row => {
        userCountsByRole[row.RoleId] = {
          userCount: Number(row.UserCount) || 0,
          activeUserCount: Number(row.ActiveUserCount) || 0,
        };
      });
    }

    const enrichedRoles = roles.map(role => {
      const counts = userCountsByRole[role.Id] || { userCount: 0, activeUserCount: 0 };
      return {
        _id: role.Id,
        id: role.Id,
        name: role.Name,
        displayName: role.DisplayName,
        description: role.Description,
        level: role.Level || 0,
        color: role.Color || '#4F46E5',
        isSystem: role.IsSystem === 1 || role.IsSystem === true,
        isActive: role.IsActive === 1 || role.IsActive === true,
        userCount: counts.userCount,
        activeUserCount: counts.activeUserCount,
        createdAt: role.CreatedAt,
        updatedAt: role.UpdatedAt,
        permissions: (permsByRole[role.Id] || []).map(p => ({
          _id: p.Id,
          id: p.Id,
          name: p.Name,
          displayName: p.DisplayName,
          description: p.Description,
          category: p.Category,
          action: p.Action
        }))
      };
    });

    res.json({
      success: true,
      data: {
        roles: enrichedRoles,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit),
        },
      },
    });
  } catch (error) {
    console.error('[roleController] getRoles error:', error.message);
    res.status(500).json({ success: false, message: 'Unable to load roles' });
  }
};

exports.getRole = async (req, res) => {
  try {
    const { id } = req.params;
    const pool = await getPool();

    const result = await pool.request().input('id', sql.VarChar, id).query('SELECT * FROM Roles WHERE Id = @id');
    if (result.recordset.length === 0) return res.status(404).json({ success: false, message: 'Role not found' });
    
    const role = result.recordset[0];
    const perms = await pool.request()
      .input('roleId', sql.VarChar, id)
      .query('SELECT P.* FROM Permissions P JOIN RolePermissions RP ON P.Id = RP.PermissionId WHERE RP.RoleId = @roleId');
    const countRes = await pool.request()
      .input('roleId', sql.VarChar, id)
      .query('SELECT COUNT(*) AS UserCount, SUM(CASE WHEN IsActive = 1 THEN 1 ELSE 0 END) AS ActiveUserCount FROM Users WHERE RoleId = @roleId');
    const counts = countRes.recordset[0] || {};

    res.json({
      success: true,
      data: {
        _id: role.Id,
        id: role.Id,
        name: role.Name,
        displayName: role.DisplayName,
        description: role.Description,
        level: role.Level || 0,
        color: role.Color || '#4F46E5',
        isSystem: role.IsSystem === 1 || role.IsSystem === true,
        isActive: role.IsActive === 1 || role.IsActive === true,
        userCount: Number(counts.UserCount) || 0,
        activeUserCount: Number(counts.ActiveUserCount) || 0,
        createdAt: role.CreatedAt,
        updatedAt: role.UpdatedAt,
        permissions: perms.recordset.map(p => ({
          _id: p.Id,
          id: p.Id,
          name: p.Name,
          displayName: p.DisplayName,
          description: p.Description,
          category: p.Category,
          action: p.Action
        }))
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.createRole = async (req, res) => {
  try {
    const { name, displayName, description, permissions, level, color } = req.body || {};
    if (!String(name || '').trim()) {
      return res.status(400).json({ success: false, message: 'Role name is required' });
    }
    const cleanName = String(name).trim();
    if (cleanName.length > 100 || /[\u0000-\u001f]/.test(cleanName)) {
      return res.status(400).json({ success: false, message: 'Invalid role key' });
    }
    if (isReservedRoleKey(cleanName)) {
      return res.status(400).json({ success: false, message: 'Role key is reserved by a system role or alias' });
    }
    const pool = await getPool();

    const ceilingError = await assertPermissionCeiling(req.user, permissions, pool);
    if (ceilingError) return res.status(ceilingError.status).json({ success: false, message: ceilingError.message });

    const existing = await pool.request().input('name', sql.NVarChar, cleanName).query('SELECT Id FROM Roles WHERE Name = @name');
    if (existing.recordset.length > 0) return res.status(400).json({ success: false, message: 'Role exists' });

    const roleId = generateId();
    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      await transaction.request()
        .input('id', sql.VarChar, roleId)
        .input('name', sql.NVarChar, cleanName)
        .input('dn', sql.NVarChar, displayName || cleanName)
        .input('desc', sql.NVarChar, description || null)
        .input('lvl', sql.Int, Number.isFinite(Number(level)) ? Number(level) : 0)
        .input('clr', sql.NVarChar, color || '#4F46E5')
        .query(`
          INSERT INTO Roles (Id, Name, DisplayName, Description, Level, Color, IsSystem, IsActive, CreatedAt, UpdatedAt)
          VALUES (@id, @name, @dn, @desc, @lvl, @clr, 0, 1, dbo.GetEnvDate(), dbo.GetEnvDate())
        `);

      if (permissions && Array.isArray(permissions)) {
        const uniquePermIds = [...new Set(permissions.filter(Boolean).map(String))];
        for (const pId of uniquePermIds) {
          await transaction.request().input('rid', sql.VarChar, roleId).input('pid', sql.VarChar, pId).query('INSERT INTO RolePermissions (RoleId, PermissionId) VALUES (@rid, @pid)');
        }
      }
      await transaction.commit();
    } catch (err) {
      await transaction.rollback();
      throw err;
    }

    try { require('../services/socketService').getIo()?.emit('access_profile_changed'); } catch (_) {}
    auditRoleChange('CREATE', req.user, { id: roleId, name: cleanName, displayName: displayName || cleanName }, `Created role "${cleanName}"`);
    res.status(201).json({ success: true, data: { id: roleId, _id: roleId, name: cleanName } });
  } catch (error) {
    console.error('[roleController] createRole error:', error.message);
    res.status(500).json({ success: false, message: 'Unable to create role' });
  }
};

exports.updateRole = async (req, res) => {
  try {
    const { id } = req.params;
    const { displayName, description, permissions, level, color, isActive } = req.body || {};
    const pool = await getPool();

    const roleResult = await pool.request().input('id', sql.VarChar, id).query('SELECT * FROM Roles WHERE Id = @id');
    if (roleResult.recordset.length === 0) return res.status(404).json({ success: false, message: 'Role not found' });
    const existingRole = roleResult.recordset[0];

    const isSystemRole = Boolean(existingRole.IsSystem);
    if (isSystemRole && isActive === false) {
      return res.status(400).json({ success: false, message: 'Cannot deactivate system roles' });
    }
    if (isSystemRole && !hasWildcardActor(req.user)) {
      return res.status(403).json({ success: false, message: 'Only full-access administrators can modify system roles' });
    }
    const ceilingError = await assertPermissionCeiling(req.user, permissions, pool);
    if (ceilingError) return res.status(ceilingError.status).json({ success: false, message: ceilingError.message });
    const nextIsActive = isActive !== undefined ? (isActive ? 1 : 0) : (existingRole.IsActive ? 1 : 0);

    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      await transaction.request()
        .input('id', sql.VarChar, id)
        .input('dn', sql.NVarChar, displayName !== undefined ? displayName : null)
        .input('desc', sql.NVarChar, description !== undefined ? description : null)
        .input('lvl', sql.Int, level !== undefined ? Number(level) : null)
        .input('clr', sql.NVarChar, color !== undefined ? color : null)
        .input('active', sql.Bit, nextIsActive)
        .query(`
          UPDATE Roles SET
            DisplayName = COALESCE(@dn, DisplayName),
            Description = COALESCE(@desc, Description),
            Level = COALESCE(@lvl, Level),
            Color = COALESCE(@clr, Color),
            IsActive = @active,
            UpdatedAt = dbo.GetEnvDate()
          WHERE Id = @id
        `);

      if (permissions && Array.isArray(permissions)) {
        const uniquePermIds = [...new Set(permissions.filter(Boolean).map(String))];
        // Prevent stripping wildcard '*' permission from admin/super_admin system roles
        if (isSystemRole && ['admin', 'super_admin'].includes(String(existingRole.Name || '').toLowerCase())) {
          const wildcardRes = await transaction.request().query("SELECT Id FROM Permissions WHERE Name = '*'");
          const wildcardId = wildcardRes.recordset[0]?.Id;
          if (wildcardId && !uniquePermIds.includes(String(wildcardId))) {
            await transaction.rollback();
            return res.status(400).json({ success: false, message: 'Cannot remove wildcard permission from admin role' });
          }
        }
        await transaction.request().input('rid', sql.VarChar, id).query('DELETE FROM RolePermissions WHERE RoleId = @rid');
        for (const pId of uniquePermIds) {
          await transaction.request().input('rid', sql.VarChar, id).input('pid', sql.VarChar, pId).query('INSERT INTO RolePermissions (RoleId, PermissionId) VALUES (@rid, @pid)');
        }
      }
      await transaction.commit();
    } catch (err) {
      await transaction.rollback().catch(() => {});
      throw err;
    }

    try { require('../services/socketService').getIo()?.emit('access_profile_changed'); } catch (_) {}
    auditRoleChange('UPDATE', req.user, { id, name: existingRole.Name, displayName: displayName || existingRole.DisplayName }, `Updated role "${existingRole.Name}"`);
    res.json({ success: true });
  } catch (error) {
    console.error('[roleController] updateRole error:', error.message);
    res.status(500).json({ success: false, message: 'Unable to update role' });
  }
};

exports.deleteRole = async (req, res) => {
  try {
    const { id } = req.params;
    const pool = await getPool();

    const result = await pool.request().input('id', sql.VarChar, id).query('SELECT IsSystem FROM Roles WHERE Id = @id');
    if (result.recordset.length === 0) return res.status(404).json({ success: false, message: 'Role not found' });
    if (result.recordset[0].IsSystem) return res.status(403).json({ success: false, message: 'Cannot delete system roles' });

    const assignedRes = await pool.request().input('id', sql.VarChar, id).query('SELECT COUNT(*) AS cnt FROM Users WHERE RoleId = @id');
    if (assignedRes.recordset[0]?.cnt > 0) {
      return res.status(409).json({
        success: false,
        message: 'Reassign users holding this role before deleting it.',
      });
    }

    await pool.request().input('id', sql.VarChar, id).query('DELETE FROM RolePermissions WHERE RoleId = @id');
    await pool.request().input('id', sql.VarChar, id).query('DELETE FROM Roles WHERE Id = @id');

    try { require('../services/socketService').getIo()?.emit('access_profile_changed'); } catch (_) {}
    auditRoleChange('DELETE', req.user, { id }, `Deleted custom role "${id}"`);
    res.json({ success: true });
  } catch (error) {
    console.error('[roleController] deleteRole error:', error.message);
    res.status(500).json({ success: false, message: 'Unable to delete role' });
  }
};

exports.getPermissions = async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request().query('SELECT * FROM Permissions ORDER BY Category, Action');

    const permissions = result.recordset.map(p => ({
      _id: p.Id,
      id: p.Id,
      name: p.Name,
      displayName: p.DisplayName,
      description: p.Description,
      category: p.Category,
      action: p.Action
    }));

    const groupedPermissions = permissions.reduce((acc, perm) => {
      const cat = perm.category || 'Default';
      if (!acc[cat]) acc[cat] = [];
      acc[cat].push(perm);
      return acc;
    }, {});

    res.json({ success: true, data: { permissions, groupedPermissions } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const defaultPermissions = [
  // Wildcard permission for admin/super_admin — grants all access
  { name: '*', displayName: 'Full Access (Wildcard)', description: 'Grants all permissions; held only by admin/super_admin', category: 'System', action: 'wildcard' },

  // Dashboard
  { name: 'dashboard_view', displayName: 'Dashboard: View Overview', description: 'Access to main dashboard overview and analytics', category: 'Analytics', action: 'view' },
  { name: 'alerts_view', displayName: 'Alerts: View', description: 'View own alerts without full dashboard access', category: 'Analytics', action: 'view' },
  { name: 'activitylogs_view', displayName: 'Activity Logs: View', description: 'View system-wide activity and audit logs', category: 'Analytics', action: 'view' },

  // Reports (Page-wise)
  { name: 'skureport_view', displayName: 'SKU Report: View', description: 'Access to SKU-level performance reports', category: 'Reports', action: 'view' },
  { name: 'skureport_export', displayName: 'SKU Report: Export', description: 'Export SKU report data', category: 'Reports', action: 'export' },
  
  { name: 'parentreport_view', displayName: 'Parent Report: View', description: 'Access to Parent ASIN-level reports', category: 'Reports', action: 'view' },
  { name: 'parentreport_export', displayName: 'Parent Report: Export', description: 'Export Parent ASIN report data', category: 'Reports', action: 'export' },
  
  { name: 'monthlyreport_view', displayName: 'Monthly Trends: View', description: 'View month-over-month performance trends', category: 'Reports', action: 'view' },
  { name: 'monthlyreport_export', displayName: 'Monthly Trends: Export', description: 'Export monthly trend data', category: 'Reports', action: 'export' },
  
  // Keep first-install role seeding aligned with the additive registry migration.
  ...ADS_PERMISSIONS,
  
  { name: 'pnlreport_view', displayName: 'P&L Report: View', description: 'Access to financial and P&L reports', category: 'Reports', action: 'view' },
  { name: 'pnlreport_export', displayName: 'P&L Report: Export', description: 'Export P&L report data', category: 'Reports', action: 'export' },
  
  { name: 'inventoryreport_view', displayName: 'Inventory Report: View', description: 'Access to inventory health and stock reports', category: 'Reports', action: 'view' },
  { name: 'inventoryreport_export', displayName: 'Inventory Report: Export', description: 'Export inventory data', category: 'Reports', action: 'export' },
  
  { name: 'goalsreport_view', displayName: 'Goals Report: View', description: 'Track progress against achievement goals', category: 'Reports', action: 'view' },
  { name: 'goalsreport_manage', displayName: 'Goals Report: Manage', description: 'Create and edit goals', category: 'Reports', action: 'manage' },

  // Marketplace (Page-wise)
  { name: 'seller_view', displayName: 'Seller Manager: View', description: 'View registered sellers and marketplaces', category: 'Marketplace', action: 'view' },
  { name: 'seller_manage', displayName: 'Seller Manager: Manage', description: 'Add, edit or deactivate sellers', category: 'Marketplace', action: 'manage' },
  { name: 'marketplace_amazon', displayName: 'Marketplace: Amazon Access', description: 'Permission to access Amazon marketplace data', category: 'Marketplace', action: 'view' },
  { name: 'marketplace_ajio', displayName: 'Marketplace: Ajio Access', description: 'Permission to access Ajio marketplace data', category: 'Marketplace', action: 'view' },
  
  { name: 'asinmanager_view', displayName: 'ASIN Manager: View', description: 'View product catalog and ASIN details', category: 'Marketplace', action: 'view' },
  { name: 'asinmanager_manage', displayName: 'ASIN Manager: Manage', description: 'Add, edit or delete product ASINs', category: 'Marketplace', action: 'manage' },
  { name: 'asinmanager_import', displayName: 'ASIN Manager: Import', description: 'Bulk import ASINs', category: 'Marketplace', action: 'import' },
  { name: 'asinmanager_export', displayName: 'ASIN Manager: Export', description: 'Export ASIN catalog', category: 'Marketplace', action: 'export' },
  
  { name: 'asintracker_view', displayName: 'ASIN Tracker: View', description: 'Use the BSR and price tracker tools', category: 'Marketplace', action: 'view' },

  { name: 'keywords_view', displayName: 'Keyword Research: View', description: 'Access keyword search and analysis tools', category: 'Marketplace', action: 'view' },
  { name: 'keywords_export', displayName: 'Keyword Research: Export', description: 'Export keyword research result sets as XLSX', category: 'Marketplace', action: 'export' },
  { name: 'keywords_manage', displayName: 'Keyword Research: Manage', description: 'Force-refresh keyword snapshots and clear the shared result cache', category: 'Marketplace', action: 'manage' },
  
  // Automation (Page-wise)
  { name: 'scraping_view', displayName: 'Scraper Tasks: View', description: 'View status of data extraction tasks', category: 'Automation', action: 'view' },
  { name: 'scraping_manage', displayName: 'Scraper Tasks: Manage', description: 'Manage in-house scraper jobs and synchronization schedules', category: 'Automation', action: 'manage' },
  
  { name: 'rules_view', displayName: 'Ruleset: View', description: 'View automated rules and alert conditions', category: 'Automation', action: 'view' },
  { name: 'rules_manage', displayName: 'Ruleset: Manage', description: 'Create and edit automated business rules', category: 'Automation', action: 'manage' },
  
  { name: 'templates_manage', displayName: 'Templates: Manage', description: 'Manage scraping and data templates', category: 'Automation', action: 'manage' },
  { name: 'tasks_view', displayName: 'Optimization Tasks: View', description: 'Access to the Optimization Tasks Hub', category: 'Automation', action: 'view' },
  { name: 'tasks_manage', displayName: 'Optimization Tasks: Manage', description: 'Create and edit optimization tasks', category: 'Automation', action: 'manage' },
  { name: 'tasks_execute', displayName: 'Optimization Tasks: Execute', description: 'Execute routine OOS operations (upload, reconcile, submit)', category: 'Automation', action: 'execute' },
  { name: 'tasks_submit', displayName: 'Optimization Tasks: Submit', description: 'Raise a new task/request (seller-facing)', category: 'Automation', action: 'submit' },
  { name: 'tasks_approve', displayName: 'Optimization Tasks: Approve', description: 'Approve/reject tasks assigned to seller', category: 'Automation', action: 'approve' },
  { name: 'calculator_view', displayName: 'Revenue Calculator: View', description: 'Access the revenue and fee calculator', category: 'Marketplace', action: 'view' },
  { name: 'calculator_manage', displayName: 'Revenue Calculator: Manage', description: 'Configure fee structures and cost variables', category: 'Marketplace', action: 'manage' },

  // Operations (Page-wise)
  { name: 'actions_view', displayName: 'Action Center: View', description: 'View assigned operational tasks', category: 'Operations', action: 'view' },
  { name: 'actions_manage', displayName: 'Action Center: Manage', description: 'Assign tasks and manage workflows', category: 'Operations', action: 'manage' },
  { name: 'chat_view', displayName: 'Chat: View', description: 'Access to the communication chat interface', category: 'Operations', action: 'view' },
  
  { name: 'teams_manage', displayName: 'Team Manager: Manage', description: 'Create and manage organizational teams', category: 'Operations', action: 'manage' },
  { name: 'files_manage', displayName: 'File Manager: Manage', description: 'Upload and manage system files and assets', category: 'Operations', action: 'manage' },

  // Security (Page-wise)
  { name: 'users_view', displayName: 'User Management: View', description: 'View all system users', category: 'Security', action: 'view' },
  { name: 'users_manage', displayName: 'User Management: Manage', description: 'Create, edit and deactivate system users', category: 'Security', action: 'manage' },
  
  { name: 'roles_view', displayName: 'Role Management: View', description: 'View roles and permission sets', category: 'Security', action: 'view' },
  { name: 'roles_manage', displayName: 'Role Management: Manage', description: 'Modify role-based access control policies', category: 'Security', action: 'manage' },
  
  { name: 'apikeys_manage', displayName: 'API Keys: Manage', description: 'Manage integration and service API keys', category: 'Security', action: 'manage' },
  { name: 'settings_manage', displayName: 'System Settings: Manage', description: 'Modify global application configurations', category: 'Security', action: 'manage' },

  // Tools

  
  { name: 'targets_view', displayName: 'Targets: View Dashboard', description: 'Access to Target vs Achievement dashboard', category: 'Targets', action: 'view' },
  { name: 'targets_create', displayName: 'Targets: Create Goals', description: 'Create brand yearly and monthly sales goals', category: 'Targets', action: 'create' },
  { name: 'targets_edit', displayName: 'Targets: Edit Goals', description: 'Modify brand target goals and achievements', category: 'Targets', action: 'edit' },
  { name: 'targets_delete', displayName: 'Targets: Delete Goals', description: 'Delete brand target goals', category: 'Targets', action: 'delete' },
  { name: 'targets_export', displayName: 'Targets: Export Data', description: 'Export sales targets and achievements', category: 'Targets', action: 'export' },
  { name: 'gms_tracker_view', displayName: 'GMS Tracker: View', description: 'View GMS Performance Tracker data', category: 'GMS Tracker', action: 'view' },
  { name: 'gms_tracker_import', displayName: 'GMS Tracker: Import', description: 'Upload CSV/Excel sheets into GMS Tracker', category: 'GMS Tracker', action: 'import' },
  { name: 'gms_tracker_export', displayName: 'GMS Tracker: Export', description: 'Export GMS Tracker data', category: 'GMS Tracker', action: 'export' },
  { name: 'gms_tracker_delete', displayName: 'GMS Tracker: Delete', description: 'Clear all GMS data (global scope only)', category: 'GMS Tracker', action: 'delete' },

  // Sale Cost Margin & DF PO Cost Module
  { name: 'sale_cost_margin_view', displayName: 'Sale Cost Margin: View', description: 'View sale cost, margin, and profitability data', category: 'Sale Cost Margin', action: 'view' },
  { name: 'sale_cost_margin_edit', displayName: 'Sale Cost Margin: Edit', description: 'Edit individual marketplace sale cost records', category: 'Sale Cost Margin', action: 'edit' },
  { name: 'sale_cost_margin_import', displayName: 'Sale Cost Margin: Import', description: 'Upload sale cost sheets (accounting panel)', category: 'Sale Cost Margin', action: 'import' },
  { name: 'sale_cost_margin_export', displayName: 'Sale Cost Margin: Export', description: 'Export sale cost margin data', category: 'Sale Cost Margin', action: 'export' },
  { name: 'sale_cost_margin_delete', displayName: 'Sale Cost Margin: Delete', description: 'Delete sale cost records', category: 'Sale Cost Margin', action: 'delete' },

  { name: 'master_sku_view', displayName: 'Master SKU: View', description: 'View Master SKU registry and ASIN mappings', category: 'Sale Cost Margin', action: 'view' },
  { name: 'sale_cost_margin_manage_master_sku', displayName: 'Sale Cost Margin: Manage Master SKU', description: 'Create and edit Master SKU registry', category: 'Sale Cost Margin', action: 'manage' },
  { name: 'master_sku_export', displayName: 'Master SKU: Export', description: 'Export Master SKU registry to Excel', category: 'Sale Cost Margin', action: 'export' },
  { name: 'master_sku_delete', displayName: 'Master SKU: Delete', description: 'Delete Master SKU records', category: 'Sale Cost Margin', action: 'delete' },

  { name: 'margins_view', displayName: 'Margins: View', description: 'View seller-wise margin rules and slabs', category: 'Sale Cost Margin', action: 'view' },
  { name: 'margins_manage', displayName: 'Margins: Manage', description: 'Create, edit, submit manual/TP margin rules', category: 'Sale Cost Margin', action: 'manage' },
  { name: 'margins_import', displayName: 'Margins: Import', description: 'Download template and bulk import margin rules', category: 'Sale Cost Margin', action: 'import' },
  { name: 'margins_delete', displayName: 'Margins: Delete', description: 'Delete seller margin rules', category: 'Sale Cost Margin', action: 'delete' },

  { name: 'tax_config_view', displayName: 'Tax Config: View', description: 'View GST tax slab configuration', category: 'Sale Cost Margin', action: 'view' },
  { name: 'tax_config_manage', displayName: 'Tax Config: Manage', description: 'Create and edit GST tax slabs', category: 'Sale Cost Margin', action: 'manage' },
  { name: 'tax_config_delete', displayName: 'Tax Config: Delete', description: 'Delete GST tax slabs', category: 'Sale Cost Margin', action: 'delete' },

  { name: 'po_df_cost_view', displayName: 'PO/DF Cost: View', description: 'View PO and DF cost data from Amazon', category: 'PO/DF Cost', action: 'view' },
  { name: 'po_df_cost_edit', displayName: 'PO/DF Cost: Edit', description: 'Edit individual PO/DF cost records', category: 'PO/DF Cost', action: 'edit' },
  { name: 'po_df_cost_import', displayName: 'PO/DF Cost: Import', description: 'Upload PO/DF cost sheets (Amazon cost sheet)', category: 'PO/DF Cost', action: 'import' },
  { name: 'po_df_cost_export', displayName: 'PO/DF Cost: Export', description: 'Export PO/DF cost data', category: 'PO/DF Cost', action: 'export' },
  { name: 'po_df_cost_delete', displayName: 'PO/DF Cost: Delete', description: 'Delete PO/DF cost records', category: 'PO/DF Cost', action: 'delete' },

  { name: 'vendor_codes_view', displayName: 'Vendor Codes: View', description: 'View PO/DF vendor code registry', category: 'PO/DF Cost', action: 'view' },
  { name: 'po_df_cost_manage_vendor_codes', displayName: 'PO/DF Cost: Manage Vendor Codes', description: 'Create and edit vendor PO/DF code registry', category: 'PO/DF Cost', action: 'manage' },
  { name: 'vendor_codes_import', displayName: 'Vendor Codes: Import', description: 'Bulk import vendor codes from Excel/CSV', category: 'PO/DF Cost', action: 'import' },
  { name: 'vendor_codes_export', displayName: 'Vendor Codes: Export', description: 'Export vendor codes to Excel', category: 'PO/DF Cost', action: 'export' },
  { name: 'vendor_codes_delete', displayName: 'Vendor Codes: Delete', description: 'Delete vendor code records', category: 'PO/DF Cost', action: 'delete' },

  { name: 'sale_cost_analytics_view', displayName: 'Sale Cost Analytics: View', description: 'View margin analysis, PO vs DF comparison, profitability dashboards', category: 'Sale Cost Margin', action: 'view' },
  { name: 'mapped_view_view', displayName: 'Complete Mapped View: View', description: 'View Complete Mapped View with live margin and GST calculations', category: 'Sale Cost Margin', action: 'view' },
  { name: 'mapped_view_export', displayName: 'Complete Mapped View: Export', description: 'Export Complete Mapped View to Excel', category: 'Sale Cost Margin', action: 'export' },
];

const defaultRoles = [
  {
    name: 'admin',
    displayName: 'Super Admin',
    description: 'Master access to all system modules and security settings.',
    isSystem: true,
    level: 100,
    color: '#EF4444', // Red-500
  },
  {
    name: 'operational_manager',
    displayName: 'Operational Manager',
    description: 'Full operational control over marketplace, tasks, and teams except security settings.',
    isSystem: true,
    level: 90,
    color: '#8B5CF6', // Violet-500
  },
  {
    name: 'Brand Manager',
    displayName: 'Brand Manager',
    description: 'Manages specific brands, view ASIN manager with export, and manage optimization tasks.',
    isSystem: true,
    level: 50,
    color: '#3B82F6', // Blue-500
  },
  {
    name: 'catalog_manager',
    displayName: 'Catalog Manager',
    description: 'Access to ASIN Manager (export only, view all sellers) and Optimization Tasks.',
    isSystem: true,
    level: 30,
    color: '#F472B6', // Pink-400
  },
  {
    name: 'listing_team',
    displayName: 'Listing Team',
    description: 'Access to ASIN Manager and Optimization Tasks for assigned Brand Managers data.',
    isSystem: true,
    level: 25,
    color: '#10B981', // Emerald-500
  },
  {
    name: 'seller_client',
    displayName: 'Seller',
    description: 'External seller account holder. Scoped to their own seller account: performance, products, requests, chat. No internal operations.',
    isSystem: true,
    level: 20,
    color: '#0E7490', // Teal-600
  },
];

exports.seedRolesAndPermissions = async (req, res) => {
  if (!hasWildcardActor(req.user)) {
    return res.status(403).json({ success: false, message: 'Only full-access administrators can seed roles and permissions' });
  }
  let transaction;
  try {
    const pool = await getPool();
    transaction = new sql.Transaction(pool);
    await transaction.begin();
    const request = transaction.request();

    // Fetch existing permissions to avoid redundant checks
    const existingPermsResult = await transaction.request().query('SELECT Name FROM Permissions');
    const existingPermNames = new Set(existingPermsResult.recordset.map(p => p.Name));

    // Seed permissions (upsert/insert missing)
    for (const perm of defaultPermissions) {
      if (!existingPermNames.has(perm.name)) {
        await transaction.request()
          .input('id', sql.VarChar, generateId())
          .input('name', sql.NVarChar, perm.name)
          .input('displayName', sql.NVarChar, perm.displayName)
          .input('description', sql.NVarChar, perm.description || null)
          .input('category', sql.NVarChar, perm.category)
          .input('action', sql.NVarChar, perm.action)
          .query(`
            INSERT INTO Permissions (Id, Name, DisplayName, Description, Category, Action, CreatedAt)
            VALUES (@id, @name, @displayName, @description, @category, @action, dbo.GetEnvDate())
          `);
      }
    }

    // Fetch all permissions after seeding
    const allPermissionsResult = await transaction.request().query('SELECT * FROM Permissions');
    const allPermissions = allPermissionsResult.recordset;

    const getPermIds = (filterFn) => allPermissions.filter(filterFn).map(p => p.Id);

    const permissionSets = {
      admin: allPermissions.map(p => p.Id),
      operational_manager: getPermIds(p => !['settings_manage', 'users_view', 'users_manage', 'roles_view', 'roles_manage', 'apikeys_manage'].includes(p.Name)),
      'Brand Manager': getPermIds(p => ['seller_view', 'asinmanager_view', 'asinmanager_export', 'asinmanager_import', 'asintracker_view', 'keywords_view', 'keywords_export', 'tasks_view', 'tasks_manage', 'tasks_execute', 'targets_view', 'targets_create', 'targets_edit', 'gms_tracker_view', 'gms_tracker_import', 'gms_tracker_export', 'dashboard_view', 'alerts_view', 'chat_view', 'adsreport_view', 'adsreport_export', 'actions_view', 'skureport_view', 'parentreport_view', 'monthlyreport_view', 'inventoryreport_view', 'sale_cost_margin_view', 'sale_cost_margin_import', 'sale_cost_margin_export', 'po_df_cost_view', 'po_df_cost_import', 'po_df_cost_export'].includes(p.Name)),
      // Older databases use this spelling. Keep its baseline in sync until a
      // role-taxonomy migration can consolidate the two rows safely.
      brand_manager: getPermIds(p => ['seller_view', 'asinmanager_view', 'asinmanager_export', 'asinmanager_import', 'asintracker_view', 'keywords_view', 'keywords_export', 'tasks_view', 'tasks_manage', 'tasks_execute', 'targets_view', 'targets_create', 'targets_edit', 'gms_tracker_view', 'gms_tracker_import', 'gms_tracker_export', 'dashboard_view', 'alerts_view', 'chat_view', 'adsreport_view', 'adsreport_export', 'actions_view', 'skureport_view', 'parentreport_view', 'monthlyreport_view', 'inventoryreport_view', 'sale_cost_margin_view', 'sale_cost_margin_import', 'sale_cost_margin_export', 'po_df_cost_view', 'po_df_cost_import', 'po_df_cost_export'].includes(p.Name)),
      catalog_manager: getPermIds(p => ['seller_view', 'asinmanager_view', 'asinmanager_export', 'asintracker_view', 'keywords_view', 'keywords_export', 'tasks_view', 'tasks_manage', 'tasks_execute', 'targets_view', 'gms_tracker_view', 'dashboard_view', 'alerts_view', 'chat_view', 'inventoryreport_view', 'sale_cost_margin_view', 'sale_cost_margin_edit', 'sale_cost_margin_import', 'sale_cost_margin_export', 'master_sku_view', 'master_sku_export', 'margins_view', 'margins_manage', 'margins_import', 'tax_config_view', 'tax_config_manage', 'po_df_cost_view', 'po_df_cost_edit', 'po_df_cost_import', 'po_df_cost_export', 'vendor_codes_view', 'vendor_codes_export', 'sale_cost_analytics_view', 'mapped_view_view', 'mapped_view_export'].includes(p.Name)),
      listing_team: getPermIds(p => ['seller_view', 'asinmanager_view', 'asintracker_view', 'keywords_view', 'keywords_export', 'tasks_view', 'tasks_manage', 'tasks_execute', 'targets_view', 'gms_tracker_view', 'dashboard_view', 'alerts_view', 'chat_view', 'actions_view', 'sale_cost_margin_view', 'master_sku_view', 'margins_view', 'tax_config_view', 'po_df_cost_view', 'vendor_codes_view', 'sale_cost_analytics_view', 'mapped_view_view'].includes(p.Name)),
      seller_client: getPermIds(p => ['dashboard_view', 'alerts_view', 'asinmanager_view', 'asinmanager_export', 'asintracker_view', 'keywords_view', 'adsreport_view', 'adsreport_export', 'gms_tracker_view', 'gms_tracker_export', 'skureport_view', 'parentreport_view', 'monthlyreport_view', 'inventoryreport_view', 'targets_view', 'tasks_view', 'tasks_submit', 'tasks_approve', 'chat_view'].includes(p.Name)),
    };

    for (const roleData of defaultRoles) {
      const existingResult = await transaction.request()
        .input('name', sql.NVarChar, roleData.name)
        .query('SELECT Id, IsSystem FROM Roles WHERE Name = @name');

      const roleId = existingResult.recordset.length > 0 ? existingResult.recordset[0].Id : generateId();
      const rolePerms = permissionSets[roleData.name] || [];

      if (existingResult.recordset.length === 0) {
        await transaction.request()
          .input('id', sql.VarChar, roleId)
          .input('name', sql.NVarChar, roleData.name)
          .input('displayName', sql.NVarChar, roleData.displayName)
          .input('description', sql.NVarChar, roleData.description || null)
          .input('level', sql.Int, roleData.level)
          .input('color', sql.NVarChar, roleData.color)
          .input('isSystem', sql.Bit, 1)
          .input('isActive', sql.Bit, 1)
          .query(`
            INSERT INTO Roles (Id, Name, DisplayName, Description, Level, Color, IsSystem, IsActive, CreatedAt, UpdatedAt)
            VALUES (@id, @name, @displayName, @description, @level, @color, @isSystem, @isActive, dbo.GetEnvDate(), dbo.GetEnvDate())
          `);
      } else if (existingResult.recordset[0].IsSystem) {
        await transaction.request()
          .input('id', sql.VarChar, roleId)
          .input('displayName', sql.NVarChar, roleData.displayName)
          .input('description', sql.NVarChar, roleData.description || null)
          .input('level', sql.Int, roleData.level)
          .input('color', sql.NVarChar, roleData.color)
          .query(`
            UPDATE Roles SET
              DisplayName = @displayName,
              Description = @description,
              Level = @level,
              Color = @color,
              UpdatedAt = dbo.GetEnvDate()
            WHERE Id = @id
          `);
      }

      // Update role permissions: clear existing and insert new
      await transaction.request().input('roleId', sql.VarChar, roleId).query('DELETE FROM RolePermissions WHERE RoleId = @roleId');
      for (const permId of rolePerms) {
        await transaction.request()
          .input('roleId', sql.VarChar, roleId)
          .input('permId', sql.VarChar, permId)
          .query('INSERT INTO RolePermissions (RoleId, PermissionId) VALUES (@roleId, @permId)');
      }
    }

    await transaction.commit();
    auditRoleChange('SEED', req.user, { id: 'roles', name: 'roles' }, 'Seeded roles and permissions');
    res.json({ success: true, message: 'Roles and permissions seeded successfully' });
  } catch (error) {
    if (transaction) await transaction.rollback().catch(() => {});
    console.error('Seed error:', error);
    res.status(500).json({ success: false, message: 'Failed to seed roles and permissions' });
  }
};
