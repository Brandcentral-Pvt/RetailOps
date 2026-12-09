'use strict';

const { id } = require('./canonicalContracts');
const { grant } = require('./currentAccess');
const { forbidden } = require('./corePersistence');
const { issueRule } = require('./r18AdmissionContext');
const { workingDeadline } = require('./r18SchedulePolicy');
const { internal } = require('./r25RoutingPolicy');
const { PROFILES, oneRoute, routeStatus, taskError } = require('./ruleTaskScope');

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

  async function prepare(tx, actorId, versionId, {requireSellerOwner=false}={}) {
    id(versionId);
    const user = await manager(tx, actorId);
    let target;
    try { target = await version(tx, versionId); } catch (err) {
      if (err.status === 409) throw unavailable(err.message);
      throw err;
    }
    const { row, definition, profile } = target;
    if (!PROFILES.includes(profile.profileKey) || internal(definition.policy)) {
      throw unavailable('Choose a published seller-scoped workflow compatible with product-based rules.');
    }
    if(requireSellerOwner&&(definition.policy.assignment?.strategy!=='SELLER_OWNER'||definition.policy.review?.routing!=='SUPERVISOR'))throw unavailable('Publish a seller-owner template with supervisor review for all-seller automation.');
    if (!profile.permissions.every(permission => grant(user, permission))) throw forbidden();
    const calendarId = definition.policy.schedule.calendarId;
    if (!calendarId) throw unavailable('The published template needs a business calendar for its deadline.');
    const calendar = await getCalendar(tx, calendarId);
    if (definition.policy.schedule.timeZone !== calendar.timeZone) {
      throw unavailable('The published template and its working calendar use different time zones.');
    }
    // The specialist policy is a separate immutable publication. Verify it
    // before presenting a route or accepting a new rule version.
    const specialist={
      OOS_REPLENISHMENT:['PemsR6OosPolicies','r6OosPolicy','hash'],
      ASP_RECONCILIATION:['PemsR7AspPolicies','r7AspPolicy','hex'],
      LISTING_MANUAL:['PemsR11ListingPolicies','r11ListingPolicy','hash'],
      LISTING_BULK:['PemsR11ListingPolicies','r11ListingPolicy','hash'],
    }[profile.profileKey];
    if(specialist){
      const [table,module,hash]=specialist;
      const saved=(await tx.request().input('version',sql.VarChar(50),versionId).query(
        'SELECT ConfigJson,ConfigHash FROM dbo.'+table+' WITH(HOLDLOCK) WHERE VersionId=@version')).recordset[0];
      const policy=require('./'+module);let parsed;
      try{parsed=policy.policy(JSON.parse(saved.ConfigJson));}catch{throw unavailable('The reviewed specialist workflow policy is unavailable.');}
      if(policy[hash](parsed)!==saved.ConfigHash)throw unavailable('The reviewed specialist policy integrity check failed.');
      if(profile.profileKey==='OOS_REPLENISHMENT'&&parsed.marketplace!=='amazon.in')throw unavailable('Product rules currently support Amazon India OOS policies only.');
    }
    const extras = profile.profileKey === 'MANAGEMENT_REQUEST' ? managementDetails(definition) : {};
    const key = Object.freeze({ templateId: row.TemplateId, versionId: row.Id, profileKey: profile.profileKey });
    preparedVersions.set(key, { tx, user, target, calendar, extras, pairs: new Map() });
    return key;
  }

  function preparedState(tx, actorId, versionId, prepared) {
    const state = preparedVersions.get(prepared);
    if (!state || state.tx !== tx || state.user.Id !== actorId || prepared.versionId !== versionId) {
      throw unavailable('Recheck the approved task template in the current transaction.');
    }
    return state;
  }

  function candidatesForSeller(state, sellerId, options) {
    const { tx, user, target } = state;
    return routes(tx, user, [sellerId], target.profile, target.definition, { ...options, ruleTask: true });
  }

  async function inspectRouting(tx, { actorId, versionId, prepared, sellerIds }, planAssignment) {
    const state = preparedState(tx, actorId, versionId, prepared);
    if (!grant(state.user, 'rules_manage')) throw forbidden();
    const sellers = [];
    // Profiles may repeat across sellers in this transaction. Seller scope and
    // current availability still have to be checked for each candidate pair.
    const rulePreview = { actors: new Map() };
    // Resolve each seller independently before combining sellers that share
    // exactly the same eligible employee and supervisor.
    for (const sellerId of sellerIds) {
      const result = await candidatesForSeller(state, sellerId, { rulePreview });
      const seller = result.sellers[0];
      if (seller?.id !== sellerId) throw forbidden();
      const status = routeStatus(result.routes);
      const pair = status === 'READY' ? result.routes[0] : null;
      if (planAssignment) {
        if (pair) state.pairs.set(sellerId, pair);
        else state.pairs.delete(sellerId);
      }
      sellers.push({ sellerId, sellerName: seller.name, status,
        ...(result.reason && { reason: result.reason }),
        assignee: pair ? { id: pair.assigneeId, name: pair.assigneeName } : null,
        reviewer: pair ? { id: pair.reviewerId, name: pair.reviewerName } : null });
    }
    return { ready: sellers.every(seller => seller.status === 'READY'), sellers };
  }

  async function admit(tx, { actorId, ruleId, runId, versionId, sellerId, sellerIds, items, prepared }) {
    const state = preparedState(tx, actorId, versionId, prepared);
    const { target, calendar, extras, pairs } = state;
    const { row, profile, definition } = target;
    await runtime.assertAllowed('admit', { transaction: tx, force: true });
    if (sellerIds === undefined && !pairs.has(sellerId)) {
      const result = await candidatesForSeller(state, sellerId);
      pairs.set(sellerId, oneRoute(result.routes));
    }
    const selected = sellerIds === undefined ? [sellerId] : sellerIds;
    if (!Array.isArray(selected) || !selected.length) throw taskError('RULES_TASK_ROUTE_UNAVAILABLE','A task needs at least one assigned seller.');
    const pair = pairs.get(selected[0]);
    if (!pair || selected.some(id => pairs.get(id)?.assigneeId !== pair.assigneeId ||
        pairs.get(id)?.reviewerId !== pair.reviewerId)) {
      throw taskError('RULES_TASK_ROUTE_UNAVAILABLE','All sellers must share the approved employee and supervisor for this task.');
    }
    const { assigneeId, reviewerId } = pair;
    const atUtc = await occurrence(tx, sql, row.TemplateId, assigneeId, clock());
    const context = issueRule(tx, { ruleId, runId, versionId, sellerId, sellerIds, items }, atUtc);
    if(['ASP_RECONCILIATION','LISTING_MANUAL','LISTING_BULK'].includes(profile.profileKey)){
      const overlap=(await tx.request().input('profile',sql.VarChar(50),profile.profileKey)
        .input('pins',sql.NVarChar(sql.MAX),JSON.stringify(context.catalog)).query(`
        SELECT TOP(1) 1 present FROM dbo.PemsTaskCatalogItems p WITH(UPDLOCK,HOLDLOCK)
        JOIN dbo.PemsTaskInstances t WITH(HOLDLOCK) ON t.Id=p.TaskInstanceId
        JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId
        JOIN OPENJSON(@pins) WITH(catalogId varchar(50),sellerId varchar(50),asin nvarchar(100)) j
          ON j.catalogId COLLATE DATABASE_DEFAULT=p.CatalogId COLLATE DATABASE_DEFAULT AND j.sellerId COLLATE DATABASE_DEFAULT=p.SellerId COLLATE DATABASE_DEFAULT
          AND j.asin COLLATE Latin1_General_100_BIN2=p.AsinCode COLLATE Latin1_General_100_BIN2
        WHERE p.Marketplace='amazon.in' AND v.ProfileKey=@profile AND t.Status IN('ASSIGNED','ACCEPTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW','REWORK','REJECTED');`)).recordset;
      if(overlap.length)throw taskError('RULES_TASK_SCOPE_CHANGED','A matched product already has open work in this specialist workflow. Review the existing assignment.');
    }
    const dueAtUtc = workingDeadline(atUtc, calendar, definition.policy.deadlines.workingMinutes);
    const created = await engine(profile).assign({ actorId, requestId: context.requestId, expectedRevision: 0,
      versionId, assigneeId, reviewerId, sellerIds: selected, dueAtUtc, ...extras }, context);
    if (!created?.id || created.status !== 'ASSIGNED') {
      throw taskError('RULES_TASK_ADMISSION_BLOCKED','The selected workflow did not create an assigned task.');
    }
    return { id: created.id, versionId, profileKey: profile.profileKey, assigneeId, reviewerId };
  }

  return { prepare, admit, previewRouting: (tx,args)=>inspectRouting(tx,args,false),
    planRouting: (tx,args)=>inspectRouting(tx,args,true) };
}

module.exports = { makeRuleAdmission, managementDetails };
