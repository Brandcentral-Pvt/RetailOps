'use strict';

const { createHash } = require('node:crypto');
const registry = require('./profileRegistry');
const guidedActivity = require('./guidedActivityPolicy');

const routingPolicy=require('./r25RoutingPolicy');
const POLICY_SECTIONS = Object.freeze(['assignment', 'schedule', 'deadlines', 'sources', 'evidence', 'completion', 'review', 'escalation']);
const ITEM_KINDS = Object.freeze(['CATALOG_ITEM', 'PRICE_ROW', 'ORDER_SHIPMENT', 'PO_LINE', 'CASE', 'COMMUNICATION', 'CONTENT_CHANGE', 'REPORT_SECTION', 'ATTACHMENT']);
const OUTPUT_KINDS = Object.freeze(['TEXT', 'DECIMAL', 'BOOLEAN', 'DATE', 'EVIDENCE', 'LINK', ...ITEM_KINDS]);
const EVIDENCE_KINDS = Object.freeze(['FILE', 'SOURCE_SNAPSHOT', 'EXTERNAL_RECEIPT', 'MANUAL_ATTESTATION']);
const invalid = message => Object.assign(new Error(message), { code: 'TASKS_CONTRACT_INVALID', status: 400 });
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const present = value => value !== undefined && value !== null;

function keys(value, allowed, label = 'contract') {
  if (!plain(value)) throw invalid(`Unsupported ${label} properties.`);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).some(name => typeof name !== 'string' || !allowed.includes(name) ||
      !descriptors[name].enumerable || !Object.hasOwn(descriptors[name], 'value') || descriptors[name].value === undefined)) {
    throw invalid(`Unsupported ${label} properties.`);
  }
}
function text(value, label, max = 200, min = 1) {
  if (typeof value !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw invalid(`Invalid ${label}.`);
  const out = value.trim();
  if (out.length < min || out.length > max) throw invalid(`Invalid ${label} length.`);
  return out;
}
function id(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,50}$/.test(value) || /^(all|none)$/i.test(value)) throw invalid('A valid internal identifier is required.');
  return value;
}
function key(value, label = 'key', max = 80) {
  const out = text(value, label, max);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(out)) throw invalid(`Invalid ${label}.`);
  return out;
}
function externalId(value, label, max = 200) {
  const out = text(value, label, max);
  // Imported identifiers are opaque data, not spreadsheet formula payloads,
  // fetch URLs or path traversal. Case is retained for external identity.
  if (/^[=+\-@]/.test(out) || /[\r\n\t<>]/.test(out) || /:\/\/|^(?:https?|ftp|file|data|javascript|vbscript):|^[\/\\]{2}/i.test(out) ||
      /(?:^|[\/\\])\.\.(?:[\/\\]|$)/.test(out)) throw invalid(`Invalid ${label}.`);
  return out;
}
function utc(value) {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) throw invalid('Use an exact UTC timestamp including milliseconds.');
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString() !== value) throw invalid('Invalid UTC timestamp.');
  return value;
}
function revision(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value >= 2147483647) throw invalid('Invalid expected revision.');
  return value;
}
function integer(value, label, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw invalid(`Invalid ${label}.`);
  return value;
}
function choice(value, values, label) {
  if (!values.includes(value)) throw invalid(`Invalid ${label}.`);
  return value;
}
function optional(value, validate) { return present(value) ? validate(value) : null; }
function array(value, label, max) {
  if (!Array.isArray(value) || value.length > max) throw invalid(`Invalid ${label} collection.`);
  const descriptors = Object.getOwnPropertyDescriptors(value), names = Reflect.ownKeys(descriptors);
  if (names.length !== value.length + 1 || names.some(name => typeof name !== 'string' ||
      (name !== 'length' && (!/^(?:0|[1-9]\d*)$/.test(name) || Number(name) >= value.length ||
       !descriptors[name].enumerable || !Object.hasOwn(descriptors[name], 'value'))))) {
    throw invalid(`Invalid ${label} collection.`);
  }
  return Array.from({ length: value.length }, (_, index) => descriptors[index].value);
}
function list(value, validate, label, max = 100) {
  const out = array(value, label, max).map(validate);
  if (new Set(out.map(item => JSON.stringify(item))).size !== out.length) throw invalid(`Duplicate ${label}.`);
  return out;
}
function sortedIds(value, label) { return list(value, id, label, 100).sort(); }
function decimal(value, label, signed = false) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) throw invalid(`Invalid ${label}.`);
    value = String(value);
  }
  const pattern = signed ? /^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,6})?$/ : /^(?:0|[1-9]\d{0,14})(?:\.\d{1,6})?$/;
  if (typeof value !== 'string' || !pattern.test(value)) throw invalid(`Invalid ${label} decimal.`);
  const result = value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return result === '-0' ? '0' : result;
}

