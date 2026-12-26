/**
 * Live Sync Tracker API
 * Tracks how many brands/sellers have completed live sync
 */
const { sql, getPool } = require('../../database/db');
const { assertSyncExecutionAccess, syncError } = require('../../services/sellerSyncExecutionAccess');
const sellerSecurity = require('../../services/sellerSecurity');
const { isGlobalUserRole } = require('../../utils/roleUtils');
const { buildInClause } = require('../../utils/sqlHelpers');

function getScopeInfo(user) {
  const roleName = user?.role?.name || user?.role?.Name || user?.role;
  const global = isGlobalUserRole(roleName);
  const sellerIds = (user?.assignedSellers || [])
    .map(s => String(s?._id || s?.id || s || '').trim())
    .filter(Boolean);
  return { global, sellerIds };
}

/**
 * GET /api/live-sync-tracker/overview
 * Complete overview of live sync status across scoped sellers
 */
exports.getOverview = async (req, res) => {
  try {
    const pool = await getPool();
    const { global, sellerIds } = getScopeInfo(req.user);
    if (!global && sellerIds.length === 0) {
      return res.json({
        success: true,
        data: { overview: {}, asinStats: {}, byStatus: [], asinBySource: [] },
      });
    }

    const reqOverview = pool.request();
    const reqAsins = pool.request();
    const reqByStatus = pool.request();
    const reqBySource = pool.request();

    const sellerFilter = global ? '' : `WHERE s.Id IN (${buildInClause(reqOverview, 'ovSeller', sellerIds)})`;
    const asinFilter = global ? '' : `WHERE SellerId IN (${buildInClause(reqAsins, 'asSeller', sellerIds)})`;
    const statusSellerFilter = global ? 'WHERE IsActive = 1' : `WHERE IsActive = 1 AND s.Id IN (${buildInClause(reqByStatus, 'stSeller', sellerIds)})`;
    const sourceFilter = global ? '' : `WHERE SellerId IN (${buildInClause(reqBySource, 'srcSeller', sellerIds)})`;

    // Per-seller latest LIVE sync, one row per seller.
    const sellerLiveCte = `
      WITH SellerLive AS (
        SELECT a.SellerId, MAX(a.LastScrapedAt) as LastLiveScrape, COUNT(*) as LiveCount
        FROM Asins a
        WHERE a.LastSyncSource = 'LIVE' AND a.LastScrapedAt IS NOT NULL
        GROUP BY a.SellerId
      )
      SELECT COUNT(*) as totalSellers,
        SUM(CASE WHEN IsActive = 1 THEN 1 ELSE 0 END) as activeSellers,
        SUM(CASE WHEN LiveSyncEnabled = 1 THEN 1 ELSE 0 END) as liveSyncEnabled,
        SUM(CASE WHEN LiveSyncEnabled = 1 AND sl.SellerId IS NOT NULL THEN 1 ELSE 0 END) as syncedSellers,
        SUM(CASE WHEN LiveSyncEnabled = 0 OR LiveSyncEnabled IS NULL THEN 1 ELSE 0 END) as notEnabledSellers
      FROM Sellers s
      LEFT JOIN SellerLive sl ON sl.SellerId = s.Id
      ${sellerFilter}`;

    const overview = await reqOverview.query(sellerLiveCte);

    // ASIN sync stats
    const asinStats = await reqAsins.query(`
      SELECT
        COUNT(*) as totalAsins,
        SUM(CASE WHEN LastSyncSource = 'LIVE' THEN 1 ELSE 0 END) as liveSynced,
        SUM(CASE WHEN LastSyncSource = 'SCRAPER' THEN 1 ELSE 0 END) as scraperSynced,
        SUM(CASE WHEN LastSyncSource IS NULL OR LastSyncSource = '' THEN 1 ELSE 0 END) as unsynced,
        SUM(CASE WHEN LastScrapedAt IS NOT NULL THEN 1 ELSE 0 END) as hasLiveSyncDate,
        MAX(LastScrapedAt) as latestLiveSync
      FROM Asins
      ${asinFilter}
    `);

    // Sellers by sync status
    const byStatus = await reqByStatus.query(`
      WITH SellerLive AS (
        SELECT a.SellerId, MAX(a.LastScrapedAt) as LastLiveScrape
        FROM Asins a
        WHERE a.LastSyncSource = 'LIVE' AND a.LastScrapedAt IS NOT NULL
        GROUP BY a.SellerId
      )
      SELECT
        CASE
          WHEN LiveSyncEnabled = 1 AND sl.SellerId IS NOT NULL THEN 'Synced'
          WHEN LiveSyncEnabled = 1 THEN 'Enabled (Not Synced)'
          ELSE 'Not Enabled'
        END as syncStatus,
        COUNT(*) as sellerCount
      FROM Sellers s
      LEFT JOIN SellerLive sl ON sl.SellerId = s.Id
      ${statusSellerFilter}
      GROUP BY
        CASE
          WHEN LiveSyncEnabled = 1 AND sl.SellerId IS NOT NULL THEN 'Synced'
          WHEN LiveSyncEnabled = 1 THEN 'Enabled (Not Synced)'
          ELSE 'Not Enabled'
        END
    `);

    // ASIN sync by source
    const asinBySource = await reqBySource.query(`
      SELECT
        ISNULL(LastSyncSource, 'None') as source,
        COUNT(*) as count
      FROM Asins
      ${sourceFilter}
      GROUP BY LastSyncSource
      ORDER BY count DESC
    `);

    res.json({
      success: true,
      data: {
        overview: overview.recordset[0] || {},
        asinStats: asinStats.recordset[0] || {},
        byStatus: byStatus.recordset || [],
        asinBySource: asinBySource.recordset || [],
      }
    });
  } catch (err) {
    console.error('Live sync tracker overview error:', err.message);
    res.status(500).json({ success: false, error: 'Unable to load sync overview' });
  }
};

