'use strict';
const contracts=require('./canonicalContracts');
const {invalid,conflict,boundedText}=require('./corePersistence');
const {normalizeTaskRule}=require('./taskAutomationPolicy');
const routing=require('./r25RoutingPolicy');
const planner=require('./r4CalendarPlanner');
const {workingDeadline,localDate,addDays}=require('./r18SchedulePolicy');
const {profiles}=require('./r14OperationsPolicy');
const REPORTS=new Set(['ADS_WALLET_REPORT','GMS_DAILY_REPORT']);
const SCOPE='ALL_ASSIGNED';
function exact(x,keys){
 if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!keys.includes(k)))throw invalid('Unsupported all-seller workflow fields.');
}
function date(v){if(typeof v!=='string'||!/^\d{4}-\d\d-\d\d$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v+'T00:00:00Z').toISOString().slice(0,10)!==v||v<'2001-01-01')throw invalid('Select an exact start date.');return v;}
function normalize(raw,profile){
 exact(raw,['sellerScope','versionId','calendarId','calendarRevision','frequency','localTime','weekdays','monthDay','startDate','graceMinutes','reason','taskRule','reportSettings']);
 if(raw.sellerScope!==SCOPE||!profiles.some(p=>p.profileKey===profile))throw invalid('New workflow rules apply to all assigned sellers.');
 const taskRule=normalizeTaskRule(raw.taskRule,profile);
 if(!taskRule)throw invalid('Named workflow rule required.');
 if(!['DAILY','WEEKLY','TWICE_WEEKLY','MONTHLY'].includes(raw.frequency))throw invalid('Choose a recurring cadence.');
 if(raw.frequency==='MONTHLY'&&(!Number.isInteger(raw.monthDay)||raw.monthDay<1||raw.monthDay>28))throw invalid('Continuous monthly rules use days 1 to 28.');
 if(!Number.isSafeInteger(raw.calendarRevision)||raw.calendarRevision<1||!Number.isInteger(raw.graceMinutes)||raw.graceMinutes<1||raw.graceMinutes>1440)throw invalid('Choose a valid calendar and grace period.');
 const settings=raw.reportSettings??[];
 if(!Array.isArray(settings)||settings.length>1000||(!REPORTS.has(profile)&&settings.length))throw invalid('Report settings apply to report workflows only.');
 const ids=new Set(),reportSettings=settings.map(row=>{
  exact(row,['sellerId','walletAccountRef','walletThresholdMinor','destinationId']);
  const sellerId=contracts.id(row.sellerId),walletAccountRef=row.walletAccountRef??null,walletThresholdMinor=row.walletThresholdMinor??null,destinationId=row.destinationId==null?null:contracts.id(row.destinationId);
  if(ids.has(sellerId))throw invalid('Duplicate seller report settings.');ids.add(sellerId);
  if(walletAccountRef!==null&&(typeof walletAccountRef!=='string'||!walletAccountRef.trim()||walletAccountRef.length>100||walletAccountRef.trim()!==walletAccountRef))throw invalid('Invalid approved advertising account reference.');
  if(walletThresholdMinor!==null&&(!Number.isSafeInteger(walletThresholdMinor)||walletThresholdMinor<0||walletThresholdMinor>1000000000000))throw invalid('Invalid wallet threshold.');
  if(profile!=='ADS_WALLET_REPORT'&&(walletAccountRef!==null||walletThresholdMinor!==null))throw invalid('Wallet settings are only for advertising reports.');
  return {sellerId,walletAccountRef,walletThresholdMinor,destinationId};
 }).sort((a,b)=>a.sellerId.localeCompare(b.sellerId));
 return {sellerScope:SCOPE,versionId:contracts.id(raw.versionId),calendarId:contracts.id(raw.calendarId),calendarRevision:raw.calendarRevision,frequency:raw.frequency,localTime:raw.localTime,weekdays:raw.weekdays??null,monthDay:raw.monthDay??null,startDate:date(raw.startDate),graceMinutes:raw.graceMinutes,reason:boundedText(raw.reason,'approval reason',{min:5,max:1000}),taskRule,...(REPORTS.has(profile)&&{reportSettings})};
}
function forecast(config,definition,calendar,now,afterDate=null){
 const p=normalize(config,definition.profileKey),d=definition.policy;
 if(definition.oneOff||!routing.dynamic(d)||routing.internal(d)||d.assignment.strategy!=='SELLER_OWNER'||!routing.valid(d)||d.schedule.frequency!=='MANUAL')
  throw conflict('Use a published seller-owner template with supervisor review. A fixed employee template cannot cover every seller.');
 if(p.calendarId!==d.schedule.calendarId||calendar.id!==p.calendarId||calendar.revision!==p.calendarRevision||calendar.definition.timeZone!==d.schedule.timeZone)throw conflict('Approve the current published business calendar.');
 if(REPORTS.has(definition.profileKey)&&calendar.definition.timeZone!=='Asia/Kolkata')throw invalid('India reports require the India business calendar.');
 const start=[p.startDate,localDate(now,calendar.definition.timeZone),...(afterDate?[addDays(afterDate,1)]:[])].sort().at(-1);
 const schedule={frequency:p.frequency,timeZone:calendar.definition.timeZone,calendarId:p.calendarId,localTime:p.localTime,weekdays:p.weekdays,monthDay:p.monthDay,missedRun:'SKIP',eventKey:null};
 const slots=planner.forecast({calendar,policy:schedule,startDate:start,days:90,now:now.toISOString(),groupKey:'ALL_ASSIGNED'}).occurrences
  .filter(x=>x.disposition==='UPCOMING').map(x=>({localDate:x.localDate,atUtc:x.atUtc,dueAtUtc:workingDeadline(x.atUtc,calendar,d.deadlines.workingMinutes),state:'PENDING',reason:null}));
 if(!slots.length)throw conflict('No eligible occurrence in the next 90 days. Review the approved calendar and cadence.');
 return {config:p,slots};
}
function reportConfig(config,sellerId,profile){
 const row=(config.reportSettings||[]).find(x=>x.sellerId===sellerId)||{sellerId,walletAccountRef:null,walletThresholdMinor:null,destinationId:null};
 if(profile==='ADS_WALLET_REPORT'&&!row.walletAccountRef)return null;
 return row;
}
function batchLimit(profile){
 // The entire portfolio is always considered. Inventory, price and Buy Box
 // native work have independent 200-item limits; isolate large seller scopes.
 return ['BUY_BOX_RECOVERY','OOS_REPLENISHMENT','ASP_RECONCILIATION'].includes(profile)?1:20;
}
module.exports={SCOPE,REPORTS,normalize,forecast,reportConfig,batchLimit};
