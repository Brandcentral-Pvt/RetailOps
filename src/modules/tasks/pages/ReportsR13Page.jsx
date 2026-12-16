import {TaskDetailEntry} from '../components/TaskDetailModal';
import {useTaskDetail,useTaskDetailLock} from '../components/taskDetailContext';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Empty,Input,Select,Spin,Tag,Typography} from 'antd';
import {TaskTable as Table,TaskDrawer as Drawer,TaskCard as Card,TaskSellerSelect,mergeTaskSellers} from '../components/TaskWorkspaceUi';
import {Link,useSearchParams,useNavigate} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import dayjs from 'dayjs';
import useSpecialistTasks from '../hooks/useSpecialistTasks';
import {useWorkflowApi} from '../components/workflowApiContext';
import './dfR9.css';
const {TextArea}=Input;
const modes=['employee','review','management'];
const newId=()=>globalThis.crypto?.randomUUID?.().replaceAll('-','').slice(0,24)||
  'r13'+Date.now()+Math.random().toString(36).slice(2);
const display=x=>x?String(x).replaceAll('_',' '):'Not recorded';
const stamp=x=>x?new Date(x).toLocaleString():'Unknown';
const iso=x=>{
 const d=new Date(x);
 return Number.isFinite(d.getTime())?d.toISOString():null;
};
const options=items=>items.map(value=>({value,label:display(value)}));
const badge=v=><Tag color={
 ['APPROVED','OBSERVED_DAYS_COMPLETE','COMPARABLE','READY','CONFIRMED_MANUAL','OBSERVED_BALANCE'].includes(v)?'green':
 ['READY_WITH_EXCEPTIONS','BLOCKED','BLOCKED_INCOMPLETE','LOW_BALANCE','STALE_BALANCE','MISSING_BALANCE','RECHARGE_UNVERIFIED','PARTIAL_DAY','PARTIAL_DAYS','FAILED','REWORK'].includes(v)?'orange':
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
     setError(e?.message||'Report operation failed. Check the source and revision.');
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
  {rows?<TextArea aria-label={label} rows={rows} value={value} maxLength={maxLength}
    placeholder={placeholder} onChange={e=>onChange(e.target.value)}/>:
    <Input aria-label={label} type={type} value={value} maxLength={maxLength}
      placeholder={placeholder} onChange={e=>onChange(e.target.value)}/>}
</label>;
const versioned=(task,payload)=>({expectedRevision:task.revision,...payload});


const profiles=['ADS_WALLET_REPORT','GMS_DAILY_REPORT'];
const CATEGORIES=['WALLET','ADS','GMS','TARGET','PO','INSTOCK','OOS','BUY_BOX','PRICE','PROMOTION','LISTING','SEASONAL','OTHER'];
const HEADERS=['sellerId','sourceAccountId','date','currency','adSpend','adSales','totalSales','sourceReceipt'];
const num=x=>x==null?'Unknown':Number.isFinite(Number(x))?Number(x).toLocaleString('en-IN',{maximumFractionDigits:2}):String(x);
const money=x=>x==null?'Unknown':'₹'+num(x);
const pct=x=>x==null?'Not comparable':num(x)+'%';
const localTime=x=>x?dayjs(x).format('YYYY-MM-DDTHH:mm'):'';
const rupees=x=>x==null?'':(Number(x)/100).toFixed(2);
const minor=x=>{if(typeof x!=='string'||!/^[0-9]{1,11}(?:\.\d{1,2})?$/.test(x))throw Error('Enter a nonnegative rupee value with at most two decimal places.');const [w,d='']=x.split('.'),n=Number(w)*100+Number(d.padEnd(2,'0'));if(!Number.isSafeInteger(n)||n>1000000000000)throw Error('Amount exceeds supported limit.');return n;};
function download(fileName,content,type='text/html;charset=utf-8'){
 const url=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement('a');a.href=url;a.download=fileName;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function Bool({label,value,onChange}){return <label className="r9-field">{label}<Select value={value??undefined} options={[{value:true,label:'Yes'},{value:false,label:'No'}]} onChange={onChange}/></label>;}
const blankPolicy=()=>({lagDays:'',cutoffLocal:'',includeToday:null,adsSource:'',walletMaxAgeMinutes:'',allowIncomplete:null,distributionRequired:null,materialChangePct:'',asinLimit:'',fallbackQueue:''});
function ManagerSetup({onOpen,denied}){
 const tasksApi=useWorkflowApi();
 const [versions,setVersions]=useState([]),[chosen,setChosen]=useState(''),[versionDetails,setVersionDetails]=useState(null),[people,setPeople]=useState([]),[sellers,setSellers]=useState([]),[tasks,setTasks]=useState([]),[error,setError]=useState('');
 const [policy,setPolicy]=useState(blankPolicy),[assignment,setAssignment]=useState({assigneeId:'',sellerIds:[],dueAt:'',reportDate:'',correctionOfTaskId:''}),[brands,setBrands]=useState({}),[routes,setRoutes]=useState({}),[routeLoading,setRouteLoading]=useState(false);
 const set=(k,v)=>setPolicy(x=>({...x,[k]:v})),setA=(k,v)=>setAssignment(x=>({...x,[k]:v})),setBrand=(id,k,v)=>setBrands(x=>({...x,[id]:{...x[id],[k]:v}}));
 const refresh=useCallback(()=>Promise.all([tasksApi.canonicalVersions({limit:100}),tasksApi.canonicalOptions({limit:100}),tasksApi.taskSellerSeed(),tasksApi.r13Tasks('management')]).then(([vs,ps,ss,ts])=>{setVersions((vs.data?.versions||[]).filter(x=>profiles.includes(x.profileKey)));setPeople(ps.data?.users||[]);const raw=ss.data?.sellers||ss.data?.items||ss.data||[];setSellers(Array.isArray(raw)?raw.filter(s=>(s.Marketplace||s.marketplace)==='amazon.in').map(s=>({id:s.Id||s.id,name:s.Name||s.name})):[]);setTasks(ts.data?.tasks||[]);setError('');}).catch(e=>{if([401,403].includes(e?.status))denied();else setError(e.message);}),[tasksApi,denied]);
 useEffect(()=>{void refresh();},[refresh]);
 const v=versions.find(x=>x.id===chosen),ads=v?.profileKey==='ADS_WALLET_REPORT';
 const versionKey=v?JSON.stringify([v.id,v.status,v.revision]):null;
 const details=versionDetails?.key===versionKey?versionDetails:null,definition=details?.definition,pinned=details?.pinned;
 const selectedTemplateId=v?.templateId,selectedVersionId=v?.id,selectedStatus=v?.status;
 useEffect(()=>{let alive=true;
  if(selectedVersionId)Promise.all([tasksApi.canonicalVersion(selectedTemplateId,selectedVersionId),selectedStatus==='PUBLISHED'?tasksApi.r13Policy(selectedVersionId):Promise.resolve(null)]).then(([d,p])=>{if(alive){setVersionDetails({key:versionKey,definition:d.data?.definition,pinned:p?.data?.config||null});}}).catch(e=>{if(alive){if([401,403].includes(e?.status))denied();else setError(e.message);}});
  return()=>{alive=false;};
 },[tasksApi,versionKey,selectedTemplateId,selectedVersionId,selectedStatus,denied]);
 const routesSequence=useRef(0);
 const invalidateRoutes=useCallback(()=>{routesSequence.current++;},[]);
 useEffect(()=>invalidateRoutes,[invalidateRoutes]);
 const changeVersion=id=>{invalidateRoutes();setChosen(id);setPolicy(blankPolicy());setAssignment({assigneeId:'',sellerIds:[],dueAt:'',reportDate:'',correctionOfTaskId:''});setBrands({});setRoutes({});setRouteLoading(false);};
 const chooseSellers=async ids=>{
  const n=++routesSequence.current;
  setA('sellerIds',ids);setBrands(old=>Object.fromEntries(ids.map(id=>[id,old[id]||{walletAccountRef:'',threshold:'',destinationId:''}])));setRoutes({});setRouteLoading(true);
  try{
   const data=await Promise.all(ids.map(async id=>[id,(await tasksApi.r13Destinations(id)).data?.destinations||[]]));
   if(n!==routesSequence.current)return;
   setRoutes(Object.fromEntries(data));
   // A previously selected destination is usable only when it still appears
   // in the fresh scoped directory for this seller.
   setBrands(old=>Object.fromEntries(data.map(([id,choices])=>[id,{...old[id],destinationId:choices.some(choice=>choice.id===old[id]?.destinationId)?old[id].destinationId:''}])));
  }catch(e){if(n===routesSequence.current){setRoutes({});setBrands(old=>Object.fromEntries(Object.entries(old).map(([id,value])=>[id,{...value,destinationId:''}])));if([401,403].includes(e?.status))denied();else setError(e.message);}}
  finally{if(n===routesSequence.current)setRouteLoading(false);}
 };
 const cmd=useCommand(async r=>{if(r?.id)onOpen(r.id);await refresh();},denied);
 const publish=()=>cmd.run('publish',{expectedRevision:v.revision,processing:{profileKey:v.profileKey,currency:'INR',timeZone:'Asia/Kolkata',lagDays:ads?Number(policy.lagDays):1,cutoffLocal:policy.cutoffLocal,includeToday:ads?false:policy.includeToday,adsSource:ads?policy.adsSource:'NOT_APPLICABLE',walletMaxAgeMinutes:ads?Number(policy.walletMaxAgeMinutes):1440,allowIncomplete:policy.allowIncomplete,distributionRequired:policy.distributionRequired,materialChangePct:Number(policy.materialChangePct),asinLimit:Number(policy.asinLimit),fallbackQueue:policy.fallbackQueue}},b=>tasksApi.r13Publish(chosen,b));
 const assign=()=>{try{const brandConfigs=assignment.sellerIds.map(id=>({sellerId:id,walletAccountRef:ads?brands[id]?.walletAccountRef||null:null,walletThresholdMinor:ads&&brands[id]?.threshold?minor(brands[id].threshold):null,destinationId:brands[id]?.destinationId||null}));setError('');void cmd.run('assign',{expectedRevision:0,versionId:chosen,assigneeId:assignment.assigneeId,reviewerId:definition.policy.review.reviewerId,sellerIds:assignment.sellerIds,reportDate:assignment.reportDate,dueAtUtc:iso(assignment.dueAt),brandConfigs,correctionOfTaskId:assignment.correctionOfTaskId||null},tasksApi.r13Assign);}catch(e){setError(e.message);}};
 return <div className="r9-stack"><Card title="Reviewed report variant policy" extra={<Button onClick={refresh}>Refresh</Button>}>
 <div className="r9-stack"><Alert showIcon type="warning" message="Choose a specific DLY-0012 variant and reviewed policy" description="R13 uses Amazon India INR sources. The Ads and wallet report and GMS daily report have separate canonical identities. No automatic payment or message transmission is performed."/>
 <label className="r9-field">Canonical report version<Select value={chosen||undefined} options={versions.map(x=>({value:x.id,label:x.name+' / '+display(x.profileKey)+' v'+x.version+' / '+x.status}))} onChange={changeVersion}/></label>
 {v?.status==='DRAFT'&&<>
 {ads?<><label className="r9-field">Reviewed reporting lag<Select value={policy.lagDays||undefined} options={[{value:1,label:'1 day before report date'},{value:2,label:'2 days before report date'}]} onChange={x=>set('lagDays',x)}/></label><label className="r9-field">Approved Ads source<Select value={policy.adsSource||undefined} options={options(['CANONICAL_ADS','NORMALIZED_ADBREW_CSV'])} onChange={x=>set('adsSource',x)}/></label><Field label="Wallet observation maximum age (minutes)" type="number" value={policy.walletMaxAgeMinutes} onChange={x=>set('walletMaxAgeMinutes',x)}/></>:<Bool label="Include optional explicitly partial report-date sales" value={policy.includeToday} onChange={x=>set('includeToday',x)}/>}
 <div className="r9-two"><Field label="Completeness cutoff (India local time)" type="time" value={policy.cutoffLocal} onChange={x=>set('cutoffLocal',x)}/><Field label="Material sales change percentage" type="number" value={policy.materialChangePct} onChange={x=>set('materialChangePct',x)}/><Field label="ASIN list size (1 to 25)" type="number" value={policy.asinLimit} onChange={x=>set('asinLimit',x)}/><Field label="Reviewed escalation fallback queue" value={policy.fallbackQueue} onChange={x=>set('fallbackQueue',x)}/></div>
 <Bool label="Permit incomplete data with explicit owned exceptions" value={policy.allowIncomplete} onChange={x=>set('allowIncomplete',x)}/>
 <Bool label="Require a reviewed delivery destination per brand" value={policy.distributionRequired} onChange={x=>set('distributionRequired',x)}/>
 <Button type="primary" loading={cmd.busy} disabled={!v.readiness?.policyComplete||!policy.cutoffLocal||!policy.materialChangePct||!policy.asinLimit||!policy.fallbackQueue||policy.allowIncomplete===null||policy.distributionRequired===null||(ads?(!policy.lagDays||!policy.adsSource||!policy.walletMaxAgeMinutes):policy.includeToday===null)} onClick={publish}>Publish reviewed report policy</Button></>}
 {v?.status==='PUBLISHED'&&pinned&&definition&&<>
 <Alert type="info" showIcon message={display(pinned.profileKey)} description={'Lag: '+pinned.lagDays+' day(s) | Cutoff: '+pinned.cutoffLocal+' IST | Distribution required: '+(pinned.distributionRequired?'Yes':'No')}/>
 {definition.policy.assignment.strategy==='EXPLICIT'&&Array.isArray(definition.policy.assignment.assigneeIds)&&definition.policy.review.reviewerId?<> <label className="r9-field">Assigned brand manager<Select value={assignment.assigneeId||undefined} options={people.filter(x=>x.canExecute&&definition.policy.assignment.assigneeIds.includes(x.id)).map(x=>({value:x.id,label:x.name}))} onChange={x=>setA('assigneeId',x)}/></label>
 <div>Independent reviewer: {people.find(x=>x.id===definition.policy.review.reviewerId)?.name||definition.policy.review.reviewerId}</div>
 <div className="r9-two"><Field label="Report calendar date (IST)" type="date" value={assignment.reportDate} onChange={x=>setA('reportDate',x)}/><Field label="Assignment due" type="datetime-local" value={assignment.dueAt} onChange={x=>setA('dueAt',x)}/></div>
 <label className="r9-field">Assigned seller portfolio<TaskSellerSelect onDenied={denied} aria-label="Assigned seller scope" onRecords={rows=>setSellers(old=>mergeTaskSellers(old,rows,s=>({id:s.Id||s.id,name:s.Name||s.name})))} mode="multiple" value={assignment.sellerIds} options={sellers.map(s=>({value:s.id,label:s.name}))} onChange={chooseSellers}/></label>
 {assignment.sellerIds.map(id=><Card size="small" key={id} title={sellers.find(x=>x.id===id)?.name||id}><div className="r9-stack">
 {ads&&<div className="r9-two"><Field label="Reviewed advertising account reference" value={brands[id]?.walletAccountRef||''} onChange={x=>setBrand(id,'walletAccountRef',x)}/><Field label="Low-wallet threshold (INR; blank means not configured)" value={brands[id]?.threshold||''} onChange={x=>setBrand(id,'threshold',x)}/></div>}
 <label className="r9-field">Reviewed existing R8 communication destination<Select allowClear loading={routeLoading} value={brands[id]?.destinationId||undefined} options={(routes[id]||[]).map(r=>({value:r.id,label:r.label+' / '+r.channel+' / '+r.id}))} onChange={x=>setBrand(id,'destinationId',x||'')}/></label>
 {!routeLoading&&!(routes[id]||[]).length&&<Alert type="warning" message="No active WhatsApp or email conversation for this seller. Configure an actual R8 seller communication before required distribution."/>}
 </div></Card>)}
 <Field label="Correction of approved task ID (optional, same variant/date/portfolio)" value={assignment.correctionOfTaskId} onChange={x=>setA('correctionOfTaskId',x)}/>
 <Button type="primary" loading={cmd.busy} disabled={!assignment.assigneeId||!assignment.reportDate||!assignment.dueAt||!assignment.sellerIds.length||routeLoading||assignment.sellerIds.some(id=>(ads&&!brands[id]?.walletAccountRef)||(pinned.distributionRequired&&!brands[id]?.destinationId))} onClick={assign}>Assign daily business report</Button></>:<Alert showIcon type="info" message="Assign using the seller owner and current supervisor" description="Open this published template to create a task using its saved assignment policy. The employee and supervisor are resolved from the selected seller scope." action={<Link to={'/tasks/templates/'+encodeURIComponent(v.templateId)+'?version='+encodeURIComponent(v.id)}>Open published template</Link>}/>}</>}
 {error&&<Alert type="error" showIcon message={error}/>}
 {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}</div></Card>
 <Card title="Existing report occurrences">{tasks.length?tasks.map(t=><Button key={t.id} block onClick={()=>onOpen(t.id)}>{display(t.profileKey)} | {t.reportDate} | {display(t.status)} | {t.id}</Button>):<Empty description="No report occurrences"/>}</Card></div>;
}
function FinancialPreview({source}){
 if(!source)return <Empty description="No captured financial source"/>;
 const a=source.ads,t=source.target;
 const periods=source.periods?Object.entries(source.periods).map(([key,x])=>({key,...x})):[{key:'Performance',...source.sales}];
 return <div className="r9-stack">
 <Typography.Text type="secondary">Captured {stamp(source.capturedAtUtc)} | INR | Ordered revenue is the GMS reporting basis. Observed coverage is not proof of provider completeness.</Typography.Text>
 {a&&<Card size="small" title="Advertising performance"><p>Period: {source.performancePeriod.from} | {display(a.source||'Unavailable')}</p>{badge(a.status)}<div className="r9-two"><p>Spend: {money(a.totals?.spend)}<br/>Ad sales: {money(a.totals?.sales)}<br/>Ads report total sales: {money(a.totals?.totalSales)}</p><p>ACoS: {pct(a.ratios?.acos?.value)}<br/>TACoS: {pct(a.ratios?.tacos?.value)}<br/>ROAS: {num(a.ratios?.roas?.value)}</p></div>{a.sourceHash&&<Typography.Paragraph copyable style={{overflowWrap:'anywhere'}}>Normalized source hash: {a.sourceHash}</Typography.Paragraph>}</Card>}
 <Card size="small" title="Sales performance by period"><Table size="small" rowKey="key" dataSource={periods} pagination={false} scroll={{x:980}} columns={[{title:'Period',dataIndex:'key',fixed:'left'},{title:'Dates',render:(_,r)=>r.period?r.period.from+' to '+r.period.to:'Not applicable'},{title:'Ordered revenue',render:(_,r)=>money(r.metrics?.orderedRevenue)},{title:'Ordered units',render:(_,r)=>num(r.metrics?.orderedUnits)},{title:'Shipped revenue',render:(_,r)=>money(r.metrics?.shippedRevenue)},{title:'Shipped units',render:(_,r)=>num(r.metrics?.shippedUnits)},{title:'ASP',render:(_,r)=>money(r.metrics?.asp)},{title:'Coverage',render:(_,r)=><>{badge(r.status)}<div>{r.observedDays}/{r.expectedDays} observed days</div></>}]}/></Card>
 {source.comparisons&&<Card size="small" title="Equivalent-period comparisons"><Table size="small" rowKey="key" dataSource={Object.entries(source.comparisons).map(([key,x])=>({key,...x}))} pagination={false} columns={[{title:'Comparison',dataIndex:'key'},{title:'Growth',render:(_,r)=>pct(r.growthPct)},{title:'Variance',render:(_,r)=>money(r.variance)},{title:'Status',render:(_,r)=>badge(r.status)}]}/></Card>}
 {t&&<Card size="small" title="Full-month target achievement">{badge(t.status)}<p>Closed MTD actual: {money(t.actual)} | Monthly target: {money(t.target)} | Achievement: {pct(t.achievementPct)}</p><Typography.Text type="secondary">Target achievement is not pacing or a daily target shortfall.</Typography.Text><details><summary>Exact target definitions</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(t,null,2)}</pre></details></Card>}
 {source.asins&&<Card size="small" title="ASIN investigation, last seven closed days"><p>Eligible: {source.asins.eligibleItems} | Comparable current coverage: {source.asins.knownItems} | Unknown: {source.asins.unknownItems}</p>{['top','lowest','declining','newlyPositive','unknownExamples'].map(k=><details key={k} open={k==='top'}><summary>{display(k)} ({source.asins[k]?.length||0})</summary><Table size="small" rowKey="catalogId" dataSource={source.asins[k]||[]} pagination={false} scroll={{x:710}} columns={[{title:'ASIN',dataIndex:'asin'},{title:'Current',render:(_,r)=>money(r.currentRevenue)},{title:'Prior',render:(_,r)=>money(r.previousRevenue)},{title:'Growth',render:(_,r)=>pct(r.growthPct)},{title:'Coverage',render:(_,r)=>badge(r.coverage)}]}/></details>)}<Typography.Text type="secondary">{source.asins.newAsinNote}</Typography.Text></Card>}
 <Card size="small" title="Existing operational issue references">{source.issueRefs.length?<Table rowKey={r=>r.kind+':'+r.id} size="small" dataSource={source.issueRefs} pagination={{pageSize:5}} columns={[{title:'Kind',dataIndex:'kind'},{title:'ASIN',dataIndex:'asin'},{title:'ID',dataIndex:'id'},{title:'State',dataIndex:'state'}]}/>:<Typography.Text type="secondary">No linked issues in this captured source scope.</Typography.Text>}</Card>
 </div>;
}
function WalletDrawer({task,item,onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const b=item.brand;
 const [form,setForm]=useState({kind:'BALANCE_OBSERVED',amount:'',at:'',receipt:'',note:'',conversationId:''}),[error,setError]=useState('');
 const set=(k,v)=>setForm(old=>({...old,[k]:v}));
 const cmd=useCommand(async()=>{await onDone();onClose();},denied);
 const save=()=>{try{const e={kind:form.kind,accountRef:b.walletAccountRef,observedAtUtc:iso(form.at),receipt:form.receipt,note:form.note,...(form.kind==='BALANCE_OBSERVED'?{balanceMinor:minor(form.amount)}:{rechargeMinor:minor(form.amount),conversationId:form.conversationId})};setError('');void cmd.run('wallet',versioned(task,{evidence:e}),x=>tasksApi.r13Wallet(task.id,b.sellerId,x));}catch(e){setError(e.message);}};
 return <Drawer locked={Boolean(cmd.busy||cmd.retry)} open width="min(96vw,640px)" title={'Wallet evidence / '+b.sellerName} onClose={onClose}><div className="r9-stack">
 <Alert type="warning" showIcon message="Record actual wallet observations, not a payment" description="A recharge claim is not a balance observation. Capture a subsequent actual balance to document the outcome. Observation time must belong to the assigned report date."/>
 <div>Reviewed account: {b.walletAccountRef}</div><label className="r9-field">Evidence kind<Select value={form.kind} options={options(['BALANCE_OBSERVED','RECHARGE_CLAIMED'])} onChange={x=>set('kind',x)}/></label>
 <Field label={form.kind==='BALANCE_OBSERVED'?'Observed balance (INR)':'Claimed recharge (INR)'} value={form.amount} onChange={x=>set('amount',x)}/>
 <Field label="Actual observation or claim time" type="datetime-local" value={form.at} onChange={x=>set('at',x)}/>
 <Field label="Actual source receipt" value={form.receipt} onChange={x=>set('receipt',x)}/>
 {form.kind==='RECHARGE_CLAIMED'&&<Field label="Existing seller communication ID" value={form.conversationId} onChange={x=>set('conversationId',x)}/>}
 <Field label="Attributed evidence note" rows={3} value={form.note} onChange={x=>set('note',x)}/>
 {error&&<Alert type="error" message={error}/>}
 {cmd.error&&<Alert type="error" message={cmd.error}/>}
 <Button type="primary" loading={cmd.busy} disabled={!form.amount||!form.at||!form.receipt||form.note.trim().length<3||(form.kind==='RECHARGE_CLAIMED'&&!form.conversationId)} onClick={save}>{cmd.retry?'Retry exact evidence':'Record wallet evidence'}</Button>
 </div></Drawer>;
}
function NarrativeDrawer({task,capture,item,onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const old=item.narrative?.data,exceptions=item.readiness.exceptions||[],refs=item.source.data.issueRefs||[];
 const [share,setShare]=useState(old?.shareSummary||''),[note,setNote]=useState(old?.internalNote||''),[findings,setFindings]=useState((old?.findings||[]).map(f=>({...f,observed:localTime(f.observedAtUtc)})));
 const [actions,setActions]=useState(()=>{const prev=(old?.actions||[]).map(a=>({...a,due:localTime(a.dueAtUtc),linked:a.linkedIssue?a.linkedIssue.kind+':'+a.linkedIssue.id:''}));return [...prev,...exceptions.filter(flag=>!prev.some(a=>a.flag===flag)).map(flag=>({flag,ownerId:task.assignedTo,due:'',nextAction:'',linked:'',conversationId:''}))];});
 const cmd=useCommand(async()=>{await onDone();onClose();},denied);
 const update=(setter,i,k,v)=>setter(old=>old.map((x,j)=>j===i?{...x,[k]:v}:x));
 const send=()=>{const input={shareSummary:share,internalNote:note,findings:findings.map(x=>({category:x.category,certainty:x.certainty,note:x.note,receipt:x.certainty==='HYPOTHESIS'?null:x.receipt,observedAtUtc:x.certainty==='HYPOTHESIS'?null:iso(x.observed)})),actions:actions.map(a=>{const ref=refs.find(x=>x.kind+':'+x.id===a.linked);return {flag:a.flag,ownerId:a.ownerId,dueAtUtc:iso(a.due),nextAction:a.nextAction,linkedIssue:ref?{kind:ref.kind,id:ref.id}:null,conversationId:a.conversationId||null};})};return cmd.run('narrative',versioned(task,{captureId:capture.id,input}),x=>tasksApi.r13Narrative(task.id,item.brand.sellerId,x));};
 return <Drawer locked={Boolean(cmd.busy||cmd.retry)} open width="min(96vw,840px)" title={'Compose and validate / '+item.brand.sellerName} onClose={onClose}><div className="r9-stack">
 <Alert type="info" showIcon message="Review every exception and separate internal evidence from seller-facing text" description="The share summary will appear in this seller's printable package. Internal observations, action ownership and receipts remain sealed inside RetailOps. Earlier actions are retained for explicit reconfirmation on a new capture."/>
 <Field label="Seller-facing summary and action update" rows={5} maxLength={2400} value={share} onChange={setShare}/><Field label="Internal validation note" rows={3} maxLength={2000} value={note} onChange={setNote}/>
 <Card size="small" title="Attributed findings" extra={<Button disabled={findings.length>=20} onClick={()=>setFindings(x=>[...x,{category:'OTHER',certainty:'HYPOTHESIS',note:'',receipt:'',observed:''}])}>Add finding</Button>}>
 {findings.map((f,i)=><Card key={i} size="small"><div className="r9-two"><label className="r9-field">Category<Select value={f.category} options={options(CATEGORIES)} onChange={v=>update(setFindings,i,'category',v)}/></label><label className="r9-field">Evidence level<Select value={f.certainty} options={options(['HYPOTHESIS','OBSERVED_CONDITION'])} onChange={v=>update(setFindings,i,'certainty',v)}/></label></div><Field label="Finding" rows={3} value={f.note} onChange={v=>update(setFindings,i,'note',v)}/>{f.certainty==='OBSERVED_CONDITION'&&<div className="r9-two"><Field label="Source receipt" value={f.receipt||''} onChange={v=>update(setFindings,i,'receipt',v)}/><Field label="Observed at" type="datetime-local" value={f.observed} onChange={v=>update(setFindings,i,'observed',v)}/></div>}<Button onClick={()=>setFindings(x=>x.filter((_,j)=>j!==i))}>Remove finding</Button></Card>)}
 </Card>
 <Card size="small" title="Exceptions and accountable next actions" extra={<Button disabled={actions.length>=20} onClick={()=>setActions(x=>[...x,{flag:'OTHER',ownerId:task.assignedTo,due:'',nextAction:'',linked:'',conversationId:''}])}>Add action</Button>}>
 <div>{exceptions.length?exceptions.map(x=><Tag color="orange" key={x}>{display(x)}</Tag>):'No required exception actions'}</div>
 {actions.map((a,i)=><Card size="small" key={i}><label className="r9-field">Report exception<Select value={a.flag} options={options([...exceptions,'OTHER'])} onChange={x=>update(setActions,i,'flag',x)}/></label>{!exceptions.includes(a.flag)&&a.flag!=='OTHER'&&<Alert type="warning" message="Prior flag no longer present. Review, reclassify or remove this action explicitly."/>}<div className="r9-two"><Field label="Authorized owner ID" value={a.ownerId} onChange={x=>update(setActions,i,'ownerId',x)}/><Field label="Future follow-up deadline" type="datetime-local" value={a.due} onChange={x=>update(setActions,i,'due',x)}/></div><Field label="Next corrective action" rows={3} value={a.nextAction} onChange={x=>update(setActions,i,'nextAction',x)}/><label className="r9-field">Existing operational issue reference (optional)<Select allowClear value={a.linked||undefined} options={refs.map(r=>({value:r.kind+':'+r.id,label:r.kind+' / '+r.asin+' / '+r.id}))} onChange={x=>update(setActions,i,'linked',x||'')}/></label><Field label="Existing seller communication ID (required for low wallet or unverified recharge)" value={a.conversationId||''} onChange={x=>update(setActions,i,'conversationId',x)}/><Button onClick={()=>setActions(x=>x.filter((_,j)=>j!==i))}>Remove action</Button></Card>)}
 </Card>
 {cmd.error&&<Alert type="error" message={cmd.error}/>}
 <Button type="primary" loading={cmd.busy} disabled={share.trim().length<5||note.trim().length<5||exceptions.some(flag=>!actions.some(a=>a.flag===flag))} onClick={send}>{cmd.retry?'Retry exact narrative':'Save reviewed brand narrative'}</Button>
 </div></Drawer>;
}
function DeliveryDrawer({task,item,onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const last=item.delivery.at(-1),available=!last||last.data.kind==='FAILED'?['ATTEMPTED']:last.data.kind==='ATTEMPTED'?['FAILED','CONFIRMED_MANUAL']:[];
 const [f,setF]=useState({kind:available[0]||'',at:'',receipt:'',note:''});
 const set=(k,v)=>setF(x=>({...x,[k]:v}));const cmd=useCommand(async()=>{await onDone();onClose();},denied);
 const save=()=>cmd.run('delivery',{expectedRevision:last?.sequence||0,evidence:{kind:f.kind,occurredAtUtc:iso(f.at),receipt:f.receipt,note:f.note,artifactHash:item.artifact.hash,destinationId:item.brand.destinationId}},b=>tasksApi.r13Delivery(task.id,item.artifact.id,b));
 return <Drawer locked={Boolean(cmd.busy||cmd.retry)} open width="min(96vw,660px)" title={'Record actual delivery / '+item.brand.sellerName} onClose={onClose}><div className="r9-stack">
 <Alert type="warning" showIcon message="Manual delivery evidence only" description="RetailOps does not send a message. Record the exact real send attempt, then its failure or successful delivery evidence. A download is not a confirmed delivery."/>
 <p>Reviewed destination: {item.brand.destinationLabel} / {item.brand.destinationChannel}</p><Typography.Paragraph copyable style={{overflowWrap:'anywhere'}}>Artifact hash: {item.artifact.hash}</Typography.Paragraph>
 <label className="r9-field">Delivery milestone<Select value={f.kind||undefined} options={options(available)} onChange={x=>set('kind',x)}/></label><Field label="Actual event date and time" type="datetime-local" value={f.at} onChange={x=>set('at',x)}/><Field label="Actual delivery receipt or message reference" value={f.receipt} onChange={x=>set('receipt',x)}/><Field label="Evidence and result" rows={3} value={f.note} onChange={x=>set('note',x)}/>
 {cmd.error&&<Alert type="error" message={cmd.error}/>}
 <Button type="primary" loading={cmd.busy} disabled={!f.kind||!f.at||!f.receipt||f.note.trim().length<3} onClick={save}>{cmd.retry?'Retry exact event':'Record delivery evidence'}</Button>
 </div></Drawer>;
}
function RawTaskBoard({id,mode,denied,onBack}){
 const tasksApi=useWorkflowApi();
 const {hasPermission}=useAuth();
 const [data,setData]=useState(null),[error,setError]=useState(''),[refreshing,setLoading]=useState(false),[outcome,setOutcome]=useState(null),[history,setHistory]=useState(''),[file,setFile]=useState(null),[editor,setEditor]=useState(null),[feedback,setFeedback]=useState(''),[filter,setFilter]=useState('ALL');
 const readKey=JSON.stringify([id,mode,history]);
 const loading=refreshing||outcome?.key!==readKey,fresh=outcome?.key===readKey&&outcome.ok&&!refreshing;
 const seq=useRef(0);
 const cancel=useCallback(()=>{seq.current++;},[]);
 const load=useCallback(()=>{
  const n=++seq.current;
  return tasksApi.r13Task(id,{captureId:history||undefined}).then(r=>{if(seq.current===n){setData(r.data);setOutcome({key:readKey,ok:true});setError('');}})
   .catch(e=>{if(seq.current===n){setOutcome({key:readKey,ok:false});if([401,403].includes(e?.status)){setData(null);setEditor(null);denied();}else setError(e.message);}})
   .finally(()=>{if(seq.current===n)setLoading(false);});
 },[tasksApi,id,history,readKey,denied]);
 const refresh=useCallback(()=>{setLoading(true);return load();},[load]);
 useEffect(()=>{void load();return cancel;},[load,cancel]);
 const cmd=useCommand(async r=>{if(r?.captureId){setHistory('');setFile(null);}await refresh();},denied);
 const chooseFile=async e=>{const f=e.target.files?.[0];if(!f)return;try{if(!f.name.toLowerCase().endsWith('.csv')||f.size>300000)throw Error('Select the reviewed normalized UTF-8 CSV up to 300 KB.');const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await f.arrayBuffer());setFile({name:f.name,raw});setError('');}catch(e){setError(e.message);setFile(null);}};
 if(!data)return error?<Alert type="error" showIcon message={error}/>:<Spin/>;
 const {task,config,reportDate,capture,brands,submission,readiness,distribution}=data;
 const ads=task.profileKey==='ADS_WALLET_REPORT',isImport=ads&&config.adsSource==='NORMALIZED_ADBREW_CSV';
 const writable=fresh&&mode==='employee'&&task.status==='IN_PROGRESS'&&(!capture||capture.latest);
 const shareAllowed=fresh&&hasPermission('gms_tracker_export')&&(!ads||hasPermission('adsreport_export'))&&distribution.approved&&distribution.status!=='SUPERSEDED';
 const action={ASSIGNED:'ACCEPT',ACCEPTED:'START',REWORK:'RESTART_REWORK',IN_PROGRESS:'SUBMIT'}[task.status];
 const review=decision=>cmd.run('review:'+decision,versioned(task,{submissionId:submission.id,decision,feedback:feedback||null}),b=>tasksApi.r13Review(id,b));
 const exportFile=async item=>{try{const r=await tasksApi.r13Artifact(id,item.artifact.id);download(r.data.fileName,r.data.html,r.data.mediaType);}catch(e){if([401,403].includes(e?.status))denied();else setError(e.message);}};
 const selected=editor&&brands.find(x=>x.brand.sellerId===editor.sellerId);
 const shown=brands.filter(x=>filter==='ALL'||(filter==='READY'&&x.readiness.ready)||(filter==='BLOCKED'&&!x.readiness.ready)||(filter==='DELIVERY_PENDING'&&x.deliveryState!=='CONFIRMED_MANUAL'&&x.brand.destinationId));
 return <div className="r9-stack"><div className="r9-heading"><div><Button onClick={onBack}>Back</Button><Typography.Title level={4}>{task.title}</Typography.Title>{badge(task.status)} <Typography.Text type="secondary">{display(task.profileKey)} | {reportDate} IST | Revision {task.revision}</Typography.Text></div><Button loading={loading} onClick={refresh}>Refresh</Button></div>
 <Alert showIcon type="info" message="Report acceptance and delivery are separate" description="Financial source periods are pinned to the assigned report date. Wallet evidence has its own observation time. A printable share artifact is generated on submission, released only after independent approval, and never automatically sent."/>
 {error&&<Alert type="error" showIcon message={error}/>}
 {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}
 {data.correctionOfTaskId&&<Alert type="info" message={'Correction of approved task '+data.correctionOfTaskId}/>}
 {fresh&&mode==='employee'&&action&&<Button type="primary" loading={cmd.busy} disabled={action==='SUBMIT'&&(!capture?.latest||!readiness.complete)} onClick={()=>cmd.run('lifecycle',versioned(task,{action}),b=>tasksApi.r13Command(id,b))}>{display(action)}</Button>}
 {writable&&<Card data-task-section="capture" title="Capture exact report financial sources"><div className="r9-stack"><p>Reviewed report date {reportDate} | Lag {config.lagDays} day(s) | Cutoff {config.cutoffLocal} IST</p>
 {isImport&&<><Alert type="warning" showIcon message="Normalized Adbrew CSV only" description="This is the internal reviewed contract, not a certified native Adbrew export format. One exact source row per seller and selected performance date; blank metrics stay unknown."/><Button onClick={()=>download('retailops-adbrew-normalized.csv',HEADERS.join(',')+'\r\n','text/csv;charset=utf-8')}>Download normalized CSV header</Button><label className="r9-field">Normalized source CSV<input type="file" accept=".csv,text/csv" onChange={chooseFile}/></label>{file&&<Typography.Text>{file.name}</Typography.Text>}</>}
 <Button type="primary" loading={cmd.busy} disabled={isImport&&!file} onClick={()=>cmd.run('capture',versioned(task,{rawAds:isImport?file.raw:null}),b=>tasksApi.r13Capture(id,b))}>{cmd.retry?'Retry exact capture':'Capture daily report sources'}</Button>
 <Typography.Text type="secondary">A recapture preserves earlier observations and narratives. Reconfirm each brand against the new source.</Typography.Text></div></Card>}
 <Card data-task-section="items" title={submission?'Exact sealed report submission':'Assigned brand coverage'} extra={!submission&&data.history?.length>0?<Select value={history||'LATEST'} options={[{value:'LATEST',label:'Latest capture'},...data.history.map(h=>({value:h.id,label:'Revision '+h.revision+' / '+stamp(h.capturedAtUtc)}))]} onChange={x=>setHistory(x==='LATEST'?'':x)}/>:null}>
 <div className="r9-buttons"><Tag>Ready brands {readiness.ready}/{readiness.total}</Tag>{badge(distribution.status)}<Tag>Share packages {distribution.artifactCount}</Tag><Tag>Manual delivery confirmations {distribution.confirmed}/{distribution.total}</Tag></div>
 {capture&&<><p>Source captured: {stamp(capture.meta.capturedAtUtc)} | {display(capture.meta.sourceMode)}</p><Typography.Paragraph copyable style={{overflowWrap:'anywhere'}}>Source hash: {capture.hash}</Typography.Paragraph><details><summary>Exact reporting periods and source basis</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(capture.meta,null,2)}</pre></details>{!capture.latest&&!submission&&<Alert type="warning" message="Historical source capture is read-only"/>}</>}
 {submission&&<Typography.Paragraph copyable style={{overflowWrap:'anywhere'}}>Sealed report hash: {submission.hash}</Typography.Paragraph>}
 <label className="r9-field">Brand status filter<Select value={filter} options={options(['ALL','READY','BLOCKED','DELIVERY_PENDING'])} onChange={setFilter}/></label>
 </Card>
 {shown.map(x=><Card key={x.brand.id} size="small" title={<>{x.brand.sellerName} {badge(x.readiness.status)}</>} extra={<div className="r9-buttons">{x.source&&<Button size="small" onClick={()=>setEditor({kind:'preview',sellerId:x.brand.sellerId})}>Preview report</Button>}{writable&&ads&&<Button size="small" onClick={()=>setEditor({kind:'wallet',sellerId:x.brand.sellerId})}>Record wallet</Button>}{writable&&x.source&&<Button size="small" type="primary" onClick={()=>setEditor({kind:'narrative',sellerId:x.brand.sellerId})}>Compose brand report</Button>}</div>}>
 <div className="r9-stack">
 <Typography.Text type="secondary">Seller {x.brand.sellerId} | Destination {x.brand.destinationLabel||'Not configured'} {x.brand.destinationChannel||''} {x.brand.destinationId?' / '+x.brand.destinationId:''}</Typography.Text>
 {x.source?<div className="r9-two"><p>{ads?'Ad spend: '+money(x.source.data.ads?.totals?.spend):'Yesterday GMS: '+money(x.source.data.periods?.yesterday?.metrics?.orderedRevenue)}<br/>{ads?'Ads total sales: '+money(x.source.data.ads?.totals?.totalSales):'Last seven days: '+money(x.source.data.periods?.last7?.metrics?.orderedRevenue)}</p><p>{ads?'ACoS: '+pct(x.source.data.ads?.ratios?.acos?.value):'Closed MTD: '+money(x.source.data.periods?.mtd?.metrics?.orderedRevenue)}<br/>{ads?'Source status: '+display(x.source.data.ads?.status):'Target achievement: '+pct(x.source.data.target?.achievementPct)}</p></div>:<Alert type="warning" message="Financial source not captured"/>}
 {ads&&<Card data-task-section="wallet" size="small" title="Wallet observation">{badge(x.wallet?.status)}<p>Balance {x.wallet?.balanceMinor==null?'Unknown':money(rupees(x.wallet.balanceMinor))} | Observed {stamp(x.wallet?.balanceObservedAtUtc)} | Threshold {x.wallet?.thresholdMinor==null?'Not configured':money(rupees(x.wallet.thresholdMinor))}</p>{x.wallet?.recharge&&<p>Recharge claim: {money(rupees(x.wallet.recharge.amountMinor))} | {display(x.wallet.recharge.state)} | {stamp(x.wallet.recharge.claimedAtUtc)}</p>}<details><summary>Wallet evidence history ({x.walletEvents?.length||0})</summary>{(x.walletEvents||[]).map(e=><p key={e.id}>{display(e.data.kind)} | {stamp(e.data.observedAtUtc)} | {e.data.receipt} | {e.data.note}</p>)}</details></Card>}
 <div>{x.readiness.exceptions.map(f=><Tag key={f} color="orange">{display(f)}</Tag>)}</div>
 {x.narrative?<><p><strong>Seller-facing summary</strong>: {x.narrative.data.shareSummary}</p>{!x.narrativeCurrent&&<Alert type="warning" message="Prior narrative retained; reconfirm against current capture and wallet evidence"/>}<details><summary>Internal validation and action evidence</summary><p>{x.narrative.data.internalNote}</p>{x.narrative.data.findings.map((f,i)=><p key={i}>{display(f.certainty)} / {display(f.category)}: {f.note} {f.receipt||''}</p>)}{x.narrative.data.actions.map((a,i)=><p key={i}>{display(a.flag)} | {a.ownerId} | Due {stamp(a.dueAtUtc)} | {a.nextAction} {a.conversationId?'| Communication '+a.conversationId:''}</p>)}</details></>:<Typography.Text type="secondary">Narrative not yet recorded.</Typography.Text>}
 {x.artifact&&<Card data-task-section="delivery" size="small" title="Immutable seller share package"><Typography.Paragraph copyable style={{overflowWrap:'anywhere'}}>{x.artifact.hash}</Typography.Paragraph>{badge(x.deliveryState)}<div className="r9-buttons">{shareAllowed&&<Button onClick={()=>exportFile(x)}>Download approved printable report</Button>}{shareAllowed&&mode==='employee'&&x.brand.destinationId&&x.deliveryState!=='CONFIRMED_MANUAL'&&<Button type="primary" onClick={()=>setEditor({kind:'delivery',sellerId:x.brand.sellerId})}>Record delivery</Button>}</div><details><summary>Manual distribution history ({x.delivery.length})</summary>{x.delivery.map(e=><p key={e.id}>Attempt {e.data.attempt} | {display(e.data.kind)} | {stamp(e.data.occurredAtUtc)} | {e.data.receipt} | {e.data.note}</p>)}</details></Card>}
 </div></Card>)}
 {!shown.length&&<Empty description="No brands match this filter"/>}
 {fresh&&mode==='review'&&submission&&task.status==='SUBMITTED'&&<Card data-task-section="review" title="Independent final report review"><Alert type="info" message="Approve exact report work and generated artifacts, not external delivery."/><Field label="Reviewer feedback" rows={3} value={feedback} onChange={setFeedback}/><div className="r9-buttons"><Button type="primary" loading={cmd.busy} onClick={()=>review('APPROVE_WORK')}>Approve report</Button><Button loading={cmd.busy} disabled={feedback.trim().length<8} onClick={()=>review('RETURN_REWORK')}>Return for rework</Button></div></Card>}
 <Card size="small" title="Report submission history">{data.submissionHistory?.length?<Table size="small" rowKey="id" dataSource={data.submissionHistory} pagination={{pageSize:5}} columns={[{title:'Revision',dataIndex:'revision'},{title:'Submitted',render:(_,r)=>stamp(r.submittedAtUtc)},{title:'Review',render:(_,r)=>badge(r.reviewDecision||'PENDING_REVIEW')},{title:'Feedback',dataIndex:'feedback'}]}/>:<Empty description="No sealed reports yet"/>}</Card>
 {selected&&editor.kind==='preview'&&<Drawer open width="min(96vw,960px)" title={'Pinned source preview / '+selected.brand.sellerName} onClose={()=>setEditor(null)}><FinancialPreview source={selected.source.data}/><Card size="small" title="Seller-facing summary"><p>{selected.narrative?.data.shareSummary||'Not recorded'}</p></Card></Drawer>}
 {selected&&editor.kind==='wallet'&&writable&&<WalletDrawer task={task} item={selected} onClose={()=>setEditor(null)} onDone={refresh} denied={denied}/>}
 {selected&&editor.kind==='narrative'&&writable&&capture&&<NarrativeDrawer task={task} capture={capture} item={selected} onClose={()=>setEditor(null)} onDone={refresh} denied={denied}/>}
 {selected&&editor.kind==='delivery'&&shareAllowed&&mode==='employee'&&<DeliveryDrawer task={task} item={selected} onClose={()=>setEditor(null)} onDone={refresh} denied={denied}/>}
 </div>;
}
function TaskBoard(props){
 return <TaskDetailEntry taskId={props.id} mode={props.mode} onBack={props.onBack} onDenied={props.denied} render={(onBack,onDenied)=><RawTaskBoard {...props} onBack={onBack} denied={onDenied}/>}/>;
}
export function TaskDetailWork({taskId,mode,onBack,onDenied}){
 return <RawTaskBoard id={taskId} mode={mode} onBack={onBack} denied={onDenied}/>;
}

export default function ReportsR13Page(){
 const tasksApi=useWorkflowApi();
 const {user,hasPermission}=useAuth(),[params,setParams]=useSearchParams(),navigate=useNavigate();
 const mode=modes.includes(params.get('mode'))?params.get('mode'):'employee';
 const selected=params.get('task')||'';
 const [page,setPage]=useState(1);
 const actorId=user?.Id||user?.id||user?._id;
 const allowed=mode==='employee'||(mode==='review'&&hasPermission('tasks_approve'))||(mode==='management'&&hasPermission('tasks_manage'));
 const {state,tasks,err,more,refresh,denied}=useSpecialistTasks({api:tasksApi,phase:'r13',actorId,mode,allowed,page});
 const open=id=>setParams({mode,task:id});
 if(state==='loading')return <Spin/>;
 if(state==='disabled')return <Alert showIcon type="info" message="Daily business reports are not enabled" description="Migration 135 and reviewed report policies, accounts and distribution routes are required."/>;
 if(state==='denied'||!allowed)return <Alert showIcon type="error" message="Report access unavailable or revoked"/>;
 if(state==='error')return <Alert type="error" message={err}/>;
 return <main className="r9-workspace"><div className="r9-heading"><div><Typography.Text type="secondary">TASKS / DLY-0012</Typography.Text><Typography.Title level={3}>Daily business reports & Ads wallet</Typography.Title></div><Button onClick={()=>navigate('/tasks/my-day')}>Back to Tasks</Button></div>
 <div className="r9-buttons">{modes.filter(x=>x==='employee'||(x==='review'&&hasPermission('tasks_approve'))||(x==='management'&&hasPermission('tasks_manage'))).map(x=><Button key={x} type={x===mode?'primary':'default'} onClick={()=>{setPage(1);setParams({mode:x});}}>{display(x)}</Button>)}</div>
 {selected?<TaskBoard key={selected+mode} id={selected} mode={mode} denied={denied} onBack={()=>{setParams({mode});void refresh();}}/>:mode==='management'?<ManagerSetup onOpen={open} denied={denied}/>:<Card title="Assigned daily report occurrences" extra={<Button onClick={refresh}>Refresh</Button>}>{err&&<Alert type="error" message={err}/>}<Table rowKey="id" size="small" dataSource={tasks} pagination={false} columns={[{title:'Assignment',dataIndex:'title'},{title:'Workflow',render:(_,r)=>display(r.profileKey)},{title:'Report date',dataIndex:'reportDate'},{title:'Status',render:(_,r)=>badge(r.status)},{title:'Due',render:(_,r)=>stamp(r.dueAtUtc)},{title:'Open',render:(_,r)=><Button onClick={()=>open(r.id)}>Open</Button>}]}/><div className="r9-buttons"><Button disabled={page===1} onClick={()=>setPage(p=>p-1)}>Previous</Button><span>Page {page}</span><Button disabled={!more} onClick={()=>setPage(p=>p+1)}>Next</Button></div></Card>}
 </main>;
}
