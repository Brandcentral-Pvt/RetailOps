import { useCallback, useEffect, useState } from 'react';
import { Button, Empty, Input, Select, Spin, Alert } from 'antd';
import { ArrowRightLeft, PlusCircle, RefreshCw } from 'lucide-react';
import { useAuth } from '../../../contexts/AuthContext';
import {useWorkflowApi} from './workflowApiContext';

const { TextArea }=Input;
const newId=()=>globalThis.crypto?.randomUUID?.().replace(/-/g,'').slice(0,24)
  || `handoff_${Date.now()}_${Math.random().toString(36).slice(2)}`;
const toUtc=input=>{const date=new Date(input);return Number.isFinite(date.valueOf())?date.toISOString():null;};
const lost=error=>error?.status===401||error?.status===403;
const uncertain=error=>!error?.status||error.status>=500;
const label=value=>String(value||'').replaceAll('_',' ');
const initial={requestedAction:'',recipientKind:'INTERNAL',recipientUserId:'',externalName:'',
  externalReference:'',ownerId:'',dueAtLocal:'',nextAction:'',reason:''};

function useHandoffCommands({onUpdated,onDenied}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[pending,setPending]=useState(null);
  const dispatch=async(type,args,go)=>{
    if(busy)return;
    const payload=pending?.type===type?pending.payload:{requestId:newId(),...args};
    setPending({type,payload});
    setBusy(true);setError('');
    try{
      const data=await go(payload);
      setPending(null);
      await onUpdated?.(data);
    }catch(e){
      if(lost(e)){setPending(null);onDenied?.();}
      else if(uncertain(e))setError('The server response is uncertain. Retry this exact command before making changes.');
      else{setPending(null);setError(e.message||'Handoff action could not be saved.');}
    }finally{setBusy(false);}
  };
  return {busy,error,pending,dispatch,clear:()=>setError('')};
}

function Actions({handoff,onUpdated,onDenied}){
 const tasksApi=useWorkflowApi();
  const {user}=useAuth(),me=user?.Id||user?.id||user?._id;
  const [details,setDetails]=useState({result:'',reason:'',nextAction:'',dueAtLocal:''});
  const command=useHandoffCommands({onUpdated,onDenied});
  const kind=handoff.recipient?.kind||handoff.recipientKind;
  const isRecipient=kind==='INTERNAL'
    ? (handoff.recipient?.userId||handoff.recipientUserId)===me:handoff.ownerId===me;
  const isRequester=handoff.requestedBy===me||handoff.ownerId===me;
  const options=handoff.state==='REQUESTED'&&isRecipient?['ACCEPTED','RETURNED']:
    handoff.state==='ACCEPTED'&&isRecipient?['COMPLETED','RETURNED']:
      handoff.state==='RETURNED'&&isRequester?['REQUESTED','CANCELLED']:
        isRequester&&!['CANCELLED','COMPLETED'].includes(handoff.state)?['CANCELLED']:[];
  function transition(toState){
    const body={expectedRevision:handoff.revision,toState,...(toState==='COMPLETED'?{result:details.result}:{}),
      ...(['CANCELLED','RETURNED'].includes(toState)?{reason:details.reason}:{}),
      ...(['RETURNED','REQUESTED'].includes(toState)?{nextAction:details.nextAction,
        dueAtUtc:toUtc(details.dueAtLocal)}:{})};
    command.dispatch('transition:'+toState,body,payload=>tasksApi.r4TransitionHandoff(handoff.id||handoff.handoffId,payload));
  }
  if(!options.length)return null;
  return <div className="r4-handoff-actions">
    {options.includes('COMPLETED')&&<label className="r4-field"><span>Completed handoff result</span>
      <TextArea rows={2} value={details.result} maxLength={3000}
        onChange={e=>setDetails(o=>({...o,result:e.target.value}))}
        placeholder="Record the actual result of this handoff"/></label>}
    {(options.includes('RETURNED')||options.includes('CANCELLED'))&&
      <label className="r4-field"><span>Reason for return or cancellation</span>
        <TextArea rows={2} value={details.reason} maxLength={1000}
          onChange={e=>setDetails(o=>({...o,reason:e.target.value}))}
          placeholder="Explain the next decision or cancellation"/></label>}
    {(options.includes('RETURNED')||options.includes('REQUESTED'))&&<>
      <label className="r4-field"><span>Next accountable action</span>
        <Input value={details.nextAction} maxLength={1000}
          onChange={e=>setDetails(o=>({...o,nextAction:e.target.value}))} /></label>
      <label className="r4-field"><span>Next due date and time</span>
        <input className="r4-input" type="datetime-local" value={details.dueAtLocal}
          onChange={e=>setDetails(o=>({...o,dueAtLocal:e.target.value}))}/></label>
    </>}
    {command.error&&<Alert type="error" showIcon message={command.error}
      action={command.pending&&<Button size="small" onClick={()=>transition(command.pending.type.split(':')[1])}>Retry exact command</Button>}/>}
    <div className="r4-row">{options.map(to=><Button size="small" key={to}
      loading={command.busy} disabled={Boolean(command.pending)||(
        to==='COMPLETED'&&!details.result.trim())||
        ((to==='RETURNED'||to==='CANCELLED')&&details.reason.trim().length<5)||
        ((to==='RETURNED'||to==='REQUESTED')&&(!details.dueAtLocal||details.nextAction.trim().length<5))}
      onClick={()=>transition(to)}>{label(to)}</Button>)}</div>
  </div>;
}

