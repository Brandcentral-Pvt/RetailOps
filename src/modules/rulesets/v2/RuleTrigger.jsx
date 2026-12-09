import React, { useCallback, useEffect, useRef, useState } from 'react';
import { revalidateWhenVisible } from './revalidateWhenVisible.mjs';
import { automationLabel } from './ruleExperience.mjs';
import { FREQUENCIES, WEEKDAYS, approvalPayload, newTriggerForm, occurrenceReason,
  selectCalendar, supportsSellerSync, triggerDescription } from './ruleTriggerModel.mjs';

const PAGE_SIZE = 10;
const calendarLabel = c => c.name + ' (' + c.timeZone + ')';
const statusLabel = { PENDING: 'Upcoming', RUNNING: 'Running', SUCCEEDED: 'Completed', MISSED: 'Missed', FAILED: 'Failed', SKIPPED: 'Skipped' };
const dateFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric',
  hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });

// Match each response to the exact request that produced it. Changing a rule,
// generation or page hides the former result before the replacement fetch runs.
function useRead(request, onDenied, revision = 0) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!request) return;
    let controller;
    async function refresh() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      try {
        const data = await request({ signal });
        if (!signal.aborted) setResult({ request, revision, data });
      } catch (error) {
        if (signal.aborted) return;
        setResult({ request, revision, error });
        if ([401, 403].includes(error.status)) onDenied?.(error);
      }
    }
    void refresh();
    const unsubscribe = revalidateWhenVisible(refresh);
    return () => { unsubscribe(); controller.abort(); };
  }, [request, onDenied, revision]);
  return request && result?.request === request && result.revision === revision ? result : {};
}

