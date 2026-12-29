import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, Button, Col, Drawer, Empty, Input, InputNumber, Popconfirm,
  Row, Segmented, Select, Space, Switch, Table, Tag, Tooltip, Typography,
  message as antdMessage, notification,
} from 'antd';
import {
  Check, ChevronDown, ChevronRight, Copy, Lock, Pencil,
  Plus, RefreshCw, Search, Shield, Trash2, Users,
} from 'lucide-react';
import { Spinner } from '@/components/Spinner';
import { useAuth } from '../contexts/AuthContext';
import { useSocket } from '../contexts/SocketContext';
import { PERMISSIONS } from '../constants/permissions';
import { roleApi } from '../services/api';
import styles from './RolesPage.module.css';

const { Text } = Typography;
const { TextArea } = Input;

const getPermId = perm => perm?._id || perm?.id || perm;
const getRoleId = role => role?._id || role?.id;

const getAccessTierLabel = level => {
  if (level >= 90) return 'Administrative';
  if (level >= 70) return 'Senior Operations';
  if (level >= 50) return 'Management';
  if (level >= 30) return 'Standard';
  if (level >= 10) return 'Limited';
  return 'Basic';
};

const isProtectedWildcardRole = role =>
  Boolean(role?.isSystem) && ['admin', 'super_admin'].includes(String(role?.name || '').toLowerCase());

const toSortedPermIds = permissions =>
  [...new Set((permissions || []).map(getPermId).filter(Boolean).map(String))].sort();

