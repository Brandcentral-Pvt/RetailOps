import test from 'node:test';
import assert from 'node:assert/strict';
import { admitAsinLiveSync, admitAsinScrape, describeGlobalScrape, describeScrapeReceipt, planAsinSync, retainUnconfirmedSelection } from '../../components/asins/asinSyncAdmission.mjs';

const row = (id, sellerId = 'seller-one', marketplace = 'amazon.in', extra = {}) => ({
  _id: id, asinCode: `B00000000${id.slice(-1)}`, status: 'Active', marketplace,
  seller: { _id: sellerId, name: sellerId, marketplace }, ...extra,
});
const scraperReceipt = count => ({ success: true, accepted: true, jobId: 'job-one', status: 'QUEUED', total: count });
const liveRun = (sellerId, requestedAsins, extra = {}) => ({ accepted: true, sellerId, runId: `run-${sellerId}`, status: 'QUEUED', requestedAsins, ...extra });
const liveReceipt = runs => ({ success: true, runs, syncing: runs.filter(r => r.accepted).reduce((n, r) => n + r.requestedAsins, 0), sellers: runs.filter(r => r.accepted).length });

test('same-seller Amazon IDs use one atomic bulk request and explicit admission', async () => {
  const calls = [];
  const result = await admitAsinScrape({ ids: ['asin-1', 'asin-2', 'asin-1'], rows: [row('asin-1'), row('asin-2')],
    startBulkScrape: async ids => { calls.push(ids); return scraperReceipt(2); },
    syncAsin: async () => { assert.fail('Amazon selection must not fan out to single-item admissions'); },
  });
  assert.deepEqual(calls, [['asin-1', 'asin-2']]);
  assert.deepEqual(result.acceptedIds, ['asin-1', 'asin-2']);
  assert.deepEqual(result.unconfirmedIds, []);
  assert.equal(result.receipts[0].jobId, 'job-one');
});

test('rejected, cancelling or malformed Amazon admissions retain every requested ID', async () => {
  for (const receipt of [{ success: true }, { ...scraperReceipt(2), accepted: false }, { ...scraperReceipt(2), jobId: null },
    { ...scraperReceipt(2), status: 'CANCELLING' }, scraperReceipt(1), { ...scraperReceipt(2), total: '2' }]) {
    const result = await admitAsinScrape({ ids: ['asin-1', 'asin-2'], rows: [row('asin-1'), row('asin-2')],
      startBulkScrape: async () => receipt, syncAsin: async () => assert.fail(),
    });
    assert.deepEqual(result.acceptedIds, []);
    assert.deepEqual(result.unconfirmedIds, ['asin-1', 'asin-2']);
    assert.match(result.errors[0], /could not be confirmed/);
  }
  const rejected = await admitAsinScrape({ ids: ['asin-1'], rows: [row('asin-1')],
    startBulkScrape: async () => { throw new Error('A different selection is already synchronizing.'); },
    syncAsin: async () => assert.fail(),
  });
  assert.deepEqual(rejected.unconfirmedIds, ['asin-1']);
  assert.match(rejected.errors[0], /different selection/);
});

test('mixed selection submits Amazon records only and retains Ajio for an explicit whole-seller request', async () => {
  const calls = [];
  const result = await admitAsinScrape({ ids: ['asin-1', 'ajio-1', 'other-1'],
    rows: [row('asin-1'), row('ajio-1', 'seller-ajio', 'ajio'), row('other-1', 's', 'myntra')],
    startBulkScrape: async ids => { calls.push(ids); return scraperReceipt(1); },
  });
  assert.deepEqual(calls, [['asin-1']]);
  assert.deepEqual(result.acceptedIds, ['asin-1']);
  assert.deepEqual(result.unconfirmedIds, ['ajio-1', 'other-1']);
  assert.match(result.errors.join(' '), /whole-seller/);
});

test('the India scraper accepts a legacy Indian seller alias and excludes other storefronts', async () => {
  const rows = [row('india', 's1', 'Amazon India'), row('us', 's2', 'amazon.com'),
    row('mismatch', 's3', 'amazon.com', { marketplace: 'amazon.in' })];
  const result = await admitAsinScrape({ ids: rows.map(r => r._id), rows,
    startBulkScrape: async ids => { assert.deepEqual(ids, ['india']); return scraperReceipt(1); },
  });
  assert.deepEqual(result.unconfirmedIds, ['us', 'mismatch']);
});

