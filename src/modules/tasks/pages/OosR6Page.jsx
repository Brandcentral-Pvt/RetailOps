import {TaskDetailEntry} from '../components/TaskDetailModal';
import {useTaskDetail,useTaskDetailLock} from '../components/taskDetailContext';
import {cleanTasksWorkspace} from '../utils/cleanWorkspace';
import React,{useCallback,useEffect,useState} from 'react';
import {Alert,Button,Empty,Input,Select,Spin,Tag,Typography} from 'antd';
import {TaskTable as Table,TaskDrawer as Drawer,TaskCard as Card,TaskSellerSelect} from '../components/TaskWorkspaceUi';
import {useAuth} from '../../../contexts/AuthContext';
import {useSearchParams,useNavigate} from 'react-router-dom';
import {ArrowLeft,RefreshCw,PackageSearch,ShieldCheck} from 'lucide-react';
import {useWorkflowApi,useWorkflowDemo} from '../components/workflowApiContext';
const R6LegacyReconciliation=React.lazy(()=>import('../components/R6LegacyReconciliation'));
import './oosR6.css';

const {TextArea}=Input;
const causeOptions=['INVESTIGATING','SELLER_CONTACTED','WAITING_FOR_STOCK',
  'REPLENISHMENT_CONFIRMED','ESCALATION_REQUESTED'].map(v=>({value:v,label:v.replaceAll('_',' ')}));
const sourceOptions=['MANUAL','RETAILOPS','BRAND_CENTRAL','VENDOR_CENTRAL']
  .map(v=>({value:v,label:v.replaceAll('_',' ')}));
const states=['employee','review','management'];
const pretty=v=>v?String(v).replaceAll('_',' '):'Not recorded';
const instant=v=>v?new Date(v).toLocaleString():'Not provided';
const uuid=()=>globalThis.crypto?.randomUUID?.().replaceAll('-','').slice(0,24)||
  'req'+Date.now()+Math.random().toString(36).slice(2);
const timeToUtc=v=>{
  const d=new Date(v);
  return Number.isFinite(d.getTime())?d.toISOString():null;
};
const isDenied=err=>[401,403].includes(err?.status);
function useCommand(onSuccess,onDenied){
  const [busy,setBusy]=useState(false),[pending,setPending]=useState(null),[error,setError]=useState('');
 const taskDetail=useTaskDetail();useTaskDetailLock(busy||Boolean(pending));
  const execute=async(name,input,handler)=>{
    if(busy)return;
    const body=pending?.name===name?pending.body:{requestId:uuid(),...input};
    setBusy(true);setError('');
    try{
      const result=await handler(body);
      setPending(null);
      await onSuccess?.(result.data);taskDetail?.changed();
    }catch(e){
      setError(e?.message||'OOS operation failed.');
      if(isDenied(e)){setPending(null);onDenied?.();}
      else if(!e?.status||e.status>=500)setPending({name,body});
      else setPending(null);
    }finally{setBusy(false);}
  };
  return {busy,pending,error,execute};
}
const Status=({value})=><Tag color={
  ['APPROVED','VERIFIED','RECOVERED'].includes(value)?'green':
  ['SUBMITTED','PENDING','RETRY','LEASED'].includes(value)?'blue':
  ['REWORK','ESCALATED'].includes(value)?'orange':value==='OPEN'?'red':'default'}>{pretty(value)}</Tag>;
