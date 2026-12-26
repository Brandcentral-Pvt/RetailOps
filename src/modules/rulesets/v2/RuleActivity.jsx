import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { evidenceValue, failureLabel, manualRetry, named, ruleTime, sourceFor, statusLabel, runNeedsRecovery, runStatusLabel } from './ruleDetailModel.mjs';
import { RunSellerCoverage } from './RuleTaskAssignments';
import RuleVersionSummary from './RuleVersionSummary';
import { useRead, useRuleOptionLabels } from './useRuleDetailRead';

const TaskDetailModal = lazy(() => import('../../tasks/components/TaskDetailModal'));
const PAGE_SIZE = 25;

function ReadStatus({ result, label }) {
  if (result.error) return <p role="alert" className="rs7-error">{result.error}{' '}
    <button type="button" onClick={result.reload}>Try again</button></p>;
  return <p role="status" className="rs7-note">Loading {label}…</p>;
}

function PageNav({ pagination, onPage, label }) {
  if (!pagination || pagination.total <= pagination.limit) return null;
  const { page, limit, total } = pagination;
  return <nav className="rs7-pagination" aria-label={label}>
    <button type="button" disabled={page === 1} onClick={() => onPage(page - 1)}>Previous</button>
    <span>Page {page} of {Math.ceil(total / limit)}</span>
    <button type="button" disabled={page * limit >= total} onClick={() => onPage(page + 1)}>Next</button>
  </nav>;
}

function Version({ id, number, api, schema, sellerNames, templateNames, onDenied, onClose, backLabel = 'Back to change history' }) {
  const request = useCallback(options => api.version(id, number, options), [api, id, number]);
  const result = useRead(id + ':' + number, request, onDenied);
  return <section aria-label={'Saved version ' + number} className="rs7-section">
    <button type="button" onClick={onClose}>{backLabel}</button>
    <h3>Version {number}</h3>
    {result.data ? <><h4>{result.data.config.name}</h4>
      <RuleVersionSummary version={result.data} schema={schema} sellerNames={sellerNames} templateNames={templateNames} api={api} onDenied={onDenied}/></>
      : <ReadStatus result={result} label="saved version"/>}
  </section>;
}

export function RuleHistory({ rule, schema, api, onDenied, sellerNames, templateNames }) {
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(null);
  const request = useCallback(options => api.history(rule.id, { page, limit: PAGE_SIZE }, options), [api, rule.id, page]);
  const result = useRead([rule.id, rule.revision, page].join(':'), request, onDenied);
  if (version !== null) return <Version id={rule.id} number={version} api={api} schema={schema} sellerNames={sellerNames}
    templateNames={templateNames} onDenied={onDenied} onClose={() => setVersion(null)}/>;
  return <section className="rs7-section" aria-label="Rule change history">
    <h3>Change history</h3>
    {!result.data ? <ReadStatus result={result} label="change history"/>
      : !result.data.events.length ? <p>No changes recorded.</p> : <>
        <div className="rs7-table-wrap"><table className="rs7-table" aria-label="Changes to this rule">
          <thead><tr><th scope="col">Change</th><th scope="col">When</th><th scope="col">Changed by</th><th scope="col">Version</th></tr></thead>
          <tbody>{result.data.events.map(event => {
            const number = ['CREATE', 'SAVE'].includes(event.event) ? event.details?.draftVersion : event.details?.publishedVersion;
            return <tr key={event.revision}><td>{statusLabel(event.event)}</td><td>{ruleTime(event.createdAtUtc)}</td>
              <td>{event.actorName || event.actorId}</td><td>{number ? <button type="button" className="rs7-link" onClick={() => setVersion(number)}>View version {number}</button> : 'Unavailable'}</td></tr>;
          })}</tbody>
        </table></div>
        <PageNav pagination={result.data.pagination} onPage={setPage} label="Change history pages"/>
      </>}
  </section>;
}

