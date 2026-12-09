import {TaskDetailEntry} from '../components/TaskDetailModal';
import {useTaskDetail,useTaskDetailLock} from '../components/taskDetailContext';
import React,{useCallback,useEffect,useState} from 'react';
import {Alert,Button,Empty,Input,Select,Spin,Tag,Typography} from 'antd';
import {TaskTable as Table,TaskDrawer as Drawer,TaskCard as Card,TaskSellerSelect} from '../components/TaskWorkspaceUi';
import {useSearchParams,useNavigate} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import {useWorkflowApi} from '../components/workflowApiContext';
import './dfR9.css';
const {TextArea}=Input;
const modes=['employee','review','management'];
const newId=()=>globalThis.crypto?.randomUUID?.().replaceAll('-','').slice(0,24)||
  'r9'+Date.now()+Math.random().toString(36).slice(2);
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
     setError(e?.message||'PO operation failed. Check the source and revision.');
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
 const [versions,setVersions]=useState([]),[chosen,setChosen]=useState(''),
   [definition,setDefinition]=useState(null),[pinned,setPinned]=useState(null),
   [people,setPeople]=useState([]),[sellers,setSellers]=useState([]),
   [tasks,setTasks]=useState([]),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const [policy,setPolicy]=useState({timeZone:'',workdays:[],receiveWeekday:1,confirmWeekday:4,receiveCutoffLocal:'',confirmCutoffLocal:'',eligibleFcCodes:[],currency:'',accountsQueue:'',disputeQueue:'',allowPartialLines:null,allowPartialInvoices:null,priceTaxBasis:'',priceUnitBasis:''});
 const [assignment,setAssignment]=useState({assigneeId:'',
   reviewerId:'',sellerIds:[],dueAt:''});
 const refresh=useCallback(async()=>{
   setLoading(true);
   try{
     const [vs,optionsResponse,sellerResponse,assigned]=await Promise.all([
       tasksApi.canonicalVersions({limit:100}),
       tasksApi.canonicalOptions({limit:100}),
       tasksApi.taskSellerSeed(),tasksApi.r10Tasks('management')
     ]);
     setVersions((vs.data?.versions||[]).filter(x=>x.profileKey==='PO_LIFECYCLE'));
     setPeople(optionsResponse.data?.users||[]);
     const raw=sellerResponse.data?.sellers||sellerResponse.data?.items||
       sellerResponse.data||[];
     setSellers(Array.isArray(raw)?raw.map(x=>({
       id:x.Id||x.id,name:x.Name||x.name,
       marketplace:x.Marketplace||x.marketplace})):[]);
     setTasks(assigned.data?.tasks||[]);setError('');
   }catch(e){
     if([401,403].includes(e?.status))denied();
     else setError(e?.message||'PO management source unavailable.');
   }finally{setLoading(false);}
 },[denied]);
 useEffect(()=>{void refresh();},[refresh]);
 const v=versions.find(x=>x.id===chosen);
 useEffect(()=>{
   if(!v){setDefinition(null);setPinned(null);return undefined;}
   let alive=true;
   Promise.all([tasksApi.canonicalVersion(v.templateId,v.id),
     v.status==='PUBLISHED'?tasksApi.r10Policy(v.id):Promise.resolve(null)])
     .then(([def,p])=>{
       if(!alive)return;
       const definition=def.data?.definition||null;
       setDefinition(definition);setPinned(p?.data?.config||null);
       setAssignment(old=>({...old,
         assigneeId:'',sellerIds:[],
         reviewerId:definition?.policy?.review?.reviewerId||''}));
     }).catch(e=>{
       if(alive){if([401,403].includes(e?.status))denied();
         else setError(e?.message||'PO reviewed source template unavailable.');}
     });
   return()=>{alive=false;};
 },[v?.id,v?.status,denied]);
 const cmd=useCommand(async response=>{
   if(response?.id)onOpen(response.id);
   await refresh();
 },denied);
 const set=(key,value)=>setPolicy(old=>({...old,[key]:value}));
 const update=(key,value)=>setAssignment(old=>({...old,[key]:value}));
 const publish=()=>cmd.run('publish',{
   expectedRevision:v.revision,processing:policy
 },b=>tasksApi.r10Publish(chosen,b));
 const assign=()=>cmd.run('assign',{
   expectedRevision:0,versionId:chosen,
   assigneeId:assignment.assigneeId,reviewerId:assignment.reviewerId,
   sellerIds:assignment.sellerIds,dueAtUtc:iso(assignment.dueAt)
 },tasksApi.r10Assign);
 return <div className="r9-stack" data-testid="r10-manager">
   <Card size="small" title="Reviewed purchase order policy"
     extra={<Button onClick={refresh} loading={loading}>Refresh</Button>}>
     <div className="r9-stack">
       <Alert type="warning" showIcon message="Confirm the PO and Accounting source policy" description="Workbook checkpoints are Monday receipt and Thursday confirmation. Cutoffs, authorized FCs, price currency, partial processing and routing require approval. No external upload or invoice write is performed."/>
       <label className="r9-field">Reviewed canonical DLY-006 template version
         <Select showSearch optionFilterProp="label"
           placeholder="Select PO order template version"
           value={chosen||undefined} onChange={setChosen}
           options={versions.map(x=>({value:x.id,
             label:x.name+' v'+x.version+' ('+x.status+')'}))}/>
       </label>
       {v&&<div className="r9-muted">
         {display(v.status)} | Version {v.id} | External actions remain manual
       </div>}
       {v?.status==='DRAFT'&&<>
         <div className="r9-two">
           <Field label="Reviewed IANA timezone" value={policy.timeZone} onChange={x=>set('timeZone',x)}/>
           <Field label="Monday receipt cutoff HH:MM" value={policy.receiveCutoffLocal} onChange={x=>set('receiveCutoffLocal',x)}/>
           <Field label="Thursday confirmation cutoff HH:MM" value={policy.confirmCutoffLocal} onChange={x=>set('confirmCutoffLocal',x)}/>
           <label className="r9-field">Operational workdays<Select mode="multiple" value={policy.workdays} options={['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((label,value)=>({label,value}))} onChange={x=>set('workdays',x)}/></label>
           <label className="r9-field">Approved FC codes (e.g. ISK3)<Select mode="tags" value={policy.eligibleFcCodes} onChange={x=>set('eligibleFcCodes',x)}/></label>
           <label className="r9-field">Currency<Select value={policy.currency||undefined} options={options(['INR','USD','EUR','GBP'])} onChange={x=>set('currency',x)}/></label>
           <Field label="Approved price tax basis" value={policy.priceTaxBasis} onChange={x=>set('priceTaxBasis',x)}/>
           <Field label="Approved price unit basis" value={policy.priceUnitBasis} onChange={x=>set('priceUnitBasis',x)}/>
           <label className="r9-field">Partial invoicing<Select value={policy.allowPartialInvoices??undefined} options={[{value:true,label:'Allow partial invoices'},{value:false,label:'Require full remaining accepted quantity'}]} onChange={x=>set('allowPartialInvoices',x)}/></label>
           <Field label="Accounts routing queue" value={policy.accountsQueue} onChange={x=>set('accountsQueue',x)}/>
           <Field label="Dispute fallback queue (match canonical version)" value={policy.disputeQueue} onChange={x=>set('disputeQueue',x)}/>
           <label className="r9-field">Partial processing<Select value={policy.allowPartialLines??undefined} options={[{value:true,label:'Accept valid lines, report failures'},{value:false,label:'Reject invalid batch'}]} onChange={x=>set('allowPartialLines',x)}/></label>
         </div>
         <Button type="primary" loading={cmd.busy} onClick={publish} disabled={!v.readiness?.policyComplete||!policy.timeZone||!policy.workdays.includes(1)||!policy.workdays.includes(4)||!policy.receiveCutoffLocal||!policy.confirmCutoffLocal||!policy.eligibleFcCodes.length||!policy.currency||!policy.accountsQueue||!policy.disputeQueue||policy.allowPartialLines===null||policy.allowPartialInvoices===null||!policy.priceTaxBasis||!policy.priceUnitBasis}>Publish reviewed PO policy</Button>
       </>}
       {v?.status==='PUBLISHED'&&pinned&&<>
         <Alert type="info" showIcon message="Pinned PO operational policy" description={pinned.timeZone+' | FCs: '+pinned.eligibleFcCodes.join(', ')+' | Receipt '+pinned.receiveCutoffLocal+' | Confirm '+pinned.confirmCutoffLocal}/>
         <Typography.Title level={5}>Assign current seller and PO order scope</Typography.Title>
         <div className="r9-two">
           <label className="r9-field">Assigned brand manager
             <Select showSearch optionFilterProp="label"
               value={assignment.assigneeId||undefined}
               options={people.filter(x=>x.canExecute&&
                 definition?.policy?.assignment?.assigneeIds?.includes(x.id))
                 .map(x=>({value:x.id,label:x.name}))}
               onChange={x=>update('assigneeId',x)}/></label>
           <label className="r9-field">Independent reviewer
             <Select disabled value={assignment.reviewerId||undefined}
               options={people.filter(x=>x.canReview)
                 .map(x=>({value:x.id,label:x.name}))}/></label>
           <label className="r9-field">Assigned seller portfolios
             <TaskSellerSelect onDenied={denied} aria-label="Assigned seller scope" mode="multiple" value={assignment.sellerIds}
               options={sellers.map(x=>({value:x.id,
                 label:x.name+' ('+x.marketplace+')'}))}
               onChange={x=>update('sellerIds',x)}/></label>
           <Field label="Assignment review due date and time" type="datetime-local"
             value={assignment.dueAt} onChange={x=>update('dueAt',x)}/>
         </div>
         <Button type="primary" loading={cmd.busy}
           disabled={!assignment.assigneeId||!assignment.reviewerId||
             !assignment.sellerIds.length||!assignment.dueAt}
           onClick={assign}>Assign documented PO source work</Button>
       </>}
     </div>
   </Card>
   {error&&<Alert type="error" showIcon message={error}/>}
   {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}
   <Card size="small" title="Existing PO processing assignments">
     {tasks.length?tasks.map(t=><Button key={t.id} block
       onClick={()=>onOpen(t.id)}>
       {t.title} | {display(t.status)} | {t.id.slice(0,8)}
     </Button>):<Empty description="No PO assignments in this authorized scope"/>}
   </Card>
 </div>;
}

const milestones=['IMPORT_PREPARED','IMPORT_ACCEPTED','IMPORT_REJECTED','SELLER_ACCEPTED','PRICE_DISPUTED','PRICE_CORRECTED','QUANTITY_REINSTATED','EXTENSION_REQUESTED','EXTENSION_CONFIRMED','REOPEN_REQUESTED','REOPEN_CONFIRMED','CLOSE_REQUESTED','CLOSE_CONFIRMED','ACCOUNTS_HANDOFF_REQUESTED','ACCOUNTS_HANDOFF_ACCEPTED','INVOICE_RECORDED','EXCEPTION_RAISED','EXCEPTION_RESOLVED'];
const money=(minor,currency)=>new Intl.NumberFormat(undefined,{style:'currency',currency}).format(minor/100);
function LineEvidence({task,line,onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const [f,setF]=useState({kind:'',receipt:'',occurred:'',quantity:'',price:'',owner:'',due:'',nextAction:'',performedBy:''});
 const set=(k,v)=>setF(x=>({...x,[k]:v}));
 const cmd=useCommand(async()=>{await onDone();onClose();},denied);
 const [history,setHistory]=useState(null),[error,setError]=useState('');
 useEffect(()=>{let alive=true;tasksApi.r10Timeline(task.id,line.id).then(r=>{if(alive)setHistory(r.data);}).catch(e=>{if(alive){if([401,403].includes(e?.status))denied();else setError(e?.message||'Timeline unavailable');}});return()=>{alive=false;};},[task.id,line.id,denied]);
 const qty=['SELLER_ACCEPTED','INVOICE_RECORDED','QUANTITY_REINSTATED'].includes(f.kind);
 const price=['PRICE_CORRECTED','INVOICE_RECORDED'].includes(f.kind);
 const due=['EXTENSION_REQUESTED','EXTENSION_CONFIRMED','EXCEPTION_RAISED'].includes(f.kind);
 const send=()=>cmd.run('event',versioned(task,{evidence:{
   kind:f.kind,externalReceipt:f.receipt,occurredAtUtc:iso(f.occurred),performedBy:f.performedBy,
   ...(qty?{quantity:Number(f.quantity)}:{}),...(price?{unitMinor:Number(f.price),priceTaxBasis:line.priceTaxBasis,priceUnitBasis:line.priceUnitBasis}:{}),
   ...(f.kind==='EXCEPTION_RAISED'?{ownerId:f.owner,nextAction:f.nextAction}:{}),...(due?{dueAtUtc:iso(f.due)}:{})
 }}),body=>tasksApi.r10Event(task.id,line.id,body));
 return <Drawer locked={Boolean(cmd.busy||cmd.retry)} open width="min(96vw,640px)" title={'PO '+line.externalPoId+' / '+line.externalLineId} onClose={onClose}>
 <div className="r9-stack">
 <Alert type="info" showIcon message="Record actual external evidence" description="Recording a request is not external acceptance or confirmation. No invoice, upload, seller notification or vendor action is executed by RetailOps."/>
 <Typography.Text strong>Source timeline</Typography.Text>
 {error&&<Alert type="error" message={error}/>}
 {!history&&!error?<Spin/>:history?.events?.length?history.events.map((e,i)=><Card size="small" key={i}><strong>{display(e.kind)}</strong><div>{stamp(e.occurredAtUtc)} | Receipt: {e.externalReceipt}</div><div>Recorded by {e.actorId}{e.quantity!==undefined?' | Quantity '+e.quantity:''}{e.unitMinor!==undefined?' | Unit price '+money(e.unitMinor,line.currency):''}</div></Card>):<Empty description="No recorded milestones"/>}
 {task.status==='IN_PROGRESS'&&<>
 <label className="r9-field">Actual milestone<Select options={options(milestones)} value={f.kind||undefined} onChange={x=>set('kind',x)}/></label>
 <Field label="Responsible external person or party reference" value={f.performedBy} onChange={x=>set('performedBy',x)}/>
 <Field label="External receipt or attributable confirmation" value={f.receipt} onChange={x=>set('receipt',x)}/>
 <Field label="Actual event date and time" type="datetime-local" value={f.occurred} onChange={x=>set('occurred',x)}/>
 {qty&&<Field label={f.kind==='INVOICE_RECORDED'?'Quantity on this invoice':'Cumulative accepted / reinstated quantity'} type="number" value={f.quantity} onChange={x=>set('quantity',x)}/>}
 {price&&<Field label="Exact approved unit price in minor units (paise for INR)" type="number" value={f.price} onChange={x=>set('price',x)}/>}
 {due&&<Field label="Follow-up or requested close date and time" type="datetime-local" value={f.due} onChange={x=>set('due',x)}/>}
 {f.kind==='EXCEPTION_RAISED'&&<><Field label="Authorized follow-up owner ID" value={f.owner} onChange={x=>set('owner',x)}/><Field label="Next action" value={f.nextAction} onChange={x=>set('nextAction',x)}/></>}
 {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}
 <Button type="primary" loading={cmd.busy} disabled={!f.kind||!f.receipt||!f.occurred||!f.performedBy||(qty&&!f.quantity)||(price&&!f.price)||(due&&!f.due)||(f.kind==='EXCEPTION_RAISED'&&(!f.owner||!f.nextAction))} onClick={send}>{cmd.retry?'Retry exact command':'Record evidence'}</Button>
 </>}
 </div></Drawer>;
}

function FollowupBoard({task,followups,mode,batches,portfolio,lines,onDone,denied,readOnly=false}){
 const tasksApi=useWorkflowApi();
 const [form,setForm]=useState(null);
 const [error,setError]=useState('');
 const cmd=useCommand(async()=>{await onDone?.();setForm(null);},denied);
 const set=(key,value)=>setForm(old=>({...old,[key]:value}));
 const writable=!readOnly&&mode==='employee'&&task.status==='IN_PROGRESS';
 const begin=(kind,source={})=>setForm({action:'CREATE',kind,sellerId:'',marketplace:'',sourceAccountId:'',requestReference:'',asin:'',fcCode:'',quantity:'',ownerId:'',due:'',nextAction:'',externalReceipt:'',occurred:'',...source});
 const openEvent=f=>setForm({action:'EVENT',followupId:f.id,kind:'FOLLOW_UP',ownerId:f.ownerId||'',due:'',nextAction:'',externalReceipt:'',occurred:'',performedBy:'',lineId:''});
 const send=()=>{
   const f=form;
   let input;
   if(f.action==='CREATE'){
     input={kind:f.kind,sellerId:f.sellerId,marketplace:f.marketplace,ownerId:f.ownerId,dueAtUtc:iso(f.due),nextAction:f.nextAction,externalReceipt:f.externalReceipt,occurredAtUtc:iso(f.occurred),
       ...(f.kind==='MANUAL_PO'?{sourceAccountId:f.sourceAccountId,requestReference:f.requestReference,asin:f.asin,fcCode:f.fcCode,quantity:Number(f.quantity)}:{batchId:f.batchId,rowIndex:f.rowIndex})};
   }else{
     input={followupId:f.followupId,evidence:{kind:f.kind,externalReceipt:f.externalReceipt,occurredAtUtc:iso(f.occurred),performedBy:f.performedBy,
       ...(f.kind==='FOLLOW_UP'?{ownerId:f.ownerId,dueAtUtc:iso(f.due),nextAction:f.nextAction}:f.kind==='CONFIRMED_LINE'?{lineId:f.lineId}:{})}};
   }
   if(!f.externalReceipt||!f.occurred){setError('External receipt and event time required.');return;}
   setError('');return cmd.run('followup:'+f.action,versioned(task,{action:f.action,input}),b=>tasksApi.r10Followup(task.id,b));
 };
 const attach=f=>cmd.run('attach:'+f.id,versioned(task,{action:'ATTACH',input:{followupId:f.id}}),b=>tasksApi.r10Followup(task.id,b));
 return <Card title={readOnly?'Submitted request dispositions':'PO requests and unresolved import rows'} extra={writable?<Button onClick={()=>begin('MANUAL_PO')}>Record manual PO request</Button>:null}>
 <Alert showIcon type="info" message="A manual PO request is not a created PO. A failed row is not a successful upload."/>
 <Table size="small" rowKey="id" dataSource={followups||[]} scroll={{x:950}} pagination={{pageSize:10}} columns={[
 {title:'Request',render:(_,r)=><>{display(r.request.kind)}<div>{r.request.requestReference||r.request.batchId+' / row '+(r.request.rowIndex+1)}</div></>},
 {title:'Seller / ASIN',render:(_,r)=><>{r.request.sellerId}<div>{r.request.asin||'Failed import row'}</div></>},
 {title:'State',render:(_,r)=>badge(r.status)},
 {title:'Owner / due',render:(_,r)=><>{r.ownerId}<div>{stamp(r.dueAtUtc)}</div></>},
 {title:'Next action',dataIndex:'nextAction'},
 {title:'Evidence',render:(_,r)=><details><summary>{r.events?.length||0} follow-up events</summary>{(r.events||[]).map((e,i)=><p key={i}>{display(e.kind)} | {stamp(e.occurredAtUtc)} | {e.externalReceipt} | {e.performedBy}</p>)}</details>},
 ...(writable?[{title:'Action',render:(_,r)=>r.bound?(r.status==='OPEN'?<Button size="small" onClick={()=>openEvent(r)}>Record follow-up</Button>:null):<Button size="small" onClick={()=>attach(r)}>Attach to current task</Button>}]:[])
 ]}/>
 {writable&&batches?.map(b=>b.results.filter(x=>['REJECTED','CONFLICT_REQUIRES_REVIEW'].includes(x.result)).map(x=><div key={b.id+':'+x.index} className="r9-heading"><span>Batch {b.id.slice(0,8)} row {x.index+1}: {display(x.result)}</span><Button size="small" disabled={followups?.some(f=>f.request.batchId===b.id&&f.request.rowIndex===x.index&&f.bound)} onClick={()=>begin('IMPORT_ROW',{batchId:b.id,rowIndex:x.index,sellerId:x.sellerId,marketplace:x.marketplace})}>Assign follow-up</Button></div>))}
 {error&&<Alert type="error" message={error}/>}
 {cmd.error&&<Alert type="error" message={cmd.error}/>}
 {form&&<Drawer locked={Boolean(cmd.busy||cmd.retry)} open width="min(96vw,620px)" title="Record attributable PO request evidence" onClose={()=>setForm(null)}><div className="r9-stack">
 {form.action==='CREATE'&&form.kind==='MANUAL_PO'&&<>
 <label className="r9-field">Seller<Select value={form.sellerId||undefined} options={portfolio.map(p=>({label:p.Id,value:p.Id}))} onChange={id=>setForm(x=>({...x,sellerId:id,marketplace:portfolio.find(p=>p.Id===id)?.Marketplace||''}))}/></label>
 <Field label="Provider source account" value={form.sourceAccountId} onChange={x=>set('sourceAccountId',x)}/>
 <Field label="External or internal manual request reference" value={form.requestReference} onChange={x=>set('requestReference',x)}/>
 <Field label="Requested ASIN" value={form.asin} onChange={x=>set('asin',x)}/>
 <Field label="Approved FC code" value={form.fcCode} onChange={x=>set('fcCode',x)}/>
 <Field label="Explicit requested quantity (no automatic DRR calculation)" type="number" value={form.quantity} onChange={x=>set('quantity',x)}/>
 </>}
 {form.action==='EVENT'&&<>
 <label className="r9-field">Actual evidence type<Select value={form.kind} options={options(['FOLLOW_UP','CONFIRMED_LINE','WITHDRAWN_CONFIRMED'])} onChange={x=>set('kind',x)}/></label>
 <Field label="Responsible external party" value={form.performedBy} onChange={x=>set('performedBy',x)}/>
 {form.kind==='CONFIRMED_LINE'&&<label className="r9-field">Actual bound source line<Select value={form.lineId||undefined} options={lines.map(l=>({value:l.id,label:l.externalPoId+' / '+l.externalLineId}))} onChange={x=>set('lineId',x)}/></label>}
 </>}
 <Field label="Actual receipt or attributable reference" value={form.externalReceipt} onChange={x=>set('externalReceipt',x)}/>
 <Field label="Event time" type="datetime-local" value={form.occurred} onChange={x=>set('occurred',x)}/>
 {(form.action==='CREATE'||form.kind==='FOLLOW_UP')&&<><Field label="Authorized owner ID" value={form.ownerId} onChange={x=>set('ownerId',x)}/><Field label="Future follow-up" type="datetime-local" value={form.due} onChange={x=>set('due',x)}/><Field label="Next action" value={form.nextAction} onChange={x=>set('nextAction',x)}/></>}
 {cmd.error&&<Alert type="error" message={cmd.error}/>}
 <Button type="primary" loading={cmd.busy} onClick={send}>{cmd.retry?'Retry original command':'Record request evidence'}</Button>
 </div></Drawer>}
 </Card>;
}
function RawTaskBoard({id,mode,denied,onBack}){
 const tasksApi=useWorkflowApi();
 const [data,setData]=useState(null),[err,setErr]=useState(''),[page,setPage]=useState(1),[seller,setSeller]=useState(''),[line,setLine]=useState(null),[raw,setRaw]=useState(''),[importOpen,setImportOpen]=useState(false),[sealed,setSealed]=useState(null),[feedback,setFeedback]=useState('');
 const refresh=useCallback(async()=>{
   try{const r=await tasksApi.r10Task(id,{page,limit:50,...(seller?{sellerId:seller}:{})});setData(r.data);setErr('');
     if(mode==='review'&&['SUBMITTED','APPROVED'].includes(r.data.task.status)){const s=await tasksApi.r10Submission(id);setSealed(s.data);}else setSealed(null);
   }catch(e){if([401,403].includes(e?.status)){setData(null);setSealed(null);denied();}else setErr(e?.message||'PO workspace unavailable');}
 },[id,page,seller,mode,denied]);
 useEffect(()=>{setData(null);setSealed(null);void refresh();},[refresh]);
 const cmd=useCommand(async()=>{await refresh();},denied);
 if(!data)return err?<Alert type="error" message={err}/>:<Spin/>;
 const {task,lines,portfolio,pagination,batches,followups}=data;
 const action={ASSIGNED:'ACCEPT',ACCEPTED:'START',REWORK:'RESTART_REWORK',IN_PROGRESS:'SUBMIT'}[task.status];
 const send=()=>cmd.run('lifecycle',versioned(task,{action}),b=>tasksApi.r10Command(id,b));
 const doImport=async()=>{let entries;try{entries=JSON.parse(raw);if(!Array.isArray(entries))throw Error();}catch{setErr('Provide a JSON array of actual source PO lines.');return;}
   if(await cmd.run('import',versioned(task,{lines:entries}),b=>tasksApi.r10Import(id,b))){setImportOpen(false);setRaw('');}
 };
 const review=decision=>cmd.run('review:'+decision,versioned(task,{decision,submissionId:sealed.submission.id,feedback:feedback||null}),b=>tasksApi.r10Review(id,b));
 const cols=[{title:'PO / line',fixed:'left',width:170,render:(_,r)=><><strong>{r.externalPoId}</strong><div>{r.externalLineId}</div></>},{title:'Seller / ASIN / FC',width:180,render:(_,r)=><>{r.sellerId}<div>{r.asin} / {r.fcCode}</div></>},{title:'Ordered',dataIndex:'orderedQuantity',width:95},{title:'Accepted',width:95,render:(_,r)=>r.progress.acceptedQuantity},{title:'Invoiced',width:95,render:(_,r)=>r.progress.invoicedQuantity},{title:'Approved unit',width:130,render:(_,r)=>money(r.approvedUnitMinor,r.currency)},{title:'Receipt checkpoint',width:160,render:(_,r)=>badge(r.checkpoint.receive)},{title:'Thursday confirmation',width:160,render:(_,r)=>badge(r.confirmationCheckpoint||'NOT_RECORDED')},{title:'Close date',width:160,render:(_,r)=>stamp(r.poCloseAtUtc)},{title:'Disposition',width:180,render:(_,r)=><>{badge(r.progress.priceDisputeOpen?'PRICE_DISPUTED':r.progress.externalClosed?'CLOSED':r.progress.fullyInvoiced?(r.progress.acceptedQuantity===r.orderedQuantity?'INVOICED':'PARTIALLY_ACCEPTED_INVOICED'):r.progress.exceptionOpen?'EXCEPTION':r.progress.invoiceReady?'INVOICE_READY':'OPEN')}{r.progress.exceptionOpen&&<div>{r.progress.exceptionOwnerId} | {stamp(r.progress.nextFollowUpAtUtc)}</div>}</>},{title:'Evidence',fixed:'right',width:105,render:(_,r)=><Button size="small" onClick={()=>setLine(r)}>Timeline</Button>}];
 return <div className="r9-stack">
 <div className="r9-heading"><div><Button onClick={onBack}>Back</Button><Typography.Title level={4}>{task.title}</Typography.Title>{badge(task.status)} <Typography.Text type="secondary">Revision {task.revision}</Typography.Text></div><Button onClick={refresh}>Refresh</Button></div>
 <Alert showIcon type="info" message="Source-backed PO records" description="Accounting Central submission, seller acceptance, price correction and invoice handoff are recorded independently. Imported data and external confirmations are not independently certified."/>
 {err&&<Alert type="error" message={err}/>}
 {cmd.error&&<Alert type="error" message={cmd.error}/>}
 {mode==='employee'&&action&&<div className="r9-buttons"><Button type="primary" loading={cmd.busy} onClick={send}>{display(action)}</Button>{task.status==='IN_PROGRESS'&&<Button data-task-section="actions" onClick={()=>setImportOpen(true)}>Import source lines</Button>}</div>}
 {mode==='review'&&sealed?.complete&&<Card title="Exact immutable submitted snapshot">
 <Table size="small" rowKey="id" columns={cols.filter(c=>c.title!=='Evidence')} dataSource={sealed.rows} scroll={{x:1250}} pagination={{pageSize:25}}/>
 <FollowupBoard task={task} followups={sealed.followups} readOnly mode={mode} denied={denied}/>
 {task.status==='SUBMITTED'&&<><Field label="Review feedback (required for rework)" rows={3} value={feedback} onChange={setFeedback}/><div className="r9-buttons"><Button type="primary" loading={cmd.busy} onClick={()=>review('APPROVE_WORK')}>Approve work</Button><Button disabled={feedback.trim().length<8} loading={cmd.busy} onClick={()=>review('RETURN_REWORK')}>Return for rework</Button></div></>}
 </Card>}
 <Card data-task-section="items" title={'Current PO lines ('+pagination.total+')'} extra={<Select allowClear placeholder="Filter seller" style={{minWidth:130}} value={seller||undefined} onChange={v=>{setSeller(v||'');setPage(1);}} options={portfolio.map(s=>({label:s.Id,value:s.Id}))}/>}>
 <Table size="small" rowKey="id" dataSource={lines} columns={cols} scroll={{x:1450}} pagination={{current:page,pageSize:50,total:pagination.total,showSizeChanger:false,onChange:setPage}}/>
 </Card>
 <FollowupBoard task={task} followups={followups} mode={mode} batches={batches} portfolio={portfolio} lines={lines} onDone={refresh} denied={denied}/>
 <Card title="Import results"><Table size="small" rowKey="id" dataSource={batches} columns={[{title:'Batch',dataIndex:'id'},{title:'Recorded',render:(_,r)=>stamp(r.createdAtUtc)},{title:'Results',render:(_,r)=><div>{r.results.map(x=><div key={x.index}>Row {x.index+1}: {display(x.result)} {x.error||''}</div>)}</div>}]} pagination={{pageSize:5}}/></Card>
 {line&&<LineEvidence task={{...task,status:mode==='employee'?task.status:'READ_ONLY'}} line={line} onDone={refresh} onClose={()=>setLine(null)} denied={denied}/>}
 {importOpen&&<Drawer locked={Boolean(cmd.busy||cmd.retry)} open title="Prepare PO source line import" onClose={()=>setImportOpen(false)} width="min(96vw,650px)"><div className="r9-stack"><Alert type="warning" showIcon message="Only redacted real source metadata" description="Provide sellerId, marketplace, sourceAccountId, externalPoId, externalLineId, asin, fcCode, currency, orderedQuantity, approvedUnitMinor, approvedPriceRef, priceTaxBasis, priceUnitBasis, sourceObservedAtUtc, poCloseAtUtc, sourceReceipt and sourceBatchHash (SHA-256). Existing accepted quantities are never reset."/><Field label="Source records JSON" rows={14} maxLength={280000} value={raw} onChange={setRaw}/>{cmd.error&&<Alert type="error" message={cmd.error}/>}<Button type="primary" onClick={doImport} loading={cmd.busy}>Validate and register lines</Button></div></Drawer>}
 </div>;
}
function TaskBoard(props){
 return <TaskDetailEntry taskId={props.id} mode={props.mode} onBack={props.onBack} onDenied={props.denied} render={(onBack,onDenied)=><RawTaskBoard {...props} onBack={onBack} denied={onDenied}/>}/>;
}
export function TaskDetailWork({taskId,mode,onBack,onDenied,profileKey}){
 return <RawTaskBoard id={taskId} mode={mode} onBack={onBack} denied={onDenied}/>;
}

export default function PoR10Page(){
 const tasksApi=useWorkflowApi();
 const {user,hasPermission}=useAuth(),[params,setParams]=useSearchParams(),navigate=useNavigate();
 const mode=modes.includes(params.get('mode'))?params.get('mode'):'employee';
 const selected=params.get('task')||'';
 const [state,setState]=useState('loading'),[tasks,setTasks]=useState([]),[err,setErr]=useState(''),[page,setPage]=useState(1),[more,setMore]=useState(false);
 const actorId=user?.Id||user?.id||user?._id;
 const denied=useCallback(()=>{setState('denied');setTasks([]);},[]);
 useEffect(()=>{let alive=true;if(actorId)tasksApi.r10Status().then(r=>{if(alive)setState(r.data?.enabled?'ready':'disabled');}).catch(e=>{if(alive){setState([401,403].includes(e?.status)?'denied':'error');setErr(e?.message);}});return()=>{alive=false;};},[actorId]);
 const allowed=mode==='employee'||(mode==='review'&&hasPermission('tasks_approve'))||(mode==='management'&&hasPermission('tasks_manage'));
 const refresh=useCallback(async()=>{if(state!=='ready'||mode==='management'||!allowed)return;try{const r=await tasksApi.r10Tasks(mode,page,25);setTasks(r.data?.tasks||[]);setMore(!!r.data?.pagination?.hasMore);setErr('');}catch(e){if([401,403].includes(e?.status))denied();else setErr(e?.message);}},[state,mode,allowed,page,denied]);
 useEffect(()=>{void refresh();},[refresh]);
 const open=id=>setParams({mode,task:id});
 if(state==='loading')return <Spin/>;
 if(state==='disabled')return <Alert showIcon type="info" message="PO lifecycle is not enabled" description="Migration 132 and reviewed source and Accounts policies are required."/>;
 if(state==='denied'||!allowed)return <Alert showIcon type="error" message="PO access unavailable or revoked"/>;
 if(state==='error')return <Alert type="error" message={err}/>;
 return <main className="r9-workspace"><div className="r9-heading"><div><Typography.Text type="secondary">TASKS / DLY-006</Typography.Text><Typography.Title level={3}>Purchase order lifecycle</Typography.Title></div><Button onClick={()=>navigate('/tasks/my-day')}>Back to Tasks</Button></div>
 <div className="r9-buttons">{modes.filter(x=>x==='employee'||(x==='review'&&hasPermission('tasks_approve'))||(x==='management'&&hasPermission('tasks_manage'))).map(x=><Button key={x} type={x===mode?'primary':'default'} onClick={()=>{setPage(1);setParams({mode:x});}}>{display(x)}</Button>)}</div>
 {selected?<TaskBoard key={selected+mode} id={selected} mode={mode} denied={denied} onBack={()=>{setParams({mode});void refresh();}}/>:mode==='management'?<ManagerSetup onOpen={open} denied={denied}/>:<Card title="Assigned purchase order work" extra={<Button onClick={refresh}>Refresh</Button>}>{err&&<Alert type="error" message={err}/>}<Table rowKey="id" size="small" dataSource={tasks} pagination={false} columns={[{title:'Assignment',dataIndex:'title'},{title:'Status',render:(_,r)=>badge(r.status)},{title:'Due',render:(_,r)=>stamp(r.dueAtUtc)},{title:'Open',render:(_,r)=><Button onClick={()=>open(r.id)}>Open</Button>}]}/><div className="r9-buttons"><Button disabled={page===1} onClick={()=>setPage(p=>p-1)}>Previous</Button><span>Page {page}</span><Button disabled={!more} onClick={()=>setPage(p=>p+1)}>Next</Button></div></Card>}
 </main>;
}
