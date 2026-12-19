'use strict';
const security = require('./sellerSecurity');
const { isUsableAsinCode } = require('../utils/asinUtils');

// Amazon and currently supported retailer feeds already treat catalog codes
// case-insensitively. Preserve leading zeroes and never expand numeric text.
function normalizeCode(value, marketplace, { parent = false } = {}) {
  if (parent && (value == null || value === '')) return null;
  if (typeof value !== 'string') throw security.invalid('Catalog identifiers must be text.');
  const code = value.trim().toUpperCase();
  if (!code || code.length > 30 || /[\s\x00-\x1f\x7f]/.test(code)) throw security.invalid('Invalid catalog identifier.');
  if (security.market(marketplace) === 'amazon.in' && !isUsableAsinCode(code)) throw security.invalid('Invalid Amazon ASIN format.');
  return code;
}
function codeSql(column = 'a.AsinCode') {
  if (!/^[A-Za-z][A-Za-z0-9_]*\.(AsinCode|ParentAsin)$/.test(column)) throw new Error('Invalid catalog identity column.');
  return `UPPER(LTRIM(RTRIM(${column})))`;
}
function parentKey(alias = 'a') {
  return `COALESCE(NULLIF(${codeSql(alias+'.ParentAsin')},''),${codeSql(alias+'.AsinCode')})`;
}
// Use immutable catalog IDs and the full seller/code identity even when a
// search hides the canonical row. Never silently move data to a duplicate.
function canonical(alias = 'a') {
  return `${alias}.Id=(SELECT MIN(catalogCanonical.Id) FROM dbo.Asins catalogCanonical
    WHERE catalogCanonical.SellerId=${alias}.SellerId AND ${codeSql('catalogCanonical.AsinCode')}=${codeSql(alias+'.AsinCode')})`;
}
function findByCode(tx, sql, sellerId, code) {
  return tx.request().input('identitySeller', sql.VarChar, sellerId)
    .input('identityCode', sql.NVarChar, code)
    .query(`SELECT a.Id,a.AsinCode FROM dbo.Asins a WITH (UPDLOCK,HOLDLOCK)
      WHERE a.SellerId=@identitySeller AND ${codeSql()}=@identityCode ORDER BY a.Id`);
}
module.exports = { normalizeCode, codeSql, parentKey, canonical, findByCode };
