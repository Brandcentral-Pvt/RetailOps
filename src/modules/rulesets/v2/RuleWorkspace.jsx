import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowUpRight, ListFilter, Plus } from 'lucide-react';
import { useAuth } from '../../../contexts/AuthContext';
import { rulesApi as api } from './rulesApi.mjs';
import { revalidateWhenVisible } from './revalidateWhenVisible.mjs';
import { ruleTime, statusLabel } from './ruleDetailModel.mjs';
import LegacyMigrationWorkspace from './LegacyMigrationWorkspace';
import RuleDetail from './RuleDetail';
import RuleEditor from './RuleEditor';
import RuleTrigger from './RuleTrigger';
import '../../../styles/rulesets-v2.css';

const PAGE_SIZE = 25;
function searchFor(id, edit = false) {
  return '?' + new URLSearchParams({ rule: id, ...(edit && { mode: 'edit' }) });
}

function RuleList({ data, page, goPage }) {
  const { rules, pagination } = data;
  const pages = Math.max(1, Math.ceil(pagination.total / PAGE_SIZE));
  return <section className="rs7-list" aria-label="Saved rules">
    <div className="rs7-list-head"><h2>Saved rules</h2><span>{pagination.total.toLocaleString()} total</span></div>
    {rules.length ? <div className="rs7-table-wrap">
      <table className="rs7-table rs7-rules-table"><caption className="rs7-sr-only">Saved rules</caption>
        <thead><tr><th scope="col">Rule name</th><th scope="col">Status</th><th scope="col">Version</th><th scope="col">Last updated</th></tr></thead>
        <tbody>{rules.map(rule => <tr key={rule.id}>
          <td><Link className="rs7-rule-name" to={searchFor(rule.id)}>{rule.name}</Link>
            <small className="rs7-mobile-updated">Updated {ruleTime(rule.updatedAtUtc)}</small></td>
          <td><span className={'rs7-status rs7-status-' + rule.state.toLowerCase()}>{statusLabel(rule.state)}</span></td>
          <td>{rule.publishedVersion ? 'Published v' + rule.publishedVersion : 'Draft v' + rule.draftVersion}
            {rule.publishedVersion && rule.draftVersion !== rule.publishedVersion ? <small className="rs7-meta">Draft v{rule.draftVersion}</small> : null}</td>
          <td>{ruleTime(rule.updatedAtUtc)}</td>
        </tr>)}</tbody>
      </table></div> : <div className="rs7-empty"><ListFilter size={28} aria-hidden="true"/>
        <h3>{page === 1 ? 'No saved rules yet' : 'No rules on this page'}</h3>
        <p>{page === 1 ? 'Rules saved in this workspace will appear here.' : 'Return to the previous page to see available rules.'}</p>
      </div>}
    {(pages > 1 || page > 1) && <nav className="rs7-pagination" aria-label="Saved rules pages">
      <button type="button" disabled={page === 1} onClick={() => goPage(page - 1)}>Previous</button>
      <span>Page {page} of {pages}</span>
      <button type="button" disabled={page >= pages} onClick={() => goPage(page + 1)}>Next</button></nav>}
  </section>;
}

