import {TaskDetailEntry} from '../components/TaskDetailModal';
import {useTaskDetail,useTaskDetailLock} from '../components/taskDetailContext';
import {cleanTasksWorkspace} from '../utils/cleanWorkspace';
import React, {useCallback,useEffect,useState} from 'react';
import {Alert,Button,Empty,Input,Select,Spin,Tag,Typography} from 'antd';
import {TaskTable as Table,TaskDrawer as Drawer,TaskCard as Card,TaskSellerSelect,mergeTaskSellers} from '../components/TaskWorkspaceUi';
import {useAuth} from '../../../contexts/AuthContext';
import {useNavigate,useSearchParams} from 'react-router-dom';
import {ArrowLeft,CheckCircle2,ClipboardList,RefreshCw,ShieldCheck,AlertTriangle,Search,Settings2} from 'lucide-react';
import tasksApi from '../services/tasksApi';
import './r5BuyBox.css';

const {TextArea}=Input;
const CONTEXT='CREATORS_DEFAULT_IN';
const CAUSES=['UNKNOWN','INVENTORY','PRICE','LISTING','ELIGIBILITY','FULFILLMENT','OTHER'];
const LEVELS=['SUSPECTED','OBSERVED_CONDITION'];
const ACTIONS=['INVESTIGATING','ACTION_TAKEN','WAITING_SELLER','WAITING_MANAGER'];
const exactId=()=>crypto?.randomUUID?.().replace(/-/g,'').slice(0,24)
  || 'request_'+Date.now()+'_'+Math.random().toString(36).slice(2);
