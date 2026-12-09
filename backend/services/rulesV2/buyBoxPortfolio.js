'use strict';

const policy = require('../tasks/r5BuyBoxPolicy');
const affected = require('../tasks/r5AffectedItems');

const integrity = () => Object.assign(new Error('The published Buy Box merchant policy is unavailable or inconsistent.'),
  { status: 503, code: 'RULES_SOURCE_INTEGRITY' });

async function loadMerchantPolicy(tx, sql, prepared) {
  const { recordset } = await tx.request().input('version', sql.VarChar(50), prepared.versionId)
    .query('SELECT ConfigJson,ConfigHash FROM dbo.PemsR5BuyBoxPolicies WITH(HOLDLOCK) WHERE VersionId=@version');
  if (recordset.length !== 1) throw integrity();
  let config;
  try { config = policy.policy(JSON.parse(recordset[0].ConfigJson)); } catch { throw integrity(); }
  if (policy.hash(config) !== recordset[0].ConfigHash) throw integrity();
  const mappings = new Map(config.merchantMappings.map(row => [row.sellerId, row.merchantIds]));
  const schema = await affected.assertSchema(tx);
  return { mappings, schema, catalogMonitoring:config.catalogMonitoring };
}

async function applyMerchantPolicy(tx, sql, plan) {
  const buyBox=await loadMerchantPolicy(tx,sql,plan.prepared);
  const routes = [], skippedSellers = [...plan.skippedSellers];
  for (const route of plan.routes) {
    if (buyBox.catalogMonitoring || buyBox.mappings.has(route.sellerId)) routes.push(route);
    else skippedSellers.push({ sellerId: route.sellerId, sellerName: route.sellerName, status: 'UNAVAILABLE', reason: 'MERCHANT_MAPPING_MISSING' });
  }
  return { ...plan, routes, sellerIds: routes.map(row => row.sellerId), skippedSellers, buyBox };
}

// Explicit seller rules must use the exact same approved merchant policy as
// dynamic seller rules and the task admission itself.
async function selectedMerchantPolicy(tx,sql,prepared,sellerIds) {
  if (prepared?.profileKey !== 'BUY_BOX_RECOVERY') return null;
  const buyBox=await loadMerchantPolicy(tx,sql,prepared);
  if (!buyBox.catalogMonitoring && sellerIds.some(sellerId=>!buyBox.mappings.has(sellerId))) {
    throw Object.assign(new Error('Every selected seller needs approved merchant IDs in the Buy Box template.'),
      {status:400,code:'RULES_TASK_MERCHANT_MAPPING_MISSING'});
  }
  return buyBox;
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

function merchantGroups(sellerIds,buyBox) {
  const groups=new Map();
  for (const sellerId of sellerIds) {
    const merchantIds=[...new Set(buyBox.mappings.get(sellerId)||[])].sort();
    const key=JSON.stringify(merchantIds);
    if(!groups.has(key))groups.set(key,{merchantIds,sellerIds:[]});
    groups.get(key).sellerIds.push(sellerId);
  }
  return [...groups.values()];
}

// Only definite competitor offers and still-open incidents need an evidence
// row. An owned or unknown offer without an existing incident cannot create
// work. Previously opened incidents must still receive definitive recovery
// or UNKNOWN verdicts, even when the current offer no longer belongs to a rival.
async function selectCandidates(tx,sql,{sellerIds,buyBox,ruleId,columns,from,where,limit}) {
  const rows=[];
  for(const group of merchantGroups(sellerIds,buyBox)) {
    const take=limit-rows.length;
    if(take<=0)break;
    const win=affected.catalogOfferWinSql(buyBox.schema,'a',group.merchantIds);
    const tracked=ruleId ? ` OR EXISTS (SELECT 1 FROM dbo.RulesV2TaskIncidents ti
      WHERE ti.RuleId=@ruleId AND ti.SellerId=a.SellerId AND ti.CatalogId=a.Id AND ti.ClosedByRunId IS NULL)` : '';
    // Keyset pages bound transient storage even for mostly healthy portfolios.
    // Materialize ownership once: SQL Server can inline an APPLY expression
    // into every verdict and predicate (including its legacy JSON subqueries).
    let after=null;
    do {
      const request=tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(group.sellerIds));
      if(ruleId)request.input('ruleId',sql.VarChar(50),ruleId);
      if(after)request.input('seller',sql.VarChar(50),after.sellerId).input('catalog',sql.VarChar(50),after.catalogId);
      const {recordsets}=await require('./runDiagnostics').measure('buyBoxCandidates',()=>request.query(`
        DECLARE @page TABLE(sellerId varchar(50),catalogId varchar(50) PRIMARY KEY,win int);
        INSERT @page SELECT TOP(2048) a.SellerId,a.Id,${win} ${from} ${where}
          ${after?'AND (a.SellerId>@seller OR (a.SellerId=@seller AND a.Id>@catalog))':''} ORDER BY a.SellerId,a.Id;
        SELECT TOP (${limit-rows.length}) ${columns.join(', ')},CASE p.win WHEN 1 THEN 'WON' WHEN 0 THEN 'LOST' ELSE 'UNKNOWN' END buyBox
          ${from} JOIN @page p ON p.catalogId=a.Id AND p.sellerId=a.SellerId
          WHERE (p.win=0${tracked}) ORDER BY a.SellerId,a.Id;
        IF (SELECT COUNT(*) FROM @page)=2048 SELECT TOP(1) sellerId,catalogId FROM @page ORDER BY sellerId DESC,catalogId DESC;`));
      rows.push(...recordsets[0]);after=recordsets[1]?.[0];
    }while(after && rows.length<limit);
  }
  return rows;
}

module.exports = { applyMerchantPolicy, selectedMerchantPolicy, offerStates, selectCandidates, merchantGroups };
