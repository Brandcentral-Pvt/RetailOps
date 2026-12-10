import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Empty,Input,InputNumber,Pagination,Select,Space,Spin,Tag,Typography} from 'antd';
import {TaskTable as Table,TaskDrawer as Drawer,TaskCard as Card,TaskSellerSelect} from '../components/TaskWorkspaceUi';
import {CalendarClock,Plus,RefreshCw} from 'lucide-react';
import {useAuth} from '../../../contexts/AuthContext';
import {useSearchParams} from 'react-router-dom';
import {managementDefaults,reusableTemplate,scheduleSelection} from '../utils/r4WorkflowStarter.mjs';
import {useHeader} from '../../../contexts/HeaderContext';
import tasksApi from '../services/tasksApi';
import {rulesApi} from '../../rulesets/v2/rulesApi.mjs';
import TaskTeamSelect from '../components/TaskTeamSelect';
import {requestId} from '../utils/canonicalStudio';
import './recurringTasks.css';

const human=value=>String(value||'').replaceAll('_',' ');
const dateTime=value=>value?new Date(value).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}):'Not scheduled';
const isoTime=value=>value?new Date(value).toISOString().replace('T',' ').replace('.000Z',' UTC'):'Not scheduled';
const pageSize=25;
const triggerNames={SCHEDULED:'Every scheduled run',NO_OPEN_TASK:'Only when no matching task is open',OPEN_OOS:'Only when new open OOS incidents exist'};
const triggerName=(rule,extras)=>triggerNames[rule?.trigger||(extras?.onlyAffected?'OPEN_OOS':'SCHEDULED')]||'Unknown trigger';
const nextDates=zone=>{const parts=new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));const start=new Date(p.year+'-'+p.month+'-'+p.day+'T00:00:00Z');start.setUTCDate(start.getUTCDate()+1);const end=new Date(start);end.setUTCDate(end.getUTCDate()+29);return {startDate:start.toISOString().slice(0,10),endDate:end.toISOString().slice(0,10)};};
const choices=values=>values.map(value=>({value,label:human(value)}));
const uncertain=e=>!e?.status||e.status===408||e.status>=500;
const revoked=e=>[401,403].includes(e?.status);
const colors={ACTIVE:'blue',PENDING:'blue',LINKED:'green',STOPPED:'default',MISSED:'orange',BLOCKED:'red',DEFERRED:'default'};
function State({value}){return <Tag color={colors[value]||'default'}>{human(value)}</Tag>;}
function Field({label,children}){return <label className="r18-field"><span>{label}</span>{children}</label>;}
const slotColumns=[
 {title:'Local date',dataIndex:'localDate',width:125},
 {title:'Scheduled (UTC)',dataIndex:'atUtc',render:isoTime,width:200},
 {title:'Deadline (UTC)',dataIndex:'dueAtUtc',render:isoTime,width:200},
 {title:'State',dataIndex:'state',render:value=><State value={value}/>,width:115},
 {title:'Diagnostic',render:(_,row)=>human(row.diagnostic||row.reason)||'None',width:230},
 {title:'Task ID',dataIndex:'taskId',render:value=>value||'Not admitted',width:210}
];
const baseDraft=()=>({ruleName:'',ruleTrigger:'SCHEDULED',assigneeId:'',reviewerId:'',teamId:'',sellerIds:[],frequency:'',localTime:'',weekdays:[],monthDay:null,missedRun:'',startDate:'',endDate:'',graceMinutes:null,reason:'',extras:{category:'',objective:'',successCriteria:'',deliverableKind:'',deliverableLabel:'',minimumEvidence:null}});
function ReportBrand({sellerId,name,ads,config,onChange,onRevoked,disabled}){
 const [destinations,setDestinations]=useState([]),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 useEffect(()=>{let active=true;setLoading(true);setDestinations([]);setError('');
  tasksApi.r13Destinations(sellerId).then(r=>{if(active)setDestinations(r.data?.destinations||[]);}).catch(e=>{if(active){setError(e.message);if(revoked(e))onRevoked();}}).finally(()=>{if(active)setLoading(false);});
  return()=>{active=false;};
 },[sellerId,onRevoked]);
 return <Card size="small" title={name||sellerId}>
  <div className="r18-grid">{ads&&<>
   <Field label="Reviewed advertising account reference"><Input disabled={disabled} value={config.walletAccountRef||''} maxLength={100} onChange={e=>onChange('walletAccountRef',e.target.value)}/></Field>
   <Field label="Wallet threshold (paise, optional)"><InputNumber disabled={disabled} value={config.walletThresholdMinor??null} min={0} max={1000000000000} precision={0} onChange={v=>onChange('walletThresholdMinor',v)}/></Field>
  </>}
  <Field label="Approved report delivery destination"><Select disabled={disabled} allowClear loading={loading} value={config.destinationId||undefined} options={destinations.map(d=>({value:d.id,label:d.label+' / '+d.channel}))} onChange={v=>onChange('destinationId',v||null)}/></Field></div>
  {error&&<Alert type="error" showIcon message={error}/>}
 </Card>;
}
function PortfolioReportSettings({ads,brand,onChange,onRevoked,disabled}){
 const [page,setPage]=useState(1),[rows,setRows]=useState(null),[error,setError]=useState('');
 useEffect(()=>{let live=true;const controller=new AbortController();setRows(null);setError('');
  rulesApi.sellers({page,limit:10,signal:controller.signal}).then(result=>{if(live)setRows(result);}).catch(e=>{if(live&&!controller.signal.aborted){setError(e.message);if(revoked(e))onRevoked();}});
  return()=>{live=false;controller.abort();};
 },[page,onRevoked]);
 return <Card size="small" title="Report source settings (not seller selection)">
  <Typography.Paragraph type="secondary">All active sellers are in scope. Supply reviewed account or destination details where the report policy needs them. Missing required details block only that seller's report, not other sellers' work. Newly added sellers are still evaluated.</Typography.Paragraph>
  {error&&<Alert type="error" message={error}/>}
  {!rows&&!error&&<Spin/>}
  {rows?.sellers.map(s=><ReportBrand key={s.id} sellerId={s.id} name={s.name} ads={ads} config={brand[s.id]||{}} disabled={disabled} onRevoked={onRevoked}
    onChange={(key,value)=>onChange(s.id,key,value)}/>)}
  {rows&&<Pagination size="small" current={page} pageSize={10} total={rows.pagination.total} showSizeChanger={false} disabled={disabled} onChange={setPage}/>}
 </Card>;
}
function ScheduleEditor({onDone,onClose,onRevoked,initialVersion=null,rulesMode=false}){
 const [page,setPage]=useState(1),[versions,setVersions]=useState([]),[total,setTotal]=useState(0),[version,setVersion]=useState(initialVersion);
 const [definition,setDefinition]=useState(null),[calendar,setCalendar]=useState(null),[draft,setDraft]=useState(baseDraft),[brand,setBrand]=useState({});
 const [known,setKnown]=useState({});
 const [preview,setPreview]=useState(null),[pending,setPending]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[loading,setLoading]=useState(false),[retry,setRetry]=useState(0);
 const lock=useRef(false);
 const [routes,setRoutes]=useState(null),[routingBusy,setRoutingBusy]=useState(false);
 const fail=useCallback(e=>{setError(e.message||'Schedule request failed.');if(revoked(e))onRevoked();},[onRevoked]);
 useEffect(()=>{if(initialVersion)return;let live=true;const c=new AbortController();setVersions([]);
  const fetch=rulesMode?tasksApi.r23Templates({page,limit:pageSize,scope:'ALL_ASSIGNED'},{signal:c.signal}):tasksApi.canonicalVersions({page,limit:pageSize},{signal:c.signal});
  fetch.then(r=>{if(live){setVersions(rulesMode?(r.data?.templates||[]):(r.data?.versions||[]).filter(v=>v.status==='PUBLISHED'&&!v.retiredAt));setTotal(r.data?.pagination?.total||0);}}).catch(e=>{if(live&&!c.signal.aborted)fail(e);});
  return()=>{live=false;c.abort();};
 },[page,fail,retry,initialVersion,rulesMode]);

 useEffect(()=>{let live=true;const c=new AbortController();setDefinition(null);setCalendar(null);setPreview(null);setDraft(baseDraft());setBrand({});
  if(!version)return()=>c.abort();setLoading(true);
  (async()=>{try{
   const r=await tasksApi.canonicalVersion(version.templateId,version.id,{signal:c.signal});if(!live)return;
   const d=r.data?.definition,selected=reusableTemplate(r.data);
   if(!selected||selected.id!==version.id||selected.templateId!==version.templateId)throw Error('Choose a published reusable execution version.');
   if(!d?.policy?.schedule?.calendarId)throw Error('Published execution policy has no business calendar.');
   if(rulesMode&&(d.policy.assignment?.strategy!=='SELLER_OWNER'||d.policy.review?.routing!=='SUPERVISOR'))throw Error('Publish a seller-owner template with supervisor review before creating an all-seller workflow.');
   const cal=await tasksApi.r4Calendar(d.policy.schedule.calendarId);
   if(live){setDefinition(d);setCalendar(cal.data);setDraft(old=>({...old,...(d.profileKey==='MANAGEMENT_REQUEST'?{extras:managementDefaults(selected)}:{}),...(rulesMode?{ruleName:d.name,ruleTrigger:d.profileKey==='OOS_REPLENISHMENT'?'OPEN_OOS':'NO_OPEN_TASK',frequency:d.profileKey==='PO_LIFECYCLE'?'TWICE_WEEKLY':'DAILY',weekdays:d.profileKey==='PO_LIFECYCLE'?[1,4]:[],localTime:cal.data.definition.startLocal,missedRun:'SKIP',graceMinutes:60,reason:'Reviewed automatic task rule',...nextDates(cal.data.definition.timeZone)}:{})}));}
  }catch(e){if(live&&!c.signal.aborted)fail(e);}finally{if(live)setLoading(false);}})();
  return()=>{live=false;c.abort();};
 },[version,fail,retry,rulesMode]);
 const disabled=busy||Boolean(pending),profile=definition?.profileKey,management=profile==='MANAGEMENT_REQUEST',ads=profile==='ADS_WALLET_REPORT',report=ads||profile==='GMS_DAILY_REPORT';
 const change=(key,value)=>{setDraft(old=>({...old,[key]:value}));setPreview(null);setError('');};
 const extra=(key,value)=>{setDraft(old=>({...old,extras:{...old.extras,[key]:value}}));setPreview(null);};
 const changeBrand=(id,key,value)=>{setBrand(old=>({...old,[id]:{...old[id],[key]:value}}));setPreview(null);};
 const internal=definition?.policy?.review?.routing==='SUPERVISOR'&&definition?.policy?.assignment?.strategy==='MANAGER_ASSIGNMENT';
 const routingKey=JSON.stringify([version?.id,internal,draft.teamId,[...draft.sellerIds].sort()]);
 useEffect(()=>{let live=true;const c=new AbortController();setRoutes(null);setRoutingBusy(false);setPreview(null);setDraft(old=>({...old,assigneeId:'',reviewerId:''}));
  if(rulesMode||!version||!definition||(internal?!draft.teamId:!draft.sellerIds.length))return()=>c.abort();
  setRoutingBusy(true);
  tasksApi.r23Routing(internal?[]:draft.sellerIds,version.id,{signal:c.signal,...(internal?{teamId:draft.teamId}:{})}).then(r=>{
   if(!live||c.signal.aborted)return;const rows=r.data.routes||[];setRoutes({key:routingKey,rows,diagnostics:r.data.diagnostics});
   const people=[...new Set(rows.map(x=>x.assigneeId))];if(people.length===1){const rs=rows.filter(r=>r.assigneeId===people[0]);setDraft(old=>({...old,assigneeId:people[0],reviewerId:rs.length===1?rs[0].reviewerId:''}));}
  }).catch(e=>{if(live&&!c.signal.aborted)fail(e);}).finally(()=>{if(live)setRoutingBusy(false);});
  return()=>{live=false;c.abort();};
 },[routingKey,definition,fail,retry,rulesMode]);
 const eligibleRoutes=routes?.key===routingKey?routes.rows:[],selectedRoute=eligibleRoutes.find(r=>r.assigneeId===draft.assigneeId&&r.reviewerId===draft.reviewerId);
 const workers=[...new Map(eligibleRoutes.map(r=>[r.assigneeId,{value:r.assigneeId,label:r.assigneeName}])).values()],supervisors=eligibleRoutes.filter(r=>r.assigneeId===draft.assigneeId).map(r=>({value:r.reviewerId,label:r.reviewerName}));
 const extrasReady=!management||(draft.extras.objective.trim().length>=8&&draft.extras.successCriteria.trim().length>=8&&draft.extras.deliverableLabel.trim().length>=5&&Number.isInteger(draft.extras.minimumEvidence)&&draft.extras.minimumEvidence>=(definition?.policy?.evidence?.minimumCount||0)&&draft.extras.minimumEvidence<=5);
 const canPreview=Boolean((!rulesMode||draft.ruleName.trim().length>=3)&&(rulesMode||extrasReady)&&definition&&calendar&&(rulesMode||(selectedRoute&&!routingBusy&&draft.assigneeId&&(internal?draft.teamId:draft.sellerIds.length)))&&draft.frequency&&draft.localTime&&draft.missedRun&&draft.startDate&&(rulesMode||draft.endDate)&&draft.graceMinutes&&draft.reason.trim().length>=5);
 function input(){
  if(rulesMode)return {sellerScope:'ALL_ASSIGNED',versionId:version.id,calendarId:calendar.id,calendarRevision:calendar.revision,
    frequency:draft.frequency,localTime:draft.localTime,weekdays:['WEEKLY','TWICE_WEEKLY'].includes(draft.frequency)?draft.weekdays:null,
    monthDay:draft.frequency==='MONTHLY'?draft.monthDay:null,startDate:draft.startDate,graceMinutes:draft.graceMinutes,
    reason:draft.reason,taskRule:{name:draft.ruleName.trim(),trigger:draft.ruleTrigger},
    ...(report&&{reportSettings:Object.entries(brand).filter(([,v])=>v.walletAccountRef||v.destinationId||v.walletThresholdMinor!=null).map(([sellerId,v])=>({sellerId,walletAccountRef:ads?v.walletAccountRef||null:null,walletThresholdMinor:ads?v.walletThresholdMinor??null:null,destinationId:v.destinationId||null}))})};
  const extras=management?draft.extras:report?{brandConfigs:draft.sellerIds.map(sellerId=>({sellerId,walletAccountRef:ads?brand[sellerId]?.walletAccountRef||null:null,walletThresholdMinor:ads?brand[sellerId]?.walletThresholdMinor??null:null,destinationId:brand[sellerId]?.destinationId||null}))}:{};
  return {versionId:version.id,assigneeId:draft.assigneeId,reviewerId:selectedRoute.reviewerId,sellerIds:internal?[]:draft.sellerIds,...(internal?{teamId:draft.teamId}:{}),calendarId:calendar.id,calendarRevision:calendar.revision,frequency:draft.frequency,localTime:draft.localTime,weekdays:['WEEKLY','TWICE_WEEKLY'].includes(draft.frequency)?draft.weekdays:null,monthDay:draft.frequency==='MONTHLY'?draft.monthDay:null,missedRun:draft.missedRun,startDate:draft.startDate,...(!rulesMode&&{endDate:draft.endDate}),graceMinutes:draft.graceMinutes,reason:draft.reason,extras,...(rulesMode?{taskRule:{name:draft.ruleName.trim(),trigger:draft.ruleTrigger}}:{})};
 }
 async function review(){if(lock.current||!canPreview)return;lock.current=true;setBusy(true);setError('');setPreview(null);try{const r=await tasksApi.r18Preview(input());setPreview(r.data);}catch(e){fail(e);}finally{lock.current=false;setBusy(false);}}
 async function activate(){
  if(lock.current||(!preview&&!pending))return;const command=pending||{requestId:requestId('schedule'),expectedRevision:0,input:preview.config,previewHash:preview.previewHash};
  lock.current=true;setBusy(true);setPending(command);setError('');
  try{await tasksApi.r18Create(command);setPending(null);onDone();}
  catch(e){if(!uncertain(e)){setPending(null);setPreview(null);}fail(e);}
  finally{lock.current=false;setBusy(false);}
 }
 return <div className="r18-stack">
  <Alert type="info" showIcon message={rulesMode?'Automatic rules create tasks from published templates.':'Recurring admission is separate from the published execution definition.'} description={rulesMode?'Choose a published workflow and approved calendar. Every run automatically includes the current active seller portfolio, assigns the current owner and supervisor, and continues until stopped. Missed and closed dates are not replayed.':'Choose a published workflow and its approved calendar. Each approved local day creates at most one specialist task per template and employee. Enrollment covers at most 90 days; missed or closed dates are not automatically replayed.'}/>
  {error&&<Alert type="error" showIcon message={error} action={!pending&&<Button size="small" onClick={()=>setRetry(v=>v+1)}>Reload choices</Button>}/>}
  <fieldset disabled={disabled} className="r18-fieldset">
   <Field label={rulesMode?'Task template':'Published execution version'}><Select disabled={disabled||Boolean(initialVersion)} value={version?.id} placeholder="Choose a published specialist template" options={[...(version&&!versions.some(v=>v.id===version.id)?[version]:[]),...versions].map(v=>({value:v.id,label:v.id===version?.id&&definition?definition.name+' / '+human(definition.profileKey):v.name+' / '+human(v.profileKey)+(v.version?' / v'+v.version:'')}))} onChange={id=>setVersion(versions.find(v=>v.id===id)||version)}/></Field>
   {!initialVersion&&<Pagination size="small" current={page} pageSize={pageSize} total={total} showSizeChanger={false} disabled={disabled} onChange={setPage}/>}
   {loading&&<Spin/>}
   {definition&&calendar&&<>
    {rulesMode&&<div className="r18-grid"><Field label="Rule name"><Input maxLength={120} disabled={disabled} value={draft.ruleName} onChange={e=>change('ruleName',e.target.value)}/></Field><Field label="Create task when"><Select disabled={disabled} value={draft.ruleTrigger} options={Object.entries(triggerNames).filter(([key])=>profile==='OOS_REPLENISHMENT'?key==='OPEN_OOS':key!=='OPEN_OOS').map(([value,label])=>({value,label}))} onChange={v=>change('ruleTrigger',v)}/></Field></div>}
    {rulesMode&&draft.ruleTrigger==='NO_OPEN_TASK'&&<Typography.Text type="secondary">Only sellers with existing open work are deferred. Other sellers continue independently.</Typography.Text>}
    {rulesMode&&draft.ruleTrigger==='OPEN_OOS'&&<Typography.Text type="secondary">Only currently open incidents not already assigned to active recovery work qualify. An empty result does not prove stock recovery.</Typography.Text>}
    <div className="r18-grid">
     {!rulesMode&&<><Field label="Assigned employee"><Select disabled={disabled||routingBusy||!eligibleRoutes.length} loading={routingBusy} value={draft.assigneeId||undefined} placeholder="Select sellers first" options={workers} onChange={v=>{const rs=eligibleRoutes.filter(r=>r.assigneeId===v);setDraft(old=>({...old,assigneeId:v,reviewerId:rs.length===1?rs[0].reviewerId:''}));setPreview(null);}}/></Field>
     <Field label="Supervisor (reviewer)"><Select disabled={disabled||supervisors.length<=1} value={draft.reviewerId||undefined} options={supervisors} placeholder="Resolved from employee" onChange={v=>change('reviewerId',v)}/></Field></>}
     <Field label="Approved calendar"><Input readOnly value={(calendar.name||calendar.id)+' / revision '+calendar.revision+' / '+calendar.timeZone}/></Field>
     <Field label="Published working-minute deadline"><Input readOnly value={definition.policy.deadlines?.workingMinutes??'Not configured'}/></Field>
    </div>
    {rulesMode?<Alert type="info" message="All assigned sellers" description="Seller, employee and reviewer selection are automatic. New sellers are included on their next eligible run. Tasks are grouped by the current employee and supervisor, subject to the specialist workflow's safe batch limits."/>:internal?<Field label="Internal team / department"><TaskTeamSelect value={draft.teamId} disabled={disabled} onChange={v=>change('teamId',v)} onDenied={onRevoked}/></Field>:<><Field label="Seller portfolio (up to 20)">
     <TaskSellerSelect disabled={disabled} aria-label="Seller portfolio" placeholder="Search sellers"
      virtual={false} mode="multiple" maxCount={20} value={draft.sellerIds} onDenied={onRevoked}
      onRecords={rows=>setKnown(old=>({...old,...Object.fromEntries(rows.map(row=>[row.Id??row.id,row.Name??row.name]))}))}
      onChange={v=>change('sellerIds',v)}/></Field>
    {routes?.key===routingKey&&!eligibleRoutes.length&&<Alert type="warning" showIcon message="No eligible employee and supervisor match this scope and published version." description={routes.diagnostics?.reasons?.map(r=>r.message).join(' ')||'Check the current seller assignments and reporting supervisor.'}/>}
    </>}
    <div className="r18-grid">
     <Field label="Cadence"><Select disabled={disabled} value={draft.frequency||undefined} options={choices(['DAILY','WEEKLY','TWICE_WEEKLY','MONTHLY'])} onChange={v=>change('frequency',v)}/></Field>
     <Field label="Local run time"><Input disabled={disabled} type="time" value={draft.localTime} onChange={e=>change('localTime',e.target.value)}/></Field>
     {['WEEKLY','TWICE_WEEKLY'].includes(draft.frequency)&&<Field label="ISO working weekdays"><Select disabled={disabled} mode="multiple" maxCount={draft.frequency==='WEEKLY'?1:2} value={draft.weekdays} options={['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'].map((label,i)=>({label,value:i+1}))} onChange={v=>change('weekdays',v)}/></Field>}
     {draft.frequency==='MONTHLY'&&<Field label="Day of month"><InputNumber disabled={disabled} min={1} max={rulesMode?28:31} precision={0} value={draft.monthDay} onChange={v=>change('monthDay',v)}/></Field>}
     <Field label="Start date"><Input disabled={disabled} type="date" value={draft.startDate} onChange={e=>change('startDate',e.target.value)}/></Field>
     {rulesMode?<Typography.Text type="secondary">Runs until stopped by an authorized manager.</Typography.Text>:<Field label="End date"><Input disabled={disabled} type="date" value={draft.endDate} onChange={e=>change('endDate',e.target.value)}/></Field>}
     {!rulesMode&&<><Field label="Missed-run policy"><Select disabled={disabled} value={draft.missedRun||undefined} options={choices(['SKIP','DEFER','MANUAL_REPLAY'])} onChange={v=>change('missedRun',v)}/></Field>
     <Field label="Allowed admission delay (minutes)"><InputNumber disabled={disabled} min={1} max={1440} precision={0} value={draft.graceMinutes} onChange={v=>change('graceMinutes',v)}/></Field></>}
    </div>
    {management&&!rulesMode&&<Card size="small" title="Management deliverable">
     <div className="r18-grid">
      <Field label="Category"><Select disabled={disabled} value={draft.extras.category||undefined} options={choices(['GENERAL','RC_NEW_BRAND','RC_INVENTORY','VENDOR_COST_CHECK','DEAL_SUBMISSION','PICKUP_ADDRESS','LMS_TRAINING','STATUS_SHARING','OTHER'])} onChange={v=>extra('category',v)}/></Field>
      <Field label="Deliverable type"><Select disabled={disabled} value={draft.extras.deliverableKind||undefined} options={choices(['TEXT','DATE','BOOLEAN','DECIMAL'])} onChange={v=>extra('deliverableKind',v)}/></Field>
      <Field label="Deliverable label"><Input disabled={disabled} maxLength={180} value={draft.extras.deliverableLabel} onChange={e=>extra('deliverableLabel',e.target.value)}/></Field>
      <Field label="Minimum evidence count"><InputNumber disabled={disabled} min={definition.policy.evidence?.minimumCount||0} max={5} precision={0} value={draft.extras.minimumEvidence} onChange={v=>extra('minimumEvidence',v)}/></Field>
     </div>
     <Field label="Objective"><Input.TextArea disabled={disabled} maxLength={1500} value={draft.extras.objective} onChange={e=>extra('objective',e.target.value)}/></Field>
     <Field label="Success criteria"><Input.TextArea disabled={disabled} maxLength={3000} value={draft.extras.successCriteria} onChange={e=>extra('successCriteria',e.target.value)}/></Field>
    </Card>}
    {report&&rulesMode&&<PortfolioReportSettings ads={ads} brand={brand} onChange={changeBrand} onRevoked={onRevoked} disabled={disabled}/>}
    {report&&!rulesMode&&draft.sellerIds.map(id=><ReportBrand key={id} sellerId={id} name={known[id]} ads={ads} config={brand[id]||{}} disabled={disabled} onRevoked={onRevoked} onChange={(k,v)=>{if(!disabled)changeBrand(id,k,v);}}/>)}
    {!rulesMode&&<Field label="Reason for approval"><Input.TextArea disabled={disabled} maxLength={1000} value={draft.reason} onChange={e=>change('reason',e.target.value)}/></Field>}
    <Button type="primary" disabled={disabled||!canPreview} loading={busy&&!pending} onClick={review}>{rulesMode?'Preview rule':'Review planned occurrences'}</Button>
   </>}
  </fieldset>
  {preview&&<Card size="small" title={'Reviewed occurrences ('+preview.slots.length+')'}>
   {rulesMode&&<Alert type="info" message={(preview.sellerCount??0)+' active sellers currently in scope'} description={(preview.missingReportSettings||0)+' sellers currently need report settings. Scope and current routing are re-evaluated at execution.'}/>}
   <Table size="small" rowKey="localDate" dataSource={preview.slots} columns={slotColumns.slice(0,5)} scroll={{x:900}} pagination={false}/>
   <Typography.Paragraph type="secondary">Only pending slots are eligible for future specialist admission. Preview does not create tasks. {rulesMode?'Conditions are checked against current records at each scheduled run.':''}</Typography.Paragraph>
   <Button type="primary" loading={busy&&Boolean(pending)} disabled={!pending&&!preview.slots.some(s=>s.state==='PENDING')} onClick={activate}>{pending?'Retry same approval':rulesMode?'Activate task rule':'Approve schedule'}</Button>
   {pending&&<Alert type="warning" showIcon message="Approval outcome unconfirmed. Retry the exact same command rather than creating another plan."/>}
  </Card>}
  <Button disabled={disabled} onClick={onClose}>Close</Button>
 </div>;
}

