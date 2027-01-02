/**
 * Global user roles that have unrestricted seller scope.
 *
 * Keep this vocabulary in one place. Route-level permission enforcement still
 * uses permissions (`*` for a full-access account); this helper only answers
 * the separate data-scope question, "may this user select any seller?".
 */
const GLOBAL_ROLES = Object.freeze(['admin', 'super_admin', 'developer', 'operational_manager']);

const ROLE_ALIASES = Object.freeze({
  superadmin: 'super_admin',
  operationalmanager: 'operational_manager',
  brandmanager: 'brand_manager',
  catalogmanager: 'catalog_manager',
  listingteam: 'listing_team',
  sellerclient: 'seller_client',
});

/** Normalize legacy SQL spellings before comparing role names. */
function normalizeRoleName(roleName) {
  if (roleName === undefined || roleName === null) return '';
  const normalized = String(roleName)
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return ROLE_ALIASES[normalized] || normalized;
}

/**
 * Check if a role name represents a global (full-scope) user.
 * @param {string} roleName
 * @returns {boolean}
 */
function isGlobalUserRole(roleName) {
  return GLOBAL_ROLES.includes(normalizeRoleName(roleName));
}

const RESERVED_ROLE_KEYS = new Set([
  ...GLOBAL_ROLES,
  ...Object.keys(ROLE_ALIASES),
  ...Object.values(ROLE_ALIASES),
]);

function isReservedRoleKey(roleName) {
  return RESERVED_ROLE_KEYS.has(normalizeRoleName(roleName));
}

function hasWildcardActor(actor) {
  return Array.isArray(actor?.permissions) && actor.permissions.includes('*');
}

/**
 * Delegated administrators may only grant permissions they already hold.
 * Resolves IDs and names through Permissions so a wildcard permission ID
 * cannot bypass the literal '*' check.
 */
async function assertPermissionCeiling(actor, requested, pool) {
  if (hasWildcardActor(actor)) return null;
  const entries = [...new Set((Array.isArray(requested) ? requested : []).filter(Boolean).map(String))];
  if (entries.length === 0) return null;
  if (entries.includes('*')) {
    return { status: 403, message: 'Only full-access administrators can grant wildcard permissions.' };
  }

  const result = await pool.request().query('SELECT Id, Name FROM Permissions');
  const lookup = new Map();
  const wildcardIds = new Set();
  for (const row of result.recordset || []) {
    if (!row?.Name) continue;
    const name = String(row.Name).trim();
    lookup.set(name.toLowerCase(), name);
    if (row.Id !== undefined && row.Id !== null) {
      const id = String(row.Id).trim().toLowerCase();
      lookup.set(id, name);
      if (name === '*') wildcardIds.add(id);
    }
  }

  if (entries.some(entry => {
    const key = entry.trim().toLowerCase();
    return key === '*' || wildcardIds.has(key);
  })) {
    return { status: 403, message: 'Only full-access administrators can grant wildcard permissions.' };
  }

  const actorPermissions = new Set((actor?.permissions || []).map(p => String(p).toLowerCase()));
  for (const entry of entries) {
    const canonical = lookup.get(entry.trim().toLowerCase());
    if (!canonical) return { status: 400, message: `Unknown permission: ${entry}` };
    if (!actorPermissions.has(canonical.toLowerCase())) {
      return { status: 403, message: 'You cannot grant permissions you do not hold.' };
    }
  }
  return null;
}

module.exports = {
  GLOBAL_ROLES,
  normalizeRoleName,
  isGlobalUserRole,
  isReservedRoleKey,
  hasWildcardActor,
  assertPermissionCeiling,
};
