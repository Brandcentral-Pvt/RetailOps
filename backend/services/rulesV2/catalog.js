'use strict';

const { featuredOfferWinSql } = require('../../utils/buyBoxUtils');
const security = require('../sellerSecurity');
const { evaluate, id } = require('./contract');
const { byKey, catalog } = require('./sources/registry');
const { resolveDates } = require('./sourceDates');
const { receiptFor, taskOptions } = require('./actions');

const MAX = 50000;
const SAMPLE = 100;
const PREVIEW_MAX = 500;
const identity = 'a.Id AS catalogId, a.SellerId AS sellerId, a.AsinCode AS asin, a.Sku AS sku, s.Name AS sellerName';
const catalogFrom = `
  FROM dbo.Asins a
  JOIN dbo.Sellers s ON s.Id = a.SellerId`;
const catalogWhere = `
  WHERE s.Id IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@ids))
    AND s.IsActive = 1 AND ${security.marketplaceSql('s')} = 'amazon.in'
    AND (NULLIF(LTRIM(RTRIM(a.Marketplace)), '') IS NULL OR ${security.marketplaceSql('a')} = 'amazon.in')
    AND a.Status = 'Active' AND ISNULL(a.SellerPauseOwned, 0) = 0`;
const scope = catalogFrom + catalogWhere;
const catalogColumns = {
  brand: 'a.Brand', category: 'a.Category', title: 'a.Title',
  currentPrice: 'TRY_CONVERT(float,a.CurrentPrice)', channelPrice: 'TRY_CONVERT(float,a.UploadedPrice)',
  stock: 'TRY_CONVERT(float,a.StockLevel)', rating: 'TRY_CONVERT(float,a.Rating)',
  reviews: 'TRY_CONVERT(float,a.ReviewCount)', lqs: 'TRY_CONVERT(float,a.LQS)', bsr: 'TRY_CONVERT(float,a.BSR)',
  availability: 'a.AvailabilityStatus', status: 'a.Status',
  buyBox: `CASE ${featuredOfferWinSql('a', { hasMerchantId: true })}
    WHEN 1 THEN 'WON' WHEN 0 THEN 'LOST' ELSE 'UNKNOWN' END`,
};
const integrityError = () => Object.assign(new Error('Source evidence has an inconsistent catalog identity.'), {
  status: 503, code: 'RULES_SOURCE_INTEGRITY',
});

function conditionFields(condition, fields = new Set()) {
  if (condition.children) {
    for (const child of condition.children) conditionFields(child, fields);
  } else {
    fields.add(condition.field);
    if (condition.valueField) fields.add(condition.valueField);
  }
  return fields;
}