function SellerFailureQueue({onDenied,onInspect,refresh,disabled,onChanged,onMutation}){
 const [state,setState]=useState('ALL'),[profile,setProfile]=useState('ALL'),[search,setSearch]=useState(''),[query,setQuery]=useState(''),[page,setPage]=useState(1);
 const [result,setResult]=useState(null),[error,setError]=useState(''),[command,setCommand]=useState(null),[busy,setBusy]=useState(false),[uncertainAction,setUncertainAction]=useState(false),[notice,setNotice]=useState('');
 const actionLock=useRef(null);
 useEffect(()=>()=>actionLock.current?.abort(),[]);
 const key=JSON.stringify([state,profile,query,page,refresh]);
 const data=result?.key===key?result.data:null;
 useEffect(()=>{let live=true;const c=new AbortController();setError('');
  tasksApi.r18Failures({state,profile,search:query,page,limit:25},{signal:c.signal}).then(r=>{
   if(live){if(!Array.isArray(r.data?.failures)||!r.data.pagination||!r.data.summary)throw Error('Current seller failure API unavailable.');setResult({key,data:r.data});}
  }).catch(e=>{if(live&&!c.signal.aborted){setResult(null);if(revoked(e))onDenied();else setError(e.message||'Seller failure queue unavailable.');}});
  return()=>{live=false;c.abort();};
 },[key,state,profile,query,page,onDenied]);
 function prepare(row,action){
  if(command||busy||disabled||!data?.resolutionSupported)return;
  setCommand({row,body:{requestId:requestId('failure_action'),expectedRevision:row.planRevision,expectedAttempts:row.attempts,action,reason:'',...(action==='LINK_TASK'&&{taskId:''})}});setNotice('');setUncertainAction(false);onMutation?.(true);
 }
 function cancel(){if(!busy){setCommand(null);setUncertainAction(false);onMutation?.(false);}}
 async function commit(){
  if(!command||actionLock.current||command.body.reason.trim().length<5||command.body.action==='LINK_TASK'&&!command.body.taskId.trim())return;
  const c=new AbortController();actionLock.current=c;setBusy(true);setNotice('');
  try{
   const r=await tasksApi.r18FailureAction(command.row.planId,command.row.runId,command.row.sellerId,command.body,{signal:c.signal});
   if(c.signal.aborted)return;
   if(!r.data?.action)throw Error('Action receipt unavailable.');
   setNotice(r.data.action==='RECOVERED'?'Recovery task assigned. Review its actual task status.':r.data.action==='RETRY_NOW'?'Original seller retry queued.':r.data.action==='LINKED_TASK'?'Canonical task linked. Completion has not been inferred.':'Manager review recorded.');
   setCommand(null);setUncertainAction(false);onMutation?.(false);onChanged?.();
  }catch(e){
   if(c.signal.aborted)return;
   if(revoked(e)){onDenied();return;}
   if(uncertain(e)||!e.status){setUncertainAction(true);setNotice('Outcome not confirmed. Retry the identical command or inspect saved history.');}
   else{setCommand(null);setUncertainAction(false);onMutation?.(false);setNotice(e.message||'Action is no longer eligible.');onChanged?.();}
  }finally{if(actionLock.current===c)actionLock.current=null;if(!c.signal.aborted)setBusy(false);}
 }
 function available(row){
  const history=row.actions||[],linked=history.some(a=>a.taskId),reviewed=history.some(a=>a.action==='REVIEWED');
  return {retry:row.state==='PENDING'&&row.runState==='RUNNING'&&row.currentWindow&&row.attempts>0&&row.attempts<3&&Date.parse(row.nextAttemptAtUtc)>Date.now()&&!history.some(a=>a.action==='RETRY_NOW'&&a.attempts===row.attempts),
   recover:row.state==='BLOCKED'&&row.currentWindow&&!linked,review:row.state==='BLOCKED'&&!reviewed,link:row.state==='BLOCKED'&&!linked};
 }
 return <section aria-label="Seller failure queue" className="r18-stack">
  <Typography.Title level={5}>Seller failure queue</Typography.Title>
  <Typography.Text type="secondary">Historical blocked seller receipts and pending retries across current authorized Amazon India workflows. Deferred work is shown separately and does not imply failure.</Typography.Text>
  <Space wrap><Field label="Failure status"><select className="r18-native-filter" aria-label="Failure status" value={state} disabled={busy||Boolean(command)} onChange={e=>{setState(e.target.value);setPage(1);}}><option value="ALL">Blocked and retries</option><option value="BLOCKED">Blocked</option><option value="RETRY">Pending retry</option><option value="DEFERRED">Deferred</option></select></Field>
   <Field label="Workflow"><select className="r18-native-filter" aria-label="Failure workflow" value={profile} disabled={busy||Boolean(command)} onChange={e=>{setProfile(e.target.value);setPage(1);}}><option value="ALL">All workflows</option>{(data?.profiles||result?.data?.profiles||[]).map(p=><option key={p.key} value={p.key}>{p.label}</option>)}</select></Field>
   <Field label="Search seller or reason"><Input.Search aria-label="Search seller failures" value={search} maxLength={120} disabled={busy||Boolean(command)} onChange={e=>setSearch(e.target.value)} onSearch={v=>{setQuery(v.trim());setPage(1);}} enterButton="Search"/></Field></Space>
  {error&&<Alert type="error" showIcon message={error}/>}
  {notice&&<Alert type={uncertainAction?'warning':'info'} showIcon message={notice}/>}
  {command&&<Card size="small" title="Review seller failure action"><div className="r18-stack" role="group" aria-label="Confirm seller failure action">
   <Typography.Text strong>{command.row.sellerName} / {human(command.body.action)}</Typography.Text>
   <Typography.Text type="secondary">{command.body.action==='RECOVER'?'Create one canonical recovery assignment within the original approved window. The blocked receipt stays unchanged.':command.body.action==='RETRY_NOW'?'Bring forward the original retry without resetting its attempts.':command.body.action==='LINK_TASK'?'Link an existing task for the same seller and workflow. A link does not prove completion.':'Record that a manager inspected this failure. This is not task completion.'}</Typography.Text>
   <Field label="Action reason"><Input.TextArea aria-label="Failure action reason" value={command.body.reason} maxLength={1000} disabled={busy||uncertainAction} onChange={e=>setCommand(old=>({...old,body:{...old.body,reason:e.target.value}}))}/></Field>
   {command.body.action==='LINK_TASK'&&<Field label="Canonical task ID"><Input aria-label="Canonical task ID" value={command.body.taskId} maxLength={50} disabled={busy||uncertainAction} onChange={e=>setCommand(old=>({...old,body:{...old.body,taskId:e.target.value.trim()}}))}/></Field>}
   <Space wrap><Button type="primary" loading={busy} disabled={command.body.reason.trim().length<5||command.body.action==='LINK_TASK'&&!command.body.taskId.trim()} onClick={commit}>{uncertainAction?'Retry same failure action':'Confirm failure action'}</Button><Button disabled={busy} onClick={()=>{cancel();if(uncertainAction)onChanged?.();}}>{uncertainAction?'Inspect saved history':'Cancel'}</Button></Space>
  </div></Card>}
  {data&&data.resolutionSupported===false&&<Alert type="warning" showIcon message="Recovery audit storage unavailable. Deploy migration 162."/>}
  {data&&data.escalationsSupported===false&&<Alert type="warning" showIcon message="Escalation storage unavailable. Review blocked sellers manually."/>}
  {data&&<Typography.Text>{data.summary.blocked} blocked · {data.summary.retry} awaiting retry · {data.summary.deferred} deferred</Typography.Text>}
  <Table rowKey={r=>r.runId+':'+r.sellerId} loading={!data&&!error} size="small" pagination={false} scroll={{x:1180}} dataSource={data?.failures||[]} locale={{emptyText:<Empty description="No seller receipts match these filters"/>}} columns={[
   {title:'Seller',dataIndex:'sellerName',width:180},{title:'Workflow',render:(_,r)=><>{r.ruleName||human(r.profileKey)}<div><Typography.Text type="secondary">{human(r.profileKey)}</Typography.Text></div></>,width:230},
   {title:'Occurrence',dataIndex:'localDate',width:120},{title:'Status',render:(_,r)=><State value={r.state==='PENDING'?'RETRY':r.state}/>,width:110},
   {title:'Reason',dataIndex:'diagnostic',render:v=>human(v)||'No diagnostic recorded',width:220},{title:'Attempts',dataIndex:'attempts',width:85},
   {title:'Next retry (IST)',dataIndex:'nextAttemptAtUtc',render:dateTime,width:185},
   {title:'Escalation',render:(_,r)=><><span>{r.escalationStatus?human(r.escalationStatus):'Not recorded'}</span>{r.escalationReason&&<div><Typography.Text type="secondary">{human(r.escalationReason)}</Typography.Text></div>}</>,width:200},
   {title:'Resolution history',render:(_,r)=>(r.actions||[]).length?<details><summary>{r.actions.length} recorded action(s)</summary>{r.actions.map(a=><div key={a.action+':'+a.attempts}><Typography.Text strong>{human(a.action)}</Typography.Text><div>{a.reason}</div><Typography.Text type="secondary">{a.actorId} · {dateTime(a.createdAtUtc)}{a.taskId?' · Task '+a.taskId:''}</Typography.Text></div>)}</details>:'Not reviewed',width:210},
   {title:'Action',render:(_,r)=>{const can=available(r),locked=disabled||busy||Boolean(command);return <Space wrap><Button size="small" disabled={locked} onClick={()=>onInspect(r)}>Inspect occurrence</Button>{data?.resolutionSupported&&<>
    {can.retry&&<Button size="small" disabled={locked} onClick={()=>prepare(r,'RETRY_NOW')}>Retry seller now</Button>}
    {can.recover&&<Button size="small" disabled={locked} onClick={()=>prepare(r,'RECOVER')}>Recover seller</Button>}
    {can.review&&<Button size="small" disabled={locked} onClick={()=>prepare(r,'REVIEWED')}>Record review</Button>}
    {can.link&&<Button size="small" disabled={locked} onClick={()=>prepare(r,'LINK_TASK')}>Link resolution task</Button>}
   </>}</Space>;},width:270}
  ]}/>
  {data&&<Pagination current={page} pageSize={25} total={data.pagination.total} showSizeChanger={false} disabled={busy||Boolean(command)} onChange={setPage}/>}
 </section>;
}

