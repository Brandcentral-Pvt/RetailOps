import React,{useCallback,useEffect,useImperativeHandle,useLayoutEffect,useState,useRef} from 'react';
import {Alert,Button,Card,Checkbox,Col,Collapse,Drawer,Empty,Form,Input,InputNumber,Pagination,Popconfirm,Progress,Row,Select,Space,Spin,Steps,Tag,Typography} from 'antd';
import {ReloadOutlined,DownloadOutlined,SaveOutlined,CheckOutlined} from '@ant-design/icons';
import tasksApi from '../services/tasksApi';
import ReplacementBuyBoxWorkspace from './ReplacementBuyBoxWorkspace';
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
function WorkspaceDetail({detail,busy,drafts,changeDraft,onCommand,onDownload}){
  const p=detail.plan.progress,status=detail.task.status,active=detail.executionEnabled&&status==='IN_PROGRESS';
  const isBbx=detail.plan.viewKey==='BUY_BOX_V1';
  const [bbxReady,setBbxReady]=useState(false);
  const ready=p.readyForSubmission&&(!isBbx||bbxReady);
  const renderPhase=phase=>phase.activities.map(a=><StepCard key={a.activityId} activity={a} editable={active} busy={busy} draft={drafts[a.activityId]} setDraft={value=>changeDraft(a.activityId,value)}
    evidence={detail.evidence.filter(e=>e.activityId===a.activityId)} onCommand={onCommand} onDownload={onDownload}/>);
  return <Space direction="vertical" size="middle" style={{width:'100%'}}>
    <Alert showIcon type={status==='SUBMITTED'?'success':'info'} message={status==='SUBMITTED'?'Submission sealed':detail.executionEnabled?'Staging execution only':'Read-only workspace'}
      description={status==='SUBMITTED'?'Your activity snapshot is recorded. This is employee submission, not approval or verified marketplace recovery.':detail.executionEnabled?'This test task is isolated from production. Save and complete are separate actions.':'Execution is disabled by the server.'}/>
    <Card size="small" title={detail.task.title} extra={<Tag>{status}</Tag>}>
      <Text>{detail.task.description}</Text><div style={{marginTop:12}}><Tag>Template v{detail.plan.definitionVersion}</Tag><Tag>{detail.portfolioCount} portfolios</Tag><Tag>{detail.plan.viewKey}</Tag><Tag>Revision {detail.task.revision}</Tag></div>
      <Progress percent={p.percent}/><Row gutter={[8,8]}>{[['Required',p.required],['Completed',p.completed],['Skipped',p.skipped],['Waiting',p.waiting]].map(([label,value])=><Col key={label} span={12} sm={6}><Text type="secondary">{label}</Text><Title level={4}>{value}</Title></Col>)}</Row>
      {detail.executionEnabled&&status==='ASSIGNED'&&<Button type="primary" disabled={busy} onClick={()=>onCommand('ACCEPT')}>Accept task</Button>}
      {detail.executionEnabled&&status==='ACCEPTED'&&<Button type="primary" disabled={busy} onClick={()=>onCommand('START')}>Start work</Button>}
      {detail.submission&&<div><Text strong>Submission receipt: </Text><Text code>{detail.submission.id}</Text></div>}
    </Card>
    {isBbx&&<ReplacementBuyBoxWorkspace detail={detail} busy={busy} onCommand={onCommand} onReady={setBbxReady}/>}
    {detail.plan.viewKey==='GUIDED_V1'?<>
      <Steps size="small" direction="vertical" items={detail.plan.phases.map(x=>({title:x.title,status:x.ready?'finish':'wait'}))}/>
      {detail.plan.phases.map(phase=><Card size="small" key={phase.key} title={phase.title} extra={<Tag>{phase.ready?'Ready':'Pending'}</Tag>}>{renderPhase(phase)}</Card>)}
    </>:<Collapse defaultActiveKey={detail.plan.phases.slice(0,1).map(p=>p.key)} items={detail.plan.phases.map(phase=>({key:phase.key,label:phase.title,extra:<Tag>{phase.ready?'Ready':'Pending'}</Tag>,children:renderPhase(phase)}))}/>}
    {active&&<Card size="small" title="Submit work">
      <Text type="secondary">{ready?'All required activities are ready. Submission will lock the employee work snapshot.':'Finish all required visible activities, resolve waiting steps, attach required evidence, and record any pending Buy Box actions.'}</Text>
      {Object.keys(drafts).length>0&&<div><Text type="warning">Save or discard unsaved inputs before submitting.</Text></div>}
      <div style={{marginTop:12}}><Popconfirm title="Submit this immutable work snapshot?" onConfirm={()=>onCommand('SUBMIT')} disabled={busy||!ready||Object.keys(drafts).length>0}><Button type="primary" disabled={busy||!ready||Object.keys(drafts).length>0}>Submit for review</Button></Popconfirm></div>
    </Card>}
  </Space>;
}
export default function ReplacementEmployeeWorkspace({standalone=false,selectedTaskId,onSelectedTaskChange,leaveGuardRef}){
  const [availability,setAvailability]=useState('checking');
  const [statusAttempt,setStatusAttempt]=useState(0);
  const [enabled,setEnabled]=useState(false),[items,setItems]=useState([]),[page,setPage]=useState(1),[total,setTotal]=useState(0),[error,setError]=useState(''),[loading,setLoading]=useState(false);
  const [detail,setDetail]=useState(null),[detailId,setDetailId]=useState(null),[detailLoading,setDetailLoading]=useState(false),[detailError,setDetailError]=useState('');
  const [busy,setBusy]=useState(false),[commandError,setCommandError]=useState(''),[drafts,setDrafts]=useState({}),[pending,setPending]=useState(null);
  const generation=useRef(0),detailGeneration=useRef(0),commandLock=useRef(false);
  const hasLocalWork=Boolean(Object.keys(drafts).length||pending);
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
  async function load(p=1){
    const g=++generation.current;setLoading(true);setError('');
    try{const r=await tasksApi.employeeWorkspaceTasks(p,25);if(g!==generation.current)return;setItems(r.data.tasks);setPage(p);setTotal(r.data.pagination.total);}
    catch(e){if(g===generation.current){setItems([]);setTotal(0);setError(e.message);}}
    finally{if(g===generation.current)setLoading(false);}
  }
  useEffect(()=>{let active=true;setAvailability('checking');tasksApi.employeeWorkspaceStatus().then(r=>{if(!active)return;if(r.data.enabled){setEnabled(true);setAvailability('enabled');load(1);}else{setEnabled(false);setAvailability('disabled');}}).catch(e=>{if(active){setEnabled(false);setAvailability(e.status===403?'denied':'unavailable');}});return()=>{active=false;generation.current++;detailGeneration.current++;};},[statusAttempt]);
  async function open(id,refresh=false){
    const g=++detailGeneration.current;setDetailId(id);setDetailLoading(true);setDetailError('');
    if(!refresh){setDetail(null);setDrafts({});setPending(null);setCommandError('');}
    try{const r=await tasksApi.employeeWorkspaceTask(id);if(g===detailGeneration.current)setDetail(r.data);}
    catch(e){if(g===detailGeneration.current){setDetail(null);setDetailError(e.message);if(e.status===403||e.status===404){setDrafts({});setPending(null);load(page);}}}
    finally{if(g===detailGeneration.current)setDetailLoading(false);}
  }
  function applySelection(id){
    const next=id||null;
    if(next===detailId)return;
    // URL changes, including Back/Forward, must honor the same edit and
    // in-flight command guards as the drawer's Close action.
    if(!canLeave(next)){
      onSelectedTaskChange?.(detailId,{replace:true});
      return;
    }
    if(next){open(next);return;}
    detailGeneration.current++;setDetailId(null);setDetail(null);setDrafts({});setPending(null);setCommandError('');setDetailError('');setDetailLoading(false);
  }
  const selectionRef=useRef(applySelection);
  useLayoutEffect(()=>{selectionRef.current=applySelection;});
  useEffect(()=>{
    if(enabled&&selectedTaskId!==undefined)selectionRef.current(selectedTaskId);
  },[enabled,selectedTaskId]);
  function select(id){if(onSelectedTaskChange)onSelectedTaskChange(id);else applySelection(id);}
  function close(){select(null);}
  function changeDraft(id,value){setDrafts(old=>({...old,[id]:value}));}
  async function send(body){
    if(commandLock.current||!detailId)return false;
    commandLock.current=true;setBusy(true);setCommandError('');
    const id=detailId,g=detailGeneration.current;
    try{
      const r=await tasksApi.employeeWorkspaceCommand(id,body);
      if(g!==detailGeneration.current)return;
      setPending(null);
      // Preserve other unsaved local inputs; invalidate changed branch inputs.
      const reopened=new Set(r.data.reopened||[]);
      const affected=new Set((detail?.plan.phases||[]).flatMap(p=>p.activities).filter(a=>reopened.has(a.key)).map(a=>a.activityId));
      if(body.activityId)affected.add(body.activityId);
      setDrafts(old=>Object.fromEntries(Object.entries(old).filter(([key])=>!affected.has(key))));
      await open(id,true);await load(page);return true;
    }catch(e){
      if(g!==detailGeneration.current)return;
      if(e.status===403||e.status===404){setDetail(null);setDrafts({});setPending(null);setDetailError(e.message);load(page);}
      else if(!e.status||e.status>=500){setPending(body);setCommandError('Command outcome is unconfirmed. Retry the identical request safely before making another edit. '+errorText(e));}
      else{setPending(null);setCommandError(errorText(e));}
      return false;
    }finally{commandLock.current=false;setBusy(false);}
  }
  function onCommand(command,a,extra={}){
    if(!detail||pending)return;
    return send({requestId:requestId(),expectedRevision:detail.task.revision,command,...(a?{activityId:a.activityId,activityRevision:a.revision}:{}),...extra});
  }
  async function onDownload(e){
    try{const blob=await tasksApi.employeeWorkspaceEvidence(detailId,e.id);const url=URL.createObjectURL(blob);const anchor=document.createElement('a');anchor.href=url;anchor.download=e.name;anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
    catch(err){setCommandError(err.message);if(err.status===403){setDetail(null);setDrafts({});setPending(null);setDetailError(err.message);load(page);}}
  }
  if(!enabled)return standalone?<Card title="Assigned tasks" size="small">{availability==='checking'?<Spin/>:<Alert showIcon type={availability==='unavailable'?'error':'info'} message={availability==='disabled'?'Template workflows are not available in this environment':availability==='denied'?'Your current authorization does not permit task execution':'Workspace status could not be verified'} description="Use Existing tasks in My Day to continue work already assigned through the earlier workflow." action={<Button onClick={()=>setStatusAttempt(value=>value+1)}>Retry</Button>}/>}</Card>:null;
  return <Card className="tasks-employee-workspace" title="Assigned template workflows" size="small" style={{marginBottom:16}} extra={<Space><Tag>Staging only</Tag><Button size="small" icon={<ReloadOutlined/>} onClick={()=>load(page)} loading={loading}>Refresh</Button></Space>}>
    <Text type="secondary">Only tasks in your currently authorized complete portfolio are shown. Drafts are not released work.</Text>
    {error&&<Alert showIcon type="error" message={error} style={{marginTop:12}}/>}
    <Spin spinning={loading}>
      {!items.length?<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No assigned template workflows"/>:items.map(t=><Button block key={t.id} onClick={()=>select(t.id)} style={{height:'auto',whiteSpace:'normal',textAlign:'left',marginTop:8}}><Space wrap><Text strong>{t.title}</Text><Tag>{t.status}</Tag><Tag>{t.portfolioCount} portfolios</Tag></Space></Button>)}
      {total>25&&<Pagination simple current={page} pageSize={25} total={total} onChange={load} style={{marginTop:12}}/>}
    </Spin>
    <Drawer title="Assigned task workspace" width={detail?.plan?.viewKey==='BUY_BOX_V1'?'min(1440px, 100vw)':'min(960px, 100vw)'} open={Boolean(detailId)} onClose={close} maskClosable={!busy} extra={<Space>
      {Object.keys(drafts).length>0&&<Button size="small" disabled={busy||Boolean(pending)} onClick={()=>{if(window.confirm('Discard unsaved activity inputs?'))setDrafts({});}}>Discard edits</Button>}
      <Button size="small" icon={<ReloadOutlined/>} disabled={busy||Boolean(pending)} onClick={()=>open(detailId,true)}>Refresh</Button>
    </Space>}>
      {commandError&&<Alert showIcon type="error" message={<span style={{whiteSpace:'pre-line'}}>{commandError}</span>} style={{marginBottom:12}} action={pending?<Button disabled={busy} onClick={()=>send(pending)}>Retry command</Button>:undefined}/>}
      {detailError?<Alert type="error" showIcon message={detailError} action={<Button onClick={()=>open(detailId,true)}>Retry</Button>}/>:detail?<Spin spinning={detailLoading}><WorkspaceDetail key={detail.task.id} detail={detail} busy={busy||detailLoading||Boolean(pending)} drafts={drafts} changeDraft={changeDraft} onCommand={onCommand} onDownload={onDownload}/></Spin>:detailLoading?<Spin/>:<Empty/>}
    </Drawer>
  </Card>;
}
