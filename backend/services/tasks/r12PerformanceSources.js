'use strict';
// Read-only adapter over the same owner mapping, exact GMS projections, Ads
// aggregation and target-period logic used by the existing financial surfaces.
const {buildOwnerBatch}=require('../dashboardFinancialRead');
const {metricProjection,exactSum,percentage}=require('../dashboardFinancialMetrics');
const {aggregateProjection,shapeSummary}=require('../adsCanonicalMetrics');
const {targetPeriod,shapeTarget}=require('../dashboardTargets');
const {resolveContext}=require('../adsCanonicalScope');
const performance=require('./r12PerformancePolicy');
const {invalid,conflict}=require('./corePersistence');
const asText=(v,max=500)=>v==null?null:String(v).slice(0,max);
const number=v=>v==null||!Number.isFinite(Number(v))?null:Number(v);
const idKey=(seller,asin)=>JSON.stringify([seller,asin]);
const sourceScope=(portfolio)=>({unrestricted:false,empty:false,isGlobal:false,sellerIds:portfolio.map(s=>s.Id).sort()});
function assertIndia(portfolio){
 if(!portfolio.length||portfolio.some(s=>!s.IsActive||s.Marketplace!=='amazon.in'||resolveContext(s)?.marketplace!=='amazon.in'||resolveContext(s)?.currency!=='INR'))
   throw invalid('R12 requires active Amazon India sellers with the reviewed INR financial source basis.');
}
function periodProjection(){
 const cur="g.Date>=@startDate",prev="g.Date<@startDate";
 const p=(column,alias,condition,scale)=>metricProjection('g.'+column,alias,{condition,scale});
 return [p('OrderedRevenue','currentRevenue',cur,2),p('OrderedRevenue','previousRevenue',prev,2),p('OrderedUnits','currentUnits',cur,0),p('OrderedUnits','previousUnits',prev,0),
   "COUNT(DISTINCT CASE WHEN "+cur+" THEN g.Date END) AS currentDays",
   "COUNT(DISTINCT CASE WHEN "+prev+" THEN g.Date END) AS previousDays"].join(',');
}
async function readGms(tx,sql,portfolio,w){
 const scope=sourceScope(portfolio),q=tx.request().input('prevStart',sql.VarChar(10),w.previous.from).input('endDate',sql.VarChar(10),w.current.to).input('startDate',sql.VarChar(10),w.current.from);
 scope.sellerIds.forEach((id,i)=>q.input('dashSeller_'+i,sql.VarChar(50),id));
 const result=await q.query(buildOwnerBatch(scope)+
   "SELECT TOP(50001) g.SellerId sellerId,g.CatalogId catalogId,"+periodProjection()+" FROM #DashGms g GROUP BY g.SellerId,g.CatalogId;"+
   "SELECT g.SellerId sellerId,"+periodProjection()+" FROM #DashGms g GROUP BY g.SellerId;"+
   "SELECT g.SellerId,CONVERT(char(10),g.Date,23) AS [Date],"+metricProjection('g.OrderedRevenue','Revenue')+" FROM #DashGms g WHERE g.Date>=@startDate GROUP BY g.SellerId,g.Date;"+
   "DROP TABLE #DashGms;");
 if(result.recordsets?.length!==3)throw conflict('Canonical GMS source returned incomplete recordsets.');
 if(result.recordsets[0].length>50000)throw invalid('GMS source exceeds bounded capture size. Narrow the assignment.');
 return {items:result.recordsets[0],sellers:result.recordsets[1],daily:result.recordsets[2]};
}
function adsValue(row,days){
 if(!row)return {status:'NO_FACTS',coveredDays:0,expectedDays:days,totals:null,coverage:null,ratios:null,currency:'INR'};
 const s=shapeSummary(row),coveredDays=Number(row.coveredDays);
 if(!Number.isInteger(coveredDays)||coveredDays<1||coveredDays>days)throw conflict('Unexpected Ads source day coverage.');
 const totals=Object.fromEntries(['spend','sales','totalSales','orders','clicks','impressions'].map(k=>[k,s.totals[k]]));
 const coverage=Object.fromEntries(Object.keys(totals).map(k=>[k,s.coverage[k]]));
 const ratios=Object.fromEntries(['acos','tacos','roas'].map(k=>[k,s.ratios[k]]));
 const status=coveredDays!==days?'PARTIAL_DAYS':['spend','sales','totalSales'].some(k=>coverage[k]?.status!=='complete')?'MISSING_METRIC':'OBSERVED_DAYS_COMPLETE';
 return {status,coveredDays,expectedDays:days,totals,coverage,ratios,currency:s.currency,ratioBasis:'CANONICAL_ADS_REPORT_TOTAL_SALES',factRows:s.rowCount};
}
async function readAds(tx,sql,portfolio,w){
 const req=tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(portfolio.map(s=>s.Id))).input('start',sql.VarChar(10),w.current.from).input('end',sql.VarChar(10),w.current.to);
 const result=await req.query("SELECT TOP(50001) p.SellerId sellerId,p.Currency currency,p.Marketplace marketplace,UPPER(LTRIM(RTRIM(p.Asin))) asin,GROUPING(UPPER(LTRIM(RTRIM(p.Asin)))) sellerAggregate,COUNT(DISTINCT p.[Date]) coveredDays,"+aggregateProjection+
   " FROM dbo.AdsProductDailyFacts p JOIN OPENJSON(@ids) WITH(id varchar(50) '$') x ON x.id=p.SellerId "+
   "WHERE p.ReportType='daily' AND p.Marketplace='amazon.in' AND p.Currency='INR' AND p.[Date]>=CONVERT(date,@start,23) AND p.[Date]<=CONVERT(date,@end,23) "+
   "GROUP BY GROUPING SETS ((p.SellerId,p.Currency,p.Marketplace,UPPER(LTRIM(RTRIM(p.Asin)))),(p.SellerId,p.Currency,p.Marketplace));");
 if(result.recordset.length>50000)throw invalid('Ads source exceeds bounded capture size. Narrow the seller assignment.');
 const items=new Map(),sellers=new Map();
 for(const r of result.recordset){
   if(r.currency!=='INR'||r.marketplace!=='amazon.in')throw conflict('Canonical Ads context mismatch.');
   if(r.sellerAggregate===1)sellers.set(r.sellerId,adsValue(r,w.current.days));
   else if(r.asin)items.set(idKey(r.sellerId,r.asin),adsValue(r,w.current.days));
 }
 return {items,sellers};
}
async function readTargets(tx,sql,portfolio,w,gmsDaily){
 const req=tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(portfolio.map(s=>s.Id))).input('from',sql.VarChar(10),w.current.from).input('to',sql.VarChar(10),w.current.to);
 const result=await req.query(
   "SELECT TOP(1001) t.Id,t.SellerId,UPPER(t.GoalType) GoalType,UPPER(t.TargetType) TargetType,t.[Year],t.[Month],CONVERT(varchar(50),t.TotalTargetValue) TotalTargetValue "+
   "FROM dbo.GmsTargets t JOIN OPENJSON(@ids) WITH(id varchar(50) '$') x ON x.id=t.SellerId "+
   "WHERE UPPER(t.GoalType)='GMS' AND ((UPPER(t.TargetType)='YEARLY' AND t.[Year] BETWEEN YEAR(CONVERT(date,@from,23)) AND YEAR(CONVERT(date,@to,23))) OR "+
   "(UPPER(t.TargetType)='MONTHLY' AND t.[Month] BETWEEN 1 AND 12 AND t.[Year]*100+t.[Month] BETWEEN YEAR(CONVERT(date,@from,23))*100+MONTH(CONVERT(date,@from,23)) AND YEAR(CONVERT(date,@to,23))*100+MONTH(CONVERT(date,@to,23)))) "+
   "ORDER BY t.SellerId,t.[Year],t.[Month],t.Id;");
 if(result.recordset.length>1000)throw invalid('Target source exceeds bounded capture size.');
 const ids=result.recordset.map(t=>t.Id);
 const dailyDefinitions=ids.length?(await tx.request().input('targets',sql.NVarChar(sql.MAX),JSON.stringify(ids)).input('from',sql.VarChar(10),w.current.from).input('to',sql.VarChar(10),w.current.to).query(
   "SELECT TOP(50001) b.Id,b.TargetId,CONVERT(char(10),b.SpecificDate,23) [Date],CONVERT(varchar(50),b.TargetValue) TargetValue FROM dbo.GmsTargetBreakdowns b JOIN OPENJSON(@targets) WITH(id varchar(50) '$') x ON x.id=b.TargetId WHERE UPPER(b.PeriodType)='DAY' AND b.SpecificDate>=CONVERT(date,@from,23) AND b.SpecificDate<=CONVERT(date,@to,23) ORDER BY b.TargetId,b.SpecificDate,b.Id")).recordset:[];
 if(dailyDefinitions.length>50000)throw invalid('Daily target breakdowns exceed bounded capture size.');
 const targetMap=new Map();
 const days=Array.from({length:w.current.days},(_,i)=>new Date(Date.parse(w.current.from+'T00:00:00Z')+i*86400000).toISOString().slice(0,10));
 for(const seller of portfolio){
   const definitions=result.recordset.filter(t=>t.SellerId===seller.Id).map(t=>({...t,period:targetPeriod(t)})).filter(t=>t.period);
   const targetIds=new Set(definitions.map(t=>t.Id));
   const breakdowns=dailyDefinitions.filter(d=>targetIds.has(d.TargetId));
   const matching=definitions.filter(t=>t.period.start===w.current.from&&t.period.end===w.current.to);
   const base={definitions,breakdowns,definitionHash:performance.hash({definitions,breakdowns}),attainmentPct:null,actual:null,target:null,status:!definitions.length?'MISSING_TARGET':'INCOMPATIBLE_PERIOD',currency:'INR',basis:null};
   if(matching.length>1){base.status='CONFLICTING_TARGET';targetMap.set(seller.Id,base);continue;}
   if(matching.length===1){
     const t=matching[0],target=Number(t.TotalTargetValue),shaped=shapeTarget(t,{today:w.current.to,gmsRows:gmsDaily,adsRows:[]});
     base.target=t.TotalTargetValue;base.targetId=t.Id;base.coverage=shaped.coverage;base.basis='EXACT_FULL_TARGET_PERIOD';
     if(!Number.isFinite(target)||target<=0)base.status='ZERO_OR_INVALID_TARGET';
     else if(!shaped.coverage.complete||shaped.overallAchieved===null||shaped.progress===null)base.status='INSUFFICIENT_OBSERVED_COVERAGE';
     else{base.status='COMPARABLE';base.actual=shaped.overallAchieved;base.attainmentPct=shaped.progress;}
   }else if(definitions.length){
     const selected=[];let conflictFound=false;
     for(const day of days){
       const covering=definitions.filter(t=>t.period.start<=day&&t.period.end>=day);
       // Match canonical target preference: a stored monthly definition
       // takes precedence over a yearly plan. Never invent a daily amount.
       const monthly=covering.filter(t=>t.TargetType==='MONTHLY'),candidates=monthly.length?monthly:covering.filter(t=>t.TargetType==='YEARLY');
       if(candidates.length>1){conflictFound=true;break;}
       if(candidates.length!==1)continue;
       const matches=breakdowns.filter(d=>d.TargetId===candidates[0].Id&&d.Date===day);
       if(matches.length>1){conflictFound=true;break;}
       if(matches.length===1&&matches[0].TargetValue!=null)selected.push(matches[0]);
     }
     base.basis='EXPLICIT_DAILY_TARGET_BREAKDOWNS';base.selectedBreakdownIds=selected.map(x=>x.Id);base.targetCoveredDays=selected.length;
     if(conflictFound)base.status='CONFLICTING_TARGET';
     else if(selected.length!==days.length)base.status='MISSING_DAILY_TARGET_COVERAGE';
     else{
       const target=exactSum(selected,'TargetValue');
       const actualRows=gmsDaily.filter(x=>x.SellerId===seller.Id),coveredDays=new Set(actualRows.map(x=>x.Date)).size;
       const actual=exactSum(actualRows,'Revenue');
       base.target=target===null?null:String(target);base.coverage={coveredDays,expectedDays:days.length,complete:coveredDays===days.length&&actual!==null};
       if(target===null||target<=0||selected.some(x=>Number(x.TargetValue)<0))base.status='ZERO_OR_INVALID_TARGET';
       else if(!base.coverage.complete)base.status='INSUFFICIENT_OBSERVED_COVERAGE';
       else{base.status='COMPARABLE';base.actual=actual;base.attainmentPct=percentage(actual,target);}
     }
   }
   targetMap.set(seller.Id,base);
 }
 return targetMap;
}
async function readCatalog(tx,sql,portfolio,p){
 const q=tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(portfolio.map(s=>s.Id))).input('take',sql.Int,p.maxCatalogItems+1);
 const r=await q.query(
   "SELECT TOP(@take) a.Id catalogId,a.SellerId sellerId,a.AsinCode asin,LEFT(a.Sku,150) sku,LEFT(a.Title,500) title,LEFT(a.Brand,255) brand,LEFT(a.ParentAsin,100) parentAsin,"+
   "CONVERT(varchar(50),a.Rating) rating,LEFT(CONVERT(nvarchar(200),a.Availability),200) availability,LEFT(CONVERT(nvarchar(200),a.AvailabilityStatus),200) availabilityStatus,"+
   "LEFT(CONVERT(nvarchar(200),a.StockLevel),200) stockLevel,CONVERT(varchar(80),a.CurrentPrice) currentPrice,a.BuyBoxWin buyBoxWin,a.PriceDispute priceDispute,"+
   "CONVERT(varchar(33),a.LastScrapedAt,126) catalogObservedAt,CASE WHEN a.LastScrapedAt IS NULL THEN NULL ELSE DATEDIFF_BIG(minute,a.LastScrapedAt,dbo.GetEnvDate()) END ageMinutes,"+
   "CASE WHEN EXISTS(SELECT 1 FROM dbo.Asins other WHERE other.Id<>a.Id AND UPPER(LTRIM(RTRIM(other.AsinCode)))=UPPER(LTRIM(RTRIM(a.AsinCode)))) THEN 1 ELSE 0 END ambiguous "+
   "FROM dbo.Asins a JOIN OPENJSON(@ids) WITH(id varchar(50) '$') x ON x.id=a.SellerId "+
   "WHERE a.Status='Active' AND ISNULL(a.SellerPauseOwned,0)=0 ORDER BY a.SellerId,a.Id;");
 if(r.recordset.length>p.maxCatalogItems)throw invalid('Active catalog exceeds the reviewed capacity. Split the assigned sellers; no items were truncated.');
 return r.recordset;
}
async function readIssues(tx,sql,portfolio){
 const ids=JSON.stringify(portfolio.map(s=>s.Id));
 const q=tx.request().input('ids',sql.NVarChar(sql.MAX),ids);
 // Read minimal existing business identities, not private cross-task notes.
 // A case link is a reference only, not permission to read its target task.
 const r=await q.query(
  "SELECT TOP(50001) kind,id,sellerId,catalogId,state FROM ("+
  "SELECT 'BUY_BOX' kind,i.Id id,i.SellerId sellerId,i.CatalogId catalogId,'OPEN' state FROM dbo.PemsTaskIncidents i WHERE i.SignalCode='BUY_BOX' AND i.ClosedAtUtc IS NULL AND i.Marketplace='amazon.in' "+
  "UNION ALL SELECT 'OOS',o.Id,o.SellerId,a.Id,'OPEN' FROM dbo.OosIncidents o JOIN dbo.Asins a ON a.SellerId=o.SellerId AND a.AsinCode COLLATE Latin1_General_100_BIN2=o.AsinCode COLLATE Latin1_General_100_BIN2 WHERE o.Status='OPEN' AND o.EpisodeKey='ongoing' AND o.Channel='amazon.in' "+
  "UNION ALL SELECT 'ASP',p.Id,p.SellerId,p.CatalogId,p.Status FROM dbo.PemsR7PriceCases p WHERE p.Status='OPEN' AND p.Marketplace='amazon.in' "+
  "UNION ALL SELECT 'SUPPORT',c.Id,c.SellerId,i.CatalogId,c.Status FROM dbo.PemsR8IssueLinks l JOIN dbo.PemsR8Cases c ON c.Id=l.CaseId AND c.SellerId=l.SellerId AND c.Marketplace=l.Marketplace JOIN dbo.PemsTaskCatalogItems i ON i.Id=l.LinkedItemId AND i.TaskInstanceId=l.LinkedTaskId AND i.SellerId=l.SellerId AND i.Marketplace=l.Marketplace WHERE l.ParentKind='CASE' AND c.Marketplace='amazon.in' AND c.Status<>'FINAL_DISPOSITION_RECORDED' "+
  "UNION ALL SELECT 'PO',p.Id,p.SellerId,p.CatalogId,'HISTORY_REFERENCE' FROM dbo.PemsR10Lines p WHERE p.Marketplace='amazon.in' "+
  ") ref JOIN OPENJSON(@ids) WITH(sid varchar(50) '$') scope ON scope.sid=ref.sellerId ORDER BY sellerId,catalogId,kind,id;");
 if(r.recordset.length>50000)throw invalid('Existing issue references exceed reviewed capture capacity. Split seller assignments.');
 const byItem=new Map();
 for(const x of r.recordset){
   const key=JSON.stringify([x.sellerId,x.catalogId]),items=byItem.get(key)||[];
   if(!items.some(y=>y.kind===x.kind&&y.id===x.id))items.push({kind:x.kind,id:x.id,state:x.state});
   if(items.length>250)throw invalid('An item has too many existing business references for one snapshot. Reconcile history before capture.');
   byItem.set(key,items);
 }
 return byItem;
}

