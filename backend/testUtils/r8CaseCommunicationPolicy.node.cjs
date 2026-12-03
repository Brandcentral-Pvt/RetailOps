'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const r8=require('../services/tasks/r8CaseCommunicationPolicy');
const settings=profile=>({
 clockMode:'ELAPSED_UTC',
 responseTargetsMinutes:profile==='SUPPORT_CASES'?null:{
   WHATSAPP:120,PHONE:15,EMAIL:1440
 },
 meetingMode:'EXPLICIT_MEETING_TIME',
 approvedSourceKeys:['MANUAL_PORTAL','MANUAL_CONTACT','EXTERNAL_RECEIPT'],
 fallbackQueue:'OPERATIONS_ESCALATION',requiresNextAction:true
});
const caseData=()=>({
 sellerId:'s1',marketplace:'amazon.in',provider:'AMAZON',
 providerAccountId:'provider-account-a',externalCaseId:'case-12345',
 category:'OOS',subject:'Inventory is unavailable',
 description:'Current source report shows storefront availability exception.',
 ownerId:'worker',externalReceipt:'support-case-receipt-101',
 reportedAtUtc:'2026-12-03T06:00:00.000Z',
 nextAction:'Follow up with support about current status',
 nextFollowUpAtUtc:'2026-12-04T06:00:00.000Z'
});
const conversation=()=>({
 sellerId:'s1',marketplace:'amazon.in',
 sourceAccountId:'verified-seller-account',externalThreadId:'whatsapp-query-1001',
 contactLabel:'Saved seller contact',channel:'WHATSAPP',
 category:'OOS',ownerId:'worker',subject:'Request stock update today',
 receivedAtUtc:'2026-12-03T06:00:00.000Z',
 nextAction:'Request documented replenishment availability',
 nextFollowUpAtUtc:'2026-12-04T06:00:00.000Z',
 sourceReceipt:'incoming-whatsapp-1001',sourceKey:'MANUAL_CONTACT'
});
test('case policy needs explicitly allowed manual portal source and no invented case response SLA',()=>{
 const config=r8.config(settings('SUPPORT_CASES'),'SUPPORT_CASES');
 assert.equal(config.responseTargetsMinutes,null);
 assert.ok(config.approvedSourceKeys.includes('MANUAL_PORTAL'));
 assert.throws(()=>r8.config({...settings('SUPPORT_CASES'),
   approvedSourceKeys:['MANUAL_CONTACT']},'SUPPORT_CASES'));
 assert.throws(()=>r8.config({...settings('SUPPORT_CASES'),
   responseTargetsMinutes:{EMAIL:1440}},'SUPPORT_CASES'));
 assert.throws(()=>r8.config({...settings('SUPPORT_CASES'),
   clockMode:'BUSINESS_HOURS'},'SUPPORT_CASES'));
});
test('WhatsApp, phone and email response targets are reviewed numbers, never inferred',()=>{
 const cfg=r8.config(settings('SELLER_COMMUNICATION'),'SELLER_COMMUNICATION');
 assert.deepEqual(cfg.responseTargetsMinutes,{WHATSAPP:120,PHONE:15,EMAIL:1440});
 for(const val of [null,0,1.5,-1,43201]){
   assert.throws(()=>r8.config({...settings('SELLER_COMMUNICATION'),
     responseTargetsMinutes:{...settings('SELLER_COMMUNICATION').responseTargetsMinutes,
       PHONE:val}},'SELLER_COMMUNICATION'));
 }
});
test('response recorded at the deadline is on time; one millisecond later is late',()=>{
 const cfg=settings('SELLER_COMMUNICATION'),
   received='2026-12-03T08:00:00.000Z';
 const due=r8.due({profile:'SELLER_COMMUNICATION',channel:'WHATSAPP',
   receivedAtUtc:received,config:cfg});
 assert.equal(due,'2026-12-03T10:00:00.000Z');
 assert.equal(r8.responseState({receivedAtUtc:received,dueAtUtc:due,
   firstResponseAtUtc:due,nowUtc:'2026-12-03T10:15:00.000Z'}).state,'RESPONDED_ON_TIME');
 assert.equal(r8.responseState({receivedAtUtc:received,dueAtUtc:due,
   firstResponseAtUtc:'2026-12-03T10:00:00.001Z',
   nowUtc:'2026-12-03T10:15:00.000Z'}).state,'RESPONDED_LATE');
 const overdue=r8.responseState({receivedAtUtc:received,dueAtUtc:due,
   firstResponseAtUtc:null,nowUtc:'2026-12-03T10:00:00.001Z'});
 assert.equal(overdue.state,'OVERDUE_UNANSWERED');
 assert.equal(overdue.deliveryConfirmed,false);
 assert.equal(overdue.resolutionConfirmed,false);
});
test('phone and email targets remain separately configured; meetings require schedule',()=>{
 const cfg=settings('SELLER_COMMUNICATION'),at='2026-12-03T08:00:00.000Z';
 assert.equal(r8.due({profile:'SELLER_COMMUNICATION',channel:'PHONE',
   receivedAtUtc:at,config:cfg}),'2026-12-03T08:15:00.000Z');
 assert.equal(r8.due({profile:'SELLER_COMMUNICATION',channel:'EMAIL',
   receivedAtUtc:at,config:cfg}),'2026-12-04T08:00:00.000Z');
 assert.throws(()=>r8.due({profile:'SELLER_COMMUNICATION',
   channel:'MEETING',receivedAtUtc:at,config:cfg}));
 assert.equal(r8.due({profile:'SELLER_COMMUNICATION',channel:'MEETING',
   receivedAtUtc:at,meetingAtUtc:'2026-12-05T09:00:00.000Z',
   config:cfg}),'2026-12-05T09:00:00.000Z');
});
test('case and seller thread need exact scoped provider identities and manual receipts',()=>{
 assert.equal(r8.caseInput(caseData()).providerAccountId,'provider-account-a');
 assert.equal(r8.threadInput(conversation()).sourceAccountId,'verified-seller-account');
 for(const field of [{sellerId:'?'},{provider:'UNKNOWN'},{externalCaseId:''},
   {description:'test'},{claimedDelivery:true}]){
   assert.throws(()=>r8.caseInput({...caseData(),...field}));
 }
 for(const field of [{channel:'INSTAGRAM'},{sourceKey:'PROVIDER_CERTIFIED'},
   {externalThreadId:''},{businessResolved:true}]){
   assert.throws(()=>r8.threadInput({...conversation(),...field}));
 }
});
test('recording a message never implies actual delivery or independently verified business recovery',()=>{
 const event={eventType:'RESPONSE_RECORDED',
   eventAtUtc:'2026-12-03T08:00:00.000Z',sourceKey:'MANUAL_CONTACT',
   externalReceipt:'seller-email-reference-100',
   note:'An employee manually recorded their response in the seller portal',
   nextAction:'Request the additional external approval receipt',
   nextFollowUpAtUtc:'2026-12-04T08:00:00.000Z',
   businessVerified:false};
 assert.equal(r8.event(event,'CONVERSATION').businessVerified,false);
 for(const bad of [{businessVerified:true},{delivered:true},{deliveryStatus:'DELIVERED'},
   {eventType:'AUTOMATIC_REPLY_SENT'}])
   assert.throws(()=>r8.event({...event,...bad},'CONVERSATION'));
 assert.throws(()=>r8.event({...event,eventType:'REPLY_LOGGED'},'CONVERSATION'));
 assert.ok(r8.CASE_EVENTS.includes('PROVIDER_CLOSED_REPORTED'));
 assert.ok(!r8.CASE_STATES.includes('BUSINESS_RESOLVED'));
});
