import {TaskDetailEntry} from '../components/TaskDetailModal';
import {useTaskDetail,useTaskDetailLock} from '../components/taskDetailContext';
import React,{useCallback,useEffect,useState} from 'react';
import {Alert,Button,Empty,Input,Select,Spin,Tag,Typography} from 'antd';
import {TaskTable as Table,TaskDrawer as Drawer,TaskCard as Card,TaskSellerSelect} from '../components/TaskWorkspaceUi';
import {useSearchParams,useNavigate} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import {ArrowLeft,RefreshCw,Scale} from 'lucide-react';
import {useWorkflowApi} from '../components/workflowApiContext';
import './aspR7.css';
const {TextArea}=Input;
const uid=()=>globalThis.crypto?.randomUUID?.().replaceAll('-','').slice(0,24)||
  'r7'+Date.now()+Math.random().toString(36).slice(2);
const local=x=>x?new Date(x).toLocaleString():'Not supplied';
const iso=x=>{const d=new Date(x);return Number.isFinite(d.getTime())?d.toISOString():null;};
const label=x=>x?String(x).replaceAll('_',' '):'Not recorded';
const status=x=><Tag color={x==='APPROVED'||x==='IN_TOLERANCE'?'green':
  x==='EXCEPTION'||x==='REWORK'?'orange':x==='UNAVAILABLE'?'red':'blue'}>{label(x)}</Tag>;
const scopes=['employee','review','management'];
function useCommand(refresh,denied){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[retry,setRetry]=useState(null);
 const taskDetail=useTaskDetail();useTaskDetailLock(busy||Boolean(retry));
 const run=async(key,body,call)=>{
   if(busy)return;
   const payload=retry?.key===key?retry.payload:{requestId:uid(),...body};
   setBusy(true);setError('');
   try{const res=await call(payload);setRetry(null);await refresh?.(res.data);taskDetail?.changed();return true;}
   catch(e){setError(e?.message||'The ASP operation failed.');
     if([401,403].includes(e?.status)){setRetry(null);denied?.();}
     else if(!e?.status||e.status>=500)setRetry({key,payload});
     else setRetry(null);
     return false;
   }finally{setBusy(false);}
 };
 return {busy,error,retry,run};
}
const TextField=({name,value,onChange,rows=0,type='text',placeholder='',maxLength=2000})=>
 <label className="r7-field">{name}
  {rows?<TextArea value={value} rows={rows} maxLength={maxLength} placeholder={placeholder}
     onChange={e=>onChange(e.target.value)}/>:
   <Input type={type} value={value} placeholder={placeholder}
     onChange={e=>onChange(e.target.value)}/>}
 </label>;