export function RuleRuns({ rule, api, onDenied, onOpenRun, revision }) {
  const [page, setPage] = useState(1);
  const request = useCallback(options => api.runs(rule.id, { page, limit: PAGE_SIZE }, options), [api, rule.id, page]);
  const result = useRead([rule.id, page, revision].join(':'), request, onDenied);
  const {data,reload}=result;
  useEffect(() => {
    if (!data?.runs.some(run => run.status === 'RUNNING')) return undefined;
    let timer = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(reload, 10000);
    };
    const onVisibility = () => {
      if (document.hidden) { if (timer) clearTimeout(timer); }
      else reload();
    };
    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    return () => { if (timer) clearTimeout(timer); document.removeEventListener('visibilitychange', onVisibility); };
  }, [data, reload]);
  return <section className="rs7-section" aria-label="Rule runs">
    <div className="rs7-section-head rs16-history-heading"><h3>Run history</h3>
      <button type="button" className="rs7-link" onClick={result.reload}>Refresh runs</button></div>
    {!result.data ? <ReadStatus result={result} label="runs"/>
      : !result.data.runs.length ? <p>No runs recorded for this rule.</p> : <>
        <div className="rs7-table-wrap"><table className="rs7-table" aria-label="Rule run history">
          <thead><tr><th scope="col">Started</th><th scope="col">Status</th><th scope="col">Version</th>
            <th scope="col">Attempt</th><th scope="col">Matched</th><th scope="col"><span className="rs7-sr-only">Results</span></th></tr></thead>
          <tbody>{result.data.runs.map(run => <tr key={run.id}><td>{ruleTime(run.createdAtUtc)}</td>
            <td><span className={'rs16-tag rs16-tag-'+(run.status==='SUCCEEDED'?'success':run.status==='FAILED'||runNeedsRecovery(run)?'warning':run.status==='RUNNING'?'info':'neutral')}>{runStatusLabel(run)}</span></td><td>{run.version}</td><td>{run.attempts ?? 'Unavailable'}</td><td>{run.status === 'SUCCEEDED' ? run.matched : 'Not committed'}</td>
            <td><button type="button" className="rs7-link" onClick={() => onOpenRun(run.id)}>View results</button></td></tr>)}</tbody>
        </table></div>
        <PageNav pagination={result.data.pagination} onPage={setPage} label="Run history pages"/>
      </>}
  </section>;
}

function Items({ ruleId, run, fields, api, onDenied, sellerNames }) {
  const [page, setPage] = useState(1);
  const [taskId, setTaskId] = useState(null);
  const request = useCallback(options => api.runItems(ruleId, run.id, { page, limit: PAGE_SIZE }, options), [api, ruleId, run.id, page]);
  const result = useRead([ruleId, run.id, page].join(':'), request, onDenied);
  const labels = useRuleOptionLabels(api, 'sellers', (result.data?.items || []).map(item => item.sellerId), onDenied);
  if (!result.data) return <ReadStatus result={result} label="product results"/>;
  if (!result.data.items.length) return <p>No products were evaluated in this run.</p>;
  const hasTasks = result.data.items.some(item => item.taskId);
  return <>
    <h4>Product results</h4>
    <div className="rs7-table-wrap"><table className="rs7-table" aria-label="Product results">
      <thead><tr><th scope="col">ASIN / SKU</th><th scope="col">Seller</th><th scope="col">Result</th><th scope="col">Source values</th>
        {hasTasks && <th scope="col">Task</th>}</tr></thead>
      <tbody>{result.data.items.map(item => <tr key={item.ordinal}><td><strong>{item.asin || 'ASIN unavailable'}</strong><br/>{item.sku || 'SKU unavailable'}</td>
        <td>{item.sellerName || named(labels.data, item.sellerId, named(sellerNames, item.sellerId))}</td><td>{statusLabel(item.verdict)}</td>
        <td><details><summary>View values</summary><dl className="rs7-facts">{Object.entries(item.evidence ?? {}).map(([key, value]) =>
          <React.Fragment key={key}><dt>{fields?.[key]?.label || key}</dt><dd>{evidenceValue(value)}</dd></React.Fragment>)}</dl></details></td>
        {hasTasks && <td>{item.taskId ? <><span>{statusLabel(item.taskDisposition)}</span><br/>
          <button type="button" className="rs7-link" onClick={() => setTaskId(item.taskId)}>Open task</button></> : 'No task'}</td>}
      </tr>)}</tbody>
    </table></div>
    <PageNav pagination={result.data.pagination} onPage={setPage} label="Product result pages"/>
    {taskId && <Suspense fallback={<p role="status">Opening task…</p>}>
      <TaskDetailModal taskId={taskId} mode="management" onClose={() => setTaskId(null)}/>
    </Suspense>}
  </>;
}

