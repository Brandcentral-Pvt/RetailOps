'use strict';

// Operational catalog ownership. Task recovery has its own dated, seller-scoped evidence rules.
const VENDORS = Object.freeze({
  A1WYWER0W24N8S: ['Cocoblu Retail', 'Cocblu Retail', 'Cocoblu', 'Cocblu', 'Cocoblu Retail India', 'Cocblu Retail India', 'Cocoblu India'],
  A2AL6IVND0I91F: ['ETrade Online', 'ETrade'],
  AJ6SIZC8YQDZX: ['Clicktech Retail', 'Clicktech India'],
  AXOGFIT0PZZ7G: ['RetailEZ', 'RetailEZ India'],
});
const SUFFIXES = ['', ' Private Limited', ' Private Ltd', ' Pvt Ltd', ' Pvt Limited'];
const OWN_SELLERS = Object.values(VENDORS).flatMap(names => names.flatMap(name => SUFFIXES.map(suffix => name + suffix)));
const normalizeName = value => String(value ?? '').toLowerCase().replace(/[.,()\s\-]/g, '');
const unavailable = new Set(['', 'unknown', 'na', 'n/a', 'notavailable', 'unavailable', 'null']);
function merchantId(value) {
  const id = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return /^[A-Z0-9]{1,50}$/.test(id) ? id : null;
}
function merchantName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  return unavailable.has(normalizeName(name)) ? null : name.slice(0, 255);
}
function trustedNames(extra) {
  return [...new Set([...OWN_SELLERS, ...(process.env.TRUSTED_SELLER_NAMES || '').split(','), ...[extra].flat()]
    .map(normalizeName).filter(name => !unavailable.has(name)))];
}
function classifyFeaturedOffer({merchantId: rawId, soldBy, configuredSellers} = {}) {
  const id = merchantId(rawId);
  if (id) return Object.hasOwn(VENDORS, id);
  if (typeof rawId === 'string' && rawId.trim()) return false;
  const name = merchantName(soldBy);
  return name ? trustedNames(configuredSellers).includes(normalizeName(name)) : null;
}
function extractFeaturedOffer(item) {
  const listings = item?.offersV2?.listings ?? item?.buyBoxes;
  if (!Array.isArray(listings)) return null;
  const marked = listings.filter(l => l?.isBuyBoxWinner === true);
  if (marked.length !== 1) return null;
  const winner = marked[0];
  const id = merchantId(winner.merchantInfo?.id ?? winner.sellerId);
  const soldBy = merchantName(winner.merchantInfo?.name ?? winner.seller);
  return id || soldBy ? {merchantId: id, soldBy} : null;
}
const sqlString = value => "N'" + value.replace(/'/g, "''") + "'";
function featuredOfferWinSql(alias, {hasMerchantId = false} = {}) {
  if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(alias)) throw new Error('Invalid catalog alias');
  const id = 'NULLIF(UPPER(LTRIM(RTRIM(' + alias + ".FeaturedOfferMerchantId))), '')";
  const name = ["N' '", "N'.'", "N','", "N'('", "N')'", "N'-'", 'NCHAR(9)', 'NCHAR(10)', 'NCHAR(13)', 'NCHAR(160)']
    .reduce((expr, part) => "REPLACE(" + expr + "," + part + ",N'')", 'LOWER(' + alias + '.SoldBy)');
  const ids = Object.keys(VENDORS).map(sqlString).join(',');
  const names = trustedNames().map(sqlString).join(',');
  const unknown = [...unavailable].map(sqlString).join(',');
  return '(CASE ' + (hasMerchantId ? 'WHEN ' + id + ' IS NOT NULL THEN CASE WHEN ' + id + ' COLLATE Latin1_General_100_BIN2 IN (' + ids + ') THEN 1 ELSE 0 END ' : '')
    + 'WHEN ' + alias + '.SoldBy IS NULL OR ' + name + ' IN (' + unknown + ') THEN NULL '
    + 'WHEN ' + name + ' COLLATE Latin1_General_100_BIN2 IN (' + names + ') THEN 1 ELSE 0 END)';
}
const ownedFeaturedOfferSql = (alias, options) => '(' + featuredOfferWinSql(alias, options) + '=1)';
const isBuyBoxWinner = (soldBy, configuredSellers) => classifyFeaturedOffer({soldBy, configuredSellers}) === true;
module.exports = {VENDORS, OWN_SELLERS, classifyFeaturedOffer, extractFeaturedOffer, featuredOfferWinSql, ownedFeaturedOfferSql,
  merchantName, merchantId, isBuyBoxWinner};