function Occurrences({ api, ruleId, generation, onAccessDenied, onOpenRun, initialState='ALL' }) {
  const [page, setPage] = useState(1),[state,setState]=useState(initialState);
  const [retry, setRetry] = useState(0),[confirmation,setConfirmation]=useState(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[review,setReview]=useState(null),[reviewReason,setReviewReason]=useState(''),[reviewUncertain,setReviewUncertain]=useState(false);
  const mutation=useRef(null);
  useEffect(()=>()=>mutation.current?.abort(),[]);
  const request = useCallback(options => api.occurrences(ruleId, page, PAGE_SIZE, {...options,state}), [api, ruleId, page,state]);
  const read = useRead(request, onAccessDenied, retry);
  const rows = read.data?.occurrences;
  const total = read.data?.pagination.total || 0;
  const changed = rows?.some(row => row.generation !== generation);
  const canRetry=row=>read.data?.retryAllowed===true&&read.data?.auditSupported!==false&&row.retryEligible===true&&row.generation===generation;
  const canReview=row=>read.data?.auditSupported===true&&row.generation===generation&&(row.status==='FAILED'||row.status==='MISSED'&&row.failureCode==='RULES_SCHEDULE_MISSED'||row.partialFailure)&&!(row.actions||[]).some(a=>a.action==='REVIEWED');
  async function commitRetry(){
    const row=confirmation;
    if(!row||mutation.current||changed||!rows?.some(current=>current.id===row.id&&current.attempts===row.attempts&&canRetry(current)))return;
    const controller=new AbortController();mutation.current=controller;setBusy(true);setNotice('');
    try{
      await api.retryOccurrence(ruleId,row.id,{expectedGeneration:generation,expectedAttempts:row.attempts},{signal:controller.signal});
      if(!controller.signal.aborted)setNotice('Original occurrence queued for the next available worker. No extra attempt or task was created.');
    }catch(e){
      if(controller.signal.aborted)return;
      if([401,403].includes(e.status)){onAccessDenied?.(e);return;}
      setNotice([400,404,409].includes(e.status)?'Retry is no longer eligible. Review the current history.':'Retry outcome could not be confirmed. Check the saved occurrence before another action.');
    }finally{
      if(!controller.signal.aborted){setBusy(false);setConfirmation(null);setRetry(n=>n+1);}
      if(mutation.current===controller)mutation.current=null;
    }
  }
  async function commitReview(){
    if(!review||mutation.current||changed||reviewReason.trim().length<5)return;
    const controller=new AbortController();mutation.current=controller;setBusy(true);setNotice('');
    try{
      await api.reviewOccurrence(ruleId,review.id,{expectedGeneration:generation,expectedAttempts:review.attempts,reason:reviewReason},{signal:controller.signal});
      if(controller.signal.aborted)return;
      setNotice('Manager review recorded. The original execution outcome is unchanged.');setReview(null);setReviewReason('');setReviewUncertain(false);setRetry(n=>n+1);
    }catch(e){
      if(controller.signal.aborted)return;
      if([401,403].includes(e.status)){onAccessDenied?.(e);return;}
      if(!e.status||e.status>=500){setReviewUncertain(true);setNotice('Review outcome unconfirmed. Retry the same review or inspect saved history.');}
      else{setReview(null);setReviewUncertain(false);setNotice(e.message||'Review is no longer eligible.');setRetry(n=>n+1);}
    }finally{if(mutation.current===controller)mutation.current=null;if(!controller.signal.aborted)setBusy(false);}
  }
  return <section aria-label="Automatic run history">
    <h4>Automatic run history</h4>
    <div className="rs7-actions"><label className="rs7-field">Occurrence status<select value={state} disabled={busy||Boolean(confirmation)||Boolean(review)} onChange={e=>{setState(e.target.value);setPage(1);setNotice('');}}>
      <option value="ALL">All occurrences</option><option value="ATTENTION">Failures, coverage exceptions and retries</option>
    </select></label><button type="button" disabled={busy||Boolean(review)} onClick={()=>{setConfirmation(null);setRetry(n=>n+1);}}>Refresh history</button></div>
    {notice&&<p role="status">{notice}</p>}
    {read.data?.auditSupported===false&&<p role="alert">Failure audit storage unavailable. Deploy migration 162 before retry or review actions.</p>}
    {review&&<div className="rs7-confirm" role="group" aria-label="Confirm failure review"><h4>Record manager review</h4><p>This records your review, not a successful execution or completed task.</p><label className="rs7-field">Review reason<textarea value={reviewReason} maxLength={1000} disabled={busy||reviewUncertain} onChange={e=>setReviewReason(e.target.value)}/></label><div className="rs7-actions"><button type="button" disabled={busy||reviewReason.trim().length<5} onClick={commitReview}>{busy?'Saving…':reviewUncertain?'Retry same review':'Confirm review'}</button><button type="button" disabled={busy} onClick={()=>{setReview(null);setReviewReason('');setReviewUncertain(false);setRetry(n=>n+1);}}>Inspect history</button></div></div>}
    {confirmation&&<div className="rs7-confirm" role="group" aria-label="Confirm occurrence retry">
      <h4>Bring forward this retry?</h4><p>Reuse the approved occurrence and remaining attempt budget. Existing tasks, deadlines and permissions stay unchanged.</p>
      <div className="rs7-actions"><button type="button" disabled={busy||changed||!rows?.some(row=>row.id===confirmation.id&&row.attempts===confirmation.attempts&&canRetry(row))} onClick={commitRetry}>{busy?'Queuing…':'Confirm retry'}</button>
      <button type="button" disabled={busy} onClick={()=>setConfirmation(null)}>Cancel</button></div>
    </div>}
    {read.error && <p role="alert" className="rs7-error">{read.error.message} <button type="button"
      onClick={() => setRetry(n => n + 1)}>Reload history</button></p>}
    {changed && <p role="status">The trigger has changed. Refresh automatic runs to see its current history.</p>}
    {!read.error && !rows && <p role="status">Loading run history…</p>}
    {rows && !changed && (rows.length ? <div className="rs7-table-wrap"><table className="rs7-table">
      <caption className="rs7-sr-only">Automatic runs for the current trigger</caption>
      <thead><tr><th scope="col">Scheduled or received</th><th scope="col">Status</th><th scope="col">Attempts</th><th scope="col">Rule run</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.id}>
        <td><time dateTime={row.atUtc}>{dateFormat.format(new Date(row.atUtc))}</time>
          {row.eventId && <small className="rs7-meta">Seller sync {row.eventId}</small>}</td>
        <td><span className={'rs16-tag rs16-tag-'+(row.status==='SUCCEEDED'&&!row.partialFailure?'success':['FAILED','MISSED'].includes(row.status)||row.status==='PENDING'&&row.attempts>0?'warning':row.status==='RUNNING'?'info':'neutral')}>{row.status==='PENDING'&&row.attempts>0?'Retry pending':row.partialFailure?'Coverage exceptions':statusLabel[row.status] || row.status}</span>{row.failureCode && <small className="rs7-meta">{occurrenceReason(row.failureCode)}</small>}
          {(row.status==='FAILED'||row.partialFailure)&&<small className="rs7-meta">After correcting the cause, review and run the current approved rule from Overview. Terminal history is never reopened.</small>}
          {row.status==='PENDING'&&row.attempts>0&&Number.isFinite(Date.parse(row.availableAtUtc))&&<small className="rs7-meta">Eligible from {dateFormat.format(new Date(row.availableAtUtc))}</small>}</td>
        <td>{row.attempts}</td>
        <td>{row.runId ? (onOpenRun ? <button type="button" onClick={() => onOpenRun(row.runId)}>View run</button> : row.runId) : 'No run'}
          {canRetry(row)&&<button type="button" disabled={busy||Boolean(confirmation)||Boolean(review)} onClick={()=>{setConfirmation(row);setNotice('');}}>Retry now</button>}
          {canReview(row)&&<button type="button" disabled={busy||Boolean(confirmation)||Boolean(review)} onClick={()=>{setReview(row);setReviewReason('');setReviewUncertain(false);setNotice('');}}>Record review</button>}
          {row.escalationStatus&&<small className="rs7-meta">Escalation: {row.escalationStatus.replaceAll('_',' ')}{row.escalationReason?' · '+row.escalationReason.replaceAll('_',' '):''}</small>}
          {(row.actions||[]).length>0&&<details><summary>Failure action history</summary>{row.actions.map(a=><div key={a.action+':'+a.attempts}><strong>{a.action.replaceAll('_',' ')}</strong><small className="rs7-meta">{a.actorId} · {dateFormat.format(new Date(a.createdAtUtc))}</small>{a.reason&&<p>{a.reason}</p>}</div>)}</details>}</td>
      </tr>)}</tbody>
    </table></div> : <p>{state==='ATTENTION'?'No failed, missed, partial or pending retry occurrences for this trigger.':'No occurrences recorded for this trigger.'}</p>)}
    {rows && !changed && total > PAGE_SIZE && <div className="rs7-actions" aria-label="Automatic history pages">
      <button type="button" disabled={busy||Boolean(confirmation)||Boolean(review)||page === 1} onClick={() => setPage(p => p-1)}>Previous</button>
      <span>Page {page} of {Math.ceil(total / PAGE_SIZE)}</span>
      <button type="button" disabled={busy||Boolean(confirmation)||Boolean(review)||page * PAGE_SIZE >= total} onClick={() => setPage(p => p+1)}>Next</button>
    </div>}
  </section>;
}