const isRevoked=e=>[401,403].includes(e?.status);
const uncertain=e=>!e?.status||e.status>=500;
const options=values=>values.map(value=>({value,label:value.replaceAll('_',' ')}));
const date=value=>value?new Date(value).toLocaleString():'Not available';
const toUtc=value=>{const d=new Date(value);return Number.isFinite(d.valueOf())?d.toISOString():null;};
const emptyAction={reason:'UNKNOWN',evidenceLevel:'SUSPECTED',disposition:'INVESTIGATING',note:'',caseReference:''};
function useCommands({onDone,onDenied}={}){
  const [pending,setPending]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(null);
 const taskDetail=useTaskDetail();useTaskDetailLock(busy||Boolean(pending));
  const send=async(name,input,handler)=>{
    if(busy)return;
    const body=pending?.name===name?pending.body:{requestId:exactId(),...input};
    setPending({name,body});setError(null);setBusy(true);
    try{
      const value=await handler(body);
      setPending(null);
      await onDone?.(value?.data);taskDetail?.changed();
    }catch(err){
      if(isRevoked(err)){setPending(null);onDenied?.();}
      else if(uncertain(err))setError('The server result is uncertain. Retry the exact same command.');
      else{setPending(null);setError(err.message);}
    }finally{setBusy(false);}
  };
  return {send,pending,busy,error};
}
function CommandNotice({commands,onRetry}){
  return <>{commands.error&&<Alert type="error" showIcon message={commands.error}
    action={commands.pending&&<Button size="small" onClick={onRetry}>Retry same command</Button>}
    style={{marginBottom:12}}/>}
    {commands.pending&&<p className="r5-muted">A command is awaiting a definite result. Do not issue another request until it is resolved.</p>}</>;
}
function StatePill({state}){
  const color=state==='VERIFIED'||state==='RECOVERED'?'green':
    state==='ESCALATED'||state==='LOST'?'orange':
    state==='SUBMITTED'||state==='PENDING'?'blue':'default';
  return <Tag color={color}>{String(state||'UNKNOWN').replaceAll('_',' ')}</Tag>;
}
function ItemPanel({record,detail,onClose,onChange,onDenied,canExecute}){
  const [history,setHistory]=useState(null),[error,setError]=useState(null);
  const [form,setForm]=useState(emptyAction);
  const commands=useCommands({onDenied,onDone:async()=>{setForm(emptyAction);await onChange?.();onClose?.();}});
  useEffect(()=>{
    if(!record||!detail)return undefined;
    let current=true;setHistory(null);setError(null);
    tasksApi.r5ItemHistory(detail.task.id,record.id).then(r=>{if(current)setHistory(r.data);})
      .catch(e=>{if(!current)return;if(isRevoked(e))onDenied();else setError(e.message);});
    return()=>{current=false;};
  },[record?.id,detail?.task?.id,onDenied]);
  if(!record)return null;
  const set=(key,value)=>setForm(old=>({...old,[key]:value}));
  const execute=()=>commands.send('action',{
      expectedRevision:detail.task.revision,
      item:{itemId:record.id,reason:form.reason,evidenceLevel:form.evidenceLevel,
        disposition:form.disposition,note:form.note,caseReference:form.caseReference||null}},
    body=>tasksApi.r5Action(detail.task.id,body));
  const enabled=canExecute&&detail.task.status==='IN_PROGRESS'&&record.outcome==='OPEN';
  return <Drawer locked={Boolean(commands.busy||commands.pending)} title={<span>ASIN {record.asin}</span>} open={Boolean(record)}
    width={Math.min(650,typeof window!=='undefined'?window.innerWidth-16:650)}
    onClose={onClose} destroyOnHidden>
    <div className="r5-detail">
      <p className="r5-muted">Seller {record.sellerId} | {record.marketplace} | Catalog {record.catalogId}</p>
      <div className="r5-detail-pair"><span>Item outcome</span><StatePill state={record.outcome}/></div>
      <div className="r5-detail-pair"><span>Verification job</span><StatePill state={record.verificationState||'NOT_SUBMITTED'}/></div>
      <div className="r5-detail-pair"><span>Opening observation</span><strong>{record.baselineObservationId?'Candidate recorded':'No confirmed baseline'}</strong></div>
      <Alert type="warning" showIcon message="An observation receipt does not prove a recovered Featured Offer"
        description="Only exact, fresh, timestamped provider proof matching this seller and merchant mapping can verify recovery. Support-case IDs are recorded as references, not proof that the platform confirmed a root cause."
        style={{margin:'16px 0'}}/>
      {error&&<Alert type="error" message={error}/>}
      {enabled&&<section className="r5-section"><h3>Record a diagnosis and action</h3>
        <div className="r5-form-grid">
          <label className="r5-field"><span>Suspected cause</span>
            <Select value={form.reason} options={options(CAUSES)} onChange={v=>set('reason',v)} /></label>
          <label className="r5-field"><span>Evidence confidence</span>
            <Select value={form.evidenceLevel} options={options(LEVELS)} onChange={v=>set('evidenceLevel',v)}/></label>
          <label className="r5-field"><span>Action disposition</span>
            <Select value={form.disposition} options={options(ACTIONS)} onChange={v=>set('disposition',v)}/></label>
          <label className="r5-field"><span>External case reference (if applicable)</span>
            <Input maxLength={180} value={form.caseReference} onChange={e=>set('caseReference',e.target.value)}
              placeholder="Only enter a real support case ID"/></label>
          <label className="r5-field r5-field--full"><span>Action, investigation or blocking dependency</span>
            <TextArea rows={4} maxLength={2000} value={form.note}
              placeholder="State what was observed, what you did and the next follow-up"
              onChange={e=>set('note',e.target.value)}/></label>
        </div>
        <CommandNotice commands={commands} onRetry={execute}/>
        <Button type="primary" loading={commands.busy} disabled={commands.pending||form.note.trim().length<5
          ||(form.evidenceLevel==='EXTERNALLY_CONFIRMED'&&!form.caseReference.trim())}
          onClick={execute}>Save item action</Button>
      </section>}
      <section className="r5-section"><h3>Evidence and action history</h3>
        {history?<><div className="r5-history-item"><strong>Opening observation</strong>
          <p>{history.opening?.id?history.opening.diagnostic||'Unverified candidate':
            'No attributable opening observation'} </p><small>{date(history.opening?.observedAtUtc)}</small></div>
          {history.actions?.map(a=><div className="r5-history-item" key={a.id}>
            <strong>{a.suspectedCause} | {a.disposition}</strong><p>{a.note}</p><small>{date(a.createdAtUtc)} | {a.evidenceLevel}</small></div>)}
          {history.attempts?.map(a=><div className="r5-history-item" key={a.id}>
            <strong>System verification {a.attemptNumber} | {a.decision}</strong>
            <p>{a.diagnostic}</p><small>{date(a.checkedAtUtc)} {a.proofId?'| Trusted provider proof':''}</small></div>)}
          {!history.actions?.length&&!history.attempts?.length&&<Empty description="No actions or verification attempts yet" />}</>:
          <Spin/>}
      </section>
    </div>
  </Drawer>;
}
function Summary({summary,businessOutcome}){
  const cards=[['Pinned ASINs',summary?.total||0],['Open',summary?.openItems||0],
    ['Verified recovery',summary?.verified||0],['Escalated',summary?.escalated||0]];
  return <><div className="r5-kpi-grid">{cards.map(([name,value])=><div className="r5-kpi" key={name}>
    <span>{name}</span><strong>{value}</strong></div>)}</div>
    <p className="r5-muted">Business outcome: <b>{businessOutcome?.replaceAll('_',' ')||'UNKNOWN'}</b>.
      Human acceptance never changes the verified recovery count.</p></>;
}
function RawBuyBoxTaskFrame({id,mode,onBack,onDenied}){
  const [detail,setDetail]=useState(null),[loading,setLoading]=useState(true);
  const [error,setError]=useState(null),[selected,setSelected]=useState(null);
  const [outcome,setOutcome]=useState(''),[seller,setSeller]=useState(''),[page,setPage]=useState(1);
  const [feedback,setFeedback]=useState('');
  const commands=useCommands({onDenied,onDone:async()=>{await load();setSelected(null);}});
  const load=useCallback(async()=>{
    setLoading(true);
    try{
      const r=await tasksApi.r5Task(id,{page,limit:50,outcome,sellerId:seller});
      setDetail(r.data);setError(null);
    }catch(e){if(isRevoked(e)){setDetail(null);onDenied();}else{setError(e.message);}}
    finally{setLoading(false);}
  },[id,page,outcome,seller,onDenied]);
  useEffect(()=>{load();},[load]);
  useEffect(()=>{
    const timer=setInterval(()=>{if(document.visibilityState==='visible')load();},30000);
    return()=>clearInterval(timer);
  },[load]);
  const task=detail?.task,canWork=mode==='employee'&&['ASSIGNED','ACCEPTED','IN_PROGRESS','REWORK'].includes(task?.status);
  const canReview=mode==='review'&&task?.status==='SUBMITTED'&&Boolean(detail?.submitted);
  const taskCommand=action=>commands.send('task:'+action,{expectedRevision:task.revision,action},
    body=>tasksApi.r5Command(id,body));
  const review=decision=>commands.send('review:'+decision,{
      expectedRevision:task.revision,submissionId:detail.submitted.id,decision,feedback:feedback.trim()||null},
    body=>tasksApi.r5Review(id,body));
  const columns=[
    {title:'ASIN',dataIndex:'asin',key:'asin',width:150,fixed:'left',
      render:(v,r)=><Button type="link" className="r5-link" onClick={()=>setSelected(r)}>{v}</Button>},
    {title:'Seller',dataIndex:'sellerId',key:'sellerId',width:155},
    {title:'Brand',dataIndex:'brand',key:'brand',width:145,render:v=>v||'Not provided'},
    {title:'Business outcome',dataIndex:'outcome',key:'outcome',width:145,render:v=><StatePill state={v}/>},
    {title:'Current action',dataIndex:'disposition',key:'disposition',width:175,render:v=>v?.replaceAll('_',' ')||'Needs investigation'},
    {title:'Suspected cause',dataIndex:'suspectedCause',key:'suspectedCause',width:170,render:v=>v||'Unknown'},
    {title:'Verification',dataIndex:'verificationState',key:'verificationState',width:150,
      render:v=><StatePill state={v||'NOT_SCHEDULED'}/>},
    {title:'Attempts',dataIndex:'attemptCount',key:'attemptCount',width:90,render:v=>v||0},
    {title:'Deadline',dataIndex:'verificationDeadline',key:'verificationDeadline',width:185,render:v=>date(v)},
  ];
  return <section className="r5-task-frame" data-testid="r5-task-frame">
    <div className="r5-row r5-row--between"><Button icon={<ArrowLeft size={14}/>} onClick={onBack}>Assignments</Button>
      <Button icon={<RefreshCw size={14}/>} onClick={load} loading={loading}>Refresh</Button></div>
    {error&&<Alert type="error" showIcon message={error} style={{marginTop:12}}/>}
    {loading&&!detail?<div className="r5-centered"><Spin/></div>:detail&&<>
      <div className="r5-headline"><div><span className="r5-eyebrow">DLY-002 | P1 | BUY BOX RECOVERY</span>
        <h2>{task.title}</h2><p>Due {date(task.dueAtUtc)} | Version {task.versionId?.slice(0,9)}</p></div>
        <StatePill state={task.status}/></div>
      <Alert type={task.verificationProviderEnabled?'info':'warning'} showIcon
        message={task.verificationProviderEnabled?'Trusted proof adapter enabled':'Automatic recovery proof is unavailable'}
        description={task.verificationProviderEnabled?
          'Each item still requires a fresh matching trusted Featured Offer observation.' :
          'The current adapter cannot independently verify fresh Featured Offer ownership. Jobs can retry and escalate, but cannot mark recovered without acceptable provider evidence.'}
        style={{marginBottom:16}}/>
      <Summary summary={detail.summary} businessOutcome={detail.businessOutcome}/>
      <div data-task-section="actions" className="r5-row r5-work-actions">
        {canWork&&task.status==='ASSIGNED'&&<Button type="primary" onClick={()=>taskCommand('ACCEPT')}
          disabled={!!commands.pending} loading={commands.busy}>Accept monitoring</Button>}
        {canWork&&task.status==='ACCEPTED'&&<Button type="primary" onClick={()=>taskCommand('START')}
          disabled={!!commands.pending} loading={commands.busy}>Start monitoring</Button>}
        {canWork&&task.status==='REWORK'&&<Button onClick={()=>taskCommand('RESTART_REWORK')}
          disabled={!!commands.pending} loading={commands.busy}>Start corrected investigation</Button>}
        {canWork&&task.status==='IN_PROGRESS'&&<Button type="primary" icon={<ShieldCheck size={14}/>}
          disabled={!!commands.pending} loading={commands.busy}
          onClick={()=>taskCommand('SUBMIT')}>Submit and schedule verification</Button>}
      </div>
      {canReview&&<div className="r5-review-panel"><h3>Independent human work review</h3>
        <p>Approval accepts the employee's investigation. It does not certify Buy Box recovery.</p>
        <TextArea rows={2} maxLength={2000} value={feedback} onChange={e=>setFeedback(e.target.value)}
          placeholder="Required feedback when returning for rework"/>
        <div className="r5-row"><Button type="primary" disabled={!!commands.pending}
          loading={commands.busy} onClick={()=>review('APPROVE_WORK')}>Accept submitted work</Button>
          <Button disabled={!!commands.pending||feedback.trim().length<5} loading={commands.busy}
          onClick={()=>review('RETURN_REWORK')}>Request corrected work</Button></div></div>}
      <CommandNotice commands={commands} onRetry={()=>commands.pending?.name.startsWith('review:')
        ?review(commands.pending.name.slice(7)):taskCommand(commands.pending.name.slice(5))}/>
      <div data-task-section="items" className="r5-row r5-row--between r5-table-head">
        <div><h3>ASIN monitoring and actions</h3><p>Each ASIN retains its exact seller and merchant policy snapshot.</p></div>
        <div className="r5-row"><Select value={seller} onChange={v=>{setPage(1);setSeller(v);}}
          style={{minWidth:170}} options={[{value:'',label:'All assigned sellers'},...detail.sellers.map(s=>({value:s.id,label:s.id}))]}/>
          <Select value={outcome} style={{minWidth:160}} onChange={v=>{setPage(1);setOutcome(v);}}
            options={[{value:'',label:'All business outcomes'},...['OPEN','VERIFIED','ESCALATED','EXCLUDED'].map(v=>({value:v,label:v}))]}/></div>
      </div>
      <div className="r5-table-wrap"><Table size="small" rowKey="id" columns={columns} dataSource={detail.items}
        scroll={{x:1365}} pagination={{pageSize:50,current:page,total:detail.pagination?.total||0,
          showSizeChanger:false,onChange:setPage}}/></div>
      {detail.escalations?.length>0&&<section className="r5-section"><h3>Manager escalation queue</h3>
        {detail.escalations.map(e=><div className="r5-history-item" key={e.id}><b>{e.reason.replaceAll('_',' ')}</b>
          <p>Item {e.itemId} | Responsible reviewer {e.reviewerId||'Current reviewer unavailable'}</p>
          <small>Fallback {e.fallbackQueue} | {date(e.createdAtUtc)}</small></div>)}</section>}
      {detail.reviews?.length>0&&<section className="r5-section"><h3>Human review history</h3>
        {detail.reviews.map(r=><div className="r5-history-item" key={r.id}><b>{r.decision.replaceAll('_',' ')}</b>
          <p>{r.feedback||'No additional note'}</p><small>{date(r.createdAtUtc)}</small></div>)}</section>}
      <ItemPanel record={selected} detail={detail} canExecute={canWork}
        onClose={()=>setSelected(null)} onChange={load} onDenied={onDenied}/>
    </>}
  </section>;
}
function ManagerSetup({onDenied,onOpen}){
  const [versions,setVersions]=useState([]),[users,setUsers]=useState([]),[sellers,setSellers]=useState([]);
  const [work,setWork]=useState([]),[selected,setSelected]=useState(''),[policyState,setPolicyState]=useState(null);
  const [form,setForm]=useState({versionId:'',assigneeId:'',reviewerId:'',sellerIds:[],dueAt:''});
  const [config,setConfig]=useState({
    maxObservationAgeMinutes:'',verificationDelayMinutes:'',retryIntervalMinutes:'',deadlineMinutes:'',
    maxAttempts:'',requiredSuccesses:'',fallbackQueue:''});
  const [mappings,setMappings]=useState({}),[error,setError]=useState(null),[loading,setLoading]=useState(true);
  const [notice,setNotice]=useState(null);
  const refresh=useCallback(async()=>{
    setLoading(true);
    try{
      const [vs,ps,ss,ts]=await Promise.all([
        tasksApi.canonicalVersions({limit:100}),tasksApi.canonicalOptions({limit:100}),
        tasksApi.taskSellerSeed(),tasksApi.r5Tasks('management')]);
      setVersions((vs.data.versions||[]).filter(v=>v.profileKey==='BUY_BOX_RECOVERY'));
      setUsers(ps.data.users||[]);
      const raw=ss.data?.sellers||ss.data?.items||ss.data||[];
      setSellers(Array.isArray(raw)?raw.map(s=>({id:s.Id||s.id,name:s.Name||s.name,marketplace:s.Marketplace||s.marketplace}))
        .filter(s=>String(s.marketplace).toLowerCase()==='amazon.in'):[]);
      setWork(ts.data.tasks||[]);setError(null);
    }catch(e){if(isRevoked(e))onDenied();else setError(e.message);}
    finally{setLoading(false);}
  },[onDenied]);
  useEffect(()=>{refresh();},[refresh]);
  useEffect(()=>{
    if(!selected)return;
    let active=true;setPolicyState(null);
    const v=versions.find(v=>v.id===selected);
    const p=[tasksApi.canonicalVersion(v.templateId,v.id)];
    if(v.status==='PUBLISHED')p.push(fetchPublished(v.id));
    Promise.all(p).then(result=>{
      if(!active)return;
      const reviewerId=result[0].data.definition?.policy?.review?.reviewerId||'';
      setForm(f=>({...f,versionId:selected,reviewerId,assigneeId:'',sellerIds:[]}));
      setPolicyState({definition:result[0].data.definition,
        published:result[1]?.data?.config||null,hash:result[1]?.data?.hash||null});
    }).catch(e=>{if(active){if(isRevoked(e))onDenied();else setError(e.message);}});
    return()=>{active=false;};
  },[selected,versions,onDenied]);
  const fetchPublished=versionId=>fetch(
    `${import.meta.env?.VITE_API_URL||'/api'}/pems/r5/buy-box/templates/${encodeURIComponent(versionId)}/policy`,
    {headers:{Authorization:`Bearer ${localStorage.getItem('authToken')||''}`}}).then(async r=>{
      const j=await r.json();if(!r.ok||j.success===false)throw Object.assign(new Error(j.error||'Policy unavailable'),{status:r.status});
      return j;
    });
  const commands=useCommands({onDenied,onDone:async data=>{
    setNotice('Saved changes. All records remain pinned to their published policy.');
    if(data?.id)onOpen?.(data.id);
    await refresh();
  }});
  const selectedVersion=versions.find(v=>v.id===selected);
  const setConfigValue=(k,v)=>setConfig(c=>({...c,[k]:v}));
  const mappingRows=cleanTasksWorkspace?Object.keys(mappings).map(id=>sellers.find(s=>s.id===id)||{id,name:id}):sellers.filter(s=>mappings[s.id]!==undefined);
  function verification(){
    return {context:CONTEXT,
      ...Object.fromEntries(['maxObservationAgeMinutes','verificationDelayMinutes','retryIntervalMinutes',
        'deadlineMinutes','maxAttempts','requiredSuccesses'].map(k=>[k,Number(config[k])])),
      fallbackQueue:config.fallbackQueue.trim(),
      merchantMappings:mappingRows.map(s=>({sellerId:s.id,merchantIds:
        mappings[s.id].toUpperCase().split(/[\s,]+/).filter(Boolean)}))};
  }
  function publish(){
    commands.send('publish',{expectedRevision:selectedVersion.revision,verification:verification()},
      body=>tasksApi.r5Publish(selected,body));
  }
  function assign(){
    commands.send('assign',{expectedRevision:0,versionId:form.versionId,
        assigneeId:form.assigneeId,reviewerId:form.reviewerId,
        sellerIds:form.sellerIds,dueAtUtc:toUtc(form.dueAt)},tasksApi.r5Assign);
  }
  const eligibleAssignees=policyState?.definition?.policy?.assignment?.assigneeIds||[];
  const allowedSellerIds=new Set((policyState?.published?.merchantMappings||[]).map(x=>x.sellerId));
  return <div className="r5-manager">
    <section className="r5-section"><div className="r5-row r5-row--between">
      <h3>Publish an approved DLY-002 template</h3><Button size="small" icon={<RefreshCw size={14}/>}
        onClick={refresh}>Reload</Button></div>
      <p className="r5-muted">A published Buy Box template requires system-first review, explicit merchant IDs and numeric verification timing. No assumptions are made from the workbook's blank SLA fields.</p>
      {loading?<Spin/>:<label className="r5-field"><span>Canonical DLY-002 draft or published version</span>
        <Select showSearch optionFilterProp="label" value={selected||undefined} onChange={setSelected}
          placeholder="Select a reviewed Buy Box version" options={versions.map(v=>({
            value:v.id,label:`${v.name} v${v.version} (${v.status})`}))}/></label>}
      {selectedVersion&&<><Alert type="info" showIcon message={`Version ${selectedVersion.version}: ${selectedVersion.status}`}
          description={selectedVersion.status==='DRAFT'?
            'Complete all Studio fields and approved identity mappings before publication.':
            'Published policy is immutable. New changes require a new draft version.'} style={{marginBottom:13}}/>
        {selectedVersion.status==='DRAFT'&&<>
          <div className="r5-form-grid">
            {[
              ['maxObservationAgeMinutes','Max trusted observation age, min'],
              ['verificationDelayMinutes','Delay after employee submission, min'],
              ['retryIntervalMinutes','Retry interval, min'],
              ['deadlineMinutes','Verification deadline after submission, min'],
              ['maxAttempts','Maximum provider attempts'],
              ['requiredSuccesses','Consecutive trusted wins required'],
            ].map(([key,label])=><label className="r5-field" key={key}><span>{label}</span>
              <Input type="number" min={1} value={config[key]} placeholder="Required, no default"
                onChange={e=>setConfigValue(key,e.target.value)}/></label>)}
            <label className="r5-field r5-field--full"><span>Authorized fallback queue</span>
              <Input value={config.fallbackQueue} maxLength={50} placeholder="e.g. OPERATIONS_ESCALATION"
                onChange={e=>setConfigValue('fallbackQueue',e.target.value)}/></label>
          </div>
          <div className="r5-mappings"><h4>Exact merchant mappings</h4>
            <p className="r5-muted">Select each seller with a verified uppercase merchant ID. Seller display names are not recovery proof.</p>
            <TaskSellerSelect onDenied={onDenied} aria-label="Verified merchant mapping sellers" maxCount={250} onRecords={rows=>setSellers(old=>mergeTaskSellers(old,rows,s=>({id:s.Id||s.id,name:s.Name||s.name,marketplace:s.Marketplace||s.marketplace})))} mode="multiple" showSearch optionFilterProp="label" value={Object.keys(mappings)}
              placeholder="Choose sellers with verified mappings" className="r5-wide"
              options={sellers.map(s=>({value:s.id,label:`${s.name} (${s.id})`}))}
              onChange={ids=>setMappings(old=>Object.fromEntries(ids.map(id=>[id,old[id]||''])))}/>
            {mappingRows.map(s=><label className="r5-field" key={s.id}>
              <span>{s.name} | {s.id} | Merchant IDs separated by comma</span>
              <Input value={mappings[s.id]} onChange={e=>setMappings(old=>({...old,[s.id]:e.target.value}))}
                placeholder="Exact merchant IDs"/></label>)}
          </div>
          <Button type="primary" loading={commands.busy} disabled={!!commands.pending
            ||!selectedVersion.readiness?.policyComplete||!mappingRows.length}
            onClick={publish}>Publish system-first Buy Box version</Button>
        </>}
      </>}
    </section>
    {selectedVersion?.status==='PUBLISHED'&&<section className="r5-section"><h3>Create an explicit monitoring assignment</h3>
      <p className="r5-muted">Current run admission is manually authorized. Verification jobs start only after employee submission.</p>
      <div className="r5-form-grid">
        <label className="r5-field"><span>Assigned employee</span><Select showSearch optionFilterProp="label"
          placeholder="Choose eligible employee" value={form.assigneeId||undefined}
          options={users.filter(u=>u.canExecute&&eligibleAssignees.includes(u.id))
            .map(u=>({value:u.id,label:u.name}))} onChange={v=>setForm(f=>({...f,assigneeId:v}))}/></label>
        <label className="r5-field"><span>Independent reviewer</span><Select value={form.reviewerId||undefined}
          disabled options={users.filter(u=>u.canReview).map(u=>({value:u.id,label:u.name}))}/></label>
        <label className="r5-field"><span>Due date and time</span><input type="datetime-local" className="r5-input"
          value={form.dueAt} onChange={e=>setForm(f=>({...f,dueAt:e.target.value}))}/></label>
        <label className="r5-field"><span>Merchant-mapped seller scope</span>
          <TaskSellerSelect onDenied={onDenied} aria-label="Assigned seller scope" allowIds={allowedSellerIds} mode="multiple" showSearch optionFilterProp="label" value={form.sellerIds}
            placeholder="Select only pinned mapped sellers"
            options={sellers.filter(s=>allowedSellerIds.has(s.id))
              .map(s=>({value:s.id,label:`${s.name} (${s.id})`}))}
            onChange={v=>setForm(f=>({...f,sellerIds:v}))}/></label>
      </div>
      <Button type="primary" loading={commands.busy} disabled={!!commands.pending||!form.assigneeId||
        !form.reviewerId||!form.sellerIds.length||!form.dueAt} onClick={assign}>Assign monitoring portfolio</Button>
    </section>}
    <CommandNotice commands={commands} onRetry={()=>commands.pending?.name==='publish'?publish():assign()}/>
    {error&&<Alert type="error" showIcon message={error}/>}
    {notice&&<Alert type="success" showIcon message={notice}/>}
    <section className="r5-section"><h3>Assigned monitoring tasks</h3>
      {work.length?<div className="r5-task-list">{work.map(t=><Button block key={t.id}
        onClick={()=>onOpen?.(t.id)}><span>{t.title} | {t.id.slice(0,8)} | {t.status}</span></Button>)}</div>:
        <Empty description="No scoped Buy Box monitoring tasks" image={Empty.PRESENTED_IMAGE_SIMPLE}/>}
    </section>
  </div>;
}
function BuyBoxTaskFrame(props){
 return <TaskDetailEntry taskId={props.id} mode={props.mode} onBack={props.onBack} onDenied={props.onDenied} render={(onBack,onDenied)=><RawBuyBoxTaskFrame {...props} onBack={onBack} onDenied={onDenied}/>}/>;
}
export function TaskDetailWork({taskId,mode,onBack,onDenied,profileKey}){
 return <RawBuyBoxTaskFrame id={taskId} mode={mode==='management'?'manager':mode} onBack={onBack} onDenied={onDenied}/>;
}

