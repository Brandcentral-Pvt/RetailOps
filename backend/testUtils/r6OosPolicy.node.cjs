'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const r6 = require('../services/tasks/r6OosPolicy');

const now = '2026-12-02T12:00:00.000Z';
const submittedAtUtc = '2026-12-02T11:00:00.000Z';
const identity = Object.freeze({
  sellerId: 'sellerA', marketplace: 'amazon.in',
  catalogId: 'catalogA', asin: 'B012345678'
});
const policy = (overrides={}) => ({
  marketplace: 'amazon.in',
  sourcePriority: ['RETAILOPS','BRAND_CENTRAL','VENDOR_CENTRAL'],
  maxAgeMinutesBySource: { RETAILOPS:30, BRAND_CENTRAL:60, VENDOR_CENTRAL:90 },
  recoveryBasis: 'BOTH',
  minimumQuantity: 1, followUpMinutes: 60, escalationAfterMinutes: 180,
  ...overrides
});
const source = (sourceType, more={}) => ({
  source: sourceType, ...identity, sku:'SKU-A',
  quantity:null, availability:'UNAVAILABLE',
  observedAtUtc:'2026-12-02T11:50:00.000Z',
  receivedAtUtc:'2026-12-02T11:51:00.000Z',
  referenceId:'receipt-' + sourceType, provenance:'REPORT', ...more
});
const select = (sources,sourceName,other={}) =>
  r6.select({policy:policy(),observations:sources,expected:identity,
    asOfUtc:now,selectedSource:sourceName,...other});
const proof = (changes={}) => ({
  trust:'PROVIDER_ATTESTED',adapterKey:'SIGNED_ADAPTER',
  requestId:'request-A',requestStartedAtUtc:'2026-12-02T11:47:00.000Z',
  observation:source('BRAND_CENTRAL',{
    quantity:10, availability:'AVAILABLE',provenance:'PROVIDER',
    ...changes
  })
});

