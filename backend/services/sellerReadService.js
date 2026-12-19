'use strict';

const security = require('./sellerSecurity');
const { normalizeRoleName } = require('../utils/roleUtils');

const MANAGER_ROLES = new Set(['brand_manager', 'manager', 'operational_manager', 'admin', 'super_admin', 'developer']);
const managerRole = row => MANAGER_ROLES.has(normalizeRoleName(row.RoleName));
const SELECT_COLUMNS = `S.Id,S.Name,S.Email,S.Marketplace,S.SellerId,
 S.IsActive,S.IsPriority,S.[Plan],S.ScrapeLimit,S.CreatedAt,S.UpdatedAt,
 S.LastScrapedAt,S.LastSyncAt,S.LiveSyncEnabled,
 CASE WHEN NULLIF(S.LiveSyncClientId,'') IS NOT NULL
 AND NULLIF(S.LiveSyncClientSecret,'') IS NOT NULL THEN 1 ELSE 0 END AS LiveSyncConfigured,
 S.PoCode,S.DfCode,S.WarehouseCode`;

// Only these constant expressions can enter ORDER BY. The immutable internal
// ID is always the final ascending tie-breaker, including descending sorts.
const SORTS = Object.freeze({
  name: 'S.Name',
  marketplace: 'S.Marketplace',
  status: "CASE WHEN S.IsActive=1 THEN 'Active' ELSE 'Inactive' END",
  totalAsins: 'ISNULL(C.totalAsins,0)',
  activeAsins: 'ISNULL(C.activeAsins,0)',
  lastScraped: 'S.LastScrapedAt',
  lastSyncAt: 'COALESCE(S.LastSyncAt,S.LastScrapedAt)',
  createdAt: 'S.CreatedAt',
});

function parseReadQuery(query = {}) {
  if (!query || typeof query !== 'object' || Array.isArray(query)) {
    throw security.invalid('Invalid seller query.');
  }
  const filters = security.parseFilters(query);
  const sortBy = query.sortBy === undefined ? 'name' : query.sortBy;
  const sortOrder = query.sortOrder === undefined ? 'asc' : query.sortOrder;
  if (typeof sortBy !== 'string' || !Object.hasOwn(SORTS, sortBy)) {
    throw security.invalid('Unsupported seller sort field.');
  }
  if (sortOrder !== 'asc' && sortOrder !== 'desc') {
    throw security.invalid('Invalid seller sort direction.');
  }
  return { ...filters, sortBy, sortOrder };
}

function readAborted() {
  const error = new Error('Seller read cancelled.');
  error.code = 'SELLER_READ_ABORTED';
  return error;
}

// Browser cancellation should also release an in-flight SQL request. Attach to
// the response close event (request close also occurs for normal GET requests).
// Every handler disposes these listeners after its final read or error.
function createReadSession(req, res) {
  let aborted = Boolean(req?.aborted || res?.destroyed);
  const active = new Set();
  const cancel = () => {
    aborted = true;
    for (const request of active) {
      try { request.cancel(); } catch { /* Already completed. */ }
    }
  };
  const onClose = () => { if (!res.writableEnded) cancel(); };
  req?.once?.('aborted', cancel);
  res?.once?.('close', onClose);
  return {
    get aborted() { return aborted; },
    async query(request, text) {
      if (aborted) throw readAborted();
      active.add(request);
      try {
        const result = await request.query(text);
        if (aborted) throw readAborted();
        return result;
      } catch (error) {
        if (aborted) throw readAborted();
        throw error;
      } finally {
        active.delete(request);
      }
    },
    dispose() {
      req?.removeListener?.('aborted', cancel);
      res?.removeListener?.('close', onClose);
    },
  };
}

function bindRead(pool, sql, user, filters) {
  const request = pool.request();
  const where = security.bindScope(request, sql, user, filters);
  return { request, where };
}

function mapManagers(rows, user) {
  const managers = new Map();
  for (const row of rows.filter(managerRole)) {
    if (!managers.has(row.SellerId)) managers.set(row.SellerId, []);
    const sellerManagers = managers.get(row.SellerId);
    if (sellerManagers.some(manager => manager._id === row.Id)) continue;
    const manager = { _id: row.Id, firstName: row.FirstName, lastName: row.LastName, isActive: !!row.IsActive };
    if (security.contactAllowed(user)) manager.email = row.Email;
    sellerManagers.push(manager);
  }
  return managers;
}

