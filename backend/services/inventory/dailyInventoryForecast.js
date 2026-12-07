'use strict';

const HISTORY_DAYS = 28;
const DAY_MS = 86400000;

function utcDate(iso) {
  return new Date(iso + 'T00:00:00.000Z');
}
function shiftDate(date, offset) {
  const result = new Date(date.getTime() + offset * DAY_MS);
  if (!Number.isFinite(result.getTime()) || result.getUTCFullYear() > 9999) return null;
  return result.toISOString().slice(0, 10);
}

function projectInventory(rows, histories, reportDate) {
  const byAsin = new Map(histories.map(history => [history.asin, history]));
  const itemCounts = new Map();
  for (const { asin } of rows) itemCounts.set(asin, (itemCounts.get(asin) || 0) + 1);
  const date = utcDate(reportDate);
  return rows.map(row => {
    const history = byAsin.get(row.asin);
    const daysObserved = Number(history?.daysObserved || 0);
    const base = { daysObserved, historyDays: HISTORY_DAYS };
    let status;
    if (row.matchStatus === 'IDENTITY_CONFLICT') status = 'IDENTITY_CONFLICT';
    else if (itemCounts.get(row.asin) > 1 || (history && (Number(history.skuCount) !== 1 ||
      row.sku !== String(history.catalogSku || '').trim()))) status = 'AMBIGUOUS_ITEM';
    else if (!history || daysObserved !== HISTORY_DAYS || history.units == null ||
      !Number.isSafeInteger(Number(history.units)) || Number(history.units) < 0) status = 'INSUFFICIENT_HISTORY';
    else if (Number(history.units) === 0) status = 'NO_DEMAND';
    else status = 'READY';
    const forecast = { ...base, status };
    if (status === 'READY' || status === 'NO_DEMAND') {
      const rate = Number(history.units) / HISTORY_DAYS;
      forecast.unitsPerDay = rate;
      forecast.demand7d = rate * 7;
      for (const [source, stock] of [['brand', row.brandQuantity], ['vc', row.vcQuantity]]) {
        const cover = rate > 0 && stock != null ? stock / rate : null;
        forecast[source + 'DaysCover'] = cover;
        forecast[source + 'StockoutDate'] = cover === null ? null : shiftDate(date, Math.ceil(cover));
      }
    }
    return { ...row, forecast };
  });
}

async function withDemandForecast(db, sql, sellerId, reportDate, rows) {
  if (!rows.length) return [];
  const { buildOwnerBatch } = require('../dashboardFinancialRead');
  const owner = buildOwnerBatch({ sellerIds: [sellerId], unrestricted: false, empty: false, isGlobal: false });
  const date = utcDate(reportDate);
  const result = await db.request()
    .input('dashSeller_0', sql.VarChar(50), sellerId)
    .input('prevStart', sql.Date, utcDate(shiftDate(date, -HISTORY_DAYS)))
    .input('endDate', sql.Date, utcDate(shiftDate(date, -1)))
    .query(owner + `
      WITH daily AS (
        SELECT UPPER(LTRIM(RTRIM(Asin))) AS asin, [Date],
          CASE WHEN COUNT_BIG(*) = 1 AND MIN(OrderedUnits) >= 0
               THEN MIN(CONVERT(bigint, OrderedUnits)) END AS units
        FROM #DashGms WHERE SellerId=@dashSeller_0 GROUP BY UPPER(LTRIM(RTRIM(Asin))), [Date]
      ), history AS (
        SELECT asin, COUNT(units) AS daysObserved, SUM(units) AS units FROM daily GROUP BY asin
      ), catalog AS (
        SELECT UPPER(LTRIM(RTRIM(a.AsinCode))) AS asin,
          CASE WHEN COUNT_BIG(*)=COUNT_BIG(NULLIF(LTRIM(RTRIM(a.Sku)), ''))
               THEN COUNT(DISTINCT LTRIM(RTRIM(a.Sku)) COLLATE Latin1_General_100_BIN2) ELSE 0 END AS skuCount,
          MIN(LTRIM(RTRIM(a.Sku))) AS catalogSku
        FROM dbo.Asins a WHERE a.SellerId=@dashSeller_0 GROUP BY UPPER(LTRIM(RTRIM(a.AsinCode)))
      )
      SELECT h.asin,h.daysObserved,h.units,c.skuCount,c.catalogSku FROM history h JOIN catalog c ON c.asin=h.asin;
      DROP TABLE #DashGms;`);
  return projectInventory(rows, result.recordset, reportDate);
}
module.exports = { withDemandForecast, projectInventory, HISTORY_DAYS };
