import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RuleHistory, RuleRuns, RunResult } from './RuleActivity';
import RuleTrigger from './RuleTrigger';
import { allowedCommands, statusLabel } from './ruleDetailModel.mjs';
import RuleVersionSummary from './RuleVersionSummary';
import { RulePreviewResults } from './RuleEditor';
import { revalidateWhenVisible } from './revalidateWhenVisible.mjs';
import { createRequestId } from './requestId.mjs';

const actions = {
  publish: { label: 'Publish version', confirm: 'Confirm publish' },
  activate: { label: 'Activate rule', confirm: 'Confirm activation' },
  pause: { label: 'Pause rule', confirm: 'Confirm pause' },
  run: { label: 'Run now', confirm: 'Confirm run' },
  retry: { label: 'Retry this run', confirm: 'Confirm retry' },
};

function commandDescription(kind, rule) {
  if (kind === 'publish') return 'Publish version ' + rule.draftVersion + ' and leave the rule paused until it is activated.';
  if (kind === 'activate') return 'Activate published version ' + rule.publishedVersion + ' so it can be run.';
  if (kind === 'pause') return 'Pause this rule. Its automatic trigger will need fresh approval after reactivation.';
  if (kind === 'retry') return 'Retry the original run with its saved version and request ID.';
  return 'Run published version ' + rule.publishedVersion + ' now. ' + (rule.published?.config.action === 'CREATE_TASK'
    ? 'Matching products can create employee tasks.' + (rule.published.config.task?.notifyOnMatch ? ' An in-app alert may also be sent.' : '') : rule.published?.config.action==='SEND_ALERT' ? 'Matching products are saved and an in-app alert is sent when the approved delivery policy permits.' : 'The results will be saved in run history.');
}

