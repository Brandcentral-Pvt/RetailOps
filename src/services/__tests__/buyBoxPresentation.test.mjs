import test from 'node:test';
import assert from 'node:assert/strict';
import { buyBoxOwnershipLabel, featuredOffer, taskBuyBoxWinRate } from '../../utils/buyBoxPresentation.mjs';

test('unknown ownership stays distinct from an observed loss', () => {
  assert.equal(buyBoxOwnershipLabel(null), 'Unknown');
  assert.equal(buyBoxOwnershipLabel(undefined), 'Unknown');
  assert.equal(buyBoxOwnershipLabel('0'), 'Lost');
  assert.equal(buyBoxOwnershipLabel(true), 'Won');
});

test('only explicit consistent featured offers identify a winner', () => {
  assert.equal(featuredOffer({ soldBy: 'Primary seller', buyBoxes: [{ seller: 'First', isBuyBoxWinner: 'false' }] }), null);
  const observed = { seller: 'Featured seller', sellerId: 'A2', isBuyBoxWinner: true };
  assert.equal(featuredOffer({ buyBoxes: [{ seller: 'First' }, observed] }), observed);
  assert.equal(featuredOffer({ buyBoxes: [observed], allOffers: [{ ...observed, sellerId: 'A3' }] }), null);
  assert.equal(featuredOffer({ allOffers: [{ ...observed, seller: 'Other seller' }, observed] }), null);
});

test('the page win rate uses only confirmed, nonconflicting task outcomes', () => {
  assert.equal(taskBuyBoxWinRate([{ BuyBoxStatus: 'UNKNOWN' }]), null);
  assert.equal(taskBuyBoxWinRate([{ IsBuyBoxWon: true }, { BuyBoxStatus: 'LOST' }, {}, { IsBuyBoxWon: false, BuyBoxStatus: 'WON' }]), 50);
});