function canonical(value) {
  const ancestors = new Set();
  let nodes = 0;
  function visit(item, depth) {
    if (++nodes > 6000 || depth > 12) throw invalid('Contract structure exceeds its limits.');
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'string') {
      if (item.length > 32768 || /\u0000/.test(item)) throw invalid('Contract text exceeds its limits.');
      return item;
    }
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (!Array.isArray(item) && !plain(item)) throw invalid('Contracts contain JSON data only.');
    if (ancestors.has(item)) throw invalid('Circular contract data is not supported.');
    ancestors.add(item);
    let out;
    if (Array.isArray(item)) {
      out = array(item, 'contract array', 1000).map(entry => visit(entry, depth + 1));
    } else {
      const descriptors = Object.getOwnPropertyDescriptors(item);
      const names = Reflect.ownKeys(descriptors);
      if (names.length > 200 || names.some(name => typeof name !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(name) ||
          !descriptors[name].enumerable || !Object.hasOwn(descriptors[name], 'value'))) throw invalid('Unsupported contract data property.');
      names.sort();
      out = Object.fromEntries(names.map(name => [name, visit(descriptors[name].value, depth + 1)]));
    }
    ancestors.delete(item);
    return out;
  }
  return visit(value, 0);
}
function seal(value, maxBytes = 128 * 1024) {
  const normalized = canonical(value), json = JSON.stringify(normalized);
  if (Buffer.byteLength(json, 'utf8') > maxBytes) throw invalid('Contract exceeds its byte limit.');
  return { value: normalized, json, hash: createHash('sha256').update(json).digest('hex') };
}
function hash(value) { return seal(value).hash; }

function provenance(input) {
  keys(input, ['fileName', 'sha256', 'sheet', 'rowStart', 'rowEnd'], 'source provenance');
  const fileName = text(input.fileName, 'source filename', 255);
  if (/[\/\\\r\n\t]/.test(fileName) || fileName === '.' || fileName === '..') throw invalid('Source provenance requires a filename, not a path.');
  if (typeof input.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.sha256)) throw invalid('Source file SHA-256 is required.');
  const rowStart = integer(input.rowStart, 'first source row', 1, 1048576);
  const rowEnd = integer(input.rowEnd, 'last source row', rowStart, 1048576);
  return { fileName, sha256: input.sha256, sheet: text(input.sheet, 'source sheet', 128), rowStart, rowEnd };
}

