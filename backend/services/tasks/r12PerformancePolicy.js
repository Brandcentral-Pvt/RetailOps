'use strict';
const {createHash}=require('node:crypto');
const {dateWindow}=require('../../utils/gmsPhase1');
const {priorWindow}=require('../gmsAnalyticsService');
const {change}=require('../dashboardFinancialMetrics');
const {toFixedUnits,fromFixedUnits,ratio}=require('../adsCanonicalMetrics');
const invalid=message=>Object.assign(new Error(message),{code:'TASKS_R12_INVALID',status:400});
const profiles=Object.freeze(['TOP_ASIN_MONITORING','GMS_ANALYSIS']);
const categories=Object.freeze(['INVENTORY','BUY_BOX','PRICE','LISTING','SUPPRESSION','NODE','ADS','TARGET','RATING','LQS','PO','DF','FORECAST','SUPPORT','COMMUNICATION','OTHER']);
const manualCategories=Object.freeze(['INVENTORY','BUY_BOX','PRICE','LISTING','SUPPRESSION','NODE','LQS','PO','DF','FORECAST','SUPPORT','COMMUNICATION']);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&[Object.prototype,null].includes(Object.getPrototypeOf(x));
function exact(x,keys,label){if(!plain(x)||Object.keys(x).some(k=>!keys.includes(k)||x[k]===undefined))throw invalid('Unexpected '+label+' properties.');return x;}
function text(x,label,max=200,min=1){if(typeof x!=='string'||x.trim().length<min||x.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(x))throw invalid('Invalid '+label+'.');return x.trim();}
function integer(x,min,max,label){if(!Number.isInteger(x)||x<min||x>max)throw invalid('Invalid '+label+'.');return x;}
function utc(x){if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(x))throw invalid('Explicit UTC time required.');const d=new Date(x);if(!Number.isFinite(+d)||d.toISOString().slice(0,19)!==x.slice(0,19))throw invalid('Invalid UTC time.');return d.toISOString();}
function policy(x){
 exact(x,['currency','rankMetric','cohortPercent','declinePercent','ratingThreshold','maxCatalogAgeMinutes','maxRangeDays','maxCatalogItems','includeAds','includeTargets','allowMissingTarget','manualChecks','fallbackQueue'],'performance policy');
 if(x.currency!=='INR')throw invalid('R12 GMS source has no currency column; only reviewed INR source basis is supported.');
 if(!['orderedRevenue','orderedUnits'].includes(x.rankMetric))throw invalid('Select an explicit contribution metric.');
 if(x.ratingThreshold!==4)throw invalid('The workbook rating criterion is strictly below 4.0.');
 for(const k of ['includeAds','includeTargets','allowMissingTarget'])if(typeof x[k]!=='boolean')throw invalid('Review '+k+' explicitly.');
 if(!x.includeTargets&&!x.allowMissingTarget)throw invalid('Required target comparison cannot use a disabled target source.');
 if(!Array.isArray(x.manualChecks)||x.manualChecks.some(k=>!manualCategories.includes(k))||new Set(x.manualChecks).size!==x.manualChecks.length)throw invalid('Select reviewed distinct manual check categories.');
 return {currency:'INR',rankMetric:x.rankMetric,cohortPercent:integer(x.cohortPercent,1,100,'cohort percent'),declinePercent:integer(x.declinePercent,1,100,'material decline percent'),ratingThreshold:4,maxCatalogAgeMinutes:integer(x.maxCatalogAgeMinutes,5,10080,'catalog age minutes'),maxRangeDays:integer(x.maxRangeDays,1,31,'reporting days'),maxCatalogItems:integer(x.maxCatalogItems,1,5000,'catalog capacity'),includeAds:x.includeAds,includeTargets:x.includeTargets,allowMissingTarget:x.allowMissingTarget,manualChecks:[...x.manualChecks].sort(),fallbackQueue:text(x.fallbackQueue,'reviewed escalation queue',100)};
}
function window(input,p,today){
 exact(input,['startDate','endDate'],'reporting window');
 if(typeof input.startDate!=='string'||typeof input.endDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate)||!/^\d{4}-\d{2}-\d{2}$/.test(input.endDate))throw invalid('Use explicit calendar dates.');
 let w;try{w=dateWindow(input.startDate,input.endDate,{required:true});}catch(e){throw invalid(e.message);}
 const prior=priorWindow(w);
 if(w.from<'2000-01-01'||w.to>today||prior.days>p.maxRangeDays)throw invalid('Use a completed or current reviewed bounded reporting period.');
 return {current:{from:w.from,to:w.to,days:prior.days},previous:prior};
}
function metric(value){if(value===null||value===undefined)return null;try{return fromFixedUnits(toFixedUnits(String(value)));}catch{throw invalid('Invalid canonical numeric source.');}}
function coverage(days,expected,revenue,units){
 if(!Number.isInteger(days)||days<0||days>expected)throw invalid('Invalid source day coverage.');
 return days===0?'NO_FACTS':revenue===null||units===null?'MISSING_METRIC':days!==expected?'PARTIAL_DAYS':'OBSERVED_DAYS_COMPLETE';
}
function gms(row,days){
 const currentRevenue=metric(row?.currentRevenue),previousRevenue=metric(row?.previousRevenue),currentUnits=metric(row?.currentUnits),previousUnits=metric(row?.previousUnits);
 const currentDays=Number(row?.currentDays??0),previousDays=Number(row?.previousDays??0);
 const currentCoverage=coverage(currentDays,days,currentRevenue,currentUnits),previousCoverage=coverage(previousDays,days,previousRevenue,previousUnits);
 const comparable=currentCoverage==='OBSERVED_DAYS_COMPLETE'&&previousCoverage==='OBSERVED_DAYS_COMPLETE';
 // Keep canonical exact decimal text, and call the existing change helper only on safe display numbers.
 function delta(a,b){if(!comparable||a===null||b===null||Number(b)<=0||!Number.isSafeInteger(Math.round(Number(a)*100))||!Number.isSafeInteger(Math.round(Number(b)*100)))return null;return change(Number(a),Number(b),true);}
 return {currentRevenue,previousRevenue,currentUnits,previousUnits,currentDays,previousDays,expectedDays:days,currentCoverage,previousCoverage,revenueChangePct:delta(currentRevenue,previousRevenue),unitChangePct:delta(currentUnits,previousUnits),comparisonStatus:!comparable?'INSUFFICIENT_OBSERVED_COVERAGE':previousRevenue===null||Number(previousRevenue)<=0?'NON_POSITIVE_REVENUE_BASELINE':'COMPARABLE_OBSERVED_DAYS'};
}
function cohort(rows,p){
 // Denominator is all eligible mapped active seller/ASIN rows with positive observed selected metric, not the visible page.
 const groups=new Map(),ranked=new Map();
 for(const row of rows){if(row.kind!=='CATALOG')continue;const a=groups.get(row.sellerId)||[];a.push(row);groups.set(row.sellerId,a);}
 const summaries=[];
 for(const [sellerId,items] of groups){
   const positives=[];let unknown=0,nonPositive=0,partial=0,incomplete=0;
   for(const r of items){if(r.gms.currentCoverage!=='OBSERVED_DAYS_COMPLETE')incomplete++;const v=p.rankMetric==='orderedRevenue'?r.gms.currentRevenue:r.gms.currentUnits;const n=v===null?null:toFixedUnits(v);
     if(n===null||r.mappingStatus!=='UNIQUE'){unknown++;ranked.set(r.subjectKey,{state:'UNKNOWN',rank:null,contributionPct:null});}
     else if(n<=0n){nonPositive++;ranked.set(r.subjectKey,{state:'NON_POSITIVE',rank:null,contributionPct:null});}
     else{positives.push({r,n});if(r.gms.currentCoverage!=='OBSERVED_DAYS_COMPLETE')partial++;}
   }
   positives.sort((a,b)=>a.n===b.n?a.r.subjectKey.localeCompare(b.r.subjectKey):a.n>b.n?-1:1);
   const total=positives.reduce((a,b)=>a+b.n,0n);let sum=0n,head=0,headValue=0n;
   for(let i=0;i<positives.length;i++){const {r,n}=positives[i],isHead=sum*100n<total*BigInt(p.cohortPercent);sum+=n;if(isHead){head++;headValue+=n;}ranked.set(r.subjectKey,{state:isHead?'PRIORITY':'OTHER',rank:i+1,contributionPct:ratio(fromFixedUnits(n),fromFixedUnits(total),100)});}
   summaries.push({sellerId,eligibleItems:items.length,positiveItems:positives.length,priorityItems:head,unknownItems:unknown,nonPositiveItems:nonPositive,partialPositiveItems:partial,incompleteItems:incomplete,observedPositiveTotal:total===0n?null:fromFixedUnits(total),priorityContributionPct:total===0n?null:ratio(fromFixedUnits(headValue),fromFixedUnits(total),100),basis:'POSITIVE_OBSERVED_ELIGIBLE_ITEMS',fullCoverage:unknown===0&&incomplete===0});
 }
 return {rows:rows.map(r=>({...r,cohort:ranked.get(r.subjectKey)||null})),summaries};
}
function flags(row,p,profile){
 const result=[];
 if(row.mappingStatus==='AMBIGUOUS')result.push('CATALOG_MAPPING_AMBIGUOUS');
 if(row.gms.currentCoverage!=='OBSERVED_DAYS_COMPLETE')result.push('GMS_CURRENT_COVERAGE');
 if(row.gms.previousCoverage!=='OBSERVED_DAYS_COMPLETE')result.push('GMS_COMPARISON_COVERAGE');
 if(row.gms.revenueChangePct!==null&&row.gms.revenueChangePct<=-p.declinePercent)result.push('GMS_MATERIAL_DECLINE');
 if(row.kind==='CATALOG'&&profile==='TOP_ASIN_MONITORING'){
   if(row.catalog.freshness!=='CURRENT')result.push('CATALOG_FRESHNESS');
   if(row.catalog.rating===null)result.push('RATING_UNKNOWN');
   else if(row.catalog.rating<p.ratingThreshold)result.push('RATING_BELOW_4');
   if(p.includeAds&&row.ads?.status!=='OBSERVED_DAYS_COMPLETE')result.push('ADS_COVERAGE');
 }
 if(row.kind==='CATALOG'&&row.issueRefs.some(x=>['BUY_BOX','OOS','ASP','SUPPORT'].includes(x.kind)))result.push('EXISTING_ISSUE');
 if(row.kind==='SELLER'&&p.includeTargets&&row.target?.status!=='COMPARABLE')result.push('TARGET_UNAVAILABLE_OR_INCOMPATIBLE');
 if(row.kind==='SELLER'&&row.target?.status==='COMPARABLE'&&row.target.attainmentPct!==null&&row.target.attainmentPct<100)result.push('TARGET_GAP');
 return [...new Set(result)].sort();
}
function reviewInput(raw,row,p,nowUtc){
 exact(raw,['subjectKey','disposition','note','manualChecks','findings','ownerId','dueAtUtc','nextAction','linkedIssue'],'monitoring disposition');
 if(raw.subjectKey!==row.subjectKey)throw invalid('Disposition must match exact snapshot subject.');
 if(!['NO_ACTION','FOLLOW_UP','LINK_EXISTING','ESCALATE'].includes(raw.disposition))throw invalid('Select an explicit disposition.');
 const out={subjectKey:row.subjectKey,disposition:raw.disposition,note:text(raw.note,'analysis reasoning',1600,5),manualChecks:[],findings:[],ownerId:null,dueAtUtc:null,nextAction:null,linkedIssue:null};
 const expected=row.kind==='CATALOG'?p.manualChecks:[];
 if(!Array.isArray(raw.manualChecks)||raw.manualChecks.length!==expected.length||new Set(raw.manualChecks.map(x=>x?.category)).size!==expected.length)throw invalid('Account for every reviewed manual check, including unknown sources.');
 for(const x of raw.manualChecks){exact(x,['category','state','sourceReceipt','observedAtUtc','note'],'manual check');if(!expected.includes(x.category)||!['OBSERVED_NORMAL','OBSERVED_EXCEPTION','UNKNOWN'].includes(x.state))throw invalid('Invalid manual check category or state.');
   const check={category:x.category,state:x.state,note:text(x.note,'check notes',700,3),sourceReceipt:null,observedAtUtc:null};
   if(x.state!=='UNKNOWN'){check.sourceReceipt=text(x.sourceReceipt,'manual source receipt',250);check.observedAtUtc=utc(x.observedAtUtc);if(Date.parse(check.observedAtUtc)>Date.parse(nowUtc)||Date.parse(nowUtc)-Date.parse(check.observedAtUtc)>p.maxCatalogAgeMinutes*60000)throw invalid('Manual check evidence must be within reviewed freshness window and not future.');}
   else if(x.sourceReceipt!=null||x.observedAtUtc!=null)throw invalid('Unknown check cannot claim source evidence.');
   out.manualChecks.push(check);
 }
 out.manualChecks.sort((a,b)=>a.category.localeCompare(b.category));
 if(!Array.isArray(raw.findings)||raw.findings.length>20)throw invalid('Findings must be a bounded array.');
 for(const x of raw.findings){exact(x,['category','certainty','note','sourceReceipt','observedAtUtc'],'finding');if(!categories.includes(x.category)||!['HYPOTHESIS','OBSERVED_CONDITION'].includes(x.certainty))throw invalid('Use hypothesis or observed condition, not an inferred proven cause.');
   const f={category:x.category,certainty:x.certainty,note:text(x.note,'finding',1000,5),sourceReceipt:null,observedAtUtc:null};
   if(x.certainty==='OBSERVED_CONDITION'){f.sourceReceipt=text(x.sourceReceipt,'attributed observation receipt',250);f.observedAtUtc=utc(x.observedAtUtc);if(Date.parse(f.observedAtUtc)>Date.parse(nowUtc))throw invalid('Finding observation cannot be future.');}
   else if(x.sourceReceipt!=null||x.observedAtUtc!=null)throw invalid('Hypotheses must remain explicitly unverified.');
   out.findings.push(f);
 }
 const unresolved=row.flags.length>0||out.manualChecks.some(x=>x.state!=='OBSERVED_NORMAL')||out.findings.length>0;
 if(out.disposition==='NO_ACTION'){if(unresolved)throw invalid('A flagged condition, unknown check or finding requires an accountable follow-up.');if(raw.ownerId!=null||raw.dueAtUtc!=null||raw.nextAction!=null||raw.linkedIssue!=null)throw invalid('No-action disposition cannot carry an implied corrective action.');}
 else{
   out.ownerId=text(raw.ownerId,'current authorized owner',50);out.dueAtUtc=utc(raw.dueAtUtc);out.nextAction=text(raw.nextAction,'next action',1200,5);
   if(Date.parse(out.dueAtUtc)<=Date.parse(nowUtc))throw invalid('Follow-up deadline must be future.');
   if(out.disposition==='LINK_EXISTING'){
     exact(raw.linkedIssue,['kind','id'],'existing business issue');
     const ref=row.issueRefs.find(x=>x.kind===raw.linkedIssue.kind&&x.id===raw.linkedIssue.id);
     if(!ref)throw invalid('Select an existing exact scoped business reference from this observation.');
     out.linkedIssue={kind:ref.kind,id:ref.id};
   }else if(raw.linkedIssue!=null)throw invalid('Existing reference requires LINK_EXISTING disposition.');
 }
 return out;
}
function disposition(rows,decisions,p,nowUtc){
 const latest=new Map(decisions.map(x=>[x.subjectKey,x]));
 let reviewed=0,ready=0,followups=0,expired=0,targetBlocked=0;
 for(const r of rows){
   const d=latest.get(r.subjectKey);
   if(!p.allowMissingTarget&&r.kind==='SELLER'&&p.includeTargets&&r.target?.status!=='COMPARABLE')targetBlocked++;
   if(!d)continue;reviewed++;
   if(d.disposition==='NO_ACTION')ready++;
   else{followups++;if(Date.parse(d.dueAtUtc)>Date.parse(nowUtc))ready++;else expired++;}
 }
 return {total:rows.length,reviewed,ready,followups,expired,targetBlocked,complete:rows.length>0&&ready===rows.length&&targetBlocked===0,verifiedRecovery:false};
}
module.exports={profiles,categories,manualCategories,hash,policy,window,gms,cohort,flags,reviewInput,disposition,utc};