async function getSellers({ pool, sql, user, filters, session }) {
  const { request, where } = bindRead(pool, sql, user, filters);
  request.input('requestedPage', sql.Int, filters.page).input('pageSize', sql.Int, filters.limit);
  const inventorySort = filters.sortBy === 'totalAsins' || filters.sortBy === 'activeAsins';
  const expression = SORTS[filters.sortBy];
  const nullsLast = ['lastScraped', 'lastSyncAt', 'createdAt'].includes(filters.sortBy)
    ? `CASE WHEN ${expression} IS NULL THEN 1 ELSE 0 END,` : '';
  const order = `${nullsLast}${expression} ${filters.sortOrder === 'desc' ? 'DESC' : 'ASC'},S.Id ASC`;
  const countAsins = source => `
    SELECT A.SellerId,COUNT_BIG(*) AS totalAsins,
      COUNT_BIG(CASE WHEN A.Status IN ('Active','Scraping') THEN 1 END) AS activeAsins
    INTO #SellerReadCounts
    FROM dbo.Asins A JOIN ${source} P ON P.Id=A.SellerId
    GROUP BY A.SellerId;
    CREATE UNIQUE CLUSTERED INDEX IX_SellerReadCounts ON #SellerReadCounts(SellerId);`;

  // Materialize the narrow, authorized population once. Count and pagination
  // use that same population; manager joins cannot multiply sellers or ASINs.
  // Ordinary sorts count ASINs only for the requested page. Inventory sorting
  // necessarily aggregates the whole filtered population before pagination.
  const result = await session.query(request, `
    SET NOCOUNT ON;
    SELECT S.Id,S.Name,${security.marketplaceSql()} AS Marketplace,
      S.IsActive,S.LastScrapedAt,S.LastSyncAt,S.CreatedAt
    INTO #SellerReadScope FROM dbo.Sellers S ${where};
    CREATE UNIQUE CLUSTERED INDEX IX_SellerReadScope ON #SellerReadScope(Id);
    DECLARE @total bigint=(SELECT COUNT_BIG(*) FROM #SellerReadScope);
    DECLARE @pages int=CONVERT(int,CEILING(@total*1.0/@pageSize));
    DECLARE @page int=CASE WHEN @pages=0 THEN 1 WHEN @requestedPage>@pages THEN @pages ELSE @requestedPage END;
    DECLARE @offset int=(@page-1)*@pageSize;
    ${inventorySort ? countAsins('#SellerReadScope') : ''}
    SELECT S.Id,ROW_NUMBER() OVER(ORDER BY ${order}) AS PageOrder
    INTO #SellerReadPage FROM #SellerReadScope S
    ${inventorySort ? 'LEFT JOIN #SellerReadCounts C ON C.SellerId=S.Id' : ''}
    ORDER BY ${order} OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY;
    CREATE UNIQUE CLUSTERED INDEX IX_SellerReadPage ON #SellerReadPage(Id);
    ${inventorySort ? '' : countAsins('#SellerReadPage')}
    SELECT @total AS total,@page AS page,@pages AS totalPages,@pageSize AS limit;
    SELECT ${SELECT_COLUMNS},ISNULL(C.totalAsins,0) AS totalAsins,ISNULL(C.activeAsins,0) AS activeAsins
    FROM #SellerReadPage P JOIN dbo.Sellers S ON S.Id=P.Id
    LEFT JOIN #SellerReadCounts C ON C.SellerId=S.Id ORDER BY P.PageOrder;
    SELECT U.Id,U.FirstName,U.LastName,U.Email,U.IsActive,R.Name AS RoleName,US.SellerId
    FROM #SellerReadPage P JOIN dbo.UserSellers US ON US.SellerId=P.Id
    JOIN dbo.Users U ON U.Id=US.UserId LEFT JOIN dbo.Roles R ON R.Id=U.RoleId
    ORDER BY US.SellerId,U.FirstName,U.LastName,U.Id;
    DROP TABLE #SellerReadCounts;
    DROP TABLE #SellerReadPage;
    DROP TABLE #SellerReadScope;
  `);
  const [pageRows, sellerRows, managerRows] = result.recordsets;
  const managers = mapManagers(managerRows, user);
  const page = pageRows[0];
  return {
    sellers: sellerRows.map(row => ({
      ...security.publicSeller(row, user),
      totalAsins: Number(row.totalAsins), activeAsins: Number(row.activeAsins),
      managers: managers.get(row.Id) || [],
    })),
    pagination: {
      page: Number(page.page), limit: Number(page.limit), total: Number(page.total), totalPages: Number(page.totalPages),
      sortBy: filters.sortBy, sortOrder: filters.sortOrder,
    },
  };
}

