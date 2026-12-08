import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { ACTIONS_BY_TYPE } from '../../../constants/rulesetActions';
import RuleOptionPicker from './RuleOptionPicker';
import RuleVersionSummary from './RuleVersionSummary';
import { useRead } from './useRuleDetailRead';
import { ruleTime } from './ruleDetailModel.mjs';
import '../../../styles/rulesets-migration.css';

const size = 25;
const statusNames = { READY: 'Ready to compare', NEEDS_TEMPLATE: 'Choose a task template', BLOCKED: 'Needs manual review', MIGRATED: 'Migrated' };
const differenceNames = {
  MATCH_ONLY_LEGACY: 'Matched only by legacy rule', MATCH_ONLY_V2: 'Matched only by replacement',
  SCOPE_ONLY_LEGACY: 'Checked only by legacy rule', SCOPE_ONLY_V2: 'Checked only by replacement',
};
const actionNames = new Map(ACTIONS_BY_TYPE.ASIN.map(item => [item.value, item.label]));

function migrationLink(page, id) {
  const search = new URLSearchParams({ view: 'legacy-migration' });
  if (page > 1) search.set('page', page);
  if (id) search.set('legacy', id);
  return '?' + search;
}

function sellerLabel(rule) {
  return rule.sellerName || (rule.sellerIds?.length ? rule.sellerIds.join(', ') : rule.sellerId) || 'No fixed seller';
}

function ReadStatus({ result }) {
  return result.error ? <section className="rs7-section" role="alert">
    <p>{result.error}</p><button type="button" onClick={result.reload}>Retry</button>
  </section> : <p role="status">Loading legacy rules…</p>;
}

function Inventory({ page, api, onDenied }) {
  const get = useCallback(options => api.legacyList({ page, limit: size }, options), [api, page]);
  const read = useRead('migration-inventory:' + page, get, onDenied);
  if (!read.data) return <ReadStatus result={read}/>;
  const { rules, pagination } = read.data;
  const pages = Math.max(1, Math.ceil(pagination.total / pagination.limit));
  return <section className="rs7-list rs8-inventory" aria-label="Legacy rule inventory">
    <div className="rs7-list-head"><h2>Legacy rules</h2><span>{pagination.total.toLocaleString()} total</span></div>
    {rules.length ? <table className="rs7-table" aria-label="Legacy rules">
      <thead><tr><th scope="col">Rule and seller</th><th scope="col">Legacy execution</th><th scope="col">Migration</th></tr></thead>
      <tbody>{rules.map(rule => <tr key={rule.id}>
        <td><Link className="rs7-rule-name" to={migrationLink(page, rule.id)}>{rule.name}</Link><small className="rs7-meta">{sellerLabel(rule)}</small></td>
        <td>{rule.status === 'MIGRATED' ? 'Retired' : rule.isActive ? 'Active' : 'Paused'}
          {rule.isAutomated && <small className="rs7-meta">{[rule.runFrequency, rule.runTime].filter(Boolean).join(' ') || 'Scheduled'}</small>}</td>
        <td>{statusNames[rule.status] || 'Needs manual review'}</td>
      </tr>)}</tbody>
    </table> : <div className="rs7-empty"><h3>{page === 1 ? 'No legacy rules' : 'No rules on this page'}</h3></div>}
    {(page > 1 || pages > 1) && <nav className="rs7-pagination" aria-label="Legacy rule pages">
      {page > 1 && <Link to={migrationLink(page - 1)}>Previous</Link>}
      <span>Page {page} of {pages}</span>
      {page < pages && <Link to={migrationLink(page + 1)}>Next</Link>}
    </nav>}
  </section>;
}

function Notes({ items }) {
  if (!items?.length) return null;
  return <ul className="rs8-notes">{items.map((text, i) => <li key={i}>{text}</li>)}</ul>;
}

