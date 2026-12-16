'use strict';

const security = require('./sellerSecurity');
const { strictScope, explicitSeller } = require('./adsCanonicalScope');

// Catalog reads, including aggregates and exports, must use the effective
// assignment AND marketplace boundary. Identifiers are internal SQL aliases.
function predicate(request, sql, user, { seller, marketplace, column = 'a.SellerId', prefix = 'catalog' } = {}) {
  if (!/^(?:[A-Za-z][A-Za-z0-9_]*\.)?SellerId$/.test(column) || !/^[A-Za-z][A-Za-z0-9_]*$/.test(prefix)) {
    throw new Error('Invalid catalog scope identifier');
  }
  const scope = strictScope(user, seller);
  if (marketplace && (typeof marketplace !== 'string' || !Object.hasOwn(security.MARKETPLACES, security.market(marketplace)))) {
    throw security.invalid('Unsupported marketplace.');
  }
  if (marketplace) security.assertMarket(user, marketplace);
  if (scope.empty) return ' AND 1=0';
  const conditions = ['cs.Id=' + column];
  if (!scope.unrestricted) {
    request.input(prefix + 'Ids', sql.NVarChar(sql.MAX), JSON.stringify([...new Set(scope.sellerIds)]));
    conditions.push('cs.Id IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@' + prefix + 'Ids))');
  }
  const markets = security.marketScope(user);
  if (markets) {
    request.input(prefix + 'Markets', sql.NVarChar(sql.MAX), JSON.stringify(markets));
    conditions.push(security.marketplaceSql('cs') + ' IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@' + prefix + 'Markets))');
  }
  if (marketplace) {
    request.input(prefix + 'Market', sql.NVarChar, security.market(marketplace));
    conditions.push(security.marketplaceSql('cs') + '=@' + prefix + 'Market');
  }
  // The unqualified SellerId case needs an outer alias to avoid shadowing the
  // Sellers.SellerId merchant-code column inside the correlated subquery.
  if (column === 'SellerId') {
    return ' AND SellerId IN (SELECT cs.Id FROM dbo.Sellers cs WHERE ' + (conditions.slice(1).join(' AND ') || '1=1') + ')';
  }
  return ' AND EXISTS (SELECT 1 FROM dbo.Sellers cs WHERE ' + conditions.join(' AND ') + ')';
}

// A fact belongs to an explicit owner or a uniquely resolvable legacy owner.
// Resolve ambiguity against the entire catalog, never just visible sellers.
// Select one canonical catalog row per seller/code to prevent multiplication.
function ownedFact(fact = 'g', catalog = 'a') {
  for (const alias of [fact, catalog]) if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(alias)) throw new Error('Invalid financial alias');
  const code = alias => 'UPPER(LTRIM(RTRIM(' + alias + '.AsinCode)))';
  return `UPPER(LTRIM(RTRIM(${fact}.Asin)))=${code(catalog)}
    AND (${fact}.SellerId=${catalog}.SellerId OR (${fact}.SellerId IS NULL
      AND NOT EXISTS (SELECT 1 FROM dbo.Asins otherOwner WHERE ${code('otherOwner')}=${code(catalog)}
        AND (otherOwner.SellerId IS NULL OR LTRIM(RTRIM(otherOwner.SellerId))='' OR otherOwner.SellerId<>${catalog}.SellerId))))
    AND ${catalog}.Id=(SELECT MIN(canonical.Id) FROM dbo.Asins canonical
      WHERE ${code('canonical')}=${code(catalog)} AND canonical.SellerId=${catalog}.SellerId)`;
}

function idsOf(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(x => typeof x !== 'string' || !x.trim() || x.length > 50 || /[\s,*]/.test(x))) {
    throw security.invalid('Select between 1 and 500 valid ASIN record IDs.');
  }
  return [...new Set(ids)];
}

