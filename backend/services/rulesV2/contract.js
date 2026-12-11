'use strict';

const { byKey, catalog } = require('./sources/registry');
const { options, invalid } = require('./sourceDates');

const operators = Object.freeze({
  text: ['eq', 'ne', 'contains', 'startsWith', 'missing', 'present'],
  number: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'missing', 'present'],
  enum: ['eq', 'ne'],
});
const { actions, taskOptions, alertOptions } = require('./actions');
const metricOperators = new Set(['eq','ne','gt','gte','lt','lte']);
function metricPair(fields, left, right, operator) {
  return typeof right === 'string' && right !== left && metricOperators.has(operator) &&
    Object.hasOwn(fields, left) && Object.hasOwn(fields, right) &&
    fields[left].type === 'number' && fields[right].type === 'number' &&
    Array.isArray(fields[left].compareWith) && fields[left].compareWith.includes(right);
}

function exact(object, keys) {
  if (!object || typeof object !== 'object' || Array.isArray(object) || Object.keys(object).some(k => !keys.includes(k))) {
    throw invalid('Unsupported rule fields.');
  }
}

function id(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,50}$/.test(value) || /^all$/i.test(value)) {
    throw invalid('Select an explicit identity.');
  }
  return value;
}

function text(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) {
    throw invalid('Invalid text value.');
  }
  return value.trim();
}

function typedValue(field, value) {
  if (field.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e12) throw invalid('Enter a valid number.');
    return value;
  }
  if (field.type === 'enum') {
    if (!field.values.includes(value)) throw invalid('Choose a supported value.');
    return value;
  }
  return text(value, 200);
}

function condition(node, fields, depth, state) {
  if (++state.count > 100 || depth > 5) throw invalid('Rule exceeds condition limits.');
  if (node && Object.hasOwn(node, 'children')) {
    exact(node, ['mode', 'children']);
    if (!['ALL', 'ANY'].includes(node.mode) || !Array.isArray(node.children) || !node.children.length || node.children.length > 20) {
      throw invalid('Select a valid condition group.');
    }
    return { mode: node.mode, children: node.children.map(child => condition(child, fields, depth + 1, state)) };
  }

  exact(node, ['field', 'operator', 'value', 'value2', 'valueField']);
  if (typeof node.field !== 'string' || !Object.hasOwn(fields, node.field)) throw invalid('Unsupported data field.');
  const field = fields[node.field];
  if (!operators[field.type].includes(node.operator)) throw invalid('Unsupported condition operator.');
  const result = { field: node.field, operator: node.operator };
  if (Object.hasOwn(node, 'valueField')) {
    if (Object.hasOwn(node, 'value') || Object.hasOwn(node, 'value2') || !metricPair(fields,node.field,node.valueField,node.operator)) {
      throw invalid('Choose a compatible numeric comparison metric without a fixed value.');
    }
    return {...result, valueField:node.valueField};
  }
  if (['missing', 'present'].includes(node.operator)) {
    if (Object.hasOwn(node, 'value') || Object.hasOwn(node, 'value2')) throw invalid('Presence conditions take no values.');
    return result;
  }
  result.value = typedValue(field, node.value);
  if (node.operator === 'between') {
    result.value2 = typedValue(field, node.value2);
    if (result.value > result.value2) throw invalid('Invalid range.');
  } else if (Object.hasOwn(node, 'value2')) throw invalid('Unexpected second value.');
  return result;
}

function normalize(raw) {
  const source = byKey.get(raw?.source);
  if (!source || !actions.includes(raw.action)) throw invalid('Unsupported source or action.');
  if (source.actions && !source.actions.includes(raw.action)) throw invalid('Choose a supported action for this combined source.');
  const keys = ['name', 'source', 'condition', 'action'];
  if (source.temporal === 'window') keys.push('window');
  if (source.temporal === 'snapshot') keys.push('snapshot');
  if (source.key === 'ACCOUNTING_PRICING') keys.push('baselineVersionId');
  if (raw.action === 'CREATE_TASK') keys.push('task', 'sellerScope', 'alert');
  if (raw.action === 'SEND_ALERT') keys.push('sellerScope','alert');
  // sellerIds is optional when sellerScope is ALL_ASSIGNED (backward-compatible configs)
  if (!Object.hasOwn(raw, 'sellerScope')) keys.push('sellerIds');
  exact(raw, keys);
  let scope;
  if (Object.hasOwn(raw, 'sellerScope')) {
    if (raw.sellerScope !== 'ALL_ASSIGNED') throw invalid('Seller scope must be ALL_ASSIGNED when selecting all assigned sellers.');
    scope = { sellerScope: 'ALL_ASSIGNED' };
  } else {
    if (!Array.isArray(raw.sellerIds) || !raw.sellerIds.length || raw.sellerIds.length > 100 || new Set(raw.sellerIds).size !== raw.sellerIds.length) {
      throw invalid('Choose 1 to 100 distinct sellers.');
    }
    scope = { sellerIds: raw.sellerIds.map(id).sort() };
  }
  // Explicit seller rules keep the original serialized property order and version hash.
  return { name: text(raw.name, 120), source: raw.source, ...scope,
    condition: condition(raw.condition, source.fields, 0, { count: 0 }), action: raw.action, ...options(source, raw, id, exact), ...taskOptions(raw.action, raw.task, id), ...alertOptions(raw.action,raw.task,raw.alert) };
}

function evaluate(node, row, fields = catalog.fields) {
  if (node.children) {
    const values = node.children.map(child => evaluate(child, row, fields));
    if (node.mode === 'ALL') return values.includes(false) ? false : values.includes(null) ? null : true;
    return values.includes(true) ? true : values.includes(null) ? null : false;
  }
  const value = row[node.field];
  const missing = value == null || value === '';
  if (node.operator === 'missing') return missing;
  if (node.operator === 'present') return !missing;
  if (missing) return null;
  const field = fields[node.field];
  if (node.field === 'buyBox' && value === 'UNKNOWN' && node.value !== 'UNKNOWN') return null;
  if (field.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) return null;
  const actual = field.type === 'text' ? String(value).toLowerCase() : value;
  let expected;
  if (Object.hasOwn(node, 'valueField')) {
    if (!metricPair(fields,node.field,node.valueField,node.operator)) return null;
    expected = row[node.valueField];
    if (typeof expected !== 'number' || !Number.isFinite(expected)) return null;
  } else expected = field.type === 'text' ? node.value.toLowerCase() : node.value;
  switch (node.operator) {
    case 'eq': return actual === expected;
    case 'ne': return actual !== expected;
    case 'contains': return actual.includes(expected);
    case 'startsWith': return actual.startsWith(expected);
    case 'gt': return actual > expected;
    case 'gte': return actual >= expected;
    case 'lt': return actual < expected;
    case 'lte': return actual <= expected;
    case 'between': return actual >= expected && actual <= node.value2;
    default: return null;
  }
}

module.exports = { fields: catalog.fields, operators, actions, normalize, evaluate, id, invalid };
