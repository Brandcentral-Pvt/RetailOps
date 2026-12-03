'use strict';
// Reuse the existing GMS fact reader, canonical metrics and R12 source adapters.
// All reads execute in the task's serializable capture transaction.
const {queryFacts}=require('../gmsAnalyticsService');
const {readAds,readCatalog,readIssues,assertIndia,adsValue}=require('./r12PerformanceSources');
const {monthBounds}=require('../adsCanonicalTargets');
const {toFixedUnits}=require('../adsCanonicalMetrics');
const report=require('./r13ReportPolicy');
const {invalid,conflict}=require('./corePersistence');
const order=(a,b)=>a<b?-1:a>b?1:0;
const scoped=(rows,id)=>rows.filter(x=>x.sellerId===id);
async function facts(tx,portfolio,from,to){
 const ids=portfolio.map(x=>x.Id);
 // Deliberately never use a global identity for financial fact resolution.
 // Preserve the canonical restricted-reader ownership/ambiguity rules.
 let rows;try{rows=await queryFacts(tx,{role:{name:'brand_manager'},assignedSellers:ids},{from,to},{sellerIds:ids},{maxRows:100000});}catch(e){if(e?.code==='export_too_large')throw invalid('Canonical GMS source exceeds 100000 facts; split seller assignment.');throw e;}
 if(rows.some(r=>!ids.includes(r.sellerId)||r.date<from||r.date>to))throw conflict('Canonical GMS source escaped the exact approved reporting scope.');
 return rows;
}
async function monthlyTargets(tx,sql,portfolio,month){
 const bounds=monthBounds(month),ids=portfolio.map(x=>x.Id);
 const result=await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(ids))
  .input('year',sql.Int,Number(month.slice(0,4))).input('month',sql.Int,Number(month.slice(5)))
  .query("SELECT TOP(1001) t.Id targetId,CAST(NULL AS varchar(50)) breakdownId,t.SellerId sellerId,'GMS' goalType,'MONTHLY' targetType,CONVERT(varchar(80),CONVERT(decimal(38,10),t.TotalTargetValue)) target FROM dbo.GmsTargets t JOIN OPENJSON(@ids) WITH(id varchar(50) '$') x ON x.id=t.SellerId WHERE UPPER(t.GoalType)='GMS' AND UPPER(t.TargetType)='MONTHLY' AND t.[Year]=@year AND t.[Month]=@month UNION ALL SELECT TOP(1001) t.Id,b.Id,t.SellerId,'GMS','YEARLY',CONVERT(varchar(80),CONVERT(decimal(38,10),b.TargetValue)) FROM dbo.GmsTargets t JOIN OPENJSON(@ids) WITH(id varchar(50) '$') x ON x.id=t.SellerId JOIN dbo.GmsTargetBreakdowns b ON b.TargetId=t.Id AND UPPER(b.PeriodType)='MONTH' AND b.PeriodValue=@month WHERE UPPER(t.GoalType)='GMS' AND UPPER(t.TargetType)='YEARLY' AND t.[Year]=@year;");
 if(result.recordset.length>1000)throw invalid('Too many target definitions; reconcile source targets before report capture.');
 return result.recordset.map(r=>({...r,month,period:bounds})).sort((a,b)=>order(a.sellerId,b.sellerId)||order(a.targetId,b.targetId)||order(a.breakdownId||'',b.breakdownId||''));
}
function asinSummary(catalog,facts,periods,limit,issueMap){
 const byAsin=new Map();
 for(const f of facts){const key=String(f.asin||'').trim().toUpperCase();if(!byAsin.has(key))byAsin.set(key,[]);byAsin.get(key).push(f);}
 const rows=catalog.map(a=>{
  const valid=typeof a.asin==='string'&&/^[A-Z0-9]{10}$/.test(a.asin)&&Number(a.ambiguous)===0;
  const source=valid?(byAsin.get(a.asin)||[]):[],current=report.summarize(source,periods.last7),previous=report.summarize(source,periods.previous7),comparison=report.compare(current,previous);
  const known=valid&&current.status==='OBSERVED_DAYS_COMPLETE',currentRevenue=current.metrics?.orderedRevenue??null,previousRevenue=previous.metrics?.orderedRevenue??null;
  return {catalogId:a.catalogId,asin:a.asin,title:a.title,brand:a.brand,known,mappingStatus:valid?'UNIQUE':'INVALID_OR_AMBIGUOUS',currentRevenue,previousRevenue,coverage:current.status,comparisonStatus:comparison.status,growthPct:comparison.growthPct,variance:comparison.variance,newlyPositive:known&&previous.status==='OBSERVED_DAYS_COMPLETE'&&previousRevenue==='0'&&Number(currentRevenue)>0,issueRefs:issueMap.get(JSON.stringify([a.sellerId,a.catalogId]))||[]};
 });
 const cmp=(a,b)=>{const x=toFixedUnits(a.currentRevenue),y=toFixedUnits(b.currentRevenue);return x===y?order(a.catalogId,b.catalogId):x>y?-1:1;};
 const observed=rows.filter(r=>r.known&&r.currentRevenue!==null).sort(cmp);
 const drops=observed.filter(r=>r.growthPct!==null&&r.growthPct<0).sort((a,b)=>a.growthPct-b.growthPct||order(a.catalogId,b.catalogId));
 return {basis:'ACTIVE_CATALOG_LAST_7_CLOSED_DAYS',eligibleItems:rows.length,knownItems:observed.length,unknownItems:rows.length-observed.length,
   top:observed.filter(r=>Number(r.currentRevenue)>0).slice(0,limit),lowest:observed.slice().reverse().slice(0,limit),declining:drops.slice(0,limit),newlyPositive:observed.filter(r=>r.newlyPositive).slice(0,limit),unknownExamples:rows.filter(r=>!r.known).slice(0,limit),listLimit:limit,
   newAsinNote:'Newly positive means observed prior zero, not a verified new listing launch.'};
}
async function capture({tx,sql,portfolio,brands,periods,p,rawAds,nowUtc}){
 assertIndia(portfolio);
 const adsVariant=p.profileKey==='ADS_WALLET_REPORT';
 const min=adsVariant?periods.performance.from:[periods.previous7.from,periods.mtd?.from].filter(Boolean).sort()[0];
 const end=adsVariant?periods.performance.to:(periods.today?.to||periods.yesterday.to);
 const main=await facts(tx,portfolio,min,end);
 const priorYear=!adsVariant&&periods.mtdPriorYear?await facts(tx,portfolio,periods.mtdPriorYear.from,periods.mtdPriorYear.to):[];
 const targets=adsVariant?[]:await monthlyTargets(tx,sql,portfolio,periods.month);
 const catalog=await readCatalog(tx,sql,portfolio,{maxCatalogItems:5000}),issues=await readIssues(tx,sql,portfolio);
 let ads=null,imported=null;
 if(adsVariant){
  if(p.adsSource==='NORMALIZED_ADBREW_CSV'){
    if(typeof rawAds!=='string')throw invalid('Upload the reviewed normalized Adbrew CSV, not an unspecified native export.');
    imported=report.importAds(rawAds,brands,periods.performance);
  }else{
    if(rawAds!=null)throw invalid('Canonical Ads policy does not accept an uploaded replacement dataset.');
    ads=await readAds(tx,sql,portfolio,{current:periods.performance});
  }
 }else if(rawAds!=null)throw invalid('GMS report uses canonical financial data only.');
 const rows=brands.map(b=>{
  const current=scoped(main,b.sellerId),prior=scoped(priorYear,b.sellerId),items=catalog.filter(x=>x.sellerId===b.sellerId);
  const references=[];
  for(const item of items)for(const x of issues.get(JSON.stringify([b.sellerId,item.catalogId]))||[]){
   if(!references.some(r=>r.kind===x.kind&&r.id===x.id))references.push({...x,catalogId:item.catalogId,asin:item.asin});
  }
  if(references.length>500)throw invalid('Too many existing issue references for one brand; reconcile source history.');
  references.sort((a,b)=>order(a.kind,b.kind)||order(a.id,b.id));
  const base={sellerId:b.sellerId,sellerName:b.sellerName,marketplace:'amazon.in',currency:'INR',capturedAtUtc:nowUtc,reportDate:periods.reportDate,issueRefs:references};
  if(adsVariant){
   const a=imported?imported.rows.find(r=>r.sellerId===b.sellerId):ads.sellers.get(b.sellerId);
   return {...base,performancePeriod:periods.performance,ads:a?{...a,source:imported?'NORMALIZED_ADBREW_CSV':'CANONICAL_DAILY_ADS',sourceHash:imported?.sourceHash??null}:adsValue(null,1),sales:report.summarize(current,periods.performance)};
  }
  const summaries=Object.fromEntries(['yesterday','previousDay','last7','previous7','mtd','mtdPriorYear','today'].map(k=>[k,report.summarize(k==='mtdPriorYear'?prior:current,periods[k])]));
  return {...base,periods:summaries,comparisons:{day:report.compare(summaries.yesterday,summaries.previousDay),week:report.compare(summaries.last7,summaries.previous7),mtdYear:report.compare(summaries.mtd,summaries.mtdPriorYear)},target:report.target(scoped(targets,b.sellerId),summaries.mtd,periods.month),asins:asinSummary(items,current,periods,p.asinLimit,issues)};
 });
 return {rows,meta:{profileKey:p.profileKey,periods,currency:'INR',capturedAtUtc:nowUtc,sourceMode:adsVariant?p.adsSource:'CANONICAL_GMS',rawSourceHash:imported?.sourceHash??null,
  measure:'GMS reporting basis is ordered revenue; ordered and shipped revenue/units remain separate.',coverage:'Observed dates and populated metrics do not independently certify complete provider imports.',targetBasis:'Closed month-to-date actual / explicit full-month target. No inferred pacing.',sourceFacts:{gms:main.length,priorYear:priorYear.length},externalVerification:false}};
}
module.exports={capture,asinSummary,monthlyTargets};
