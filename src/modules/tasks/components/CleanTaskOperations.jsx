import React,{lazy,Suspense,useCallback,useEffect,useId,useRef,useState} from 'react';
import {Alert,Badge,Button,Card,Empty,Input,Select,Skeleton,Space,Tag,Typography} from 'antd';
import {AlertTriangle,CheckCircle2,ClipboardList,Download,FilterX,Layers3,ListChecks,RefreshCw,Search,Timer,Users} from 'lucide-react';
import {Link,useSearchParams} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import tasksApi from '../services/tasksApi';
import {TaskTable,taskCount,taskLabel,taskStamp} from './TaskWorkspaceUi';
import './cleanTaskOperations.css';
import './workflowDemo.css';
import {workflowDemoUrl} from '../utils/workflowDemoCatalog.mjs';
import TaskAttentionInbox from './TaskAttentionInbox';
const TaskDetailModal=lazy(()=>import('./TaskDetailModal'));
const CreateTaskModal=lazy(()=>import('./CreateTaskModal'));
const AssignmentAvailabilityModal=lazy(()=>import('./AssignmentAvailabilityModal'));
const TaskProductivityPanel=lazy(()=>import('./TaskProductivityPanel'));
const opening=<p role="status" className="r19-source-strip">Loading selected task tools…</p>;