function sourceAlias(input) {
  keys(input, ['namespace', 'sourceTaskId', 'variantKey', 'profileKey', 'reason'], 'source alias');
  const namespace = key(input.namespace, 'source namespace', 60).toUpperCase();
  const sourceTaskId = key(input.sourceTaskId, 'source task ID', 80).toUpperCase();
  const target = registry.profile(input.profileKey);
  const variantKey = input.variantKey === undefined ? '' : text(input.variantKey, 'source variant', 50, 0);
  if (sourceTaskId === 'DLY-0012' && !variantKey) throw Object.assign(new Error('DLY-0012 requires an explicit report variant.'), { code: 'TASKS_PROFILE_AMBIGUOUS', status: 409 });
  if (namespace === 'WORKBOOK' || registry.PROFILE_LIST.some(profile => profile.sourceTaskId === sourceTaskId)) {
    registry.resolveProfile({ profileKey: target.profileKey, sourceTaskId, variantKey });
  } else if (variantKey && variantKey !== target.variantKey) throw invalid('The alias variant does not match its target profile.');
  if (sourceTaskId === 'BBX-001' && target.profileKey !== 'BUY_BOX_RECOVERY') throw invalid('The reviewed BBX-001 legacy alias belongs to Buy Box recovery.');
  if (/^DLY-0012-[12]$/.test(sourceTaskId) && !['ADS_WALLET_REPORT', 'GMS_DAILY_REPORT'].includes(target.profileKey)) throw invalid('A historical report alias requires an explicit report profile target.');
  return { namespace, sourceTaskId, variantKey, profileKey: target.profileKey, reason: text(input.reason, 'alias mapping reason', 1000, 5) };
}