/**
 * GET /api/live-sync-tracker/sellers
 * Per-seller live sync status with ASIN counts
 */
exports.getSellers = async (req, res) => {
  try {
    const pool = await getPool();
    const { marketplace, status } = req.query;
    const { global, sellerIds } = getScopeInfo(req.user);
    if (!global && sellerIds.length === 0) {
      return res.json({ success: true, data: [], total: 0 });
    }

    let where = 'WHERE 1=1';
    const req_ = pool.request();
    if (!global) {
      where += ` AND s.Id IN (${buildInClause(req_, 'lsSeller', sellerIds)})`;
    }
    if (marketplace && marketplace !== 'all') { where += ' AND s.Marketplace = @mp'; req_.input('mp', sql.VarChar, marketplace); }

    const result = await req_.query(`
      SELECT
        s.Id, s.Name, s.Marketplace, s.LiveSyncEnabled,
        (SELECT MAX(a.LastScrapedAt) FROM Asins a WHERE a.SellerId = s.Id AND a.LastSyncSource = 'LIVE') as LastLiveSyncAt,
        (SELECT MAX(a.LastScrapedAt) FROM Asins a WHERE a.SellerId = s.Id AND a.LastSyncSource = 'LIVE') as SellerLastSync,
        (SELECT COUNT(*) FROM Asins a WHERE a.SellerId = s.Id) as totalAsins,
        (SELECT COUNT(*) FROM Asins a WHERE a.SellerId = s.Id AND a.LastSyncSource = 'LIVE') as liveSyncedAsins,
        (SELECT COUNT(*) FROM Asins a WHERE a.SellerId = s.Id AND a.LastSyncSource = 'SCRAPER') as scraperAsins,
        (SELECT MAX(a.LastScrapedAt) FROM Asins a WHERE a.SellerId = s.Id) as lastAsinSync,
        (SELECT MAX(a.LastScrapedAt) FROM Asins a WHERE a.SellerId = s.Id AND a.LastSyncSource = 'LIVE') as lastLiveSyncAt
      FROM Sellers s
      ${where}
      ORDER BY s.Name
    `);

    // Calculate sync status per seller
    const sellers = result.recordset.map(s => ({
      ...s,
      syncStatus: s.LiveSyncEnabled && s.lastLiveSyncAt ? 'synced' : s.LiveSyncEnabled ? 'enabled' : 'not_enabled',
      syncPercentage: s.totalAsins > 0 ? Math.round((s.liveSyncedAsins / s.totalAsins) * 100) : 0,
      hoursSinceSync: s.lastLiveSyncAt ? Math.round((Date.now() - new Date(s.lastLiveSyncAt)) / (1000 * 60 * 60)) : null,
    }));

    // Filter by sync status if requested
    const filtered = status === 'synced' ? sellers.filter(s => s.syncStatus === 'synced')
      : status === 'enabled' ? sellers.filter(s => s.syncStatus === 'enabled')
      : status === 'not_enabled' ? sellers.filter(s => s.syncStatus === 'not_enabled')
      : sellers;

    res.json({ success: true, data: filtered, total: filtered.length });
  } catch (err) {
    console.error('Live sync tracker sellers error:', err.message);
    res.status(500).json({ success: false, error: 'Unable to load seller sync status' });
  }
};

