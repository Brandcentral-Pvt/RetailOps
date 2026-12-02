'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const source = require('../../docs/engineering/TASKS_REBUILD_SOURCE_REGISTER.json');
const contracts = require('../services/tasks/canonicalContracts');

const bad = fn => assert.throws(fn, { code: 'TASKS_CONTRACT_INVALID', status: 400 });
const ambiguous = fn => assert.throws(fn, { code: 'TASKS_PROFILE_AMBIGUOUS', status: 409 });
const draft = changes => ({ schemaVersion: 1, profileKey: 'TOP_ASIN_MONITORING', name: 'Top ASIN review', priority: 'P1', source: null, policy: {}, ...changes });
const activity = changes => ({ key: 'review', title: 'Record review outcome', required: true, outputKind: 'TEXT', ...changes });
const alias = changes => ({ namespace: 'WORKBOOK', sourceTaskId: 'DLY-001', variantKey: '', profileKey: 'TOP_ASIN_MONITORING', reason: 'Reviewed source mapping', ...changes });
const workItem = (kind, identity, attributes = {}, changes = {}) => ({ kind, sellerId: 'seller-a', marketplace: 'amazon.in', sourceAccountId: 'account-a', identity, attributes, ...changes });
const occurrence = changes => ({ templateId: 'template-a', profileKey: 'TOP_ASIN_MONITORING', occurrenceKey: '2026-12-02:morning', groupKey: 'seller-a:amazon.in', scheduledAtUtc: '2026-12-02T04:30:00.000Z', ...changes });
const handoff = changes => ({ taskId: 'task-a', itemId: null, requestedAction: 'Confirm the purchase order quantity', recipient: { kind: 'INTERNAL', userId: 'recipient-a' }, ownerId: 'owner-a', dueAtUtc: '2026-12-03T10:00:00.000Z', nextAction: 'Record the confirmed quantity', reason: 'Seller confirmation is required', ...changes });
const completePolicy = () => ({
  assignment: { strategy: 'EXPLICIT', assigneeIds: ['worker-b', 'worker-a'], ownerId: 'owner-a' },
  schedule: { frequency: 'WEEKLY', timeZone: 'Asia/Kolkata', calendarId: 'calendar-a', localTime: '10:00', weekdays: [5, 1], missedRun: 'DEFER' },
  deadlines: { workingMinutes: 120 },
  sources: { mode: 'MANUAL', allowedSourceKeys: ['source-b', 'source-a'], minimumCoveragePct: 100 },
  evidence: { requiredKinds: ['FILE'], minimumCount: 1 },
  completion: { mode: 'DELIVERABLES', requiredOutputKeys: ['review'], criteria: 'Review the recorded outcome and supporting evidence' },
  review: { mode: 'HUMAN', reviewerId: 'reviewer-a' },
  escalation: { fallbackQueue: 'managers', afterMinutes: 60 },
});

test('registry preserves all 14 reviewed profiles, 13 source codes, 92 rows and source hash', () => {
  assert.equal(contracts.profiles().length, 14);
  assert.equal(new Set(contracts.profiles().map(row => row.sourceTaskId)).size, 13);
  assert.deepEqual(contracts.SOURCE, { fileName: source.source.filename, sha256: source.source.sha256, sheet: source.source.sheet });
  for (const row of source.profiles) {
    const actual = contracts.profile(row.proposed_profile_key);
    assert.equal(actual.sourceTaskId, row.source_task_id);
    assert.equal(actual.name, row.source_main_task);
    assert.equal(actual.sourcePriority, row.source_priority);
    assert.deepEqual(actual.sourceRows, row.source_rows);
    assert.deepEqual(actual.sourceOwnerHints, row.source_owner_hints);
    assert.equal(actual.deliveryPhase, row.proposed_delivery_phase);
    assert.equal(actual.executionReady, false);
    assert.ok(actual.itemKinds.every(kind => contracts.ITEM_KINDS.includes(kind)));
  }
  assert.deepEqual(contracts.profiles().flatMap(row => row.sourceRows).sort((a, b) => a - b), source.source.populated_data_rows);
  assert.throws(() => contracts.profiles().push({}), TypeError);
  assert.throws(() => { contracts.profile('BUY_BOX_RECOVERY').executionReady = true; }, TypeError);
  assert.throws(() => contracts.profile('TOP_ASIN_MONITORING').sourceRows.push(94), TypeError);
});

