'use strict';

const { bindPortfolioScope, latestSnapshotSql, sellerScopeSql } = require('./dailyInventoryPortfolioScope');

const PAGE_SIZE = 25;
const invalid = message => Object.assign(new Error(message), { status: 400 });

async function queryPortfolioItems(tx, sql, { asOfDate, search, page = 1, profile }) {
  if (typeof search !== 'string' || /[\u0000-\u001f\u007f]/.test(search)) {
    throw invalid('Enter an ASIN or seller SKU.');
  }
  const term = search.trim();
  if (term.length < 2 || term.length > 255) throw invalid('Enter between 2 and 255 characters.');
  if (!['string', 'number'].includes(typeof page) || !/^[1-9]\d{0,7}$/.test(String(page))) {
    throw invalid('Choose a valid inventory results page.');
  }
  const pageNumber = Number(page);
  const request = bindPortfolioScope(tx, sql, profile)
    .input('day', sql.VarChar(10), asOfDate)
    .input('search', sql.NVarChar(255), term)
    .input('skip', sql.BigInt, (pageNumber - 1) * PAGE_SIZE)
    .input('take', sql.Int, PAGE_SIZE);

  // The count is returned for empty and out-of-range pages as well. Each seller contributes just one report.
  const result = await request.query(`
    WITH matches AS (
      SELECT s.Id sellerId, s.Name sellerName, CONVERT(char(10),published.ReportDate,23) reportDate,
        published.Revision revision, r.RowNumber rowNumber, r.Asin asin, r.Sku sku,
        r.BrandQuantity brandQuantity, r.VcQuantity vcQuantity, r.MatchStatus matchStatus
      FROM dbo.Sellers s
      ${latestSnapshotSql}
      JOIN dbo.DailyInventoryRows r ON r.SnapshotId=published.Id
      WHERE ${sellerScopeSql}
        AND (CHARINDEX(@search,r.Asin COLLATE Latin1_General_100_CI_AS)>0
          OR CHARINDEX(@search,r.Sku COLLATE Latin1_General_100_CI_AS)>0)
    )
    SELECT totals.total, hits.* FROM (SELECT COUNT_BIG(*) total FROM matches) totals
    OUTER APPLY (
      SELECT * FROM matches ORDER BY sellerName,sellerId,asin,sku,rowNumber
      OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY
    ) hits
    ORDER BY hits.sellerName,hits.sellerId,hits.asin,hits.sku,hits.rowNumber;`);
  const records = result.recordset;
  const items = records.filter(row => row.sellerId != null).map(row => ({
    sellerId: row.sellerId, sellerName: row.sellerName, reportDate: row.reportDate,
    revision: row.revision, asin: row.asin, sku: row.sku, brandQuantity: row.brandQuantity,
    vcQuantity: row.vcQuantity, matchStatus: row.matchStatus,
  }));
  return { asOfDate, page: pageNumber, pageSize: PAGE_SIZE, total: Number(records[0].total), items };
}

module.exports = { queryPortfolioItems };