function timeZone(value) {
  const out = text(value, 'time zone', 80);
  if (!/^[A-Za-z][A-Za-z0-9_+\/-]*$/.test(out)) throw invalid('Invalid IANA time zone.');
  try { new Intl.DateTimeFormat('en', { timeZone: out }).format(new Date(0)); } catch { throw invalid('Invalid IANA time zone.'); }
  return out;
}
function localTime(value) {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw invalid('Use local time HH:mm.');
  return value;
}
function policy(input) {
  keys(input, POLICY_SECTIONS, 'policy');
  const out = Object.fromEntries(POLICY_SECTIONS.map(section => [section, null]));
  if (present(input.assignment)) {
    const v = input.assignment;
    keys(v, ['strategy', 'assigneeIds', 'ownerId'], 'assignment policy');
    out.assignment = { strategy: optional(v.strategy, x => choice(x, ['EXPLICIT', 'SELLER_OWNER', 'MANAGER_ASSIGNMENT'], 'assignment strategy')),
      assigneeIds: optional(v.assigneeIds, x => sortedIds(x, 'assignees')), ownerId: optional(v.ownerId, id) };
  }
  if (present(input.schedule)) {
    const v = input.schedule;
    keys(v, ['frequency', 'timeZone', 'calendarId', 'localTime', 'weekdays', 'monthDay', 'eventKey', 'missedRun'], 'schedule policy');
    const frequency = optional(v.frequency, x => choice(x, ['MANUAL', 'DAILY', 'WEEKLY', 'TWICE_WEEKLY', 'MONTHLY', 'EVENT'], 'frequency'));
    const weekdays = optional(v.weekdays, x => list(x, d => integer(d, 'ISO weekday', 1, 7), 'weekdays', 7).sort((a, b) => a - b));
    if (weekdays && !['WEEKLY', 'TWICE_WEEKLY'].includes(frequency)) throw invalid('Weekdays require a weekly cadence.');
    if (frequency === 'TWICE_WEEKLY' && weekdays && weekdays.length !== 2) throw invalid('Twice-weekly work requires exactly two weekdays.');
    if (present(v.monthDay) && frequency !== 'MONTHLY') throw invalid('Month day requires a monthly cadence.');
    if (present(v.eventKey) && frequency !== 'EVENT') throw invalid('Event identity requires an event cadence.');
    if (['MANUAL', 'EVENT'].includes(frequency) && present(v.localTime)) throw invalid('Manual/event cadence does not define a recurring local time.');
    out.schedule = { frequency, timeZone: optional(v.timeZone, timeZone), calendarId: optional(v.calendarId, id),
      localTime: optional(v.localTime, localTime), weekdays, monthDay: optional(v.monthDay, x => integer(x, 'month day', 1, 31)),
      eventKey: optional(v.eventKey, x => key(x, 'event key')), missedRun: optional(v.missedRun, x => choice(x, ['SKIP', 'DEFER', 'MANUAL_REPLAY'], 'missed-run policy')) };
  }
  if (present(input.deadlines)) {
    const v = input.deadlines;
    keys(v, ['workingMinutes', 'responseMinutes', 'outcomeMinutes'], 'deadline policy');
    out.deadlines = Object.fromEntries(['workingMinutes', 'responseMinutes', 'outcomeMinutes'].map(k => [k, optional(v[k], x => integer(x, k, 1, 525600))]));
  }
  if (present(input.sources)) {
    const v = input.sources;
    keys(v, ['mode', 'allowedSourceKeys', 'maxAgeMinutes', 'minimumCoveragePct'], 'source policy');
    out.sources = { mode: optional(v.mode, x => choice(x, ['INTEGRATED', 'IMPORTED', 'MANUAL'], 'source operating mode')),
      allowedSourceKeys: optional(v.allowedSourceKeys, x => list(x, y => key(y, 'approved source key'), 'source keys', 50).sort()),
      maxAgeMinutes: optional(v.maxAgeMinutes, x => integer(x, 'source age', 1, 525600)),
      minimumCoveragePct: optional(v.minimumCoveragePct, x => integer(x, 'coverage percentage', 0, 100)) };
  }
  if (present(input.evidence)) {
    const v = input.evidence;
    keys(v, ['requiredKinds', 'minimumCount', 'maxAgeMinutes', 'sharedFileMinimum'], 'evidence policy');
    out.evidence = { requiredKinds: optional(v.requiredKinds, x => list(x, y => choice(y, EVIDENCE_KINDS, 'evidence kind'), 'evidence kinds', 4).sort()),
      minimumCount: optional(v.minimumCount, x => integer(x, 'required evidence count', 0, 100)),
      maxAgeMinutes: optional(v.maxAgeMinutes, x => integer(x, 'evidence age', 1, 525600)) };
    if(present(v.sharedFileMinimum))out.evidence.sharedFileMinimum=integer(v.sharedFileMinimum,'required shared files',0,20);
  }
  if (present(input.completion)) {
    const v = input.completion;
    keys(v, ['mode', 'requiredOutputKeys', 'criteria'], 'completion policy');
    out.completion = { mode: optional(v.mode, x => choice(x, ['DELIVERABLES', 'MONITORING_DISPOSITION', 'VERIFIED_RECOVERY'], 'completion mode')),
      requiredOutputKeys: optional(v.requiredOutputKeys, x => list(x, y => key(y, 'required output key', 64), 'output keys', 200).sort()),
      criteria: optional(v.criteria, x => text(x, 'completion criteria', 3000, 5)) };
  }
  if (present(input.review)) {
    const v = input.review;
    keys(v, ['mode', 'reviewerId', 'fallbackQueue', 'routing'], 'review policy');
    out.review = { mode: optional(v.mode, x => choice(x, ['HUMAN', 'SYSTEM_FIRST', 'NONE'], 'review mode')),
      reviewerId: optional(v.reviewerId, id), fallbackQueue: optional(v.fallbackQueue, x => key(x, 'review fallback queue')) };
    if(present(v.routing))out.review.routing=choice(v.routing,['SUPERVISOR'],'review routing');
    if (out.review.mode === 'NONE' && (out.review.reviewerId || out.review.fallbackQueue)) throw invalid('A disabled review policy cannot assign a reviewer or queue.');
  }
  if (present(input.escalation)) {
    const v = input.escalation;
    keys(v, ['ownerId', 'fallbackQueue', 'afterMinutes'], 'escalation policy');
    out.escalation = { ownerId: optional(v.ownerId, id), fallbackQueue: optional(v.fallbackQueue, x => key(x, 'escalation fallback queue')),
      afterMinutes: optional(v.afterMinutes, x => integer(x, 'escalation delay', 1, 525600)) };
  }
  if (out.review?.reviewerId && out.assignment?.assigneeIds?.includes(out.review.reviewerId)) throw invalid('The reviewer must be independent of the explicit assignees.');
  return canonical(out);
}