async function evaluatePortfolio(tx, sql, config, now, visit, requiredFields, preview = false, coverage = 'sample') {
  const adapter = byKey.get(config.source);
  const dates = resolveDates(config, now);
  const request = () => tx.request().input('ids', sql.NVarChar(sql.MAX), JSON.stringify(config.sellerIds));
  const isCatalog = adapter === catalog;
  const combined = Array.isArray(adapter.componentSources);
  const hasCatalog = isCatalog || combined;
  const evidenceAdapters = combined ? adapter.componentSources.filter(key => key !== catalog.key).map(key => byKey.get(key)) : isCatalog ? [] : [adapter];
  const pinPricing=config.source==='ACCOUNTING_PRICING'&&config.action==='CREATE_TASK'&&config.task?.templateVersionId===config.baselineVersionId;
  if (adapter.actions && !adapter.actions.includes(config.action)) {
    throw Object.assign(new Error('Choose a supported action for this combined source.'), {status:400,code:'RULES_INVALID'});
  }
  if (combined && config.buyBox) {
    throw Object.assign(new Error('Combined task rules require an approved management request template.'), {status:400,code:'RULES_INVALID'});
  }
  // The preview sample shows all catalog fields. A persisted run only needs its
  // condition fields, so a stock-only run can skip reading titles or classifying ownership.
  const columns = [identity];
  if (hasCatalog) {
    for (const [field, expression] of Object.entries(catalogColumns)) {
      if (field === 'buyBox' && config.buyBox) continue;
      if (!requiredFields || requiredFields.has(field)) columns.push(expression + ' AS ' + field);
    }
  }
  // All reads run in the caller's serializable transaction. Check the portfolio limit
  // before asking the source to aggregate any facts or build the preview sample.
  // In preview mode only a bounded sample is loaded so the UI stays responsive.
  const sampledPreview=preview&&coverage==='sample';
  const limit = sampledPreview ? PREVIEW_MAX : MAX + 1;
  const rows = config.buyBox
    ? await require('./buyBoxPortfolio').selectCandidates(tx,sql,{sellerIds:config.sellerIds,
        buyBox:config.buyBox,ruleId:preview?null:config.ruleId,columns,from:catalogFrom,where:catalogWhere,limit})
    : (await request().query(`
      SELECT TOP (${limit}) ${columns.join(', ')}
      ${scope} ORDER BY a.SellerId, a.Id;`)).recordset;
  if (!sampledPreview && rows.length > MAX) throw Object.assign(new Error(
    config.sellerScope==='ALL_ASSIGNED'?'The rule exceeds the 50,000 candidate-row limit. Review portfolio processing capacity; all-seller scope must not be narrowed silently.':'The rule exceeds the 50,000 candidate-row limit. Split the seller selection before running it.'),
    {status:400,code:'RULES_PORTFOLIO_LIMIT',limit:MAX});
  const byId = new Map();
  for (const row of rows) {
    if (typeof row.catalogId !== 'string' || !row.catalogId.trim() ||
        typeof row.sellerId !== 'string' || !row.sellerId.trim() || byId.has(row.catalogId)) {
      throw integrityError();
    }
    byId.set(row.catalogId, row);
  }
  for (const evidenceAdapter of rows.length ? evidenceAdapters : []) {
    // Non-catalog adapters must evaluate the same pinned catalog rows, even
    // when a preview samples only the first 500 products in a larger portfolio.
    const query = request().input('catalogIds', sql.NVarChar(sql.MAX), JSON.stringify(rows.map(row=>row.catalogId)));
    const declarations = [];
    const boundDates = evidenceAdapter.temporal === 'current' ? {} : config.window ? { ...dates, asOfDate: dates.endDate } : dates;
    for (const [key, value] of Object.entries(boundDates)) {
      if (key === 'maxAgeDays') {
        query.input(key, sql.Int, value);
      } else {
        // The application connection can use local time. Passing an ISO string
        // avoids a driver converting midnight UTC to yesterday's calendar date.
        query.input(key + 'Iso', sql.Char(10), value);
        declarations.push(`DECLARE @${key} date = CONVERT(date, @${key}Iso, 23);`);
      }
    }
    if (config.baselineVersionId) query.input('baselineVersionId', sql.VarChar(50), config.baselineVersionId);
    const evidence = await query.query(`${declarations.join('\n')}
;WITH eligible AS (SELECT ${identity} ${scope}
      AND a.Id IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@catalogIds)))\n${evidenceAdapter.query}`);
    const seen = new Set();
    const fields = Object.keys(evidenceAdapter.fields);
    for (const record of evidence.recordset) {
      const row = byId.get(record.catalogId);
      if (!row || seen.has(record.catalogId)) throw integrityError();
      seen.add(record.catalogId);
      for (const field of fields) row[field] = record[field] ?? null;
      if(pinPricing)row.approvedBaselineId=record.approvedBaselineId??null;
    }
    for (const row of rows) {
      if (!seen.has(row.catalogId)) for (const field of fields) row[field] = null;
    }
  }
  let matched = 0, unknown = 0;
  for (const row of rows) {
    if (config.buyBox && !['WON','LOST','UNKNOWN'].includes(row.buyBox)) throw integrityError();
    let result = evaluate(config.condition, row, adapter.fields);
    // A specialist price task must have real approved-price evidence, even
    // when an OR condition or an explicit missing-value condition matches.
    if(pinPricing&&result===true&&!row.approvedBaselineId)result=null;
    // A recovery template also requires a recorded competing offer. Preserve
    // unknown ownership so a missing observation cannot clear an open incident.
    if (config.buyBox && row.buyBox === 'WON') result = false;
    if (config.buyBox && row.buyBox === 'UNKNOWN') result = null;
    const verdict = result === null ? 'UNKNOWN' : result ? 'MATCHED' : 'UNMATCHED';
    if (verdict === 'MATCHED') matched++;
    if (verdict === 'UNKNOWN') unknown++;
    visit(row, verdict);
  }
  return {
    evaluated: rows.length, matched, unmatched: rows.length - matched - unknown, unknown,
    metadata: { source: isCatalog ? 'STORED_CATALOG' : adapter.key,
      liveProof: false, temporal: adapter.temporal, timeZone: 'Asia/Kolkata', ...dates,
      ...(combined && {componentSources:[...adapter.componentSources],catalogObservation:'CURRENT_STORED'}),
      ...(config.buyBox && {evaluationScope:preview?'BUY_BOX_LOSSES':'BUY_BOX_LOSSES_AND_OPEN_INCIDENTS'}) },
  };
}

