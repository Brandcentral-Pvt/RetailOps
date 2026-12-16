'use strict';

const { createHash } = require('node:crypto');
const contract = require('./contract');

const fields = new Map(Object.entries({
  brand: 'brand', category: 'category', currentPrice: 'currentPrice',
  uploadedPrice: 'channelPrice', stockLevel: 'stock', rating: 'rating',
  reviewCount: 'reviews', lqs: 'lqs', bsr: 'bsr', availabilityStatus: 'availability',
}));
const operators = new Map(Object.entries({
  '=': 'eq', '≠': 'ne', '>': 'gt', '>=': 'gte', '<': 'lt', '<=': 'lte',
  between: 'between', contains: 'contains', 'starts with': 'startsWith',
}));
const MAX_SAMPLE = 50;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function decoded(value) {
  // Old builder requests could JSON-encode the Rules array twice.
  for (let i = 0; i < 2 && typeof value === 'string'; i++) value = JSON.parse(value);
  return value;
}

function requireMapping(ok, reason) {
  if (!ok) throw contract.invalid(reason);
}

function join(mode, a, b) {
  // The legacy JS matcher folds conditions left to right. Flatten only adjacent
  // groups with the same operator. SQL prefilter precedence is checked independently.
  return a.mode === mode && Array.isArray(a.children) && a.children.length < 20
    ? { mode, children: [...a.children, b] } : { mode, children: [a, b] };
}

function numeric(value) {
  requireMapping((typeof value === 'string' && value.trim() !== '') || typeof value === 'number',
    'A numeric comparison has a missing or invalid value.');
  const n = Number(value);
  requireMapping(Number.isFinite(n) && Math.abs(n) <= 1e12, 'A numeric comparison exceeds the supported range.');
  requireMapping(Number(n.toFixed(4)) === n, 'The old SQL filter rounds this comparison to four decimal places.');
  return n;
}

function toLeaf(condition) {
  const { attribute, value, value2 } = condition;
  const field = fields.get(attribute);
  requireMapping(field, 'A condition uses a field without an equivalent catalog measurement (' + attribute + ').');
  const operator = operators.get(condition.operator);
  const type = contract.fields[field].type;
  requireMapping(contract.operators[type].includes(operator),
    'A condition uses an unsupported comparison (' + attribute + ' / ' + condition.operator + ').');
  if (type === 'number') {
    // The old JS matcher handles numeric 0 and 1 as booleans when the stored
    // operand is the number 0 or 1. It then rejects every ordering operation.
    requireMapping(!([0, 1].includes(value) && !['eq', 'ne'].includes(operator)),
      'A stored numeric 0 or 1 uses legacy boolean comparison behaviour.');
    return { field, operator, value: numeric(value), ...(operator === 'between' && { value2: numeric(value2) }) };
  }
  requireMapping(typeof value === 'string' && value.length > 0 && value.trim() === value,
    'A text comparison has an empty or padded value.');
  return { field, operator, value };
}

function activeRules(row) {
  const rules = decoded(row.Rules);
  requireMapping(Array.isArray(rules) && rules.length, 'There are no usable stored rules.');
  requireMapping(rules.every(rule => record(rule) && [true, false, 1, 0, null, undefined].includes(rule.isActive)),
    'A stored rule has an invalid enabled state.');
  const active = rules.filter(rule => rule.isActive);
  requireMapping(active.length && active.length <= 20, 'Use between 1 and 20 enabled rules.');
  for (const rule of active) {
    requireMapping(Array.isArray(rule.conditions) && rule.conditions.length && rule.conditions.length <= 20,
      'Each enabled rule needs between 1 and 20 conditions.');
    requireMapping(rule.conditions.every(c => record(c) && typeof c.attribute === 'string' &&
      typeof c.operator === 'string' && [undefined, null, '', 'AND', 'OR'].includes(c.logicalOp)),
      'An enabled rule has an invalid condition or logical operator.');
  }
  return active;
}

function selectedSeller(row, rules) {
  if (row.SellerId != null && row.SellerId !== '') return contract.id(row.SellerId);
  // A seller equality constrains the entire rule only when it is mandatory.
  // A finite list of today's sellers cannot replace an unrestricted legacy rule.
  const ids = rules.map(rule => {
    requireMapping(rule.conditions.slice(1).every(c => (c.logicalOp || 'AND') === 'AND'),
      'The legacy rule covers an open seller portfolio. Select an explicit seller in the legacy definition.');
    const scopes = rule.conditions.filter(c => c.attribute === 'seller' && c.operator === '=');
    requireMapping(scopes.length && scopes.every(c => c.value === scopes[0].value),
      'The legacy rule covers an open seller portfolio. Select an explicit seller in the legacy definition.');
    return contract.id(scopes[0].value);
  });
  requireMapping(ids.every(id => id === ids[0]), 'The enabled branches cover different seller portfolios.');
  return ids[0];
}