const slugifyRoleKey = value =>
  String(value || '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_]/g, '');

const emptyRoleForm = () => ({
  name: '',
  displayName: '',
  description: '',
  level: 30,
  color: '#2563eb',
  isActive: true,
});

const RolesPage = () => {
  const socket = useSocket();
  const { hasPermission } = useAuth();
  const canManageRoles = hasPermission(PERMISSIONS.ROLES_MANAGE);
  const [messageApi, messageContextHolder] = antdMessage.useMessage();
  const [notificationApi, notificationContextHolder] = notification.useNotification();

  const [roles, setRoles] = useState([]);
  const [permissions, setPermissions] = useState([]);
  const [permissionsGrouped, setPermissionsGrouped] = useState({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(null);

  const [activeTab, setActiveTab] = useState('roles');
  const [roleSearch, setRoleSearch] = useState('');
  const [roleTypeFilter, setRoleTypeFilter] = useState('all');

  const [matrixRoles, setMatrixRoles] = useState([]);
  const [matrixSearch, setMatrixSearch] = useState('');
  const [matrixCategoryFilter, setMatrixCategoryFilter] = useState('all');
  const [collapsedCategories, setCollapsedCategories] = useState({});
  const [savingMatrix, setSavingMatrix] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingRole, setEditingRole] = useState(null);
  const [savingRole, setSavingRole] = useState(false);
  const [roleForm, setRoleForm] = useState(emptyRoleForm);
  const [selectedPermIds, setSelectedPermIds] = useState([]);
  const [drawerPermSearch, setDrawerPermSearch] = useState('');

  const totalPermCount = permissions.length;

  const wildcardPerm = useMemo(
    () => permissions.find(p => p.name === '*'),
    [permissions],
  );
  const wildcardPermId = wildcardPerm ? String(getPermId(wildcardPerm)) : null;

  const permIdToName = useMemo(() => {
    const map = new Map();
    permissions.forEach(p => map.set(String(getPermId(p)), p.name));
    return map;
  }, [permissions]);

  const roleHasWildcard = useCallback(role => {
    const perms = role?.permissions || [];
    return perms.some(p => {
      if (p?.name === '*') return true;
      const id = String(getPermId(p));
      return wildcardPermId && id === wildcardPermId;
    });
  }, [wildcardPermId]);

  const getEffectivePermCount = useCallback(role => (
    roleHasWildcard(role) ? totalPermCount : toSortedPermIds(role?.permissions).length
  ), [roleHasWildcard, totalPermCount]);

  const dirtyRoleIds = useMemo(() => {
    const dirty = new Set();
    matrixRoles.forEach(edited => {
      const id = getRoleId(edited);
      const original = roles.find(r => getRoleId(r) === id);
      const before = toSortedPermIds(original?.permissions).join(',');
      const after = toSortedPermIds(edited.permissions).join(',');
      if (before !== after) dirty.add(id);
    });
    return dirty;
  }, [matrixRoles, roles]);

  const hasUnsavedMatrixChanges = dirtyRoleIds.size > 0;

  const loadData = useCallback(async ({ silent = false } = {}) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      const [rolesRes, permsRes] = await Promise.all([
        roleApi.getAll({ limit: 200 }),
        roleApi.getPermissions(),
      ]);
      if (rolesRes?.success) {
        const list = Array.isArray(rolesRes.data?.roles)
          ? rolesRes.data.roles
          : (Array.isArray(rolesRes.data) ? rolesRes.data : []);
        setRoles(list);
        setMatrixRoles(JSON.parse(JSON.stringify(list)));
      }
      if (permsRes?.success) {
        setPermissions(permsRes.data?.permissions || []);
        setPermissionsGrouped(permsRes.data?.groupedPermissions || {});
      }
      setLoadError(null);
    } catch (error) {
      const detail = error.message || 'Unable to load roles and permissions.';
      setLoadError(detail);
      messageApi.error(detail);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [messageApi]);

  useEffect(() => {
    void Promise.resolve().then(() => loadData());
  }, [loadData]);

  // Refresh in real time when another admin updates roles, unless the user has local matrix edits.
  useEffect(() => {
    if (!socket) return undefined;
    const handler = () => {
      if (!hasUnsavedMatrixChanges) {
        void loadData({ silent: true });
      }
    };
    socket.on('access_profile_changed', handler);
    return () => socket.off('access_profile_changed', handler);
  }, [socket, hasUnsavedMatrixChanges, loadData]);

  // Warn before closing/reloading the browser tab with unsaved matrix edits.
  useEffect(() => {
    if (!hasUnsavedMatrixChanges) return undefined;
    const onBeforeUnload = event => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsavedMatrixChanges]);

  const sortedRoles = useMemo(
    () => [...roles].sort((a, b) => {
      if ((b.level || 0) !== (a.level || 0)) return (b.level || 0) - (a.level || 0);
      return (a.displayName || a.name || '').localeCompare(b.displayName || b.name || '');
    }),
    [roles],
  );

  const sortedMatrixRoles = useMemo(
    () => [...matrixRoles].sort((a, b) => {
      if ((b.level || 0) !== (a.level || 0)) return (b.level || 0) - (a.level || 0);
      return (a.displayName || a.name || '').localeCompare(b.displayName || b.name || '');
    }),
    [matrixRoles],
  );

  const filteredRoles = useMemo(() => {
    const q = roleSearch.trim().toLowerCase();
    return sortedRoles.filter(role => {
      if (roleTypeFilter === 'system' && !role.isSystem) return false;
      if (roleTypeFilter === 'custom' && role.isSystem) return false;
      if (!q) return true;
      return (
        String(role.displayName || '').toLowerCase().includes(q) ||
        String(role.name || '').toLowerCase().includes(q) ||
        String(role.description || '').toLowerCase().includes(q)
      );
    });
  }, [sortedRoles, roleSearch, roleTypeFilter]);

  const categories = useMemo(
    () => Object.keys(permissionsGrouped).sort((a, b) => a.localeCompare(b)),
    [permissionsGrouped],
  );

  const filteredMatrixCategories = useMemo(() => {
    const q = matrixSearch.trim().toLowerCase();
    const result = {};
    categories.forEach(category => {
      if (matrixCategoryFilter !== 'all' && category !== matrixCategoryFilter) return;
      const list = (permissionsGrouped[category] || []).filter(p => {
        if (!q) return true;
        return (
          String(p.displayName || '').toLowerCase().includes(q) ||
          String(p.name || '').toLowerCase().includes(q) ||
          String(p.description || '').toLowerCase().includes(q) ||
          category.toLowerCase().includes(q)
        );
      });
      if (list.length > 0) result[category] = list;
    });
    return result;
  }, [categories, permissionsGrouped, matrixCategoryFilter, matrixSearch]);

  const filteredDrawerCategories = useMemo(() => {
    const q = drawerPermSearch.trim().toLowerCase();
    const result = {};
    categories.forEach(category => {
      const list = (permissionsGrouped[category] || []).filter(p => {
        if (!q) return true;
        return (
          String(p.displayName || '').toLowerCase().includes(q) ||
          String(p.name || '').toLowerCase().includes(q) ||
          String(p.description || '').toLowerCase().includes(q) ||
          category.toLowerCase().includes(q)
        );
      });
      if (list.length > 0) result[category] = list;
    });
    return result;
  }, [categories, permissionsGrouped, drawerPermSearch]);

  // Real data-quality notices (rendered only when issues actually exist).
  const auditNotices = useMemo(() => {
    const notices = [];
    const byDisplay = new Map();
    roles.forEach(r => {
      const key = String(r.displayName || '').trim().toLowerCase();
      if (!key) return;
      if (!byDisplay.has(key)) byDisplay.set(key, []);
      byDisplay.get(key).push(r);
    });
    const duplicates = [...byDisplay.values()].filter(group => group.length > 1);
    if (duplicates.length > 0) {
      const labels = duplicates
        .map(group => `${group[0].displayName} (${group.map(r => r.name).join(', ')})`)
        .join('; ');
      notices.push(`Duplicate display names detected: ${labels}. Use the key and member counts to identify active roles.`);
    }
    const unexpectedWildcards = roles.filter(
      r => roleHasWildcard(r) && !['admin', 'super_admin'].includes(String(r.name || '').toLowerCase()),
    );
    if (unexpectedWildcards.length > 0) {
      const labels = unexpectedWildcards.map(r => `${r.displayName} (${r.name})`).join(', ');
      notices.push(`Full-access wildcard (*) is currently enabled on non-admin role(s): ${labels}. This bypasses individual permission checks.`);
    }
    return notices;
  }, [roles, roleHasWildcard]);

  const totalAssignedUsers = useMemo(
    () => roles.reduce((sum, r) => sum + (Number(r.userCount) || 0), 0),
    [roles],
  );

  const openCreateDrawer = (templateRole = null) => {
    if (!canManageRoles) return;
    setEditingRole(null);
    setDrawerPermSearch('');
    if (templateRole) {
      const sourcePerms = toSortedPermIds(templateRole.permissions).filter(id => id !== wildcardPermId);
      setRoleForm({
        name: `${slugifyRoleKey(templateRole.name)}_copy`,
        displayName: `${templateRole.displayName} Copy`,
        description: templateRole.description || '',
        level: templateRole.level ?? 30,
        color: templateRole.color || '#2563eb',
        isActive: true,
      });
      setSelectedPermIds(sourcePerms);
    } else {
      setRoleForm(emptyRoleForm());
      setSelectedPermIds([]);
    }
    setDrawerOpen(true);
  };

  const openEditDrawer = role => {
    if (!canManageRoles) return;
    setEditingRole(role);
    setDrawerPermSearch('');
    setRoleForm({
      name: role.name || '',
      displayName: role.displayName || '',
      description: role.description || '',
      level: role.level ?? 30,
      color: role.color || '#2563eb',
      isActive: role.isActive !== false,
    });
    setSelectedPermIds(toSortedPermIds(role.permissions));
    setDrawerOpen(true);
  };

  const handleDisplayNameChange = value => {
    setRoleForm(prev => ({
      ...prev,
      displayName: value,
      ...(editingRole ? {} : { name: slugifyRoleKey(value) }),
    }));
  };

  const handleToggleDrawerPerm = permId => {
    const id = String(permId);
    if (wildcardPermId && id === wildcardPermId && isProtectedWildcardRole(editingRole)) {
      messageApi.info('Wildcard (*) cannot be removed from system admin roles.');
      return;
    }
    setSelectedPermIds(prev => (prev.includes(id) ? prev.filter(p => p !== id) : [...prev, id]));
  };

  const handleToggleDrawerCategory = (category, selectAll) => {
    const catIds = (permissionsGrouped[category] || [])
      .map(p => String(getPermId(p)))
      .filter(id => !(id === wildcardPermId && isProtectedWildcardRole(editingRole)));
    setSelectedPermIds(prev => {
      if (selectAll) return [...new Set([...prev, ...catIds])];
      const drop = new Set(catIds);
      return prev.filter(id => !drop.has(id));
    });
  };

  const handleSaveRole = async () => {
    if (!canManageRoles) return;
    if (hasUnsavedMatrixChanges) {
      messageApi.warning('Save or discard your unsaved matrix changes before editing role details.');
      return;
    }
    const displayName = roleForm.displayName.trim();
    const key = (editingRole ? editingRole.name : (roleForm.name.trim() || slugifyRoleKey(displayName)));
    if (!displayName) {
      messageApi.warning('Display name is required.');
      return;
    }
    if (!key) {
      messageApi.warning('Role key is required.');
      return;
    }

    setSavingRole(true);
    try {
      const payload = {
        name: key,
        displayName,
        description: roleForm.description.trim(),
        level: Number.isFinite(Number(roleForm.level)) ? Math.max(0, Math.min(100, Number(roleForm.level))) : 0,
        color: roleForm.color || '#2563eb',
        isActive: editingRole?.isSystem ? true : Boolean(roleForm.isActive),
        permissions: selectedPermIds,
      };
      if (editingRole) {
        await roleApi.update(getRoleId(editingRole), payload);
        messageApi.success(`Saved changes to ${displayName}.`);
      } else {
        await roleApi.create(payload);
        messageApi.success(`Created role ${displayName}.`);
      }
      setDrawerOpen(false);
      await loadData({ silent: true });
    } catch (error) {
      messageApi.error(error.message || 'Unable to save role.');
    } finally {
      setSavingRole(false);
    }
  };

  const handleDeleteRole = async role => {
    if (!canManageRoles) return;
    if (hasUnsavedMatrixChanges) {
      messageApi.warning('Save or discard your unsaved matrix changes before deleting a role.');
      return;
    }
    try {
      await roleApi.delete(getRoleId(role));
      messageApi.success(`Deleted role ${role.displayName}.`);
      await loadData({ silent: true });
    } catch (error) {
      messageApi.error(error.message || 'Unable to delete role.');
    }
  };

  const handleToggleMatrixPerm = (roleId, permId) => {
    if (!canManageRoles) return;
    const targetRole = matrixRoles.find(r => getRoleId(r) === roleId);
    const idStr = String(permId);
    if (wildcardPermId && idStr === wildcardPermId && isProtectedWildcardRole(targetRole)) {
      messageApi.info('Wildcard (*) cannot be removed from system admin roles.');
      return;
    }
    setMatrixRoles(prev => prev.map(role => {
      if (getRoleId(role) !== roleId) return role;
      const current = role.permissions || [];
      const exists = current.some(p => String(getPermId(p)) === idStr);
      const next = exists
        ? current.filter(p => String(getPermId(p)) !== idStr)
        : [...current, permissions.find(p => String(getPermId(p)) === idStr) || { id: idStr, _id: idStr }];
      return { ...role, permissions: next };
    }));
  };

  const handleToggleMatrixCategoryForRole = (roleId, category) => {
    if (!canManageRoles) return;
    const targetRole = matrixRoles.find(r => getRoleId(r) === roleId);
    if (roleHasWildcard(targetRole)) return;
    const protectedAdmin = isProtectedWildcardRole(targetRole);
    const catPerms = (permissionsGrouped[category] || []).filter(
      p => !(protectedAdmin && wildcardPermId && String(getPermId(p)) === wildcardPermId),
    );
    if (catPerms.length === 0) return;

    setMatrixRoles(prev => prev.map(role => {
      if (getRoleId(role) !== roleId) return role;
      const currentIds = new Set((role.permissions || []).map(p => String(getPermId(p))));
      const allSelected = catPerms.every(p => currentIds.has(String(getPermId(p))));
      if (allSelected) {
        const drop = new Set(catPerms.map(p => String(getPermId(p))));
        return {
          ...role,
          permissions: (role.permissions || []).filter(p => !drop.has(String(getPermId(p)))),
        };
      }
      const additions = catPerms.filter(p => !currentIds.has(String(getPermId(p))));
      return { ...role, permissions: [...(role.permissions || []), ...additions] };
    }));
  };

  const handleDiscardMatrixChanges = () => {
    setMatrixRoles(JSON.parse(JSON.stringify(roles)));
  };

  const handleSaveMatrixChanges = async () => {
    const changed = matrixRoles.filter(r => dirtyRoleIds.has(getRoleId(r)));
    if (changed.length === 0) return;
    setSavingMatrix(true);
    try {
      for (const role of changed) {
        await roleApi.update(getRoleId(role), {
          permissions: toSortedPermIds(role.permissions),
        });
      }
      notificationApi.success({
        message: 'Permissions updated',
        description: `Saved changes to ${changed.length} ${changed.length === 1 ? 'role' : 'roles'}.`,
        placement: 'topRight',
      });
      await loadData({ silent: true });
    } catch (error) {
      await loadData({ silent: true });
      messageApi.error(
        `${error.message || 'Unable to save permission changes.'} Some roles may not have been updated; the matrix was refreshed from the server.`,
      );
    } finally {
      setSavingMatrix(false);
    }
  };

  const toggleCategoryCollapse = category => {
    setCollapsedCategories(prev => ({ ...prev, [category]: !prev[category] }));
  };

  const roleColumns = [
    {
      title: 'Role',
      dataIndex: 'displayName',
      key: 'displayName',
      width: 280,
      sorter: (a, b) => (a.displayName || '').localeCompare(b.displayName || ''),
      render: (_, role) => (
        <div className={styles.roleCell}>
          <span className={styles.roleDot} style={{ background: role.color || '#64748b' }} />
          <div className={styles.roleMeta}>
            <div className={styles.roleTitleRow}>
              <span className={styles.roleName}>{role.displayName || role.name}</span>
              {role.isSystem ? <Tag style={{ margin: 0, fontSize: 11 }}>System</Tag> : <Tag color="blue" style={{ margin: 0, fontSize: 11 }}>Custom</Tag>}
              {!role.isActive && <Tag color="default" style={{ margin: 0, fontSize: 11 }}>Inactive</Tag>}
            </div>
            {role.description && (
              <Tooltip title={role.description}>
                <span className={styles.roleDescription}>{role.description}</span>
              </Tooltip>
            )}
          </div>
        </div>
      ),
    },
    {
      title: 'Key',
      dataIndex: 'name',
      key: 'name',
      width: 180,
      render: name => <code className={styles.roleKey}>{name}</code>,
    },
    {
      title: 'Level',
      dataIndex: 'level',
      key: 'level',
      width: 120,
      align: 'right',
      sorter: (a, b) => (a.level || 0) - (b.level || 0),
      render: level => (
        <Tooltip title={getAccessTierLabel(level || 0)}>
          <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{level ?? 0}</span>
        </Tooltip>
      ),
    },
    {
      title: 'Members',
      dataIndex: 'userCount',
      key: 'userCount',
      width: 130,
      align: 'right',
      sorter: (a, b) => (a.userCount || 0) - (b.userCount || 0),
      render: (_, role) => {
        const total = Number(role.userCount) || 0;
        const active = Number(role.activeUserCount) || 0;
        return (
          <div>
            <span className={`${styles.memberCount} ${total === 0 ? styles.memberCountZero : ''}`}>
              {total}
            </span>
            {total > 0 && active !== total && (
              <span className={styles.memberSub}>{active} active</span>
            )}
          </div>
        );
      },
    },
    {
      title: 'Permissions',
      key: 'permissions',
      width: 210,
      sorter: (a, b) => getEffectivePermCount(a) - getEffectivePermCount(b),
      render: (_, role) => {
        const wildcard = roleHasWildcard(role);
        const effectiveCount = getEffectivePermCount(role);
        const explicitCount = toSortedPermIds(role.permissions).length;
        const pct = totalPermCount > 0 ? Math.min(100, Math.round((effectiveCount / totalPermCount) * 100)) : 0;
        return (
          <Tooltip
            title={
              wildcard
                ? `Wildcard (*) grants all ${totalPermCount} permissions · ${explicitCount} explicit grant(s)`
                : `${effectiveCount} of ${totalPermCount} permissions explicitly granted`
            }
          >
            <div className={styles.permCell}>
              <div className={styles.permCellTop}>
                <span>{effectiveCount} / {totalPermCount}</span>
                {wildcard && <Tag color="red" style={{ margin: 0, fontSize: 10, lineHeight: '16px' }}>All (*)</Tag>}
              </div>
              <div className={styles.permBar}>
                <div
                  className={styles.permBarFill}
                  style={{
                    width: `${pct}%`,
                    background: wildcard ? 'var(--text-danger, #dc2626)' : (role.color || 'var(--text-brand, #2563eb)'),
                  }}
                />
              </div>
            </div>
          </Tooltip>
        );
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 130,
      align: 'right',
      render: (_, role) => {
        const hasUsers = (Number(role.userCount) || 0) > 0;
        const deleteDisabled = role.isSystem || hasUsers;
        const deleteTip = role.isSystem
          ? 'System roles cannot be deleted'
          : (hasUsers ? 'Reassign members before deleting this role' : 'Delete role');
        if (!canManageRoles) {
          return <Text type="secondary" style={{ fontSize: 12 }}>View only</Text>;
        }
        return (
          <Space size={2}>
            <Tooltip title="Edit role">
              <Button
                type="text"
                size="small"
                aria-label={`Edit ${role.displayName}`}
                icon={<Pencil size={14} />}
                onClick={() => openEditDrawer(role)}
              />
            </Tooltip>
            <Tooltip title="Duplicate as custom role">
              <Button
                type="text"
                size="small"
                aria-label={`Duplicate ${role.displayName}`}
                icon={<Copy size={14} />}
                onClick={() => openCreateDrawer(role)}
              />
            </Tooltip>
            {deleteDisabled ? (
              <Tooltip title={deleteTip}>
                <span>
                  <Button
                    type="text"
                    size="small"
                    danger
                    disabled
                    aria-label={`Delete ${role.displayName}`}
                    icon={<Trash2 size={14} />}
                  />
                </span>
              </Tooltip>
            ) : (
              <Popconfirm
                title={`Delete ${role.displayName}?`}
                description="This removes the custom role and its permission assignments."
                okText="Delete"
                okButtonProps={{ danger: true }}
                onConfirm={() => handleDeleteRole(role)}
              >
                <Tooltip title="Delete role">
                  <Button
                    type="text"
                    size="small"
                    danger
                    aria-label={`Delete ${role.displayName}`}
                    icon={<Trash2 size={14} />}
                  />
                </Tooltip>
              </Popconfirm>
            )}
          </Space>
        );
      },
    },
  ];

  if (loading && roles.length === 0) {
    return <Spinner />;
  }

  return (
    <div className={styles.page}>
      {messageContextHolder}
      {notificationContextHolder}

      <div className={styles.headerRow}>
        <div className={styles.headerText}>
          <h1 className={styles.subtitle}>
            Manage role definitions, member assignments, and module permissions from one place.
          </h1>
          <div className={styles.summaryRow}>
            <span className={styles.summaryItem}><strong>{roles.length}</strong> roles</span>
            <span className={styles.summaryItem}><strong>{totalAssignedUsers}</strong> assigned members</span>
            <span className={styles.summaryItem}><strong>{categories.length}</strong> modules</span>
            <span className={styles.summaryItem}><strong>{totalPermCount}</strong> permissions</span>
          </div>
        </div>

        <div className={styles.headerActions}>
          <Button
            icon={<RefreshCw size={14} />}
            loading={refreshing}
            onClick={() => {
              if (hasUnsavedMatrixChanges) {
                messageApi.warning('Save or discard your unsaved matrix changes before refreshing.');
                return;
              }
              loadData({ silent: true });
            }}
          >
            Refresh
          </Button>
          <Tooltip title={canManageRoles ? '' : 'You need roles_manage permission to create roles'}>
            {canManageRoles ? (
              <Button type="primary" icon={<Plus size={14} />} onClick={() => openCreateDrawer()}>
                New role
              </Button>
            ) : (
              <span>
                <Button type="primary" icon={<Plus size={14} />} disabled>
                  New role
                </Button>
              </span>
            )}
          </Tooltip>
        </div>
      </div>

      {loadError && (
        <Alert
          type="error"
          showIcon
          title="Unable to load roles and permissions"
          description={loadError}
          action={(
            <Button size="small" loading={refreshing} onClick={() => loadData({ silent: true })}>
              Retry
            </Button>
          )}
        />
      )}

      {auditNotices.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title="Role configuration notices"
          description={(
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {auditNotices.map((note, idx) => <li key={idx}>{note}</li>)}
            </ul>
          )}
        />
      )}

      <div className={styles.toolbar}>
        <Segmented
          value={activeTab}
          onChange={setActiveTab}
          options={[
            {
              label: <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Shield size={13} /> Roles</span>,
              value: 'roles',
            },
            {
              label: (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Lock size={13} /> Permission matrix
                  {hasUnsavedMatrixChanges && (
                    <span className={styles.matrixDirtyDot} title="Unsaved changes" />
                  )}
                </span>
              ),
              value: 'matrix',
            },
          ]}
        />

        {activeTab === 'roles' ? (
          <div className={styles.toolbarControls}>
            <Input
              allowClear
              prefix={<Search size={14} style={{ color: 'var(--text-muted, #94a3b8)' }} />}
              placeholder="Search roles..."
              value={roleSearch}
              onChange={e => setRoleSearch(e.target.value)}
              className={styles.searchInput}
            />
            <Select
              value={roleTypeFilter}
              onChange={setRoleTypeFilter}
              className={styles.filterSelect}
              options={[
                { value: 'all', label: 'All role types' },
                { value: 'system', label: 'System roles' },
                { value: 'custom', label: 'Custom roles' },
              ]}
            />
          </div>
        ) : (
          <div className={styles.toolbarControls}>
            <Input
              allowClear
              prefix={<Search size={14} style={{ color: 'var(--text-muted, #94a3b8)' }} />}
              placeholder="Search permissions..."
              value={matrixSearch}
              onChange={e => setMatrixSearch(e.target.value)}
              className={styles.searchInput}
            />
            <Select
              value={matrixCategoryFilter}
              onChange={setMatrixCategoryFilter}
              className={styles.filterSelect}
              options={[
                { value: 'all', label: 'All modules' },
                ...categories.map(cat => ({ value: cat, label: cat })),
              ]}
            />
            <span className={`${styles.unsavedPill} ${hasUnsavedMatrixChanges ? styles.unsavedPillDirty : ''}`} aria-live="polite">
              {hasUnsavedMatrixChanges
                ? `${dirtyRoleIds.size} ${dirtyRoleIds.size === 1 ? 'role' : 'roles'} modified`
                : 'All changes saved'}
            </span>
            <Button
              disabled={!canManageRoles || !hasUnsavedMatrixChanges || savingMatrix}
              onClick={handleDiscardMatrixChanges}
            >
              Discard
            </Button>
            <Button
              type="primary"
              loading={savingMatrix}
              disabled={!canManageRoles || !hasUnsavedMatrixChanges}
              onClick={handleSaveMatrixChanges}
            >
              Save changes
            </Button>
          </div>
        )}
      </div>

      {activeTab === 'roles' && (
        <div className={styles.surface}>
          <Table
            rowKey={getRoleId}
            size="middle"
            columns={roleColumns}
            dataSource={filteredRoles}
            pagination={false}
            scroll={{ x: 960 }}
            locale={{
              emptyText: (
                <div className={styles.emptyState}>
                  <Empty description={
                    (roleSearch || roleTypeFilter !== 'all')
                      ? 'No roles match the current filter'
                      : (loadError ? 'Roles could not be loaded' : 'No roles found')
                  } />
                  {(roleSearch || roleTypeFilter !== 'all') && (
                    <Button
                      size="small"
                      onClick={() => { setRoleSearch(''); setRoleTypeFilter('all'); }}
                    >
                      Clear filters
                    </Button>
                  )}
                  {(!roleSearch && roleTypeFilter === 'all' && loadError) && (
                    <Button size="small" onClick={() => loadData({ silent: true })}>Retry</Button>
                  )}
                </div>
              ),
            }}
          />
        </div>
      )}

      {activeTab === 'matrix' && !canManageRoles && (
        <Alert
          type="info"
          showIcon
          title="View-only permission matrix"
          description="You need the roles_manage permission to change role permissions."
        />
      )}

      {activeTab === 'matrix' && (
        <div className={styles.surface}>
          {Object.keys(filteredMatrixCategories).length === 0 ? (
            <div className={styles.emptyState}>
              <Empty description="No permissions match the current filter" />
              <Button
                size="small"
                onClick={() => { setMatrixSearch(''); setMatrixCategoryFilter('all'); }}
              >
                Clear filters
              </Button>
            </div>
          ) : (
            <div className={styles.matrixScroll}>
              <table className={styles.matrixTable}>
                <thead>
                  <tr>
                    <th scope="col" className={styles.matrixCorner}>Permission</th>
                    {sortedMatrixRoles.map(role => {
                      const roleId = getRoleId(role);
                      const isDirty = dirtyRoleIds.has(roleId);
                      const wildcard = roleHasWildcard(role);
                      const memberCount = Number(role.userCount) || 0;
                      return (
                        <th scope="col" key={roleId}>
                          <div className={styles.matrixRoleHeader}>
                            <span className={styles.matrixRoleTitle}>
                              <span className={styles.matrixRoleDot} style={{ background: role.color || '#64748b' }} />
                              <span>{role.displayName || role.name}</span>
                              {isDirty && <span className={styles.matrixDirtyDot} title="Unsaved changes" />}
                            </span>
                            <span className={styles.matrixRoleSub}>{role.name}</span>
                            <span className={styles.matrixRoleSub}>
                              <Users size={10} style={{ verticalAlign: '-1px', marginRight: 3 }} />
                              {memberCount}{wildcard ? ' · *' : ''}
                            </span>
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(filteredMatrixCategories).map(([category, perms]) => {
                    const isCollapsed = Boolean(collapsedCategories[category]) && !matrixSearch;
                    return (
                      <React.Fragment key={category}>
                        <tr className={styles.matrixCategoryRow}>
                          <td className={styles.matrixPermCell} style={{ background: 'var(--bg-hover, #f8fafc)' }}>
                            <button
                              type="button"
                              className={styles.matrixCategoryBtn}
                              aria-expanded={!isCollapsed}
                              onClick={() => toggleCategoryCollapse(category)}
                            >
                              {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                              <span>{category}</span>
                              <span className={styles.matrixCategoryCount}>({perms.length})</span>
                            </button>
                          </td>
                          {sortedMatrixRoles.map(role => {
                            const roleId = getRoleId(role);
                            const wildcard = roleHasWildcard(role);
                            const roleIdsSet = new Set((role.permissions || []).map(p => String(getPermId(p))));
                            const count = wildcard ? perms.length : perms.filter(p => roleIdsSet.has(String(getPermId(p)))).length;
                            const allSelected = count === perms.length;
                            const bulkDisabled = !canManageRoles || wildcard;
                            const bulkTip = !canManageRoles
                              ? 'You need roles_manage permission to edit permissions'
                              : (wildcard
                                ? `Wildcard (*) already grants all ${category} permissions for ${role.displayName}`
                                : `${allSelected ? 'Clear' : 'Select'} all ${category} permissions for ${role.displayName}`);
                            return (
                              <td key={roleId} style={{ textAlign: 'center', borderLeft: '1px solid var(--bg-tertiary, #f1f5f9)' }}>
                                <Tooltip title={bulkTip}>
                                  {bulkDisabled ? (
                                    <span style={{ display: 'inline-block' }}>
                                      <button
                                        type="button"
                                        className={styles.matrixCatActionBtn}
                                        disabled
                                        aria-label={`${category} permissions for ${role.displayName || role.name}: ${count} of ${perms.length}`}
                                      >
                                        {count}/{perms.length}{wildcard ? ' *' : ''}
                                      </button>
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      className={styles.matrixCatActionBtn}
                                      aria-label={`${allSelected ? 'Clear' : 'Select'} all ${category} permissions for ${role.displayName || role.name}`}
                                      onClick={() => handleToggleMatrixCategoryForRole(roleId, category)}
                                    >
                                      {count}/{perms.length}
                                    </button>
                                  )}
                                </Tooltip>
                              </td>
                            );
                          })}
                        </tr>
                        {!isCollapsed && perms.map(perm => {
                          const permId = String(getPermId(perm));
                          const isWildcard = perm.name === '*' || permIdToName.get(permId) === '*';
                          return (
                            <tr key={permId} className={styles.matrixPermRow}>
                              <th scope="row" className={styles.matrixPermCell}>
                                <span className={styles.matrixPermTitle}>{perm.displayName}</span>
                                {perm.description && (
                                  <span className={styles.matrixPermDesc}>{perm.description}</span>
                                )}
                                <code className={styles.matrixPermKey}>{perm.name}</code>
                              </th>
                                {sortedMatrixRoles.map(role => {
                                  const roleId = getRoleId(role);
                                  const roleIdsSet = new Set((role.permissions || []).map(p => String(getPermId(p))));
                                  const checked = roleIdsSet.has(permId);
                                  const locked = isWildcard && isProtectedWildcardRole(role);
                                  const impliedByWildcard = !checked && !isWildcard && roleHasWildcard(role);
                                  const effectiveChecked = checked || impliedByWildcard;
                                  const disabled = locked || !canManageRoles;
                                  const tip = locked
                                    ? 'Wildcard (*) is locked on system admin roles'
                                    : (!canManageRoles
                                      ? 'You need roles_manage permission to edit permissions'
                                      : (impliedByWildcard ? 'Granted indirectly via wildcard (*). Click to add an explicit grant.' : ''));
                                  const checkButton = (
                                    <button
                                      type="button"
                                      role="checkbox"
                                      aria-checked={effectiveChecked}
                                      aria-label={`${perm.displayName} for ${role.displayName || role.name}${impliedByWildcard ? ' (via wildcard)' : ''}`}
                                      disabled={disabled}
                                      className={`${styles.checkBtn} ${checked ? styles.checkBtnActive : (impliedByWildcard ? styles.checkBtnImplied : '')}`}
                                      onClick={() => handleToggleMatrixPerm(roleId, permId)}
                                    >
                                      {effectiveChecked && <Check size={12} strokeWidth={3} />}
                                    </button>
                                  );
                                  return (
                                    <td key={roleId} className={styles.matrixCheckCell}>
                                      <Tooltip title={tip}>
                                        {disabled ? <span style={{ display: 'inline-block' }}>{checkButton}</span> : checkButton}
                                      </Tooltip>
                                    </td>
                                  );
                                })}
                            </tr>
                          );
                        })}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <Drawer
        open={drawerOpen}
        size={720}
        onClose={() => !savingRole && setDrawerOpen(false)}
        destroyOnHidden
        title={editingRole ? `Edit role: ${editingRole.displayName}` : 'Create role'}
        footer={(
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {editingRole && selectedPermIds.includes(wildcardPermId)
                ? `Full access via wildcard (*) · ${selectedPermIds.length} explicit grant(s)`
                : `${selectedPermIds.length} of ${totalPermCount} permissions selected`}
            </Text>
            <Space>
              <Button disabled={savingRole} onClick={() => setDrawerOpen(false)}>Cancel</Button>
              <Button type="primary" loading={savingRole} onClick={handleSaveRole}>
                {editingRole ? 'Save changes' : 'Create role'}
              </Button>
            </Space>
          </div>
        )}
      >
        <div className={styles.drawerBody}>
          {editingRole && selectedPermIds.includes(wildcardPermId) && (
            <Alert
              type="warning"
              showIcon
              title="Wildcard (*) permission enabled"
              description={
                isProtectedWildcardRole(editingRole)
                  ? 'This system admin role always retains wildcard (*) access across all endpoints.'
                  : 'This role currently grants unrestricted access to all endpoints regardless of individual module toggles.'
              }
            />
          )}

          <div className={styles.drawerSection}>
            <Row gutter={[12, 12]}>
              <Col xs={24} sm={12}>
                <label htmlFor="roleDisplayName" className={styles.drawerFieldLabel}>Display name *</label>
                <Input
                  id="roleDisplayName"
                  value={roleForm.displayName}
                  onChange={e => handleDisplayNameChange(e.target.value)}
                  placeholder="e.g. Finance Analyst"
                />
              </Col>
              <Col xs={24} sm={12}>
                <label htmlFor="roleKey" className={styles.drawerFieldLabel}>Role key</label>
                <Input
                  id="roleKey"
                  value={roleForm.name}
                  disabled={Boolean(editingRole)}
                  onChange={e => setRoleForm(prev => ({ ...prev, name: slugifyRoleKey(e.target.value) }))}
                  placeholder="e.g. finance_analyst"
                />
                {editingRole && (
                  <Text type="secondary" style={{ fontSize: 11 }}>Role keys cannot be changed after creation</Text>
                )}
              </Col>
              <Col xs={12} sm={6}>
                <label htmlFor="roleLevel" className={styles.drawerFieldLabel}>Level (0–100)</label>
                <InputNumber
                  id="roleLevel"
                  min={0}
                  max={100}
                  value={roleForm.level}
                  onChange={value => setRoleForm(prev => ({ ...prev, level: value ?? 0 }))}
                  style={{ width: '100%' }}
                />
              </Col>
              <Col xs={12} sm={8}>
                <label htmlFor="roleColor" className={styles.drawerFieldLabel}>Color</label>
                <div className={styles.colorRow}>
                  <input
                    id="roleColor"
                    type="color"
                    className={styles.colorInput}
                    value={roleForm.color}
                    onChange={e => setRoleForm(prev => ({ ...prev, color: e.target.value }))}
                  />
                  <code style={{ fontSize: 12, color: 'var(--text-secondary, #475569)' }}>{roleForm.color}</code>
                </div>
              </Col>
              <Col xs={24} sm={10}>
                <label htmlFor="roleStatus" className={styles.drawerFieldLabel}>Status</label>
                <Space style={{ height: 32 }}>
                  <Switch
                    id="roleStatus"
                    checked={(!editingRole || editingRole.isSystem) ? true : roleForm.isActive}
                    disabled={!editingRole || Boolean(editingRole.isSystem)}
                    onChange={checked => setRoleForm(prev => ({ ...prev, isActive: checked }))}
                  />
                  <Text style={{ fontSize: 13 }}>
                    {editingRole?.isSystem
                      ? 'Active (system role)'
                      : (!editingRole
                        ? 'Active (new roles start active)'
                        : (roleForm.isActive ? 'Active' : 'Inactive'))}
                  </Text>
                </Space>
              </Col>
              <Col span={24}>
                <label htmlFor="roleDescription" className={styles.drawerFieldLabel}>Description</label>
                <TextArea
                  id="roleDescription"
                  rows={2}
                  value={roleForm.description}
                  onChange={e => setRoleForm(prev => ({ ...prev, description: e.target.value }))}
                  placeholder="Briefly describe what members of this role should access."
                />
              </Col>
            </Row>
          </div>

          <div>
            <div className={styles.permSectionHeader}>
              <Text strong>Module permissions</Text>
              <Input
                allowClear
                prefix={<Search size={14} style={{ color: 'var(--text-muted, #94a3b8)' }} />}
                placeholder="Filter permissions..."
                value={drawerPermSearch}
                onChange={e => setDrawerPermSearch(e.target.value)}
                style={{ width: 240 }}
              />
            </div>

            {Object.keys(filteredDrawerCategories).length === 0 ? (
              <Empty description="No matching permissions" />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {Object.entries(filteredDrawerCategories).map(([category, perms]) => {
                  const catIds = perms.map(p => String(getPermId(p)));
                  const selectedCount = catIds.filter(id => selectedPermIds.includes(id)).length;
                  const allSelected = selectedCount === catIds.length;
                  return (
                    <div key={category} className={styles.permGroupCard}>
                      <div className={styles.permGroupHeader}>
                        <Space size={8}>
                          <Text strong style={{ fontSize: 13 }}>{category}</Text>
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {selectedCount}/{catIds.length}
                          </Text>
                        </Space>
                        <Button
                          size="small"
                          type="link"
                          onClick={() => handleToggleDrawerCategory(category, !allSelected)}
                        >
                          {allSelected ? 'Clear' : 'Select all'}
                        </Button>
                      </div>
                      {perms.map(perm => {
                        const id = String(getPermId(perm));
                        const checked = selectedPermIds.includes(id);
                        const locked = wildcardPermId === id && isProtectedWildcardRole(editingRole);
                        return (
                          <button
                            key={id}
                            type="button"
                            role="checkbox"
                            aria-checked={checked}
                            aria-label={perm.displayName || perm.name}
                            disabled={locked}
                            onClick={() => handleToggleDrawerPerm(id)}
                            className={`${styles.permOption} ${checked ? styles.permOptionSelected : ''}`}
                          >
                            <span
                              className={`${styles.checkBtn} ${checked ? styles.checkBtnActive : ''}`}
                              style={{ marginTop: 2, flexShrink: 0, pointerEvents: 'none' }}
                            >
                              {checked && <Check size={12} strokeWidth={3} />}
                            </span>
                            <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                              <span className={styles.matrixPermTitle}>{perm.displayName}</span>
                              {perm.description && (
                                <span className={styles.matrixPermDesc}>{perm.description}</span>
                              )}
                              <code className={styles.matrixPermKey}>{perm.name}</code>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </Drawer>
    </div>
  );
};

export default RolesPage;
