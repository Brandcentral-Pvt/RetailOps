'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const actions=require('../services/tasks/r6OosActions');
const item=()=>({itemId:'item1',disposition:'INVESTIGATING',
  sourceKey:'MANUAL',note:'Checked seller inventory and recorded next actions'});
test('employee actions preserve exact incident and do not claim recovery',()=>{
 const a=actions.action(item());
 assert.equal(a.itemId,'item1');
 assert.equal(Object.hasOwn(a,'recovered'),false);
 assert.equal(a.externalReceipt,null);
 assert.equal(a.etaDate,null);
});
test('confirmed replenishment commitment requires explicit ETA',()=>{
 assert.throws(()=>actions.action({...item(),disposition:'REPLENISHMENT_CONFIRMED'}),/ETA/i);
 assert.equal(actions.action({...item(),disposition:'REPLENISHMENT_CONFIRMED',
   etaDate:'2026-12-15'}).etaDate,'2026-12-15');
});
test('recording seller contact requires a traceable receipt',()=>{
 assert.throws(()=>actions.action({...item(),disposition:'SELLER_CONTACTED'}),/receipt/i);
 assert.equal(actions.action({...item(),disposition:'SELLER_CONTACTED',
   externalReceipt:'email-msg-123'}).externalReceipt,'email-msg-123');
});
test('rejects extra client-owned proof flags and invalid statuses',()=>{
 for(const extra of [{recovered:true},{businessOutcome:'VERIFIED_RECOVERED'},
   {verified:true},{providerProof:{trust:'PROVIDER_ATTESTED'}}])
   assert.throws(()=>actions.action({...item(),...extra}),/Unsupported/i);
 assert.throws(()=>actions.action({...item(),disposition:'COMPLETE'}));
 assert.throws(()=>actions.action({...item(),sourceKey:'OTHER'}));
 assert.throws(()=>actions.action({...item(),note:'a'}));
});
test('calendar validation rejects impossible or rollover dates',()=>{
 assert.equal(actions.isoDate('2026-12-15'),true);
 assert.equal(actions.isoDate('2026-02-30'),false);
 assert.equal(actions.isoDate('2026-01-99'),false);
 assert.throws(()=>actions.action({...item(),etaDate:'2026-02-30'}));
});
