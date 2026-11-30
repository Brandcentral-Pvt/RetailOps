import React,{useMemo,useState} from 'react';
import {Button,Input,Pagination,Select,Tooltip} from 'antd';
import {SearchOutlined,WarningOutlined,ArrowRightOutlined,ReloadOutlined} from '@ant-design/icons';
import {Panel,MiniState,fmtNum,fmtPct,ShareBar} from './primitives';

const SEVERITY={critical:'Critical',warning:'Warning',info:'Review',attention:'Needs attention',unknown:'Insufficient evidence',healthy:'Healthy'};
const FEEDS={current:'Current',partial:'Partial coverage',stale:'Stale report date',unknown:'Not observed',not_applicable:'Not configured'};
const RUNS={failed:'Failed',partial:'Partial result',running:'Active',completed:'Completed',skipped:'Skipped',unknown:'Unknown'};
const rank={critical:0,attention:1,unknown:2,healthy:3};
const number=value=>value==null?'N/A':fmtNum(value);
const percent=value=>value==null?'N/A':fmtPct(value);
const clock=value=>value?String(value).replace('T',' ').slice(0,16):'N/A';
const sellerText=s=>s.sellerName||s.sellerId;
const Tag=({state,labels=SEVERITY})=><span className={'ops-health-tag ops-health-tag--'+state}>{labels[state]||state||'Unknown'}</span>;
const emptyState=(status,title,onRetry,empty)=>status==='loading'?<MiniState tone="loading" title={'Loading '+title}/>:status==='error'?<MiniState tone="error" title={title+' unavailable'} onRetry={onRetry}/>:empty?<MiniState tone="empty" title={'No '+title} note="No matching active seller records for this selection."/>:null;
function usePage(rows,size=10){
 const [page,setPage]=useState(1);
 const last=Math.max(1,Math.ceil(rows.length/size)),current=Math.min(last,page);
 return {current,reset:()=>setPage(1),items:rows.slice((current-1)*size,current*size),footer:rows.length>size?<div className="ops-health-pagination"><span className="ops-muted">{rows.length} records</span><Pagination size="small" current={current} pageSize={size} total={rows.length} showSizeChanger={false} onChange={setPage}/></div>:null};
}
function SellerButton({seller,onSeller}){
 return <button className="ops-health-seller" type="button" onClick={()=>onSeller(seller.sellerId)}>{sellerText(seller)}<ArrowRightOutlined aria-hidden="true"/></button>;
}
function Search({value,onChange,label}){
 return <Input allowClear value={value} onChange={e=>onChange(e.target.value)} aria-label={label} placeholder="Search seller or marketplace" prefix={<SearchOutlined/>}/>;
}
const matches=(seller,query)=>[seller.sellerName,seller.sellerId,seller.marketplace].some(x=>String(x||'').toLowerCase().includes(query.trim().toLowerCase()));

