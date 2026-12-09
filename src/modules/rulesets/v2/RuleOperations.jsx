import React,{useCallback,useEffect,useRef,useState} from 'react';
import {useRead} from './useRuleDetailRead';
import {failureLabel,ruleTime,statusLabel} from './ruleDetailModel.mjs';

const PAGE_SIZE=25;
const states={MANUAL:'Manual only',STOPPED:'Stopped',APPROVED:'Trigger approved',APPROVAL_REQUIRED:'Approval required',DISPATCH_DISABLED:'Dispatch disabled',PLANNING_ERROR:'Planning needs review'};
const filters=[['ALL','total','All rules'],['ACTIVE','active','Active rules'],['SCHEDULED','scheduled','Scheduled rules'],['RUNNING','running','Running now'],['DUE','due','Due for attempt'],['ATTENTION','attention','Needs attention'],['PAUSED','paused','Paused rules'],['POST_SYNC','postSync','After seller sync'],['APPROVED','approved','Approved triggers'],['FAILED','failed','Latest run failed'],['MANUAL','manual','Manual only'],['STOPPED','stopped','Stopped triggers']];
const cadence={DAILY:'Daily',WEEKLY:'Weekly',TWICE_WEEKLY:'Twice weekly',MONTHLY:'Monthly'};
const commands={
  pause:{label:'Pause rule',success:'Rule paused. Automatic runs need fresh approval after reactivation.',description:'Pause manual and automatic execution for this rule. Previously committed tasks and runs are retained.'},
  activate:{label:'Activate rule',success:'Rule activated. Review and approve its automatic trigger separately.',description:'Activate this published version. Automatic execution does not resume until its trigger is separately approved.'},
  stop:{label:'Stop trigger',success:'Automatic runs stopped. Manual execution remains available for an active rule.',description:'Cancel pending occurrences for this trigger generation. Keep the published rule, completed runs and committed tasks.'}
};
const validRevision=value=>Number.isSafeInteger(value)&&value>0&&value<2147483647;
const canActivate=rule=>rule.ruleState==='PAUSED'&&validRevision(rule.revision)&&validRevision(rule.version)&&rule.draftVersion===rule.version;

