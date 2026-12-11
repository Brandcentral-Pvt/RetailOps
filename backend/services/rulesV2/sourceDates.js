'use strict';

const DAY = 86400000;
const MIDNIGHT_OFFSET = 330 * 60000;
const iso = time => new Date(time).toISOString().slice(0, 10);
const shift = (day, offset) => iso(Date.parse(day + 'T00:00:00Z') + offset * DAY);
const invalid = message => Object.assign(new Error(message), { status: 400, code: 'RULES_INVALID' });

function dateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw invalid('Use an ISO calendar date.');
  const time = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(time) || value < '0001-01-01' || iso(time) !== value) throw invalid('Invalid calendar date.');
  return value;
}

function options(source, raw, id, exact) {
  const result = {};
  if (source.temporal === 'window') {
    exact(raw.window, ['days', 'endDate']);
    const { days, endDate } = raw.window;
    if (!Number.isInteger(days) || days < 1 || days > 90) throw invalid('Choose a window of 1 to 90 complete days.');
    result.window = { days, ...(endDate === undefined ? {} : { endDate: dateOnly(endDate) }) };
  }
  if (source.temporal === 'snapshot') {
    exact(raw.snapshot, ['maxAgeDays', 'asOfDate']);
    const { maxAgeDays, asOfDate } = raw.snapshot;
    if (!Number.isInteger(maxAgeDays) || maxAgeDays < 0 || maxAgeDays > 365) throw invalid('Choose a maximum age of 0 to 365 days.');
    result.snapshot = { maxAgeDays, ...(asOfDate === undefined ? {} : { asOfDate: dateOnly(asOfDate) }) };
  }
  if (source.key === 'ACCOUNTING_PRICING') result.baselineVersionId = id(raw.baselineVersionId);
  return result;
}

function resolveDates(config, now = Date.now()) {
  const today = iso(Number(now) + MIDNIGHT_OFFSET);
  if (config.window) {
    const { days, endDate = shift(today, -1) } = config.window;
    if (endDate >= today) throw invalid('A reporting window must end on a completed India business day.');
    if (Date.parse(endDate + 'T00:00:00Z') - (2 * days - 1) * DAY < Date.parse('0001-01-01T00:00:00Z')) {
      throw invalid('The comparison window falls outside the supported calendar.');
    }
    return { startDate: shift(endDate, 1 - days), endDate,
      previousStartDate: shift(endDate, 1 - 2 * days), previousEndDate: shift(endDate, -days) };
  }
  if (config.snapshot) {
    const { asOfDate = today, maxAgeDays } = config.snapshot;
    if (asOfDate > today) throw invalid('A snapshot cannot use a future India business date.');
    // Snapshot SQL converts India midnight to UTC and subtracts the allowed age.
    if (Date.parse(asOfDate + 'T00:00:00Z') - maxAgeDays * DAY - MIDNIGHT_OFFSET < Date.parse('0001-01-01T00:00:00Z')) {
      throw invalid('The freshness interval falls outside the supported calendar.');
    }
    return { asOfDate, maxAgeDays };
  }
  return {};
}
module.exports = { options, resolveDates, invalid };