async function getStats({ pool, sql, user, filters, session }) {
  const { request, where } = bindRead(pool, sql, user, filters);
  // One database business-clock reading and one aggregate population supply
  // both the KPI strip and Landscape. Page/limit/sort do not affect totals.
  const result = await session.query(request, `
    SET NOCOUNT ON;
    DECLARE @asOf datetime2=dbo.GetEnvDate();
    SELECT S.Id,ISNULL(S.IsActive,0) AS IsActive,
      COALESCE(NULLIF(${security.marketplaceSql()},''),'unknown') AS Marketplace,
      CASE WHEN S.LastScrapedAt IS NULL THEN 'neverSynced'
        WHEN S.LastScrapedAt>@asOf THEN 'futureDated'
        WHEN S.LastScrapedAt>=DATEADD(hour,-24,@asOf) THEN 'within24Hours'
        WHEN S.LastScrapedAt>=DATEADD(day,-7,@asOf) THEN 'oneToSevenDays'
        ELSE 'olderThanSevenDays' END AS Freshness
    INTO #SellerAggregateScope FROM dbo.Sellers S ${where};
    CREATE UNIQUE CLUSTERED INDEX IX_SellerAggregateScope ON #SellerAggregateScope(Id);
    SELECT A.SellerId,COUNT_BIG(*) AS totalAsins,
      COUNT_BIG(CASE WHEN A.Status IN ('Active','Scraping') THEN 1 END) AS activeAsins
    INTO #SellerAggregateCounts
    FROM dbo.Asins A JOIN #SellerAggregateScope S ON S.Id=A.SellerId GROUP BY A.SellerId;
    CREATE UNIQUE CLUSTERED INDEX IX_SellerAggregateCounts ON #SellerAggregateCounts(SellerId);
    SELECT COUNT_BIG(*) AS totalStores,
      COUNT_BIG(CASE WHEN S.IsActive=1 THEN 1 END) AS activeStores,
      COUNT_BIG(CASE WHEN S.IsActive=0 THEN 1 END) AS pausedStores,
      COUNT(DISTINCT CASE WHEN S.Marketplace<>'unknown' THEN S.Marketplace END) AS marketplaces,
      COUNT_BIG(CASE WHEN S.Freshness='within24Hours' THEN 1 END) AS activeToday,
      ISNULL(SUM(C.totalAsins),0) AS totalAsins,ISNULL(SUM(C.activeAsins),0) AS activeAsins,
      CONVERT(varchar(33),@asOf,126) AS asOf
    FROM #SellerAggregateScope S LEFT JOIN #SellerAggregateCounts C ON C.SellerId=S.Id;
    SELECT S.Marketplace AS marketplace,COUNT_BIG(*) AS stores,
      COUNT_BIG(CASE WHEN S.IsActive=1 THEN 1 END) AS activeStores,
      COUNT_BIG(CASE WHEN S.IsActive=0 THEN 1 END) AS pausedStores,
      ISNULL(SUM(C.totalAsins),0) AS totalAsins,ISNULL(SUM(C.activeAsins),0) AS activeAsins
    FROM #SellerAggregateScope S LEFT JOIN #SellerAggregateCounts C ON C.SellerId=S.Id
    GROUP BY S.Marketplace ORDER BY stores DESC,S.Marketplace ASC;
    SELECT COUNT_BIG(CASE WHEN Freshness='within24Hours' THEN 1 END) AS within24Hours,
      COUNT_BIG(CASE WHEN Freshness='oneToSevenDays' THEN 1 END) AS oneToSevenDays,
      COUNT_BIG(CASE WHEN Freshness='olderThanSevenDays' THEN 1 END) AS olderThanSevenDays,
      COUNT_BIG(CASE WHEN Freshness='neverSynced' THEN 1 END) AS neverSynced,
      COUNT_BIG(CASE WHEN Freshness='futureDated' THEN 1 END) AS futureDated
    FROM #SellerAggregateScope;
    DROP TABLE #SellerAggregateCounts;
    DROP TABLE #SellerAggregateScope;
  `);
  const [totals, markets, freshness] = result.recordsets;
  const numeric = (row, keys) => Object.fromEntries(keys.map(key => [key, Number(row[key] ?? 0)]));
  return {
    ...numeric(totals[0], ['totalStores', 'activeStores', 'pausedStores', 'marketplaces', 'activeToday', 'totalAsins', 'activeAsins']),
    asOf: totals[0].asOf,
    marketplaceBreakdown: markets.map(row => ({
      marketplace: row.marketplace,
      ...numeric(row, ['stores', 'activeStores', 'pausedStores', 'totalAsins', 'activeAsins']),
    })),
    freshness: numeric(freshness[0], ['within24Hours', 'oneToSevenDays', 'olderThanSevenDays', 'neverSynced', 'futureDated']),
  };
}

module.exports = { SELECT_COLUMNS, managerRole, parseReadQuery, createReadSession, getSellers, getStats };
