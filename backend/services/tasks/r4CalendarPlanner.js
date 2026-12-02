'use strict';

// Pure reviewed calendar planner. Nothing in this module admits tasks, moves
// occurrence cursors or runs a queue. Profiles need their own approved
// execution adapter before forecast slots can become live work.
const { createHash } = require('node:crypto');
const { invalid } = require('./corePersistence');

const isoDate = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const hhmm = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const allowedFreq = ['MANUAL','EVENT','DAILY','WEEKLY','TWICE_WEEKLY','MONTHLY'];
const presence = obj => Boolean(obj && typeof obj==='object' && !Array.isArray(obj));
const fail = msg => { throw invalid(msg); };
const validateDate = input => {
  if (typeof input!=='string'||!isoDate.test(input)||new Date(input+'T00:00:00.000Z').toISOString().slice(0,10)!==input)
    fail('Use a real local calendar date YYYY-MM-DD.');
  return input;
};
function timeZone(input){
  if(typeof input!=='string'||input.length>80||!/^[A-Za-z0-9_+/-]+$/.test(input))fail('Choose an IANA time zone.');
  try{new Intl.DateTimeFormat('en-US',{timeZone:input}).format(0);}
  catch{fail('The selected time zone is not recognized.');}
  return input;
}
function calendarDefinition(input){
  if(!presence(input)||Object.keys(input).some(x=>!['name','timeZone','workingDays','startLocal','endLocal','closedDates'].includes(x)))
    fail('Unsupported calendar fields.');
  if(typeof input.name!=='string'||input.name.trim().length<3||input.name.length>160)fail('Name the business calendar.');
  const zone=timeZone(input.timeZone);
  if(!Array.isArray(input.workingDays)||!input.workingDays.length||input.workingDays.length>7
    ||input.workingDays.some(x=>!Number.isInteger(x)||x<1||x>7)
    ||new Set(input.workingDays).size!==input.workingDays.length)fail('Select 1 to 7 unique ISO working weekdays.');
  if(typeof input.startLocal!=='string'||!hhmm.test(input.startLocal)
    ||typeof input.endLocal!=='string'||!hhmm.test(input.endLocal)||input.startLocal>=input.endLocal)
    fail('Set a valid working time window in HH:mm.');
  if(!Array.isArray(input.closedDates)||input.closedDates.length>365
    ||new Set(input.closedDates).size!==input.closedDates.length)fail('Calendar closures must be unique and bounded.');
  const closures=input.closedDates.map(validateDate).sort();
  return { name:input.name.trim(),timeZone:zone,
    workingDays:[...input.workingDays].sort((a,b)=>a-b),startLocal:input.startLocal,
    endLocal:input.endLocal,closedDates:closures };
}
function calendarHash(value){
  return createHash('sha256').update(JSON.stringify(value),'utf8').digest('hex');
}
const formatters=new Map();
function localParts(time,zone){
  let formatter=formatters.get(zone);
  if(!formatter){
    formatter=new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
      hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    formatters.set(zone,formatter);
  }
  const parts=Object.fromEntries(formatter.formatToParts(time).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));
  return { date:parts.year+'-'+parts.month+'-'+parts.day,hour:parts.hour,minute:parts.minute };
}
function resolveLocal(date,clock,zone){
  const approximate=new Date(date+'T'+clock+':00.000Z').getTime();
  const offsetAt=time=>{
    const p=localParts(new Date(time),zone);
    return (Date.UTC(Number(p.date.slice(0,4)),Number(p.date.slice(5,7))-1,Number(p.date.slice(8,10)),
      Number(p.hour),Number(p.minute))-time)/60000;
  };
  const offsets=new Set([offsetAt(approximate),offsetAt(approximate-86400000),offsetAt(approximate+86400000)]);
  const candidates=[...offsets].map(offset=>approximate-offset*60000).filter(timestamp=>{
    const actual=localParts(new Date(timestamp),zone);
    return actual.date===date && actual.hour+':'+actual.minute===clock;
  });
  if(candidates.length!==1)fail('The scheduled local time is missing or ambiguous due to a time-zone transition. Choose an explicit different time.');
  return new Date(candidates[0]).toISOString();
}
function weekday(date){
  return ((new Date(date+'T00:00:00.000Z').getUTCDay()+6)%7)+1;
}
function addDays(date,amount){
  const t=new Date(date+'T00:00:00.000Z');t.setUTCDate(t.getUTCDate()+amount);return t.toISOString().slice(0,10);
}
function normalizedSchedule(input,calendar){
  if(!presence(input)||Object.keys(input).some(x=>!['frequency','timeZone','calendarId','localTime','weekdays','monthDay','eventKey','missedRun'].includes(x)))
    fail('Unsupported schedule policy.');
  if(!allowedFreq.includes(input.frequency))fail('Select an approved cadence.');
  if(input.calendarId!==calendar.id||input.timeZone!==calendar.definition.timeZone)
    fail('Schedule must reference this exact approved business calendar and time zone.');
  if(['MANUAL','EVENT'].includes(input.frequency)){
    if(input.localTime!==null && input.localTime!==undefined)fail('Manual and event work has no automatic local run time.');
    return {...input};
  }
  if(typeof input.localTime!=='string'||!hhmm.test(input.localTime))fail('Select an exact recurring run time.');
  if(input.localTime<calendar.definition.startLocal||input.localTime>=calendar.definition.endLocal)
    fail('Scheduled time must fall within configured business hours.');
  if(!['SKIP','DEFER','MANUAL_REPLAY'].includes(input.missedRun))fail('Configure an explicit missed-run policy.');
  if(['WEEKLY','TWICE_WEEKLY'].includes(input.frequency)){
    if(!Array.isArray(input.weekdays)||input.weekdays.length!==(input.frequency==='WEEKLY'?1:2)
      ||input.weekdays.some(d=>!Number.isInteger(d)||d<1||d>7)
      ||new Set(input.weekdays).size!==input.weekdays.length)fail('Select exact ISO weekdays for this cadence.');
  }else if(input.weekdays && input.weekdays.length)fail('Only weekly schedules can specify weekdays.');
  if(input.frequency==='MONTHLY'){
    if(!Number.isInteger(input.monthDay)||input.monthDay<1||input.monthDay>31)
      fail('Select a valid explicit day of month.');
  }else if(input.monthDay!==undefined&&input.monthDay!==null)fail('Only monthly schedules can specify the day of month.');
  return input;
}
function forecast({calendar,policy,startDate,days=35,now=new Date().toISOString(),groupKey='main'}){
  if(!presence(calendar)||!calendar.id||!Number.isInteger(calendar.revision)||calendar.revision<1)
    fail('Select a saved, versioned business calendar.');
  const normalized=calendarDefinition(calendar.definition);
  const safe={...calendar,definition:normalized};
  const p=normalizedSchedule(policy,safe);
  validateDate(startDate);
  if(!Number.isInteger(days)||days<1||days>90)fail('Preview window must be 1 to 90 days.');
  if(typeof now!=='string'||Number.isNaN(Date.parse(now)))fail('Use a valid current instant.');
  if(typeof groupKey!=='string'||!groupKey.length||groupKey.length>120||/[\u0000-\u001f]/.test(groupKey))
    fail('Invalid schedule group identity.');
  if(['MANUAL','EVENT'].includes(p.frequency)){
    return {calendarId:calendar.id,calendarRevision:calendar.revision,
      timeZone:normalized.timeZone,frequency:p.frequency,occurrences:[],reason:'EXPLICIT_TRIGGER_REQUIRED'};
  }
  const nowMs=new Date(now).valueOf(),closed=new Set(normalized.closedDates);
  const occurrences=[];
  for(let n=0;n<days;n++){
    const date=addDays(startDate,n),day=weekday(date);
    if(p.frequency==='WEEKLY'||p.frequency==='TWICE_WEEKLY'){
      if(!p.weekdays.includes(day))continue;
    }else if(p.frequency==='MONTHLY'){
      if(Number(date.slice(-2))!==p.monthDay)continue;
    }
    const at=resolveLocal(date,p.localTime,p.timeZone);
    let disposition='UPCOMING',reason=null;
    if(closed.has(date)||!normalized.workingDays.includes(day)){
      disposition='DEFERRED';reason=closed.has(date)?'CALENDAR_CLOSED':'NONWORKING_DAY';
    }else if(new Date(at).getTime()<nowMs){
      disposition=p.missedRun==='DEFER'?'DEFERRED':'MISSED';
      reason=p.missedRun==='SKIP'?'SKIP_PAST_DUE'
        :p.missedRun==='DEFER'?'MANUAL_RESCHEDULE_REQUIRED':'MANUAL_REPLAY_REVIEW_REQUIRED';
    }
    occurrences.push({occurrenceKey:'schedule:'+date,groupKey,localDate:date,atUtc:at,
      calendarVersion:calendar.revision,disposition,reason});
  }
  // A monthDay of 29 to 31 may not occur in every month. Do not silently
  // shift it to the last day or create an inferred catch-up occurrence.
  if(p.frequency==='MONTHLY'&&p.monthDay>28){
    const months=new Set(Array.from({length:days},(_,index)=>addDays(startDate,index).slice(0,7)));
    if([...months].some(month=>{
      const [year,number]=month.split('-').map(Number);
      return p.monthDay>new Date(Date.UTC(year,number,0)).getUTCDate();
    }))fail('The selected day does not exist in every month of the window. Define a short-month rule before scheduling.');
  }
  return {calendarId:calendar.id,calendarRevision:calendar.revision,timeZone:p.timeZone,
    frequency:p.frequency,occurrences};
}
module.exports={calendarDefinition,calendarHash,normalizedSchedule,forecast,resolveLocal};