function ScheduleFields({ form, setForm, api, savedCalendar, onAccessDenied }) {
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const request = useCallback(options => api.calendars(page, 25, options), [api, page]);
  const read = useRead(request, onAccessDenied, retry);
  const calendars = read.data?.calendars || [];
  const selected = calendars.find(c => c.id === form.calendarId) || (savedCalendar?.id === form.calendarId ? savedCalendar : null);
  const options = selected && !calendars.some(c => c.id === selected.id) ? [selected, ...calendars] : calendars;
  const update = (key, value) => setForm(previous => ({...previous, [key]: value}));
  const toggleDay = day => setForm(previous => {
    const current = previous.weekdays;
    if (previous.frequency === 'WEEKLY') return { ...previous, weekdays: [day] };
    return { ...previous, weekdays: current.includes(day) ? current.filter(d => d !== day) : [...current, day] };
  });
  return <>
    <label className="rs7-field">Business calendar<select value={form.calendarId}
      onChange={e => {
        const calendar = options.find(c => c.id === e.target.value) || null;
        setForm(previous => selectCalendar(previous, calendar));
      }}>
      <option value="">Select a calendar</option>
      {options.map(c => <option key={c.id} value={c.id}>{calendarLabel(c)}</option>)}
    </select></label>
    {read.error && <p role="alert" className="rs7-error">{read.error.message} <button type="button"
      onClick={() => setRetry(n => n + 1)}>Reload calendars</button></p>}
    {!read.data && !read.error && <p role="status">Loading calendars…</p>}
    {read.data && calendars.length === 0 && <p>No business calendars are available.</p>}
    {read.data?.pagination.total > 25 && <div className="rs7-actions">
      <button type="button" disabled={page === 1} onClick={() => setPage(p => p-1)}>Previous calendars</button>
      <span>Calendar page {page} of {Math.ceil(read.data.pagination.total/25)}</span>
      <button type="button" disabled={page*25 >= read.data.pagination.total} onClick={() => setPage(p => p+1)}>Next calendars</button>
    </div>}
    {selected && <p className="rs7-note">Business hours {selected.definition.startLocal} to {selected.definition.endLocal} in {selected.timeZone}. Calendar revision {selected.revision}.</p>}
    <div className="rs7-grid">
      <label className="rs7-field">Frequency<select value={form.frequency} onChange={e => {
        const frequency = e.target.value;
        setForm(previous => ({ ...previous, frequency, weekdays: previous.weekdays.slice(0, frequency === 'WEEKLY' ? 1 : 2) }));
      }}>{Object.entries(FREQUENCIES).map(([v,text]) => <option key={v} value={v}>{text}</option>)}</select></label>
      <label className="rs7-field">Local run time<input type="time" value={form.localTime} onChange={e => update('localTime', e.target.value)}/></label>
      <label className="rs7-field">Start date<input type="date" value={form.startDate} onChange={e => update('startDate', e.target.value)}/></label>
      <label className="rs7-field">Late-start allowance (minutes)<input type="number" min="1" max="1440" step="1" value={form.graceMinutes} onChange={e => update('graceMinutes', e.target.value)}/></label>
      {form.frequency === 'MONTHLY' && <label className="rs7-field">Day of the month<input type="number" min="1" max="28" value={form.monthDay} onChange={e => update('monthDay', e.target.value)}/></label>}
    </div>
    {['WEEKLY','TWICE_WEEKLY'].includes(form.frequency) && <fieldset className="rs7-weekdays">
      <legend>{form.frequency === 'WEEKLY' ? 'Choose one weekday' : 'Choose two weekdays'}</legend>
      {WEEKDAYS.map((name, i) => <label key={name}><input type={form.frequency === 'WEEKLY' ? 'radio' : 'checkbox'}
        name={form.frequency === 'WEEKLY' ? 'rs7-trigger-weekday' : undefined}
        checked={form.weekdays.includes(i+1)} onChange={() => toggleDay(i+1)}/>{name}</label>)}
    </fieldset>}
    <p className="rs7-note">No end date. The schedule continues until an authorized manager stops this trigger. RetailOps automatically plans the next runs. Calendar closures and late runs are skipped.</p>
  </>;
}

