import React,{useCallback,useMemo,useState} from 'react';
import {useRead} from './useRuleDetailRead';
import {ruleTime} from './ruleDetailModel.mjs';
import './automationMonitoring.css';

const PAGE_SIZE=25;
const number=value=>Number.isFinite(Number(value))&&value!==null&&value!==undefined?Number(value).toLocaleString('en-IN'):'Unavailable';
const human=value=>typeof value==='string'?value.replaceAll('_',' '):'Unavailable';
const outcomeColumns=[['succeeded','Successful','success'],['partial','Partial','partial'],['failed','Failed','failed'],['missed','Missed','missed'],['skipped','Skipped','skipped'],['running','Running','running'],['pending','Pending','pending']];
const sections=[['RULES','Rule performance'],['RUNS','Execution history'],['SELLERS','Seller performance'],['TEAM','Employee / supervisor workload'],['UPCOMING','Upcoming executions'],['AUDIT','Lifecycle and failure audit']];
const utcDay=value=>new Date(Date.parse(value)+330*60000).toISOString().slice(0,10);
function trendDays(data){
 if(!Number.isFinite(Date.parse(data.fromUtc))||!Number.isFinite(Date.parse(data.asOfUtc)))return [];
 const first=Date.parse(utcDay(data.fromUtc)+'T00:00:00Z'),last=Date.parse(utcDay(data.asOfUtc)+'T00:00:00Z'),byDay=new Map(data.trend.map(row=>[row.day,row]));
 const result=[];
 for(let t=first;t<=last&&result.length<90;t+=86400000){
  const day=new Date(t).toISOString().slice(0,10);result.push(byDay.get(day)||{day,total:0});
 }
 return result;
}
function Trend({data}){
 const days=useMemo(()=>trendDays(data),[data]),max=Math.max(1,...days.map(d=>Number(d.total)||0));
 return <section className="rs23-panel" aria-label="Daily automation execution trend">
  <h3>Daily execution outcomes (IST)</h3>
  <div className="rs23-legend">{outcomeColumns.map(([key,label,color])=><span key={key}><i className={'rs23-bar-'+color}/>{label}</span>)}</div>
  <div className="rs23-chart-scroll" tabIndex={0} role="region" aria-label="Scrollable daily execution chart"><div className="rs23-chart" style={{minWidth:Math.max(260,days.length*31)}}>
   {days.map(d=><div className="rs23-day" key={d.day} title={d.day+': '+outcomeColumns.map(([key,label])=>label+' '+Number(d[key]||0)).join(', ')}>
    <span className="rs23-day-total">{number(d.total)}</span>
    <div className="rs23-column" style={{height:Math.max(d.total?2:0,Number(d.total||0)/max*112)}}>{outcomeColumns.map(([key,label,color])=>Number(d[key])>0&&<span key={key} className={'rs23-bar-'+color} style={{flex:Number(d[key])}} aria-label={label+' '+number(d[key])}/>)}</div>
    <span className="rs23-day-label">{d.day.slice(5)}</span>
   </div>)}
  </div></div>
  <details><summary>Daily totals table</summary><div className="rs7-table-wrap"><table className="rs7-table"><thead><tr><th scope="col">Date (IST)</th><th scope="col">Total</th>{outcomeColumns.map(([key,label])=><th key={key} scope="col">{label}</th>)}</tr></thead><tbody>{days.map(d=><tr key={d.day}><td>{d.day}</td><td>{number(d.total)}</td>{outcomeColumns.map(([key])=><td key={key}>{number(d[key]||0)}</td>)}</tr>)}</tbody></table></div></details>
 </section>;
}
const col=(key,label,render=number)=>({key,label,render});
function columns(engine,section,tasks){
 if(section==='RULES')return [col('name','Rule / workflow',v=>v||'Name unavailable'),col('source','Source / workflow',human),col('state','Rule state',human),col('ready','Config. ready',v=>v?'Yes':'No'),col('total','Due occurrences'),...outcomeColumns.map(([key,label])=>col(key,label)),...(tasks?[col('generated','Generated tasks'),col('approved','Approved'),col('completed','Completed'),col('overdue','Overdue')]:[])];
 if(section==='RUNS')return [col('name','Rule / workflow',v=>v||'Name unavailable'),col('source','Source / workflow',human),col('atUtc','Occurrence time',ruleTime),col('outcome','Outcome',human),col('attempts','Attempts',v=>v==null?'Not applicable':number(v)),...(engine==='PRODUCT'?[col('evaluated','Evaluated items'),col('matched','Matches'),col('unknown','Unknown items')]:[])];
 if(section==='SELLERS')return [col('sellerName','Seller',v=>v||'Name unavailable'),col('observations','Observed occurrences'),...(engine==='PRODUCT'?[col('evaluated','Evaluated items'),col('matched','Matches'),col('unknown','Unknown items'),col('blocked','Coverage exceptions')]:[col('assigned','Assigned receipts'),col('blocked','Blocked receipts'),col('deferred','Deferred receipts'),col('pending','Pending receipts')])];
 if(section==='TEAM')return [col('personName','Current employee / supervisor',v=>v||'Name unavailable'),col('role','Role',human),col('generated','Cohort tasks'),col('approved','Approved'),col('completed','Completed'),col('awaitingReview','Awaiting review'),col('overdue','Overdue')];
 if(section==='UPCOMING')return [col('name','Rule / workflow',v=>v||'Name unavailable'),col('source','Source / workflow',human),col('kind','Trigger',human),col('atUtc','Scheduled / event time',ruleTime),col('nextAttemptAtUtc','Next eligible time',ruleTime),col('attempts','Attempts',v=>v===null?'Not applicable':number(v))];
 return [col('name','Rule / workflow',v=>v||'Name unavailable'),col('sellerName','Seller',v=>v||'Run-wide'),col('action','Action',human),col('actorName','Recorded actor',v=>v||'System / unavailable'),col('eventAtUtc','Recorded time',ruleTime)];
}
function valid(data,engine,section,days){
 return data?.contractVersion===1&&data.engine===engine&&data.section===section&&data.days===days&&Array.isArray(data.rows)&&Array.isArray(data.trend)&&data.summary&&data.pagination&&Number.isFinite(data.pagination.total);
}
export default function AutomationMonitoring({api,onDenied,onOpen,onOpenNative,canManageTasks,refreshToken}){
 const [engine,setEngine]=useState('PRODUCT'),[section,setSection]=useState('RULES'),[days,setDays]=useState(7),[page,setPage]=useState(1),[search,setSearch]=useState(''),[query,setQuery]=useState('');
 const actualEngine=canManageTasks?engine:'PRODUCT',actualSection=!canManageTasks&&section==='TEAM'?'RULES':section;
 const request=useCallback(options=>api.monitoring({engine:actualEngine,section:actualSection,days,page,limit:PAGE_SIZE,search:query},options),[api,actualEngine,actualSection,days,page,query]);
 const result=useRead(JSON.stringify([actualEngine,actualSection,days,page,query,refreshToken]),request,onDenied);
 const data=valid(result.data,actualEngine,actualSection,days)?result.data:null;
 function reset(next){next();setPage(1);setSearch('');setQuery('');}
 const cols=columns(actualEngine,actualSection,data?.taskMetricsAvailable);
 const drill=['RULES','RUNS','UPCOMING','AUDIT'].includes(actualSection);
 const keyFor=(row,i)=>[row.ruleId,row.sellerId,row.personId,row.role,row.occurrenceId,row.action,row.eventAtUtc,i].join(':');
 return <section className="rs8-work-area rs23-monitor" aria-label="Automation performance dashboard">
  <div className="rs7-section-head"><div><h2>Automation performance dashboard</h2><p className="rs7-note">Monitor authorized execution receipts and their generated tasks. No execution or assignment changes are made here.</p></div><button type="button" onClick={result.reload}>Refresh dashboard</button></div>
  <div className="rs7-actions" aria-label="Automation engines"><button type="button" aria-pressed={actualEngine==='PRODUCT'} onClick={()=>reset(()=>setEngine('PRODUCT'))}>Product rules</button>{canManageTasks&&<button type="button" aria-pressed={actualEngine==='NATIVE'} onClick={()=>reset(()=>setEngine('NATIVE'))}>Recurring workflows</button>}</div>
  <div className="rs19-operations-toolbar"><label className="rs7-field">Monitoring period<select value={days} onChange={e=>{setDays(Number(e.target.value));setPage(1);}}><option value={7}>Last 7 calendar days</option><option value={30}>Last 30 calendar days</option><option value={90}>Last 90 calendar days</option></select></label></div>
  {result.error&&<p role="alert" className="rs7-error">{result.error} <button type="button" onClick={result.reload}>Retry dashboard</button></p>}
  {!result.error&&!result.data&&<p role="status">Loading automation performance…</p>}
  {result.data&&!data&&<p role="alert" className="rs7-error">The current monitoring API response is unavailable or incompatible. Deploy matching frontend and backend.</p>}
  {data&&<>
   <p className="rs7-note">Window: {ruleTime(data.fromUtc)} to {ruleTime(data.asOfUtc)}. Current approvals and configuration are shown as of this snapshot. {data.enabled?'Dispatcher configured on.':'Dispatcher configured off.'} Configuration readiness does not establish worker or live provider health.</p>
   <div className="rs23-kpis" aria-label="Execution summary">{[
    ['Authorized rules',data.summary.rules],['Configuration ready',data.summary.readyRules],['Next executions',data.summary.upcomingRules],
    ['Due occurrences',data.summary.total],['Successful',data.summary.succeeded],['Partial coverage',data.summary.partial],['Failed',data.summary.failed],['Missed',data.summary.missed],
    ['Running',data.summary.running],['Pending',data.summary.pending],['Skipped',data.summary.skipped],
    ...(actualEngine==='PRODUCT'?[['Evaluated items',data.summary.evaluated],['Matched items',data.summary.matched],['Unknown items',data.summary.unknown]]:[])
   ].map(([label,value])=><div className="rs23-kpi" key={label}><span>{label}</span><strong>{number(value)}</strong></div>)}</div>
   {data.taskMetricsAvailable&&data.tasks&&<section className="rs23-panel"><h3>Generated task cohort (current status)</h3><p className="rs7-note">Distinct newly generated canonical tasks from these occurrences, including native recovery assignments. Reused product incidents and linked existing resolution tasks are not counted as new. Approval and completion are separate stored states.</p><div className="rs23-kpis">{[['Generated',data.tasks.generated],['Approved',data.tasks.approved],['Completed',data.tasks.completed],['Awaiting review',data.tasks.awaitingReview],['Overdue',data.tasks.overdue]].map(([label,value])=><div className="rs23-kpi" key={label}><span>{label}</span><strong>{number(value)}</strong></div>)}</div></section>}
   {!data.taskMetricsAvailable&&<p className="rs7-note">Task metrics require current task management access.</p>}
   <Trend data={data}/>
  </>}
  <div className="rs7-actions" aria-label="Monitoring breakdown">{sections.filter(([value])=>value!=='TEAM'||canManageTasks).map(([value,label])=><button type="button" key={value} aria-pressed={actualSection===value} onClick={()=>reset(()=>setSection(value))}>{label}</button>)}</div>
  <form className="rs19-operations-toolbar" onSubmit={e=>{e.preventDefault();setQuery(search.trim());setPage(1);}}><label className="rs7-field">Search breakdown<input type="search" maxLength={100} value={search} onChange={e=>setSearch(e.target.value)}/></label><button type="submit">Search</button></form>
  {data&&<>
   {actualSection==='TEAM'&&<p className="rs7-note">Current assignment and reviewer workload for the generated task cohort, not individual historical productivity or quality scores.</p>}
   {actualSection==='SELLERS'&&<p className="rs7-note">Observed seller results only. Run-wide failures without seller evidence are excluded; a seller with no recorded rows is not assumed to have succeeded.</p>}
   {actualSection==='RUNS'&&<p className="rs7-note">Stored execution outcomes for occurrences due within the selected period. Open the corresponding run or recurring occurrence for its authorized evidence.</p>}
   {actualSection==='UPCOMING'&&<p className="rs7-note">Next planned execution per configuration-ready rule, including due product-rule retries. Native workflows show the stored next planning time. Event-triggered rules without a queued occurrence have no predicted time.</p>}
   {actualSection==='AUDIT'&&!data.auditAvailable&&<p role="alert" className="rs7-error">Some failure audit storage is unavailable. Review the deployed migrations before relying on this history.</p>}
   {actualSection==='AUDIT'&&<p className="rs7-note">Lifecycle events in the selected period, plus failure actions and escalation outcomes for due occurrences in that period. Open original history for reasons and task links.</p>}
   <div className="rs7-table-wrap" tabIndex={0} role="region" aria-label="Automation monitoring breakdown"><table className="rs7-table"><thead><tr>{cols.map(c=><th key={c.key} scope="col">{c.label}</th>)}{drill&&<th scope="col">Inspect</th>}</tr></thead><tbody>{data.rows.map((row,i)=><tr key={keyFor(row,i)}>{cols.map(c=><td key={c.key}>{c.render(row[c.key])}</td>)}{drill&&<td><button type="button" className="rs7-link" onClick={()=>actualEngine==='NATIVE'?onOpenNative(row.ruleId,row.runId):onOpen(row.ruleId,row.runId?{runId:row.runId}:{section:actualSection==='AUDIT'?'automation-issues':'automation'})}>Open history</button></td>}</tr>)}</tbody></table></div>
   {!data.rows.length&&<p>No recorded rows match this breakdown.</p>}
   <div className="rs7-actions"><span>{number(data.pagination.total)} rows</span>{page>1&&<button type="button" onClick={()=>setPage(p=>p-1)}>Previous</button>}<span>Page {page} of {Math.max(1,Math.ceil(data.pagination.total/PAGE_SIZE))}</span><button type="button" disabled={page*PAGE_SIZE>=data.pagination.total} onClick={()=>setPage(p=>p+1)}>Next</button></div>
  </>}
 </section>;
}