export default function BuyBoxR5Page(){
  const {user,hasPermission}=useAuth();
  const navigate=useNavigate(),[params,setParams]=useSearchParams();
  const [state,setState]=useState('loading'),[error,setError]=useState(null);
  const [mode,setMode]=useState(params.get('mode')||'employee');
  const [tasks,setTasks]=useState([]),[selected,setSelected]=useState(params.get('task')||'');
  const [loading,setLoading]=useState(false),[retry,setRetry]=useState(0);
  const actorId=user?.Id||user?.id||user?._id;
  const denied=useCallback(()=>{setTasks([]);setSelected('');setState('denied');setError(null);},[]);
  useEffect(()=>{
    let live=true;setState('loading');
    tasksApi.r5Status().then(r=>{if(live)setState(r.data.enabled?'ready':'disabled');})
      .catch(e=>{if(!live)return;if(isRevoked(e))denied();else{setState('error');setError(e.message);}});
    return()=>{live=false;};
  },[actorId,retry,denied]);
  const refresh=useCallback(async()=>{
    if(state!=='ready'||mode==='manager')return;
    setLoading(true);
    try{
      const result=await tasksApi.r5Tasks(mode);
      setTasks(result.data.tasks||[]);setError(null);
    }catch(e){if(isRevoked(e))denied();else setError(e.message);}
    finally{setLoading(false);}
  },[state,mode,denied]);
  useEffect(()=>{refresh();},[refresh]);
  const selectMode=next=>{
    setMode(next);setSelected('');
    const nextParams=new URLSearchParams(params);nextParams.set('mode',next);nextParams.delete('task');
    setParams(nextParams);
  };
  const open=id=>{
    setSelected(id);const nextParams=new URLSearchParams(params);nextParams.set('mode',mode);nextParams.set('task',id);
    setParams(nextParams);
  };
  const tabs=[
    {mode:'employee',label:'My monitoring',permission:'tasks_execute',icon:ClipboardList},
    {mode:'review',label:'Work review',permission:'tasks_approve',icon:ShieldCheck},
    {mode:'manager',label:'Policy and assignments',permission:'tasks_manage',icon:Settings2}
  ].filter(tab=>hasPermission(tab.permission));
  return <div className="r5-page" data-testid="r5-buybox-page">
    <div className="r5-row r5-row--between r5-page-header"><div>
      <span className="r5-eyebrow">RetailOps / Tasks / DLY-002</span>
      <h1>Buy Box monitoring and recovery</h1>
      <p>Exact merchant status, accountable corrective actions and system-first verification.</p></div>
      <Button icon={<ArrowLeft size={15}/>} onClick={()=>navigate('/tasks/my-day')}>Back to Tasks</Button></div>
    {state==='loading'?<div className="r5-centered"><Spin/> Checking Buy Box access</div>:
      state==='denied'?<Alert type="error" showIcon message="Buy Box permission revoked" description="Private work has been cleared."/>:
      state==='disabled'?<Alert type="info" showIcon message="R5 Buy Box recovery is not enabled"
        description="Existing Tasks and historical records remain available. This R5 vertical requires an authorized release."/>:
      state==='error'?<Alert type="error" message={error} action={<Button onClick={()=>setRetry(n=>n+1)}>Retry</Button>}/>:
      !tabs.some(tab=>tab.mode===mode)?<Alert type="error" showIcon message="Current Buy Box view permission required"/>:
      <><div className="r5-tabs" role="tablist" aria-label="Buy Box workspace">
        {tabs.map(tab=>{const Icon=tab.icon;return <button role="tab" type="button"
          aria-selected={mode===tab.mode} key={tab.mode} className={mode===tab.mode?'r5-tab r5-tab--active':'r5-tab'}
          onClick={()=>selectMode(tab.mode)}><Icon size={16}/>{tab.label}</button>;})}</div>
        {error&&<Alert type="error" showIcon message={error} style={{marginBottom:14}}/>}
        {mode==='manager'&&!selected?<ManagerSetup onDenied={denied} onOpen={open}/>:
        !selected?<Card title={mode==='review'?'Submitted monitoring to review':'Assigned monitoring work'}
          extra={<Button icon={<RefreshCw size={14}/>} size="small" onClick={refresh}>Refresh</Button>}>
          {loading?<Spin/>:tasks.length?<div className="r5-task-list">{tasks.map(t=>
            <button key={t.id} type="button" className="r5-task-entry" onClick={()=>open(t.id)}>
              <div><strong>{t.title}</strong><p>Due {date(t.dueAtUtc)} | Revision {t.revision}</p></div>
              <StatePill state={t.status}/></button>)}</div>:
            <Empty description="No currently authorized monitoring assignments"/>}</Card>:
          <BuyBoxTaskFrame id={selected} mode={mode} onDenied={denied}
            onBack={()=>{setSelected('');const x=new URLSearchParams(params);x.delete('task');setParams(x);}}/>}
      </>}
  </div>;
}
