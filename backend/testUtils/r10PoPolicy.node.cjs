'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const po=require('../services/tasks/r10PoPolicy');
const crypto=require('node:crypto');
const config={timeZone:'Asia/Kolkata',workdays:[1,2,3,4,5],receiveWeekday:1,confirmWeekday:4,
 receiveCutoffLocal:'13:30',confirmCutoffLocal:'17:00',eligibleFcCodes:['ISK3'],currency:'INR',
 accountsQueue:'ACCOUNTS',disputeQueue:'BM_REVIEW',allowPartialLines:true,allowPartialInvoices:true,
 priceTaxBasis:'EXCLUSIVE',priceUnitBasis:'EACH'};
const base={sellerId:'seller_1',marketplace:'amazon.in',sourceAccountId:'vendor-1',
 externalPoId:'PO-100',externalLineId:'1',asin:'B012345678',fcCode:'ISK3',
 currency:'INR',orderedQuantity:20,approvedUnitMinor:12345,approvedPriceRef:'approved-price-1',
 priceTaxBasis:'EXCLUSIVE',priceUnitBasis:'EACH',sourceObservedAtUtc:'2026-12-07T07:00:00Z',
 poCloseAtUtc:'2026-12-17T07:00:00Z',sourceReceipt:'portal-export-1',
 sourceBatchHash:crypto.createHash('sha256').update('file').digest('hex')};
let n=0;
const e=(kind,more={})=>({kind,actorId:'worker',performedBy:'source-party',
 occurredAtUtc:'2026-12-07T08:00:00Z',externalReceipt:'receipt-'+(++n),...more});
const basis={priceTaxBasis:'EXCLUSIVE',priceUnitBasis:'EACH',unitMinor:12345};
const calc=(events,more={})=>po.state(events,20,12345,{...config,requireAttribution:true,...more});
const prepared=()=>[e('IMPORT_PREPARED'),e('IMPORT_ACCEPTED'),e('SELLER_ACCEPTED',{quantity:20})];
const handoff=()=>[e('ACCOUNTS_HANDOFF_REQUESTED'),e('ACCOUNTS_HANDOFF_ACCEPTED')];
test('reviewed policy and source basis are mandatory',()=>{
 assert.deepEqual(po.policy(config).eligibleFcCodes,['ISK3']);
 assert.throws(()=>po.policy({...config,eligibleFcCodes:[]}),/FC eligibility/);
 assert.throws(()=>po.policy({...config,receiveWeekday:2}),/Monday/);
 assert.throws(()=>po.policy({...config,timeZone:'Not-A-Timezone'}),/IANA/);
 assert.throws(()=>po.line({...base,priceUnitBasis:'PACK'},config),/basis/);
 assert.throws(()=>po.line({...base,fcCode:'OTHER'},config),/FC/);
});
test('exact PO line identity excludes mutable ASIN and FC, source replays retain acceptance',()=>{
 const l=po.line(base,config);
 assert.equal(po.identity(l),po.identity({...l,asin:'B123456789'}));
 assert.notEqual(po.identity(l),po.identity({...l,sourceAccountId:'another'}));
 const initial=po.prepareImport([base],config);
 assert.equal(initial[0].acceptedQuantity,0);
 const old={...initial[0].line,acceptedQuantity:12};
 assert.equal(po.prepareImport([base],config,[old])[0].acceptedQuantity,12);
 assert.equal(po.prepareImport([{...base,orderedQuantity:21}],config,[old])[0].result,'CONFLICT_REQUIRES_REVIEW');
 assert.throws(()=>po.prepareImport([base,base],config),/Duplicate/);
});
test('Monday and Thursday local checkpoints',()=>{
 assert.equal(po.checkpoint('2026-12-07T07:00:00Z',config).receive,'ON_TIME');
 assert.equal(po.checkpoint('2026-12-07T09:00:00Z',config).receive,'AFTER_CUTOFF');
 assert.equal(po.checkpoint('2026-12-10T11:31:00Z',config).confirm,'AFTER_CUTOFF');
});
test('seller acceptance and disputes enforce evidence order',()=>{
 assert.throws(()=>calc([e('IMPORT_ACCEPTED')]),/Prepare/);
 const work=[...prepared(),e('PRICE_DISPUTED')];
 assert.throws(()=>calc([...work,e('ACCOUNTS_HANDOFF_REQUESTED')]),/disputed/);
 assert.throws(()=>calc([...work,e('PRICE_CORRECTED',{...basis,unitMinor:12344})]),/approved unit/);
 const corrected=[...work,e('PRICE_CORRECTED',basis),...handoff()];
 assert.equal(calc(corrected).invoiceReady,true);
});
test('Accounts receipt, currency basis and partial invoice boundaries',()=>{
 const work=[...prepared(),...handoff()];
 assert.throws(()=>calc([...prepared(),e('INVOICE_RECORDED',{...basis,quantity:1})]),/handoff/);
 assert.throws(()=>calc([...work,e('INVOICE_RECORDED',{...basis,unitMinor:1,quantity:1})]),/invoice/i);
 const seven=[...work,e('INVOICE_RECORDED',{...basis,quantity:7})];
 assert.equal(calc(seven).invoicedQuantity,7);
 assert.throws(()=>calc([...seven,e('INVOICE_RECORDED',{...basis,quantity:14})]),/exceeds/);
 assert.throws(()=>calc(seven,{allowPartialInvoices:false}),/Partial invoicing/);
 assert.equal(calc([...seven,e('INVOICE_RECORDED',{...basis,quantity:13})]).fullyInvoiced,true);
});
test('requests differ from confirmed closure, receipts cannot replay as new events',()=>{
 const work=[...prepared(),...handoff(),e('CLOSE_REQUESTED')];
 assert.equal(calc(work).externalClosed,false);
 const closed=[...work,e('CLOSE_CONFIRMED')];
 assert.equal(calc(closed).invoiceReady,false);
 assert.throws(()=>calc([...closed,e('INVOICE_RECORDED',{...basis,quantity:1})]),/invoice/i);
 assert.equal(calc([...closed,e('REOPEN_REQUESTED'),e('REOPEN_CONFIRMED')]).externalClosed,false);
 const duplicate=e('INVOICE_RECORDED',{...basis,quantity:1});
 assert.throws(()=>calc([...prepared(),...handoff(),duplicate,duplicate]),/Duplicate/);
 assert.throws(()=>calc([e('EXCEPTION_RAISED')]),/owner/);
});
test('manual request and failed row followup need scope, real references and future date',()=>{
 const f={kind:'MANUAL_PO',sellerId:'s1',marketplace:'amazon.in',sourceAccountId:'a',requestReference:'request-1',
 asin:'B012345678',fcCode:'ISK3',quantity:10,ownerId:'worker',dueAtUtc:'2026-12-09T07:00:00Z',
 nextAction:'Request confirmed purchase order',externalReceipt:'request-ref',occurredAtUtc:'2026-12-07T07:00:00Z'};
 assert.equal(po.followup(f).quantity,10);
 assert.throws(()=>po.followup({...f,quantity:0}),/quantity/);
 assert.throws(()=>po.followupEvent({kind:'CONFIRMED_LINE',externalReceipt:'r',occurredAtUtc:f.occurredAtUtc,performedBy:'seller'}),/actual source PO line/);
});
