export function observedFlag(value) {
  if ([true, 1, '1', 'true'].includes(value)) return true;
  if ([false, 0, '0', 'false'].includes(value)) return false;
  return null;
}

export function buyBoxOwnershipLabel(value) {
  const observed = observedFlag(value);
  return observed === null ? 'Unknown' : observed ? 'Won' : 'Lost';
}

const nameOf = offer => String(offer?.seller ?? offer?.merchantInfo?.name ?? '').trim();
const idOf = offer => String(offer?.sellerId ?? offer?.merchantId ?? offer?.merchantInfo?.id ?? '').trim().toUpperCase();

function sameSeller(left, right) {
  const id = idOf(left), otherId = idOf(right);
  const name = nameOf(left).toLowerCase(), otherName = nameOf(right).toLowerCase();
  if (id && otherId) return id === otherId && (!name || !otherName || name === otherName);
  return Boolean(name && name === otherName);
}

export function matchesFeaturedOffer(offer, winner) {
  return offer?.isBuyBoxWinner === true && winner?.isBuyBoxWinner === true && sameSeller(offer, winner);
}

export function featuredOffer(asin) {
  if (!asin) return null;
  // The catalog row is the latest observation. Attached offers can predate it.
  const hasCatalogResult = Object.hasOwn(asin, 'buyBoxWin') || Object.hasOwn(asin, 'featuredOfferMerchantId');
  const merchant = String(asin.featuredOfferMerchantId || '').trim();
  const hasIdentity = merchant || observedFlag(asin.buyBoxWin) !== null;
  const seller = hasIdentity ? String(asin.soldBy || '').trim() : '';
  const current = merchant || seller ? { seller, sellerId: merchant } : null;
  if (hasCatalogResult && !current) return null;

  let candidate = null;
  for (const offers of [asin.buyBoxes, asin.allOffers]) {
    if (!Array.isArray(offers)) continue;
    const marked = offers.filter(offer => offer?.isBuyBoxWinner === true);
    if (marked.length > 1) return current;
    const next = marked[0];
    if (!next) continue;
    if ((!idOf(next) && !nameOf(next)) || (candidate && !sameSeller(candidate, next))) return current;
    candidate ??= next;
  }
  if (!candidate || (current && !sameSeller(current, candidate))) return current;
  return { ...candidate, seller: current?.seller || nameOf(candidate), sellerId: current?.sellerId || idOf(candidate) };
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