function SourceForm({item,task,handoff,sources=[],onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const [f,setF]=useState({price:'',source:'',provenance:'REPORT',
   taxBasis:'',unitBasis:'',observedAt:'',receiptId:'',note:''});
 const cmd=useCommand(async()=>{await onDone();onClose();},denied);
 const set=(k,v)=>setF(old=>({...old,[k]:v}));
 useEffect(()=>setF({price:'',source:'',provenance:'REPORT',
   taxBasis:item?.taxBasis||'',unitBasis:item?.unitBasis||'',
   observedAt:'',receiptId:'',note:''}),[item?.id,handoff?.id]);
 const submit=()=>cmd.run(handoff?'recheck':'observe',{
   expectedRevision:task.revision,
   observation:{itemId:item.id,price:f.price,currency:'INR',
     taxBasis:f.taxBasis,unitBasis:f.unitBasis,source:f.source,
     provenance:f.provenance,observedAtUtc:iso(f.observedAt),
     receiptId:f.receiptId,note:f.note}
 },b=>handoff?tasksApi.r7Recheck(task.id,handoff.id,b):tasksApi.r7Observe(task.id,b));
 return <Drawer locked={Boolean(cmd.busy||cmd.retry)} open={!!item} onClose={onClose} width="min(96vw,530px)"
   title={handoff?'Post-correction recheck':'Observed ASP evidence'} destroyOnHidden>
   {item&&<div className="r7-stack" data-testid="r7-source-form">
     <Alert showIcon type="info" message={'Approved ASP: ₹'+item.approvedPrice}
       description={'Accounting version '+item.approvedVersion+' | '+item.taxBasis+
         ' tax | '+item.unitBasis+' | effective '+local(item.effectiveAtUtc)}/>
     <strong>{item.asin} | Seller {item.sellerId}</strong>
     <TextField name="Observed ASP (INR)" value={f.price} placeholder="0.00"
       onChange={v=>set('price',v)}/>
     <div className="r7-two">
       <label className="r7-field">Observed tax basis
         <Select value={f.taxBasis||undefined}
           options={['INCLUSIVE','EXCLUSIVE'].map(v=>({value:v,label:v}))}
           onChange={v=>set('taxBasis',v)}/></label>
       <label className="r7-field">Observed unit basis
         <Select value={f.unitBasis||undefined}
           options={['EACH','PACK'].map(v=>({value:v,label:v}))}
           onChange={v=>set('unitBasis',v)}/></label>
     </div>
     <label className="r7-field">Price source
       <Select value={f.source} onChange={v=>set('source',v)}
         options={sources.map(v=>({value:v,label:label(v)}))}/>
     </label>
     <label className="r7-field">Evidence provenance
       <Select value={f.provenance} onChange={v=>set('provenance',v)}
         options={[{value:'REPORT',label:'Portal report'},
           {value:'MANUAL',label:'Manual inspection'}]}/></label>
     <TextField name="Observation date and time" type="datetime-local"
       value={f.observedAt} onChange={v=>set('observedAt',v)}/>
     <TextField name="Portal or report receipt" value={f.receiptId}
       onChange={v=>set('receiptId',v)}/>
     <TextField name="Source evidence notes" rows={3} value={f.note}
       onChange={v=>set('note',v)}/>
     <Alert type="warning" showIcon message="A manual or imported observation does not certify a corrected marketplace price"/>
     {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}
     <Button type="primary" block loading={cmd.busy} onClick={submit}
       disabled={!f.price||!f.source||!f.taxBasis||!f.unitBasis||
         !f.observedAt||!f.receiptId||f.note.trim().length<5}>
       {cmd.retry?'Retry same request':handoff?'Record unverified recheck':'Record ASP observation'}
     </Button>
   </div>}
 </Drawer>;
}
function RawWorkbench({taskId,mode,onBack,denied}){
 const tasksApi=useWorkflowApi();
 const [data,setData]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),
   [page,setPage]=useState(1),[seller,setSeller]=useState(''),
   [selected,setSelected]=useState(null),[recheck,setRecheck]=useState(null),
   [decisions,setDecisions]=useState({}),[reviewRows,setReviewRows]=useState([]),
   [reviewLoaded,setReviewLoaded]=useState(false),[reviewError,setReviewError]=useState(''),
   [vendor,setVendor]=useState(null),
   [vendorForm,setVendorForm]=useState({recipientName:'',externalReference:'',
     proposedCorrection:'',dueAt:'',reason:''}),[vendorReceipts,setVendorReceipts]=useState({});
 const reload=useCallback(async()=>{
   setLoading(true);
   try{const res=await tasksApi.r7Task(taskId,{page,limit:50,sellerId:seller});
     setData(res.data);setError('');
   }catch(e){if([401,403].includes(e?.status))denied();
     else setError(e?.message||'ASP workspace unavailable.');}
   finally{setLoading(false);}
 },[taskId,page,seller,denied]);
 useEffect(()=>{void reload();},[reload]);
 const cmd=useCommand(reload,denied),task=data?.task;
 useEffect(()=>{
   if(mode!=='review'||data?.task?.status!=='SUBMITTED'){
     setReviewRows([]);setReviewLoaded(false);return undefined;
   }
   let live=true;setReviewLoaded(false);
   const fetchFull=async()=>{
     try{
       const result=(await tasksApi.r7SealedSheet(taskId)).data;
       if(!result?.complete||!result?.submission?.id||
         result.submission.id!==data?.submitted?.id)
         throw new Error('The exact sealed dispute sheet is unavailable or superseded.');
       if(live){setReviewRows(result.rows||[]);setReviewLoaded(true);setReviewError('');}
     }catch(e){
       if(!live)return;
       setReviewLoaded(false);setReviewError(e?.message||'Could not load all dispute rows.');
       if([401,403].includes(e?.status))denied();
     }
   };
   void fetchFull();
   return()=>{live=false;};
 },[mode,taskId,data?.task?.status,data?.task?.revision,denied]);
 const canEdit=mode==='employee'&&['ASSIGNED','ACCEPTED','IN_PROGRESS','REWORK'].includes(task?.status);
 const command=action=>cmd.run('command:'+action,{expectedRevision:task.revision,action},
   b=>tasksApi.r7Command(taskId,b));
 const reviewed=()=>cmd.run('review',{
   expectedRevision:task.revision,submissionId:data.submitted.id,
   decisions:reviewRows.filter(x=>['EXCEPTION','UNAVAILABLE'].includes(x.status))
     .map(x=>({itemId:x.id,decision:decisions[x.id]?.decision,
       feedback:decisions[x.id]?.feedback||null}))
 },b=>tasksApi.r7Review(taskId,b));
 const vendorRequest=()=>cmd.run('vendor',{
   expectedRevision:task.revision,itemId:vendor.id,
   ownerId:task.assignedTo,recipientName:vendorForm.recipientName,
   externalReference:vendorForm.externalReference,
   proposedCorrection:vendorForm.proposedCorrection,
   dueAtUtc:iso(vendorForm.dueAt),reason:vendorForm.reason
 },b=>tasksApi.r7Handoff(taskId,b)).then(ok=>{if(ok)setVendor(null);});
 const vendorReply=h=>cmd.run('vendorReply:'+h.id,{
   expectedRevision:task.revision,
   receiptId:vendorReceipts[h.id]?.receiptId,
   note:vendorReceipts[h.id]?.note
 },b=>tasksApi.r7VendorReport(taskId,h.id,b));
 const actionable=reviewRows.filter(x=>['EXCEPTION','UNAVAILABLE'].includes(x.status));
 const ready=reviewLoaded&&actionable.every(x=>decisions[x.id]?.decision&&
   (decisions[x.id]?.decision!=='RETURN_REWORK'||
     (decisions[x.id]?.feedback||'').trim().length>=5));
 const columns=[
   {title:'ASIN',dataIndex:'asin',key:'asin',fixed:'left',width:140},
   {title:'Seller',dataIndex:'sellerId',width:140},
   {title:'Approved ASP',dataIndex:'approvedPrice',width:140,render:v=>'₹'+v},
   {title:'Observed ASP',dataIndex:'observedPrice',width:140,render:v=>v?'₹'+v:'Unavailable'},
   {title:'Signed variance',dataIndex:'delta',width:150,
     render:v=>v==null?'Unavailable':'₹'+v},
   {title:'Classification',dataIndex:'status',width:175,render:v=>status(v||'UNAVAILABLE')},
   {title:'Approved version',dataIndex:'approvedVersion',width:160},
   {title:'Effective',dataIndex:'effectiveAtUtc',width:170,render:local},
   {title:'Tax and unit',key:'basis',width:160,
     render:(_,r)=>r.taxBasis+' / '+r.unitBasis},
   {title:'Source receipt',dataIndex:'observedReceipt',width:170,
     render:v=>v||'Not recorded'},
   {title:'Work',key:'work',fixed:'right',width:115,render:(_,r)=><div className="r7-buttons">
     {canEdit&&task.status==='IN_PROGRESS'&&
       <Button size="small" onClick={()=>setSelected(r)}>Observe</Button>}
     {mode==='management'&&task.status==='APPROVED'&&r.caseId&&
       data.reviews?.some(rv=>rv.itemId===r.id&&rv.decision==='APPROVE_DISPUTE'&&
         rv.submissionId===data.submitted?.id)&&
       !data.handoffs?.some(h=>h.itemId===r.id)&&
       <Button size="small" onClick={()=>setVendor(r)}>Vendor</Button>}
   </div>}
 ];
 return <section className="r7-panel" data-testid="r7-asp-task">
   <div className="r7-heading">
     <Button icon={<ArrowLeft size={14}/>} onClick={onBack}>Assignments</Button>
     <Button icon={<RefreshCw size={14}/>} onClick={reload} loading={loading}>Refresh</Button>
   </div>
   {error&&<Alert type="error" showIcon message={error}/>}
   {loading&&!data?<Spin/>:data&&<>
     <div className="r7-heading"><div><div className="r7-muted">TASKS / DLY-003</div>
       <Typography.Title level={4}>{task.title}</Typography.Title>
       <span className="r7-muted">Due {local(task.dueAtUtc)} | Revision {task.revision}</span>
     </div>{status(task.status)}</div>
     <Alert showIcon type="info" message="Inclusive ₹5 ASP tolerance"
       description={'Approved INR, '+data.policy.taxBasis+' tax, '+data.policy.unitBasis+
         '. Comparison requires effective source dates, a matching price basis and attributable observations.'}/>
     <div className="r7-heading">
       <Typography.Text type="secondary">{data.pagination.total} approved ASINs in this task</Typography.Text>
       <div className="r7-buttons">
         {canEdit&&task.status==='ASSIGNED'&&<Button onClick={()=>command('ACCEPT')}>Accept work</Button>}
         {canEdit&&task.status==='ACCEPTED'&&<Button type="primary" onClick={()=>command('START')}>Start comparison</Button>}
         {canEdit&&task.status==='REWORK'&&<Button onClick={()=>command('RESTART_REWORK')}>Start rework</Button>}
         {canEdit&&task.status==='IN_PROGRESS'&&<Button data-task-section="actions" type="primary" onClick={()=>command('SUBMIT')}>Submit sealed dispute sheet</Button>}
       </div>
     </div>
     {mode==='review'&&task.status==='SUBMITTED'&&data.submitted&&<Card size="small"
       title="Line manager: independent row review" data-testid="r7-review">
       <Alert type="warning" showIcon message="Approval accepts the dispute, not the price correction"
         description="Every unavailable row must be returned for new evidence. Decisions are compared with the exact immutable submitted price sheet, not a newer price observation."/>
       {reviewError&&<Alert showIcon type="error" message={reviewError}/>}
       {!reviewLoaded?<Spin/>:actionable.map(r=><div key={r.id} className="r7-review-row">
         <strong>{r.asin}</strong>{status(r.status)}
         <Select placeholder="Select decision" style={{minWidth:175}}
           value={decisions[r.id]?.decision} options={[
             {value:'RETURN_REWORK',label:'Return for rework'},
             ...(r.status==='EXCEPTION'?[{value:'APPROVE_DISPUTE',label:'Approve dispute'}]:[])
           ]} onChange={v=>setDecisions(prev=>({...prev,[r.id]:{...prev[r.id],decision:v}}))}/>
         <Input placeholder="Reason if returned" value={decisions[r.id]?.feedback||''}
           onChange={e=>setDecisions(prev=>({...prev,
             [r.id]:{...prev[r.id],feedback:e.target.value}}))}/>
       </div>)}
       <Button type="primary" disabled={!ready} loading={cmd.busy} onClick={reviewed}>
         Record reviewed dispute rows</Button>
     </Card>}
     {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}
     <div data-task-section="items" className="r7-heading"><Typography.Title level={5}>Approved vs observed prices</Typography.Title>
       <Select value={seller} style={{minWidth:170}} onChange={v=>{setSeller(v);setPage(1);}}
         options={[{value:'',label:'All assigned sellers'},
           ...data.sellers.map(s=>({value:s.id,label:s.id}))]}/></div>
     <Table dataSource={data.items} rowKey="id" columns={columns} size="small"
       scroll={{x:1700}} pagination={{current:page,pageSize:50,total:data.pagination.total,
         showSizeChanger:false,onChange:setPage}}/>
     {!!data.handoffs?.length&&<Card data-task-section="handoffs" size="small" title="Approved vendor-manager handoffs">
       {data.handoffs.map(h=><div className="r7-handoff" key={h.id}>
         <div><strong>{h.recipientName}</strong> {status(h.state)}
           <div className="r7-muted">Case {h.caseId} | Vendor ref {h.externalReference}</div>
           <div className="r7-muted">Requested price ₹{(Number(h.expectedPaise)/100).toFixed(2)}, due {local(h.deadlineAtUtc)}</div>
         </div>
         {mode==='employee'&&h.state==='REQUESTED'&&<div className="r7-report">
           <Input placeholder="Vendor correction receipt" value={vendorReceipts[h.id]?.receiptId||''}
             onChange={e=>setVendorReceipts(p=>({...p,[h.id]:{...p[h.id],receiptId:e.target.value}}))}/>
           <Input placeholder="External response notes" value={vendorReceipts[h.id]?.note||''}
             onChange={e=>setVendorReceipts(p=>({...p,[h.id]:{...p[h.id],note:e.target.value}}))}/>
           <Button disabled={!vendorReceipts[h.id]?.receiptId||
             (vendorReceipts[h.id]?.note||'').trim().length<12}
             onClick={()=>vendorReply(h)}>Record reported correction</Button>
         </div>}
         {mode==='employee'&&h.state==='CORRECTION_REPORTED'&&
           <Button onClick={()=>setRecheck({handoff:h,row:data.items.find(x=>x.id===h.itemId)||{
               id:h.itemId,asin:h.asin,sellerId:h.sellerId,
               approvedPrice:(Number(h.approvedPaise)/100).toFixed(2),
               taxBasis:h.taxBasis,unitBasis:h.unitBasis,
               approvedVersion:h.approvedVersion,effectiveAtUtc:h.effectiveAtUtc
             }})}>
             Recheck observed ASP</Button>}
       </div>)}
     </Card>}
     {!!data.rechecks?.length&&<Card data-task-section="rechecks" size="small" title="Post-correction evidence">
       {data.rechecks.map(r=><div className="r7-handoff" key={r.id}>
         {local(r.observedAtUtc)} {status(r.status)} | {r.receipt}</div>)}
       <Alert type="warning" showIcon message="Reported recheck evidence is not certified marketplace correction"/>
     </Card>}
     <SourceForm item={selected} task={task} sources={data.policy.observationSources||[]}
       onClose={()=>setSelected(null)}
       onDone={reload} denied={denied}/>
     <SourceForm item={recheck?.row} task={task} handoff={recheck?.handoff}
       sources={data.policy.observationSources||[]}
       onClose={()=>setRecheck(null)} onDone={reload} denied={denied}/>
     <Drawer locked={Boolean(cmd.busy||cmd.retry)} open={!!vendor} onClose={()=>setVendor(null)} destroyOnHidden
       width="min(96vw,520px)" title="Approved dispute vendor handoff">
       {vendor&&<div className="r7-stack">
         <Alert type="warning" showIcon message="Manual external handoff only"
           description="No marketplace price edit or vendor message is sent by this screen."/>
         <strong>{vendor.asin} | Approved ₹{vendor.approvedPrice}</strong>
         {[
           ['recipientName','Vendor manager name'],['externalReference','External case/reference'],
           ['proposedCorrection','Proposed correction INR'],
           ['dueAt','Target correction due date'],['reason','Dispute correction reason']
         ].map(([key,title])=><TextField key={key} name={title}
           type={key==='dueAt'?'datetime-local':'text'} value={vendorForm[key]}
           onChange={v=>setVendorForm(old=>({...old,[key]:v}))}/>)}
         <Button type="primary" onClick={vendorRequest} loading={cmd.busy}
           disabled={!vendorForm.recipientName||!vendorForm.externalReference||
             !vendorForm.proposedCorrection||!vendorForm.dueAt||
             vendorForm.reason.trim().length<12}>Record vendor request</Button>
       </div>}
     </Drawer>
   </>}
 </section>;
}