const bucketOptions=[['ALL','All statuses'],['OPEN','Open work'],['REVIEW','Awaiting review'],['APPROVED','Approved'],['OVERDUE','Overdue'],['REWORK','Returned for rework'],['CANCELLED','Cancelled']].map(([value,label])=>({value,label}));
const actionOptions=['ALL','HANDOFF','CASE','COMMUNICATION','ASP_HANDOFF','DF_EXCEPTION','PO_REQUEST','PERFORMANCE_FINDING','REPORT_ACTION','REPORT_DELIVERY','VERIFICATION'].map(value=>({value,label:value==='ALL'?'All action types':taskLabel(value)}));
const initial=view=>({profile:'ALL',bucket:view==='review'?'REVIEW':'ALL',queue:'ALL',search:'',page:1,limit:25,actionPage:1,actionLimit:25});
const revoked=e=>[401,403].includes(e?.status);
const stateColors={OPEN:'blue',CONFIGURED:'blue',ASSIGNED:'blue',ACCEPTED:'blue',IN_PROGRESS:'processing',SUBMITTED:'gold',APPROVED:'green',RECOVERED:'green',FAILED:'red',REWORK:'orange',ESCALATED:'orange',OVERDUE:'red',DRAINING:'orange',RETIRED:'default',BLOCKED:'red',DISABLED:'default',SCHEMA_UNAVAILABLE:'orange',STALE_RUNTIME_EPOCH:'orange',LEASE_EXPIRED:'orange'};
const stateTag=x=><Tag color={stateColors[x]||'default'}>{taskLabel(x)}</Tag>;
const titleFor={employee:'My Tasks',review:'Review Queue',management:'Operations Center',reports:'Task Reports'};
const subtitleFor={employee:'Prioritize your assigned Amazon workflows and accountable follow-ups.',review:'Review submitted work, return exceptions and inspect sealed evidence.',management:'Monitor operational workload, follow-ups and workflow readiness.',reports:'Current scoped task performance and workload exports.'};
const reportProfile=p=>p.label&&p.label!==p.profileKey?p.label:taskLabel(p.profileKey);
const visibleName=(value,fallback)=>typeof value==='string'&&value.trim()?value.trim():fallback;
const assigneeLabel=r=>visibleName(r.assigneeName,r.assignedTo?'Name unavailable':'Not assigned');
const reviewerLabel=r=>visibleName(r.reviewerName,r.reviewerId?'Name unavailable':'Routing required');
function WorkScope({row:r}){
 const count=Number(r.sellerCount);
 if(r.sellerCount==null||!Number.isSafeInteger(count)||count<0)return <Typography.Text type="secondary">Scope not recorded</Typography.Text>;
 if(count===0)return <div className="r19-identity"><strong>{visibleName(r.teamName,'Internal team')}</strong><span>Internal task</span></div>;
 if(count===1)return <div className="r19-identity"><strong>{visibleName(r.sellerName,'Seller name unavailable')}</strong><span>Single seller</span></div>;
 return <div className="r19-identity"><strong>{assigneeLabel(r)}</strong><span>Group task · {taskCount(count)} sellers</span></div>;
}
function exportFile(data){
 if(typeof data?.csv!=='string'||typeof data.fileName!=='string')throw Error('Invalid workload export response.');
 const url=URL.createObjectURL(new Blob(['\uFEFF',data.csv],{type:'text/csv;charset=utf-8'}));
 const a=document.createElement('a');a.href=url;a.download=data.fileName;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function Metric({label,value,icon:Icon,selected,onClick,tone}){
 const content=<><span className="r19-metric-label"><Icon size={15} aria-hidden="true"/>{label}</span><strong>{taskCount(value)}</strong></>;
 return onClick?<button type="button" aria-pressed={selected} className={'r19-metric'+(selected?' is-selected':'')+(tone?' r19-metric--'+tone:'')} onClick={onClick}>{content}</button>:<div className="r19-metric">{content}</div>;
}
function EmptyRows({text}){return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={text}/>;}
// Keep every destination reachable on narrow screens instead of moving tabs
// into an overflow menu. Only the selected panel mounts its private content.
function OperationsTabs({items,activeKey,onChange}){
 const id=useId();
 function navigate(event,index){
  const next=event.key==='ArrowRight'?(index+1)%items.length:
   event.key==='ArrowLeft'?(index+items.length-1)%items.length:
   event.key==='Home'?0:event.key==='End'?items.length-1:null;
  if(next===null)return;
  event.preventDefault();
  onChange(items[next].key);
  event.currentTarget.parentElement?.querySelectorAll('[role="tab"]')[next]?.focus();
 }
 return <>
  <div role="tablist" aria-label="Task workspace sections" className="r19-tabs">
   {items.map((item,index)=><button key={item.key} type="button" role="tab" id={id+'-tab-'+item.key}
    aria-selected={activeKey===item.key} aria-controls={id+'-panel-'+item.key}
    tabIndex={activeKey===item.key?0:-1} onClick={()=>onChange(item.key)} onKeyDown={event=>navigate(event,index)}>
    {item.label}
   </button>)}
  </div>
  {items.map(item=><div key={item.key} role="tabpanel" className="r19-tab-panel" id={id+'-panel-'+item.key}
   aria-labelledby={id+'-tab-'+item.key} hidden={activeKey!==item.key} tabIndex={0}>
   {activeKey===item.key?item.children:null}
  </div>)}
 </>;
}
function Dashboard({view,mode,onDenied,sellerId,clearSeller,initialTab}){
 const [filters,setFilters]=useState(()=>initial(view)),[search,setSearch]=useState(''),[tab,setTab]=useState(initialTab||(view==='reports'?'summary':'workload'));
 const [openedTask,setOpenedTask]=useState(null),[createOpen,setCreateOpen]=useState(false),[createdTask,setCreatedTask]=useState(null),[availabilityOpen,setAvailabilityOpen]=useState(false);
 const openTask=(event,id)=>{if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();setOpenedTask(id);};
 const [stored,setStored]=useState(null),[error,setError]=useState(null),[loading,setLoading]=useState(true),[exportState,setExportState]=useState(null);
 const sequence=useRef(0),controller=useRef(null),exportController=useRef(null);
 // Fetch expensive follow-up and verification projections only on demand.
 const section=tab==='queue'?'queue':tab==='diagnostics'?'verification':'workload';
 const commonKey=JSON.stringify([mode,sellerId,filters]);
 const key=JSON.stringify([commonKey,section]);
 if(exportState&&exportState.key!==key)setExportState(null);
 const exporting=exportState?.key===key&&exportState.busy,exportError=exportState?.key===key?exportState.error:'';
 const current=stored?.commonKey===commonKey?stored.data:null;
 const panelCurrent=stored?.key===key?stored.data:null;
 const requestError=error?.key===key?error.message:null;
 const busy=loading||(!current&&!requestError);
 const load=useCallback(()=>{
  const n=++sequence.current;controller.current?.abort();const c=new AbortController();controller.current=c;
  return tasksApi.r14Overview({mode,...filters,section,...(sellerId?{sellerId}:{})},{signal:c.signal}).then(r=>{
   if(n!==sequence.current||c.signal.aborted)return;
   const d=r.data;
   if(d?.mode!==mode||!Array.isArray(d.rows)||!Array.isArray(d.profiles)||!d.pagination||
      (d.section&&d.section!==section&&d.section!=='all')||
      (section==='queue'&&(!Array.isArray(d.actions)||!d.actionPagination))||
      (section==='verification'&&!Array.isArray(d.verification)))throw Error('Task source returned an invalid scoped overview.');
   setStored({key,commonKey,data:d});setError(null);
  }).catch(e=>{
   if(n!==sequence.current||c.signal.aborted)return;
   setStored(null);setError({key,message:e.message||'Current task data unavailable.'});
   if(revoked(e))onDenied();
  }).finally(()=>{
   if(controller.current===c)controller.current=null;
   if(n===sequence.current&&!c.signal.aborted)setLoading(false);
  });
 },[mode,filters,key,commonKey,section,onDenied,sellerId]);
 const refresh=useCallback(()=>{setLoading(true);setError(null);return load();},[load]);
 const cancel=useCallback(()=>{sequence.current++;controller.current?.abort();controller.current=null;exportController.current?.abort();},[]);
 useEffect(()=>{
  void load();
  // Polling cannot abort and replace an in-flight read.
  const visible=()=>{if(document.visibilityState==='visible'&&!controller.current)void load();};
  document.addEventListener('visibilitychange',visible);
  const timer=setInterval(visible,90000);
  return()=>{cancel();document.removeEventListener('visibilitychange',visible);clearInterval(timer);};
 },[load,cancel]);
 useEffect(()=>{
  const timer=setTimeout(()=>{const value=search.trim();setFilters(old=>old.search===value?old:{...old,search:value,page:1,actionPage:1});},250);
  return()=>clearTimeout(timer);
 },[search]);
 const change=(name,value)=>setFilters(old=>old[name]===value?old:{...old,[name]:value,page:1,actionPage:1});
 const chooseBucket=value=>{change('bucket',value);setTab('workload');};
 const reset=()=>{setSearch('');setFilters(initial(view));if(sellerId)clearSeller();};
 const exportWorkload=async()=>{
  if(exporting||!current||busy||search.trim()!==filters.search)return;
  const c=new AbortController();exportController.current=c;setExportState({key,busy:true,error:''});
  try{const r=await tasksApi.r14Export({mode,...filters,...(sellerId?{sellerId}:{})},{signal:c.signal});if(!c.signal.aborted)exportFile(r.data);}
  catch(e){if(!c.signal.aborted){if(revoked(e)){setStored(null);onDenied();}else setExportState({key,busy:false,error:e.message||'Export unavailable.'});}}
  finally{if(!c.signal.aborted)setExportState(old=>old?.key===key?{...old,busy:false}:old);}
 };
 const profiles=stored?.data?.profiles||[],counts=current?.counts||{},queue=panelCurrent?.actionCounts||{};
 const filtersActive=Boolean(sellerId)||filters.profile!=='ALL'||filters.bucket!==initial(view).bucket||filters.queue!=='ALL'||search.trim()!=='';
 const pendingSearch=search.trim()!==filters.search;
 const displayData=pendingSearch?null:section==='workload'?current:panelCurrent;
 const showBusy=pendingSearch||(!displayData&&!requestError);
 const filterOptions=[{value:'ALL',label:'All permitted workflows'},...profiles.map(p=>({value:p.profileKey,label:p.sourceTaskId+' / '+reportProfile(p)}))];
 const tablePager=(actions=false)=>({current:actions?filters.actionPage:filters.page,pageSize:actions?filters.actionLimit:filters.limit,total:actions?displayData?.actionPagination?.total||0:displayData?.pagination?.total||0,showSizeChanger:true,pageSizeOptions:[25,50,100],onChange:(p,l)=>setFilters(old=>actions?{...old,actionPage:l===old.actionLimit?p:1,actionLimit:l}:{...old,page:l===old.limit?p:1,limit:l})});
 const workloadColumns=[
  {title:'Task / workflow',width:250,fixed:'left',render:(_,r)=><div className="r19-identity"><strong>{r.title||'Untitled task'}</strong><span>{taskLabel(r.profileKey)}</span><small>{r.id}</small></div>},
  {title:'Priority',width:90,render:(_,r)=>stateTag(r.priority)},
  {title:'Status',width:145,render:(_,r)=><Space wrap size={4}>{stateTag(r.status)}{r.overdue&&<Tag color="red">{['SUBMITTED','UNDER_REVIEW'].includes(r.status)?'Review past due':'Work overdue'}</Tag>}{!r.overdue&&['ASSIGNED','ACCEPTED','IN_PROGRESS','REWORK','REJECTED','SUBMITTED','UNDER_REVIEW'].includes(r.status)&&r.dueAtUtc&&Date.parse(r.dueAtUtc)>Date.parse(displayData?.asOfUtc)&&Date.parse(r.dueAtUtc)-Date.parse(displayData?.asOfUtc)<=1800000&&<Tag color="orange">Due soon</Tag>}</Space>},
  {title:'Seller / portfolio',width:220,render:(_,r)=><WorkScope row={r}/>},
  {title:'Assigned to',width:155,render:(_,r)=><div className="r19-identity"><strong>{assigneeLabel(r)}</strong></div>},
  {title:'Reviewer',width:155,render:(_,r)=><div className="r19-identity"><strong>{reviewerLabel(r)}</strong></div>},
  {title:'Deadline',width:190,render:(_,r)=>taskStamp(r.dueAtUtc)},
  {title:'Action',width:105,fixed:'right',render:(_,r)=>r.link?<Link to={r.link} className="r19-link" onClick={e=>openTask(e,r.id)}>{view==='review'?'Review':'Open'}</Link>:<Typography.Text type="secondary">Unavailable</Typography.Text>}
 ];
 const actionColumns=[
  {title:'Follow-up / workflow',width:240,fixed:'left',render:(_,r)=><div className="r19-identity"><strong>{r.label||taskLabel(r.kind)}</strong><span>{taskLabel(r.profileKey)}</span></div>},
  {title:'State',width:155,render:(_,r)=><Space wrap size={4}>{stateTag(r.state)}{r.overdue&&<Tag color="red">Overdue</Tag>}</Space>},
  {title:'Seller',width:145,render:(_,r)=>r.sellerId||'Task portfolio'},
  {title:'Owner',width:155,render:(_,r)=>r.ownerId||'Routing required'},
  {title:'Recorded deadline',width:185,render:(_,r)=>taskStamp(r.dueAtUtc)},
  {title:'Action',fixed:'right',width:100,render:(_,r)=>r.link?<Link className="r19-link" to={r.link} onClick={e=>{if(r.taskId)openTask(e,r.taskId);}}>Inspect</Link>:<Typography.Text type="secondary">Unavailable</Typography.Text>}
 ];
 const profileColumns=[
  {title:'Workflow',width:255,fixed:'left',render:(_,p)=><div className="r19-identity"><strong>{reportProfile(p)}</strong><span>{p.sourceTaskId}</span></div>},
  {title:'Total',width:90,render:(_,p)=>taskCount(p.counts?.total)},
  {title:'Open',width:90,render:(_,p)=>taskCount(p.counts?.openCount)},
  {title:'Review',width:90,render:(_,p)=>taskCount(p.counts?.awaitingReview)},
  {title:'Approved',width:100,render:(_,p)=>taskCount(p.counts?.approved)},
  {title:'Overdue',width:100,render:(_,p)=>taskCount(p.counts?.overdue)},
  {title:'Configuration',width:145,render:(_,p)=>stateTag(p.state)},
  {title:'Action',width:110,fixed:'right',render:(_,p)=>p.link?<Link className="r19-link" to={p.link}>Open workflow</Link>:<Typography.Text type="secondary">Unavailable</Typography.Text>}
 ];
 const table=(columns,rows,pagination,empty)=> <TaskTable size="small" rowKey="id" dataSource={rows} columns={columns} loading={showBusy} scroll={{x:1050}} pagination={pagination} locale={{emptyText:<EmptyRows text={empty}/>}}/>;
 const workload=<div className="r19-stack"><div className="r19-section-head"><div><h2>{view==='review'?'Work requiring review':'Task worklist'}</h2><p>Current server-scoped results. Open a task to use its specialist workflow.</p></div><Typography.Text type="secondary">{displayData?taskCount(displayData.pagination.total)+' matching tasks':'Awaiting data'}</Typography.Text></div>{table(workloadColumns,displayData?.rows||[],tablePager(),'No tasks match these filters')}</div>;
 const followups=<div className="r19-stack"><div className="r19-section-head"><div><h2>Recorded follow-ups</h2><p>Next actions and their actual recorded deadlines.</p></div><Select aria-label="Action type" value={filters.queue} options={actionOptions} onChange={v=>change('queue',v)} className="r19-queue-filter"/></div><div className="r19-metrics r19-metrics--three"><Metric label="Recorded actions" icon={ListChecks} value={queue.total}/><Metric label="Past recorded deadline" icon={Timer} value={queue.overdue}/><Metric label="Missing owner" icon={Users} value={queue.unowned}/></div>{table(actionColumns,displayData?.actions||[],tablePager(true),'No recorded follow-ups match these filters')}<Typography.Text type="secondary">A recorded follow-up is not proof of external recovery. Shared references are deduplicated by the server.</Typography.Text></div>;
 const directory=<div className="r19-stack"><div className="r19-section-head"><div><h2>Workflow directory</h2><p>Only the profiles allowed by your current scope are shown. Preview each work area with synthetic data, even before a task is assigned.</p></div></div><div className="r19-profile-grid">{(displayData?.profiles||[]).filter(p=>filters.profile==='ALL'||p.profileKey===filters.profile).map(p=><article className="r19-profile" key={p.profileKey}><div className="r19-profile-top"><span>{p.sourceTaskId}</span>{stateTag(p.state)}</div><h3>{reportProfile(p)}</h3><div className="r19-profile-counts"><span><strong>{taskCount(p.counts?.openCount)}</strong> open</span><span><strong>{taskCount(p.counts?.awaitingReview)}</strong> review</span></div><div className="r19-profile-actions">{p.link?<Link className="r19-link" to={p.link}>Open workspace</Link>:<Typography.Text type="secondary">Workspace unavailable</Typography.Text>}{workflowDemoUrl(p.profileKey,mode)&&<Link className="workflow-demo-link" to={workflowDemoUrl(p.profileKey,mode)} aria-label={'Preview work area: '+reportProfile(p)}>Preview work area</Link>}</div></article>)}</div>{!showBusy&&!displayData?.profiles?.length&&<EmptyRows text="No authorized workflow profiles"/>}</div>;
 const summary=<div className="r19-stack"><div className="r19-section-head"><div><h2>Current portfolio by workflow</h2><p>These are current totals, not historical completion trends. Profile counts are not affected by the worklist filters.</p></div></div><TaskTable size="small" rowKey="profileKey" dataSource={displayData?.profiles||[]} columns={profileColumns} loading={showBusy} pagination={false} scroll={{x:1050}}/></div>;
 const diagnostics=<div className="r19-stack"><Alert type="info" showIcon message="Configuration is not source certification" description="A human approval, queued verification, or successful lease does not establish independent marketplace recovery."/><div className="r19-section-head"><div><h2>Verification jobs</h2><p>Current jobs for the selected workload.</p></div></div><TaskTable rowKey={r=>r.phase+':'+r.state} size="small" loading={showBusy} dataSource={displayData?.verification||[]} pagination={false} scroll={{x:760}} columns={[{title:'Phase',dataIndex:'phase',width:90},{title:'Job state',width:170,render:(_,r)=>stateTag(r.state)},{title:'Jobs',dataIndex:'total',width:100},{title:'Due for attempt',dataIndex:'dueJobs',width:140},{title:'Expired leases',dataIndex:'expiredLeases',width:140},{title:'Stale epoch',dataIndex:'staleEpoch',width:140}]}/><div className="r19-section-head"><div><h2>Workflow readiness</h2><p>Schema, configuration and outstanding source acceptance.</p></div></div><TaskTable rowKey="profileKey" size="small" loading={showBusy} dataSource={displayData?.profiles||[]} pagination={false} scroll={{x:1000}} columns={[{title:'Workflow',width:240,fixed:'left',render:(_,p)=>reportProfile(p)},{title:'Configuration',width:150,render:(_,p)=>stateTag(p.state)},{title:'Source contract',width:220,render:(_,p)=>taskLabel(p.source)},{title:'Remaining release gate',width:350,dataIndex:'releaseBlocker'}]}/></div>;
 const tabs=[...(view==='reports'?[{key:'summary',label:'Portfolio summary',children:summary}]:[]),{key:'performance',label:'Task performance',children:<Suspense fallback={opening}><TaskProductivityPanel mode={mode} profiles={profiles} onDenied={onDenied}/></Suspense>},{key:'workload',label:view==='review'?'Review worklist':'Worklist',children:workload},{key:'queue',label:'Follow-ups',children:followups},{key:'profiles',label:'Workflows',children:directory},{key:'diagnostics',label:'Verification & readiness',children:diagnostics}];
 return <main className="r19-workspace" data-testid={'clean-task-'+view}>
  <Card size="small" className="r19-toolbar"><div className="r19-stack">
   <div className="r19-toolbar-top"><div className="r19-title"><h1>{titleFor[view]}</h1><p>{subtitleFor[view]}</p></div><Space wrap size={8}>
    <Badge status={requestError?'error':loading||showBusy?'processing':current?'success':'default'} text={requestError?'Refresh failed':showBusy?'Loading':loading?'Refreshing':current?'Current snapshot':'Not loaded'}/>
    {mode==='management'&&view==='management'&&<Button onClick={()=>setAvailabilityOpen(true)}>Assignment availability</Button>}
    {mode==='management'&&view==='management'&&<Button type="primary" disabled={current?.runtime?.mode!=='OPEN'} onClick={()=>{setCreatedTask(null);setCreateOpen(true);}}>Create task</Button>}
    <TaskAttentionInbox onDenied={onDenied} ready={Boolean(stored)}/>
    <Button icon={<RefreshCw size={15}/>} loading={loading} onClick={refresh}>Refresh</Button>
    {mode==='management'&&<Button icon={<Download size={15}/>} loading={exporting} disabled={!displayData||showBusy} onClick={exportWorkload}>Export workload CSV</Button>}
   </Space></div>
   <div className="r19-filter-grid">
    <label htmlFor="r19-task-search">Search tasks<Input id="r19-task-search" allowClear prefix={<Search size={15}/>} value={search} maxLength={120} placeholder="Task title or ID" onChange={e=>setSearch(e.target.value)}/></label>
    <label>Workflow<Select aria-label="Workflow filter" value={filters.profile} options={filterOptions} showSearch optionFilterProp="label" onChange={v=>change('profile',v)}/></label>
    <label>Status<Select aria-label="Work status filter" value={filters.bucket} options={bucketOptions} onChange={v=>change('bucket',v)}/></label>
    <Button icon={<FilterX size={15}/>} disabled={!filtersActive} onClick={reset}>Reset filters</Button>
   </div>
   {sellerId&&<Alert type="info" showIcon message="Filtered to selected seller" description={sellerId} action={<Button size="small" onClick={clearSeller}>Clear seller filter</Button>}/>}
   <div className="r19-source-strip"><Tag>{mode==='management'?'Management scope':mode==='review'?'Assigned reviews':'Personal scope'}</Tag>{current?.runtime?.mode&&stateTag(current.runtime.mode)}<Typography.Text type="secondary">{current?'Snapshot: '+taskStamp(current.asOfUtc):'Snapshot not yet loaded'}</Typography.Text><Typography.Text type="secondary">Live marketplace outcomes are separate from task approval.</Typography.Text></div>
  </div></Card>
  {requestError&&<Alert type="error" showIcon message="Current task data unavailable" description={requestError} action={<Button size="small" onClick={refresh}>Retry</Button>}/>}
  {exportError&&<Alert type="error" showIcon message={exportError}/>}
  {current?<Card size="small" className="r19-summary"><div className="r19-section-head"><div><h2>Workload overview</h2><p>All tasks in the current authorized scope, before worklist filters.</p></div></div><div className="r19-metrics">
   <Metric label="Visible tasks" value={counts.total} icon={ClipboardList} selected={filters.bucket==='ALL'} onClick={()=>chooseBucket('ALL')}/>
   <Metric label="Open workload" value={counts.openCount} icon={Layers3} selected={filters.bucket==='OPEN'} onClick={()=>chooseBucket('OPEN')}/>
   <Metric label="Awaiting review" value={counts.awaitingReview} icon={ListChecks} selected={filters.bucket==='REVIEW'} onClick={()=>chooseBucket('REVIEW')}/>
   <Metric label="Human approved" value={counts.approved} icon={CheckCircle2} selected={filters.bucket==='APPROVED'} onClick={()=>chooseBucket('APPROVED')}/>
   <Metric label="Past due" value={counts.overdue} icon={Timer} selected={filters.bucket==='OVERDUE'} onClick={()=>chooseBucket('OVERDUE')} tone="warning"/>
   <Metric label="Routing required" value={counts.routingRequired} icon={AlertTriangle}/>
  </div></Card>:showBusy?<Card size="small"><Skeleton active paragraph={{rows:2}} title/></Card>:null}
  <Card size="small" className="r19-content"><OperationsTabs activeKey={tab} onChange={setTab} items={tabs}/></Card>
  {createdTask&&<Alert type="success" showIcon closable onClose={()=>setCreatedTask(null)} message="Task created" action={<Button size="small" onClick={()=>setOpenedTask(createdTask.id)}>Open task</Button>}/>}
  <Suspense fallback={opening}>
  {createOpen&&<CreateTaskModal onClose={()=>setCreateOpen(false)} onDenied={onDenied} onCreated={task=>{setCreateOpen(false);setCreatedTask(task);void refresh();}}/>}
  {availabilityOpen&&<AssignmentAvailabilityModal onClose={()=>setAvailabilityOpen(false)} onDenied={onDenied}/>}
  {openedTask&&<TaskDetailModal taskId={openedTask} mode={mode} onClose={()=>{setOpenedTask(null);void refresh();}} onChanged={refresh}/>}
  </Suspense>
 </main>;
}

export default function CleanTaskOperations({view}){
 const [params,setParams]=useSearchParams();
 const sellerValues=params.getAll('sellerId'),sellerId=sellerValues.length===1&&/^[A-Za-z0-9_-]{1,50}$/.test(sellerValues[0])&&!/^(all|none)$/i.test(sellerValues[0])?sellerValues[0]:null;
 const clearSeller=()=>{const next=new URLSearchParams(params);next.delete('sellerId');setParams(next,{replace:true});};
 const {user,hasPermission}=useAuth(),[attempt,setAttempt]=useState(0),[result,setResult]=useState(null);
 const allowed=hasPermission('tasks_view'),actorId=user?.Id||user?.id||user?._id||'';
 const accessKey=JSON.stringify([actorId,allowed,attempt]);
 const state=!allowed?{kind:'denied'}:result?.key===accessKey?result:{kind:'loading'};
 const deny=useCallback(()=>setResult({key:accessKey,kind:'denied'}),[accessKey]);
 useEffect(()=>{
  let live=true;const c=new AbortController();
  if(!allowed)return()=>c.abort();
  tasksApi.r14Status({signal:c.signal}).then(r=>{if(!live)return;if(typeof r.data?.enabled!=='boolean')throw Error('Task workspace status could not be verified.');setResult({key:accessKey,kind:r.data.enabled?'ready':'disabled',data:r.data});}).catch(e=>{if(live&&!c.signal.aborted)setResult({key:accessKey,kind:revoked(e)?'denied':'error',message:e.message});});
  return()=>{live=false;c.abort();};
 },[accessKey,allowed]); // The clean layout remounts on principal/grant/portfolio changes.
 if(sellerValues.length&&!sellerId)return <Alert type="warning" showIcon message="Cannot open seller tasks" description="Select a valid single seller before loading tasks." action={<Button onClick={clearSeller}>Clear seller filter</Button>}/>;
 if(state.kind==='loading')return <div className="r19-workspace"><Card><div role="status">Checking current task access…</div><Skeleton active paragraph={{rows:4}}/></Card></div>;
 if(state.kind!=='ready')return <div className="r19-workspace"><Alert type={state.kind==='disabled'?'warning':'error'} showIcon message={state.kind==='denied'?'Current operational access unavailable or revoked':state.kind==='disabled'?'Task workspace is unavailable':'Operational console unavailable'} description={state.message||(state.kind==='disabled'?'Task access is paused by the server configuration. Ask your deployment administrator to restore the Tasks workspace, then retry.':undefined)} action={<Button onClick={()=>setAttempt(x=>x+1)}>Retry</Button>}/></div>;
 if(view==='review'&&!state.data.canReview)return <Alert type="error" showIcon message="Current review permission required"/>;
 const mode=view==='review'?'review':view==='employee'?'employee':state.data.canManage?'management':state.data.canReview&&!hasPermission('tasks_execute')?'review':'employee';
 return <Dashboard key={view+':'+mode+':'+(sellerId||'')} view={view} mode={mode} onDenied={deny} sellerId={sellerId} clearSeller={clearSeller} initialTab={params.get('view')==='workflows'?'profiles':undefined}/>;
}