function activities(input) {
  const out = array(input, 'activities', 200).map(value => {
    keys(value, ['key', 'title', 'instructions', 'required', 'outputKind', 'dependsOn', 'alternativeGroup'], 'activity');
    if (typeof value.required !== 'boolean') throw invalid('Activity requirement must be explicit.');
    return { key: key(value.key, 'activity key', 64), title: text(value.title, 'activity title', 180),
      instructions: present(value.instructions) ? text(value.instructions, 'activity instructions', 5000, 0) : '',
      required: value.required, outputKind: choice(value.outputKind, OUTPUT_KINDS, 'activity output kind'),
      dependsOn: value.dependsOn === undefined ? [] : list(value.dependsOn, x => key(x, 'dependency key', 64), 'dependencies', 200).sort(),
      alternativeGroup: optional(value.alternativeGroup, x => key(x, 'alternative group', 64)) };
  });
  const byKey = new Map(out.map(item => [item.key, item]));
  if (byKey.size !== out.length) throw invalid('Activity keys must be unique.');
  const visited = new Set(), visiting = new Set();
  function visit(activity) {
    if (visiting.has(activity.key)) throw invalid('Activity dependencies cannot form a cycle.');
    if (visited.has(activity.key)) return;
    visiting.add(activity.key);
    for (const dependency of activity.dependsOn) {
      if (!byKey.has(dependency)) throw invalid('An activity dependency references an unknown key.');
      visit(byKey.get(dependency));
    }
    visiting.delete(activity.key); visited.add(activity.key);
  }
  out.forEach(visit);
  return out;
}

function definition(input) {
  keys(input, ['schemaVersion', 'profileKey', 'name', 'description', 'priority', 'source', 'policy', 'activities', 'activityExecution', 'oneOff'], 'definition');
  if (input.schemaVersion !== 1) throw invalid('Unsupported canonical contract schema version.');
  const profile = registry.profile(input.profileKey);
  const value = { schemaVersion: 1, profileKey: profile.profileKey, name: text(input.name, 'template name', 180),
    description: input.description === undefined ? '' : text(input.description, 'description', 3000, 0),
    priority: choice(input.priority, ['P1', 'P2', 'P3', 'P4'], 'priority'),
    source: optional(input.source, provenance), policy: policy(input.policy), activities: activities(input.activities === undefined ? [] : input.activities) };
  if (input.activityExecution !== undefined) {
    if (input.activityExecution !== guidedActivity.MODE) throw invalid('Unsupported activity execution mode.');
    value.activityExecution = input.activityExecution;
    guidedActivity.validateDefinition(value);
  } else if (value.activities.some(a => a.outputKind === 'LINK')) throw invalid('Link results require guided daily work.');
  if(input.oneOff!==undefined){
    if(input.oneOff!==true||value.profileKey!=='MANAGEMENT_REQUEST'||value.activityExecution!==guidedActivity.MODE)throw invalid('Only guided custom daily work can be one-time.');
    value.oneOff=true;
  }
  if(routingPolicy.dynamic(value.policy)){
    if(!routingPolicy.valid(value.policy))throw invalid('Supervisor routing requires current seller owner or team assignment without fixed people.');
    if(routingPolicy.internal(value.policy)&&value.profileKey!=='MANAGEMENT_REQUEST')throw invalid('Only general management tasks may use an internal team scope.');
  }
  const activityKeys = new Set(value.activities.map(activity => activity.key));
  if (value.policy.completion?.requiredOutputKeys?.some(outputKey => !activityKeys.has(outputKey))) throw invalid('Completion policy references an unknown activity output.');
  return seal(value);
}

