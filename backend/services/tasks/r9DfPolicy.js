'use strict';

// DLY-005: an evidence-backed DF order board, not an order/label generator.
// A downloaded label is NOT a printed label, a packed order, a pickup,
// dispatch, a closed manifest or a delivered shipment.
const {createHash}=require('node:crypto');
const bad=msg=>Object.assign(new Error(msg),{code:'TASKS_R9_INVALID',status:400});
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&
  [Object.prototype,null].includes(Object.getPrototypeOf(x));
function exact(x,keys,name='input'){
 if(!plain(x)||Object.keys(x).some(k=>!keys.includes(k)||x[k]===undefined))
   throw bad('Unsupported '+name+' properties.');
 return x;
}
function txt(v,name,min=1,max=200){
 if(typeof v!=='string'||v.trim().length<min||v.length>max||
   /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v))throw bad('Invalid '+name+'.');
 return v.trim();
}
function id(v,name='identity'){const x=txt(v,name,1,50);
 if(!/^[A-Za-z0-9_-]+$/.test(x))throw bad('Invalid '+name+'.');return x;}
function iso(v){
 if(typeof v!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(v))
   throw bad('Explicit Z-suffixed UTC instant required.');
 const t=Date.parse(v);
 if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,19)!==v.slice(0,19))
   throw bad('Invalid UTC instant.');
 return new Date(t).toISOString();
}
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const SOURCE_PATHS=Object.freeze(['BRAND_CENTRAL','VENDOR_CENTRAL']);
const PROVENANCES=Object.freeze(['MANUAL_PORTAL','EXTERNAL_FILE',
  'WAREHOUSE_ATTESTATION','CARRIER_RECEIPT']);
const STAGES=Object.freeze(['INVOICE_RECORDED','LABEL_DOWNLOADED',
 'PRINT_CONFIRMED','PACKED_CONFIRMED','RTD_RECORDED','MANIFEST_ASSOCIATED',
 'PICKUP_READY_RECORDED','DISPATCH_RECORDED','EXCEPTION_RECORDED',
 'EXCEPTION_CLEARED']);
