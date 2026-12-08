'use strict';

const policy = require('../tasks/r5BuyBoxPolicy');
const affected = require('../tasks/r5AffectedItems');

const integrity = () => Object.assign(new Error('The published Buy Box merchant policy is unavailable or inconsistent.'),
  { status: 503, code: 'RULES_SOURCE_INTEGRITY' });

async function applyMerchantPolicy(tx, sql, plan) {
  const { recordset } = await tx.request().input('version', sql.VarChar(50), plan.prepared.versionId)
    .query('SELECT ConfigJson,ConfigHash FROM dbo.PemsR5BuyBoxPolicies WITH(HOLDLOCK) WHERE VersionId=@version');
  if (recordset.length !== 1) throw integrity();
  let config;
  try { config = policy.policy(JSON.parse(recordset[0].ConfigJson)); } catch { throw integrity(); }
  if (policy.hash(config) !== recordset[0].ConfigHash) throw integrity();
  const mappings = new Map(config.merchantMappings.map(row => [row.sellerId, row.merchantIds]));
  const schema = await affected.assertSchema(tx);
  const routes = [], skippedSellers = [...plan.skippedSellers];
  for (const route of plan.routes) {
    if (config.catalogMonitoring || mappings.has(route.sellerId)) routes.push(route);
    else skippedSellers.push({ sellerId: route.sellerId, sellerName: route.sellerName, status: 'UNAVAILABLE', reason: 'MERCHANT_MAPPING_MISSING' });
  }
  return { ...plan, routes, sellerIds: routes.map(row => row.sellerId), skippedSellers, buyBox: { mappings, schema } };
}

// Sellers sharing a merchant policy can be checked in one query. The common
// catalog-managed workflow has one group regardless of the employee count.
async function offerStates(tx, sql, rows, buyBox) {
  const groups = new Map();
  for (const { catalogId, sellerId } of rows) {
    const merchantIds = buyBox.mappings.get(sellerId) || [];
    const key = JSON.stringify(merchantIds);
    if (!groups.has(key)) groups.set(key, { merchantIds, pins: [] });
    groups.get(key).pins.push({ catalogId, sellerId });
  }
  const states = new Map();
  for (const { merchantIds, pins } of groups.values()) {
    const result = await tx.request().input('pins', sql.NVarChar(sql.MAX), JSON.stringify(pins)).query(`
      SELECT a.Id catalogId, ${affected.catalogOfferWinSql(buyBox.schema, 'a', merchantIds)} win
      FROM dbo.Asins a JOIN OPENJSON(@pins) WITH(catalogId varchar(50),sellerId varchar(50)) p
        ON p.catalogId COLLATE DATABASE_DEFAULT=a.Id AND p.sellerId COLLATE DATABASE_DEFAULT=a.SellerId`);
    for (const r of result.recordset) states.set(r.catalogId, r.win === 1 ? 'WON' : r.win === 0 ? 'LOST' : 'UNKNOWN');
  }
  if (states.size !== rows.length) throw integrity();
  return states;
}

module.exports = { applyMerchantPolicy, offerStates };