function SavedPreview({ version, source, api, onDenied }) {
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const controllerRef = useRef(null);
  useEffect(() => () => controllerRef.current?.abort(), []);
  useEffect(() => {
    if (version.config.action !== 'CREATE_TASK') return;
    return revalidateWhenVisible(() => {
      controllerRef.current?.abort();
      controllerRef.current = null;
      setResult(null);
      setBusy(false);
    });
  }, [version.config.action]);

  async function preview(coverage='sample') {
    if (controllerRef.current) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setResult(null);
    setError('');
    try {
      const data = await api.preview(version.config, { signal: controller.signal, coverage });
      if (!controller.signal.aborted) setResult(data);
    } catch (err) {
      if (controller.signal.aborted) return;
      if ([401, 403].includes(err.status || err.response?.status)) onDenied(err);
      else setError(err.message || 'Could not check the current products.');
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <>
    <div className="rs7-actions"><button type="button" disabled={busy} onClick={()=>preview('sample')}>{busy ? 'Checking matches…' : 'Preview matches'}</button>
      <button type="button" disabled={busy} onClick={()=>preview('full')}>Full preview</button></div>
    {error && <p className="rs7-error" role="alert">{error}</p>}
    {result && <RulePreviewResults result={result} config={version.config} source={source}/>}
  </>;
}

function TaskPreflight({id,api,onDenied}) {
  const [result,setResult]=useState(null),[busy,setBusy]=useState(false),ref=useRef(null);
  useEffect(()=>()=>ref.current?.abort(),[]);
  async function check(){
    if(ref.current)return;
    const controller=new AbortController();ref.current=controller;setBusy(true);setResult(null);
    try{const data=await api.taskPreflight(id,{signal:controller.signal});if(!controller.signal.aborted)setResult(data);}
    catch(e){if(!controller.signal.aborted){if([401,403].includes(e.status))onDenied(e);else setResult({error:'Readiness unavailable. Refresh and check again.'});}}
    finally{if(!controller.signal.aborted){ref.current=null;setBusy(false);}}
  }
  return <section aria-label="Task creation readiness"><h3>Can this rule create tasks?</h3>
    <button type="button" disabled={busy} onClick={check}>{busy?'Checking…':'Check published rule'}</button>
    {result&&<div role="status"><p>{result.error||(result.eligible?'Published rule passed the blocking checks.':'Task creation is blocked.')}</p>
      {result.checks?.map(c=><p key={c.area+':'+c.action}><strong>{c.area}</strong>: {c.action}</p>)}</div>}
    <p>Use full preview to check product coverage and the candidate limit. A match may reuse an existing task; sample counts are not task counts. Permissions and routing are checked again at execution.</p></section>;
}

function VersionOverview({ rule, schema, sellerNames, templateNames, api, onDenied }) {
  const [selection, setSelection] = useState('draft');
  const hasSeparate = rule.published && rule.published.version !== rule.draft.version;
  const version = hasSeparate && selection === 'published' ? rule.published : rule.draft;
  const source = schema.sources.find(item => item.key === version.config.source);
  return <section className="rs7-section" aria-label="Rule overview">
    {hasSeparate ? <label>Version to inspect{' '}
      <select value={selection} onChange={event => setSelection(event.target.value)}>
        <option value="draft">Draft version {rule.draftVersion}</option>
        <option value="published">Published version {rule.publishedVersion}</option>
      </select></label> : <h3>{rule.publishedVersion ? 'Published version ' + rule.publishedVersion : 'Draft version ' + rule.draftVersion}</h3>}
    {hasSeparate && <p className="rs7-note">Runs use published version {rule.publishedVersion}. The latest draft is version {rule.draftVersion}.</p>}
    {hasSeparate && version.config.name !== rule.draft.config.name && <h3>{version.config.name}</h3>}
    <RuleVersionSummary version={version} schema={schema} sellerNames={sellerNames} templateNames={templateNames} api={api} onDenied={onDenied}/>
    {source && schema.actions.includes(version.config.action)
      && <SavedPreview key={version.version} version={version} source={source} api={api} onDenied={onDenied}/>}
  </section>;
}

export default function RuleDetail({ rule, schema, canManage, api, onEdit, onChanged, onDenied, canSchedule,
  sellerNames, templateNames, initialRunId=null, initialSection=null }) {
  const overviewRef = useRef(null);
  const runsRef = useRef(null);
  const historyRef = useRef(null);
  const automationRef = useRef(null);
  const [runId, setRunId] = useState(initialRunId);
  const [serial, setSerial] = useState(0);
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [denied, setDenied] = useState(false);
  const commandController = useRef(null);

  const clearPrivate = useCallback(error => {
    commandController.current?.abort();
    setDenied(true);
    onDenied?.(error);
  }, [onDenied]);

  useEffect(() => () => commandController.current?.abort(), []);
  useEffect(() => {
    const target=initialRunId?runsRef.current:['automation','automation-issues'].includes(initialSection)?automationRef.current:null;
    target?.scrollIntoView({block:'start'});
  }, [initialRunId,initialSection]);
  function openRun(id) {
    setRunId(id);
    runsRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  function prepare(kind, retryBody) {
    if (!canManage || busy || pending) return;
    const body = retryBody || { requestId: createRequestId(), expectedRevision: rule.revision,
      ...(kind === 'run' ? { expectedVersion: rule.publishedVersion } : {}) };
    setPending({ kind, body, description: commandDescription(kind, rule) });
    setUncertain(false);
    setNotice('');
  }

  async function submit() {
    if (!canManage || !pending || commandController.current) return;
    const controller = new AbortController();
    commandController.current = controller;
    setBusy(true);
    setNotice('');
    const { kind, body } = pending;
    const isRun = kind === 'run' || kind === 'retry';
    try {
      const result = isRun ? await api.run(rule.id, body, { signal: controller.signal })
        : await api.lifecycle(rule.id, kind, body, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setPending(null);
      setUncertain(false);
      setSerial(n => n + 1);
      if (isRun) openRun(result.id);
      else {
        setNotice({ publish: 'Version published. The rule is paused.', activate: 'Rule activated.', pause: 'Rule paused.' }[kind]);
        onChanged?.();
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = error.status || error.response?.status;
      if (status === 401 || status === 403) { clearPrivate(error); return; }
      if (error.code==='RULES_RUN_ALREADY_RUNNING') {
        setPending(null);setUncertain(false);setNotice(error.message);setRunId(null);setSerial(n=>n+1);
        runsRef.current?.scrollIntoView({block:'start',behavior:'smooth'});
      } else if ([400, 404, 409, 422].includes(status)) {
        setPending(null);
        setUncertain(false);
        setNotice(error.message || 'The rule changed. Reload its current version.');
        if (status === 409 || status === 404) onChanged?.();
      } else {
        setUncertain(true);
        setNotice('The outcome could not be confirmed. Retry the same request to check what was saved.');
      }
    } finally {
      commandController.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (denied) return <p role="alert" className="rs7-error">You no longer have access to this rule.</p>;
  const sections = ['Overview', ...(schema.automaticDispatch && canManage ? ['Automation'] : []), 'Runs', 'Change history'];
  const commands = allowedCommands(rule);
  const primary = commands.includes('publish') ? 'publish' : commands.includes('activate') ? 'activate' : commands.includes('run') ? 'run' : null;
  const published = rule.published;
  const latestDraftPending = rule.draftVersion !== rule.publishedVersion;
  const source = schema.sources.find(item=>item.key === (published || rule.draft).config.source);
  const jumpTo = name => {
    const targets = { Overview: overviewRef, Automation: automationRef, Runs: runsRef, 'Change history': historyRef };
    targets[name]?.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  return <section className="rs7-detail" aria-label="Rule details">
    <div className="rs16-detail-top">
      <div className="rs7-detail-heading">
        <div><div className="rs16-detail-eyebrow">Saved rule {source ? '· '+source.label : ''}</div><h2>{rule.draft.config.name}</h2>
          <span className={'rs7-status rs7-status-' + rule.state.toLowerCase()}>{statusLabel(rule.state)}</span></div>
        {canManage && <div className="rs7-actions rs16-detail-actions">
          <button type="button" disabled={busy || Boolean(pending)} onClick={onEdit}>Edit draft</button>
          {commands.map(kind => <button key={kind} type="button" disabled={busy || Boolean(pending)}
            className={kind===primary?'rs7-primary':kind==='pause'?'rs7-button-danger':undefined}
            onClick={() => prepare(kind)}>{actions[kind].label}</button>)}
        </div>}
      </div>
      <dl className="rs16-lifecycle" aria-label="Publication status">
        <div><dt>Latest draft</dt><dd>v{rule.draftVersion}</dd></div>
        <div><dt>Published version</dt><dd>{rule.publishedVersion?'v'+rule.publishedVersion:'Not published'}</dd></div>
        <div><dt>Execution</dt><dd>{rule.state==='ACTIVE'&&rule.publishedVersion?'Uses published v'+rule.publishedVersion:'Not active'}</dd></div>
      </dl>
      {latestDraftPending && <p className="rs16-publication-note">{rule.publishedVersion
        ? 'Draft changes are not live. Runs use the published version until you publish and activate the new version.'
        : 'Publish the draft and activate the rule before running it.'}</p>}
    </div>
    {canManage && pending && <div className="rs7-confirm" role="group" aria-label={actions[pending.kind].label + ' confirmation'}>
      <p>{pending.description}</p>
      <div className="rs7-actions">
        <button type="button" className="rs7-primary" disabled={busy} onClick={submit}>
          {busy ? 'Working…' : uncertain ? 'Retry same request' : actions[pending.kind].confirm}
        </button>
        {!uncertain && <button type="button" disabled={busy} onClick={() => setPending(null)}>Cancel</button>}
      </div>
    </div>}
    {notice && <p className="rs7-note" role="status">{notice}</p>}
    <nav className="rs8-jumps" aria-label="Jump to rule section">
      {sections.map(name => <button key={name} type="button" onClick={() => jumpTo(name)}>{name}</button>)}
    </nav>
    <div className="rs8-section" ref={overviewRef} aria-label="Overview section">
      <VersionOverview rule={rule} schema={schema} sellerNames={sellerNames} templateNames={templateNames}
        api={api} onDenied={clearPrivate}/>
      {canManage&&published?.config.action==='CREATE_TASK'&&<TaskPreflight key={rule.id+':'+rule.revision} id={rule.id} api={api} onDenied={clearPrivate}/>}
    </div>
    {schema.automaticDispatch && canManage && <div className="rs8-section" ref={automationRef} aria-label="Automation section">
      <RuleTrigger rule={rule} schema={schema} api={api} canSchedule={canSchedule} initialState={initialSection==='automation-issues'?'ATTENTION':'ALL'}
        onAccessDenied={clearPrivate} onOpenRun={openRun} onRuleChanged={onChanged}/>
    </div>}
    <div className="rs8-section" ref={runsRef} aria-label="Runs section">
      {runId ? <RunResult key={runId} rule={rule} runId={runId} schema={schema} api={api}
        canManage={canManage && !busy && !pending} onRetry={body => prepare('retry', body)}
        sellerNames={sellerNames} onDenied={clearPrivate} onBack={() => setRunId(null)} revision={serial}/>
        : <RuleRuns rule={rule} api={api} onDenied={clearPrivate} onOpenRun={openRun} revision={serial}/>}
    </div>
    <div className="rs8-section" ref={historyRef} aria-label="Change history section">
      <RuleHistory rule={rule} schema={schema} api={api} sellerNames={sellerNames}
        templateNames={templateNames} onDenied={clearPrivate}/>
    </div>
  </section>;
}
