import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, Bell, ChevronRight, ClipboardList, FileText, Plus, RefreshCw, Search, SlidersHorizontal } from 'lucide-react';
import { useAuth } from '../../../contexts/AuthContext';
import { rulesApi as api } from './rulesApi.mjs';
import { revalidateWhenVisible } from './revalidateWhenVisible.mjs';
import { ruleTime, statusLabel } from './ruleDetailModel.mjs';
import { RULE_STARTERS, starterForQuery, starterQuery } from './ruleExperience.mjs';
import LegacyMigrationWorkspace from './LegacyMigrationWorkspace';
import RuleDetail from './RuleDetail';
import RuleEditor from './RuleEditor';
import RuleOperations from './RuleOperations';
import AutomationMonitoring from './AutomationMonitoring';

import '../../../styles/rulesets-v2.css';
import '../../../styles/rulesets-v2-workspace.css';
import '../../../styles/rulesets-v2-experience.css';

// Keep recurring workflows on the same lazy entry as the Tasks schedules route.
const TaskAutomationRules = lazy(() => import('../../tasks/pages/RecurringTasksPage').then(module => ({ default: module.TaskAutomationRules })));

const PAGE_SIZE = 25;
const STATUSES = [
  ['ALL', 'All statuses'], ['ACTIVE', 'Active'], ['PAUSED', 'Paused'], ['DRAFT', 'Draft'],
  ['UNPUBLISHED', 'Needs publication'],
];
const normalizePage = value => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 && number < 100001 ? number : 1;
};

const SUMMARY_ITEMS = [
  ['total','ALL','All rules'], ['active','ACTIVE','Active'], ['paused','PAUSED','Paused'],
  ['draft','DRAFT','Drafts'], ['needsPublication','UNPUBLISHED','Needs publication'],
];
const actionName = action => action === 'CREATE_TASK' ? 'Employee tasks' : action === 'SEND_ALERT' ? 'In-app alert' : action === 'REPORT' ? 'Report' : 'Unavailable';
const sourceName = (sources, key) => sources.find(source => source.key === key)?.label || 'Source unavailable';

function RuleSummary({summary, status, onStatus, loading}) {
  if (!summary && !loading) return null;
  return <section className="rs8-summary" aria-label="Ruleset inventory summary" aria-busy={loading}>
    {SUMMARY_ITEMS.map(([key,value,label]) => <button type="button" key={key}
      aria-label={'Filter rules: ' + label} aria-pressed={status === value}
      disabled={!summary} onClick={() => onStatus(value)}>
      <span>{label}</span><strong>{summary && Number.isFinite(summary[key]) ? summary[key].toLocaleString('en-IN') : '…'}</strong>
    </button>)}
    <p>Counts across authorized rules.</p>
  </section>;
}