function TriggerForm({ api, rule, binding, canSchedule, canUseSync, onReview, onCancel, onAccessDenied }) {
  const initial = binding?.config;
  const [form, setForm] = useState(() => {
    const draft = newTriggerForm(initial, canUseSync);
    if (draft.kind === 'SCHEDULE' && !canSchedule && canUseSync) draft.kind = 'POST_SYNC';
    if (draft.kind === 'POST_SYNC' && !canUseSync && canSchedule) draft.kind = 'SCHEDULE';
    return draft;
  });
  const [error, setError] = useState('');
  const request = useCallback(options => api.calendar(form.calendarId, options), [api, form.calendarId]);
  const needsCalendar = form.kind === 'SCHEDULE' && canSchedule && Boolean(form.calendarId);
  const calendar = useRead(needsCalendar ? request : null, onAccessDenied);
  function review(event) {
    event.preventDefault();
    try {
      const payload = approvalPayload(rule, binding, form, calendar.data, { canSchedule, canUseSync });
      setError('');
      onReview({ kind: 'approve', payload, calendar: calendar.data });
    } catch (e) { setError(e.message); }
  }
  return <form onSubmit={review}>
    <label className="rs7-field">Run this rule<select value={form.kind} onChange={e => {
      const kind = e.target.value;
      setForm(previous => ({ ...previous, kind })); setError('');
    }}>
      {canUseSync && <option value="POST_SYNC">After seller catalog sync</option>}
      {canSchedule && <option value="SCHEDULE">On a schedule</option>}
    </select></label>
    {form.kind === 'POST_SYNC' ? <p className="rs7-note">A completed catalog sync starts a run for the published rule's seller. Failed and partial syncs are skipped.</p> :
      <ScheduleFields api={api} form={form} setForm={setForm} savedCalendar={calendar.data}
        onAccessDenied={onAccessDenied}/>}
    {calendar.error && <p role="alert" className="rs7-error">{calendar.error.message}</p>}
    {error && <p role="alert" className="rs7-error">{error}</p>}
    <div className="rs7-actions">
      <button type="submit" className="rs7-button-primary" disabled={needsCalendar && !calendar.data}>Review trigger</button>
      <button type="button" onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}

