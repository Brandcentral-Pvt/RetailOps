import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Input,InputNumber,Modal,Pagination,Radio,Select,Space,Spin,Tag,Typography} from 'antd';
import {Plus,Trash2} from 'lucide-react';
import tasksApi from '../services/tasksApi';
import {TaskSellerSelect} from './TaskWorkspaceUi';
import TaskTeamSelect from './TaskTeamSelect';
import {requestId} from '../utils/canonicalStudio';
import './createTaskModal.css';
import {managementDefaults} from '../utils/r4WorkflowStarter.mjs';
const kinds=[{value:'TEXT',label:'Text answer'},{value:'DECIMAL',label:'Number'},{value:'BOOLEAN',label:'Yes or no'},{value:'DATE',label:'Date'}];
const step=()=>({key:requestId('step'),title:'',instructions:'',outputKind:'TEXT',required:true});
const initialCustom=()=>({name:'',description:'',priority:'P3',criteria:'',calendarId:'',workingMinutes:60,minimumEvidence:0,deliverableKind:'TEXT',deliverableLabel:'Work summary',activities:[step()]});
const initialExtra=()=>managementDefaults(null);
const revoked=e=>[401,403].includes(e?.status);
const uncertain=e=>!e?.status||e.status===408||e.status>=500;
function Field({label,required,children,wide=false}){return <label className={'r23-field'+(wide?' r23-wide':'')}><span>{label}{required&&<span className="r23-required"> *</span>}</span>{children}</label>;}
function ResultFields({value,onChange,disabled,minimum=0}){
 return <div className="r23-grid">
  <Field label="Final result type" required><Select value={value.deliverableKind} disabled={disabled} options={kinds} onChange={v=>onChange('deliverableKind',v)}/></Field>
  <Field label="Final result name" required><Input value={value.deliverableLabel} disabled={disabled} maxLength={180} onChange={e=>onChange('deliverableLabel',e.target.value)}/></Field>
  <Field label="Required proof files"><InputNumber value={value.minimumEvidence} min={minimum} max={5} precision={0} disabled={disabled} onChange={v=>onChange('minimumEvidence',v)}/></Field>
 </div>;
}
function ReportFields({seller,name,value,onChange,ads,disabled,onDenied}){
 const [result,setResult]=useState(null);
 const current=result?.seller===seller?result:null;
 const destinations=current?.destinations||[],error=current?.error||'',loading=!current;
 useEffect(()=>{let live=true;const c=new AbortController();
  tasksApi.r13Destinations(seller,{signal:c.signal}).then(r=>{if(live)setResult({seller,destinations:r.data?.destinations||[]});}).catch(e=>{if(live&&!c.signal.aborted){setResult({seller,error:e.message});if(revoked(e))onDenied();}});
  return()=>{live=false;c.abort();};
 },[seller,onDenied]);
 return <div className="r23-activity"><strong>{name||seller}</strong><div className="r23-grid">
  {ads&&<><Field label="Advertising account reference" required><Input disabled={disabled} value={value.walletAccountRef||''} maxLength={100} onChange={e=>onChange('walletAccountRef',e.target.value)}/></Field>
   <Field label="Wallet threshold (paise)"><InputNumber disabled={disabled} min={0} max={1000000000000} precision={0} value={value.walletThresholdMinor??null} onChange={v=>onChange('walletThresholdMinor',v)}/></Field></>}
  <Field label="Approved report delivery destination" wide><Select disabled={disabled} loading={loading} allowClear value={value.destinationId||undefined} options={destinations.map(d=>({value:d.id,label:d.label+' / '+d.channel}))} onChange={v=>onChange('destinationId',v||null)}/></Field>
 </div>{error&&<Alert type="error" message={error}/>}</div>;
}
export default function CreateTaskModal({onClose,onCreated,onDenied,initialTemplate=null,initialMode='TEMPLATE'}){
 const [mode,setMode]=useState(initialMode==='CUSTOM'&&!initialTemplate?'CUSTOM':'TEMPLATE'),[versionResult,setVersionResult]=useState(null),[version,setVersion]=useState(initialTemplate),[page,setPage]=useState(1),[search,setSearch]=useState('');
 const [scope,setScope]=useState(initialTemplate?.scope||'SELLER'),[teamId,setTeamId]=useState('');
 const [sellerIds,setSellerIds]=useState([]),[routing,setRouting]=useState(null),[selection,setSelection]=useState(null);
 const [custom,setCustom]=useState(initialCustom),[extras,setExtras]=useState(()=>managementDefaults(initialTemplate)),[reportDate,setReportDate]=useState(''),[brands,setBrands]=useState({}),[due,setDue]=useState('');
 const [calendarResult,setCalendarResult]=useState(null),[calendarPage,setCalendarPage]=useState(1),[knownCalendar,setKnownCalendar]=useState(null);
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[pending,setPending]=useState(null),[attempt,setAttempt]=useState(0);
 const locked=busy||!!pending,lock=useRef(false),alive=useRef(true);
 const fail=useCallback(e=>{if(revoked(e)){onDenied();return;}setError(e?.message||'Task creation is temporarily unavailable.');},[onDenied]);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 useEffect(()=>{if(!pending)return;const guard=e=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',guard);return()=>window.removeEventListener('beforeunload',guard);},[pending]);
 const versionKey=JSON.stringify([mode,page,search,attempt]),calendarKey=JSON.stringify([mode,calendarPage,attempt]);
 const currentVersions=versionResult?.key===versionKey?versionResult:null,currentCalendars=calendarResult?.key===calendarKey?calendarResult:null;
 const versions=currentVersions?.rows||[],total=currentVersions?.total||0,versionBusy=mode==='TEMPLATE'&&!initialTemplate&&!currentVersions;
 const calendars=currentCalendars?.rows||[],calendarTotal=currentCalendars?.total||0,calendarBusy=mode==='CUSTOM'&&!currentCalendars;
 useEffect(()=>{if(mode!=='TEMPLATE'||initialTemplate)return;let live=true;const c=new AbortController();
  tasksApi.r23Templates({page,limit:25,search},{signal:c.signal}).then(r=>{if(live)setVersionResult({key:versionKey,rows:r.data.templates,total:r.data.pagination.total});}).catch(e=>{if(live&&!c.signal.aborted){setVersionResult({key:versionKey});fail(e);}});
  return()=>{live=false;c.abort();};
 },[mode,page,search,versionKey,fail,initialTemplate]);
 useEffect(()=>{if(mode!=='CUSTOM')return;let live=true;
  tasksApi.r4Calendars(calendarPage,25).then(r=>{if(live)setCalendarResult({key:calendarKey,rows:r.data.calendars||[],total:r.data.pagination?.total||0});}).catch(e=>{if(live){setCalendarResult({key:calendarKey});fail(e);}});
  return()=>{live=false;};
 },[mode,calendarPage,calendarKey,fail]);
 const routeKey=JSON.stringify([mode,version?.id||null,scope,teamId,[...sellerIds].sort(),attempt]);
 const routeRequired=(scope==='TEAM'?!!teamId:sellerIds.length>0)&&(mode!=='TEMPLATE'||!!version);
 const current=routing?.key===routeKey?routing:null,routes=useMemo(()=>current?.routes||[],[current]);
 const routeBusy=routeRequired&&!current;
 const worker=selection?.key===routeKey?selection.worker:'',reviewer=selection?.key===routeKey?selection.reviewer:'';
 const setReviewer=id=>setSelection(old=>({key:routeKey,worker:old?.key===routeKey?old.worker:'',reviewer:id}));
 useEffect(()=>{let live=true;const c=new AbortController();
  if(!routeRequired)return()=>c.abort();
  tasksApi.r23Routing(scope==='TEAM'?[]:sellerIds,mode==='TEMPLATE'?version.id:null,{signal:c.signal,...(scope==='TEAM'?{teamId}:{})}).then(r=>{
   if(!live||c.signal.aborted)return;
   const routes=r.data.routes;if(!Array.isArray(routes))throw Error('Invalid assignment options.');
   setRouting({...r.data,key:routeKey});setError('');
   const workers=[...new Set(routes.map(x=>x.assigneeId))];
   const assignee=workers.length===1?workers[0]:'',supervisors=routes.filter(x=>x.assigneeId===assignee);
   setSelection({key:routeKey,worker:assignee,reviewer:supervisors.length===1?supervisors[0].reviewerId:''});
  }).catch(e=>{if(live&&!c.signal.aborted){setRouting({key:routeKey,routes:[]});fail(e);}});
  return()=>{live=false;c.abort();};
 },[routeKey,routeRequired,scope,sellerIds,mode,version?.id,teamId,fail]);
 const workers=useMemo(()=>[...new Map(routes.map(r=>[r.assigneeId,{value:r.assigneeId,label:r.assigneeName}])).values()],[routes]);
 const supervisors=routes.filter(r=>r.assigneeId===worker).map(r=>({value:r.reviewerId,label:r.reviewerName}));
 const validRoute=routes.some(r=>r.assigneeId===worker&&r.reviewerId===reviewer);
 const selectWorker=id=>{const eligible=routes.filter(r=>r.assigneeId===id);setSelection({key:routeKey,worker:id,reviewer:eligible.length===1?eligible[0].reviewerId:''});};
 const updateCustom=(k,v)=>setCustom(old=>({...old,[k]:v}));
 const updateExtra=(k,v)=>setExtras(old=>({...old,[k]:v}));
 const chooseVersion=id=>{const v=versions.find(x=>x.id===id)||null;setVersion(v);setScope(v?.scope||'SELLER');setSellerIds([]);setTeamId('');setBrands({});setReportDate('');setExtras(managementDefaults(v));};
 const chooseMode=v=>{setMode(v);setVersion(null);setScope('SELLER');setTeamId('');setSellerIds([]);setRouting(null);setSelection(null);setError('');setCustom(initialCustom());setExtras(initialExtra());setBrands({});setReportDate('');};
 const isManagement=mode==='TEMPLATE'&&version?.profileKey==='MANAGEMENT_REQUEST',ads=version?.profileKey==='ADS_WALLET_REPORT',report=mode==='TEMPLATE'&&(ads||version?.profileKey==='GMS_DAILY_REPORT');
 const completeCustom=custom.name.trim()&&custom.description.trim().length>=8&&custom.criteria.trim().length>=8&&custom.calendarId&&Number.isInteger(custom.workingMinutes)&&custom.workingMinutes>0&&Number.isInteger(custom.minimumEvidence)&&custom.deliverableLabel.trim().length>=5&&custom.activities.some(a=>a.required)&&custom.activities.every(a=>a.title.trim()&&a.instructions.trim());
 const completeExtras=!isManagement||(extras.objective.trim().length>=8&&extras.successCriteria.trim().length>=8&&extras.deliverableLabel.trim().length>=5&&Number.isInteger(extras.minimumEvidence)&&extras.minimumEvidence>=(version.minimumEvidence||0));
 const ready=validRoute&&!routeBusy&&due&&(mode==='CUSTOM'?completeCustom:!!version&&completeExtras&&(!report||reportDate&&(!ads||sellerIds.every(id=>brands[id]?.walletAccountRef?.trim()))));
 function payload(){
  const d=new Date(due);if(!Number.isFinite(d.getTime())||d.getTime()<=Date.now())throw Error('Choose a future due date and time.');
  const workflowExtras=isManagement?extras:report?{reportDate,brandConfigs:sellerIds.map(sellerId=>({sellerId,walletAccountRef:ads?brands[sellerId]?.walletAccountRef?.trim()||null:null,walletThresholdMinor:ads?brands[sellerId]?.walletThresholdMinor??null:null,destinationId:brands[sellerId]?.destinationId||null}))}:{};
  return {requestId:requestId('create'),expectedRevision:0,mode,versionId:mode==='TEMPLATE'?version.id:null,sellerIds:scope==='TEAM'?[]:sellerIds,...(scope==='TEAM'?{teamId}:{}),assigneeId:worker,reviewerId:reviewer,dueAtUtc:d.toISOString(),custom:mode==='CUSTOM'?{...custom,activities:custom.activities.map(a=>Object.fromEntries(Object.entries(a).filter(([field])=>field!=='key')))}:null,extras:workflowExtras};
 }
 async function submit(){
  if(lock.current||(!ready&&!pending))return;
  let command;try{command=pending||payload();}catch(e){fail(e);return;}
  lock.current=true;setBusy(true);setPending(command);setError('');
  try{const r=await tasksApi.r23Create(command);if(alive.current){setPending(null);onCreated(r.data);}}
  catch(e){if(alive.current){if(!uncertain(e))setPending(null);fail(e);}}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 const shownVersions=version&&!versions.some(v=>v.id===version.id)?[version,...versions]:versions;
 const shownCalendars=knownCalendar&&!calendars.some(c=>c.id===knownCalendar.id)?[knownCalendar,...calendars]:calendars;
 return <Modal open centered width={760} title="Create task" onCancel={locked?undefined:onClose} closable={!locked} keyboard={!locked} maskClosable={false} destroyOnHidden
  styles={{body:{maxHeight:'min(70vh, 760px)',overflowY:'auto',paddingRight:8}}} footer={<Space><Button disabled={locked} onClick={onClose}>Cancel</Button><Button type="primary" aria-label={pending?'Retry same request':'Create task'} aria-busy={busy} data-testid="r23-create-submit" loading={busy} disabled={!pending&&!ready} onClick={submit}>{pending?'Retry same request':'Create task'}</Button></Space>}>
  <div className="r23-stack" data-testid="create-task-modal">
   {error&&<Alert type="error" showIcon message={error} action={!locked&&<Button size="small" onClick={()=>setAttempt(a=>a+1)}>Refresh choices</Button>}/>}
   {pending&&<Alert type="warning" showIcon message="Creation result not confirmed" description="Retry the exact request. Do not create a duplicate task."/>}
   <Radio.Group value={mode} disabled={locked||Boolean(initialTemplate)} onChange={e=>chooseMode(e.target.value)} optionType="button" buttonStyle="solid" options={[{label:'Use template',value:'TEMPLATE'},{label:'Custom task',value:'CUSTOM'}]}/>
   {mode==='TEMPLATE'?<section className="r23-section"><h3>Task template</h3>{initialTemplate&&<Alert type="info" showIcon message="Assignment is pinned to the published version you opened."/>}
    {!initialTemplate&&<Field label="Find published template"><Input.Search disabled={locked} placeholder="Search by name" maxLength={100} onSearch={v=>{setPage(1);setSearch(v);}}/></Field>}
    <Field label="Template" required><Select disabled={locked||Boolean(initialTemplate)} loading={versionBusy} value={version?.id} placeholder="Choose template" options={shownVersions.map(v=>({value:v.id,label:v.name+' (v'+v.version+')'}))} onChange={chooseVersion}/></Field>
    {!initialTemplate&&<Pagination size="small" current={page} pageSize={25} total={total} showSizeChanger={false} disabled={locked} onChange={setPage}/>}
    {version&&<div className="r23-preview"><Space wrap><Tag>{version.priority}</Tag><Typography.Text>{version.activities} saved activities</Typography.Text></Space>{version.description&&<p>{version.description}</p>}<Typography.Text type="secondary">The published workflow, completion rules and verification remain unchanged.</Typography.Text></div>}
   </section>:<section className="r23-section"><h3>Task details</h3>
    <Field label="Task name" required><Input disabled={locked} value={custom.name} maxLength={180} onChange={e=>updateCustom('name',e.target.value)}/></Field>
    <Field label="Instructions" required><Input.TextArea disabled={locked} rows={3} value={custom.description} maxLength={1500} onChange={e=>updateCustom('description',e.target.value)}/></Field>
    <Field label="What counts as complete?" required><Input.TextArea disabled={locked} rows={2} value={custom.criteria} maxLength={3000} onChange={e=>updateCustom('criteria',e.target.value)}/></Field>
    <div className="r23-grid"><Field label="Priority" required><Select disabled={locked} value={custom.priority} options={[{value:'P1',label:'Urgent'},{value:'P2',label:'High'},{value:'P3',label:'Normal'},{value:'P4',label:'Low'}]} onChange={v=>updateCustom('priority',v)}/></Field>
     <Field label="Working time (minutes)" required><InputNumber disabled={locked} value={custom.workingMinutes} min={1} max={525600} precision={0} onChange={v=>updateCustom('workingMinutes',v)}/></Field>
     <Field label="Business calendar" required wide><Select disabled={locked} loading={calendarBusy} value={custom.calendarId||undefined} options={shownCalendars.map(c=>({value:c.id,label:c.name+' / '+c.timeZone}))} onChange={v=>{updateCustom('calendarId',v);setKnownCalendar(calendars.find(c=>c.id===v));}}/><Pagination size="small" current={calendarPage} pageSize={25} total={calendarTotal} disabled={locked} showSizeChanger={false} onChange={setCalendarPage}/></Field></div>
    <h3>Activities</h3>
    {custom.activities.map((a,i)=><div className="r23-activity" key={a.key}><div className="r23-row"><strong>Activity {i+1}</strong><Button type="text" danger icon={<Trash2 size={15}/>} aria-label={'Remove activity '+(i+1)} disabled={locked||custom.activities.length===1} onClick={()=>updateCustom('activities',custom.activities.filter(x=>x.key!==a.key))}/></div>
     <Field label="Activity name" required><Input disabled={locked} value={a.title} maxLength={180} onChange={e=>updateCustom('activities',custom.activities.map(x=>x.key===a.key?{...x,title:e.target.value}:x))}/></Field>
     <Field label="Activity instructions" required><Input.TextArea disabled={locked} value={a.instructions} rows={2} maxLength={5000} onChange={e=>updateCustom('activities',custom.activities.map(x=>x.key===a.key?{...x,instructions:e.target.value}:x))}/></Field>
     <div className="r23-grid"><Field label="Answer type"><Select disabled={locked} value={a.outputKind} options={[...kinds,{value:'LINK',label:'Website link'}]} onChange={v=>updateCustom('activities',custom.activities.map(x=>x.key===a.key?{...x,outputKind:v}:x))}/></Field>
      <Checkbox disabled={locked} checked={a.required} onChange={e=>updateCustom('activities',custom.activities.map(x=>x.key===a.key?{...x,required:e.target.checked}:x))}>Required activity</Checkbox></div>
    </div>)}
    <Button disabled={locked||custom.activities.length>=50} icon={<Plus size={15}/>} onClick={()=>updateCustom('activities',[...custom.activities,step()])}>Add activity</Button>
    <ResultFields value={custom} onChange={updateCustom} disabled={locked}/>
   </section>}
   <section className="r23-section"><h3>Assignment</h3>
    {mode==='CUSTOM'?<Field label="Task scope" required><Radio.Group value={scope} disabled={locked} onChange={e=>{setScope(e.target.value);setSellerIds([]);setTeamId('');}} options={[{value:'SELLER',label:'Seller work'},{value:'TEAM',label:'Internal team work'}]}/></Field>:<Typography.Text type="secondary">{scope==='TEAM'?'Internal team template':'Seller-based template'}</Typography.Text>}
    {scope==='TEAM'?<Field label="Responsible team / department" required><TaskTeamSelect value={teamId} onChange={setTeamId} disabled={locked} onDenied={onDenied}/></Field>:<Field label="Seller(s)" required><TaskSellerSelect disabled={locked} value={sellerIds} mode="multiple" maxCount={20} onDenied={onDenied} onChange={setSellerIds} placeholder="Choose authorized sellers"/></Field>}
    {routeBusy?<Spin size="small"/>:current&&!routes.length?<Alert showIcon type="warning" message="No eligible employee and supervisor" description={<div data-testid="r35-routing-diagnostics">{Array.isArray(current.diagnostics?.reasons)&&current.diagnostics.reasons.length?<ul style={{paddingInlineStart:18,marginBlock:8}}>{current.diagnostics.reasons.map(r=><li key={r.code}><strong>{r.message}</strong>{Array.isArray(r.examples)&&r.examples.length>0&&<div>{r.examples.join('; ')}{r.count>r.examples.length?' (and other affected mappings)':''}</div>}</li>)}</ul>:<p>Check seller or team membership, supervisor permissions and assignment availability. The selected scope must have an eligible employee and supervisor.</p>}<Typography.Text type="secondary">Correct the indicated organization settings, then refresh. No permissions or assignments are changed here.</Typography.Text></div>} action={<Button size="small" disabled={locked} onClick={()=>setAttempt(a=>a+1)}>Refresh assignment</Button>}/>:null}
    <div className="r23-grid"><Field label="Assigned employee" required><Select disabled={locked||routeBusy||!workers.length} value={worker||undefined} options={workers} placeholder="Select seller first" onChange={selectWorker}/></Field>
     <Field label="Supervisor (reviewer)" required><Select disabled={locked||routeBusy||supervisors.length<=1} value={reviewer||undefined} options={supervisors} placeholder="Resolved from employee" onChange={setReviewer}/></Field></div>
    <Typography.Text type="secondary">The server rechecks the selected team or seller scope and current supervisor before creation.</Typography.Text>
    <Field label="Due date and time (local time)" required><Input type="datetime-local" disabled={locked} value={due} onChange={e=>setDue(e.target.value)}/></Field>
   </section>
   {isManagement&&<section className="r23-section"><h3>Work details</h3>
    <Field label="Task instructions" required><Input.TextArea disabled={locked} rows={3} value={extras.objective} maxLength={1500} onChange={e=>updateExtra('objective',e.target.value)}/></Field>
    <Field label="Completion requirements" required><Input.TextArea disabled={locked} rows={2} value={extras.successCriteria} maxLength={3000} onChange={e=>updateExtra('successCriteria',e.target.value)}/></Field>
    <ResultFields value={extras} onChange={updateExtra} minimum={version.minimumEvidence||0} disabled={locked}/>
   </section>}
   {report&&<section className="r23-section"><h3>Report details</h3>
    <Field label="Report date" required><Input type="date" value={reportDate} disabled={locked} onChange={e=>setReportDate(e.target.value)}/></Field>
    {sellerIds.map(id=><ReportFields key={id} seller={id} name={current?.sellers?.find(s=>s.id===id)?.name} ads={ads} value={brands[id]||{}} disabled={locked} onDenied={onDenied} onChange={(k,v)=>setBrands(old=>({...old,[id]:{...old[id],[k]:v}}))}/>)}
   </section>}
  </div>
 </Modal>;
}
