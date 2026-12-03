'use strict';

// DLY-004 OOS source and recovery contract. No network, SQL, implicit clock,
// policy defaults, external writes or legacy OOS record mutation.
// The importing adapter, not an employee HTTP payload, controls proof trust.
const { createHash } = require('node:crypto');

const SOURCES = Object.freeze(['RETAILOPS', 'BRAND_CENTRAL', 'VENDOR_CENTRAL']);
const AVAILABILITY = Object.freeze(['AVAILABLE', 'UNAVAILABLE', 'LOW_STOCK', 'UNKNOWN']);
const BASES = Object.freeze(['SELLABILITY', 'QUANTITY', 'BOTH']);
const CONFLICT = 'CONFLICT';
const error = message => Object.assign(new Error(message), { code: 'TASKS_R6_POLICY_INVALID', status: 400 });
const own = (value, keys, what) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).some(key => !keys.includes(key))) throw error('Invalid ' + what + '.');
  return value;
};
const whole = (value, label, low, high) => {
  if (!Number.isSafeInteger(value) || value < low || value > high) throw error('Invalid ' + label + '.');
  return value;
};
const named = (value, label, max = 100) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
      /[\u0000-\u001f]/.test(value)) throw error('Invalid ' + label + '.');
  return value.trim();
};
const instant = value => {
  if (typeof value !== 'string' ||
      !/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return NaN;
  const d = new Date(value);
  return Number.isFinite(d.valueOf()) && d.toISOString() === value ? d.valueOf() : NaN;
};
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function policy(input) {
  own(input, ['marketplace', 'sourcePriority', 'maxAgeMinutesBySource',
    'recoveryBasis', 'minimumQuantity', 'followUpMinutes', 'escalationAfterMinutes'],
  'R6 OOS policy');
  if (!['amazon.in', 'ajio'].includes(input.marketplace))
    throw error('Explicit supported marketplace is required.');
  if (!Array.isArray(input.sourcePriority) ||
      input.sourcePriority.length !== (input.marketplace === 'amazon.in' ? 3 : 2) ||
      new Set(input.sourcePriority).size !== input.sourcePriority.length ||
      !input.sourcePriority.includes('RETAILOPS') ||
      !input.sourcePriority.includes('BRAND_CENTRAL') ||
      (input.marketplace === 'amazon.in' && input.sourcePriority[2] !== 'VENDOR_CENTRAL') ||
      (input.marketplace === 'ajio' && input.sourcePriority.includes('VENDOR_CENTRAL')))
    throw error('Source precedence must be explicit. Vendor Central is fallback on Amazon India only.');
  own(input.maxAgeMinutesBySource, input.sourcePriority, 'source observation ages');
  if (Object.keys(input.maxAgeMinutesBySource).length !== input.sourcePriority.length)
    throw error('Explicit freshness is required for every approved source.');
  const maxAgeMinutesBySource = {};
  for (const source of input.sourcePriority) {
    if (!SOURCES.includes(source)) throw error('Unsupported inventory source.');
    maxAgeMinutesBySource[source] = whole(input.maxAgeMinutesBySource[source],
      source + ' freshness minutes', 1, 10080);
  }
  if (!BASES.includes(input.recoveryBasis)) throw error('Explicit recovery criterion is required.');
  const minimumQuantity = whole(input.minimumQuantity, 'recovery quantity threshold', 1, 100000000);
  const followUpMinutes = whole(input.followUpMinutes, 'follow-up minutes', 1, 43200);
  const escalationAfterMinutes = whole(input.escalationAfterMinutes, 'escalation minutes', 1, 43200);
  if (escalationAfterMinutes < followUpMinutes)
    throw error('Escalation cannot precede the first configured follow-up.');
  return Object.freeze({
    marketplace: input.marketplace, sourcePriority: [...input.sourcePriority],
    maxAgeMinutesBySource, recoveryBasis: input.recoveryBasis, minimumQuantity,
    followUpMinutes, escalationAfterMinutes
  });
}

function observation(input) {
  own(input, ['source', 'sellerId', 'marketplace', 'catalogId', 'asin',
    'sku', 'quantity', 'availability', 'observedAtUtc', 'receivedAtUtc',
    'referenceId', 'provenance'], 'OOS observation');
  if (!SOURCES.includes(input.source)) throw error('Unknown OOS source.');
  const sellerId = named(input.sellerId, 'seller identity', 50);
  const catalogId = named(input.catalogId, 'catalog identity', 50);
  const asin = named(input.asin, 'ASIN', 20).toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(asin)) throw error('ASIN must be an exact ten-character identity.');
  if (!['amazon.in', 'ajio'].includes(input.marketplace)) throw error('Invalid observation marketplace.');
  const quantity = input.quantity == null ? null : whole(input.quantity, 'physical inventory quantity', 0, 100000000);
  if (!AVAILABILITY.includes(input.availability)) throw error('Availability is not a normalized source status.');
  if (!['REPORT', 'PROVIDER', 'MANUAL'].includes(input.provenance)) throw error('Provenance is required.');
  const observedAtUtc = input.observedAtUtc == null ? null : input.observedAtUtc;
  if (observedAtUtc !== null && !Number.isFinite(instant(observedAtUtc)))
    throw error('Invalid provider observed time.');
  const receivedAtUtc = named(input.receivedAtUtc, 'receipt timestamp', 24);
  if (!Number.isFinite(instant(receivedAtUtc)) ||
      (observedAtUtc !== null && instant(observedAtUtc) > instant(receivedAtUtc)))
    throw error('Receipt cannot precede the provider observation.');
  const sku = input.sku == null ? null : named(input.sku, 'SKU', 100);
  const referenceId = named(input.referenceId, 'source receipt identity', 120);
  return Object.freeze({
    source: input.source, sellerId, catalogId, asin, marketplace: input.marketplace,
    sku, quantity, availability: input.availability, observedAtUtc, receivedAtUtc,
    referenceId, provenance: input.provenance
  });
}

