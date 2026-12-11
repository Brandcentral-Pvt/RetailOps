<<<<<<< HEAD
/**
 * Authorized sellers list for BuyBox winning status.
 * Includes common spelling variations and substrings for robust matching.
 */
const OWN_SELLERS = [
    'Cocoblu Retail',
    'Cocblu Retail',
    'Cocoblu',
    'Cocblu',
    'Cocoblu Retail Private Limited',
    'Cocblu Retail Private Limited',
    'Cocoblu Retail India',
    'Cocblu Retail India',
    'Cocoblu India',
    'Clicktech Retail Private Ltd',
    'Clicktech Retail',
    'Clicktech India',
    'RetailEZ Pvt Ltd',
    'RetailEZ Private Limited',
    'RetailEZ India',
    'ETrade Pvt Ltd',
    'ETrade Private Limited',
    'ETrade Online'
];
=======
'use strict';
>>>>>>> refs/remotes/origin/main

// Operational catalog ownership. Task recovery has its own dated, seller-scoped evidence rules.
const VENDORS = Object.freeze({
  A1WYWER0W24N8S: ['Cocoblu Retail'],
  A2AL6IVND0I91F: ['ETrade Online'],
  AJ6SIZC8YQDZX: ['Clicktech Retail'],
  AXOGFIT0PZZ7G: ['RetailEZ'],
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
// Only fixed column expressions are passed here. Source names come from the catalog
// configuration and remain quoted literals, including any configured apostrophes.
function identityWinSql(idColumn, nameColumn, unknown = 'NULL', additionalMerchantIds, r5PinnedMerchants) {
  const id = idColumn && `NULLIF(UPPER(LTRIM(RTRIM(${idColumn}))), '')`;
  const name = ["N' '", "N'.'", "N','", "N'('", "N')'", "N'-'", 'NCHAR(9)', 'NCHAR(10)', 'NCHAR(13)', 'NCHAR(160)']
    .reduce((expr, part) => `REPLACE(${expr},${part},N'')`, `LOWER(${nameColumn})`);
  const ids = [...new Set([...Object.keys(VENDORS), ...(additionalMerchantIds || []).map(merchantId).filter(Boolean)])].map(sqlString).join(',');
  const names = trustedNames().map(sqlString).join(',');
  const missing = [...unavailable].map(sqlString).join(',');
  // A rule-triggered recovery needs an identifiable competitor. An invalid or
  // placeholder merchant token provides no positive evidence of a loss.
  // The R5 worklist joins its immutable task item as i. Read only that item's
  // approved exact merchant IDs, even when two sellers share the same task.
  const pinned = r5PinnedMerchants && id ? ` OR EXISTS (SELECT 1 FROM OPENJSON(i.MerchantIdsJson) pinnedMerchant
    WHERE pinnedMerchant.[value] COLLATE Latin1_General_100_BIN2=${id} COLLATE Latin1_General_100_BIN2)` : '';
  const invalidRuleId = (additionalMerchantIds || r5PinnedMerchants) && id ? `WHEN ${id} IS NOT NULL AND (LEN(${id})>50 OR
    ${id} COLLATE Latin1_General_100_BIN2 LIKE '%[^A-Z0-9]%' OR LOWER(${id}) IN (${missing})) THEN NULL ` : '';
  return `(CASE ${invalidRuleId}${id ? `WHEN ${id} IS NOT NULL THEN CASE WHEN ${id} COLLATE Latin1_General_100_BIN2 IN (${ids})${pinned} THEN 1 ELSE 0 END` : ''}
    WHEN ${nameColumn} IS NULL OR ${name} IN (${missing}) THEN ${unknown}
    WHEN ${name} COLLATE Latin1_General_100_BIN2 IN (${names}) THEN 1 ELSE 0 END)`;
}
function featuredOfferWinSql(alias, {hasMerchantId = false, hasBuyBoxes = false, additionalMerchantIds, r5PinnedMerchants = false} = {}) {
  if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(alias)) throw new Error('Invalid catalog alias');
  let legacy = 'NULL';
  if (hasBuyBoxes) {
    // Historical Amazon.in rows can have only a serialized offer list. A
    // malformed list, a string marker or two marked offers supplies no answer.
    // Check the array only when the current typed observation has no identity.
    const source = `${alias}.BuyBoxes`;
    const identity = identityWinSql("COALESCE(boxInfo.rawId,boxInfo.sellerId,boxInfo.merchantId)", "COALESCE(boxInfo.rawName,boxInfo.seller)", 'NULL', additionalMerchantIds, r5PinnedMerchants);
    legacy = `(SELECT TOP (1) CASE WHEN COUNT_BIG(*) OVER () = 1 AND
        (NULLIF(LTRIM(RTRIM(boxInfo.market)), '') IS NULL OR LOWER(LTRIM(RTRIM(boxInfo.market))) IN ('amazon','amazon india','amazon_in','amazon-in','amazon.in'))
        THEN ${identity} END
      FROM OPENJSON(CASE WHEN ISJSON(${source})=1 AND LEFT(LTRIM(${source}),1)='[' THEN ${source} ELSE N'[]' END) boxes
      CROSS APPLY (VALUES (CASE WHEN boxes.[type]=5 THEN boxes.[value] ELSE N'{}' END)) boxData(payload)
      CROSS APPLY OPENJSON(boxData.payload) WITH (
        rawId nvarchar(4000) '$.merchantInfo.id', sellerId nvarchar(4000) '$.sellerId', merchantId nvarchar(4000) '$.merchantId',
        rawName nvarchar(4000) '$.merchantInfo.name', seller nvarchar(4000) '$.seller', market nvarchar(255) '$.marketplace'
      ) boxInfo
      WHERE EXISTS (SELECT 1 FROM OPENJSON(boxData.payload) marker
        WHERE marker.[key] COLLATE Latin1_General_100_BIN2=N'isBuyBoxWinner' AND marker.[type]=3 AND marker.[value]=N'true'))`;
  }
  return identityWinSql(hasMerchantId ? `${alias}.FeaturedOfferMerchantId` : null, `${alias}.SoldBy`, legacy, additionalMerchantIds, r5PinnedMerchants);
}
const ownedFeaturedOfferSql = (alias, options) => '(' + featuredOfferWinSql(alias, options) + '=1)';
const isBuyBoxWinner = (soldBy, configuredSellers) => classifyFeaturedOffer({soldBy, configuredSellers}) === true;
module.exports = {VENDORS, OWN_SELLERS, classifyFeaturedOffer, extractFeaturedOffer, featuredOfferWinSql, ownedFeaturedOfferSql,
  merchantName, merchantId, isBuyBoxWinner};
