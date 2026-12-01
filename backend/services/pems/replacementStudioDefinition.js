'use strict';
// Data-only Studio policy. Scheduling is configuration only until Phase 6.
// Existing Phase 1 hashes remain stable because omitted schedules stay omitted.
const STUDIO_VIEWS=Object.freeze(['STANDARD_V1','GUIDED_V1','BUY_BOX_V1']);
const invalid=message=>Object.assign(new Error(message),{code:'TASK_FOUNDATION_INVALID',status:400});
function validateSchedule(s){
  if(!s||typeof s!=='object'||Array.isArray(s)||Object.keys(s).some(k=>!['frequency','timeZone','localTime','daysOfWeek'].includes(k)))throw invalid('Invalid schedule properties.');
  if(!['MANUAL','DAILY','WEEKLY'].includes(s.frequency))throw invalid('Select manual, daily or weekly recurrence.');
  if(typeof s.timeZone!=='string'||s.timeZone.length>80||!(/^[A-Za-z][A-Za-z0-9_+/-]*$/).test(s.timeZone))throw invalid('Select a valid IANA time zone.');
  try{new Intl.DateTimeFormat('en',{timeZone:s.timeZone}).format(new Date(0));}catch{throw invalid('Select a valid IANA time zone.');}
  if(s.frequency==='MANUAL'){
    if(s.localTime!==undefined||s.daysOfWeek!==undefined)throw invalid('Manual schedules cannot specify a run time or days.');
  }else{
    if(typeof s.localTime!=='string'||!(/^(?:[01]\d|2[0-3]):[0-5]\d$/).test(s.localTime))throw invalid('Specify local time as HH:mm.');
    if(s.frequency==='WEEKLY'){
      if(!Array.isArray(s.daysOfWeek)||s.daysOfWeek.length<1||s.daysOfWeek.length>7||s.daysOfWeek.some(d=>!Number.isInteger(d)||d<1||d>7)||new Set(s.daysOfWeek).size!==s.daysOfWeek.length)throw invalid('Select unique ISO weekdays (1 to 7).');
    }else if(s.daysOfWeek!==undefined)throw invalid('Weekdays apply only to weekly recurrence.');
  }
  return s;
}
module.exports={STUDIO_VIEWS,validateSchedule};