const TERMINALS=Object.freeze(['READY_FOR_PICKUP','DISPATCH_RECORDED']);
const MANIFEST_PATHS=Object.freeze(['MANUAL_SCAN','BULK_SELECTION']);
const STAFF_KINDS=Object.freeze(['EMPLOYEE','WAREHOUSE','SELLER','CARRIER']);
const STATE_TO_ACTION=Object.freeze({
  INVOICE:'INVOICE_RECORDED',LABEL:'LABEL_DOWNLOADED',PRINT:'PRINT_CONFIRMED',
  PACK:'PACKED_CONFIRMED',RTD:'RTD_RECORDED',MANIFEST:'MANIFEST_ASSOCIATED',
  PICKUP:'PICKUP_READY_RECORDED',DISPATCH:'DISPATCH_RECORDED'
});
function config(input){
 exact(input,['timeZone','workdays','downloadCutoffLocal','maxLabelsPerBatch',
   'primarySource','fallbackSource','terminalCondition','manifestCloseRule',
   'sourceProvenances','fallbackQueue','printerPrerequisite'],'DF review policy');
 const timeZone=txt(input.timeZone,'approved operational IANA timezone',1,80);
 try{new Intl.DateTimeFormat('en-US',{timeZone});}
 catch{throw bad('Approved operational timezone must be a valid IANA location.');}
 const cutoff=txt(input.downloadCutoffLocal,'local label-download cutoff',5,5);
 if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(cutoff))throw bad('Cutoff must be HH:MM.');
 const workdays=input.workdays;
 if(!Array.isArray(workdays)||!workdays.length||workdays.length>7||
   workdays.some(x=>!Number.isInteger(x)||x<0||x>6)||
   new Set(workdays).size!==workdays.length)
   throw bad('Approved workdays must explicitly list 0 (Sunday) through 6 (Saturday).');
 const batch=input.maxLabelsPerBatch;
 if(!Number.isInteger(batch)||batch<1||batch>50)
   throw bad('DF label batches cannot exceed 50, and an explicit lower batch cap is permitted.');
 if(input.primarySource!=='BRAND_CENTRAL'||input.fallbackSource!=='VENDOR_CENTRAL'||
    !TERMINALS.includes(input.terminalCondition)||
    input.manifestCloseRule!=='AFTER_DISPATCH'||
    input.printerPrerequisite!=='EXPLICIT_CONFIRMATION')
   throw bad('DF source precedence and manifest closure sequence require reviewed policy.');
 if(!Array.isArray(input.sourceProvenances)||!input.sourceProvenances.length||
   input.sourceProvenances.length>PROVENANCES.length||
   input.sourceProvenances.some(x=>!PROVENANCES.includes(x))||
   new Set(input.sourceProvenances).size!==input.sourceProvenances.length||
   !['MANUAL_PORTAL','WAREHOUSE_ATTESTATION','CARRIER_RECEIPT']
     .every(source=>input.sourceProvenances.includes(source)))
   throw bad('DF needs portal receipts, warehouse/packing attestations and carrier handover evidence.');
 return {timeZone,workdays:[...workdays].sort(),downloadCutoffLocal:cutoff,
   maxLabelsPerBatch:batch,primarySource:'BRAND_CENTRAL',
   fallbackSource:'VENDOR_CENTRAL',terminalCondition:input.terminalCondition,
   manifestCloseRule:'AFTER_DISPATCH',sourceProvenances:[...input.sourceProvenances].sort(),
   fallbackQueue:id(input.fallbackQueue,'escalation queue'),
   printerPrerequisite:'EXPLICIT_CONFIRMATION'};
}
function order(raw){
 exact(raw,['sellerId','marketplace','sourceAccountId','externalOrderId','shipmentId',
   'warehouseId','carrier','sourcePath','fallbackReason','printerReady',
   'qzTrayReady','observedAtUtc','sourceReceipt','processingDueAtUtc',
   'sourceProvenance'],'DF shipment');
 if(!SOURCE_PATHS.includes(raw.sourcePath)||!PROVENANCES.includes(raw.sourceProvenance))
   throw bad('DF source path and record provenance must be explicit.');
 const secondary=raw.sourcePath==='VENDOR_CENTRAL';
 if(secondary&&(!raw.fallbackReason||!raw.printerReady||
     raw.qzTrayReady!==true))
   throw bad('Vendor Central fallback needs a documented cause, printer and QZ Tray readiness.');
 if(!secondary&&(raw.fallbackReason||raw.qzTrayReady===true))
   throw bad('Primary Brand Central source must not be recorded as a fallback.');
 const data={sellerId:id(raw.sellerId),marketplace:txt(raw.marketplace,'marketplace',1,50),
   sourceAccountId:txt(raw.sourceAccountId,'provider source account',1,100),
   externalOrderId:txt(raw.externalOrderId,'external DF order',1,120),
   shipmentId:txt(raw.shipmentId,'exact shipment',1,120),
   warehouseId:txt(raw.warehouseId,'warehouse',1,100),
   carrier:txt(raw.carrier,'carrier',1,100),
   sourcePath:raw.sourcePath,
   fallbackReason:secondary?txt(raw.fallbackReason,'fallback cause',8,1200):null,
   printerReady:raw.printerReady===true,qzTrayReady:secondary,
   observedAtUtc:iso(raw.observedAtUtc),
   sourceReceipt:txt(raw.sourceReceipt,'external order receipt',4,200),
   processingDueAtUtc:iso(raw.processingDueAtUtc),
   sourceProvenance:raw.sourceProvenance};
 if(Date.parse(data.processingDueAtUtc)<Date.parse(data.observedAtUtc))
   throw bad('Processing due time cannot predate the source observation.');
 return data;
}
function action(raw){
 exact(raw,['eventType','orderId','occurredAtUtc','sourceProvenance','externalReceipt',
   'staffKind','performedBy','batchId','manifestId','note',
   'nextAction','nextFollowUpAtUtc'],'DF order stage');
 if(!STAGES.includes(raw.eventType)||raw.eventType==='LABEL_DOWNLOADED')
   throw bad('Labels must be recorded through a receipt-backed maximum-50 batch.');
 if(!PROVENANCES.includes(raw.sourceProvenance))
   throw bad('DF stage evidence source is unsupported.');
 const type=raw.eventType;
 const physical=['PRINT_CONFIRMED','PACKED_CONFIRMED','PICKUP_READY_RECORDED','DISPATCH_RECORDED'];
 if(physical.includes(type)&&!raw.externalReceipt)
   throw bad('A physical stage needs an attributable print/warehouse/carrier confirmation.');
 if(type==='DISPATCH_RECORDED'&&raw.staffKind!=='CARRIER')
   throw bad('Dispatch requires an explicit carrier handover reference.');
 if(type==='PACKED_CONFIRMED'&&!['WAREHOUSE','SELLER'].includes(raw.staffKind))
   throw bad('Packing must be attributed to warehouse or seller staff.');
 if(type==='PRINT_CONFIRMED'&&!['WAREHOUSE','SELLER','EMPLOYEE'].includes(raw.staffKind))
   throw bad('Print confirmation must name the responsible printer operator.');
 if(type==='PICKUP_READY_RECORDED'&&!['WAREHOUSE','SELLER'].includes(raw.staffKind))
   throw bad('Pickup readiness must be confirmed by warehouse or seller staff.');
 if(type==='MANIFEST_ASSOCIATED'&&!raw.manifestId)
   throw bad('Manifest association requires an exact existing manifest.');
 if(!STAFF_KINDS.includes(raw.staffKind||'EMPLOYEE'))
   throw bad('Responsible person kind must be explicit employee, warehouse, seller or carrier.');
 if(['INVOICE_RECORDED','RTD_RECORDED','MANIFEST_ASSOCIATED'].includes(type)
     &&!raw.externalReceipt)
   throw bad('The recorded invoice, RTD or manifest step needs an actual external reference.');
 if(['PRINT_CONFIRMED','PACKED_CONFIRMED','PICKUP_READY_RECORDED'].includes(type)
     &&raw.sourceProvenance!=='WAREHOUSE_ATTESTATION')
   throw bad('Physical print, pack and pickup need a documented warehouse/seller attestation.');
 if(type==='DISPATCH_RECORDED'&&raw.sourceProvenance!=='CARRIER_RECEIPT')
   throw bad('Dispatched shipment requires explicit carrier receipt provenance.');
 const isException=['EXCEPTION_RECORDED','EXCEPTION_CLEARED'].includes(type);
 if(type==='EXCEPTION_RECORDED'&&(!raw.nextAction||!raw.nextFollowUpAtUtc))
   throw bad('Every unresolved DF order requires an owner, next action and follow-up.');
 return {eventType:type,orderId:id(raw.orderId),
   occurredAtUtc:iso(raw.occurredAtUtc),
   sourceProvenance:raw.sourceProvenance,
   externalReceipt:raw.externalReceipt?txt(raw.externalReceipt,'stage receipt',4,200):null,
   staffKind:raw.staffKind||'EMPLOYEE',
   performedBy:txt(raw.performedBy,'responsible person or staff reference',2,200),
   batchId:raw.batchId?id(raw.batchId):null,
   manifestId:raw.manifestId?id(raw.manifestId):null,
   note:txt(raw.note,'stage evidence',8,1200),
   nextAction:isException&&raw.nextAction?
     txt(raw.nextAction,'exception next action',8,1200):null,
   nextFollowUpAtUtc:isException&&raw.nextFollowUpAtUtc?
     iso(raw.nextFollowUpAtUtc):null};
}
function manifest(raw){
 exact(raw,['sellerId','marketplace','sourceAccountId','warehouseId','carrier',
   'externalManifestId','method','externalReceipt','recordedAtUtc'],'DF manifest');
 if(!MANIFEST_PATHS.includes(raw.method))
   throw bad('Manual scan and approved bulk selection are alternative manifest paths.');
 return {sellerId:id(raw.sellerId),marketplace:txt(raw.marketplace,'marketplace',1,50),
   sourceAccountId:txt(raw.sourceAccountId,'provider account',1,100),
   warehouseId:txt(raw.warehouseId,'warehouse',1,100),
   carrier:txt(raw.carrier,'carrier',1,100),
   externalManifestId:txt(raw.externalManifestId,'external manifest',1,120),
   method:raw.method,externalReceipt:txt(raw.externalReceipt,'manifest source receipt',4,200),
   recordedAtUtc:iso(raw.recordedAtUtc)};
}
function labelBatch(raw,maximum){
 exact(raw,['batchReference','sourcePath','items','recordedAtUtc'],'label batch');
 if(!Number.isInteger(maximum)||maximum<1||maximum>50)throw bad('Published batch cap unavailable.');
 if(!SOURCE_PATHS.includes(raw.sourcePath)||!Array.isArray(raw.items)||
   !raw.items.length||raw.items.length>maximum)throw bad('DF label batch exceeds approved size.');
 const ids=new Set();
 const items=raw.items.map(x=>{
   exact(x,['orderId','outcome','occurredAtUtc','receipt','failureCode','note',
     'nextAction','nextFollowUpAtUtc'],'label item result');
   const orderId=id(x.orderId);
   if(ids.has(orderId))throw bad('Label batch repeats a shipment item.');
   ids.add(orderId);
   if(!['SUCCEEDED','FAILED'].includes(x.outcome))throw bad('Label result must be explicit.');
   if(x.outcome==='SUCCEEDED'&&!x.receipt)
     throw bad('Label success requires an attributable external download receipt.');
   if(x.outcome==='FAILED'&&!x.failureCode)
     throw bad('Label failure requires a real failure reason.');
   if(x.outcome==='SUCCEEDED'&&x.failureCode)
     throw bad('Successful label download cannot contain a failure reason.');
   if(x.outcome==='FAILED'&&x.receipt)
     throw bad('Failed label download cannot claim a successful receipt.');
   if(x.outcome==='FAILED'&&(!x.nextAction||!x.nextFollowUpAtUtc))
     throw bad('Failed label item needs a responsible follow-up and due time.');
   return {orderId,outcome:x.outcome,occurredAtUtc:iso(x.occurredAtUtc),
     receipt:x.receipt?txt(x.receipt,'label download receipt',4,200):null,
     failureCode:x.failureCode?txt(x.failureCode,'label failure code',3,80):null,
     note:txt(x.note,'per-order label result',8,1200),
     nextAction:x.outcome==='FAILED'?
       txt(x.nextAction,'failed label next action',8,1200):null,
     nextFollowUpAtUtc:x.outcome==='FAILED'?iso(x.nextFollowUpAtUtc):null};
 });
 return {batchReference:txt(raw.batchReference,'provider batch reference',4,120),
   sourcePath:raw.sourcePath,recordedAtUtc:iso(raw.recordedAtUtc),items};
}
function localCutoff({atUtc,settings}){
 const p=config(settings);const at=iso(atUtc),date=new Date(at);
 const f=new Intl.DateTimeFormat('en-US',{timeZone:p.timeZone,weekday:'short',
   hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const parts=Object.fromEntries(f.formatToParts(date).map(x=>[x.type,x.value]));
 const weekday={Sun:0,Mon:1,Tue:2,Wed:3,Thu:4,Fri:5,Sat:6}[parts.weekday];
 if(weekday===undefined)throw bad('Unexpected IANA day label.');
 if(!p.workdays.includes(weekday))return 'NON_WORKDAY';
 const mins=Number(parts.hour)*60+Number(parts.minute);
 const cutoffM=Number(p.downloadCutoffLocal.slice(0,2))*60+
   Number(p.downloadCutoffLocal.slice(3));
 return mins<cutoffM?'BEFORE_CUTOFF':'AT_OR_AFTER_CUTOFF';
}
function progress(events,configInput){
 const p=config(configInput),list=Array.isArray(events)?events:[];
 const types=new Set(list.map(e=>e.eventType));
 const latestException=[...list].filter(e=>
   ['EXCEPTION_RECORDED','EXCEPTION_CLEARED'].includes(e.eventType))
   .sort((a,b)=>Date.parse(b.occurredAtUtc)-Date.parse(a.occurredAtUtc))[0];
 const exceptionOpen=latestException?.eventType==='EXCEPTION_RECORDED';
 const stages={invoice:types.has('INVOICE_RECORDED'),label:types.has('LABEL_DOWNLOADED'),
   print:types.has('PRINT_CONFIRMED'),pack:types.has('PACKED_CONFIRMED'),
   rtd:types.has('RTD_RECORDED'),manifest:types.has('MANIFEST_ASSOCIATED'),
   pickup:types.has('PICKUP_READY_RECORDED'),dispatch:types.has('DISPATCH_RECORDED'),
   manifestClosed:types.has('MANIFEST_CLOSED')};
 const terminal=p.terminalCondition==='READY_FOR_PICKUP'?
   stages.pickup&&stages.manifest&&stages.rtd:
   stages.dispatch&&stages.manifest&&stages.rtd;
 return {stages,exceptionOpen:Boolean(exceptionOpen),terminal:terminal&&!exceptionOpen,
   state:exceptionOpen?'EXCEPTION':terminal?'EVIDENCED_TERMINAL':'IN_PROGRESS',
   businessDelivered:false,independentCarrierVerified:false};
}
function prerequisite(eventType,current){
 const s=current.stages||{};
 const conditions={
   INVOICE_RECORDED:true,
   PRINT_CONFIRMED:s.label,PACKED_CONFIRMED:s.print,
   RTD_RECORDED:s.pack,MANIFEST_ASSOCIATED:s.rtd,
   PICKUP_READY_RECORDED:s.manifest&&s.rtd,
   DISPATCH_RECORDED:s.manifest&&s.rtd,
   EXCEPTION_RECORDED:true,EXCEPTION_CLEARED:current.exceptionOpen
 };
 if(!Object.hasOwn(conditions,eventType))throw bad('Unsupported DF order stage.');
 return Boolean(conditions[eventType]);
}
module.exports={config,order,action,manifest,labelBatch,localCutoff,progress,
  prerequisite,id,iso,txt,hash,bad,SOURCE_PATHS,PROVENANCES,STAGES,TERMINALS,
  MANIFEST_PATHS,STAFF_KINDS};
