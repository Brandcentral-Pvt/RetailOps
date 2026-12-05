import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  canonicalLocation, changeFrequency, definitionDiff, gapLabel, isAccessLoss,
  isUncertain, newActivity, newDefinition, patchPolicy, POLICY_KEYS,
  profileName, removeActivity, requestId, sectionForGap, stableJson, userOptions,
} from '../canonicalStudio.js';

const require = createRequire(import.meta.url);
const registry = require('../../../../../backend/services/tasks/profileRegistry.js');
const contracts = require('../../../../../backend/services/tasks/canonicalContracts.js');
const fresh = () => newDefinition(registry.profile('MANAGEMENT_REQUEST'));

test('all 14 profile starting points preserve source priority and explicit unresolved policy', () => {
  const profiles = registry.profiles();
  assert.equal(profiles.length, 14);
  assert.equal(new Set(profiles.map(profile => profile.sourceTaskId)).size, 13);
  for (const profile of profiles) {
    const draft = newDefinition(profile), parsed = contracts.definition(draft);
    assert.equal(draft.profileKey, profile.profileKey);
    assert.equal(draft.priority, profile.sourcePriority);
    assert.equal(draft.source, null);
    assert.deepEqual(draft.activities, []);
    assert.deepEqual(draft.policy, Object.fromEntries(POLICY_KEYS.map(key => [key, null])));
    assert.equal(parsed.value.profileKey, profile.profileKey);
    const readiness = contracts.readiness(parsed.value);
    assert.equal(readiness.executionReady, false);
    assert.equal(readiness.publicationReady, false);
    assert.equal(readiness.policyComplete, false);
    assert.ok(readiness.missingPolicy.length > 0);
  }
});

test('duplicate report source codes retain distinct profile names and no inferred priority', () => {
  const ads = registry.profile('ADS_WALLET_REPORT'), gms = registry.profile('GMS_DAILY_REPORT');
  assert.equal(ads.sourceTaskId, gms.sourceTaskId);
  assert.notEqual(profileName(ads), profileName(gms));
  assert.notEqual(newDefinition(ads).profileKey, newDefinition(gms).profileKey);
  assert.equal(newDefinition({ profileKey: 'MANAGEMENT_REQUEST' }).priority, '');
  assert.throws(() => newDefinition({}), /Select a workflow profile/);
});

test('editing a single policy field does not fabricate the remaining policy', () => {
  const before = fresh(), snapshot = structuredClone(before);
  const after = patchPolicy(before, 'deadlines', { responseMinutes: 90 });
  assert.deepEqual(before, snapshot);
  assert.deepEqual(after.policy.deadlines, { responseMinutes: 90 });
  assert.equal(after.policy.assignment, null);
  assert.equal(after.policy.schedule, null);
  const normalized = contracts.definition(after).value;
  assert.deepEqual(normalized.policy.deadlines, { workingMinutes: null, responseMinutes: 90, outcomeMinutes: null });
});

test('cadence changes clear incompatible settings without inventing calendars or deadlines', () => {
  const draft = fresh();
  draft.policy.schedule = { frequency: 'WEEKLY', weekdays: [1, 3], monthDay: null,
    eventKey: null, localTime: '09:30', timeZone: 'Asia/Kolkata', calendarId: 'weekday_calendar', missedRun: 'SKIP' };
  const event = changeFrequency(draft, 'EVENT');
  assert.deepEqual(event.policy.schedule, { frequency: 'EVENT', weekdays: null, monthDay: null,
    eventKey: null, localTime: null, timeZone: 'Asia/Kolkata', calendarId: 'weekday_calendar', missedRun: 'SKIP' });
  assert.equal(event.policy.deadlines, null);
  const monthly = changeFrequency(event, 'MONTHLY');
  assert.equal(monthly.policy.schedule.monthDay, null);
  assert.equal(monthly.policy.schedule.localTime, null);
  assert.equal(draft.policy.schedule.frequency, 'WEEKLY');
  assert.deepEqual(draft.policy.schedule.weekdays, [1, 3]);
});

