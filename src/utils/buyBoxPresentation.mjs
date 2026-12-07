export function observedFlag(value) {
  if ([true, 1, '1', 'true'].includes(value)) return true;
  if ([false, 0, '0', 'false'].includes(value)) return false;
  return null;
}

export function buyBoxOwnershipLabel(value) {
  const observed = observedFlag(value);
  return observed === null ? 'Unknown' : observed ? 'Won' : 'Lost';
}

export function featuredOffer(asin) {
  const marked = [asin?.buyBoxes, asin?.allOffers].flatMap(offers =>
    Array.isArray(offers) ? offers.filter(offer => observedFlag(offer?.isBuyBoxWinner) === true) : []);
  if (!marked.length) return null;
  const sellerNames = new Set(marked.map(offer => String(offer.seller || '').trim().toLowerCase()).filter(Boolean));
  const sellerIds = new Set(marked.map(offer => String(offer.sellerId || offer.merchantId || '').trim().toUpperCase()).filter(Boolean));
  if (sellerIds.size > 1 || sellerNames.size > 1) return null;
  return marked.find(offer => offer.seller) || marked[0];
}

export function taskBuyBoxWinRate(tasks) {
  let wins = 0, observed = 0;
  for (const task of tasks) {
    const flag = observedFlag(task.IsBuyBoxWon);
    const status = String(task.BuyBoxStatus || '').trim().toUpperCase();
    const outcome = status === 'WON' ? true : status === 'LOST' ? false : null;
    if (flag !== null && outcome !== null && flag !== outcome) continue;
    const value = outcome ?? flag;
    if (value === null) continue;
    observed++;
    if (value) wins++;
  }
  return observed ? Math.round(100 * wins / observed) : null;
}
