import CreateTaskModal from '../components/CreateTaskModal';
import {reusableTemplate} from '../utils/r4WorkflowStarter.mjs';
import {TaskDetailEntry} from '../components/TaskDetailModal';
import {useTaskDetail,useTaskDetailLock} from '../components/taskDetailContext';
import React, {useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Empty,Input,Select,Spin,Tag,Typography} from 'antd';
import {TaskTable as Table,TaskDrawer as Drawer,TaskCard as Card} from '../components/TaskWorkspaceUi';
import {useAuth} from '../../../contexts/AuthContext';
import {useNavigate,useSearchParams} from 'react-router-dom';
import {ArrowLeft,CheckCircle2,ClipboardList,RefreshCw,ShieldCheck,AlertTriangle,Search,Settings2,Download,Upload} from 'lucide-react';
import {affectedExportBlob} from '../services/tasksApi';
import {useWorkflowApi,useWorkflowDemo} from '../components/workflowApiContext';
import './r5BuyBox.css';

const {TextArea}=Input;
const CAUSES=['UNKNOWN','INVENTORY','PRICE','LISTING','ELIGIBILITY','FULFILLMENT','OTHER'];
const LEVELS=['SUSPECTED','OBSERVED_CONDITION'];
const ACTIONS=['INVESTIGATING','ACTION_TAKEN','WAITING_SELLER','WAITING_MANAGER'];
const exactId=()=>crypto?.randomUUID?.().replace(/-/g,'').slice(0,24)
  || 'request_'+Date.now()+'_'+Math.random().toString(36).slice(2);
