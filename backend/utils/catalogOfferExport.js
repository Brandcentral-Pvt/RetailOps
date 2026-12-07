'use strict';

const {classifyFeaturedOffer, merchantId, merchantName} = require('./buyBoxUtils');
const {market} = require('../services/sellerSecurity');

// Joined offer arrays may be older than the current catalog observation.
function currentOffer(offers, catalog) {
  const marked = Array.isArray(offers) ? offers.filter(offer => offer?.isBuyBoxWinner === true) : [];
  if (marked.length !== 1) return null;
  const offer = marked[0];
  if (offer.marketplace && market(offer.marketplace) !== market(catalog.marketplace)) return null;

  const currentId = merchantId(catalog.merchantId);
  const candidateId = merchantId(offer.sellerId);
  if ((catalog.merchantId && !currentId) || (offer.sellerId && !candidateId)) return null;
  const currentName = merchantName(catalog.soldBy)?.toLowerCase();
  const candidateName = merchantName(offer.seller)?.toLowerCase();
  if (currentId) {
    if (currentId !== candidateId || (currentName && candidateName && currentName !== candidateName)) return null;
  } else {
    if (!currentName || currentName !== candidateName) return null;
    const candidate = {merchantId: offer.sellerId, soldBy: offer.seller};
    if (classifyFeaturedOffer(catalog) !== classifyFeaturedOffer(candidate)) return null;
  }
  return offer;
}

function formatBuyBoxes(offers, catalog) {
  if (!Array.isArray(offers)) return '';
  const winner = currentOffer(offers, catalog);
  return offers.filter(offer => offer && typeof offer === 'object').map(offer =>
    (offer.seller || 'N/A') + ': ₹' + (offer.priceAmount || 0) + (offer === winner ? ' (Winner)' : '')
  ).join(' | ');
}

module.exports = {currentOffer, formatBuyBoxes};
