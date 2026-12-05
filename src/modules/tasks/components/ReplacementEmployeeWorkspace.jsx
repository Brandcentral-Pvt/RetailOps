import React,{useCallback,useEffect, useLayoutEffect,useImperativeHandle,useLayoutEffect,useState,useRef} from 'react';
import {Alert,Button,Card,Checkbox,Col,Collapse,Drawer,Empty,Form,Input,InputNumber,Pagination,Popconfirm,Progress,Row,Select,Space,Spin,Steps,Tag,Typography} from 'antd';
import {ReloadOutlined,DownloadOutlined,SaveOutlined,CheckOutlined} from '@ant-design/icons';
import tasksApi from '../services/tasksApi';
import ReplacementBuyBoxWorkspace from './ReplacementBuyBoxWorkspace';
import ReviewDecisionHistory from './ReviewDecisionHistory';
import useTaskReviewSync from '../hooks/useTaskReviewSync';
const {Text,Title}=Typography;
const requestId=()=>Array.from(window.crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
function errorText(e){return [e.message,...(e.payload?.validation?.errors||[]).map(x=>x.field+': '+x.message)].join('\n');}
function InputEditor({field,value,onChange,disabled}){
  const props={disabled,value,onChange};
  let input;
  switch(field.type){
    case 'boolean':input=<Select {...props} allowClear options={[{label:'Yes',value:true},{label:'No',value:false}]} placeholder="Select yes or no"/>;break;
    case 'number':input=<InputNumber {...props} min={field.min} max={field.max} style={{width:'100%'}}/>;break;
    case 'select':input=<Select {...props} allowClear options={(field.options||[]).map(v=>({label:v,value:v}))}/>;break;
    default:input=<Input {...props} value={value??''} maxLength={field.maxLength||2000} type={field.type==='date'?'date':'text'} onChange={e=>onChange(e.target.value)}/>;
  }
  return <Form.Item label={field.label} required={field.required}>{input}</Form.Item>;
}
async function encodeFile(file){
  if(!file||file.size<1||file.size>524288)throw new Error('Choose a nonempty file up to 512 KiB.');
  const data=new Uint8Array(await file.arrayBuffer());
  let text='';for(let i=0;i<data.length;i+=8192)text+=String.fromCharCode(...data.subarray(i,i+8192));
  return {name:file.name,mime:file.type,base64:btoa(text)};
}
function StepCard({activity,editable,busy,draft,setDraft,onCommand,evidence,onDownload}){
  const a=activity,visible=a.visibility==='VISIBLE',canEdit=editable&&visible&&!a.completed&&!a.requiresReopen;
  const [fileError,setFileError]=useState('');
  const output=draft||a.output||{};
  const changed=draft!==undefined;
  function fieldChange(key,value){const next={...output};if(value===undefined||value===null)delete next[key];else next[key]=value;setDraft(next);}
  return <Card size="small" title={a.title} extra={<Space wrap><Tag>{a.visibility}</Tag>{a.completed&&<Tag color="green">Completed</Tag>}{a.requiresReopen&&<Tag color="orange">Reopen required</Tag>}</Space>} style={{marginBottom:10}}>
    <Text type="secondary">{a.instructions}</Text>
    {visible&&<>
      <Form layout="vertical" style={{marginTop:10}}>{a.fields.map(f=><InputEditor key={f.key} field={f} value={output[f.key]} disabled={!canEdit||busy} onChange={value=>fieldChange(f.key,value)}/>)}</Form>
      {changed&&<Text type="warning">Unsaved changes</Text>}
      {a.evidenceRequired&&<div><Tag color="gold">{a.evidenceCount} current evidence · required</Tag></div>}
      {evidence.length>0&&<div style={{marginTop:8}}>{evidence.map(e=><div key={e.id}><Button size="small" type="link" icon={<DownloadOutlined/>} disabled={busy} onClick={()=>onDownload(e)}>{e.name}</Button>{!e.currentEpoch&&<Tag>Historical</Tag>}</div>)}</div>}
      {canEdit&&!changed&&a.output!==null&&<Form.Item label="Attach private evidence (PDF, PNG, JPEG; up to 512 KiB)" style={{marginTop:12,marginBottom:8}}>
        <input aria-label={'Attach evidence to '+a.title} type="file" accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg" disabled={busy||a.evidenceCount>=5}
          onChange={async e=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;setFileError('');try{const encoded=await encodeFile(file);await onCommand('EVIDENCE',a,{file:encoded});}catch(err){setFileError(err.message);}}}/>
      </Form.Item>}
      {fileError&&<Alert type="error" showIcon message={fileError}/>}
      {editable&&<Space wrap style={{marginTop:12}}>
        {canEdit&&<Button icon={<SaveOutlined/>} disabled={busy} onClick={()=>onCommand('SAVE',a,{output})}>Save output</Button>}
        {canEdit&&<Button type="primary" icon={<CheckOutlined/>} disabled={busy||changed||a.output===null||(a.evidenceRequired&&!a.evidenceCount)} onClick={()=>onCommand('COMPLETE',a)}>Complete activity</Button>}
        {(a.completed||a.requiresReopen)&&<Popconfirm title="Reopen this activity?" description="Dependent completions and their current evidence will be invalidated. History is retained." onConfirm={()=>onCommand('REOPEN',a)} disabled={busy}><Button disabled={busy}>Reopen</Button></Popconfirm>}
      </Space>}
    </>}
    {a.visibility==='WAITING'&&<div>Complete the prerequisite first.</div>}
    {a.visibility==='SKIPPED'&&<div>Not applicable under the current completed condition.</div>}
  </Card>;
}
function WorkspaceDetail({detail,busy,drafts,changeDraft,onCommand,onDownload,onAccessLost,onItemDraftChange,itemDraftReset,itemDraft}){
  const p=detail.plan.progress,status=detail.task.status,active=detail.executionEnabled&&status==='IN_PROGRESS';
  const isBbx=detail.plan.viewKey==='BUY_BOX_V1';
  const decision=detail.review?.latestDecision;
  const returned=['REWORK','REJECTED'].includes(status);
  const approved=status==='APPROVED';
  const reviewing=status==='UNDER_REVIEW';
  const [bbxReady,setBbxReady]=useState(false);
  const ready=p.readyForSubmission&&(!isBbx||bbxReady)&&!itemDraft;
  const renderPhase=phase=>phase.activities.map(a=><StepCard key={a.activityId} activity={a} editable={active} busy={busy} draft={drafts[a.activityId]} setDraft={value=>changeDraft(a.activityId,value)}
    evidence={detail.evidence.filter(e=>e.activityId===a.activityId)} onCommand={onCommand} onDownload={onDownload}/>);
  return <Space className="tasks-employee-detail" direction="vertical" size="middle" style={{width:'100%'}}>
    <Alert showIcon type={approved?'success':returned?'warning':'info'} message={approved?'Work approved':returned?'Changes requested':reviewing?'Your submission is under review':status==='SUBMITTED'?'Submission sealed':detail.executionEnabled?'Staging execution only':'Read-only workspace'}
      description={approved?(isBbx?'Your reviewer accepted the submitted work. Buy Box recovery still requires fresh marketplace verification.':'Your reviewer accepted the submitted work.'):returned?'Read the reviewer feedback below, start rework, and submit a new work snapshot. Previous submissions and decisions remain in history.':reviewing?'Your assigned reviewer is inspecting the sealed submission. Updates appear here automatically.':status==='SUBMITTED'?'Your activity snapshot is recorded. This is employee submission, not approval or verified marketplace recovery.':detail.executionEnabled?'This test task is isolated from production. Save and complete are separate actions.':'Execution is disabled by the server.'}/>
    {decision&&<Card className="tasks-review-feedback" size="small" title="Latest reviewer feedback">
      <Space wrap><Tag color={decision.decision==='APPROVE'?'green':decision.decision==='REJECT'?'red':'gold'}>{decision.decision==='APPROVE'?'Approved':decision.decision==='REJECT'?'Rejected':'Rework requested'}</Tag><Text type="secondary">Submission revision {decision.submissionRevision}</Text></Space>
      <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',marginBottom:0}}>{decision.feedback||'The submitted work was accepted.'}</p>
      {returned&&detail.executionEnabled&&detail.review.canStartRework&&<div style={{marginTop:14}}><Popconfirm title="Start requested rework?" description="Activities will reopen with their saved values. Complete them again and attach fresh evidence where required. Previous evidence stays in history." onConfirm={()=>onCommand('START_REWORK')} disabled={busy}><Button type="primary" disabled={busy}>Start rework</Button></Popconfirm></div>}
      {active&&['REWORK','REJECT'].includes(decision.decision)&&<p><Text type="secondary">Rework is in progress. Recheck each required activity and record updated actions before resubmitting.</Text></p>}
    </Card>}
    <Card className="tasks-employee-summary" size="small" title={detail.task.title} extra={<Tag>{status}</Tag>}>
      <Text>{detail.task.description}</Text><div style={{marginTop:12}}><Tag>Template v{detail.plan.definitionVersion}</Tag><Tag>{detail.portfolioCount} portfolios</Tag><Tag>Revision {detail.task.revision}</Tag></div>
      {returned&&<Text type="secondary">Previous submitted activity progress</Text>}
      <Progress percent={p.percent}/><Row gutter={[8,8]}>{[['Required',p.required],['Completed',p.completed],['Skipped',p.skipped],['Waiting',p.waiting]].map(([label,value])=><Col key={label} span={12} sm={6}><Text type="secondary">{label}</Text><Title level={4}>{value}</Title></Col>)}</Row>
      {detail.executionEnabled&&status==='ASSIGNED'&&<Button type="primary" disabled={busy} onClick={()=>onCommand('ACCEPT')}>Accept task</Button>}
      {detail.executionEnabled&&status==='ACCEPTED'&&<Button type="primary" disabled={busy} onClick={()=>onCommand('START')}>Start work</Button>}
      {detail.submission&&<div><Text strong>Submission receipt: </Text><Text code>{detail.submission.id}</Text></div>}
    </Card>
    {isBbx&&<ReplacementBuyBoxWorkspace detail={detail} busy={busy} onCommand={onCommand} onReady={setBbxReady} onAccessLost={onAccessLost} onDirtyChange={onItemDraftChange} resetToken={itemDraftReset}/>}
    <ReviewDecisionHistory review={detail.review} taskId={detail.task.id} onAccessLost={onAccessLost}/>
    {detail.plan.viewKey==='GUIDED_V1'?<>
      <Steps size="small" direction="vertical" items={detail.plan.phases.map(x=>({title:x.title,status:x.ready?'finish':'wait'}))}/>
      {detail.plan.phases.map(phase=><Card size="small" key={phase.key} title={phase.title} extra={<Tag>{phase.ready?'Ready':'Pending'}</Tag>}>{renderPhase(phase)}</Card>)}
    </>:<Collapse defaultActiveKey={detail.plan.phases.slice(0,1).map(p=>p.key)} items={detail.plan.phases.map(phase=>({key:phase.key,label:phase.title,extra:<Tag>{phase.ready?'Ready':'Pending'}</Tag>,children:renderPhase(phase)}))}/>}
    {active&&<Card size="small" title={decision?'Resubmit work':'Submit work'}>
      <Text type="secondary">{ready?'All required activities are ready. Submission will lock the employee work snapshot.':'Finish all required visible activities, resolve waiting steps, attach required evidence, and record any pending Buy Box actions.'}</Text>
      {(Object.keys(drafts).length>0||itemDraft)&&<div><Text type="warning">Save or discard unsaved inputs before submitting.</Text></div>}
      <div style={{marginTop:12}}><Popconfirm title="Submit this immutable work snapshot?" onConfirm={()=>onCommand('SUBMIT')} disabled={busy||!ready||Object.keys(drafts).length>0}><Button type="primary" disabled={busy||!ready||Object.keys(drafts).length>0}>Submit for review</Button></Popconfirm></div>
    </Card>}
  </Space>;
}
export default function ReplacementEmployeeWorkspace({standalone=false,selectedTaskId,onSelectedTaskChange,leaveGuardRef}) {
  const [availability,setAvailability]=useState('checking');
  const [statusAttempt,setStatusAttempt]=useState(0);
  const [enabled,setEnabled]=useState(false),[reviewSyncEnabled,setReviewSyncEnabled]=useState(false);
  const [items,setItems]=useState([]),[page,setPage]=useState(1),[total,setTotal]=useState(0),[error,setError]=useState(''),[loading,setLoading]=useState(false);
  const [detail,setDetail]=useState(null),[detailId,setDetailId]=useState(null),[detailLoading,setDetailLoading]=useState(false),[detailError,setDetailError]=useState('');
  const [busy,setBusy]=useState(false),[commandError,setCommandError]=useState(''),[drafts,setDrafts]=useState({}),[pending,setPending]=useState(null);
  const [accessRevoked,setAccessRevoked]=useState(false),[remoteDetail,setRemoteDetail]=useState(null);
  const [itemDraft,setItemDraft]=useState(false),[itemDraftReset,setItemDraftReset]=useState(0);
  const generation=useRef(0),detailGeneration=useRef(0),syncGeneration=useRef(0),commandLock=useRef(false),accessLost=useRef(false);
  const current=useRef({detailId,detail,drafts,pending,detailLoading,itemDraft});
  useLayoutEffect(()=>{current.current={detailId,detail,drafts,pending,detailLoading,itemDraft};},[detailId,detail,drafts,pending,detailLoading,itemDraft]);
  const hasLocalWork=Boolean(Object.keys(drafts).length||pending||itemDraft);
  const canLeave=useCallback(nextId=>{
    if(nextId!==undefined&&(nextId||null)===detailId)return true;
    if(commandLock.current)return false;
    return !hasLocalWork||window.confirm('Leave this task and discard local edits or an unconfirmed command?');
  },[detailId,hasLocalWork]);
  useImperativeHandle(leaveGuardRef,()=>({canLeave}),[canLeave]);
  useEffect(()=>{
    const preventUnload=event=>{
      if(!commandLock.current&&!hasLocalWork)return;
      event.preventDefault();event.returnValue='';
    };
    window.addEventListener('beforeunload',preventUnload);
    return()=>window.removeEventListener('beforeunload',preventUnload);
  },[hasLocalWork]);

  function clearPrivate(failure) {
    // Fence every outstanding list, detail, download and sync response before
    // clearing private data. Local unsaved data must not outlive known denial.
    generation.current++;detailGeneration.current++;syncGeneration.current++;
    accessLost.current=true;setAccessRevoked(true);
    setItems([]);setTotal(0);setDetail(null);setDrafts({});setItemDraft(false);setPending(null);setRemoteDetail(null);
    setCommandError('');setLoading(false);setDetailLoading(false);
    const message=failure?.message||'This task is no longer available under your current access.';
    setError(message);setDetailError(message);
  }
  async function load(p=1,{silent=false}={}) {
    if(accessLost.current)return;
    const g=++generation.current;if(!silent)setLoading(true);setError('');
    try {
      const r=await tasksApi.employeeWorkspaceTasks(p,25);
      if(g!==generation.current||accessLost.current)return;
      setItems(r.data.tasks);setPage(p);setTotal(r.data.pagination.total);
      if(r.data.reviewEnabled!==undefined)setReviewSyncEnabled(Boolean(r.data.reviewEnabled));
    } catch(e) {
      if(g!==generation.current)return;
      if([401,403,404].includes(e.status))clearPrivate(e);
      else {setItems([]);setTotal(0);setError(e.message);}
    } finally {if(g===generation.current)setLoading(false);}
  }
  useEffect(()=>{
    let active=true;setAvailability('checking');
    tasksApi.employeeWorkspaceStatus().then(r=>{
      if(!active)return;
      if(r.data.enabled){accessLost.current=false;setAccessRevoked(false);setEnabled(true);setReviewSyncEnabled(Boolean(r.data.reviewEnabled));setAvailability('enabled');load(1);}
      else{setEnabled(false);setReviewSyncEnabled(false);setAvailability('disabled');}
    }).catch(e=>{if(active){setEnabled(false);setReviewSyncEnabled(false);setAvailability([401,403].includes(e.status)?'denied':'unavailable');}});
    return()=>{active=false;generation.current++;detailGeneration.current++;syncGeneration.current++;};
  },[statusAttempt]);
  async function open(id,refresh=false) {
    if(accessLost.current)return;
    const g=++detailGeneration.current;syncGeneration.current++;
    setDetailId(id);setDetailLoading(true);setDetailError('');setRemoteDetail(null);
    if(!refresh){setDetail(null);setDrafts({});setItemDraft(false);setPending(null);setCommandError('');}
    try {
      const r=await tasksApi.employeeWorkspaceTask(id);
      if(g===detailGeneration.current&&!accessLost.current)setDetail(r.data);
    } catch(e) {
      if(g!==detailGeneration.current)return;
      if([401,403,404].includes(e.status))clearPrivate(e);
      else {setDetail(null);setDetailError(e.message);}
    } finally {if(g===detailGeneration.current)setDetailLoading(false);}
  }
  async function reconcile({events,reconcile:full}) {
    if(accessLost.current)return;
    await load(page,{silent:true});
    const snapshot=current.current;
    if(accessLost.current||!snapshot.detailId||snapshot.detailLoading||commandLock.current)return;
    if(!full&&!events.some(event=>event.taskId===snapshot.detailId))return;
    const id=snapshot.detailId,g=detailGeneration.current,s=++syncGeneration.current;
    try {
      const r=await tasksApi.employeeWorkspaceTask(id);
      if(accessLost.current||g!==detailGeneration.current||s!==syncGeneration.current||commandLock.current||current.current.detailId!==id)return;
      const latest=current.current;
      if(Number(r.data.task.revision)<Number(latest.detail?.task.revision||0))return;
      if((Object.keys(latest.drafts).length||latest.pending||latest.itemDraft)&&r.data.task.revision!==latest.detail?.task.revision){
        // Keep the exact pending command or local inputs against their original
        // revision until the employee explicitly resolves the conflict.
        setRemoteDetail(r.data);
      } else {setDetail(r.data);setRemoteDetail(null);setDetailError('');}
    } catch(e) {
      if(g!==detailGeneration.current||s!==syncGeneration.current)return;
      if([401,403,404].includes(e.status))clearPrivate(e);
      else setError('The latest task state could not be loaded. Your local work is retained.');
    }
  }
  const sync=useTaskReviewSync({enabled:enabled&&!accessRevoked&&(reviewSyncEnabled||detail?.review?.enabled===true),mode:'employee',taskId:detailId,onInvalidate:reconcile,onAccessLost:clearPrivate});

  function applySelection(id) {
    const next=id||null;
    if(next===detailId)return;
    if(!canLeave(next)){onSelectedTaskChange?.(detailId,{replace:true});return;}
    if(next){open(next);return;}
    detailGeneration.current++;syncGeneration.current++;
    setDetailId(null);setDetail(null);setDrafts({});setItemDraft(false);setPending(null);setRemoteDetail(null);setCommandError('');setDetailError('');setDetailLoading(false);
  }
  const selectionRef=useRef(applySelection);
  useLayoutEffect(()=>{selectionRef.current=applySelection;});
  useEffect(()=>{if(enabled&&selectedTaskId!==undefined)selectionRef.current(selectedTaskId);},[enabled,selectedTaskId]);
  function select(id){if(onSelectedTaskChange)onSelectedTaskChange(id);else applySelection(id);}
  function close(){select(null);}
  function changeDraft(id,value){setDrafts(old=>({...old,[id]:value}));}
  function retryAccess() {
    accessLost.current=false;setAccessRevoked(false);
    load(page);if(detailId)open(detailId,true);
  }
  function refreshDetail() {
    if(commandLock.current||pending)return;
    if((Object.keys(drafts).length||itemDraft)&&!window.confirm('Load the latest task and discard unsaved inputs?'))return;
    setDrafts({});setItemDraft(false);setItemDraftReset(value=>value+1);setRemoteDetail(null);setCommandError('');
    if(accessLost.current)retryAccess();else open(detailId,true);
  }
  async function send(body) {
    if(commandLock.current||!detailId||accessLost.current)return false;
    commandLock.current=true;syncGeneration.current++;setBusy(true);setCommandError('');
    const id=detailId,g=detailGeneration.current;
    try {
      const r=await tasksApi.employeeWorkspaceCommand(id,body);
      if(g!==detailGeneration.current||accessLost.current)return false;
      setPending(null);setRemoteDetail(null);
      const reopened=new Set(r.data.reopened||[]);
      const affected=new Set((detail?.plan.phases||[]).flatMap(p=>p.activities).filter(a=>reopened.has(a.key)).map(a=>a.activityId));
      if(body.activityId)affected.add(body.activityId);
      setDrafts(old=>Object.fromEntries(Object.entries(old).filter(([key])=>!affected.has(key))));
      await open(id,true);await load(page);return !accessLost.current;
    } catch(e) {
      if(g!==detailGeneration.current)return false;
      if([401,403,404].includes(e.status))clearPrivate(e);
      else if(!e.status||e.status>=500){setPending(body);setCommandError('Command outcome is unconfirmed. Retry the identical request safely before making another edit. '+errorText(e));}
      else{setPending(null);setCommandError(errorText(e));}
      return false;
    } finally {commandLock.current=false;setBusy(false);}
  }
  function onCommand(command,a,extra={}) {
    if(!detail||pending||remoteDetail||accessLost.current)return false;
    return send({requestId:requestId(),expectedRevision:detail.task.revision,command,...(a?{activityId:a.activityId,activityRevision:a.revision}:{}),...extra});
  }
  async function onDownload(e) {
    const g=detailGeneration.current,id=detailId;
    try {
      const blob=await tasksApi.employeeWorkspaceEvidence(id,e.id);
      if(g!==detailGeneration.current||accessLost.current)return;
      const url=URL.createObjectURL(blob),anchor=document.createElement('a');
      anchor.href=url;anchor.download=e.name;anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch(err) {
      if(g!==detailGeneration.current)return;
      if([401,403,404].includes(err.status))clearPrivate(err);else setCommandError(err.message);
    }
  }
  if(!enabled)return standalone?<Card title="Assigned tasks" size="small">{availability==='checking'?<Spin/>:<Alert showIcon type={availability==='unavailable'?'error':'info'} message={availability==='disabled'?'Template workflows are not available in this environment':availability==='denied'?'Your current authorization does not permit task execution':'Workspace status could not be verified'} description="Use Existing tasks in My Day to continue work already assigned through the earlier workflow." action={<Button onClick={()=>setStatusAttempt(value=>value+1)}>Retry</Button>}/>}</Card>:null;
  return <Card className="tasks-employee-workspace" title="Assigned template workflows" size="small" style={{marginBottom:16}} extra={<Space wrap><Tag>Staging only</Tag><Button size="small" icon={<ReloadOutlined/>} onClick={()=>accessRevoked?retryAccess():load(page)} loading={loading}>Refresh</Button></Space>}>
    <Text type="secondary">Only tasks in your currently authorized complete portfolio are shown. Drafts are not released work.</Text>
    {error&&<Alert showIcon type="error" message={error} style={{marginTop:12}}/>}
    {sync.error&&!accessRevoked&&<Alert showIcon type="warning" message={sync.error} action={<Button size="small" onClick={sync.syncNow}>Retry updates</Button>} style={{marginTop:12}}/>}
    <Spin spinning={loading}>
      {!items.length?<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={error?'Assigned tasks are unavailable':'No assigned template workflows'}/>:<div className="tasks-employee-list">{items.map(t=><Button className="tasks-employee-list__item" block key={t.id} onClick={()=>select(t.id)} style={{height:'auto',whiteSpace:'normal',textAlign:'left',marginTop:8}}><Space wrap><Text strong>{t.title}</Text><Tag>{t.status}</Tag><Text type="secondary">{t.portfolioCount} portfolios</Text>{['REWORK','REJECTED'].includes(t.status)&&<Text type="warning">Review feedback needs your attention</Text>}</Space></Button>)}</div>}
      {total>25&&<Pagination simple current={page} pageSize={25} total={total} onChange={load} style={{marginTop:12}}/>}
    </Spin>
    <Drawer rootClassName="tasks-workspace-drawer" title="Assigned task workspace" width={detail?.plan?.viewKey==='BUY_BOX_V1'?'min(1440px, 100vw)':'min(960px, 100vw)'} open={Boolean(detailId)} onClose={close} maskClosable={!busy} extra={<Space wrap>
      {(Object.keys(drafts).length>0||itemDraft)&&<Button size="small" disabled={busy||Boolean(pending)} onClick={()=>{if(window.confirm('Discard unsaved inputs?')){setDrafts({});setItemDraft(false);setItemDraftReset(value=>value+1);if(remoteDetail){setDetail(remoteDetail);setRemoteDetail(null);}}}}>Discard edits</Button>}
      <Button size="small" icon={<ReloadOutlined/>} disabled={busy||Boolean(pending)} onClick={refreshDetail}>Refresh</Button>
    </Space>}>
      {commandError&&<Alert showIcon type="error" message={<span style={{whiteSpace:'pre-line'}}>{commandError}</span>} style={{marginBottom:12}} action={pending?<Button disabled={busy} onClick={()=>send(pending)}>Retry command</Button>:undefined}/>}
      {remoteDetail&&<Alert type="warning" showIcon message="This task has a newer update" description={pending?'Your unconfirmed command is retained. Retry that exact command before making another edit.':'Your unsaved inputs are retained. Load the latest task to review the change before continuing.'} action={!pending?<Button disabled={busy} onClick={refreshDetail}>Load latest task</Button>:undefined} style={{marginBottom:12}}/>}
      {detailError?<Alert type="error" showIcon message={detailError} action={<Button onClick={()=>accessRevoked?retryAccess():open(detailId,true)}>Retry</Button>}/>:detail?<Spin spinning={detailLoading}><WorkspaceDetail key={detail.task.id} detail={detail} busy={busy||detailLoading||Boolean(pending)||Boolean(remoteDetail)} drafts={drafts} changeDraft={changeDraft} onCommand={onCommand} onDownload={onDownload} onAccessLost={clearPrivate} onItemDraftChange={setItemDraft} itemDraftReset={itemDraftReset} itemDraft={itemDraft}/></Spin>:detailLoading?<Spin/>:<Empty/>}
    </Drawer>
  </Card>;
}