function EscalationInbox({mode,onOpen,onDenied}){
 const tasksApi=useWorkflowApi();
  const [items,setItems]=useState([]),[loading,setLoading]=useState(true),[error,setError]=useState('');
  const refresh=useCallback(async()=>{
    setLoading(true);
    try{
      const response=await tasksApi.r6Escalations(mode);
      setItems(response.data?.escalations||[]);setError('');
    }catch(e){
      if(isDenied(e)){setItems([]);onDenied?.();}
      else setError(e?.message||'Unable to read OOS escalations.');
    }finally{setLoading(false);}
  },[mode,onDenied]);
  useEffect(()=>{void refresh();},[refresh]);
  return <Card size="small" title="Stock verification escalations"
    data-testid="r6-escalation-inbox" extra={<Button size="small"
      onClick={refresh} loading={loading}>Refresh</Button>}>
    {error&&<Alert type="error" showIcon message={error}/>}
    {loading&&!items.length?<Spin/>:items.length?items.map(item=>
      <div className="r6-escalation r6-heading" key={item.id}>
        <div><strong>{item.asin}</strong> | {pretty(item.reason)}
          <div className="r6-muted">Seller {item.sellerId} | Incident {item.incidentId}</div>
          <div className="r6-muted">Current reviewer {item.reviewerId||'Unassigned'} | Fallback {item.fallbackQueue}</div>
        </div>
        <Button size="small" onClick={()=>onOpen(item.taskId)}>Open task</Button>
      </div>):<Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
      description="No currently accessible verification escalations"/>}
  </Card>;
}
function ActionDrawer({item,task,onClose,onSaved,onDenied}){
 const tasksApi=useWorkflowApi();
  const [form,setForm]=useState({disposition:'INVESTIGATING',sourceKey:'MANUAL',
    note:'',externalReceipt:'',etaDate:'',followUpDate:''});
  const commands=useCommand(async()=>{await onSaved();onClose();},onDenied);
  useEffect(()=>{if(item)setForm({
    disposition:item.disposition||'INVESTIGATING',sourceKey:item.sourceKey||'MANUAL',
    note:item.note||'',externalReceipt:item.externalReceipt||'',
    etaDate:item.etaDate?String(item.etaDate).slice(0,10):'',
    followUpDate:item.followUpDate?String(item.followUpDate).slice(0,10):''
  });},[item]);
  const edit=(key,value)=>setForm(old=>({...old,[key]:value}));
  const save=()=>commands.execute('action',{expectedRevision:task.revision,item:{
    itemId:item.id,disposition:form.disposition,sourceKey:form.sourceKey,note:form.note,
    ...(form.externalReceipt?{externalReceipt:form.externalReceipt}:{}),
    ...(form.etaDate?{etaDate:form.etaDate}:{}),
    ...(form.followUpDate?{followUpDate:form.followUpDate}:{})
  }},body=>tasksApi.r6Action(task.id,body));
  return <Drawer locked={Boolean(commands.busy||commands.pending)} open={!!item} onClose={onClose} title={item?item.asin:'OOS action'}
    width="min(96vw,520px)" destroyOnHidden>
    {item&&<div className="r6-form">
      <Alert type="warning" showIcon message="Document the action, not a recovered-stock claim"
        description="A seller ETA, manual note or case receipt is not system verification."/>
      <div className="r6-muted">Seller {item.sellerId} | Incident {item.incidentId}</div>
      <label className="r6-field">Disposition
        <Select value={form.disposition} options={causeOptions} onChange={v=>edit('disposition',v)}/></label>
      <label className="r6-field">Evidence / source type
        <Select value={form.sourceKey} options={sourceOptions} onChange={v=>edit('sourceKey',v)}/></label>
      <label className="r6-field">Investigation and next action
        <TextArea value={form.note} onChange={e=>edit('note',e.target.value)}
          rows={4} maxLength={2000} placeholder="Record exactly what was checked, found or requested"/></label>
      <label className="r6-field">Attributable seller/case receipt, if available
        <Input value={form.externalReceipt} onChange={e=>edit('externalReceipt',e.target.value)}
          maxLength={200} placeholder="Email reference or support case ID"/></label>
      <div className="r6-two">
        <label className="r6-field">Seller ETA
          <Input type="date" value={form.etaDate} onChange={e=>edit('etaDate',e.target.value)}/></label>
        <label className="r6-field">Next follow-up
          <Input type="date" value={form.followUpDate} onChange={e=>edit('followUpDate',e.target.value)}/></label>
      </div>
      {commands.error&&<Alert type="error" message={commands.error} showIcon/>}
      <Button type="primary" block loading={commands.busy}
        onClick={save}>{commands.pending?'Retry same action':'Record OOS action'}</Button>
    </div>}
  </Drawer>;
}
function MonitoringReport({report,note,onNote,canEdit,savedNote}){
 if(!report)return <Alert showIcon type="info" message="Ready for inventory monitoring"
   description="Accept and start this task. RetailOps checks the assigned sellers' stored catalog and attaches eligible open OOS incidents. A missing incident does not prove stock availability." />;
 const t=report.totals,noIssues=report.state==='NO_REPORTED_ISSUES';
 return <Card size="small" title="Inventory monitoring report" data-task-section="monitoring">
  <Alert showIcon type={report.requiresNote?'warning':noIssues?'success':'info'}
    message={noIssues?'No OOS issues reported in the checked catalog':report.requiresNote?'Inventory follow-up required':'Open OOS incidents reported'}
    description="Based on the stored RetailOps catalog and open incident records at capture. This is not a live stock check or certified recovery."/>
  <p className="r6-muted">Captured {instant(report.capturedAtUtc)} | {report.sellers.length} assigned seller(s)</p>
  <div className="r6-verification">
    {[['Active ASINs checked',t.eligible],['Reported OOS',t.reportedOos],['Unknown / stale / conflict',t.unresolved],['Open incidents',t.openIncidents],['Assigned to this task',t.assignedHere],['Assigned elsewhere',t.assignedElsewhere],['OOS without open incident',t.unlinkedOos],['Unassigned incidents',t.unassignedIncidents]].map(([label,value])=><div key={label}><strong>{value}</strong><span>{label}</span></div>)}
  </div>
  <Table rowKey="sellerId" size="small" dataSource={report.sellers} pagination={false} scroll={{x:950}}
    columns={[{title:'Seller',dataIndex:'sellerName',render:(v,r)=>v||r.sellerId},{title:'Checked',dataIndex:'eligible'},{title:'Reported OOS',dataIndex:'reportedOos'},{title:'Unresolved',dataIndex:'unresolved'},{title:'Open incidents',dataIndex:'openIncidents'},{title:'This task',dataIndex:'assignedHere'},{title:'Other tasks',dataIndex:'assignedElsewhere'},{title:'Unassigned',dataIndex:'unassignedIncidents'},{title:'Unlinked OOS',dataIndex:'unlinkedOos'}]}/>
  {report.sample?.length>0&&<><Typography.Title level={5}>Catalog signals for investigation</Typography.Title>
    <p className="r6-muted">Up to {report.sampleLimit} sample affected or unresolved records. Counts above include the complete checked scope. Unlinked signals require follow-up; they are not fabricated incidents.</p>
    <Table rowKey="catalogId" size="small" dataSource={report.sample} pagination={{pageSize:10}} scroll={{x:1050}} columns={[
      {title:'ASIN',dataIndex:'asin'},{title:'Seller',dataIndex:'sellerId'},{title:'Catalog stock',dataIndex:'quantity',render:v=>v??'Unknown'},
      {title:'Availability',dataIndex:'availabilityStatus',render:(v,r)=>v||r.availability||'Unknown'},
      {title:'Observed',dataIndex:'observedAtUtc',render:instant},{title:'Signal',dataIndex:'stockState',render:pretty},
      {title:'Open incident',dataIndex:'hasOpenIncident',render:v=>v?'Recorded':'Not recorded'}
    ]}/></>}
  {canEdit&&<label className="r6-field">{report.requiresNote?'Required follow-up plan for unresolved inventory':'Monitoring notes (optional)'}
    <TextArea aria-label="Monitoring follow-up plan" rows={3} maxLength={2000} value={note} onChange={e=>onNote(e.target.value)} placeholder="Record source gaps, seller follow-up, unlinked OOS or actions still needed. Do not claim recovery without proof."/>
  </label>}
  {!canEdit&&savedNote&&<div><Typography.Text strong>Submitted monitoring notes</Typography.Text><p style={{whiteSpace:'pre-wrap'}}>{savedNote}</p></div>}
 </Card>;
}
function RawTaskFrame({taskId,mode,onBack,onDenied}){
 const tasksApi=useWorkflowApi();
 const demo=useWorkflowDemo();
  const [detail,setDetail]=useState(null),[loading,setLoading]=useState(false),
    [error,setError]=useState(''),[selected,setSelected]=useState(null),
    [page,setPage]=useState(1),[seller,setSeller]=useState(''),[feedback,setFeedback]=useState(''),[monitoringNote,setMonitoringNote]=useState('');
  const load=useCallback(async()=>{
    setLoading(true);
    try{
      const r=await tasksApi.r6Task(taskId,{page,limit:50,sellerId:seller});
      setDetail(r.data);setError('');
    }catch(e){if(isDenied(e))onDenied();else setError(e.message);}
    finally{setLoading(false);}
  },[taskId,page,seller,onDenied]);
  useEffect(()=>{void load();},[load]);
  useEffect(()=>{
    if(demo)return;
    const timer=setInterval(()=>{if(document.visibilityState==='visible')void load();},45000);
    return()=>clearInterval(timer);
  },[load,demo]);
  const commands=useCommand(async()=>{setSelected(null);await load();},onDenied);
  const task=detail?.task;
  const canWork=mode==='employee'&&
    ['ASSIGNED','ACCEPTED','IN_PROGRESS','REWORK'].includes(task?.status);
  const canReview=mode==='review'&&task?.status==='SUBMITTED'&&detail?.submitted;
  const routine=detail?.monitoringMode==='ROUTINE';
  const cmd=action=>commands.execute('command:'+action,
    {expectedRevision:task.revision,action,...(routine&&action==='SUBMIT'?{monitoringNote:monitoringNote.trim()}: {})},body=>tasksApi.r6Command(taskId,body));
  const review=decision=>commands.execute('review:'+decision,
    {expectedRevision:task.revision,submissionId:detail.submitted.id,
      decision,feedback:feedback.trim()||null},body=>tasksApi.r6Review(taskId,body));
  const columns=[
    {title:'ASIN',dataIndex:'asin',key:'asin',fixed:'left',width:150,
      render:(v,row)=><Button type="link" onClick={()=>setSelected(row)}
        disabled={!canWork||task.status!=='IN_PROGRESS'}>{v}</Button>},
    {title:'Seller',dataIndex:'sellerId',width:155},
    {title:'Brand',dataIndex:'brand',width:165,render:v=>v||'Not provided'},
    {title:'Legacy OOS incident',dataIndex:'legacyStatus',width:140,
      render:v=><Status value={v}/>},
    {title:'Latest action',dataIndex:'disposition',width:185,render:pretty},
    {title:'Source',dataIndex:'sourceKey',width:165,render:pretty},
    {title:'Seller ETA',dataIndex:'etaDate',width:150,
      render:(v,row)=>instant(v||row.legacyEtaDate)},
    {title:'Next follow-up',dataIndex:'followUpDate',width:165,
      render:(v,row)=>instant(v||row.legacyFollowUpDate)},
    {title:'System verification',dataIndex:'verificationState',width:160,
      render:v=><Status value={v||'NOT_SCHEDULED'}/>},
    {title:'Outcome',dataIndex:'outcome',width:140,
      render:v=><Status value={v||'OPEN'}/>},
    {title:'Checks',dataIndex:'verificationAttempts',width:90,render:v=>v??0},
    {title:'Next verification',dataIndex:'nextVerificationAtUtc',width:180,render:instant},
    {title:'Verification diagnostic',dataIndex:'verificationDiagnostic',width:205,
      render:v=><span className="r6-muted">{pretty(v)}</span>},
    {title:'Incident ID',dataIndex:'incidentId',width:160},
  ];
  return <div className="r6-panel" data-testid="r6-task-frame">
    <div className="r6-heading">
      <Button icon={<ArrowLeft size={14}/>} onClick={onBack}>Assignments</Button>
      <Button icon={<RefreshCw size={14}/>} loading={loading} onClick={load}>Refresh</Button>
    </div>
    {error&&<Alert type="error" message={error} showIcon/>}
    {loading&&!detail?<Spin/>:detail&&<>
      <div className="r6-heading"><div>
        <div className="r6-muted">DLY-004 | P1 | Version {task.versionId?.slice(0,8)}</div>
        <Typography.Title level={4}>{task.title}</Typography.Title>
        <div className="r6-muted">Due {instant(task.dueAtUtc)} | Revision {task.revision}</div>
      </div><Status value={task.status}/></div>
      <Alert type="warning" showIcon message="Business recovery is not certified"
        description="Human work acceptance, ETA and imported receipts cannot certify stock. The live trusted provider adapter is not installed, and legacy incidents remain authoritative until reconciliation."/>
      {detail.verification?.enabled&&<section className="r6-verification" data-testid="r6-verification-summary">
        <div><strong>{detail.verification.summary?.verified??0}</strong><span>Proof verified</span></div>
        <div><strong>{detail.verification.summary?.pending??0}</strong><span>Awaiting checks</span></div>
        <div><strong>{detail.verification.summary?.escalated??0}</strong><span>Escalated</span></div>
        <div><strong>{pretty(detail.businessOutcome)}</strong><span>Business outcome</span></div>
      </section>}
      {detail.verification?.enabled&&!detail.verification.liveProviderCertified&&
        <Alert type="info" showIcon
          message="Durable verification is enabled, but no certified live stock adapter is installed"
          description="The worker retries within the approved follow-up policy and escalates unverifiable items instead of inventing recovered stock."/>}
      {routine&&<MonitoringReport report={detail.monitoring} note={monitoringNote} onNote={setMonitoringNote} canEdit={canWork&&task.status==='IN_PROGRESS'} savedNote={detail.monitoringNote}/>}
      <div className="r6-heading">
        <div className="r6-muted">{detail.pagination?.total||0} pinned open incident(s) | Independent reviewer {task.reviewerId}</div>
        <div data-task-section="actions" className="r6-actions">
          {canWork&&task.status==='ASSIGNED'&&<Button type="primary" onClick={()=>cmd('ACCEPT')}>Accept work</Button>}
          {canWork&&task.status==='ACCEPTED'&&<Button type="primary" onClick={()=>cmd('START')}>{routine?'Start inventory monitoring':'Start investigations'}</Button>}
          {canWork&&task.status==='REWORK'&&<Button onClick={()=>cmd('RESTART_REWORK')}>Start rework</Button>}
          {canWork&&task.status==='IN_PROGRESS'&&<Button type="primary"
            disabled={routine&&(!detail.monitoring||detail.monitoring.requiresNote&&monitoringNote.trim().length<8)}
            onClick={()=>cmd('SUBMIT')}>{routine?'Submit monitoring report':'Submit monitored incidents'}</Button>}
        </div>
      </div>
      {canReview&&<Card size="small" title="Independent investigation review">
        <p>Approving employee work does not resolve an OOS incident or prove stock restoration.</p>
        <TextArea rows={2} maxLength={2000} value={feedback} onChange={e=>setFeedback(e.target.value)}
          placeholder="Explain required corrections if returning for rework"/>
        <div className="r6-actions" style={{marginTop:10}}>
          <Button type="primary" onClick={()=>review('APPROVE_WORK')}>Accept investigation</Button>
          <Button disabled={feedback.trim().length<5} onClick={()=>review('RETURN_REWORK')}>Return for rework</Button>
        </div>
      </Card>}
      {commands.error&&<Alert type="error" showIcon message={commands.error}/>}
      {commands.pending&&<Button onClick={()=>commands.pending.name.startsWith('review:')
        ?review(commands.pending.name.slice(7)):cmd(commands.pending.name.slice(8))}
        loading={commands.busy}>Retry same request safely</Button>}
      <div data-task-section="items" className="r6-heading"><Typography.Title level={5}>Affected seller ASINs</Typography.Title>
        <Select style={{minWidth:190}} value={seller} onChange={v=>{setSeller(v);setPage(1);}}
          options={[{value:'',label:'All assigned sellers'},
            ...detail.sellers.map(s=>({value:s.id,label:s.name||s.id}))]}/></div>
      <Table size="small" rowKey="id" columns={columns} dataSource={detail.items}
        scroll={{x:1440}} pagination={{pageSize:50,current:page,total:detail.pagination?.total||0,
          showSizeChanger:false,onChange:setPage}}/>
      {detail.escalations?.length>0&&
        <Card size="small" title="Unresolved stock verification escalations"
          data-testid="r6-escalations">
          {detail.escalations.map(e=><div className="r6-escalation" key={e.id}>
            <div><Status value="ESCALATED"/> <strong>{pretty(e.reason)}</strong></div>
            <div className="r6-muted">Item {e.itemId} | Reviewer {e.reviewerId||'Not currently authorized'}</div>
            <div className="r6-muted">Fallback queue {e.fallbackQueue} | {instant(e.createdAtUtc)}</div>
          </div>)}
        </Card>}
      {detail.reviews?.length>0&&<Card size="small" title="Review history">
        {detail.reviews.map(r=><p key={r.id}><Status value={r.decision}/> {instant(r.createdAtUtc)} | {r.feedback||'No feedback'}</p>)}
      </Card>}
      {(mode==='review'||mode==='management')&&
        <React.Suspense fallback={<Spin/>}><R6LegacyReconciliation taskId={taskId} taskRevision={task.revision}
          canReview={mode==='review'&&['SUBMITTED','APPROVED'].includes(task.status)}
          onDenied={onDenied}/></React.Suspense>}
      <ActionDrawer item={selected} task={task} onClose={()=>setSelected(null)}
        onSaved={load} onDenied={onDenied}/>
    </>}
  </div>;
}
function ManagerSetup({onOpen,onDenied}){
 const tasksApi=useWorkflowApi();
  const [versions,setVersions]=useState([]),[selected,setSelected]=useState(''),
    [definition,setDefinition]=useState(null),[published,setPublished]=useState(null),
    [users,setUsers]=useState([]),[sellers,setSellers]=useState([]),[work,setWork]=useState([]),
    [error,setError]=useState(''),[loading,setLoading]=useState(true);
  const [config,setConfig]=useState({marketplace:'',sourceOrder:'',
    retailAge:'',brandAge:'',vendorAge:'',recoveryBasis:'',minimumQuantity:'',
    followUpMinutes:'',escalationAfterMinutes:''});
  const [assign,setAssign]=useState({assigneeId:'',reviewerId:'',sellerIds:[],dueAt:''});
  const refresh=useCallback(async()=>{
    setLoading(true);
    try{
      const [vs,options,ss,ts]=await Promise.all([
        tasksApi.canonicalVersions({limit:100}),tasksApi.canonicalOptions({limit:100}),
        tasksApi.taskSellerSeed(),tasksApi.r6Tasks('management')]);
      setVersions((vs.data?.versions||[]).filter(v=>v.profileKey==='OOS_REPLENISHMENT'));
      setUsers(options.data?.users||[]);
      const raw=ss.data?.sellers||ss.data?.items||ss.data||[];
      setSellers(Array.isArray(raw)?raw.map(s=>({
        id:s.Id||s.id,name:s.Name||s.name,marketplace:(s.Marketplace||s.marketplace||'').toLowerCase()
      })):[]);
      setWork(ts.data?.tasks||[]);setError('');
    }catch(e){if(isDenied(e))onDenied();else setError(e.message);}
    finally{setLoading(false);}
  },[onDenied]);
  useEffect(()=>{void refresh();},[refresh]);
  useEffect(()=>{
    if(!selected){setDefinition(null);setPublished(null);return undefined;}
    let active=true;
    const v=versions.find(v=>v.id===selected);
    Promise.all([tasksApi.canonicalVersion(v.templateId,v.id),
      v.status==='PUBLISHED'?tasksApi.r6Policy(v.id):Promise.resolve(null)])
      .then(results=>{if(!active)return;
        setDefinition(results[0].data?.definition||null);
        setPublished(results[1]?.data?.config||null);
        setAssign(old=>({...old,reviewerId:results[0].data?.definition?.policy?.review?.reviewerId||'',
          assigneeId:'',sellerIds:[]}));
      }).catch(e=>{if(active){if(isDenied(e))onDenied();else setError(e.message);}});
    return()=>{active=false;};
  },[selected,versions,onDenied]);
  const selectedVersion=versions.find(v=>v.id===selected);
  const change=(key,value)=>setConfig(old=>({...old,[key]:value}));
  const sourcePriority=config.marketplace==='amazon.in'?
    (config.sourceOrder==='BRAND_FIRST'?['BRAND_CENTRAL','RETAILOPS','VENDOR_CENTRAL']:
      ['RETAILOPS','BRAND_CENTRAL','VENDOR_CENTRAL']):
    (config.sourceOrder==='BRAND_FIRST'?['BRAND_CENTRAL','RETAILOPS']:['RETAILOPS','BRAND_CENTRAL']);
  const commands=useCommand(async(result)=>{
    if(result?.id)onOpen(result.id);
    await refresh();
  },onDenied);
  const publish=()=>{
    const verification={
      marketplace:config.marketplace,sourcePriority,
      maxAgeMinutesBySource:Object.fromEntries(sourcePriority.map(v=>[
        v,Number(v==='RETAILOPS'?config.retailAge:
          v==='BRAND_CENTRAL'?config.brandAge:config.vendorAge)])),
      recoveryBasis:config.recoveryBasis,minimumQuantity:Number(config.minimumQuantity),
      followUpMinutes:Number(config.followUpMinutes),
      escalationAfterMinutes:Number(config.escalationAfterMinutes)
    };
    commands.execute('publish',{expectedRevision:selectedVersion.revision,verification},
      body=>tasksApi.r6Publish(selected,body));
  };
  const doAssign=()=>commands.execute('assign',{
    expectedRevision:0,versionId:selected,assigneeId:assign.assigneeId,
    reviewerId:assign.reviewerId,sellerIds:assign.sellerIds,dueAtUtc:timeToUtc(assign.dueAt)
  },tasksApi.r6Assign);
  const update=(key,v)=>setAssign(old=>({...old,[key]:v}));
  const eligible=definition?.policy?.assignment?.assigneeIds||[];
  const scopedSellers=sellers.filter(s=>s.marketplace===published?.marketplace);
  return <section className="r6-panel r6-form">
    <div className="r6-heading"><Typography.Title level={5}>Reviewed OOS template and assignments</Typography.Title>
      <Button onClick={refresh} icon={<RefreshCw size={14}/>} loading={loading}>Refresh</Button></div>
    <p className="r6-muted">Only explicitly reviewed OOS versions may publish. Create or edit the DLY-004 definition in Template Studio first.</p>
    <label className="r6-field">Canonical OOS template version
      <Select showSearch optionFilterProp="label" value={selected||undefined}
        placeholder="Select DLY-004 version" onChange={setSelected}
        options={versions.map(v=>({value:v.id,label:v.name+' v'+v.version+' ('+v.status+')'}))}/></label>
    {selectedVersion&&<Alert showIcon type="info" message={'Version '+selectedVersion.version+': '+selectedVersion.status}
      description={selectedVersion.status==='DRAFT'?
        'Verify Studio review, source, calendar and escalation policy before publication.':
        'Published policy is immutable. New settings require a new version.'}/>}
    {selectedVersion?.status==='DRAFT'&&<>
      <div className="r6-two">
        <label className="r6-field">Marketplace
          <Select value={config.marketplace||undefined} onChange={v=>change('marketplace',v)}
            options={[{value:'amazon.in',label:'Amazon India'},{value:'ajio',label:'AJIO'}]}/></label>
        <label className="r6-field">Preferred capture order
          <Select value={config.sourceOrder||undefined} onChange={v=>change('sourceOrder',v)}
            options={[{value:'RETAIL_FIRST',label:'RetailOps, then Brand Central'},
              {value:'BRAND_FIRST',label:'Brand Central, then RetailOps'}]}/></label>
        {[
          ['retailAge','RetailOps freshness (min)'],['brandAge','Brand Central freshness (min)'],
          ...(config.marketplace==='amazon.in'?[['vendorAge','Vendor fallback freshness (min)']]:[]),
          ['minimumQuantity','Minimum positive replenishment quantity'],
          ['followUpMinutes','Follow-up interval (min)'],['escalationAfterMinutes','Escalation after (min)']
        ].map(([key,label])=><label className="r6-field" key={key}>{label}
          <Input type="number" min={1} value={config[key]} onChange={e=>change(key,e.target.value)}
            placeholder="Required, no default"/></label>)}
        <label className="r6-field">Certified recovery criterion
          <Select value={config.recoveryBasis||undefined} onChange={v=>change('recoveryBasis',v)}
            options={['SELLABILITY','QUANTITY','BOTH'].map(v=>({value:v,label:pretty(v)}))}/></label>
      </div>
      <Alert type="warning" showIcon message="Recovery policy can publish, but there is no certified live stock verifier yet."/>
      <Button type="primary" loading={commands.busy} disabled={!!commands.pending||
        !selectedVersion.readiness?.policyComplete||!config.marketplace||!config.sourceOrder||
        !config.recoveryBasis} onClick={publish}>Publish reviewed OOS policy</Button>
    </>}
    {selectedVersion?.status==='PUBLISHED'&&published&&<>
      <Typography.Title level={5}>Assign real unresolved OOS incidents</Typography.Title>
      <Alert showIcon type="info" message="Only existing open incidents with exact active catalog identities are admitted"
        description="No unknown quantity is converted to OOS. This assignment does not create new incidents."/>
      <div className="r6-two">
        <label className="r6-field">Assigned employee
          <Select showSearch optionFilterProp="label" value={assign.assigneeId||undefined}
            options={users.filter(u=>u.canExecute&&eligible.includes(u.id)).map(u=>({
              value:u.id,label:u.name
            }))} onChange={v=>update('assigneeId',v)}/></label>
        <label className="r6-field">Independent reviewer
          <Select value={assign.reviewerId||undefined} disabled
            options={users.filter(u=>u.canReview).map(u=>({value:u.id,label:u.name}))}/></label>
        <label className="r6-field">Due date and time
          <Input type="datetime-local" value={assign.dueAt} onChange={e=>update('dueAt',e.target.value)}/></label>
        <label className="r6-field">Seller scope
          <TaskSellerSelect onDenied={onDenied} aria-label="Assigned seller scope" marketplace={published?.marketplace} mode="multiple" showSearch optionFilterProp="label" value={assign.sellerIds}
            options={scopedSellers.map(s=>({value:s.id,label:s.name+' ('+s.id+')'}))}
            onChange={v=>update('sellerIds',v)}/></label>
      </div>
      <Button type="primary" loading={commands.busy}
        disabled={!!commands.pending||!assign.assigneeId||!assign.reviewerId||
          !assign.dueAt||!assign.sellerIds.length}
        onClick={doAssign}>Assign exact OOS incident portfolio</Button>
    </>}
    {commands.error&&<Alert type="error" showIcon message={commands.error}/>}
    {commands.pending&&<Button onClick={()=>commands.pending.name==='publish'?publish():doAssign()}>
      Retry same request</Button>}
    {error&&<Alert type="error" showIcon message={error}/>}
    <EscalationInbox mode="management" onOpen={onOpen} onDenied={onDenied}/>
    <Typography.Title level={5}>Current OOS assignments</Typography.Title>
    {work.length?work.map(t=><Button block key={t.id} onClick={()=>onOpen(t.id)}>
      {t.title} | {t.id.slice(0,8)} | {pretty(t.status)}</Button>):
      <Empty description="No scoped canonical OOS tasks"/>}
  </section>;
}
function TaskFrame(props){
 return <TaskDetailEntry taskId={props.taskId} mode={props.mode} onBack={props.onBack} onDenied={props.onDenied} render={(onBack,onDenied)=><RawTaskFrame {...props} onBack={onBack} onDenied={onDenied}/>}/>;
}
export function TaskDetailWork({taskId,mode,onBack,onDenied,profileKey}){
 return <RawTaskFrame taskId={taskId} mode={mode} onBack={onBack} onDenied={onDenied}/>;
}

