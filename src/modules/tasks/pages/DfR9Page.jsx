import {TaskDetailEntry} from '../components/TaskDetailModal';
import {useTaskDetail,useTaskDetailLock} from '../components/taskDetailContext';
import React,{useCallback,useEffect,useState} from 'react';
import {Alert,Button,Checkbox,Empty,Input,Select,Spin,Tag,Typography} from 'antd';
import {TaskTable as Table,TaskDrawer as Drawer,TaskCard as Card,TaskSellerSelect} from '../components/TaskWorkspaceUi';
import {useSearchParams,useNavigate} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import {ArrowLeft,RefreshCw,Truck,ClipboardCheck,PackageCheck} from 'lucide-react';
import {useWorkflowApi} from '../components/workflowApiContext';
import './dfR9.css';
const {TextArea}=Input;
const modes=['employee','review','management'];
const sourceProvenances=['MANUAL_PORTAL','EXTERNAL_FILE',
  'WAREHOUSE_ATTESTATION','CARRIER_RECEIPT'];
const stageDefinitions=[
 ['INVOICE_RECORDED','Invoice recorded','invoice',null],
 ['PRINT_CONFIRMED','Printing confirmed','print','label'],
 ['PACKED_CONFIRMED','Packing confirmed','pack','print'],
 ['RTD_RECORDED','Ready-to-dispatch recorded','rtd','pack'],
 ['MANIFEST_ASSOCIATED','Associate external manifest','manifest','rtd'],
 ['PICKUP_READY_RECORDED','Pickup ready confirmed','pickup','manifest'],
 ['DISPATCH_RECORDED','Carrier dispatch recorded','dispatch','manifest'],
 ['EXCEPTION_RECORDED','Record unresolved exception',null,null],
 ['EXCEPTION_CLEARED','Clear previously recorded exception',null,null]
];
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
     setError(e?.message||'DF operation failed. Check the source and revision.');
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
function SourceImport({task,onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const [raw,setRaw]=useState(''),[error,setError]=useState('');
 const command=useCommand(async()=>{await onDone();onClose();},denied);
 const submit=()=>{
   let rows;
   try{rows=JSON.parse(raw);}
   catch{setError('Provide a valid array of actual source shipment records.');return;}
   if(!Array.isArray(rows)||!rows.length||rows.length>200){
     setError('Provide 1 to 200 actual shipment source records.');return;
   }
   return command.run('import',versioned(task,{orders:rows}),
     payload=>tasksApi.r9Import(task.id,payload));
 };
 return <Drawer locked={Boolean(command.busy||command.retry)} open onClose={onClose} width="min(96vw,640px)"
   title="Import external DF order and shipment source records" destroyOnHidden>
   <div className="r9-stack" data-testid="r9-source-import">
     <Alert showIcon type="warning" message="Source records only, never shipping label files"
       description="Use approved, redacted order/shipment metadata. Do not include customer names, addresses, phone numbers, label PDFs, private ZPL or bank details. New records require an external source account, timestamps, carrier and receipt. Vendor Central fallback requires a real cause plus printer and QZ Tray readiness."/>
     <Typography.Text type="secondary">
       JSON array, 1 to 200 rows. The server deduplicates exact seller, marketplace,
       source account, order ID and shipment ID. Existing order identities are reused without inventing new fulfilment.
     </Typography.Text>
     <Field label="Real source order metadata JSON" rows={13} maxLength={280000}
       value={raw} onChange={v=>{setRaw(v);setError('');}}
       placeholder='Each record requires sellerId, marketplace, sourceAccountId, externalOrderId, shipmentId, warehouseId, carrier, sourcePath, fallbackReason, printerReady, qzTrayReady, observedAtUtc, sourceReceipt, processingDueAtUtc and sourceProvenance. No sample orders are generated.'/>
     {error&&<Alert showIcon type="error" message={error}/>}
     {command.error&&<Alert showIcon type="error" message={command.error}/>}
     <Button type="primary" block loading={command.busy} disabled={!raw.trim()}
       onClick={submit}>{command.retry?'Retry original import command':
         'Admit and pin exact source shipments'}</Button>
   </div>
 </Drawer>;
}
function Timeline({task,item,onClose,denied}){
 const tasksApi=useWorkflowApi();
 const [timeline,setTimeline]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 const refresh=useCallback(async()=>{
   setLoading(true);
   try{const r=await tasksApi.r9Timeline(task.id,item.id);
     setTimeline(r.data);setError('');
   }catch(e){if([401,403].includes(e?.status))denied();
     else setError(e?.message||'DF shipment event history unavailable.');}
   finally{setLoading(false);}
 },[task.id,item.id,denied]);
 useEffect(()=>{void refresh();},[refresh]);
 return <Drawer open width="min(96vw,600px)" onClose={onClose} destroyOnHidden
   title="Exact shipment evidence history">
   <section className="r9-stack" data-testid="r9-order-timeline">
     {error&&<Alert type="error" showIcon message={error}/>}
     {loading&&!timeline?<Spin/>:timeline&&<>
       <strong>{timeline.order.externalOrderId} / {timeline.order.shipmentId}</strong>
       <div className="r9-muted">{timeline.order.sourcePath} | {timeline.order.warehouseId} | {timeline.order.carrier}</div>
       <Alert type="info" showIcon
         message="Every source action is recorded, not performed by RetailOps"
         description="A downloaded label, printed slip, packed shipment, RTD and dispatch each require their own evidence. Carrier delivery is never inferred."/>
       <div>{badge(timeline.progress.state)}</div>
       {timeline.events.length?timeline.events.map(e=><div key={e.id} className="r9-event">
         <div className="r9-heading"><strong>{display(e.eventType)}</strong>
           {badge(e.cutoffClassification||e.sourceProvenance)}</div>
         <p>{e.note}</p>
         <div className="r9-muted">Occurred: {stamp(e.occurredAtUtc)} | Recorded: {stamp(e.recordedAtUtc)}</div>
         <div className="r9-muted">Performed by {e.performedBy} ({e.staffKind});
           recorded by {e.actorId}</div>
         <div className="r9-muted">Receipt: {e.externalReceipt||'No external receipt'}</div>
         {e.nextAction&&<div className="r9-muted">
           Follow-up {e.nextAction}, due {stamp(e.nextFollowUpAtUtc)}</div>}
       </div>):<Empty description="No physical stage evidence recorded yet"/>}
     </>}
   </section>
 </Drawer>;
}

function StageDrawer({task,item,config,manifests,onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const [form,setForm]=useState({eventType:'',occurredAt:'',sourceProvenance:'',
   externalReceipt:'',staffKind:'EMPLOYEE',performedBy:'',manifestId:'',
   note:'',nextAction:'',nextFollowUp:''});
 const command=useCommand(async()=>{await onDone();onClose();},denied);
 const set=(key,value)=>setForm(x=>({...x,[key]:value}));
 const eligible=stageDefinitions.filter(([key,,done,dependency])=>{
   if(key==='EXCEPTION_RECORDED')return true;
   if(key==='EXCEPTION_CLEARED')return item.exceptionOpen===true;
   return !item.stages?.[done]&&(!dependency||item.stages?.[dependency]);
 });
 const chosenManifest=(manifests||[]).filter(m=>
   m.sellerId===item.sellerId&&m.warehouseId===item.warehouseId&&
   m.carrier===item.carrier&&m.state!=='CLOSED');
 const physical=['PRINT_CONFIRMED','PACKED_CONFIRMED',
   'PICKUP_READY_RECORDED','DISPATCH_RECORDED'].includes(form.eventType);
 const exception=form.eventType==='EXCEPTION_RECORDED';
 const receiptNeeded=physical||['INVOICE_RECORDED','RTD_RECORDED',
   'MANIFEST_ASSOCIATED','EXCEPTION_CLEARED'].includes(form.eventType);
 const send=()=>command.run('stage',versioned(task,{
   evidence:{
     orderId:item.id,eventType:form.eventType,
     occurredAtUtc:iso(form.occurredAt),
     sourceProvenance:form.sourceProvenance,
     ...(form.externalReceipt?{externalReceipt:form.externalReceipt}:{}),
     staffKind:form.staffKind,performedBy:form.performedBy,
     ...(form.manifestId?{manifestId:form.manifestId}:{}),
     note:form.note,
     ...(exception?{nextAction:form.nextAction,
       nextFollowUpAtUtc:iso(form.nextFollowUp)}:{})
   }
 }),body=>tasksApi.r9Stage(task.id,body));
 return <Drawer locked={Boolean(command.busy||command.retry)} open destroyOnHidden width="min(96vw,570px)"
   title="Attribute one actual shipment milestone" onClose={onClose}>
   <div className="r9-stack" data-testid="r9-stage-form">
     <strong>{item.externalOrderId} / {item.shipmentId}</strong>
     <Alert showIcon type="warning"
       message="Never advance a physical stage from a downloaded document alone"
       description="Invoice and label receipts, printing acknowledgments, warehouse packing, RTD, manifest association, pickup readiness and carrier dispatch are separate source events."/>
     <label className="r9-field">Actual recorded milestone
       <Select placeholder="Select a stage supported by earlier evidence"
         value={form.eventType||undefined} options={eligible.map(([value,label])=>({value,label}))}
         onChange={v=>set('eventType',v)}/></label>
     <label className="r9-field">Evidence provenance
       <Select value={form.sourceProvenance||undefined}
         options={options(config.sourceProvenances||sourceProvenances)}
         onChange={v=>set('sourceProvenance',v)}/></label>
     <div className="r9-two">
       <label className="r9-field">Action performed by role
         <Select value={form.staffKind} onChange={v=>set('staffKind',v)}
           options={options(['EMPLOYEE','WAREHOUSE','SELLER','CARRIER'])}/></label>
       <Field label="Person / warehouse / carrier reference" value={form.performedBy}
         onChange={v=>set('performedBy',v)}/>
     </div>
     <Field label="External event timestamp" type="datetime-local"
       value={form.occurredAt} onChange={v=>set('occurredAt',v)}/>
     <Field label="External source confirmation or receipt" value={form.externalReceipt}
       onChange={v=>set('externalReceipt',v)}/>
     {form.eventType==='MANIFEST_ASSOCIATED'&&
       <label className="r9-field">Existing exact manifest identity
         <Select placeholder="Choose an externally recorded manifest"
           value={form.manifestId||undefined}
           options={chosenManifest.map(m=>({value:m.id,
             label:m.externalManifestId+' / '+m.warehouseId}))}
           onChange={v=>set('manifestId',v)}/>
       </label>}
     <Field label="What happened and which evidence confirms it?"
       rows={3} value={form.note} onChange={v=>set('note',v)}/>
     {exception&&<>
       <Field label="Accountable unresolved next action" rows={2} value={form.nextAction}
         onChange={v=>set('nextAction',v)}/>
       <Field label="Future exception follow-up" type="datetime-local"
         value={form.nextFollowUp} onChange={v=>set('nextFollowUp',v)}/>
     </>}
     {command.error&&<Alert type="error" showIcon message={command.error}/>}
     <Button block type="primary" loading={command.busy}
       disabled={!form.eventType||!form.sourceProvenance||!form.performedBy||
         !form.occurredAt||form.note.trim().length<8||
         (receiptNeeded&&!form.externalReceipt)||
         (form.eventType==='MANIFEST_ASSOCIATED'&&!form.manifestId)||
         (exception&&(!form.nextAction||!form.nextFollowUp))}
       onClick={send}>
       {command.retry?'Retry identical source event':'Record externally evidenced milestone'}
     </Button>
   </div>
 </Drawer>;
}
function ManifestDrawer({task,items,onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const [f,setF]=useState({sellerId:'',sourceAccountId:'',warehouseId:'',
   carrier:'',externalManifestId:'',method:'MANUAL_SCAN',
   externalReceipt:'',recordedAt:''});
 const set=(key,value)=>setF(x=>({...x,[key]:value}));
 const cmd=useCommand(async()=>{await onDone();onClose();},denied);
 const matches=items.filter(x=>x.sellerId===f.sellerId);
 const first=matches[0];
 const send=()=>cmd.run('manifest',versioned(task,{manifest:{
   sellerId:f.sellerId,marketplace:first?.marketplace,
   sourceAccountId:f.sourceAccountId,warehouseId:f.warehouseId,
   carrier:f.carrier,externalManifestId:f.externalManifestId,
   method:f.method,externalReceipt:f.externalReceipt,
   recordedAtUtc:iso(f.recordedAt)
 }}),body=>tasksApi.r9Manifest(task.id,body));
 return <Drawer locked={Boolean(cmd.busy||cmd.retry)} open width="min(96vw,560px)" onClose={onClose}
   destroyOnHidden title="Record one externally created DF manifest">
   <div className="r9-stack" data-testid="r9-manifest-form">
     <Alert showIcon type="warning" message="Manual scan and bulk selection are alternatives"
       description="This records a real manifest receipt from the portal. It does not create a manifest on Brand Central or Vendor Central. Closure will be blocked until every associated order has a separate dispatch receipt."/>
     <label className="r9-field">Current assigned seller
       <Select value={f.sellerId||undefined}
         options={[...new Map(items.map(x=>[x.sellerId,x])).values()]
           .map(x=>({value:x.sellerId,label:x.sellerId+' / '+x.marketplace}))}
         onChange={v=>set('sellerId',v)}/></label>
     <div className="r9-muted">
       Source account, warehouse and carrier must exactly match a current shipment.
     </div>
     <Field label="Source account" value={f.sourceAccountId}
       onChange={v=>set('sourceAccountId',v)}/>
     <Field label="Warehouse reference" value={f.warehouseId}
       onChange={v=>set('warehouseId',v)}/>
     <Field label="Carrier reference" value={f.carrier}
       onChange={v=>set('carrier',v)}/>
     <Field label="External manifest ID" value={f.externalManifestId}
       onChange={v=>set('externalManifestId',v)}/>
     <label className="r9-field">Approved manifest creation method
       <Select value={f.method} options={[
         {value:'MANUAL_SCAN',label:'Manual shipment scan'},
         {value:'BULK_SELECTION',label:'Bulk portal selection'}]}
         onChange={v=>set('method',v)}/></label>
     <Field label="External manifest receipt" value={f.externalReceipt}
       onChange={v=>set('externalReceipt',v)}/>
     <Field label="Manifest created at" type="datetime-local"
       value={f.recordedAt} onChange={v=>set('recordedAt',v)}/>
     {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}
     <Button type="primary" block loading={cmd.busy}
       disabled={!first||!f.sourceAccountId||!f.warehouseId||!f.carrier||
         !f.externalManifestId||!f.externalReceipt||!f.recordedAt}
       onClick={send}>Record existing external manifest</Button>
   </div>
 </Drawer>;
}
function ManifestClosure({task,manifest,onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const [f,setF]=useState({externalReceipt:'',occurredAt:'',note:''});
 const cmd=useCommand(async()=>{await onDone();onClose();},denied);
 const send=()=>cmd.run('manifestClose',versioned(task,{
   externalReceipt:f.externalReceipt,occurredAtUtc:iso(f.occurredAt),note:f.note
 }),body=>tasksApi.r9CloseManifest(task.id,manifest.id,body));
 return <Drawer locked={Boolean(cmd.busy||cmd.retry)} open width="min(96vw,510px)" destroyOnHidden onClose={onClose}
   title="External manifest closure after dispatch">
   <div className="r9-stack" data-testid="r9-manifest-closure">
     <strong>{manifest.externalManifestId}</strong>
     <Alert showIcon type="warning" message="Manifest closure cannot establish delivery"
       description="All shipments associated with this manifest must first have independently recorded carrier dispatch evidence. No manifest is closed through the marketplace API by this request."/>
     <Field label="External closure confirmation receipt" value={f.externalReceipt}
       onChange={v=>setF(x=>({...x,externalReceipt:v}))}/>
     <Field label="Manifest closed in external portal at" type="datetime-local"
       value={f.occurredAt} onChange={v=>setF(x=>({...x,occurredAt:v}))}/>
     <Field label="Closure note and carrier evidence" rows={3} value={f.note}
       onChange={v=>setF(x=>({...x,note:v}))}/>
     {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}
     <Button type="primary" block loading={cmd.busy}
       disabled={!f.externalReceipt||!f.occurredAt||f.note.trim().length<12}
       onClick={send}>Record manifested closure, never delivery</Button>
   </div>
 </Drawer>;
}

function LabelBatchDrawer({task,items,config,onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const [batchRef,setBatchRef]=useState(''),[recordedAt,setRecordedAt]=useState(''),
   [selected,setSelected]=useState([]),[values,setValues]=useState({});
 const cmd=useCommand(async()=>{await onDone();onClose();},denied);
 const eligible=items.filter(o=>o.stages?.invoice&&!o.stages?.label);
 const chosen=eligible.filter(o=>selected.includes(o.id));
 const max=Math.min(50,config.maxLabelsPerBatch||50);
 const same=chosen.length<=1||chosen.every(o=>o.sellerId===chosen[0].sellerId&&
   o.sourceAccountId===chosen[0].sourceAccountId&&
   o.warehouseId===chosen[0].warehouseId&&
   o.sourcePath===chosen[0].sourcePath);
 const set=(orderId,key,value)=>setValues(m=>({
   ...m,[orderId]:{...m[orderId],[key]:value}
 }));
 const valid=chosen.length>0&&chosen.length<=max&&same&&
   chosen.every(o=>{
     const v=values[o.id]||{};
     return !!v.outcome&&!!v.occurredAt&&(v.note||'').trim().length>=8&&
       (v.outcome==='SUCCEEDED'?(v.receipt||'').trim().length>=4:
         !!v.failureCode&&(v.nextAction||'').trim().length>=8&&!!v.nextFollowUp);
   });
 const submit=()=>cmd.run('labelBatch',versioned(task,{batch:{
   batchReference:batchRef,sourcePath:chosen[0].sourcePath,
   recordedAtUtc:iso(recordedAt),
   items:chosen.map(o=>{
     const v=values[o.id];
     return {orderId:o.id,outcome:v.outcome,
       occurredAtUtc:iso(v.occurredAt),
       note:v.note,
       ...(v.outcome==='SUCCEEDED'?{receipt:v.receipt}:{
         failureCode:v.failureCode,nextAction:v.nextAction,
         nextFollowUpAtUtc:iso(v.nextFollowUp)
       })}
   })
 }}),body=>tasksApi.r9LabelBatch(task.id,body));
 return <Drawer locked={Boolean(cmd.busy||cmd.retry)} open onClose={onClose} width="min(96vw,780px)"
   title="Record actual label download results (maximum 50)" destroyOnHidden>
   <div className="r9-stack" data-testid="r9-label-batch">
     <Alert type="warning" showIcon
       message="A successful download is not a print, packing or dispatch confirmation"
       description={'Approved maximum '+max+
         ' orders per batch. A batch may contain successful and failed download results; every failed order needs a documented owner next action and follow-up. The download cutoff is '+
         config.downloadCutoffLocal+' '+config.timeZone+' on reviewed workdays.'}/>
     <div className="r9-two">
       <Field label="External label batch reference" value={batchRef}
         onChange={setBatchRef}/>
       <Field label="Batch recorded at" type="datetime-local"
         value={recordedAt} onChange={setRecordedAt}/>
     </div>
     <Typography.Text type="secondary">
       Choose actual invoice-backed shipments. This form does not generate,
       download, print, upload or convert shipping labels.
     </Typography.Text>
     <div className="r9-stack">
       {eligible.length?eligible.map(o=><Checkbox key={o.id}
         checked={selected.includes(o.id)}
         disabled={!selected.includes(o.id)&&selected.length>=max}
         onChange={e=>setSelected(prev=>e.target.checked?
           [...prev,o.id]:prev.filter(x=>x!==o.id))}>
         {o.externalOrderId} / {o.shipmentId} | {o.sellerId} | {display(o.sourcePath)}
       </Checkbox>):<Empty description="No invoice-backed orders eligible for label recording"/>}
     </div>
     {selected.length>0&&!same&&<Alert type="error" showIcon
       message="Do not combine different sellers, source accounts, warehouses or source paths in one label batch"/>}
     {chosen.map(o=>{
       const v=values[o.id]||{};
       return <Card size="small" key={o.id}
         title={o.externalOrderId+' / '+o.shipmentId} data-testid={'r9-label-'+o.id}>
         <div className="r9-stack">
           <label className="r9-field">Actual external download outcome
             <Select value={v.outcome||undefined}
               options={[{value:'SUCCEEDED',label:'Downloaded with external receipt'},
                 {value:'FAILED',label:'External download failed'}]}
               onChange={x=>set(o.id,'outcome',x)}/></label>
           <Field label="Source outcome timestamp" type="datetime-local"
             value={v.occurredAt||''} onChange={x=>set(o.id,'occurredAt',x)}/>
           <Field label="Per-order source outcome notes" value={v.note||''}
             onChange={x=>set(o.id,'note',x)}/>
           {v.outcome==='SUCCEEDED'&&<Field label="Actual label-download receipt"
             value={v.receipt||''} onChange={x=>set(o.id,'receipt',x)}/>}
           {v.outcome==='FAILED'&&<>
             <Field label="Failure reason/code" value={v.failureCode||''}
               onChange={x=>set(o.id,'failureCode',x)}/>
             <Field label="Employee next action" value={v.nextAction||''}
               onChange={x=>set(o.id,'nextAction',x)}/>
             <Field label="Future follow-up for failed order" type="datetime-local"
               value={v.nextFollowUp||''}
               onChange={x=>set(o.id,'nextFollowUp',x)}/>
           </>}
         </div>
       </Card>;
     })}
     {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}
     <Button type="primary" block onClick={submit} loading={cmd.busy}
       disabled={!batchRef||!recordedAt||!valid}>
       {cmd.retry?'Retry same source batch record':
         'Record '+chosen.length+' per-order label outcomes'}
     </Button>
   </div>
 </Drawer>;
}
function BatchDetailsDrawer({task,batch,onClose,denied}){
 const tasksApi=useWorkflowApi();
 const [details,setDetails]=useState(null),[loading,setLoading]=useState(true),
   [error,setError]=useState('');
 useEffect(()=>{
   let alive=true;
   tasksApi.r9BatchDetails(task.id,batch.id).then(r=>{
     if(alive)setDetails(r.data);
   }).catch(e=>{if(alive){setError(e?.message||'Label result details unavailable.');
     if([401,403].includes(e?.status))denied();}})
     .finally(()=>{if(alive)setLoading(false);});
   return()=>{alive=false;};
 },[task.id,batch.id,denied]);
 return <Drawer open destroyOnHidden width="min(96vw,650px)"
   title="Per-shipment external label batch outcomes" onClose={onClose}>
   <div className="r9-stack">
     {error&&<Alert type="error" showIcon message={error}/>}
     {loading?<Spin/>:details&&<>
       <strong>{details.batch.batchReference}</strong>
       <div className="r9-metrics">
         {[
           ['Attempted',details.batch.attempted],
           ['Succeeded',details.batch.succeeded],
           ['Failed',details.batch.failed],
           ['Source integrated?',details.sourceIntegrated?'Yes':'No']
         ].map(([label,value])=><div key={label}>
           <strong>{value}</strong><span>{label}</span></div>)}
       </div>
       {details.results.map(x=><div className="r9-event" key={x.id}>
         <div className="r9-heading"><strong>{x.externalOrderId} / {x.shipmentId}</strong>
           {badge(x.outcome)}</div>
         <div className="r9-muted">{x.note}</div>
         <div className="r9-muted">{x.outcome==='FAILED'?
           'Failed: '+x.failureCode:'Downloaded: '+x.receipt}</div>
         {x.cutoff&&badge(x.cutoff)}
       </div>)}
     </>}
   </div>
 </Drawer>;
}

function RawTaskFrame({taskId,mode,onBack,denied}){
 const tasksApi=useWorkflowApi();
 const [data,setData]=useState(null),[loading,setLoading]=useState(true),
   [error,setError]=useState(''),[page,setPage]=useState(1),[seller,setSeller]=useState(''),
   [importing,setImporting]=useState(false),[stageItem,setStageItem]=useState(null),
   [timeline,setTimeline]=useState(null),[batch,setBatch]=useState(false),
   [batchHistory,setBatchHistory]=useState(null),[manifest,setManifest]=useState(false),
   [closeManifest,setCloseManifest]=useState(null),[sealed,setSealed]=useState(null),
   [sealedError,setSealedError]=useState(''),[reviewNote,setReviewNote]=useState('');
 const reload=useCallback(async()=>{
   setLoading(true);
   try{
     const r=await tasksApi.r9Task(taskId,{page,limit:50,sellerId:seller});
     setData(r.data);setError('');
   }catch(e){
     if([401,403].includes(e?.status))denied();
     else setError(e?.message||'DF order processing is not available.');
   }finally{setLoading(false);}
 },[taskId,page,seller,denied]);
 useEffect(()=>{void reload();},[reload]);
 const task=data?.task;
 const active=mode==='employee'&&task?.status==='IN_PROGRESS';
 const approved=mode==='employee'&&task?.status==='APPROVED';
 const canReview=mode==='review'&&task?.status==='SUBMITTED'&&data?.submitted;
 useEffect(()=>{
   if(!canReview){setSealed(null);return undefined;}
   let alive=true;setSealedError('');
   tasksApi.r9Submission(taskId).then(r=>{
     if(!alive)return;
     if(!r.data?.complete||r.data?.submission?.id!==data?.submitted?.id)
       throw new Error('The exact DF submission is missing or has changed.');
     setSealed(r.data);
   }).catch(e=>{
     if(!alive)return;
     setSealed(null);setSealedError(e?.message||'Sealed DF review unavailable.');
     if([401,403].includes(e?.status))denied();
   });
   return()=>{alive=false;};
 },[canReview,taskId,data?.submitted?.id,denied]);
 const cmd=useCommand(reload,denied);
 const changeStatus=action=>cmd.run('task:'+action,versioned(task,{action}),
   payload=>tasksApi.r9Command(taskId,payload));
 const review=decision=>cmd.run('review:'+decision,versioned(task,{
   submissionId:sealed.submission.id,decision,feedback:reviewNote.trim()||null
 }),payload=>tasksApi.r9Review(taskId,payload));
 const grid=[
   {title:'Order / shipment',key:'identity',width:220,fixed:'left',
     render:(_,o)=><div><strong>{o.externalOrderId}</strong>
       <div className="r9-muted">Shipment {o.shipmentId}</div>
       <div className="r9-muted">Seller {o.sellerId}</div></div>},
   {title:'Source',dataIndex:'sourcePath',width:150,render:badge},
   {title:'Warehouse / carrier',key:'provider',width:190,
     render:(_,o)=><div>{o.warehouseId}<div className="r9-muted">{o.carrier}</div></div>},
   {title:'Processing due',dataIndex:'processingDueAtUtc',width:190,render:stamp},
   {title:'Progress',key:'progress',width:335,render:(_,o)=><div className="r9-stage-flags">
     {[
       ['Invoice','invoice'],['Label downloaded','label'],['Printed','print'],
       ['Packed','pack'],['RTD','rtd'],['Manifest','manifest'],
       ['Pickup ready','pickup'],['Dispatched','dispatch']
     ].map(([name,key])=><Tag key={key} color={o.stages?.[key]?'green':'default'}>
       {name}{o.stages?.[key]?' ✓':''}
     </Tag>)}
   </div>},
   {title:'Cutoff',dataIndex:'labelCutoff',width:165,render:v=>v?badge(v):
     <span className="r9-muted">Awaiting download</span>},
   {title:'Outcome',dataIndex:'state',width:165,render:badge},
   {title:'Exception / follow-up',key:'next',width:250,render:(_,o)=>
     o.exceptionOpen?<div>
       <strong>{o.nextAction||'Action unavailable'}</strong>
       <div className="r9-muted">Owner {o.exceptionOwnerId}</div>
       <div className="r9-muted">Due {stamp(o.nextFollowUpAtUtc)}</div>
     </div>:<span className="r9-muted">No open exception</span>},
   {title:'Actions',key:'actions',fixed:'right',width:130,render:(_,o)=>
     <div className="r9-buttons">
       <Button size="small" onClick={()=>setTimeline(o)}>Evidence</Button>
       {(active||(approved&&o.stages?.manifest&&!o.stages?.dispatch))&&
         <Button size="small" onClick={()=>setStageItem(o)}>Stage</Button>}
     </div>}
 ];
 const rows=data?.items||[],summary=data?.pageSummary;
 return <section className="r9-panel" data-testid="r9-df-task">
   <div className="r9-heading">
     <Button onClick={onBack} icon={<ArrowLeft size={15}/>}>Assignments</Button>
     <Button onClick={reload} icon={<RefreshCw size={15}/>}
       loading={loading}>Refresh</Button>
   </div>
   {error&&<Alert showIcon type="error" message={error}/>}
   {loading&&!data?<Spin/>:data&&<>
     <div className="r9-heading">
       <div><div className="r9-muted">TASKS / DLY-005 | Version {task.versionId}</div>
         <Typography.Title level={4}>{task.title}</Typography.Title>
         <div className="r9-muted">Due {stamp(task.dueAtUtc)} | Revision {task.revision}</div>
       </div>{badge(task.status)}
     </div>
     <Alert showIcon type="info" message={'Download cutoff '+data.config.downloadCutoffLocal+
       ' ('+data.config.timeZone+')'}
       description={'The cutoff applies to actual source label downloads, not dispatch. '+
         'Batches cannot exceed '+data.config.maxLabelsPerBatch+
         ' labels. Approved terminal condition: '+display(data.config.terminalCondition)+
         '. Manifest closure is after dispatch only. Manual evidence is never carrier delivery certification.'}/>
     <div className="r9-metrics">
       {[
         ['Orders (current page)',rows.length],
         ['Evidenced terminal',summary?.terminal??0],
         ['Open exceptions',summary?.exceptions??0],
         ['Downloaded late',summary?.lateLabels??0]
       ].map(([label,value])=><div key={label}>
         <strong>{value}</strong><span>{label}</span>
       </div>)}
     </div>
     <div className="r9-heading">
       <Typography.Text type="secondary">
         {data.pagination?.total??0} source orders in assigned portfolio
       </Typography.Text>
       <div className="r9-buttons">
         {mode==='employee'&&task.status==='ASSIGNED'&&
           <Button type="primary" onClick={()=>changeStatus('ACCEPT')}>Accept DF work</Button>}
         {mode==='employee'&&task.status==='ACCEPTED'&&
           <Button type="primary" onClick={()=>changeStatus('START')}>Start DF processing</Button>}
         {mode==='employee'&&task.status==='REWORK'&&
           <Button onClick={()=>changeStatus('RESTART_REWORK')}>Start rework</Button>}
         {active&&<>
           <Button data-task-section="actions" onClick={()=>setImporting(true)}>Register source orders</Button>
           <Button data-task-section="labels" onClick={()=>setBatch(true)}>Label download batch</Button>
           <Button data-task-section="manifests" onClick={()=>setManifest(true)}>Record external manifest</Button>
           <Button type="primary" onClick={()=>changeStatus('SUBMIT')}>
             Submit reviewed DF work</Button>
         </>}
       </div>
     </div>
     {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}
     {canReview&&<Card data-task-section="review" size="small" title="Independent source and shipment review"
       data-testid="r9-independent-review">
       <Alert type="warning" showIcon
         message="Approve recorded work, not carrier delivery or automatic dispatch"
         description="Inspect the immutable source snapshot. Every shipment must have the configured evidenced terminal stage or a documented exception with an owner and next action."/>
       {sealedError&&<Alert type="error" showIcon message={sealedError}/>}
       {!sealed?<Spin/>:<div className="r9-stack">
         <div className="r9-muted">
           {sealed.rows.length} exact submitted shipments,
           hash {sealed.submission.snapshotHash}
         </div>
         <div className="r9-submission">
           {sealed.rows.map(o=><div key={o.orderId}>
             <strong>{o.externalOrderId} / {o.shipmentId}</strong>
             <span>{badge(o.state)}</span>
             {o.exceptionOpen&&<span className="r9-muted">
               Exception: {o.nextAction}, due {stamp(o.nextFollowUpAtUtc)}
             </span>}
             <span className="r9-muted">{display(o.sourcePath)} |
               {o.labelCutoff?display(o.labelCutoff):'label not downloaded'} |
               Delivery not certified</span>
           </div>)}
         </div>
         <Field label="Independent review feedback (required for rework)"
           value={reviewNote} rows={2} onChange={setReviewNote}/>
         <div className="r9-buttons">
           <Button type="primary" onClick={()=>review('APPROVE_WORK')}>
             Accept evidenced work</Button>
           <Button disabled={reviewNote.trim().length<8}
             onClick={()=>review('RETURN_REWORK')}>Return for source rework</Button>
         </div>
       </div>}
     </Card>}
     <div className="r9-heading">
       <Typography.Title data-task-section="items" level={5}>Exact seller, order and shipment due board</Typography.Title>
       <Select style={{minWidth:165}} value={seller}
         onChange={value=>{setSeller(value);setPage(1);}}
         options={[{value:'',label:'All assigned sellers'},
           ...data.sellers.map(s=>({value:s.id,label:s.id}))]}/>
     </div>
     <Table size="small" rowKey="id" dataSource={rows} columns={grid}
       scroll={{x:1800}} pagination={{current:page,pageSize:50,
         total:data.pagination?.total??0,showSizeChanger:false,onChange:setPage}}/>
     {!!data.batches?.length&&<Card size="small" title="Label download batch attempts and partial failures">
       <Table size="small" rowKey="id" dataSource={data.batches}
         scroll={{x:800}} pagination={false} columns={[
           {title:'External batch',dataIndex:'batchReference'},
           {title:'Source',dataIndex:'sourcePath',render:display},
           {title:'Succeeded',dataIndex:'succeeded'},
           {title:'Failed',dataIndex:'failed'},
           {title:'Recorded',dataIndex:'recordedAtUtc',render:stamp},
           {title:'Per-order results',render:(_,b)=>
             <Button size="small" onClick={()=>setBatchHistory(b)}>Inspect</Button>}
         ]}/>
     </Card>}
     {!!data.manifests?.length&&<Card size="small" title="Source manifest register and closeout">
       {data.manifests.map(m=><div key={m.id} className="r9-event">
         <div className="r9-heading"><strong>{m.externalManifestId}</strong>
           {badge(m.state)}</div>
         <div className="r9-muted">{m.sellerId} | {m.warehouseId} |
           {m.carrier} | {display(m.method)}</div>
         <div className="r9-muted">Receipt: {m.sourceReceipt}</div>
         {mode==='employee'&&['IN_PROGRESS','APPROVED'].includes(task.status)&&
           m.state==='OPEN'&&<Button onClick={()=>setCloseManifest(m)}
             size="small">Record closure after dispatch</Button>}
       </div>)}
     </Card>}
     {!!data.reviews?.length&&<Card size="small" title="Independent review history">
       {data.reviews.map(r=><div className="r9-event" key={r.id}>
         <div>{badge(r.decision)} {stamp(r.reviewedAtUtc)}</div>
         <div className="r9-muted">{r.feedback||'Accepted source monitoring work'}</div>
       </div>)}
     </Card>}
     {importing&&<SourceImport task={task} denied={denied}
       onClose={()=>setImporting(false)} onDone={reload}/>}
     {stageItem&&<StageDrawer task={task} item={stageItem}
       config={data.config} manifests={data.manifests}
       onClose={()=>setStageItem(null)} onDone={reload} denied={denied}/>}
     {timeline&&<Timeline task={task} item={timeline}
       onClose={()=>setTimeline(null)} denied={denied}/>}
     {batch&&<LabelBatchDrawer task={task} items={rows}
       config={data.config} onClose={()=>setBatch(false)} onDone={reload} denied={denied}/>}
     {batchHistory&&<BatchDetailsDrawer task={task} batch={batchHistory}
       onClose={()=>setBatchHistory(null)} denied={denied}/>}
     {manifest&&<ManifestDrawer task={task} items={rows}
       onClose={()=>setManifest(false)} onDone={reload} denied={denied}/>}
     {closeManifest&&<ManifestClosure task={task} manifest={closeManifest}
       onClose={()=>setCloseManifest(null)} onDone={reload} denied={denied}/>}
   </>}
 </section>;
}

function ManagerSetup({onOpen,denied}){
 const tasksApi=useWorkflowApi();
 const [versions,setVersions]=useState([]),[chosen,setChosen]=useState(''),
   [definition,setDefinition]=useState(null),[pinned,setPinned]=useState(null),
   [people,setPeople]=useState([]),[sellers,setSellers]=useState([]),
   [tasks,setTasks]=useState([]),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const [policy,setPolicy]=useState({timeZone:'',workdays:[],
   downloadCutoffLocal:'',maxLabelsPerBatch:'',terminalCondition:'',
   sourceProvenances:[],fallbackQueue:''});
 const [assignment,setAssignment]=useState({assigneeId:'',
   reviewerId:'',sellerIds:[],dueAt:''});
 const refresh=useCallback(async()=>{
   setLoading(true);
   try{
     const [vs,optionsResponse,sellerResponse,assigned]=await Promise.all([
       tasksApi.canonicalVersions({limit:100}),
       tasksApi.canonicalOptions({limit:100}),
       tasksApi.taskSellerSeed(),tasksApi.r9Tasks('management')
     ]);
     setVersions((vs.data?.versions||[]).filter(x=>x.profileKey==='DF_ORDER_OPERATIONS'));
     setPeople(optionsResponse.data?.users||[]);
     const raw=sellerResponse.data?.sellers||sellerResponse.data?.items||
       sellerResponse.data||[];
     setSellers(Array.isArray(raw)?raw.map(x=>({
       id:x.Id||x.id,name:x.Name||x.name,
       marketplace:x.Marketplace||x.marketplace})):[]);
     setTasks(assigned.data?.tasks||[]);setError('');
   }catch(e){
     if([401,403].includes(e?.status))denied();
     else setError(e?.message||'DF management source unavailable.');
   }finally{setLoading(false);}
 },[denied]);
 useEffect(()=>{void refresh();},[refresh]);
 const v=versions.find(x=>x.id===chosen);
 useEffect(()=>{
   if(!v){setDefinition(null);setPinned(null);return undefined;}
   let alive=true;
   Promise.all([tasksApi.canonicalVersion(v.templateId,v.id),
     v.status==='PUBLISHED'?tasksApi.r9Policy(v.id):Promise.resolve(null)])
     .then(([def,p])=>{
       if(!alive)return;
       const definition=def.data?.definition||null;
       setDefinition(definition);setPinned(p?.data?.config||null);
       setAssignment(old=>({...old,
         assigneeId:'',sellerIds:[],
         reviewerId:definition?.policy?.review?.reviewerId||''}));
     }).catch(e=>{
       if(alive){if([401,403].includes(e?.status))denied();
         else setError(e?.message||'DF reviewed source template unavailable.');}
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
   expectedRevision:v.revision,processing:{
     timeZone:policy.timeZone,
     workdays:policy.workdays,
     downloadCutoffLocal:policy.downloadCutoffLocal,
     maxLabelsPerBatch:Number(policy.maxLabelsPerBatch),
     primarySource:'BRAND_CENTRAL',fallbackSource:'VENDOR_CENTRAL',
     terminalCondition:policy.terminalCondition,
     manifestCloseRule:'AFTER_DISPATCH',
     sourceProvenances:policy.sourceProvenances,
     fallbackQueue:policy.fallbackQueue,
     printerPrerequisite:'EXPLICIT_CONFIRMATION'
   }
 },b=>tasksApi.r9Publish(chosen,b));
 const assign=()=>cmd.run('assign',{
   expectedRevision:0,versionId:chosen,
   assigneeId:assignment.assigneeId,reviewerId:assignment.reviewerId,
   sellerIds:assignment.sellerIds,dueAtUtc:iso(assignment.dueAt)
 },tasksApi.r9Assign);
 return <div className="r9-stack" data-testid="r9-manager">
   <Card size="small" title="Reviewed Direct Fulfilment source and cutoff policy"
     extra={<Button onClick={refresh} loading={loading}>Refresh</Button>}>
     <div className="r9-stack">
       <Alert type="warning" showIcon
         message="Confirm source, cutoff, workdays, terminal and manifest policy before publishing"
         description="The SOP calls for downloads before 13:30 and a maximum 50 labels per batch. Its terminal condition, work calendar, fallback printer setup and actual dispatch authority require explicit operational approval. No live marketplace source or label generator is installed."/>
       <label className="r9-field">Reviewed canonical DLY-005 template version
         <Select showSearch optionFilterProp="label"
           placeholder="Select DF order template version"
           value={chosen||undefined} onChange={setChosen}
           options={versions.map(x=>({value:x.id,
             label:x.name+' v'+x.version+' ('+x.status+')'}))}/>
       </label>
       {v&&<div className="r9-muted">
         {display(v.status)} | Version {v.id} | External actions remain manual
       </div>}
       {v?.status==='DRAFT'&&<>
         <div className="r9-two">
           <Field label="Reviewed operational IANA timezone" value={policy.timeZone}
             placeholder="e.g. Asia/Kolkata, confirm with operations"
             onChange={x=>set('timeZone',x)}/>
           <Field label="Reviewed local download cutoff HH:MM"
             value={policy.downloadCutoffLocal} placeholder="SOP says 13:30"
             onChange={x=>set('downloadCutoffLocal',x)}/>
           <Field label="Maximum portal labels per batch (1 to 50)"
             value={policy.maxLabelsPerBatch} type="number"
             onChange={x=>set('maxLabelsPerBatch',x)}/>
           <label className="r9-field">Explicit operational workdays
             <Select mode="multiple" value={policy.workdays}
               options={['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
                 .map((day,value)=>({label:day,value}))}
               onChange={x=>set('workdays',x)}/></label>
           <label className="r9-field">Approved accepted terminal condition
             <Select value={policy.terminalCondition||undefined}
               options={options(['READY_FOR_PICKUP','DISPATCH_RECORDED'])}
               onChange={x=>set('terminalCondition',x)}/></label>
           <label className="r9-field">Approved source evidence types
             <Select mode="multiple" value={policy.sourceProvenances}
               options={options(sourceProvenances)}
               onChange={x=>set('sourceProvenances',x)}/></label>
           <Field label="Escalation fallback queue" value={policy.fallbackQueue}
             onChange={x=>set('fallbackQueue',x)}/>
         </div>
         <Alert showIcon type="info"
           message="Brand Central primary, Vendor Central conditional fallback"
           description="Vendor Central requires a recorded fallback cause plus actual printer and QZ Tray readiness. Manual scanning and bulk selection are alternative manifest creation methods. Manifest closure is after dispatch only."/>
         <Button type="primary" loading={cmd.busy} onClick={publish}
           disabled={!v.readiness?.policyComplete||!policy.timeZone||
             !policy.workdays.length||!policy.downloadCutoffLocal||
             !policy.maxLabelsPerBatch||!policy.terminalCondition||
             !['MANUAL_PORTAL','WAREHOUSE_ATTESTATION','CARRIER_RECEIPT']
               .every(x=>policy.sourceProvenances.includes(x))||
             !policy.fallbackQueue}>
           Publish approved DF processing policy</Button>
       </>}
       {v?.status==='PUBLISHED'&&pinned&&<>
         <Alert type="info" showIcon message="Pinned DF operational policy"
           description={'Timezone '+pinned.timeZone+
             ', download cutoff '+pinned.downloadCutoffLocal+
             ', maximum '+pinned.maxLabelsPerBatch+' per batch, accepted '+display(pinned.terminalCondition)+
             '. Manifest closure requires separately evidenced dispatch.'}/>
         <Typography.Title level={5}>Assign current seller and DF order scope</Typography.Title>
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
           onClick={assign}>Assign documented DF source work</Button>
       </>}
     </div>
   </Card>
   {error&&<Alert type="error" showIcon message={error}/>}
   {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}
   <Card size="small" title="Existing DF processing assignments">
     {tasks.length?tasks.map(t=><Button key={t.id} block
       onClick={()=>onOpen(t.id)}>
       {t.title} | {display(t.status)} | {t.id.slice(0,8)}
     </Button>):<Empty description="No DF assignments in this authorized scope"/>}
   </Card>
 </div>;
}
function TaskFrame(props){
 return <TaskDetailEntry taskId={props.taskId} mode={props.mode} onBack={props.onBack} onDenied={props.denied} render={(onBack,onDenied)=><RawTaskFrame {...props} onBack={onBack} denied={onDenied}/>}/>;
}
export function TaskDetailWork({taskId,mode,onBack,onDenied}){
 return <RawTaskFrame taskId={taskId} mode={mode} onBack={onBack} denied={onDenied}/>;
}

export default function DfR9Page(){
 const tasksApi=useWorkflowApi();
 const {user,hasPermission}=useAuth(),[params,setParams]=useSearchParams(),
   navigate=useNavigate();
 const [mode,setMode]=useState(modes.includes(params.get('mode'))?
   params.get('mode'):'employee');
 const [selected,setSelected]=useState(params.get('task')||'');
 const [state,setState]=useState('loading'),[error,setError]=useState(''),
   [tasks,setTasks]=useState([]),[loading,setLoading]=useState(false);
 const actorId=user?.Id||user?.id||user?._id;
 const denied=useCallback(()=>{setState('denied');setTasks([]);setSelected('');},[]);
 useEffect(()=>{
   if(!actorId)return undefined;
   let alive=true;
   tasksApi.r9Status().then(r=>{
     if(alive)setState(r.data?.enabled?'ready':'disabled');
   }).catch(e=>{
     if(!alive)return;
     setState([401,403].includes(e?.status)?'denied':'error');
     setError(e?.message||'DF source status unavailable.');
   });
   return()=>{alive=false;};
 },[actorId]);
 const load=useCallback(async()=>{
   if(state!=='ready')return;
   setLoading(true);
   try{const r=await tasksApi.r9Tasks(mode);
     setTasks(r.data?.tasks||[]);setError('');
   }catch(e){
     if([401,403].includes(e?.status))denied();
     else setError(e?.message||'DF assignments unavailable.');
   }finally{setLoading(false);}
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
 const chooseMode=value=>{
   setMode(value);setSelected('');
   const next=new URLSearchParams(params);
   next.set('mode',value);next.delete('task');setParams(next);
 };
 if(state==='loading')return <div className="r9-panel"><Spin/></div>;
 if(state==='disabled')return <Alert type="info" showIcon
   message="Canonical Direct Fulfilment order processing is disabled"
   description="Migration131, source samples, printer and carrier evidence review and an approved terminal policy are required before enabling R9."/>;
 if(state==='denied')return <Alert type="error" showIcon
   message="Current DF task and seller authorization has been revoked"/>;
 if(state==='error')return <Alert type="error" showIcon message={error}/>;
 return <main className="r9-workspace">
   <div className="r9-heading">
     <div><div className="r9-muted">TASKS / DLY-005</div>
       <Typography.Title level={3}>Direct Fulfilment order management</Typography.Title>
       <p className="r9-muted">Source shipment due board, accountable printing and packing,
         label batch outcomes, manifests and pickup/dispatch evidence</p></div>
     <Button onClick={()=>navigate('/tasks/my-day')}>Back to Tasks</Button>
   </div>
   <div className="r9-buttons r9-modes">
     {modes.filter(x=>x==='employee'||(x==='review'&&
       hasPermission('tasks_approve'))||(x==='management'&&
       hasPermission('tasks_manage'))).map(x=>
       <Button key={x} type={mode===x?'primary':'default'}
         onClick={()=>chooseMode(x)}>
         {x==='employee'?'My DF orders':x==='review'?'Review shipments':'Operations'}
       </Button>)}
   </div>
   {selected?<TaskFrame taskId={selected} mode={mode}
     onBack={back} denied={denied}/>:
     mode==='management'?<ManagerSetup onOpen={open} denied={denied}/>:
     <section className="r9-panel" data-testid="r9-task-list">
       <div className="r9-heading">
         <Typography.Title level={5}>
           {mode==='review'?'Submitted DF shipment sheets':'Assigned DF order due boards'}
         </Typography.Title>
         <Button onClick={load} loading={loading} icon={<RefreshCw size={14}/>}>
           Refresh</Button>
       </div>
       {error&&<Alert showIcon type="error" message={error}/>}
       {loading?<Spin/>:tasks.length?tasks.map(t=><Card hoverable size="small"
         key={t.id} onClick={()=>open(t.id)}>
         <div className="r9-heading"><div><strong>{t.title}</strong>
           <div className="r9-muted">{t.id} | Due {stamp(t.dueAtUtc)}</div>
         </div>{badge(t.status)}</div>
       </Card>):<Empty description="No authorized DF processing assignments"/>}
     </section>}
   <div className="r9-muted"><Truck size={15}/>
     {' '} No customer label files or marketplace dispatch API actions are processed by this module.
   </div>
 </main>;
}