test('source policy never invents frequency, freshness, source order or recovery basis',()=>{
  assert.throws(()=>r6.policy({}),/source|marketplace/i);
  assert.throws(()=>r6.policy(policy({recoveryBasis:null})),/recovery criterion/i);
  assert.throws(()=>r6.policy(policy({maxAgeMinutesBySource:{RETAILOPS:30}})),/freshness/i);
  assert.throws(()=>r6.policy(policy({sourcePriority:['VENDOR_CENTRAL','RETAILOPS','BRAND_CENTRAL']})),/fallback/i);
  assert.throws(()=>r6.policy(policy({escalationAfterMinutes:30})),/Escalation/i);
  assert.equal(r6.policy(policy()).recoveryBasis,'BOTH');
});
test('Vendor Central is unavailable on AJIO, never guessed from Amazon rules',()=>{
  const allowed=r6.policy(policy({
    marketplace:'ajio',sourcePriority:['BRAND_CENTRAL','RETAILOPS'],
    maxAgeMinutesBySource:{BRAND_CENTRAL:30,RETAILOPS:60}
  }));
  assert.equal(allowed.marketplace,'ajio');
  assert.throws(()=>r6.policy(policy({marketplace:'ajio'})),/fallback/i);
});
test('known availability is not interchangeable with physical quantity',()=>{
  assert.equal(r6.evidenceState(r6.observation(source('RETAILOPS',{quantity:null,availability:'UNAVAILABLE'}))),'OUT_OF_STOCK');
  assert.equal(r6.evidenceState(r6.observation(source('RETAILOPS',{quantity:null,availability:'UNKNOWN'}))),'UNKNOWN');
  assert.equal(r6.evidenceState(r6.observation(source('BRAND_CENTRAL',{quantity:0,availability:'UNKNOWN'}))),'OUT_OF_STOCK');
  assert.equal(r6.evidenceState(r6.observation(source('RETAILOPS',{quantity:10,availability:'UNKNOWN'}))),'QUANTITY_ONLY');
  assert.equal(r6.evidenceState(r6.observation(source('RETAILOPS',{quantity:10,availability:'UNAVAILABLE'}))),'CONFLICT');
  assert.equal(r6.evidenceState(r6.observation(source('RETAILOPS',{quantity:0,availability:'AVAILABLE'}))),'CONFLICT');
});
test('stale reports are not silently made fresh by a recent receipt',()=>{
  const old=source('BRAND_CENTRAL',{
    observedAtUtc:'2026-11-30T00:00:00.000Z',
    receivedAtUtc:'2026-12-02T11:58:00.000Z'
  });
  const x=select([old],'BRAND_CENTRAL');
  assert.equal(x.status,'DATA_UNAVAILABLE');
  assert.equal(x.readings[1].state,'STALE');
});
test('two primary sources disagreeing are blocked rather than resolved by precedence',()=>{
  const x=select([
    source('RETAILOPS',{quantity:null,availability:'UNAVAILABLE'}),
    source('BRAND_CENTRAL',{quantity:4,availability:'AVAILABLE'})
  ],'RETAILOPS');
  assert.equal(x.status,'CONFLICT');
  assert.equal(x.selected,null);
});
test('an explicitly selected primary source may be used without requiring three uploads',()=>{
  const x=select([source('RETAILOPS')],'RETAILOPS');
  assert.equal(x.status,'OUT_OF_STOCK');
  assert.equal(x.selected.source,'RETAILOPS');
  assert.equal(x.readings[1].state,'MISSING');
});
test('Vendor Central backup requires missing or unusable primaries and a recorded reason',()=>{
  const vendor=source('VENDOR_CENTRAL',{quantity:0});
  assert.throws(()=>select([vendor],'VENDOR_CENTRAL'),/Document/i);
  assert.throws(()=>select([source('RETAILOPS'),vendor],'VENDOR_CENTRAL',
    {fallbackReason:'Both portals unavailable due outage'}),/primary sources/i);
  const result=select([vendor],'VENDOR_CENTRAL',
    {fallbackReason:'Brand Central and Retail Ops unavailable during access outage'});
  assert.equal(result.status,'OUT_OF_STOCK');
  assert.equal(result.diagnostic,'BACKUP_WITH_DOCUMENTED_REASON');
});
test('source, marketplace and seller identity are never inferred from a display name',()=>{
  assert.throws(()=>select([source('RETAILOPS',{sellerId:'other'})],'RETAILOPS'),/Cross-seller/i);
  assert.throws(()=>select([source('RETAILOPS',{asin:'B999999999'})],'RETAILOPS'),/Cross-seller/i);
  assert.throws(()=>select([source('RETAILOPS',{marketplace:'ajio'})],'RETAILOPS'),/Cross-seller/i);
});
test('missing provider timestamp cannot create a valid observation for recovery',()=>{
  const p=proof({observedAtUtc:null});
  const x=r6.verifyRecovery({policy:policy(),expected:identity,submittedAtUtc,asOfUtc:now,proof:p});
  assert.equal(x.recovered,false);
  assert.equal(x.state,'UNVERIFIED');
});
test('manual or report evidence cannot verify recovery even with a positive quantity',()=>{
  for(const changed of [{trust:'MANUAL_ATTESTATION'},{
    observation:source('BRAND_CENTRAL',{quantity:9,availability:'AVAILABLE',provenance:'REPORT'})
  }]){
    const p={...proof(),...changed};
    const outcome=r6.verifyRecovery({policy:policy(),expected:identity,submittedAtUtc,asOfUtc:now,proof:p});
    assert.equal(outcome.recovered,false);
  }
});
test('the configured recovery basis is independent and never defaults from quantities',()=>{
  const x=proof();
  const verify=(p,provider)=>r6.verifyRecovery({policy:p,expected:identity,
    submittedAtUtc,asOfUtc:now,proof:provider});
  assert.equal(verify(policy(),x).state,'VERIFIED_RECOVERED');
  assert.equal(verify(policy(),proof({quantity:null,availability:'AVAILABLE'})).recovered,false);
  assert.equal(verify(policy({recoveryBasis:'SELLABILITY'}),proof({quantity:null,availability:'AVAILABLE'})).recovered,true);
  assert.equal(verify(policy({recoveryBasis:'QUANTITY'}),proof({quantity:5,availability:'UNKNOWN'})).recovered,true);
  assert.equal(verify(policy({recoveryBasis:'SELLABILITY'}),proof({quantity:5,availability:'UNAVAILABLE'})).state,'CONFLICT');
  assert.equal(verify(policy({minimumQuantity:20}),x).recovered,false);
});
test('missing required stock fields stay unverified instead of falsely reporting an OOS loss',()=>{
  const check=(p,observation)=>r6.verifyRecovery({
    policy:p,expected:identity,submittedAtUtc,asOfUtc:now,proof:proof(observation)
  });
  assert.equal(check(policy(),{quantity:null,availability:'AVAILABLE'}).state,'UNVERIFIED');
  assert.equal(check(policy(),{quantity:10,availability:'UNKNOWN'}).state,'UNVERIFIED');
  assert.equal(check(policy({recoveryBasis:'SELLABILITY'}),
    {quantity:10,availability:'UNKNOWN'}).state,'UNVERIFIED');
  assert.equal(check(policy({recoveryBasis:'QUANTITY'}),
    {quantity:null,availability:'AVAILABLE'}).state,'UNVERIFIED');
  assert.equal(check(policy({recoveryBasis:'QUANTITY'}),
    {quantity:0,availability:'UNKNOWN'}).state,'NOT_RECOVERED');
});
test('trusted verification is fenced to exact current identities and post-submission evidence',()=>{
  const verify=(p)=>r6.verifyRecovery({policy:policy(),expected:identity,submittedAtUtc,asOfUtc:now,proof:p});
  assert.equal(verify(proof({sellerId:'sellerB'})).state,'UNVERIFIED');
  assert.equal(verify(proof({catalogId:'catalogB'})).state,'UNVERIFIED');
  assert.equal(verify(proof({asin:'B999999999'})).state,'UNVERIFIED');
  assert.equal(verify(proof({marketplace:'ajio'})).state,'UNVERIFIED');
  assert.equal(verify(proof({observedAtUtc:'2026-12-02T10:30:00.000Z',
    receivedAtUtc:'2026-12-02T10:32:00.000Z'})).state,'UNVERIFIED');
});
test('a cached observation predating its own verified fetch cannot certify recovery',()=>{
  const invalidRequest=r6.verifyRecovery({
    policy:policy(),expected:identity,submittedAtUtc,asOfUtc:now,
    proof:{...proof(),requestStartedAtUtc:'2026-12-02T10:45:00.000Z'}
  });
  assert.equal(invalidRequest.recovered,false);
  const observationBeforeRequest=r6.verifyRecovery({
    policy:policy(),expected:identity,submittedAtUtc,asOfUtc:now,
    proof:{...proof(),requestStartedAtUtc:'2026-12-02T11:52:00.000Z'}
  });
  assert.equal(observationBeforeRequest.recovered,false);
});
test('invalid or rolled-over UTC timestamps fail closed',()=>{
  assert.ok(Number.isNaN(r6.instant('2026-02-30T11:00:00.000Z')));
  assert.ok(Number.isNaN(r6.instant('2026-12-02')));
  assert.ok(Number.isNaN(r6.instant(null)));
  assert.ok(Number.isFinite(r6.instant(now)));
});
