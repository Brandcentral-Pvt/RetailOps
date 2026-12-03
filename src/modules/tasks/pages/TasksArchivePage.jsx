import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Card,Descriptions,Empty,Input,Select,Space,Spin,Table,Tag,Typography} from 'antd';
import {Link,useSearchParams} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import tasksApi from '../services/tasksApi';
const TYPES=[['PEMS','Historical PEMS and replacement tasks'],['TASKS','Legacy Tasks'],['TASK_INSTANCES','Legacy TaskFlow'],['ACTIONS','Standalone task Actions'],['TEMPLATES','Historical templates']];
const SECTIONS=['evidence','reviews','history','activities','portfolio'];
const label=k=>String(k||'').replaceAll('_',' ');
const date=v=>v?new Date(v).toLocaleString('en-IN'):'Not recorded';
function download(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function ReleasePanel(){
 const [data,setData]=useState(null),[busy,setBusy]=useState(false),[err,setErr]=useState(''),seq=useRef(0),abort=useRef(null);
 useEffect(()=>()=>{seq.current++;abort.current?.abort();},[]);
 const load=async()=>{const n=++seq.current;abort.current?.abort();const c=new AbortController();abort.current=c;setBusy(true);setData(null);setErr('');try{const r=await tasksApi.r15Release({signal:c.signal});if(n===seq.current&&!c.signal.aborted)setData(r.data);}catch(e){if(n===seq.current&&!c.signal.aborted)setErr(e.message);}finally{if(n===seq.current)setBusy(false);}};
 return <Card title="Release and reconciliation evidence" extra={<Button loading={busy} onClick={load}>Run read-only preflight</Button>}>
 <Alert type="info" showIcon message="A deployment operator must independently accept the release" description="This page does not activate or retire a writer. The CLI requires exact inventory, a reviewed revision and independently accepted source, backup, rollback and queue-drain evidence."/>
 {err&&<Alert type="error" message={err}/>}
 {data&&<Space direction="vertical" style={{width:'100%'}}><div>Legacy state <Tag>{data.state.mode}</Tag> epoch {data.state.epoch}</div><Typography.Paragraph copyable>Inventory SHA-256: {data.inventory.hash}</Typography.Paragraph><Typography.Paragraph copyable>Identity SHA-256: {data.inventory.identityHash}</Typography.Paragraph>
 {data.reconciliation&&<Alert type={data.reconciliation.match?'success':'error'} message={data.reconciliation.match?'Retained identity/status digest matches cutover baseline':'Retained inventory differs from cutover baseline'}/>}
 <Alert type={data.inventory.blockers.length?'warning':'info'} message={data.inventory.blockers.length+' detected preflight blockers'} description={data.inventory.blockers.join('; ')||'Database preflight clear. Independent release evidence is still required.'}/>
 <Table rowKey="table" size="small" pagination={{pageSize:10}} dataSource={data.inventory.records} scroll={{x:550}} columns={[{title:'Retained table',dataIndex:'table'},{title:'Records',dataIndex:'total'},{title:'Nonterminal',dataIndex:'open'}]}/>
 <Table rowKey="profileKey" size="small" pagination={false} dataSource={data.inventory.profileReadiness} scroll={{x:650}} columns={[{title:'Profile',render:(_,p)=>label(p.profileKey)},{title:'Configured',render:(_,p)=>p.enabled?'Yes':'No'},{title:'Published versions',dataIndex:'publishedVersions'}]}/>
 </Space>}
 </Card>;
}
export default function TasksArchivePage(){
 const {user,hasPermission}=useAuth(),identity=user?.Id||user?.id||user?._id||'';
 const [params,setParams]=useSearchParams(),kind=TYPES.some(x=>x[0]===params.get('kind'))?params.get('kind'):'PEMS',id=params.get('id')||'';
 const [section,setSection]=useState('evidence'),[search,setSearch]=useState(''),[draft,setDraft]=useState(''),[page,setPage]=useState(1),[limit,setLimit]=useState(25),[state,setState]=useState({kind:'loading'}),[revision,setRevision]=useState(0),[fileError,setFileError]=useState('');
 const seq=useRef(0),active=useRef(null),key=[identity,kind,id,section,page,limit,search].join('|');
 const current=state.key===key?state:{kind:'loading'};
 const go=(nextKind,nextId='')=>{const q=new URLSearchParams();q.set('kind',nextKind);if(nextId)q.set('id',nextId);setPage(1);setSection('evidence');setFileError('');setParams(q);};
 const refresh=useCallback(async()=>{const n=++seq.current;active.current?.abort();const c=new AbortController();active.current=c;setState({key,kind:'loading'});
  try{const r=id?await tasksApi.r15Detail(kind,id,{section,page,limit},{signal:c.signal}):await tasksApi.r15Archive({kind,page,limit,search},{signal:c.signal});if(seq.current===n&&!c.signal.aborted)setState({key,kind:'ready',data:r.data});}
  catch(e){if(seq.current===n&&!c.signal.aborted)setState({key,kind:'error',message:e.message});}
 },[key,id,kind,section,page,limit,search,revision]);
 useEffect(()=>{void refresh();const visible=()=>{if(document.visibilityState==='visible')void refresh();};document.addEventListener('visibilitychange',visible);const timer=setInterval(visible,60000);return()=>{seq.current++;active.current?.abort();clearInterval(timer);document.removeEventListener('visibilitychange',visible);};},[refresh]);
 const getFile=async row=>{const n=seq.current;try{const blob=await tasksApi.r15Evidence(id,row.Id);if(n===seq.current)download(blob,row.FileName||'evidence');}catch(e){if(n===seq.current){setFileError(e.message);if([401,403,404].includes(e?.status)){setState({key,kind:'error',message:'Current archived evidence access is no longer available.'});}}}};
 const data=current.data,rows=data?.rows||[],pager={current:page,pageSize:limit,total:data?.pagination?.total||0,showSizeChanger:true,pageSizeOptions:[25,50,100],onChange:(p,l)=>{setPage(l!==limit?1:p);setLimit(l);}};
 return <div className="tasks-page-inner" style={{display:'grid',gap:14}}>
 <header className="tasks-module__heading"><h1>Tasks Archive</h1><p>Historical identifiers, recorded work, evidence and review history. No record can be edited here.</p><Space wrap><Link to="/tasks/operations">Canonical operations</Link><Link to="/tasks/my-day">My Day</Link></Space></header>
 <Alert type="info" showIcon message="Read-only history" description="Access is resolved against the current seller portfolio and permissions. Historical task status is preserved and does not imply a verified business outcome."/>
 <Card title={id?'Historical record':'Retained record inventory'} extra={<Space>{id&&<Button onClick={()=>go(kind)}>Back to archive</Button>}<Button onClick={()=>setRevision(x=>x+1)}>Refresh</Button></Space>}>
 <Space direction="vertical" style={{width:'100%'}}>
 <label>Record type <Select style={{width:'min(100%,340px)'}} value={kind} onChange={v=>go(v)} options={TYPES.filter(x=>x[0]!=='TEMPLATES'||hasPermission('tasks_manage')).map(([value,label])=>({value,label}))}/></label>
 {!id&&<Input.Search allowClear value={draft} placeholder="Search historical title or ID" onChange={e=>setDraft(e.target.value)} onSearch={v=>{setSearch(v);setPage(1);}}/>}
 {current.kind==='loading'&&<Spin/>}
 {current.kind==='error'&&<Alert type="error" showIcon message="Historical record unavailable" description={current.message}/>}
 {data?.canonical?<Alert type="info" message="This identity belongs to the canonical task system" action={<Link to={data.link}>Open exact workspace</Link>}/>:data&&id?<><Descriptions title={data.record?.title||data.record?.id} size="small" column={{xs:1,sm:2,md:2}} items={[{key:'id',label:'ID',children:data.record.id},{key:'status',label:'Recorded status',children:<Tag>{label(data.record.status)}</Tag>},{key:'seller',label:'Seller ID',children:data.record.sellerId||'Portfolio / unassigned'},{key:'assigned',label:'Assignee',children:data.record.assignedTo||'Not recorded'},{key:'reviewer',label:'Reviewer',children:data.record.reviewerId||'Not recorded'},{key:'date',label:'Created',children:date(data.record.createdAt)}]}/><Typography.Paragraph style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{data.record.description}</Typography.Paragraph>
 <Select aria-label="History section" value={section} options={SECTIONS.map(value=>({value,label:label(value)}))} onChange={v=>{setSection(v);setPage(1);}}/>
 {rows.length?<Table size="small" rowKey="Id" scroll={{x:'max-content'}} pagination={pager} dataSource={rows} columns={[...Object.keys(rows[0]).filter(k=>k!=='downloadable').map(k=>({title:k,dataIndex:k,render:v=>typeof v==='boolean'?(v?'Yes':'No'):String(v??'Not recorded')})),...(section==='evidence'?[{title:'Stored evidence',render:(_,r)=>r.downloadable?<Button size="small" onClick={()=>getFile(r)}>Download</Button>:'Source owner required'}]:[])]}/>:<Empty description="No records available in this section"/>}
 {fileError&&<Alert type="error" message={fileError}/>}<Typography.Text type="secondary">{data.externalFileNotice}</Typography.Text></>:data?<Table size="small" rowKey="id" dataSource={rows} pagination={pager} scroll={{x:900}} columns={[{title:'Title / ID',width:240,render:(_,r)=><><strong>{r.title||r.id}</strong><div style={{overflowWrap:'anywhere'}}>{r.id}</div></>},{title:'Status',render:(_,r)=><Tag>{label(r.status)}</Tag>},{title:'Seller',dataIndex:'sellerId'},{title:'Assignee',dataIndex:'assignedTo'},{title:'Created',render:(_,r)=>date(r.createdAt)},{title:'Record',render:(_,r)=><Button onClick={()=>go(kind,r.id)}>Inspect</Button>}]}/>:null}
 </Space></Card>
 {hasPermission('tasks_manage')&&<ReleasePanel key={identity}/>}
 </div>;
}
