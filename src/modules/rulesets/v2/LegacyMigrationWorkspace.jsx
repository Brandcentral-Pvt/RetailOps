import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, RefreshCw, Search, CheckCircle2, AlertTriangle } from 'lucide-react';
import { ACTIONS_BY_TYPE } from '../../../constants/rulesetActions';
import RuleOptionPicker from './RuleOptionPicker';
import RuleVersionSummary, { Conditions } from './RuleVersionSummary';
import { useRead } from './useRuleDetailRead';
import { ruleTime, statusLabel } from './ruleDetailModel.mjs';
import { MIGRATION_FILTERS, migrationFilters, migrationLink, differenceCount, executionLabel, migrationReviewKey } from './legacyMigrationModel.mjs';
import '../../../styles/rulesets-migration.css';

const size = 25;
const statusNames = { READY: 'Ready to compare', NEEDS_TEMPLATE: 'Choose a task template', BLOCKED: 'Needs manual review', MIGRATED: 'Migrated' };
const differenceNames = {
  MATCH_ONLY_LEGACY: 'Matched only by legacy rule', MATCH_ONLY_V2: 'Matched only by replacement',
  SCOPE_ONLY_LEGACY: 'Checked only by legacy rule', SCOPE_ONLY_V2: 'Checked only by replacement',
};
const actionNames = new Map(ACTIONS_BY_TYPE.ASIN.map(item => [item.value, item.label]));

function sellerLabel(rule) {
  return rule.sellerName || (rule.sellerIds?.length ? rule.sellerIds.join(', ') : rule.sellerId) || 'No fixed seller';
}

function ReadStatus({ result }) {
  return result.error ? <section className="rs7-section" role="alert">
    <p>{result.error}</p><button type="button" onClick={result.reload}>Retry</button>
  </section> : <p role="status">Loading legacy rules…</p>;
}

function MigrationStatus({ rule }) {
  const tone=rule.status==='MIGRATED'?'active':rule.status==='READY'?'active':'paused';
  return <span className={'rs7-status rs7-status-'+tone}>{statusNames[rule.status] || 'Needs manual review'}</span>;
}