test('deleting an activity removes its dependency and completion references while preserving unrelated outputs', () => {
  const draft = fresh();
  draft.activities = [
    { ...newActivity(), key: 'collect', title: 'Collect source' },
    { ...newActivity(), key: 'verify', title: 'Verify evidence', dependsOn: ['collect'] },
    { ...newActivity(), key: 'report', title: 'Deliver report', dependsOn: ['collect', 'verify'] },
  ];
  draft.policy.completion = { mode: 'DELIVERABLES', requiredOutputKeys: ['collect', 'report'], criteria: 'Verify every requested output.' };
  const edited = removeActivity(draft, 'collect');
  assert.deepEqual(edited.activities.map(activity => activity.key), ['verify', 'report']);
  assert.deepEqual(edited.activities[0].dependsOn, []);
  assert.deepEqual(edited.activities[1].dependsOn, ['verify']);
  assert.deepEqual(edited.policy.completion.requiredOutputKeys, ['report']);
  assert.equal(draft.activities.length, 3);
  assert.deepEqual(draft.policy.completion.requiredOutputKeys, ['collect', 'report']);
  assert.doesNotThrow(() => contracts.definition(edited));
});

test('dirty comparison ignores object key order but preserves ordered activities and null decisions', () => {
  assert.equal(stableJson({ a: 1, b: { x: null, y: 2 } }), stableJson({ b: { y: 2, x: null }, a: 1 }));
  assert.notEqual(stableJson({ ids: ['first', 'second'] }), stableJson({ ids: ['second', 'first'] }));
  assert.notEqual(stableJson({ ownerId: null }), stableJson({ ownerId: 'u1' }));
  assert.deepEqual(definitionDiff({ name: 'Before', policy: { deadlines: { responseMinutes: null } } },
    { name: 'After', policy: { deadlines: { responseMinutes: 10 } } }), [
    { path: 'name', before: 'Before', after: 'After' },
    { path: 'policy.deadlines.responseMinutes', before: null, after: 10 },
  ]);
});

test('directory names remain current and unknown saved IDs stay explicitly unresolved', () => {
  const users = [{ id: 'u1', name: 'Directory One' }, { Id: 'u2', FullName: 'Directory Two' }];
  assert.deepEqual(userOptions(users, ['u1', 'removed', null]), [
    { value: 'u1', label: 'Directory One' }, { value: 'u2', label: 'Directory Two' },
    { value: 'removed', label: 'removed (availability must be confirmed)' },
  ]);
  assert.deepEqual(users, [{ id: 'u1', name: 'Directory One' }, { Id: 'u2', FullName: 'Directory Two' }]);
});

test('readiness links route related policy fields to the correct guided section', () => {
  assert.equal(sectionForGap('policy.completion.criteria'), 'evidence');
  assert.equal(sectionForGap('escalation.ownerId'), 'review');
  assert.equal(sectionForGap('deadlines'), 'schedule');
  assert.equal(sectionForGap('assignment.ownerId'), 'assignment');
  assert.equal(gapLabel('policy.assignment.ownerId'), 'Choose the accountable owner');
});

test('request identity, encoded durable links and failure classification support safe retries', () => {
  const ids = new Set(Array.from({ length: 20 }, () => requestId('draft')));
  assert.equal(ids.size, 20);
  for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{1,50}$/);
  assert.equal(canonicalLocation('template/a', 'version?b'), '/tasks/templates/template%2Fa?version=version%3Fb');
  assert.equal(isUncertain(new Error('Network unavailable')), true);
  assert.equal(isUncertain({ status: 500 }), true);
  assert.equal(isUncertain({ status: 408 }), true);
  assert.equal(isUncertain({ status: 409 }), false);
  assert.equal(isUncertain({ status: 400 }), false);
  assert.equal(isAccessLoss({ status: 401 }), true);
  assert.equal(isAccessLoss({ status: 403 }), true);
  assert.equal(isAccessLoss({ status: 409 }), false);
});


