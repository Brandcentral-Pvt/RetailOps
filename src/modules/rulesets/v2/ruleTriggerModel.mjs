const DAY = 86400000;
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const FREQUENCIES = {
  DAILY: 'Daily', WEEKLY: 'Weekly', TWICE_WEEKLY: 'Twice a week', MONTHLY: 'Monthly',
};

export function supportsSellerSync(rule, capabilities) {
  const config = rule.published?.config;
  return Boolean(capabilities?.kinds?.includes('POST_SYNC') && config &&
    config.source === capabilities.postSyncSource && config.sellerIds?.length === 1);
}

function localDay(now, zone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: zone,
  }).formatToParts(now);
  const value = key => parts.find(part => part.type === key).value;
  return [value('year'), value('month'), value('day')].join('-');
}

function dateMs(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '2001-01-01') return NaN;
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : NaN;
}

export function newTriggerForm(config, canUseSync) {
  return {
    kind: config?.kind || (canUseSync ? 'POST_SYNC' : 'SCHEDULE'),
    calendarId: config?.calendarId || '', frequency: config?.frequency || 'DAILY',
    localTime: config?.localTime || '', weekdays: config?.weekdays || [],
    monthDay: config?.monthDay ?? 1, startDate: config?.startDate || '',
    endDate: config?.endDate || '', graceMinutes: config?.graceMinutes ?? 30,
  };
}

export function selectCalendar(form, calendar, now = new Date()) {
  if (!calendar) return { ...form, calendarId: '' };
  const today = dateMs(localDay(now, calendar.timeZone));
  const date = offset => new Date(today + offset * DAY).toISOString().slice(0,10);
  return { ...form, calendarId: calendar.id,
    startDate: form.startDate || date(1), endDate: form.endDate || date(30),
    localTime: form.localTime || calendar.definition.startLocal };
}

export function approvalPayload(rule, binding, form, calendar, { canSchedule, canUseSync, maxDays = 90 }) {
  if (rule.state !== 'ACTIVE' || !rule.published || !Number.isInteger(rule.revision)) {
    throw new Error('Activate a published rule before approving a trigger.');
  }
  const payload = { expectedGeneration: binding?.generation ?? 0, expectedVersion: rule.published.version,
    expectedRevision: rule.revision };
  if (form.kind === 'POST_SYNC') {
    if (!canUseSync) throw new Error('A sync trigger requires one Amazon India seller and the Amazon catalog source.');
    return { ...payload, trigger: { kind: 'POST_SYNC' } };
  }
  if (form.kind !== 'SCHEDULE' || !canSchedule) throw new Error('Choose an available trigger.');
  if (!calendar?.id || form.calendarId !== calendar.id || !Number.isInteger(calendar.revision) || calendar.revision < 1) {
    throw new Error('Choose an available business calendar.');
  }
  const { startDate, endDate, localTime, frequency } = form;
  const days = 1 + (dateMs(endDate) - dateMs(startDate)) / DAY;
  if (!Number.isInteger(days) || days < 1 || days > maxDays) throw new Error('Choose a date range of 1 to ' + maxDays + ' days.');
  const { startLocal, endLocal } = calendar.definition;
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(localTime) || localTime < startLocal || localTime >= endLocal) {
    throw new Error('Choose a local time during business hours, from ' + startLocal + ' to before ' + endLocal + '.');
  }
  if (!Object.hasOwn(FREQUENCIES, frequency)) throw new Error('Choose a schedule frequency.');
  const graceMinutes = Number(form.graceMinutes);
  if (!Number.isInteger(graceMinutes) || graceMinutes < 1 || graceMinutes > 1440) {
    throw new Error('Enter a late-start allowance from 1 to 1440 minutes.');
  }
  const trigger = { kind: 'SCHEDULE', calendarId: calendar.id, calendarRevision: calendar.revision, frequency,
    localTime, startDate, endDate, graceMinutes, missedRun: 'SKIP' };
  if (frequency === 'WEEKLY' || frequency === 'TWICE_WEEKLY') {
    const count = frequency === 'WEEKLY' ? 1 : 2;
    const chosen = [...new Set(form.weekdays)].sort((a,b) => a-b);
    if (chosen.length !== count || chosen.some(d => !Number.isInteger(d) || d < 1 || d > 7)) {
      throw new Error(count === 1 ? 'Choose one weekday.' : 'Choose two weekdays.');
    }
    trigger.weekdays = chosen;
  }
  if (frequency === 'MONTHLY') {
    const day = Number(form.monthDay);
    if (!Number.isInteger(day) || day < 1 || day > 31) throw new Error('Choose a day of the month from 1 to 31.');
    trigger.monthDay = day;
  }
  return { ...payload, trigger };
}

export function triggerDescription(config, calendar) {
  if (config.kind === 'POST_SYNC') return 'After a successful seller catalog sync';
  let cadence = FREQUENCIES[config.frequency] || config.frequency;
  if (config.weekdays?.length) cadence += ' on ' + config.weekdays.map(d => WEEKDAYS[d-1]).join(' and ');
  if (config.frequency === 'MONTHLY') cadence += ' on day ' + config.monthDay;
  return cadence + ' at ' + config.localTime + (calendar ? ' (' + calendar.timeZone + ')' : ' in calendar time');
}

const REASONS = {
  CALENDAR_CLOSED: 'Calendar holiday', NONWORKING_DAY: 'Nonworking day',
  SKIP_PAST_DUE: 'Scheduled time passed before approval', RULES_SCHEDULE_MISSED: 'Late-start allowance expired',
  RULES_DISPATCH_SUPERSEDED: 'The approved rule or trigger changed', RULES_DISPATCH_CALENDAR_CHANGED: 'The calendar changed',
  RULES_ACCESS_REVOKED: 'The approving manager lost access', RULES_DISPATCH_EXHAUSTED: 'Retry limit reached',
  RULES_TASK_ROUTE_UNAVAILABLE: 'No eligible employee and supervisor', RULES_TASK_ROUTE_AMBIGUOUS: 'Multiple assignment routes qualify',
};
export const occurrenceReason = code => REASONS[code] || (code ? code.replace(/^RULES_/, '').replaceAll('_', ' ').toLowerCase() : '');
