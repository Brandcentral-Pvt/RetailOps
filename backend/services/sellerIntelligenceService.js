'use strict';

const security = require('./sellerSecurity');
const { explicitSeller, strictScope, resolveContext, AdsScopeError } = require('./adsCanonicalScope');
const { validateWindow } = require('./adsCanonicalMetrics');
const { buildOwnerBatch } = require('./dashboardFinancialRead');
const { metricProjection, exactSum, change, rounded } = require('./dashboardFinancialMetrics');
const adsMetrics = require('./dashboardAdsMetrics');
const { POLICY, feed, shapeTasks, shapeSeller } = require('./dashboardOperationalRules');
const { admission, queryWithDeadline } = require('./dashboardReadBudget');

const GRANTS = Object.freeze({ gms: 'gms_tracker_view', ads: 'adsreport_view', targets: 'targets_view', catalog: 'asinmanager_view', tasks: 'tasks_view' });
const GMS_FIELDS = Object.freeze({ orderedRevenue: 'Revenue', orderedUnits: 'Units', shippedRevenue: 'ShippedRevenue', customerReturns: 'Returns' });
const ADS_FIELDS = Object.freeze({ spend: 'AdSpend', adSales: 'AdSales', totalSales: 'TotalSales', organicSales: 'OrganicSales', orders: 'Orders', impressions: 'Impressions', clicks: 'Clicks', conversions: 'Conversions', units: 'TotalUnits' });
const TARGET_LIMIT = 5;
const day = (value, offset) => new Date(Date.parse(value + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
const abortError = () => Object.assign(new Error('Seller intelligence read cancelled.'), { code: 'ECANCEL' });
const section = (status, data = null, message = null) => ({ status, data, message });
const denied = () => section('restricted', null, 'Your account does not have access to this source.');
const count = value => {
  const n = Number(value ?? 0);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid seller intelligence count.');
  return n;
};
const percent = (n, d) => d > 0 ? rounded(n / d * 100) : null;
const permissionsFor = user => Object.fromEntries(Object.entries(GRANTS).map(([key, grant]) => [key, security.has(user, grant)]));

function parseQuery(query = {}, today) {
  if (!query || typeof query !== 'object' || Array.isArray(query)) throw security.invalid('Invalid seller intelligence query.');
  if (Object.keys(query).some(key => !['startDate', 'endDate', 'targetPage'].includes(key))) throw security.invalid('Unsupported seller intelligence filter.');
  const supplied = query.startDate !== undefined || query.endDate !== undefined;
  const period = supplied ? validateWindow(query.startDate, query.endDate) : validateWindow(day(today, -30), day(today, -1));
  const targetPage = query.targetPage === undefined ? 1 : Number(query.targetPage);
  if ((query.targetPage !== undefined && (typeof query.targetPage !== 'string' || !/^\d+$/.test(query.targetPage))) || !Number.isSafeInteger(targetPage) || targetPage < 1 || targetPage > 1000000) throw security.invalid('Invalid target page.');
  return { period, comparisonPeriod: { startDate: day(period.startDate, -period.days), endDate: day(period.startDate, -1), days: period.days }, targetPage };
}

// All nested readers, including the canonical access-profile resolver, use the
// same deadline/cancellation wrapper. It never races SQL and releases a slot
// early: queryWithDeadline waits for the driver to finish cancellation.
function boundedPool(pool, signal) {
  return { request() {
    if (signal?.aborted) throw abortError();
    const request = pool.request(), original = request.query.bind(request);
    request.query = text => queryWithDeadline({ query: original, cancel: () => request.cancel?.() }, text, signal, 25000);
    return request;
  } };
}
const run = (work, signal) => admission.run(work, signal);
async function freshActor(pool, sql, supplied, signal) {
  const id = supplied?.Id || supplied?.id || supplied?._id;
  if (typeof id !== 'string' || !id || id.length > 50) throw new AdsScopeError('authentication_required', 'Authentication is required.', 401);
  return run(async () => {
    const row = (await pool.request().input('actorId', sql.VarChar(50), id).query(`
      SELECT U.Id,U.RoleId,U.IsActive,U.ExtraPermissions,U.ExcludedPermissions,
        U.ForcePasswordReset,U.PasswordExpiresAt,U.IsFirstLogin,U.SetupCompletedAt,
        R.Name AS RoleName,R.DisplayName AS RoleDisplayName,R.IsActive AS RoleActive
      FROM dbo.Users U LEFT JOIN dbo.Roles R ON R.Id=U.RoleId WHERE U.Id=@actorId;
    `)).recordset[0];
    if (!row?.IsActive || !row.RoleActive || row.ForcePasswordReset || (row.IsFirstLogin && !row.SetupCompletedAt) || (row.PasswordExpiresAt && new Date(row.PasswordExpiresAt) <= new Date())) throw new AdsScopeError('seller_access_changed', 'Account access changed. Refresh your session.', 403);
    const profile = await require('./accessProfileService').resolveAccessProfile(row, pool);
    const current = { Id: row.Id, ...profile };
    if (!security.has(current, 'seller_view')) throw security.deny('Seller access is required.');
    return current;
  }, signal);
}
const accessKey = user => JSON.stringify({ id: user.Id, role: user.role?.name || user.role?.Name, permissions: [...user.permissions].sort(), sellers: [...user.assignedSellers].sort() });

function bindScope(pool, sql, scope, startDate, endDate) {
  const request = pool.request().input('prevStart', sql.VarChar(10), startDate).input('endDate', sql.VarChar(10), endDate);
  scope.sellerIds.forEach((id, i) => request.input('dashSeller_' + i, sql.VarChar(50), id));
  return request;
}
const gmsDailySql = `
  SELECT CONVERT(char(10),g.Date,23) AS [Date],
    ${metricProjection('g.OrderedRevenue', 'Revenue')},${metricProjection('g.OrderedUnits', 'Units', { scale: 0 })},
    ${metricProjection('g.ShippedRevenue', 'ShippedRevenue')},${metricProjection('g.CustomerReturns', 'Returns', { scale: 0 })}
  FROM #DashGms g GROUP BY g.Date ORDER BY g.Date;
  DROP TABLE #DashGms;
`;
function gmsTotals(rows) {
  return Object.fromEntries(Object.entries(GMS_FIELDS).map(([key, column]) => [key, exactSum(rows, column, ['orderedUnits', 'customerReturns'].includes(key) ? 0 : 2)]));
}
const coverage = (rows, expectedDays) => ({ observedDays: rows.length, expectedDays, complete: rows.length === expectedDays });
function series(period, rows, mapper) {
  const indexed = new Map(rows.map(row => [row.Date, row]));
  return Array.from({ length: period.days }, (_, i) => {
    const date = day(period.startDate, i);
    return { date, ...mapper(indexed.get(date)) };
  });
}
function shapeGms(rows, freshnessRow, period, comparisonPeriod, today) {
  const currentRows = rows.filter(row => row.Date >= period.startDate && row.Date <= period.endDate);
  const previousRows = rows.filter(row => row.Date >= comparisonPeriod.startDate && row.Date <= comparisonPeriod.endDate);
  const totals = gmsTotals(currentRows), previous = gmsTotals(previousRows);
  const currentCoverage = coverage(currentRows, period.days), previousCoverage = coverage(previousRows, period.days);
  const comparable = currentCoverage.complete && previousCoverage.complete;
  const status = !currentRows.length ? 'empty' : !currentCoverage.complete || Object.values(totals).some(value => value == null) ? 'partial' : 'ready';
  return section(status, {
    currency: 'INR', totals, previous,
    changePct: Object.fromEntries(Object.keys(GMS_FIELDS).map(key => [key, rounded(change(totals[key], previous[key], comparable))])),
    coverage: { current: currentCoverage, previous: previousCoverage },
    trend: series(period, currentRows, row => ({ orderedRevenue: row ? exactSum([row], 'Revenue') : null, orderedUnits: row ? exactSum([row], 'Units', 0) : null })),
    freshness: feed(freshnessRow, today),
    definition: 'Net ordered revenue and units from scoped GMS observations. Missing dates are unknown, not zero.'
  }, status === 'partial' ? 'The selected period has missing dates or unpopulated metrics.' : status === 'empty' ? 'No GMS observations were found for this period.' : null);
}
async function readGms(args) {
  const { pool, sql, scope, period, comparisonPeriod, today } = args;
  const request = bindScope(pool, sql, scope, comparisonPeriod.startDate, period.endDate);
  // Two bounded windows avoid scanning every intervening year when a user
  // selects an old financial period but current operational freshness is needed.
  const financial = await request.query(buildOwnerBatch(scope) + gmsDailySql);
  const freshRequest = bindScope(pool, sql, scope, day(today, -POLICY.historyDays), today).input('today', sql.VarChar(10), today);
  const fresh = await freshRequest.query(buildOwnerBatch(scope) + `
    SELECT CONVERT(char(10),MAX(g.Date),23) AS LatestDate,
      COUNT(DISTINCT CASE WHEN g.Date>=DATEADD(day,-${POLICY.reportDays},CONVERT(date,@today,23)) AND g.Date<CONVERT(date,@today,23) THEN g.Date END) AS ObservedDays
    FROM #DashGms g WHERE g.OrderedRevenue IS NOT NULL;
    DROP TABLE #DashGms;
  `);
  if (!financial.recordset || !fresh.recordset?.[0]) throw new Error('Unexpected GMS intelligence results.');
  return shapeGms(financial.recordset, fresh.recordset[0], period, comparisonPeriod, today);
}

const adsNames = values => Object.fromEntries(Object.entries(ADS_FIELDS).map(([key, column]) => [key, values[column]]));
function targetAmount(value) {
  const exact = value == null ? null : String(value);
  let numeric = null;
  try { numeric = exactSum([{ value: exact }], 'value'); } catch { /* Preserve text, never calculate using rounded unsafe cents. */ }
  return { exact, numeric };
}
function targetContext(goalType, context) {
  // GMS amounts use the persisted GMS INR contract. Advertising budgets follow
  // the same configured context as the canonical Ads budget workspace. A plan
  // without a verified context has no known currency, never an INR fallback.
  if (goalType === 'GMS') return { unit: 'money', currency: 'INR', marketplace: null };
  return { unit: goalType === 'ACOS' ? 'percent' : 'money', currency: goalType === 'ACOS' ? null : context?.currency || null, marketplace: context?.marketplace || null };
}
function shapeAds(rows, freshnessRow, period, comparisonPeriod, today, context) {
  const currentRows = rows.filter(row => row.Date >= period.startDate && row.Date <= period.endDate);
  const previousRows = rows.filter(row => row.Date >= comparisonPeriod.startDate && row.Date <= comparisonPeriod.endDate);
  const current = adsMetrics.summarize(currentRows), previous = adsMetrics.summarize(previousRows);
  const currentCoverage = coverage(currentRows, period.days), previousCoverage = coverage(previousRows, period.days);
  const comparison = adsMetrics.periodComparison(current, previous, period.days, currentRows.length, previousRows.length);
  const status = !current.rowCount ? 'empty' : !currentCoverage.complete || ['AdSpend', 'AdSales', 'TotalSales'].some(key => current.coverage[key].status !== 'complete') ? 'partial' : 'ready';
  return section(status, {
    currency: context.currency, marketplace: context.marketplace, totals: adsNames(current.totals), exactTotals: adsNames(current.exactTotals), ratios: current.ratios,
    previous: { totals: adsNames(previous.totals), ratios: previous.ratios }, changePct: adsNames(comparison.metrics),
    metricCoverage: adsNames(current.coverage), ratioCoverage: current.ratioCoverage,
    coverage: { current: currentCoverage, previous: previousCoverage },
    trend: series(period, currentRows, row => {
      const values = adsMetrics.summarize(row ? [row] : []).totals;
      return { spend: values.AdSpend, adSales: values.AdSales, totalSales: values.TotalSales };
    }),
    freshness: feed(freshnessRow, today),
    definitions: { acos: 'Ad spend / attributed ad sales × 100', tacos: 'Ad spend / canonical total sales × 100', roas: 'Attributed ad sales / ad spend', population: 'Daily canonical Ads facts in the seller configured marketplace and currency; ratios require matching metric populations.' }
  }, status === 'partial' ? 'The selected period has missing dates or incomplete metric coverage.' : status === 'empty' ? 'No Ads observations were found for this period.' : null);
}
async function readAds({ pool, sql, id, context, period, comparisonPeriod, today }) {
  const request = pool.request().input('sellerId', sql.VarChar(50), id).input('marketplace', sql.NVarChar(50), context.marketplace)
    .input('currency', sql.Char(3), context.currency).input('prevStart', sql.VarChar(10), comparisonPeriod.startDate)
    .input('endDate', sql.VarChar(10), period.endDate).input('today', sql.VarChar(10), today).input('freshStart', sql.VarChar(10), day(today, -POLICY.historyDays));
  const predicate = "AP.SellerId=@sellerId AND AP.Marketplace=@marketplace AND AP.Currency=@currency AND AP.ReportType='daily'";
  const result = await request.query(`
    SELECT CONVERT(char(10),AP.Date,23) AS [Date],${adsMetrics.projection('AP')}
    FROM dbo.AdsProductDailyFacts AP WHERE ${predicate} AND AP.Date>=@prevStart AND AP.Date<DATEADD(day,1,CONVERT(date,@endDate,23)) GROUP BY AP.Date ORDER BY AP.Date;
    SELECT CONVERT(char(10),MAX(AP.Date),23) AS LatestDate,
      COUNT(DISTINCT CASE WHEN AP.Date>=DATEADD(day,-${POLICY.reportDays},CONVERT(date,@today,23)) AND AP.Date<CONVERT(date,@today,23) THEN AP.Date END) AS ObservedDays
    FROM dbo.AdsProductDailyFacts AP WHERE ${predicate} AND AP.Date>=@freshStart AND AP.Date<DATEADD(day,1,CONVERT(date,@today,23)) AND (AP.AdSpend IS NOT NULL OR AP.AdSales IS NOT NULL);
  `);
  if (result.recordsets?.length !== 2) throw new Error('Unexpected Ads intelligence results.');
  return shapeAds(result.recordsets[0], result.recordsets[1][0], period, comparisonPeriod, today, context);
}

async function readCatalog({ pool, sql, id, asOf }) {
  const result = await pool.request().input('sellerId', sql.VarChar(50), id).input('asOf', sql.VarChar(33), asOf).query(`
    DECLARE @now datetime2=CONVERT(datetime2,@asOf,126);
    ;WITH Catalog AS (
      SELECT A.Status,A.LastScrapedAt,
        CASE WHEN V.Availability LIKE '%unavailable%' OR V.Availability LIKE '%out of stock%' OR V.Availability LIKE '%outofstock%' OR V.Availability LIKE '%out_of_stock%' OR V.Availability LIKE '%sold out%' OR V.Availability LIKE '%notify me%' OR V.Availability IN ('available_date','not available','not in stock') THEN 'OOS'
        WHEN V.Availability IN ('in stock','instock','in_stock','available','add to bag','add to cart') OR (V.Availability LIKE 'only %' AND V.Availability LIKE '%left in stock%') THEN 'AVAILABLE' ELSE 'UNKNOWN' END AS Stock
      FROM dbo.Asins A CROSS APPLY(VALUES(LOWER(LTRIM(RTRIM(COALESCE(A.AvailabilityStatus,'')))))) V(Availability)
      WHERE A.SellerId=@sellerId
    )
    SELECT COUNT_BIG(*) AS CatalogRows,
      COUNT_BIG(CASE WHEN Status IN ('Active','Scraping') THEN 1 END) AS ActiveRows,
      COUNT_BIG(CASE WHEN Status IN ('Active','Scraping') AND Stock<>'UNKNOWN' THEN 1 END) AS KnownStock,
      COUNT_BIG(CASE WHEN Status IN ('Active','Scraping') AND Stock='OOS' THEN 1 END) AS OosRows,
      COUNT_BIG(CASE WHEN Status IN ('Active','Scraping') AND LastScrapedAt<=@now THEN 1 END) AS ScrapeObserved,
      COUNT_BIG(CASE WHEN Status IN ('Active','Scraping') AND LastScrapedAt BETWEEN DATEADD(hour,-${POLICY.staleHours},@now) AND @now THEN 1 END) AS FreshRows,
      COUNT_BIG(CASE WHEN Status IN ('Active','Scraping') AND LastScrapedAt<DATEADD(hour,-${POLICY.staleHours},@now) THEN 1 END) AS StaleRows,
      CONVERT(varchar(23),MAX(CASE WHEN Status IN ('Active','Scraping') AND LastScrapedAt<=@now THEN LastScrapedAt END),126) AS LastScrapedAt
    FROM Catalog;
  `);
  const row = result.recordset[0];
  if (!row) throw new Error('Catalog snapshot unavailable.');
  const totalRows = count(row.CatalogRows), activeRows = count(row.ActiveRows), knownStockRows = count(row.KnownStock), outOfStockRows = count(row.OosRows), refreshObservedRows = count(row.ScrapeObserved);
  const data = { totalRows, activeRows, inactiveRows: totalRows - activeRows, knownStockRows, outOfStockRows, unknownStockRows: activeRows - knownStockRows,
    outOfStockPct: percent(outOfStockRows, knownStockRows), refreshObservedRows, freshRows: count(row.FreshRows), staleRows: count(row.StaleRows), unknownRefreshRows: activeRows - refreshObservedRows, lastScrapedAt: row.LastScrapedAt || null };
  return section(!totalRows ? 'empty' : data.unknownStockRows || data.unknownRefreshRows ? 'partial' : 'ready', data,
    'Last reported availability of catalog rows, not current stock quantities. Freshness uses a 48-hour window.');
}

async function readTasks({ pool, sql, id, asOf, today }) {
  const result = await pool.request().input('sellerId', sql.VarChar(50), id).input('asOf', sql.VarChar(33), asOf).input('lookback', sql.VarChar(10), day(today, -30)).query(`
    DECLARE @now datetime2=CONVERT(datetime2,@asOf,126);
    SELECT COUNT_BIG(*) AS Total,
      COUNT_BIG(CASE WHEN UPPER(Status) NOT IN ('APPROVED','COMPLETED','CANCELLED') THEN 1 END) AS OpenTasks,
      COUNT_BIG(CASE WHEN UPPER(Status) NOT IN ('APPROVED','COMPLETED','CANCELLED') AND DueDate<@now THEN 1 END) AS Overdue,
      COUNT_BIG(CASE WHEN UPPER(Status) NOT IN ('APPROVED','COMPLETED','CANCELLED') AND UPPER(SLAStatus)='BREACHED' THEN 1 END) AS SlaBreached,
      COUNT_BIG(CASE WHEN UPPER(Status) IN ('APPROVED','COMPLETED') AND CompletedAt>=@lookback AND CompletedAt<=@now THEN 1 END) AS Completed30d,
      COUNT_BIG(CASE WHEN UPPER(Status) IN ('APPROVED','COMPLETED') AND CompletedAt>=@lookback AND CompletedAt<=@now AND DueDate IS NOT NULL THEN 1 END) AS CompletedWithDue30d,
      COUNT_BIG(CASE WHEN UPPER(Status) IN ('APPROVED','COMPLETED') AND CompletedAt>=@lookback AND CompletedAt<=@now AND CompletedAt<=DueDate THEN 1 END) AS OnTime30d,
      COUNT_BIG(CASE WHEN UPPER(Status) IN ('APPROVED','COMPLETED') AND CompletedAt>=@lookback AND CompletedAt<=@now AND ReworkCount>0 THEN 1 END) AS Reworked30d
    FROM dbo.PemsTaskInstances WHERE SellerId=@sellerId AND ISNULL(Source,'')<>'REPLACEMENT';
    SELECT TOP(5) Id,Title,Status,Priority,CONVERT(varchar(23),DueDate,126) AS DueDate,SLAStatus
    FROM dbo.PemsTaskInstances WHERE SellerId=@sellerId AND ISNULL(Source,'')<>'REPLACEMENT' AND UPPER(Status) NOT IN ('APPROVED','COMPLETED','CANCELLED')
    ORDER BY CASE WHEN DueDate IS NULL THEN 1 ELSE 0 END,DueDate,Id;
  `);
  if (result.recordsets?.length !== 2 || !result.recordsets[0][0]) throw new Error('Task snapshot unavailable.');
  const data = { ...shapeTasks(result.recordsets[0][0]), sampleLimit: 5, items: result.recordsets[1].map(row => ({ id: row.Id, title: row.Title, status: row.Status, priority: row.Priority, dueDate: row.DueDate, slaStatus: row.SLAStatus })) };
  return section(data.total ? 'ready' : 'empty', data, 'Current seller task instances. Completion and on-time measures cover the last 30 days, independently of the financial period.');
}

async function readTargets(args) {
  const { targetPeriod, shapeTarget } = require('./dashboardTargets');
  const { pool, sql, id, scope, period, targetPage, today, permissions, context } = args;
  const result = await pool.request().input('sellerId', sql.VarChar(50), id).input('from', sql.VarChar(10), period.startDate).input('to', sql.VarChar(10), period.endDate).input('requestedPage', sql.Int, targetPage).query(`
    SET NOCOUNT ON;
    SELECT T.Id,T.SellerId,UPPER(T.GoalType) AS GoalType,UPPER(T.TargetType) AS TargetType,T.[Year],T.[Month],CONVERT(varchar(50),T.TotalTargetValue) AS TotalTargetValue
    INTO #SellerTargets FROM dbo.GmsTargets T
    WHERE T.SellerId=@sellerId AND UPPER(T.GoalType) IN ('GMS','ADS','ACOS') AND T.[Year] BETWEEN 2000 AND 2099
      AND ((UPPER(T.TargetType)='YEARLY' AND T.[Year] BETWEEN YEAR(CONVERT(date,@from,23)) AND YEAR(CONVERT(date,@to,23)))
      OR (UPPER(T.TargetType)='MONTHLY' AND T.[Month] BETWEEN 1 AND 12 AND T.[Year]*100+T.[Month] BETWEEN YEAR(CONVERT(date,@from,23))*100+MONTH(CONVERT(date,@from,23)) AND YEAR(CONVERT(date,@to,23))*100+MONTH(CONVERT(date,@to,23))));
    DECLARE @total bigint=(SELECT COUNT_BIG(*) FROM #SellerTargets),@page int;
    DECLARE @pages int=CONVERT(int,CEILING(@total*1.0/${TARGET_LIMIT}));
    SET @page=CASE WHEN @pages=0 THEN 1 WHEN @requestedPage>@pages THEN @pages ELSE @requestedPage END;
    SELECT @total AS total,@page AS page,@pages AS totalPages;
    SELECT * FROM #SellerTargets ORDER BY [Year] DESC,[Month] DESC,GoalType,Id OFFSET (@page-1)*${TARGET_LIMIT} ROWS FETCH NEXT ${TARGET_LIMIT} ROWS ONLY;
    DROP TABLE #SellerTargets;
  `);
  if (result.recordsets?.length !== 2 || !result.recordsets[0][0]) throw new Error('Target snapshot unavailable.');
  const [pages, rows] = result.recordsets;
  const active = rows.filter(row => targetPeriod(row)?.start <= today);
  const allowedGms = active.some(row => row.GoalType === 'GMS') && permissions.gms;
  const allowedAds = active.some(row => row.GoalType !== 'GMS') && permissions.ads && !!context;
  let gmsRows = [], adsRows = [];
  if (allowedGms || allowedAds) {
    const earliest = active.map(row => targetPeriod(row).start).sort()[0];
    const latest = active.map(row => targetPeriod(row).end).sort().at(-1);
    const through = latest < today ? latest : today;
    if (allowedGms) {
      const data = await bindScope(pool, sql, scope, earliest, through).query(buildOwnerBatch(scope) + `
        SELECT g.SellerId,CONVERT(char(10),g.Date,23) AS [Date],${metricProjection('g.OrderedRevenue', 'Revenue')} FROM #DashGms g GROUP BY g.SellerId,g.Date;
        DROP TABLE #DashGms;
      `);
      gmsRows = data.recordset;
    }
    if (allowedAds) {
      const data = await pool.request().input('sellerId', sql.VarChar(50), id).input('from', sql.VarChar(10), earliest).input('to', sql.VarChar(10), through)
        .input('marketplace', sql.NVarChar(50), context.marketplace).input('currency', sql.Char(3), context.currency).query(`
          SELECT AP.SellerId,CONVERT(char(10),AP.Date,23) AS [Date],${adsMetrics.projection('AP')}
          FROM dbo.AdsProductDailyFacts AP WHERE AP.SellerId=@sellerId AND AP.ReportType='daily' AND AP.Marketplace=@marketplace AND AP.Currency=@currency
          AND AP.Date>=@from AND AP.Date<DATEADD(day,1,CONVERT(date,@to,23)) GROUP BY AP.SellerId,AP.Date;
        `);
      adsRows = data.recordset;
    }
  }
  const items = rows.map(row => {
    const permitted = row.GoalType === 'GMS' ? permissions.gms : permissions.ads;
    const applicable = row.GoalType === 'GMS' || !!context;
    const shaped = shapeTarget(row, { today, gmsRows, adsRows });
    const amount = targetAmount(row.TotalTargetValue);
    const sourceStatus = !permitted ? 'restricted' : !applicable ? 'not_applicable' : shaped.coverage.complete && amount.numeric != null ? 'ready' : 'partial';
    return { id: row.Id, goalType: row.GoalType, targetType: row.TargetType, period: shaped.period, targetValue: amount.exact, ...targetContext(row.GoalType, context),
      actual: permitted && applicable ? shaped.overallAchieved : null, observedActual: permitted && applicable ? shaped.observedActual : null,
      progressPct: permitted && applicable && amount.numeric != null ? rounded(shaped.progress) : null,
      status: permitted && applicable && amount.numeric != null ? shaped.status : 'unknown', sourceStatus,
      calculationStatus: amount.numeric == null ? 'unsupported_precision' : amount.numeric <= 0 ? 'invalid_target' : 'ready',
      coverage: permitted && applicable ? shaped.coverage : null, through: permitted && applicable ? shaped.through : null };
  });
  const pagination = { page: count(pages[0].page), limit: TARGET_LIMIT, total: count(pages[0].total), totalPages: count(pages[0].totalPages) };
  return section(!pagination.total ? 'empty' : items.some(item => item.sourceStatus !== 'ready') ? 'partial' : 'ready', { items, pagination },
    'Targets overlapping the selected period. Actuals use each complete target period through the database business date; missing reporting days prevent a confirmed achievement.');
}

function shapeHealth(seller, sections, today, context) {
  const catalog = sections.catalog.data, tasks = sections.tasks.data;
  const source = key => {
    const value = sections[key].data?.freshness;
    return value ? { LatestDate: value.latestDate, ObservedDays: value.observedDays } : null;
  };
  const row = { SellerId: seller.Id, SellerName: seller.Name, Marketplace: seller.Marketplace,
    CatalogRows: catalog?.totalRows, ActiveRows: catalog?.activeRows, KnownStock: catalog?.knownStockRows, OosRows: catalog?.outOfStockRows,
    ScrapeObserved: catalog?.refreshObservedRows, FreshRows: catalog?.freshRows, StaleRows: catalog?.staleRows, LastScrapedAt: catalog?.lastScrapedAt };
  const taskRow = tasks ? { Total: tasks.total, OpenTasks: tasks.open, Overdue: tasks.overdue, SlaBreached: tasks.slaBreached, Completed30d: tasks.completed30d, CompletedWithDue30d: tasks.completedWithDue30d, OnTime30d: tasks.onTime30d, Reworked30d: tasks.reworked30d } : null;
  const shaped = shapeSeller(row, { today, gms: source('gms'), ads: source('ads'), adsApplicable: !!context, tasks: taskRow, canTasks: !!tasks, canSync: false });
  const unavailable = key => ['restricted', 'unavailable'].includes(sections[key].status);
  const core = ['catalog', 'gms', ...(context ? ['ads'] : [])];
  const missingSections = [...new Set([...core, 'tasks'].filter(key => unavailable(key) ||
    (key === 'catalog' && (!catalog?.activeRows || catalog.unknownStockRows || catalog.unknownRefreshRows)) ||
    (['gms', 'ads'].includes(key) && ['unknown', 'partial'].includes(sections[key].data?.freshness?.state))))];
  const risks = shaped.risks.filter(risk => {
    if (risk.code.startsWith('gms_')) return !unavailable('gms');
    if (risk.code.startsWith('ads_')) return !unavailable('ads');
    if (risk.code === 'stock' || risk.code.startsWith('catalog_')) return !unavailable('catalog');
    return true;
  }).map(({ id, sellerId, sellerName, ...risk }) => risk);
  const blocked = core.some(unavailable);
  const score = blocked || !seller.IsActive ? null : shaped.health.score;
  const status = !seller.IsActive ? 'paused' : risks.some(r => r.severity === 'critical') ? 'critical' : risks.some(r => r.severity === 'warning') ? 'attention' : missingSections.length || score == null || risks.some(r => r.severity === 'info') ? 'unknown' : 'healthy';
  return { policyVersion: POLICY.version, status, score, observedWeight: shaped.health.observedWeight, maxWeight: shaped.health.maxWeight,
    assessmentComplete: !missingSections.length && score != null, missingSections, risks, policy: POLICY,
    definition: 'Operational evidence only. This score does not measure profitability. Restricted or unavailable core sources prevent a score.' };
}

async function readSection(key, args, reader) {
  if (!args.permissions[key]) return denied();
  if (key === 'ads' && !args.context) return section('not_applicable', null, 'No canonical Ads marketplace and currency context is configured for this seller.');
  try { return await run(() => reader(args), args.signal); }
  catch (error) {
    if (args.signal?.aborted || error.code === 'ECANCEL') throw abortError();
    if (error instanceof AdsScopeError && [401, 403].includes(error.status)) throw error;
    // Never return SQL text, raw provider errors, or credentials to the client.
    return section('unavailable', null, error.code === 'ETIMEOUT' ? 'This source timed out. Retry the snapshot.' : error.status === 429 ? 'Reporting is busy. Retry the snapshot shortly.' : 'This source is temporarily unavailable. Retry the snapshot.');
  }
}

async function getSellerIntelligence({ pool: rawPool, sql, user, id, query = {}, signal }) {
  explicitSeller(user, id);
  if (!security.has(user, 'seller_view')) throw security.deny('Seller access is required.');
  const pool = boundedPool(rawPool, signal);
  const actor = await freshActor(pool, sql, user, signal);
  const seller = await run(() => security.checkedSeller({ pool, sql, user: actor, id }), signal);
  const clock = await run(async () => (await pool.request().query('DECLARE @now datetime2=dbo.GetEnvDate(); SELECT CONVERT(varchar(23),@now,126) AS AsOf,CONVERT(char(10),@now,23) AS Today;')).recordset[0], signal);
  if (!clock?.Today || !clock.AsOf) throw new Error('Seller intelligence clock unavailable.');
  const parsed = parseQuery(query, clock.Today), permissions = permissionsFor(actor);
  const scope = strictScope(actor, id), context = resolveContext({ ...seller, Marketplace: security.market(seller.Marketplace) });
  const args = { pool, sql, id, scope, context, ...parsed, permissions, today: clock.Today, asOf: clock.AsOf, signal };
  const entries = await Promise.all(Object.entries({ gms: readGms, ads: readAds, targets: readTargets, catalog: readCatalog, tasks: readTasks }).map(async ([key, reader]) => [key, await readSection(key, args, reader)]));
  if (signal?.aborted) throw abortError();
  // A long read cannot return data under a revoked role, grant or assignment.
  // Resolve from SQL again rather than trusting a browser access-change event.
  const current = await freshActor(pool, sql, user, signal);
  const finalSeller = await run(() => security.checkedSeller({ pool, sql, user: current, id }), signal);
  if (accessKey(actor) !== accessKey(current) || seller.Marketplace !== finalSeller.Marketplace || Boolean(seller.IsActive) !== Boolean(finalSeller.IsActive)) throw new AdsScopeError('seller_access_changed', 'Seller access or configuration changed. Refresh the snapshot.', 403);
  const sections = Object.fromEntries(entries);
  return { seller: { id: seller.Id, name: seller.Name, marketplace: security.market(seller.Marketplace), externalSellerId: seller.SellerId, isActive: !!seller.IsActive },
    asOf: clock.AsOf, today: clock.Today, clock: 'database_business_clock', period: parsed.period, comparisonPeriod: parsed.comparisonPeriod,
    permissions, sections, health: shapeHealth(seller, sections, clock.Today, context) };
}

module.exports = { getSellerIntelligence, parseQuery, permissionsFor, shapeGms, shapeAds, shapeHealth, targetAmount, targetContext, boundedPool, readCatalog, readTasks, readTargets, GRANTS, TARGET_LIMIT };