function Comparison({ review, schema, api, onDenied }) {
  const result = review.comparison;
  const rows = [
    ['Products in scope', result.legacyEligible, result.v2Evaluated],
    ['Conditions evaluated', result.legacyEvaluated, result.v2Evaluated],
    ['Products matched', result.legacyMatched, result.v2Matched],
    ['Matched by this rule only', result.legacyOnly, result.v2Only],
    ['Only in this seller scope', result.scopeOnlyLegacy, result.scopeOnlyV2],
  ];
  return <section className="rs7-section" aria-label="Comparison results">
    <h2>{result.equal ? 'Product sets match' : 'Product sets differ'}</h2>
    <div className="rs7-table-wrap"><table className="rs7-table" aria-label="Product comparison">
      <thead><tr><th scope="col">Measure</th><th scope="col">Legacy</th><th scope="col">Replacement</th></tr></thead>
      <tbody>{rows.map(([label, legacy, replacement]) => <tr key={label}><th scope="row">{label}</th><td>{legacy}</td><td>{replacement}</td></tr>)}</tbody>
    </table></div>
    {result.v2Unknown > 0 && <p>Replacement results with insufficient data: {result.v2Unknown}.</p>}
    {result.differences?.length > 0 && <details className="rs8-differences"><summary>View product differences ({result.differences.length} shown)</summary>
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
  const get = useCallback(options => api.legacyHistory(ruleId, {page:1,limit:25}, options), [ruleId,api]);
  const read = useRead('legacy-history:' + ruleId, get, onDenied);
  if (!read.data) return <ReadStatus result={read}/>;
  const records=read.data.history || [];
  return <section className="rs7-section" aria-label="Archived execution history">
    <h3>Archived execution history</h3>
    {records.length ? <div className="rs7-table-wrap"><table className="rs7-table">
      <thead><tr><th scope="col">Executed</th><th scope="col">Status</th>
        <th scope="col">Matched</th><th scope="col">Actions</th></tr></thead>
      <tbody>{records.map(record => <tr key={record.id}>
        <td>{record.executedAt ? ruleTime(record.executedAt) : 'Recorded'}</td>
        <td>{record.status}</td><td>{record.matched ?? 'Unavailable'}</td>
        <td>{record.actioned ?? 'Unavailable'}</td></tr>)}</tbody>
    </table></div> : <p>No archived execution records were found for this rule.</p>}
    {read.data.pagination?.total>records.length && <p className="rs7-note">
      Showing {records.length} of {read.data.pagination.total} saved runs.</p>}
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
    <p>The replacement was created as a draft. Its publication, activation and automatic runs are managed in Rulesets.</p>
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
    <header className="rs7-header"><div><h1>{rule.name}</h1><p>{sellerLabel(rule)}</p></div></header>
    {migrated ? <Receipt rule={rule} receipt={migrated} api={api} onDenied={onDenied}/> : <>
      <section className="rs7-section" aria-label="Legacy rule settings"><h2>Legacy rule settings</h2>
        <dl className="rs7-facts"><dt>Execution</dt><dd>{rule.isActive ? 'Active' : 'Paused'}</dd>
          <dt>Schedule</dt><dd>{rule.isAutomated ? [rule.runFrequency, rule.runTime].filter(Boolean).join(' ') || 'Automatic' : 'Manual'}</dd>
          <dt>Actions</dt><dd>{rule.legacyActions?.map(value => actionNames.get(value) || value).join(', ') || 'None recorded'}</dd></dl>
        <div className="rs7-related">
          <OriginalLinks rule={rule} api={api} onDenied={onDenied}/>
        </div>
      </section>
      {rule.status === 'BLOCKED' || !['READY','NEEDS_TEMPLATE'].includes(rule.status)
        ? <section className="rs7-section"><h2>Manual review required</h2><Notes items={rule.reasons}/><Notes items={rule.warnings}/></section>
        : <section className="rs7-section"><h2>Compare products</h2>
          <p>Both rules will check the current catalog. You can review the matched products before retiring the legacy rule.</p>
          {!review && <Notes items={rule.warnings}/>}
          <fieldset className="rs8-controls" disabled={Boolean(busy) || uncertain || stale}>
            {needsTemplate && (schema.actions?.includes('CREATE_TASK')
              ? <RuleOptionPicker label="Replacement task template" choose="Choose task template" noun="template" collection="templates"
                load={api.templates} selected={templateIds} onChange={choose} onDenied={onDenied}/>
              : <p>Task management access is required to select a replacement template.</p>)}
            <button type="button" className="rs7-primary" disabled={!canCompare} onClick={() => command('compare')}>
              {busy === 'compare' ? 'Comparing products…' : 'Compare both rules'}</button>
          </fieldset>
        </section>}
      {review && <Comparison review={review} schema={schema} api={api} onDenied={onDenied}/>}
      {review?.comparison.equal && review.reviewId && <section className="rs7-section rs7-confirm" aria-label="Approve migration">
        <h2>Approve migration</h2><p>This stops all future execution of the legacy rule, including its schedule. Publishing and activating the replacement are separate steps.</p>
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
  return <Review key={JSON.stringify([rule, schema.actions])} {...{ rule, schema, api, onDenied }} reload={read.reload}/>;
}

export default function LegacyMigrationWorkspace({ api, legacyId, page, allowed }) {
  const [denied, setDenied] = useState(false);
  const onDenied = useCallback(() => setDenied(true), []);
  return <div className="rs8-migration">
    <Link className="rs7-back" to={legacyId ? migrationLink(page) : '/rule-sets'}><ArrowLeft size={16} aria-hidden="true"/>
      {legacyId ? 'Legacy rule migration' : 'All rules'}</Link>
    {denied || !allowed ? <section className="rs7-section" role="alert"><h1>Migration access unavailable</h1>
      <p>Current rule management and catalog access are required.</p>
      {allowed && <button type="button" onClick={() => setDenied(false)}>Check access again</button>}</section>
      : legacyId ? <Detail id={legacyId} api={api} onDenied={onDenied}/>
      : <><header className="rs7-header"><div><h1>Legacy rule migration</h1>
        <p>Review existing ASIN rules and compare their product matches before moving them into Rulesets.</p></div></header>
        <Inventory page={page} api={api} onDenied={onDenied}/></>}
  </div>;
}
