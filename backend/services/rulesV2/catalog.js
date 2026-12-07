'use strict';

const { featuredOfferWinSql } = require('../../utils/buyBoxUtils');
const security = require('../sellerSecurity');
const { evaluate, invalid } = require('./contract');
const { byKey, catalog } = require('./sources/registry');
const { resolveDates } = require('./sourceDates');

const MAX = 10000;
const SAMPLE = 100;
const identity = 'a.Id AS catalogId, a.SellerId AS sellerId, a.AsinCode AS asin, a.Sku AS sku, s.Name AS sellerName';
const scope = `
  FROM dbo.Asins a
  JOIN dbo.Sellers s ON s.Id = a.SellerId
  WHERE s.Id IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@ids))
    AND s.IsActive = 1 AND ${security.marketplaceSql('s')} = 'amazon.in'
    AND (NULLIF(LTRIM(RTRIM(a.Marketplace)), '') IS NULL OR ${security.marketplaceSql('a')} = 'amazon.in')
    AND a.Status = 'Active' AND ISNULL(a.SellerPauseOwned, 0) = 0`;
const catalogColumns = `,
  a.Brand brand, a.Category category, a.Title title, TRY_CONVERT(float,a.CurrentPrice) currentPrice,
  TRY_CONVERT(float,a.UploadedPrice) channelPrice, TRY_CONVERT(float,a.StockLevel) stock,
  TRY_CONVERT(float,a.Rating) rating, TRY_CONVERT(float,a.ReviewCount) reviews,
  TRY_CONVERT(float,a.LQS) lqs, TRY_CONVERT(float,a.BSR) bsr, a.AvailabilityStatus availability, a.Status status,
  CASE ${featuredOfferWinSql('a', { hasMerchantId: true })}
    WHEN 1 THEN 'WON' WHEN 0 THEN 'LOST' ELSE 'UNKNOWN' END buyBox`;
const integrityError = () => Object.assign(new Error('Source evidence has an inconsistent catalog identity.'), {
  status: 503, code: 'RULES_SOURCE_INTEGRITY',
});

function summarize(rows, config, source) {
  const sample = [];
  let matched = 0, unknown = 0;
  for (const row of rows) {
    const verdict = evaluate(config.condition, row, source.fields);
    if (verdict === null) unknown++;
    if (verdict === true) {
      matched++;
      if (sample.length < SAMPLE) sample.push(row);
    }
  }
  return { evaluated: rows.length, matched, unknown, unmatched: rows.length - matched - unknown, sample, sampleLimit: SAMPLE };
}

async function preview(tx, sql, config, now = Date.now()) {
  const adapter = byKey.get(config.source);
  const dates = resolveDates(config, now);
  const request = () => tx.request().input('ids', sql.NVarChar(sql.MAX), JSON.stringify(config.sellerIds));
  const isCatalog = adapter === catalog;
  // Both reads run in the caller's serializable transaction. Check the portfolio limit
  // before asking the source to aggregate any facts or build the preview sample.
  const { recordset: rows } = await request().query(`
    SELECT TOP (${MAX + 1}) ${identity}${isCatalog ? catalogColumns : ''}
    ${scope} ORDER BY a.SellerId, a.Id;`);
  if (rows.length > MAX) throw invalid('Portfolio exceeds the 10000-row preview limit. Split the seller selection.');
  if (!isCatalog && rows.length) {
    const query = request();
    const declarations = [];
    const boundDates = config.window ? { ...dates, asOfDate: dates.endDate } : dates;
    for (const [key, value] of Object.entries(boundDates)) {
      if (key === 'maxAgeDays') {
        query.input(key, sql.Int, value);
      } else {
        // The application connection can use local time. Passing an ISO string
        // avoids a driver converting midnight UTC to yesterday's calendar date.
        query.input(key + 'Iso', sql.Char(10), value);
        declarations.push(`DECLARE @${key} date = CONVERT(date, @${key}Iso, 23);`);
      }
    }
    if (config.baselineVersionId) query.input('baselineVersionId', sql.VarChar(50), config.baselineVersionId);
    const evidence = await query.query(`${declarations.join('\n')}
;WITH eligible AS (SELECT ${identity} ${scope})\n${adapter.query}`);
    const byId = new Map(rows.map(row => [row.catalogId, row]));
    const seen = new Set();
    const fields = Object.keys(adapter.fields);
    for (const record of evidence.recordset) {
      const row = byId.get(record.catalogId);
      if (!row || seen.has(record.catalogId)) throw integrityError();
      seen.add(record.catalogId);
      for (const field of fields) row[field] = record[field] ?? null;
    }
    for (const row of rows) {
      if (!seen.has(row.catalogId)) for (const field of fields) row[field] = null;
    }
  }
  return { ...summarize(rows, config, adapter), source: isCatalog ? 'STORED_CATALOG' : adapter.key,
    liveProof: false, temporal: adapter.temporal, timeZone: 'Asia/Kolkata', ...dates };
}
module.exports = { preview, MAX, SAMPLE };
