'use strict';

const { resolveSellerScope } = require('../../utils/sellerScope');
const sellerSecurity = require('../sellerSecurity');

function portfolioMarketAllowed(profile) {
  const markets = sellerSecurity.marketScope(profile);
  return !markets || markets.includes('amazon.in');
}

function bindPortfolioScope(db, sql, profile) {
  const scope = resolveSellerScope(profile);
  return db.request()
    .input('portfolioGlobal', sql.Bit, scope.unrestricted)
    .input('portfolioSellers', sql.NVarChar(sql.MAX), JSON.stringify(scope.allowed))
    .input('portfolioMarket', sql.Bit, portfolioMarketAllowed(profile));
}

// Both portfolio reads use the same seller alias, access predicate and publication cutoff.
const sellerScopeSql = `@portfolioMarket=1 AND s.IsActive=1
  AND ${sellerSecurity.marketplaceSql('s')}='amazon.in'
  AND (@portfolioGlobal=1 OR EXISTS (
    SELECT 1 FROM OPENJSON(@portfolioSellers) authorized
    WHERE authorized.value COLLATE DATABASE_DEFAULT=s.Id
  ))`;

const latestSnapshotSql = `OUTER APPLY (
  SELECT TOP (1) d.Id,d.ReportDate,d.Revision,d.SummaryJson
  FROM dbo.DailyInventorySnapshots d
  WHERE d.SellerId=s.Id AND d.ReportDate<=CONVERT(date,@day,23)
  ORDER BY d.ReportDate DESC,d.Revision DESC
) published`;

module.exports = { bindPortfolioScope, sellerScopeSql, latestSnapshotSql, portfolioMarketAllowed };