function readiness(input) {
  const value = definition(input).value, p = value.policy, missing = [];
  const need = (path, condition) => { if (!condition) missing.push(path); };
  need('assignment.strategy', p.assignment?.strategy);
  need('assignment.ownerId', p.assignment?.ownerId);
  if (p.assignment?.strategy === 'EXPLICIT') need('assignment.assigneeIds', p.assignment.assigneeIds?.length);
  need('schedule.frequency', p.schedule?.frequency);
  need('schedule.timeZone', p.schedule?.timeZone);
  need('schedule.calendarId', p.schedule?.calendarId);
  if (['DAILY', 'WEEKLY', 'TWICE_WEEKLY', 'MONTHLY'].includes(p.schedule?.frequency)) {
    need('schedule.localTime', p.schedule.localTime); need('schedule.missedRun', p.schedule.missedRun);
  }
  if (['WEEKLY', 'TWICE_WEEKLY'].includes(p.schedule?.frequency)) need('schedule.weekdays', p.schedule.weekdays?.length);
  if (p.schedule?.frequency === 'MONTHLY') need('schedule.monthDay', p.schedule.monthDay);
  if (p.schedule?.frequency === 'EVENT') need('schedule.eventKey', p.schedule.eventKey);
  need('deadlines', p.deadlines && Object.values(p.deadlines).some(present));
  need('sources.mode', p.sources?.mode);
  need('sources.allowedSourceKeys', p.sources?.allowedSourceKeys?.length);
  need('sources.minimumCoveragePct', present(p.sources?.minimumCoveragePct));
  need('evidence.requiredKinds', Array.isArray(p.evidence?.requiredKinds) && (p.evidence.minimumCount === 0 || p.evidence.requiredKinds.length));
  need('evidence.minimumCount', present(p.evidence?.minimumCount));
  need('completion.mode', p.completion?.mode); need('completion.criteria', p.completion?.criteria);
  need('completion.requiredOutputKeys', p.completion?.requiredOutputKeys?.length);
  need('review.mode', p.review?.mode);
  if (p.review?.mode && p.review.mode !== 'NONE') need('review.routing', p.review.reviewerId || p.review.fallbackQueue || routingPolicy.dynamic(p));
  if(p.assignment?.strategy&&p.assignment.strategy!=='EXPLICIT')need('assignment.supervisorRouting',routingPolicy.dynamic(p));
  need('escalation.routing', p.escalation?.ownerId || p.escalation?.fallbackQueue);
  need('escalation.afterMinutes', present(p.escalation?.afterMinutes));
  if (value.profileKey === 'BUY_BOX_RECOVERY') {
    need('review.systemFirst', p.review?.mode === 'SYSTEM_FIRST');
    need('completion.verifiedRecovery', p.completion?.mode === 'VERIFIED_RECOVERY');
    need('sources.maxAgeMinutes', present(p.sources?.maxAgeMinutes));
  }
  return { policyComplete: missing.length === 0, missingPolicy: missing, executionReady: false,
    publicationReady: false, blockers: ['PROFILE_IMPLEMENTATION_PENDING'], deliveryPhase: registry.profile(value.profileKey).deliveryPhase };
}

