'use strict';

// Current database identity and whole-portfolio checks shared with the existing
// task foundation. A request's cached role or a workbook label grants no access.
const forbidden = () => Object.assign(new Error('Task operation is not authorized.'), {
  code: 'TASK_FOUNDATION_FORBIDDEN', status: 403,
});
const grant = (actor, name) => Array.isArray(actor?.permissions)
  && (actor.permissions.includes('*') || actor.permissions.includes(name));

function assertCapability(actor, permission) {
  if (!actor?.Id || !grant(actor, permission)) throw forbidden();
}

function assertPortfolio(actor, sellers, { security, explicitSeller, active = false }) {
  if (!actor?.Id || !Array.isArray(sellers) || sellers.length === 0) throw forbidden();
  for (const seller of sellers) {
    if (!seller?.Id || !seller.Marketplace || (active && !seller.IsActive)) throw forbidden();
    try {
      explicitSeller(actor, seller.Id);
      security.assertMarket(actor, seller.Marketplace);
    } catch { throw forbidden(); }
  }
}

function assertTask(actor, task, sellers, mode, dependencies) {
  assertCapability(actor, 'tasks_view');
  assertPortfolio(actor, sellers, dependencies);
  if (mode === 'review') {
    assertCapability(actor, 'tasks_approve');
    if (actor.Id === task.AssignedTo
      || (actor.Id !== task.ReviewerId && !dependencies.security.globalUser(actor))) throw forbidden();
  } else if (mode === 'execute') {
    assertCapability(actor, 'tasks_execute');
    if (actor.Id !== task.AssignedTo) throw forbidden();
  } else if (mode === 'view') {
    if (actor.Id !== task.AssignedTo
      && !(actor.Id === task.ReviewerId && grant(actor, 'tasks_approve'))
      && !(dependencies.security.globalUser(actor) && grant(actor, 'tasks_manage'))) throw forbidden();
  } else throw forbidden();
}

function makeAccess({ sql, resolveAccessProfile, security, explicitSeller, id }) {
  async function actor(tx, actorId) {
    const userId = id(actorId);
    const row = (await tx.request().input('actor', sql.VarChar(50), userId).query(
      'SELECT U.Id,U.RoleId,U.IsActive,U.ExtraPermissions,U.ExcludedPermissions,U.ForcePasswordReset,U.PasswordExpiresAt,U.IsFirstLogin,U.SetupCompletedAt,R.Name RoleName,R.DisplayName RoleDisplayName,R.IsActive RoleActive FROM dbo.Users U WITH(HOLDLOCK) JOIN dbo.Roles R WITH(HOLDLOCK) ON R.Id=U.RoleId WHERE U.Id=@actor;'
    )).recordset[0];
    if (!row?.IsActive || !row.RoleActive || row.ForcePasswordReset
      || (row.IsFirstLogin && !row.SetupCompletedAt)
      || (row.PasswordExpiresAt && new Date(row.PasswordExpiresAt) <= new Date())) throw forbidden();
    return { Id: row.Id, ...await resolveAccessProfile(row, tx) };
  }

  async function administrator(tx, actorId) {
    const user = await actor(tx, actorId);
    assertCapability(user, 'tasks_manage');
    try { security.assertGlobal(user); } catch { throw forbidden(); }
    return user;
  }

  async function taskPortfolio(tx, taskId) {
    const rows = (await tx.request().input('tid', sql.VarChar(50), id(taskId)).query(
      'SELECT b.SellerId AS Id,b.MarketplaceSnapshot,s.Marketplace,s.IsActive FROM dbo.PemsTaskBrands b LEFT JOIN dbo.Sellers s ON s.Id=b.SellerId WHERE b.TaskInstanceId=@tid ORDER BY b.SellerId;'
    )).recordset;
    if (rows.some(seller => !seller.MarketplaceSnapshot
      || security.market(seller.Marketplace) !== seller.MarketplaceSnapshot)) throw forbidden();
    return rows;
  }

  return { actor, administrator, taskPortfolio,
    assertPortfolio: (user, sellers, options = {}) => assertPortfolio(user, sellers, { security, explicitSeller, ...options }) };
}

module.exports = { grant, assertCapability, assertPortfolio, assertTask, makeAccess };
