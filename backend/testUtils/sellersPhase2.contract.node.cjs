'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { parseReadQuery, createReadSession } = require('../services/sellerReadService');
const security = require('../services/sellerSecurity');

test('seller read query has bounded pagination and explicit global ordering defaults', () => {
  const query = parseReadQuery({});
  assert.equal(query.page, 1);
  assert.equal(query.limit, 200);
  assert.equal(query.sortBy, 'name');
  assert.equal(query.sortOrder, 'asc');
  assert.equal(parseReadQuery({ limit: '5000' }).limit, 1000);
  assert.equal(parseReadQuery({ page: '1000000', limit: '1000' }).page, 1000000);
});

test('seller read sorting accepts only documented fields and directions', () => {
  for (const sortBy of ['name', 'marketplace', 'status', 'totalAsins', 'activeAsins', 'lastScraped', 'lastSyncAt', 'createdAt']) {
    for (const sortOrder of ['asc', 'desc']) {
      const query = parseReadQuery({ sortBy, sortOrder });
      assert.equal(query.sortBy, sortBy);
      assert.equal(query.sortOrder, sortOrder);
    }
  }
  for (const query of [
    { sortBy: 'Name' }, { sortBy: 'Email' }, { sortBy: 'constructor' }, { sortBy: '__proto__' },
    { sortBy: 'name; DROP TABLE dbo.Sellers' }, { sortBy: ['name', 'totalAsins'] },
    { sortBy: {} }, { sortOrder: 'desc, S.Email' }, { sortOrder: ['asc'] }, { sortOrder: {} },
    { page: '0' }, { page: '1.1' }, { page: '1000001' }, { limit: '-1' }, { limit: '100001' },
    { status: ['Active', 'Paused'] }, { manager: 'manager-a,manager-b' }, { search: { text: 'store' } },
  ]) {
    assert.throws(() => parseReadQuery(query), error => error.status === 400, JSON.stringify(query));
  }
});

test('seller read queries canonicalize marketplace aliases without mutating input', () => {
  for (const marketplace of ['Amazon', 'amazon india', 'AMAZON_IN', 'amazon-in', 'amazon.in']) {
    const query = Object.freeze({ marketplace, status: 'Paused', manager: 'manager-a', search: ' Store ' });
    const parsed = parseReadQuery(query);
    assert.equal(parsed.marketplace, 'amazon.in');
    assert.equal(parsed.status, 'Paused');
    assert.equal(parsed.manager, 'manager-a');
    assert.equal(parsed.search, 'Store');
    assert.equal(query.marketplace, marketplace);
  }
});

test('seller population scope binds assignments and marketplace grants independently of ordering', () => {
  const parameters = new Map();
  const request = { input(name, _type, value) { parameters.set(name, value); return this; } };
  const sql = { NVarChar: () => 'nvarchar', MAX: -1, VarChar: 'varchar', Bit: 'bit' };
  const user = {
    Id: 'manager-a', role: { name: 'brand_manager' },
    permissions: ['seller_view', 'marketplace_amazon'], assignedSellers: ['seller-a', 'seller-a', 'seller-b'],
  };
  const filters = parseReadQuery({ marketplace: 'Amazon', status: 'Active', manager: 'manager-a', search: '100%_store', sortBy: 'totalAsins', sortOrder: 'desc' });
  const where = security.bindScope(request, sql, user, filters);
  assert.deepEqual(JSON.parse(parameters.get('scopeIds')), ['seller-a', 'seller-b']);
  assert.deepEqual(JSON.parse(parameters.get('allowedMarkets')), ['amazon.in']);
  assert.equal(parameters.get('marketplace'), 'amazon.in');
  assert.equal(parameters.get('active'), true);
  assert.equal(parameters.get('manager'), 'manager-a');
  assert.equal(parameters.get('search'), '%100[%][_]store%');
  assert.match(where, /EXISTS/i);
  assert.ok(!where.includes('100%_store'));
  security.bindScope(request, sql, user, parseReadQuery({ search: '%_[x]' }));
  assert.equal(parameters.get('search'), '%[%][_][[]x]%');
  assert.throws(() => security.bindScope(request, sql, user, { marketplace: 'ajio' }), error => error.status === 403);
  assert.equal(security.bindScope(request, sql, { ...user, assignedSellers: [] }, {}), ' WHERE 1=0');
  assert.throws(() => security.bindScope(request, sql, null, {}), error => error.status === 401);
});

