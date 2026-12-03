'use strict';
const {createHash}=require('node:crypto');
const {dateOnly}=require('../../utils/gmsPhase1');
const {ratio,difference,toFixedUnits,fromFixedUnits}=require('../adsCanonicalMetrics');
const {summarizeMetrics}=require('../gmsAnalyticsService');
const {change}=require('../dashboardFinancialMetrics');
const {chooseTargets,monthBounds}=require('../adsCanonicalTargets');
const {csvRecords}=require('./r11ListingPolicy');
const profiles=Object.freeze(['ADS_WALLET_REPORT','GMS_DAILY_REPORT']);
const categories=Object.freeze(['WALLET','ADS','GMS','TARGET','PO','INSTOCK','OOS','BUY_BOX','PRICE','PROMOTION','LISTING','SEASONAL','OTHER']);
const headers=Object.freeze(['sellerId','sourceAccountId','date','currency','adSpend','adSales','totalSales','sourceReceipt']);
const invalid=message=>Object.assign(new Error(message),{code:'TASKS_R13_INVALID',status:400});
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const bytesHash=x=>createHash('sha256').update(x,'utf8').digest('hex');
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&[Object.prototype,null].includes(Object.getPrototypeOf(x));
function exact(x,keys,label){if(!plain(x)||Object.keys(x).some(k=>!keys.includes(k)||x[k]===undefined))throw invalid('Unexpected '+label+' properties.');return x;}
function text(x,label,max=200,min=1){if(typeof x!=='string'||x.trim().length<min||x.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(x))throw invalid('Invalid '+label+'.');return x.trim();}
function int(x,min,max,label){if(!Number.isSafeInteger(x)||x<min||x>max)throw invalid('Invalid '+label+'.');return x;}
function utc(x){if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(x))throw invalid('Explicit UTC time required.');const d=new Date(x);if(!Number.isFinite(+d)||d.toISOString().slice(0,19)!==x.slice(0,19))throw invalid('Invalid UTC time.');return d.toISOString();}
function day(x){if(typeof x!=='string'||!/^\d{4}-\d\d-\d\d$/.test(x))throw invalid('Use exact YYYY-MM-DD report date.');try{return dateOnly(x);}catch(e){throw invalid(e.message);}}
const shift=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const days=(a,b)=>(Date.parse(b)-Date.parse(a))/86400000+1;
function local(instant){const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(instant));const get=k=>parts.find(x=>x.type===k)?.value;return {date:get('year')+'-'+get('month')+'-'+get('day'),time:get('hour')+':'+get('minute')};}
function policy(x){
 exact(x,['profileKey','currency','timeZone','lagDays','cutoffLocal','includeToday','adsSource','walletMaxAgeMinutes','allowIncomplete','distributionRequired','materialChangePct','asinLimit','fallbackQueue'],'report policy');
 if(!profiles.includes(x.profileKey)||x.currency!=='INR'||x.timeZone!=='Asia/Kolkata')throw invalid('R13 requires a reviewed report variant and Amazon India INR source calendar.');
 for(const k of ['includeToday','allowIncomplete','distributionRequired'])if(typeof x[k]!=='boolean')throw invalid('Review '+k+' explicitly.');
 if(typeof x.cutoffLocal!=='string'||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x.cutoffLocal))throw invalid('Review exact local completeness cutoff HH:MM.');
 const ads=x.profileKey==='ADS_WALLET_REPORT';
 if(ads?(!['CANONICAL_ADS','NORMALIZED_ADBREW_CSV'].includes(x.adsSource)||![1,2].includes(x.lagDays)||x.includeToday):(x.adsSource!=='NOT_APPLICABLE'||x.lagDays!==1))throw invalid('Report source and lag do not match variant.');
 return {profileKey:x.profileKey,currency:x.currency,timeZone:x.timeZone,lagDays:x.lagDays,cutoffLocal:x.cutoffLocal,includeToday:x.includeToday,adsSource:x.adsSource,walletMaxAgeMinutes:int(x.walletMaxAgeMinutes,5,1440,'wallet observation age'),allowIncomplete:x.allowIncomplete,distributionRequired:x.distributionRequired,materialChangePct:int(x.materialChangePct,1,100,'material change percent'),asinLimit:int(x.asinLimit,1,25,'ASIN list limit'),fallbackQueue:text(x.fallbackQueue,'reviewed escalation queue',100)};
}
function reportPeriods(reportDate,p,now){
 reportDate=day(reportDate);const clock=local(now);
 if(reportDate<'2001-01-01'||reportDate>clock.date)throw invalid('Report date is future or unsupported.');
 if(reportDate===clock.date&&clock.time<p.cutoffLocal)throw invalid('Reviewed report completeness cutoff has not arrived.');
 const end=shift(reportDate,-p.lagDays),range=(from,to,partial=false)=>({from,to,days:days(from,to),partial});
 if(p.profileKey==='ADS_WALLET_REPORT')return {reportDate,performance:range(end,end),comparison:range(shift(end,-1),shift(end,-1)),today:null};
 // MTD belongs to the report date month, even on the first of a month.
 const start=reportDate.slice(0,7)+'-01',mtd=end>=start?range(start,end):null;
 const priorMonth=String(Number(reportDate.slice(0,4))-1)+reportDate.slice(4,7);
 const priorBounds=monthBounds(priorMonth);
 const priorEnd=mtd?priorMonth+'-'+end.slice(8):null;
 return {reportDate,yesterday:range(end,end),previousDay:range(shift(end,-1),shift(end,-1)),last7:range(shift(end,-6),end),previous7:range(shift(end,-13),shift(end,-7)),mtd,mtdPriorYear:mtd&&priorEnd<=priorBounds.end?range(priorBounds.start,priorEnd):null,mtdComparisonStatus:!mtd?'NO_CLOSED_DAY_THIS_MONTH':priorEnd>priorBounds.end?'UNEQUAL_ELAPSED_CALENDAR_DAYS':'EQUAL_ELAPSED_DAYS',today:p.includeToday?range(reportDate,reportDate,true):null,month:reportDate.slice(0,7)};
}
function decimal(x,label){
 if(x==='')return null;
 if(typeof x!=='string'||!/^\d{1,18}(?:\.\d{1,10})?$/.test(x))throw invalid('Invalid nonnegative decimal '+label+'.');
 return fromFixedUnits(toFixedUnits(x));
}
function importAds(raw,brands,period){
 const rows=csvRecords(raw,headers,20),seen=new Set(),out=[];
 if(!rows.length)throw invalid('Provide at least one normalized source row.');
 for(const r of rows){
  const b=brands.find(x=>x.sellerId===r.sellerId);
  if(!b||b.walletAccountRef!==r.sourceAccountId||r.date!==period.from||r.currency!=='INR'||seen.has(r.sellerId))throw invalid('Duplicate, foreign, wrong account, date or currency source row.');
  seen.add(r.sellerId);const spend=decimal(r.adSpend,'AdSpend'),sales=decimal(r.adSales,'AdSales'),totalSales=decimal(r.totalSales,'TotalSales');
  out.push({sellerId:r.sellerId,sourceAccountId:r.sourceAccountId,date:r.date,currency:'INR',sourceReceipt:text(r.sourceReceipt,'source export receipt',250),status:[spend,sales,totalSales].some(v=>v===null)?'MISSING_METRIC':'OBSERVED_DAYS_COMPLETE',totals:{spend,sales,totalSales},ratios:{acos:{value:ratio(spend,sales,100)},tacos:{value:ratio(spend,totalSales,100)},roas:{value:ratio(sales,spend,1)}},source:'NORMALIZED_ADBREW_CSV',coveredDays:1,expectedDays:1});
 }
 return {sourceHash:bytesHash(raw),rows:out.sort((a,b)=>a.sellerId.localeCompare(b.sellerId))};
}
const decimalText=v=>v==null?null:String(v);
function summarize(facts,period){
 if(!period)return {status:'NOT_APPLICABLE',metrics:null,observedDays:0,expectedDays:0};
 const rows=facts.filter(r=>r.date>=period.from&&r.date<=period.to);
 const metrics=summarizeMetrics(rows),observedDays=new Set(rows.map(r=>r.date)).size;
 const known=metrics.orderedRevenue!==null&&metrics.orderedUnits!==null;
 const status=period.partial?'PARTIAL_DAY':!rows.length?'NO_FACTS':!known?'MISSING_METRIC':observedDays!==period.days?'PARTIAL_DAYS':'OBSERVED_DAYS_COMPLETE';
 return {period,status,observedDays,expectedDays:period.days,metrics:{orderedRevenue:decimalText(metrics.orderedRevenue),orderedUnits:decimalText(metrics.orderedUnits),shippedRevenue:decimalText(metrics.shippedRevenue),shippedUnits:decimalText(metrics.shippedUnits),asp:ratio(decimalText(metrics.orderedRevenue),decimalText(metrics.orderedUnits),1)},basis:'CANONICAL_ORDERED_REVENUE'};
}
function compare(a,b){
 const current=a?.metrics?.orderedRevenue??null,previous=b?.metrics?.orderedRevenue??null;
 if(!a||!b||a.status!=='OBSERVED_DAYS_COMPLETE'||b.status!=='OBSERVED_DAYS_COMPLETE'||a.expectedDays!==b.expectedDays)return {status:'NOT_COMPARABLE_COVERAGE_OR_PERIOD',growthPct:null,variance:null};
 const variance=difference(current,previous);
 if(previous===null||Number(previous)<=0)return {status:'NON_POSITIVE_BASELINE',growthPct:null,variance};
 return {status:'COMPARABLE_OBSERVED_DAYS',growthPct:change(Number(current),Number(previous),true),variance};
}
function target(rows,mtd,month){
 const chosen=chooseTargets(rows).find(r=>r.month===month),base={definitions:rows,definitionHash:hash(rows),target:chosen?.target??null,targetId:chosen?.targetId??null,breakdownId:chosen?.breakdownId??null,actual:mtd?.metrics?.orderedRevenue??null,achievementPct:null,basis:'CLOSED_MTD_ORDERED_REVENUE_OVER_FULL_MONTH_TARGET',pacingStatus:'NOT_CONFIGURED'};
 if(!chosen)return {...base,status:'MISSING_TARGET'};
 if(chosen.targetStatus!=='configured')return {...base,status:'CONFLICTING_OR_INVALID_TARGET'};
 if(Number(chosen.target)<=0)return {...base,status:'ZERO_TARGET'};
 if(mtd?.status!=='OBSERVED_DAYS_COMPLETE')return {...base,status:'INCOMPLETE_MTD'};
 return {...base,status:'COMPARABLE',achievementPct:ratio(base.actual,base.target,100)};
}
function walletInput(raw,brand,reportDate,now){
 exact(raw,['kind','accountRef','observedAtUtc','receipt','balanceMinor','rechargeMinor','note','conversationId'],'wallet evidence');
 if(!['BALANCE_OBSERVED','RECHARGE_CLAIMED'].includes(raw.kind)||raw.accountRef!==brand.walletAccountRef)throw invalid('Exact reviewed wallet account and evidence kind required.');
 const observedAtUtc=utc(raw.observedAtUtc);
 if(Date.parse(observedAtUtc)>Date.parse(now)||local(observedAtUtc).date!==reportDate)throw invalid('Wallet evidence must use actual report-date observation time and not be future.');
 const out={kind:raw.kind,accountRef:raw.accountRef,observedAtUtc,receipt:text(raw.receipt,'attributed wallet receipt',250),note:text(raw.note,'wallet evidence notes',1000,3),balanceMinor:null,rechargeMinor:null,conversationId:null};
 if(raw.kind==='BALANCE_OBSERVED'){out.balanceMinor=int(raw.balanceMinor,0,1000000000000,'balance in paise');if(raw.rechargeMinor!=null||raw.conversationId!=null)throw invalid('A balance observation cannot record recharge or communication.');}
 else{out.rechargeMinor=int(raw.rechargeMinor,1,1000000000000,'claimed recharge in paise');if(raw.balanceMinor!=null)throw invalid('A recharge receipt is not a balance observation.');out.conversationId=text(raw.conversationId,'existing seller conversation',50);}
 return out;
}
function walletState(events,brand,p,reportDate,now){
 const balance=events.filter(x=>x.kind==='BALANCE_OBSERVED').at(-1),claim=events.filter(x=>x.kind==='RECHARGE_CLAIMED').at(-1);
 const unverified=!!claim&&(!balance||Date.parse(balance.observedAtUtc)<=Date.parse(claim.observedAtUtc));
 const historical=local(now).date!==reportDate;
 const age=balance?(Date.parse(now)-Date.parse(balance.observedAtUtc))/60000:null;
 const freshness=!balance?'UNKNOWN':historical?'HISTORICAL_REPORT_DATE':age>p.walletMaxAgeMinutes?'STALE':'CURRENT';
 const threshold=brand.walletThresholdMinor,low=balance&&threshold!==null?balance.balanceMinor<threshold:null;
 return {balanceMinor:balance?.balanceMinor??null,balanceObservedAtUtc:balance?.observedAtUtc??null,balanceReceipt:balance?.receipt??null,thresholdMinor:threshold,freshness,low,recharge:claim?{amountMinor:claim.rechargeMinor,claimedAtUtc:claim.observedAtUtc,conversationId:claim.conversationId,state:unverified?'CLAIMED_AWAITING_LATER_BALANCE':'LATER_BALANCE_OBSERVED'}:null,status:!balance?'MISSING_BALANCE':unverified?'RECHARGE_UNVERIFIED':freshness==='STALE'?'STALE_BALANCE':low===true?'LOW_BALANCE':threshold===null?'THRESHOLD_NOT_CONFIGURED':'OBSERVED_BALANCE',independentlyVerified:false};
}
function flags(source,wallet,p){
 const result=[];
 if(p.profileKey==='ADS_WALLET_REPORT'){
  if(source.ads?.status!=='OBSERVED_DAYS_COMPLETE')result.push('ADS_SOURCE_INCOMPLETE');
  if(source.sales?.status!=='OBSERVED_DAYS_COMPLETE')result.push('GMS_SOURCE_INCOMPLETE');
  if(wallet?.balanceMinor==null)result.push('MISSING_BALANCE');
  if(wallet?.freshness==='STALE')result.push('STALE_BALANCE');
  if(wallet?.recharge?.state==='CLAIMED_AWAITING_LATER_BALANCE')result.push('RECHARGE_UNVERIFIED');
  if(wallet?.low===true)result.push('LOW_BALANCE');
  if(wallet?.thresholdMinor==null)result.push('THRESHOLD_NOT_CONFIGURED');
 }else{
  for(const k of ['yesterday','previousDay','last7','previous7','mtd','mtdPriorYear']){
   const status=source.periods[k]?.status;
   if(status==='NOT_APPLICABLE'&&['mtd','mtdPriorYear'].includes(k))result.push(k==='mtd'?'MTD_NOT_STARTED':'MTD_YOY_NOT_COMPARABLE');
   else if(status!=='OBSERVED_DAYS_COMPLETE')result.push(k==='mtdPriorYear'?'MTD_YOY_UNAVAILABLE':k.toUpperCase()+'_INCOMPLETE');
  }
  if(source.target?.status!=='COMPARABLE')result.push(source.periods.mtd?.status==='NOT_APPLICABLE'?'MTD_NOT_STARTED':'TARGET_UNAVAILABLE');
  if(Object.entries(source.comparisons).some(([k,x])=>x.status==='NOT_COMPARABLE_COVERAGE_OR_PERIOD'&&!(k==='mtdYear'&&(source.periods.mtd?.status==='NOT_APPLICABLE'||source.periods.mtdPriorYear?.status==='NOT_APPLICABLE'))))result.push('COMPARISON_UNAVAILABLE');
  if(Object.values(source.comparisons).some(x=>x.status==='NON_POSITIVE_BASELINE'))result.push('NON_POSITIVE_BASELINE');
  if(Object.values(source.comparisons).some(x=>x.growthPct!==null&&Math.abs(x.growthPct)>=p.materialChangePct))result.push('MATERIAL_CHANGE');
  if(source.asins?.unknownItems>0)result.push('ASIN_COVERAGE_INCOMPLETE');
 }
 if(source.issueRefs?.some(x=>['OOS','BUY_BOX','ASP','SUPPORT'].includes(x.kind)))result.push('EXISTING_ISSUES');
 return [...new Set(result)].sort();
}
function narrative(raw,source,wallet,p,now){
 exact(raw,['shareSummary','internalNote','findings','actions'],'report narrative');
 const out={shareSummary:text(raw.shareSummary,'seller-facing report summary',2400,5),internalNote:text(raw.internalNote,'internal validation note',2000,5),findings:[],actions:[]};
 if(!Array.isArray(raw.findings)||raw.findings.length>20||!Array.isArray(raw.actions)||raw.actions.length>20)throw invalid('Use bounded findings and actions.');
 for(const x of raw.findings){exact(x,['category','certainty','note','receipt','observedAtUtc'],'finding');if(!categories.includes(x.category)||!['HYPOTHESIS','OBSERVED_CONDITION'].includes(x.certainty))throw invalid('Finding needs hypothesis or attributed observation.');
  const f={category:x.category,certainty:x.certainty,note:text(x.note,'finding',1000,5),receipt:null,observedAtUtc:null};
  if(x.certainty==='OBSERVED_CONDITION'){f.receipt=text(x.receipt,'source receipt',250);f.observedAtUtc=utc(x.observedAtUtc);if(Date.parse(f.observedAtUtc)>Date.parse(now))throw invalid('Observation is future.');}
  else if(x.receipt!=null||x.observedAtUtc!=null)throw invalid('Hypothesis cannot claim verified evidence.');out.findings.push(f);
 }
 const required=flags(source,wallet,p);
 for(const x of raw.actions){exact(x,['flag','ownerId','dueAtUtc','nextAction','linkedIssue','conversationId'],'owned action');if(!required.includes(x.flag)&&x.flag!=='OTHER')throw invalid('Action must refer to a current report flag.');
  const a={flag:x.flag,ownerId:text(x.ownerId,'authorized owner',50),dueAtUtc:utc(x.dueAtUtc),nextAction:text(x.nextAction,'action',1200,5),linkedIssue:null,conversationId:null};
  if(Date.parse(a.dueAtUtc)<=Date.parse(now))throw invalid('Action deadline must be future.');
  if(x.linkedIssue!=null){exact(x.linkedIssue,['kind','id'],'existing issue');if(!source.issueRefs.some(i=>i.kind===x.linkedIssue.kind&&i.id===x.linkedIssue.id))throw invalid('Link only exact captured existing issue.');a.linkedIssue=x.linkedIssue;}
  if(x.conversationId!=null)a.conversationId=text(x.conversationId,'seller communication',50);
  if(['LOW_BALANCE','RECHARGE_UNVERIFIED'].includes(a.flag)&&!a.conversationId)throw invalid('Wallet replenishment follow-up must link an existing seller communication.');
  out.actions.push(a);
 }
 if(required.some(f=>!out.actions.some(a=>a.flag===f)))throw invalid('Every report exception needs an explicit owner and next action: '+required.filter(f=>!out.actions.some(a=>a.flag===f)).join(', '));
 return out;
}
function readiness(source,wallet,draft,p,now){
 const exceptions=flags(source,wallet,p);
 const incomplete=exceptions.filter(k=>!['MATERIAL_CHANGE','EXISTING_ISSUES','LOW_BALANCE','THRESHOLD_NOT_CONFIGURED','MTD_NOT_STARTED','MTD_YOY_NOT_COMPARABLE','NON_POSITIVE_BASELINE'].includes(k));
 const accounted=!!draft&&exceptions.every(k=>draft.actions.some(a=>a.flag===k&&Date.parse(a.dueAtUtc)>Date.parse(now)))&&draft.actions.every(a=>Date.parse(a.dueAtUtc)>Date.parse(now));
 return {exceptions,incomplete,accounted,ready:accounted&&(p.allowIncomplete||!incomplete.length),status:!accounted?'BLOCKED':incomplete.length?(p.allowIncomplete?'READY_WITH_EXCEPTIONS':'BLOCKED_INCOMPLETE'):'READY'};
}
function deliveryInput(raw,prior,approvedAt,now){
 exact(raw,['kind','occurredAtUtc','receipt','note','artifactHash','destinationId'],'delivery evidence');
 if(!['ATTEMPTED','FAILED','CONFIRMED_MANUAL'].includes(raw.kind))throw invalid('Select explicit delivery evidence type.');
 const at=utc(raw.occurredAtUtc);if(Date.parse(at)<Date.parse(approvedAt)||Date.parse(at)>Date.parse(now)||(prior&&Date.parse(at)<Date.parse(prior.occurredAtUtc)))throw invalid('Delivery evidence must follow approval and previous attempt and not be future.');
 if(raw.kind==='ATTEMPTED'&&prior&&!['FAILED'].includes(prior.kind))throw invalid('Record failed pending attempt before retrying; confirmed delivery is terminal.');
 if(raw.kind!=='ATTEMPTED'&&prior?.kind!=='ATTEMPTED')throw invalid('Delivery result requires an outstanding attempted send.');
 if(typeof raw.artifactHash!=='string'||!/^[a-f0-9]{64}$/.test(raw.artifactHash))throw invalid('Exact approved artifact hash required.');
 return {kind:raw.kind,occurredAtUtc:at,receipt:text(raw.receipt,'actual delivery receipt',250),note:text(raw.note,'delivery evidence',1000,3),artifactHash:raw.artifactHash,destinationId:text(raw.destinationId,'reviewed destination',50),attempt:raw.kind==='ATTEMPTED'?(prior?.attempt??0)+1:prior.attempt,independentlyVerified:false};
}
module.exports={profiles,categories,headers,hash,bytesHash,policy,day,local,utc,reportPeriods,importAds,summarize,compare,target,walletInput,walletState,flags,narrative,readiness,deliveryInput};
