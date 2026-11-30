const paths = Object.freeze({
  gms: '/gms-tracker',
  ads: '/ads-manager',
  targets: '/target-achievement',
  tasks: '/tasks/operations',
});

const validSeller = value => typeof value === 'string' && value.length > 0 && value.length <= 50 && !/^all$/i.test(value) && !/[\s,*\u0000-\u001f\u007f]/.test(value);
const validDay = value => {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(value || '')) return false;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
};
const validRange = (startDate, endDate) => validDay(startDate) && validDay(endDate) && startDate <= endDate && (Date.parse(endDate) - Date.parse(startDate)) / 86400000 < 366;
const validAdsContext = (marketplace, currency) => typeof marketplace === 'string' && /^amazon\.[a-z.]{2,12}$/.test(marketplace) && typeof currency === 'string' && /^[A-Z]{3}$/.test(currency);

// These are navigation filters, never an authorization grant. Destination
// APIs still resolve the current user's seller and module permissions.
export function sellerSourceHref(module, { sellerId, startDate, endDate, marketplace, currency } = {}) {
  if (!Object.hasOwn(paths, module) || !validSeller(sellerId)) return null;
  const params = new URLSearchParams({ sellerId });
  if (module === 'gms' || module === 'ads') {
    if (!validRange(startDate, endDate)) return null;
    params.set('startDate', startDate);
    params.set('endDate', endDate);
  }
  if (module === 'ads' && (marketplace != null || currency != null)) {
    if (!validAdsContext(marketplace, currency)) return null;
    params.set('marketplace', marketplace);
    params.set('currency', currency);
  }
  return paths[module] + '?' + params.toString();
}

export function readSellerSourceLink(search, { financial = false, advertising = false } = {}) {
  const params = new URLSearchParams(search);
  const fields = financial ? ['sellerId', 'startDate', 'endDate'] : ['sellerId'];
  if (advertising) fields.push('marketplace', 'currency');
  const values = fields.map(field => params.getAll(field));
  const key = JSON.stringify(values);
  const active = values.some(value => value.length > 0);
  const invalid = error => ({ key, active, sellerId: null, startDate: null, endDate: null, marketplace: null, currency: null, error });
  if (!active) return { key, active: false, sellerId: null, startDate: null, endDate: null, marketplace: null, currency: null, error: null };
  if (values.some(value => value.length > 1)) return invalid('The report link contains repeated filters. Open the seller workspace and try the source link again.');
  const sellerId = params.get('sellerId');
  if (!validSeller(sellerId)) return invalid('The report link needs one valid seller. Clear the link to choose report filters manually.');
  const startDate = financial ? params.get('startDate') : null;
  const endDate = financial ? params.get('endDate') : null;
  if ((startDate !== null || endDate !== null) && !validRange(startDate, endDate)) return invalid('The report link needs valid start and end dates covering at most 366 calendar days.');
  const marketplace = advertising ? params.get('marketplace') : null;
  const currency = advertising ? params.get('currency') : null;
  if ((marketplace !== null || currency !== null) && !validAdsContext(marketplace, currency)) return invalid('The Ads report link needs a valid marketplace and currency together.');
  return { key, active, sellerId, startDate, endDate, marketplace, currency, error: null };
}

export function sourceCalendarDate(value, end = false) {
  if (!validDay(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day, end ? 23 : 0, end ? 59 : 0, end ? 59 : 0, end ? 999 : 0);
}
