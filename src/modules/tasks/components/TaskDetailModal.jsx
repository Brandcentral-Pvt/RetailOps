import React,{lazy,Suspense,useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Alert,Button,Card,Empty,Input,Modal,Progress,Select,Skeleton,Space,Spin,Tag,Typography} from 'antd';
import {ArrowDown,ArrowLeft,ArrowRight,ClipboardList,RefreshCw,Save,Search} from 'lucide-react';
import {TaskDetailContext,useTaskDetail,useTaskDetailLock} from './taskDetailContext';
import {taskStamp,taskLabel} from './TaskWorkspaceUi';
import {requestId,isUncertain} from '../utils/canonicalStudio';
import {activityArea,activityStatus,activitySummary} from '../utils/taskActivityAreas.mjs';
import tasksApi from '../services/tasksApi';
import './taskDetailModal.css';
import './taskAttentionInbox.css';
import TaskEvidencePanel from './TaskEvidencePanel';
import TaskAssignmentPanel from './TaskAssignmentPanel';
import TaskInventoryPanel from './TaskInventoryPanel';
import RuleTaskProducts from './RuleTaskProducts';
const adapter=loader=>lazy(()=>loader().then(m=>({default:m.TaskDetailWork})));
const management=adapter(()=>import('../pages/ManagementR4Page'));
const coordination=adapter(()=>import('../pages/CoordinationR8Page'));
const listing=adapter(()=>import('../pages/ListingR11Page'));
const performance=adapter(()=>import('../pages/PerformanceR12Page'));
const reports=adapter(()=>import('../pages/ReportsR13Page'));
const WORK=Object.freeze({
 MANAGEMENT_REQUEST:management,BUY_BOX_RECOVERY:adapter(()=>import('../pages/BuyBoxR5Page')),
 OOS_REPLENISHMENT:adapter(()=>import('../pages/OosR6Page')),ASP_RECONCILIATION:adapter(()=>import('../pages/AspR7Page')),
 SUPPORT_CASES:coordination,SELLER_COMMUNICATION:coordination,DF_ORDER_OPERATIONS:adapter(()=>import('../pages/DfR9Page')),
 PO_LIFECYCLE:adapter(()=>import('../pages/PoR10Page')),LISTING_MANUAL:listing,LISTING_BULK:listing,
 TOP_ASIN_MONITORING:performance,GMS_ANALYSIS:performance,ADS_WALLET_REPORT:reports,GMS_DAILY_REPORT:reports
});
const modeValue=m=>m==='manager'?'management':m;
const statusLabel=s=>activityStatus[s]?.label||'Not started';
const statusTag=s=><Tag color={activityStatus[s]?.color||'default'}>{statusLabel(s)}</Tag>;
const denied=e=>[401,403].includes(e?.status);
const newForm=a=>({status:a?.update?.status||'NOT_STARTED',note:a?.update?.note||'',result:a?.update?.result??null});
const revOf=a=>a.revision??a.update?.revision??0;
function ResultInput({kind,value,onChange,disabled}){
 if(kind==='BOOLEAN')return <Select aria-label="Activity result" value={value===null?undefined:String(value)} disabled={disabled} placeholder="Choose yes or no" allowClear options={[{value:'true',label:'Yes'},{value:'false',label:'No'}]} onChange={v=>onChange(v===undefined?null:v==='true')}/>;
 if(kind==='DECIMAL')return <Input aria-label="Activity result" type="number" value={value??''} disabled={disabled} onChange={e=>onChange(e.target.value===''?null:Number(e.target.value))}/>;
 if(kind==='DATE')return <Input aria-label="Activity result" type="date" value={value??''} disabled={disabled} onChange={e=>onChange(e.target.value||null)}/>;
 if(kind==='LINK')return <Input aria-label="Activity result" type="url" placeholder="https://…" value={value??''} disabled={disabled} maxLength={1500} onChange={e=>onChange(e.target.value||null)}/>;
 return <Input.TextArea aria-label="Activity result" value={value??''} disabled={disabled} rows={2} maxLength={1500} onChange={e=>onChange(e.target.value||null)}/>;
}
function ActivityEditor({activity,model,onSave,onDenied,onRefresh,focusWork,stale,locked}){
 const [form,setForm]=useState(()=>newForm(activity)),[pending,setPending]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const lock=useRef(false),alive=useRef(true);
 const [saved,setSaved]=useState(()=>({form:newForm(activity),revision:revOf(activity)}));
 const guided=model.activityExecution==='GUIDED_V1';
 const dirty=form.status!==saved.form.status||form.note!==saved.form.note||form.result!==saved.form.result;
 useTaskDetailLock(Boolean(pending)||busy,'activity-command');useTaskDetailLock(dirty&&!pending,'draft');
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 useEffect(()=>{
  const rev=revOf(activity);
  if(rev===saved.revision||dirty||pending)return;
  const value=newForm(activity);setSaved({form:value,revision:rev});setForm(value);
 },[activity,dirty,pending,saved.revision]);
 const changed=revOf(activity)!==saved.revision;
 const noteRequired=['DONE','BLOCKED','SKIPPED'].includes(form.status);
 const canSave=Boolean(model.canUpdate&&!stale&&!changed&&!locked&&dirty&&(!noteRequired||form.note.trim().length>=5)&&(!guided||form.status!=='DONE'||(form.result!==null&&!(activity.waitingFor?.length))));
 const area=activityArea(model.task.profileKey,activity.key);
 async function save(){
  if(lock.current||(!pending&&!canSave))return;
  const body=pending||{requestId:requestId('activity'),expectedRevision:saved.revision,taskRevision:model.task.revision,activityKey:activity.key,status:form.status,note:form.note,...(guided?{result:form.result}:{})};
  lock.current=true;setBusy(true);setPending(body);setError('');
  try{
   const result=(await tasksApi.saveTaskActivity(model.task.id,body)).data;
   if(!alive.current)return;
   const value={status:result.status,note:result.note,result:result.result??null};setSaved({form:value,revision:result.revision});setForm(value);setPending(null);
   onSave(result);void onRefresh();
  }catch(e){
   if(!alive.current)return;
   if(denied(e)){setPending(null);onDenied();return;}
   if(!isUncertain(e)&&e.status!==408)setPending(null);
   setError(isUncertain(e)||e.status===408?'Save not confirmed. Retry the same update.':e.message||'Could not save this update.');
   if(e.status===409)void onRefresh();
  }finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 return <Card size="small" className="td-activity-card" data-testid="task-selected-activity">
  <div className="td-row"><div><Typography.Text type="secondary">Selected activity</Typography.Text><h3>{activity.title}</h3></div><Space wrap>{statusTag(activity.update?.status)}{activity.required&&<Tag>Required</Tag>}</Space></div>
  <div className="td-instructions"><h4>How to do this</h4>{activity.instructions?<p>{activity.instructions}</p>:<Typography.Text type="secondary">No instructions were saved for this activity.</Typography.Text>}</div>
  {(activity.dependsOn?.length||activity.alternativeGroup)&&<Typography.Paragraph type="secondary">Follow the order or approved alternative in this template. The task's own checks still apply.</Typography.Paragraph>}
  <div className="td-related td-row"><div><strong>{area.label}</strong><div>Use the task controls for actual records and approvals.</div></div><Button size="small" icon={<ArrowDown size={14}/>} disabled={!model.workflowAvailable} onClick={()=>focusWork(area.section)}>Go to work area</Button></div>
  <div className="td-update">
   <h4>Activity update</h4>
   {activity.update&&<Typography.Text type="secondary">Last saved {taskStamp(activity.update.createdAtUtc)} · By {activity.update.actorId}{activity.update.taskRevision!==model.task.revision?' · Earlier task revision':''}</Typography.Text>}
   {changed&&<Alert type="warning" showIcon message="This activity changed. Review the latest update before saving." action={<Button size="small" disabled={busy||!!pending} onClick={()=>{const next=newForm(activity);setSaved({form:next,revision:revOf(activity)});setForm(next);}}>Use latest</Button>}/>}
   {error&&<Alert type="error" showIcon message={error}/>}
   {guided&&activity.waitingFor?.length>0&&<Alert type="info" showIcon message="Complete these activities first" description={activity.waitingFor.map(k=>model.activities.find(a=>a.key===k)?.title||k).join(', ')}/>}
   {model.canUpdate||pending?<><label className="td-field">Status<Select aria-label="Activity status" value={form.status} disabled={busy||!!pending||changed||stale||locked} options={Object.entries(activityStatus).filter(([key])=>key!=='SKIPPED'||!activity.required).map(([value,v])=>({value,label:v.label}))} onChange={status=>setForm(f=>({...f,status}))}/></label>
   {guided&&<label className="td-field">Result{form.status==='DONE'?' (required)':''}<ResultInput kind={activity.outputKind} value={form.result} disabled={busy||!!pending||changed||stale||locked} onChange={result=>setForm(f=>({...f,result}))}/></label>}
   <label className="td-field">Work note{noteRequired?' (required)':''}<Input.TextArea aria-label="Activity work note" value={form.note} maxLength={2000} showCount rows={3} disabled={busy||!!pending||changed||stale||locked} placeholder="What did you check, what was the result, or what is blocking the work?" onChange={e=>setForm(f=>({...f,note:e.target.value}))}/></label>
   <div className="td-row"><Button type="primary" icon={<Save size={15}/>} loading={busy} disabled={!pending&&!canSave} onClick={save}>{pending?'Retry same save':'Save activity update'}</Button><Typography.Text type="secondary">Work updates are not verified recovery or approval.</Typography.Text></div></>:<>{guided&&activity.update?.result!=null&&<div className="td-read-note">Result: {typeof activity.update.result==='boolean'?(activity.update.result?'Yes':'No'):String(activity.update.result)}</div>}<div className="td-read-note">{activity.update?.note||'No work note recorded.'}</div><Typography.Text type="secondary">Read only. Start the assigned task before recording work.</Typography.Text></>}
  </div>
 </Card>;
}
function Content({taskId,mode,onClose,onChanged}){
 const [data,setData]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[accessLost,setAccessLost]=useState(false),[selected,setSelected]=useState(null),[search,setSearch]=useState(''),[locks,setLocks]=useState([]);
 const ref=useRef(new Map()),sequence=useRef(0),controller=useRef(null),work=useRef(null),alive=useRef(true),accessRevoked=useRef(false);
 const registerLock=useCallback((token,kind)=>{if(kind)ref.current.set(token,kind);else ref.current.delete(token);setLocks([...ref.current.values()]);},[]);
 const clearPrivate=useCallback(()=>{accessRevoked.current=true;sequence.current++;controller.current?.abort();setData(null);setError('You no longer have access to this task.');setAccessLost(true);setLoading(false);},[]);
 const load=useCallback(async()=>{
  if(accessRevoked.current)return;
  const n=++sequence.current;controller.current?.abort();const c=new AbortController();controller.current=c;setLoading(true);setError('');
  try{
   const r=(await tasksApi.taskDetail(taskId,mode,{signal:c.signal})).data;
   if(n!==sequence.current||c.signal.aborted)return;
   if(r?.task?.id!==taskId||r.mode!==mode||!Array.isArray(r.activities)||!Array.isArray(r.sellers)||!r.template?.versionId||!Object.hasOwn(WORK,r.task.profileKey))throw Error('The saved template is unavailable.');
   setData(r);setSelected(old=>r.activities.some(a=>a.key===old)?old:r.activities.find(a=>!['DONE','SKIPPED'].includes(a.update?.status))?.key||r.activities[0]?.key||null);
  }catch(e){if(n!==sequence.current||c.signal.aborted)return;if(denied(e)){clearPrivate();return;}if([404,410].includes(e?.status))setData(null);setError(e.message||'Task details unavailable.');}
  finally{if(n===sequence.current&&!c.signal.aborted)setLoading(false);}
 },[taskId,mode,clearPrivate]);
 useEffect(()=>{alive.current=true;void load();const timer=setInterval(()=>{if(document.visibilityState==='visible')void load();},45000);return()=>{alive.current=false;sequence.current++;controller.current?.abort();clearInterval(timer);};},[load]);
 const changed=useCallback(()=>{if(alive.current)void load();onChanged?.();},[load,onChanged]);
 const close=useCallback(()=>{
  const kinds=[...ref.current.values()];
  if(kinds.includes('command')||kinds.includes('drawer')||kinds.includes('activity-command')||kinds.includes('evidence-command')||kinds.includes('routing-command'))return;
  if(kinds.includes('draft')&&!window.confirm('Close without saving the current changes?'))return;
  onClose();
 },[onClose]);
 const context=useMemo(()=>({registerLock,changed,close,sharedEvidencePanel:true,guidedReady:data?.activityExecution==='GUIDED_V1'?(data.activityProgress?.ready===true&&!loading&&!error):undefined}),[registerLock,changed,close,data,loading,error]);
 const blocking=locks.includes('command')||locks.includes('drawer')||locks.includes('activity-command')||locks.includes('evidence-command')||locks.includes('routing-command');
 const choose=key=>{if(blocking)return;if(locks.includes('draft')&&!window.confirm('Switch activity without saving current changes?'))return;setSelected(key);};
 const focusWork=section=>{
  if(!work.current)return;
  const target=[...work.current.querySelectorAll('[data-task-section]')].find(el=>el.dataset.taskSection===section);
  (target||work.current).scrollIntoView({block:'start',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
 };
 const saveLocal=update=>setData(old=>old&&({...old,activities:old.activities.map(a=>a.key===update.activityKey?{...a,revision:update.revision,update}:a)}));
 const summary=data?activitySummary(data.activities):null;
 const selectedActivity=data?.activities.find(a=>a.key===selected),index=data?.activities.findIndex(a=>a.key===selected)??-1;
 const visible=data?.activities.filter(a=>a.title.toLowerCase().includes(search.trim().toLowerCase()))||[];
 const Work=data?WORK[data.task.profileKey]:null;
 return <TaskDetailContext.Provider value={context}><Modal open centered width="min(1480px, calc(100vw - 32px))" title={<div className="td-row td-title"><span>Task details</span>{data&&<Tag>{taskLabel(data.task.status)}</Tag>}</div>}
  onCancel={close} closable={!blocking} keyboard={!blocking} maskClosable={false} footer={null} rootClassName="td-modal" destroyOnHidden
  styles={{body:{maxHeight:'calc(100dvh - 110px)',overflowY:'auto',overscrollBehavior:'contain',padding:0}}}>
  {blocking&&<div className="td-padding"><Alert type="info" showIcon message="Finish or retry the current action before closing the task."/></div>}
  {error&&<div className="td-padding"><Alert type="error" showIcon message={error} action={!accessLost&&<Button size="small" loading={loading} onClick={load}>Retry</Button>}/></div>}
  {!data?(loading?<div className="td-padding"><Skeleton active paragraph={{rows:6}}/></div>:<div className="td-padding"><Button onClick={close}>Close</Button></div>):<>
   <header className="td-header"><div className="td-task-title"><Typography.Text type="secondary">{data.template.sourceTaskId} · Template version {data.template.version}</Typography.Text><h2>{data.task.title}</h2><Typography.Text>{data.template.name}</Typography.Text></div><Button icon={<RefreshCw size={15}/>} loading={loading} onClick={load}>Refresh task</Button>
    <div className="td-meta"><div><small>Priority</small><strong>{data.task.priority||'Not set'}</strong></div><div><small>Due</small><strong>{taskStamp(data.task.dueAtUtc)}</strong></div><div><small>Employee</small><strong>{data.task.assignedToName||data.task.assignedTo||'Not assigned'}</strong></div><div><small>Reviewer</small><strong>{data.task.reviewerName||data.task.reviewerId||'Not assigned'}</strong></div></div>
    {data.sla&&<div className="r26-sla"><strong>Overall deadline</strong><Tag color={data.sla.state==='OVERDUE'?'red':data.sla.state==='DUE_SOON'?'orange':'default'}>{data.sla.state==='OVERDUE'?(data.sla.stage==='REVIEW'?'Review pending, past due':'Work overdue'):taskLabel(data.sla.state)}</Tag>{data.sla.stage!=='CLOSED'&&data.sla.escalationAfterMinutes!=null&&<Typography.Text type="secondary">Escalation grace: {data.sla.escalationAfterMinutes} minutes after the deadline or new responsibility starts, whichever is later.</Typography.Text>}{data.sla.systemFirst&&<Typography.Text type="secondary">Marketplace verification is separate.</Typography.Text>}</div>}
    <div className="td-sellers"><strong>{data.scope?'Internal team':'Sellers'}</strong><Space wrap size={[4,4]}>{data.scope?<Tag>{data.scope.name}</Tag>:data.sellers.map(s=><Tag key={s.id}>{s.name||s.id}</Tag>)}</Space></div>
   </header>
   <div className="td-layout">
    <aside className="td-activities" aria-label="Task activities">
     <div><h3>Activities ({summary.total})</h3><Typography.Text type="secondary">{summary.done} reported done · {summary.blocked} blocked</Typography.Text>{data.activityExecution==='GUIDED_V1'&&<><Progress size="small" percent={data.activityProgress?.ready?100:summary.total?Math.min(99,Math.round(100*(data.activityProgress?.done?.length||0)/summary.total)):0}/><Typography.Text type={data.activityProgress?.ready?'success':'secondary'}>{data.activityProgress?.ready?'Required activities complete':'Complete required activities before submitting'}</Typography.Text></>}</div>
     <Input prefix={<Search size={14}/>} allowClear aria-label="Find activity" placeholder="Find activity" value={search} onChange={e=>setSearch(e.target.value)}/>
     <div className="td-activity-list">{visible.map(a=><button type="button" key={a.key} aria-current={selected===a.key?'step':undefined} disabled={blocking} onClick={()=>choose(a.key)} className={selected===a.key?'active':''}><span className="td-step">{data.activities.indexOf(a)+1}</span><span><strong>{a.title}</strong><small>{statusLabel(a.update?.status)}{a.required?' · Required':''}</small></span></button>)}</div>
     {!visible.length&&<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={data.activities.length?'No matching activities':'No activities saved'}/>}
    </aside>
    <div className="td-main">
     {selectedActivity?<><div className="td-row"><Button size="small" icon={<ArrowLeft size={14}/>} disabled={blocking||index<=0} onClick={()=>choose(data.activities[index-1].key)}>Previous</Button><Typography.Text type="secondary">{index+1} of {data.activities.length}</Typography.Text><Button size="small" icon={<ArrowRight size={14}/>} disabled={blocking||index===data.activities.length-1} onClick={()=>choose(data.activities[index+1].key)}>Next</Button></div>
      <ActivityEditor key={selectedActivity.key} activity={selectedActivity} model={data} onSave={saveLocal} onDenied={clearPrivate} onRefresh={changed} focusWork={focusWork} stale={Boolean(error)||loading} locked={locks.includes('drawer')||locks.includes('command')||locks.includes('evidence-command')||locks.includes('routing-command')}/></>:<Alert showIcon type="info" message="No activities were saved in this version" description="Use the specialist controls. A manager can prepare a new version for future assignments."/>}
     {data.template.completion&&<details className="td-completion"><summary>What counts as complete</summary><p>{data.template.completion}</p></details>}
     {mode==='management'&&<TaskAssignmentPanel task={data.task} locked={loading||Boolean(error)||locks.some(x=>['command','drawer','activity-command','evidence-command'].includes(x))} onChanged={changed} onDenied={clearPrivate}/>}
     {!error && data.ruleItems?.length > 0 && <RuleTaskProducts items={data.ruleItems}/>}
     {!error&&<TaskInventoryPanel model={data} onDenied={clearPrivate}/>}
     <TaskEvidencePanel key={taskId+':'+mode} model={data} selectedActivityKey={selected} stale={Boolean(error)||loading} locked={locks.includes('drawer')||locks.includes('command')||locks.includes('activity-command')||locks.includes('routing-command')} onDenied={clearPrivate} onChanged={changed}/>
     <section className="td-work" ref={work} data-task-section="work" inert={locks.includes('activity-command')||locks.includes('evidence-command')||locks.includes('routing-command')||Boolean(error)?true:undefined}><div className="td-work-heading"><ClipboardList size={19}/><div><h3>{mode==='review'?'Review task work':'Task work area'}</h3><p>Save task records, submit work and record reviews here.</p></div></div>
      {!data.workflowAvailable?<Alert showIcon type="warning" message="This workflow is disabled. Saved activities are read only."/>:<Suspense fallback={<Spin/>}><Work taskId={taskId} profileKey={data.task.profileKey} mode={mode} onBack={close} onDenied={clearPrivate}/></Suspense>}
     </section>
    </div>
   </div>
   </>}
 </Modal></TaskDetailContext.Provider>;
}
export default function TaskDetailModal(props){return <Content key={props.taskId+':'+modeValue(props.mode)} {...props} mode={modeValue(props.mode)}/>;}
export function TaskDetailEntry({taskId,mode,onBack,onDenied,render}){
 const parent=useTaskDetail();
 if(parent)return render(parent.close,onDenied);
 return <TaskDetailModal taskId={taskId} mode={mode} onClose={onBack}/>;
}
