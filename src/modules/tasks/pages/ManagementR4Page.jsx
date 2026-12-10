import {TaskDetailEntry} from '../components/TaskDetailModal';
import {useTaskDetail,useTaskDetailLock} from '../components/taskDetailContext';
import {cleanTasksWorkspace} from '../utils/cleanWorkspace';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {Alert,Button,Empty,Input,Select,Spin,Upload} from 'antd';
import {TaskCard as Card,TaskSellerSelect} from '../components/TaskWorkspaceUi';
import { ChevronLeft, ChevronRight, ClipboardList, FilePlus2, LockKeyhole, RefreshCw, Send, ShieldCheck, Users } from 'lucide-react';
import { useAuth } from '../../../contexts/AuthContext';
import {useWorkflowApi} from '../components/workflowApiContext';
import ManagementHandoffs, { ManagementHandoffInbox } from '../components/ManagementR4Handoffs';
import BusinessR4Calendars from '../components/BusinessR4Calendars';
import './managementR4.css';

const { TextArea } = Input;
const CATEGORY = [
  ['GENERAL', 'General management request'], ['RC_NEW_BRAND', 'New brand RC request'],
  ['RC_INVENTORY', 'RC inventory update'], ['VENDOR_COST_CHECK', 'Vendor cost check'],
  ['DEAL_SUBMISSION', 'Deal submission'], ['PICKUP_ADDRESS', 'Pickup address confirmation'],
  ['LMS_TRAINING', 'LMS training'], ['STATUS_SHARING', 'Status sharing'], ['OTHER', 'Other request'],
];
const initial = { versionId: '', assigneeId: '', reviewerId: '', sellerIds: [], dueAt: '', category: 'GENERAL',
  objective: '', successCriteria: '', deliverableKind: 'TEXT', deliverableLabel: '', minimumEvidence: 0 };
const normalizeUsers = users => (users || []).map(user => ({ value: user.id, label: `${user.name} (${user.role})`, ...user }));
const dateValue = value => value ? new Date(value).toLocaleString() : 'Not set';
const nextId = () => globalThis.crypto?.randomUUID?.().replace(/-/g, '').slice(0, 24) || `cmd_${Date.now()}_${Math.random().toString(36).slice(2)}`;
const commandFailedAccess = error => error?.status === 401 || error?.status === 403;
const uncertain = error => !error?.status || error.status >= 500;
const toExactUtc = input => {const d = new Date(input); return Number.isFinite(d.valueOf()) ? d.toISOString() : null;};
const pillClass = status => ['APPROVED'].includes(status) ? 'r4-tag--green'
  : ['REWORK','REJECTED'].includes(status) ? 'r4-tag--amber'
  : ['SUBMITTED'].includes(status) ? 'r4-tag--blue' : 'r4-tag--neutral';

