'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const bbx=require('../services/pems/replacementBuyBoxContract');
const {commandInput}=require('../services/pems/replacementExecutionPersistence');
const policy={context:bbx.CONTEXT,maxObservationAgeMinutes:60,merchantMappings:[{sellerId:'s1',merchantIds:['OUR1']},{sellerId:'s2',merchantIds:['OUR2']}]};
const item=listings=>({asin:'B000000001',offersV2:{listings}});
const marked=(id='OUR1',flag=true)=>({isBuyBoxWinner:flag,merchantInfo:{id,name:'Same name'},price:{money:{amount:125,currency:'INR'}}});
test('no first-offer fallback, boolean coercion, name matching or ambiguous winner acceptance',()=>{
  for(const i of [item([marked('OUR1',false)]),item([marked('OUR1','true')]),item([marked('OUR1'),marked('OUR2')]),item([{isBuyBoxWinner:true,merchantInfo:{name:'Same name'}}]),{buyBoxes:[marked()]}])assert.equal(bbx.normalizeRawOffer(i).kind,'UNKNOWN');
  assert.equal(bbx.normalizeRawOffer(item([marked()])).winnerMerchantId,'OUR1');
});
test('fresh comparable seller-specific observation determines outcome; receipt alone never does',()=>{
  const t='2026-12-01T09:00:00.000Z',now='2026-12-01T09:30:00.000Z';
  const v={...bbx.normalizeRawOffer(item([marked()])),context:bbx.CONTEXT,observedAt:t};
  assert.equal(bbx.outcome(v,['OUR1'],now,60),'WON');
  assert.equal(bbx.outcome(v,['OUR2'],now,60),'LOST');
  assert.equal(bbx.outcome({...v,observedAt:null,receivedAt:now},['OUR1'],now,60),'UNKNOWN');
  assert.equal(bbx.outcome(v,['OUR1'],now,5),'UNKNOWN');
  assert.equal(bbx.outcome({...v,context:'OTHER'},['OUR1'],now,60),'UNKNOWN');
  assert.equal(bbx.outcome({...v,kind:'NO_FEATURED_OFFER'},['OUR1'],now,60),'NO_FEATURED_OFFER');
  assert.equal(bbx.outcome({...v,observedAt:'2026-12-01T10:00:00.000Z'},['OUR1'],now,60),'UNKNOWN');
});
test('policy requires explicit unique merchant mappings and bounded freshness',()=>{
  assert.equal(bbx.policy(policy),policy);
  assert.throws(()=>bbx.assertMappings(policy,[{Id:'s3'}]),{code:'TASK_BBX_MAPPING_REQUIRED'});
  for(const p of [{...policy,merchantMappings:[]},{...policy,merchantMappings:[{sellerId:'s1',merchantIds:['Same Name']}]},{...policy,maxObservationAgeMinutes:0},{...policy,context:'OTHER'}])assert.throws(()=>bbx.policy(p),{status:400});
});
test('employee actions cannot submit an observed winner, proof status or recovery claim',()=>{
  const a={itemId:'item1',observationId:null,reason:'INVENTORY',disposition:'WAITING_SELLER',note:'Await seller confirmation'};
  assert.equal(bbx.action(a).reason,'INVENTORY');
  assert.throws(()=>bbx.action({...a,outcome:'WON'}),{status:400});
  assert.throws(()=>bbx.action({...a,disposition:'RECOVERED'}),{status:400});
  assert.throws(()=>commandInput({requestId:'r',expectedRevision:0,command:'BBX_ACTION',buyBoxAction:{...a,actorId:'admin'}}),{status:400});
  assert.ok(commandInput({requestId:'r',expectedRevision:0,command:'BBX_ACTION',buyBoxAction:a}).commandHash);
});
test('provider capture is hard disabled in production',()=>{
  const keys=['NODE_ENV','PEMS_REPLACEMENT_FOUNDATION_ENABLED','PEMS_REPLACEMENT_BBX_CAPTURE_ENABLED'];const old=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  try{process.env.NODE_ENV='production';keys.slice(1).forEach(k=>process.env[k]='true');assert.equal(bbx.captureEnabled(),false);}
  finally{for(const k of keys){if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}}
});
