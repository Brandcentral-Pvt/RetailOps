import {TaskDetailEntry} from '../components/TaskDetailModal';
import {useTaskDetail,useTaskDetailLock} from '../components/taskDetailContext';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Empty,Input,Select,Spin,Tag,Typography} from 'antd';
import {TaskTable as Table,TaskDrawer as Drawer,TaskCard as Card,TaskSellerSelect} from '../components/TaskWorkspaceUi';
import {Link,useSearchParams,useNavigate} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import useSpecialistTasks from '../hooks/useSpecialistTasks';
import {useWorkflowApi} from '../components/workflowApiContext';
import './dfR9.css';
const {TextArea}=Input;
const modes=['employee','review','management'];
const newId=()=>globalThis.crypto?.randomUUID?.().replaceAll('-','').slice(0,24)||
  'r11'+Date.now()+Math.random().toString(36).slice(2);
const display=x=>x?String(x).replaceAll('_',' '):'Not recorded';
const stamp=x=>x?new Date(x).toLocaleString():'Unknown';
const iso=x=>{
 const d=new Date(x);
 return Number.isFinite(d.getTime())?d.toISOString():null;
};
const options=items=>items.map(value=>({value,label:display(value)}));
const badge=v=><Tag color={
 ['EVIDENCED_TERMINAL','APPROVED','SUCCEEDED','BEFORE_CUTOFF'].includes(v)?'green':
 ['EXCEPTION','FAILED','AT_OR_AFTER_CUTOFF','NON_WORKDAY','REWORK'].includes(v)?'orange':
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
     setError(e?.message||'Listing operation failed. Check the source and revision.');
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

const SCHEMA='RETAILOPS_LISTING_DIFF_CSV_V1';
const FIELDS=['title','highlights','brand','model','browseNodes','bullet1','bullet2','bullet3','bullet4','bullet5','description','searchTerms','imageReferences','productDetails'];
const HEADERS=['sellerId','marketplace','sourceAccountId','catalogId','asin','sku','parentAsin','parentSku','parentage','relationshipType','updateDelete','beforeJson','changesJson','sourceReceipt','observedAtUtc','rationale'];
const bulk=t=>t.profileKey==='LISTING_BULK';
const cell=v=>v===null?'Not present':v===undefined?'Not observed':String(v);
function download(name,content){
 const url=URL.createObjectURL(new Blob([content],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const csvCell=x=>'"'+String(x??'').replace(/^[=+\-@\t\r]/,"'$&").replaceAll('"','""')+'"';
function exportErrors(a){
 const rows=[['batch_id','source_row','seller_id','SKU','field','reason','correction']];
 for(const r of a.batch.rows){const p=a.progress.rows[r.rowNo-1];for(const e of p.fieldErrors||[])rows.push([a.id,r.rowNo,r.sellerId,r.sku,e.field,e.reason,e.correction]);for(const k of p.mismatches||[])rows.push([a.id,r.rowNo,r.sellerId,r.sku,k,'Observed mismatch or unknown','Capture fresh source and prepare reviewed correction']);}
 download('listing-correction-'+a.id.slice(0,8)+'.csv',rows.map(r=>r.map(csvCell).join(',')).join('\r\n'));
}
function ManagerSetup({onOpen,denied}){
 const tasksApi=useWorkflowApi();
 const [versions,setVersions]=useState([]),[chosen,setChosen]=useState(''),[versionDetails,setVersionDetails]=useState(null),[people,setPeople]=useState([]),[sellers,setSellers]=useState([]),[tasks,setTasks]=useState([]),[error,setError]=useState('');
 const [policy,setPolicy]=useState({allowedFields:[],clearableFields:[],recheckMinutes:'',deadlineMinutes:'',maxRows:'',maxSourceAgeMinutes:'',fallbackQueue:''});
 const [assignment,setAssignment]=useState({assigneeId:'',sellerIds:[],dueAt:''});
 const set=(k,v)=>setPolicy(x=>({...x,[k]:v})),assignField=(k,v)=>setAssignment(x=>({...x,[k]:v}));
 const refresh=useCallback(()=>Promise.all([tasksApi.canonicalVersions({limit:100}),tasksApi.canonicalOptions({limit:100}),tasksApi.taskSellerSeed(),tasksApi.r11Tasks('management')]).then(([vs,ps,ss,ts])=>{setVersions((vs.data?.versions||[]).filter(x=>['LISTING_MANUAL','LISTING_BULK'].includes(x.profileKey)));setPeople(ps.data?.users||[]);const list=ss.data?.sellers||ss.data?.items||ss.data||[];setSellers(Array.isArray(list)?list.map(s=>({id:s.Id||s.id,name:s.Name||s.name})):[]);setTasks(ts.data?.tasks||[]);setError('');}).catch(e=>{if([401,403].includes(e?.status))denied();else setError(e.message);}),[tasksApi,denied]);
 useEffect(()=>{void refresh();},[refresh]);
 const v=versions.find(x=>x.id===chosen);
 const versionKey=v?JSON.stringify([v.id,v.status,v.revision]):null;
 const details=versionDetails?.key===versionKey?versionDetails:null,definition=details?.definition,pinned=details?.pinned;
 const selectedTemplateId=v?.templateId,selectedVersionId=v?.id,selectedStatus=v?.status;
 useEffect(()=>{let alive=true;
  if(selectedVersionId)Promise.all([tasksApi.canonicalVersion(selectedTemplateId,selectedVersionId),selectedStatus==='PUBLISHED'?tasksApi.r11Policy(selectedVersionId):Promise.resolve(null)]).then(([d,p])=>{if(alive){setVersionDetails({key:versionKey,definition:d.data?.definition,pinned:p?.data?.config||null});setAssignment({assigneeId:'',sellerIds:[],dueAt:''});}}).catch(e=>{if(alive){if([401,403].includes(e?.status))denied();else setError(e.message);}});
  return()=>{alive=false;};
 },[tasksApi,versionKey,selectedTemplateId,selectedVersionId,selectedStatus,denied]);
 const cmd=useCommand(async r=>{if(r?.id)onOpen(r.id);await refresh();},denied);
 const publish=()=>cmd.run('publish',{expectedRevision:v.revision,processing:{...policy,recheckMinutes:Number(policy.recheckMinutes),deadlineMinutes:Number(policy.deadlineMinutes),maxRows:Number(policy.maxRows),maxSourceAgeMinutes:Number(policy.maxSourceAgeMinutes),schemaVersion:SCHEMA}},b=>tasksApi.r11Publish(chosen,b));
 const assign=()=>cmd.run('assign',{expectedRevision:0,versionId:chosen,assigneeId:assignment.assigneeId,reviewerId:definition.policy.review.reviewerId,sellerIds:assignment.sellerIds,dueAtUtc:iso(assignment.dueAt)},tasksApi.r11Assign);
 return <div className="r9-stack"><Card title="Reviewed manual and bulk listing policy" extra={<Button onClick={refresh}>Refresh</Button>}>
 <Alert type="warning" showIcon message="Review category fields, clear semantics and verification deadlines" description="Independent preapproval is mandatory. Only the normalized RetailOps CSV schema is supported, not an external marketplace category template."/>
 <label className="r9-field">Canonical template version<Select value={chosen||undefined} onChange={setChosen} options={versions.map(x=>({value:x.id,label:x.name+' v'+x.version+' / '+x.status}))}/></label>
 {v?.status==='DRAFT'&&<div className="r9-stack">
 <label className="r9-field">Approved fields<Select mode="multiple" value={policy.allowedFields} options={options(FIELDS)} onChange={x=>setPolicy(old=>({...old,allowedFields:x,clearableFields:old.clearableFields.filter(k=>x.includes(k))}))}/></label>
 <label className="r9-field">Approved explicit CLEAR fields<Select mode="multiple" value={policy.clearableFields} options={options(policy.allowedFields.filter(k=>!['title','brand'].includes(k)))} onChange={x=>set('clearableFields',x)}/></label>
 <div className="r9-two">{[['recheckMinutes','First recheck (15 to 30 minutes)'],['deadlineMinutes','Verification deadline minutes'],['maxRows','Maximum rows (1 to 50)'],['maxSourceAgeMinutes','Before snapshot freshness minutes']].map(([k,label])=><Field key={k} label={label} type="number" value={policy[k]} onChange={x=>set(k,x)}/>)}<Field label="Reviewed escalation fallback queue" value={policy.fallbackQueue} onChange={x=>set('fallbackQueue',x)}/></div>
 <Button type="primary" disabled={!v.readiness?.policyComplete||!policy.allowedFields.length||!policy.fallbackQueue||!policy.recheckMinutes||!policy.deadlineMinutes||!policy.maxRows||!policy.maxSourceAgeMinutes} loading={cmd.busy} onClick={publish}>Publish reviewed listing policy</Button></div>}
 {v?.status==='PUBLISHED'&&pinned&&definition&&<div className="r9-stack"><Alert showIcon type="info" message={'Pinned fields: '+pinned.allowedFields.join(', ')} description={'First recheck: '+pinned.recheckMinutes+' minutes'}/>
 {definition.policy.assignment.strategy==='EXPLICIT'&&Array.isArray(definition.policy.assignment.assigneeIds)&&definition.policy.review.reviewerId?<> <label className="r9-field">Assigned brand manager<Select value={assignment.assigneeId||undefined} options={people.filter(x=>x.canExecute&&definition.policy.assignment.assigneeIds.includes(x.id)).map(x=>({value:x.id,label:x.name}))} onChange={x=>assignField('assigneeId',x)}/></label>
 <div>Independent reviewer: {people.find(x=>x.id===definition.policy.review.reviewerId)?.name||definition.policy.review.reviewerId}</div>
 <label className="r9-field">Assigned sellers<TaskSellerSelect onDenied={denied} aria-label="Assigned seller scope" mode="multiple" value={assignment.sellerIds} options={sellers.map(x=>({value:x.id,label:x.name}))} onChange={x=>assignField('sellerIds',x)}/></label>
 <Field label="Assignment due" type="datetime-local" value={assignment.dueAt} onChange={x=>assignField('dueAt',x)}/>
 <Button type="primary" loading={cmd.busy} disabled={!assignment.assigneeId||!assignment.sellerIds.length||!assignment.dueAt} onClick={assign}>Assign listing work</Button></>:<Alert showIcon type="info" message="Assign using the seller owner and current supervisor" description="Open this published template to create a task using its saved assignment policy. The employee and supervisor are resolved from the selected seller scope." action={<Link to={'/tasks/templates/'+encodeURIComponent(v.templateId)+'?version='+encodeURIComponent(v.id)}>Open published template</Link>}/>}</div>}
 {error&&<Alert type="error" message={error}/>}
 {cmd.error&&<Alert type="error" message={cmd.error}/>}</Card>
 <Card title="Existing listing assignments">{tasks.length?tasks.map(t=><Button key={t.id} block onClick={()=>onOpen(t.id)}>{t.title} | {display(t.status)}</Button>):<Empty description="No listing assignments"/>}</Card></div>;
}
function BatchEditor({task,config,portfolio,correction,onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const original=correction?.original,old=correction?.row;
 const [seller,setSeller]=useState(old?.sellerId||''),[search,setSearch]=useState(''),[catalog,setCatalog]=useState([]),[item,setItem]=useState(old||null),[page,setPage]=useState(1),[more,setMore]=useState(false);
 const [f,setF]=useState({sourceAccountId:old?.sourceAccountId||'',sourceReceipt:'',observed:'',rationale:'',raw:'',filename:'',rowNumbers:old?String(old.rowNo):''});
 const [fields,setFields]=useState({}),[error,setError]=useState(''),[loading,setLoading]=useState(false);
 const set=(k,v)=>setF(x=>({...x,[k]:v}));
 const change=(k,delta)=>setFields(x=>({...x,[k]:{selected:true,before:'',beforeAbsent:false,operation:'SET',target:'',...x[k],...delta}}));
 const cmd=useCommand(async()=>{await onDone();onClose();},denied);
 const allowed=old&&original.progress.submittedAtUtc?(original.progress.rows[old.rowNo-1].verification==='PARTIAL_OR_UNKNOWN'?original.progress.rows[old.rowNo-1].mismatches:Object.keys(old.changes)):config.allowedFields;
 const load=async(p=1)=>{setLoading(true);try{const r=await tasksApi.r11Catalog(task.id,{sellerId:seller,search,page:p,limit:25});setCatalog(r.data.items);setPage(p);setMore(r.data.pagination.hasMore);setError('');}catch(e){if([401,403].includes(e?.status))denied();else setError(e.message);}finally{setLoading(false);}};
 const file=async e=>{const v=e.target.files?.[0];if(!v)return;try{if(!v.name.toLowerCase().endsWith('.csv')||v.size>400000)throw Error('Select normalized UTF-8 CSV up to 400 KB.');const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await v.arrayBuffer());setF(x=>({...x,raw,filename:v.name}));setError('');}catch(e){setError(e.message);}};
 const save=()=>{try{
   const input={schemaVersion:SCHEMA};
   if(bulk(task)){if(!f.raw)throw Error('Select normalized CSV first.');input.sourceText=f.raw;}
   else{if(!item||!f.sourceAccountId||!f.sourceReceipt||!f.observed||f.rationale.trim().length<5)throw Error('Complete source identity, receipt, time and rationale.');
   const before={},changes={};for(const [k,v] of Object.entries(fields)){if(!v.selected)continue;if(!v.beforeAbsent&&!v.before.trim())throw Error('Capture current '+k+' or mark absent.');if(v.operation==='SET'&&!v.target.trim())throw Error('Enter intended '+k);before[k]=v.beforeAbsent?null:v.before;changes[k]={operation:v.operation,value:v.operation==='CLEAR'?null:v.target};}
   if(!Object.keys(changes).length)throw Error('Select at least one field.');
   input.rows=[{sellerId:item.sellerId,marketplace:item.marketplace,catalogId:item.catalogId,asin:item.asin,sku:item.sku,parentage:item.parentage,parentAsin:item.parentage==='CHILD'?item.parentAsin:null,parentSku:item.parentage==='CHILD'?item.parentSku:null,relationshipType:item.parentage==='CHILD'?'variation':'',sourceAccountId:f.sourceAccountId,sourceReceipt:f.sourceReceipt,observedAtUtc:iso(f.observed),rationale:f.rationale,updateDelete:'PartialUpdate',before,changes}];}
   if(original){input.correctionOf=original.id;input.correctionRows=bulk(task)?f.rowNumbers.split(',').map(x=>Number(x.trim())):[old.rowNo];}
   setError('');void cmd.run('create',versioned(task,{input}),b=>tasksApi.r11Batch(task.id,b));
 }catch(e){setError(e.message);}};
 return <Drawer locked={Boolean(cmd.busy||cmd.retry)} open width="min(96vw,960px)" title={original?'Prepare corrected listing attempt':bulk(task)?'Bulk listing normalized CSV':'Manual before / intended field comparison'} onClose={onClose}><div className="r9-stack">
 <Alert showIcon type="info" message="Unselected fields and variation structure remain untouched. All diffs require independent preapproval."/>
 {bulk(task)?<><Alert showIcon type="warning" message="Only normalized RetailOps CSV is supported" description="Not an Amazon category upload template. beforeJson and changesJson are JSON objects; use explicit SET or authorized CLEAR; updateDelete is PartialUpdate."/>
 <Button onClick={()=>download('retailops-listing-diff-v1.csv',HEADERS.join(',')+'\r\n')}>Download normalized CSV header</Button>
 <label className="r9-field">UTF-8 normalized source file<input type="file" accept=".csv,text/csv" onChange={file}/></label>{f.filename&&<Typography.Text>{f.filename}</Typography.Text>}
 {f.raw&&<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{f.raw.slice(0,3000)}</pre>}
 {original&&<Field label="Original row numbers in corrected CSV order, comma separated" value={f.rowNumbers} onChange={x=>set('rowNumbers',x)}/>}</>:<>
 {!old&&<div className="r9-two"><label className="r9-field">Seller<Select value={seller||undefined} options={portfolio.map(x=>({value:x.Id,label:x.Id+' / '+x.Marketplace}))} onChange={x=>{setSeller(x);setItem(null);setCatalog([]);}}/></label>
 <Field label="Find ASIN or SKU" value={search} onChange={setSearch}/><Button disabled={!seller} loading={loading} onClick={()=>load(1)}>Search current catalog</Button>
 <label className="r9-field">Catalog item<Select value={item?.catalogId||undefined} options={catalog.map(x=>({value:x.catalogId,label:x.asin+' / '+x.sku+' / '+x.parentage}))} onChange={id=>setItem(catalog.find(x=>x.catalogId===id))}/></label><Button disabled={page===1} onClick={()=>load(page-1)}>Previous catalog page</Button><Button disabled={!more} onClick={()=>load(page+1)}>Next catalog page</Button></div>}
 {item&&<Alert showIcon type="info" message={item.asin+' / '+item.sku+' / '+item.parentage} description={item.parentage==='CHILD'?'Parent: '+item.parentAsin+' / '+(item.parentSku||'Unavailable'):'No parent relationship'}/>}
 <div className="r9-two">{[['sourceAccountId','Provider source account'],['sourceReceipt','Actual before source receipt'],['observed','Before observation time'],['rationale','Change rationale']].map(([k,label])=><Field key={k} label={label} type={k==='observed'?'datetime-local':'text'} value={f[k]} onChange={x=>set(k,x)}/>)}</div>
 {allowed.map(k=>{const v=fields[k]||{};return <Card size="small" key={k} title={<Checkbox checked={!!v.selected} onChange={e=>change(k,{selected:e.target.checked})}>{k}</Checkbox>}>{v.selected&&<div className="r9-two"><div><Checkbox checked={v.beforeAbsent} onChange={e=>change(k,{beforeAbsent:e.target.checked})}>Current value absent</Checkbox>{!v.beforeAbsent&&<Field label="Actual before" rows={3} maxLength={5000} value={v.before||''} onChange={x=>change(k,{before:x})}/>}</div><div><label className="r9-field">Operation<Select value={v.operation||'SET'} options={options(config.clearableFields.includes(k)?['SET','CLEAR']:['SET'])} onChange={x=>change(k,{operation:x})}/></label>{v.operation!=='CLEAR'&&<Field label="Proposed value" rows={3} maxLength={5000} value={v.target||''} onChange={x=>change(k,{target:x})}/>}</div></div>}</Card>;})}
 </>}
 {error&&<Alert type="error" message={error}/>}
 {cmd.error&&<Alert type="error" message={cmd.error}/>}
 <Button type="primary" loading={cmd.busy} onClick={save}>{cmd.retry?'Retry exact command':'Validate and save diff for approval'}</Button></div></Drawer>;
}

function EvidenceDrawer({task,attempt:a,row,onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const p=row?a.progress.rows[row.rowNo-1]:null;
 const [f,setF]=useState({kind:row?'':'SUBMITTED_EXTERNAL',receipt:'',time:'',outcome:'',owner:'',due:'',next:'',parentReceipt:'',parentTime:'',parentPresent:false});
 const [errors,setErrors]=useState([{field:'',reason:'',correction:''}]),[observed,setObserved]=useState({});
 const set=(k,v)=>setF(x=>({...x,[k]:v}));
 const cmd=useCommand(async()=>{await onDone();onClose();},denied);
 const actions=row?[...(bulk(task)&&p.processing==='PENDING'?['PROCESSING_RESULT']:[]),...(!bulk(task)||p.processing==='ACCEPTED'?['OBSERVE']:[]),...(p.verification!=='MANUALLY_OBSERVED_MATCH'?['FOLLOW_UP']:[])]:['SUBMITTED_EXTERNAL'];
 const save=()=>{
   const evidence={kind:f.kind,externalReceipt:f.receipt,occurredAtUtc:iso(f.time)};
   if(!row)evidence.snapshotHash=a.progress.diffHash;
   else{
     evidence.rowNo=row.rowNo;
     if(f.kind==='PROCESSING_RESULT'){evidence.outcome=f.outcome;if(f.outcome==='REJECTED')evidence.fieldErrors=errors;}
     if(f.kind==='OBSERVE'){evidence.observed=Object.fromEntries(Object.entries(observed).filter(([,v])=>v.mode!=='UNKNOWN').map(([k,v])=>[k,v.mode==='ABSENT'?null:v.value]));if(row.parentage==='CHILD'&&f.parentReceipt&&f.parentTime)evidence.parentCheck={asin:row.parentAsin,sku:row.parentSku,receipt:f.parentReceipt,observedAtUtc:iso(f.parentTime),present:f.parentPresent};}
     if(f.kind==='FOLLOW_UP')Object.assign(evidence,{ownerId:f.owner,dueAtUtc:iso(f.due),nextAction:f.next});
   }
   return cmd.run('evidence',versioned(task,{evidence}),b=>tasksApi.r11Event(task.id,a.id,b));
 };
 return <Drawer locked={Boolean(cmd.busy||cmd.retry)} open width="min(96vw,720px)" title={row?'Listing row '+row.rowNo+' / '+row.sku:'Record external update receipt'} onClose={onClose}><div className="r9-stack">
 <Alert type="info" showIcon message="External submission is not listing verification" description="Only a later matching human observation supports a manual match. RetailOps does not perform the external update."/>
 <label className="r9-field">Milestone<Select value={f.kind||undefined} options={options(actions)} onChange={x=>set('kind',x)}/></label>
 <Field label="Actual external receipt" value={f.receipt} onChange={x=>set('receipt',x)}/><Field label="Actual event time" type="datetime-local" value={f.time} onChange={x=>set('time',x)}/>
 {f.kind==='PROCESSING_RESULT'&&<><label className="r9-field">Processing outcome<Select value={f.outcome||undefined} options={options(['ACCEPTED','REJECTED','PENDING'])} onChange={x=>set('outcome',x)}/></label>
 {f.outcome==='REJECTED'&&<>{errors.map((e,i)=><Card key={i} size="small">{[['field','Field'],['reason','Processing error'],['correction','Corrective action']].map(([k,label])=><Field key={k} label={label} value={e[k]} onChange={v=>setErrors(old=>old.map((x,j)=>j===i?{...x,[k]:v}:x))}/>)}<Button disabled={errors.length===1} onClick={()=>setErrors(old=>old.filter((_,j)=>j!==i))}>Remove</Button></Card>)}<Button disabled={errors.length>=30} onClick={()=>setErrors(old=>[...old,{field:'',reason:'',correction:''}])}>Add field error</Button></>}</>}
 {f.kind==='OBSERVE'&&row&&<>{Object.entries(row.changes).map(([k,v])=>{const o=observed[k]||{mode:'UNKNOWN',value:''};return <Card key={k} size="small" title={k}><div>Intended: {cell(v.value)}</div><label className="r9-field">Actual observation<Select value={o.mode} options={options(['UNKNOWN','VALUE','ABSENT'])} onChange={mode=>setObserved(old=>({...old,[k]:{...o,mode}}))}/></label>{o.mode==='VALUE'&&<Field label="Observed value" rows={3} maxLength={5000} value={o.value} onChange={value=>setObserved(old=>({...old,[k]:{...o,value}}))}/>}</Card>;})}
 {row.parentage==='CHILD'&&<Card title={'Parent '+row.parentAsin+' / '+row.parentSku}><Checkbox checked={f.parentPresent} onChange={e=>set('parentPresent',e.target.checked)}>Exact parent observed present</Checkbox><Field label="Parent source receipt" value={f.parentReceipt} onChange={x=>set('parentReceipt',x)}/><Field label="Parent observation time" type="datetime-local" value={f.parentTime} onChange={x=>set('parentTime',x)}/></Card>}</>}
 {f.kind==='FOLLOW_UP'&&<><Field label="Authorized owner ID" value={f.owner} onChange={x=>set('owner',x)}/><Field label="Future follow-up" type="datetime-local" value={f.due} onChange={x=>set('due',x)}/><Field label="Next corrective action" rows={3} value={f.next} onChange={x=>set('next',x)}/></>}
 {cmd.error&&<Alert type="error" message={cmd.error}/>}
 <Button type="primary" loading={cmd.busy} disabled={!f.kind||!f.receipt||!f.time||(f.kind==='PROCESSING_RESULT'&&!f.outcome)} onClick={save}>{cmd.retry?'Retry exact command':'Record evidence'}</Button></div></Drawer>;
}

function ReportDrawer({task,attempt,onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const [f,setF]=useState({sourceText:'',reportReceipt:'',submissionReceipt:attempt.events.find(e=>e.evidence.kind==='SUBMITTED_EXTERNAL')?.evidence.externalReceipt||'',time:''}),[error,setError]=useState('');
 const set=(k,v)=>setF(x=>({...x,[k]:v}));
 const cmd=useCommand(async()=>{await onDone();onClose();},denied);
 const file=async e=>{const v=e.target.files?.[0];if(!v)return;try{if(!v.name.toLowerCase().endsWith('.csv')||v.size>400000)throw Error('Use a normalized UTF-8 CSV up to 400 KB.');set('sourceText',new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await v.arrayBuffer()));setError('');}catch(e){setError(e.message);}};
 return <Drawer locked={Boolean(cmd.busy||cmd.retry)} open width="min(96vw,680px)" title="Attach normalized processing report" onClose={onClose}><div className="r9-stack">
 <Alert showIcon type="info" message="Report rows must match this exact external upload and SKU" description="Accepted processing is not verified listing content. The original UTF-8 report text and hash are stored."/>
 <Button onClick={()=>download('retailops-processing-report-v1.csv','rowNo,sku,outcome,fieldErrorsJson,rowReceipt\r\n')}>Download processing report header</Button>
 <label className="r9-field">Normalized processing report CSV<input type="file" accept=".csv,text/csv" onChange={file}/></label>
 <Field label="External report receipt" value={f.reportReceipt} onChange={x=>set('reportReceipt',x)}/>
 <Field label="Exact original external upload receipt" value={f.submissionReceipt} onChange={x=>set('submissionReceipt',x)}/>
 <Field label="Report observation time" type="datetime-local" value={f.time} onChange={x=>set('time',x)}/>
 {f.sourceText&&<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{f.sourceText.slice(0,2000)}</pre>}
 {error&&<Alert type="error" message={error}/>}
 {cmd.error&&<Alert type="error" message={cmd.error}/>}
 <Button type="primary" loading={cmd.busy} disabled={!f.sourceText||!f.reportReceipt||!f.submissionReceipt||!f.time} onClick={()=>cmd.run('report',versioned(task,{input:{sourceText:f.sourceText,reportReceipt:f.reportReceipt,submissionReceipt:f.submissionReceipt,occurredAtUtc:iso(f.time)}}),b=>tasksApi.r11Report(task.id,attempt.id,b))}>{cmd.retry?'Retry exact report':'Validate and record processing report'}</Button>
 </div></Drawer>;
}
function BatchCard({task,attempt:a,mode,readonly=false,superseded,onCorrect,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const [evidence,setEvidence]=useState(null),[diff,setDiff]=useState(null),[feedback,setFeedback]=useState(''),[onlyFailed,setOnlyFailed]=useState(false),[error,setError]=useState(''),[reportOpen,setReportOpen]=useState(false);
 const cmd=useCommand(async()=>{await onDone?.();},denied);
 const writable=!readonly&&mode==='employee'&&task.status==='IN_PROGRESS',reviewer=!readonly&&mode==='review'&&task.status==='IN_PROGRESS';
 const allSup=a.batch.rows.every(r=>superseded.has(a.id+':'+r.rowNo));
 const approve=kind=>cmd.run('approval:'+kind,versioned(task,{evidence:{kind,snapshotHash:a.progress.diffHash,...(kind==='RETURN_DIFF'?{feedback}:{})}}),b=>tasksApi.r11Approval(task.id,a.id,b));
 const source=async()=>{try{const r=await tasksApi.r11Source(task.id,a.id);if(r.data.sourceText!==null)download('normalized-listing-source-'+a.id.slice(0,8)+'.csv',r.data.sourceText);}catch(e){if([401,403].includes(e?.status))denied();else setError(e.message);}};
 const eligible=r=>{const p=a.progress.rows[r.rowNo-1];return !superseded.has(a.id+':'+r.rowNo)&&(!a.progress.submittedAtUtc||p.processing==='REJECTED'||(p.verification==='PARTIAL_OR_UNKNOWN'&&p.mismatches.length>0));};
 return <Card size="small" title={<>{display(a.batch.profile)} | {a.id.slice(0,8)} {badge(a.progress.approval)}{allSup&&<Tag>Superseded</Tag>}</>} extra={<div className="r9-buttons">{bulk(task)&&!readonly&&<Button size="small" onClick={source}>Source CSV</Button>}<Button size="small" onClick={()=>exportErrors(a)}>Correction report</Button></div>}>
 <div className="r9-stack"><div className="r9-muted" style={{overflowWrap:'anywhere'}}>Source hash: {a.batch.sourceHash} | Diff hash: {a.progress.diffHash}{a.batch.correctionOf?' | Correction of '+a.batch.correctionOf:''}</div>
 {a.progress.submittedAtUtc&&<div>Submitted {stamp(a.progress.submittedAtUtc)} | Recheck {stamp(a.progress.recheckAtUtc)} | Deadline {stamp(a.progress.deadlineAtUtc)}</div>}
 {error&&<Alert type="error" message={error}/>}
 {cmd.error&&<Alert type="error" message={cmd.error}/>}
 {reviewer&&!allSup&&a.progress.approval==='DRAFT'&&<><Field label="Pre-publication feedback" rows={2} value={feedback} onChange={setFeedback}/><div className="r9-buttons"><Button type="primary" loading={cmd.busy} onClick={()=>approve('APPROVE_DIFF')}>Approve exact diff</Button><Button loading={cmd.busy} disabled={feedback.trim().length<8} onClick={()=>approve('RETURN_DIFF')}>Return diff</Button></div></>}
 {writable&&!allSup&&a.progress.approval==='APPROVED'&&!a.progress.submittedAtUtc&&<Button onClick={()=>setEvidence({row:null})}>Record external submission</Button>}
 {writable&&bulk(task)&&a.batch.rows.some(eligible)&&<Button onClick={()=>onCorrect({original:a})}>Prepare revised / corrected CSV</Button>}
 {writable&&bulk(task)&&a.progress.submittedAtUtc&&a.progress.rows.some(p=>p.processing==='PENDING'&&!superseded.has(a.id+':'+p.rowNo))&&<Button onClick={()=>setReportOpen(true)}>Attach processing report CSV</Button>}
 {(a.reports||[]).map(r=><div key={r.id} className="r9-heading"><span>Report {r.reportReceipt} | {r.rowCount} rows | {stamp(r.occurredAtUtc)}</span>{!readonly&&<Button size="small" onClick={async()=>{try{const result=await tasksApi.r11ReportFile(task.id,a.id,r.id);download('listing-report-'+r.id.slice(0,8)+'.csv',result.data.sourceText);}catch(e){if([401,403].includes(e?.status))denied();else setError(e.message);}}}>Source report</Button>}</div>)}
 <Checkbox checked={onlyFailed} onChange={e=>setOnlyFailed(e.target.checked)}>Only correction-eligible rows</Checkbox>
 <Table rowKey="rowNo" size="small" dataSource={a.batch.rows.filter(r=>!onlyFailed||eligible(r))} scroll={{x:1100}} pagination={{pageSize:10}} columns={[
 {title:'Row / SKU',fixed:'left',width:155,render:(_,r)=><><strong>{r.rowNo} / {r.sku}</strong><div>{r.asin}</div></>},
 {title:'Seller / variation',width:165,render:(_,r)=><>{r.sellerId}<div>{r.parentage} {r.parentSku||''}</div></>},
 {title:'Selected fields',width:175,render:(_,r)=><Button type="link" onClick={()=>setDiff(r)}>{Object.keys(r.changes).join(', ')}</Button>},
 {title:'Processing',width:120,render:(_,r)=>badge(bulk(task)?a.progress.rows[r.rowNo-1].processing:'MANUAL')},
 {title:'Observation',width:180,render:(_,r)=>badge(superseded.has(a.id+':'+r.rowNo)?'SUPERSEDED':a.progress.rows[r.rowNo-1].verification)},
 {title:'Follow-up / errors',width:240,render:(_,r)=>{const p=a.progress.rows[r.rowNo-1];return <>{p.mismatches.join(', ')}{p.parentPending&&<div>Parent observation missing or not present</div>}{p.observedAfterDeadline&&<Tag color="orange">Observed after deadline</Tag>}{p.followup&&<div>{p.followup.ownerId} | {stamp(p.followup.dueAtUtc)} | {p.followup.nextAction}</div>}{p.fieldErrors.map((e,i)=><div key={i}>{e.field}: {e.reason}</div>)}</>;}},
 {title:'Action',width:165,fixed:'right',render:(_,r)=><div className="r9-buttons">{writable&&!superseded.has(a.id+':'+r.rowNo)&&a.progress.submittedAtUtc&&<Button size="small" onClick={()=>setEvidence({row:r})}>Evidence</Button>}{writable&&!bulk(task)&&eligible(r)&&<Button size="small" onClick={()=>onCorrect({original:a,row:r})}>Correct</Button>}</div>}
 ]}/>
 <details><summary>Immutable evidence history ({a.events.length})</summary>{a.events.map((e,i)=><Card size="small" key={i}><strong>{display(e.evidence.kind)}</strong><div>{e.actorId} | {stamp(e.recordedAtUtc)}</div><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(e.evidence,null,2)}</pre></Card>)}</details>
 {diff&&<Drawer open width="min(96vw,800px)" title={'Exact before / intended diff '+diff.sku} onClose={()=>setDiff(null)}><p>{diff.rationale} | {diff.sourceReceipt} | {stamp(diff.observedAtUtc)}</p>{Object.entries(diff.changes).map(([k,v])=><Card key={k} size="small" title={k+' / '+v.operation}><div className="r9-two"><div><Typography.Text type="secondary">Actual before</Typography.Text><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{cell(diff.before[k])}</p></div><div><Typography.Text type="secondary">Intended</Typography.Text><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{cell(v.value)}</p></div></div></Card>)}</Drawer>}
 {reportOpen&&<ReportDrawer task={task} attempt={a} onClose={()=>setReportOpen(false)} onDone={onDone} denied={denied}/>}
 {evidence&&<EvidenceDrawer task={task} attempt={a} row={evidence.row} onClose={()=>setEvidence(null)} onDone={onDone} denied={denied}/>}
 </div></Card>;
}
function RawTaskBoard({id,mode,denied,onBack}){
 const tasksApi=useWorkflowApi();
 const [result,setResult]=useState(null),[err,setErr]=useState(''),[editor,setEditor]=useState(null),[feedback,setFeedback]=useState('');
 const identity=JSON.stringify([id,mode]),data=result?.key===identity?result.data:null,sealed=result?.key===identity?result.sealed:null;
 const sequence=useRef(0);
 const cancel=useCallback(()=>{sequence.current++;},[]);
 const refresh=useCallback(()=>{
  const n=++sequence.current;
  return tasksApi.r11Task(id).then(async r=>{
   const submission=mode==='review'&&['SUBMITTED','APPROVED'].includes(r.data.task.status)?await tasksApi.r11Submission(id):null;
   if(n!==sequence.current)return;
   setResult({key:identity,data:r.data,sealed:submission?.data||null});setErr('');
  }).catch(e=>{if(n!==sequence.current)return;setResult(null);if([401,403].includes(e?.status))denied();else setErr(e.message);});
 },[tasksApi,id,mode,identity,denied]);
 useEffect(()=>{void refresh();return cancel;},[refresh,cancel]);
 const cmd=useCommand(async()=>{await refresh();},denied);
 if(!data)return err?<Alert type="error" message={err}/>:<Spin/>;
 const {task,config,portfolio,batches,disposition}=data;
 const action={ASSIGNED:'ACCEPT',ACCEPTED:'START',REWORK:'RESTART_REWORK',IN_PROGRESS:'SUBMIT'}[task.status];
 const sup=all=>new Set(all.flatMap(b=>b.batch.correctionOf?b.batch.correctionRows.map(n=>b.batch.correctionOf+':'+n):[]));
 const review=decision=>cmd.run('review:'+decision,versioned(task,{decision,submissionId:sealed.submission.id,feedback:feedback||null}),b=>tasksApi.r11Review(id,b));
 return <div className="r9-stack"><div className="r9-heading"><div><Button onClick={onBack}>Back</Button><Typography.Title level={4}>{task.title}</Typography.Title>{badge(task.status)} <Typography.Text type="secondary">Revision {task.revision} | {display(task.profileKey)}</Typography.Text></div><Button onClick={refresh}>Refresh</Button></div>
 <Alert showIcon type="info" message="Listing evidence, not an automated marketplace writer" description="Approved changes, submission, processing and subsequent observations are distinct milestones."/>
 {err&&<Alert type="error" message={err}/>}
 {cmd.error&&<Alert type="error" message={cmd.error}/>}
 {mode==='employee'&&action&&<div className="r9-buttons"><Button type="primary" loading={cmd.busy} disabled={action==='SUBMIT'&&!disposition.complete} onClick={()=>cmd.run('lifecycle',versioned(task,{action}),b=>tasksApi.r11Command(id,b))}>{display(action)}</Button>{task.status==='IN_PROGRESS'&&<Button data-task-section="actions" onClick={()=>setEditor({})}>{bulk(task)?'Import normalized CSV':'Create manual field diff'}</Button>}</div>}
 <Card data-task-section="items" size="small"><div className="r9-buttons"><Tag>Active rows {disposition.active.length}</Tag><Tag color="green">Manual matches {disposition.active.filter(x=>x.verification==='MANUALLY_OBSERVED_MATCH').length}</Tag><Tag color="orange">Overdue observations {disposition.active.filter(x=>x.deadlineExceeded).length}</Tag><Tag color="orange">Unresolved {disposition.active.filter(x=>x.verification!=='MANUALLY_OBSERVED_MATCH').length}</Tag></div></Card>
 {mode==='review'&&sealed?.complete&&<Card title="Exact sealed final work submission"><Typography.Text type="secondary">{sealed.submission.snapshotHash}</Typography.Text>{sealed.batches.map(b=><BatchCard key={b.id} task={task} attempt={b} mode={mode} readonly superseded={sup(sealed.batches)} denied={denied}/>)}{task.status==='SUBMITTED'&&<><Field label="Final review feedback" rows={3} value={feedback} onChange={setFeedback}/><div className="r9-buttons"><Button type="primary" loading={cmd.busy} onClick={()=>review('APPROVE_WORK')}>Approve work</Button><Button disabled={feedback.trim().length<8} loading={cmd.busy} onClick={()=>review('RETURN_REWORK')}>Return for rework</Button></div></>}</Card>}
 {!(mode==='review'&&sealed?.complete)&&(!batches.length?<Empty description="No listing diffs yet"/>:batches.map(b=><BatchCard key={b.id} task={task} attempt={b} mode={mode} superseded={sup(batches)} onCorrect={setEditor} onDone={refresh} denied={denied}/>))}
 {editor&&<BatchEditor task={task} config={config} portfolio={portfolio} correction={editor} onDone={refresh} onClose={()=>setEditor(null)} denied={denied}/>}
 </div>;
}
function TaskBoard(props){
 return <TaskDetailEntry taskId={props.id} mode={props.mode} onBack={props.onBack} onDenied={props.denied} render={(onBack,onDenied)=><RawTaskBoard {...props} onBack={onBack} denied={onDenied}/>}/>;
}
export function TaskDetailWork({taskId,mode,onBack,onDenied}){
 return <RawTaskBoard id={taskId} mode={mode} onBack={onBack} denied={onDenied}/>;
}

export default function ListingR11Page(){
 const tasksApi=useWorkflowApi();
 const {user,hasPermission}=useAuth(),[params,setParams]=useSearchParams(),navigate=useNavigate();
 const mode=modes.includes(params.get('mode'))?params.get('mode'):'employee';
 const selected=params.get('task')||'';
 const [page,setPage]=useState(1);
 const actorId=user?.Id||user?.id||user?._id;
 const allowed=mode==='employee'||(mode==='review'&&hasPermission('tasks_approve'))||(mode==='management'&&hasPermission('tasks_manage'));
 const {state,tasks,err,more,refresh,denied}=useSpecialistTasks({api:tasksApi,phase:'r11',actorId,mode,allowed,page});
 const open=id=>setParams({mode,task:id});
 if(state==='loading')return <Spin/>;
 if(state==='disabled')return <Alert showIcon type="info" message="Listing optimization is not enabled" description="Migration 133 and reviewed listing field and source policies are required."/>;
 if(state==='denied'||!allowed)return <Alert showIcon type="error" message="Listing access unavailable or revoked"/>;
 if(state==='error')return <Alert type="error" message={err}/>;
 return <main className="r9-workspace"><div className="r9-heading"><div><Typography.Text type="secondary">TASKS / DLY-0010A & DLY-0010B</Typography.Text><Typography.Title level={3}>Catalogue & listing optimization</Typography.Title></div><Button onClick={()=>navigate('/tasks/my-day')}>Back to Tasks</Button></div>
 <div className="r9-buttons">{modes.filter(x=>x==='employee'||(x==='review'&&hasPermission('tasks_approve'))||(x==='management'&&hasPermission('tasks_manage'))).map(x=><Button key={x} type={x===mode?'primary':'default'} onClick={()=>{setPage(1);setParams({mode:x});}}>{display(x)}</Button>)}</div>
 {selected?<TaskBoard key={selected+mode} id={selected} mode={mode} denied={denied} onBack={()=>{setParams({mode});void refresh();}}/>:mode==='management'?<ManagerSetup onOpen={open} denied={denied}/>:<Card title="Assigned manual and bulk listing work" extra={<Button onClick={refresh}>Refresh</Button>}>{err&&<Alert type="error" message={err}/>}<Table rowKey="id" size="small" dataSource={tasks} pagination={false} columns={[{title:'Assignment',dataIndex:'title'},{title:'Workflow',render:(_,r)=>display(r.profileKey)},{title:'Status',render:(_,r)=>badge(r.status)},{title:'Due',render:(_,r)=>stamp(r.dueAtUtc)},{title:'Open',render:(_,r)=><Button onClick={()=>open(r.id)}>Open</Button>}]}/><div className="r9-buttons"><Button disabled={page===1} onClick={()=>setPage(p=>p-1)}>Previous</Button><span>Page {page}</span><Button disabled={!more} onClick={()=>setPage(p=>p+1)}>Next</Button></div></Card>}
 </main>;
}
