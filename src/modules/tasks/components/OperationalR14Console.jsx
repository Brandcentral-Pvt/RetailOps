import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Card,Input,Select,Spin,Table,Tag,Typography,Tabs} from 'antd';
import {Link,useLocation} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import tasksApi from '../services/retainedTasksApi';
import './operationalR14.css';
const display=x=>x?String(x).replaceAll('_',' '):'Not recorded';
const stamp=x=>x?new Date(x).toLocaleString('en-IN'):'No explicit deadline';
const num=x=>Number(x||0).toLocaleString('en-IN');
const badge=x=><Tag color={['APPROVED','RECOVERED','CONFIGURED'].includes(x)?'green':['OVERDUE','REWORK','FAILED','ESCALATED','STALE_RUNTIME_EPOCH','LEASE_EXPIRED','SCHEMA_UNAVAILABLE','DRAINING'].includes(x)?'orange':['PENDING','SUBMITTED','IN_PROGRESS','LEASED','RETRY'].includes(x)?'blue':undefined}>{display(x)}</Tag>;
const opts=xs=>xs.map(value=>({value,label:display(value)}));
const initial=()=>({profile:'ALL',bucket:'ALL',queue:'ALL',search:'',page:1,limit:25,actionPage:1,actionLimit:25});
function exportFile(data){const url=URL.createObjectURL(new Blob(['\uFEFF',data.csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=data.fileName;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function Metric({label,value}){return <div className="r14-metric"><span>{label}</span><strong>{num(value)}</strong></div>;}
function Console({mode,compact,onDenied}){
 const [f,setF]=useState(initial),[draft,setDraft]=useState(''),[data,setData]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[tab,setTab]=useState('workload'),[exporting,setExporting]=useState(false);
 const seq=useRef(0),controller=useRef(null),exportController=useRef(null);
 const refresh=useCallback(async({clear=false}={})=>{
   const n=++seq.current;controller.current?.abort();const c=new AbortController();controller.current=c;
   if(clear)setData(null);setLoading(true);
   try{const r=await tasksApi.r14Overview({mode,...f},{signal:c.signal});if(n===seq.current&&!c.signal.aborted){setData(r.data);setError('');}}
   catch(e){if(n!==seq.current||c.signal.aborted)return;setData(null);setError(e?.message||'Current operational sources are unavailable.');if([401,403].includes(e?.status))onDenied();}
   finally{if(n===seq.current&&!c.signal.aborted)setLoading(false);}
 },[mode,f,onDenied]);
 useEffect(()=>{setExporting(false);void refresh({clear:true});const visible=()=>{if(document.visibilityState==='visible')void refresh();};document.addEventListener('visibilitychange',visible);const timer=setInterval(()=>{if(document.visibilityState==='visible')void refresh();},60000);return()=>{seq.current++;controller.current?.abort();exportController.current?.abort();document.removeEventListener('visibilitychange',visible);clearInterval(timer);};},[refresh]);
 const change=(key,value)=>setF(old=>({...old,[key]:value,page:1,actionPage:1}));
 const exportWorkload=async()=>{if(exporting)return;setExporting(true);const c=new AbortController();exportController.current=c;try{const r=await tasksApi.r14Export({mode,...f},{signal:c.signal});if(!c.signal.aborted)exportFile(r.data);}catch(e){if(!c.signal.aborted){setError(e.message);if([401,403].includes(e?.status)){setData(null);onDenied();}}}finally{if(!c.signal.aborted)setExporting(false);}};
 if(!data)return <Card title="Canonical operations console">{error?<Alert type="error" showIcon message="Current task data unavailable" description={error} action={<Button onClick={()=>refresh({clear:true})}>Retry</Button>}/>:<div role="status" aria-label="Loading operational console"><Spin/></div>}</Card>;
 const counts=data.counts||{},profiles=data.profiles||[],rows=data.rows||[],actions=data.actions||[],verification=data.verification||[];
 const filters=<div className="r14-filters">
 <label>Task profile<Select value={f.profile} onChange={x=>change('profile',x)} options={[{value:'ALL',label:'All permitted profiles'},...profiles.map(p=>({value:p.profileKey,label:p.sourceTaskId+' / '+display(p.profileKey)}))]}/></label>
 <label>Work status<Select value={f.bucket} options={opts(['ALL','OPEN','REVIEW','APPROVED','OVERDUE','REWORK','CANCELLED'])} onChange={x=>change('bucket',x)}/></label>
 <label>Task title or ID<Input.Search value={draft} allowClear onChange={e=>setDraft(e.target.value)} onSearch={x=>change('search',x)} placeholder="Search scoped work"/></label>
 </div>;
 const workload=<div className="r14-stack">{filters}<Table rowKey="id" size="small" loading={loading} dataSource={rows} scroll={{x:1050}} pagination={{current:f.page,pageSize:f.limit,total:data.pagination.total,showSizeChanger:true,pageSizeOptions:[25,50,100],onChange:(page,limit)=>setF(x=>({...x,page:limit===x.limit?page:1,limit}))}} columns={[
 {title:'Task / profile',fixed:'left',width:260,render:(_,r)=><><strong>{r.title||'Untitled task'}</strong><div className="r14-muted">{display(r.profileKey)}</div><div className="r14-id">{r.id}</div></>},
 {title:'Priority',width:85,render:(_,r)=>badge(r.priority)},
 {title:'Status',width:135,render:(_,r)=><>{badge(r.status)}{r.overdue&&<Tag color="orange">Overdue</Tag>}</>},
 {title:'Seller scope',width:100,render:(_,r)=>num(r.sellerCount)},
 {title:'Assignee / reviewer',width:165,render:(_,r)=><>{r.assignedTo||'Not assigned'}<div className="r14-muted">{r.reviewerId||'Routing required'}</div></>},
 {title:'Due',width:175,render:(_,r)=>stamp(r.dueAtUtc)},
 {title:'Open',fixed:'right',width:95,render:(_,r)=>r.link?<Link to={r.link}>Open</Link>:<Typography.Text type="secondary">Unavailable</Typography.Text>}
 ]}/><Typography.Text type="secondary">Task counts cover the complete authorized population. Filters affect the workload and action queue, not the top totals.</Typography.Text></div>;
 const queue=<div className="r14-stack">{filters}
 <Alert showIcon type="info" message="Recorded next actions, not independent recovery status" description={data.semantics?.actionQueue}/>
 <div className="r14-metrics"><Metric label="Recorded follow-ups" value={data.actionCounts.total}/><Metric label="Past recorded deadline" value={data.actionCounts.overdue}/><Metric label="Missing owner" value={data.actionCounts.unowned}/></div>
 <label className="r14-select">Action type<Select value={f.queue} options={opts(['ALL','HANDOFF','CASE','COMMUNICATION','ASP_HANDOFF','DF_EXCEPTION','PO_REQUEST','PERFORMANCE_FINDING','REPORT_ACTION','REPORT_DELIVERY','VERIFICATION'])} onChange={x=>change('queue',x)}/></label>
 <Table rowKey="id" size="small" loading={loading} dataSource={actions} scroll={{x:1050}} pagination={{current:f.actionPage,pageSize:f.actionLimit,total:data.actionPagination.total,showSizeChanger:true,pageSizeOptions:[25,50,100],onChange:(actionPage,actionLimit)=>setF(x=>({...x,actionPage:actionLimit===x.actionLimit?actionPage:1,actionLimit}))}} columns={[
 {title:'Recorded action',fixed:'left',width:225,render:(_,r)=><><strong>{r.label}</strong><div className="r14-muted">{display(r.profileKey)}</div></>},
 {title:'State',width:155,render:(_,r)=><>{badge(r.state)}{r.overdue&&<Tag color="orange">Overdue</Tag>}</>},
 {title:'Seller',width:130,render:(_,r)=>r.sellerId||'Task portfolio'},
 {title:'Owner ID',width:150,render:(_,r)=>r.ownerId||'Routing required'},
 {title:'Recorded due',width:180,render:(_,r)=>stamp(r.dueAtUtc)},
 {title:'Task',fixed:'right',width:100,render:(_,r)=>r.link?<Link to={r.link}>Inspect</Link>:<Typography.Text type="secondary">Unavailable</Typography.Text>}
 ]}/><Typography.Text type="secondary">Shared case, communication and PO references are deduplicated within the visible selection. Other specialist exceptions remain in their original workspaces.</Typography.Text></div>;
 const jobs=<div className="r14-stack"><Alert showIcon type="warning" message="Durable verification diagnostics" description="A lease, retry or escalation is not verified recovery. Counts reflect current submissions in the selected workload; this console does not restart workers or manufacture external proofs."/><Table rowKey={r=>r.phase+':'+r.state} size="small" dataSource={verification} pagination={false} scroll={{x:700}} columns={[{title:'Phase',dataIndex:'phase'},{title:'Job state',render:(_,r)=>badge(r.state)},{title:'Jobs',dataIndex:'total'},{title:'Due for attempt',dataIndex:'dueJobs'},{title:'Expired leases',dataIndex:'expiredLeases'},{title:'Stale runtime epoch',dataIndex:'staleEpoch'}]}/></div>;
 const readiness=<div className="r14-stack"><Alert showIcon type="info" message="Feature configuration is not production certification" description="The schema probe checks the recorded phase migration and a representative integrity guard. Each specialist also performs its own runtime validation. Live source, credentials, policy and staging acceptance remain separate gates."/><Table size="small" rowKey="profileKey" dataSource={profiles} pagination={{pageSize:14}} scroll={{x:1100}} columns={[
 {title:'Profile',fixed:'left',width:225,render:(_,p)=><><strong>{p.sourceTaskId} / {p.phase}</strong><div>{display(p.profileKey)}</div></>},
 {title:'Configuration',width:145,render:(_,p)=>badge(p.state)},
 {title:'Source contract',width:210,render:(_,p)=>display(p.source)},
 {title:'Visible open / review',width:150,render:(_,p)=>num(p.counts.openCount)+' / '+num(p.counts.awaitingReview)},
 {title:'Remaining release gate',width:350,dataIndex:'releaseBlocker'},
 {title:'Workspace',fixed:'right',width:105,render:(_,p)=>p.link?<Link to={p.link}>Open</Link>:<Typography.Text type="secondary">Unavailable</Typography.Text>}
 ]}/></div>;
 return <Card className="r14-console" title={compact?'Assigned canonical workflows':'Canonical Operations & Reports'} extra={<div className="r14-buttons">{mode==='management'&&<Button loading={exporting} onClick={exportWorkload}>Export workload CSV</Button>}<Button loading={loading} onClick={()=>refresh()}>Refresh</Button></div>}>
 <div className="r14-stack">
 <div className="r14-heading"><div>{badge(data.runtime?.mode)} <Typography.Text type="secondary">Runtime epoch {data.runtime?.epoch} | As of {stamp(data.asOfUtc)}</Typography.Text></div><Typography.Text type="secondary">Human approval is not business recovery.</Typography.Text></div>
 {error&&<Alert showIcon type="error" message={error}/>}
 <div className="r14-metrics"><Metric label="Visible tasks" value={counts.total}/><Metric label="Open workload" value={counts.openCount}/><Metric label="Awaiting review" value={counts.awaitingReview}/><Metric label="Human approved" value={counts.approved}/><Metric label="Past task due" value={counts.overdue}/><Metric label="Review routing required" value={counts.routingRequired}/></div>
 <div className="r14-profile-grid">{profiles.map(p=><div key={p.profileKey} className="r14-profile"><div className="r14-profile-head"><span>{p.sourceTaskId} · {p.phase}</span>{badge(p.state)}</div><strong>{display(p.profileKey)}</strong><span className="r14-muted">{num(p.counts.openCount)} open · {num(p.counts.awaitingReview)} review</span>{p.link?<Link to={p.link}>Open workspace</Link>:<Typography.Text type="secondary">Not available</Typography.Text>}</div>)}</div>
 <Tabs activeKey={tab} onChange={setTab} items={[{key:'workload',label:'Workload',children:workload},{key:'queue',label:'Recorded follow-ups',children:queue},{key:'jobs',label:'Verification jobs',children:jobs},{key:'readiness',label:'Release readiness',children:readiness}]} destroyOnHidden/>
 </div></Card>;
}
// One status request replaces the ten individual feature probes when R14
// is active. Explicitly disabled environments retain their original entry
// components. An unavailable/denied source never silently falls back.
export default function OperationalR14Console({mode='employee',compact=false,fallback=null,retained=null,clean=false}){
 const {user,hasPermission}=useAuth(),identity=user?.Id||user?.id||user?._id||'';
 const {search}=useLocation();const params=new URLSearchParams(search);
 const explicitRetained=['taskSystem','task','template','new','report','instanceId','taskId'].some(k=>params.has(k));
 const [showRetained,setShowRetained]=useState(false);
 const [state,setState]=useState({kind:'loading',identity:''}),[retry,setRetry]=useState(0);
 const current=state.identity===identity?state:{kind:'loading'};
 const deny=useCallback(()=>setState({kind:'denied',identity}),[identity]);
 useEffect(()=>{let live=true;const c=new AbortController();setState({kind:'loading',identity});if(!identity||!hasPermission('tasks_view')){setState({kind:'denied',identity});return()=>c.abort();}
 tasksApi.r14Status({signal:c.signal}).then(r=>{if(live)setState({kind:r.data?.enabled?'ready':'disabled',identity,status:r.data});}).catch(e=>{if(live&&!c.signal.aborted)setState({kind:[401,403].includes(e?.status)?'denied':'error',identity,error:e.message});});
 return()=>{live=false;c.abort();};},[identity,hasPermission,retry]);
 if(current.kind==='disabled'&&clean)return <Alert type="error" showIcon message="Task workspace is unavailable" description="No legacy workflow fallback is available." action={<Button onClick={()=>setRetry(x=>x+1)}>Retry</Button>}/>;
 if(current.kind==='disabled')return current.status?.legacyMode==='ARCHIVED'?<Alert type="error" showIcon message="Canonical operations console unavailable; legacy work remains archived" description={<Link to="/tasks/archive">Open historical archive</Link>}/>:<>{fallback}{retained}</>;
 if(current.kind==='loading')return <Card><div role="status" aria-label="Checking operational console"><Spin/></div></Card>;
 if(current.kind==='denied')return <Alert showIcon type="error" message="Current operational access unavailable or revoked" action={<Button onClick={()=>setRetry(x=>x+1)}>Retry</Button>}/>;
 if(current.kind==='error')return <Alert showIcon type="error" message="Operational console unavailable" description={current.error} action={<Button onClick={()=>setRetry(x=>x+1)}>Retry</Button>}/>;
 const actual=mode==='management'&&!current.status.canManage?'employee':mode;
 if(actual==='review'&&!current.status.canReview)return <Alert showIcon type="error" message="Current review permission required"/>;
 if(clean)return <Console key={identity+':'+actual} mode={actual} compact={compact} onDenied={deny}/>;
 if(current.status.legacyMode==='ARCHIVED'){const task=params.get('task')||params.get('id')||params.get('taskId');return <><Alert type="info" showIcon message="Legacy workflows archived" description={<Link to={'/tasks/archive'+(task?'?task='+encodeURIComponent(task):'')}>Open historical archive</Link>}/><Console key={identity+':'+actual} mode={actual} compact={compact} onDenied={deny}/></>;}return <><Console key={identity+':'+actual} mode={actual} compact={compact} onDenied={deny}/>{retained&&<Card className="r14-legacy" size="small" title="Retained workflows and historical records" extra={<Button onClick={()=>setShowRetained(x=>!x)} disabled={explicitRetained}>{showRetained||explicitRetained?'Hide retained view':'Open retained view'}</Button>}><Typography.Paragraph type="secondary">The existing workflow and template overview remain available during the R15 transition. Their counts use separate populations and must not be added to canonical totals.</Typography.Paragraph>{(showRetained||explicitRetained)&&<div className="r14-legacy-body">{retained}</div>}</Card>}</>;
}
