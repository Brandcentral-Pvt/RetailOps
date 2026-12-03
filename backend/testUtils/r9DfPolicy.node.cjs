'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const df=require('../services/tasks/r9DfPolicy');
const cfg=()=>({timeZone:'Asia/Kolkata',workdays:[1,2,3,4,5,6],
 downloadCutoffLocal:'13:30',maxLabelsPerBatch:50,
 primarySource:'BRAND_CENTRAL',fallbackSource:'VENDOR_CENTRAL',
 terminalCondition:'READY_FOR_PICKUP',manifestCloseRule:'AFTER_DISPATCH',
 sourceProvenances:['MANUAL_PORTAL','EXTERNAL_FILE','WAREHOUSE_ATTESTATION',
   'CARRIER_RECEIPT'],
 fallbackQueue:'OPERATIONS_ESCALATION',printerPrerequisite:'EXPLICIT_CONFIRMATION'});
const primary=()=>({
 sellerId:'s1',marketplace:'amazon.in',sourceAccountId:'source-acct1',
 externalOrderId:'order123',shipmentId:'shipment456',
 warehouseId:'WH01',carrier:'CARRIER_A',sourcePath:'BRAND_CENTRAL',
 observedAtUtc:'2026-12-03T06:00:00.000Z',
 processingDueAtUtc:'2026-12-03T14:00:00.000Z',
 sourceReceipt:'real-order-report-456',sourceProvenance:'MANUAL_PORTAL',
 printerReady:false,qzTrayReady:false
});
const stage=(eventType,extras={})=>({
 eventType,orderId:'item1',occurredAtUtc:'2026-12-03T08:10:00.000Z',
 sourceProvenance:'MANUAL_PORTAL',externalReceipt:'source-receipt-123',
 staffKind:'EMPLOYEE',performedBy:'worker',
 note:'The external portal actually reported this shipment stage',...extras
});
test('published DF source policy needs explicit timezone, workdays, cutoff and terminal',()=>{
 const p=df.config(cfg());
 assert.equal(p.downloadCutoffLocal,'13:30');
 assert.equal(p.maxLabelsPerBatch,50);
 assert.equal(p.terminalCondition,'READY_FOR_PICKUP');
 for(const override of [
   {timeZone:'Bogus/Unknown'},{workdays:[]},{workdays:[1,1]},
   {downloadCutoffLocal:'25:60'},{maxLabelsPerBatch:51},
   {maxLabelsPerBatch:0},{terminalCondition:'DELIVERED'},
   {manifestCloseRule:'AFTER_PICKUP'},{primarySource:'VENDOR_CENTRAL'},
   {fallbackSource:'BRAND_CENTRAL'},{printerPrerequisite:'AUTO'},
   {sourceProvenances:['WEB_CONVERTER']},{fallbackQueue:''}
 ])assert.throws(()=>df.config({...cfg(),...override}));
});
test('13:30 Asia/Kolkata cutoff is strict: 13:29 is before, 13:30 is at cutoff',()=>{
 const p=cfg();
 assert.equal(df.localCutoff({settings:p,atUtc:'2026-12-03T07:59:00.000Z'}),'BEFORE_CUTOFF');
 assert.equal(df.localCutoff({settings:p,atUtc:'2026-12-03T08:00:00.000Z'}),'AT_OR_AFTER_CUTOFF');
 assert.equal(df.localCutoff({settings:p,atUtc:'2026-12-03T08:01:00.000Z'}),'AT_OR_AFTER_CUTOFF');
 assert.equal(df.localCutoff({settings:p,atUtc:'2026-12-06T06:00:00.000Z'}),'NON_WORKDAY');
});
test('Brand Central is primary; fallback requires cause, printer and QZ readiness',()=>{
 assert.equal(df.order(primary()).sourcePath,'BRAND_CENTRAL');
 const fallback={...primary(),sourcePath:'VENDOR_CENTRAL',
   fallbackReason:'Primary portal has confirmed unavailable label path',
   printerReady:true,qzTrayReady:true};
 assert.equal(df.order(fallback).qzTrayReady,true);
 for(const change of [
   {fallbackReason:null},{printerReady:false},{qzTrayReady:false}
 ])assert.throws(()=>df.order({...fallback,...change}));
 assert.throws(()=>df.order({...primary(),sourcePath:'VENDOR_CENTRAL'}));
 assert.throws(()=>df.order({...primary(),qzTrayReady:true}));
 assert.throws(()=>df.order({...primary(),customerAddress:'DO NOT STORE'}));
});
test('printing, packing, pickup and carrier dispatch require distinct attributed confirmations',()=>{
 assert.ok(df.action(stage('INVOICE_RECORDED')).eventType==='INVOICE_RECORDED');
 assert.ok(df.action(stage('PRINT_CONFIRMED',{
   sourceProvenance:'WAREHOUSE_ATTESTATION',staffKind:'WAREHOUSE'
 })).eventType==='PRINT_CONFIRMED');
 assert.ok(df.action(stage('PACKED_CONFIRMED',{
   sourceProvenance:'WAREHOUSE_ATTESTATION',staffKind:'SELLER'
 })).eventType==='PACKED_CONFIRMED');
 assert.ok(df.action(stage('DISPATCH_RECORDED',{
   sourceProvenance:'CARRIER_RECEIPT',staffKind:'CARRIER'
 })).eventType==='DISPATCH_RECORDED');
 for(const eventType of ['LABEL_DOWNLOADED','MANIFEST_CLOSED','DELIVERED'])
   assert.throws(()=>df.action(stage(eventType)));
 assert.throws(()=>df.action(stage('PACKED_CONFIRMED')));
 assert.throws(()=>df.action(stage('DISPATCH_RECORDED',{staffKind:'CARRIER'})));
 assert.throws(()=>df.action(stage('PICKUP_READY_RECORDED',{
   sourceProvenance:'WAREHOUSE_ATTESTATION',staffKind:'WAREHOUSE',externalReceipt:null
 })));
 assert.throws(()=>df.action(stage('EXCEPTION_RECORDED')));
});
test('max-50 batch has source-backed successes, documented per-order failures and no source PII',()=>{
 const success={orderId:'a1',outcome:'SUCCEEDED',
   occurredAtUtc:'2026-12-03T07:45:00.000Z',
   receipt:'portal-label-receipt',note:'Label was downloaded externally for this shipment'};
 const failure={orderId:'a2',outcome:'FAILED',
   occurredAtUtc:'2026-12-03T07:50:00.000Z',
   failureCode:'PRINTER_UNAVAILABLE',
   note:'Vendor printer returned a failed download status',
   nextAction:'Restore approved printer and reattempt this label',
   nextFollowUpAtUtc:'2026-12-03T11:00:00.000Z'};
 const batch={batchReference:'batch-001',sourcePath:'BRAND_CENTRAL',
   recordedAtUtc:'2026-12-03T08:00:00.000Z',items:[success,failure]};
 const accepted=df.labelBatch(batch,50);
 assert.equal(accepted.items.length,2);
 assert.equal(accepted.items[0].outcome,'SUCCEEDED');
 assert.equal(accepted.items[1].nextFollowUpAtUtc,failure.nextFollowUpAtUtc);
 assert.throws(()=>df.labelBatch({...batch,items:Array.from({length:51},
   (_,i)=>({...success,orderId:'shipment'+i}))},50));
 assert.throws(()=>df.labelBatch({...batch,items:[success,success]},50));
 assert.throws(()=>df.labelBatch({...batch,items:[{...failure,nextAction:null}]},50));
 assert.throws(()=>df.labelBatch({...batch,items:[{...success,receipt:null}]},50));
 assert.throws(()=>df.labelBatch({...batch,items:[{...success,
   customerName:'Sensitive buyer data'}]},50));
});
test('manifest paths are alternatives; invoice, label, print, pack and dispatch not interchangeable',()=>{
 const m={sellerId:'s1',marketplace:'amazon.in',sourceAccountId:'acct1',
   warehouseId:'WH1',carrier:'CarrierA',externalManifestId:'M001',
   method:'MANUAL_SCAN',externalReceipt:'portal-manifest-001',
   recordedAtUtc:'2026-12-03T08:00:00.000Z'};
 assert.equal(df.manifest(m).method,'MANUAL_SCAN');
 assert.equal(df.manifest({...m,method:'BULK_SELECTION'}).method,'BULK_SELECTION');
 assert.throws(()=>df.manifest({...m,method:'BOTH_REQUIRED'}));
 const events=[
   {eventType:'INVOICE_RECORDED',occurredAtUtc:'2026-12-03T07:00:00.000Z'},
   {eventType:'LABEL_DOWNLOADED',occurredAtUtc:'2026-12-03T07:10:00.000Z'}
 ];
 const early=df.progress(events,cfg());
 assert.equal(early.stages.label,true);
 assert.equal(early.stages.print,false);
 assert.equal(early.stages.pack,false);
 assert.equal(early.terminal,false);
 assert.equal(df.prerequisite('PACKED_CONFIRMED',early),false);
 const complete=df.progress([...events,
   {eventType:'PRINT_CONFIRMED'}, {eventType:'PACKED_CONFIRMED'},
   {eventType:'RTD_RECORDED'},{eventType:'MANIFEST_ASSOCIATED'},
   {eventType:'PICKUP_READY_RECORDED'}],cfg());
 assert.equal(complete.terminal,true);
 assert.equal(complete.businessDelivered,false);
 assert.equal(df.progress([...events,
   {eventType:'PRINT_CONFIRMED'},{eventType:'PACKED_CONFIRMED'},
   {eventType:'RTD_RECORDED'},{eventType:'MANIFEST_ASSOCIATED'}],
   {...cfg(),terminalCondition:'DISPATCH_RECORDED'}).terminal,false);
});