test('duplicate report source codes require explicit identity and retain both report variants', () => {
  ambiguous(() => contracts.resolveProfile({ sourceTaskId: 'DLY-0012' }));
  ambiguous(() => contracts.resolveProfile({ sourceTaskId: 'DLY-0012', variantKey: '' }));
  for (const profileKey of ['ADS_WALLET_REPORT', 'GMS_DAILY_REPORT']) {
    assert.equal(contracts.resolveProfile({ sourceTaskId: 'DLY-0012', variantKey: profileKey }).profileKey, profileKey);
    assert.equal(contracts.resolveProfile({ profileKey }).profileKey, profileKey);
  }
  bad(() => contracts.resolveProfile({ profileKey: 'ADS_WALLET_REPORT', sourceTaskId: 'DLY-0012', variantKey: 'GMS_DAILY_REPORT' }));
  for (const sourceTaskId of ['DLY-0012-1', 'DLY-0012-2', 'BBX-001', 'DLY-010A']) bad(() => contracts.resolveProfile({ sourceTaskId }));
});

test('audited aliases require an explicit target and cannot redirect a canonical code by changing namespace', () => {
  assert.deepEqual(contracts.sourceAlias(alias({ namespace: 'workbook', sourceTaskId: 'dly-001' })), alias());
  ambiguous(() => contracts.sourceAlias(alias({ sourceTaskId: 'DLY-0012', profileKey: 'ADS_WALLET_REPORT' })));
  assert.equal(contracts.sourceAlias(alias({ sourceTaskId: 'DLY-0012', variantKey: 'ADS_WALLET_REPORT', profileKey: 'ADS_WALLET_REPORT' })).variantKey, 'ADS_WALLET_REPORT');
  for (const namespace of ['WORKBOOK', 'LEGACY', 'REVIEWED_IMPORT']) {
    bad(() => contracts.sourceAlias(alias({ namespace, profileKey: 'BUY_BOX_RECOVERY' })));
  }
  for (const sourceTaskId of ['DLY-0012-1', 'DLY-0012-2']) {
    for (const profileKey of ['ADS_WALLET_REPORT', 'GMS_DAILY_REPORT']) {
      assert.equal(contracts.sourceAlias(alias({ namespace: 'LEGACY', sourceTaskId, profileKey })).profileKey, profileKey);
    }
    bad(() => contracts.sourceAlias(alias({ namespace: 'LEGACY', sourceTaskId })));
  }
  assert.equal(contracts.sourceAlias(alias({ namespace: 'LEGACY', sourceTaskId: 'BBX-001', profileKey: 'BUY_BOX_RECOVERY' })).profileKey, 'BUY_BOX_RECOVERY');
  bad(() => contracts.sourceAlias(alias({ namespace: 'LEGACY', sourceTaskId: 'BBX-001' })));
  bad(() => contracts.sourceAlias(alias({ reason: '' })));
  bad(() => contracts.sourceAlias(alias({ actorId: 'admin' })));
  bad(() => contracts.sourceAlias(alias({ sourceTaskId: 'unreviewed-code' })));
});

test('draft contracts preserve missing policy as null and retain all four priorities without assigning source owner hints', () => {
  for (const priority of ['P1', 'P2', 'P3', 'P4']) {
    const normalized = contracts.definition(draft({ priority })).value;
    assert.equal(normalized.priority, priority);
    assert.deepEqual(normalized.policy, Object.fromEntries(contracts.POLICY_SECTIONS.map(section => [section, null])));
    assert.equal(normalized.source, null);
    assert.deepEqual(normalized.activities, []);
  }
  const partial = contracts.policy({ assignment: {}, deadlines: {}, schedule: {} });
  assert.deepEqual(partial.assignment, { strategy: null, assigneeIds: null, ownerId: null });
  assert.deepEqual(partial.deadlines, { workingMinutes: null, responseMinutes: null, outcomeMinutes: null });
  assert.equal(partial.schedule.timeZone, null);
  assert.equal(partial.schedule.localTime, null);
  bad(() => contracts.definition(draft({ priority: 'HIGH' })));
  bad(() => contracts.definition(draft({ schemaVersion: 2 })));
  bad(() => contracts.definition(draft({ profileKey: 'UNKNOWN' })));
});

