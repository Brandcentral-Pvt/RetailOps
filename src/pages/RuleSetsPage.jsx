import { Spinner } from '@/components/Spinner';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { TaskAutomationRules } from '../modules/tasks/pages/RecurringTasksPage';
import { message } from 'antd';
import {
  Button, Input, Select, Tag, Tooltip,
  Switch, Pagination, Empty, Spin, Table, Drawer, Dropdown, Alert, Modal
} from 'antd';
import { rulesetApi } from '../services/api';
import {
  Plus, Search, PlayCircle, Trash2, Copy, SlidersHorizontal, Zap,
  Activity, Clock, CheckCircle2, Rows3,
  History, Columns, MoreHorizontal, AlertTriangle, XCircle,
  RotateCw
} from 'lucide-react';
import RuleWorkspace from '../modules/rulesets/v2/RuleWorkspace';
import '../styles/rulesets.css';

const RULE_TYPE_OPTIONS = [
  { value: 'ASIN', label: 'ASIN Operations', icon: <Activity size={13} /> },
];

const typeColors = {
  ASIN: {
    bg: 'var(--bc-status-success-bg)',
    color: 'var(--bc-status-success-text)',
    border: 'var(--bc-border-success)',
  },
};

const ruleStatus = rule => rule.isMigrated ? 'retired' : rule.isActive ? 'active' : 'paused';

const ruleSchedule = rule => {
  if (rule.isMigrated) return null;
  return rule.isAutomated ? (rule.runFrequency || 'Daily').toLowerCase() : 'manual';
};

const TypeBadge = ({ type }) => {
  const c = typeColors[type] || typeColors.ASIN;
  return (
    <Tag className="rulesets-badge" style={{ background: c.bg, color: c.color, borderColor: c.border }}>
      {type || 'ASIN'}
    </Tag>
  );
};

const FrequencyBadge = ({ isAutomated, runFrequency }) => {
  if (isAutomated) {
    return (
      <Tag className="rulesets-badge rulesets-badge--auto">
        <Clock size={11} />
        <span>{(runFrequency || 'Daily').toUpperCase()}</span>
      </Tag>
    );
  }
  return (
    <Tag className="rulesets-badge rulesets-badge--manual">
      <span>MANUAL</span>
    </Tag>
  );
};

// A 0 match count is meaningful information ("this rule fired but matched
// nothing"), not an absence, so it stays legible rather than greyed out.
const MatchedCount = ({ matched }) => (
  <span className={matched > 0 ? 'rulesets-count rulesets-count--matched' : 'rulesets-count rulesets-count--zero'}>
    {matched}
  </span>
);

const DENSITY_ORDER = ['compact', 'comfortable', 'roomy'];
const DENSITY_LABELS = { compact: 'Compact', comfortable: 'Comfortable', roomy: 'Roomy' };

const pageSize = 20;

const formatTime = (date) => {
  if (!date) return 'Never';
  const d = new Date(date);
  const now = new Date();
  const diff = now - d;
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
};