function Inventory({ page, api, onDenied, filters, refreshToken }) {
  const {search,state}=filters;
  const navigate=useNavigate();
  const listLegacy=api.legacyList;
  const get = useCallback(options => listLegacy({ page, limit: size, search, state }, options), [listLegacy,page,search,state]);
  const read = useRead(JSON.stringify(['migration-inventory',page,search,state,refreshToken]), get, onDenied);
  const { rules=[], pagination, summary } = read.data || {};
  const pages = Math.max(1, Math.ceil((pagination?.total || 0) / (pagination?.limit || size)));
  function applyFilters(event) {
    event.preventDefault();
    const values=new FormData(event.currentTarget);
    navigate(migrationLink(1,null,{search:String(values.get('search')||'').trim(),state:String(values.get('state')||'ALL')}));
  }
  return <section className="rs8-inventory" aria-label="Legacy rule inventory">
    <div className="rs8-migration-summary" aria-label="Legacy migration summary">
      {MIGRATION_FILTERS.map(([value,label,key])=><Link className={'rs8-migration-stat'+(state===value?' selected':'')}
        aria-current={state===value?'page':undefined} key={value} to={migrationLink(1,null,{search,state:value})}>
        <span>{label}</span><strong>{summary?.[key]?.toLocaleString() ?? '…'}</strong>
      </Link>)}
    </div>
    <div className="rs8-archive-card">
      <div className="rs7-list-head"><div><h2>Legacy rules</h2><p>{pagination?pagination.total.toLocaleString()+' matching rules':'Loading inventory…'}</p></div>
        <button type="button" className="rs8-archive-refresh" onClick={read.reload}><RefreshCw size={16} aria-hidden="true"/> Refresh inventory</button></div>
      <form className="rs8-archive-filters" onSubmit={applyFilters} key={JSON.stringify([search,state])}>
        <label>Search legacy rules<span className="rs8-archive-search"><Search size={16} aria-hidden="true"/>
          <input type="search" name="search" maxLength={100} defaultValue={search} placeholder="Rule name, ID or stored seller"/></span></label>
        <label>Migration status<select name="state" defaultValue={state}>{MIGRATION_FILTERS.map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label>
        <button type="submit" className="rs7-primary">Apply filters</button>
        {(search||state!=='ALL')&&<Link className="rs8-archive-clear" to={migrationLink()}>Clear filters</Link>}
      </form>
      {!read.data ? <ReadStatus result={read}/> : <>
        {rules.length ? <div className="rs7-table-wrap rs8-archive-table" role="region" tabIndex={0} aria-label="Legacy rules table">
          <table className="rs7-table" aria-label="Legacy rules">
            <thead><tr><th scope="col">Rule</th><th scope="col">Seller</th><th scope="col">Legacy execution</th><th scope="col">Migration status</th><th scope="col">Last execution</th><th scope="col">Replacement</th></tr></thead>
            <tbody>{rules.map(rule => <tr key={rule.id}>
              <td><Link className="rs7-rule-name" to={migrationLink(page,rule.id,filters)}>{rule.name}</Link><small className="rs7-meta">{rule.legacyActions?.map(value=>actionNames.get(value)||value).join(', ')||'No recorded action'}</small></td>
              <td>{sellerLabel(rule)}</td>
              <td><span className={'rs7-status'+(rule.status==='MIGRATED'?'':rule.isActive?' rs7-status-active':' rs7-status-paused')}>{executionLabel(rule)}</span>
                {rule.status!=='MIGRATED'&&rule.isAutomated&&<small className="rs7-meta">{[rule.runFrequency,rule.runTime].filter(Boolean).join(' ')||'Scheduled'}</small>}</td>
              <td><MigrationStatus rule={rule}/>{rule.status==='BLOCKED'&&rule.reasons?.[0]&&<small className="rs7-meta">{rule.reasons[0]}</small>}</td>
              <td>{rule.lastRunAt?ruleTime(rule.lastRunAt):'Not recorded'}{rule.totalRunCount!=null&&<small className="rs7-meta">{rule.totalRunCount.toLocaleString()} recorded runs</small>}</td>
              <td>{rule.targetRuleId?<><Link to={'/rule-sets?'+new URLSearchParams({rule:rule.targetRuleId})}>Open replacement</Link>{rule.targetState&&<small className="rs7-meta">{statusLabel(rule.targetState)}</small>}</>:rule.status==='MIGRATED'?'Access unavailable':'Not created'}</td>
            </tr>)}</tbody>
          </table>
        </div>:<div className="rs7-empty"><h3>{search||state!=='ALL'?'No matching legacy rules':page===1?'No legacy rules':'No rules on this page'}</h3>
          {(search||state!=='ALL')&&<p>Change or clear the filters to review other rules.</p>}</div>}
        {(page>1||pages>1)&&<nav className="rs7-pagination" aria-label="Legacy rule pages">
          {page>1&&<Link to={migrationLink(page-1,null,filters)}>Previous</Link>}
          <span>Page {page} of {pages}</span>
          {page<pages&&<Link to={migrationLink(page+1,null,filters)}>Next</Link>}
          {page>pages&&<Link to={migrationLink(1,null,filters)}>First page</Link>}
        </nav>}
      </>}
    </div>
  </section>;
}

function Notes({ items }) {
  if (!items?.length) return null;
  return <ul className="rs8-notes">{items.map((text, i) => <li key={i}>{text}</li>)}</ul>;
}

function Comparison({ review, schema, api, onDenied }) {
  const result = review.comparison;
  const discrepancies=differenceCount(result);
  const rows = [
    ['Products in scope', result.legacyEligible, result.v2Evaluated],
    ['Conditions evaluated', result.legacyEvaluated, result.v2Evaluated],
    ['Products matched', result.legacyMatched, result.v2Matched],
    ['Matched by this rule only', result.legacyOnly, result.v2Only],
    ['Only in this seller scope', result.scopeOnlyLegacy, result.scopeOnlyV2],
  ];
  return <section className="rs7-section" aria-label="Comparison results">
    <div className={'rs8-comparison-banner '+(result.equal?'match':'different')}>
      {result.equal?<CheckCircle2 size={22} aria-hidden="true"/>:<AlertTriangle size={22} aria-hidden="true"/>}
      <div><h2>{result.equal ? 'Product sets match' : 'Product sets differ'}</h2>
        <p>{result.equal?'The current catalog comparison found no scope or match differences. Review the proposed replacement before approval.':'Migration is blocked. Review the differences and resolve the underlying data or rule definition before comparing again.'}</p></div>
    </div>
    <div className="rs8-compare-metrics">
      <div><span>Legacy matches</span><strong>{result.legacyMatched.toLocaleString()}</strong></div>
      <div><span>Replacement matches</span><strong>{result.v2Matched.toLocaleString()}</strong></div>
      <div><span>Difference entries</span><strong>{discrepancies.toLocaleString()}</strong></div>
      <div><span>Insufficient data</span><strong>{result.v2Unknown.toLocaleString()}</strong></div>
    </div>
    <div className="rs7-table-wrap"><table className="rs7-table" aria-label="Product comparison">
      <thead><tr><th scope="col">Measure</th><th scope="col">Legacy</th><th scope="col">Replacement</th></tr></thead>
      <tbody>{rows.map(([label, legacy, replacement]) => <tr key={label}><th scope="row">{label}</th><td>{legacy}</td><td>{replacement}</td></tr>)}</tbody>
    </table></div>
    {result.v2Unknown > 0 && <p>Replacement results with insufficient data: {result.v2Unknown}. Unknown measurements are not proof of product recovery or a successful task.</p>}
    {result.differences?.length > 0 && <details className="rs8-differences"><summary>View product differences ({result.differences.length} shown)</summary>
      <p className="rs7-note">Showing {result.differences.length.toLocaleString()} of {discrepancies.toLocaleString()} difference entries. A product can appear in more than one category.</p>
      <div className="rs7-table-wrap" tabIndex={0} role="region" aria-label="Product differences">
        <table className="rs7-table"><caption className="rs7-sr-only">Product differences</caption>
          <thead><tr><th scope="col">ASIN</th><th scope="col">Catalog record</th><th scope="col">Difference</th></tr></thead>
          <tbody>{result.differences.map((item, i) => <tr key={i}><td>{item.asin || 'Unavailable'}</td>
            <td>{item.catalogId}</td><td>{differenceNames[item.kind] || item.kind}</td></tr>)}</tbody>
        </table></div></details>}
    {review.config && <><h3>Proposed replacement</h3><RuleVersionSummary version={{ config: review.config }} schema={schema} api={api} onDenied={onDenied}/></>}
    <Notes items={review.warnings}/>
  </section>;
}

function LegacyRunHistory({ ruleId, api, onDenied }) {
  const [page,setPage]=useState(1);
  const getHistory=api.legacyHistory;
  const get = useCallback(options => getHistory(ruleId, {page,limit:size}, options), [ruleId,getHistory,page]);
  const read = useRead('legacy-history:' + ruleId + ':' + page, get, onDenied);
  if (!read.data) return <ReadStatus result={read}/>;
  const records=read.data.history || [];
  const pages=Math.max(1,Math.ceil(read.data.pagination.total/read.data.pagination.limit));
  return <section className="rs7-section" aria-label="Archived execution history">
    <h3>Archived execution history</h3>
    {records.length ? <div className="rs7-table-wrap"><table className="rs7-table">
      <thead><tr><th scope="col">Executed</th><th scope="col">Status</th>
        <th scope="col">Trigger</th><th scope="col">Matched</th><th scope="col">Actions</th></tr></thead>
      <tbody>{records.map(record => <tr key={record.id}>
        <td>{record.executedAt ? ruleTime(record.executedAt) : 'Recorded'}</td>
        <td>{record.status}</td><td>{record.trigger || 'Recorded'}</td><td>{record.matched ?? 'Unavailable'}</td>
        <td>{record.actioned ?? 'Unavailable'}</td></tr>)}</tbody>
    </table></div> : <p>No archived execution records were found for this rule.</p>}
    <p className="rs7-note">{read.data.pagination.total.toLocaleString()} saved runs. History is read-only.</p>
    {(pages>1||page>1)&&<nav aria-label="Archived execution pages" className="rs7-pagination">
      <button type="button" disabled={page<=1} onClick={()=>setPage(p=>p-1)}>Previous runs</button>
      <span>Page {page} of {pages}</span>
      <button type="button" disabled={page>=pages} onClick={()=>setPage(p=>p+1)}>Next runs</button>
    </nav>}
  </section>;
}
function OriginalLinks({ rule, api, onDenied }) {
  const [opened,setOpened] = useState(false);
  return <div>
    <button type="button" onClick={() => setOpened(value=>!value)}>
      {opened ? 'Hide legacy execution history' : 'View legacy execution history'}
    </button>
    {opened && <LegacyRunHistory key={rule.id} ruleId={rule.id} api={api} onDenied={onDenied}/>}
  </div>;
}

function Receipt({ rule, receipt, api, onDenied }) {
  return <section className="rs7-section" aria-label="Migration complete"><h2>Legacy execution retired</h2>
    <p>The legacy rule is permanently retired. The replacement was originally created as an inactive draft; it can only run after publication and activation in Rulesets.</p>
    {(receipt.targetState||receipt.state)&&<p>Current replacement status: <strong>{statusLabel(receipt.targetState||receipt.state)}</strong></p>}
    {!receipt.targetRuleId&&<p>The replacement is not available with your current access. The migration history is still retained.</p>}
    {receipt.appliedAtUtc && <p className="rs7-note">Migrated {ruleTime(receipt.appliedAtUtc)}</p>}
    <div className="rs7-related">{receipt.targetRuleId && <Link to={'/rule-sets?' + new URLSearchParams({ rule: receipt.targetRuleId })}>Open replacement rule</Link>}
      <OriginalLinks rule={rule} api={api} onDenied={onDenied}/></div>
  </section>;
}

function Review({ rule, schema, api, onDenied, reload }) {
  const [templateIds, setTemplateIds] = useState([]);
  const [review, setReview] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const controller = useRef(null);
  useEffect(() => () => controller.current?.abort(), []);

  const needsTemplate = rule.status === 'NEEDS_TEMPLATE';
  const getTemplates=api.templates;
  const loadTemplates=useCallback(options=>getTemplates({...options,source:'AMAZON_CATALOG'}),[getTemplates]);
  const canCompare = rule.status === 'READY' || (needsTemplate && schema.actions?.includes('CREATE_TASK') && templateIds.length === 1);
  function choose(ids) {
    if (busy || uncertain) return;
    setTemplateIds(ids); setReview(null); setConfirmed(false); setError('');
  }

  async function command(kind) {
    if (controller.current || stale) return;
    if (kind === 'compare' && (!canCompare || uncertain)) return;
    if (kind === 'apply' && (!review?.reviewId || !review.comparison.equal || !confirmed)) return;
    const attempt = new AbortController();
    controller.current = attempt;
    const options = { signal: attempt.signal };
    setBusy(kind); setError('');
    if (kind === 'compare') { setConfirmed(false); setReview(null); }
    try {
      if (kind === 'compare') {
        const result = await api.compareLegacy(rule.id, needsTemplate ? { templateVersionId: templateIds[0] } : {}, options);
        if (!attempt.signal.aborted) setReview(result);
      } else {
        const result = await api.migrateLegacy(rule.id, review.reviewId, options);
        if (!attempt.signal.aborted) { setReceipt(result); setUncertain(false); }
      }
    } catch (e) {
      if (attempt.signal.aborted) return;
      if (e.status === 401 || e.status === 403) { onDenied(e); return; }
      if (e.status === 409 || e.status === 404) {
        setStale(true); setReview(null); setConfirmed(false); setUncertain(false);
        setError(e.message + ' Reload the legacy rule before continuing.');
      } else if (kind === 'apply' && (!e.status || e.status >= 500)) {
        setUncertain(true);
        setError('The migration outcome could not be confirmed. Retry the same migration to check its result.');
      } else setError(e.message || 'The request could not be completed.');
    } finally {
      if (!attempt.signal.aborted) setBusy('');
      if (controller.current === attempt) controller.current = null;
    }
  }

  const migrated = receipt || rule.cutover || (rule.status === 'MIGRATED' && { targetRuleId: rule.targetRuleId });
  return <>
    <header className="rs7-header rs8-migration-detail-header"><div><h1>{rule.name}</h1><p>{sellerLabel(rule)}</p></div>
      {migrated?<MigrationStatus rule={{status:'MIGRATED'}}/>:<MigrationStatus rule={rule}/>}</header>
    {migrated ? <Receipt rule={rule} receipt={migrated} api={api} onDenied={onDenied}/> : <>
      <section className="rs7-section" aria-label="Legacy rule settings"><h2>Legacy rule settings</h2>
        <dl className="rs7-facts"><dt>Execution</dt><dd>{rule.isActive ? 'Active' : 'Paused'}</dd>
          <dt>Schedule</dt><dd>{rule.isAutomated ? [rule.runFrequency, rule.runTime].filter(Boolean).join(' ') || 'Automatic' : 'Manual'}</dd>
          <dt>Actions</dt><dd>{rule.legacyActions?.map(value => actionNames.get(value) || value).join(', ') || 'None recorded'}</dd>
          <dt>Last execution</dt><dd>{rule.lastRunAt?ruleTime(rule.lastRunAt):'Not recorded'}</dd>
          <dt>Recorded runs</dt><dd>{rule.totalRunCount??'Unavailable'}</dd></dl>
        {rule.mappedCondition&&<div className="rs8-mapped-condition"><h3>Mapped conditions</h3>
          <p className="rs7-note">Proposed catalog translation. Compare products to verify it against the legacy rule.</p>
          <Conditions node={rule.mappedCondition} fields={schema.sources?.find(source=>source.key==='AMAZON_CATALOG')?.fields}/>
        </div>}
        <div className="rs7-related">
          <OriginalLinks rule={rule} api={api} onDenied={onDenied}/>
        </div>
      </section>
      {rule.status === 'BLOCKED' || !['READY','NEEDS_TEMPLATE'].includes(rule.status)
        ? <section className="rs7-section rs8-migration-blocked"><h2>Manual review required</h2><Notes items={rule.reasons}/><Notes items={rule.warnings}/>
          <p>The legacy rule has not been retired. Resolve the incompatible settings before migrating it. Do not activate a separate replacement while the legacy rule is still running.</p></section>
        : <section className="rs7-section"><h2>Compare products</h2>
          <p>Compare the current catalog without creating tasks or executing actions. The replacement preserves the reviewed seller scope; it does not expand to all assigned sellers.</p>
          {!review && <Notes items={rule.warnings}/>}
          <fieldset className="rs8-controls" disabled={Boolean(busy) || uncertain || stale}>
            {needsTemplate && (schema.actions?.includes('CREATE_TASK')
              ? <RuleOptionPicker label="Replacement task template" choose="Choose task template" noun="template" collection="templates"
                load={loadTemplates} selected={templateIds} onChange={choose} onDenied={onDenied}/>
              : <p>Task management access is required to select a replacement template.</p>)}
            <button type="button" className="rs7-primary" disabled={!canCompare} onClick={() => command('compare')}>
              {busy === 'compare' ? 'Comparing products…' : 'Compare both rules'}</button>
          </fieldset>
        </section>}
      {review && <Comparison review={review} schema={schema} api={api} onDenied={onDenied}/>}
      {review?.comparison.equal && review.reviewId && <section className="rs7-section rs7-confirm" aria-label="Approve migration">
        <h2>Approve migration</h2><p>This permanently retires the legacy execution and schedule, then creates an inactive replacement draft. The old schedule is not copied. Publication, activation and configuring a new schedule are separate steps.</p>
        <label className="rs8-ack"><input type="checkbox" checked={confirmed} disabled={Boolean(busy) || uncertain}
          onChange={e => setConfirmed(e.target.checked)}/>I reviewed the seller, conditions and replacement action.</label>
        <button type="button" className="rs7-primary" disabled={!confirmed || Boolean(busy)}
          onClick={() => command('apply')}>{busy === 'apply' ? 'Applying migration…' : uncertain ? 'Retry same migration' : 'Retire legacy rule and create draft'}</button>
      </section>}
      {error && <div className="rs7-error" role="alert"><p>{error}</p>
        {stale && <button type="button" onClick={reload}>Reload legacy rule</button>}</div>}
    </>}
  </>;
}

function Detail({ id, api, onDenied }) {
  const get = useCallback(async options => {
    const [rule, schema] = await Promise.all([api.legacyDetail(id, options), api.schema(options)]);
    return { rule, schema };
  }, [id, api]);
  const read = useRead('migration:' + id, get, onDenied);
  if (!read.data) return <ReadStatus result={read}/>;
  const { rule, schema } = read.data;
  return <Review key={migrationReviewKey(rule,schema.actions)} {...{ rule, schema, api, onDenied }} reload={read.reload}/>;
}

export default function LegacyMigrationWorkspace({ api, legacyId, page, allowed, refreshToken }) {
  const [params]=useSearchParams();
  const filters=migrationFilters(params);
  const [denied, setDenied] = useState(false);
  const onDenied = useCallback(() => setDenied(true), [setDenied]);
  return <div className="rs8-migration">
    <Link className="rs7-back" to={legacyId ? migrationLink(page,null,filters) : '/rule-sets'}><ArrowLeft size={16} aria-hidden="true"/>
      {legacyId ? 'Legacy rule migration' : 'All rules'}</Link>
    {denied || !allowed ? <section className="rs7-section" role="alert"><h1>Migration access unavailable</h1>
      <p>Current rule management and catalog access are required.</p>
      {allowed && <button type="button" onClick={() => setDenied(false)}>Check access again</button>}</section>
      : legacyId ? <Detail id={legacyId} api={api} onDenied={onDenied}/>
      : <><header className="rs7-header"><div><h1>Legacy rule migration</h1>
        <p>Review existing ASIN rules and compare their product matches before moving them into Rulesets.</p></div></header>
        <Inventory page={page} api={api} onDenied={onDenied} filters={filters} refreshToken={refreshToken}/></>}
  </div>;
}
