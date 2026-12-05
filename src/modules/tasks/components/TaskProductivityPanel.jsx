import React,{useEffect,useRef,useState} from 'react';
import {Alert,Button,Card,Input,Select,Skeleton,Space,Tag,Typography} from 'antd';
import {Download,RefreshCw} from 'lucide-react';
import tasksApi from '../services/tasksApi';
import {TaskTable,taskCount,taskStamp} from './TaskWorkspaceUi';
import './taskProductivity.css';
const DAY=86400000,IST=330*60000;
const groupOptions=[{value:'workflow',label:'Workflow'},{value:'employee',label:'Employee'},{value:'seller',label:'Seller'},{value:'team',label:'Internal team'}];
function initial(){
 const today=new Date(Date.now()+IST),to=today.toISOString().slice(0,10),from=new Date(today.getTime()-29*DAY).toISOString().slice(0,10);
 return {from,to,profile:'ALL',groupBy:'workflow',page:1,limit:25};
}
const validRange=({from,to})=>{
 if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to))return false;
 const start=Date.parse(from+'T00:00:00.000Z'),end=Date.parse(to+'T00:00:00.000Z');
 return Number.isFinite(start)&&Number.isFinite(end)&&start<=end&&end-start<=91*DAY;
};
const pct=value=>value==null?'Not measured':taskCount(value)+'%';
const minutes=value=>value==null?'Not measured':taskCount(value)+' min';
const denied=e=>[401,403].includes(e?.status);
const metricDefs=[
 ['Task occurrences','total',taskCount],['Assigned','assigned',taskCount],['Open workload','open',taskCount],
 ['Awaiting review','awaitingReview',taskCount],['Human approved','humanApproved',taskCount],['Past deadline','overdue',taskCount],
 ['On-time submission','onTimePct',pct],['Average review time','avgReviewMinutes',minutes],['First-pass acceptance','firstPassPct',pct],
 ['Rework / rejected','rework',taskCount],['Resubmitted','resubmitted',taskCount],['Cancelled','cancelled',taskCount]
];
const columns=[
 {title:'Group',dataIndex:'label',width:210,render:(_,r)=><div className="r19-identity"><strong>{r.label}</strong>{r.id&&r.id!==r.label&&<small>{r.id}</small>}</div>},
 {title:'Tasks',dataIndex:'total',width:90,render:taskCount},{title:'Open',dataIndex:'open',width:90,render:taskCount},
 {title:'Review',dataIndex:'awaitingReview',width:90,render:taskCount},{title:'Approved',dataIndex:'humanApproved',width:100,render:taskCount},
 {title:'Overdue',dataIndex:'overdue',width:95,render:taskCount},{title:'On time',dataIndex:'onTimePct',width:125,render:pct},
 {title:'Review time',dataIndex:'avgReviewMinutes',width:135,render:minutes},{title:'Rework',dataIndex:'rework',width:100,render:taskCount},
 {title:'First pass',dataIndex:'firstPassPct',width:130,render:pct}
];
const dayColumns=[
 {title:'Occurrence date (IST)',dataIndex:'date',width:175},
 ...columns.filter(c=>['total','open','awaitingReview','humanApproved','overdue','onTimePct'].includes(c.dataIndex))
];
function download(data){
 if(typeof data?.csv!=='string'||typeof data?.fileName!=='string'||!/^retailops-task-performance-[0-9_-]+\.csv$/.test(data.fileName))throw Error('Invalid performance export response.');
 const url=URL.createObjectURL(new Blob(['\uFEFF',data.csv],{type:'text/csv;charset=utf-8'}));
 const a=document.createElement('a');a.href=url;a.download=data.fileName;document.body.appendChild(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export default function TaskProductivityPanel({mode,profiles,onDenied}){
 const [draft,setDraft]=useState(initial),[filters,setFilters]=useState(draft),[refresh,setRefresh]=useState(0);
 const [snapshot,setSnapshot]=useState(null),[exportState,setExportState]=useState(null);
 const exportRef=useRef(null);
 const queryKey=JSON.stringify([mode,filters,refresh]);
 const current=snapshot?.key===queryKey?snapshot:null;
 const report=current?.data,loading=!current;
 const exporting=exportState?.key===queryKey&&exportState.busy;
 const exportError=exportState?.key===queryKey?exportState.error:null;
 const query={mode,...filters};
 useEffect(()=>{
  const c=new AbortController();
  const request={mode,...filters};
  tasksApi.r27Overview(request,{signal:c.signal}).then(r=>{
   if(c.signal.aborted)return;
   const d=r.data;
   if(d?.mode!==mode||d?.period?.from!==filters.from||d?.period?.to!==filters.to||d?.profile!==filters.profile||d?.groupBy!==filters.groupBy||!Array.isArray(d.daily)||!Array.isArray(d.groups)||!d.totals||!d.pagination)throw Error('Invalid scoped performance report.');
   setSnapshot({key:queryKey,data:d});
  }).catch(e=>{
   if(c.signal.aborted)return;
   setSnapshot({key:queryKey,error:e.message||'Task performance is unavailable.'});
   if(denied(e))onDenied();
  });
  return()=>{c.abort();exportRef.current?.abort();};
 },[mode,filters,queryKey,onDenied]);
 useEffect(()=>{
  const recheck=()=>{if(document.visibilityState==='visible'){exportRef.current?.abort();setRefresh(x=>x+1);}};
  document.addEventListener('visibilitychange',recheck);
  const timer=setInterval(recheck,60000);
  return()=>{document.removeEventListener('visibilitychange',recheck);clearInterval(timer);};
 },[]);
 const change=(key,value)=>setDraft(old=>({...old,[key]:value,page:1}));
 const apply=()=>{if(validRange(draft)){exportRef.current?.abort();setFilters({...draft,page:1});setRefresh(x=>x+1);}};
 const retry=()=>{exportRef.current?.abort();setRefresh(x=>x+1);};
 const updatePage=(page,limit)=>{exportRef.current?.abort();setFilters(old=>({...old,page:limit===old.limit?page:1,limit}));setDraft(old=>({...old,limit}));};
 async function exportReport(){
  if(mode!=='management'||loading||!report||exporting)return;
  exportRef.current?.abort();
  const c=new AbortController();exportRef.current=c;
  setExportState({key:queryKey,busy:true,error:null});
  try{const r=await tasksApi.r27Export(query,{signal:c.signal});if(!c.signal.aborted)download(r.data);}
  catch(e){if(!c.signal.aborted){if(denied(e))onDenied();else setExportState({key:queryKey,busy:false,error:e.message||'Performance export unavailable.'});return;}}
  if(!c.signal.aborted)setExportState({key:queryKey,busy:false,error:null});
 }
 const profileOptions=[{value:'ALL',label:'All permitted workflows'},...profiles.map(p=>({value:p.profileKey,label:p.label||p.profileKey}))];
 return <section className="r19-stack r27-panel" data-testid="task-productivity">
  <div className="r19-section-head"><div><h2>Task performance</h2><p>Workload, timely submission, independent review and rework for the selected occurrence dates.</p></div><Space wrap><Button icon={<RefreshCw size={15}/>} onClick={retry} loading={loading}>Refresh performance</Button>{mode==='management'&&<Button icon={<Download size={15}/>} onClick={exportReport} disabled={loading||!report} loading={exporting}>Export performance CSV</Button>}</Space></div>
  <Card size="small"><form className="r27-filters" onSubmit={e=>{e.preventDefault();apply();}}>
   <label>From (IST)<Input aria-label="Performance from date" type="date" value={draft.from} onChange={e=>change('from',e.target.value)}/></label>
   <label>To (IST)<Input aria-label="Performance to date" type="date" value={draft.to} onChange={e=>change('to',e.target.value)}/></label>
   <label>Workflow<Select aria-label="Performance workflow" value={draft.profile} options={profileOptions} onChange={v=>change('profile',v)} showSearch optionFilterProp="label"/></label>
   <label>Breakdown<Select aria-label="Performance breakdown" virtual={false} value={draft.groupBy} options={groupOptions} onChange={v=>change('groupBy',v)}/></label>
   <Button type="primary" htmlType="submit" disabled={!validRange(draft)}>Apply</Button>
  </form>{!validRange(draft)&&<Typography.Text type="danger">Choose 1 to 92 valid calendar days.</Typography.Text>}</Card>
  {current?.error&&<Alert type="error" showIcon message="Performance data unavailable" description={current.error} action={<Button onClick={retry}>Retry</Button>}/>}
  {exportError&&<Alert type="error" showIcon message={exportError}/>}
  {loading&&<Card><Skeleton active paragraph={{rows:4}}/></Card>}
  {report&&<>
   <div className="r19-source-strip"><Tag>{mode==='management'?'Management scope':mode==='review'?'Assigned reviews':'Personal scope'}</Tag><Typography.Text type="secondary">{report.period.from} to {report.period.to} (IST), snapshot {taskStamp(report.asOfUtc)}</Typography.Text></div>
   <div className="r19-metrics r27-metrics">{metricDefs.map(([label,key,format])=><div key={key} className="r19-metric"><span className="r19-metric-label">{label}</span><strong>{format(report.totals[key])}</strong></div>)}</div>
   {(report.totals.missingSubmission>0||report.totals.missingApproval>0||report.totals.missingDeadline>0)&&<Alert type="warning" showIcon message="Some metrics have incomplete records" description={taskCount(report.totals.missingSubmission)+' tasks without a matching submission, '+taskCount(report.totals.missingApproval)+' approved states without a matched independent approval, '+taskCount(report.totals.missingDeadline)+' submissions without a deadline. Missing records are not counted as measured success.'}/>}
   <Card size="small" title="Performance breakdown"><TaskTable rowKey="key" dataSource={report.groups} columns={columns} size="small" scroll={{x:1250}} pagination={{current:filters.page,pageSize:filters.limit,total:report.pagination.total,showSizeChanger:true,pageSizeOptions:[25,50,100],onChange:updatePage}}/>
    {report.semantics?.sellerGroupsNonAdditive&&<Typography.Text type="secondary">A task with multiple sellers appears once in each relevant seller group. Group totals are not additive.</Typography.Text>}
   </Card>
   <Card size="small" title="Daily occurrence summary"><TaskTable rowKey="date" dataSource={report.daily} columns={dayColumns} size="small" scroll={{x:850}} pagination={{pageSize:15,showSizeChanger:false}}/></Card>
   <Alert type="info" showIcon message="How performance is measured" description={<div className="r27-definitions"><p>{report.semantics?.cohort}</p><p>{report.semantics?.approval}</p><p>{report.semantics?.sla} Measured: {taskCount(report.totals.timedSubmissions)} submissions.</p><p>{report.semantics?.quality} Measured: {taskCount(report.totals.reviewSamples)} review decisions.</p></div>}/>
  </>}
 </section>;
}
