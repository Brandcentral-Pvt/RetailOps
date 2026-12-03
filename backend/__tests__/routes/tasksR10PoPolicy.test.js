'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const po=require('../../services/tasks/r10PoPolicy');
const crypto=require('node:crypto');
const policy={timeZone:'Asia/Kolkata',workdays:[1,2,3,4,5],
 receiveWeekday:1,confirmWeekday:4,receiveCutoffLocal:'13:30',
 confirmCutoffLocal:'17:00',eligibleFcCodes:['ISK3'],currency:'INR',
 accountsQueue:'ACCOUNTS',disputeQueue:'BM_REVIEW',allowPartialLines:true};
const base={sellerId:'seller_1',marketplace:'IN',sourceAccountId:'vendor-1',
 externalPoId:'PO-100',externalLineId:'1',asin:'B012345678',fcCode:'ISK3',
 currency:'INR',orderedQuantity:20,approvedUnitMinor:12345,
 approvedPriceRef:'accounting-price-1',sourceObservedAtUtc:'2026-12-07T07:00:00Z',
 poCloseAtUtc:'2026-12-17T07:00:00Z',sourceReceipt:'portal-export-1',
 sourceBatchHash:crypto.createHash('sha256').update('file').digest('hex')};
const e=(kind,more={})=>({kind,actorId:'employee-1',
 occurredAtUtc:'2026-12-07T08:00:00Z',externalReceipt:'portal-receipt',...more});
test('reviewed policy never assumes ISK3, clock, currency or work calendar',()=>{
 assert.deepEqual(po.policy(policy).eligibleFcCodes,['ISK3']);
 assert.throws(()=>po.policy({...policy,eligibleFcCodes:[]}),/FC eligibility/);
 assert.throws(()=>po.policy({...policy,timeZone:'Not-A-Timezone'}),/IANA/);
 assert.throws(()=>po.policy({...policy,confirmCutoffLocal:'tomorrow'}),/cutoff/i);
});
test('exact line identifiers and approved FC restriction',()=>{
 const l=po.line(base,policy);
 assert.equal(po.identity(l),po.identity({...l,sourceReceipt:'later'}));
 assert.notEqual(po.identity(l),po.identity({...l,sourceAccountId:'another'}));
 assert.throws(()=>po.line({...base,fcCode:'OTHER'},policy),/FC/);
 assert.throws(()=>po.line({...base,orderedQuantity:-1},policy),/quantity/);
});
test('replay does not reset seller acceptance and changed source is blocked',()=>{
 const initial=po.prepareImport([base],policy);
 assert.equal(initial[0].acceptedQuantity,0);
 const old={...initial[0].line,acceptedQuantity:12};
 assert.equal(po.prepareImport([base],policy,[old])[0].acceptedQuantity,12);
 assert.equal(po.prepareImport([base],policy,[old])[0].result,'EXISTING_UNCHANGED');
 assert.equal(po.prepareImport([{...base,orderedQuantity:21}],policy,[old])[0].result,
  'CONFLICT_REQUIRES_REVIEW');
 assert.throws(()=>po.prepareImport([base,base],policy),/Duplicate/);
});
test('Monday receipt and Thursday confirmation use local approved calendar',()=>{
 assert.deepEqual(po.checkpoint('2026-12-07T07:00:00Z',policy),{
  receive:'ON_TIME',confirm:'NOT_SCHEDULED_DAY',workday:true});
 assert.equal(po.checkpoint('2026-12-07T09:00:00Z',policy).receive,'AFTER_CUTOFF');
 assert.equal(po.checkpoint('2026-12-10T11:31:00Z',policy).confirm,'AFTER_CUTOFF');
});
test('price dispute and accounting handoff gate invoices',()=>{
 assert.throws(()=>po.state([e('INVOICE_RECORDED',{quantity:1})],20),/handoff/);
 assert.throws(()=>po.state([e('IMPORT_ACCEPTED'),
  e('SELLER_ACCEPTED',{quantity:20}),e('PRICE_DISPUTED'),
  e('ACCOUNTS_HANDOFF_REQUESTED')],20),/disputed/);
 const good=[e('IMPORT_ACCEPTED'),e('SELLER_ACCEPTED',{quantity:12}),
  e('PRICE_DISPUTED'),e('PRICE_CORRECTED'),
  e('ACCOUNTS_HANDOFF_REQUESTED'),e('ACCOUNTS_HANDOFF_ACCEPTED'),
  e('INVOICE_RECORDED',{quantity:7})];
 assert.equal(po.state(good,20).invoicedQuantity,7);
 assert.equal(po.state(good,20).invoiceReady,true);
 assert.throws(()=>po.state([...good,e('INVOICE_RECORDED',{quantity:6})],20),/exceeds/);
});
test('external request is not confirmation and closure blocks invoice readiness',()=>{
 const s=po.state([e('IMPORT_ACCEPTED'),e('SELLER_ACCEPTED',{quantity:10}),
  e('ACCOUNTS_HANDOFF_REQUESTED'),e('ACCOUNTS_HANDOFF_ACCEPTED'),
  e('CLOSE_REQUESTED')],20);
 assert.equal(s.externalClosed,false);
 assert.equal(s.invoiceReady,true);
 assert.equal(po.state([e('IMPORT_ACCEPTED'),e('SELLER_ACCEPTED',{quantity:10}),
  e('ACCOUNTS_HANDOFF_REQUESTED'),e('ACCOUNTS_HANDOFF_ACCEPTED'),
  e('CLOSE_CONFIRMED')],20).invoiceReady,false);
 assert.throws(()=>po.state([e('EXCEPTION_RAISED')],20),/owner/);
});