function TaskList({ tasks, selected, onOpen, loading }) {
  if (loading) return <div className="r4-centered"><Spin /> Loading assigned work</div>;
  if (!tasks.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No currently eligible management tasks" />;
  return <div className="r4-list" role="list">{tasks.map(task => <button role="listitem" type="button" key={task.id}
    className={`r4-task-row ${selected === task.id ? 'r4-task-row--active' : ''}`}
    onClick={() => onOpen(task.id)}>
    <span className="r4-task-main"><strong>{task.title || 'Management request'}</strong>
      <span>{CATEGORY.find(c => c[0] === task.category)?.[1] || task.category}</span>
      <small>Due {dateValue(task.dueAtUtc)} | Revision {task.revision}</small></span>
    <span className={`r4-tag ${pillClass(task.status)}`}>{task.status?.replace(/_/g, ' ')}</span>
    <ChevronRight size={16} aria-hidden="true" /></button>)}</div>;
}
function TypedDeliverable({ task, raw, setRaw, disabled }) {
  const label = task.deliverableLabel || 'Requested deliverable';
  const kind = task.deliverableKind;
  return <label className="r4-field"><span>{label} <small>({kind})</small></span>
    {kind === 'TEXT' ? <TextArea rows={5} maxLength={3000} showCount value={raw} disabled={disabled}
      placeholder="Record the actual deliverable or work result" onChange={e => setRaw(e.target.value)} />
      : kind === 'DATE' ? <input className="r4-input" type="date" value={raw} disabled={disabled} onChange={e => setRaw(e.target.value)} />
      : kind === 'BOOLEAN' ? <Select value={raw || undefined} disabled={disabled} onChange={setRaw}
        options={[{ label: 'Confirmed true', value: 'true' }, { label: 'Confirmed false', value: 'false' }]} placeholder="Select a verified result" />
      : <Input type="number" value={raw} disabled={disabled} onChange={e => setRaw(e.target.value)} placeholder="Enter the value" />}</label>;
}
function parseOutput(task, raw) {
  if (task.deliverableKind === 'BOOLEAN') return raw === 'true' ? {value:true} : raw === 'false' ? {value:false} : null;
  if (task.deliverableKind === 'DECIMAL') return raw === '' || !Number.isFinite(Number(raw)) ? null : {value:Number(raw)};
  return raw === '' ? null : {value:raw};
}
function RawTaskDetail({ detail, role, onRefresh, onDenied, onBack }) {
 const tasksApi=useWorkflowApi();
  const task = detail.task;
  const snapshot = {revision:task.revision,raw:task.output?.value===undefined?'':String(task.output.value),blocker:task.blocker||''};
  const [base,setBase]=useState(snapshot);
  const [raw,setRaw]=useState(snapshot.raw);
  const [blocker,setBlocker]=useState(snapshot.blocker);
  const [note,setNote]=useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(null), [pending, setPending] = useState(null);
  const [file, setFile] = useState(null);
  const commandLock=useRef(false);
  const dirty=raw!==base.raw||blocker!==base.blocker||Boolean(note.trim())||Boolean(file);
  const revisionChanged=task.revision!==base.revision;
  const taskDetail=useTaskDetail();useTaskDetailLock(busy||Boolean(pending));useTaskDetailLock(dirty,'draft');
  const stale=revisionChanged||taskDetail?.taskRevision>task.revision;
  // A server refresh may replace a clean form, never unsaved evidence or feedback.
  if(revisionChanged&&!dirty&&!pending&&!busy){
    setBase(snapshot);setRaw(snapshot.raw);setBlocker(snapshot.blocker);
  }
  function loadLatest(){
    if(pending||busy)return;
    if(dirty&&!window.confirm('Discard unsaved work and load the current task revision?'))return;
    setBase(snapshot);setRaw(snapshot.raw);setBlocker(snapshot.blocker);setNote('');setFile(null);setError(null);
  }
  useEffect(() => {
    const stop = event => { if (dirty || pending) {event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', stop); return () => window.removeEventListener('beforeunload', stop);
  }, [dirty, pending]);
  async function apply(type, inputs) {
    if(commandLock.current||busy||(!pending&&stale)||pending&&pending.type!==type)return;
    commandLock.current=true;
    const body = pending?.type === type ? pending.body : { requestId: nextId(), expectedRevision: base.revision, ...inputs };
    setPending({ type, body });
    setBusy(true);setError(null);
    try {
      const result=type==='review' ? await tasksApi.r4Review(task.id,body)
        : type==='evidence' ? await tasksApi.r4Evidence(task.id,body)
        : await tasksApi.r4Command(task.id,body);
      setPending(null);setFile(null);setNote('');
      // After a confirmed command, explicitly accept the returned server revision.
      // A failed read does not authorize another command against the old snapshot.
      const updated=await onRefresh(result.data?.revision);
      if(updated?.task){const t=updated.task;const value=t.output?.value===undefined?'':String(t.output.value);setBase({revision:t.revision,raw:value,blocker:t.blocker||''});setRaw(value);setBlocker(t.blocker||'');}
      taskDetail?.changed();
    }catch(failure){
      if(commandFailedAccess(failure)){setPending(null);onDenied();}
      else if(uncertain(failure))setError('The server result is uncertain. Retry the exact command without editing it.');
      else {setPending(null);setError(failure.message);if(failure.status===409)void onRefresh();}
    }finally{commandLock.current=false;setBusy(false);}
  }
  function execute(action) { apply('command',{action,output:parseOutput(task,raw),blocker:blocker.trim() || null}); }
  function decide(decision) {
    if(!detail.submissions?.[0]) return;
    apply('review',{submissionId:detail.submissions[0].id,decision,feedback:note.trim() || null});
  }
  async function attach() {
    if(!file)return;
    if(file.size>524288){setError('Evidence exceeds the 512 KiB limit.');return;}
    const reader=new FileReader();
    reader.onload=()=>{
      const base64=String(reader.result||'').split(',')[1];
      apply('evidence',{file:{name:file.name,mime:file.type,base64}});
    };
    reader.onerror=()=>setError('The selected evidence file could not be read.');
    reader.readAsDataURL(file);
  }
  const canWork=role==='employee' && ['ASSIGNED','ACCEPTED','IN_PROGRESS','REWORK'].includes(task.status);
  const canReview=role==='review' && task.status==='SUBMITTED';
  return <div className="r4-details" data-testid="r4-detail">
    <div className="r4-row r4-row--top"><Button type="text" onClick={() => {
      if((dirty||pending)&&!window.confirm('Leave without saving your management work?'))return;
      onBack();
    }} icon={<ChevronLeft size={16} />}>Assignments</Button>
      <Button icon={<RefreshCw size={15} />} disabled={busy||!!pending} onClick={()=>onRefresh()}>Refresh</Button></div>
    <div className="r4-detail-head"><div><p className="r4-eyebrow">DLY-009 | Management request</p>
      <h2>{task.title}</h2><span>{CATEGORY.find(c=>c[0]===task.category)?.[1]||task.category}</span></div>
      <span className={`r4-tag ${pillClass(task.status)}`}>{task.status}</span></div>
    <div className="r4-metrics"><span><small>Due</small><strong>{dateValue(task.dueAtUtc)}</strong></span>
      <span><small>Priority</small><strong>{task.priority}</strong></span>
      <span><small>Version</small><strong>{task.versionId?.slice(0,8)}</strong></span>
      <span><small>Business outcome</small><strong>Not verified separately</strong></span></div>
    <section className="r4-section"><h3>Assignment brief</h3><p>{task.objective}</p>
      <h4>Required acceptance criteria</h4><p>{task.acceptanceCriteria}</p>
      <p className="r4-muted">{task.scope?'Internal team: '+task.scope.name:'Seller scope: '+detail.sellers.map(s=>s.id).join(', ')}</p></section>
    {error && <Alert type="error" message={error} showIcon style={{marginBottom:14}} action={pending && <Button size="small" onClick={()=>apply(pending.type,pending.body)}>Retry command</Button>} />}
    {pending && <Alert type="warning" style={{marginBottom:14}} message="A command is awaiting confirmation. Do not start another command until its result is known." showIcon />}
    {stale&&!pending&&<Alert type="warning" showIcon message="Task revision changed. Review the current record before saving or deciding." action={<Button size="small" disabled={busy||taskDetail?.taskRevision>task.revision} onClick={loadLatest}>Load latest revision</Button>}/>}
    {canWork && <section inert={stale&&!pending?true:undefined} data-task-section="items" className="r4-section"><h3>Work and deliverable</h3>
      {task.status==='ASSIGNED' ? <Button type="primary" loading={busy} disabled={!!pending} onClick={()=>execute('ACCEPT')}>Accept assignment</Button>
        : task.status==='ACCEPTED'? <Button type="primary" loading={busy} disabled={!!pending} onClick={()=>execute('START')}>Start work</Button>
        : task.status==='REWORK'? <><Alert type="warning" message={detail.reviews?.[0]?.feedback||'Corrections requested'} style={{marginBottom:12}} />
          <Button type="primary" loading={busy} disabled={!!pending} onClick={()=>execute('RESTART_REWORK')}>Start rework</Button></>
        : <><TypedDeliverable task={task} raw={raw} setRaw={setRaw} disabled={busy||!!pending} />
          <label className="r4-field"><span>Current blocker or reason for waiting</span><TextArea rows={2}
            maxLength={2000} value={blocker} onChange={e=>setBlocker(e.target.value)} disabled={busy||!!pending}
            placeholder="Leave empty when the blocker is resolved" /></label>
          <div className="r4-row"><Button onClick={()=>execute('SAVE')} loading={busy} disabled={!!pending}>Save draft</Button>
            <Button type="primary" onClick={()=>execute('SUBMIT')} loading={busy} disabled={!!pending||Boolean(blocker.trim())||taskDetail?.guidedReady===false}>Submit for independent review</Button></div>
          {!taskDetail?.sharedEvidencePanel&&<div className="r4-evidence"><strong>Supporting evidence (compatibility uploader)</strong>
            <p>{task.minimumEvidence} new file(s) required for submission. PDF, JPEG or PNG, maximum 512 KiB each.</p>
            <Upload beforeUpload={f=>{setFile(f);return false;}} maxCount={1} showUploadList={false}
              accept=".pdf,.jpg,.jpeg,.png"><Button disabled={!!pending||busy} icon={<FilePlus2 size={14} />}>Choose file</Button></Upload>
            {file && <span>{file.name} <Button size="small" loading={busy} disabled={!!pending} onClick={attach}>Attach evidence</Button></span>}</div>}</>}
    </section>}
    {canReview && <section inert={stale&&!pending?true:undefined} data-task-section="review" className="r4-section"><h3>Independent review</h3><p>Inspect the sealed employee submission and attachments before deciding.</p>
      <TextArea rows={3} value={note} onChange={e=>setNote(e.target.value)} disabled={busy||!!pending}
        placeholder="Feedback for correction (required for rework)" maxLength={2000} />
      <div className="r4-row" style={{marginTop:12}}><Button type="primary" loading={busy} disabled={!!pending} onClick={()=>decide('APPROVE')} icon={<ShieldCheck size={14} />}>Approve submitted work</Button>
        <Button loading={busy} disabled={!!pending||note.trim().length<5} onClick={()=>decide('REWORK')}>Return for rework</Button></div>
      <p className="r4-muted">Human approval accepts the submitted work. It does not verify a linked marketplace or business outcome.</p></section>}
    {!task.scope&&<ManagementHandoffs taskId={task.id} status={task.status} canCreate={role==='employee'} onDenied={onDenied} onUpdated={onRefresh} />}
    {!!detail.submissions?.length && <section className="r4-section"><h3>Sealed submissions</h3>
      {detail.submissions.map(s=><div className="r4-history-row" key={s.id}>
        <strong>Revision {s.revision}</strong><span>{dateValue(s.submittedAtUtc)}</span>
        <p>{typeof s.output?.value==='boolean'?String(s.output.value):String(s.output?.value??'')}</p>
        <small>Output SHA-256: {s.hash?.slice(0,18)}…</small></div>)}</section>}
    {!!detail.evidence?.length && <section className="r4-section"><h3>Earlier evidence files</h3>
      {detail.evidence.map(e=><div className="r4-history-row" key={e.id}><strong>{e.name}</strong>
        <small>{dateValue(e.createdAtUtc)}</small>
        <Button size="small" onClick={async()=>{try{
          const blob=await tasksApi.r4EvidenceDownload(task.id,e.id);
          const u=URL.createObjectURL(blob);const a=document.createElement('a');a.href=u;a.download=e.name;a.click();setTimeout(()=>URL.revokeObjectURL(u),1200);
        }catch(failure){if(commandFailedAccess(failure))onDenied();else setError(failure.message);}}}>Download securely</Button></div>)}</section>}
    {!!detail.reviews?.length && <section className="r4-section"><h3>Review history</h3>
      {detail.reviews.map(r=><p className="r4-history-row" key={r.id}><b>{r.decision}</b> {r.feedback||'No additional feedback'} <small>{dateValue(r.reviewedAtUtc)}</small></p>)}</section>}
    {!!detail.events?.length && <section className="r4-section"><h3>Activity timeline</h3>
      {detail.events.map(e=><div className="r4-history-row" key={e.revision}>
        <strong>{e.action}</strong><span>{dateValue(e.createdAtUtc)}</span>
        <small>Revision {e.revision}. Recorded by {e.actorId}</small></div>)}</section>}
  </div>;
}

function ManagerTools({ onAssigned, onOpenTask, denied }) {
 const tasksApi=useWorkflowApi();
  const [versions,setVersions]=useState([]),[users,setUsers]=useState([]),[sellers,setSellers]=useState([]),[managed,setManaged]=useState([]);
  const [form,setForm]=useState(initial),[loading,setLoading]=useState(true);
  const [error,setError]=useState(null),[notice,setNotice]=useState(null),[busy,setBusy]=useState(false);
  const [versionDetail,setVersionDetail]=useState(null),[pending,setPending]=useState(null);
  const fields=(field,value)=>setForm(old=>({...old,[field]:value}));
  const getData=useCallback(async()=>{
    setLoading(true);setError(null);
    try{
      const [vs,ps,ss,ms]=await Promise.all([tasksApi.canonicalVersions({limit:100}),tasksApi.canonicalOptions({limit:100}),tasksApi.taskSellerSeed(),tasksApi.r4Tasks('management')]);
      setVersions((vs.data.versions||[]).filter(v=>v.profileKey==='MANAGEMENT_REQUEST'));
      setManaged(ms.data.tasks||[]);
      setUsers(normalizeUsers(ps.data.users));
      const raw=ss.data?.sellers||ss.data?.items||ss.data||[];
      setSellers(Array.isArray(raw)?raw.map(s=>({value:s.Id||s.id,label:`${s.Name||s.name} (${s.Marketplace||s.marketplace||''})`})):[]);
    }catch(failure){if(commandFailedAccess(failure))denied();else setError(failure.message);}
    finally{setLoading(false);}
  },[denied]);
  useEffect(()=>{getData();},[getData]);
  useEffect(()=>{
    if(!form.versionId)return;
    const v=versions.find(row=>row.id===form.versionId);
    if(!v)return;
    let active=true;
    tasksApi.canonicalVersion(v.templateId,v.id).then(r=>{if(active){
      setVersionDetail(r.data);
      const reviewerId=r.data.definition?.policy?.review?.reviewerId||'';
      fields('reviewerId',reviewerId);
    }}).catch(e=>{if(active)setError(e.message);});
    return()=>{active=false;};
  },[form.versionId,versions]);
  async function operation(type,version) {
    if(busy)return;
    const b=pending?.type===type?pending.body:
      type==='publish'?{requestId:nextId(),expectedRevision:version.revision}:
      {requestId:nextId(),expectedRevision:0,versionId:form.versionId,
        assigneeId:form.assigneeId,reviewerId:form.reviewerId,sellerIds:form.sellerIds,
        dueAtUtc:toExactUtc(form.dueAt),category:form.category,objective:form.objective,
        successCriteria:form.successCriteria,deliverableKind:form.deliverableKind,
        deliverableLabel:form.deliverableLabel,minimumEvidence:Number(form.minimumEvidence)};
    setPending({type,body:b,version});
    setBusy(true);setError(null);setNotice(null);
    try{
      const response=type==='publish'?await tasksApi.r4Publish(version.templateId,version.id,b):await tasksApi.r4Assign(b);
      setPending(null);setNotice(type==='publish'?'Published the selected DLY-009 version.':'Assigned management work.');
      if(type==='assign'){setForm(initial);onAssigned?.(response.data.id);}
      await getData();
    }catch(e){
      if(commandFailedAccess(e)){setPending(null);denied();}
      else if(uncertain(e))setError('Result is uncertain. Retry the same request, not a new one.');
      else{setPending(null);setError(e.message);}
    }finally{setBusy(false);}
  }
  const published=versions.filter(x=>x.status==='PUBLISHED');
  const selected=versions.find(x=>x.id===form.versionId);
  const allowedAssignees=versionDetail?.definition?.policy?.assignment?.assigneeIds||[];
  return <div className="r4-manager">
    <section className="r4-section"><div className="r4-row r4-row--top"><h3>Published management workflows</h3>
      <Button size="small" disabled={busy} onClick={getData} icon={<RefreshCw size={14} />}>Refresh</Button></div>
      <p className="r4-muted">Only approved manual DLY-009 definitions can be assigned. Other profiles remain gated.</p>
      {loading?<Spin />:versions.length?versions.map(v=><div className="r4-history-row" key={v.id}>
        <strong>{v.name} · v{v.version}</strong> <span className={`r4-tag ${pillClass(v.status)}`}>{v.status}</span>
        <small>{v.readiness?.missingPolicy?.length||0} unresolved policy requirements</small>
        {v.status==='DRAFT'&&<Button size="small" disabled={busy||!!pending||!v.readiness?.policyComplete}
          onClick={()=>operation('publish',v)}>Publish complete DLY-009 version</Button>}</div>)
        :<p>No canonical DLY-009 drafts have been created yet. Import the workbook and review the definition in Template Studio.</p>}
    </section>
    <section className="r4-section"><h3>Assigned management work</h3>
      <p className="r4-muted">Read your team's assigned requests and review their status. Only the pinned reviewer can approve or request rework.</p>
      <TaskList tasks={managed} selected={null} onOpen={onOpenTask} loading={loading}/></section>
    {error&&<Alert type="error" message={error} showIcon style={{marginBottom:14}}
      action={pending&&<Button onClick={()=>operation(pending.type,pending.version)}>Retry command</Button>} />}
    {notice&&<Alert type="success" message={notice} showIcon style={{marginBottom:14}} />}
    <section className="r4-section"><h3>Assign a management request</h3>
      <p className="r4-muted">Every assignment needs an explicit deliverable, acceptance criteria, owner, reviewer and due time. No daily schedule is inferred.</p>
      <div className="r4-form-grid">
        <label className="r4-field"><span>Published template version</span><Select value={form.versionId||undefined}
          placeholder="Choose published version" options={published.map(v=>({value:v.id,label:`${v.name} v${v.version}`}))}
          onChange={v=>fields('versionId',v)} /></label>
        <label className="r4-field"><span>Task category</span><Select value={form.category}
          options={CATEGORY.map(([value,label])=>({value,label}))} onChange={v=>fields('category',v)} /></label>
        <label className="r4-field"><span>Assignee</span><Select value={form.assigneeId||undefined}
          placeholder="Select eligible executor" showSearch optionFilterProp="label"
          options={users.filter(u=>u.canExecute&&allowedAssignees.includes(u.value)&&u.value!==form.reviewerId)}
          onChange={v=>fields('assigneeId',v)} /></label>
        <label className="r4-field"><span>Reviewer</span><Select value={form.reviewerId||undefined} disabled
          options={users.filter(u=>u.canReview)} placeholder="Pinned in published template" /></label>
        <label className="r4-field r4-field--wide"><span>Seller scope</span><TaskSellerSelect onDenied={denied} aria-label={cleanTasksWorkspace?"Assigned seller scope":"Seller scope"} mode="multiple"
          value={form.sellerIds} showSearch optionFilterProp="label"
          placeholder="Choose currently assigned sellers" options={sellers}
          onChange={v=>fields('sellerIds',v)} maxTagCount="responsive" /></label>
        <label className="r4-field"><span>Due date and time (local)</span><input type="datetime-local" className="r4-input"
          value={form.dueAt} onChange={e=>fields('dueAt',e.target.value)} /></label>
        <label className="r4-field"><span>Typed deliverable</span><Select value={form.deliverableKind}
          onChange={v=>fields('deliverableKind',v)} options={['TEXT','DATE','BOOLEAN','DECIMAL'].map(value=>({value,label:value}))} /></label>
        <label className="r4-field r4-field--wide"><span>Objective</span><TextArea rows={2} maxLength={1500} value={form.objective}
          onChange={e=>fields('objective',e.target.value)} placeholder="Describe the actual management request" /></label>
        <label className="r4-field r4-field--wide"><span>Acceptance criteria</span><TextArea rows={2}
          maxLength={3000} value={form.successCriteria} onChange={e=>fields('successCriteria',e.target.value)}
          placeholder="Describe what makes the deliverable acceptable" /></label>
        <label className="r4-field"><span>Deliverable label</span><Input maxLength={180} value={form.deliverableLabel}
          onChange={e=>fields('deliverableLabel',e.target.value)} placeholder="e.g. LMS course completion record" /></label>
        <label className="r4-field"><span>Evidence files required (0 to 5)</span><Input type="number" min={0} max={5}
          value={form.minimumEvidence} onChange={e=>fields('minimumEvidence',Number(e.target.value))} /></label>
      </div>
      <Button type="primary" icon={<Send size={14} />} disabled={!selected||!form.assigneeId||!form.reviewerId||!form.sellerIds.length||!form.dueAt||!form.objective.trim()||!form.successCriteria.trim()||!form.deliverableLabel.trim()||!!pending}
        loading={busy} onClick={()=>operation('assign',null)}>Assign work</Button>
      <p className="r4-muted">Assignments are manual and pinned to the published version. Business outcomes are not auto-verified.</p>
    </section>
  </div>;
}

function TaskDetail(props){
 return <TaskDetailEntry taskId={props.detail.task.id} mode={props.role} onBack={props.onBack} onDenied={props.onDenied} render={(onBack,onDenied)=><RawTaskDetail {...props} onBack={onBack} onDenied={onDenied}/>}/>;
}
export function TaskDetailWork({taskId,mode,onBack,onDenied}){
 const tasksApi=useWorkflowApi(),taskDetail=useTaskDetail();
 const revision=taskDetail?.taskRevision;
 const [detail,setDetail]=useState(null),[error,setError]=useState('');
 const sequence=useRef(0),controller=useRef(null),revoked=useRef(false);
 const refresh=useCallback(async(minRevision)=>{
  if(revoked.current)return null;
  const n=++sequence.current;controller.current?.abort();const request=new AbortController();controller.current=request;
  try{
   const r=await tasksApi.r4Task(taskId,{signal:request.signal});
   if(request.signal.aborted||n!==sequence.current)return null;
   if(r.data?.task?.id!==taskId||!Number.isInteger(r.data.task.revision)||Number.isInteger(minRevision)&&r.data.task.revision<minRevision)throw Error('Current management task revision unavailable.');
   setDetail(r.data);setError('');return r.data;
  }catch(e){
   if(request.signal.aborted||n!==sequence.current)return null;
   if(commandFailedAccess(e)||[404,410].includes(e?.status)){revoked.current=true;sequence.current++;setDetail(null);onDenied();}
   else setError(e.message||'Task work unavailable.');
   return null;
  }finally{if(controller.current===request)controller.current=null;}
 },[taskId,tasksApi,onDenied]);
 useEffect(()=>{
  const timer=setTimeout(()=>{void refresh(revision);},0);
  return()=>{clearTimeout(timer);sequence.current++;controller.current?.abort();controller.current=null;};
 },[refresh,revision]);
 if(!detail)return error?<Alert showIcon type="error" message={error} action={<Button onClick={()=>refresh(revision)}>Retry</Button>}/>:<Spin/>;
 return <>{error&&<Alert type="error" message={error}/>}<div inert={error?true:undefined}><RawTaskDetail detail={detail} role={mode==='management'?'manager':mode} onRefresh={refresh} onDenied={onDenied} onBack={onBack}/></div>{error&&<Button onClick={()=>refresh(revision)}>Retry work refresh</Button>}</>;
}

export default function ManagementR4Page() {
 const tasksApi=useWorkflowApi();
  const { user, hasPermission }=useAuth();
  const [params,setParams]=useSearchParams();
  const [state,setState]=useState('loading'),[failure,setFailure]=useState(null);
  const [mode,setMode]=useState(params.get('mode')||'employee');
  const [tasks,setTasks]=useState([]),[selected,setSelected]=useState(params.get('task')||null),[detail,setDetail]=useState(null);
  const [loading,setLoading]=useState(false),[attempt,setAttempt]=useState(0),[denied,setDenied]=useState(false);
  const identity=user?.Id||user?.id||user?._id||'';
  const canReview=hasPermission('tasks_approve'),canManage=hasPermission('tasks_manage');
  const [calendarEnabled,setCalendarEnabled]=useState(false);
  const nav=useNavigate();
  const clearPrivate=useCallback(()=>{setDenied(true);setState('denied');setTasks([]);setDetail(null);setSelected(null);},[]);
  useEffect(()=>{
    let active=true;setState('loading');
    tasksApi.r4Status().then(r=>{if(active)setState(r.data.enabled?'ready':'disabled');})
      .catch(e=>{if(!active)return;if(commandFailedAccess(e))clearPrivate();else{setState('error');setFailure(e.message);}});
    return()=>{active=false;};
  },[identity,attempt,clearPrivate]);
  useEffect(()=>{
    if(!canManage)return undefined;
    let active=true;
    tasksApi.r4CalendarStatus().then(result=>{
      if(active)setCalendarEnabled(result.data.enabled===true);
    }).catch(error=>{
      if(!active)return;
      // Scoped operations managers can still use existing R4 work even if
      // they cannot author global calendar policy.
      setCalendarEnabled(false);
    });
    return()=>{active=false;};
  },[canManage,identity,clearPrivate]);

  const fetchList=useCallback(async()=>{
    if(state!=='ready'||['manager','handoffs','calendar'].includes(mode))return;
    setLoading(true);
    try{const result=await tasksApi.r4Tasks(mode==='review'?'review':'employee');setTasks(result.data.tasks||[]);}
    catch(e){if(commandFailedAccess(e))clearPrivate();else setFailure(e.message);}
    finally{setLoading(false);}
  },[state,mode,clearPrivate]);
  useEffect(()=>{fetchList();},[fetchList]);
  const fetchDetail=useCallback(async()=>{
    if(!selected||state!=='ready')return;
    try{const result=await tasksApi.r4Task(selected);setDetail(result.data);}
    catch(e){if(commandFailedAccess(e))clearPrivate();else{setDetail(null);setFailure(e.message);}}
  },[selected,state,clearPrivate]);
  useEffect(()=>{fetchDetail();},[fetchDetail]);
  useEffect(()=>{
    if(state!=='ready')return undefined;
    const ref=setInterval(()=>{if(document.visibilityState==='visible'){fetchList();if(selected)fetchDetail();}},30000);
    return()=>clearInterval(ref);
  },[state,fetchList,fetchDetail,selected]);
  const switchMode=mode=>{
    setMode(mode);setSelected(null);setDetail(null);setFailure(null);
    const next=new URLSearchParams(params);next.set('mode',mode);next.delete('task');setParams(next);
  };
  function open(id){
    setSelected(id);setDetail(null);const next=new URLSearchParams(params);next.set('mode',mode);next.set('task',id);setParams(next);
  }
  const tabs=[{key:'employee',label:'My assignments',show:hasPermission('tasks_execute'),icon:ClipboardList},
    {key:'review',label:'Independent reviews',show:canReview,icon:ShieldCheck},
    {key:'manager',label:'Assign work',show:canManage,icon:Users},
    {key:'handoffs',label:'My handoffs',show:hasPermission('tasks_execute'),icon:Users},
    {key:'calendar',label:'Business calendar',show:canManage&&calendarEnabled,icon:RefreshCw}
  ].filter(t=>t.show);
  return <div className="r4-page" data-testid="r4-management-workspace">
    <header className="r4-header"><div><p className="r4-eyebrow">RetailOps / Tasks / DLY-009</p>
      <h1>Management requests</h1><p>Explicit assignments, real deliverables, sealed evidence and accountable review.</p></div>
      <Button onClick={()=>nav('/tasks/my-day')} icon={<ChevronLeft size={15} />}>Back to My Day</Button></header>
    {state==='loading'?<div className="r4-centered"><Spin /> Checking workflow access</div>:
      state==='disabled'?<div className="r4-empty"><LockKeyhole size={24}/><h2>Management workflow is not active</h2>
        <p>The R4 runtime flag is off. Existing task history and workflows are unchanged.</p></div>:
      state==='denied'||denied?<Alert type="error" showIcon message="Management task access was revoked" description="Previously displayed private work has been cleared."/>:
      state==='error'?<Alert type="error" showIcon message="R4 workflow unavailable" description={failure}
        action={<Button onClick={()=>setAttempt(v=>v+1)}>Retry</Button>}/>:
      <><nav className="r4-tabs" aria-label="Management workflow views">{tabs.map(t=>{const Icon=t.icon;return <button type="button" key={t.key} aria-current={mode===t.key?'page':undefined}
        className={mode===t.key?'r4-tab r4-tab--active':'r4-tab'} onClick={()=>switchMode(t.key)}>
        <Icon size={16} />{t.label}</button>;})}</nav>
      {failure&&<Alert type="warning" showIcon message={failure} action={<Button size="small" onClick={()=>{setFailure(null);fetchList();}}>Retry</Button>} style={{marginBottom:14}} />}
      {mode==='handoffs'?<ManagementHandoffInbox onDenied={clearPrivate}/>:
      mode==='calendar'?<BusinessR4Calendars onDenied={clearPrivate}/>:
      mode==='manager'?<><ManagerTools onAssigned={()=>{}} onOpenTask={open} denied={clearPrivate}/>
          {selected&&<Card className="r4-panel">{!detail?<div className="r4-centered"><Spin /> Loading request</div>:
            <TaskDetail key={detail.task.id} detail={detail} role="manager"
              onRefresh={async()=>{await Promise.all([fetchDetail(),fetchList()]);}} onDenied={clearPrivate}
              onBack={()=>{setSelected(null);setDetail(null);const next=new URLSearchParams(params);next.delete('task');setParams(next);}}/>}</Card>}</>:
        <div className={selected?'r4-workspace-grid':'r4-workspace-grid r4-workspace-grid--single'}>
          <Card className="r4-panel" title={mode==='review'?'Assigned submissions':'Assigned management work'}
            extra={<Button type="text" icon={<RefreshCw size={14}/>} onClick={fetchList}>Refresh</Button>}>
            <TaskList tasks={tasks} selected={selected} onOpen={open} loading={loading}/></Card>
          {selected&&<Card className="r4-panel">
            {!detail?<div className="r4-centered"><Spin /> Loading task</div>:
              <TaskDetail key={detail.task.id} detail={detail} role={mode}
                onRefresh={async()=>{await Promise.all([fetchDetail(),fetchList()]);}}
                onDenied={clearPrivate} onBack={()=>{setSelected(null);setDetail(null);const next=new URLSearchParams(params);next.delete('task');setParams(next);}}/>}</Card>}
        </div>}
      </>}
  </div>;
}