test('R32 fills standard settings for all fourteen workflows and retains explicit business approval requirements', async () => {
 const {applyStandardSettings,suggestedSources,groupTemplateGaps}=await import('../simpleTemplateSettings.mjs');
 const {processGuide}=require('../../../../../backend/services/tasks/amazonProcessGuide.js');
 const r5=require('../../../../../backend/services/tasks/r5BuyBoxPolicy.js');
 for(const profile of registry.profiles()){
  const draft=newDefinition({...profile,processGuide:processGuide(profile.profileKey)});
  const old=structuredClone(draft);
  const options={ownerId:'manager',calendar:{id:'calendar-1',timeZone:'Asia/Kolkata'},workingMinutes:45,marketplace:'amazon.in',sharedFileMinimum:1};
  const result=applyStandardSettings(draft,options);
  const normalized=contracts.definition(result).value;
  assert.deepEqual(draft,old);
  assert.deepEqual(result.activities,draft.activities);
  assert.equal(result.policy.assignment.strategy,'SELLER_OWNER');
  assert.equal(result.policy.review.routing,'SUPERVISOR');
  assert.equal(result.policy.escalation.afterMinutes,45);
  assert.equal(result.policy.evidence.sharedFileMinimum,1);
  assert.equal(result.policy.schedule.frequency,'MANUAL');
  assert.equal(contracts.readiness(normalized).policyComplete,true,profile.profileKey);
  assert.deepEqual(contracts.readiness(normalized).missingPolicy,[],profile.profileKey);
  if(profile.profileKey==='BUY_BOX_RECOVERY'){
   assert.equal(normalized.policy.review.mode,'SYSTEM_FIRST');
   assert.equal(normalized.policy.completion.mode,'VERIFIED_RECOVERY');
   const managed=r5.managedPolicy(normalized);
   assert.equal(managed.catalogMonitoring,true);
   assert.deepEqual(managed.merchantMappings,[]);
  }
 }
 const blank=newDefinition({...registry.profile('BUY_BOX_RECOVERY'),processGuide:processGuide('BUY_BOX_RECOVERY')});
 const incomplete=applyStandardSettings(blank,{ownerId:'manager'});
 assert.equal(contracts.readiness(incomplete).policyComplete,false);
 assert.ok(groupTemplateGaps(contracts.readiness(incomplete).missingPolicy).some(g=>g.label==='Working calendar and time limit'));
 assert.deepEqual(suggestedSources('OOS_REPLENISHMENT','ajio'),['RETAILOPS','BRAND_CENTRAL']);
 assert.deepEqual(suggestedSources('OOS_REPLENISHMENT',''),[]);
 assert.throws(()=>applyStandardSettings(blank,{ownerId:'manager',workingMinutes:0}));
});

test('R32 preserves existing explicitly selected people, source coverage, evidence and completion policy',async()=>{
 const {applyStandardSettings}=await import('../simpleTemplateSettings.mjs');
 const {processGuide}=require('../../../../../backend/services/tasks/amazonProcessGuide.js');
 const draft=newDefinition({...registry.profile('MANAGEMENT_REQUEST'),processGuide:processGuide('MANAGEMENT_REQUEST')});
 draft.policy.assignment={strategy:'EXPLICIT',ownerId:'other-manager',assigneeIds:['employee']};
 draft.policy.review={mode:'HUMAN',reviewerId:'reviewer'};
 draft.policy.sources={mode:'MANUAL',allowedSourceKeys:['APPROVED_FILE'],minimumCoveragePct:90};
 draft.policy.evidence={requiredKinds:['FILE'],minimumCount:2,sharedFileMinimum:2};
 draft.policy.completion={mode:'DELIVERABLES',criteria:'Existing reviewed rule',requiredOutputKeys:[draft.activities[0].key]};
 const after=applyStandardSettings(draft,{ownerId:'manager',calendar:{id:'cal',timeZone:'Asia/Kolkata'},workingMinutes:30});
 for(const key of ['assignment','review','sources','evidence','completion'])assert.deepEqual(after.policy[key],draft.policy[key],key);
 assert.equal(after.policy.escalation.ownerId,'other-manager');
 assert.equal(contracts.readiness(after).policyComplete,true);
});