/**
 * GET /api/live-sync-tracker/seller/:sellerId
 * Detailed sync history for a specific seller
 */
exports.getSellerDetail = async (req, res) => {
  try {
    const pool = await getPool();
    const { sellerId } = req.params;
    const { global, sellerIds } = getScopeInfo(req.user);
    if (!global && !sellerIds.includes(String(sellerId))) {
      return res.status(403).json({ success: false, error: 'Seller access denied' });
    }

    const seller = await pool.request().input('sid', sql.VarChar, sellerId)
      .query(`SELECT Id, Name, Marketplace, LiveSyncEnabled,
              (SELECT MAX(a.LastScrapedAt) FROM Asins a WHERE a.SellerId = Sellers.Id AND a.LastSyncSource = 'LIVE') as LastLiveSyncAt
              FROM Sellers WHERE Id = @sid`);

    if (!seller.recordset.length) return res.status(404).json({ success: false, error: 'Seller not found' });

    const s = seller.recordset[0];

    // ASIN sync breakdown
    const asinStats = await pool.request().input('sid', sql.VarChar, sellerId).query(`
      SELECT
        COUNT(*) as totalAsins,
        SUM(CASE WHEN LastSyncSource = 'LIVE' THEN 1 ELSE 0 END) as liveSynced,
        SUM(CASE WHEN LastSyncSource = 'SCRAPER' THEN 1 ELSE 0 END) as scraperSynced,
        SUM(CASE WHEN LastSyncSource IS NULL OR LastSyncSource = '' THEN 1 ELSE 0 END) as unsynced,
        MAX(LastScrapedAt) as lastSync,
        MIN(CASE WHEN LastSyncSource = 'LIVE' THEN LastScrapedAt END) as firstLiveSync
      FROM Asins WHERE SellerId = @sid
    `);

    // Recent sync activity (last 20 synced ASINs)
    const recentSyncs = await pool.request().input('sid', sql.VarChar, sellerId).query(`
      SELECT TOP 20 AsinCode, LastScrapedAt as LastLiveSyncAt, LastSyncSource, CurrentPrice, BSR
      FROM Asins WHERE SellerId = @sid AND LastScrapedAt IS NOT NULL
      ORDER BY LastScrapedAt DESC
    `);

    // Sync by hour (last 24h)
    const hourly = await pool.request().input('sid', sql.VarChar, sellerId).query(`
      SELECT
        FORMAT(LastScrapedAt, 'yyyy-MM-dd HH:00:00') as hour,
        COUNT(*) as asinCount
      FROM Asins WHERE SellerId = @sid AND LastScrapedAt >= DATEADD(HOUR, -24, GETDATE())
      GROUP BY FORMAT(LastScrapedAt, 'yyyy-MM-dd HH:00:00')
      ORDER BY hour
    `);

    res.json({
      success: true,
      data: {
        seller: s,
        stats: asinStats.recordset[0] || {},
        recentSyncs: recentSyncs.recordset || [],
        hourlySyncs: hourly.recordset || [],
      }
    });
  } catch (err) {
    console.error('Live sync tracker seller detail error:', err.message);
    res.status(500).json({ success: false, error: 'Unable to load seller sync detail' });
  }
};

/**
 * GET /api/live-sync-tracker/activity
 * Recent live sync activity across scoped sellers
 */
