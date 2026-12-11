'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { id } = require('../services/rulesV2/contract');
const { normalizeTrigger, buildSlots, dispatchRequestId } = require('../services/rulesV2/dispatchPolicy');

const calendar = { id: 'ops', revision: 7, definition: {
  name: 'Operations India', timeZone: 'Asia/Kolkata', startLocal: '08:00', endLocal: '18:00',
  workingDays: [1,2,3,4,5], closedDates: ['2026-12-09'],
} };
const schedule = { kind: 'SCHEDULE', calendarId: 'ops', calendarRevision: 7, startDate: '2026-12-06',
  endDate: '2026-12-10', frequency: 'DAILY', localTime: '09:00', graceMinutes: 30, missedRun: 'SKIP' };
const approve = new Date('2026-12-08T03:30:00.000Z');

test('RS06 uses exact business time, holidays and the instant the manager approved the schedule', () => {
  const config = normalizeTrigger(schedule);
  const slots = buildSlots(config, calendar, approve);
  assert.deepEqual(slots.map(({ state, reason }) => [state, reason]), [
    ['SKIPPED', 'NONWORKING_DAY'], ['MISSED', 'SKIP_PAST_DUE'], ['PENDING', null],
    ['SKIPPED', 'CALENDAR_CLOSED'], ['PENDING', null],
  ]);
  assert.equal(slots[2].atUtc, '2026-12-08T03:30:00.000Z');
  assert.equal(slots[2].localDate, '2026-12-08');
  const approvedLate = buildSlots(config, calendar, new Date(approve.getTime() + 1));
  assert.equal(approvedLate[2].state, 'MISSED');
  assert.deepEqual(normalizeTrigger(config), config);
  assert.throws(() => buildSlots(config, { ...calendar, revision: 8 }, approve), { code: 'RULES_TRIGGER_CALENDAR_CHANGED' });
});

test('RS06 recurrence uses canonical weekly, monthly and daylight-saving rules', () => {
  const weekly = normalizeTrigger({ ...schedule, frequency: 'TWICE_WEEKLY', weekdays: [4, 1] });
  assert.deepEqual(weekly.weekdays, [1, 4]);
  assert.deepEqual(buildSlots(weekly, calendar, approve).map(row => row.localDate), ['2026-12-07', '2026-12-10']);
  const monthly = normalizeTrigger({ ...schedule, frequency: 'MONTHLY', monthDay: 31,
    startDate: '2027-01-01', endDate: '2027-03-01' });
  assert.throws(() => buildSlots(monthly, calendar, approve), /does not exist/);
  const eastern = { ...calendar, definition: { ...calendar.definition, timeZone: 'America/New_York',
    startLocal: '00:00', workingDays: [1,2,3,4,5,6,7], closedDates: [] } };
  for (const [day, localTime] of [['2027-03-14', '02:30'], ['2027-11-07', '01:30']]) {
    const config = normalizeTrigger({ ...schedule, startDate: day, endDate: day, localTime });
    assert.throws(() => buildSlots(config, eastern, approve), /missing or ambiguous/);
  }
  assert.throws(() => buildSlots(normalizeTrigger({ ...schedule, localTime: '18:01' }), calendar, approve), /business hours/);
});

test('RS06 bounds generated work and rejects ambiguous or caller-supplied trigger details', () => {
  assert.equal(buildSlots(normalizeTrigger({ ...schedule, startDate: '2027-01-01', endDate: '2027-03-31' }), calendar, approve).length, 90);
  for (const change of [
    { startDate: '2027-01-01', endDate: '2027-04-01' }, { endDate: '2026-12-05' },
    { endDate: '2026-02-31' }, { startDate: '2026-12-6' }, { missedRun: 'DEFER' },
    { kind: 'CRON' }, { localTime: '8:00' }, { timeZone: 'UTC' }, { calendarRevision: '7' },
    { graceMinutes: 0 }, { graceMinutes: 1441 }, { monthDay: 7 }, { weekdays: '1' },
    { frequency: 'TWICE_WEEKLY', weekdays: [7,7] }, { frequency: 'WEEKLY', weekdays: [] },
    { frequency: 'MONTHLY', monthDay: 0 }, { calendarId: 'all' },
  ]) assert.throws(() => normalizeTrigger({ ...schedule, ...change }), { status: 400 });
  assert.deepEqual(normalizeTrigger({ kind: 'POST_SYNC' }), { kind: 'POST_SYNC' });
  for (const field of ['sellerId', 'source', 'eventId', 'actorId', 'templateVersionId', 'localTime']) {
    assert.throws(() => normalizeTrigger({ kind: 'POST_SYNC', [field]: 'caller-value' }), { status: 400 });
  }
});

test('RS13 ongoing schedule has no end date and generates bounded rolling calendar windows', () => {
  const ongoing = normalizeTrigger({ ...schedule, endDate: undefined });
  assert.equal(Object.hasOwn(ongoing,'endDate'),false);
  const first = buildSlots(ongoing,calendar,approve);
  assert.ok(first.length>40 && first.length<=45);
  assert.equal(first[0].localDate,'2026-12-08');
  assert.equal(first.at(-1).localDate,'2027-01-21');
  const later=buildSlots(ongoing,calendar,new Date('2027-01-15T03:30:00Z'));
  assert.equal(later[0].localDate,'2027-01-15');
  assert.equal(later.at(-1).localDate,'2027-02-28');
  assert.equal(normalizeTrigger(ongoing).startDate,ongoing.startDate);
  assert.equal(Object.hasOwn(normalizeTrigger(ongoing),'endDate'),false);
  const future=normalizeTrigger({ ...ongoing,startDate:'2027-03-01' });
  assert.equal(buildSlots(future,calendar,new Date('2027-01-15T00:00:00Z'))[0].localDate,'2027-03-01');
  for(const invalidDay of [29,30,31])assert.throws(()=>normalizeTrigger({ ...ongoing,
    frequency:'MONTHLY',monthDay:invalidDay }),{status:400});
  assert.equal(normalizeTrigger({ ...ongoing,frequency:'MONTHLY',monthDay:28 }).monthDay,28);
});

test('RS06 replay identities survive retries and cannot be submitted as manual run requests', () => {
  const requestId = dispatchRequestId('binding-01', 'seller_1:source:001');
  assert.match(requestId, /^rs06\.[a-f0-9]{40}$/);
  assert.throws(() => id(requestId), { status: 400 });
  assert.equal(requestId, dispatchRequestId('binding-01', 'seller_1:source:001'));
  assert.notEqual(requestId, dispatchRequestId('binding-02', 'seller_1:source:001'));
  assert.notEqual(requestId, dispatchRequestId('binding-01', 'seller_1:source:002'));
  assert.throws(() => dispatchRequestId('binding-01', ''), { status: 400 });
});