function evidenceState(e) {
  if (!e) return 'UNKNOWN';
  // Marketplace sellability is never inferred from a warehouse quantity.
  if ((e.quantity === 0 && e.availability === 'AVAILABLE') ||
      (e.quantity !== null && e.quantity > 0 && e.availability === 'UNAVAILABLE'))
    return CONFLICT;
  if (e.availability === 'UNAVAILABLE' || e.quantity === 0) return 'OUT_OF_STOCK';
  if (e.availability === 'AVAILABLE') return 'AVAILABLE';
  if (e.quantity !== null && e.quantity > 0) return 'QUANTITY_ONLY';
  if (e.availability === 'LOW_STOCK') return 'LOW_STOCK';
  return 'UNKNOWN';
}

function isFresh(e, asOfUtc, p) {
  const now = instant(asOfUtc);
  const observed = e && instant(e.observedAtUtc);
  const received = e && instant(e.receivedAtUtc);
  return Number.isFinite(now) && Number.isFinite(observed) && Number.isFinite(received) &&
    observed <= received && received <= now + 1000 && observed <= now &&
    now - observed <= p.maxAgeMinutesBySource[e.source] * 60000;
}

function scope(e, expected) {
  return e.sellerId === expected.sellerId && e.marketplace === expected.marketplace &&
    e.catalogId === expected.catalogId && e.asin === expected.asin;
}

function select({ policy: raw, observations, expected, asOfUtc, selectedSource, fallbackReason = null }) {
  const p = policy(raw);
  if (!Number.isFinite(instant(asOfUtc)) || !Array.isArray(observations) ||
      observations.length > 1000) throw error('Provide bounded observations and a valid evaluation time.');
  own(expected, ['sellerId', 'marketplace', 'catalogId', 'asin'], 'expected catalog identity');
  if (expected.marketplace !== p.marketplace ||
      typeof expected.sellerId !== 'string' ||
      typeof expected.catalogId !== 'string' ||
      typeof expected.asin !== 'string') throw error('Expected marketplace or identity is invalid.');
  if (!p.sourcePriority.includes(selectedSource)) throw error('Select one approved acquisition source.');
  const inspected = observations.map(observation);
  if (inspected.some(e => !scope(e, expected)))
    throw error('Cross-seller or cross-catalog inventory observation rejected.');
  const latest = new Map();
  for (const e of inspected) {
    if (!p.sourcePriority.includes(e.source)) throw error('Unexpected inventory source.');
    const prior = latest.get(e.source);
    if (!prior || (e.observedAtUtc || '') > (prior.observedAtUtc || '') ||
        (e.observedAtUtc === prior.observedAtUtc && e.receivedAtUtc > prior.receivedAtUtc))
      latest.set(e.source, e);
  }
  const readings = p.sourcePriority.map(source => {
    const e = latest.get(source) || null;
    return { source, state: !e ? 'MISSING' : !isFresh(e, asOfUtc, p) ? 'STALE' : evidenceState(e),
      observation: e, fresh: !!e && isFresh(e, asOfUtc, p) };
  });
  const primary = readings.filter(r => r.source !== 'VENDOR_CENTRAL');
  const usable = primary.filter(r => r.fresh && !['UNKNOWN', 'MISSING', 'STALE'].includes(r.state));
  const states = new Set(usable.map(r => r.state));
  const conflicting = states.has(CONFLICT) ||
    (states.has('OUT_OF_STOCK') &&
      (states.has('AVAILABLE') || states.has('QUANTITY_ONLY') || states.has('LOW_STOCK')));
  if (conflicting) return { status: CONFLICT, selected: null, readings, diagnostic: 'PRIMARY_SOURCES_DISAGREE' };
  const selected = readings.find(r => r.source === selectedSource);
  if (selectedSource === 'VENDOR_CENTRAL') {
    if (usable.length) throw error('Vendor Central fallback requires both primary sources unusable.');
    if (typeof fallbackReason !== 'string' || fallbackReason.trim().length < 8 ||
        fallbackReason.length > 400) throw error('Document why primary sources are unavailable.');
  } else if (fallbackReason) throw error('Fallback reason is only valid for the approved backup source.');
  if (!selected || !selected.fresh || ['UNKNOWN', 'MISSING', 'STALE'].includes(selected.state))
    return { status: 'DATA_UNAVAILABLE', selected: null, readings, diagnostic: 'SELECTED_SOURCE_NOT_USABLE' };
  return { status: selected.state, selected: selected.observation, readings,
    diagnostic: selectedSource === 'VENDOR_CENTRAL' ? 'BACKUP_WITH_DOCUMENTED_REASON' : 'PRIMARY_OBSERVATION' };
}