function HandoffCard({handoff,onUpdated,onDenied,inbox=false}){
  const recipient=(handoff.recipient?.kind||handoff.recipientKind)==='INTERNAL'?(handoff.recipient?.userId||handoff.recipientUserId):
    handoff.recipient?.externalName||handoff.recipientUserId||'External recipient';
  return <div className="r4-history-row r4-handoff-card">
    <div className="r4-row r4-row--top"><strong>{handoff.requestedAction}</strong>
      <span className="r4-tag">{label(handoff.state)}</span></div>
    {inbox&&<small>Task: {handoff.title}</small>}
    <p><b>Recipient:</b> {recipient} <b>Accountable owner:</b> {handoff.ownerId}</p>
    <p><b>Next action:</b> {handoff.nextAction}</p>
    <small>Due {new Date(handoff.dueAtUtc).toLocaleString()} | Revision {handoff.revision}</small>
    <p>{handoff.reason}</p>
    <Actions handoff={handoff} onUpdated={onUpdated} onDenied={onDenied}/>
  </div>;
}

export default function ManagementHandoffs({taskId,status,onDenied,onUpdated,canCreate=false}){
 const tasksApi=useWorkflowApi();
  const [rows,setRows]=useState([]),[people,setPeople]=useState([]),[loading,setLoading]=useState(true);
  const [error,setError]=useState(''),[editing,setEditing]=useState(false),[form,setForm]=useState(initial);
  const {user}=useAuth(),me=user?.Id||user?.id||user?._id;
  const command=useHandoffCommands({onUpdated:async()=>{await refresh();await onUpdated?.();setEditing(false);setForm(initial);},onDenied});
  const current=['ASSIGNED','ACCEPTED','IN_PROGRESS'].includes(status);
  const eligible=canCreate&&['ASSIGNED','ACCEPTED','IN_PROGRESS'].includes(status);
  const refresh=useCallback(async()=>{
    setLoading(true);
    try{
      const response=await tasksApi.r4Handoffs(taskId);
      setRows(response.data.handoffs||[]);
      setError('');
    }catch(e){if(lost(e))onDenied?.();else setError(e.message);}
    finally{setLoading(false);}
  },[taskId,onDenied]);
  useEffect(()=>{refresh();},[refresh]);
  useEffect(()=>{
    if(!current)return undefined;
    let active=true;
    tasksApi.r4HandoffPeople(taskId).then(r=>{if(active)setPeople(r.data.people||[]);})
      .catch(e=>{if(active&&lost(e))onDenied?.();});
    return()=>{active=false;};
  },[current,taskId,onDenied]);
  const set=(field,value)=>setForm(f=>({...f,[field]:value}));
  function create(){
    const recipient=form.recipientKind==='INTERNAL'
      ? {kind:'INTERNAL',userId:form.recipientUserId}
      : {kind:'EXTERNAL',externalName:form.externalName,externalReference:form.externalReference};
    const handoff={requestedAction:form.requestedAction,recipient,
      ownerId:form.ownerId||(form.recipientKind==='INTERNAL'?form.recipientUserId:me),
      dueAtUtc:toUtc(form.dueAtLocal),nextAction:form.nextAction,reason:form.reason};
    command.dispatch('create',{expectedRevision:0,handoff},
      body=>tasksApi.r4RequestHandoff(taskId,body));
  }
  return <section className="r4-section" data-testid="r4-handoffs">
    <div className="r4-row r4-row--top"><h3>Accountable handoffs</h3>
      <Button size="small" icon={<RefreshCw size={13}/>} onClick={refresh}>Refresh</Button></div>
    <p className="r4-muted">Each dependency has a named accountable owner, recipient, due time and recorded next action. Open handoffs must resolve before the task is submitted.</p>
    {loading?<Spin/>:rows.length?rows.map(row=><HandoffCard key={row.id} handoff={row} onUpdated={async()=>{await refresh();await onUpdated?.();}} onDenied={onDenied}/>)
      :<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No handoffs recorded for this task" />}
    {error&&<Alert type="error" showIcon message={error}/>}
    {eligible&&<div className="r4-handoff-new">
      {!editing?<Button size="small" icon={<PlusCircle size={14}/>} onClick={()=>setEditing(true)}>Request a handoff</Button>:
        <div><h4>Assign the next accountable action</h4>
          <div className="r4-form-grid">
            <label className="r4-field r4-field--wide"><span>Requested action</span>
              <Input value={form.requestedAction} maxLength={2000} onChange={e=>set('requestedAction',e.target.value)}
                placeholder="What specifically must the recipient do?" /></label>
            <label className="r4-field"><span>Recipient type</span><Select value={form.recipientKind}
              onChange={v=>set('recipientKind',v)}
              options={[{value:'INTERNAL',label:'Internal colleague'},{value:'EXTERNAL',label:'External contact, recorded manually'}]}/></label>
            {form.recipientKind==='INTERNAL'?<label className="r4-field"><span>Authorized recipient</span>
              <Select value={form.recipientUserId||undefined} placeholder="Select eligible teammate"
                showSearch optionFilterProp="label" onChange={v=>{set('recipientUserId',v);set('ownerId',v);}}
                options={people.map(p=>({value:p.id,label:p.name+' ('+p.role+')'}))}/></label>:
              <><label className="r4-field"><span>External contact name</span>
                  <Input value={form.externalName} maxLength={200} onChange={e=>set('externalName',e.target.value)}/></label>
                <label className="r4-field"><span>External reference</span>
                  <Input value={form.externalReference} maxLength={200} onChange={e=>set('externalReference',e.target.value)}/></label></>}
            <label className="r4-field"><span>Accountable internal owner</span>
              <Select value={form.ownerId||undefined} showSearch optionFilterProp="label"
                placeholder="Responsible internal user" onChange={v=>set('ownerId',v)}
                options={people.map(p=>({value:p.id,label:p.name+' ('+p.role+')'}))}/></label>
            <label className="r4-field"><span>Next due date</span>
              <input className="r4-input" type="datetime-local" value={form.dueAtLocal}
                onChange={e=>set('dueAtLocal',e.target.value)}/></label>
            <label className="r4-field r4-field--wide"><span>Next action after handoff</span>
              <Input value={form.nextAction} maxLength={1000} onChange={e=>set('nextAction',e.target.value)}/></label>
            <label className="r4-field r4-field--wide"><span>Why the handoff is needed</span>
              <TextArea rows={2} value={form.reason} maxLength={1000} onChange={e=>set('reason',e.target.value)}/></label>
          </div>
          {command.error&&<Alert type="error" showIcon message={command.error}
            action={command.pending&&<Button size="small" onClick={create}>Retry exact command</Button>}/>}
          <div className="r4-row"><Button disabled={command.busy||Boolean(command.pending)} onClick={()=>{setEditing(false);setForm(initial);}}>Cancel form</Button>
            <Button type="primary" loading={command.busy} disabled={Boolean(command.pending)
              ||form.requestedAction.trim().length<5||!form.dueAtLocal
              ||form.nextAction.trim().length<5||form.reason.trim().length<5
              ||!(form.ownerId||(form.recipientKind==='INTERNAL'&&form.recipientUserId))
              ||(form.recipientKind==='INTERNAL'?!form.recipientUserId:(!form.externalName||!form.externalReference))}
              onClick={create}>Create accountable handoff</Button></div>
        </div>}
    </div>}
  </section>;
}

export function ManagementHandoffInbox({onDenied}){
 const tasksApi=useWorkflowApi();
  const [data,setData]=useState([]),[loading,setLoading]=useState(true),[error,setError]=useState('');
  const refresh=useCallback(async()=>{
    setLoading(true);
    try{const r=await tasksApi.r4HandoffInbox();setData(r.data.items||[]);setError('');}
    catch(e){if(lost(e))onDenied?.();else setError(e.message);}
    finally{setLoading(false);}
  },[onDenied]);
  useEffect(()=>{refresh();},[refresh]);
  useEffect(()=>{
    const timer=setInterval(()=>{if(document.visibilityState==='visible')refresh();},30000);
    return()=>clearInterval(timer);
  },[refresh]);
  return <div className="r4-section" data-testid="r4-handoff-inbox">
    <div className="r4-row r4-row--top"><h3>My accountable handoffs</h3>
      <Button size="small" icon={<RefreshCw size={13}/>} onClick={refresh}>Refresh</Button></div>
    <p className="r4-muted">Only handoffs explicitly addressed to you or owned by you are shown. An external recipient does not receive RetailOps access.</p>
    {error&&<Alert type="error" showIcon message={error}/>}
    {loading?<Spin/>:data.length?data.map(row=><HandoffCard inbox key={row.handoffId} handoff={row} onUpdated={refresh} onDenied={onDenied}/>):
      <Empty description="You have no pending handoffs" image={Empty.PRESENTED_IMAGE_SIMPLE}/>}
  </div>;
}
