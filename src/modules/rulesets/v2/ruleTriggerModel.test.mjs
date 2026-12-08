import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalPayload, newTriggerForm, selectCalendar, supportsSellerSync, triggerDescription } from './ruleTriggerModel.mjs';

const calendar = { id:'calendar-1', revision:4, timeZone:'Asia/Kolkata', definition:{ startLocal:'09:00', endLocal:'17:00' } };
const capabilities = { kinds:['POST_SYNC','SCHEDULE'], postSyncSource:'AMAZON_CATALOG' };
const rule = { state:'ACTIVE', revision:6, published:{ version:2, config:{source:'AMAZON_CATALOG',sellerIds:['seller-1']} } };
const allowed = { canSchedule:true, canUseSync:true };
const form = selectCalendar(newTriggerForm(null,false), calendar, new Date('2026-12-31T20:00:00Z'));
const build = changes => approvalPayload(rule, {generation:7}, {...form,...changes}, calendar, allowed);

test('business calendar sets dates in its own zone across year and UTC date boundaries', () => {
  assert.equal(form.startDate,'2027-01-02');
  assert.equal(Object.hasOwn(form,'endDate'),false);
  assert.equal(form.localTime,'09:00');
  assert.equal(selectCalendar({...form,localTime:'13:05'},calendar).localTime,'13:05');
});

test('after-sync approval binds one catalog seller to a saved version, revision and generation', () => {
  assert.equal(supportsSellerSync(rule,capabilities),true);
  for (const config of [{source:'AMAZON_CATALOG',sellerIds:['a','b']},{source:'OTHER',sellerIds:['a']}]) {
    assert.equal(supportsSellerSync({published:{config}},capabilities),false);
  }
  const sync = newTriggerForm(null,true);
  assert.deepEqual(approvalPayload(rule,null,sync,null,allowed),
    { expectedGeneration:0, expectedVersion:2, expectedRevision:6, trigger:{kind:'POST_SYNC'} });
  assert.throws(()=>approvalPayload(rule,null,sync,null,{canUseSync:false}),/sync trigger/);
  assert.throws(()=>approvalPayload({...rule,state:'PAUSED'},null,sync,null,allowed),/Activate/);
});

test('schedules send only the fields the server accepts for each frequency', () => {
  const daily = build({weekdays:[7],monthDay:12});
  assert.deepEqual(daily, {expectedGeneration:7,expectedVersion:2,expectedRevision:6,
    trigger:{kind:'SCHEDULE',calendarId:'calendar-1',calendarRevision:4,frequency:'DAILY',localTime:'09:00',
      startDate:'2027-01-02',graceMinutes:30,missedRun:'SKIP'}});
  assert.deepEqual(build({frequency:'TWICE_WEEKLY',weekdays:[5,1]}).trigger.weekdays,[1,5]);
  assert.deepEqual(build({frequency:'WEEKLY',weekdays:[3]}).trigger.weekdays,[3]);
  assert.equal(build({frequency:'MONTHLY',monthDay:'28'}).trigger.monthDay,28);
  assert.equal(Object.hasOwn(daily.trigger,'endDate'),false);
  assert.match(triggerDescription(daily.trigger,calendar),/until stopped/);
  assert.match(triggerDescription(build({frequency:'WEEKLY',weekdays:[3]}).trigger,calendar),/Wednesday.*09:00.*Asia\/Kolkata/);
});

test('ineligible calendar, invalid Gregorian dates, late starts and invalid cadence fail before approval', () => {
  for (const changes of [{calendarId:'old'},{startDate:'2027-02-30'},
    {localTime:'17:00'},{localTime:'09:61'},
    {graceMinutes:'0'},{graceMinutes:'1441'},{frequency:'WEEKLY',weekdays:[0]},
    {frequency:'TWICE_WEEKLY',weekdays:[1,1]},{frequency:'MONTHLY',monthDay:29},
    {frequency:'MONTHLY',monthDay:32}]) {
    assert.throws(()=>build(changes));
  }
  assert.equal(build({startDate:'2027-01-01',endDate:'2027-03-31'}).trigger.endDate,undefined);
  assert.equal(newTriggerForm({kind:'SCHEDULE',startDate:'2027-02-01',endDate:'2027-02-28'},false).endDate,undefined);
  assert.throws(()=>approvalPayload(rule,null,form,calendar,{...allowed,canSchedule:false}),/available/);
  assert.throws(()=>approvalPayload(rule,null,form,{...calendar,revision:0},allowed),/available business calendar/);
});

test('dynamic ownership supports schedules and excludes a single seller sync trigger', () => {
  const dynamic = {...rule,published:{...rule.published,config:{source:'AMAZON_CATALOG',sellerScope:'ALL_ASSIGNED'}}};
  const canUseSync = supportsSellerSync(dynamic,capabilities);
  assert.equal(canUseSync,false);
  assert.equal(approvalPayload(dynamic,null,form,calendar,{canSchedule:true,canUseSync}).trigger.kind,'SCHEDULE');
});