// Only an internal, independently sourced provider adapter may pass a trusted
// proof into this predicate. Public HTTP routes must never accept this object.
function verifyRecovery({ policy: raw, expected, submittedAtUtc, asOfUtc, proof }) {
  const p = policy(raw);
  if (!Number.isFinite(instant(submittedAtUtc)) || !Number.isFinite(instant(asOfUtc)))
    throw error('An exact submission and verification clock are required.');
  if (!proof || proof.trust !== 'PROVIDER_ATTESTED' ||
      typeof proof.adapterKey !== 'string' || !proof.adapterKey.trim() ||
      typeof proof.requestId !== 'string' || !proof.requestId.trim() ||
      !Number.isFinite(instant(proof.requestStartedAtUtc)) ||
      instant(proof.requestStartedAtUtc) < instant(submittedAtUtc) ||
      instant(proof.requestStartedAtUtc) > instant(asOfUtc))
    return { recovered: false, state: 'UNVERIFIED', reason: 'NO_TRUSTED_POST_SUBMISSION_PROVIDER_PROOF' };
  let e;
  try { e = observation(proof.observation); } catch {
    return { recovered: false, state: 'UNVERIFIED', reason: 'INVALID_PROVIDER_OBSERVATION' };
  }
  if (!p.sourcePriority.includes(e.source) || !scope(e, expected) ||
      expected.marketplace !== p.marketplace)
    return { recovered: false, state: 'UNVERIFIED', reason: 'SCOPE_OR_SOURCE_MISMATCH' };
  if (e.provenance !== 'PROVIDER' || !isFresh(e, asOfUtc, p) ||
      instant(e.observedAtUtc) <= instant(submittedAtUtc) ||
      instant(e.observedAtUtc) < instant(proof.requestStartedAtUtc))
    return { recovered: false, state: 'UNVERIFIED', reason: 'STALE_OR_UNVERIFIED_PROVIDER_TIMESTAMP' };
  const state = evidenceState(e);
  if (state === CONFLICT) return { recovered: false, state, reason: 'QUANTITY_SELLABILITY_CONFLICT' };
  // A missing source field must stay UNKNOWN. In particular, a verified
  // provider request is not proof of physical zero stock or storefront loss.
  const quantityKnown=e.quantity!==null;
  const sellabilityKnown=e.availability!=='UNKNOWN';
  if((p.recoveryBasis==='QUANTITY'&&!quantityKnown)||
    (p.recoveryBasis==='SELLABILITY'&&!sellabilityKnown)||
    (p.recoveryBasis==='BOTH'&&(!quantityKnown||!sellabilityKnown)))
    return {recovered:false,state:'UNVERIFIED',reason:'REQUIRED_PROVIDER_FIELD_UNKNOWN'};
  const availabilityGood = e.availability === 'AVAILABLE';
  const quantityGood = quantityKnown && e.quantity >= p.minimumQuantity;
  const recovered = (p.recoveryBasis === 'SELLABILITY' && availabilityGood) ||
    (p.recoveryBasis === 'QUANTITY' && quantityGood) ||
    (p.recoveryBasis === 'BOTH' && availabilityGood && quantityGood);
  return { recovered, state: recovered ? 'VERIFIED_RECOVERED' : 'NOT_RECOVERED',
    reason: recovered ? 'FRESH_EXACT_SOURCE_RECOVERY' : 'RECOVERY_CRITERION_UNMET' };
}

module.exports = { SOURCES, AVAILABILITY, BASES, policy, observation, evidenceState,
  isFresh, select, verifyRecovery, hash, instant };
