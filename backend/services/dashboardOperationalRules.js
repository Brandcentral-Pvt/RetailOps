'use strict';
// Versioned, deterministic operational rules. Unknown inputs are never
// replaced with zeros. No automatic remediation or persistent alert writes.
const POLICY=Object.freeze({version:'operations-v1',historyDays:30,reportDays:7,reportLagDays:2,staleHours:48,oosWarnPct:10,oosCriticalPct:25,scoreWeights:{stock:40,catalog:30,gms:15,ads:15},minScoreWeight:70});
const n=v=>v==null?null:Number(v);
const pct=(a,b)=>a!=null&&b>0?Math.round(a/b*1000)/10:null;
const dateDays=(a,b)=>a&&b?Math.round((Date.parse(a)-Date.parse(b))/86400000):null;
function feed(row,today){
 const latest=row?.LatestDate||null,observed=n(row?.ObservedDays)??0;
 const gap=dateDays(today,latest);
 return {latestDate:latest,observedDays:observed,expectedDays:POLICY.reportDays,lagDays:gap,
  state:latest==null?'unknown':gap<0?'unknown':gap>POLICY.reportLagDays?'stale':observed<POLICY.reportDays?'partial':'current'};
}
function shapeTasks(r){
 if(!r)return {total:0,open:0,overdue:0,slaBreached:0,completed30d:0,completedWithDue30d:0,onTime30d:0,onTimePct:null,reworked30d:0};
 const completed=n(r.Completed30d),known=n(r.CompletedWithDue30d),onTime=n(r.OnTime30d);
 return {total:n(r.Total),open:n(r.OpenTasks),overdue:n(r.Overdue),slaBreached:n(r.SlaBreached),
  completed30d:completed,completedWithDue30d:known,onTime30d:onTime,onTimePct:pct(onTime,known),reworked30d:n(r.Reworked30d)};
}
function shapeRun(r){
 if(!r)return null;
 const status=String(r.Status||'UNKNOWN').toUpperCase();
 const state=['FAILED','ABORTED','TIMEOUT','CANCELLED'].includes(status)?'failed':['RUNNING','STARTING','PENDING','QUEUED'].includes(status)?'running':status==='COMPLETED'?(n(r.FailedAsins)>0?'partial':'completed'):status==='SKIPPED'?'skipped':'unknown';
 return {id:r.Id,status,state,startedAt:r.StartedAt||null,endedAt:r.EndedAt||null,ageHours:n(r.AgeHours),totalAsins:n(r.TotalAsins),failedAsins:n(r.FailedAsins),processedAsins:n(r.ProcessedAsins)};
}
function shapeSeller(row,inputs){
 const {today,gms,ads,tasks,live,scraper,alerts,canTasks,canSync,adsApplicable}=inputs;
 const active=n(row.ActiveRows)??0,known=n(row.KnownStock)??0,observed=n(row.ScrapeObserved)??0,fresh=n(row.FreshRows)??0,oos=n(row.OosRows)??0;
 const catalog={total:n(row.CatalogRows)??0,active,knownStock:known,outOfStock:oos,oosPct:pct(oos,known),scrapeObserved:observed,fresh,stale:n(row.StaleRows)??0,unknownScrape:active-observed,freshPct:pct(fresh,observed),lastScrapedAt:row.LastScrapedAt||null};
 const sources={gms:feed(gms,today),ads:adsApplicable?feed(ads,today):{state:'not_applicable',latestDate:null,observedDays:null,expectedDays:null,lagDays:null}};
 const task=canTasks?shapeTasks(tasks):null;
 const sync=canSync?{live:shapeRun(live),scraper:shapeRun(scraper)}:null;
 const alert={unacknowledged:n(alerts?.OpenAlerts)??0,critical:n(alerts?.CriticalAlerts)??0};
 const evidence={
  stock:{weight:40,value:active>0&&known===active?100-catalog.oosPct:null},
  catalog:{weight:30,value:active>0&&observed===active?catalog.freshPct:null},
  gms:{weight:15,value:sources.gms.state==='unknown'?null:Math.min(100,sources.gms.observedDays/POLICY.reportDays*100)},
  ads:{weight:15,value:['unknown','not_applicable'].includes(sources.ads.state)?null:Math.min(100,sources.ads.observedDays/POLICY.reportDays*100)}
 };
 const available=Object.values(evidence).filter(v=>v.value!=null);
 const weight=available.reduce((s,v)=>s+v.weight,0);
 const score=weight>=POLICY.minScoreWeight?Math.round(available.reduce((s,v)=>s+v.weight*v.value,0)/weight):null;
 const risks=[];
 const add=(code,severity,message,action,panel)=>risks.push({id:row.SellerId+':'+code,code,sellerId:row.SellerId,sellerName:row.SellerName||row.SellerId,severity,message,action,panel});
 if(catalog.oosPct!=null&&catalog.oosPct>=POLICY.oosWarnPct)add('stock',catalog.oosPct>=POLICY.oosCriticalPct?'critical':'warning',oos+' of '+known+' active catalog rows with known last-reported availability are out of stock.','Review affected listings and replenish stock.','ops-catalog');
 if(catalog.stale>0)add('catalog_stale','warning',catalog.stale+' active catalog rows have not been refreshed in '+POLICY.staleHours+' hours.','Investigate catalog refresh and sync history.','ops-seller-health');
 if(active>0&&(catalog.unknownScrape>0||known<active))add('catalog_unknown','info',(active-known)+' active rows lack recognized stock status; '+catalog.unknownScrape+' lack a valid refresh timestamp.','Verify source observations before interpreting catalog health.','ops-seller-health');
 for(const [key,f] of Object.entries(sources)){
  if(f.state==='not_applicable')continue;
  const name=key==='gms'?'GMS':'Ads';
  if(f.state==='stale')add(key+'_stale','warning',name+' latest observed report date is '+f.latestDate+'.','Check the source report and import coverage.','ops-source-freshness');
  else if(f.state==='partial')add(key+'_partial','info',name+' has '+f.observedDays+' of '+f.expectedDays+' recent completed reporting days.','Check missing reporting dates.','ops-source-freshness');
  else if(f.state==='unknown'&&active>0)add(key+'_unknown','info',name+' has no verified observation in the last '+POLICY.historyDays+' days.','Confirm whether this seller should receive this feed.','ops-source-freshness');
 }
 if(task?.slaBreached>0)add('sla_breached','critical',task.slaBreached+' open task instances are marked SLA breached.','Review breached tasks and assign recovery actions.','ops-tasks');
 if(task?.overdue>0)add('tasks_overdue','warning',task.overdue+' open task instances are past due.','Review overdue tasks and update ownership or due dates.','ops-tasks');
 for(const [key,run] of Object.entries(sync||{})){
  if(!run)continue;
  if(run.state==='failed'||run.state==='partial')add(key+'_run',run.state==='failed'?'critical':'warning',key+' latest recorded seller run: '+run.status+(run.failedAsins>0?' ('+run.failedAsins+' failed ASINs)':'' )+'.','Inspect the recorded run and recover only confirmed failures.','ops-sync-history');
  else if(run.state==='running'&&run.ageHours>=POLICY.staleHours)add(key+'_long_running','warning',key+' seller run remains active after '+Math.floor(run.ageHours)+' hours.','Check whether the recorded run is still progressing.','ops-sync-history');
 }
 if(alert.critical>0)add('alerts_critical','critical',alert.critical+' unacknowledged critical/error alerts recorded.','Review the recorded alerts.','ops-alerts');
 else if(alert.unacknowledged>0)add('alerts_open','warning',alert.unacknowledged+' unacknowledged alerts recorded.','Review the recorded alerts.','ops-alerts');
 const severity=risks.some(r=>r.severity==='critical')?'critical':risks.some(r=>r.severity==='warning')?'attention':score==null||risks.some(r=>r.severity==='info')?'unknown':'healthy';
 return {sellerId:row.SellerId,sellerName:row.SellerName,marketplace:row.Marketplace,health:{score,observedWeight:weight,maxWeight:adsApplicable?100:85,severity,evidence},catalog,sources,tasks:task,sync,alerts:alert,risks};
}
function summarize(sellers){
 const priority={critical:0,warning:1,info:2};
 const risks=sellers.flatMap(s=>s.risks).sort((a,b)=>priority[a.severity]-priority[b.severity]||a.sellerName.localeCompare(b.sellerName)||a.id.localeCompare(b.id));
 const counts={critical:0,warning:0,info:0};
 for(const risk of risks)counts[risk.severity]++;
 return {sellerCount:sellers.length,healthCounts:sellers.reduce((acc,s)=>{acc[s.health.severity]=(acc[s.health.severity]||0)+1;return acc;},{}),riskCounts:counts,riskCount:risks.length,risks};
}
module.exports={POLICY,feed,shapeTasks,shapeRun,shapeSeller,summarize};