const parseRules = (raw) => {
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

function parseRunSummary(raw) {
  try {
    const summary = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return summary ?? {};
  } catch {
    return {};
  }
}

const LegacyRulesets = ({canTaskRules,onTaskRules,onWorkspace}) => {
  const {hasPermission} = useAuth();
  const canReviewMigration = ['rules_view','rules_manage','asinmanager_view'].every(hasPermission);
  const navigate = useNavigate();
  const [rulesets, setRulesets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState('all');
  const [filterAutoRun, setFilterAutoRun] = useState('all');
  const [filterSchedule, setFilterSchedule] = useState('all');
  const [updatedFilter, setUpdatedFilter] = useState({ period: 'all', selectedAt: 0 });
  const [executing, setExecuting] = useState(null);
  const [toggling, setToggling] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [page, setPage] = useState(1);
  const [lastRefreshed, setLastRefreshed] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const latestListRequest = useRef(null);

  // History Drawer State
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [historyRulesetName, setHistoryRulesetName] = useState('');
  const [executionHistory, setExecutionHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Density & Column Visibility (mirror ASIN Manager pattern)
  const [rowDensity, setRowDensity] = useState(() => {
    const saved = localStorage.getItem('rulesets-table-density');
    return DENSITY_ORDER.includes(saved) ? saved : 'comfortable';
  });
  const [visibleColumns, setVisibleColumns] = useState(() => {
    try {
      const saved = localStorage.getItem('rulesets-visible-columns');
      const parsed = saved ? JSON.parse(saved) : {};
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  });

  const cycleRowDensity = useCallback(() => {
    setRowDensity(prev => {
      const next = DENSITY_ORDER[(DENSITY_ORDER.indexOf(prev) + 1) % DENSITY_ORDER.length];
      localStorage.setItem('rulesets-table-density', next);
      return next;
    });
  }, []);

  const toggleColumn = useCallback((key) => {
    setVisibleColumns(prev => {
      const next = { ...prev, [key]: !prev[key] };
      localStorage.setItem('rulesets-visible-columns', JSON.stringify(next));
      return next;
    });
  }, []);

  const columnDefs = useMemo(() => [
    { key: 'name', label: 'Rule Name', required: true },
    { key: 'type', label: 'Entity Type' },
    { key: 'rulesCount', label: 'Rules' },
    { key: 'schedule', label: 'Schedule' },
    { key: 'runs', label: 'Runs' },
    { key: 'matched', label: 'Matched' },
    { key: 'lastRun', label: 'Last Run' },
    { key: 'owner', label: 'Owner' },
    { key: 'updated', label: 'Updated' },
    { key: 'status', label: 'Status' },
    { key: 'actions', label: 'Actions', required: true },
  ], []);

  // An explicit `false` is a deliberate hide. Anything absent stays visible,
  // so a stored preference from an older column set can never blank the table.
  const isColumnVisible = useCallback((key) => columnDefs.some(column => column.key === key && column.required)
    || visibleColumns[key] !== false, [columnDefs, visibleColumns]);

  const readRulesets = useCallback(() => {
    // Only the latest response can replace the current list or clear its loading state.
    const request = rulesetApi.getAll();
    latestListRequest.current = request;
    return request.then(res => {
      if (request !== latestListRequest.current) return;
      setRulesets(res.data || []);
      setLastRefreshed(new Date());
    }).catch(error => {
      if (request === latestListRequest.current) setLoadError(error?.message || 'Could not load rulesets');
    }).finally(() => {
      if (request === latestListRequest.current) {
        setLoading(false);
        setRefreshing(false);
      }
    });
  }, []);

  useEffect(() => {
    void readRulesets();
    return () => { latestListRequest.current = null; };
  }, [readRulesets]);

  const loadRulesets = useCallback((silent = false) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setLoadError(null);
    return readRulesets();
  }, [readRulesets]);

  const loadHistory = useCallback(async (rulesetId, rulesetName) => {
    setShowHistoryDrawer(true);
    setHistoryRulesetName(rulesetName || '');
    setHistoryLoading(true);
    setExecutionHistory([]);
    try {
      const res = await rulesetApi.getHistory(rulesetId);
      setExecutionHistory(res.data || []);
    } catch (e) {
      message.error(e?.message || 'Could not load execution history');
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const filtered = useMemo(() => {
    let list = rulesets;
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(r =>
        (r.name || '').toLowerCase().includes(q) ||
        (r.description || '').toLowerCase().includes(q)
      );
    }
    if (filterStatus !== 'all') list = list.filter(r => ruleStatus(r) === filterStatus);
    if (filterAutoRun !== 'all') list = list.filter(r => !r.isMigrated && (r.isAutomated ? 'auto' : 'manual') === filterAutoRun);
    if (filterSchedule !== 'all') list = list.filter(r => ruleSchedule(r) === filterSchedule);
    if (updatedFilter.period !== 'all') {
      const now = Math.max(updatedFilter.selectedAt, lastRefreshed?.getTime() ?? 0);
      const windows = {
        'hour': 60 * 60 * 1000,
        'day': 24 * 60 * 60 * 1000,
        'week': 7 * 24 * 60 * 60 * 1000,
        'month': 30 * 24 * 60 * 60 * 1000,
      };
      const win = windows[updatedFilter.period];
      if (win) list = list.filter(r => r.updatedAt && (now - new Date(r.updatedAt).getTime()) < win);
    }
    return list;
  }, [rulesets, searchQuery, filterStatus, filterAutoRun, filterSchedule, updatedFilter, lastRefreshed]);

  // The endpoint returns everything at once, so the pager slices client-side
  // and its total is the *filtered* count rather than the unfiltered one.
  const paged = useMemo(() => {
    const total = filtered.length;
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, pageCount);
    return {
      total,
      pageCount,
      page: safePage,
      rows: filtered.slice((safePage - 1) * pageSize, safePage * pageSize),
    };
  }, [filtered, page]);

  const activeCount = useMemo(() => rulesets.filter(r => ruleStatus(r) === 'active').length, [rulesets]);
  const autoCount = useMemo(() => rulesets.filter(r => !r.isMigrated && r.isAutomated).length, [rulesets]);
  const pausedCount = useMemo(() => rulesets.filter(r => ruleStatus(r) === 'paused').length, [rulesets]);

  // Any filter change invalidates the current page number.
  const applySearch = useCallback((value) => {
    setSearchQuery(value);
    setPage(1);
  }, []);

  const applyStatusFilter = useCallback((value) => {
    setFilterStatus(value);
    setPage(1);
  }, []);

  const clearAllFilters = useCallback(() => {
    setSearchQuery('');
    setFilterStatus('all');
    setFilterAutoRun('all');
    setFilterSchedule('all');
    setUpdatedFilter({ period: 'all', selectedAt: 0 });
    setPage(1);
  }, []);

  // KPI strip quick-filter: click a card to filter by that status.
  // "total" shows everything (default).
  const kpiFilter = filterStatus === 'all'
    ? ({ all: 'total', auto: 'auto' })[filterAutoRun]
    : filterAutoRun === 'all' ? filterStatus : null;
  const applyKpiFilter = useCallback((key) => {
    applyStatusFilter(key === 'auto' || key === 'total' ? 'all' : key);
    setFilterAutoRun(key === 'auto' ? 'auto' : 'all');
  }, [applyStatusFilter]);

  const hasActiveFilters = Boolean(searchQuery.trim()) || filterStatus !== 'all' || filterAutoRun !== 'all' || filterSchedule !== 'all' || updatedFilter.period !== 'all';

  const handleToggle = useCallback(async (id, nextActive) => {
    setToggling(id);
    const snapshot = rulesets;
    // Optimistic: revert if the request fails.
    setRulesets(prev => prev.map(r => ((r._id || r.id) === id ? { ...r, isActive: nextActive } : r)));
    try {
      await rulesetApi.toggle(id);
    } catch (e) {
      setRulesets(snapshot);
      message.error(e?.message || 'Could not update status');
    } finally {
      setToggling(null);
    }
  }, [rulesets]);

  const handleDelete = useCallback(async (id, name) => {
    setDeleting(id);
    try {
      await rulesetApi.delete(id);
      setRulesets(prev => prev.filter(r => (r._id || r.id) !== id));
      message.success(`Deleted “${name}”`);
    } catch (e) {
      message.error(e?.message || 'Could not delete ruleset');
    } finally {
      setDeleting(null);
    }
  }, []);

  const handleExecute = useCallback(async (id) => {
    setExecuting(id);
    try {
      await rulesetApi.execute(id);
      message.success('Ruleset executed');
      await loadRulesets(true);
    } catch (e) {
      message.error(e?.message || 'Could not execute ruleset');
    } finally {
      setExecuting(null);
    }
  }, [loadRulesets]);

  const handleDuplicate = useCallback(async (id) => {
    try {
      const res = await rulesetApi.duplicate(id);
      const newId = res.data?._id || res.data?.id;
      if (newId) {
        message.success('Ruleset duplicated');
        navigate(`/rule-sets/${newId}`);
      } else {
        message.error('Duplicate did not return a ruleset id');
      }
    } catch (e) {
      message.error(e?.message || 'Could not duplicate ruleset');
    }
  }, [navigate]);

  const columns = useMemo(() => [
    {
      title: 'RULE NAME',
      dataIndex: 'name',
      key: 'name',
      width: '22%',
      fixed: 'left',
      render: (text, record) => (
        <div className="rulesets-namecell">
          <button
            type="button"
            className="rulesets-name"
            onClick={() => navigate(`/rule-sets/${record._id || record.id}`)}
          >
            {text}
          </button>
        </div>
      )
    },
    {
      title: 'ENTITY TYPE',
      dataIndex: 'type',
      key: 'type',
      width: '10%',
      render: (type) => <TypeBadge type={type} />
    },
    {
      title: 'RULES',
      key: 'rulesCount',
      width: '8%',
      align: 'center',
      render: (_, record) => {
        const rules = parseRules(record.rules);
        return (
          <span className="rulesets-count" aria-label={`${rules.length} rules`}>
            {rules.length}
          </span>
        );
      }
    },
    {
      title: 'SCHEDULE',
      key: 'schedule',
      width: '10%',
      render: (_, record) => record.isMigrated ? 'Stopped' : <FrequencyBadge isAutomated={record.isAutomated} runFrequency={record.runFrequency} />
    },
    {
      title: 'RUNS',
      dataIndex: 'totalRunCount',
      key: 'runs',
      width: '7%',
      align: 'center',
      render: (count) => <span className="rulesets-count">{count || 0}</span>
    },
    {
      title: 'MATCHED',
      key: 'matched',
      width: '8%',
      align: 'center',
      render: (_, record) => {
        const summary = parseRunSummary(record.lastRunSummary);
        return <MatchedCount matched={summary.totalMatched ?? 0} />;
      }
    },
    {
      title: 'LAST RUN',
      dataIndex: 'lastRunAt',
      key: 'lastRun',
      width: '10%',
      render: (date) => (
        <span className="rulesets-lastrun">
          {date ? formatTime(date).toUpperCase() : 'NEVER'}
        </span>
      )
    },
    {
      title: 'OWNER',
      key: 'owner',
      width: '12%',
      render: (_, record) => (
        <span className="rulesets-owner">
          {record.owner || record.createdByName || '—'}
        </span>
      )
    },
    {
      title: 'UPDATED',
      dataIndex: 'updatedAt',
      key: 'updated',
      width: '10%',
      render: (date) => (
        <span className="rulesets-updated">
          {date ? formatTime(date).toUpperCase() : '—'}
        </span>
      )
    },
    {
      title: 'STATUS',
      dataIndex: 'isActive',
      key: 'status',
      width: '9%',
      align: 'center',
      render: (checked, record) => {
        const id = record._id || record.id;
        if (record.isMigrated) return <Tag>Retired</Tag>;
        const busy = toggling === id;
        return (
          <div className="rulesets-statuscell">
            <Tag
              color={checked ? 'success' : 'default'}
              className={`rulesets-status-tag ${checked ? 'rulesets-status-tag--active' : 'rulesets-status-tag--paused'}`}
            >
              {checked ? 'ACTIVE' : 'PAUSED'}
            </Tag>
            <Tooltip title={checked ? 'Pause this rule' : 'Activate this rule'}>
              <Switch
                size="small"
                checked={checked}
                loading={busy}
                aria-label={`${checked ? 'Pause' : 'Activate'} ${record.name}`}
                onChange={(next) => handleToggle(id, next)}
              />
            </Tooltip>
          </div>
        );
      }
    },
    {
      title: 'ACTIONS',
      key: 'actions',
      width: '7%',
      fixed: 'right',
      align: 'right',
      render: (_, record) => {
        const id = record._id || record.id;
        const isExecuting = executing === id;
        const menuItems = record.isMigrated ? [
          { key: 'history', label: 'Execution History', icon: <History size={14} />, onClick: () => loadHistory(id, record.name) },
          ...(canReviewMigration ? [{ key: 'migration', label: 'Review migration', onClick: () =>
            navigate('/rule-sets?' + new URLSearchParams({view:'legacy-migration', legacy:id})) }] : []),
        ] : [
          { key: 'execute', label: 'Run Now', icon: <PlayCircle size={14} />, disabled: isExecuting, onClick: () => handleExecute(id) },
          { key: 'history', label: 'Execution History', icon: <History size={14} />, onClick: () => loadHistory(id, record.name) },
          { key: 'duplicate', label: 'Duplicate', icon: <Copy size={14} />, onClick: () => handleDuplicate(id) },
          { key: 'edit', label: 'Edit', icon: <SlidersHorizontal size={14} />, onClick: () => navigate(`/rule-sets/${id}`) },
          { type: 'divider' },
          {
            key: 'delete',
            label: 'Delete',
            icon: <Trash2 size={14} />,
            danger: true,
            onClick: () => setPendingDelete({ id, name: record.name }),
          },
        ];
        return (
          <Dropdown menu={{ items: menuItems }} placement="bottomRight" trigger={['click']}>
            <Button
              type="text"
              size="small"
              className="rulesets-kebab"
              icon={<MoreHorizontal size={14} />}
              loading={deleting === id}
              aria-label={`Actions for ${record.name}`}
            />
          </Dropdown>
        );
      }
    }
  ].filter(c => isColumnVisible(c.key)), [canReviewMigration, isColumnVisible, handleToggle, handleExecute, handleDuplicate, loadHistory, navigate, executing, toggling, deleting]);

  // Deleting a ruleset also discards its rules and execution history, and the
  // API offers no undo, so the destructive action is confirmed first.
  const confirmDelete = useCallback(() => {
    if (!pendingDelete) return;
    const { id, name } = pendingDelete;
    setPendingDelete(null);
    handleDelete(id, name);
  }, [pendingDelete, handleDelete]);

  return (
    <div className="rulesets-page">
      {/* Toolbar */}
      <div className="rulesets-toolbar">
        <div className="rulesets-toolbar__left">
          <div className="rulesets-toolbar__heading">
            <div className="rulesets-toolbar__title-row">
              <h2 className="rulesets-toolbar__title">Automation Rules</h2>
              <Tag color="green" className="rulesets-env-badge">PRODUCTION</Tag>
            </div>
            <p className="rulesets-toolbar__subtitle">Existing ASIN rules for listing quality, pricing and alerts</p>
          </div>
        </div>
        <div className="rulesets-toolbar__right">
          <Button onClick={onWorkspace}>Rule workspace</Button>
          {canTaskRules&&<Button type="primary" icon={<Zap size={14}/>} onClick={onTaskRules}>Automatic task rules</Button>}
          <Tooltip title="Change row density">
            <Button icon={<Rows3 size={14} aria-hidden="true"/>} onClick={cycleRowDensity}
              aria-label={`Row density: ${DENSITY_LABELS[rowDensity]}`}>
              {DENSITY_LABELS[rowDensity]}
            </Button>
          </Tooltip>
          <Tooltip title="Column Visibility">
            <Dropdown
              menu={{
                items: columnDefs.map(c => ({
                  key: c.key,
                  label: c.label,
                  disabled: c.required,
                  icon: isColumnVisible(c.key) ? <CheckCircle2 size={14} className="rulesets-check" /> : null,
                  onClick: () => toggleColumn(c.key),
                }))
              }}
              placement="bottomRight"
              trigger={['click']}
            >
              <Button
                type="text"
                size="small"
                className="rulesets-iconbtn"
                icon={<Columns size={14} />}
                aria-label="Column visibility"
              />
            </Dropdown>
          </Tooltip>
          <Tooltip title="Refresh">
            <Button
              type="text"
              size="small"
              className="rulesets-iconbtn"
              icon={<RotateCw size={14} className={refreshing ? 'rulesets-spin' : undefined} />}
              onClick={() => loadRulesets(true)}
              loading={refreshing}
              aria-label="Refresh rulesets"
            />
          </Tooltip>
          <Button
            className="rulesets-cta-secondary"
            onClick={() => window.open('/tasks', '_blank')}
            style={{ borderRadius: 8, fontWeight: 600, background: 'linear-gradient(135deg,#ecfeff,#ede9fe)', borderColor: '#bae6fd', color: '#0369a1' }}
          >
            🤖 View generated tasks
          </Button>
          <Button
            type="primary"
            className="rulesets-cta"
            icon={<Plus size={13} />}
            onClick={() => navigate('/rule-sets/new')}
          >
            Create Rule
          </Button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="rulesets-kpi">
        <button
          type="button"
          className={`rulesets-kpi__item ${kpiFilter === 'total' ? 'rulesets-kpi__item--selected' : ''}`}
          onClick={() => applyKpiFilter('total')}
        >
          <div className="rulesets-kpi__icon rulesets-kpi__icon--total"><Zap size={14} /></div>
          <div>
            <div className="rulesets-kpi__label">Total</div>
            <div className="rulesets-kpi__value">{rulesets.length}</div>
          </div>
        </button>
        <button
          type="button"
          className={`rulesets-kpi__item ${kpiFilter === 'active' ? 'rulesets-kpi__item--selected' : ''}`}
          onClick={() => applyKpiFilter('active')}
        >
          <div className="rulesets-kpi__icon rulesets-kpi__icon--active"><CheckCircle2 size={14} /></div>
          <div>
            <div className="rulesets-kpi__label">Active</div>
            <div className="rulesets-kpi__value">{activeCount}</div>
          </div>
        </button>
        <button
          type="button"
          className={`rulesets-kpi__item ${kpiFilter === 'auto' ? 'rulesets-kpi__item--selected' : ''}`}
          onClick={() => applyKpiFilter('auto')}
        >
          <div className="rulesets-kpi__icon rulesets-kpi__icon--auto"><Activity size={14} /></div>
          <div>
            <div className="rulesets-kpi__label">Auto-run</div>
            <div className="rulesets-kpi__value">{autoCount}</div>
          </div>
        </button>
        <button
          type="button"
          className={`rulesets-kpi__item ${kpiFilter === 'paused' ? 'rulesets-kpi__item--selected' : ''}`}
          onClick={() => applyKpiFilter('paused')}
        >
          <div className="rulesets-kpi__icon rulesets-kpi__icon--paused"><AlertTriangle size={14} /></div>
          <div>
            <div className="rulesets-kpi__label">Paused</div>
            <div className="rulesets-kpi__value">{pausedCount}</div>
          </div>
        </button>
      </div>

      {/* Filters */}
      <div className="rulesets-filters">
        <Input
          prefix={<Search size={12} className="rulesets-searchicon" />}
          placeholder="Search rules, descriptions or ..."
          allowClear
          value={searchQuery}
          onChange={e => applySearch(e.target.value)}
          size="small"
          aria-label="Search rulesets"
          className="rulesets-search"
        />
        <Select
          size="small"
          value={filterStatus}
          onChange={applyStatusFilter}
          aria-label="Filter by status"
          className="rulesets-filter-select"
          options={[
            { value: 'all', label: 'All statuses' },
            { value: 'active', label: 'Active' },
            { value: 'paused', label: 'Paused' },
            { value: 'retired', label: 'Retired' },
          ]}
        />
        <Select
          size="small"
          value={filterAutoRun}
          onChange={v => { setFilterAutoRun(v); setPage(1); }}
          aria-label="Filter by auto-run"
          className="rulesets-filter-select"
          options={[
            { value: 'all', label: 'Any auto-run' },
            { value: 'auto', label: 'Auto-run' },
            { value: 'manual', label: 'Manual' },
          ]}
        />
        <Select
          size="small"
          value={filterSchedule}
          onChange={v => { setFilterSchedule(v); setPage(1); }}
          aria-label="Filter by schedule"
          className="rulesets-filter-select"
          options={[
            { value: 'all', label: 'Any schedule' },
            { value: 'daily', label: 'Daily' },
            { value: 'weekly', label: 'Weekly' },
            { value: 'hourly', label: 'Hourly' },
            { value: 'manual', label: 'Manual only' },
          ]}
        />
        <Select
          size="small"
          value={updatedFilter.period}
          onChange={period => { setUpdatedFilter({ period, selectedAt: Date.now() }); setPage(1); }}
          aria-label="Filter by updated time"
          className="rulesets-filter-select"
          options={[
            { value: 'all', label: 'Any time' },
            { value: 'hour', label: 'Last hour' },
            { value: 'day', label: 'Last 24 hours' },
            { value: 'week', label: 'Last week' },
            { value: 'month', label: 'Last month' },
          ]}
        />
        {hasActiveFilters && (
          <Button
            type="text"
            size="small"
            className="rulesets-clearfilters"
            onClick={clearAllFilters}
          >
            Clear filters
          </Button>
        )}
        <div className="rulesets-filters__spacer" />
        <span className="rulesets-refresh-label">
          Updated {lastRefreshed ? formatTime(lastRefreshed).toLowerCase() : '—'}
        </span>
        <Tooltip title="Refresh">
          <button
            type="button"
            className="rulesets-refresh-btn"
            onClick={() => loadRulesets(true)}
            aria-label="Refresh"
          >
            <RotateCw size={12} className={refreshing ? 'rulesets-spin' : undefined} /> Refresh
          </button>
        </Tooltip>
      </div>

      {/* Content */}
      <div className="rulesets-content">
        {loadError ? (
          <Alert
            className="rulesets-error"
            type="error"
            showIcon
            icon={<XCircle size={16} />}
            message="Could not load rulesets"
            description={loadError}
            action={<Button size="small" onClick={() => loadRulesets()}>Retry</Button>}
          />
        ) : loading ? (
          <Spinner />
        ) : filtered.length === 0 ? (
          <div className="rulesets-empty">
            {hasActiveFilters ? (
              <>
                <Empty
                  description={
                    <span className="rulesets-empty__desc">
                      {searchQuery.trim()
                        ? 'No rulesets match your search'
                        : filterStatus === 'all' ? 'No rulesets match these filters' : `No ${filterStatus} rulesets`}
                    </span>
                  }
                />
                <Button
                  type="text"
                  className="rulesets-empty__action"
                  onClick={clearAllFilters}
                >
                  Clear filters
                </Button>
              </>
            ) : (
              <>
                <Empty
                  description={
                    <span className="rulesets-empty__desc">
                      No rulesets yet — create your first automation rule
                    </span>
                  }
                />
                <Button
                  type="primary"
                  className="rulesets-cta rulesets-empty__action"
                  icon={<Plus size={13} />}
                  onClick={() => navigate('/rule-sets/new')}
                >
                  Create First Ruleset
                </Button>
              </>
            )}
          </div>
        ) : (
          <>
            <div
              className="rulesets-tablewrap"
              data-density={rowDensity}
            >
              <Table
                className="rulesets-table"
                columns={columns}
                dataSource={paged.rows}
                rowKey={(record) => record._id || record.id}
                pagination={false}
                size="middle"
                scroll={{ x: 'max-content' }}
                rowClassName={(record) => (record.isActive ? '' : 'is-disabled')}
              />
            </div>

            {paged.total > pageSize && (
              <div className="rulesets-pagination">
                <Pagination
                  size="small"
                  current={paged.page}
                  pageSize={pageSize}
                  total={paged.total}
                  onChange={p => setPage(p)}
                  showSizeChanger={false}
                />
              </div>
            )}
          </>
        )}
      </div>

      <Modal
        title="Delete this ruleset?"
        open={Boolean(pendingDelete)}
        onOk={confirmDelete}
        onCancel={() => setPendingDelete(null)}
        okText="Delete"
        cancelText="Cancel"
        okButtonProps={{ danger: true }}
        destroyOnHidden
      >
        <p className="rulesets-confirmbody">
          <strong>{pendingDelete?.name}</strong> and its execution history will be permanently removed.
          This cannot be undone.
        </p>
      </Modal>

      {/* History Drawer */}
      <Drawer
        className="rulesets-drawer"
        title={historyRulesetName ? `Execution History — ${historyRulesetName}` : 'Execution History'}
        open={showHistoryDrawer}
        onClose={() => setShowHistoryDrawer(false)}
        width={520}
      >
        {historyLoading ? (
          <Spin className="rulesets-drawerspin" />
        ) : executionHistory.length === 0 ? (
          <Empty description="No execution history yet" />
        ) : (
          executionHistory.map((log, i) => {
            // SQL Server returns columns as PascalCase; normalize defensively.
            const status = log.Status || log.status;
            const matched = log.MatchedCount ?? log.matchedCount ?? 0;
            const actioned = log.ActionedCount ?? log.actionedCount ?? 0;
            const triggeredBy = log.TriggeredBy || log.triggeredBy || 'manual';
            const executedAt = log.ExecutedAt || log.executedAt;
            const errMsg = log.ErrorMessage || log.errorMessage;
            const summary = parseRunSummary(log.Summary || errMsg);
            const failed = status !== 'SUCCESS' && status !== 'success';
            return (
              <div key={log.Id || log.id || i} className="rulesets-drawer__item">
                <div className="rulesets-drawer__header">
                  <div className="rulesets-drawer__status">
                    {failed
                      ? <XCircle size={14} className="rulesets-drawer__status-icon rulesets-drawer__status-icon--fail" />
                      : <CheckCircle2 size={14} className="rulesets-drawer__status-icon rulesets-drawer__status-icon--ok" />}
                    <span className="rulesets-drawer__status-text">
                      {failed ? (errMsg ? `Failed: ${String(errMsg).slice(0, 80)}` : 'Failed') : `${matched} matched · ${actioned} actioned`}
                    </span>
                  </div>
                  <span className="rulesets-drawer__time">
                    {executedAt ? new Date(executedAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'}
                  </span>
                </div>
                <div className="rulesets-drawer__meta">
                  <span>Trigger: <strong className="rulesets-drawer__trigger">{triggeredBy}</strong></span>
                  {summary.executionTimeMs && <span>· Time: <strong>{(summary.executionTimeMs / 1000).toFixed(1)}s</strong></span>}
                  {summary.totalEvaluated !== undefined && <span>· Evaluated: <strong>{summary.totalEvaluated}</strong></span>}
                </div>
              </div>
            );
          })
        )}
      </Drawer>
    </div>
  );
};

export default function RuleSetsPage(){
 const {hasPermission}=useAuth();
 const navigate=useNavigate(),[params,setParams]=useSearchParams();
 const canTaskRules=['rules_view','rules_manage','tasks_view','tasks_manage'].every(hasPermission);
 const openTaskRules=()=>setParams({view:'task-automation'});
 if(params.get('view')==='task-automation')return <div className="rulesets-page">
  <div className="rulesets-toolbar"><div className="rulesets-toolbar__heading"><h2 className="rulesets-toolbar__title">Task automation rules</h2><p className="rulesets-toolbar__subtitle">Group matching products by their assigned employee or schedule a published workflow for a fixed portfolio.</p></div><div className="rulesets-toolbar__right">{canTaskRules&&hasPermission('asinmanager_view')&&
   <Link className="rs7-product-rule-link" to="?mode=new&action=create-tasks">Create product task rule</Link>}<Button onClick={()=>setParams({})}>Rule workspace</Button><Button onClick={()=>setParams({view:'asin-rules'})}>ASIN rules</Button>{canTaskRules&&<Button onClick={()=>navigate('/tasks/operations')}>View generated tasks</Button>}</div></div>
  {canTaskRules?<><Alert type="info" showIcon message="Connected to the Tasks module" description="These rules use the same approved schedules and task history as Tasks. Existing ASIN rule actions are not automatically migrated. Only supported conditions are available; external reports must already be configured where required."/><TaskAutomationRules/></>:<Alert type="error" showIcon message="Current rule and task management permissions required."/>}
 </div>;
 if(params.get('view')==='asin-rules')return <LegacyRulesets canTaskRules={canTaskRules} onTaskRules={openTaskRules} onWorkspace={()=>setParams({})}/>;
 return <RuleWorkspace canTaskRules={canTaskRules}/>;
}