const isRevoked=e=>[401,403].includes(e?.status);
const uncertain=e=>!e?.status||e.status>=500;
const options=values=>values.map(value=>({value,label:value.replaceAll('_',' ')}));
const date=value=>value?new Date(value).toLocaleString():'Not available';
function inventoryComparison(row) {
  const labels={MATCHED:'Quantities agree',QUANTITY_DIFF:'Quantities differ',BRAND_ONLY:'Brand Central only',VC_ONLY:'VC only',IDENTITY_CONFLICT:'SKU identity conflict'};
  return labels[row.inventoryMatchStatus] || (row.inventoryReportDate ? 'No matching SKU and ASIN' : 'No published report');
}
const textValue=v=>v===null||v===undefined||v===''?'Not recorded':String(v);
const money=v=>v===null||v===undefined||v===''?'Not recorded':Number.isFinite(Number(v))?new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(Number(v)):'Not recorded';
const sellerName=(item,detail)=>item.sellerName||detail?.sellers?.find(s=>s.id===item.sellerId)?.name||'Seller name unavailable';
const emptyFilters=()=>({sellerId:'',outcome:'',search:'',cause:'',disposition:'',proofStatus:'',stock:'',actionRequired:''});
const filterOptions=(label,values)=>[{value:'',label},...options(values)];
function catalogImages(primary,images){
  let gallery=images;
  if(typeof gallery==='string'){
    try{gallery=JSON.parse(gallery);}catch{gallery=[];}
  }
  const urls=[primary,...(Array.isArray(gallery)?gallery:[])];
  return [...new Set(urls.filter(url=>typeof url==='string'&&url.trim()).map(url=>url.trim()))].slice(0,7);
}
function saveAffectedFile(data){
 const blob=affectedExportBlob(data);
 const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=data.fileName;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const emptyAction={reason:'UNKNOWN',evidenceLevel:'SUSPECTED',disposition:'INVESTIGATING',note:'',caseReference:''};
function useCommands({onDone,onDenied,onConflict}={}){
  const [pending,setPending]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(null);
  const lock=useRef(false),saved=useRef(null);
  const taskDetail=useTaskDetail();useTaskDetailLock(busy||Boolean(pending));
  const execute=async command=>{
    if(lock.current)return;
    lock.current=true;saved.current=command;setPending(command);setError(null);setBusy(true);
    try{
      const value=await command.handler(command.body);
      saved.current=null;setPending(null);
      await onDone?.(value?.data);taskDetail?.changed();
    }catch(err){
      if(isRevoked(err)){saved.current=null;setPending(null);onDenied?.();}
      else if(uncertain(err)||err.status===408)setError('The server result is uncertain. Retry the exact same command.');
      else{saved.current=null;setPending(null);setError(err.message);if(err.status===409)await onConflict?.();}
    }finally{lock.current=false;setBusy(false);}
  };
  const send=(name,input,handler)=>{
    if(lock.current||saved.current)return;
    return execute({name,body:{requestId:exactId(),...input},handler});
  };
  const retry=()=>saved.current?execute(saved.current):undefined;
  return {send,retry,pending,busy,error};
}
function CommandNotice({commands}){
  return <>{commands.error&&<Alert type="error" showIcon message={commands.error}
    action={commands.pending&&<Button size="small" loading={commands.busy} onClick={commands.retry}>Retry same command</Button>}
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
 const tasksApi=useWorkflowApi();
 const demo=useWorkflowDemo();
  const [history,setHistory]=useState(null),[error,setError]=useState(null);
  const [form,setForm]=useState(()=>record?{reason:CAUSES.includes(record.suspectedCause)?record.suspectedCause:'UNKNOWN',evidenceLevel:LEVELS.includes(record.evidenceLevel)?record.evidenceLevel:'SUSPECTED',disposition:ACTIONS.includes(record.disposition)?record.disposition:'INVESTIGATING',note:record.note||record.remarks||'',caseReference:record.caseReference||''}:emptyAction);
  const commands=useCommands({onDenied,onDone:async()=>{setForm(emptyAction);await onChange?.();onClose?.();}});
  const taskId=detail?.task?.id,itemId=record?.id,revision=detail?.task?.revision;
  useEffect(()=>{
    if(!taskId||!itemId)return undefined;
    let current=true;
    tasksApi.r5ItemHistory(taskId,itemId).then(r=>{if(current){setHistory(r.data);setError(null);}})
      .catch(e=>{if(!current)return;if(isRevoked(e))onDenied();else setError(e.message);});
    return()=>{current=false;};
  },[taskId,itemId,revision,onDenied]);
  if(!record)return null;
  const set=(key,value)=>setForm(old=>({...old,[key]:value}));
  const execute=()=>commands.send('action',{
      expectedRevision:detail.task.revision,
      item:{itemId:record.id,reason:form.reason,evidenceLevel:form.evidenceLevel,
        disposition:form.disposition,note:form.note,caseReference:form.caseReference||null}},
    body=>tasksApi.r5Action(detail.task.id,body));
  const enabled=canExecute&&detail.task.status==='IN_PROGRESS'&&['OPEN','ESCALATED'].includes(record.outcome);
  const [primaryImage,...otherImages]=catalogImages(record.imageUrl,record.images);
  return <Drawer locked={Boolean(commands.busy||commands.pending)} title={<span>ASIN {record.asin}</span>} open={Boolean(record)}
    width={Math.min(720,typeof window!=='undefined'?window.innerWidth-16:720)}
    onClose={onClose} destroyOnHidden>
    <div className="r5-detail">
      <div className="r5-row" style={{alignItems:'flex-start',marginBottom:12}}>
        {primaryImage&&<img src={primaryImage} alt={record.productTitle||record.asin} width={110} height={110} style={{objectFit:'contain'}}/>}
        <div style={{flex:'1 1 160px',minWidth:0}}>
          {record.productTitle&&<strong>{record.productTitle}</strong>}
          <p className="r5-muted">{sellerName(record,detail)} | {record.marketplace}</p>
          <div className="r5-row">
            {record.category&&<Tag>{record.category}</Tag>}
            {record.subCategory&&record.subCategory!==record.category&&<Tag>{record.subCategory}</Tag>}
            {!demo&&record.asin&&<Button size="small" href={'https://www.amazon.in/dp/'+encodeURIComponent(record.asin)} target="_blank" rel="noopener noreferrer">Open on Amazon</Button>}
          </div>
        </div>
      </div>
      {otherImages.length>0&&<div className="r5-row" style={{marginBottom:12}}>{otherImages.map(src=><img key={src} src={src} alt="" width={56} height={56} loading="lazy" style={{objectFit:'contain'}}/>)}</div>}
      <div className="r5-detail-pair"><span>SKU</span><strong>{textValue(record.sku)}</strong></div>
      <div className="r5-detail-pair"><span>Catalog ID</span><strong>{textValue(record.catalogId)}</strong></div>
      <div className="r5-detail-pair"><span>Recorded sold by</span><strong>{textValue(record.recordedSoldBy)}</strong></div>
      <div className="r5-detail-pair"><span>Current catalog price</span><strong>{money(record.currentPrice)}</strong></div>
      <div className="r5-detail-pair"><span>Opening recorded price</span><strong>{money(record.openingCurrentPrice)}</strong></div>
      <div className="r5-detail-pair"><span>Uploaded channel price</span><strong>{money(record.channelPrice)}</strong></div>
      <div className="r5-detail-pair"><span>Opening channel price</span><strong>{money(record.openingChannelPrice)}</strong></div>
      {record.priceType&&<div className="r5-detail-pair"><span>Price type</span><strong>{record.priceType}</strong></div>}
      <div className="r5-detail-pair"><span>Recorded stock / opening stock</span><strong>{textValue(record.stockLevel)} / {textValue(record.openingStockLevel)}</strong></div>
      <div className="r5-detail-pair"><span>Brand Central reported units</span><strong>{textValue(record.dailyBrandQuantity)}</strong></div>
      <div className="r5-detail-pair"><span>VC available units</span><strong>{textValue(record.dailyVcQuantity)}</strong></div>
      <div className="r5-detail-pair"><span>Daily inventory report</span><strong>{record.inventoryReportDate ? record.inventoryReportDate+' · Revision '+record.inventoryRevision : 'No published report'}</strong></div>
      {(record.brandCentralStock!=null||record.vendorCentralStock!=null)&&<div className="r5-detail-pair"><span>Earlier task upload (Brand Central / VC)</span><strong>{textValue(record.brandCentralStock)} / {textValue(record.vendorCentralStock)}</strong></div>}
      <div className="r5-detail-pair"><span>Inventory comparison</span><strong>{inventoryComparison(record)}</strong></div>
      <div className="r5-detail-pair"><span>Availability</span><strong>{textValue(record.availabilityStatus)} | {textValue(record.availability)}</strong></div>
      <div className="r5-detail-pair"><span>Catalog last refreshed (not proof)</span><strong>{date(record.catalogUpdatedAt)}</strong></div>
      <div className="r5-detail-pair"><span>Recovery proof</span><StatePill state={record.proofStatus||'PENDING'}/></div>
      {record.remarks&&<p className="r5-remarks">Latest remarks: {record.remarks}</p>}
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
          <label className="r5-field r5-field--full"><span>Action / remark (required)</span>
            <TextArea rows={4} maxLength={2000} value={form.note}
              placeholder="Explain the cause or action taken. If cause cannot be identified, state why (min 5 chars)."
              onChange={e=>set('note',e.target.value)}/></label>
        </div>
        <CommandNotice commands={commands}/>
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
  const cards=[['Affected ASINs',summary?.total],['Pinned ASINs',summary?.pinnedTotal],['Open',summary?.openItems],
    ['Verified recovery',summary?.historicalVerifiedRecovery],['Escalated',summary?.escalated]];
  return <><div className="r5-kpi-grid">{cards.map(([name,value])=><div className="r5-kpi" key={name}>
    <span>{name}</span><strong>{value ?? 'Unavailable'}</strong></div>)}</div>
    <p className="r5-muted">Business outcome: <b>{businessOutcome?.replaceAll('_',' ')||'UNKNOWN'}</b>.
      Verified recovery counts all pinned items with trusted task proof, including items outside the current affected list.</p></>;
}
function RawBuyBoxTaskFrame({id,mode,onBack,onDenied}){
 const tasksApi=useWorkflowApi();
 const demo=useWorkflowDemo();
  const {hasPermission}=useAuth();
  const [detail,setDetail]=useState(null),[loading,setLoading]=useState(true);
  const [error,setError]=useState(null),[selectedId,setSelectedId]=useState(null);
  const [filters,setFilters]=useState(emptyFilters),[searchText,setSearchText]=useState(''),[page,setPage]=useState(1),[limit,setLimit]=useState(50);
  const [checked,setChecked]=useState([]),[format,setFormat]=useState('xlsx'),[exporting,setExporting]=useState(false),[exportError,setExportError]=useState('');
  const bulkRequest=useRef(null),[bulkPending,setBulkPending]=useState(false);
  const taskDetail=useTaskDetail(),canonicalRevision=taskDetail?.taskRevision;
  useTaskDetailLock(bulkPending,'command');
  const [bulkFile,setBulkFile]=useState(null),[bulkLoading,setBulkLoading]=useState(false),[bulkResult,setBulkResult]=useState(null),[bulkError,setBulkError]=useState('');
  const [feedback,setFeedback]=useState(''),[loadedKey,setLoadedKey]=useState(null),[reviewBase,setReviewBase]=useState(null);
  useTaskDetailLock(Boolean(feedback.trim()),'draft');
  const requestKey=JSON.stringify([id,page,limit,filters]),readRef=useRef(null),exportRef=useRef(null),sequence=useRef(0);
  const deny=useCallback(()=>{sequence.current++;readRef.current?.abort();exportRef.current?.abort();setDetail(null);setLoadedKey(null);setChecked([]);setSelectedId(null);setExporting(false);onDenied();},[onDenied]);
  const commands=useCommands({onDenied:deny,onDone:async()=>{await load();setSelectedId(null);setFeedback('');setReviewBase(null);},onConflict:async()=>{await load();taskDetail?.changed();}});
  const load=useCallback(async()=>{
    readRef.current?.abort();
    const controller=new AbortController(),seq=++sequence.current;readRef.current=controller;
    setLoading(true);
    try{
      const r=await tasksApi.r5Task(id,{page,limit,...filters},{signal:controller.signal});
      if(controller.signal.aborted||seq!==sequence.current)return;
      setDetail(r.data);setLoadedKey(requestKey);setError(null);
      setSelectedId(openId=>openId&&r.data.items.some(item=>item.id===openId)?openId:null);
    }catch(e){
      if(controller.signal.aborted||seq!==sequence.current)return;
      if(isRevoked(e))deny();else{setLoadedKey(null);setError(e.message);}
    }finally{if(!controller.signal.aborted&&seq===sequence.current)setLoading(false);}
  },[id,page,limit,filters,requestKey,deny]);
  useEffect(()=>{const timer=setTimeout(()=>{void load();},0);return()=>{clearTimeout(timer);readRef.current?.abort();};},[load,canonicalRevision]);
  useEffect(()=>()=>{exportRef.current?.abort();},[]);
  useEffect(()=>{
    if(demo)return;
    const timer=setInterval(()=>{if(document.visibilityState==='visible')load();},30000);
    return()=>clearInterval(timer);
  },[load,demo]);
  const current=loadedKey===requestKey;
  const showHistory=['VERIFIED','EXCLUDED'].includes(filters.outcome)||['VERIFIED','NOT_REQUIRED'].includes(filters.proofStatus);
  const historyHint='Select a Verified or Excluded outcome, or Verified or Not required recovery proof, to include historical items.';
  const selectedRow=current&&selectedId?detail.items.find(item=>item.id===selectedId):null;
  const changeFilter=(key,value)=>{setFilters(old=>({...old,[key]:value}));setPage(1);setChecked([]);setSelectedId(null);setExportError('');};
  const resetFilters=()=>{setFilters(emptyFilters());setSearchText('');setPage(1);setChecked([]);setSelectedId(null);setExportError('');};
  const download=async(selectedOnly,workbook=false)=>{
    if(!current||loading||exportRef.current||selectedOnly&&!checked.length)return;
    const c=new AbortController();exportRef.current=c;setExporting(true);setExportError('');
    try{
      const result=await tasksApi.r5Export(id,{format:workbook?'xlsx':format,filters,...(selectedOnly?{itemIds:checked}:{})},{signal:c.signal});
      if(!c.signal.aborted)saveAffectedFile(result.data);
    }catch(e){if(!c.signal.aborted){if(isRevoked(e))deny();else setExportError(e.message||'Unable to export affected ASINs.');}}
    finally{if(exportRef.current===c){exportRef.current=null;if(!c.signal.aborted)setExporting(false);}}
  };
  const handleBulkUpload=async()=>{
    if(!bulkFile||bulkLoading||!current||commands.pending)return;
    const request=bulkRequest.current||{file:bulkFile,id:exactId(),revision:detail.task.revision};
    bulkRequest.current=request;setBulkPending(true);
    const formData=new FormData();formData.append('bulkFile',request.file);
    formData.append('requestId',request.id);
    formData.append('expectedRevision',String(request.revision));
    setBulkLoading(true);setBulkError('');setBulkResult(null);
    try{
      const result=await tasksApi.r5BulkUpdate(id,formData);
      setBulkResult(result.data);bulkRequest.current=null;setBulkPending(false);setBulkFile(null);
      await load();
    }catch(e){
      if(isRevoked(e)){bulkRequest.current=null;setBulkPending(false);setBulkFile(null);deny();}else if(uncertain(e)||e.status===408){setBulkError('Upload result is uncertain. Retry the same workbook.');}else{bulkRequest.current=null;setBulkPending(false);setBulkError(e.message||'Bulk update failed.');await load();}
    }finally{setBulkLoading(false);}
  };
  const task=detail?.task,canWork=(demo||hasPermission('tasks_execute'))&&mode==='employee'&&['ASSIGNED','ACCEPTED','IN_PROGRESS','REWORK'].includes(task?.status);
  const canReview=mode==='review'&&task?.status==='SUBMITTED'&&Boolean(detail?.submitted);
  const revisionStale=Boolean(task&&Number.isInteger(canonicalRevision)&&canonicalRevision>task.revision);
  const reviewStale=Boolean(feedback.trim()&&reviewBase!==null&&reviewBase!==task?.revision);
  const taskCommand=action=>commands.send('task:'+action,{expectedRevision:task.revision,action},
    body=>tasksApi.r5Command(id,body));
  const review=decision=>commands.send('review:'+decision,{
      expectedRevision:task.revision,submissionId:detail.submitted.id,decision,feedback:feedback.trim()||null},
    body=>tasksApi.r5Review(id,body));
  const columns=[
    {title:'ASIN / SKU',dataIndex:'asin',key:'asin',width:165,fixed:'left',
      render:(v,r)=><div className="r5-cell-stack"><Button type="link" className="r5-link" onClick={()=>setSelectedId(r.id)}>{v}</Button>{r.sku&&<small>{r.sku}</small>}</div>},
    {title:'Resolution',key:'resolution',width:165,fixed:'left',render:(_,r)=>canWork&&task.status==='IN_PROGRESS'&&['OPEN','ESCALATED'].includes(r.outcome)?<div className="r5-cell-stack"><Button size="small" type="primary" disabled={loading||!!commands.pending||bulkLoading} onClick={()=>setSelectedId(r.id)}>{r.actionId?'Edit resolution':'Record resolution'}</Button>{r.needsAction===1&&<Tag color="orange">Action required</Tag>}</div>:<Button size="small" onClick={()=>setSelectedId(r.id)}>View details</Button>},
    {title:'Seller',key:'seller',width:190,render:(_,r)=><strong>{sellerName(r,detail)}</strong>},
    {title:'Brand',dataIndex:'brand',key:'brand',width:145,render:textValue},
    {title:'Recorded sold by',dataIndex:'recordedSoldBy',width:175,render:textValue},
    {title:'Current price',dataIndex:'currentPrice',width:130,render:money},
    {title:'Uploaded channel price',dataIndex:'channelPrice',width:150,render:money},
    {title:'Catalog stock',dataIndex:'stockLevel',width:115,render:textValue},
    {title:'Brand Central units',dataIndex:'dailyBrandQuantity',width:145,render:textValue},
    {title:'VC available units',dataIndex:'dailyVcQuantity',width:135,render:textValue},
    {title:'Daily inventory report',key:'dailyReport',width:205,render:(_,r)=><div className="r5-cell-stack"><strong>{inventoryComparison(r)}</strong>{r.inventoryReportDate&&<small>{r.inventoryReportDate} · Revision {r.inventoryRevision}</small>}</div>},
    {title:'Availability',key:'availability',width:205,render:(_,r)=><div className="r5-cell-stack"><strong>{textValue(r.availabilityStatus)}</strong>{r.availability&&<small>{r.availability}</small>}</div>},
    {title:'Business outcome',dataIndex:'outcome',key:'outcome',width:145,render:v=><StatePill state={v}/>},
    {title:'Recovery proof',dataIndex:'proofStatus',width:145,render:v=><StatePill state={v||'PENDING'}/>},
    {title:'Suspected cause',dataIndex:'suspectedCause',key:'suspectedCause',width:145,render:v=>v?.replaceAll('_',' ')||'Not recorded'},
    {title:'Current action',dataIndex:'disposition',key:'disposition',width:175,render:v=>v?.replaceAll('_',' ')||'Needs investigation'},
    {title:'Remarks',key:'remarks',width:250,render:(_,r)=><span className="r5-table-remarks" title={r.remarks||r.note||undefined}>{textValue(r.remarks??r.note)}</span>},
    {title:'Verification',dataIndex:'verificationState',key:'verificationState',width:150,render:v=><StatePill state={v||'NOT_SCHEDULED'}/>},
    {title:'Attempts',dataIndex:'attemptCount',key:'attemptCount',width:90,render:v=>v??0},
    {title:'Verification deadline',dataIndex:'verificationDeadline',key:'verificationDeadline',width:185,render:date},
    {title:'Catalog refreshed',dataIndex:'catalogUpdatedAt',width:185,render:date}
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
        message={task.verificationProviderEnabled?'Automatic recovery verification configured':'Automatic recovery proof is unavailable'}
        description={task.verificationProviderEnabled?
          'The system checks fresh Featured Offer ownership after submission. Missing or ambiguous merchant evidence is retried, not marked recovered.' :
          'The current adapter cannot independently verify fresh Featured Offer ownership. Jobs can retry and escalate, but cannot mark recovered without acceptable provider evidence.'}
        style={{marginBottom:16}}/>
      {Number(detail.summary?.missingMerchantMappings)>0&&<Alert type="warning" showIcon message={`${detail.summary.missingMerchantMappings} affected ASIN(s) have no pinned merchant IDs.`} description="These legacy records cannot be automatically verified. A new monitoring task uses the current approved vendor IDs; existing task history remains unchanged." style={{marginBottom:12}}/>}
      <Summary summary={detail.summary} businessOutcome={detail.businessOutcome}/>
      {task.catalogMonitoring&&detail.businessOutcome==='NOT_STARTED'&&<Alert type="info" showIcon message="Start the task to load Buy Box issues from the assigned sellers."/>}
      {task.catalogMonitoring&&detail.businessOutcome==='NO_REPORTED_ISSUES'&&<Alert type="info" showIcon message="No Buy Box issues reported in the stored catalog" description="This is a catalog check, not live recovery confirmation."/>}
      <div data-task-section="actions" className="r5-row r5-work-actions">
        {canWork&&task.status==='ASSIGNED'&&<Button type="primary" onClick={()=>taskCommand('ACCEPT')}
          disabled={!!commands.pending} loading={commands.busy}>Accept monitoring</Button>}
        {canWork&&task.status==='ACCEPTED'&&<Button type="primary" onClick={()=>taskCommand('START')}
          disabled={!!commands.pending} loading={commands.busy}>Start monitoring</Button>}
        {canWork&&task.status==='REWORK'&&<Button onClick={()=>taskCommand('RESTART_REWORK')}
          disabled={!!commands.pending} loading={commands.busy}>Start corrected investigation</Button>}
        {canWork&&task.status==='IN_PROGRESS'&&<Button type="primary" icon={<ShieldCheck size={14}/>}
          disabled={!!commands.pending||bulkLoading||bulkPending||!current||loading||Number(detail.summary?.needsAction)>0} loading={commands.busy}
          onClick={()=>taskCommand('SUBMIT')}>Submit and schedule verification</Button>}
      </div>
      {canReview&&<div className="r5-review-panel"><h3>Independent human work review</h3>
        <p>Approval accepts the employee's investigation. It does not certify Buy Box recovery.</p>
        <TextArea rows={2} maxLength={2000} value={feedback} disabled={commands.busy||Boolean(commands.pending)} onChange={e=>{setFeedback(e.target.value);if(reviewBase===null||!feedback.trim())setReviewBase(task.revision);}}
          placeholder="Required feedback when returning for rework"/>
        {(reviewStale||revisionStale)&&<Alert type="warning" showIcon message="Review the current submitted revision before deciding." action={<Button size="small" disabled={revisionStale||loading||Boolean(commands.pending)} onClick={()=>setReviewBase(task.revision)}>Use current revision</Button>}/>}
        <div className="r5-row"><Button type="primary" disabled={!!commands.pending||reviewStale||revisionStale||loading||!current}
          loading={commands.busy} onClick={()=>review('APPROVE_WORK')}>Accept submitted work</Button>
          <Button disabled={!!commands.pending||feedback.trim().length<5||reviewStale||revisionStale||loading||!current} loading={commands.busy}
          onClick={()=>review('RETURN_REWORK')}>Request corrected work</Button></div></div>}
      {canWork&&task.status==='IN_PROGRESS'&&Number(detail.summary?.needsAction)>0&&<Alert type="warning" showIcon message={`${detail.summary.needsAction} affected ASIN(s) need a saved resolution action before submission.`} action={<Button size="small" onClick={()=>{setFilters({...emptyFilters(),actionRequired:'YES'});setSearchText('');setPage(1);setChecked([]);setSelectedId(null);}}>Show pending actions</Button>}/>}
      <CommandNotice commands={commands}/>
      {canWork&&task.status==='IN_PROGRESS'&&<section className="r5-workbook" aria-label="Bulk resolution workbook">
        <header className="r5-workbook-header"><div><h3>Bulk resolution workbook</h3><p>Resolve multiple ASINs in Excel instead of opening each item.</p></div><Tag color={Number(detail.summary?.needsAction)>0?'orange':'green'}>{detail.summary?.needsAction??0} actions remaining</Tag></header>
        <div className="r5-workbook-grid">
          <div className="r5-workbook-step"><span className="r5-step-number">1</span><div><h4>Download Excel</h4><p>Includes affected data, resolution template and instructions. Uses current filters.</p><div className="r5-row"><Button icon={<Download size={15}/>} disabled={!current||loading||exporting||!detail.pagination?.total} onClick={()=>download(false,true)}>Download resolution workbook</Button><Button disabled={!current||loading||exporting||!checked.length} onClick={()=>download(true,true)}>Selected ({checked.length})</Button></div></div></div>
          <div className="r5-workbook-step"><span className="r5-step-number">2</span><div><h4>Complete and upload</h4><p>Fill the Resolution Template tab. Keep IDs unchanged. Blank rows are skipped.</p><label className="r5-file-picker"><Upload size={18}/><span>{bulkFile?bulkFile.name:'Choose completed workbook'}<small>Excel or CSV · Up to 20 MB</small></span><input aria-label="Choose completed workbook" type="file" accept=".xlsx,.xls,.csv" key={bulkResult?.revision??'initial'} onChange={e=>{bulkRequest.current=null;setBulkPending(false);setBulkFile(e.target.files?.[0]||null);}} disabled={bulkLoading||bulkPending}/></label><Button type="primary" icon={<Upload size={14}/>} loading={bulkLoading} disabled={!bulkFile||bulkLoading||!current||!!commands.pending} onClick={handleBulkUpload}>{bulkPending?'Retry same workbook':'Apply resolution workbook'}</Button></div></div>
        </div>
        {bulkError&&<Alert type="error" showIcon message={bulkError}/>}
        {bulkResult&&<div className="r5-workbook-result" role="status"><Alert type={bulkResult.errorCount?'warning':'success'} showIcon message={`Workbook processed: ${bulkResult.updatedCount} updated, ${bulkResult.skippedCount} skipped, ${bulkResult.errorCount} errors. ${bulkResult.remainingActions} actions remaining.`}/>{bulkResult.errors?.length>0&&<details><summary>View row errors ({bulkResult.errors.length})</summary><ul>{bulkResult.errors.map((e,i)=><li key={i}>Row {e.row}: {e.asin||''} {e.error}</li>)}</ul></details>}</div>}
      </section>}
      <div data-task-section="items" className="r5-table-head">
        <div className="r5-row r5-row--between"><div><h3>{showHistory?'Pinned ASIN history':'Affected ASINs'}</h3><p>{showHistory
          ?'These filters include historical task records, including ASINs currently owned by a tracked vendor.'
          :`Current catalog ownership determines which pinned ASINs appear here.${current && detail.items.length ? ' '+historyHint : ''}`}</p></div><Typography.Text type="secondary">{current?String(detail.pagination?.total??0)+' matching ASINs':'Loading matching ASINs'}</Typography.Text></div>
        <p className="r5-muted">Brand Central and VC quantities come from the latest published Inventory report for each seller. The report date and revision identify its source. Catalog stock, price and availability fall back to their opening values when the catalog lacks a value. {!demo&&hasPermission('inventoryreport_view')&&<a href="/inventory">Open Inventory</a>}</p>
        <div className="r5-filter-grid">
          <label className="r5-field"><span>Search ASINs</span><Input.Search type="search" aria-label="Search affected ASINs" maxLength={120} allowClear value={searchText} disabled={exporting} placeholder="ASIN, SKU, seller, brand" onChange={e=>{setSearchText(e.target.value);if(!e.target.value)changeFilter('search','');}} onSearch={v=>changeFilter('search',v.trim())}/></label>
          <label className="r5-field"><span>Seller</span><Select aria-label="Filter seller" disabled={exporting} value={filters.sellerId} onChange={v=>changeFilter('sellerId',v)} options={[{value:'',label:'All assigned sellers'},...detail.sellers.map(s=>({value:s.id,label:s.name||'Seller name unavailable'}))]}/></label>
          <label className="r5-field"><span>Outcome</span><Select aria-label="Filter business outcome" disabled={exporting} value={filters.outcome} onChange={v=>changeFilter('outcome',v)} options={filterOptions('All business outcomes',['OPEN','VERIFIED','ESCALATED','EXCLUDED'])}/></label>
          <label className="r5-field"><span>Catalog stock quantity</span><Select aria-label="Filter stock" disabled={exporting} value={filters.stock} onChange={v=>changeFilter('stock',v)} options={[{value:'',label:'All stock quantities'},{value:'IN_STOCK',label:'Positive quantity'},{value:'OUT_OF_STOCK',label:'Zero quantity'},{value:'UNKNOWN',label:'Quantity unknown'}]}/></label>
          <label className="r5-field"><span>Suspected cause</span><Select aria-label="Filter suspected cause" disabled={exporting} value={filters.cause} onChange={v=>changeFilter('cause',v)} options={filterOptions('All causes',[...CAUSES,'NOT_RECORDED'])}/></label>
          <label className="r5-field"><span>Action</span><Select aria-label="Filter action" disabled={exporting} value={filters.disposition} onChange={v=>changeFilter('disposition',v)} options={filterOptions('All actions',[...ACTIONS,'NOT_RECORDED'])}/></label>
          <label className="r5-field"><span>Recovery proof</span><Select aria-label="Filter recovery proof" disabled={exporting} value={filters.proofStatus} onChange={v=>changeFilter('proofStatus',v)} options={filterOptions('All proof states',['PENDING','VERIFIED','UNAVAILABLE','NOT_VERIFIED','NOT_REQUIRED'])}/></label>
          <label className="r5-field"><span>Resolution status</span><Select aria-label="Filter resolution status" value={filters.actionRequired} disabled={exporting} onChange={v=>changeFilter('actionRequired',v)} options={[{value:'',label:'All resolution statuses'},{value:'YES',label:'Action required'},{value:'NO',label:'Action recorded / not required'}]}/></label>
          <div className="r5-filter-reset"><Button disabled={exporting} onClick={resetFilters}>Clear filters</Button></div>
        </div>
        <div className="r5-row r5-row--between r5-selection-toolbar">
          <div className="r5-row"><Typography.Text strong>{checked.length} selected</Typography.Text><Typography.Text type="secondary">Checkbox selects current page; selections carry across pages.</Typography.Text><Button type="link" disabled={!checked.length||exporting} onClick={()=>setChecked([])}>Clear selection</Button></div>
          <div className="r5-row"><Select aria-label="Export format" value={format} disabled={exporting} options={[{value:'xlsx',label:'Excel (.xlsx)'},{value:'csv',label:'CSV'},{value:'json',label:'JSON'}]} onChange={setFormat}/>
          <Button icon={<Download size={14}/>} loading={exporting} disabled={!current||loading||exporting||!checked.length} onClick={()=>download(true)}>Export selected</Button>
          <Button type="primary" icon={<Download size={14}/>} loading={exporting} disabled={!current||loading||exporting||!(detail.pagination?.total>0)} onClick={()=>download(false)}>Export filtered</Button></div>
        </div>
        {exportError&&<Alert type="error" showIcon message={exportError}/>}

      </div>
      <div className="r5-table-wrap"><Table size="small" rowKey="id" columns={columns} dataSource={current?detail.items:[]} loading={loading}
        locale={{emptyText:showHistory ? 'No pinned history matches these filters.' : <div><span>No affected ASINs match these filters.</span><p>{historyHint}</p></div>}}
        rowSelection={{fixed:true,preserveSelectedRowKeys:true,selectedRowKeys:checked,onChange:keys=>setChecked(keys),getCheckboxProps:()=>({disabled:exporting||!current||loading})}}
        scroll={{x:3215}} pagination={{pageSize:limit,current:page,total:current?detail.pagination?.total||0:0,
          showSizeChanger:true,pageSizeOptions:[25,50,100],onChange:(next,size)=>{if(exporting)return;setPage(size===limit?next:1);setLimit(size);}}}/></div>
      {detail.escalations?.length>0&&<section className="r5-section"><h3>Manager escalation queue</h3>
        {detail.escalations.map(e=><div className="r5-history-item" key={e.id}><b>{e.reason.replaceAll('_',' ')}</b>
          <p>Item {e.itemId} | Responsible reviewer {e.reviewerId||'Current reviewer unavailable'}</p>
          <small>Fallback {e.fallbackQueue} | {date(e.createdAtUtc)}</small></div>)}</section>}
      {detail.reviews?.length>0&&<section className="r5-section"><h3>Human review history</h3>
        {detail.reviews.map(r=><div className="r5-history-item" key={r.id}><b>{r.decision.replaceAll('_',' ')}</b>
          <p>{r.feedback||'No additional note'}</p><small>{date(r.createdAtUtc)}</small></div>)}</section>}
      <ItemPanel key={selectedId} record={selectedRow} detail={detail} canExecute={canWork}
        onClose={()=>setSelectedId(null)} onChange={load} onDenied={onDenied}/>
    </>}
  </section>;
}
function ManagerSetup({onDenied,onOpen}){
 const tasksApi=useWorkflowApi();
  const [versions,setVersions]=useState([]),[work,setWork]=useState([]),[selected,setSelected]=useState('');
  const [policyState,setPolicyState]=useState(null),[error,setError]=useState(null),[loading,setLoading]=useState(true);
  const [notice,setNotice]=useState(null),[assignOpen,setAssignOpen]=useState(false);
  const navigate=useNavigate();
  const refresh=useCallback(async()=>{
    setLoading(true);
    try{
      const [vs,ts]=await Promise.all([tasksApi.canonicalVersions({limit:100}),tasksApi.r5Tasks('management')]);
      setVersions((vs.data.versions||[]).filter(v=>v.profileKey==='BUY_BOX_RECOVERY'));
      setWork(ts.data.tasks||[]);setError(null);
    }catch(e){if(isRevoked(e))onDenied();else setError(e.message);}
    finally{setLoading(false);}
  },[onDenied]);
  useEffect(()=>{refresh();},[refresh]);
  useEffect(()=>{
    if(!selected)return;
    let active=true;setPolicyState(null);
    const v=versions.find(v=>v.id===selected);
    if(!v)return;
    const requests=[tasksApi.canonicalVersion(v.templateId,v.id)];
    if(v.status==='PUBLISHED')requests.push(tasksApi.r5Policy(v.id));
    Promise.all(requests).then(result=>{
      if(!active)return;
      setPolicyState({definition:result[0].data.definition,published:result[1]?.data?.config||null});
    }).catch(e=>{if(active){if(isRevoked(e))onDenied();else setError(e.message);}});
    return()=>{active=false;};
  },[selected,versions,onDenied]);
  const commands=useCommands({onDenied,onDone:async data=>{
    setNotice(data?.status==='PUBLISHED'?'Buy Box template published. You can now assign it to authorized sellers.':'Saved.');
    await refresh();
  }});
  const selectedVersion=versions.find(v=>v.id===selected);
  const template=selectedVersion&&policyState?.definition?reusableTemplate({...selectedVersion,definition:policyState.definition}):null;
  function publish(){
    if(!selectedVersion)return;
    commands.send('publish:'+selectedVersion.id,{expectedRevision:selectedVersion.revision},
      body=>tasksApi.r5Publish(selectedVersion.id,body));
  }
  return <div className="r5-manager">
    <section className="r5-section"><div className="r5-row r5-row--between">
      <h3>Buy Box task setup</h3><Button size="small" icon={<RefreshCw size={14}/>}
        onClick={refresh} disabled={commands.busy||!!commands.pending}>Reload</Button></div>
      <p className="r5-muted">Publish the reusable task once. The assigned sellers determine the products to check when work starts.</p>
      {loading?<Spin/>:<label className="r5-field"><span>Buy Box template</span>
        <Select showSearch optionFilterProp="label" value={selected||undefined} onChange={setSelected}
          disabled={commands.busy||!!commands.pending}
          placeholder="Choose a saved Buy Box template" options={versions.map(v=>({
            value:v.id,label:`${v.name} v${v.version} (${v.status})`}))}/></label>}
      {selectedVersion&&<>
        <Alert type="info" showIcon message={selectedVersion.status==='DRAFT'?'Ready to publish your saved task settings':'Template published'}
          description="RetailOps manages the verification settings. No merchant IDs or retry timings are required in this form." style={{marginBottom:13}}/>
        <Alert type="warning" showIcon message="Live recovery verification is not connected"
          description="Stored Buy Box indicators identify products for investigation. They do not prove a recovery. Unverified issues remain for follow-up or supervisor review." style={{marginBottom:13}}/>
        {selectedVersion.status==='DRAFT'&&<>
          {!selectedVersion.readiness?.policyComplete&&<Alert type="warning" showIcon message="Complete the saved template work settings first."
            action={<Button size="small" disabled={commands.busy||!!commands.pending} onClick={()=>navigate('/tasks/templates')}>Open Task Templates</Button>} style={{marginBottom:12}}/>}
          <Button type="primary" loading={commands.busy} disabled={!!commands.pending||!selectedVersion.readiness?.policyComplete||!policyState}
            onClick={publish}>Publish template</Button>
        </>}
        {selectedVersion.status==='PUBLISHED'&&<section className="r5-section">
          <h3>Assign Buy Box check</h3>
          <p className="r5-muted">Select the sellers and due date. RetailOps finds the eligible employee and their supervisor.</p>
          <Button type="primary" disabled={!template||!policyState?.published} onClick={()=>setAssignOpen(true)}>Create task</Button>
        </section>}
      </>}
    </section>
    <CommandNotice commands={commands}/>
    {error&&<Alert type="error" showIcon message={error}/>}
    {notice&&<Alert type="success" showIcon message={notice}/>}
    <section className="r5-section"><h3>Assigned monitoring tasks</h3>
      {work.length?<div className="r5-task-list">{work.map(t=><Button block key={t.id}
        onClick={()=>onOpen?.(t.id)}><span>{t.title} | {t.status}</span></Button>)}</div>:
        <Empty description="No Buy Box monitoring tasks" image={Empty.PRESENTED_IMAGE_SIMPLE}/>}
    </section>
    {assignOpen&&template&&<CreateTaskModal initialTemplate={template} onDenied={onDenied}
      onClose={()=>setAssignOpen(false)} onCreated={task=>{setAssignOpen(false);onOpen?.(task.id);refresh();}}/>}
  </div>;
}
function BuyBoxTaskFrame(props){
 return <TaskDetailEntry taskId={props.id} mode={props.mode} onBack={props.onBack} onDenied={props.onDenied} render={(onBack,onDenied)=><RawBuyBoxTaskFrame key={props.id+'-'+props.mode} {...props} onBack={onBack} onDenied={onDenied}/>}/>;
}
export function TaskDetailWork({taskId,mode,onBack,onDenied}){
 return <RawBuyBoxTaskFrame key={taskId+'-'+mode} id={taskId} mode={mode==='management'?'manager':mode} onBack={onBack} onDenied={onDenied}/>;
}

export default function BuyBoxR5Page(){
 const tasksApi=useWorkflowApi();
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