test('source provenance binds exact file hash, sheet and row range without accepting paths or executable keys', () => {
  const value = { ...contracts.SOURCE, rowStart: 75, rowEnd: 80 };
  assert.deepEqual(contracts.definition(draft({ source: value })).value.source, value);
  for (const patch of [{ fileName: '../source.xlsx' }, { sha256: 'abc' }, { rowStart: 0 }, { rowEnd: 74 }, { rowEnd: 1048577 }, { downloadUrl: 'https://example.test' }]) {
    bad(() => contracts.provenance({ ...value, ...patch }));
  }
});

test('canonical payload hashes are stable across object order and policy sets, while meaningful changes alter hashes', () => {
  const a = draft({ policy: completePolicy(), activities: [activity()] });
  const b = { ...a, policy: { ...a.policy, assignment: { ownerId: 'owner-a', assigneeIds: ['worker-a', 'worker-b'], strategy: 'EXPLICIT' }, schedule: { ...a.policy.schedule, weekdays: [1, 5] }, sources: { ...a.policy.sources, allowedSourceKeys: ['source-a', 'source-b'] } } };
  assert.equal(contracts.definition(a).hash, contracts.definition(b).hash);
  assert.equal(contracts.definition(a).hash, contracts.definition(contracts.definition(a).value).hash);
  assert.notEqual(contracts.definition(a).hash, contracts.definition({ ...a, priority: 'P2' }).hash);
  assert.deepEqual(JSON.parse(contracts.definition(a).json), contracts.definition(a).value);
});

test('canonical serialization rejects ambiguous non-JSON structures without invoking accessors', () => {
  let invoked = 0;
  const accessor = Object.defineProperty({}, 'name', { enumerable: true, get() { invoked++; return 'malicious'; } });
  const cycle = {}; cycle.self = cycle;
  const sparse = new Array(1); sparse.extra = 'replacement';
  const arrayGetter = Object.defineProperty([], '0', { enumerable: true, get() { invoked++; return 'malicious'; } });
  const hidden = Object.defineProperty({}, 'hidden', { value: 'hidden' });
  const symbol = { [Symbol('hidden')]: true };
  for (const value of [undefined, NaN, Infinity, 1n, () => {}, new Date(), cycle, sparse, arrayGetter, hidden, symbol, accessor, JSON.parse('{"__proto__":{"polluted":true}}')]) bad(() => contracts.canonical(value));
  const payload = Object.defineProperty(draft(), 'name', { enumerable: true, get() { invoked++; return 'malicious'; } });
  bad(() => contracts.definition(payload));
  bad(() => contracts.resolveProfile(Object.defineProperty({}, 'profileKey', { enumerable: true, get() { invoked++; return 'TOP_ASIN_MONITORING'; } })));
  assert.equal(invoked, 0);
  assert.equal({}.polluted, undefined);
  bad(() => contracts.canonical('x'.repeat(32769)));
  bad(() => contracts.canonical(Array(1001).fill(1)));
  bad(() => contracts.policy({ assignment: undefined }));
});

test('activity contracts retain alternatives and dependencies but reject missing, duplicated and cyclic dependencies', () => {
  const base = [activity(), activity({ key: 'case', title: 'Create case', outputKind: 'CASE', dependsOn: ['review'], alternativeGroup: 'follow-up' }), activity({ key: 'call', title: 'Call seller', outputKind: 'COMMUNICATION', dependsOn: ['review'], alternativeGroup: 'follow-up' })];
  const normalized = contracts.definition(draft({ activities: base })).value.activities;
  assert.equal(normalized[1].alternativeGroup, 'follow-up');
  assert.deepEqual(normalized[2].dependsOn, ['review']);
  for (const activities of [[activity(), activity()], [activity({ dependsOn: ['missing'] })], [activity({ dependsOn: ['review'] })], [activity({ dependsOn: ['other'] }), activity({ key: 'other', dependsOn: ['review'] })], [activity({ execute: 'process.exit(1)' })], [activity({ required: null })]]) {
    bad(() => contracts.definition(draft({ activities })));
  }
  bad(() => contracts.definition(draft({ policy: { completion: { requiredOutputKeys: ['missing'] } } })));
});

