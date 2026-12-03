import React,{useCallback,useEffect,useState} from 'react';
import {Alert,Button,Card,Checkbox,Drawer,Empty,Input,Select,Spin,Table,Tag,Typography} from 'antd';
import {useSearchParams,useNavigate} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import {ArrowLeft,RefreshCw,Truck,ClipboardCheck,PackageCheck} from 'lucide-react';
import tasksApi from '../services/tasksApi';
import './dfR9.css';
const {TextArea}=Input;
const modes=['employee','review','management'];
const sourcePaths=['BRAND_CENTRAL','VENDOR_CENTRAL'];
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
 const run=async(key,body,fn)=>{
   if(busy)return false;
   const payload=retry?.key===key?retry.payload:{requestId:newId(),...body};
   setBusy(true);setError('');
   try{
     const response=await fn(payload);
     setRetry(null);await refresh?.(response.data);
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
 return <Drawer open onClose={onClose} width="min(96vw,640px)"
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