function Schedules({initialVersion=null,rulesMode=false,initialPlan=null,initialOccurrence=null}){
 const {setPageMeta}=useHeader(),[status,setStatus]=useState(null),[plans,setPlans]=useState([]),[page,setPage]=useState(1),[total,setTotal]=useState(0),[attempt,setAttempt]=useState(0),[loading,setLoading]=useState(true),[error,setError]=useState(''),[denied,setDenied]=useState(false),[creating,setCreating]=useState(Boolean(initialVersion)),[selected,setSelected]=useState(initialPlan),[detail,setDetail]=useState(null),[historyPage,setHistoryPage]=useState(1),[workRunId,setWorkRunId]=useState(initialOccurrence),[workPage,setWorkPage]=useState(1),[workState,setWorkState]=useState('ALL'),[previousPlans,setPreviousPlans]=useState(false),[failureView,setFailureView]=useState(false),[failureMutation,setFailureMutation]=useState(false),[stopReason,setStopReason]=useState(''),[pendingStop,setPendingStop]=useState(null),[busy,setBusy]=useState(false);
 const stopLock=useRef(false);
 const deny=useCallback(()=>{setDenied(true);setPlans([]);setStatus(null);setDetail(null);setSelected(null);setCreating(false);setPendingStop(null);setFailureMutation(false);setError('Your current task management access is unavailable.');},[]);
 const fail=useCallback(e=>{if(revoked(e))deny();else setError(e.message||'Schedule operation failed.');},[deny]);
 useEffect(()=>{if(rulesMode)return;setPageMeta({title:'Recurring schedules',subtitle:'Approved calendar-based specialist assignments',breadcrumbs:[{label:'Workspace'},{label:'Tasks'},{label:'Schedules'}]});},[setPageMeta,rulesMode]);
 useEffect(()=>{if(denied)return;let live=true;const c=new AbortController();setLoading(true);setError('');
  (async()=>{try{const s=await tasksApi.r18Status({signal:c.signal});if(!live)return;if(typeof s.data?.enabled!=='boolean')throw Error('Schedule status could not be verified.');setStatus(s.data);
   if(s.data?.enabled&&(!rulesMode||previousPlans||s.data.portfolioSupported)){const r=await tasksApi.r18Plans({page,limit:pageSize,...(rulesMode&&!previousPlans&&{scope:'ALL_ASSIGNED'})},{signal:c.signal});if(live){setPlans(r.data?.plans||[]);setTotal(r.data?.pagination?.total||0);}}
   else {setPlans([]);setTotal(0);}
  }catch(e){if(live&&!c.signal.aborted){setStatus(null);setPlans([]);setTotal(0);fail(e);}}finally{if(live)setLoading(false);}})();return()=>{live=false;c.abort();};
 },[page,attempt,denied,fail,rulesMode,previousPlans]);
 useEffect(()=>{if(!selected||denied)return;let live=true;const c=new AbortController();setDetail(null);
  tasksApi.r18Detail(selected,{signal:c.signal,...(historyPage>1&&{page:historyPage}),...(workRunId&&{runId:workRunId}),...(workPage>1&&{workPage}),...(workState!=='ALL'&&{workState})}).then(r=>{if(live)setDetail(r.data);}).catch(e=>{if(live&&!c.signal.aborted)fail(e);});return()=>{live=false;c.abort();};
 },[selected,attempt,denied,fail,historyPage,workRunId,workPage,workState]);
 async function stop(){
  if(stopLock.current||!detail||(!pendingStop&&stopReason.trim().length<5))return;
  const command=pendingStop||{requestId:requestId('schedule_stop'),expectedRevision:detail.revision,reason:stopReason};
  stopLock.current=true;setPendingStop(command);setBusy(true);setError('');
  try{await tasksApi.r18Stop(detail.id,command);setPendingStop(null);setStopReason('');setAttempt(v=>v+1);}
  catch(e){if(!uncertain(e))setPendingStop(null);fail(e);}finally{stopLock.current=false;setBusy(false);}
 }
 if(denied)return <Alert type="error" showIcon message={error} action={<Button onClick={()=>{setDenied(false);setAttempt(v=>v+1);}}>Recheck access</Button>}/>;
 return <div className="r18-page">
  <Card className="r18-card" title={<Space><CalendarClock size={18}/>{rulesMode?'Automatic task rules':'Recurring schedules'}</Space>} extra={<Space><Button icon={<RefreshCw size={15}/>} loading={loading} disabled={failureMutation} onClick={()=>setAttempt(v=>v+1)}>Refresh</Button><Button type="primary" icon={<Plus size={15}/>} disabled={failureMutation||!status?.enabled||!status?.automaticAdmission||loading||rulesMode&&(!status?.portfolioSupported||previousPlans)} onClick={()=>setCreating(true)}>{rulesMode?'Create recurring workflow':'New schedule'}</Button></Space>}>
   <div className="r18-stack">
    {error&&<Alert type="error" showIcon message={error}/>}
    {status&&!status.enabled&&<Alert type="warning" showIcon message="Recurring admission is disabled" description="Automatic task creation is paused. Existing schedules are retained but are not loaded while scheduling is disabled."/>}
    {rulesMode&&status?.enabled&&!status.portfolioSupported&&<Alert type="warning" showIcon message="All-seller workflow planning unavailable" description="Deploy migration 159 and restart the API workers before approving a new workflow."/>}
    {rulesMode&&<Space wrap><Button type={!previousPlans&&!failureView?'primary':'default'} disabled={failureMutation} onClick={()=>{setPage(1);setPreviousPlans(false);setFailureView(false);}}>All-seller workflows</Button><Button type={previousPlans?'primary':'default'} disabled={failureMutation} onClick={()=>{setPage(1);setPreviousPlans(true);setFailureView(false);}}>Previous approved schedules</Button><Button type={failureView?'primary':'default'} disabled={failureMutation||!status?.enabled||!status?.portfolioSupported} onClick={()=>{setPreviousPlans(false);setFailureView(true);}}>Seller failure queue</Button></Space>}
    {rulesMode&&previousPlans&&<Typography.Text type="secondary">Historical selected-seller approvals are not widened automatically. Stop overlapping plans before approving an all-seller workflow for that profile.</Typography.Text>}
    {status?.enabled&&!status.automaticAdmission&&<Alert type="warning" showIcon message={'Runtime '+human(status.runtimeMode)} description="New admissions are paused. Existing records are retained."/>}
    <Typography.Text type="secondary">A linked occurrence means an assignment was created, not that work was approved or independently verified. Blocked and missed slots require manager review.</Typography.Text>
    {rulesMode&&failureView&&status?.enabled&&status.portfolioSupported&&<SellerFailureQueue onDenied={deny} refresh={attempt} disabled={busy||Boolean(pendingStop)} onChanged={()=>setAttempt(v=>v+1)} onMutation={setFailureMutation} onInspect={r=>{setSelected(r.planId);setHistoryPage(1);setWorkRunId(r.runId);setWorkPage(1);setWorkState(r.state);setPendingStop(null);setStopReason('');}}/>}
    {!failureView&&status?.enabled&&(!rulesMode||previousPlans||status.portfolioSupported)&&<><Table rowKey="id" loading={loading} size="middle" dataSource={plans} scroll={{x:1150}} pagination={false} locale={{emptyText:<Empty description="No approved schedules"/>}} columns={[
     {title:rulesMode?'Rule / workflow':'Workflow',width:230,render:(_,r)=><div><Typography.Text strong>{r.ruleName||human(r.profileKey)}</Typography.Text>{r.ruleName&&<div><Typography.Text type="secondary">{human(r.profileKey)}</Typography.Text></div>}</div>},...(rulesMode?[{title:'Create task when',width:220,render:(_,r)=>triggerNames[r.ruleTrigger]||'Every scheduled run'}]:[]),{title:'Employee / reviewer',width:180,render:(_,r)=><div><Typography.Text strong>{r.sellerScope==='ALL_ASSIGNED'?'Current seller owner':r.assigneeName||'Name unavailable'}</Typography.Text><div><Typography.Text type="secondary">{r.sellerScope==='ALL_ASSIGNED'?'Current supervisor':r.reviewerName||'Name unavailable'}</Typography.Text></div></div>},{title:'State',render:(_,r)=><div><State value={r.state}/>{r.planningFailureCode&&<div><Typography.Text type="danger">Planning needs review</Typography.Text></div>}{rulesMode&&<div><Typography.Text type="secondary">{r.endDate?'Ends '+r.endDate:r.sellerScope==='ALL_ASSIGNED'||r.plannedThrough?'Until stopped':'Review schedule'}</Typography.Text></div>}</div>,width:160},
     {title:'Pending',dataIndex:'pending',width:85},{title:'Assigned',dataIndex:'linked',width:90},{title:'Blocked',dataIndex:'blocked',width:85},{title:'Missed / deferred',render:(_,r)=>(r.missed||0)+' / '+(r.deferred||0),width:130},
     {title:'Next run (IST)',dataIndex:'nextAtUtc',render:dateTime,width:185},{title:'Details',render:(_,r)=><Button size="small" onClick={()=>{setSelected(r.id);setWorkState('ALL');setHistoryPage(1);setWorkRunId(null);setWorkPage(1);setStopReason('');setPendingStop(null);}}>Open</Button>,width:90}
    ]}/>
    <Pagination current={page} pageSize={pageSize} total={total} showSizeChanger={false} onChange={setPage}/></>}
   </div>
  </Card>
  <Drawer title={rulesMode?'Create automatic task rule':'Approve recurring workflow'} open={creating&&status?.enabled===true&&status?.automaticAdmission===true} onClose={()=>setCreating(false)} width="min(900px, 100vw)" destroyOnHidden={false} closable={false} maskClosable={false} keyboard={false}>{creating&&status?.enabled===true&&status?.automaticAdmission===true&&<ScheduleEditor initialVersion={initialVersion} rulesMode={rulesMode} onRevoked={deny} onClose={()=>setCreating(false)} onDone={()=>{setCreating(false);setAttempt(v=>v+1);}}/>}</Drawer>
  <Drawer title={rulesMode?'Task rule history':'Schedule history'} open={Boolean(selected)} width="min(1050px, 100vw)" onClose={()=>{if(!pendingStop&&!busy){setSelected(null);setDetail(null);}}} maskClosable={!pendingStop&&!busy} closable={!pendingStop&&!busy} keyboard={!pendingStop&&!busy}>
   {detail?<div className="r18-stack">
    <Space wrap><State value={detail.state}/><Typography.Text strong>{human(detail.profileKey)}</Typography.Text><Typography.Text>{human(detail.config.frequency)} / {detail.config.localTime}</Typography.Text></Space>
    {rulesMode&&<Typography.Text>Rule: {detail.config.taskRule?.name||human(detail.profileKey)}. Trigger: {triggerName(detail.config.taskRule,detail.config.extras)}</Typography.Text>}
    <Typography.Text>Approved calendar revision {detail.config.calendarRevision}</Typography.Text>
    <Typography.Text>{detail.config.startDate} {detail.config.endDate?'to '+detail.config.endDate:'until stopped'}. Approval reason: {detail.config.reason}</Typography.Text>
    {detail.planningFailureCode&&<Alert type="warning" showIcon message="Rolling planning needs review" description={detail.planningFailureCode}/>}
    {detail.plannedThrough&&<Typography.Text>Occurrences planned through {detail.plannedThrough}.</Typography.Text>}
    {detail.sellerScope==='ALL_ASSIGNED'?<>
      <Typography.Text strong>All-seller execution history</Typography.Text>
      <Table rowKey="id" size="small" dataSource={detail.slots} pagination={false} scroll={{x:850}} columns={[
       {title:'Date',dataIndex:'localDate'},{title:'State',dataIndex:'state',render:v=><State value={v}/>},
       {title:'Assigned sellers',dataIndex:'assigned'},{title:'Tasks',dataIndex:'tasks'},{title:'Pending',dataIndex:'pending'},
       {title:'Blocked',dataIndex:'blocked'},{title:'Deferred',dataIndex:'deferred'},
       {title:'Action',render:(_,r)=><Button size="small" disabled={detail.workRunId===r.id||busy||Boolean(pendingStop)} onClick={()=>{setWorkRunId(r.id);setWorkPage(1);}}>Seller results</Button>}
      ]}/>
      {detail.workRunId&&<><Typography.Text strong>Seller results for {detail.slots.find(r=>r.id===detail.workRunId)?.localDate||'selected occurrence'}</Typography.Text>
       <Field label="Seller result status"><Select value={workState} onChange={value=>{setWorkState(value);setWorkPage(1);}} options={['ALL','BLOCKED','DEFERRED','PENDING','ASSIGNED'].map(value=>({value,label:value==='ALL'?'All seller results':human(value)}))}/></Field>
        <Table rowKey="sellerId" size="small" dataSource={detail.work||[]} scroll={{x:850}} pagination={false} columns={[
        {title:'Seller',dataIndex:'sellerName'},{title:'Status',dataIndex:'state',render:v=><State value={v}/>},
        {title:'Employee',dataIndex:'assigneeName'},{title:'Reviewer',dataIndex:'reviewerName'},
        {title:'Diagnostic',dataIndex:'diagnostic',render:v=>human(v)||'None'},{title:'Attempts',dataIndex:'attempts'},{title:'Next retry (IST)',dataIndex:'nextAttemptAtUtc',render:dateTime},{title:'Task ID',dataIndex:'taskId'}
       ]}/>
       <Pagination current={workPage} pageSize={50} total={detail.workPagination?.total||0} showSizeChanger={false} onChange={setWorkPage}/>
      </>}
     </>:<Table rowKey="id" size="small" dataSource={detail.slots} columns={slotColumns} scroll={{x:1070}} pagination={{pageSize:10}}/>}
    {detail.pagination?.total>detail.pagination?.limit&&<Pagination current={historyPage} total={detail.pagination.total} pageSize={detail.pagination.limit} showSizeChanger={false} onChange={page=>{setHistoryPage(page);setWorkRunId(null);setWorkPage(1);}}/>}
    {(detail.state==='ACTIVE'||pendingStop)&&<><Alert type="warning" showIcon message="Stopping a plan defers its pending occurrences. Assigned tasks and audit history remain intact."/><Field label="Stop reason"><Input.TextArea disabled={Boolean(pendingStop)||busy} value={stopReason} maxLength={1000} onChange={e=>setStopReason(e.target.value)}/></Field><Button danger loading={busy} disabled={!pendingStop&&(detail.state!=='ACTIVE'||stopReason.trim().length<5)} onClick={stop}>{pendingStop?'Retry same stop command':'Stop future assignments'}</Button></>}
    {detail.stopReason&&<Typography.Text>Stopped: {detail.stopReason}</Typography.Text>}
    {pendingStop&&<Alert type="warning" showIcon message="Stop outcome not confirmed. Retry the same command."/>}
   </div>:<Spin/>}
  </Drawer>
 </div>;
}
export function TaskAutomationRules(){
 const {user,hasPermission}=useAuth();const [params]=useSearchParams();
 const raw=params.get('plan'),initialPlan=raw&&/^pa_[a-f0-9]{24}$/.test(raw)?raw:null;
 const occurrence=params.get('occurrence'),initialOccurrence=initialPlan&&occurrence&&/^[a-zA-Z0-9_-]{1,50}$/.test(occurrence)?occurrence:null;
 if(!['rules_view','rules_manage','tasks_view','tasks_manage'].every(hasPermission))return <Alert type="error" showIcon message="Current rule and task management permissions required."/>;
 return <Schedules key={String(user?.Id||user?.id||user?._id||'unknown')+':rules:'+String(initialPlan)+':'+String(initialOccurrence)} rulesMode initialPlan={initialPlan} initialOccurrence={initialOccurrence}/>;
}
export default function RecurringTasksPage(){
 const {user,hasPermission}=useAuth();const identity=user?.id||user?.Id||user?._id||'unknown';
 const [params]=useSearchParams();const initialVersion=scheduleSelection(params);
 if(!hasPermission('tasks_view')||!hasPermission('tasks_manage'))return <Alert type="error" showIcon message="Current task management permission required."/>;
 return <Schedules key={String(identity)+':'+(initialVersion?.id||'directory')} initialVersion={initialVersion}/>;
}