function ManagerSetup({onOpen,denied}){
 const tasksApi=useWorkflowApi();
 const [versions,setVersions]=useState([]),[chosen,setChosen]=useState(''),
   [people,setPeople]=useState([]),[sellers,setSellers]=useState([]),
   [tasks,setTasks]=useState([]),[published,setPublished]=useState(null),
   [definition,setDefinition]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const [config,setConfig]=useState({taxBasis:'',unitBasis:'',sources:[],
   maxAge:'',fallbackQueue:''});
 const [importText,setImportText]=useState('');
 const [assignment,setAssignment]=useState({
   assigneeId:'',reviewerId:'',sellerIds:[],dueAt:''});
 const refresh=useCallback(async()=>{
   setLoading(true);
   try{
     const [vs,opts,sales,existing]=await Promise.all([
       tasksApi.canonicalVersions({limit:100}),
       tasksApi.canonicalOptions({limit:100}),
       tasksApi.taskSellerSeed(),tasksApi.r7Tasks('management')
     ]);
     setVersions((vs.data?.versions||[]).filter(v=>v.profileKey==='ASP_RECONCILIATION'));
     setPeople(opts.data?.users||[]);
     const raw=sales.data?.sellers||sales.data?.items||sales.data||[];
     setSellers(Array.isArray(raw)?raw.map(x=>({
       id:x.Id||x.id,name:x.Name||x.name,
       marketplace:x.Marketplace||x.marketplace
     })):[]);
     setTasks(existing.data?.tasks||[]);setError('');
   }catch(e){if([401,403].includes(e?.status))denied();
     else setError(e?.message||'R7 management data unavailable.');}
   finally{setLoading(false);}
 },[denied]);
 useEffect(()=>{void refresh();},[refresh]);
 const v=versions.find(x=>x.id===chosen);
 useEffect(()=>{
   if(!v){setPublished(null);setDefinition(null);return undefined;}
   let active=true;
   Promise.all([tasksApi.canonicalVersion(v.templateId,v.id),
     v.status==='PUBLISHED'?tasksApi.r7Policy(v.id):Promise.resolve(null)])
     .then(([d,p])=>{
       if(!active)return;
       const source=d.data?.definition||null;
       setDefinition(source);setPublished(p?.data?.config||null);
       setAssignment(s=>({...s,assigneeId:'',
         reviewerId:source?.policy?.review?.reviewerId||'',sellerIds:[]}));
     }).catch(e=>{if(active){if([401,403].includes(e?.status))denied();
       else setError(e?.message||'Approved template unavailable.');}});
   return()=>{active=false;};
 },[v?.id,v?.status,denied]);
 const cmd=useCommand(async result=>{
   if(result?.id)onOpen(result.id);
   await refresh();
 },denied);
 const configField=(key,value)=>setConfig(s=>({...s,[key]:value}));
 const assignField=(key,value)=>setAssignment(s=>({...s,[key]:value}));
 const publish=()=>cmd.run('publish',{expectedRevision:v.revision,
   pricing:{
     currency:'INR',taxBasis:config.taxBasis,unitBasis:config.unitBasis,
     tolerancePaise:500,baselineSource:'ACCOUNTING_CENTRAL',
     observationSources:config.sources,
     maxObservationAgeMinutes:Number(config.maxAge),
     recheckCriterion:'WITHIN_APPROVED_TOLERANCE',
     handoffMode:'DOCUMENTED_EXTERNAL',fallbackQueue:config.fallbackQueue
   }
 },b=>tasksApi.r7Publish(chosen,b));
 const upload=()=>{
   let parsed;
   try{parsed=JSON.parse(importText);}
   catch{setError('Paste a valid JSON array of genuine Accounting Central approved-price records.');return;}
   if(!Array.isArray(parsed)||!parsed.length){
     setError('The approved-price import must contain at least one real row.');return;
   }
   return cmd.run('baseline',{expectedRevision:0,rows:parsed},
     b=>tasksApi.r7Baseline(chosen,b));
 };
 const assign=()=>cmd.run('assign',{
   expectedRevision:0,versionId:chosen,
   assigneeId:assignment.assigneeId,reviewerId:assignment.reviewerId,
   sellerIds:assignment.sellerIds,dueAtUtc:iso(assignment.dueAt)
 },tasksApi.r7Assign);
 return <div className="r7-stack" data-testid="r7-manager">
   <Card size="small" title="Accounting Central approved ASP policy"
     extra={<Button size="small" onClick={refresh} loading={loading}>Refresh</Button>}>
     <div className="r7-stack">
       <Alert type="warning" showIcon message="An approved source sample is required"
         description="The repository has no authenticated Accounting Central connector. Import only externally approved prices with their exact effective dates, INR tax and unit basis, Accounting receipt and document hash."/>
       <label className="r7-field">DLY-003 canonical template version
         <Select showSearch optionFilterProp="label" value={chosen||undefined}
           placeholder="Select reviewed ASP version" onChange={setChosen}
           options={versions.map(x=>({
             value:x.id,label:x.name+' v'+x.version+' ('+x.status+')'
           }))}/>
       </label>
       {v&&<div className="r7-muted">{v.status} | {v.templateId}</div>}
       {v?.status==='DRAFT'&&<>
         <div className="r7-two">
           <label className="r7-field">Tax treatment
             <Select value={config.taxBasis||undefined}
               options={['INCLUSIVE','EXCLUSIVE'].map(x=>({value:x,label:x}))}
               onChange={v=>configField('taxBasis',v)}/></label>
           <label className="r7-field">Approved unit basis
             <Select value={config.unitBasis||undefined}
               options={['EACH','PACK'].map(x=>({value:x,label:x}))}
               onChange={v=>configField('unitBasis',v)}/></label>
           <label className="r7-field">Observed ASP sources
             <Select mode="multiple" value={config.sources}
               options={['BRAND_CENTRAL','RETAILOPS','VENDOR_CENTRAL']
                 .map(x=>({value:x,label:label(x)}))}
               onChange={v=>configField('sources',v)}/></label>
           <TextField name="Maximum source age in minutes" value={config.maxAge}
             type="number" onChange={v=>configField('maxAge',v)}/>
           <TextField name="Escalation fallback queue" value={config.fallbackQueue}
             onChange={v=>configField('fallbackQueue',v)}/>
         </div>
         <Button type="primary" onClick={publish} loading={cmd.busy}
           disabled={!v.readiness?.policyComplete||!config.taxBasis||!config.unitBasis||
             !config.sources.length||!config.maxAge||!config.fallbackQueue}>
           Publish reviewed ASP policy</Button>
       </>}
       {v?.status==='PUBLISHED'&&published&&<>
         <Alert type="info" showIcon message="INR five-rupee tolerance is inclusive"
           description={'Tax '+published.taxBasis+' | '+published.unitBasis+
             '. An imported price is an attributed approved snapshot, not a live API fact.'}/>
         <Typography.Title level={5}>Import approved price snapshots</Typography.Title>
         <TextField name="Accounting Central approved-price JSON rows" rows={7} maxLength={128000}
           value={importText} onChange={setImportText}
           placeholder='Paste genuine [{"sellerId":"...","marketplace":"...","catalogId":"...","asin":"...","price":"100.00","currency":"INR","taxBasis":"INCLUSIVE","unitBasis":"EACH","effectiveAtUtc":"...Z","approvedVersion":"...","accountingReceipt":"...","documentHash":"64-char SHA256"}] records'/>
         <Button onClick={upload} loading={cmd.busy} disabled={!importText.trim()}>
           Import immutable approved baseline rows</Button>
         <Typography.Title level={5}>Assign current, effective approved ASINs</Typography.Title>
         <div className="r7-two">
           <label className="r7-field">Assigned brand manager
             <Select showSearch optionFilterProp="label"
               value={assignment.assigneeId||undefined}
               options={people.filter(u=>u.canExecute&&
                 definition?.policy?.assignment?.assigneeIds?.includes(u.id))
                 .map(u=>({value:u.id,label:u.name}))}
               onChange={v=>assignField('assigneeId',v)}/></label>
           <label className="r7-field">Independent line manager
             <Select disabled value={assignment.reviewerId||undefined}
               options={people.filter(u=>u.canReview).map(u=>({value:u.id,label:u.name}))}/></label>
           <label className="r7-field">Seller scope
             <TaskSellerSelect onDenied={denied} aria-label="Assigned seller scope" mode="multiple" value={assignment.sellerIds}
               options={sellers.map(s=>({value:s.id,label:s.name+' ('+s.marketplace+')'}))}
               onChange={v=>assignField('sellerIds',v)}/></label>
           <TextField name="Assignment due date and time" type="datetime-local"
             value={assignment.dueAt} onChange={v=>assignField('dueAt',v)}/>
         </div>
         <Button type="primary" loading={cmd.busy}
           disabled={!assignment.assigneeId||!assignment.reviewerId||
             !assignment.sellerIds.length||!assignment.dueAt}
           onClick={assign}>Assign approved ASP portfolio</Button>
       </>}
     </div>
   </Card>
   {error&&<Alert type="error" message={error} showIcon/>}
   {cmd.error&&<Alert type="error" message={cmd.error} showIcon/>}
   <Card size="small" title="Existing ASP tasks">
     {tasks.length?tasks.map(t=><Button block key={t.id} onClick={()=>onOpen(t.id)}>
       {t.title} | {label(t.status)} | {t.id.slice(0,8)}</Button>):
       <Empty description="No assigned ASP reconciliations"/>}
   </Card>
 </div>;
}
function Workbench(props){
 return <TaskDetailEntry taskId={props.taskId} mode={props.mode} onBack={props.onBack} onDenied={props.denied} render={(onBack,onDenied)=><RawWorkbench {...props} onBack={onBack} denied={onDenied}/>}/>;
}
export function TaskDetailWork({taskId,mode,onBack,onDenied}){
 return <RawWorkbench taskId={taskId} mode={mode} onBack={onBack} denied={onDenied}/>;
}

