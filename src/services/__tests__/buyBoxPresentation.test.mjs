import test from 'node:test';
import assert from 'node:assert/strict';
import { buyBoxOwnershipLabel, featuredOffer, matchesFeaturedOffer, taskBuyBoxWinRate } from '../../utils/buyBoxPresentation.mjs';

test('unknown ownership stays distinct from an observed loss', () => {
  assert.equal(buyBoxOwnershipLabel(null), 'Unknown');
  assert.equal(buyBoxOwnershipLabel(undefined), 'Unknown');
  assert.equal(buyBoxOwnershipLabel('0'), 'Lost');
  assert.equal(buyBoxOwnershipLabel(true), 'Won');
});

test('only explicit consistent featured offers identify a winner', () => {
  assert.equal(featuredOffer({ soldBy: 'Primary seller', buyBoxes: [{ seller: 'First', isBuyBoxWinner: 'false' }] }), null);
  const observed = { seller: 'Featured seller', sellerId: 'A2', isBuyBoxWinner: true };
  assert.deepEqual(featuredOffer({ buyBoxes: [{ seller: 'First' }, observed] }), observed);
  assert.equal(featuredOffer({ buyBoxes: [observed], allOffers: [{ ...observed, sellerId: 'A3' }] }), null);
  assert.equal(featuredOffer({ allOffers: [{ ...observed, seller: 'Other seller' }, observed] }), null);
  assert.equal(featuredOffer({ allOffers: [observed, { ...observed }] }), null);
  assert.deepEqual(featuredOffer({ buyBoxes: [observed], allOffers: [{ ...observed }] }), observed);
});

test('a fresh catalog identity takes precedence over stale attached offers and their prices', () => {
  const stale = { seller: 'Other', sellerId: 'A1', price: 999, isBuyBoxWinner: true };
  const catalog = { soldBy: 'Current', featuredOfferMerchantId: 'A2', buyBoxWin: false };
  const winner = featuredOffer({ ...catalog, allOffers: [stale] });
  assert.deepEqual(winner, { seller: 'Current', sellerId: 'A2' });
  assert.equal(matchesFeaturedOffer(stale, winner), false);
  assert.equal(featuredOffer({ buyBoxWin: null, buyBoxSellerId: 'LEGACYSECOND' }), null);
  assert.equal(featuredOffer({ featuredOfferMerchantId: null, buyBoxWin: null, allOffers: [stale] }), null);
  assert.equal(featuredOffer({ ...catalog, allOffers: [{ ...stale, seller: 'Current', sellerId: 'A2' }] }).price, 999);
  assert.deepEqual(featuredOffer({ ...catalog, allOffers: [stale, stale] }), { seller: 'Current', sellerId: 'A2' });
});

test('the page win rate uses only confirmed, nonconflicting task outcomes', () => {
  assert.equal(taskBuyBoxWinRate([{ BuyBoxStatus: 'UNKNOWN' }]), null);
  assert.equal(taskBuyBoxWinRate([{ IsBuyBoxWon: true }, { BuyBoxStatus: 'LOST' }, {}, { IsBuyBoxWon: false, BuyBoxStatus: 'WON' }]), 50);
});
