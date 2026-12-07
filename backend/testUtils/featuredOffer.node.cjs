'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {classifyFeaturedOffer, extractFeaturedOffer, featuredOfferWinSql} = require('../utils/buyBoxUtils');

const vendors = [
  ['A1WYWER0W24N8S', 'Cocoblu Retail'],
  ['A2AL6IVND0I91F', 'ETrade Online'],
  ['AJ6SIZC8YQDZX', 'Clicktech Retail Private Ltd'],
  ['AXOGFIT0PZZ7G', 'RetailEZ Pvt Ltd'],
];
for (const [id, name] of vendors) {
  test(name + ' qualifies by ID or by its exact display name', () => {
    assert.equal(classifyFeaturedOffer({merchantId: id, soldBy: 'Renamed storefront'}), true);
    assert.equal(classifyFeaturedOffer({soldBy: name.toUpperCase()}), true);
    assert.equal(classifyFeaturedOffer({merchantId: 'FOREIGN123', soldBy: name}), false);
  });
}
test('unknown, similarly named sellers, punctuation and unmarked listings', () => {
  for (const name of [null, '', 'N/A', 'Unknown', '.']) assert.equal(classifyFeaturedOffer({soldBy: name}), null);
  for (const name of ['Retail', 'ETrade', 'Clicktech India', 'ETrade Online Outlet', 'The Cocoblu Retail Shop', 'Appario Retail']) {
    assert.equal(classifyFeaturedOffer({soldBy: name}), false);
  }
  assert.equal(classifyFeaturedOffer({soldBy: 'RetailEZ Pvt. Ltd.'}), true);
  const candidate = {merchantInfo: {id: vendors[0][0], name: vendors[0][1]}};
  const offer = listings => extractFeaturedOffer({offersV2: {listings}});
  const marked = {...candidate, isBuyBoxWinner: true};
  for (const list of [[], [candidate], [{...candidate, isBuyBoxWinner: 'false'}], [marked, marked]]) assert.equal(offer(list), null);
  assert.deepEqual(offer([candidate, marked]), {merchantId: vendors[0][0], soldBy: vendors[0][1]});
  assert.equal(offer([{isBuyBoxWinner: true}]), null);
  assert.ok(featuredOfferWinSql('a', {hasMerchantId: true}).includes('a.FeaturedOfferMerchantId'));
  assert.ok(!featuredOfferWinSql('a').includes('FeaturedOfferMerchantId'));
  assert.throws(() => featuredOfferWinSql('a;'));
});
