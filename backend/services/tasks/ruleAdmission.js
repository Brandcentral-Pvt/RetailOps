'use strict';

const { id } = require('./canonicalContracts');
const { grant } = require('./currentAccess');
const { forbidden } = require('./corePersistence');
const { issueRule } = require('./r18AdmissionContext');
const { workingDeadline } = require('./r18SchedulePolicy');
const { internal } = require('./r25RoutingPolicy');
const { PROFILES, oneRoute, taskError } = require('./ruleTaskScope');

const unavailable = message => taskError('RULES_TASK_TEMPLATE_UNAVAILABLE', message);

function managementDetails(definition) {
  const minimumEvidence = definition.policy.evidence.minimumCount;
  if (!Number.isInteger(minimumEvidence) || minimumEvidence < 0 || minimumEvidence > 5) {
    throw unavailable('This management workflow supports up to five required proof files.');
  }
  const description = definition.description || '';
  const criteria = definition.policy.completion.criteria;
  if (description.length > 1500 || typeof criteria !== 'string' || !criteria.trim()) {
    throw unavailable('Choose management instructions and completion criteria that fit the task form.');
  }
  return { category: 'GENERAL',
    objective: description.length >= 8 ? description : 'Review the matched ASINs for ' + definition.name + '.',
    successCriteria: criteria.length >= 8 ? criteria : 'Complete the approved requirement. ' + criteria,
    deliverableKind: 'TEXT', deliverableLabel: 'Resolution notes for the matched ASINs', minimumEvidence };
}

async function occurrence(tx, sql, templateId, assigneeId, current) {
  // Existing task writers have a unique index on template, employee and occurrence
  // instant. Reserve a free millisecond for this batch under the same transaction.
  const result = await tx.request().input('template', sql.VarChar(50), templateId)
    .input('worker', sql.VarChar(50), assigneeId).input('start', sql.DateTime2(3), current).query(`
      DECLARE @slot datetime2(3)=@start;
      WHILE EXISTS(SELECT 1 FROM dbo.PemsTaskInstances WITH(UPDLOCK,HOLDLOCK)
        WHERE TemplateId=@template AND ReplacementOriginalAssigneeId=@worker AND ReplacementOccurrenceUtc=@slot)
        SET @slot=DATEADD(millisecond,1,@slot);
      SELECT DATEDIFF(millisecond,@start,@slot) offsetMs;`);
  return new Date(current.getTime() + result.recordset[0].offsetMs).toISOString();
}

function makeRuleAdmission({ sql, manager, version, getCalendar, runtime, routes, engine, clock = () => new Date() }) {
  const preparedVersions = new WeakMap();

  async function prepare(tx, actorId, versionId) {
    id(versionId);
    const user = await manager(tx, actorId);
    let target;
    try { target = await version(tx, versionId); } catch (err) {
      if (err.status === 409) throw unavailable(err.message);
      throw err;
    }
    const { row, definition, profile } = target;
    if (!PROFILES.includes(profile.profileKey) || internal(definition.policy)) {
      throw unavailable('Choose a published seller-scoped management request or Buy Box recovery template.');
    }
    if (!profile.permissions.every(permission => grant(user, permission))) throw forbidden();
    const calendarId = definition.policy.schedule.calendarId;
    if (!calendarId) throw unavailable('The published template needs a business calendar for its deadline.');
    const calendar = await getCalendar(tx, calendarId);
    if (definition.policy.schedule.timeZone !== calendar.timeZone) {
      throw unavailable('The published template and its working calendar use different time zones.');
    }
    const extras = profile.profileKey === 'MANAGEMENT_REQUEST' ? managementDetails(definition) : {};
    const key = Object.freeze({ templateId: row.TemplateId, versionId: row.Id, profileKey: profile.profileKey });
    preparedVersions.set(key, { tx, user, target, calendar, extras, pairs: new Map() });
    return key;
  }

  async function admit(tx, { actorId, ruleId, runId, versionId, sellerId, items, prepared }) {
    const state = preparedVersions.get(prepared);
    if (!state || state.tx !== tx || state.user.Id !== actorId || prepared.versionId !== versionId) {
      throw unavailable('Recheck the approved task template in the current transaction.');
    }
    const { user, target, calendar, extras, pairs } = state;
    const { row, profile, definition } = target;
    await runtime.assertAllowed('admit', { transaction: tx, force: true });
    if (!pairs.has(sellerId)) {
      const result = await routes(tx, user, [sellerId], profile, definition);
      pairs.set(sellerId, oneRoute(result.routes));
    }
    const { assigneeId, reviewerId } = pairs.get(sellerId);
    const atUtc = await occurrence(tx, sql, row.TemplateId, assigneeId, clock());
    const context = issueRule(tx, { ruleId, runId, versionId, sellerId, items }, atUtc);
    const dueAtUtc = workingDeadline(atUtc, calendar, definition.policy.deadlines.workingMinutes);
    const created = await engine(profile).assign({ actorId, requestId: context.requestId, expectedRevision: 0,
      versionId, assigneeId, reviewerId, sellerIds: [sellerId], dueAtUtc, ...extras }, context);
    if (!created?.id || created.status !== 'ASSIGNED') {
      throw taskError('RULES_TASK_ADMISSION_BLOCKED','The selected workflow did not create an assigned task.');
    }
    return { id: created.id, versionId, profileKey: profile.profileKey, assigneeId, reviewerId };
  }

  return { prepare, admit };
}

module.exports = { makeRuleAdmission, managementDetails };