test('policy contradictions, unsafe source configuration and self-review are rejected before persistence', () => {
  for (const policy of [
    { assignment: { strategy: 'EXPLICIT', assigneeIds: ['worker', 'worker'] } },
    { assignment: { assigneeIds: ['worker'] }, review: { reviewerId: 'worker' } },
    { schedule: { frequency: 'TWICE_WEEKLY', weekdays: [1] } },
    { schedule: { frequency: 'DAILY', weekdays: [1] } },
    { schedule: { frequency: 'MANUAL', localTime: '10:00' } },
    { schedule: { frequency: 'WEEKLY', monthDay: 10 } },
    { schedule: { frequency: 'MONTHLY', eventKey: 'event' } },
    { schedule: { timeZone: 'Unknown/Timezone' } },
    { schedule: { localTime: '24:00' } },
    { deadlines: { workingMinutes: 0 } },
    { sources: { minimumCoveragePct: 101 } },
    { sources: { url: 'https://example.test/feed' } },
    { evidence: { requiredKinds: ['SCRIPT'] } },
    { completion: { expression: 'eval(userInput)' } },
    { review: { mode: 'NONE', reviewerId: 'reviewer' } },
    { escalation: { sql: 'UPDATE Tasks SET Status=1' } },
  ]) bad(() => contracts.policy(policy));
  assert.equal(contracts.policy({ sources: { minimumCoveragePct: 0 } }).sources.minimumCoveragePct, 0);
});

test('policy completeness never grants publication or execution in R2', () => {
  for (const profile of contracts.profiles()) {
    const policy = completePolicy();
    if (profile.profileKey === 'BUY_BOX_RECOVERY') {
      policy.review.mode = 'SYSTEM_FIRST'; policy.completion.mode = 'VERIFIED_RECOVERY'; policy.sources.maxAgeMinutes = 30;
    }
    const result = contracts.readiness(draft({ profileKey: profile.profileKey, policy, activities: [activity()] }));
    assert.equal(result.policyComplete, true);
    assert.deepEqual(result.missingPolicy, []);
    assert.equal(result.executionReady, false);
    assert.equal(result.publicationReady, false);
    assert.deepEqual(result.blockers, ['PROFILE_IMPLEMENTATION_PENDING']);
  }
  const incomplete = contracts.readiness(draft());
  assert.ok(incomplete.missingPolicy.includes('assignment.ownerId'));
  assert.ok(incomplete.missingPolicy.includes('schedule.timeZone'));
  const wrongBuyBox = contracts.readiness(draft({ profileKey: 'BUY_BOX_RECOVERY', policy: completePolicy(), activities: [activity()] }));
  for (const field of ['review.systemFirst', 'completion.verifiedRecovery', 'sources.maxAgeMinutes']) assert.ok(wrongBuyBox.missingPolicy.includes(field));
});

