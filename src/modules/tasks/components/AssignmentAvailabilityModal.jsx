import React,{useEffect,useRef,useState} from 'react';
import {Alert,Button,Input,Modal,Select,Space,Typography} from 'antd';
import tasksApi from '../services/tasksApi';
import {requestId,isUncertain} from '../utils/canonicalStudio';
import {taskStamp} from './TaskWorkspaceUi';
import './taskAssignmentPanel.css';
const denied=e=>[401,403].includes(e?.status);
const uncertain=e=>isUncertain(e)||e?.status===408;
export default function AssignmentAvailabilityModal({onClose,onDenied}){
 const [search,setSearch]=useState(''),[page,setPage]=useState(1),[directory,setDirectory]=useState(null),[known,setKnown]=useState(null);
 const [userId,setUserId]=useState(''),[result,setResult]=useState(null),[until,setUntil]=useState(''),[reason,setReason]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[pending,setPending]=useState(null),[notice,setNotice]=useState('');
 const [attempt,setAttempt]=useState(0);const alive=useRef(true),lock=useRef(false);
 const locked=busy||!!pending;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const directoryKey=JSON.stringify([search,page,attempt]),detailKey=JSON.stringify([userId,attempt]);
 const currentDirectory=directory?.key===directoryKey?directory:null;
 const users=currentDirectory?.users||[],more=!!currentDirectory?.more,directoryBusy=!currentDirectory;
 const current=result?.key===detailKey?result:null,data=current?.data||null,loading=!!userId&&!current;
 useEffect(()=>{let live=true;const c=new AbortController();
  const timer=setTimeout(()=>tasksApi.canonicalOptions({search,page,limit:50},{signal:c.signal}).then(r=>{if(live)setDirectory({key:directoryKey,users:(r.data.users||[]).filter(u=>u.canExecute||u.canReview),more:Boolean(r.data.pagination?.hasMore)});}).catch(e=>{if(live&&!c.signal.aborted){setDirectory({key:directoryKey});if(denied(e))onDenied();else setError(e.message);}}),200);
  return()=>{live=false;clearTimeout(timer);c.abort();};
 },[search,page,onDenied,directoryKey]);
 useEffect(()=>{let live=true;const c=new AbortController();
  if(!userId)return()=>c.abort();
  tasksApi.r25Availability(userId,{signal:c.signal}).then(r=>{if(!live)return;if(r.data?.userId!==userId)throw Error('The server did not confirm the selected employee.');setResult({key:detailKey,data:r.data});}).catch(e=>{if(live&&!c.signal.aborted){setResult({key:detailKey});if(denied(e))onDenied();else setError(e.message);}});
  return()=>{live=false;c.abort();};
 },[userId,detailKey,onDenied]);
 const clearDetail=()=>{setResult(null);setNotice('');setUntil('');setReason('');setError('');};
 async function save(clear=false){
  if(lock.current||(!pending&&(!data||reason.trim().length<5||(!clear&&!until))))return;
  let command=pending;
  if(!command){let value=null;if(!clear){const d=new Date(until);if(!Number.isFinite(d.getTime())||d.getTime()<=Date.now()){setError('Choose a future time.');return;}value=d.toISOString();}
   command={requestId:requestId('availability'),expectedRevision:data.revision,untilUtc:value,reason:reason.trim()};}
  lock.current=true;setBusy(true);setPending(command);setError('');setNotice('');
  try{const r=await tasksApi.r25SetAvailability(userId,command);if(alive.current){setPending(null);setResult({key:detailKey,data:r.data});setReason('');setUntil('');setNotice('Assignment availability updated.');}}
  catch(e){if(alive.current){if(denied(e)){onDenied();return;}if(!uncertain(e))setPending(null);setError(uncertain(e)?'Result not confirmed. Retry the original command.':e.message);}}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 const choices=users.map(u=>({value:u.id,label:u.name}));
 if(known&&known.value===userId&&!choices.some(x=>x.value===userId))choices.unshift(known);
 return <Modal open centered width={560} title="Assignment availability" onCancel={locked?undefined:onClose} closable={!locked} keyboard={!locked} maskClosable={false} footer={<Button disabled={locked} onClick={onClose}>Close</Button>}>
  <div className="r25-stack"><Typography.Text type="secondary">Temporarily pause new assignments for an employee or supervisor. Existing work is not automatically moved or completed.</Typography.Text>
   {error&&<Alert showIcon type="error" message={error} action={!locked&&<Button size="small" onClick={()=>{clearDetail();setAttempt(a=>a+1);}}>Reload</Button>}/>}
   {notice&&<Alert showIcon type="success" message={notice}/>}
   <label>Employee or supervisor<Select aria-label="Employee availability" showSearch filterOption={false} disabled={locked} loading={directoryBusy} value={userId||undefined} options={choices} searchValue={search} onSearch={v=>{setSearch(v.slice(0,100));setPage(1);}} onChange={v=>{clearDetail();setKnown(choices.find(x=>x.value===v));setUserId(v);}}/></label>
   <Space><Button size="small" disabled={locked||page===1||directoryBusy} onClick={()=>setPage(x=>x-1)}>Previous</Button><Typography.Text type="secondary">Page {page}</Typography.Text><Button size="small" disabled={locked||!more||directoryBusy} onClick={()=>setPage(x=>x+1)}>Next</Button></Space>
   {data&&data.userId===userId&&<><Alert type={data.untilUtc?'warning':'info'} showIcon message={data.untilUtc?'New assignments paused until '+taskStamp(data.untilUtc):'Available for new assignments'}/>
    <label>Pause until (local date and time)<Input type="datetime-local" value={until} disabled={locked||loading} onChange={e=>setUntil(e.target.value)}/></label>
    <label>Operational reason<Input.TextArea rows={2} maxLength={1000} value={reason} disabled={locked||loading} onChange={e=>setReason(e.target.value)} placeholder="Example: Planned leave"/></label>
    {pending?<Button type="primary" loading={busy} onClick={()=>save()}>Retry same command</Button>:<Space wrap><Button type="primary" disabled={locked||loading||!until||reason.trim().length<5} onClick={()=>save(false)}>Pause assignments</Button>
      <Button disabled={locked||loading||!data.untilUtc||reason.trim().length<5} onClick={()=>save(true)}>Resume assignments</Button></Space>}</>}
   {pending&&<Alert type="warning" showIcon message="Resolve the original command before closing."/>}
  </div>
 </Modal>;
}
