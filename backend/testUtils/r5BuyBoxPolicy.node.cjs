'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const contracts=require('../services/tasks/r5BuyBoxPolicy');

const now='2026-12-02T12:00:00.000Z';
const submitted='2026-12-02T11:00:00.000Z';
const config=()=>({context:contracts.CONTEXT,maxObservationAgeMinutes:60,
  verificationDelayMinutes:5,retryIntervalMinutes:10,deadlineMinutes:90,maxAttempts:5,
  requiredSuccesses:2,fallbackQueue:'OPERATIONS_ESCALATION',
  merchantMappings:[{sellerId:'sellerA',merchantIds:['A001','A002']}]});
const expected={sellerId:'sellerA',catalogId:'catalogA',asinCode:'B012345678',marketplace:'amazon.in'};
const proof=()=>({trust:'PROVIDER_ATTESTED',adapterKey:'VERIFIED_PROVIDER',
  providerRequestId:'request-2',context:contracts.CONTEXT,
  sellerId:'sellerA',catalogId:'catalogA',asinCode:'B012345678',marketplace:'amazon.in',
  kind:'MARKED_WINNER',winnerMerchantId:'A001',requestStartedAtUtc:'2026-12-02T11:48:00.000Z',
  observedAtUtc:'2026-12-02T11:50:00.000Z',receivedAtUtc:'2026-12-02T11:51:00.000Z'});
function assess(value,options={}){return contracts.assess({
  proof:value,mapping:['A001','A002'],asOfUtc:now,submittedAtUtc:submitted,
  policy:config(),expected,...options});
}
test('merchant matching requires exact uppercase pinned merchant IDs',()=>{
  const p=contracts.policy(config());
  assert.equal(p.merchantMappings[0].merchantIds.length,2);
  assert.equal(assess(proof()).decision,'WON');
  assert.equal(assess({...proof(),winnerMerchantId:'A0011'}).decision,'LOST');
  assert.equal(assess({...proof(),winnerMerchantId:'a001'}).decision,'UNKNOWN');
  assert.equal(assess({...proof(),kind:'NO_FEATURED_OFFER',winnerMerchantId:null}).decision,'NO_FEATURED_OFFER');
});
test('no trust, no timestamp, no context or stale observation never means recovered',()=>{
  const cases=[
    null,{...proof(),trust:'MANUAL_ATTESTATION'},
    {...proof(),observedAtUtc:null},
    {...proof(),context:'CREATORS_DEFAULT_US'},
    {...proof(),sellerId:'sellerB'},
    {...proof(),catalogId:'catalogB'},
    {...proof(),asinCode:'B098765432'},
    {...proof(),marketplace:'amazon.com'},
    {...proof(),observedAtUtc:'2026-12-01T11:50:00.000Z'},
    {...proof(),requestStartedAtUtc:'2026-12-02T10:30:00.000Z'},
    {...proof(),kind:'UNKNOWN',winnerMerchantId:'A001'},
    {...proof(),winnerMerchantId:null},
    {...proof(),observedAtUtc:'2027-09-01T00:00:00.000Z'},
  ];
  for(const item of cases)assert.notEqual(assess(item).decision,'WON',JSON.stringify(item));
});
test('policy cannot invent provider timing, defaults or escalation recipients',()=>{
  assert.throws(()=>contracts.policy({...config(),merchantMappings:[]}));
  assert.throws(()=>contracts.policy({...config(),verificationDelayMinutes:0}));
  assert.throws(()=>contracts.policy({...config(),maxAttempts:1,requiredSuccesses:2}),
    /Verification attempts must allow/);
  assert.doesNotThrow(()=>contracts.policy({...config(),maxAttempts:2,requiredSuccesses:2}));
  assert.throws(()=>contracts.policy({...config(),maxObservationAgeMinutes:null}));
  assert.throws(()=>contracts.policy({...config(),deadlineMinutes:1}));
  assert.throws(()=>contracts.policy({...config(),requiredSuccesses:5,deadlineMinutes:10}));
  assert.throws(()=>contracts.policy({...config(),fallbackQueue:''}));
  assert.throws(()=>contracts.policy({...config(),merchantMappings:[
    {sellerId:'sellerA',merchantIds:['A001']},{sellerId:'sellerA',merchantIds:['A002']}]}));
  assert.throws(()=>contracts.policy({...config(),merchantMappings:[
    {sellerId:'sellerA',merchantIds:['a001']}]}));
});
test('employee cause is a hypothesis unless a direct external reference is supplied',()=>{
  const basic={itemId:'itemA',reason:'PRICE',evidenceLevel:'SUSPECTED',
    disposition:'INVESTIGATING',note:'Investigate offer status'};
  assert.equal(contracts.action(basic).evidenceLevel,'SUSPECTED');
  assert.throws(()=>contracts.action({...basic,evidenceLevel:'EXTERNALLY_CONFIRMED'}));
  assert.throws(()=>contracts.action({...basic,evidenceLevel:'EXTERNALLY_CONFIRMED',
    caseReference:'EXACT_CASE_45'}),/verified case-source receipt/);
});
test('timestamp parsing fails safely on invalid values',()=>{
  assert.ok(Number.isNaN(contracts.timestamp('2026-02-30T00:00:00.000Z')));
  assert.ok(Number.isNaN(contracts.timestamp(null)));
  assert.ok(Number.isFinite(contracts.timestamp(now)));
});

test('server-managed monitoring has no typed merchant mappings or client timing input',()=>{
  const p=contracts.managedPolicy({policy:{sources:{maxAgeMinutes:60},escalation:{}}});
  assert.equal(p.catalogMonitoring,true);
  assert.equal(p.maxObservationAgeMinutes,60);
  assert.equal(p.verificationDelayMinutes,15);
  assert.equal(p.retryIntervalMinutes,30);
  assert.equal(p.deadlineMinutes,240);
  assert.equal(p.maxAttempts,8);
  assert.equal(p.requiredSuccesses,2);
  assert.equal(p.fallbackQueue,'OPERATIONS_ESCALATION');
  assert.deepEqual(p.merchantMappings,[]);
  assert.equal(contracts.hash(contracts.policy(JSON.parse(JSON.stringify(p)))),contracts.hash(p));
  assert.equal(assess(proof(),{policy:p,mapping:[]}).decision,'UNKNOWN');
  assert.throws(()=>contracts.policy({...p,merchantMappings:config().merchantMappings}));
  assert.throws(()=>contracts.managedPolicy({policy:{sources:{maxAgeMinutes:1}}}));
  assert.equal(contracts.policy(config()).catalogMonitoring,undefined);
});