const itemFixtures = [
  workItem('CATALOG_ITEM', { catalogId: 'asin-a', signalCode: 'BUY_BOX' }, { asinCode: 'B000000001', sku: 'sku-a' }),
  workItem('PRICE_ROW', { catalogId: 'asin-a', priceListId: 'list-a', priceListVersion: 'version-a' }, { currency: 'INR', observedPrice: '10.5000', approvedPrice: null }),
  workItem('ORDER_SHIPMENT', { orderId: 'order-a', shipmentId: 'shipment-a' }, { invoiceReference: 'invoice-a', externalStage: 'READY' }),
  workItem('PO_LINE', { poId: 'po-a', lineId: 'line-a' }, { orderedQuantity: '1.500', acceptedQuantity: '0', currency: 'INR', unitPrice: '100.00' }),
  workItem('CASE', { provider: 'AMAZON', caseId: 'case-a' }, { nextFollowUpAtUtc: '2026-12-03T10:00:00.000Z', linkedItemIds: ['item-b', 'item-a'] }),
  workItem('COMMUNICATION', { channel: 'CALL', recordId: 'record-a' }, { direction: 'OUTBOUND', summary: 'Seller asked for a stock reconciliation' }),
  workItem('CONTENT_CHANGE', { catalogId: 'asin-a', changeSetId: 'change-a', fieldKey: 'TITLE' }, { operation: 'SET', proposedValue: 'Updated listing title', verificationState: 'UNKNOWN' }),
  workItem('REPORT_SECTION', { reportKey: 'GMS_DAILY_REPORT', sectionKey: 'SALES', periodStartUtc: '2026-12-01T00:00:00.000Z', periodEndUtc: '2026-12-02T00:00:00.000Z' }, { datasetVersion: 'version-a', metricValue: '-10.5000', coverageStatus: 'PARTIAL' }),
  workItem('ATTACHMENT', { evidenceId: 'evidence-a', contentHash: 'a'.repeat(64) }, { fileName: 'source.csv', mediaType: 'text/csv', byteSize: 2048 }),
];
test('all nine item kinds accept only their exact business identities and bounded attributes', () => {
  assert.deepEqual(itemFixtures.map(item => item.kind), contracts.ITEM_KINDS);
  for (const input of itemFixtures) {
    const result = contracts.item(input);
    assert.match(result.hash, /^[a-f0-9]{64}$/);
    assert.match(result.identityHash, /^[a-f0-9]{64}$/);
    assert.equal(contracts.item(result.value).hash, result.hash);
    bad(() => contracts.item({ ...input, identity: { ...input.identity, arbitraryId: 'extra' } }));
    bad(() => contracts.item({ ...input, attributes: { ...input.attributes, execute: 'run()' } }));
    const missing = { ...input.identity }; delete missing[Object.keys(missing)[0]];
    bad(() => contracts.item({ ...input, identity: missing }));
  }
});

test('item identity remains separate from observations and is qualified by seller, marketplace and source account', () => {
  const input = itemFixtures[1], first = contracts.item(input);
  const changedObservation = contracts.item({ ...input, attributes: { ...input.attributes, observedPrice: '11.00' } });
  assert.equal(first.identityHash, changedObservation.identityHash);
  assert.notEqual(first.hash, changedObservation.hash);
  for (const changes of [{ sellerId: 'seller-b' }, { marketplace: 'amazon.com' }, { sourceAccountId: 'account-b' }, { identity: { ...input.identity, priceListVersion: 'version-b' } }]) {
    assert.notEqual(first.identityHash, contracts.item({ ...input, ...changes }).identityHash);
  }
  for (const changes of [{ sellerId: null }, { marketplace: 'Amazon IN' }, { sourceAccountId: '' }]) bad(() => contracts.item({ ...input, ...changes }));
});

test('monetary and report values preserve exact decimals and distinguish zero from missing', () => {
  const input = itemFixtures[1];
  assert.equal(contracts.item(input).value.attributes.observedPrice, '10.5');
  const zero = contracts.item({ ...input, attributes: { observedPrice: 0 } });
  const missing = contracts.item({ ...input, attributes: { observedPrice: null } });
  assert.equal(zero.value.attributes.observedPrice, '0');
  assert.equal(missing.value.attributes.observedPrice, null);
  assert.notEqual(zero.hash, missing.hash);
  assert.equal(contracts.item({ ...input, attributes: { observedPrice: '999999999999999.999999' } }).value.attributes.observedPrice, '999999999999999.999999');
  for (const observedPrice of [-1, '01', '1e3', '1.0000001', Infinity, Number.MAX_SAFE_INTEGER + 1]) bad(() => contracts.item({ ...input, attributes: { observedPrice } }));
  assert.equal(contracts.item(itemFixtures[7]).value.attributes.metricValue, '-10.5');
});

