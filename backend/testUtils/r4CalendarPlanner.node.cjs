'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const plan=require('../services/tasks/r4CalendarPlanner');
const calendar=()=>({id:'cal-main',revision:1,definition:{
  name:'Approved business days',timeZone:'Asia/Kolkata',
  workingDays:[1,2,3,4,5],startLocal:'09:00',endLocal:'18:00',closedDates:['2026-12-03'],
}});
const policy=(overrides={})=>({
  frequency:'DAILY',timeZone:'Asia/Kolkata',calendarId:'cal-main',localTime:'10:00',
  missedRun:'SKIP',...overrides,
});
const preview=(overrides={})=>plan.forecast({calendar:calendar(),policy:policy(),
  startDate:'2026-12-02',days:7,now:'2026-12-03T07:00:00.000Z',...overrides});

test('India recurring time is converted to an exact UTC instant with no server timezone dependence',()=>{
  assert.equal(plan.resolveLocal('2026-12-04','10:00','Asia/Kolkata'),'2026-12-04T04:30:00.000Z');
  const result=preview();assert.equal(result.occurrences[0].atUtc,'2026-12-02T04:30:00.000Z');
  assert.equal(result.occurrences[0].disposition,'MISSED');
  assert.equal(result.occurrences[0].reason,'SKIP_PAST_DUE');
  assert.equal(result.occurrences[1].localDate,'2026-12-03');
  assert.equal(result.occurrences[1].disposition,'DEFERRED');
  assert.equal(result.occurrences[1].reason,'CALENDAR_CLOSED');
  assert.equal(result.occurrences[3].disposition,'DEFERRED');
  assert.equal(result.occurrences[3].reason,'NONWORKING_DAY');
  assert.equal(result.occurrences[2].disposition,'UPCOMING');
});
test('manual and event schedules never synthesize task occurrences',()=>{
  for(const frequency of ['MANUAL','EVENT']){
    const result=preview({policy:policy({frequency,localTime:null})});
    assert.deepEqual(result.occurrences,[]);
    assert.equal(result.reason,'EXPLICIT_TRIGGER_REQUIRED');
  }
});
test('missed-run treatment must be reviewed, never automatically backfilled',()=>{
  let result=preview({policy:policy({missedRun:'DEFER'})});
  assert.equal(result.occurrences[0].disposition,'DEFERRED');
  assert.equal(result.occurrences[0].reason,'MANUAL_RESCHEDULE_REQUIRED');
  result=preview({policy:policy({missedRun:'MANUAL_REPLAY'})});
  assert.equal(result.occurrences[0].reason,'MANUAL_REPLAY_REVIEW_REQUIRED');
  assert.equal(result.occurrences[0].occurrenceKey,'schedule:2026-12-02');
});
test('weekly and twice-weekly require explicit weekdays and never manufacture extra dates',()=>{
  assert.throws(()=>preview({policy:policy({frequency:'TWICE_WEEKLY',weekdays:[1]})}));
  const out=preview({policy:policy({frequency:'TWICE_WEEKLY',weekdays:[3,5]})});
  assert.deepEqual(out.occurrences.map(x=>x.localDate),['2026-12-02','2026-12-04']);
  assert.equal(out.occurrences[0].occurrenceKey,'schedule:2026-12-02');
});
test('monthly invalid short-month date fails rather than silently shifting',()=>{
  const c=calendar();c.definition.closedDates=[];
  assert.throws(()=>plan.forecast({calendar:c,policy:policy({frequency:'MONTHLY',monthDay:31}),
    startDate:'2027-02-01',days:55,now:'2027-01-01T00:00:00.000Z'}),/month/i);
});
test('time-zone gaps and duplicates fail closed, while normal local times resolve exactly',()=>{
  assert.throws(()=>plan.resolveLocal('2026-03-08','02:30','America/New_York'),/ambiguous|missing/);
  assert.throws(()=>plan.resolveLocal('2026-11-01','01:30','America/New_York'),/ambiguous|missing/);
  assert.equal(plan.resolveLocal('2026-12-02','09:00','America/New_York'),'2026-12-02T14:00:00.000Z');
});
test('calendar versions cannot contain invalid or duplicate holiday and workday policy',()=>{
  assert.throws(()=>plan.calendarDefinition({...calendar().definition,workingDays:[1,1]}));
  assert.throws(()=>plan.calendarDefinition({...calendar().definition,closedDates:['2026-02-30']}));
  assert.throws(()=>plan.calendarDefinition({...calendar().definition,startLocal:'18:00',endLocal:'09:00'}));
  assert.throws(()=>plan.calendarDefinition({...calendar().definition,timeZone:'Mars/Nope'}));
  assert.throws(()=>preview({policy:policy({localTime:'19:30'})}));
});
test('preview identities are stable across policy-version changes, and no returned row admits work',()=>{
  const original=preview();
  const c=calendar();c.revision=2;c.definition.closedDates=['2026-12-07'];
  const updated=preview({calendar:c});
  assert.deepEqual(original.occurrences.map(x=>x.occurrenceKey),updated.occurrences.map(x=>x.occurrenceKey));
  assert.equal(original.calendarRevision,1);
  assert.equal(updated.calendarRevision,2);
  assert.equal(Object.hasOwn(original.occurrences[0],'taskId'),false);
});
