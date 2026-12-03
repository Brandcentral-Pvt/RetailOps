'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const p=require('../services/tasks/r12PerformancePolicy');
const config=p.policy({currency:'INR',rankMetric:'orderedRevenue',cohortPercent:80,declinePercent:10,ratingThreshold:4,maxCatalogAgeMinutes:1440,maxRangeDays:31,maxCatalogItems:5000,includeAds:false,includeTargets:true,allowMissingTarget:true,manualChecks:[],fallbackQueue:'PERFORMANCE_REVIEW'});
const now='2026-12-03T12:00:00Z';
const g=(currentRevenue='100',previousRevenue='200',currentDays=1,previousDays=1)=>p.gms({currentRevenue,previousRevenue,currentUnits:'2',previousUnits:'4',currentDays,previousDays},1);
const row=(key,revenue='100',seller='s1',over={})=>({subjectKey:'CATALOG:'+key,kind:'CATALOG',sellerId:seller,marketplace:'amazon.in',catalogId:key,mappingStatus:'UNIQUE',catalog:{freshness:'CURRENT',rating:4.3},gms:g(revenue,'100'),ads:{status:'NOT_CONFIGURED'},target:null,issueRefs:[],flags:[],...over});
const basic=(r,more={})=>({subjectKey:r.subjectKey,disposition:'NO_ACTION',note:'Reviewed the complete source evidence',manualChecks:[],findings:[],...more});
const follow=(r,more={})=>basic(r,{disposition:'FOLLOW_UP',ownerId:'worker',dueAtUtc:'2026-12-03T13:00:00Z',nextAction:'Investigate and document remaining condition',...more});
test('explicit INR, reviewed ranking, source and cutoff policies; equal preceding period',()=>{
 assert.throws(()=>p.policy({...config,currency:'USD'}),/INR/);
 assert.throws(()=>p.policy({...config,ratingThreshold:3.5}),/4.0/);
 assert.throws(()=>p.policy({...config,includeTargets:false,allowMissingTarget:false}),/disabled target/);
 const w=p.window({startDate:'2026-12-01',endDate:'2026-12-03'},config,'2026-12-03');
 assert.deepEqual(w.current,{from:'2026-12-01',to:'2026-12-03',days:3});
 assert.deepEqual(w.previous,{from:'2026-11-28',to:'2026-11-30',days:3});
 assert.throws(()=>p.window({startDate:'2026-12-03',endDate:'2026-12-04'},config,'2026-12-03'),/bounded/);
});
test('unknown facts, observed zeros and comparable period variance are distinct',()=>{
 const a=p.gms(null,2);assert.equal(a.currentRevenue,null);assert.equal(a.currentCoverage,'NO_FACTS');assert.equal(a.revenueChangePct,null);
 const b=g('0','100');assert.equal(b.currentRevenue,'0');assert.equal(b.revenueChangePct,-100);
 assert.equal(g('100','0').revenueChangePct,null);
 assert.equal(g('100','-100').revenueChangePct,null);
 assert.equal(g('100','200').revenueChangePct,-50);
 assert.equal(p.gms({currentRevenue:'100',previousRevenue:'200',currentUnits:'1',previousUnits:'2',currentDays:1,previousDays:2},2).revenueChangePct,null);
});
test('80 percent priority cohort uses full observed positive seller population and retains unknowns',()=>{
 const items=[row('a1','60'),row('a2','30'),row('a3','10'),row('a4','0'),row('a5',null),row('a6','-10'),row('a7','900','s2')];
 const result=p.cohort(items,config),first=result.summaries.find(x=>x.sellerId==='s1');
 assert.equal(first.priorityItems,2);assert.equal(first.priorityContributionPct,'90');assert.equal(first.eligibleItems,6);assert.equal(first.unknownItems,1);assert.equal(first.nonPositiveItems,2);assert.equal(first.fullCoverage,false);
 assert.deepEqual(result.rows.filter(x=>x.sellerId==='s1'&&x.cohort.state==='PRIORITY').map(x=>x.catalogId),['a1','a2']);
 assert.equal(result.rows.length,items.length);assert.equal(result.rows.find(x=>x.catalogId==='a7').cohort.rank,1);
});
test('low rating, stale catalog, material decline and existing issue become flags, not proven causes',()=>{
 const r=row('a1','40','s1',{catalog:{freshness:'STALE',rating:3.8},gms:g('40','100'),issueRefs:[{kind:'OOS',id:'incident1',state:'OPEN'}]});
 const flags=p.flags(r,config,'TOP_ASIN_MONITORING');for(const key of ['CATALOG_FRESHNESS','RATING_BELOW_4','GMS_MATERIAL_DECLINE','EXISTING_ISSUE'])assert.ok(flags.includes(key));
 assert.ok(p.flags(r,config,'GMS_ANALYSIS').includes('EXISTING_ISSUE'));
 assert.throws(()=>p.reviewInput(basic({...r,flags}),{...r,flags},config,now),/accountable/);
});
test('hypotheses and observed conditions require different evidence',()=>{
 const r=row('a1');
 const hypothesis={category:'INVENTORY',certainty:'HYPOTHESIS',note:'Potential stock related cause',sourceReceipt:null,observedAtUtc:null};
 const d=p.reviewInput(follow(r,{findings:[hypothesis]}),r,config,now);assert.equal(d.findings[0].certainty,'HYPOTHESIS');
 assert.throws(()=>p.reviewInput(follow(r,{findings:[{...hypothesis,sourceReceipt:'unsupported'}]}),r,config,now),/unverified/);
 assert.throws(()=>p.reviewInput(follow(r,{findings:[{...hypothesis,certainty:'OBSERVED_CONDITION'}]}),r,config,now),/receipt/);
 const actual={...hypothesis,certainty:'OBSERVED_CONDITION',sourceReceipt:'portal-receipt',observedAtUtc:'2026-12-03T11:00:00Z'};
 assert.equal(p.reviewInput(follow(r,{findings:[actual]}),r,config,now).findings[0].sourceReceipt,'portal-receipt');
});
test('reviewed manual checks account for unknown, freshness and attribution',()=>{
 const r=row('a1'),q={...config,manualChecks:['LQS']};
 assert.throws(()=>p.reviewInput(basic(r),r,q,now),/every reviewed manual check/);
 const unknown={category:'LQS',state:'UNKNOWN',note:'No approved source',sourceReceipt:null,observedAtUtc:null};
 assert.throws(()=>p.reviewInput(basic(r,{manualChecks:[unknown]}),r,q,now),/accountable/);
 assert.equal(p.reviewInput(follow(r,{manualChecks:[unknown]}),r,q,now).manualChecks[0].state,'UNKNOWN');
 const normal={category:'LQS',state:'OBSERVED_NORMAL',note:'Checked actual source',sourceReceipt:'receipt1',observedAtUtc:'2026-12-03T11:00:00Z'};
 assert.equal(p.reviewInput(basic(r,{manualChecks:[normal]}),r,q,now).disposition,'NO_ACTION');
 assert.throws(()=>p.reviewInput(basic(r,{manualChecks:[{...normal,observedAtUtc:'2026-11-30T00:00:00Z'}]}),r,q,now),/freshness/);
});
test('link only exact existing issues, unresolved or expired work cannot silently complete',()=>{
 const r=row('a1','100','s1',{flags:['EXISTING_ISSUE'],issueRefs:[{kind:'OOS',id:'old1',state:'OPEN'}]});
 assert.throws(()=>p.reviewInput(follow(r,{disposition:'LINK_EXISTING',linkedIssue:{kind:'OOS',id:'other'}}),r,config,now),/existing exact/);
 const decision=p.reviewInput(follow(r,{disposition:'LINK_EXISTING',linkedIssue:{kind:'OOS',id:'old1'}}),r,config,now);
 assert.deepEqual(decision.linkedIssue,{kind:'OOS',id:'old1'});
 assert.equal(p.disposition([r],[],config,now).complete,false);
 assert.equal(p.disposition([r],[decision],config,now).complete,true);
 assert.equal(p.disposition([r],[decision],config,'2026-12-03T14:00:00Z').complete,false);
 const seller={...r,kind:'SELLER',subjectKey:'SELLER:s1',target:{status:'MISSING_TARGET'}};
 const review=p.reviewInput(follow(seller),seller,config,now);
 assert.equal(p.disposition([seller],[review],{...config,allowMissingTarget:false},now).complete,false);
});
