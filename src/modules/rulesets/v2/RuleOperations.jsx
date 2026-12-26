import React,{useCallback,useEffect,useRef,useState} from 'react';
import {useRead} from './useRuleDetailRead';
import {failureLabel,ruleTime,statusLabel} from './ruleDetailModel.mjs';
import {operationsContractCurrent} from './operationsViewModel.mjs';
import {occurrenceReason} from './ruleTriggerModel.mjs';
import {createRequestId} from './requestId.mjs';

const PAGE_SIZE=25;
const states={MANUAL:'Manual only',STOPPED:'Stopped',APPROVED:'Trigger approved',APPROVAL_REQUIRED:'Approval required',DISPATCH_DISABLED:'Dispatch disabled',PLANNING_ERROR:'Planning needs review'};
const filters=[['ALL','total','All rules'],['ACTIVE','active','Active rules'],['SCHEDULED','scheduled','Scheduled rules'],['RUNNING','running','Running now'],['DUE','due','Due for attempt'],['ATTENTION','attention','Needs attention'],['PAUSED','paused','Paused rules'],['POST_SYNC','postSync','After seller sync'],['APPROVED','approved','Approved triggers'],['FAILED','failed','Latest run failed'],['ISSUES','occurrenceIssues','Automatic execution issues'],['MANUAL','manual','Manual only'],['STOPPED','stopped','Stopped triggers']];
const primaryFilters=new Set(['ALL','APPROVED','ATTENTION','ISSUES','STOPPED']);
const legacyFilters=new Set(['ALL','APPROVED','ATTENTION','MANUAL','STOPPED']);
const cadence={DAILY:'Daily',WEEKLY:'Weekly',TWICE_WEEKLY:'Twice weekly',MONTHLY:'Monthly'};
const commands={
  pause:{label:'Pause rule',success:'Rule paused. Automatic runs need fresh approval after reactivation.',description:'Pause manual and automatic execution for this rule. Previously committed tasks and runs are retained.'},
  activate:{label:'Activate rule',success:'Rule activated. Review and approve its automatic trigger separately.',description:'Activate this published version. Automatic execution does not resume until its trigger is separately approved.'},
  stop:{label:'Stop trigger',success:'Automatic runs stopped. Manual execution remains available for an active rule.',description:'Cancel pending occurrences for this trigger generation. Keep the published rule, completed runs and committed tasks.'}
};
const validRevision=value=>Number.isSafeInteger(value)&&value>0&&value<2147483647;
const canActivate=rule=>rule.ruleState==='PAUSED'&&validRevision(rule.revision)&&validRevision(rule.version)&&rule.draftVersion===rule.version;

function ProductSellerIssues({api,onDenied,onOpen,refreshToken}){
 const [page,setPage]=useState(1),[search,setSearch]=useState(''),[query,setQuery]=useState('');
 const request=useCallback(options=>api.sellerIssues({page,limit:PAGE_SIZE,search:query},options),[api,page,query]);
 const result=useRead(JSON.stringify([page,query,refreshToken]),request,onDenied),data=result.data;
 return <section aria-label="Product seller coverage issues">
  <h3>Product seller coverage issues</h3>
  <p className="rs7-note">Only recorded seller omissions from completed rule evaluations. Execution failures without seller evidence remain in automatic run history. These are historical observations, not an assertion that the seller is still blocked.</p>
  <form className="rs19-operations-toolbar" onSubmit={event=>{event.preventDefault();setQuery(search.trim());setPage(1);}}>
   <label className="rs7-field">Search seller, rule or reason<input type="search" maxLength={100} value={search} onChange={e=>setSearch(e.target.value)}/></label><button type="submit">Search</button><button type="button" onClick={result.reload}>Refresh seller issues</button>
  </form>
  {result.error&&<p role="alert" className="rs7-error">{result.error}</p>}
  {!data&&!result.error&&<p role="status">Loading seller issues…</p>}
  {data&&(!Array.isArray(data.issues)||!data.pagination?<p role="alert">Current product seller issue API unavailable.</p>:<>
    <p>{data.pagination.total} recorded seller coverage exceptions</p>
    {data.issues.length?<div className="rs7-table-wrap" tabIndex={0} role="region" aria-label="Product seller issues table"><table className="rs7-table">
    <thead><tr><th scope="col">Seller</th><th scope="col">Rule / version</th><th scope="col">Run time</th><th scope="col">Reason</th><th scope="col">Escalation</th><th scope="col">Action</th></tr></thead>
    <tbody>{data.issues.map(row=><tr key={row.runId+':'+row.sellerId}><td>{row.sellerName}</td><td>{row.ruleName} · v{row.version}</td><td>{ruleTime(row.createdAtUtc)}</td><td>{(row.reason||row.status||'Not recorded').replaceAll('_',' ')}</td><td>{row.escalationStatus?.replaceAll('_',' ')||'Not recorded'}{row.escalationReason&&<small className="rs7-meta">{row.escalationReason.replaceAll('_',' ')}</small>}</td><td><button type="button" onClick={()=>onOpen(row.ruleId,{runId:row.runId})}>Inspect seller results</button></td></tr>)}</tbody>
    </table></div>:<p>No recorded seller coverage exceptions match the current filter.</p>}
    {data.pagination.total>PAGE_SIZE&&<nav className="rs7-pagination" aria-label="Seller issue pages"><button type="button" disabled={page===1} onClick={()=>setPage(p=>p-1)}>Previous</button><span>{page} of {Math.ceil(data.pagination.total/PAGE_SIZE)}</span><button type="button" disabled={page*PAGE_SIZE>=data.pagination.total} onClick={()=>setPage(p=>p+1)}>Next</button></nav>}
  </>)}
 </section>;
}