export default function AspR7Page(){
 const tasksApi=useWorkflowApi();
 const {user,hasPermission}=useAuth();
 const [params,setParams]=useSearchParams(),navigate=useNavigate();
 const [mode,setMode]=useState(scopes.includes(params.get('mode'))?params.get('mode'):'employee');
 const [selected,setSelected]=useState(params.get('task')||'');
 const [state,setState]=useState('loading'),[error,setError]=useState(''),
   [tasks,setTasks]=useState([]),[loading,setLoading]=useState(false);
 const actorId=user?.Id||user?.id||user?._id;
 const denied=useCallback(()=>{setState('denied');setTasks([]);setSelected('');},[]);
 useEffect(()=>{
   if(!actorId)return undefined;
   let active=true;
   tasksApi.r7Status().then(r=>{if(active)setState(r.data?.enabled?'ready':'disabled');})
     .catch(e=>{if(active){setState([401,403].includes(e?.status)?'denied':'error');
       setError(e?.message||'Pricing status unavailable.');}});
   return()=>{active=false;};
 },[actorId]);
 const load=useCallback(async()=>{
   if(state!=='ready')return;
   setLoading(true);
   try{const res=await tasksApi.r7Tasks(mode);setTasks(res.data?.tasks||[]);setError('');}
   catch(e){if([401,403].includes(e?.status))denied();
     else setError(e?.message||'Unable to load ASP tasks.');}
   finally{setLoading(false);}
 },[state,mode,denied]);
 useEffect(()=>{if(mode!=='management')void load();},[load,mode]);
 const open=id=>{
   setSelected(id);const next=new URLSearchParams(params);
   next.set('task',id);setParams(next);
 };
 const back=()=>{
   setSelected('');const next=new URLSearchParams(params);
   next.delete('task');setParams(next);void load();
 };
 const switchMode=value=>{
   setMode(value);setSelected('');
   const next=new URLSearchParams(params);
   next.set('mode',value);next.delete('task');setParams(next);
 };
 if(state==='loading')return <div className="r7-panel"><Spin/></div>;
 if(state==='disabled')return <Alert type="info" showIcon
   message="Canonical ASP reconciliation is disabled"
   description="A reviewed Accounting Central price source and migration129 staging acceptance are required."/>;
 if(state==='denied')return <Alert type="error" showIcon message="Current pricing task access has been revoked"/>;
 if(state==='error')return <Alert type="error" showIcon message={error}/>;
 return <main className="r7-workspace">
   <div className="r7-heading">
     <div><span className="r7-muted">TASKS / DLY-003</span>
       <Typography.Title level={3}>ASP monitoring and price reconciliation</Typography.Title>
       <p className="r7-muted">Approved Accounting Central prices, dispute review and vendor correction rechecks</p>
     </div>
     <Button onClick={()=>navigate('/tasks/my-day')}>Back to Tasks</Button>
   </div>
   <div className="r7-buttons r7-modes">
     {scopes.filter(x=>x==='employee'||
       (x==='review'&&hasPermission('tasks_approve'))||
       (x==='management'&&hasPermission('tasks_manage'))).map(x=>
       <Button key={x} type={mode===x?'primary':'default'}
         onClick={()=>switchMode(x)}>
         {x==='employee'?'My ASP tasks':x==='review'?'Line-manager review':'Manage approved prices'}
       </Button>)}
   </div>
   {selected?<Workbench taskId={selected} mode={mode} onBack={back} denied={denied}/>:
     mode==='management'?<ManagerSetup onOpen={open} denied={denied}/>:
     <div className="r7-panel" data-testid="r7-task-list">
       <div className="r7-heading">
         <Typography.Title level={5}>{mode==='review'?'Submitted dispute sheets':'Assigned ASP comparisons'}</Typography.Title>
         <Button icon={<RefreshCw size={14}/>} onClick={load} loading={loading}>Refresh</Button>
       </div>
       {error&&<Alert type="error" showIcon message={error}/>}
       {loading?<Spin/>:tasks.length?tasks.map(t=><Card size="small" key={t.id}
         hoverable onClick={()=>open(t.id)}>
         <div className="r7-heading"><div><strong>{t.title}</strong>
           <div className="r7-muted">{t.id} | Due {local(t.dueAtUtc)}</div>
         </div>{status(t.status)}</div>
       </Card>):<Empty description="No ASP tasks in the authorized queue"/>}
     </div>}
   <div className="r7-muted"><Scale size={14}/> This workflow never updates a marketplace price automatically.</div>
 </main>;
}