function brandSummaries(items){
 const groups=new Map();
 for(const r of items){const brand=r.catalog.brand||null,key=JSON.stringify([r.sellerId,brand]);if(!groups.has(key))groups.set(key,{sellerId:r.sellerId,brand,rows:[]});groups.get(key).rows.push(r);}
 return [...groups.entries()].map(([key,{sellerId,brand,rows}])=>{
   const current=rows.filter(r=>r.gms.currentCoverage==='OBSERVED_DAYS_COMPLETE'),previous=rows.filter(r=>r.gms.previousCoverage==='OBSERVED_DAYS_COMPLETE');
   const project=(rs,k,scale)=>rs.length===rows.length?exactSum(rs.map(r=>r.gms),k,scale):null;
   return {key,sellerId,brand,eligibleItems:rows.length,currentCompleteItems:current.length,previousCompleteItems:previous.length,
     currentRevenue:project(current,'currentRevenue',2),previousRevenue:project(previous,'previousRevenue',2),currentUnits:project(current,'currentUnits',0),previousUnits:project(previous,'previousUnits',0),
     basis:'ACTIVE_CATALOG_BRAND_COMPLETE_OBSERVED_ITEMS'};
 }).sort((a,b)=>a.key.localeCompare(b.key));
}
async function readCapture({tx,sql,portfolio,window,p,profile,nowUtc}){
 assertIndia(portfolio);
 const catalog=await readCatalog(tx,sql,portfolio,p);
 const gms=await readGms(tx,sql,portfolio,window);
 const ads=p.includeAds?await readAds(tx,sql,portfolio,window):null;
 const targets=p.includeTargets?await readTargets(tx,sql,portfolio,window,gms.daily):null;
 const issues=await readIssues(tx,sql,portfolio);
 const gmsItems=new Map(gms.items.map(r=>[JSON.stringify([r.sellerId,r.catalogId]),r])),gmsSellers=new Map(gms.sellers.map(r=>[r.sellerId,r]));
 const items=[],invalidBySeller=new Map();
 for(const a of catalog){
   if(typeof a.asin!=='string'||!/^[A-Z0-9]{10}$/.test(a.asin)){invalidBySeller.set(a.sellerId,(invalidBySeller.get(a.sellerId)||0)+1);continue;}
   const key=JSON.stringify([a.sellerId,a.catalogId]),mapped=Number(a.ambiguous)===0;
   const age=number(a.ageMinutes),rating=number(a.rating);
   const catalogState={asin:a.asin,sku:asText(a.sku,150),title:asText(a.title),brand:asText(a.brand,255),parentAsin:asText(a.parentAsin,100),
     rating:rating!==null&&rating>0&&rating<=5?rating:null,availability:asText(a.availability,200),availabilityStatus:asText(a.availabilityStatus,200),stockLevel:asText(a.stockLevel,200),
     currentPrice:asText(a.currentPrice,80),buyBoxWin:a.buyBoxWin==null?null:!!a.buyBoxWin,priceDispute:a.priceDispute==null?null:!!a.priceDispute,
     observedAtDatabaseClock:asText(a.catalogObservedAt,40),ageMinutes:age,freshness:age===null||age<0?'UNKNOWN':age>p.maxCatalogAgeMinutes?'STALE':'CURRENT',source:'RETAILOPS_CATALOG_OBSERVATION',independentlyVerified:false};
   const item={subjectKey:'CATALOG:'+a.catalogId,kind:'CATALOG',sellerId:a.sellerId,marketplace:'amazon.in',catalogId:a.catalogId,mappingStatus:mapped?'UNIQUE':'AMBIGUOUS',
     catalog:catalogState,gms:performance.gms(mapped?gmsItems.get(key):null,window.current.days),ads:p.includeAds?(ads.items.get(idKey(a.sellerId,a.asin))||adsValue(null,window.current.days)):{status:'NOT_CONFIGURED'},target:null,issueRefs:issues.get(key)||[]};
   item.flags=performance.flags(item,p,profile);items.push(item);
 }
 const sellerRows=portfolio.map(s=>{
   const item={subjectKey:'SELLER:'+s.Id,kind:'SELLER',sellerId:s.Id,marketplace:'amazon.in',catalogId:null,mappingStatus:'SELLER_TOTAL',catalog:null,
     gms:performance.gms(gmsSellers.get(s.Id),window.current.days),ads:p.includeAds?(ads.sellers.get(s.Id)||adsValue(null,window.current.days)):{status:'NOT_CONFIGURED'},
     target:p.includeTargets?targets.get(s.Id):{status:'NOT_CONFIGURED'},issueRefs:[],excludedInvalidAsins:invalidBySeller.get(s.Id)||0,eligibleCatalogItems:items.filter(x=>x.sellerId===s.Id).length};
   item.flags=performance.flags(item,p,profile);if(item.excludedInvalidAsins>0)item.flags.push('INVALID_ACTIVE_CATALOG_IDENTITIES');if(!item.eligibleCatalogItems)item.flags.push('NO_ELIGIBLE_ACTIVE_CATALOG');
   if(p.includeAds&&item.ads.status!=='OBSERVED_DAYS_COMPLETE')item.flags.push('ADS_COVERAGE');
   item.flags=[...new Set(item.flags)].sort();return item;
 });
 const ranked=performance.cohort([...items,...sellerRows],p);
 const rows=ranked.rows.sort((a,b)=>a.subjectKey.localeCompare(b.subjectKey));
 return {rows,meta:{profile,window,capturedAtUtc:nowUtc,currency:'INR',calendarBasis:'GMS_SOURCE_CALENDAR_DATES',catalogCount:catalog.length,eligibleCatalogCount:items.length,excludedInvalidAsins:catalog.length-items.length,
   sellerCount:portfolio.length,cohorts:ranked.summaries,brandSummaries:brandSummaries(items),sources:{gms:'DASHBOARD_CANONICAL_OWNER_MAPPING_AND_GMS_PROJECTIONS',ads:p.includeAds?'CANONICAL_DAILY_ADS_METRICS':'NOT_CONFIGURED',
     targets:p.includeTargets?'EXACT_PERIOD_OR_STORED_DAILY_GMS_TARGET_DEFINITIONS':'NOT_CONFIGURED',catalog:'RETAILOPS_CATALOG_DATABASE_CLOCK',issues:'EXISTING_SCOPED_BUSINESS_REFERENCES',externalLiveSources:'NOT_CONNECTED'},
   coverageNotes:['GMS and Ads coverage counts observed dates and populated facts, not independently certified complete imports.','Positive contribution cohort uses the full eligible observed catalog, not a page. Unknown and non-positive items remain visible.','Seller GMS totals include mapped historical catalog facts; active catalog brand breakdown and ASIN cohort are different populations. Brand totals are unknown if any eligible item lacks full observed-day coverage.','Manual check observations are not independently verified. No business incident is created or closed.']}};
}
module.exports={readCapture,assertIndia,readGms,readAds,readTargets,adsValue,readCatalog,readIssues};