function RunExport({ruleId,run,api,onDenied}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const controller=useRef(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  async function download(selection) {
    if(controller.current)return;
    const request=new AbortController();controller.current=request;setBusy(true);setError('');
    try {
      const result=await api.exportRun(ruleId,run.id,selection,{signal:request.signal});
      if(request.signal.aborted)return;
      if(typeof result.csv!=='string'||typeof result.fileName!=='string')throw new Error('Invalid export response.');
      const url=URL.createObjectURL(new Blob(['\uFEFF',result.csv],{type:'text/csv;charset=utf-8'}));
      const a=document.createElement('a');a.href=url;a.download=result.fileName;
      try{document.body.appendChild(a);a.click();}finally{a.remove();URL.revokeObjectURL(url);}
    }catch(err){
      if(request.signal.aborted)return;
      if([401,403].includes(err.status))onDenied?.(err);
      else setError(err.message||'Could not export run evidence.');
    }finally{
      if(controller.current===request)controller.current=null;
      if(!request.signal.aborted)setBusy(false);
    }
  }
  return <div className="rs7-actions" aria-label="Download run products">
    <button type="button" disabled={busy} onClick={()=>download('MATCHED')}>Export matched CSV</button>
    <button type="button" disabled={busy} onClick={()=>download('ALL')}>Export all evaluated CSV</button>
    {busy&&<span role="status">Preparing CSV…</span>}
    {error&&<p role="alert">{error}</p>}
  </div>;
}

export function RunResult({ rule, runId, schema, api, onDenied, onBack, canManage, onRetry, sellerNames, revision }) {
  const [showVersion, setShowVersion] = useState(false);
  const request = useCallback(options => api.getRun(rule.id, runId, options), [api, rule.id, runId]);
  const result = useRead([rule.id, runId, revision].join(':'), request, onDenied);
  const { data: run, reload } = result;
  useEffect(() => {
    if (run?.status !== 'RUNNING') return undefined;
    let timer = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(reload, 8000);
    };
    const onVisibility = () => {
      if (document.hidden) { if (timer) clearTimeout(timer); }
      else reload();
    };
    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    return () => { if (timer) clearTimeout(timer); document.removeEventListener('visibilitychange', onVisibility); };
  }, [run, reload]);
  let sourceKey = run?.metadata?.source;
  if (sourceKey === 'STORED_CATALOG') sourceKey = 'AMAZON_CATALOG';
  const source = sourceFor(schema, sourceKey);
  const retry = canManage && rule.state === 'ACTIVE' && rule.publishedVersion === run?.version && manualRetry(run);
  if (showVersion && run) return <Version id={rule.id} number={run.version} api={api} schema={schema} sellerNames={sellerNames}
    onDenied={onDenied} onClose={() => setShowVersion(false)} backLabel="Back to run results"/>;
  return <section aria-label="Run results" className="rs7-section">
    <div className="rs7-actions"><button type="button" className="rs7-link" onClick={onBack}>Back to run history</button>
      <button type="button" className="rs7-link" onClick={reload}>Refresh result</button></div>
    <h3>Run results</h3>
    {!run ? <ReadStatus result={result} label="run results"/> : <>
      <p>{runStatusLabel(run)} · Started {ruleTime(run.createdAtUtc)} ·{' '}
        <button type="button" className="rs7-link" onClick={() => setShowVersion(true)}>View version {run.version}</button></p>
      {run.completedAtUtc && <p className="rs7-note">Completed {ruleTime(run.completedAtUtc)} · {run.attempts} {run.attempts === 1 ? 'attempt' : 'attempts'}</p>}
      {run.status === 'FAILED' && <div className="rs7-error" role="status">
        {failureLabel(run.failureCode)} {run.failureCode && <small>{run.failureCode}</small>}
      </div>}
      {run.status === 'RUNNING' && <div role="status" className="rs7-note"><strong>{runNeedsRecovery(run)?'Execution lease expired':'Processing, awaiting committed results'}</strong><p>Attempt {run.attempts ?? 'Unavailable'} of 3 · Lease until {ruleTime(run.leaseUntilUtc)}.</p><p>{runNeedsRecovery(run)?'The original transaction may still be finishing or rolling back. Refresh for reconciliation; retry only the original run if eligible.':'Task creation and result receipts are atomic. Counts remain unavailable until the transaction commits.'}</p></div>}
      {retry && <button type="button" onClick={() => onRetry(retry)}>Retry this run</button>}
      <RunSellerCoverage routing={run.metadata?.taskRouting} api={api} onDenied={onDenied}
        canReview={canManage && schema.actions.includes('CREATE_TASK')}/>
      {run.status === 'SUCCEEDED' && <>
        {run.metadata?.taskImpact&&<p className="rs7-note">{run.metadata.taskImpact.newItems} matched items assigned to {run.metadata.taskImpact.createdTasks} new tasks; {run.metadata.taskImpact.reusedItems} matched items linked to {run.metadata.taskImpact.reusedTasks} existing tasks.</p>}
        {run.metadata?.evaluationScope==='BUY_BOX_LOSSES_AND_OPEN_INCIDENTS' && <p className="rs7-note">Counts cover recorded competing offers and previously opened Buy Box incidents, not the entire seller catalog.</p>}
        {run.metadata?.alert && <section aria-label="Alert delivery" className="rs7-section"><h4>Alert delivery</h4>
          <p>{({CREATED:'In-app alert created for the authorized run owner.',NO_MATCH:'No alert was created because no products matched.',BELOW_THRESHOLD:'Manager alert suppressed: matching products were below the approved threshold.',COOLDOWN:'Manager alert suppressed: notification cooldown is active.'})[run.metadata.alert.status]||'Review the committed alert delivery status.'}</p>
          {run.metadata.alert.severity&&<dl className="rs7-facts"><dt>Severity</dt><dd>{run.metadata.alert.severity}</dd><dt>Minimum matches</dt><dd>{run.metadata.alert.minimumMatches}</dd><dt>Cooldown</dt><dd>{run.metadata.alert.cooldownMinutes} minutes</dd><dt>Employee notifications</dt><dd>{run.metadata.alert.taskAssigneeNotifications}</dd><dt>Supervisor notifications</dt><dd>{run.metadata.alert.taskReviewerNotifications}</dd></dl>}
        </section>}
        <dl className="rs7-totals">{[['Products checked', run.evaluated], ['Matched', run.matched], ['No match', run.unmatched], ['Insufficient data', run.unknown]]
          .map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        {source && <p className="rs7-note">{source.label}{run.metadata?.endDate ? ' · ' + run.metadata.startDate + ' to ' + run.metadata.endDate
          : run.metadata?.asOfDate ? ' · Snapshot date ' + run.metadata.asOfDate : ''}</p>}
        <RunExport key={run.id} ruleId={rule.id} run={run} api={api} onDenied={onDenied}/>
        <Items ruleId={rule.id} run={run} api={api} fields={source?.fields} onDenied={onDenied} sellerNames={sellerNames}/>
      </>}
    </>}
  </section>;
}
