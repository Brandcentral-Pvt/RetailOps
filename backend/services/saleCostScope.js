'use strict';

const { sql } = require('../database/db');
const { isGlobalUserRole, normalizeRoleName } = require('../utils/roleUtils');
const { forbidden } = require('./saleCostErrors');

/**
 * Seller data-scope helper for the Sale Cost Margin & PO/DF Cost module.
 *
 * Only global roles (super_admin / admin / operational_manager / developer)
 * and supervisor roles see all sellers' cost data. Every other user sees and
 * mutates data only for their assigned sellers (`req.user.assignedSellers`,
 * resolved by accessProfileService including inherited brand-manager portfolios).
 * Non-global users with no assigned sellers fail closed (1 = 0 / 403).
 */

function roleNameOf(user) {
  return user?.role?.name || user?.role?.Name || user?.role || user?.RoleName || '';
}

function isSaleCostGlobalUser(user) {
  const role = roleNameOf(user);
  return isGlobalUserRole(role) || normalizeRoleName(role) === 'supervisor';
}

function resolveSaleCostScope(user) {
  const isGlobal = isSaleCostGlobalUser(user);
  const userId = user?.Id || user?.id || user?._id || null;
  const sellerIds = [...new Set(
    (Array.isArray(user?.assignedSellers) ? user.assignedSellers : [])
      .map(id => (id === undefined || id === null ? '' : String(id).trim()))
      .filter(Boolean),
  )];
  return { isGlobal, userId, sellerIds };
}

function makeInParams(prefix, values) {
  const placeholders = [];
  const inputs = [];
  values.forEach((value, idx) => {
    const name = `${prefix}${idx}`;
    placeholders.push(`@${name}`);
    inputs.push([name, sql.VarChar(100), value]);
  });
  return { placeholders: placeholders.join(', '), inputs };
}

function sellerIdInClause(columnExpr, scope, prefix = 'scSeller') {
  if (!scope || scope.isGlobal) return null;
  if (scope.sellerIds.length === 0) return { clause: '1 = 0', inputs: [] };
  const { placeholders, inputs } = makeInParams(prefix, scope.sellerIds);
  return { clause: `${columnExpr} IN (${placeholders})`, inputs };
}

function asinScopeClause(asinExpr, scope, prefix = 'scAsinSeller') {
  if (!scope || scope.isGlobal) return null;
  if (scope.sellerIds.length === 0) return { clause: '1 = 0', inputs: [] };
  const { placeholders, inputs } = makeInParams(prefix, scope.sellerIds);
  return {
    clause: `EXISTS (SELECT 1 FROM dbo.Asins sa WHERE sa.AsinCode = ${asinExpr} AND sa.SellerId IN (${placeholders}))`,
    inputs,
  };
}

function vendorCodeScopeClause(vendorCodeExpr, scope, prefix = 'scVcSeller') {
  if (!scope || scope.isGlobal) return null;
  if (scope.sellerIds.length === 0) return { clause: '1 = 0', inputs: [] };
  const { placeholders, inputs } = makeInParams(prefix, scope.sellerIds);
  return {
    clause: `EXISTS (
      SELECT 1 FROM dbo.Sellers ss
      WHERE ss.Id IN (${placeholders})
        AND (
          ',' + REPLACE(REPLACE(REPLACE(UPPER(COALESCE(ss.PoCode, '')), ' ', ''), CHAR(9), ','), CHAR(10), ',') + ','
            LIKE '%,' + UPPER(LTRIM(RTRIM(${vendorCodeExpr}))) + ',%'
          OR ',' + REPLACE(REPLACE(REPLACE(UPPER(COALESCE(ss.DfCode, '')), ' ', ''), CHAR(9), ','), CHAR(10), ',') + ','
            LIKE '%,' + UPPER(LTRIM(RTRIM(${vendorCodeExpr}))) + ',%'
        )
    )`,
    inputs,
  };
}

function poDfScopeClause(asinExpr, vendorCodeExpr, scope, prefix = 'scPdSeller') {
  if (!scope || scope.isGlobal) return null;
  if (scope.sellerIds.length === 0) return { clause: '1 = 0', inputs: [] };
  const { placeholders, inputs } = makeInParams(prefix, scope.sellerIds);
  return {
    clause: `(
      EXISTS (SELECT 1 FROM dbo.Asins sa WHERE sa.AsinCode = ${asinExpr} AND sa.SellerId IN (${placeholders}))
      OR EXISTS (
        SELECT 1 FROM dbo.Sellers ss
        WHERE ss.Id IN (${placeholders})
          AND (
            ',' + REPLACE(REPLACE(REPLACE(UPPER(COALESCE(ss.PoCode, '')), ' ', ''), CHAR(9), ','), CHAR(10), ',') + ','
              LIKE '%,' + UPPER(LTRIM(RTRIM(${vendorCodeExpr}))) + ',%'
            OR ',' + REPLACE(REPLACE(REPLACE(UPPER(COALESCE(ss.DfCode, '')), ' ', ''), CHAR(9), ','), CHAR(10), ',') + ','
              LIKE '%,' + UPPER(LTRIM(RTRIM(${vendorCodeExpr}))) + ',%'
          )
      )
    )`,
    inputs,
  };
}

