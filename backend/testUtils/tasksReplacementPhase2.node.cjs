'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validateSchedule,STUDIO_VIEWS}=require('../services/pems/replacementStudioDefinition');
const {definition}=require('../services/pems/replacementFoundation');
const base={name:'Studio',viewKey:'STANDARD_V1',marketplace:'amazon.in',assigneeIds:['worker'],reviewerId:'reviewer',slaHours:8,workflow:{schemaVersion:'2.0',phases:[{key:'check',title:'Check',activities:[{key:'check_one',title:'Check one',instructions:'Inspect evidence',type:'CHECKLIST',required:true,evidenceRequired:false,validatorKey:'BOOLEAN_CONFIRMED',fields:[{key:'done',type:'boolean',label:'Done',required:true}]}]}]}};
test('registered layouts and data-only schedule configuration',()=>{
  for(const viewKey of STUDIO_VIEWS){const buyBox=viewKey==='BUY_BOX_V1'?{context:'CREATORS_DEFAULT_IN',maxObservationAgeMinutes:60,merchantMappings:[{sellerId:'s1',merchantIds:['A1']}]}:undefined;assert.equal(definition({...base,viewKey,...(buyBox?{buyBox}:{})},{publishing:true}).value.viewKey,viewKey);}
  assert.throws(()=>definition({...base,viewKey:'BUY_BOX_V1'}),{code:'TASK_FOUNDATION_INVALID'});
  assert.throws(()=>definition({...base,viewKey:'REMOTE_COMPONENT'}));
  for(const schedule of [{frequency:'MANUAL',timeZone:'Asia/Kolkata'},{frequency:'DAILY',timeZone:'Asia/Kolkata',localTime:'09:00'},{frequency:'WEEKLY',timeZone:'Asia/Kolkata',localTime:'09:00',daysOfWeek:[1,3]}])assert.deepEqual(validateSchedule(schedule),schedule);
});
test('invalid recurrence or executable properties rejected',()=>{
  for(const s of [{frequency:'DAILY',timeZone:'Invalid/Zone',localTime:'09:00'},{frequency:'DAILY',timeZone:'Asia/Kolkata',localTime:'24:00'},{frequency:'WEEKLY',timeZone:'Asia/Kolkata',localTime:'09:00',daysOfWeek:[1,1]},{frequency:'MANUAL',timeZone:'Asia/Kolkata',localTime:'09:00'},{frequency:'MANUAL',timeZone:'Asia/Kolkata',script:'return true'}])assert.throws(()=>validateSchedule(s),{code:'TASK_FOUNDATION_INVALID'});
});
test('schedule is immutable definition data and optional legacy shape is preserved',()=>{
  const a=definition(base);
  assert.equal(a.value.schedule,undefined);
  const b=definition({...base,schedule:{frequency:'DAILY',timeZone:'Asia/Kolkata',localTime:'09:00'}});
  assert.notEqual(a.hash,b.hash);
  assert.equal(definition(JSON.parse(b.json)).hash,b.hash);
});