const currency = value => {
  if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) throw invalid('Currency must be an explicit ISO-style three-letter code.');
  return value;
};
const nullableText = (label, max = 200) => value => optional(value, x => text(x, label, max));
const nullableReference = (label, max = 200) => value => optional(value, x => externalId(x, label, max));
const amount = label => value => optional(value, x => decimal(x, label));
const ITEM_SCHEMAS = Object.freeze({
  CATALOG_ITEM: { identity: { catalogId: id, signalCode: x => key(x, 'signal code', 40) }, attributes: {
    asinCode: x => { if (typeof x !== 'string' || !/^[A-Z0-9]{10}$/.test(x)) throw invalid('Invalid ASIN code.'); return x; },
    sku: nullableText('SKU', 150), brand: nullableText('brand', 255) } },
  PRICE_ROW: { identity: { catalogId: id, priceListId: x => externalId(x, 'price list ID', 100), priceListVersion: x => externalId(x, 'price list version', 100) }, attributes: {
    currency, observedPrice: amount('observed price'), approvedPrice: amount('approved price'),
    effectiveAtUtc: x => optional(x, utc), taxBasis: nullableText('tax basis', 80), unitBasis: nullableText('unit basis', 80) } },
  ORDER_SHIPMENT: { identity: { orderId: x => externalId(x, 'order ID'), shipmentId: x => externalId(x, 'shipment ID') }, attributes: {
    warehouseId: nullableReference('warehouse ID', 100), carrier: nullableText('carrier', 100), invoiceReference: nullableReference('invoice reference'),
    labelReference: nullableReference('label reference'), manifestReference: nullableReference('manifest reference'), externalStage: nullableText('external order stage', 80) } },
  PO_LINE: { identity: { poId: x => externalId(x, 'purchase order ID'), lineId: x => externalId(x, 'purchase order line ID') }, attributes: {
    catalogId: x => optional(x, id), fc: nullableText('fulfillment centre', 80), orderedQuantity: amount('ordered quantity'),
    acceptedQuantity: amount('accepted quantity'), currency, unitPrice: amount('unit price'), closeAtUtc: x => optional(x, utc) } },
  CASE: { identity: { provider: x => key(x, 'case provider', 80), caseId: x => externalId(x, 'case ID') }, attributes: {
    category: nullableText('case category', 100), externalStatus: nullableText('external case status', 80),
    nextFollowUpAtUtc: x => optional(x, utc), linkedItemIds: x => sortedIds(x, 'linked items') } },
  COMMUNICATION: { identity: { channel: x => choice(x, ['WHATSAPP', 'CALL', 'MEETING', 'EMAIL', 'PORTAL', 'OTHER'], 'communication channel'), recordId: x => externalId(x, 'communication record ID') }, attributes: {
    subject: nullableText('communication subject', 300), externalThreadId: nullableReference('external thread ID'),
    direction: x => choice(x, ['INBOUND', 'OUTBOUND', 'INTERNAL'], 'communication direction'),
    recordedAtUtc: utc, externalStatus: nullableText('communication status', 80), summary: nullableText('communication summary', 3000) } },
  CONTENT_CHANGE: { identity: { catalogId: id, changeSetId: x => externalId(x, 'change set ID'), fieldKey: x => key(x, 'content field key', 80) }, attributes: {
    parentCatalogId: x => optional(x, id), sku: nullableText('SKU', 150), operation: x => choice(x, ['SET', 'CLEAR'], 'content change operation'),
    proposedValue: x => optional(x, y => text(y, 'proposed content', 10000, 0)), approvedValue: x => optional(x, y => text(y, 'approved content', 10000, 0)),
    externalReceipt: nullableReference('external listing receipt'), verificationState: x => choice(x, ['UNKNOWN', 'PENDING', 'OBSERVED', 'UNAVAILABLE'], 'listing verification state') } },
  REPORT_SECTION: { identity: { reportKey: x => key(x, 'report key', 100), sectionKey: x => key(x, 'report section key', 100), periodStartUtc: utc, periodEndUtc: utc }, attributes: {
    datasetId: nullableReference('dataset ID', 100), datasetVersion: nullableReference('dataset version', 100), currency, measure: nullableText('report measure', 100),
    metricValue: x => optional(x, y => decimal(y, 'report metric', true)), targetVersion: nullableReference('target version', 100),
    coverageStatus: x => choice(x, ['COMPLETE', 'PARTIAL', 'UNKNOWN', 'UNAVAILABLE'], 'report coverage'), commentary: nullableText('report commentary', 5000) } },
  ATTACHMENT: { identity: { evidenceId: id, contentHash: x => { if (typeof x !== 'string' || !/^[a-f0-9]{64}$/.test(x)) throw invalid('Attachment requires its content SHA-256.'); return x; } }, attributes: {
    fileName: x => { const name = text(x, 'attachment filename', 255); if (/[\/\\\r\n\t]/.test(name) || name === '.' || name === '..') throw invalid('Attachment filename must not contain a path.'); return name; },
    mediaType: x => choice(x, ['application/pdf', 'image/jpeg', 'image/png', 'text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], 'attachment media type'),
    byteSize: x => integer(x, 'attachment byte size', 1, 100 * 1024 * 1024) } },
});
function item(input) {
  keys(input, ['kind', 'sellerId', 'marketplace', 'sourceAccountId', 'identity', 'attributes'], 'work item');
  const kind = choice(input.kind, ITEM_KINDS, 'work item kind'), schema = ITEM_SCHEMAS[kind];
  keys(input.identity, Object.keys(schema.identity), 'business identity');
  keys(input.attributes, Object.keys(schema.attributes), 'work item attributes');
  const identity = Object.fromEntries(Object.entries(schema.identity).map(([name, validate]) => [name, validate(input.identity[name])]));
  const attributes = Object.fromEntries(Object.entries(input.attributes).map(([name, value]) => [name, schema.attributes[name](value)]));
  if (kind === 'REPORT_SECTION' && identity.periodEndUtc <= identity.periodStartUtc) throw invalid('Report period end must follow its start.');
  if (kind === 'CONTENT_CHANGE' && attributes.operation === 'CLEAR' && present(attributes.proposedValue) && attributes.proposedValue !== '') throw invalid('A clear operation cannot also propose replacement content.');
  if (typeof input.marketplace !== 'string' || input.marketplace.length > 50 || !/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(input.marketplace)) throw invalid('Use an explicit canonical marketplace identifier.');
  const value = { kind, sellerId: id(input.sellerId), marketplace: input.marketplace,
    sourceAccountId: externalId(input.sourceAccountId, 'source account ID', 100), identity, attributes };
  return { ...seal(value, 32 * 1024), identityHash: hash({ kind, sellerId: value.sellerId, marketplace: value.marketplace, sourceAccountId: value.sourceAccountId, identity }) };
}

function occurrence(input) {
  keys(input, ['templateId', 'profileKey', 'occurrenceKey', 'groupKey', 'scheduledAtUtc'], 'occurrence');
  const value = { templateId: id(input.templateId), profileKey: registry.profile(input.profileKey).profileKey,
    occurrenceKey: externalId(input.occurrenceKey, 'occurrence key'), groupKey: externalId(input.groupKey, 'occurrence group key'), scheduledAtUtc: utc(input.scheduledAtUtc) };
  const { scheduledAtUtc, ...identity } = value;
  return { ...seal(value), identityHash: hash(identity) };
}

function handoff(input) {
  keys(input, ['taskId', 'itemId', 'requestedAction', 'recipient', 'ownerId', 'dueAtUtc', 'nextAction', 'reason'], 'handoff');
  keys(input.recipient, ['kind', 'userId', 'externalName', 'externalReference'], 'handoff recipient');
  const kind = choice(input.recipient.kind, ['INTERNAL', 'EXTERNAL'], 'recipient kind');
  keys(input.recipient, kind === 'INTERNAL' ? ['kind', 'userId'] : ['kind', 'externalName', 'externalReference'], 'handoff recipient');
  const recipient = kind === 'INTERNAL' ? { kind, userId: id(input.recipient.userId) }
    : { kind, externalName: text(input.recipient.externalName, 'external recipient', 200), externalReference: externalId(input.recipient.externalReference, 'external recipient reference') };
  return seal({ taskId: id(input.taskId), itemId: optional(input.itemId, id), requestedAction: text(input.requestedAction, 'requested action', 2000, 5), recipient,
    ownerId: id(input.ownerId), dueAtUtc: utc(input.dueAtUtc), nextAction: text(input.nextAction, 'next action', 1000, 5), reason: text(input.reason, 'handoff reason', 1000, 5) });
}

function command(input) {
  keys(input, ['requestId', 'expectedRevision'], 'command receipt');
  return { requestId: id(input.requestId), expectedRevision: revision(input.expectedRevision) };
}

module.exports = { POLICY_SECTIONS, ITEM_KINDS, OUTPUT_KINDS, EVIDENCE_KINDS,
  id, utc, revision, canonical, hash, provenance, sourceAlias, policy, readiness,
  definition, item, occurrence, handoff, command, ...registry };