function WorkspaceScreen({ id, mode, taskAction, page, setParams, canTaskRules, hasPermission }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [denied, setDenied] = useState(false);
  const editingSnapshot = useRef(null);
  const deny = useCallback(() => { editingSnapshot.current = null; setData(null); setError(null); setDenied(true); }, []);
  const reload = useCallback(() => { setError(null); setRefresh(n => n + 1); }, []);
  const readAllowed = hasPermission('rules_view') && hasPermission('asinmanager_view');
  const list = !id && mode !== 'new';
  useEffect(() => {
    if (!readAllowed || denied) return;
    let active;
    async function read(background = false) {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      const options = { signal: controller.signal };
      try {
        const [schema, result] = await Promise.all([
          api.schema(options),
          id ? api.detail(id, options) : list ? api.list({ page, limit: PAGE_SIZE }, options) : Promise.resolve(null),
        ]);
        if (controller.signal.aborted) return;
        if (mode === 'edit') {
          const original = editingSnapshot.current;
          if (original && original.draftVersion !== result.draftVersion) {
            // The user may still be editing fields from the previous version. Check access to it too.
            await api.version(id, original.draftVersion, options);
            if (controller.signal.aborted) return;
          }
          editingSnapshot.current ??= result;
        }
        setData({ schema, result: editingSnapshot.current ?? result });
        setError(null);
      } catch (e) {
        if (controller.signal.aborted) return;
        if ([401,403].includes(e.status)) deny();
        else {
          const transient = !e.status || e.status >= 500;
          if (!(background && transient && (mode === 'new' || mode === 'edit'))) setData(null);
          setError(e);
        }
      }
    }
    void read();
    const unsubscribe = revalidateWhenVisible(() => read(true));
    return () => { active?.abort(); unsubscribe(); };
  }, [id, list, mode, page, readAllowed, denied, refresh, deny]);

  const canManage = Boolean(data?.schema.automaticDispatch) && hasPermission('rules_manage');
  const editor = mode === 'new' || mode === 'edit';
  const inaccessible = denied || !readAllowed || (data && editor && (!canManage || (taskAction && !data.schema.actions.includes('CREATE_TASK'))));
  const goto = id => setParams({ rule: id });
  const heading = list ? 'Rulesets' : editor ? (id ? 'Edit draft' : 'Create rule') : 'Rule workspace';
  return <div className="rs7-workspace">
    {!list && <Link to="/rule-sets" className="rs7-back"><ArrowLeft size={16} aria-hidden="true"/> All rules</Link>}
    <header className="rs7-header">
      <div><h1>{heading}</h1>{list && <p>Choose which products need attention and what happens when they match.</p>}</div>
      {list && canManage && <button className="rs7-primary" type="button" onClick={() => setParams({ mode: 'new' })}><Plus size={16} aria-hidden="true"/>Create rule</button>}
    </header>
    {data && error && editor && <p className="rs7-note" role="status">Could not refresh access. Your edits are still here. Previewing or saving checks your access again.</p>}
    {inaccessible ? <div className="rs7-section" role="alert">
      <h2>Rule access unavailable</h2><p>Your current permissions do not allow this view.</p>
      {readAllowed && denied && <button type="button" onClick={() => setDenied(false)}>Check access again</button>}
    </div> : !data && error ? <div className="rs7-section" role="alert"><p>{error.message}</p><button type="button" onClick={reload}>Retry</button></div>
      : !data ? <p className="rs7-note" role="status">Loading rules…</p>
      : list ? <RuleList data={data.result} page={page} goPage={n => setParams(n === 1 ? {} : { page: n })}/>
      : editor ? <RuleEditor schema={data.schema} detail={data.result} api={api} taskAction={taskAction}
        onSaved={result => goto(result.id)} onCancel={() => id ? goto(id) : setParams({})} onDenied={deny}/>
      : <RuleDetail rule={data.result} schema={data.schema} api={api} canManage={canManage} onDenied={deny}
        onEdit={() => setParams({ rule: id, mode: 'edit' })} onChanged={reload}>
        {onOpenRun => <RuleTrigger rule={data.result} schema={data.schema} api={api}
          canSchedule={hasPermission('tasks_manage')} onAccessDenied={deny} onOpenRun={onOpenRun} onRuleChanged={reload}/>}
      </RuleDetail>}
    {list && <nav className="rs7-related" aria-label="Other rules">
      {canManage && <Link to="?view=legacy-migration">Migrate legacy rules <ArrowUpRight size={14} aria-hidden="true"/></Link>}
      <Link to="?view=asin-rules">Legacy ASIN rules <ArrowUpRight size={14} aria-hidden="true"/></Link>
      {canTaskRules && <Link to="?view=task-automation">Automatic task rules <ArrowUpRight size={14} aria-hidden="true"/></Link>}
    </nav>}
  </div>;
}

export default function RuleWorkspace({ canTaskRules }) {
  const { user, hasPermission } = useAuth();
  const [params, setParams] = useSearchParams();
  const id = params.get('rule') || null;
  const mode = id ? (params.get('mode') === 'edit' ? 'edit' : 'detail') : (params.get('mode') === 'new' ? 'new' : 'list');
  const taskAction = mode === 'new' && params.get('action') === 'create-tasks';
  const number = Number(params.get('page'));
  const page = mode === 'list' && Number.isSafeInteger(number) && number >= 1 && number <= 100000 ? number : 1;
  if (params.get('view') === 'legacy-migration') {
    const legacyId = params.get('legacy');
    const allowed = ['rules_view', 'rules_manage', 'asinmanager_view'].every(hasPermission);
    return <LegacyMigrationWorkspace key={JSON.stringify([user, legacyId, page])}
      api={api} legacyId={legacyId} page={page} allowed={allowed}/>;
  }
  // Navigation and account changes must dispose of rendered evidence, outstanding reads and unsaved edits together.
  return <WorkspaceScreen key={JSON.stringify([user, id, mode, taskAction, page])} {...{ id, mode, taskAction, page, setParams, canTaskRules, hasPermission }}/>;
}
