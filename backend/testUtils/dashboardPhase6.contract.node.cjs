'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {POLICY,feed,shapeSeller,shapeRun,summarize,shapeTasks}=require('../services/dashboardOperationalRules');
const {buildOperationalBatch,permissionsFor,readOperationalIntelligence}=require('../services/dashboardOperationalIntelligence');
const today='2026-04-04';
const catalog={SellerId:'s1',SellerName:'Seller One',Marketplace:'amazon.in',CatalogRows:10,ActiveRows:10,KnownStock:10,OosRows:0,ScrapeObserved:10,FreshRows:10,StaleRows:0};
const allDays={LatestDate:'2026-04-03',ObservedDays:7};
const base={today,gms:allDays,ads:allDays,adsApplicable:true,canTasks:true,canSync:true};
test('freshness is observed report date and missing observations are not zero-sales facts',()=>{
 assert.equal(feed(null,today).state,'unknown');
 assert.equal(feed({LatestDate:'2026-04-01',ObservedDays:2},today).state,'stale');
 assert.equal(feed({LatestDate:today,ObservedDays:2},today).state,'partial');
 assert.equal(feed(allDays,today).state,'current');
 assert.equal(feed({LatestDate:'2026-04-05',ObservedDays:7},today).state,'unknown');
});
test('health score requires sufficient known weight, with explicit component evidence',()=>{
 const healthy=shapeSeller(catalog,base);
 assert.equal(healthy.health.score,100);
 assert.equal(healthy.health.severity,'healthy');
 assert.equal(healthy.health.observedWeight,100);
 const unknown=shapeSeller({...catalog,KnownStock:1,ScrapeObserved:0,FreshRows:0},{...base,gms:null,ads:null});
 assert.equal(unknown.health.score,null);
 assert.equal(unknown.health.severity,'unknown');
 assert.ok(unknown.risks.some(r=>r.code==='catalog_unknown'));
 const notApplicable=shapeSeller(catalog,{...base,adsApplicable:false});
 assert.equal(notApplicable.sources.ads.state,'not_applicable');
 assert.equal(notApplicable.health.maxWeight,85);
 assert.equal(notApplicable.health.score,100);
 assert.ok(!notApplicable.risks.some(r=>r.code.startsWith('ads_')));
});
test('risk priority and task/sync outcomes remain distinct from financial scores',()=>{
 const risk=shapeSeller({...catalog,OosRows:4,FreshRows:4,StaleRows:6},{...base,
 tasks:{Total:5,OpenTasks:3,Overdue:2,SlaBreached:1,Completed30d:2,CompletedWithDue30d:1,OnTime30d:1,Reworked30d:1},
 live:{Id:'live1',Status:'FAILED',FailedAsins:2,AgeHours:1},
 scraper:{Id:'scrape1',Status:'COMPLETED',FailedAsins:1,AgeHours:2},alerts:{OpenAlerts:2,CriticalAlerts:1}});
 assert.equal(risk.health.severity,'critical');
 assert.equal(risk.tasks.onTimePct,100);assert.equal(risk.tasks.completedWithDue30d,1);
 assert.equal(risk.sync.scraper.state,'partial');assert.equal(risk.sync.live.state,'failed');
 assert.equal(risk.risks.find(r=>r.code==='stock').severity,'critical');
 assert.ok(risk.risks.every(r=>r.id.startsWith('s1:')&&r.action&&r.panel));
 const summary=summarize([risk]);assert.equal(summary.riskCounts.critical,4);assert.equal(summary.risks[0].severity,'critical');
 assert.equal(shapeTasks(null).onTimePct,null);
 assert.equal(shapeRun({Status:'STOPPED'}).state,'unknown');
 assert.equal(shapeRun(null),null);
});
test('scope and module permissions are enforced in SQL, not just hidden in UI',async()=>{
 const scope={isGlobal:false,unrestricted:false,empty:false,sellerIds:['s1']};
 const denied=permissionsFor({role:{name:'admin'},permissions:['dashboard_view']});
 assert.deepEqual(denied,{tasks:false,sync:false});
 const q=buildOperationalBatch(scope,denied);
 assert.match(q,/s.Id IN \(@dashSeller_0\)/);
 assert.match(q,/u.SellerId IN \(@dashSeller_0\)/);
 assert.doesNotMatch(q,/PemsTaskInstances|LiveSyncSellerDetails|ScraperSellerDetails/);
 const allowed=buildOperationalBatch(scope,permissionsFor({permissions:['*']}));
 assert.match(allowed,/JOIN #OpSellers s ON s.SellerId=t.SellerId/);
 assert.match(allowed,/WHERE ISNULL\(t.Source,''\)<>'REPLACEMENT'/);
 assert.match(allowed,/d.SellerId=s.SellerId/);
 assert.doesNotMatch(allowed,/ErrorMessage|DetailsJson|AsinsJson/);
 const empty=await readOperationalIntelligence({pool:{request(){assert.fail('empty scope touched SQL');}},scope:{empty:true},user:{permissions:['*']}});
 assert.equal(empty.sellerCount,0);assert.deepEqual(empty.risks,[]);
});
test('scoped read uses exact configured Ads context and exposes no forbidden detail',async()=>{
 const scope={isGlobal:false,unrestricted:false,empty:false,sellerIds:['s1']};
 const calls=[];
 const recordsets=[[{Today:today,AsOf:'2026-04-04T10:00:00'}],[catalog],[{SellerId:'s1',...allDays}],
 [{SellerId:'s1',Marketplace:'amazon.com',Currency:'USD',LatestDate:today,ObservedDays:7},{SellerId:'s1',Marketplace:'amazon.in',Currency:'INR',LatestDate:'2026-04-01',ObservedDays:1}],[],[],[],[]];
 const pool={request:()=>({input(k,t,v){calls.push([k,v]);return this;},async query(sql){calls.push(sql);return {recordsets};}})};
 const d=await readOperationalIntelligence({pool,sql:{VarChar:'varchar'},scope,user:{permissions:['dashboard_view']}});
 assert.deepEqual(calls[0],['dashSeller_0','s1']);
 assert.equal(d.sellers[0].sources.ads.state,'stale');assert.equal(d.sellers[0].tasks,null);assert.equal(d.sellers[0].sync,null);
 assert.ok(!d.risks.some(r=>r.code.startsWith('tasks_')||r.code.startsWith('sla_')));
 assert.equal(d.policy.version,POLICY.version);assert.equal(d.clock,'database_business_clock');
});
