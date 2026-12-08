import React,{lazy,Suspense,useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Badge,Button,Card,Empty,Modal,Space,Spin,Tag,Typography} from 'antd';
import {Bell,RefreshCw} from 'lucide-react';
import tasksApi from '../services/tasksApi';
import {requestId} from '../utils/canonicalStudio';
import {taskStamp,taskLabel} from './TaskWorkspaceUi';
const TaskDetailModal=lazy(()=>import('./TaskDetailModal'));
import './taskAttentionInbox.css';

const valid=d=>d&&typeof d.enabled==='boolean'&&Array.isArray(d.events)&&typeof d.hasMore==='boolean'&&(!d.hasMore||typeof d.nextCursor==='string');
const severity=k=>k==='SLA_ESCALATED'||k==='OVERDUE'?'red':k==='DUE_SOON'||k==='REWORK'?'orange':k==='APPROVED'?'green':'blue';
export default function TaskAttentionInbox({onDenied,ready=true}){
 const [open,setOpen]=useState(false),[model,setModel]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[reading,setReading]=useState(null),[selected,setSelected]=useState(null),[older,setOlder]=useState(false);
 const sequence=useRef(0),controller=useRef(null),alive=useRef(true),ackLock=useRef(false),revoked=useRef(false);
 const load=useCallback(async(before=null)=>{
  if(revoked.current||!alive.current)return;
  const n=++sequence.current;controller.current?.abort();const c=new AbortController();controller.current=c;
  setModel(null);setBusy(true);setError('');setOlder(Boolean(before));
  try{
   const d=(await tasksApi.r26Alerts({limit:25,...(before?{before}:{})},{signal:c.signal})).data;
   if(n!==sequence.current||c.signal.aborted||!alive.current)return;
   if(!valid(d))throw Error('Invalid task alert response.');
   setModel(d);
  }catch(e){
   if(n!==sequence.current||c.signal.aborted||!alive.current)return;
   setModel(null);setError(e.message||'Task alerts unavailable.');
   if([401,403].includes(e?.status)){revoked.current=true;setSelected(null);onDenied?.();}
  }finally{if(controller.current===c)controller.current=null;if(n===sequence.current&&!c.signal.aborted&&alive.current)setBusy(false);}
 },[onDenied]);
 useEffect(()=>{
  alive.current=true;revoked.current=false;
  return()=>{alive.current=false;sequence.current++;controller.current?.abort();controller.current=null;};
 },[]);
 useEffect(()=>{
  // Keep the initial task read ahead of optional alert polling.
  const refresh=()=>{if((ready||open)&&document.visibilityState==='visible'&&!controller.current&&!ackLock.current)void load();};
  const initial=ready?setTimeout(refresh,1500):null;
  const visible=()=>{if(document.visibilityState==='visible')refresh();else{sequence.current++;controller.current?.abort();controller.current=null;setModel(null);setBusy(false);}};
  document.addEventListener('visibilitychange',visible);
  const timer=setInterval(refresh,90000);
  return()=>{clearTimeout(initial);clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
 },[load,ready,open]);
 async function acknowledge(event){
  if(ackLock.current||revoked.current||event.read)return;
  ackLock.current=true;setReading(event.id);setError('');
  try{await tasksApi.r26Read(event.id,{requestId:requestId('alert'),expectedRevision:0});if(alive.current)await load();}
  catch(e){
   if(alive.current){
    setModel(null);
    if([401,403].includes(e?.status)){revoked.current=true;setSelected(null);onDenied?.();}
    else if(e?.status===404)await load();
    else setError(e.message||'Acknowledgement not confirmed. Refresh to retry.');
   }
  }finally{ackLock.current=false;if(alive.current)setReading(null);}
 }
 const unread=!older?(model?.events||[]).filter(e=>!e.read).length:0;
 function openAlert(event){if(event.canOpen&&['employee','review','management'].includes(event.mode)){setOpen(false);setSelected({taskId:event.taskId,mode:event.mode});}}
 return <>
  <Badge count={unread} size="small" overflowCount={25}><Button aria-label="Task alerts" icon={<Bell size={15}/>} onClick={()=>{setOpen(true);if(!controller.current)void load();}}>Task alerts</Button></Badge>
  {open&&<Modal open title="Task alerts" centered width={680} onCancel={()=>setOpen(false)} footer={null} destroyOnHidden styles={{body:{maxHeight:'min(70vh, 650px)',overflowY:'auto'}}}>
   <div className="r26-alerts" data-testid="task-attention-inbox">
    <div className="r26-alert-toolbar"><Typography.Text type="secondary">{older?'Older alerts':'Recent alerts for your account only'}{model?' · '+model.events.filter(e=>!e.read).length+' unread on this page':''}</Typography.Text><Button aria-label="Refresh task alerts" icon={<RefreshCw size={15}/>} loading={busy} onClick={()=>void load()}>Refresh</Button></div>
    <Typography.Text type="secondary">Task reminders and work review are separate from marketplace recovery verification.</Typography.Text>
    {error&&<Alert showIcon type="error" message={error}/>}
    {busy&&!model?<Spin/>:model?.enabled===false?<Alert type="info" showIcon message="Task alerts are not enabled."/>:model&&model.events.length===0?<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No current alerts on this page"/>:null}
    {model?.events.map(event=><Card size="small" key={event.id} className={'r26-alert'+(event.read?'':' r26-unread')}>
     <div className="r26-alert-toolbar"><Space wrap><Tag color={severity(event.kind)}>{event.message}</Tag>{!event.read&&<Tag>Unread</Tag>}</Space><Typography.Text type="secondary">{taskStamp(event.createdAtUtc)}</Typography.Text></div>
     <strong className="r26-alert-title">{event.title||'Task'}</strong>
     <Typography.Text type="secondary">{taskLabel(event.status)}{event.deadline?' · Due '+taskStamp(event.deadline):''}{event.assignedTo?' · Employee '+event.assignedTo:''}</Typography.Text>
     {!event.canOpen&&<Typography.Text type="secondary">This is a routing alert. Task detail access remains restricted until the authorized review stage.</Typography.Text>}
     <Space wrap>{event.canOpen&&<Button size="small" onClick={()=>openAlert(event)}>Open task</Button>}{!event.read&&<Button size="small" loading={reading===event.id} disabled={Boolean(reading)} onClick={()=>void acknowledge(event)}>Mark as read</Button>}</Space>
    </Card>)}
    {model?.hasMore&&<Button disabled={busy||Boolean(reading)} onClick={()=>void load(model.nextCursor)}>Load older alerts</Button>}
    {older&&<Button onClick={()=>void load()}>Back to recent alerts</Button>}
   </div>
  </Modal>}
  {selected&&<Suspense fallback={<p role="status">Loading task details…</p>}><TaskDetailModal taskId={selected.taskId} mode={selected.mode} onClose={()=>{setSelected(null);void load();}} onChanged={()=>void load()}/></Suspense>}
 </>;
}