export default function RuleOperations({api,schema,onDenied,onOpen,onChanged,refreshToken=0}) {
  const [filter,setFilter]=useState('ALL'),[page,setPage]=useState(1),[sellerView,setSellerView]=useState(false);
  const [search,setSearch]=useState(''),[query,setQuery]=useState('');
  const [pending,setPending]=useState(null),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[notice,setNotice]=useState('');
  const controller=useRef(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const request=useCallback(options=>api.operations({page,limit:PAGE_SIZE,state:filter,...(query?{search:query}:{})},options),[api,page,filter,query]);
  const result=useRead(JSON.stringify([page,filter,query,refreshToken]),request,onDenied);
  const data=result.data,locked=Boolean(pending)||busy;
  const current=operationsContractCurrent(data),legacy=Boolean(data)&&!current;
  const available=filters.filter(([key])=>(!legacy||legacyFilters.has(key))&&(key!=='ISSUES'||Number.isSafeInteger(data?.summary?.occurrenceIssues)));
  function refresh() {if(onChanged)onChanged();else result.reload();}
  function prepare(rule,kind) {
    if(locked||!current||!schema?.automaticDispatch)return;
    if(kind==='stop'?!validRevision(rule.stopGeneration):kind==='pause'?(rule.ruleState!=='ACTIVE'||!validRevision(rule.revision)):!canActivate(rule))return;
    const body=kind==='stop'?{expectedGeneration:rule.stopGeneration}:{requestId:createRequestId(),expectedRevision:rule.revision};
    setPending({id:rule.id,name:rule.name,kind,body});setUncertain(false);setNotice('');
  }
  async function commit(){
    if(!pending||controller.current||!schema?.automaticDispatch)return;
    const operation=pending,scope=new AbortController();
    controller.current=scope;setBusy(true);setNotice('');
    try {
      const options={signal:scope.signal};
      if(operation.kind==='stop')await api.stopTrigger(operation.id,operation.body,options);
      else await api.lifecycle(operation.id,operation.kind,operation.body,options);
      if(scope.signal.aborted)return;
      setPending(null);setUncertain(false);setNotice(commands[operation.kind].success);refresh();
    }catch(e){
      if(scope.signal.aborted)return;
      if([401,403].includes(e.status)){setPending(null);onDenied(e);return;}
      if([400,404,409,422].includes(e.status)){
        setPending(null);setUncertain(false);setNotice(e.message+' Refresh and review the current rule before making another change.');refresh();
      }else if(operation.kind==='stop'){
        setPending(null);setUncertain(false);setNotice('Stop outcome could not be confirmed. Inspect the current saved trigger before trying again.');refresh();
      }else{
        setUncertain(true);setNotice('The change outcome could not be confirmed. Retry the same request or reload to inspect the saved rule.');
      }
    }finally{
      if(controller.current===scope)controller.current=null;
      if(!scope.signal.aborted)setBusy(false);
    }
  }
  function inspectInstead(){setPending(null);setUncertain(false);setNotice('Request was not repeated. Review current saved state before issuing new work.');refresh();}
  return <section className="rs8-work-area" aria-label="Automation overview">
    <div className="rs7-section-head rs19-ops-heading"><h2>Automation Control Center</h2><button type="button" disabled={locked} onClick={result.reload}>Refresh overview</button></div>
    <div className="rs7-actions"><button type="button" aria-pressed={!sellerView} disabled={locked} onClick={()=>setSellerView(false)}>Rule execution overview</button><button type="button" aria-pressed={sellerView} disabled={locked} onClick={()=>setSellerView(true)}>Product seller issues</button></div>
    {sellerView?<ProductSellerIssues api={api} onDenied={onDenied} onOpen={onOpen} refreshToken={refreshToken}/>:<>
    {legacy&&<div className="rs19-contract-warning" role="alert"><strong>Automation API update required</strong><p>This response lacks the current overview fields. Only supported filters and read-only row information are shown. Redeploy/restart the API workers from the same release as the web application, then refresh. Open a rule for authorized controls.</p></div>}
    {notice&&<p role="status" className="rs7-note">{notice}</p>}
    {pending&&<div className="rs7-confirm" role="group" aria-label={commands[pending.kind].label+' confirmation'}>
      <h3>{commands[pending.kind].label}: {pending.name}</h3><p>{commands[pending.kind].description}</p>
      <div className="rs7-actions"><button type="button" className="rs7-primary" disabled={busy} onClick={commit}>{busy?'Working…':uncertain?'Retry same request':'Confirm '+commands[pending.kind].label.toLowerCase()}</button>
        <button type="button" disabled={busy} onClick={uncertain?inspectInstead:()=>setPending(null)}>{uncertain?'Inspect saved state':'Cancel'}</button></div>
    </div>}
    {result.error&&<p role="alert" className="rs7-error">{result.error} <button type="button" disabled={locked} onClick={result.reload}>Retry overview</button></p>}
    {!data&&!result.error&&<p role="status">Loading automation overview…</p>}
    <form className="rs19-operations-toolbar" onSubmit={e=>{e.preventDefault();if(!locked&&current){setQuery(search.trim());setPage(1);}}}>
      <label className="rs7-field">Search automation rules<input type="search" placeholder="Search by ruleset name" value={search} maxLength={100} disabled={locked||!current} onChange={e=>setSearch(e.target.value)}/></label>
      <button type="submit" disabled={locked||!current}>Search</button>
      <label className="rs7-field">Automation status<select aria-label="Automation status" value={filter} disabled={locked||!data} onChange={e=>{setFilter(e.target.value);setPage(1);}}>{available.map(([value,,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      <button type="button" disabled={locked} onClick={()=>{setSearch('');setQuery('');setFilter('ALL');setPage(1);}}>Clear filters</button>
    </form>
    {data&&<>
      {!data.dispatchEnabled&&<p className="rs7-note">Automatic dispatch is disabled. Approved definitions do not execute automatically.</p>}
      <div className="rs19-filter-strip" aria-label="Automation portfolio filters">
        {available.filter(([value,key])=>primaryFilters.has(value)&&Number.isFinite(data.summary?.[key])).map(([value,key,label])=><button type="button" key={value} aria-pressed={filter===value} disabled={locked}
          onClick={()=>{setFilter(value);setPage(1);}}>{label}<strong>{data.summary[key]}</strong></button>)}
        {current&&<span className="rs19-health-counts">{data.summary.running} running · {data.summary.due} due · {data.summary.failed} latest runs failed</span>}
      </div>
      {data.rules.length?<div className="rs7-table-wrap rs19-table-scroll" tabIndex={0} role="region" aria-label="Automation monitoring table"><table className="rs7-table rs19-table rs19-operations-table" aria-label="Rule operations">
        <thead><tr><th scope="col">Ruleset name</th><th scope="col">Status</th><th scope="col">Schedule</th><th scope="col">Next run</th><th scope="col">Latest result</th><th scope="col">Matches / tasks</th><th scope="col">Actions</th></tr></thead>
        <tbody>{data.rules.map(rule=><tr key={rule.id}>
          <td><button type="button" className="rs7-link" disabled={locked} onClick={()=>onOpen(rule.id)}>{rule.name}</button>
            <span className="rs7-meta">{schema.sources.find(source=>source.key===rule.source)?.label||'Source unavailable'} · {statusLabel(rule.ruleState)}{rule.version?' · v'+rule.version:''}</span></td>
          <td><span className={'rs16-tag rs16-tag-'+(rule.automationState==='APPROVED'?'success':rule.automationState==='STOPPED'||rule.automationState==='MANUAL'?'neutral':'warning')}>{states[rule.automationState]||'Unknown'}</span>{rule.planningFailureCode&&<small className="rs7-meta">{rule.planningFailureCode}</small>}</td>
          <td>{rule.triggerKind==='SCHEDULE'?<><strong>{cadence[rule.cadence]||'Schedule'}</strong><small className="rs7-meta">{rule.localTime?rule.localTime+' (calendar time) · ':''}{current?(rule.legacyEndDate?'Ends '+rule.legacyEndDate:'Runs until stopped'):'Review schedule'}</small></>:rule.triggerKind==='POST_SYNC'?'After seller catalog sync':'Manual / not configured'}</td>
          <td>{rule.nextAttemptAtUtc?ruleTime(rule.nextAttemptAtUtc):rule.nextAtUtc?ruleTime(rule.nextAtUtc):rule.automationState==='APPROVED'&&rule.triggerKind==='POST_SYNC'?'After seller sync':'Not scheduled'}
            {rule.nextAtUtc&&rule.nextAttemptAtUtc&&rule.nextAtUtc!==rule.nextAttemptAtUtc&&<small className="rs7-meta">Originally scheduled {ruleTime(rule.nextAtUtc)}</small>}</td>
          <td><span className={'rs16-tag rs16-tag-'+(rule.lastLeaseExpired||rule.lastRunStatus==='FAILED'?'warning':rule.lastRunStatus==='SUCCEEDED'?'success':rule.lastRunStatus==='RUNNING'?'info':'neutral')}>{rule.lastLeaseExpired?'Recovery required':rule.lastRunStatus?statusLabel(rule.lastRunStatus):'No run'}</span>{rule.lastRunAtUtc&&<small className="rs7-meta">{ruleTime(rule.lastRunAtUtc)}</small>}
             {rule.lastFailureCode&&<details className="rs19-diagnostics"><summary>Failure details</summary><p>{failureLabel(rule.lastFailureCode)}</p>{rule.lastAttempts!=null&&<small>Attempt {rule.lastAttempts}. {rule.lastRetryable?'Inspect original run for retry eligibility.':'No further attempt for this run.'}</small>}</details>}
             {rule.failureOccurrenceId&&<details className="rs19-diagnostics"><summary>Automatic execution issue</summary><p>{rule.failureOccurrenceStatus==='PENDING'?'Retry pending':statusLabel(rule.failureOccurrenceStatus)}: {occurrenceReason(rule.failureOccurrenceCode)||'Inspect the original occurrence'}</p><small>Attempt {rule.failureOccurrenceAttempts} · {ruleTime(rule.failureOccurrenceAtUtc)}</small>{rule.failureOccurrenceStatus==='PENDING'&&<small className="rs7-meta">Eligible from {ruleTime(rule.failureOccurrenceRetryAtUtc)}</small>}<button type="button" className="rs7-link" disabled={locked} onClick={()=>onOpen(rule.id,{section:'automation-issues'})}>Inspect automatic history</button></details>}
             {rule.lastRunId&&<button type="button" className="rs7-link" disabled={locked} onClick={()=>onOpen(rule.id,{runId:rule.lastRunId})}>Inspect latest run</button>}</td>
          <td>{rule.lastMatched==null?'No result':rule.lastMatched+' matches'}
            {rule.lastCreatedTasks!=null&&<small className="rs7-meta">{rule.lastCreatedTasks} new · {rule.lastReusedTasks} reused tasks</small>}
            {rule.lastAlertStatus&&<small className="rs7-meta">Alert: {({CREATED:'Delivered',NO_MATCH:'No matches',BELOW_THRESHOLD:'Below threshold',COOLDOWN:'Cooldown'})[rule.lastAlertStatus]||'Review results'}{rule.lastAlertSeverity?' · '+rule.lastAlertSeverity.toLowerCase():''}</small>}</td>
          <td><div className="rs19-row-actions"><button type="button" disabled={locked} onClick={()=>onOpen(rule.id,{section:'automation'})}>{['STOPPED','APPROVAL_REQUIRED'].includes(rule.automationState)?'Review to resume':'Manage trigger'}</button>
            {current&&(rule.ruleState==='ACTIVE'||canActivate(rule)||validRevision(rule.stopGeneration))&&<details className="rs19-row-menu"><summary aria-label={'More actions for '+rule.name}>More</summary><div>
              {rule.ruleState==='ACTIVE'&&validRevision(rule.revision)&&<button type="button" disabled={locked} onClick={()=>prepare(rule,'pause')}>Pause rule</button>}
              {canActivate(rule)&&<button type="button" disabled={locked} onClick={()=>prepare(rule,'activate')}>Activate rule</button>}
              {validRevision(rule.stopGeneration)&&<button type="button" disabled={locked} onClick={()=>prepare(rule,'stop')}>Stop trigger</button>}
            </div></details>}
          </div></td>
        </tr>)}</tbody></table></div>:<p>No rules match this overview filter.</p>}
      {data.pagination.total>PAGE_SIZE&&<nav className="rs7-pagination" aria-label="Automation overview pages">
        <button type="button" disabled={locked||page===1} onClick={()=>setPage(p=>p-1)}>Previous</button>
        <span>{page} of {Math.ceil(data.pagination.total/PAGE_SIZE)}</span>
        <button type="button" disabled={locked||page*PAGE_SIZE>=data.pagination.total} onClick={()=>setPage(p=>p+1)}>Next</button>
      </nav>}
      <p className="rs19-table-note">Counts are for authorized rules across all pages. Results and task counts refer to the latest visible run of the current published version. Automatic execution issues include pending retries and recorded failures or missed deadlines within the current trigger generation; earlier failures remain visible even after later successful runs.</p>
      {!data.rules.length&&page>1&&<button type="button" disabled={locked} onClick={()=>setPage(1)}>Return to first page</button>}
    </>}
    </>}
  </section>;
}