const statuses = new Set(['Active', 'Inactive', 'Archived', 'Paused', 'Error', 'Pending']);
function validateStatus(value) {
  if (value !== undefined && !statuses.has(value)) throw security.invalid('Unsupported ASIN status.');
}
function validateNumeric(value, label, max, integer = false) {
  if (value == null) return;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max || (integer && !Number.isInteger(value))) {
    throw security.invalid('Invalid ' + label + '.');
  }
}

async function freshActor(tx, sql, user, permission) {
  const id = user?.Id || user?._id || user?.id;
  if (!id) throw security.deny('Account access changed.');
  const row = (await tx.request().input('catalogActor', sql.VarChar, id).query(`
    SELECT U.Id,U.RoleId,U.IsActive,U.ExtraPermissions,U.ExcludedPermissions,
      U.ForcePasswordReset,U.PasswordExpiresAt,U.IsFirstLogin,U.SetupCompletedAt,
      R.Name AS RoleName,R.DisplayName AS RoleDisplayName,R.IsActive AS RoleActive
    FROM dbo.Users U WITH (HOLDLOCK) LEFT JOIN dbo.Roles R WITH (HOLDLOCK) ON R.Id=U.RoleId
    WHERE U.Id=@catalogActor`)).recordset[0];
  if (!row?.IsActive || !row.RoleActive || row.ForcePasswordReset ||
      (row.IsFirstLogin && !row.SetupCompletedAt) ||
      (row.PasswordExpiresAt && new Date(row.PasswordExpiresAt) <= new Date())) throw security.deny('Account access changed.');
  const current = { Id: row.Id, ...await require('./accessProfileService').resolveAccessProfile(row, tx) };
  if (!security.has(current, permission)) throw security.deny('Catalog permission was revoked.');
  return current;
}

async function lockSeller(tx, sql, user, id, permission = 'asinmanager_manage') {
  const seller = await security.checkedSeller({ pool: tx, sql, user, id, active: true, lock: true });
  const current = await freshActor(tx, sql, user, permission);
  explicitSeller(current, id);
  security.assertMarket(current, seller.Marketplace);
  return seller;
}

// Initial lookup does not take update locks on catalog rows. Collect sellers,
// lock them in canonical order, refresh access, then lock and recheck records.
async function lockRows(tx, sql, user, ids, { status, permission = 'asinmanager_manage', protectedRows = true } = {}) {
  const unique = idsOf(ids);
  const select = lock => tx.request().input('catalogRecordIds', sql.NVarChar(sql.MAX), JSON.stringify(unique))
    .query('SELECT Id,SellerId,Status,SellerPauseOwned,Tags FROM dbo.Asins ' + (lock ? 'WITH (UPDLOCK,HOLDLOCK) ' : 'WITH (READCOMMITTEDLOCK) ') +
      'WHERE Id IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@catalogRecordIds))');
  const initial = (await select(false)).recordset;
  if (initial.length !== unique.length) throw security.deny('One or more ASIN records are unavailable.');
  const sellers = [...new Set(initial.map(r => r.SellerId))].sort();
  for (const id of sellers) await lockSeller(tx, sql, user, id, permission);
  const rows = (await select(true)).recordset;
  const original = new Map(initial.map(r => [r.Id, r.SellerId]));
  if (rows.length !== unique.length || rows.some(r => original.get(r.Id) !== r.SellerId)) throw security.deny('Catalog ownership changed.');
  if (protectedRows && rows.some(r => r.SellerPauseOwned)) throw security.conflict('A selected record is controlled by seller pause.');
  validateStatus(status);
  return rows;
}
async function withWrite(pool, sql, action) {
  const tx = new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const result = await action(tx);
    await tx.commit();
    return result;
  } catch (error) {
    try { await tx.rollback(); } catch { /* Preserve original error. */ }
    throw error;
  }
}
module.exports = { predicate, ownedFact, idsOf, validateStatus, validateNumeric, lockSeller, lockRows, withWrite, freshActor };