export default function RuleOperations({api,schema,onDenied,onOpen,onChanged}) {
  const [filter,setFilter]=useState('ALL'),[page,setPage]=useState(1);
  const [search,setSearch]=useState(''),[query,setQuery]=useState('');
  const [pending,setPending]=useState(null),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[notice,setNotice]=useState('');
  const controller=useRef(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const request=useCallback(options=>api.operations({page,limit:PAGE_SIZE,state:filter,...(query?{search:query}:{})},options),[api,page,filter,query]);
  const result=useRead(JSON.stringify([page,filter,query]),request,onDenied);
  const data=result.data,locked=Boolean(pending)||busy;
  function refresh() {result.reload();onChanged?.();}
  function prepare(rule,kind) {
    if(locked||!data||!schema?.automaticDispatch)return;
    if(kind==='stop'?!validRevision(rule.stopGeneration):kind==='pause'?(rule.ruleState!=='ACTIVE'||!validRevision(rule.revision)):!canActivate(rule))return;
    const body=kind==='stop'?{expectedGeneration:rule.stopGeneration}:{requestId:crypto.randomUUID(),expectedRevision:rule.revision};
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
    <div className="rs7-section-head"><div><h2>Automation Control Center</h2><p className="rs7-note">Manage automation from the existing Rulesets workspace.</p></div><button type="button" disabled={locked} onClick={result.reload}>Refresh overview</button></div>
    <p className="rs7-note">Counts cover all currently authorized rules, not just this page or search. Running, failures, matches and new/reused tasks describe the latest visible run of the current published version. Counts may overlap.</p>
    {notice&&<p role="status" className="rs7-note">{notice}</p>}
    {pending&&<div className="rs7-confirm" role="group" aria-label={commands[pending.kind].label+' confirmation'}>
      <h3>{commands[pending.kind].label}: {pending.name}</h3><p>{commands[pending.kind].description}</p>
      <div className="rs7-actions"><button type="button" className="rs7-primary" disabled={busy} onClick={commit}>{busy?'Working…':uncertain?'Retry same request':'Confirm '+commands[pending.kind].label.toLowerCase()}</button>
        <button type="button" disabled={busy} onClick={uncertain?inspectInstead:()=>setPending(null)}>{uncertain?'Inspect saved state':'Cancel'}</button></div>
    </div>}
    {result.error&&<p role="alert" className="rs7-error">{result.error} <button type="button" disabled={locked} onClick={result.reload}>Retry overview</button></p>}
    {!data&&!result.error&&<p role="status">Loading automation overview…</p>}
    <form className="rs7-actions rs18-control-search" onSubmit={e=>{e.preventDefault();if(!locked){setQuery(search.trim());setPage(1);}}}>
      <label className="rs7-field">Search automation rules<input value={search} maxLength={100} disabled={locked} onChange={e=>setSearch(e.target.value)}/></label>
      <button type="submit" disabled={locked}>Search</button><button type="button" disabled={locked} onClick={()=>{setSearch('');setQuery('');setFilter('ALL');setPage(1);}}>Clear filters</button>
    </form>
    {data&&<>
      {!data.dispatchEnabled&&<p className="rs7-note">Automatic dispatch is disabled. Approved definitions do not execute automatically.</p>}
      <div className="rs18-ops-totals">
        {filters.map(([value,key,label])=><button type="button" key={value} aria-pressed={filter===value} disabled={locked}
          onClick={()=>{setFilter(value);setPage(1);}}><span>{label}</span><strong>{Number.isFinite(data.summary[key])?data.summary[key]:'Unavailable'}</strong></button>)}
      </div>
      {data.rules.length?<div className="rs7-table-wrap" tabIndex={0} role="region" aria-label="Automation monitoring table"><table className="rs7-table" aria-label="Rule operations">
        <thead><tr><th scope="col">Rule</th><th scope="col">Automation</th><th scope="col">Next pending attempt</th><th scope="col">Latest run</th><th scope="col">Matches / tasks</th><th scope="col">Controls</th></tr></thead>
        <tbody>{data.rules.map(rule=><tr key={rule.id}>
          <td><button type="button" className="rs7-link" disabled={locked} onClick={()=>onOpen(rule.id)}>{rule.name}</button>
            <span className="rs7-meta">{schema.sources.find(source=>source.key===rule.source)?.label||'Source unavailable'} · {statusLabel(rule.ruleState)}{rule.version?' · v'+rule.version:''}</span></td>
          <td>{states[rule.automationState]||'Unavailable'}{rule.planningFailureCode&&<small className="rs7-meta">{rule.planningFailureCode}</small>}
            {rule.triggerKind==='SCHEDULE'&&<small className="rs7-meta">{cadence[rule.cadence]||'Schedule'}{rule.localTime?' · '+rule.localTime+' (calendar time)':''} · {rule.legacyEndDate?'Existing end date '+rule.legacyEndDate:'Runs until stopped'}</small>}
            {rule.triggerKind==='POST_SYNC'&&<small className="rs7-meta">After seller catalog sync</small>}</td>
          <td>{rule.nextAttemptAtUtc?ruleTime(rule.nextAttemptAtUtc):rule.nextAtUtc?ruleTime(rule.nextAtUtc):rule.automationState==='APPROVED'&&rule.triggerKind==='POST_SYNC'?'After seller sync':'Not scheduled'}
            {rule.nextAtUtc&&rule.nextAttemptAtUtc&&rule.nextAtUtc!==rule.nextAttemptAtUtc&&<small className="rs7-meta">Originally scheduled {ruleTime(rule.nextAtUtc)}</small>}</td>
          <td>{rule.lastLeaseExpired?'Recovery required':rule.lastRunStatus?statusLabel(rule.lastRunStatus):'No run'}{rule.lastRunAtUtc&&<small className="rs7-meta">{ruleTime(rule.lastRunAtUtc)}</small>}
             {rule.lastFailureCode&&<small className="rs7-meta">{failureLabel(rule.lastFailureCode)}</small>}
             {rule.lastRunStatus==='FAILED'&&<small className="rs7-meta">Attempt {rule.lastAttempts??'unavailable'}. {rule.lastRetryable
               ?rule.lastOrigin==='AUTOMATIC'?'Check the occurrence for its retry state.':'Open the original run to check retry eligibility.'
               :'Terminal: no further attempt for this run. Review the cause before starting new work.'}</small>}
             {rule.lastRunId&&<button type="button" className="rs7-link" disabled={locked} onClick={()=>onOpen(rule.id,{runId:rule.lastRunId})}>Inspect latest run</button>}</td>
          <td>{rule.lastMatched==null?'Unavailable':rule.lastMatched+' matches'}
            {rule.lastCreatedTasks!=null&&<small className="rs7-meta">{rule.lastCreatedTasks} new · {rule.lastReusedTasks} reused tasks</small>}</td>
          <td><div className="rs18-row-controls">
            {rule.ruleState==='ACTIVE'&&validRevision(rule.revision)&&<button type="button" disabled={locked} onClick={()=>prepare(rule,'pause')}>Pause rule</button>}
            {canActivate(rule)&&<button type="button" disabled={locked} onClick={()=>prepare(rule,'activate')}>Activate rule</button>}
            {validRevision(rule.stopGeneration)&&<button type="button" disabled={locked} onClick={()=>prepare(rule,'stop')}>Stop trigger</button>}
            <button type="button" disabled={locked} onClick={()=>onOpen(rule.id,{section:'automation'})}>{['STOPPED','APPROVAL_REQUIRED'].includes(rule.automationState)?'Review to resume':'Manage trigger'}</button>
          </div></td>
        </tr>)}</tbody></table></div>:<p>No rules match this overview filter.</p>}
      {data.pagination.total>PAGE_SIZE&&<nav className="rs7-pagination" aria-label="Automation overview pages">
        <button type="button" disabled={locked||page===1} onClick={()=>setPage(p=>p-1)}>Previous</button>
        <span>{page} of {Math.ceil(data.pagination.total/PAGE_SIZE)}</span>
        <button type="button" disabled={locked||page*PAGE_SIZE>=data.pagination.total} onClick={()=>setPage(p=>p+1)}>Next</button>
      </nav>}
      {!data.rules.length&&page>1&&<button type="button" disabled={locked} onClick={()=>setPage(1)}>Return to first page</button>}
    </>}
  </section>;
}
