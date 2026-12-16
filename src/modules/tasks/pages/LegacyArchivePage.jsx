import React,{useEffect,useState} from 'react';
import {Alert,Button,Card,Input,Spin,Tag,Typography} from 'antd';
import {Link,useSearchParams} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import tasksApi from '../services/tasksApi';
import {TaskTable} from '../components/TaskWorkspaceUi';
import {cleanTasksWorkspace} from '../utils/cleanWorkspace';
export function useLegacyCutover(){
 const {user}=useAuth(),id=user?.Id||user?.id||user?._id||'';
 const [result,setResult]=useState(null),[retry,setRetry]=useState(0);
 const key=JSON.stringify([id,retry]);
 useEffect(()=>{let active=true,current=null;
 const load=()=>{
  if(current)return;
  const c=new AbortController();current=c;
  return tasksApi.r15Status({signal:c.signal}).then(r=>{
   if(!active||c.signal.aborted)return;
   const mode=r.data?.mode;
   if(!['COMPATIBLE','PAUSED','ARCHIVED'].includes(mode))throw Error('Cutover state is not confirmed.');
   setResult({key,mode,loading:false});
  }).catch(e=>{if(active&&!c.signal.aborted)setResult({key,loading:false,error:e.message});})
   .finally(()=>{if(current===c)current=null;});
 };
 void load();
 const visible=()=>{if(document.visibilityState==='visible')void load();};
 document.addEventListener('visibilitychange',visible);window.addEventListener('online',visible);const timer=setInterval(visible,60000);
 return()=>{active=false;current?.abort();document.removeEventListener('visibilitychange',visible);window.removeEventListener('online',visible);clearInterval(timer);};
 },[key]);
 return {...(result?.key===key?result:{loading:true}),retry:()=>setRetry(v=>v+1)};
}
export function RetainedTemplateBoundary({children}){
 const state=useLegacyCutover();
 if(state.loading)return <Card><Spin/></Card>;
 if(state.error)return <Alert type="error" showIcon message="Cutover state unavailable" description={state.error} action={<Button onClick={state.retry}>Retry</Button>}/>;
 if(state.mode==='ARCHIVED')return <Card title="Archived template"><Alert type="info" showIcon message="Legacy template editing and execution are retired."/><p>Historical task identities and evidence are preserved.</p><Link to="/tasks/templates">Canonical template library</Link> · <Link to="/tasks/archive">Historical task archive</Link></Card>;
 return children;
}
export default function LegacyArchivePage(){
 const {user}=useAuth(),identity=user?.Id||user?.id||user?._id||'';
 const [params,setParams]=useSearchParams(),taskId=params.get('task')||params.get('id')||null;
 const [search,setSearch]=useState(''),[draft,setDraft]=useState(''),[page,setPage]=useState(1),[limit,setLimit]=useState(25),[result,setResult]=useState(null),[attempt,setAttempt]=useState(0);
 const key=JSON.stringify([identity,taskId,page,limit,search,attempt]);
 const data=result?.key===key?result.data:null,error=result?.key===key?result.error:'';
 useEffect(()=>{let active=true,current=null;
 const load=()=>{
  if(current)return;
  const c=new AbortController();current=c;
  return tasksApi.r15Archive(taskId?{taskId}:{page,limit,search},{signal:c.signal}).then(r=>{
   if(!active||c.signal.aborted)return;
   if(r.data?.readOnly!==true||!Array.isArray(r.data.rows)||!r.data.pagination||
      (taskId&&(!Array.isArray(r.data.evidence)||!Array.isArray(r.data.reviews)||r.data.rows.some(row=>row.id!==taskId))))throw Error('The server did not confirm the requested historical records.');
   setResult({key,data:r.data});
  }).catch(e=>{if(active&&!c.signal.aborted)setResult({key,error:e.message});})
   .finally(()=>{if(current===c)current=null;});
 };
 void load();
 const visible=()=>{if(document.visibilityState==='visible')void load();};
 document.addEventListener('visibilitychange',visible);window.addEventListener('online',visible);const timer=setInterval(visible,60000);
 return()=>{active=false;current?.abort();document.removeEventListener('visibilitychange',visible);window.removeEventListener('online',visible);clearInterval(timer);};
 },[key,taskId,page,limit,search]);
 const show=id=>{setPage(1);setParams(id?{task:id}:{});};
 return <Card title="Historical task archive" extra={<Link to="/tasks/my-day">Back to Tasks</Link>} style={{margin:cleanTasksWorkspace?10:16}} data-testid="historical-task-archive">
 <Alert type="info" showIcon message="Read-only PEMS history" description="The archive retains original task identifiers, recorded states, evidence metadata and review decisions. Canonical active work stays in its specialist workspace. Historical attachment contents remain subject to their existing authorized retrieval procedures."/>
 <div style={{margin:'14px 0',display:'flex',gap:10,flexWrap:'wrap'}}>{taskId?<Button onClick={()=>show(null)}>All historical records</Button>:<Input.Search style={{maxWidth:340}} value={draft} onChange={e=>setDraft(e.target.value)} onSearch={v=>{setSearch(v);setPage(1);}} placeholder="Search title or exact ID" allowClear/>}<Button onClick={()=>setAttempt(x=>x+1)}>Refresh</Button></div>
 {error?<Alert type="error" showIcon message="Historical data unavailable" description={error}/>:!data?<Spin/>:<>
 <TaskTable rowKey="id" size="small" dataSource={data.rows} scroll={{x:850}} pagination={taskId?false:{current:page,pageSize:limit,total:data.pagination.total,showSizeChanger:true,onChange:(p,l)=>{setPage(l===limit?p:1);setLimit(l);}}} columns={[
 {title:'Task',render:(_,r)=><><strong>{r.title||r.id}</strong><div>{r.id}</div></>},{title:'Generation',dataIndex:'generation'},{title:'Recorded status',render:(_,r)=><Tag>{r.status}</Tag>},{title:'Evidence / reviews',render:(_,r)=>r.evidenceCount+' / '+r.reviewCount},{title:'Action',render:(_,r)=><Button size="small" onClick={()=>show(r.id)}>Inspect</Button>}
 ]}/>
 {taskId&&<><Typography.Title level={5}>Evidence metadata</Typography.Title><TaskTable rowKey="id" size="small" dataSource={data.evidence} scroll={{x:650}} pagination={{pageSize:10}} columns={[{title:'Evidence ID',dataIndex:'id'},{title:'Filename',dataIndex:'fileName'},{title:'MIME type',dataIndex:'mimeType'},{title:'Bytes',dataIndex:'fileSize'}]}/><Typography.Title level={5}>Review history</Typography.Title><TaskTable rowKey="id" size="small" dataSource={data.reviews} pagination={{pageSize:10}} columns={[{title:'Review ID',dataIndex:'id'},{title:'Reviewer',dataIndex:'reviewerId'},{title:'Decision',dataIndex:'decision'},{title:'Recorded at',dataIndex:'createdAt'}]}/></>}
 </>}
 </Card>;
}