test('seller receipts distinguish work admission, skipped work, malformed replies and Ajio', () => {
  assert.match(describeScrapeReceipt(scraperReceipt(1)).message, /job-one is queued/);
  assert.equal(describeScrapeReceipt({ success: true, status: 'SKIPPED', total: 0 }).kind, 'skipped');
  assert.throws(() => describeScrapeReceipt({ success: true, message: 'done' }), /could not be confirmed/);
  assert.equal(describeScrapeReceipt({ success: true, provider: 'ajio', accepted: true, durable: false, status: 'REQUESTED' }).kind, 'accepted');
  assert.throws(() => describeScrapeReceipt({ success: true, provider: 'retired', accepted: true, durable: false, status: 'REQUESTED' }), /could not be confirmed/);
});

test('global result reports each receipt rather than counting fulfilled requests as completed', () => {
  const result = describeGlobalScrape({ success: true, accepted: 2, failed: 1, results: [
    scraperReceipt(2), { success: true, status: 'SKIPPED', total: 0 }, { success: false, error: 'Unavailable' },
  ] });
  assert.equal(result.warning, true);
  assert.match(result.message, /accepted for 1 seller.*1 had no eligible records.*1 could not be confirmed/);
  assert.throws(() => describeGlobalScrape({ success: true, message: 'Sync started' }), /could not be confirmed/);
});

test('parent, missing, unknown-provider and paused records are never guessed into a provider request', async () => {
  const ids = ['missing', 'parent', 'paused', 'archived', 'unknown'];
  const rows = [row('parent', 'seller-one', 'amazon.in', { _isParent: true }), row('paused', 'seller-one', 'amazon.in', { status: 'Paused' }),
    row('archived', 'seller-one', 'amazon.in', { status: 'Archived' }), row('unknown', 'seller-one', '')];
  const result = await admitAsinScrape({ ids, rows, startBulkScrape: async () => assert.fail(), syncAsin: async () => assert.fail() });
  assert.deepEqual(result.unconfirmedIds, ids);
  assert.deepEqual(result.acceptedIds, []);
  assert.deepEqual(planAsinSync(['asin-1'], [row('asin-1')]).amazon, [{ id: 'asin-1', sellerId: 'seller-one' }]);
});

test('live partial admission removes only the accepted seller group using immutable catalog IDs', async () => {
  const calls = [];
  const result = await admitAsinLiveSync({ ids: ['asin-1', 'asin-2', 'asin-3'],
    rows: [row('asin-1'), row('asin-2'), row('asin-3', 'seller-two')],
    syncAsinsLive: async ids => {
      calls.push(ids);
      return liveReceipt([liveRun('seller-one', 2), { accepted: false, sellerId: 'seller-two', error: 'Scope busy.' }]);
    },
  });
  assert.deepEqual(calls, [['asin-1', 'asin-2', 'asin-3']]);
  assert.deepEqual(result.acceptedIds, ['asin-1', 'asin-2']);
  assert.deepEqual(result.unconfirmedIds, ['asin-3']);
  assert.match(result.errors[0], /not accepted/);
  assert.deepEqual([...retainUnconfirmedSelection(new Set(['asin-1', 'asin-2', 'asin-3', 'new-selection']), result.acceptedIds)], ['asin-3', 'new-selection']);
});

test('live admission retains ambiguous seller subsets and malformed or unknown success receipts', async () => {
  const candidates = [
    { success: true, syncing: 2, sellers: 1 },
    liveReceipt([liveRun('seller-one', 1)]),
    liveReceipt([liveRun('seller-one', 2, { runId: null })]),
    liveReceipt([liveRun('seller-one', 2, { status: 'COMPLETED' })]),
    { ...liveReceipt([liveRun('seller-one', 2)]), syncing: 99 },
    liveReceipt([liveRun('other-seller', 2)]),
    liveReceipt([liveRun('seller-one', 2), liveRun('seller-one', 2)]),
  ];
  for (const receipt of candidates) {
    const result = await admitAsinLiveSync({ ids: ['asin-1', 'asin-2'], rows: [row('asin-1'), row('asin-2')], syncAsinsLive: async () => receipt });
    assert.deepEqual(result.acceptedIds, []);
    assert.deepEqual(result.unconfirmedIds, ['asin-1', 'asin-2']);
  }
});

test('live rejection and non-Amazon records remain selected without fabricated acceptance counts', async () => {
  const result = await admitAsinLiveSync({ ids: ['asin-1', 'ajio-1'], rows: [row('asin-1'), row('ajio-1', 'seller-ajio', 'ajio')],
    syncAsinsLive: async ids => { assert.deepEqual(ids, ['asin-1']); throw new Error('Synchronization was not accepted.'); },
  });
  assert.deepEqual(result.acceptedIds, []);
  assert.deepEqual(result.unconfirmedIds, ['asin-1', 'ajio-1']);
  assert.deepEqual(result.receipts, []);
});
