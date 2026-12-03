import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Card,Space,Spin} from 'antd';
import {Link,Navigate,useLocation} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import OperationalR14Console from './OperationalR14Console';
import tasksApi from '../services/tasksApi';
const modes=['COMPATIBLE','DRAINING','CANONICAL_ONLY'];
// The database owns retirement. URL switches and localStorage are not
// authority. A failed state read never mounts the old writable experience.
export default function TaskCutoverBoundary({section,children}){
 const {user}=useAuth(),identity=user?.Id||user?.id||user?._id||'';
 const location=useLocation(),[state,setState]=useState({identity:'',kind:'loading'}),seq=useRef(0),active=useRef(null);
 const load=useCallback(async()=>{
  const n=++seq.current;active.current?.abort();const c=new AbortController();active.current=c;
  try{
   const r=await tasksApi.r14Status({signal:c.signal});
   if(c.signal.aborted||seq.current!==n)return;
   // Older compatible responses have no cutover mode. An upgraded server
   // always returns the durable mode, including when R14 is disabled.
   const mode=r.data?.cutoverMode??(typeof r.data?.enabled==='boolean'?'COMPATIBLE':null);
   if(!modes.includes(mode))throw Error('The server did not confirm a compatible task mode.');
   setState({identity,kind:'ready',mode,enabled:r.data.enabled});
  }catch(e){if(!c.signal.aborted&&seq.current===n)setState({identity,kind:'error',message:e.message});}
 },[identity]);
 useEffect(()=>{setState({identity,kind:'loading'});void load();const visible=()=>{if(document.visibilityState==='visible')void load();};const timer=setInterval(visible,30000);document.addEventListener('visibilitychange',visible);return()=>{seq.current++;active.current?.abort();clearInterval(timer);document.removeEventListener('visibilitychange',visible);};},[identity,load]);
 const current=state.identity===identity?state:{kind:'loading'};
 if(current.kind==='loading')return <Card><div role="status" aria-label="Checking Tasks cutover"><Spin/></div></Card>;
 if(current.kind==='error')return <Alert showIcon type="error" message="Task cutover state unavailable" description={current.message} action={<Button onClick={load}>Retry</Button>}/>;
 if(current.mode!=='CANONICAL_ONLY')return <>{current.mode==='DRAINING'&&<Alert type="warning" showIcon message="Legacy admission and automatic delivery paused" description="Existing work can be drained through its retained workflow. Canonical tasks remain independently controlled." action={<Link to="/tasks/archive">Open archive</Link>}/>}{children}</>;
 if(section==='templates'||section==='template-detail'){
  const q=new URLSearchParams(location.search),id=q.get('edit')||q.get('clone');
  if(section==='templates'&&id)return <Navigate replace to={'/tasks/archive?kind=TEMPLATES&id='+encodeURIComponent(id)}/>;
  return <>{React.cloneElement(children,{canonicalOnly:true})}<Space><Link to="/tasks/archive?kind=TEMPLATES">Historical templates (read-only)</Link><Link to="/tasks/archive?release=1">Release readiness</Link></Space></>;
 }
 const q=new URLSearchParams(location.search),id=q.get('task')||q.get('id')||q.get('instanceId')||q.get('taskId'),template=q.get('template');
 if(id)return <Navigate replace to={'/tasks/archive?kind='+(id.startsWith('rule_')?'ACTIONS':'PEMS')+'&id='+encodeURIComponent(id.startsWith('rule_')?id.slice(5):id)}/>;
 if(template)return <Navigate replace to={'/tasks/archive?kind=TEMPLATES&id='+encodeURIComponent(template)}/>;
 if(!current.enabled)return <Alert showIcon type="error" message="Canonical console unavailable" description="Legacy writers remain retired. Restore the compatible canonical release; do not reopen the old UI." action={<Link to="/tasks/archive">Read-only archive</Link>}/>;
 return <><Alert type="info" showIcon message="Canonical Tasks is the active system" description="Retained task records are available in the read-only archive. No legacy workflow switch is available." action={<Link to="/tasks/archive">Open archive</Link>}/>
 <OperationalR14Console mode={section==='reviews'?'review':section==='my-day'?'employee':'management'} compact={section==='my-day'}/></>;
}