function toBranch(rule, sellerId) {
  let tree;
  const hasSellerCondition = rule.conditions.some(c => c.attribute === 'seller');
  if (hasSellerCondition) {
    requireMapping(rule.conditions.slice(1).every(c => (c.logicalOp || 'AND') === 'AND') &&
      rule.conditions.filter(c => c.attribute === 'seller').every(c => c.operator === '=' && c.value === sellerId),
      'The seller condition cannot be represented by the replacement seller selection.');
  }
  for (const c of rule.conditions) {
    if (c.attribute === 'seller') continue;
    const leaf = toLeaf(c);
    tree = tree ? join(c.logicalOp === 'OR' ? 'ANY' : 'ALL', tree, leaf) : leaf;
  }
  requireMapping(tree, 'A seller-only branch needs a product condition.');
  return tree;
}

function assess(row, { templateVersionId } = {}) {
  const result = { status: 'BLOCKED', reasons: [], warnings: [], legacyActions: [], sellerIds: [], config: null };
  try {
    const rules = activeRules(row);
    result.legacyActions = [...new Set(rules.map(rule => typeof rule.action?.actionType === 'string' ?
      rule.action.actionType : 'Unspecified'))];
    requireMapping(['ASIN', 'Product'].includes(row.Type), 'Only legacy ASIN and Product rules have a catalog equivalent.');
    const sellerId = selectedSeller(row, rules);
    result.sellerIds = [sellerId];
    const scope = decoded(row.Scope);
    requireMapping(scope == null || (record(scope) && scope.applyTo === 'all' && Object.keys(scope).length === 1),
      'The stored scope has extra restrictions that require manual review.');
    requireMapping(!row.ConflictResolution || row.ConflictResolution === 'first', 'The rule has a custom conflict policy.');
    requireMapping(!row.EmailOnRun && !row.EmailOnAction, 'This rule requests email delivery.');
    for (const v of [row.Conditions, row.Actions]) {
      const extra = decoded(v);
      requireMapping(extra == null || (typeof extra === 'object' && Object.keys(extra).length === 0),
        'This definition also contains separate conditions or actions that need manual review.');
    }
    const branches = rules.map(rule => toBranch(rule, sellerId));
    requireMapping(rules.every(rule => rule.action?.actionType === 'create_task'),
      'Only standard task creation can be replaced with an approved task template.');
    requireMapping(rules.every(({ action }) => (!action.priority || String(action.priority).toLowerCase() === 'medium') &&
      !action.value && Object.keys(action).every(k => ['actionType', 'priority', 'value'].includes(k))),
      'The legacy task uses custom priority, routing or action settings.');
    const draft = { name: row.Name, source: 'AMAZON_CATALOG', sellerIds: [sellerId],
      condition: branches.length === 1 ? branches[0] : { mode: 'ANY', children: branches } };
    // Validate field bounds and group depth even before the manager chooses a template.
    const validated = contract.normalize({ ...draft, action: 'REPORT' });
    result.mappedCondition = validated.condition;
    result.warnings.push('The replacement uses the selected template for assignment, deadlines and repeat matches.',
      'Future runs check active Amazon.in catalog rows. Missing measurements remain unknown.');
    if (row.IsAutomated) result.warnings.push('The old trigger requires a separate review before automatic runs resume.');
    if (!templateVersionId) {
      result.status = 'NEEDS_TEMPLATE';
      return result;
    }
    result.config = contract.normalize({ ...draft, action: 'CREATE_TASK', task: { templateVersionId } });
    result.status = 'READY';
  } catch (error) {
    if (!(error instanceof SyntaxError) && error.status !== 400) throw error;
    result.reasons.push(error instanceof SyntaxError ? 'A stored rule setting contains invalid JSON.' : error.message);
  }
  return result;
}

