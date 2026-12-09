'use strict';
const contracts=require('./canonicalContracts');
const routingPolicy=require('./r25RoutingPolicy');
const planner=require('./r4CalendarPlanner');
const {invalid,conflict,boundedText}=require('./corePersistence');
const {profiles}=require('./r14OperationsPolicy');
const {requestIdentity}=require('./r18AdmissionContext');
const {normalizeTaskRule}=require('./taskAutomationPolicy');
const recurring=['DAILY','WEEKLY','TWICE_WEEKLY','MONTHLY'];
const DAY=86400000;
const ROLLING_DAYS=45;
function own(input,keys,label){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!keys.includes(k)))throw invalid('Invalid '+label+' fields.');
 return input;
}
function day(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw invalid('Use an exact local date.');
 const t=Date.parse(value+'T00:00:00.000Z');
 if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==value||value<'2001-01-01')throw invalid('Invalid local date.');
 return value;
}
function localDate(time,zone){
 const parts=new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(time);
 const p=Object.fromEntries(parts.filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
 return p.year+'-'+p.month+'-'+p.day;
}
function addDays(date,n){return new Date(Date.parse(date+'T00:00:00.000Z')+n*DAY).toISOString().slice(0,10);}
function integer(v,label,min,max){if(!Number.isInteger(v)||v<min||v>max)throw invalid('Invalid '+label+'.');return v;}
function workingDeadline(atUtc,calendar,minutes){
 integer(minutes,'published working-minute deadline',1,525600);
 const c=calendar.definition,closed=new Set(c.closedDates);
 let date=localDate(new Date(atUtc),c.timeZone),remaining=minutes*60000,cursor=Date.parse(atUtc);
 for(let i=0;i<1096;i++,date=addDays(date,1)){
  const weekday=(new Date(date+'T00:00:00Z').getUTCDay()+6)%7+1;
  if(!c.workingDays.includes(weekday)||closed.has(date))continue;
  const start=Date.parse(planner.resolveLocal(date,c.startLocal,c.timeZone));
  const end=Date.parse(planner.resolveLocal(date,c.endLocal,c.timeZone));
  const from=Math.max(cursor,start),available=Math.max(0,end-from);
  if(remaining<=available&&available>0)return new Date(from+remaining).toISOString();
  remaining-=available;
 }
 throw invalid('Published working deadline exceeds the supported calendar horizon.');
}
function normalizedInput(raw,profileKey){
 own(raw,['versionId','assigneeId','reviewerId','sellerIds','teamId','calendarId','calendarRevision','frequency','localTime','weekdays','monthDay','missedRun','startDate','endDate','graceMinutes','extras','reason','taskRule'],'schedule');
 if(!profiles.some(p=>p.profileKey===profileKey))throw invalid('Select a supported published specialist profile.');
 const assigneeId=contracts.id(raw.assigneeId),reviewerId=contracts.id(raw.reviewerId);
 if(assigneeId===reviewerId)throw invalid('An independent reviewer is required.');
 const teamId=raw.teamId==null?null:contracts.id(raw.teamId);
 if(teamId){if(profileKey!=='MANAGEMENT_REQUEST'||!Array.isArray(raw.sellerIds)||raw.sellerIds.length)throw invalid('Internal schedules require a team and no sellers.');}
 else if(!Array.isArray(raw.sellerIds)||raw.sellerIds.length<1||raw.sellerIds.length>20||new Set(raw.sellerIds).size!==raw.sellerIds.length)throw invalid('Choose 1 to 20 unique sellers.');
 const sellerIds=raw.sellerIds.map(contracts.id).sort();
 const taskRule=normalizeTaskRule(raw.taskRule,profileKey);
 const startDate=day(raw.startDate),ongoing=raw.endDate===undefined;
 if(ongoing&&(!taskRule||raw.missedRun!=='SKIP'||(raw.frequency==='MONTHLY'&&(!Number.isInteger(raw.monthDay)||raw.monthDay<1||raw.monthDay>28))))
  throw invalid('Ongoing named rules require SKIP and monthly days from 1 to 28.');
 const endDate=ongoing?undefined:day(raw.endDate);
 if(!ongoing)integer((Date.parse(endDate)-Date.parse(startDate))/DAY+1,'schedule horizon (1 to 90 local days)',1,90);
 if(!recurring.includes(raw.frequency)||!['SKIP','DEFER','MANUAL_REPLAY'].includes(raw.missedRun))throw invalid('Explicit recurring cadence and missed-run policy required.');
 const extra=raw.extras??{};
 let extras={};
 if(profileKey==='MANAGEMENT_REQUEST'){
  own(extra,['category','objective','successCriteria','deliverableKind','deliverableLabel','minimumEvidence'],'management schedule');
  if(!['GENERAL','RC_NEW_BRAND','RC_INVENTORY','VENDOR_COST_CHECK','DEAL_SUBMISSION','PICKUP_ADDRESS','LMS_TRAINING','STATUS_SHARING','OTHER'].includes(extra.category)||!['TEXT','DATE','BOOLEAN','DECIMAL'].includes(extra.deliverableKind))throw invalid('Choose a valid management deliverable.');
  extras={category:extra.category,objective:boundedText(extra.objective,'objective',{min:8,max:1500}),successCriteria:boundedText(extra.successCriteria,'success criteria',{min:8,max:3000}),deliverableKind:extra.deliverableKind,deliverableLabel:boundedText(extra.deliverableLabel,'deliverable label',{min:5,max:180}),minimumEvidence:integer(extra.minimumEvidence,'minimum evidence',0,5)};
 }else if(['ADS_WALLET_REPORT','GMS_DAILY_REPORT'].includes(profileKey)){
  own(extra,['brandConfigs'],'report schedule');
  if(!Array.isArray(extra.brandConfigs)||extra.brandConfigs.length!==sellerIds.length)throw invalid('Review one brand configuration per seller.');
  extras={brandConfigs:extra.brandConfigs.map(x=>{
   own(x,['sellerId','walletAccountRef','walletThresholdMinor','destinationId'],'report brand');
   const sellerId=contracts.id(x.sellerId),walletAccountRef=x.walletAccountRef??null,walletThresholdMinor=x.walletThresholdMinor??null,destinationId=x.destinationId==null?null:contracts.id(x.destinationId);
   if(!sellerIds.includes(sellerId))throw invalid('Foreign report seller.');
   if(profileKey==='ADS_WALLET_REPORT'){if(typeof walletAccountRef!=='string'||!walletAccountRef.trim()||walletAccountRef.length>100||walletAccountRef!==walletAccountRef.trim())throw invalid('Reviewed advertising account reference required.');if(walletThresholdMinor!==null)integer(walletThresholdMinor,'wallet threshold',0,1000000000000);}
   else if(walletAccountRef!==null||walletThresholdMinor!==null)throw invalid('GMS reports cannot include wallet settings.');
   return {sellerId,walletAccountRef,walletThresholdMinor,destinationId};
  }).sort((a,b)=>a.sellerId.localeCompare(b.sellerId))};
  if(new Set(extras.brandConfigs.map(x=>x.sellerId)).size!==sellerIds.length)throw invalid('Duplicate report seller.');
 }else if(profileKey==='OOS_REPLENISHMENT'){
  own(extra,['onlyAffected'],'inventory recovery schedule');
  if(extra.onlyAffected!==undefined){if(extra.onlyAffected!==true)throw invalid('Affected inventory work must be explicitly enabled.');extras={onlyAffected:true};}
  if(taskRule?.trigger==='OPEN_OOS')extras={onlyAffected:true};
  else if(taskRule&&extra.onlyAffected===true)throw invalid('Select the open OOS incident trigger for affected-only work.');
 }else own(extra,[],'specialist schedule');
 return {versionId:contracts.id(raw.versionId),assigneeId,reviewerId,sellerIds,...(teamId?{teamId}:{}),calendarId:contracts.id(raw.calendarId),calendarRevision:integer(raw.calendarRevision,'calendar revision',1,2147483646),frequency:raw.frequency,localTime:raw.localTime??null,weekdays:raw.weekdays??null,monthDay:raw.monthDay??null,missedRun:raw.missedRun,startDate,...(endDate===undefined?{}:{endDate}),graceMinutes:integer(raw.graceMinutes,'admission grace minutes',1,1440),extras,reason:boundedText(raw.reason,'schedule approval reason',{min:5,max:1000}),...(taskRule?{taskRule}:{})};
}
function buildPlan({input,definition,templateId,calendar,now,rangeStart}){
 const p=normalizedInput(input,definition.profileKey),policy=definition.policy;
 if(definition.oneOff===true)throw conflict('Custom one-time work cannot be scheduled. Save a reusable template instead.');
 if(definition.profileKey==='MANAGEMENT_REQUEST'&&p.extras.minimumEvidence<(policy.evidence?.minimumCount||0))throw invalid('The schedule must retain the template minimum proof count.');
 if(policy.schedule?.frequency!=='MANUAL'||!routingPolicy.matches(policy,p.assigneeId,p.reviewerId,p.teamId||null))throw conflict('A published explicit manual execution contract with the selected independent people is required.');
 if(p.calendarId!==policy.schedule.calendarId||calendar.id!==p.calendarId||calendar.revision!==p.calendarRevision||calendar.definition.timeZone!==policy.schedule.timeZone)throw conflict('Schedule must pin the published calendar identity, current revision and time zone.');
 if(['ADS_WALLET_REPORT','GMS_DAILY_REPORT'].includes(definition.profileKey)&&calendar.definition.timeZone!=='Asia/Kolkata')throw invalid('India report schedules require Asia/Kolkata.');
 if(!Number.isFinite(now.getTime()))throw invalid('Invalid current clock.');
 const schedule={frequency:p.frequency,timeZone:calendar.definition.timeZone,calendarId:p.calendarId,localTime:p.localTime,weekdays:p.weekdays,monthDay:p.monthDay,missedRun:p.missedRun,eventKey:null};
 const ongoing=p.endDate===undefined;
 if(rangeStart!==undefined&&!ongoing)throw invalid('Only ongoing rules may use a rolling planning range.');
 const start=ongoing?[p.startDate,rangeStart===undefined?localDate(now,calendar.definition.timeZone):day(rangeStart)].sort().at(-1):p.startDate;
 const days=ongoing?ROLLING_DAYS:(Date.parse(p.endDate)-Date.parse(p.startDate))/DAY+1;
 const forecast=planner.forecast({calendar,policy:schedule,startDate:start,days,now:now.toISOString(),groupKey:p.assigneeId});
 if(!forecast.occurrences.length)throw invalid('The selected date range contains no occurrences.');
 const slots=forecast.occurrences.map(o=>{
  const state=o.disposition==='UPCOMING'?'PENDING':o.disposition;
  return {localDate:o.localDate,atUtc:o.atUtc,dueAtUtc:workingDeadline(o.atUtc,calendar,policy.deadlines?.workingMinutes),
   state,reason:o.reason,requestId:requestIdentity({templateId,assigneeId:p.assigneeId,localDate:o.localDate})};
 });
 return {config:p,slots,...(ongoing&&{plannedThrough:addDays(start,days-1)})};
}
function decision(slot,now,graceMinutes){
 const at=Date.parse(slot.atUtc);
 if(now.getTime()<at)return 'WAIT';
 if(now.getTime()>at+graceMinutes*60000||now.getTime()>=Date.parse(slot.dueAtUtc))return 'MISSED';
 return 'ADMIT';
}
module.exports={normalizedInput,buildPlan,workingDeadline,decision,localDate,addDays,ROLLING_DAYS};