function TriggerPanel({ rule, schema, api, onAccessDenied, onRuleChanged, canSchedule, onOpenRun, initialState }) {
  const capabilities = schema.automaticDispatch;
  const schedule = canSchedule && capabilities.kinds.includes('SCHEDULE');
  const sync = supportsSellerSync(rule, capabilities);
  const [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState(null);
  const [confirmation, setConfirmation] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(null);
  const guard = useRef(null);
  const confirmationTitle = useRef(null);
  useEffect(() => {
    if (confirmation) confirmationTitle.current?.focus();
  }, [confirmation]);
  useEffect(() => {
    const scope = new AbortController();
    guard.current = scope;
    return () => scope.abort();
  }, []);
  const get = useCallback(options => api.getTrigger(rule.id, options), [api, rule.id]);
  const read = useRead(get, onAccessDenied, refresh);
  const binding = read.data?.binding;
  const generation = binding?.generation ?? 0;
  const changed = Boolean(read.data && ((editing && editing.generation !== generation) ||
    (confirmation && confirmation.payload.expectedGeneration !== generation)));
  const calendarId = binding?.config.calendarId;
  const getCalendar = useCallback(options => api.calendar(calendarId, options), [api, calendarId]);
  // Managers can inspect/stop an existing trigger independently of calendar administration.
  const calendar = useRead(schedule && calendarId ? getCalendar : null, onAccessDenied, refresh);
  function reload() {
    setEditing(null); setConfirmation(null); setError(''); setFeedback(''); setRefresh(n => n + 1);
  }

  async function commit() {
    if (!confirmation || pending.current || !read.data || changed) return;
    const operation = confirmation;
    const scope = guard.current;
    if (!scope || scope.signal.aborted) return;
    pending.current = operation;
    setBusy(true); setError(''); setFeedback('');
    try {
      const options = { signal: scope.signal };
      if (operation.kind === 'stop') await api.stopTrigger(rule.id, operation.payload, options);
      else await api.setTrigger(rule.id, operation.payload, options);
      if (scope.signal.aborted) return;
      setFeedback(operation.kind === 'stop' ? 'Automatic runs stopped.' : 'Trigger approved.');
      setEditing(null); setConfirmation(null); setRefresh(n => n + 1);
    } catch (e) {
      if (scope.signal.aborted) return;
      setConfirmation(null);
      if ([401, 403].includes(e.status)) {
        setEditing(null); setRefresh(n => n + 1); onAccessDenied?.(e);
      } else if (e.status === 400) {
        setError(e.message);
      } else {
        // A timed-out write may have committed. Reload the generation before
        // offering another approval, and never automatically resend a mutation.
        setEditing(null); setRefresh(n => n + 1);
        if (e.status === 409) onRuleChanged?.();
        setError(e.status === 409 ? e.message + ' Review the current rule and trigger before trying again.'
          : 'The change could not be confirmed. Check the saved trigger before trying again.');
      }
    } finally {
      if (!scope.signal.aborted) { setBusy(false); pending.current = null; }
    }
  }

  const active = rule.state === 'ACTIVE';
  const canApprove = active && (schedule || sync);
  const config = binding?.config;
  const review = confirmation?.payload.trigger;
  const automation = automationLabel(read.data,calendar.data);
  return <section className="rs7-panel" aria-label="Automatic runs">
    <div className="rs7-section-head rs16-trigger-heading"><div><h3>Automatic runs</h3>
      {read.data && <span className={'rs16-tag rs16-tag-'+automation.tone}>{automation.label}</span>}</div>
      <button type="button" disabled={busy} onClick={reload}>Refresh automatic runs</button>
    </div>
    {read.error && <p role="alert" className="rs7-error">{read.error.message}</p>}
    {!read.data && !read.error && <p role="status">Loading trigger…</p>}
    {feedback && <p role="status">{feedback}</p>}
    {changed ? <p role="alert" className="rs7-error">Another manager changed this trigger. Review its current settings before approving changes.</p>
      : error && <p role="alert" className="rs7-error">{error}</p>}
    {read.data && <>
      {!read.data.dispatchEnabled && <p className="rs7-note">Automatic dispatch is switched off. Approved triggers can run when your administrator enables it.</p>}
      {binding?.enabled ? <>
        <strong>{triggerDescription(config, calendar.data)}</strong>
        {config.kind === 'SCHEDULE' && <p>{calendar.data?.name || 'Approved calendar'} · Starts {config.startDate} · {config.endDate ? 'Previously approved end date ' + config.endDate + '. Change trigger to remove the end date.' : 'Runs until stopped.'} · {config.graceMinutes} minutes allowed for a late start.</p>}
        <p className="rs7-note">Approved for published version {binding.version}.</p>
        {!read.data.ruleApprovalCurrent && <p role="status">This approval belongs to an earlier activation. Approve the current active version to resume automatic runs.</p>}
        {calendar.data && calendar.data.revision !== config.calendarRevision && <p role="status">The business calendar has changed. Review its new revision before approving again.</p>}
        {binding.planningFailureCode && <p role="alert" className="rs7-error">Upcoming runs need review ({occurrenceReason(binding.planningFailureCode)}). Check the calendar and the approving manager's access, then reapprove the trigger.</p>}
      </> : <p>{binding ? 'The trigger is stopped.' : 'This rule has no automatic trigger.'}</p>}
      {calendar.error && <p role="alert" className="rs7-error">{calendar.error.message}</p>}
      {!active && <p className="rs7-note">Publish and activate the rule to approve an automatic trigger.</p>}
      {active && !canApprove && <p className="rs7-note">A business calendar requires Tasks management access. After-sync runs require one Amazon India seller and the Amazon catalog source.</p>}
      {((!editing && !confirmation) || changed) && <div className="rs7-actions">
        {canApprove && <button type="button" onClick={() => { setConfirmation(null); setEditing({ generation }); setFeedback(''); setError(''); }}>
          {binding?.enabled ? 'Change trigger' : 'Set up automatic runs'}</button>}
        {binding?.enabled && <button type="button" onClick={() => { setEditing(null); setConfirmation({ kind: 'stop', payload: { expectedGeneration: binding.generation } }); setError(''); setFeedback(''); }}>Stop trigger</button>}
      </div>}
      {editing && !changed && <div hidden={Boolean(confirmation)}>
        <TriggerForm rule={rule} binding={binding} api={api} canSchedule={schedule} canUseSync={sync}
          onAccessDenied={onAccessDenied} onReview={setConfirmation} onCancel={() => setEditing(null)}/>
      </div>}
      {confirmation && !changed && <div className="rs7-confirm" role="group" aria-label={confirmation.kind === 'stop' ? 'Confirm stop' : 'Confirm trigger approval'}>
        <h4 tabIndex={-1} ref={confirmationTitle}>{confirmation.kind === 'stop' ? 'Stop this trigger?' : 'Approve this trigger?'}</h4>
        {review && <>
          <p>{triggerDescription(review, confirmation.calendar)} for published version {rule.published.version}.</p>
          {review.kind === 'SCHEDULE' && <p>{confirmation.calendar.name} · Starts {review.startDate} · Continues until an authorized person stops this trigger · {review.graceMinutes} minutes allowed for a late start.</p>}
          {rule.published.config.action === 'CREATE_TASK' && <p>Each run can assign employee tasks for matching products.</p>}
          {(rule.published.config.action === 'SEND_ALERT'||rule.published.config.task?.notifyOnMatch) && <p>Matching runs can also notify the authorized run owner in-app.</p>}
          {binding?.enabled && <p>The new approval replaces the current trigger and cancels its pending occurrences.</p>}
        </>}
        {confirmation.kind === 'stop' && <p>Pending occurrences will be cancelled. Completed runs and their tasks stay in run history.</p>}
        <div className="rs7-actions"><button type="button" disabled={busy} className={confirmation.kind === 'stop' ? 'rs7-button-danger' : 'rs7-button-primary'} onClick={commit}>
          {busy ? 'Saving…' : confirmation.kind === 'stop' ? 'Confirm stop' : 'Approve trigger'}</button>
          <button type="button" disabled={busy} onClick={() => setConfirmation(null)}>{editing ? 'Back to settings' : 'Cancel'}</button></div>
      </div>}
      {binding?.enabled && <Occurrences key={binding.generation + '/' + refresh} api={api} ruleId={rule.id}
        generation={binding.generation} onAccessDenied={onAccessDenied} onOpenRun={onOpenRun} initialState={initialState}/> }
    </>}
  </section>;
}

export default function RuleTrigger(props) {
  if (!props.schema?.automaticDispatch) return null;
  return <TriggerPanel key={JSON.stringify([props.rule.id, props.rule.revision, props.canSchedule])} {...props}/>;
}
