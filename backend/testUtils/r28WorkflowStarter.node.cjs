'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const contracts=require('../services/tasks/canonicalContracts');
const rules=require('../services/tasks/r18SchedulePolicy');
test('the exact UI starter validates as a reusable guided contract for seller and team work',async()=>{
 const {dailyOperationsStarter,reusableTemplate,managementDefaults,scheduleLocation,scheduleSelection}=await import('../../src/modules/tasks/utils/r4WorkflowStarter.mjs');
 for(const scope of ['SELLER','TEAM']){
  const incomplete=dailyOperationsStarter('admin',{scope});assert.equal(contracts.readiness(incomplete).policyComplete,false);
  const d=contracts.definition(dailyOperationsStarter('admin',{scope,calendarId:'calendar',timeZone:'Asia/Kolkata'})).value;
  const readiness=contracts.readiness(d);assert.equal(readiness.policyComplete,true,readiness.missingPolicy.join(','));
  const record={id:'v1',templateId:'t1',version:1,status:'PUBLISHED',definition:d,readiness};
  const v=reusableTemplate(record);assert.equal(v.scope,scope);assert.equal(v.minimumEvidence,1);
  assert.equal(reusableTemplate({...record,status:'DRAFT'}),null);
  assert.equal(reusableTemplate({...record,definition:{...d,oneOff:true}}),null);
  assert.equal(reusableTemplate({...record,retiredAt:'2026-12-05'}),null);
  assert.equal(managementDefaults(v).minimumEvidence,1);
  assert.deepEqual(scheduleSelection(new URL(scheduleLocation(v),'https://example.test').searchParams),{templateId:'t1',id:'v1',name:'Selected published template',version:'',profileKey:'MANAGEMENT_REQUEST'});
  const calendar={id:'calendar',revision:1,definition:{name:'Test working calendar',timeZone:'Asia/Kolkata',workingDays:[1,2,3,4,5,6,7],startLocal:'09:00',endLocal:'18:00',closedDates:[]}};
  const input={versionId:'v1',assigneeId:'worker',reviewerId:'reviewer',sellerIds:scope==='TEAM'?[]:['s1'],...(scope==='TEAM'?{teamId:'team1'}:{}),calendarId:'calendar',calendarRevision:1,frequency:'DAILY',localTime:'10:00',weekdays:null,monthDay:null,missedRun:'SKIP',startDate:'2026-12-06',endDate:'2026-12-06',graceMinutes:30,reason:'Reviewed workflow schedule',extras:managementDefaults(v)};
  const plan=rules.buildPlan({input,definition:d,templateId:'t1',calendar,now:new Date('2026-12-05T00:00:00Z')});
  assert.equal(plan.slots[0].state,'PENDING');assert.equal(plan.slots[0].dueAtUtc,'2026-12-06T05:30:00.000Z');
 }
});