async function preview(tx, sql, config, now = Date.now(), matchedBySeller, coverage = 'sample') {
  if (!['sample','full'].includes(coverage)) throw Object.assign(new Error('Choose sample or full preview.'),{status:400,code:'RULES_INVALID'});
  const sample = [];
  const { metadata, ...counts } = await evaluatePortfolio(tx, sql, config, now, (row, verdict) => {
    if (verdict === 'MATCHED') {
      if (sample.length < SAMPLE) sample.push(row);
      if (matchedBySeller) matchedBySeller.set(row.sellerId, (matchedBySeller.get(row.sellerId) || 0) + 1);
    }
  }, coverage==='full'?conditionFields(config.condition):undefined, true, coverage);
  return { ...counts, sample, sampleLimit: SAMPLE, previewLimit: coverage==='full'?MAX:PREVIEW_MAX,
    previewCoverage:coverage,previewMayBePartial: coverage==='sample' && counts.evaluated >= PREVIEW_MAX, ...metadata };
}

async function evaluateRun(tx, sql, config, now = Date.now()) {
  const receipt = receiptFor(config.action);
  taskOptions(config.action, config.task, id);
  const fields = conditionFields(config.condition);
  const items = [];
  const summary = await evaluatePortfolio(tx, sql, config, now, (row, verdict) => {
    const evidence = config.buyBox ? { buyBox: row.buyBox } : {};
    if(config.source==='ACCOUNTING_PRICING'&&config.action==='CREATE_TASK'&&config.task?.templateVersionId===config.baselineVersionId){
      evidence.approvedBaselineId=row.approvedBaselineId??null;
      if(verdict==='MATCHED')id(evidence.approvedBaselineId);
    }
    for (const field of fields) {
      const value = row[field] ?? null;
      // Refuse values JSON cannot represent faithfully in the durable evidence.
      if (value !== null && typeof value !== 'string' && !Number.isFinite(value)) {
        throw Object.assign(new Error('Rule evidence contains an unsupported value.'), {
          status: 503, code: 'RULES_SOURCE_INTEGRITY',
        });
      }
      evidence[field] = value;
    }
    items.push({ catalogId: row.catalogId, sellerId: row.sellerId, asin: row.asin ?? null, sku: row.sku ?? null,
      verdict, evidence, action: verdict === 'MATCHED' ? receipt : null });
  }, fields);
  return { ...summary, items };
}

module.exports = { preview, evaluateRun, MAX, SAMPLE };
