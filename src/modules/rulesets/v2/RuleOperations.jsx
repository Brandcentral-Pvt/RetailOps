import React,{useCallback,useState} from 'react';
import {useRead} from './useRuleDetailRead';
import {failureLabel,ruleTime,statusLabel} from './ruleDetailModel.mjs';

const states={MANUAL:'Manual only',STOPPED:'Stopped',APPROVED:'Trigger approved',APPROVAL_REQUIRED:'Approval required',DISPATCH_DISABLED:'Dispatch disabled',PLANNING_ERROR:'Planning needs review'};
const filters=[['ALL','total','All rules'],['APPROVED','approved','Approved triggers'],['ATTENTION','attention','Needs attention'],['MANUAL','manual','Manual only'],['STOPPED','stopped','Stopped']];
export default function RuleOperations({api,schema,onDenied,onOpen}) {
  const [filter,setFilter]=useState('ALL');
  const [page,setPage]=useState(1);
  const request=useCallback(options=>api.operations({page,limit:25,state:filter},options),[api,page,filter]);
  const result=useRead(page+':'+filter,request,onDenied);
  const data=result.data;
  return <section className="rs8-work-area" aria-label="Automation overview">
    <div className="rs7-section-head"><h2>Automation overview</h2><button type="button" onClick={result.reload}>Refresh overview</button></div>
    <p className="rs7-note">Current authorized published rules and trigger generations. Run totals and task counts refer to the latest visible run, not lifetime totals.</p>
    {result.error&&<p role="alert" className="rs7-error">{result.error} <button type="button" onClick={result.reload}>Retry overview</button></p>}
    {!data&&!result.error&&<p role="status">Loading automation overview…</p>}
    {data&&<>
      {!data.dispatchEnabled&&<p className="rs7-note">Automatic dispatch is disabled. Approved definitions do not execute automatically.</p>}
      <div className="rs18-ops-totals">
        {filters.map(([value,key,label])=><button type="button" key={value} aria-pressed={filter===value}
          onClick={()=>{setFilter(value);setPage(1);}}><span>{label}</span><strong>{data.summary[key]}</strong></button>)}
      </div>
      {data.rules.length?<div className="rs7-table-wrap" tabIndex={0} role="region" aria-label="Automation monitoring table"><table className="rs7-table" aria-label="Rule operations">
        <thead><tr><th scope="col">Rule</th><th scope="col">Automation</th><th scope="col">Next pending</th><th scope="col">Latest run</th><th scope="col">Matches / tasks</th></tr></thead>
        <tbody>{data.rules.map(rule=><tr key={rule.id}>
          <td><button type="button" className="rs7-link" onClick={()=>onOpen(rule.id)}>{rule.name}</button>
            <span className="rs7-meta">{schema.sources.find(source=>source.key===rule.source)?.label||'Source unavailable'} · {statusLabel(rule.ruleState)}</span></td>
          <td>{states[rule.automationState]||'Unavailable'}{rule.planningFailureCode&&<small className="rs7-meta">{rule.planningFailureCode}</small>}</td>
          <td>{rule.nextAtUtc?ruleTime(rule.nextAtUtc):rule.automationState==='APPROVED'&&rule.triggerKind==='POST_SYNC'?'After seller sync':'Not scheduled'}</td>
          <td>{rule.lastLeaseExpired?'Recovery required':rule.lastRunStatus?statusLabel(rule.lastRunStatus):'No run'}{rule.lastRunAtUtc&&<small className="rs7-meta">{ruleTime(rule.lastRunAtUtc)}</small>}
             {rule.lastFailureCode&&<small className="rs7-meta">{failureLabel(rule.lastFailureCode)}</small>}
             {rule.lastRunStatus==='FAILED'&&<small className="rs7-meta">Attempt {rule.lastAttempts}. {rule.lastRetryable
               ?rule.lastOrigin==='AUTOMATIC'?'Check the occurrence for its retry state.':'Open the original run to check retry eligibility.'
               :'Terminal: no further attempt for this run. Review the cause before starting new work.'}</small>}</td>
          <td>{rule.lastMatched==null?'Unavailable':rule.lastMatched+' matches'}
            {rule.lastCreatedTasks!=null&&<small className="rs7-meta">{rule.lastCreatedTasks} new · {rule.lastReusedTasks} reused tasks</small>}</td>
        </tr>)}</tbody></table></div>:<p>No rules match this overview filter.</p>}
      {data.pagination.total>25&&<nav className="rs7-pagination" aria-label="Automation overview pages">
        <button type="button" disabled={page===1} onClick={()=>setPage(p=>p-1)}>Previous</button>
        <span>{page} of {Math.ceil(data.pagination.total/25)}</span>
        <button type="button" disabled={page*25>=data.pagination.total} onClick={()=>setPage(p=>p+1)}>Next</button>
      </nav>}
    </>}
  </section>;
}
