import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { formatRecordedSellerTimestamp, recordedSellerTimestampParts } from '../../components/sellers/sellerPresentation.mjs';

test('recorded seller timestamps display identically in UTC, India and US timezones', () => {
  const moduleUrl = new URL('../../components/sellers/sellerPresentation.mjs', import.meta.url).href;
  const script = `import { formatRecordedSellerTimestamp as format } from ${JSON.stringify(moduleUrl)};
    console.log(JSON.stringify(['2026-11-30T23:45:12.345Z', '2026-11-30T23:45:12', '2026-11-30T23:45:12+05:30'].map(value => format(value))));`;
  for (const timezone of ['UTC', 'Asia/Kolkata', 'America/Los_Angeles']) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TZ: timezone }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), ['30 Nov 2026, 23:45', '30 Nov 2026, 23:45', '30 Nov 2026, 23:45'], timezone);
  }
});

test('missing and impossible timestamps remain unavailable rather than becoming zero or rolled dates', () => {
  for (const value of [null, undefined, '', 0, false, {}, 'invalid', '2026-02-29T10:00:00Z', '2026-04-31T10:00:00Z', '2026-13-01T10:00:00Z', '2026-01-01T24:00:00Z', '2026-01-01T10:60:00Z', '2026-01-01T10:00:60Z', '2026-01-01T10:00:00+14:01', '0000-01-01T10:00:00Z']) {
    assert.equal(recordedSellerTimestampParts(value), null);
    assert.equal(formatRecordedSellerTimestamp(value), 'Not recorded');
    assert.equal(formatRecordedSellerTimestamp(value, 'Unknown timestamp'), 'Unknown timestamp');
  }
});

test('year boundaries and leap days retain the recorded calendar date', () => {
  assert.equal(formatRecordedSellerTimestamp('2026-12-31T23:59:59.999Z'), '31 Dec 2026, 23:59');
  assert.equal(formatRecordedSellerTimestamp('2027-01-01T00:00:00+14:00'), '01 Jan 2027, 00:00');
  assert.deepEqual(recordedSellerTimestampParts('2000-02-29 00:01:00.0000000'), { date: '29 Feb 2000', time: '00:01' });
  assert.equal(formatRecordedSellerTimestamp('2100-02-29T00:00:00Z'), 'Not recorded');
  assert.equal(formatRecordedSellerTimestamp('0099-12-31T23:59:00Z'), '31 Dec 0099, 23:59');
});
