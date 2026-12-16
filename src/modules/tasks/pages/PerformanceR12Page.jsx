import { buyBoxOwnershipLabel } from '../../../utils/buyBoxPresentation.mjs';
import {TaskDetailEntry} from '../components/TaskDetailModal';
import {useTaskDetail,useTaskDetailLock} from '../components/taskDetailContext';
import {cleanTasksWorkspace} from '../utils/cleanWorkspace';
import ReportDateRangePicker from '../../../components/common/ReportDateRangePicker';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Empty,Input,Select,Spin,Tag,Typography} from 'antd';
import {TaskTable as Table,TaskDrawer as Drawer,TaskCard as Card,TaskSellerSelect} from '../components/TaskWorkspaceUi';
import {Link,useSearchParams,useNavigate} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import dayjs from 'dayjs';
import {useDateRange} from '../../../contexts/DateRangeContext';
import useSpecialistTasks from '../hooks/useSpecialistTasks';
import {useWorkflowApi} from '../components/workflowApiContext';
import './dfR9.css';
const {TextArea}=Input;
const modes=['employee','review','management'];
const newId=()=>globalThis.crypto?.randomUUID?.().replaceAll('-','').slice(0,24)||
  'r12'+Date.now()+Math.random().toString(36).slice(2);
const display=x=>x?String(x).replaceAll('_',' '):'Not recorded';
const stamp=x=>x?new Date(x).toLocaleString():'Unknown';
const iso=x=>{
 const d=new Date(x);
 return Number.isFinite(d.getTime())?d.toISOString():null;
};
const options=items=>items.map(value=>({value,label:display(value)}));
const badge=v=><Tag color={
 ['EVIDENCED_TERMINAL','APPROVED','OBSERVED_DAYS_COMPLETE','COMPARABLE','PRIORITY','NO_ACTION'].includes(v)?'green':
 ['EXCEPTION','FOLLOW_UP','ESCALATE','PARTIAL_DAYS','MISSING_METRIC','NO_FACTS','REWORK'].includes(v)?'orange':
 ['IN_PROGRESS','REQUESTED','SUBMITTED'].includes(v)?'blue':'default'
}>{display(v)}</Tag>;
function useCommand(refresh,denied){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[retry,setRetry]=useState(null);
 const taskDetail=useTaskDetail();useTaskDetailLock(busy||Boolean(retry));
 const run=async(key,body,fn)=>{
   if(busy)return false;
   const payload=retry?.key===key?retry.payload:{requestId:newId(),...body};
   setBusy(true);setError('');
   try{
     const response=await fn(payload);
     setRetry(null);await refresh?.(response.data);taskDetail?.changed();
     return true;
   }catch(e){
     setError(e?.message||'Performance operation failed. Check the source and revision.');
     if([401,403].includes(e?.status)){setRetry(null);denied?.();}
     else if(!e?.status||e.status>=500)setRetry({key,payload});
     else setRetry(null);
     return false;
   }finally{setBusy(false);}
 };
 return {run,busy,error,retry};
}
const Field=({label,value,onChange,rows=0,type='text',placeholder='',
  maxLength=1600})=><label className="r9-field">{label}
  {rows?<TextArea rows={rows} value={value} maxLength={maxLength}
    placeholder={placeholder} onChange={e=>onChange(e.target.value)}/>:
    <Input type={type} value={value} maxLength={maxLength}
      placeholder={placeholder} onChange={e=>onChange(e.target.value)}/>}
</label>;
const versioned=(task,payload)=>({expectedRevision:task.revision,...payload});