test('a disconnected seller read cancels every active SQL request and discards late results', async () => {
  const req = Object.assign(new EventEmitter(), { aborted: false });
  const res = Object.assign(new EventEmitter(), { writableEnded: false });
  const session = createReadSession(req, res);
  const completions = [];
  let cancellations = 0;
  const request = () => ({
    cancel() { cancellations++; },
    query() { return new Promise(resolve => completions.push(resolve)); },
  });
  const pending = [session.query(request(), 'first'), session.query(request(), 'second')];
  req.aborted = true;
  req.emit('aborted');
  assert.equal(session.aborted, true);
  assert.equal(cancellations, 2);
  for (const complete of completions) complete({ recordset: ['obsolete'] });
  for (const result of pending) await assert.rejects(result, error => error.code === 'SELLER_READ_ABORTED');
  session.dispose();
  assert.equal(req.listenerCount('aborted'), 0);
  assert.equal(res.listenerCount('close'), 0);
});

test('seller read response closure cancels work, and an already aborted request starts no SQL', async () => {
  const req = Object.assign(new EventEmitter(), { aborted: false });
  const res = Object.assign(new EventEmitter(), { writableEnded: false });
  const session = createReadSession(req, res);
  let complete, cancelled = 0;
  const pending = session.query({ cancel() { cancelled++; }, query() { return new Promise(resolve => { complete = resolve; }); } }, 'read');
  res.emit('close');
  assert.equal(cancelled, 1);
  complete({ recordset: [] });
  await assert.rejects(pending, error => error.code === 'SELLER_READ_ABORTED');
  session.dispose();

  let calls = 0;
  const aborted = createReadSession({ aborted: true }, {});
  await assert.rejects(async () => aborted.query({ query() { calls++; } }, 'must not run'), error => error.code === 'SELLER_READ_ABORTED');
  assert.equal(calls, 0);
  aborted.dispose();
});

test('successful seller read cleanup removes listeners and preserves genuine SQL errors', async () => {
  const req = Object.assign(new EventEmitter(), { aborted: false });
  const res = Object.assign(new EventEmitter(), { writableEnded: false });
  const session = createReadSession(req, res);
  const expected = { recordset: [{ total: 0 }] };
  let cancellations = 0;
  assert.equal(await session.query({ cancel() { cancellations++; }, async query() { return expected; } }, 'empty'), expected);
  const failure = Object.assign(new Error('SQL unavailable'), { code: 'ETIMEOUT' });
  await assert.rejects(session.query({ async query() { throw failure; } }, 'failed'), error => error === failure);
  session.dispose();
  req.emit('aborted'); res.emit('close');
  assert.equal(cancellations, 0);
  assert.equal(req.listenerCount('aborted'), 0);
  assert.equal(res.listenerCount('close'), 0);
});

test('seller projection preserves the completed live timestamp separately from the scrape timestamp', () => {
  const { publicSeller } = require('../services/sellerSecurity');
  const row = { Id: 's1', LastScrapedAt: '2026-10-01T14:00:00', LastSyncAt: '2026-11-01T15:00:00' };
  const seller = publicSeller(row, { permissions: [] });
  assert.equal(seller.lastSyncAt, row.LastSyncAt);
  assert.equal(seller.lastScraped, row.LastScrapedAt);
  assert.equal(publicSeller({...row, LastSyncAt: null}, { permissions: [] }).lastSyncAt, null);
});