function summarize(legacyRows, nextRows) {
  const rows = new Map();
  function entry(row) {
    const key = JSON.stringify([row.sellerId, row.catalogId]);
    if (!rows.has(key)) rows.set(key, { sellerId: row.sellerId, catalogId: row.catalogId, asin: row.asin ?? null });
    return rows.get(key);
  }
  for (const row of legacyRows) entry(row).legacy = row;
  for (const row of nextRows) entry(row).next = row;
  const result = { equal: false, legacyEligible: legacyRows.length, legacyEvaluated: 0, legacyMatched: 0,
    v2Evaluated: nextRows.length, v2Matched: 0, v2Unknown: 0, legacyOnly: 0, v2Only: 0,
    scopeOnlyLegacy: 0, scopeOnlyV2: 0, differences: [] };
  const identities = [];
  const difference = (kind, row) => {
    if (result.differences.length < MAX_SAMPLE) result.differences.push({
      kind, sellerId: row.sellerId, catalogId: row.catalogId, asin: row.asin,
    });
  };
  for (const key of [...rows.keys()].sort()) {
    const row = rows.get(key), legacy = row.legacy, next = row.next;
    const matched = next?.verdict === 'MATCHED';
    if (legacy?.candidate) result.legacyEvaluated++;
    if (legacy?.matched) result.legacyMatched++;
    if (matched) result.v2Matched++;
    if (next?.verdict === 'UNKNOWN') result.v2Unknown++;
    if (!next) { result.scopeOnlyLegacy++; difference('SCOPE_ONLY_LEGACY', row); }
    if (!legacy) { result.scopeOnlyV2++; difference('SCOPE_ONLY_V2', row); }
    if (legacy?.matched && !matched) { result.legacyOnly++; difference('MATCH_ONLY_LEGACY', row); }
    if (!legacy?.matched && matched) { result.v2Only++; difference('MATCH_ONLY_V2', row); }
    identities.push([row.sellerId, row.catalogId, row.asin, next?.sku ?? null,
      legacy ? [legacy.candidate, legacy.matched] : null, next?.verdict ?? null, next?.evidence ?? null]);
  }
  result.equal = result.scopeOnlyLegacy + result.scopeOnlyV2 + result.legacyOnly + result.v2Only === 0;
  result.digest = hash(identities);
  return result;
}

// The caller supplies the same SERIALIZABLE transaction for review and handoff.
// Only the original executor's pure predicate helpers are used here. Both SQL
// eligibility sets are complete and locked; no preview, action or log writer runs.
async function compare(tx, sql, row, config) {
  const candidate = assess(row, { templateVersionId: config?.task?.templateVersionId });
  requireMapping(candidate.status === 'READY' && hash(candidate.config) === hash(contract.normalize(config)),
    'The proposed replacement no longer matches the legacy definition.');
  const engine = require('../rulesetEngineService');
  const catalog = require('./catalog');
  const rules = activeRules(row);
  const filter = engine.buildSqlFilter(rules);
  const columns = [...new Set(rules.flatMap(rule => rule.conditions.map(c => engine.RULE_ATTRIBUTE_COLUMNS[c.attribute])))];
  const req = tx.request().input('sellerId', sql.VarChar, candidate.sellerIds[0]);
  for (const [key, value] of Object.entries(filter.params)) {
    req.input(key, typeof value === 'number' ? sql.Decimal(18, 4) : sql.NVarChar, value);
  }
  const extra = columns.filter(col => !['SellerId', 'AsinCode'].includes(col)).map(col => ', a.' + col).join('');
  const { recordset } = await req.query(`SELECT TOP (${catalog.MAX + 1}) a.Id, a.SellerId, a.AsinCode${extra},
      CASE WHEN 1=1 ${filter.sql} THEN 1 ELSE 0 END AS passedFilter
    FROM dbo.Asins a WITH (HOLDLOCK)
    WHERE a.SellerId = @sellerId AND a.Status IN ('Active','Error') ORDER BY a.SellerId, a.Id`);
  requireMapping(recordset.length <= catalog.MAX, 'The legacy seller portfolio exceeds the 50000-row comparison limit.');
  const legacyRows = recordset.map(raw => {
    const entity = engine.legacyAsinEntity(raw), passed = Boolean(raw.passedFilter);
    return { sellerId: raw.SellerId, catalogId: raw.Id, asin: raw.AsinCode, candidate: passed,
      matched: passed && rules.some(rule => engine.evaluateRule(rule, entity)) };
  });
  const next = await catalog.evaluateRun(tx, sql, candidate.config);
  return summarize(legacyRows, next.items);
}

module.exports = { assess, compare, summarize };