function masterSkuScopeClause(masterSkuIdExpr, scope, prefix = 'scMsSeller') {
  if (!scope || scope.isGlobal) return null;
  if (scope.sellerIds.length === 0) return { clause: '1 = 0', inputs: [] };
  const { placeholders, inputs } = makeInParams(prefix, scope.sellerIds);
  return {
    clause: `EXISTS (
      SELECT 1 FROM dbo.SaleCostData scs
      JOIN dbo.Asins sa ON sa.AsinCode = scs.AsinCode
      WHERE scs.MasterSkuId = ${masterSkuIdExpr}
        AND sa.SellerId IN (${placeholders})
    )`,
    inputs,
  };
}

function bindInputs(request, inputs = []) {
  for (const [name, type, value] of inputs) request.input(name, type, value);
  return request;
}

function assertSellerAllowed(scope, sellerId) {
  if (!scope || scope.isGlobal) return;
  if (!sellerId || !scope.sellerIds.includes(String(sellerId).trim())) {
    throw forbidden('You do not have access to this seller.');
  }
}

async function assertAsinAllowed(scope, asinCode, pool) {
  if (!scope || scope.isGlobal) return;
  if (!asinCode || scope.sellerIds.length === 0) {
    throw forbidden('You do not have access to this ASIN.');
  }
  const { placeholders, inputs } = makeInParams('chkAsin', scope.sellerIds);
  const req = bindInputs(pool.request().input('asinCode', sql.VarChar(50), String(asinCode).trim().toUpperCase()), inputs);
  const res = await req.query(`SELECT TOP 1 1 AS ok FROM dbo.Asins WHERE AsinCode = @asinCode AND SellerId IN (${placeholders})`);
  if (res.recordset.length === 0) throw forbidden('You do not have access to this ASIN.');
}

async function assertPoDfAllowed(scope, asinCode, vendorCode, pool) {
  if (!scope || scope.isGlobal) return;
  if (scope.sellerIds.length === 0) throw forbidden('You do not have access to this PO/DF record.');
  const clause = poDfScopeClause('@asinCode', '@vendorCode', scope, 'chkPd');
  const req = bindInputs(
    pool.request()
      .input('asinCode', sql.VarChar(50), String(asinCode || '').trim().toUpperCase())
      .input('vendorCode', sql.NVarChar(50), String(vendorCode || '').trim().toUpperCase()),
    clause.inputs,
  );
  const res = await req.query(`SELECT TOP 1 1 AS ok WHERE ${clause.clause}`);
  if (res.recordset.length === 0) throw forbidden('You do not have access to this PO/DF record.');
}

async function assertMasterSkuAllowed(scope, masterSkuId, pool) {
  if (!scope || scope.isGlobal) return;
  if (!masterSkuId || scope.sellerIds.length === 0) throw forbidden('You do not have access to this Master SKU.');
  const clause = masterSkuScopeClause('@masterSkuId', scope, 'chkMs');
  const req = bindInputs(pool.request().input('masterSkuId', sql.VarChar(100), masterSkuId), clause.inputs);
  const res = await req.query(`SELECT TOP 1 1 AS ok WHERE ${clause.clause}`);
  if (res.recordset.length === 0) throw forbidden('You do not have access to this Master SKU.');
}

async function assertVendorCodeAllowed(scope, vendorCode, pool) {
  if (!scope || scope.isGlobal) return;
  if (!vendorCode || scope.sellerIds.length === 0) throw forbidden('You do not have access to this vendor code.');
  const clause = vendorCodeScopeClause('@vendorCode', scope, 'chkVc');
  const req = bindInputs(pool.request().input('vendorCode', sql.NVarChar(50), String(vendorCode).trim().toUpperCase()), clause.inputs);
  const res = await req.query(`SELECT TOP 1 1 AS ok WHERE ${clause.clause}`);
  if (res.recordset.length === 0) throw forbidden('You do not have access to this vendor code.');
}

module.exports = {
  isSaleCostGlobalUser,
  resolveSaleCostScope,
  sellerIdInClause,
  asinScopeClause,
  vendorCodeScopeClause,
  poDfScopeClause,
  masterSkuScopeClause,
  bindInputs,
  assertSellerAllowed,
  assertAsinAllowed,
  assertPoDfAllowed,
  assertMasterSkuAllowed,
  assertVendorCodeAllowed,
};