function ManagerSetup({onOpen,denied}){
 const tasksApi=useWorkflowApi();
 const [versions,setVersions]=useState([]),[chosen,setChosen]=useState(''),[versionDetails,setVersionDetails]=useState(null),[people,setPeople]=useState([]),[sellers,setSellers]=useState([]),[tasks,setTasks]=useState([]),[error,setError]=useState('');
 const [policy,setPolicy]=useState({currency:'INR',rankMetric:'',cohortPercent:'',declinePercent:'',ratingThreshold:4,maxCatalogAgeMinutes:'',maxRangeDays:'',maxCatalogItems:'',includeAds:null,includeTargets:null,allowMissingTarget:null,manualChecks:[],fallbackQueue:''});
 const [assignment,setAssignment]=useState({assigneeId:'',sellerIds:[],dueAt:''});
 const set=(k,v)=>setPolicy(x=>({...x,[k]:v})),assignField=(k,v)=>setAssignment(x=>({...x,[k]:v}));
 const refresh=useCallback(()=>Promise.all([tasksApi.canonicalVersions({limit:100}),tasksApi.canonicalOptions({limit:100}),tasksApi.taskSellerSeed(),tasksApi.r12Tasks('management')]).then(([vs,ps,ss,ts])=>{setVersions((vs.data?.versions||[]).filter(x=>['TOP_ASIN_MONITORING','GMS_ANALYSIS'].includes(x.profileKey)));setPeople(ps.data?.users||[]);const list=ss.data?.sellers||ss.data?.items||ss.data||[];setSellers(Array.isArray(list)?list.filter(s=>(s.Marketplace||s.marketplace)==='amazon.in').map(s=>({id:s.Id||s.id,name:s.Name||s.name})):[]);setTasks(ts.data?.tasks||[]);setError('');}).catch(e=>{if([401,403].includes(e?.status))denied();else setError(e.message);}),[tasksApi,denied]);
 useEffect(()=>{void refresh();},[refresh]);
 const v=versions.find(x=>x.id===chosen);
 const versionKey=v?JSON.stringify([v.id,v.status,v.revision]):null;
 const details=versionDetails?.key===versionKey?versionDetails:null,definition=details?.definition,pinned=details?.pinned;
 const selectedTemplateId=v?.templateId,selectedVersionId=v?.id,selectedStatus=v?.status;
 useEffect(()=>{let alive=true;
  if(selectedVersionId)Promise.all([tasksApi.canonicalVersion(selectedTemplateId,selectedVersionId),selectedStatus==='PUBLISHED'?tasksApi.r12Policy(selectedVersionId):Promise.resolve(null)]).then(([d,p])=>{if(alive){setVersionDetails({key:versionKey,definition:d.data?.definition,pinned:p?.data?.config||null});setAssignment({assigneeId:'',sellerIds:[],dueAt:''});}}).catch(e=>{if(alive){if([401,403].includes(e?.status))denied();else setError(e.message);}});
  return()=>{alive=false;};
 },[tasksApi,versionKey,selectedTemplateId,selectedVersionId,selectedStatus,denied]);
 const cmd=useCommand(async r=>{if(r?.id)onOpen(r.id);await refresh();},denied);
 const publish=()=>cmd.run('publish',{expectedRevision:v.revision,processing:{...policy,...Object.fromEntries(['cohortPercent','declinePercent','maxCatalogAgeMinutes','maxRangeDays','maxCatalogItems'].map(k=>[k,Number(policy[k])]))}},b=>tasksApi.r12Publish(chosen,b));
 const assign=()=>cmd.run('assign',{expectedRevision:0,versionId:chosen,assigneeId:assignment.assigneeId,reviewerId:definition.policy.review.reviewerId,sellerIds:assignment.sellerIds,dueAtUtc:iso(assignment.dueAt)},tasksApi.r12Assign);
 return <div className="r9-stack"><Card title="Reviewed performance monitoring policy" extra={<Button onClick={refresh}>Refresh</Button>}>
 <Alert type="warning" showIcon message="Review contribution metric, date range, coverage and source access" description="Only active Amazon India INR sellers are admitted. GMS analysis must include the target source. All selected financial sources require their normal view permissions for both worker and reviewer."/>
 <label className="r9-field">Canonical template version<Select value={chosen||undefined} onChange={setChosen} options={versions.map(x=>({value:x.id,label:x.name+' v'+x.version+' / '+x.status}))}/></label>
 {v?.status==='DRAFT'&&<div className="r9-stack">
 <label className="r9-field">Contribution ranking metric<Select value={policy.rankMetric||undefined} options={[{value:'orderedRevenue',label:'Ordered revenue'},{value:'orderedUnits',label:'Ordered units'}]} onChange={x=>set('rankMetric',x)}/></label>
 <div className="r9-two">{[['cohortPercent','Priority contribution percentage (workbook suggests 80%)'],['declinePercent','Material revenue decline percentage'],['maxCatalogAgeMinutes','Maximum catalog observation age (minutes)'],['maxRangeDays','Maximum reporting range (1 to 31 days)'],['maxCatalogItems','Maximum catalog items (1 to 5000)']].map(([k,label])=><Field key={k} label={label} type="number" value={policy[k]} onChange={x=>set(k,x)}/>)}<Field label="Reviewed escalation fallback queue" value={policy.fallbackQueue} onChange={x=>set('fallbackQueue',x)}/></div>
 <Alert showIcon type="info" message="Rating criterion: below 4.0. Ranking never excludes unknown items from the full eligible monitoring population."/>
 {[[ 'includeAds','Include canonical Ads facts'],['includeTargets','Include stored GMS targets'],['allowMissingTarget','Permit explicitly owned missing or incompatible target follow-up']].map(([k,label])=><label key={k} className="r9-field">{label}<Select value={policy[k]??undefined} options={[{value:true,label:'Yes'},{value:false,label:'No'}]} onChange={x=>set(k,x)}/></label>)}
 <label className="r9-field">Required attributed manual checks for this occurrence<Select mode="multiple" value={policy.manualChecks} options={options(MANUAL_CHECKS)} onChange={x=>set('manualChecks',x)}/></label>
 <Typography.Text type="secondary">Select only the checks appropriate to this reviewed cadence. Unknown checks must remain explicitly unresolved; no automatic LQS, forecast or provider verification is fabricated.</Typography.Text>
 <Button type="primary" disabled={!v.readiness?.policyComplete||!policy.rankMetric||!policy.fallbackQueue||!policy.cohortPercent||!policy.declinePercent||!policy.maxCatalogAgeMinutes||!policy.maxRangeDays||!policy.maxCatalogItems||[policy.includeAds,policy.includeTargets,policy.allowMissingTarget].some(x=>x===null)} loading={cmd.busy} onClick={publish}>Publish reviewed performance policy</Button></div>}
 {v?.status==='PUBLISHED'&&pinned&&definition&&<div className="r9-stack"><Alert showIcon type="info" message={'Pinned cohort: '+pinned.cohortPercent+'% / '+pinned.rankMetric} description={'Maximum reporting window: '+pinned.maxRangeDays+' days | Ads: '+(pinned.includeAds?'included':'not configured')+' | Targets: '+(pinned.includeTargets?'included':'not configured')}/>
 {definition.policy.assignment.strategy==='EXPLICIT'&&Array.isArray(definition.policy.assignment.assigneeIds)&&definition.policy.review.reviewerId?<> <label className="r9-field">Assigned brand manager<Select value={assignment.assigneeId||undefined} options={people.filter(x=>x.canExecute&&definition.policy.assignment.assigneeIds.includes(x.id)).map(x=>({value:x.id,label:x.name}))} onChange={x=>assignField('assigneeId',x)}/></label>
 <div>Independent reviewer: {people.find(x=>x.id===definition.policy.review.reviewerId)?.name||definition.policy.review.reviewerId}</div>
 <label className="r9-field">Assigned sellers<TaskSellerSelect onDenied={denied} aria-label="Assigned seller scope" mode="multiple" value={assignment.sellerIds} options={sellers.map(x=>({value:x.id,label:x.name}))} onChange={x=>assignField('sellerIds',x)}/></label>
 <Field label="Assignment due" type="datetime-local" value={assignment.dueAt} onChange={x=>assignField('dueAt',x)}/>
 <Button type="primary" loading={cmd.busy} disabled={!assignment.assigneeId||!assignment.sellerIds.length||!assignment.dueAt} onClick={assign}>Assign monitoring work</Button></>:<Alert showIcon type="info" message="Assign using the seller owner and current supervisor" description="Open this published template to create a task using its saved assignment policy. The employee and supervisor are resolved from the selected seller scope." action={<Link to={'/tasks/templates/'+encodeURIComponent(v.templateId)+'?version='+encodeURIComponent(v.id)}>Open published template</Link>}/>}</div>}
 {error&&<Alert type="error" message={error}/>}
 {cmd.error&&<Alert type="error" message={cmd.error}/>}</Card>
 <Card title="Existing performance assignments">{tasks.length?tasks.map(t=><Button key={t.id} block onClick={()=>onOpen(t.id)}>{t.title} | {display(t.status)}</Button>):<Empty description="No performance assignments"/>}</Card></div>;
}

