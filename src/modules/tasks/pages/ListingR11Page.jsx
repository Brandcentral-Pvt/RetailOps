import React,{useCallback,useEffect,useState} from 'react';
import {Alert,Button,Card,Checkbox,Drawer,Empty,Input,Select,Spin,Table,Tag,Typography} from 'antd';
import {useSearchParams,useNavigate} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import tasksApi from '../services/tasksApi';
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
 const run=async(key,body,fn)=>{
   if(busy)return false;
   const payload=retry?.key===key?retry.payload:{requestId:newId(),...body};
   setBusy(true);setError('');
   try{
     const response=await fn(payload);
     setRetry(null);await refresh?.(response.data);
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
 const [versions,setVersions]=useState([]),[chosen,setChosen]=useState(''),[definition,setDefinition]=useState(null),[people,setPeople]=useState([]),[sellers,setSellers]=useState([]),[tasks,setTasks]=useState([]),[pinned,setPinned]=useState(null),[error,setError]=useState('');
 const [policy,setPolicy]=useState({allowedFields:[],clearableFields:[],recheckMinutes:'',deadlineMinutes:'',maxRows:'',maxSourceAgeMinutes:'',fallbackQueue:''});
 const [assignment,setAssignment]=useState({assigneeId:'',sellerIds:[],dueAt:''});
 const set=(k,v)=>setPolicy(x=>({...x,[k]:v})),assignField=(k,v)=>setAssignment(x=>({...x,[k]:v}));
 const refresh=useCallback(async()=>{try{const [vs,ps,ss,ts]=await Promise.all([tasksApi.canonicalVersions({limit:100}),tasksApi.canonicalOptions({limit:100}),tasksApi.getSellers(),tasksApi.r11Tasks('management')]);setVersions((vs.data?.versions||[]).filter(x=>['LISTING_MANUAL','LISTING_BULK'].includes(x.profileKey)));setPeople(ps.data?.users||[]);const list=ss.data?.sellers||ss.data?.items||ss.data||[];setSellers(Array.isArray(list)?list.map(s=>({id:s.Id||s.id,name:s.Name||s.name})):[]);setTasks(ts.data?.tasks||[]);setError('');}catch(e){if([401,403].includes(e?.status))denied();else setError(e.message);}},[denied]);
 useEffect(()=>{void refresh();},[refresh]);
 const v=versions.find(x=>x.id===chosen);
 useEffect(()=>{let alive=true;setDefinition(null);setPinned(null);if(v)Promise.all([tasksApi.canonicalVersion(v.templateId,v.id),v.status==='PUBLISHED'?tasksApi.r11Policy(v.id):Promise.resolve(null)]).then(([d,p])=>{if(alive){setDefinition(d.data?.definition);setPinned(p?.data?.config||null);setAssignment({assigneeId:'',sellerIds:[],dueAt:''});}}).catch(e=>{if(alive){if([401,403].includes(e?.status))denied();else setError(e.message);}});return()=>{alive=false;};},[v?.id,v?.status,denied]);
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
 <label className="r9-field">Assigned brand manager<Select value={assignment.assigneeId||undefined} options={people.filter(x=>x.canExecute&&definition.policy.assignment.assigneeIds.includes(x.id)).map(x=>({value:x.id,label:x.name}))} onChange={x=>assignField('assigneeId',x)}/></label>
 <div>Independent reviewer: {people.find(x=>x.id===definition.policy.review.reviewerId)?.name||definition.policy.review.reviewerId}</div>
 <label className="r9-field">Assigned sellers<Select mode="multiple" value={assignment.sellerIds} options={sellers.map(x=>({value:x.id,label:x.name}))} onChange={x=>assignField('sellerIds',x)}/></label>
 <Field label="Assignment due" type="datetime-local" value={assignment.dueAt} onChange={x=>assignField('dueAt',x)}/>
 <Button type="primary" loading={cmd.busy} disabled={!assignment.assigneeId||!assignment.sellerIds.length||!assignment.dueAt} onClick={assign}>Assign listing work</Button></div>}
 {error&&<Alert type="error" message={error}/>}
 {cmd.error&&<Alert type="error" message={cmd.error}/>}</Card>
 <Card title="Existing listing assignments">{tasks.length?tasks.map(t=><Button key={t.id} block onClick={()=>onOpen(t.id)}>{t.title} | {display(t.status)}</Button>):<Empty description="No listing assignments"/>}</Card></div>;
}
function BatchEditor({task,config,portfolio,correction,onClose,onDone,denied}){
 const original=correction?.original,old=correction?.row;
 const [seller,setSeller]=useState(old?.sellerId||''),[search,setSearch]=useState(''),[catalog,setCatalog]=useState([]),[item,setItem]=useState(old||null),[page,setPage]=useState(1),[more,setMore]=useState(false);
 const [f,setF]=useState({sourceAccountId:old?.sourceAccountId||'',sourceReceipt:'',observed:'',rationale:'',raw:'',filename:'',rowNumbers:old?String(old.rowNo):''});
 const [fields,setFields]=useState({}),[error,setError]=useState(''),[loading,setLoading]=useState(false);
 const set=(k,v)=>setF(x=>({...x,[k]:v}));
 const change=(k,delta)=>setFields(x=>({...x,[k]:{selected:true,before:'',beforeAbsent:false,operation:'SET',target:'',...x[k],...delta}}));
 const cmd=useCommand(async()=>{await onDone();onClose();},denied);
 const allowed=old&&original.progress.approval!=='RETURNED'?(original.progress.rows[old.rowNo-1].verification==='PARTIAL_OR_UNKNOWN'?original.progress.rows[old.rowNo-1].mismatches:Object.keys(old.changes)):config.allowedFields;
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
 return <Drawer open width="min(96vw,960px)" title={original?'Prepare corrected listing attempt':bulk(task)?'Bulk listing normalized CSV':'Manual before / intended field comparison'} onClose={onClose}><div className="r9-stack">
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
