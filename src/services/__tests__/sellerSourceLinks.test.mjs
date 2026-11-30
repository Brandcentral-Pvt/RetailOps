import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { sellerSourceHref, readSellerSourceLink } from '../../utils/sellerSourceLinks.mjs';

test('source links retain the internal seller identity and exact financial period', () => {
  const range = { sellerId: '000123-merchant', startDate: '2026-11-01', endDate: '2026-11-30' };
  for (const [module, path] of [['gms', '/gms-tracker'], ['ads', '/ads-manager']]) {
    const url = new URL(sellerSourceHref(module, range), 'https://retailops.test');
    assert.equal(url.pathname, path);
    assert.equal(url.searchParams.get('sellerId'), range.sellerId);
    assert.equal(url.searchParams.get('startDate'), range.startDate);
    assert.equal(url.searchParams.get('endDate'), range.endDate);
    assert.equal(readSellerSourceLink(url.search, { financial: true }).error, null);
  }
  assert.equal(sellerSourceHref('targets', range), '/target-achievement?sellerId=000123-merchant');
  assert.equal(sellerSourceHref('tasks', range), '/tasks/operations?sellerId=000123-merchant');
});

test('invalid, duplicated or empty linked filters never widen to an unfiltered report', () => {
  const valid = 'sellerId=one&startDate=2026-11-01&endDate=2026-11-30';
  for (const query of [
    'sellerId=', 'sellerId=one,two', 'sellerId=one&sellerId=two', 'sellerId=*', 'sellerId=all',
    valid + '&startDate=2026-10-01',
    'startDate=2026-11-01&endDate=2026-11-30',
    'sellerId=one&startDate=2026-02-31&endDate=2026-03-02',
    'sellerId=one&startDate=2026-11-01',
    'sellerId=one&startDate=2026-11-30&endDate=2026-11-01',
    'sellerId=one&startDate=2025-01-01&endDate=2026-01-02',
  ]) {
    const parsed = readSellerSourceLink(query, { financial: true });
    assert.ok(parsed.error, query);
    assert.equal(parsed.sellerId, null);
  }
  assert.equal(sellerSourceHref('ads', { sellerId: 'one', startDate: '2026-02-31', endDate: '2026-03-02' }), null);
  assert.equal(sellerSourceHref('unknown', { sellerId: 'one' }), null);
});

test('leap days and the 366-day inclusive limit are exact', () => {
  const input = dates => readSellerSourceLink('sellerId=one&' + dates, { financial: true });
  assert.equal(input('startDate=2024-01-01&endDate=2024-12-31').error, null);
  assert.ok(input('startDate=2024-01-01&endDate=2025-01-01').error);
  assert.equal(input('startDate=2024-02-29&endDate=2024-02-29').error, null);
  assert.ok(input('startDate=2025-02-29&endDate=2025-03-01').error);
});

test('Ads source links preserve configured marketplace and currency without widening malformed context', () => {
  const link = sellerSourceHref('ads', { sellerId: 'one', startDate: '2026-11-01', endDate: '2026-11-30', marketplace: 'amazon.com', currency: 'USD' });
  const parsed = readSellerSourceLink(new URL(link, 'https://retailops.test').search, { financial: true, advertising: true });
  assert.equal(parsed.marketplace, 'amazon.com');
  assert.equal(parsed.currency, 'USD');
  assert.equal(parsed.error, null);
  for (const extra of ['currency=USD', 'marketplace=amazon.com', 'marketplace=amazon.com&currency=usd', 'marketplace=amazon.com&currency=USD&currency=INR']) {
    assert.ok(readSellerSourceLink('?sellerId=one&' + extra, { advertising: true }).error);
  }
  assert.equal(sellerSourceHref('ads', { sellerId: 'one', startDate: '2026-11-01', endDate: '2026-11-30', currency: 'USD' }), null);
});

test('unrelated task query actions do not reset a seller filter or enter the date lifecycle', () => {
  const initial = readSellerSourceLink('?sellerId=one&template=template-a&new=1');
  const opened = readSellerSourceLink('?sellerId=one&task=task-a');
  assert.equal(initial.key, opened.key);
  assert.equal(initial.sellerId, 'one');
  assert.equal(initial.startDate, null);
  assert.equal(readSellerSourceLink('?template=template-a&new=1').active, false);
});

test('linked dates remain the same local calendar day in all supported browser timezones', () => {
  const moduleUrl = new URL('../../utils/sellerSourceLinks.mjs', import.meta.url).href;
  const script = `import {sourceCalendarDate} from ${JSON.stringify(moduleUrl)};
    for (const value of ['2026-01-05','2026-03-08','2026-11-01']) {
      const start=sourceCalendarDate(value), end=sourceCalendarDate(value,true);
      const day=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
      if(day(start)!==value||day(end)!==value||start.getHours()!==0||end.getHours()!==23)throw Error('Calendar day shifted');
    }`;
  for (const TZ of ['UTC', 'Asia/Kolkata', 'America/Los_Angeles']) {
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TZ } });
  }
});
