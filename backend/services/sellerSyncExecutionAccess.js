'use strict';

const security = require('./sellerSecurity');
const { resolveAccessProfile } = require('./accessProfileService');
const { explicitSeller } = require('./adsCanonicalScope');

function syncError(code, message, status = 403) {
  return Object.assign(new Error(message), { code, status, statusCode: status });
}

function sellerId(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 50 ||
      /[\s,*\x00-\x1f\x7f]/.test(value) || value.toLowerCase() === 'all') {
    throw syncError('invalid_seller_input', 'One valid seller identifier is required.', 400);
  }
  return value;
}

/**
 * Recheck background work against the current database account and seller.
 * A null userId is reserved for trusted server schedules, never HTTP input.
 * Use a SERIALIZABLE transaction and lock:true at a data-write boundary so
 * a pause or access change cannot race the validated catalog commit.
 */
async function assertSyncExecutionAccess({ pool, sql, sellerId: id, userId = null, active = true, lock = false }) {
  sellerId(id);
  // Seller mutation transactions acquire this row before replacing manager
  // assignments. Match that order before reading Users or UserSellers, so a
  // concurrent reassignment cannot create a seller/assignment lock cycle.
  const seller = (await pool.request().input('syncSellerId', sql.VarChar(50), id).query(`
    SELECT Id,Name,Marketplace,IsActive,SellerId FROM dbo.Sellers
    ${lock ? 'WITH (UPDLOCK,HOLDLOCK)' : ''} WHERE Id=@syncSellerId;
  `)).recordset[0];
  if (!seller) throw syncError('seller_sync_access_changed', 'Seller is unavailable.', 404);
  let user = null;
  if (userId !== null) {
    if (typeof userId !== 'string' || !userId || userId.length > 50) {
      throw syncError('seller_sync_access_changed', 'Synchronization account access changed.');
    }
    const hint = lock ? ' WITH (HOLDLOCK)' : '';
    const account = (await pool.request().input('syncActorId', sql.VarChar(50), userId).query(`
      SELECT U.Id,U.RoleId,U.IsActive,U.ExtraPermissions,U.ExcludedPermissions,
        U.ForcePasswordReset,U.PasswordExpiresAt,U.IsFirstLogin,U.SetupCompletedAt,
        R.Name AS RoleName,R.DisplayName AS RoleDisplayName,R.IsActive AS RoleActive
      FROM dbo.Users U${hint} LEFT JOIN dbo.Roles R${hint} ON R.Id=U.RoleId
      WHERE U.Id=@syncActorId;
    `)).recordset[0];
    if (!account?.IsActive || !account.RoleActive || account.ForcePasswordReset ||
        (account.IsFirstLogin && !account.SetupCompletedAt) ||
        (account.PasswordExpiresAt && new Date(account.PasswordExpiresAt) <= new Date())) {
      throw syncError('seller_sync_access_changed', 'Synchronization account access changed.');
    }
    user = { Id: account.Id, ...await resolveAccessProfile(account, pool) };
    if (!security.has(user, 'scraping_manage')) {
      throw syncError('seller_sync_access_changed', 'Synchronization permission was revoked.');
    }
    try { explicitSeller(user, id); }
    catch { throw syncError('seller_sync_access_changed', 'Seller access changed.'); }
  }

  if (user) {
    try { security.assertMarket(user, seller.Marketplace); }
    catch { throw syncError('seller_sync_access_changed', 'Marketplace access changed.'); }
  }
  if (active && !seller.IsActive) {
    throw syncError('seller_sync_paused', 'Seller is paused. Resume the seller before synchronizing.', 409);
  }
  return { seller, user };
}

module.exports = { assertSyncExecutionAccess, syncError };