export function OperationalRiskPanel({data,status,onRetry,onSeller,onJump}){
 const [severity,setSeverity]=useState('all'),[search,setSearch]=useState('');
 const rows=useMemo(()=>(data?.risks||[]).filter(r=>(severity==='all'||r.severity===severity)&&[r.sellerName,r.sellerId,r.message,r.code].some(v=>String(v||'').toLowerCase().includes(search.toLowerCase().trim()))),[data,severity,search]);
 const page=usePage(rows,8);
 const state=emptyState(status,'operational risks',onRetry,!data?.sellerCount);
 return <Panel id="ops-risk-queue" span={12} kicker="Operational risk queue" meta={data?.asOf?'Business clock: '+clock(data.asOf):'Current operational snapshot'} actions={<Button size="small" icon={<ReloadOutlined/>} onClick={onRetry}>Refresh operations</Button>}>
  {state||<>
   <div className="ops-risk-summary">
    {['critical','warning','info'].map(k=><button type="button" className={'ops-risk-count ops-health-tag--'+k} aria-pressed={severity===k} key={k} onClick={()=>{setSeverity(severity===k?'all':k);page.reset();}}><span>{SEVERITY[k]}</span><strong className="ops-num">{number(data.riskCounts?.[k]??0)}</strong></button>)}
    <div className="ops-risk-count"><span>Active sellers assessed</span><strong className="ops-num">{number(data.sellerCount)}</strong></div>
   </div>
   <div className="ops-health-toolbar"><Input allowClear prefix={<SearchOutlined/>} aria-label="Search operational risks" placeholder="Search risk or seller" value={search} onChange={e=>{setSearch(e.target.value);page.reset();}}/><Select aria-label="Risk severity" value={severity} onChange={v=>{setSeverity(v);page.reset();}} options={[{value:'all',label:'All severities'},...['critical','warning','info'].map(k=>({value:k,label:SEVERITY[k]}))]}/></div>
   {rows.length===0?<MiniState title={data.riskCount===0?'No rule-triggered risks':'No matching risks'} note={data.riskCount===0?'This is not a guarantee of complete source coverage. Review seller health for evidence.':'Change the severity or search.'}/>:<div className="ops-risk-list">{page.items.map(r=><article key={r.id} className="ops-risk-item"><div className="ops-risk-content"><div className="ops-risk-title"><Tag state={r.severity}/><strong>{sellerText(r)}</strong></div><div>{r.message}</div><small>Next action: {r.action}</small></div><div className="ops-risk-actions"><Button size="small" onClick={()=>onSeller(r.sellerId)}>Filter seller</Button><Button size="small" type="text" onClick={()=>onJump(r.panel)}>View evidence <ArrowRightOutlined/></Button></div></article>)}</div>}
   {page.footer}
   <div className="ops-muted ops-evidence-note">Signals are recalculated from observed records. No automatic task creation, acknowledgment or synchronization is performed.</div>
  </>}
 </Panel>;
}
function SellerTablePanel({id,kicker,meta,data,status,onRetry,onSeller,columns,render,sort,filter,span=12}){
 const [search,setSearch]=useState('');
 const rows=useMemo(()=>{const all=(data?.sellers||[]).filter(s=>matches(s,search)&&(!filter||filter(s)));return sort?[...all].sort(sort):all;},[data,search,sort,filter]);
 const page=usePage(rows);
 const state=emptyState(status,kicker.toLowerCase(),onRetry,!data?.sellerCount);
 return <Panel id={id} span={span} kicker={kicker} meta={meta}>
  {state||<>
   <div className="ops-health-toolbar"><Search value={search} onChange={v=>{setSearch(v);page.reset();}} label={'Search '+kicker.toLowerCase()}/></div>
   {rows.length===0?<MiniState title="No matching sellers"/>:<div className="ops-health-table-wrap" role="region" aria-label={kicker+' table'} tabIndex={0}><table className="ops-health-table"><thead><tr><th>Seller</th>{columns.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>{page.items.map(s=><tr key={s.sellerId}><th scope="row"><SellerButton seller={s} onSeller={onSeller}/><small>{s.marketplace||'N/A'}</small></th>{render(s)}</tr>)}</tbody></table></div>}
   {page.footer}
  </>}
 </Panel>;
}
const byHealth=(a,b)=>(rank[a.health.severity]??4)-(rank[b.health.severity]??4)||(a.health.score??101)-(b.health.score??101)||sellerText(a).localeCompare(sellerText(b));
export function SellerHealthPanel(props){
 const policy=props.data?.policy;
 return <SellerTablePanel {...props} id="ops-seller-health" kicker="Seller health" meta="Rule-based evidence score · active sellers only" sort={byHealth} columns={['Health / evidence','Last reported stock','Catalog freshness','Latest refresh']} render={s=>{
  const h=s.health,c=s.catalog;
  const details=Object.entries(h.evidence||{}).map(([k,v])=>k+': '+(v.value==null?'N/A':Math.round(v.value)+' / 100')+' (weight '+v.weight+')').join(' · ');
  return <><td><div className="ops-health-cell"><Tag state={h.severity}/><Tooltip title={details}><strong>{h.score==null?'N/A':h.score+' / 100'}</strong></Tooltip><small>{h.observedWeight}/{h.maxWeight} evidence weight · minimum {policy?.minScoreWeight??70}</small></div></td><td><strong>{number(c.outOfStock)} / {number(c.knownStock)}</strong><small>{percent(c.oosPct)} out of stock · {number(c.active-c.knownStock)} unknown</small></td><td><strong>{number(c.fresh)} / {number(c.active)}</strong><small>{number(c.stale)} stale · {number(c.unknownScrape)} unknown</small></td><td>{clock(c.lastScrapedAt)}<small>Business clock</small></td></>;
 }}/>;
}
function FeedCell({feed}){
 if(!feed)return <td>N/A</td>;
 return <td><div className="ops-health-cell"><Tag state={feed.state} labels={FEEDS}/><strong>{feed.latestDate||'N/A'}</strong><small>{feed.expectedDays==null?'No configured Ads context':feed.observedDays+' / '+feed.expectedDays+' completed days observed'}</small>{feed.lagDays!=null&&<small>{feed.lagDays} calendar day(s) behind today</small>}</div></td>;
}
export function SourceFreshnessPanel(props){
 return <SellerTablePanel {...props} id="ops-source-freshness" kicker="Source freshness" meta="Last 30 completed days + today · reporting date, not import time" columns={['GMS observations','Advertising observations']} render={s=><><FeedCell feed={s.sources.gms}/><FeedCell feed={s.sources.ads}/></>}/>;
}
export function TaskPerformancePanel(props){
 return <SellerTablePanel {...props} id="ops-task-performance" kicker="Seller task performance" meta="Live workload and completions in last 30 days + today" columns={['Open / overdue','SLA breached','Completed','On-time completion','Reworked completions']} render={s=>s.tasks?<><td><strong>{number(s.tasks.open)} / {number(s.tasks.overdue)}</strong><small>Open / overdue</small></td><td>{number(s.tasks.slaBreached)}</td><td>{number(s.tasks.completed30d)}</td><td><strong>{percent(s.tasks.onTimePct)}</strong><small>{number(s.tasks.onTime30d)} of {number(s.tasks.completedWithDue30d)} with due dates</small></td><td>{number(s.tasks.reworked30d)}</td></>:<td colSpan={5}>Not available</td>}/>;
}
function RunCell({run}){
 return <td>{!run?<span className="ops-muted">No run observed in lookback</span>:<div className="ops-health-cell"><Tag state={run.state} labels={RUNS}/><strong>{run.status}</strong><small>{clock(run.startedAt)} · {run.endedAt?'Ended '+clock(run.endedAt):'No end recorded'}</small><small>{number(run.processedAsins)} processed / {number(run.totalAsins)} · {number(run.failedAsins)} failed</small><small className="ops-run-id" title={run.id}>Run detail ID: {run.id}</small></div>}</td>;
}
export function SyncHistoryPanel(props){
 return <SellerTablePanel {...props} id="ops-sync-history" kicker="Recorded synchronization outcomes" meta="Latest persisted seller-level run per source · last 30 days + today" columns={['Live API sync','In-house scraper']} render={s=><><RunCell run={s.sync?.live}/><RunCell run={s.sync?.scraper}/></>}/>;
}