exports.getActivity = async (req, res) => {
  try {
    const pool = await getPool();
    const { global, sellerIds } = getScopeInfo(req.user);
    if (!global && sellerIds.length === 0) {
      return res.json({ success: true, data: [] });
    }
    const rawLimit = Number.parseInt(req.query.limit, 10);
    const safeLimit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 200) : 50;

    const req_ = pool.request().input('limit', sql.Int, safeLimit);
    const scopeSql = global ? '' : `AND a.SellerId IN (${buildInClause(req_, 'actSeller', sellerIds)})`;

    const result = await req_.query(`
      SELECT TOP (@limit)
        a.AsinCode, a.LastScrapedAt as LastLiveSyncAt, a.LastSyncSource, a.CurrentPrice, a.BSR, a.Rating,
        s.Name as SellerName, s.Id as SellerId
      FROM Asins a
      JOIN Sellers s ON a.SellerId = s.Id
      WHERE a.LastScrapedAt IS NOT NULL AND a.LastSyncSource = 'LIVE'
      ${scopeSql}
      ORDER BY a.LastScrapedAt DESC
    `);

    res.json({ success: true, data: result.recordset || [] });
  } catch (err) {
    console.error('Live sync tracker activity error:', err.message);
    res.status(500).json({ success: false, error: 'Unable to load sync activity' });
  }
};

/**
 * POST /api/live-sync-tracker/trigger
 * Trigger live sync for selected sellers
 */
exports.triggerSync = async (req, res) => {
  let transaction;
  let transactionOpen = false;
  try {
    const selected = req.body?.sellerIds;
    if (!Array.isArray(selected) || selected.length === 0 || selected.length > 500 ||
        selected.some(id => typeof id !== 'string' || !id || id.length > 50 ||
          /[\s,*\x00-\x1f\x7f]/.test(id) || id.toLowerCase() === 'all')) {
      throw syncError('invalid_seller_input', 'Select between 1 and 500 explicit seller identifiers.', 400);
    }
    const sellerIds = [...new Set(selected)];
    const userId = req.user?.Id || req.user?.id || req.user?._id;
    if (typeof userId !== 'string' || !userId || userId.length > 50) {
      throw syncError('seller_sync_actor_required', 'An authenticated synchronization account is required.', 401);
    }

    transaction = new sql.Transaction(await getPool());
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    transactionOpen = true;

    // Enabling future synchronization is an integration configuration change.
    // Validate the whole selection under current locked access before writing
    // any seller, including when a later seller in the request is forbidden.
    const lockedSellerIds = [...sellerIds].sort();
    for (const sellerId of lockedSellerIds) {
      const { user } = await assertSyncExecutionAccess({
        pool: transaction, sql, sellerId, userId, active: true, lock: true,
      });
      sellerSecurity.assertCredentialWrite(user);
    }

    for (const sid of lockedSellerIds) {
      await transaction.request().input('sid', sql.VarChar, sid)
        .query('UPDATE Sellers SET LiveSyncEnabled = 1, UpdatedAt = dbo.GetEnvDate() WHERE Id = @sid');
    }
    await transaction.commit();
    transactionOpen = false;

    // Trigger sync via existing service. `sellerIds` (not `targetSellers`) is the
    // option syncAllSellers understands — passing `targetSellers` silently
    // synced EVERY seller instead of the selected ones.
    const liveSyncService = require('../../services/liveDataSyncService');
    const started = await liveSyncService.startGlobalSync({ sellerIds, userId });

    if (!started.accepted) {
      return res.status(409).json({
        success: false,
        status: started.status || 'IN_PROGRESS',
        error: started.error || 'Global live sync already in progress',
        sellerIds,
      });
    }

    res.json({ success: true, message: `Live sync triggered for ${sellerIds.length} sellers`, sellerIds });
  } catch (err) {
    if (transactionOpen) await transaction.rollback().catch(() => {});
    const status = [400, 401, 403, 404, 409].includes(err.status || err.statusCode) ? (err.status || err.statusCode) : 500;
    if (status === 500) console.error('Live sync trigger error:', err.code || 'UNEXPECTED_ERROR');
    res.status(status).json({ success: false, code: status === 500 ? 'LIVE_SYNC_TRIGGER_FAILED' : err.code,
      error: status === 500 ? 'Failed to trigger live synchronization.' : err.message });
  }
};
