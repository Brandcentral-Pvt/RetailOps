'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const asp=require('../services/tasks/r7AspPolicy');
const config=()=>({currency:'INR',taxBasis:'INCLUSIVE',unitBasis:'EACH',
 tolerancePaise:500,baselineSource:'ACCOUNTING_CENTRAL',
 observationSources:['BRAND_CENTRAL','RETAILOPS'],
 maxObservationAgeMinutes:1440,recheckCriterion:'WITHIN_APPROVED_TOLERANCE',
 handoffMode:'DOCUMENTED_EXTERNAL',fallbackQueue:'PRICING_ESCALATION'});
const base=()=>({sellerId:'s1',marketplace:'amazon.in',catalogId:'a1',
 asin:'B000000001',approvedPaise:10000,currency:'INR',taxBasis:'INCLUSIVE',
 unitBasis:'EACH',effectiveAtUtc:'2026-12-01T09:00:00.000Z'});
const reading=(pricePaise=10000)=>({
 pricePaise,currency:'INR',taxBasis:'INCLUSIVE',unitBasis:'EACH',
 source:'BRAND_CENTRAL',observedAtUtc:'2026-12-03T08:00:00.000Z',
 receiptId:'portal-123',provenance:'REPORT'});
const check=(observed,approved=base(),policy=config(),at='2026-12-03T08:30:00.000Z')=>
 asp.compare({config:policy,base:approved,reading:observed,nowUtc:at});
test('INR five rupees is inclusive at both boundaries, one paisa outside is an exception',()=>{
 for(const delta of [-500,-499,0,499,500]){
   const result=check(reading(10000+delta));
   assert.equal(result.status,'IN_TOLERANCE');
   assert.equal(result.deltaPaise,delta);
   assert.equal(result.absoluteVariancePaise,Math.abs(delta));
 }
 for(const delta of [-501,501]){
   const result=check(reading(10000+delta));
   assert.equal(result.status,'EXCEPTION');
   assert.equal(result.deltaPaise,delta);
   assert.equal(result.absoluteVariancePaise,501);
 }
});
test('money is paise safe and does not round ambiguous floating amounts',()=>{
 assert.equal(asp.money('100.00'),10000);
 assert.equal(asp.money('0.00'),0);
 assert.equal(asp.display(-501),'-5.01');
 assert.equal(asp.display(500),'5.00');
 for(const v of [100.00,5,'5','5.0','5.001','1,000.00','-1.00','NaN','Infinity']){
   assert.throws(()=>asp.money(v));
 }
});
test('approved baseline metadata is required and source identity cannot be guessed',()=>{
 const valid={sellerId:'s1',marketplace:'amazon.in',catalogId:'a1',
 asin:'B000000001',price:'100.00',currency:'INR',taxBasis:'INCLUSIVE',
 unitBasis:'EACH',effectiveAtUtc:'2026-11-01T00:00:00.000Z',
 approvedVersion:'AC-2026-11',accountingReceipt:'accounting-approval-abc',
 documentHash:'a'.repeat(64)};
 assert.equal(asp.baseline(valid).pricePaise,10000);
 for(const variant of [
   {documentHash:''},{approvedVersion:null},{price:undefined},
   {taxBasis:'UNKNOWN'},{currency:'USD'},{asin:'fake'},
   {receivedFrom:'unknown'},{effectiveAtUtc:'2026-02-30T00:00:00.000Z'}
 ]){
   assert.throws(()=>asp.baseline({...valid,...variant}));
 }
});
test('unsupported tax treatment, unit basis or currency remain unavailable, not zero',()=>{
 assert.equal(check(reading(),{...base(),currency:'USD'}).status,'UNAVAILABLE');
 assert.equal(check({...reading(),taxBasis:'EXCLUSIVE'}).status,'UNAVAILABLE');
 assert.equal(check({...reading(),unitBasis:'PACK'}).status,'UNAVAILABLE');
 assert.equal(check(null).reason,'PRICE_EVIDENCE_MISSING');
 assert.equal(check(reading(),null).status,'UNAVAILABLE');
 assert.equal(check(reading(),{...base(),approvedPaise:null}).status,'UNAVAILABLE');
});
test('future approved effective date and stale reports never create exceptions',()=>{
 assert.equal(check(reading(12000),{...base(),
   effectiveAtUtc:'2026-12-04T00:00:00.000Z'}).status,'UNAVAILABLE');
 assert.equal(check(reading(12000),base(),config(),
   '2026-12-05T08:30:00.000Z').reason,'STALE_ASP_OBSERVATION');
});
test('non-INR tolerance, missing tax basis or guessable source is rejected at publication',()=>{
 for(const override of [
   {currency:'USD'},{taxBasis:null},{unitBasis:null},{tolerancePaise:501},
   {baselineSource:'MANUAL'},{recheckCriterion:'EXACT_MATCH'},
   {handoffMode:'AUTO_VENDOR_WRITE'},{observationSources:['ANY']},
   {fallbackQueue:''},{maxObservationAgeMinutes:0}
 ])assert.throws(()=>asp.policy({...config(),...override}));
});
test('an employee cannot submit provider proof or invent an external signed observation',()=>{
 const v={itemId:'item1',price:'103.00',currency:'INR',taxBasis:'INCLUSIVE',
   unitBasis:'EACH',source:'BRAND_CENTRAL',observedAtUtc:'2026-12-03T09:00:00.000Z',
   receiptId:'brand-price-report-01',provenance:'REPORT',
   note:'Observed portal ASP after the pricing list effective date'};
 assert.equal(asp.observed(v).pricePaise,10300);
 for(const other of [
   {provenance:'PROVIDER'},{providerProof:true},
   {source:'ACCOUNTING_CENTRAL'},{price:'103.001'},
   {sourceReceiptHash:'invented'},{currency:'USD'},{taxBasis:'UNKNOWN'}
 ])assert.throws(()=>asp.observed({...v,...other}));
});
test('post vendor recheck must occur after correction, never certify a manual report',()=>{
 const result=asp.recheck({config:config(),base:base(),
   reading:reading(10500),recordedAtUtc:'2026-12-03T07:00:00.000Z',
   nowUtc:'2026-12-03T08:30:00.000Z'});
 assert.equal(result.correctionStatus,'RECHECK_REPORTED_WITHIN_TOLERANCE');
 assert.equal(result.certifiedPriceCorrection,false);
 const mismatch=asp.recheck({config:config(),base:base(),
   reading:reading(10501),recordedAtUtc:'2026-12-03T07:00:00.000Z',
   nowUtc:'2026-12-03T08:30:00.000Z'});
 assert.equal(mismatch.correctionStatus,'RECHECK_STILL_MISMATCHED');
 const early=asp.recheck({config:config(),base:base(),
   reading:reading(10100),recordedAtUtc:'2026-12-03T08:00:00.000Z',
   nowUtc:'2026-12-03T08:30:00.000Z'});
 assert.equal(early.correctionStatus,'INVALID_PRE_CORRECTION_OBSERVATION');
});