function RuleIndex({ list, loading, error, page, search, onSearch, status, onStatus,
  source, action, sort, onSource, onAction, onSort, onReset, sources, actions,
  selectedId, onOpen, onPage, onRetry, canManage, onCreate, onArchive, fullWidth=false, onEditRule }) {
  const rules = list?.rules || [];
  const total = list?.pagination?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = Boolean(search || status !== 'ALL' || source !== 'ALL' || action !== 'ALL');
  return <section className={'rs8-index'+(fullWidth?' rs19-directory-table':'')} aria-label="Rule directory">
    <div className="rs8-index-header">
      <div><h2>Saved rules</h2><p>{loading ? 'Updating…' : total.toLocaleString() + (filtered ? ' matching' : ' total')}</p></div>
      {canManage && <button type="button" onClick={onCreate} className="rs8-add" aria-label="Add rule"><Plus size={18}/></button>}
    </div>
    <div className="rs8-index-filters">
      <label className="rs8-search"><Search size={16} aria-hidden="true"/>
        <input type="search" aria-label="Search saved rules" maxLength={100} value={search}
          placeholder="Search rules" onChange={event => onSearch(event.target.value)}/>
      </label>
      <label className="rs8-filter"><SlidersHorizontal size={15} aria-hidden="true"/>
        <select aria-label="Filter rules by status" value={status} onChange={event => onStatus(event.target.value)}>
          {STATUSES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <details className="rs8-advanced-filters">
        <summary><span>More filters{source !== 'ALL' || action !== 'ALL' || sort !== 'RECENT' ? ' (applied)' : ''}</span></summary>
        <div>
          <label>Data source<select aria-label="Filter rules by source" value={source}
            onChange={event => onSource(event.target.value)}>
            <option value="ALL">All sources</option>
            {sources.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
          </select></label>
          <label>Rule action<select aria-label="Filter rules by action" value={action}
            onChange={event => onAction(event.target.value)}>
            <option value="ALL">All actions</option>
            {actions.map(item => <option key={item} value={item}>{actionName(item)}</option>)}
          </select></label>
          <label>Sort by<select aria-label="Sort rules" value={sort} onChange={event => onSort(event.target.value)}>
            <option value="RECENT">Recently updated</option><option value="NAME">Name (A to Z)</option>
            <option value="OLDEST">Oldest created</option>
          </select></label>
        </div>
      </details>
      {(filtered || sort !== 'RECENT') && <button className="rs8-clear-filters" type="button" onClick={onReset}>Clear filters</button>}
    </div>
    {error && <div role="alert" className="rs8-index-message"><p>{error.message}</p>
      <button type="button" onClick={onRetry}>Retry rule list</button></div>}
    {!error && loading && <p role="status" className="rs8-index-message">Loading saved rules…</p>}
    {!error && !loading && <div className="rs8-index-scroll">
      {rules.length ? fullWidth ? <div className="rs7-table-wrap rs19-table-scroll" role="region" aria-label="Saved rules table" tabIndex={0}>
        <table className="rs7-table rs19-table" aria-label="Saved rules">
          <thead><tr><th scope="col">Ruleset name</th><th scope="col">Status</th><th scope="col">Action</th><th scope="col">Data source</th><th scope="col">Seller scope</th><th scope="col">Version</th><th scope="col">Last updated</th><th scope="col">Actions</th></tr></thead>
          <tbody>{rules.map(rule=><tr key={rule.id}>
            <td><Link className="rs19-rule-name" to={'?rule='+encodeURIComponent(rule.id)}
              onClick={event=>{if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();onOpen(rule.id);}}>{rule.name}</Link>
              {rule.publishedName&&rule.publishedName!==rule.name&&<small className="rs7-meta">Published: {rule.publishedName}</small>}</td>
            <td><span className={'rs7-status rs7-status-'+rule.state.toLowerCase()}>{statusLabel(rule.state)}</span></td>
            <td>{actionName(rule.action)}</td><td>{sourceName(sources,rule.source)}</td>
            <td>{rule.sellerScope==='ALL_ASSIGNED'?'All assigned sellers':Number.isSafeInteger(rule.sellerCount)?rule.sellerCount+' selected':'View scope'}</td>
            <td>{rule.publishedVersion?'v'+rule.publishedVersion:'Draft v'+rule.draftVersion}{rule.needsPublication&&<small className="rs7-meta rs19-pending">Needs publication</small>}</td>
            <td className="rs19-time">{ruleTime(rule.updatedAtUtc)}</td>
            <td><div className="rs19-inline-actions"><button type="button" aria-label={'Open '+rule.name} onClick={()=>onOpen(rule.id)}>Open</button>
              {canManage&&<button type="button" aria-label={'Edit '+rule.name} onClick={()=>onEditRule(rule.id)}>Edit</button>}</div></td>
          </tr>)}</tbody>
        </table>
      </div> : <ul className="rs8-rule-list">
        {rules.map(rule => <li key={rule.id} className={'rs16-rule-card' + (selectedId === rule.id ? ' rs8-rule-selected' : '')}>
          <Link to={'?rule=' + encodeURIComponent(rule.id)}
            aria-current={selectedId === rule.id ? 'page' : undefined}
            onClick={event => {
              if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault(); onOpen(rule.id);
            }}
            className="rs8-rule-link rs16-rule-entry">
            <div className="rs16-entry-title"><span>{rule.name}</span><ChevronRight size={15} aria-hidden="true"/></div>
          </Link>
          <div className="rs8-rule-meta">
              <span className={'rs7-status rs7-status-' + rule.state.toLowerCase()}>{statusLabel(rule.state)}</span>
              <span>{actionName(rule.action)}</span>
            </div>
            {rule.source && <p className="rs8-rule-source">{sourceName(sources, rule.source)}</p>}
            {rule.publishedName && rule.publishedName !== rule.name &&
              <p className="rs8-rule-source">Published name: {rule.publishedName}</p>}
            <div className="rs8-rule-submeta"><span>{rule.publishedVersion ?
              'Published v' + rule.publishedVersion : 'Draft v' + rule.draftVersion}</span>
              <span>{ruleTime(rule.updatedAtUtc)}</span></div>
            {rule.needsPublication && rule.publishedVersion != null &&
              <p className="rs8-pending-publication">Draft v{rule.draftVersion} needs publication</p>}
        </li>)}
      </ul> : <div className="rs8-empty"><ClipboardList size={24} aria-hidden="true"/>
        <strong>No rules found</strong>
        <p>{filtered ? 'Clear filters to broaden your search.' : 'Create a rule to start monitoring products.'}</p>
      </div>}
    </div>}
    {total > PAGE_SIZE && !error && <nav className="rs8-index-pagination" aria-label="Rule directory pages">
      <button type="button" disabled={page <= 1 || loading} onClick={() => onPage(page - 1)}>Previous</button>
      <span>{page} of {pages}</span>
      <button type="button" disabled={page >= pages || loading} onClick={() => onPage(page + 1)}>Next</button>
    </nav>}
    {canManage && <div className="rs8-index-footer">
      <button type="button" onClick={onArchive}>Legacy archive <ArrowUpRight size={14} aria-hidden="true"/></button>
    </div>}
  </section>;
}

const starterIcons = { REPORT: FileText, CREATE_TASK: ClipboardList, SEND_ALERT: Bell };

function WorkspaceHome({ schema, canManage, onCreateAction }) {
  return <section className="rs19-quick-start" aria-label="Rule workspace start">
    {canManage&&<div><h2>Quick create</h2><p>Choose an action to start a new draft.</p></div>}
    {canManage && <>
      <div className="rs16-starters rs19-starters">
        {RULE_STARTERS.filter(item => schema.actions.includes(item.action)).map(item => {
          const Icon = starterIcons[item.action];
          return <div key={item.action} className="rs16-starter">
            <Icon size={20} aria-hidden="true"/>
            <div className="rs18-starter-copy"><button type="button" aria-describedby={'rs18-start-'+item.action}
              onClick={() => onCreateAction(item.action)}><strong>{item.label}</strong></button>
              <small id={'rs18-start-'+item.action}>{item.description}</small></div>
            <ChevronRight size={16} aria-hidden="true"/>
          </div>;
        })}
      </div>

    </>}
    {!canManage && <p className="rs16-home-note">You have read-only access to the authorized rule definitions.</p>}
  </section>;
}

function RulePanel({ id, mode, schema, detail, loading, error, refresh, onSaved, onCancel, onEdit,
  onChanged, onDenied, onDirtyChange, hasPermission, initialAction, editorSession, onCreateAction, onOpenRule, legacyId, page, onArchive, initialRunId, initialSection, refreshToken,onOpenNative }) {
  const canManage = Boolean(schema?.automaticDispatch) && hasPermission('rules_manage');
  const editing = mode === 'new' || mode === 'edit';
  const canEdit = canManage && (mode !== 'new' || schema.actions.includes(initialAction));
  if (mode === 'archive') {
    if (!schema && hasPermission('rules_manage')) return <p role="status" className="rs8-loading">Loading workspace permissions…</p>;
    return <LegacyMigrationWorkspace key={legacyId || 'list'} api={api}
      allowed={canManage && hasPermission('asinmanager_view')} legacyId={legacyId} page={page} refreshToken={refreshToken}/>;
  }
  if (!schema) return <p role="status" className="rs8-loading">Loading workspace permissions…</p>;
  if(mode==='task-automation')return canManage&&hasPermission('tasks_view')&&hasPermission('tasks_manage')?<Suspense fallback={<p role="status">Loading recurring workflows…</p>}><TaskAutomationRules/></Suspense>:<p role="alert">Rule and task management access is required for recurring workflows.</p>;
  if(mode==='monitoring')return canManage?<AutomationMonitoring api={api} onDenied={onDenied} onOpen={onOpenRule} onOpenNative={onOpenNative} canManageTasks={hasPermission('tasks_view')&&hasPermission('tasks_manage')} refreshToken={refreshToken}/>:<p role="alert">Rule management access is required for monitoring.</p>;
  if(mode==='operations')return canManage?<RuleOperations api={api} schema={schema} onDenied={onDenied} onOpen={onOpenRule} onChanged={onChanged} refreshToken={refreshToken}/>:<p role="alert">Rule management access is required for the automation overview.</p>;
  if (editing && !canEdit) return <section className="rs7-section" role="alert">
    <h2>Rule access unavailable</h2><p>Your current permissions do not allow you to create or change this rule.</p>
  </section>;
  if (mode === 'new') return <div className="rs8-work-area rs16-editor-area"><h2 className="rs8-editor-title">Create rule</h2>
    <RuleEditor key={'new:' + initialAction + ':' + editorSession} schema={schema}
      detail={null} api={api} initialAction={initialAction} onDirtyChange={onDirtyChange}
      onSaved={onSaved} onCancel={onCancel} onDenied={onDenied}/></div>;
  if (!id) return <WorkspaceHome schema={schema} canManage={canManage} onCreateAction={onCreateAction}/>;
  if (loading && !detail) return <p className="rs8-loading" role="status">Loading rule details…</p>;
  if (error && !detail) return <section className="rs7-section" role="alert"><h2>Rule unavailable</h2>
    <p>{error.message}</p><button type="button" onClick={refresh}>Retry rule details</button>
    {error.status === 404 && canManage && <button type="button" onClick={() => onArchive(id)}>Look in legacy archive</button>}
  </section>;
  if (!detail) return null;
  if (editing) return <div className="rs8-work-area rs16-editor-area">
    <h2 className="rs8-editor-title">Edit draft</h2>
    {error && <p className="rs7-note" role="status">Your saved draft changed or access could not be refreshed. Saving checks the latest revision.</p>}
    <RuleEditor key={id + ':' + detail.draftVersion} schema={schema} detail={detail} api={api}
      onDirtyChange={onDirtyChange} onSaved={onSaved}
      onCancel={onCancel} onDenied={onDenied}/>
  </div>;
  return <div className="rs8-work-area">
    {error && <p className="rs7-note" role="status">Current rule information could not be refreshed. Retry before changing this rule.</p>}
    <RuleDetail key={id+':'+(initialRunId||'')+':'+(initialSection||'')} rule={detail} schema={schema} api={api} canManage={canManage}
      initialRunId={initialRunId} initialSection={initialSection}
      onEdit={onEdit} onChanged={onChanged} onDenied={onDenied} canSchedule={hasPermission('tasks_manage')}/>
  </div>;
}

function UnifiedWorkspace({ hasPermission }) {
  const [params, setParams] = useSearchParams();
  const ruleId = params.get('rule') || null;
  const mode = params.get('view') === 'task-automation' ? 'task-automation' : params.get('view') === 'operations' ? 'operations' : params.get('view') === 'monitoring' ? 'monitoring' : params.get('view') === 'legacy-migration' || params.has('legacy') ? 'archive'
    : params.get('mode') === 'new' ? 'new'
      : params.get('mode') === 'edit' && ruleId ? 'edit' : 'detail';
  const initialAction = starterForQuery(params.get('action'));
  const [page, setPage] = useState(1);
  const [directoryVisible,setDirectoryVisible]=useState(true);
  const archivePage = normalizePage(params.get('page'));
  const [editorSession, setEditorSession] = useState(0);
  const panelRef = useRef(null);
  const focusPanel = useRef(false);
  const leaveRef = useRef(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('ALL');
  const [source, setSource] = useState('ALL');
  const [action, setAction] = useState('ALL');
  const [sort, setSort] = useState('RECENT');
  const [delayedSearch, setDelayedSearch] = useState('');
  const [schema, setSchema] = useState(null);
  const [listResult, setListResult] = useState(null);
  const [detailResult, setDetailResult] = useState(null);
  const [schemaError, setSchemaError] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [denied, setDenied] = useState(false);
  const [leaveTo, setLeaveTo] = useState(null);
  const editingSnapshot = useRef(null);
  const editingIdentity = useRef(null);
  const readAllowed = hasPermission('rules_view') && hasPermission('asinmanager_view');
  const canManage = Boolean(schema?.automaticDispatch) && hasPermission('rules_manage');
  const listMode=mode==='detail'&&!ruleId;
  const recurringMode=mode==='task-automation';
  const operationsMode=mode==='operations'||mode==='monitoring'||recurringMode;
  const showDirectory=mode!=='archive'&&!operationsMode&&(listMode||directoryVisible);
  const listKey=JSON.stringify([page,delayedSearch,status,source,action,sort,refresh]);
  const detailIdentity=JSON.stringify([ruleId,mode]);
  const detailKey=JSON.stringify([detailIdentity,refresh]);
  const list=listResult?.key===listKey?listResult.data:null;
  const indexError=listResult?.key===listKey?listResult.error:null;
  const loadingList=listResult?.key!==listKey;
  const currentDetail=detailResult?.identity===detailIdentity&&detailResult.data?.id===ruleId?detailResult.data:null;
  const detailError=detailResult?.key===detailKey?detailResult.error:null;
  const loadingDetail=Boolean(ruleId)&&detailResult?.key!==detailKey;
  const deny = useCallback(() => {
    setSchema(null);setListResult(null);setDetailResult(null);setSchemaError(null);
    editingSnapshot.current = null;setLeaveTo(null);
    setDirty(false);setDenied(true);
  }, [setSchema, setListResult, setDetailResult, setSchemaError, setLeaveTo, setDirty, setDenied]);
  const reload = useCallback(() => setRefresh(n => n + 1), [setRefresh]);

  // A search always runs against the entire authorized portfolio, not just
  // whichever page happened to be visible in the browser.
  useEffect(() => {
    const timer = setTimeout(() => { setPage(1); setDelayedSearch(search); }, 250);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    if (!readAllowed || denied) return;
    const controller = new AbortController();
    api.schema({ signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) {setSchema(result);setSchemaError(null);}
    }).catch(error => {
      if (!controller.signal.aborted) {
        if ([401,403].includes(error.status)) deny(); else setSchemaError(error);
      }
    });
    return () => controller.abort();
  }, [readAllowed, denied, refresh, deny]);

  useEffect(() => {
    if (!readAllowed || denied || !showDirectory) return;
    const controller = new AbortController();
    api.list({ page, limit: PAGE_SIZE, search: delayedSearch, state: status, source, action, sort }, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setListResult({key:listKey,data,error:null}); })
      .catch(error => { if (!controller.signal.aborted) {
        if ([401,403].includes(error.status)) deny(); else setListResult({key:listKey,data:null,error});
      } });
    return () => controller.abort();
  }, [readAllowed, denied, showDirectory, page, delayedSearch, status, source, action, sort, listKey, deny]);

  useEffect(() => {
    const identity = mode === 'edit' ? ruleId : null;
    if (editingIdentity.current !== identity) editingSnapshot.current = null;
    editingIdentity.current = identity;
  }, [ruleId, mode]);
  useEffect(() => {
    if (!readAllowed || denied || !ruleId || mode === 'archive' || mode === 'new' || (mode==='operations'||mode==='monitoring'||mode==='task-automation')) return;
    const controller = new AbortController();
    // Preserve the mounted rule work panel during background revalidation.
    // Remounting RuleDetail on every focus destroyed open trigger approvals.
    // A different rule ID is masked by currentDetail below.
    api.detail(ruleId, { signal: controller.signal }).then(async result => {
      if (controller.signal.aborted) return;
      if (mode === 'edit') {
        const frozen = editingSnapshot.current;
        if (frozen && frozen.draftVersion !== result.draftVersion) {
          await api.version(ruleId, frozen.draftVersion, { signal: controller.signal });
          if (controller.signal.aborted) return;
        }
        editingSnapshot.current ??= result;
        setDetailResult({key:detailKey,identity:detailIdentity,data:editingSnapshot.current,error:null});
      } else setDetailResult({key:detailKey,identity:detailIdentity,data:result,error:null});
    }).catch(error => { if (!controller.signal.aborted) {
      if ([401,403].includes(error.status)) deny();
      else setDetailResult(previous=>({key:detailKey,identity:detailIdentity,
        data:previous?.identity===detailIdentity?previous.data:null,error}));
    } });
    return () => controller.abort();
  }, [readAllowed, denied, ruleId, mode, detailKey, detailIdentity, deny]);

  useEffect(() => {
    if (!readAllowed || denied) return;
    return revalidateWhenVisible(reload);
  }, [readAllowed, denied, reload]);

  // Only explicit navigation moves focus. A background refresh must not move
  // the operator away from the condition or approval they are working on.
  useEffect(() => {
    if (!focusPanel.current) return;
    focusPanel.current = false;
    if (window.matchMedia('(max-width: 900px)').matches) {
      panelRef.current?.focus({ preventScroll:true });
      panelRef.current?.scrollIntoView({ block:'start' });
    }
  }, [ruleId, mode, initialAction, editorSession]);
  useEffect(() => {
    if (!leaveTo) return;
    leaveRef.current?.focus({ preventScroll:true });
    leaveRef.current?.scrollIntoView({ block:'nearest' });
  }, [leaveTo]);
  useEffect(() => {
    if (!dirty) return;
    const protect = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [dirty]);
  const applyNavigation = useCallback(target => {
    focusPanel.current = true;
    if (target.mode === 'new') setEditorSession(value => value + 1);
    editingSnapshot.current = null;
    setDirty(false);setLeaveTo(null);setParams(target);
  }, [setParams, setEditorSession, setDirty, setLeaveTo]);
  const navigate = useCallback(target => {
    if (dirty) { setLeaveTo(target); return; }
    applyNavigation(target);
  }, [dirty, applyNavigation, setLeaveTo]);
  const openRule = (id,options={}) => navigate({ rule:id,...(options.runId?{run:options.runId}:{}),...(['automation','automation-issues'].includes(options.section)?{section:options.section}:{}) });
  const newRule = () => navigate({ mode: 'new' });
  const createAction = action => navigate(starterQuery(action));
  const archive = () => navigate({ view: 'legacy-migration' });
  const edit = () => navigate(ruleId ? { rule: ruleId, mode: 'edit' } : { mode: 'new' });
  const done = result => {
    editingSnapshot.current = null;setDirty(false);setLeaveTo(null);
    setDetailResult(null);setParams({ rule: result.id });reload();
  };
  const selectStatus = value => {setStatus(value);setPage(1);};
  const clearFilters = () => {setSearch('');setDelayedSearch('');setStatus('ALL');setSource('ALL');setAction('ALL');setSort('RECENT');setPage(1);};
  if (denied) return <section className="rs7-workspace rs8-workspace" role="alert">
    <h1>Rule access unavailable</h1>
    <p>Your permission to view or manage this rule has changed. Private previews and rule details were cleared.</p>
    <button type="button" onClick={() => {setDenied(false);reload();}}>Check access again</button>
  </section>;
  if (!readAllowed) return <section className="rs7-workspace rs8-workspace" role="alert">
    <h1>Rulesets unavailable</h1><p>Current catalog and rule permissions are required.</p>
  </section>;

  return <div className="rs7-workspace rs8-workspace" data-testid="unified-rulesets">
    <header className="rs8-topbar rs19-header">
      <div><h1>Rulesets</h1><p>Manage product rules and automation.</p></div>
      <div className="rs8-top-actions">
        <button type="button" onClick={reload} aria-label="Refresh rules"><RefreshCw size={16}/> Refresh</button>
        {schema && !canManage && <span className="rs16-view-only">View only</span>}
        {canManage && <button type="button" className="rs7-primary" onClick={newRule}><Plus size={16} aria-hidden="true"/> Create rule</button>}
      </div>
    </header>
    <nav className="rs19-workspace-nav" aria-label="Rulesets views">
      <button type="button" aria-current={listMode?'page':undefined} onClick={()=>navigate({})}>Rulesets list</button>
      {canManage&&<button type="button" aria-current={mode==='operations'?'page':undefined} onClick={()=>navigate({view:'operations'})}>Automation overview</button>}
      {canManage&&<button type="button" aria-current={mode==='monitoring'?'page':undefined} onClick={()=>navigate({view:'monitoring'})}>Performance dashboard</button>}
      {canManage&&hasPermission('tasks_view')&&hasPermission('tasks_manage')&&<button type="button" aria-current={recurringMode?'page':undefined} onClick={()=>navigate({view:'task-automation'})}>Recurring workflows</button>}
      {canManage&&<button type="button" aria-current={mode==='archive'?'page':undefined} onClick={archive}>Archived rules</button>}
      {mode!=='archive'&&!listMode&&!operationsMode&&<button type="button" className="rs19-directory-toggle" aria-pressed={directoryVisible} onClick={()=>setDirectoryVisible(v=>!v)}>{directoryVisible?'Hide rule directory':'Show rule directory'}</button>}
    </nav>
    {leaveTo && <div className="rs8-leave" role="group" aria-label="Unsaved changes" ref={leaveRef} tabIndex={-1}>
      <strong>Discard unsaved changes?</strong><span>Your rule edits have not been saved.</span>
      <button type="button" onClick={() => setLeaveTo(null)}>Keep editing</button>
      <button type="button" onClick={() => applyNavigation(leaveTo)}>Discard changes</button>
    </div>}
    {schemaError && <p className="rs7-error" role="alert">Could not refresh workspace permissions. <button type="button" onClick={reload}>Retry permissions</button></p>}
    {listMode&&<RuleSummary summary={list?.summary} status={status} onStatus={selectStatus} loading={loadingList}/>}
    <div className={'rs8-layout'+(listMode||!showDirectory?' rs19-full-layout':' rs19-detail-layout')}>
      {showDirectory&&<RuleIndex fullWidth={listMode} onEditRule={id=>navigate({rule:id,mode:'edit'})} list={list} loading={loadingList} error={indexError} page={page} search={search}
        onSearch={setSearch} status={status} onStatus={selectStatus}
        sources={schema?.sources || []} actions={schema?.actions || []}
        source={source} action={action} sort={sort} onSource={value => {setSource(value);setPage(1);}}
        onAction={value => {setAction(value);setPage(1);}} onSort={value => {setSort(value);setPage(1);}} onReset={clearFilters}
        selectedId={ruleId} onOpen={openRule} onPage={setPage} onRetry={reload}
        canManage={canManage} onCreate={newRule} onArchive={archive}/>}
      <section className={'rs8-canvas'+(listMode?' rs19-home-canvas':'')+(operationsMode?' rs19-operations-canvas':'')} aria-label="Rule workspace" ref={panelRef} tabIndex={-1}>
        <RulePanel id={ruleId} mode={mode} schema={schema} detail={currentDetail}
          error={detailError} loading={loadingDetail} refresh={reload} onSaved={done}
          onCancel={() => navigate(ruleId ? {rule: ruleId} : {})}
          onEdit={edit} onChanged={reload} onDenied={deny} onDirtyChange={setDirty}
          hasPermission={hasPermission} initialAction={initialAction} editorSession={editorSession}
          onCreateAction={createAction} onOpenRule={openRule} onOpenNative={(plan,run)=>navigate({view:'task-automation',plan,...(run?{occurrence:run}:{})})} legacyId={params.get('legacy')} page={archivePage}
          initialRunId={params.get('run')} initialSection={params.get('section')} refreshToken={refresh}
          onArchive={id => navigate({view: 'legacy-migration', legacy: id})}/>
      </section>
    </div>
  </div>;
}

export default function RuleWorkspace() {
  const { user, hasPermission } = useAuth();
  return <UnifiedWorkspace key={user?.Id || user?._id || 'anonymous'} hasPermission={hasPermission}/>;
}
