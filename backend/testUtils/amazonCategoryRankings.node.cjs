'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { browse, topSellers } = require('../services/amazonCategoryRankings');
const marketplace = 'www.amazon.in';

function provider(t, handler) {
  const previous = process.env.KEEPA_API_KEY;
  process.env.KEEPA_API_KEY = 'test-only';
  t.after(() => { if (previous === undefined) delete process.env.KEEPA_API_KEY; else process.env.KEEPA_API_KEY = previous; });
  t.mock.method(globalThis, 'fetch', async url => handler(new URL(url)));
}

test('browses all children of one marketplace node across the upstream ten-ID limit', async t => {
  const ids = Array.from({ length: 12 }, (_, i) => 500 + i);
  const calls = [];
  provider(t, url => {
    const batch = url.searchParams.get('category').split(',').map(Number);
    calls.push(batch);
    assert.equal(url.searchParams.get('domain'), '10');
    const categories = Object.fromEntries(batch.map(id => [id, { domainId: 10, catId: id, name: String(id), children: id === 400 ? ids : null }]));
    return Response.json({ categories });
  });
  const result = await browse({ marketplace, parentId: '400' });
  assert.deepEqual(calls.map(b => b.length), [1, 10, 2]);
  assert.deepEqual(result.nodes.map(n => n.id), ids.map(String));
  assert.equal(result.nextOffset, null);
});

test('keeps the provider order and an honest short list without padding', async t => {
  provider(t, url => {
    assert.equal(url.pathname, '/bestsellers');
    assert.equal(url.searchParams.get('category'), '1968255031');
    return Response.json({ bestSellersList: { domainId: 10, categoryId: 1968255031, asinList: ['B000000002', 'B000000001'] } });
  });
  const { rows } = await topSellers({ marketplace, nodeId: '1968255031', count: '100' });
  assert.deepEqual(rows, [{ rank: 1, asin: 'B000000002' }, { rank: 2, asin: 'B000000001' }]);
});

test('rejects legacy free-text, excessive count, and unknown marketplace before spending quota', async t => {
  provider(t, () => assert.fail('unexpected provider request'));
  for (const query of [{ marketplace, category: 'Clothing' }, { marketplace, nodeId: '1', count: '101' }, { marketplace: 'unlisted', nodeId: '1' }]) {
    await assert.rejects(topSellers(query), { status: 400 });
  }
});

test('a wrong-node response or upstream throttle never produces a successful ranking', async t => {
  let throttle = false;
  provider(t, () => throttle ? new Response(null, { status: 429 }) : Response.json({ bestSellersList: { domainId: 10, categoryId: 2, asinList: [] } }));
  await assert.rejects(topSellers({ marketplace, nodeId: '1' }), { status: 502 });
  throttle = true;
  await assert.rejects(topSellers({ marketplace, nodeId: '1' }), { status: 429 });
});