test('items reject external URL/formula references, period errors, path attachments and conflicting content operations', () => {
  for (const orderId of ['https://example.test', 'javascript:alert(1)', 'data:text/plain,test', '=HYPERLINK("bad")', '../secret', '//example.test']) {
    bad(() => contracts.item(workItem('ORDER_SHIPMENT', { orderId, shipmentId: 'shipment-a' })));
  }
  bad(() => contracts.item({ ...itemFixtures[2], attributes: { labelReference: 'https://example.test/label' } }));
  bad(() => contracts.item({ ...itemFixtures[6], attributes: { operation: 'CLEAR', proposedValue: 'replacement' } }));
  bad(() => contracts.item({ ...itemFixtures[7], identity: { ...itemFixtures[7].identity, periodEndUtc: itemFixtures[7].identity.periodStartUtc } }));
  for (const fileName of ['../evidence.csv', 'nested/file.csv', '..']) bad(() => contracts.item({ ...itemFixtures[8], attributes: { fileName } }));
  bad(() => contracts.item({ ...itemFixtures[8], attributes: { mediaType: 'text/html' } }));
  bad(() => contracts.item({ ...itemFixtures[8], attributes: { byteSize: 100 * 1024 * 1024 + 1 } }));
});

test('occurrence identity excludes version and timing while receipts still detect changed payloads', () => {
  const first = contracts.occurrence(occurrence());
  const rescheduled = contracts.occurrence(occurrence({ scheduledAtUtc: '2026-12-02T05:30:00.000Z' }));
  assert.equal(first.identityHash, rescheduled.identityHash);
  assert.notEqual(first.hash, rescheduled.hash);
  for (const changes of [{ templateId: 'template-b' }, { profileKey: 'BUY_BOX_RECOVERY' }, { occurrenceKey: '2026-12-03:morning' }, { groupKey: 'seller-b:amazon.in' }]) {
    assert.notEqual(first.identityHash, contracts.occurrence(occurrence(changes)).identityHash);
  }
  bad(() => contracts.occurrence(occurrence({ versionId: 'version-b' })));
  bad(() => contracts.occurrence(occurrence({ occurrenceKey: '' })));
});

test('handoffs retain a current internal owner even for external recipients and never accept supplied authority', () => {
  assert.equal(contracts.handoff(handoff()).value.recipient.userId, 'recipient-a');
  const external = handoff({ recipient: { kind: 'EXTERNAL', externalName: 'Seller team', externalReference: 'seller-contact-a' } });
  assert.equal(contracts.handoff(external).value.ownerId, 'owner-a');
  for (const changes of [{ ownerId: null }, { requestedAction: '' }, { dueAtUtc: null }, { nextAction: '' }, { reason: '' }, { actorId: 'admin' }, { status: 'APPROVED' }]) {
    bad(() => contracts.handoff({ ...external, ...changes }));
  }
  bad(() => contracts.handoff({ ...external, recipient: { ...external.recipient, userId: 'external-admin' } }));
  bad(() => contracts.handoff(handoff({ recipient: { kind: 'INTERNAL', userId: 'recipient-a', externalName: 'hidden recipient' } })));
  assert.notEqual(contracts.handoff(handoff()).hash, contracts.handoff(handoff({ ownerId: 'owner-b' })).hash);
});

test('command receipts and UTC timestamps enforce database bounds and exact time identity', () => {
  assert.deepEqual(contracts.command({ requestId: 'request-a', expectedRevision: 0 }), { requestId: 'request-a', expectedRevision: 0 });
  for (const expectedRevision of [-1, 1.5, '1', 2147483647]) bad(() => contracts.command({ requestId: 'request-a', expectedRevision }));
  bad(() => contracts.command({ requestId: 'a'.repeat(51), expectedRevision: 0 }));
  bad(() => contracts.command({ requestId: 'request-a', expectedRevision: 0, actorId: 'admin' }));
  assert.equal(contracts.utc('2028-02-29T10:00:00.000Z'), '2028-02-29T10:00:00.000Z');
  for (const timestamp of ['2026-02-29T10:00:00.000Z', '2026-12-02T10:00:00Z', '2026-12-02T10:00:00.000+05:30', '0000-01-01T00:00:00.000Z']) bad(() => contracts.utc(timestamp));
});
