'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const p=require('../services/tasks/r13ReportPolicy'),artifact=require('../services/tasks/r13ReportArtifact');
const now='2026-12-03T12:00:00Z',reportDate='2026-12-03';
const ads=p.policy({profileKey:'ADS_WALLET_REPORT',currency:'INR',timeZone:'Asia/Kolkata',lagDays:2,cutoffLocal:'09:00',includeToday:false,adsSource:'NORMALIZED_ADBREW_CSV',walletMaxAgeMinutes:120,allowIncomplete:true,distributionRequired:true,materialChangePct:20,asinLimit:10,fallbackQueue:'REPORT_REVIEW'});
const gms=p.policy({...ads,profileKey:'GMS_DAILY_REPORT',lagDays:1,adsSource:'NOT_APPLICABLE',includeToday:true});
const brand={sellerId:'s1',sellerName:'Brand One',walletAccountRef:'account1',walletThresholdMinor:50000};
const row=(date,revenue='100',units='2',over={})=>({date,orderedRevenue:revenue,orderedUnits:units,shippedRevenue:'80',shippedCOGS:'40',shippedUnits:'1',customerReturns:'0',...over});
const one={from:'2026-12-01',to:'2026-12-01',days:1,partial:false};
const wallet=(more={})=>({kind:'BALANCE_OBSERVED',accountRef:'account1',observedAtUtc:'2026-12-03T11:00:00Z',receipt:'balance-receipt',note:'Actual wallet balance observed',balanceMinor:0,...more});
const claim={kind:'RECHARGE_CLAIMED',accountRef:'account1',observedAtUtc:'2026-12-03T11:30:00Z',receipt:'claim-receipt',note:'Seller claimed recharge',rechargeMinor:80000,conversationId:'thread1'};
const source={sellerId:'s1',sellerName:'Brand <One>',reportDate,performancePeriod:one,capturedAtUtc:now,ads:{status:'OBSERVED_DAYS_COMPLETE',source:'NORMALIZED_ADBREW_CSV',totals:{spend:'10',sales:'50',totalSales:'100'},ratios:{acos:{value:'20'},tacos:{value:'10'},roas:{value:'5'}}},sales:p.summarize([row('2026-12-01')],one),issueRefs:[]};
const action=flag=>({flag,ownerId:'worker',dueAtUtc:'2026-12-03T13:00:00Z',nextAction:'Follow up and verify actual source',conversationId:['LOW_BALANCE','RECHARGE_UNVERIFIED'].includes(flag)?'thread1':null});
const narrative=(flags=[])=>({shareSummary:'Seller-facing report summary <script>unsafe</script>',internalNote:'PRIVATE_INTERNAL_EVIDENCE',findings:[],actions:flags.map(action)});
test('variant identity, exact IST cutoff and reviewed reporting lag',()=>{
 assert.throws(()=>p.policy({...ads,profileKey:'GMS_DAILY_REPORT'}),/match variant/);
 assert.throws(()=>p.policy({...ads,currency:'USD'}),/INR/);
 assert.throws(()=>p.reportPeriods(reportDate,ads,'2026-12-03T03:00:00Z'),/cutoff/);
 assert.equal(p.reportPeriods(reportDate,ads,now).performance.from,'2026-12-01');
 assert.throws(()=>p.reportPeriods('2026-12-04',ads,now),/future/);
});
test('GMS windows are equal-length, optional today is partial, first-day MTD is not invented',()=>{
 const x=p.reportPeriods(reportDate,gms,now);
 assert.deepEqual([x.yesterday.from,x.previousDay.from,x.last7.from,x.previous7.from],['2026-12-02','2026-12-01','2026-11-26','2026-11-19']);
 assert.equal(x.last7.days,7);assert.equal(x.previous7.days,7);assert.equal(x.mtd.from,'2026-12-01');assert.equal(x.mtd.to,'2026-12-02');
 assert.equal(x.mtdPriorYear.to,'2025-12-02');assert.equal(x.today.partial,true);
 const first=p.reportPeriods('2026-12-01',gms,now);assert.equal(first.mtd,null);assert.equal(first.mtdPriorYear,null);assert.equal(first.mtdComparisonStatus,'NO_CLOSED_DAY_THIS_MONTH');
});
test('normalized Adbrew rows preserve unknown vs zero and exact seller account date currency',()=>{
 const raw=p.headers.join(',')+'\n'+'s1,account1,2026-12-01,INR,0,50,100,source-1';
 const x=p.importAds(raw,[brand],one);assert.equal(x.rows[0].totals.spend,'0');assert.equal(x.rows[0].ratios.acos.value,'0');assert.equal(x.rows[0].ratios.roas.value,null);
 assert.equal(x.sourceHash,p.bytesHash(raw));
 const missing=p.importAds(raw.replace(',0,50,100,',',,50,100,'),[brand],one);assert.equal(missing.rows[0].totals.spend,null);assert.equal(missing.rows[0].status,'MISSING_METRIC');
 assert.throws(()=>p.importAds(raw+'\ns1,account1,2026-12-01,INR,0,50,100,source-2',[brand],one),/Duplicate/);
 for(const bad of [raw.replace('account1','foreign'),raw.replace('INR','USD'),raw.replace('2026-12-01','2026-12-02'),raw.replace('s1,','s2,')])assert.throws(()=>p.importAds(bad,[brand],one),/foreign/);
});
test('GMS ordered and shipped metrics stay separate and comparisons never fabricate missing or zero baseline growth',()=>{
 const current=p.summarize([row('2026-12-01')],one),zero=p.summarize([row('2026-12-01','0','0')],one),missing=p.summarize([],one);
 assert.equal(current.metrics.orderedRevenue,'100');assert.equal(current.metrics.shippedRevenue,'80');assert.equal(current.metrics.asp,'50');
 assert.equal(p.compare(current,zero).growthPct,null);assert.equal(p.compare(current,zero).variance,'100');
 assert.equal(p.compare(zero,current).growthPct,-100);assert.equal(p.compare(current,missing).growthPct,null);
 assert.equal(p.summarize([row('2026-12-01')],{...one,partial:true}).status,'PARTIAL_DAY');
});
test('MTD achievement uses stored full-month target and no inferred pacing',()=>{
 const m=p.summarize([row('2026-12-01')],one),d={targetId:'t1',sellerId:'s1',month:'2026-12',goalType:'GMS',targetType:'MONTHLY',target:'1000'};
 const t=p.target([d],m,'2026-12');assert.equal(t.achievementPct,'10');assert.equal(t.pacingStatus,'NOT_CONFIGURED');
 assert.equal(p.target([],m,'2026-12').status,'MISSING_TARGET');assert.equal(p.target([{...d,target:'0'}],m,'2026-12').achievementPct,null);
 assert.equal(p.target([d,{...d,targetId:'t2'}],m,'2026-12').status,'CONFLICTING_OR_INVALID_TARGET');
});
test('missing wallet is not zero, recharge claim is unverified until a later actual observation',()=>{
 assert.equal(p.walletState([],brand,ads,reportDate,now).balanceMinor,null);
 const low=p.walletInput(wallet(),brand,reportDate,now),claimed=p.walletInput(claim,brand,reportDate,now);
 assert.equal(p.walletState([low],brand,ads,reportDate,now).status,'LOW_BALANCE');
 const pending=p.walletState([low,claimed],brand,ads,reportDate,now);assert.equal(pending.status,'RECHARGE_UNVERIFIED');assert.equal(pending.balanceMinor,0);
 const later=p.walletInput(wallet({balanceMinor:80000,observedAtUtc:'2026-12-03T11:45:00Z',receipt:'later-balance'}),brand,reportDate,now);
 const recovered=p.walletState([low,claimed,later],brand,ads,reportDate,now);assert.equal(recovered.recharge.state,'LATER_BALANCE_OBSERVED');assert.equal(recovered.status,'OBSERVED_BALANCE');
 assert.equal(recovered.independentlyVerified,false);
 assert.throws(()=>p.walletInput({...claim,balanceMinor:80000},brand,reportDate,now),/not a balance/);
 assert.throws(()=>p.walletInput(wallet({observedAtUtc:'2026-12-02T11:00:00Z'}),brand,reportDate,now),/report-date/);
 assert.equal(p.walletState([low],{...brand,walletThresholdMinor:null},ads,reportDate,now).low,null);
});
test('every exception is accounted, stale or missing source remains blocked unless reviewed policy permits it',()=>{
 const w=p.walletState([],brand,ads,reportDate,now),flags=p.flags(source,w,ads);
 assert.ok(flags.includes('MISSING_BALANCE'));assert.throws(()=>p.narrative(narrative(),source,w,ads,now),/Every report exception/);
 const n=p.narrative(narrative(flags),source,w,ads,now);assert.equal(p.readiness(source,w,n,ads,now).status,'READY_WITH_EXCEPTIONS');assert.equal(p.readiness(source,w,n,{...ads,allowIncomplete:false},now).ready,false);
 const low=p.walletState([p.walletInput(wallet(),brand,reportDate,now)],brand,ads,reportDate,now);
 assert.throws(()=>p.narrative({...narrative(['LOW_BALANCE']),actions:[{...action('LOW_BALANCE'),conversationId:null}]},source,low,ads,now),/seller communication/);
 assert.equal(p.readiness(source,w,n,ads,'2026-12-03T14:00:00Z').ready,false);
});
test('printable report is seller isolated, escaped, immutable and excludes private evidence',()=>{
 const w=p.walletState([p.walletInput(wallet({balanceMinor:70000}),brand,reportDate,now)],brand,ads,reportDate,now);
 const n=p.narrative(narrative(),source,w,ads,now);
 const a=artifact.build({source,wallet:w,narrative:n,readiness:p.readiness(source,w,n,ads,now),profileKey:ads.profileKey,reportDate,captureHash:'a'.repeat(64),revision:4});
 assert.ok(a.html.includes('Brand &lt;One&gt;'));assert.ok(a.html.includes('&lt;script&gt;unsafe&lt;/script&gt;'));assert.ok(!a.html.includes('<script>'));
 assert.ok(!a.html.includes('PRIVATE_INTERNAL_EVIDENCE'));assert.ok(!a.html.includes('balance-receipt'));assert.equal(a.hash,p.bytesHash(a.html));assert.ok(a.fileName.endsWith('.html'));
});
test('delivery attempts require exact approval time and outstanding send, failed attempts can retry',()=>{
 const base={artifactHash:'a'.repeat(64),destinationId:'thread1',receipt:'send-1',note:'Actual send evidence',occurredAtUtc:'2026-12-03T11:40:00Z'},approval='2026-12-03T11:35:00Z';
 assert.throws(()=>p.deliveryInput({...base,kind:'CONFIRMED_MANUAL'},null,approval,now),/outstanding/);
 const sent=p.deliveryInput({...base,kind:'ATTEMPTED'},null,approval,now);assert.equal(sent.attempt,1);
 const failed=p.deliveryInput({...base,kind:'FAILED',receipt:'failure',occurredAtUtc:'2026-12-03T11:45:00Z'},sent,approval,now);
 const retry=p.deliveryInput({...base,kind:'ATTEMPTED',receipt:'send-2',occurredAtUtc:'2026-12-03T11:50:00Z'},failed,approval,now);assert.equal(retry.attempt,2);
 const delivered=p.deliveryInput({...base,kind:'CONFIRMED_MANUAL',receipt:'delivery',occurredAtUtc:'2026-12-03T11:55:00Z'},retry,approval,now);assert.equal(delivered.independentlyVerified,false);
 assert.throws(()=>p.deliveryInput({...base,kind:'ATTEMPTED',occurredAtUtc:'2026-12-03T11:59:00Z'},delivered,approval,now),/terminal/);
});
