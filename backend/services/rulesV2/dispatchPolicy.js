'use strict';

const { createHash } = require('node:crypto');
const { id, invalid } = require('./contract');
const { forecast } = require('../tasks/r4CalendarPlanner');

const DAY_MS = 86400000;
const REQUEST_PREFIX = 'rs06.';
const scheduleFields = new Set([
  'kind', 'calendarId', 'calendarRevision', 'startDate', 'endDate', 'frequency',
  'localTime', 'weekdays', 'monthDay', 'graceMinutes', 'missedRun',
]);

function localDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '2001-01-01') {
    throw invalid('Use an exact local schedule date.');
  }
  const time = Date.parse(value + 'T00:00:00.000Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    throw invalid('Use a real local schedule date.');
  }
  return time;
}

function normalizeTrigger(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('Select a rule trigger.');
  if (raw.kind === 'POST_SYNC') {
    if (Object.keys(raw).length !== 1) throw invalid('The rule selects the seller and source for a post-sync trigger.');
    return { kind: 'POST_SYNC' };
  }
  if (raw.kind !== 'SCHEDULE' || Object.keys(raw).some(key => !scheduleFields.has(key))) {
    throw invalid('Unsupported rule trigger fields.');
  }
  const calendarId = id(raw.calendarId);
  if (!Number.isInteger(raw.calendarRevision) || raw.calendarRevision < 1 || raw.calendarRevision > 2147483647) {
    throw invalid('Select the current calendar revision.');
  }
  const days = 1 + (localDay(raw.endDate) - localDay(raw.startDate)) / DAY_MS;
  if (days < 1 || days > 90) throw invalid('Approve a schedule window of 1 to 90 local days.');
  if (!['DAILY', 'WEEKLY', 'TWICE_WEEKLY', 'MONTHLY'].includes(raw.frequency)) throw invalid('Select a recurring frequency.');
  if (typeof raw.localTime !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw.localTime)) {
    throw invalid('Set a local run time in HH:mm.');
  }
  if (raw.missedRun !== 'SKIP') throw invalid('Select SKIP for missed automatic rule runs.');
  if (!Number.isInteger(raw.graceMinutes) || raw.graceMinutes < 1 || raw.graceMinutes > 1440) {
    throw invalid('Allow 1 to 1440 minutes for a delayed run to start.');
  }
  const weekly = raw.frequency === 'WEEKLY' || raw.frequency === 'TWICE_WEEKLY';
  let weekdays = null;
  if (weekly) {
    if (!Array.isArray(raw.weekdays) || raw.weekdays.length !== (raw.frequency === 'WEEKLY' ? 1 : 2)
      || raw.weekdays.some(day => !Number.isInteger(day) || day < 1 || day > 7)
      || new Set(raw.weekdays).size !== raw.weekdays.length) throw invalid('Select distinct weekdays for this frequency.');
    weekdays = [...raw.weekdays].sort((a,b) => a - b);
  } else if (raw.weekdays != null) throw invalid('Only weekly schedules take weekdays.');
  if (raw.frequency === 'MONTHLY') {
    if (!Number.isInteger(raw.monthDay) || raw.monthDay < 1 || raw.monthDay > 31) throw invalid('Select a valid monthly run day.');
  } else if (raw.monthDay != null) throw invalid('Only monthly schedules take a day of month.');
  return { kind: 'SCHEDULE', calendarId, calendarRevision: raw.calendarRevision, startDate: raw.startDate,
    endDate: raw.endDate, frequency: raw.frequency, localTime: raw.localTime, weekdays, monthDay: raw.monthDay ?? null,
    graceMinutes: raw.graceMinutes, missedRun: raw.missedRun };
}

function buildSlots(config, calendar, now) {
  if (config.kind !== 'SCHEDULE') throw invalid('Only a schedule can create calendar slots.');
  if (config.calendarId !== calendar?.id || config.calendarRevision !== calendar.revision) {
    throw Object.assign(new Error('The selected calendar changed. Review its current revision.'), {
      status: 409, code: 'RULES_TRIGGER_CALENDAR_CHANGED',
    });
  }
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw invalid('Invalid approval time.');
  const days = 1 + (localDay(config.endDate) - localDay(config.startDate)) / DAY_MS;
  const { calendarId, frequency, localTime, weekdays, monthDay, missedRun } = config;
  const policy = { calendarId, frequency, localTime, weekdays, monthDay, missedRun, timeZone: calendar.definition.timeZone };
  const { occurrences } = forecast({ calendar, policy, startDate: config.startDate, days, now: now.toISOString() });
  if (!occurrences.length) throw invalid('This window contains no occurrences of the selected frequency.');
  const states = { UPCOMING: 'PENDING', MISSED: 'MISSED', DEFERRED: 'SKIPPED' };
  return occurrences.map(({ localDate, atUtc, disposition, reason }) => ({
    localDate, atUtc, state: states[disposition], reason,
  }));
}

function dispatchRequestId(bindingId, occurrenceKey) {
  id(bindingId);
  if (typeof occurrenceKey !== 'string' || !occurrenceKey || occurrenceKey.length > 512 || /[\u0000-\u001f]/.test(occurrenceKey)) {
    throw invalid('Invalid dispatch occurrence identity.');
  }
  const digest = createHash('sha256').update(JSON.stringify([bindingId, occurrenceKey])).digest('hex');
  return REQUEST_PREFIX + digest.slice(0, 40);
}

module.exports = { normalizeTrigger, buildSlots, dispatchRequestId, REQUEST_PREFIX };