export default function OosR6Page(){
 const tasksApi=useWorkflowApi();
  const {user,hasPermission}=useAuth();
  const [params,setParams]=useSearchParams(),navigate=useNavigate();
  const [state,setState]=useState('loading'),[error,setError]=useState(''),
    [mode,setMode]=useState(states.includes(params.get('mode'))?params.get('mode'):'employee'),
    [tasks,setTasks]=useState([]),[selected,setSelected]=useState(params.get('task')||''),
    [loading,setLoading]=useState(false);
  const denied=useCallback(()=>{setState('denied');setTasks([]);setSelected('');},[]);
  const actorId=user?.Id||user?.id||user?._id;
  useEffect(()=>{
    if(!actorId)return undefined;
    let active=true;
    tasksApi.r6Status().then(r=>{if(active)setState(r.data?.enabled?'ready':'disabled');})
      .catch(e=>{if(active){setState(isDenied(e)?'denied':'error');setError(e.message);}});
    return()=>{active=false;};
  },[actorId]);
  const load=useCallback(async()=>{
    if(state!=='ready')return;
    setLoading(true);
    try{const r=await tasksApi.r6Tasks(mode);setTasks(r.data?.tasks||[]);setError('');}
    catch(e){if(isDenied(e))denied();else setError(e.message);}
    finally{setLoading(false);}
  },[mode,state,denied]);
  useEffect(()=>{if(mode!=='management')void load();},[load,mode]);
  const switchMode=m=>{
    setMode(m);setSelected('');
    const next=new URLSearchParams(params);next.set('mode',m);next.delete('task');setParams(next);
  };
  const open=id=>{
    setSelected(id);const next=new URLSearchParams(params);next.set('task',id);setParams(next);
  };
  const back=()=>{
    setSelected('');const next=new URLSearchParams(params);next.delete('task');setParams(next);
    void load();
  };
  if(state==='loading')return <div className="r6-panel"><Spin/></div>;
  if(state==='denied')return <Alert type="error" showIcon message="Current OOS task access has been revoked"/>;
  if(state==='disabled')return <Alert type="info" showIcon message="Canonical OOS execution is disabled"
    description="Existing OOS histories remain available through the authorized legacy task workspace."/>;
  if(state==='error')return <Alert type="error" showIcon message={error}/>;
  return <main className="r6-workspace">
    <div className="r6-heading">
      <div><div className="r6-muted">TASKS / DLY-004</div>
        <Typography.Title level={3}>OOS monitoring and replenishment</Typography.Title>
        <p className="r6-muted">Exact legacy incidents, accountable follow-ups and independent human work review</p>
      </div><Button onClick={()=>navigate('/tasks/my-day')}>Back to Tasks</Button>
    </div>
    <div className="r6-actions r6-mode-switch">
      {states.filter(v=>v==='employee'||
        (v==='review'&&hasPermission('tasks_approve'))||
        (v==='management'&&hasPermission('tasks_manage'))).map(v=>
        <Button key={v} type={mode===v?'primary':'default'} onClick={()=>switchMode(v)}>
          {v==='employee'?'My OOS tasks':v==='review'?'Review work':'Manage OOS'}
        </Button>)}
    </div>
    {selected?<TaskFrame taskId={selected} mode={mode} onBack={back} onDenied={denied}/>:
      mode==='management'?<ManagerSetup onOpen={open} onDenied={denied}/>:
      <section className="r6-panel" data-testid="r6-task-list">
        {mode==='review'&&<EscalationInbox mode="review" onOpen={open} onDenied={denied}/>}
        <div className="r6-heading"><Typography.Title level={5}>
          {mode==='review'?'Assigned independent reviews':'Assigned monitoring'}
        </Typography.Title><Button onClick={load} loading={loading} icon={<RefreshCw size={14}/>}>Refresh</Button></div>
        {error&&<Alert type="error" showIcon message={error}/>}
        {loading?<Spin/>:tasks.length?tasks.map(t=><Card key={t.id} size="small" hoverable
          onClick={()=>open(t.id)} style={{marginBottom:10}}>
          <div className="r6-heading"><span><PackageSearch size={15}/> <strong>{t.title}</strong>
            <div className="r6-muted">{t.id} | Due {instant(t.dueAtUtc)}</div></span>
            <Status value={t.status}/></div>
        </Card>):<Empty description="No OOS tasks in this assigned queue"/>}
      </section>}
    <div className="r6-muted"><ShieldCheck size={13}/> Recovery certification remains disabled until a trusted stock provider passes its release gate.</div>
  </main>;
}
