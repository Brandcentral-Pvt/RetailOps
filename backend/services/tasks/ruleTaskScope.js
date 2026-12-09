'use strict';

const { createHash } = require('node:crypto');
const { id } = require('./canonicalContracts');
const { invalid } = require('./corePersistence');
const { marketplaceSql } = require('../sellerSecurity');

const MAX_ITEMS = 200;
const MAX_SELLERS = 20;
const PREFIX = 'rs05_';
const PROFILES = require('./ruleWorkflowPolicy').supported;

function taskError(code, message) { return Object.assign(new Error(message), { status: 409, code }); }

function ruleScope({ ruleId, runId, versionId, sellerId, sellerIds, items }) {
  [ruleId, runId, versionId].forEach(id);
  const selected = sellerIds === undefined ? [id(sellerId)] : sellerIds;
  if (!Array.isArray(selected) || !selected.length || selected.length > MAX_SELLERS ||
      new Set(selected).size !== selected.length || (sellerId !== undefined && sellerIds !== undefined)) {
    throw invalid('Choose one to twenty distinct sellers for a rule task.');
  }
  const scope = selected.map(id).sort();
  if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS) {
    throw invalid('A rule task requires 1 to 200 matched catalog items.');
  }
  const keys = new Set();
  const catalog = items.map(item => {
    if (!item || item.verdict !== 'MATCHED' || !scope.includes(item.sellerId) ||
        typeof item.asin !== 'string' || !/^[A-Z0-9]{10}$/.test(item.asin) || keys.has(item.catalogId)) {
      throw taskError('RULES_TASK_SCOPE_CHANGED','Each task item must be a distinct matched catalog record with a valid ASIN in the assigned sellers.');
    }
    const catalogId = id(item.catalogId);
    keys.add(catalogId);
    const baselineId=item.evidence?.approvedBaselineId;
    return Object.freeze({ catalogId, sellerId: item.sellerId, asin: item.asin, ...(baselineId!=null&&{approvedBaselineId:id(baselineId)}) });
  });
  catalog.sort((a,b) => a.catalogId < b.catalogId ? -1 : a.catalogId > b.catalogId ? 1 : 0);
  if (new Set(catalog.map(item => item.sellerId)).size !== scope.length) {
    throw taskError('RULES_TASK_SCOPE_CHANGED','Every assigned seller must have at least one matched item in this task.');
  }
  // Keep the original single-seller identity compatible with in-flight retries.
  const digest = createHash('sha256').update(JSON.stringify([ruleId, runId, versionId, scope.length === 1 ? scope[0] : scope, catalog])).digest('hex');
  return { requestId: PREFIX + digest.slice(0, 40), catalog: Object.freeze(catalog), sellerIds: Object.freeze(scope) };
}

// Explicit binary comparison also checks the ASIN snapshot: a reused catalog
// identity cannot silently point a rule task at a different item.
const scopedMatch = `EXISTS (SELECT 1 FROM OPENJSON(@ruleItems)
  WITH (catalogId varchar(50), sellerId varchar(50), asin nvarchar(100)) pin
  WHERE pin.catalogId COLLATE Latin1_General_100_BIN2 = a.Id
    AND pin.sellerId COLLATE Latin1_General_100_BIN2 = a.SellerId
    AND pin.asin COLLATE Latin1_General_100_BIN2 = a.AsinCode)`;

async function pinManagementCatalog(tx, sql, taskId, catalog) {
  const result = await tx.request().input('task', sql.VarChar(50), taskId)
    .input('ruleItems', sql.NVarChar(sql.MAX), JSON.stringify(catalog)).query(`
      INSERT dbo.PemsTaskCatalogItems(Id,TaskInstanceId,SellerId,Marketplace,CatalogId,AsinCode,Brand,SignalCode)
      SELECT REPLACE(CONVERT(varchar(36),NEWID()),'-',''),@task,a.SellerId,'amazon.in',a.Id,a.AsinCode,a.Brand,'RULE_MATCH'
      FROM dbo.Asins a JOIN dbo.Sellers s ON s.Id=a.SellerId
      WHERE s.IsActive=1 AND ${marketplaceSql('s')}='amazon.in' AND a.Status='Active'
        AND ISNULL(a.SellerPauseOwned,0)=0 AND (NULLIF(LTRIM(RTRIM(a.Marketplace)),'') IS NULL OR ${marketplaceSql('a')}='amazon.in')
        AND ${scopedMatch};
      SELECT @@ROWCOUNT AS pinned;`);
  if (result.recordset[0].pinned !== catalog.length) throw taskError('RULES_TASK_SCOPE_CHANGED','The matched catalog has changed before task creation.');
}

// Specialist candidates must exactly match the rule batch. Missing, changed,
// duplicated or already-owned native evidence is not a valid assignment.
function exactCandidates(pins, candidates, {baseline=false}={}) {
  const expected=new Map(pins.map(p=>[p.catalogId,p]));
  if(expected.size!==pins.length||candidates.length!==pins.length)throw taskError('RULES_TASK_SCOPE_CHANGED','The matched products no longer have an exact eligible workflow record.');
  for(const candidate of candidates){
    const pin=expected.get(candidate.catalogId);
    if(!pin||pin.sellerId!==candidate.sellerId||pin.asin!==candidate.asin||
      (baseline&&(!pin.approvedBaselineId||pin.approvedBaselineId!==candidate.baselineId)))throw taskError('RULES_TASK_SCOPE_CHANGED','A matched product or its approved baseline changed before assignment.');
    expected.delete(candidate.catalogId);
  }
  if(expected.size)throw taskError('RULES_TASK_SCOPE_CHANGED','The matched workflow scope is incomplete.');
  return candidates;
}
function routeStatus(candidates) {
  if (!candidates.length) return 'UNAVAILABLE';
  return candidates.length === 1 ? 'READY' : 'AMBIGUOUS';
}

function oneRoute(candidates) {
  const status = routeStatus(candidates);
  if (status === 'UNAVAILABLE') throw taskError('RULES_TASK_ROUTE_UNAVAILABLE','No eligible seller employee and supervisor. Check seller assignment, supervisor, permissions and availability.');
  if (status === 'AMBIGUOUS') throw taskError('RULES_TASK_ROUTE_AMBIGUOUS','Several employee and supervisor pairs qualify. Pin the intended pair in the published template or update seller ownership.');
  return candidates[0];
}

module.exports = { taskError, MAX_ITEMS, MAX_SELLERS, PREFIX, PROFILES, ruleScope, scopedMatch, pinManagementCatalog, exactCandidates, oneRoute, routeStatus };
