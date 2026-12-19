import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Card,Input,Radio,Select,Space,Tag,Typography} from 'antd';
import tasksApi from '../services/tasksApi';
import {requestId,isUncertain} from '../utils/canonicalStudio';
import {useTaskDetailLock} from './taskDetailContext';
import {taskStamp} from './TaskWorkspaceUi';
import './taskAssignmentPanel.css';
const denied=e=>[401,403].includes(e?.status);
const uncertain=e=>isUncertain(e)||e?.status===408;
export default function TaskAssignmentPanel({task,locked,onChanged,onDenied}){
 const [options,setOptions]=useState(null),[events,setEvents]=useState([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [action,setAction]=useState('TRANSFER'),[worker,setWorker]=useState(''),[reviewer,setReviewer]=useState(''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[pending,setPending]=useState(null);
 const lock=useRef(false),alive=useRef(true),generation=useRef(0),controller=useRef(null);
 useTaskDetailLock(busy||!!pending,'routing-command');
 useTaskDetailLock(!!reason.trim()&&!pending,'draft');
 const load=useCallback(()=>{
  const n=++generation.current;controller.current?.abort();const c=new AbortController();controller.current=c;
  return Promise.all([tasksApi.r25Options(task.id,{signal:c.signal}),tasksApi.r25History(task.id,{signal:c.signal})]).then(([a,h])=>{
   if(!alive.current||n!==generation.current||c.signal.aborted)return;
   if(a.data?.taskId!==task.id||!Array.isArray(a.data.routes)||!Array.isArray(h.data?.events))throw Error('Assignment details are unavailable.');
   setOptions(a.data);setEvents(h.data.events);setError('');setWorker('');setReviewer('');
   if(!a.data.routes.length)setAction('CANCEL');
  }).catch(e=>{if(!alive.current||n!==generation.current||c.signal.aborted)return;setOptions(null);setEvents([]);if(denied(e))onDenied();else setError(e.message);})
  .finally(()=>{if(alive.current&&n===generation.current&&!c.signal.aborted)setLoading(false);});
 },[task.id,onDenied]);
 const refresh=useCallback(()=>{setLoading(true);setError('');return load();},[load]);
 const cancel=useCallback(()=>{alive.current=false;generation.current++;controller.current?.abort();},[]);
 useEffect(()=>{alive.current=true;void load();return cancel;},[load,task.revision,cancel]);
 const current=options?.revision===task.revision?options:null,routes=current?.routes||[];
 const workers=[...new Map(routes.map(r=>[r.assigneeId,{value:r.assigneeId,label:r.assigneeName}])).values()];
 const reviewers=routes.filter(r=>r.assigneeId===worker).map(r=>({value:r.reviewerId,label:r.reviewerName}));
 const ready=!locked&&!loading&&current&&reason.trim().length>=5&&(action==='CANCEL'?current.canCancel:current.canTransfer&&routes.some(r=>r.assigneeId===worker&&r.reviewerId===reviewer));
 const disabled=busy||!!pending||locked||loading;
 function pickWorker(id){setWorker(id);const eligible=routes.filter(r=>r.assigneeId===id);setReviewer(eligible.length===1?eligible[0].reviewerId:'');}
 async function apply(){
  if(lock.current||(!pending&&!ready))return;
  if(!pending&&!window.confirm(action==='CANCEL'?'Cancel this unstarted task? Business issues are not marked resolved.':'Transfer this task to the selected employee and supervisor?'))return;
  const body=pending||{requestId:requestId('routing'),expectedRevision:task.revision,action,assigneeId:action==='TRANSFER'?worker:null,reviewerId:action==='TRANSFER'?reviewer:null,reason:reason.trim()};
  lock.current=true;setBusy(true);setPending(body);setError('');setNotice('');
  try{await tasksApi.r25Change(task.id,body);if(alive.current){setPending(null);setReason('');setNotice(body.action==='TRANSFER'?'Task reassigned.':'Task cancelled.');setOptions(null);onChanged();}}
  catch(e){if(alive.current){if(denied(e)){onDenied();return;}if(!uncertain(e))setPending(null);setError(uncertain(e)?'Result not confirmed. Retry the same command.':e.message);if(e.status===409)onChanged();}}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 return <Card size="small" className="r25-panel" data-testid="task-assignment-panel">
  <div className="r25-row"><div><h3>Assignment management</h3><Typography.Text type="secondary">Transfer or cancel only unstarted work.</Typography.Text></div><Button size="small" onClick={refresh} disabled={busy||!!pending} loading={loading}>Refresh assignment</Button></div>
  {error&&<Alert showIcon type="error" message={error}/>}
  {notice&&<Alert showIcon type="success" message={notice}/>}
  {pending&&<Alert showIcon type="warning" message="Command confirmation required" description="Retry the original request before closing or editing."/>}
  {current?.canCancel?<div className="r25-stack">
   <Radio.Group disabled={disabled} value={action} onChange={e=>setAction(e.target.value)} options={[{value:'TRANSFER',label:'Reassign / delegate',disabled:!routes.length},{value:'CANCEL',label:'Cancel task'}]}/>
   {action==='TRANSFER'&&<div className="r25-grid"><label>New employee<Select aria-label="New employee" disabled={disabled} value={worker||undefined} options={workers} onChange={pickWorker}/></label>
    <label>New supervisor<Select aria-label="New supervisor" disabled={disabled||reviewers.length<=1} value={reviewer||undefined} options={reviewers} onChange={setReviewer}/></label></div>}
   {!routes.length&&<Typography.Text type="secondary">No different eligible assignment matches the published policy. Use a reusable supervisor-routed template for flexible assignment.</Typography.Text>}
   <label>Reason<Input.TextArea aria-label="Assignment change reason" rows={2} maxLength={1000} value={reason} disabled={disabled} onChange={e=>setReason(e.target.value)} placeholder="Record the operational reason, not private employee information"/></label>
   <Space><Button danger={action==='CANCEL'} type="primary" disabled={!pending&&!ready} loading={busy} onClick={apply}>{pending?'Retry same command':action==='TRANSFER'?'Confirm reassignment':'Confirm cancellation'}</Button></Space>
  </div>:current?.reason&&<Alert type="info" showIcon message={current.reason}/>}
  {pending&&!current?.canCancel&&<Button type="primary" loading={busy} onClick={apply}>Retry same command</Button>}
  {current&&events.length>0&&<div className="r25-stack"><strong>Assignment history</strong>{events.map(e=><div key={e.revision} className="r25-event"><Space wrap><Tag>{e.action}</Tag><small>{taskStamp(e.createdAtUtc)}</small></Space><Typography.Text>{e.previousAssigneeId} → {e.assigneeId||'Cancelled'}{e.reviewerId?' / '+e.reviewerId:''}</Typography.Text><Typography.Text type="secondary">{e.reason}</Typography.Text></div>)}</div>}
 </Card>;
}
