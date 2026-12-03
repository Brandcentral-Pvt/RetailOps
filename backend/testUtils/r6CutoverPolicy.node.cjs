'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const cutover=require('../services/tasks/r6CutoverPolicy');
const item=()=>({
  itemId:'item1',incidentId:'old1',sellerId:'s1',marketplace:'amazon.in',
  catalogId:'a1',asin:'B000000001',
  catalogStatus:'Active',catalogSellerId:'s1',catalogAsin:'B000000001',
  sellerActive:true,sellerMarketplace:'amazon.in',taskStatus:'APPROVED',
  outcome:'VERIFIED',verificationState:'RECOVERED',proofId:'proof1',
  proofSource:'BRAND_CENTRAL',proofAdapterKey:'TEST_APPROVED_SOURCE',
  proofSellerId:'s1',proofMarketplace:'amazon.in',proofCatalogId:'a1',
  proofAsin:'B000000001',proofPolicyHash:'a'.repeat(64),
  proofJobSubmissionId:'sub1',submissionId:'sub1',
  submittedAtUtc:'2026-12-03T07:00:00.000Z',
  proofRequestStartedAtUtc:'2026-12-03T08:00:00.000Z',
  proofObservedAtUtc:'2026-12-03T08:01:00.000Z',
  proofReceivedAtUtc:'2026-12-03T08:02:00.000Z'
});
const legacy=()=>({
  Id:'old1',SellerId:'s1',Channel:'amazon.in',AsinCode:'B000000001',
  Status:'OPEN',EpisodeKey:'ongoing',UpdatedAt:'2026-12-03T07:59:00.000Z'
});
const observation=()=>({
  Id:'legacyobs1',Source:'BRANDCENTRAL',
  SourceTimestamp:'2026-12-03T07:50:00.000Z',
  RawQuantity:0,RawAvailability:'Currently unavailable.',
  RawStatus:'OUT_OF_STOCK'
});
const config=()=>({
  marketplace:'amazon.in',sourcePriority:['RETAILOPS','BRAND_CENTRAL','VENDOR_CENTRAL'],
  maxAgeMinutesBySource:{RETAILOPS:30,BRAND_CENTRAL:60,VENDOR_CENTRAL:90},
  recoveryBasis:'BOTH',minimumQuantity:1,followUpMinutes:60,escalationAfterMinutes:180
});
const run=(args={})=>cutover.assess({
  item:item(),legacy:legacy(),observation:observation(),
  config:config(),policyHash:'a'.repeat(64),atUtc:'2026-12-03T08:10:00.000Z',
  ...args
});
test('a fresh exact R6 proof and historical older OOS source are reviewable but never close the case',()=>{
  const a=run(),b=run();
  assert.equal(a.status,'EVIDENCE_MATCHED');
  assert.equal(a.evidenceMatched,true);
  assert.equal(a.allowLegacyClosure,false);
  assert.deepEqual(a.blockers,['LIVE_PROVIDER_CERTIFICATION_REQUIRED']);
  assert.equal(a.legacySignal.category,'OUT_OF_STOCK');
  assert.equal(a.snapshotHash,b.snapshotHash);
});
test('missing, stale or mismatched proof cannot be acknowledged as validated',()=>{
  for(const input of [
    {item:{...item(),proofId:null}},
    {item:{...item(),outcome:'ESCALATED'}},
    {item:{...item(),proofCatalogId:'wrong'}},
    {item:{...item(),proofPolicyHash:'f'.repeat(64)}},
    {item:{...item(),proofJobSubmissionId:'oldSubmission'}},
    {item:{...item(),taskStatus:'REWORK'}},
    {item:{...item(),proofRequestStartedAtUtc:'2026-12-03T06:00:00.000Z'}},
    {atUtc:'2026-12-03T10:01:00.000Z'}
  ]){
    const outcome=run(input);
    assert.equal(outcome.status,'HOLD');
    assert.equal(outcome.allowLegacyClosure,false);
  }
});
test('later legacy OOS evidence and ambiguous/undated newer source cannot silently disappear',()=>{
  const later='2026-12-03T08:07:00.000Z';
  assert.ok(run({observation:{...observation(),SourceTimestamp:later}})
    .blockers.includes('NEWER_LEGACY_OUT_OF_STOCK'));
  assert.ok(run({observation:{...observation(),Source:'BAD_UNMAPPED'}})
    .blockers.includes('UNMAPPED_LEGACY_SOURCE'));
  assert.ok(run({observation:{...observation(),SourceTimestamp:null}})
    .blockers.includes('UNTRACKED_LEGACY_OBSERVATION_TIME'));
  assert.ok(run({observation:null}).blockers.includes('LEGACY_SOURCE_HISTORY_MISSING'));
});
test('current seller and incident identity changes block cutover even with a positive proof',()=>{
  const cases=[
    {legacy:{...legacy(),Id:'reopenedEpisode'}},
    {legacy:{...legacy(),Channel:'ajio'}},
    {legacy:{...legacy(),Status:'WAIVED'}},
    {item:{...item(),sellerActive:false}},
    {item:{...item(),catalogStatus:'Archived'}},
    {item:{...item(),sellerMarketplace:'ajio'}}
  ];
  for(const entry of cases)assert.equal(run(entry).status,'HOLD');
});
test('conservative timestamp and source mapping never turn null inventory into zero stock',()=>{
  assert.equal(cutover.legacySignal({
    ...observation(),RawQuantity:null,RawAvailability:null,RawStatus:null
  }).category,'UNKNOWN');
  assert.equal(cutover.legacySignal({...observation(),
    Source:'VENDORCENTRAL'}).source,'VENDOR_CENTRAL');
  assert.equal(cutover.legacySignal({...observation(),Source:'BRANDCENTRAL'}).source,'BRAND_CENTRAL');
});
test('review command accepts only audited decisions, nonempty reasons and a current evidence digest',()=>{
  const review={itemId:'item1',snapshotHash:'a'.repeat(64),
    decision:'ACKNOWLEDGED',reason:'Reviewed seller, incident and provider source evidence.'};
  assert.deepEqual(cutover.decision(review),review);
  for(const extra of [{proof:{trust:'PROVIDER_ATTESTED'}},{closeIncident:true},{actorId:'admin'}])
    assert.throws(()=>cutover.decision({...review,...extra}));
  assert.throws(()=>cutover.decision({...review,decision:'CLOSE_INCIDENT'}));
  assert.throws(()=>cutover.decision({...review,reason:'ok'}));
  assert.throws(()=>cutover.decision({...review,snapshotHash:'old-hash'}));
});
test('changing critical proof facts or legacy source rows changes the evidence fingerprint',()=>{
  const original=run().snapshotHash;
  assert.notEqual(run({item:{...item(),proofAdapterKey:'DIFFERENT_ADAPTER'}}).snapshotHash,original);
  assert.notEqual(run({observation:{...observation(),RawQuantity:4}}).snapshotHash,original);
  assert.notEqual(run({legacy:{...legacy(),UpdatedAt:'2026-12-03T08:02:00.000Z'}}).snapshotHash,original);
});