const MANUAL_CHECKS=['INVENTORY','BUY_BOX','PRICE','LISTING','SUPPRESSION','NODE','LQS','PO','DF','FORECAST','SUPPORT','COMMUNICATION'];
const CATEGORIES=[...new Set([...MANUAL_CHECKS,'ADS','TARGET','RATING','OTHER'])];
const FILTERS=['ALL','PRIORITY','FLAGGED','UNREVIEWED','FOLLOW_UP','SELLER'];
const value=v=>v===null||v===undefined?'Unknown':String(v);
const number=v=>v===null||v===undefined?'Unknown':Number.isFinite(Number(v))?Number(v).toLocaleString('en-IN',{maximumFractionDigits:2}):String(v);
const money=v=>v===null||v===undefined?'Unknown':'₹'+number(v);
const pct=v=>v===null||v===undefined?'Unknown':number(v)+'%';
const localTime=v=>v?dayjs(v).format('YYYY-MM-DDTHH:mm'):'';
const dateValue=v=>v&&dayjs(v).isValid()?dayjs(v).format('YYYY-MM-DD'):'';
function CapturedDetail({item}){
 const r=item.data,g=r.gms,c=r.catalog,a=r.ads,t=r.target;
 return <div className="r9-stack">
 <Alert showIcon type="info" message="Pinned source observation, not independent external verification" description="Unknown or stale source data does not prove healthy performance. A sales decline is not proof of a particular business cause."/>
 <Card size="small" title="GMS observed reporting periods"><div className="r9-two">
 <div><strong>Current ordered revenue</strong><p>{money(g.currentRevenue)} | Units {number(g.currentUnits)}</p>{badge(g.currentCoverage)}<div>{g.currentDays}/{g.expectedDays} observed days</div></div>
 <div><strong>Comparison ordered revenue</strong><p>{money(g.previousRevenue)} | Units {number(g.previousUnits)}</p>{badge(g.previousCoverage)}<div>{g.previousDays}/{g.expectedDays} observed days</div></div>
 <div>Revenue change: {pct(g.revenueChangePct)}</div><div>Units change: {pct(g.unitChangePct)}</div></div>{badge(g.comparisonStatus)}</Card>
 {c&&<Card size="small" title="Catalog database observation"><div className="r9-two"><div>ASIN {c.asin} / SKU {value(c.sku)}<p>{value(c.title)}</p><p>Brand: {value(c.brand)} | Parent: {value(c.parentAsin)}</p></div><div>Rating: {value(c.rating)} / 5<br/>Price: {money(c.currentPrice)}<br/>Availability: {value(c.availability)} / {value(c.availabilityStatus)}<br/>Stock: {value(c.stockLevel)}<br/>Tracked seller Buy Box: {buyBoxOwnershipLabel(c.buyBoxWin)} | Price dispute flag: {value(c.priceDispute)}</div></div>{badge(c.freshness)}<p>Database clock: {value(c.observedAtDatabaseClock)} | Age minutes: {value(c.ageMinutes)}</p><Typography.Text type="secondary">Stored catalog signals are observations, not proof of current sellability or Buy Box recovery.</Typography.Text></Card>}
 <Card size="small" title="Canonical Ads daily facts">{badge(a?.status)}{a?.totals&&<div className="r9-two"><div>Ad spend {money(a.totals.spend)}<br/>Ad sales {money(a.totals.sales)}<br/>Ads report total sales {money(a.totals.totalSales)}<br/>Orders {number(a.totals.orders)}</div><div>ACoS {pct(a.ratios?.acos?.value)} ({display(a.ratios?.acos?.status)})<br/>TACoS {pct(a.ratios?.tacos?.value)} ({display(a.ratios?.tacos?.status)})<br/>ROAS {number(a.ratios?.roas?.value)}<br/>Observed days {a.coveredDays}/{a.expectedDays}</div></div>}</Card>
 {r.kind==='SELLER'&&<Card size="small" title="Stored GMS target comparison">{badge(t?.status)}<p>Target {money(t?.target)} | Comparable actual {money(t?.actual)} | Attainment {pct(t?.attainmentPct)}</p><p>{display(t?.basis)} | Target version digest: {value(t?.definitionHash)}</p>{t?.definitions?.length>0&&<details><summary>Exact target definitions and stored breakdowns</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify({definitions:t.definitions,breakdowns:t.breakdowns,selectedBreakdownIds:t.selectedBreakdownIds},null,2)}</pre></details>}</Card>}
 <Card size="small" title="Flags and existing business references">{r.flags.length?r.flags.map(k=><Tag color="orange" key={k}>{display(k)}</Tag>):<Typography.Text type="secondary">No flags in this selected source contract.</Typography.Text>}
 {r.issueRefs.length>0&&<Table size="small" rowKey={x=>x.kind+':'+x.id} dataSource={r.issueRefs} pagination={{pageSize:5}} columns={[{title:'Existing source',dataIndex:'kind'},{title:'Business ID',dataIndex:'id'},{title:'State at capture',dataIndex:'state'}]}/>}</Card>
 </div>;
}
function DecisionDrawer({task,snapshot,config,item,readonly,onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const r=item.data,d=item.decision?.data;
 const [kind,setKind]=useState(d?.disposition||'FOLLOW_UP'),[note,setNote]=useState(d?.note||''),[owner,setOwner]=useState(d?.ownerId||task.assignedTo||''),[due,setDue]=useState(localTime(d?.dueAtUtc)),[next,setNext]=useState(d?.nextAction||''),[link,setLink]=useState(d?.linkedIssue?d.linkedIssue.kind+':'+d.linkedIssue.id:'');
 const [checks,setChecks]=useState((r.kind==='CATALOG'?config.manualChecks:[]).map(category=>{const x=d?.manualChecks?.find(c=>c.category===category);return {category,state:x?.state||'UNKNOWN',note:x?.note||'',sourceReceipt:x?.sourceReceipt||'',observedAt:localTime(x?.observedAtUtc)};}));
 const [findings,setFindings]=useState((d?.findings||[]).map(x=>({...x,sourceReceipt:x.sourceReceipt||'',observedAt:localTime(x.observedAtUtc)})));
 const cmd=useCommand(async()=>{await onDone();onClose();},denied);
 const updateCheck=(i,k,v)=>setChecks(old=>old.map((x,j)=>j===i?{...x,[k]:v}:x));
 const updateFinding=(i,k,v)=>setFindings(old=>old.map((x,j)=>j===i?{...x,[k]:v}:x));
 const save=()=>{
   const disposition={subjectKey:r.subjectKey,disposition:kind,note,manualChecks:checks.map(x=>({category:x.category,state:x.state,note:x.note,sourceReceipt:x.state==='UNKNOWN'?null:x.sourceReceipt,observedAtUtc:x.state==='UNKNOWN'?null:iso(x.observedAt)})),
     findings:findings.map(x=>({category:x.category,certainty:x.certainty,note:x.note,sourceReceipt:x.certainty==='HYPOTHESIS'?null:x.sourceReceipt,observedAtUtc:x.certainty==='HYPOTHESIS'?null:iso(x.observedAt)}))};
   if(kind!=='NO_ACTION')Object.assign(disposition,{ownerId:owner,dueAtUtc:iso(due),nextAction:next});
   if(kind==='LINK_EXISTING'){const ref=r.issueRefs.find(x=>x.kind+':'+x.id===link);disposition.linkedIssue=ref?{kind:ref.kind,id:ref.id}:null;}
   return cmd.run('disposition',versioned(task,{snapshotId:snapshot.id,decisions:[disposition]}),b=>tasksApi.r12Decide(task.id,b));
 };
 return <Drawer locked={Boolean(cmd.busy||cmd.retry)} open width="min(96vw,880px)" title={r.catalog?r.catalog.asin+' / '+value(r.catalog.sku):'Seller '+r.sellerId+' performance'} onClose={onClose}><div className="r9-stack">
 <CapturedDetail item={item}/>
 {readonly?<Card title="Recorded disposition">{d?<><p>{display(d.disposition)} | {d.note}</p>{d.ownerId&&<p>Owner {d.ownerId} | Due {stamp(d.dueAtUtc)} | {d.nextAction}</p>}<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(d,null,2)}</pre></>:<Empty description="No recorded decision"/>}</Card>:<>
 <Card size="small" title="Required attributed manual checks">{checks.length===0?<Typography.Text type="secondary">No additional manual categories configured for this subject.</Typography.Text>:checks.map((x,i)=><Card size="small" key={x.category} title={display(x.category)}><label className="r9-field">Observation state<Select value={x.state} options={options(['UNKNOWN','OBSERVED_NORMAL','OBSERVED_EXCEPTION'])} onChange={v=>updateCheck(i,'state',v)}/></label><Field label="Observation or unknown reason" value={x.note} onChange={v=>updateCheck(i,'note',v)} rows={2}/>{x.state!=='UNKNOWN'&&<div className="r9-two"><Field label="Attributed source receipt" value={x.sourceReceipt} onChange={v=>updateCheck(i,'sourceReceipt',v)}/><Field label="Actual observation time" type="datetime-local" value={x.observedAt} onChange={v=>updateCheck(i,'observedAt',v)}/></div>}</Card>)}</Card>
 <Card size="small" title="Findings and root-cause hypotheses" extra={<Button disabled={findings.length>=20} onClick={()=>setFindings(old=>[...old,{category:'OTHER',certainty:'HYPOTHESIS',note:'',sourceReceipt:'',observedAt:''}])}>Add finding</Button>}>
 <Typography.Paragraph type="secondary">A decline can justify an investigation, not an automatically confirmed root cause. An observed condition requires attributable evidence.</Typography.Paragraph>
 {findings.map((x,i)=><Card size="small" key={i}><div className="r9-two"><label className="r9-field">Category<Select value={x.category} options={options(CATEGORIES)} onChange={v=>updateFinding(i,'category',v)}/></label><label className="r9-field">Evidence level<Select value={x.certainty} options={options(['HYPOTHESIS','OBSERVED_CONDITION'])} onChange={v=>updateFinding(i,'certainty',v)}/></label></div><Field label="Finding or hypothesis" rows={3} value={x.note} onChange={v=>updateFinding(i,'note',v)}/>{x.certainty==='OBSERVED_CONDITION'&&<div className="r9-two"><Field label="Source receipt" value={x.sourceReceipt} onChange={v=>updateFinding(i,'sourceReceipt',v)}/><Field label="Observed at" type="datetime-local" value={x.observedAt} onChange={v=>updateFinding(i,'observedAt',v)}/></div>}<Button onClick={()=>setFindings(old=>old.filter((_,j)=>j!==i))}>Remove finding</Button></Card>)}</Card>
 <label className="r9-field">Disposition<Select value={kind} options={options(['NO_ACTION','FOLLOW_UP',...(r.issueRefs.length?['LINK_EXISTING']:[]),'ESCALATE'])} onChange={setKind}/></label>
 <Field label="Reasoned assessment" value={note} onChange={setNote} rows={3}/>
 {kind!=='NO_ACTION'&&<><div className="r9-two"><Field label="Authorized follow-up owner ID" value={owner} onChange={setOwner}/><Field label="Future follow-up deadline" type="datetime-local" value={due} onChange={setDue}/></div><Field label="Next action" value={next} onChange={setNext} rows={3}/>{kind==='LINK_EXISTING'&&<label className="r9-field">Exact existing business issue<Select value={link||undefined} options={r.issueRefs.map(x=>({value:x.kind+':'+x.id,label:x.kind+' / '+x.id+' / '+x.state}))} onChange={setLink}/></label>}{kind==='ESCALATE'&&<Alert type="warning" showIcon message={'Record management escalation to '+config.fallbackQueue} description="A different authorized manager or reviewer must own this follow-up. The decision is visible in monitoring work; no duplicate corrective task or external message is created."/>}</>}
 {cmd.error&&<Alert type="error" message={cmd.error}/>}<Button type="primary" loading={cmd.busy} disabled={note.trim().length<5||(kind!=='NO_ACTION'&&(!owner||!due||next.trim().length<5))||(kind==='LINK_EXISTING'&&!link)} onClick={save}>{cmd.retry?'Retry exact disposition':'Record attributable disposition'}</Button></>}
 </div></Drawer>;
}
function RawTaskBoard({id,mode,denied,onBack}){
 const tasksApi=useWorkflowApi();
 const globalRange=useDateRange();
 const {hasPermission}=useAuth();
 const [period,setPeriod]=useState({startDate:dateValue(globalRange.startDate),endDate:dateValue(globalRange.endDate)});
 const [data,setData]=useState(null),[err,setErr]=useState(''),[refreshing,setLoading]=useState(false),[outcome,setOutcome]=useState(null),[page,setPage]=useState(1),[limit,setLimit]=useState(25),[filter,setFilter]=useState('ALL'),[seller,setSeller]=useState(''),[searchDraft,setSearchDraft]=useState(''),[search,setSearch]=useState(''),[history,setHistory]=useState(''),[detail,setDetail]=useState(null),[selected,setSelected]=useState([]),[bulkNote,setBulkNote]=useState(''),[feedback,setFeedback]=useState('');
 const readKey=JSON.stringify([id,mode,page,limit,filter,seller,search,history]);
 const loading=refreshing||outcome?.key!==readKey,fresh=outcome?.key===readKey&&outcome.ok&&!refreshing;
 const seq=useRef(0);
 const cancel=useCallback(()=>{seq.current++;},[]);
 const load=useCallback(()=>{
   const n=++seq.current;
   const params={page,limit,filter,sellerId:seller,search,snapshotId:history||undefined};
   return tasksApi.r12Task(id,params).then(async result=>{
     if(mode==='review'&&['SUBMITTED','APPROVED'].includes(result.data.task.status))result=await tasksApi.r12Task(id,{page,limit,filter,sellerId:seller,search,sealed:true});
     if(seq.current!==n)return;
     setData(result.data);setOutcome({key:readKey,ok:true});setErr('');setSelected([]);
   }).catch(e=>{if(seq.current!==n)return;setOutcome({key:readKey,ok:false});if([401,403].includes(e?.status)){setData(null);setDetail(null);denied();}else setErr(e.message);})
    .finally(()=>{if(seq.current===n)setLoading(false);});
 },[tasksApi,id,mode,page,limit,filter,seller,search,history,readKey,denied]);
 const refresh=useCallback(()=>{setLoading(true);return load();},[load]);
 useEffect(()=>{void load();return cancel;},[load,cancel]);
 const cmd=useCommand(async r=>{if(r?.snapshotId){setHistory('');setPage(1);}await refresh();},denied);
 const resetPage=fn=>v=>{setPage(1);fn(v);};
 if(!data)return err?<Alert type="error" message={err}/>:<Spin/>;
 const {task,config,portfolio,snapshot,disposition,rows,pagination,submission}=data;
 const action={ASSIGNED:'ACCEPT',ACCEPTED:'START',REWORK:'RESTART_REWORK',IN_PROGRESS:'SUBMIT'}[task.status];
 const writable=fresh&&mode==='employee'&&task.status==='IN_PROGRESS'&&snapshot?.latest===true;
 const healthy=x=>!x.decision&&x.data.flags.length===0&&(x.data.kind==='SELLER'||config.manualChecks.length===0);
 const bulkSave=()=>cmd.run('bulk-disposition',versioned(task,{snapshotId:snapshot.id,decisions:rows.filter(x=>selected.includes(x.id)&&healthy(x)).map(x=>({subjectKey:x.data.subjectKey,disposition:'NO_ACTION',note:bulkNote,manualChecks:[],findings:[]}))}),b=>tasksApi.r12Decide(id,b));
 const review=decision=>cmd.run('review:'+decision,versioned(task,{decision,submissionId:submission.id,feedback:feedback||null}),b=>tasksApi.r12Review(id,b));
 const exportable=fresh&&hasPermission('gms_tracker_export')&&(!config.includeAds||hasPermission('adsreport_export'));
 const downloadSnapshot=async()=>{try{const result=await tasksApi.r12Export(id,{snapshotId:snapshot.id,sealed:!!submission});const url=URL.createObjectURL(new Blob([JSON.stringify(result.data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='retailops-r12-'+snapshot.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){if([401,403].includes(e?.status))denied();else setErr(e.message);}};
 return <div className="r9-stack">
 <div className="r9-heading"><div><Button onClick={onBack}>Back</Button><Typography.Title level={4}>{task.title}</Typography.Title>{badge(task.status)} <Typography.Text type="secondary">Revision {task.revision} | {display(task.profileKey)}</Typography.Text></div><Button onClick={refresh} loading={loading}>Refresh</Button></div>
 <Alert showIcon type="info" message="Canonical GMS, Ads and target observations" description="Unknown and stale sources remain unresolved. Approval accepts monitoring work, not revenue recovery or an external incident closure."/>
 {err&&<Alert type="error" showIcon message={err}/>}
 {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}
 {fresh&&mode==='employee'&&action&&<div className="r9-buttons"><Button type="primary" loading={cmd.busy} disabled={action==='SUBMIT'&&(!disposition?.complete||!snapshot?.latest)} onClick={()=>cmd.run('lifecycle',versioned(task,{action}),b=>tasksApi.r12Command(id,b))}>{display(action)}</Button></div>}
 {fresh&&mode==='employee'&&task.status==='IN_PROGRESS'&&<Card data-task-section="capture" title="Capture reviewed reporting period"><div className="r9-stack">{cleanTasksWorkspace?<div className="r9-field"><label htmlFor="r12-report-period">Reporting dates</label><ReportDateRangePicker idPrefix="r12-report-period" ariaLabel="Task reporting dates" startDate={period.startDate} endDate={period.endDate} maxDays={config.maxRangeDays} onDateRangeChange={({startDate,endDate})=>setPeriod({startDate:dateValue(startDate),endDate:dateValue(endDate)})}/></div>:<div className="r9-two"><Field label="Start date" type="date" value={period.startDate} onChange={x=>setPeriod(old=>({...old,startDate:x}))}/><Field label="End date" type="date" value={period.endDate} onChange={x=>setPeriod(old=>({...old,endDate:x}))}/></div>}<div className="r9-buttons"><Button onClick={()=>setPeriod({startDate:dateValue(globalRange.startDate),endDate:dateValue(globalRange.endDate)})}>Use shared GMS date range</Button><Button type="primary" loading={cmd.busy} disabled={!period.startDate||!period.endDate||period.startDate>period.endDate} onClick={()=>cmd.run('capture',versioned(task,{period}),b=>tasksApi.r12Capture(id,b))}>{cmd.retry?'Retry exact capture':'Capture canonical source snapshot'}</Button></div><Typography.Text type="secondary">Maximum {config.maxRangeDays} days. A new capture preserves earlier observations and requires new dispositions. Comparison is the immediately preceding equal-length period.</Typography.Text></div></Card>}
 {!snapshot?<Empty description="No source snapshot has been captured"/>:<>
 <Card data-task-section="snapshot" size="small" title={submission?'Exact sealed work submission':'Pinned reporting snapshot'} extra={<div className="r9-buttons">{exportable&&<Button size="small" onClick={downloadSnapshot}>Export evidence JSON</Button>}{!submission&&<Select style={{minWidth:150}} value={history||'LATEST'} options={[{value:'LATEST',label:'Latest snapshot'},...data.history.map(h=>({value:h.id,label:'Revision '+h.revision+' / '+stamp(h.capturedAtUtc)}))]} onChange={resetPage(x=>setHistory(x==='LATEST'?'':x))}/>}</div>}>
 <p>Current: {snapshot.meta.window.current.from} to {snapshot.meta.window.current.to} | Previous: {snapshot.meta.window.previous.from} to {snapshot.meta.window.previous.to}</p><p>Captured {stamp(snapshot.meta.capturedAtUtc)} | INR | {snapshot.count} subjects</p><Typography.Paragraph copyable style={{overflowWrap:'anywhere'}}>Source hash: {snapshot.hash}</Typography.Paragraph>{submission&&<Typography.Paragraph copyable style={{overflowWrap:'anywhere'}}>Submission hash: {submission.hash}</Typography.Paragraph>}
 {!snapshot.latest&&!submission&&<Alert type="warning" message="Historical snapshot is read-only"/>}
 <div className="r9-buttons"><Tag>Reviewed {disposition.reviewed}/{disposition.total}</Tag><Tag color={disposition.complete?'green':'orange'}>Ready {disposition.ready}/{disposition.total}</Tag><Tag>Follow-ups {disposition.followups}</Tag><Tag color="orange">Expired {disposition.expired}</Tag><Tag>Blocked target comparisons {disposition.targetBlocked}</Tag></div>
 <details><summary>Source coverage and capture basis</summary>{snapshot.meta.coverageNotes?.map(x=><p key={x}>{x}</p>)}<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(snapshot.meta.sources,null,2)}</pre></details>
 </Card>
 <Card title={'Contribution cohort: '+config.cohortPercent+'% of positive observed '+display(config.rankMetric)} size="small"><Table size="small" rowKey="sellerId" dataSource={snapshot.meta.cohorts||[]} pagination={false} scroll={{x:740}} columns={[{title:'Seller',dataIndex:'sellerId'},{title:'Eligible',dataIndex:'eligibleItems'},{title:'Priority',dataIndex:'priorityItems'},{title:'Unknown',dataIndex:'unknownItems'},{title:'Nonpositive',dataIndex:'nonPositiveItems'},{title:'Incomplete',dataIndex:'incompleteItems'},{title:'Contribution',render:(_,r)=>pct(r.priorityContributionPct)},{title:'Coverage',render:(_,r)=>badge(r.fullCoverage?'OBSERVED_DAYS_COMPLETE':'PARTIAL_DAYS')}]}/></Card>
 <Card title="Active catalog brand breakdown" size="small"><Typography.Text type="secondary">This breakdown follows captured catalog brand assignments. Totals remain unknown if any eligible item lacks complete observed-day coverage.</Typography.Text><Table size="small" rowKey="key" dataSource={snapshot.meta.brandSummaries||[]} pagination={{pageSize:10}} scroll={{x:900}} columns={[{title:'Seller',dataIndex:'sellerId'},{title:'Catalog brand',render:(_,r)=>value(r.brand)},{title:'Eligible',dataIndex:'eligibleItems'},{title:'Current GMS',render:(_,r)=>money(r.currentRevenue)},{title:'Prior GMS',render:(_,r)=>money(r.previousRevenue)},{title:'Units current / prior',render:(_,r)=>number(r.currentUnits)+' / '+number(r.previousUnits)},{title:'Complete current / prior',render:(_,r)=>r.currentCompleteItems+' / '+r.previousCompleteItems+' of '+r.eligibleItems}]}/></Card>
 <Card data-task-section="items" size="small" title="Full monitoring population">
 <div className="r9-stack">
 <div className="r9-two"><label className="r9-field">Disposition / cohort filter<Select value={filter} options={options(FILTERS)} onChange={resetPage(setFilter)}/></label><label className="r9-field">Seller portfolio<Select value={seller||'ALL'} options={[{value:'ALL',label:'All assigned sellers'},...portfolio.map(s=>({value:s.Id,label:s.Id}))]} onChange={resetPage(v=>setSeller(v==='ALL'?'':v))}/></label></div>
 <div className="r9-buttons"><Input.Search value={searchDraft} placeholder="Search ASIN, SKU, brand or seller" onChange={e=>setSearchDraft(e.target.value)} onSearch={v=>{setSearch(v);setPage(1);}} allowClear/></div>
 {writable&&selected.length>0&&<div className="r9-stack"><Field label={'Reasoned no-action assessment for '+selected.length+' unflagged selected rows'} value={bulkNote} onChange={setBulkNote}/><Button loading={cmd.busy} disabled={bulkNote.trim().length<5} onClick={bulkSave}>Record selected no-action dispositions</Button></div>}
 <Table size="small" rowKey="id" loading={loading} dataSource={rows} scroll={{x:1660}} pagination={{current:page,pageSize:limit,total:pagination.total,showSizeChanger:true,pageSizeOptions:[25,50,100],onChange:(p,l)=>{setPage(l!==limit?1:p);setLimit(l);}}} rowSelection={writable?{selectedRowKeys:selected,onChange:setSelected,getCheckboxProps:x=>({disabled:!healthy(x)})}:undefined} columns={[
 {title:'Seller / ASIN',fixed:'left',width:200,render:(_,x)=><><strong>{x.data.catalog?.asin||'Seller total'}</strong><div>{x.data.sellerId} / {value(x.data.catalog?.brand)}</div>{x.data.catalog&&<Typography.Text type="secondary">{value(x.data.catalog.sku)}</Typography.Text>}</>},
 {title:'Priority',width:105,render:(_,x)=><>{x.data.cohort?badge(x.data.cohort.state):'Seller'}{x.data.cohort?.rank&&<div>Rank {x.data.cohort.rank}</div>}</>},
 {title:'Current / prior GMS',width:185,render:(_,x)=><>{money(x.data.gms.currentRevenue)}<div>{money(x.data.gms.previousRevenue)}</div><div>Units {number(x.data.gms.currentUnits)} / {number(x.data.gms.previousUnits)}</div></>},
 {title:'Revenue change',width:110,render:(_,x)=>pct(x.data.gms.revenueChangePct)},
 {title:'Observed coverage',width:190,render:(_,x)=><>{badge(x.data.gms.currentCoverage)}<div>{x.data.gms.currentDays}/{x.data.gms.expectedDays} days</div><div>Prior {x.data.gms.previousDays}/{x.data.gms.expectedDays}</div></>},
 {title:'Ads',width:160,render:(_,x)=><>{badge(x.data.ads?.status)}{x.data.ads?.totals&&<div>Spend {money(x.data.ads.totals.spend)}<br/>ACoS {pct(x.data.ads.ratios?.acos?.value)}</div>}</>},
 {title:'Target / rating',width:150,render:(_,x)=>x.data.kind==='SELLER'?<>{badge(x.data.target?.status)}<div>{pct(x.data.target?.attainmentPct)}</div></>:<>{value(x.data.catalog?.rating)} / 5<br/>{badge(x.data.catalog?.freshness)}</>},
 {title:'Flags / existing issues',width:250,render:(_,x)=><>{x.data.flags.map(k=><Tag color="orange" key={k}>{display(k)}</Tag>)}{x.data.issueRefs.length>0&&<div>{x.data.issueRefs.length} scoped references</div>}</>},
 {title:'Disposition',width:185,render:(_,x)=><>{badge(x.decision?.data.disposition||'UNREVIEWED')}{x.decision?.data.ownerId&&<div>{x.decision.data.ownerId} | {stamp(x.decision.data.dueAtUtc)}</div>}</>},
 {title:'Action',fixed:'right',width:115,render:(_,x)=><Button size="small" onClick={()=>setDetail(x)}>{writable?'Review row':'Inspect'}</Button>}
 ]}/></div></Card>
 {fresh&&mode==='review'&&submission&&task.status==='SUBMITTED'&&<Card title="Independent final review"><Field label="Review feedback" rows={3} value={feedback} onChange={setFeedback}/><div className="r9-buttons"><Button type="primary" loading={cmd.busy} onClick={()=>review('APPROVE_WORK')}>Approve work</Button><Button disabled={feedback.trim().length<8} loading={cmd.busy} onClick={()=>review('RETURN_REWORK')}>Return for rework</Button></div></Card>}
 </>}
 {detail&&snapshot&&<DecisionDrawer key={snapshot.id+':'+detail.id} task={task} snapshot={snapshot} config={config} item={detail} readonly={!writable} onClose={()=>setDetail(null)} onDone={refresh} denied={denied}/>}
 </div>;
}
function TaskBoard(props){
 return <TaskDetailEntry taskId={props.id} mode={props.mode} onBack={props.onBack} onDenied={props.denied} render={(onBack,onDenied)=><RawTaskBoard {...props} onBack={onBack} denied={onDenied}/>}/>;
}
export function TaskDetailWork({taskId,mode,onBack,onDenied}){
 return <RawTaskBoard id={taskId} mode={mode} onBack={onBack} denied={onDenied}/>;
}

export default function PerformanceR12Page(){
 const tasksApi=useWorkflowApi();
 const {user,hasPermission}=useAuth(),[params,setParams]=useSearchParams(),navigate=useNavigate();
 const mode=modes.includes(params.get('mode'))?params.get('mode'):'employee';
 const selected=params.get('task')||'';
 const [page,setPage]=useState(1);
 const actorId=user?.Id||user?.id||user?._id;
 const allowed=mode==='employee'||(mode==='review'&&hasPermission('tasks_approve'))||(mode==='management'&&hasPermission('tasks_manage'));
 const {state,tasks,err,more,refresh,denied}=useSpecialistTasks({api:tasksApi,phase:'r12',actorId,mode,allowed,page});
 const open=id=>setParams({mode,task:id});
 if(state==='loading')return <Spin/>;
 if(state==='disabled')return <Alert showIcon type="info" message="Performance monitoring is not enabled" description="Migration 134 and reviewed financial source permissions and monitoring policies are required."/>;
 if(state==='denied'||!allowed)return <Alert showIcon type="error" message="Performance access unavailable or revoked"/>;
 if(state==='error')return <Alert type="error" message={err}/>;
 return <main className="r9-workspace"><div className="r9-heading"><div><Typography.Text type="secondary">TASKS / DLY-001 & DLY-0011</Typography.Text><Typography.Title level={3}>GMS analysis & Top ASIN monitoring</Typography.Title></div><Button onClick={()=>navigate('/tasks/my-day')}>Back to Tasks</Button></div>
 <div className="r9-buttons">{modes.filter(x=>x==='employee'||(x==='review'&&hasPermission('tasks_approve'))||(x==='management'&&hasPermission('tasks_manage'))).map(x=><Button key={x} type={x===mode?'primary':'default'} onClick={()=>{setPage(1);setParams({mode:x});}}>{display(x)}</Button>)}</div>
 {selected?<TaskBoard key={selected+mode} id={selected} mode={mode} denied={denied} onBack={()=>{setParams({mode});void refresh();}}/>:mode==='management'?<ManagerSetup onOpen={open} denied={denied}/>:<Card title="Assigned performance monitoring work" extra={<Button onClick={refresh}>Refresh</Button>}>{err&&<Alert type="error" message={err}/>}<Table rowKey="id" size="small" dataSource={tasks} pagination={false} columns={[{title:'Assignment',dataIndex:'title'},{title:'Workflow',render:(_,r)=>display(r.profileKey)},{title:'Status',render:(_,r)=>badge(r.status)},{title:'Due',render:(_,r)=>stamp(r.dueAtUtc)},{title:'Open',render:(_,r)=><Button onClick={()=>open(r.id)}>Open</Button>}]}/><div className="r9-buttons"><Button disabled={page===1} onClick={()=>setPage(p=>p-1)}>Previous</Button><span>Page {page}</span><Button disabled={!more} onClick={()=>setPage(p=>p+1)}>Next</Button></div></Card>}
 </main>;
}
