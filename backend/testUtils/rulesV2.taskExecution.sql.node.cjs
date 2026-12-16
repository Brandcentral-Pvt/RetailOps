'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { legacySchema, verifyLegacyMigration } = require('./rs08MigrationAcceptance.cjs');
const { verifyEmployeeGroups } = require('./ruleEmployeeGroups.sql.cjs');

// The existing Tasks fixture starts with the production-shaped legacy tables,
// users, seller ownership and supervisor membership used by the R4 acceptance suite.
const names = [
  '115_tasks_replacement_foundation', '116_tasks_replacement_studio', '117_tasks_replacement_execution',
  '118_tasks_buy_box_workspace', '119_tasks_replacement_review', '120_tasks_runtime_control',
  '121_tasks_canonical_contracts', '122_tasks_workbook_import', '123_tasks_r4_management',
  '124_tasks_business_calendars', '125_tasks_r5_buy_box_recovery', '126_tasks_r6_oos_replenishment',
  '127_tasks_r6_oos_verification', '128_tasks_r6_legacy_reconciliation', '129_tasks_r7_asp_reconciliation',
  '130_tasks_r8_cases_communications','131_tasks_r9_df_order_operations','132_tasks_r10_po_lifecycle','133_tasks_r11_listing_optimization',
  '134_buybox_enhancements', '139_tasks_r18_recurring_dispatch', '140_tasks_r18_schedule_collation_repair',
  '141_tasks_activity_updates', '142_tasks_guided_results', '143_tasks_private_evidence',
  '144_tasks_scope_routing', '145_tasks_attention', '149_rules_v2_lifecycle', '150_rules_v2_execution',
  '151_rules_v2_tasks', '152_rules_v2_dispatch', '153_rules_v2_legacy_cutover',
  '154_seller_task_owner','155_rules_v2_ongoing_dispatch','156_rules_v2_alert_actions','157_rules_v2_run_capacity','158_tasks_r18_ongoing_rules','159_tasks_r18_all_seller_rules','160_rules_v2_advanced_alerts','161_tasks_r18_failure_escalations','162_automation_failure_resolution',
];

function definition(calendarId) {
  return {
    schemaVersion: 1, profileKey: 'MANAGEMENT_REQUEST',
    name: 'Check out of stock products', priority: 'P1', source: null,
    description: 'Verify stock for each catalog item assigned to this task.',
    activities: [{ key: 'deliverable', title: 'Check stock', instructions: 'Record the outcome for the assigned items.',
      required: true, outputKind: 'TEXT', dependsOn: [] }],
    policy: {
      assignment: { strategy: 'SELLER_OWNER', assigneeIds: null, ownerId: 'admin' },
      schedule: { frequency: 'MANUAL', timeZone: 'Asia/Kolkata', calendarId },
      deadlines: { workingMinutes: 60 },
      sources: { mode: 'MANUAL', allowedSourceKeys: ['MANUAL'], minimumCoveragePct: 0 },
      evidence: { requiredKinds: ['FILE'], minimumCount: 0 },
      completion: { mode: 'DELIVERABLES', requiredOutputKeys: ['deliverable'], criteria: 'Confirm availability on every assigned catalog item.' },
      review: { mode: 'HUMAN', routing: 'SUPERVISOR' },
      escalation: { ownerId: 'admin', afterMinutes: 120 },
    },
  };
}

async function verifyEditorOptions({ rules, deps, studio, management, calendar, draft, query, permissions }) {
  const options = (kind, query = {}, actorId = 'admin') => rules.listOptions({ actorId, kind, query });
  const names = rows => rows.map(row => row.id);
  const sellers = await options('sellers', { page: '2', limit: '1' }, 'reader');
  assert.deepEqual(sellers, { sellers: [{ id: 's2', name: 'Two' }], pagination: { page: 2, limit: 1, total: 2 } });
  assert.deepEqual(names((await options('sellers', { ids: 's1,paused,ajio,S2' })).sellers), ['s1']);
  assert.deepEqual(names((await options('sellers', { search: 'On' })).sellers), ['s1']);
  assert.equal((await options('sellers', { search: '%' })).pagination.total, 0);
  for (const invalid of [{ limit: '101' }, { page: '0' }, { ids: 's1,ALL' }, { ids: ['s1'] },
    { arbitrary: 'field' }, { ids: Array(101).fill('s1').join(',') }]) {
    await assert.rejects(options('sellers', invalid), { status: 400 });
  }
  for (const kind of ['templates', 'baselines']) {
    await assert.rejects(options(kind, { ids: draft.id }, 'reader'), { status: 403 });
  }
  const original = permissions.reader;
  try {
    permissions.reader = ['rules_view', 'asinmanager_view', 'marketplace_ajio'];
    await assert.rejects(options('sellers', {}, 'reader'), { status: 403 });
  } finally { permissions.reader = original; }

  // A reusable Tasks version can be valid for its general workspace while unsuitable for a rule.
  const offZone = definition(calendar.id);
  offZone.name = 'Manual task in a different zone';
  offZone.policy.schedule.timeZone = 'UTC';
  const other = await studio.createDraft({ actorId: 'admin', requestId: 'rs07-other-template',
    expectedRevision: 0, definition: offZone });
  await management.publish({ actorId: 'admin', requestId: 'rs07-other-publish', expectedRevision: 0,
    templateId: other.templateId, versionId: other.id });
  const general = await require('../services/tasks/r23CreationService').makeCreation(deps).list({ actorId: 'admin' });
  assert.ok(names(general.templates).includes(other.id));
  const templates = await options('templates', { ids: [other.id, draft.id].join(','), limit: '1' });
  assert.deepEqual(names(templates.templates), [draft.id]);
  assert.equal(templates.pagination.total, 1);
  assert.equal(templates.templates[0].name, 'Check out of stock products');
  assert.equal((await options('templates', { ids: other.id })).pagination.total, 0);

  // Publish and import through the same R7 services that supply pricing rule evidence.
  const asp = require('../services/tasks/r7AspService').makeAspR7(deps);
  const priceDefinition = definition(calendar.id);
  priceDefinition.profileKey = 'ASP_RECONCILIATION';
  priceDefinition.name = 'Approved INR price list';
  priceDefinition.policy.sources = { mode: 'IMPORTED', allowedSourceKeys: ['ACCOUNTING_CENTRAL', 'BRAND_CENTRAL', 'RETAILOPS'],
    maxAgeMinutes: 1440, minimumCoveragePct: 0 };
  priceDefinition.policy.assignment = { strategy: 'EXPLICIT', ownerId: 'admin', assigneeIds: ['worker'] };
  priceDefinition.policy.review = { mode: 'HUMAN', reviewerId: 'reviewer' };
  priceDefinition.policy.completion.mode = 'MONITORING_DISPOSITION';
  priceDefinition.policy.evidence = { requiredKinds: ['SOURCE_SNAPSHOT'], minimumCount: 0 };
  priceDefinition.activities[0].outputKind = 'PRICE_ROW';
  const priceVersion = await studio.createDraft({ actorId: 'admin', expectedRevision: 0, requestId: 'rs07-price-def',
    definition: priceDefinition });
  const pricing = { currency: 'INR', taxBasis: 'INCLUSIVE', unitBasis: 'EACH', tolerancePaise: 500,
    baselineSource: 'ACCOUNTING_CENTRAL', observationSources: ['BRAND_CENTRAL', 'RETAILOPS'],
    maxObservationAgeMinutes: 1440, recheckCriterion: 'WITHIN_APPROVED_TOLERANCE', handoffMode: 'DOCUMENTED_EXTERNAL',
    fallbackQueue: 'PRICING_ESCALATION' };
  await asp.publish({ actorId: 'admin', versionId: priceVersion.id, requestId: 'rs07-price-publish', expectedRevision: 0, pricing });
  assert.equal((await options('baselines', { ids: priceVersion.id })).pagination.total, 0);
  await asp.importBaseline({ actorId: 'admin', versionId: priceVersion.id, requestId: 'rs07-price-import', expectedRevision: 0,
    rows: [{ sellerId: 's1', marketplace: 'amazon.in', catalogId: 'a1', asin: 'B000000001', price: '19.99',
      currency: 'INR', taxBasis: 'INCLUSIVE', unitBasis: 'EACH', effectiveAtUtc: new Date(Date.now()-86400000).toISOString(),
      approvedVersion: 'approved-price', accountingReceipt: 'approved-accounting-receipt', documentHash: 'a'.repeat(64) }] });
  const baselines = await options('baselines', { search: 'INR' });
  assert.deepEqual(baselines.baselines, [{ id: priceVersion.id, name: priceDefinition.name, version: 1 }]);
  assert.equal((await options('baselines', { ids: priceVersion.templateId })).pagination.total, 0);
  await query("UPDATE dbo.Sellers SET IsActive=0 WHERE Id='s1'");
  try { assert.equal((await options('baselines', { ids: priceVersion.id })).pagination.total, 0); }
  finally { await query("UPDATE dbo.Sellers SET IsActive=1 WHERE Id='s1'"); }
  return priceVersion;
}

async function verifyRoutingPreview({ rules, config, query, permissions }) {
  const input = { ...config, sellerIds: ['s1', 's2'] };
  const preview = (actorId = 'admin', selection = input) => rules.preview({ actorId, input: selection });
  const state = async () => (await query(`SELECT
    (SELECT COUNT(*) FROM dbo.PemsTaskInstances) tasks,
    (SELECT COUNT(*) FROM dbo.RulesV2Runs) runs,
    (SELECT COUNT(*) FROM dbo.RulesV2RunActions) actions,
    (SELECT COUNT(*) FROM dbo.RulesV2TaskIncidents) incidents,
    (SELECT COUNT(*) FROM dbo.RulesV2Receipts) receipts`)).recordset[0];
  const before = await state();
  const readySeller = (sellerId, sellerName) => ({
    sellerId, sellerName, status: 'READY', assignee: { id: 'worker', name: 'Assigned Employee' },
    reviewer: { id: 'reviewer', name: 'Direct Supervisor' },
  });
  const expected = [readySeller('s1', 'One'), readySeller('s2', 'Two')];
  const first = await preview();
  assert.deepEqual(first.taskRouting, { ready: true, sellers: expected });
  const noMatches = await preview('admin', { ...input, condition: { field: 'stock', operator: 'eq', value: 12345 } });
  assert.equal(noMatches.matched, 0);
  assert.deepEqual(noMatches.taskRouting, first.taskRouting);

  const { task, ...report } = input;
  assert.equal(Object.hasOwn(await preview('admin', { ...report, action: 'REPORT' }), 'taskRouting'), false);
  await assert.rejects(preview('reader'), { status: 403 });
  await assert.rejects(preview('admin', { ...input, sellerIds: ['s1', 'ajio'] }), { status: 403 });
  const savedGrants = permissions.reader;
  try {
    permissions.reader = ['rules_view', 'asinmanager_view', 'tasks_view', 'tasks_manage'];
    const viewOnly = await preview('reader');
    assert.equal(viewOnly.matched, first.matched);
    assert.equal(Object.hasOwn(viewOnly, 'taskRouting'), false);
  } finally { permissions.reader = savedGrants; }

  // One seller now has two eligible employees, the other has none.
  await query("INSERT dbo.UserSupervisors VALUES('peer','reviewer'); DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2'");
  try {
    const blocked = await preview();
    assert.equal(blocked.matched, first.matched);
    assert.deepEqual(blocked.taskRouting, { ready: false, sellers: [
      { sellerId: 's1', sellerName: 'One', status: 'AMBIGUOUS', assignee: null, reviewer: null },
      { sellerId: 's2', sellerName: 'Two', status: 'UNAVAILABLE', assignee: null, reviewer: null },
    ] });
    // An administrator explicitly designates an owner without removing any
    // other seller memberships. The preview and run use that exact pair.
    await query("INSERT dbo.SellerTaskOwners(SellerId,AssigneeId,ReviewerId,UpdatedBy) VALUES('s1','worker','reviewer','admin')");
    const selected = await preview();
    assert.equal(selected.taskRouting.sellers[0].status, 'READY');
    assert.equal(selected.taskRouting.sellers[0].assignee.id, 'worker');
    assert.equal(selected.taskRouting.sellers[1].status, 'UNAVAILABLE');

    // Revoking direct seller access must NEVER fall back to a different
    // employee, even when that other employee remains eligible.
    await query("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s1'");
    const revoked = await preview();
    assert.equal(revoked.taskRouting.sellers[0].status, 'UNAVAILABLE');
    await query("INSERT dbo.UserSellers(UserId,SellerId) VALUES('worker','s1')");
    await query("DELETE dbo.SellerTaskOwners WHERE SellerId='s1'");
    // Select two different seller owners, each with an independent, valid route.
    await query("INSERT dbo.UserSellers VALUES('worker','s2'); DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s1'");
    const split = await preview();
    assert.equal(split.taskRouting.ready, true);
    assert.deepEqual(split.taskRouting.sellers.map(row => [row.sellerId, row.assignee.id]), [['s1', 'peer'], ['s2', 'worker']]);
  } finally {
    await query("DELETE dbo.SellerTaskOwners WHERE SellerId='s1'");
    await query(`DELETE dbo.UserSupervisors WHERE UserId='peer' AND SupervisorId='reviewer';
      INSERT dbo.UserSellers(UserId,SellerId)
        SELECT 'worker',s.Id FROM dbo.Sellers s WHERE s.Id IN ('s1','s2') AND NOT EXISTS
          (SELECT 1 FROM dbo.UserSellers u WHERE u.UserId='worker' AND u.SellerId=s.Id)`);
  }
  assert.deepEqual(await state(), before);
}

async function verifyBuyBoxRuleRouting({ rules, studio, deps, calendar, query, activeRule, pool }) {
  const buyBox = require('../services/tasks/r5BuyBoxService').makeBuyBoxR5(deps);
  const template = definition(calendar.id);
  template.profileKey = 'BUY_BOX_RECOVERY';
  template.name = 'Recover the Buy Box';
  template.description = 'Investigate matched products with a competing Featured Offer.';
  template.policy.assignment = { strategy: 'EXPLICIT', assigneeIds: ['worker'], ownerId: 'admin' };
  template.policy.sources = { mode: 'MANUAL', allowedSourceKeys: ['TRUSTED_OFFER'], maxAgeMinutes: 60, minimumCoveragePct: 0 };
  template.policy.evidence = { requiredKinds: ['MANUAL_ATTESTATION'], minimumCount: 0 };
  template.policy.completion = { mode: 'VERIFIED_RECOVERY', requiredOutputKeys: ['investigate'], criteria: 'Verify recovery of the Featured Offer.' };
  template.policy.review = { mode: 'SYSTEM_FIRST', reviewerId: 'reviewer', fallbackQueue: 'OPERATIONS_ESCALATION' };
  template.policy.escalation.fallbackQueue = 'OPERATIONS_ESCALATION';
  template.activities = [{ key: 'investigate', title: 'Investigate the offer', instructions: 'Record the cause and action taken.',
    required: true, outputKind: 'TEXT', dependsOn: [] }];
  const draft = await studio.createDraft({ actorId: 'admin', requestId: 'routing-buybox-template', expectedRevision: 0, definition: template });
  await buyBox.publish({ actorId: 'admin', versionId: draft.id, requestId: 'routing-buybox-publish', expectedRevision: 0 });
  await query(`UPDATE dbo.Asins SET FeaturedOfferMerchantId='COMPETITOR123' WHERE Id='a1';
    UPDATE dbo.Asins SET FeaturedOfferMerchantId='A1WYWER0W24N8S' WHERE Id='positive';
    INSERT dbo.UserSupervisors VALUES('peer','reviewer')`);
  // Two employees qualify by ownership. The published template pins one of them.
  const input = { name: 'Recorded Buy Box losses', source: 'AMAZON_CATALOG', sellerIds: ['s1'],
    condition: { field: 'buyBox', operator: 'eq', value: 'LOST' }, action: 'CREATE_TASK', task: { templateVersionId: draft.id } };
  const preview = await rules.preview({ actorId: 'admin', input });
  assert.equal(preview.matched, 1);
  const route = preview.taskRouting.sellers[0];
  assert.deepEqual([route.status, route.assignee.id, route.reviewer.id], ['READY', 'worker', 'reviewer']);
  const ruleId = await activeRule(['s1'], 'buybox-routing', input);
  const run = await rules.execute({ actorId: 'admin', ruleId, input: { expectedVersion: 1, expectedRevision: 3, requestId: 'routing-buybox-run' } });
  assert.equal(run.status, 'SUCCEEDED', run.failureCode);
  const { items } = await rules.getRunItems({ actorId: 'admin', ruleId, runId: run.id });
  const linked = items.filter(item => item.taskId);
  assert.deepEqual(linked.map(item => [item.catalogId, item.taskDisposition]), [['a1', 'CREATED']]);
  const row = (await pool.request().input('task', deps.sql.VarChar(50), linked[0].taskId)
    .query('SELECT AssignedTo, ReviewerId, Status FROM dbo.PemsTaskInstances WHERE Id=@task')).recordset[0];
  assert.deepEqual(row, { AssignedTo: route.assignee.id, ReviewerId: route.reviewer.id, Status: 'ASSIGNED' });
  // Cross-source rules must not pick or execute a specialist recovery template.
  const options=await rules.listOptions({actorId:'admin',kind:'templates',query:{source:'CATALOG_GMS',ids:draft.id}});
  assert.equal(options.pagination.total,0);
  const incompatible={...input,source:'CATALOG_GMS',window:{days:1}};
  await assert.rejects(rules.preview({actorId:'admin',input:incompatible}),{code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
  await assert.rejects(rules.mutate({actorId:'admin',kind:'CREATE',input:{
    requestId:'rs192-bad-template',expectedRevision:0,config:incompatible}}),{code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
  return template;
}

async function verifyAutomaticDispatch({ rules, sql, pool, deps, activeRule, tasks, permissions, calendars, multi }) {
  const store = require('../services/rulesV2/dispatchStore').makeDispatchStore(sql);
  const db = require('../services/tasks/corePersistence').makePersistence(deps);
  const sync = (sellerId, eventId) => db.transaction(tx =>
    store.enqueueSync(tx, { source: 'AMAZON_CATALOG', sellerId, eventId }));
  const target = { actorId: 'admin', ruleId: await activeRule(['s1'], 'auto') };
  const postSync = { expectedRevision: 3, expectedVersion: 1, expectedGeneration: 0, trigger: { kind: 'POST_SYNC' } };
  const count = (await tasks()).length;

  await sync('s1', 'before-approval');
  await assert.rejects(rules.setDispatch({ ...target, ruleId: multi, input: postSync }), { status: 400 });
  const approval = await rules.setDispatch({ ...target, input: postSync });
  assert.equal(approval.generation, 1);
  assert.equal((await rules.getDispatch(target)).binding.enabled, true);
  const syncOps=await rules.operations({actorId:'admin',state:'POST_SYNC',limit:100});
  const syncRow=syncOps.rules.find(row=>row.id===target.ruleId);
  assert.ok(syncRow);assert.equal(syncRow.stopGeneration,1);assert.equal(syncRow.triggerKind,'POST_SYNC');
  assert.equal(syncRow.revision,3);assert.equal(syncRow.draftVersion,1);
  assert.ok(syncOps.summary.postSync>=1);
  await sync('s2', 'other-seller');
  assert.equal((await rules.tick()).processed, 0);

  assert.equal(await sync('s1', 'catalog-complete-1'), true);
  assert.equal(await sync('s1', 'catalog-complete-1'), false);
  const polls = await Promise.all([rules.tick(), rules.tick()]);
  assert.equal(polls.reduce((n, poll) => n + poll.processed, 0), 1);
  const history = await rules.listDispatch(target);
  assert.equal(history.pagination.total, 1);
  const first = history.occurrences[0];
  assert.equal(first.status, 'SUCCEEDED');
  const run = await rules.getRun({ ...target, runId: first.runId });
  assert.equal(run.status, 'SUCCEEDED');
  // Automatic receipt identities remain internal; the public run cannot
  // be replayed as a manual request. Verify the actual persisted identity.
  assert.equal(run.requestId,undefined);
  const receipt=(await pool.request().input('run',sql.VarChar(50),run.id)
    .query('SELECT RequestId FROM dbo.RulesV2Runs WHERE Id=@run')).recordset[0].RequestId;
  assert.match(receipt,/^rs06\.[a-f0-9]{40}$/);
  await assert.rejects(rules.execute({ ...target, input: {
    expectedVersion: 1, expectedRevision: 3, requestId: receipt,
  } }), { status: 400 });
  const initialItems = await rules.getRunItems({ ...target, runId: first.runId });
  const assigned = initialItems.items.find(row => row.catalogId === 'a1');
  assert.equal(assigned.taskDisposition, 'CREATED');
  const task = (await tasks()).find(row => row.Id === assigned.taskId);
  assert.deepEqual([task.AssignedTo, task.ReviewerId], ['worker', 'reviewer']);
  await assert.rejects(rules.listDispatch({ ...target, actorId: 'reader' }), { status: 403 });

  assert.equal(await sync('s1', 'catalog-complete-1'), false);
  assert.equal((await rules.tick()).processed, 0);
  await sync('s1', 'catalog-complete-2');
  assert.equal((await rules.tick()).processed, 1);
  const after = await rules.listDispatch(target);
  const newRun = after.occurrences.find(row => row.runId !== first.runId);
  const nextItems = await rules.getRunItems({ ...target, runId: newRun.runId });
  const repeated = nextItems.items.find(row => row.catalogId === 'a1');
  assert.deepEqual([repeated.taskDisposition, repeated.taskId], ['REUSED', assigned.taskId]);
  assert.equal((await tasks()).length, count + 1);
  const monitor=await rules.monitoring({actorId:'admin',engine:'PRODUCT',days:7,section:'RULES',limit:100});
  const monitored=monitor.rows.find(row=>row.ruleId===target.ruleId);
  assert.ok(monitored,'RS23 authorized product rule visible');
  assert.deepEqual([Number(monitored.total),Number(monitored.succeeded),Number(monitored.generated)],[2,2,1],'reused task counted only once');
  assert.equal(monitor.trend.reduce((n,row)=>n+row.total,0),monitor.summary.total);
  const executions=await rules.monitoring({actorId:'admin',section:'RUNS',limit:100});
  assert.ok(executions.rows.some(row=>row.ruleId===target.ruleId&&row.runId===first.runId));
  const sellers=await rules.monitoring({actorId:'admin',section:'SELLERS',limit:100});
  assert.ok(sellers.rows.some(row=>row.sellerId==='s1'&&Number(row.observations)>=2));
  const team=await rules.monitoring({actorId:'admin',section:'TEAM',limit:100});
  assert.ok(team.rows.some(row=>row.personId==='worker'&&row.role==='EMPLOYEE'&&Number(row.generated)>=1));
  assert.ok(team.rows.some(row=>row.personId==='reviewer'&&row.role==='SUPERVISOR'));
  const redacted=await rules.monitoring({actorId:'reader',section:'RULES',limit:100});
  assert.equal(redacted.tasks,null);
  assert.ok(!redacted.rows.some(row=>row.ruleId===target.ruleId));
  assert.ok(redacted.rows.every(row=>!Object.hasOwn(row,'generated')));
  await assert.rejects(rules.monitoring({actorId:'reader',section:'TEAM'}),{status:403});
  await assert.rejects(rules.monitoring({actorId:'worker'}),{status:403});
  await assert.rejects(rules.monitoring({actorId:'admin',days:365}),{status:400});

  await sync('s1', 'after-revocation');
  const original = permissions.admin;
  permissions.admin = ['rules_view','rules_manage','asinmanager_view'];
  try {
    assert.equal((await rules.tick()).processed, 1);
  } finally { permissions.admin = original; }
  const denied = (await rules.listDispatch(target)).occurrences.find(row => row.status === 'FAILED');
  assert.ok(denied, 'a revoked approver cannot admit work');
  assert.equal((await rules.listRuns(target)).pagination.total, 2);
  const issueHistory=await rules.listDispatch({...target,state:'ATTENTION'});
  assert.deepEqual(issueHistory.occurrences.map(row=>row.id),[denied.id]);
  assert.equal(denied.retryEligible,false);
  assert.equal(denied.escalationStatus,'MANAGER_REVIEW','revoked approver must not receive an alert');
  const review={...target,occurrenceId:denied.id,input:{expectedGeneration:1,expectedAttempts:denied.attempts,reason:'Reviewed revoked approval'}};
  assert.equal((await rules.reviewFailure(review)).reviewed,true);
  assert.equal((await rules.reviewFailure(review)).replayed,true);
  await assert.rejects(rules.reviewFailure({...review,actorId:'reader'}),{status:403});
  await assert.rejects(rules.reviewFailure({...review,input:{...review.input,reason:'Different review reason'}}),{status:409});
  assert.equal((await rules.listDispatch({...target,state:'ATTENTION'})).occurrences.find(row=>row.id===denied.id).actions[0].action,'REVIEWED');
  const auditMonitor=await rules.monitoring({actorId:'admin',section:'AUDIT',limit:100});
  assert.equal(auditMonitor.auditAvailable,true);
  assert.ok(auditMonitor.rows.some(row=>row.ruleId===target.ruleId&&row.action==='REVIEWED'));
  assert.ok(auditMonitor.rows.some(row=>row.ruleId===target.ruleId&&row.action==='ESCALATION_MANAGER_REVIEW'));
  const issueOverview=await rules.operations({actorId:'admin',state:'ISSUES',limit:100});
  assert.ok(issueOverview.rules.some(row=>row.id===target.ruleId&&row.failureOccurrenceId===denied.id));
  assert.ok(issueOverview.summary.occurrenceIssues>=1);
  const hiddenIssues=await rules.operations({actorId:'reader',state:'ISSUES',limit:100});
  assert.equal(hiddenIssues.rules.some(row=>row.id===target.ruleId),false);
  await assert.rejects(rules.retryDispatch({...target,occurrenceId:denied.id,input:{expectedGeneration:1,expectedAttempts:denied.attempts}}),{status:409});

  // Expedite the exact pending automatic occurrence with an audit receipt.
  await sync('s1','rs22-temporary-failure');
  const retryClaim=await db.transaction(tx=>store.claim(tx));
  assert.equal(retryClaim.ruleId,target.ruleId);
  await db.transaction(tx=>store.finish(tx,retryClaim,{status:'RETRY',failureCode:'RULES_TEMPORARILY_UNAVAILABLE',delaySeconds:3600}));
  const retryInput={expectedGeneration:1,expectedAttempts:retryClaim.attempts};
  await assert.rejects(rules.retryDispatch({...target,actorId:'reader',occurrenceId:retryClaim.id,input:retryInput}),{status:403});
  const queued=await rules.retryDispatch({...target,occurrenceId:retryClaim.id,input:retryInput});
  assert.equal(queued.queued,true);
  const audit=(await rules.listDispatch({...target,state:'ATTENTION'})).occurrences.find(row=>row.id===retryClaim.id);
  assert.equal(audit.actions[0].action,'RETRY_NOW');
  assert.equal(audit.actions[0].actorId,'admin');
  assert.equal((await rules.tick()).processed,1);
  assert.equal((await rules.listDispatch(target)).occurrences.find(row=>row.id===retryClaim.id).status,'SUCCEEDED');
  await sync('s1','rs22-terminal-failure');
  const failClaim=await db.transaction(tx=>store.claim(tx));
  await db.transaction(tx=>store.finish(tx,failClaim,{status:'FAILED',failureCode:'RULES_DISPATCH_INELIGIBLE'}));
  assert.equal((await rules.escalateOnce()).status,'DELIVERED');
  const deliveredNotice=(await pool.request().input('rule',sql.VarChar(50),target.ruleId).query("SELECT Id,RecipientId,Message FROM dbo.Notifications WHERE ReferenceModel='RulesetFailure' AND ReferenceId=@rule")).recordset;
  assert.equal(deliveredNotice.length,1);assert.equal(deliveredNotice[0].RecipientId,'admin');
  await pool.request().input('id',sql.VarChar(50),deliveredNotice[0].Id).query('DELETE dbo.Notifications WHERE Id=@id');
  assert.equal((await rules.escalateOnce()).processed,false);
  assert.equal((await rules.listDispatch(target)).occurrences.find(row=>row.id===failClaim.id).escalationStatus,'DELIVERED');

  // Enroll just before a known slot, then let the worker use the real SQL clock.
  // This exercises late admission inside grace without changing persisted rows or sleeping.
  const utcCalendar = await calendars.create({ actorId: 'admin', requestId: 'dispatch-calendar', expectedRevision: 0,
    definition: { name: 'Rule calendar UTC', timeZone: 'UTC', workingDays: [1,2,3,4,5,6,7],
      startLocal: '00:00', endLocal: '23:59', closedDates: [] } });
  const clock = (await pool.request().query("SELECT CONVERT(varchar(23),SYSUTCDATETIME(),126)+'Z' nowUtc")).recordset[0].nowUtc;
  const slot = new Date(Math.floor(Date.parse(clock) / 60000) * 60000 - 120000);
  if (slot.toISOString().slice(11, 16) === '23:59') slot.setUTCMinutes(58);
  const enrollment = new Date(slot.getTime() - 60000);
  const scheduler = require('../services/rulesV2/service').makeService({ ...deps, dispatchClock: () => enrollment });
  const nextDate = new Date(slot.getTime() + 86400000).toISOString().slice(0, 10);
  const trigger = { kind: 'SCHEDULE', calendarId: utcCalendar.id, calendarRevision: 1, frequency: 'DAILY',
    startDate: slot.toISOString().slice(0,10), endDate: nextDate, localTime: slot.toISOString().slice(11,16),
    graceMinutes: 60, missedRun: 'SKIP' };
  const configured = await scheduler.setDispatch({ ...target, input: { ...postSync, expectedGeneration: 1, trigger } });
  assert.equal(configured.generation, 2);
  const scheduledOps=await rules.operations({actorId:'admin',state:'SCHEDULED',limit:100});
  const scheduledRow=scheduledOps.rules.find(row=>row.id===target.ruleId);
  assert.ok(scheduledRow);assert.equal(scheduledRow.stopGeneration,2);assert.equal(scheduledRow.cadence,'DAILY');
  assert.equal(scheduledRow.legacyEndDate,nextDate);assert.ok(scheduledRow.nextAttemptAtUtc);
  assert.ok(scheduledOps.summary.scheduled>=1);
  const dueOps=await rules.operations({actorId:'admin',state:'DUE',limit:100});
  assert.ok(dueOps.rules.some(row=>row.id===target.ruleId));
  assert.ok(dueOps.summary.due>=1);
  const upcomingMonitor=await rules.monitoring({actorId:'admin',section:'UPCOMING',limit:100});
  assert.ok(upcomingMonitor.rows.some(row=>row.ruleId===target.ruleId&&row.kind==='SCHEDULE'));
  await assert.rejects(rules.stopDispatch({ ...target, input: { expectedGeneration: 1 } }), { status: 409 });
  const pending = await rules.listDispatch(target);
  assert.equal(pending.pagination.total, 2, 'history is scoped to the newly approved generation');
  assert.ok(pending.occurrences.every(row => row.status === 'PENDING'));
  assert.equal((await rules.tick()).processed, 1);
  const current = (await rules.listDispatch(target)).occurrences;
  assert.deepEqual(current.map(row => row.status).sort(), ['PENDING','SUCCEEDED']);
  assert.equal((await tasks()).length, count + 1);
  const stopped = await rules.stopDispatch({ ...target, input: { expectedGeneration: 2 } });
  assert.equal(stopped.enabled, false);
  const stoppedOps=await rules.operations({actorId:'admin',state:'STOPPED',limit:100});
  const stoppedRow=stoppedOps.rules.find(row=>row.id===target.ruleId);
  assert.ok(stoppedRow);assert.equal(stoppedRow.stopGeneration,null);assert.equal(stoppedRow.nextAttemptAtUtc,null);
  assert.equal(stoppedRow.ruleState,'ACTIVE');
  const remaining = await pool.request().input('id', sql.UniqueIdentifier, configured.id).query(
    'SELECT Status status FROM dbo.RulesV2Occurrences WHERE BindingId=@id AND Generation=2');
  assert.deepEqual(remaining.recordset.map(row => row.status).sort(), ['SKIPPED','SUCCEEDED']);
  await sync('s1', 'after-stop');
  assert.equal((await rules.tick()).processed, 0);

  // A new manager approval removes the end date. Only a bounded initial
  // window is persisted. The worker must extend that window when it runs low,
  // without duplicate occurrence keys or a new authorization request.
  const ongoing = { ...trigger };
  delete ongoing.endDate;
  const continuous = await scheduler.setDispatch({ ...target, input: { ...postSync,
    expectedGeneration: 3, trigger: ongoing } });
  assert.equal(continuous.generation,4);
  assert.equal(Object.hasOwn(continuous.config,'endDate'),false);
  const ongoingRow=(await rules.operations({actorId:'admin',state:'SCHEDULED',limit:100})).rules.find(row=>row.id===target.ruleId);
  assert.ok(ongoingRow);assert.equal(ongoingRow.legacyEndDate,null);assert.equal(ongoingRow.stopGeneration,4);
  const totals = async () => (await pool.request().input('id',sql.UniqueIdentifier,continuous.id)
    .input('gen',sql.Int,continuous.generation).query(`
      SELECT COUNT_BIG(*) total,COUNT(DISTINCT LocalDate) distinctDays
      FROM dbo.RulesV2Occurrences WHERE BindingId=@id AND Generation=@gen;`)).recordset[0];
  const initial = await totals();
  assert.equal(Number(initial.total),45);
  assert.equal(Number(initial.distinctDays),45);
  await pool.request().input('id',sql.UniqueIdentifier,continuous.id)
    .input('gen',sql.Int,continuous.generation).query(`
      DELETE FROM dbo.RulesV2Occurrences WHERE BindingId=@id AND Generation=@gen
        AND LocalDate>DATEADD(day,10,CONVERT(date,SYSUTCDATETIME()));
      UPDATE dbo.RulesV2Bindings SET LastPlanAttemptUtc=DATEADD(minute,-20,SYSUTCDATETIME())
        WHERE Id=@id;`);
  const shortened = await totals();
  assert.ok(Number(shortened.total) < Number(initial.total));
  await rules.tick();
  const replenished = await totals();
  assert.ok(Number(replenished.total) > Number(shortened.total),
    'the trusted dispatcher extends a perpetual schedule before the stored dates run out');
  assert.equal(Number(replenished.total),Number(replenished.distinctDays),
    'calendar dates and dispatch identities are never duplicated');
  await rules.tick();
  assert.deepEqual(await totals(),replenished,'repeated polls do not duplicate occurrences');
  const halted=await rules.stopDispatch({ ...target,input:{expectedGeneration:4} });
  assert.equal(halted.enabled,false);
  await rules.tick();
  assert.deepEqual(await totals(),replenished,'stopped triggers cannot create new occurrences');
  return { scheduler, trigger };
}

async function verifyCombinedTasks({rules,query,draft,activeRule,tasks,permissions,schedule,workspace,pool,sql}) {
  const manager={actorId:'admin'};
  const condition=field=>({mode:'ALL',children:[
    {field:'stock',operator:'eq',value:0},{field,operator:'gt',value:0}
  ]});
  const date='2024-03-01';
  // Source tables are disposable fixtures, shaped for the production adapters.
  await query(`
    CREATE TABLE dbo.GmsDailyPerformance([Date] datetime2,Asin varchar(20),SellerId varchar(50),StoreCode varchar(20),
      OrderedRevenue decimal(18,2),OrderedUnits int,ShippedRevenue decimal(18,2),ShippedCOGS decimal(18,2),
      ShippedUnits int,CustomerReturns int);
    CREATE TABLE dbo.AdsProductDailyFacts([Date] date,Asin varchar(10),SellerId varchar(50),ReportType varchar(20),
      Marketplace nvarchar(50),Currency char(3),AdSpend decimal(28,10),AdSales decimal(28,10),
      TotalSales decimal(28,10),Orders bigint,Conversions bigint,Clicks bigint,Impressions bigint);
    CREATE TABLE dbo.DailyInventorySnapshots(Id int,SellerId varchar(50),ReportDate date,Revision int,PublishedAtUtc datetime2);
    CREATE TABLE dbo.DailyInventoryRows(SnapshotId int,Asin nvarchar(100),Sku nvarchar(255),
      MatchStatus varchar(24),BrandQuantity int,VcQuantity int);
    UPDATE dbo.Asins SET StockLevel=0 WHERE Id IN ('a1','a2');
    INSERT dbo.GmsDailyPerformance([Date],Asin,SellerId,StoreCode,OrderedUnits)
      VALUES ('2024-03-01','B000000001','s1','IN',12),('2024-03-01','B000000001','s2','IN',0);
    INSERT dbo.AdsProductDailyFacts([Date],Asin,SellerId,ReportType,Marketplace,Currency,AdSpend)
      VALUES ('2024-03-01','B000000001','s1','daily','amazon.in','INR',100),('2024-03-01','B000000001','s2','daily','amazon.in','INR',0);
    INSERT dbo.DailyInventorySnapshots VALUES(1,'s1','2024-03-01',1,'2024-03-01T10:00:00');
    INSERT dbo.DailyInventoryRows SELECT 1,AsinCode,Sku,'MATCHED',0,8 FROM dbo.Asins WHERE Id='a1';
  `);
  await query(`
    IF COL_LENGTH('dbo.Asins','LQSGrade') IS NULL ALTER TABLE dbo.Asins ADD LQSGrade varchar(2);
    IF COL_LENGTH('dbo.Asins','TitleScore') IS NULL ALTER TABLE dbo.Asins ADD TitleScore int;
    IF COL_LENGTH('dbo.Asins','BulletScore') IS NULL ALTER TABLE dbo.Asins ADD BulletScore int;
    IF COL_LENGTH('dbo.Asins','ImageScore') IS NULL ALTER TABLE dbo.Asins ADD ImageScore int;
    IF COL_LENGTH('dbo.Asins','DescriptionScore') IS NULL ALTER TABLE dbo.Asins ADD DescriptionScore int;`);
  await query(`UPDATE dbo.Asins SET LQS=60,LQSGrade='C',TitleScore=100,BulletScore=100,ImageScore=20,DescriptionScore=0 WHERE Id='a1';
    INSERT dbo.GmsDailyPerformance([Date],Asin,SellerId,StoreCode,OrderedUnits) VALUES('2024-02-29','B000000001','s1','IN',4);`);
  const execute=(ruleId,requestId)=>rules.execute({...manager,ruleId,input:{requestId,expectedRevision:3,expectedVersion:1}});
  const linked=async(ruleId,runId)=>(await rules.getRunItems({...manager,ruleId,runId,limit:100})).items.filter(i=>i.taskId);
  const taskCount=async()=>(await tasks()).length;
  const templateOptions=await rules.listOptions({...manager,kind:'templates',query:{source:'CATALOG_GMS',limit:'100'}});
  assert.ok(templateOptions.templates.some(t=>t.id===draft.id));
  assert.ok(templateOptions.templates.every(t=>t.profileKey==='MANAGEMENT_REQUEST'));
  await assert.rejects(rules.listOptions({...manager,kind:'sellers',query:{source:'CATALOG_GMS'}}),{status:400});
  await assert.rejects(rules.listOptions({...manager,kind:'templates',query:{source:'NOT_A_SOURCE'}}),{status:400});

  let gmsRule,gmsFirst;
  for(const [source,field,temporal,extra=[]] of [
    ['CATALOG_GMS','gmsOrderedUnits',{window:{days:1,endDate:date}}],
    ['CATALOG_ADS','adsSpend',{window:{days:1,endDate:date}}],
    ['CATALOG_INVENTORY','vcQuantity',{snapshot:{maxAgeDays:0,asOfDate:date}}],
    ['CATALOG_GMS_ADS','adsSpend',{window:{days:1,endDate:date}},[{field:'gmsOrderedUnits',operator:'gt',valueField:'gmsOrderedUnitsPrevious'}]],
    ['CATALOG_QUALITY','qualityScore',{}],
    ['CATALOG_INVENTORY_QUALITY','qualityScore',{snapshot:{maxAgeDays:0,asOfDate:date}},[{field:'brandQuantity',operator:'ne',valueField:'vcQuantity'}]]
  ]){
    const input={name:'RS19.2 '+source,source,sellerIds:['s1','s2'],action:'CREATE_TASK',
      task:{templateVersionId:draft.id},condition:{mode:'ALL',children:[...condition(field).children,...extra]},...temporal};
    const before=await taskCount();
    const preview=await rules.preview({...manager,input,coverage:'full'});
    assert.equal(preview.matched,1);
    assert.deepEqual(preview.sample.map(i=>[i.sellerId,i.catalogId]),[['s1','a1']]);
    assert.ok(preview.taskRouting.ready);
    assert.equal(await taskCount(),before);
    const ruleId=await activeRule(['s1','s2'],'rs192-'+source,input);
    const first=await execute(ruleId,'rs192-first-'+source);
    assert.equal(first.status,'SUCCEEDED',first.failureCode);
    assert.deepEqual(first.metadata.taskImpact,{createdTasks:1,reusedTasks:0,newItems:1,reusedItems:0});
    const pins=await linked(ruleId,first.id);
    if(source==='CATALOG_GMS_ADS'){
      assert.deepEqual(first.metadata.componentSources,['AMAZON_CATALOG','GMS_SALES','AMAZON_ADS']);
      assert.deepEqual(pins[0].evidence,{stock:0,adsSpend:100,gmsOrderedUnits:12,gmsOrderedUnitsPrevious:4});
    }
    if(source==='CATALOG_INVENTORY_QUALITY'){
      assert.deepEqual(first.metadata.componentSources,['AMAZON_CATALOG','PUBLISHED_INVENTORY','LISTING_QUALITY']);
      assert.deepEqual(pins[0].evidence,{stock:0,qualityScore:60,brandQuantity:0,vcQuantity:8});
    }
    assert.equal(pins.length,1);
    assert.deepEqual([pins[0].sellerId,pins[0].catalogId,pins[0].taskDisposition],['s1','a1','CREATED']);
    const assigned=await workspace.detail({actorId:'worker',taskId:pins[0].taskId,mode:'employee'});
    assert.equal(assigned.task.reviewerId,'reviewer');
    assert.deepEqual(assigned.ruleItems.map(i=>i.catalogId),['a1']);
    assert.equal(Object.hasOwn(assigned.ruleItems[0],'evidence'),false);
    await assert.rejects(workspace.detail({actorId:'peer',taskId:pins[0].taskId,mode:'employee'}),{status:403});
    const repeated=await execute(ruleId,'rs192-repeat-'+source);
    assert.equal(repeated.status,'SUCCEEDED',repeated.failureCode);
    assert.equal((await linked(ruleId,repeated.id))[0].taskId,pins[0].taskId);
    assert.equal((await linked(ruleId,repeated.id))[0].taskDisposition,'REUSED');
    assert.equal(await taskCount(),before+1);
    assert.equal((await execute(ruleId,'rs192-first-'+source)).id,first.id);
    if(source==='CATALOG_GMS'){gmsRule=ruleId;gmsFirst=pins[0].taskId;}
  }
  // A missing report is unknown, not recovery. A definite nonmatch ends
  // the rule incident, and a later match can open a new task.
  await query("DELETE dbo.GmsDailyPerformance WHERE SellerId='s1'");
  const unknown=await execute(gmsRule,'rs192-gms-unknown');
  assert.equal(unknown.status,'SUCCEEDED',unknown.failureCode);
  assert.equal((await linked(gmsRule,unknown.id)).length,0);
  assert.equal((await rules.getRunItems({...manager,ruleId:gmsRule,runId:unknown.id})).items.find(i=>i.catalogId==='a1').verdict,'UNKNOWN');
  await query("INSERT dbo.GmsDailyPerformance([Date],Asin,SellerId,StoreCode,OrderedUnits) VALUES('2024-03-01','B000000001','s1','IN',12)");
  const restored=await execute(gmsRule,'rs192-gms-restored');
  assert.equal((await linked(gmsRule,restored.id))[0].taskId,gmsFirst);
  await query("UPDATE dbo.GmsDailyPerformance SET OrderedUnits=0 WHERE SellerId='s1'");
  const noMatch=await execute(gmsRule,'rs192-gms-resolved');
  assert.equal(noMatch.status,'SUCCEEDED',noMatch.failureCode);assert.equal(noMatch.matched,0);
  await query("UPDATE dbo.GmsDailyPerformance SET OrderedUnits=12");
  const renewed=await execute(gmsRule,'rs192-gms-renewed');
  assert.notEqual((await linked(gmsRule,renewed.id))[0].taskId,gmsFirst);
  const original=permissions.reader;
  permissions.reader=['rules_view','rules_manage','asinmanager_view','tasks_view','tasks_manage'];
  try{
    await assert.rejects(rules.detail({actorId:'reader',ruleId:gmsRule}),{status:403});
    await assert.rejects(rules.getRunItems({actorId:'reader',ruleId:gmsRule,runId:restored.id}),{status:403});
    await assert.rejects(rules.listOptions({actorId:'reader',kind:'templates',query:{source:'CATALOG_GMS'}}),{status:403});
    assert.equal((await rules.list({actorId:'reader',source:'CATALOG_GMS'})).pagination.total,0);
  }finally{permissions.reader=original;}

  const groupedId=await activeRule(null,'rs192-scheduled',{source:'CATALOG_GMS',sellerScope:'ALL_ASSIGNED',
    window:{days:1,endDate:date},condition:condition('gmsOrderedUnits')});
  const target={...manager,ruleId:groupedId};
  const saved=(await rules.detail(target)).published.config;
  const grouped=await rules.preview({...manager,input:saved,coverage:'full'});
  assert.equal(grouped.matched,2);
  const before=await taskCount();
  assert.equal(grouped.taskRouting.groups.find(g=>g.assignee.id==='worker').matched,2);
  const dispatch={expectedRevision:3,expectedVersion:1,expectedGeneration:0};
  await assert.rejects(rules.setDispatch({...target,input:{...dispatch,trigger:{kind:'POST_SYNC'}}}),{status:400});
  const ongoing={...schedule.trigger};delete ongoing.endDate;
  const binding=await schedule.scheduler.setDispatch({...target,input:{...dispatch,trigger:ongoing}});
  assert.equal(Object.hasOwn(binding.config,'endDate'),false);
  try{
    await rules.tick();
    // Rolling schedules materialize 45 slots; descending history defaults to
    // 25 per page, so the due (oldest) occurrence is not on its first page.
    const history=await rules.listDispatch({...target,limit:100});
    assert.equal(history.pagination.total,45);
    const occurrence=history.occurrences.find(o=>o.status==='SUCCEEDED');
    assert.ok(occurrence,'approved cross-source schedule must complete: '+JSON.stringify(history.occurrences.map(o=>[o.status,o.failureCode])));
    const run=await rules.getRun({...target,runId:occurrence.runId});
    assert.deepEqual(run.metadata.taskImpact,{createdTasks:1,reusedTasks:0,newItems:2,reusedItems:0});
    const pins=await linked(groupedId,run.id);
    assert.deepEqual(pins.map(i=>i.catalogId).sort(),['a1','a2']);
    assert.equal(new Set(pins.map(i=>i.taskId)).size,1);
    const task=(await pool.request().input('id',sql.VarChar(50),pins[0].taskId)
      .query('SELECT AssignedTo,ReviewerId,Status FROM dbo.PemsTaskInstances WHERE Id=@id')).recordset[0];
    assert.deepEqual(task,{AssignedTo:'worker',ReviewerId:'reviewer',Status:'ASSIGNED'});
    await rules.tick();
    assert.equal(await taskCount(),before+1);
  }finally{await rules.stopDispatch({...target,input:{expectedGeneration:binding.generation}});}
}

async function verifySpecialistRules({rules,deps,studio,calendar,priceVersion,activeRule,query,pool,sql,workspace}){
  const actorId='admin',manager={actorId};
  const oos=require('../services/tasks/r6OosService').makeOosR6(deps);
  const listing=require('../services/tasks/r11ListingService').makeListingR11(deps);
  const makeDefinition=profileKey=>{
    const d=definition(calendar.id);d.profileKey=profileKey;d.name='RS20 '+profileKey;
    d.policy.assignment={strategy:'EXPLICIT',assigneeIds:['worker'],ownerId:'admin'};
    d.policy.review={mode:'HUMAN',reviewerId:'reviewer',fallbackQueue:profileKey==='OOS_REPLENISHMENT'?'OPERATIONS_ESCALATION':'CATALOG_REVIEW'};
    d.policy.escalation={ownerId:'admin',fallbackQueue:d.policy.review.fallbackQueue,afterMinutes:180};
    d.policy.completion.mode='MONITORING_DISPOSITION';
    d.policy.sources=profileKey==='OOS_REPLENISHMENT'?{mode:'IMPORTED',allowedSourceKeys:['RETAILOPS','BRAND_CENTRAL','VENDOR_CENTRAL'],maxAgeMinutes:90,minimumCoveragePct:0}:{mode:'MANUAL',allowedSourceKeys:['MANUAL_PORTAL','EXTERNAL_FILE'],maxAgeMinutes:1440,minimumCoveragePct:0};
    d.policy.evidence={requiredKinds:[profileKey==='OOS_REPLENISHMENT'?'MANUAL_ATTESTATION':'EXTERNAL_RECEIPT'],minimumCount:0};
    d.activities[0].outputKind=profileKey==='OOS_REPLENISHMENT'?'TEXT':'CONTENT_CHANGE';
    return d;
  };
  const publish=async(profileKey)=>{
    const version=await studio.createDraft({...manager,requestId:'rs20-draft-'+profileKey,expectedRevision:0,definition:makeDefinition(profileKey)});
    const command={...manager,requestId:'rs20-pub-'+profileKey,expectedRevision:0,versionId:version.id};
    if(profileKey==='OOS_REPLENISHMENT')await oos.publish({...command,verification:{marketplace:'amazon.in',sourcePriority:['RETAILOPS','BRAND_CENTRAL','VENDOR_CENTRAL'],maxAgeMinutesBySource:{RETAILOPS:30,BRAND_CENTRAL:60,VENDOR_CENTRAL:90},recoveryBasis:'BOTH',minimumQuantity:1,followUpMinutes:60,escalationAfterMinutes:180}});
    else await listing.publish({...command,processing:{allowedFields:['title','description'],clearableFields:['description'],recheckMinutes:20,deadlineMinutes:120,maxRows:20,maxSourceAgeMinutes:1440,fallbackQueue:'CATALOG_REVIEW',schemaVersion:'RETAILOPS_LISTING_DIFF_CSV_V1'}});
    return version;
  };
  await query("INSERT dbo.OosIncidents(Id,SellerId,Channel,AsinCode,EpisodeKey,Status) VALUES('rs20-oos-a1','s1','amazon.in','B000000001','ongoing','OPEN'),('rs20-oos-positive','s1','amazon.in','B000000002','ongoing','OPEN')");
  const oosVersion=await publish('OOS_REPLENISHMENT');
  const manualVersion=await publish('LISTING_MANUAL'),bulkVersion=await publish('LISTING_BULK');
  const options=(source,extra={})=>rules.listOptions({...manager,kind:'templates',query:{source,limit:'100',...extra}});
  assert.ok((await options('CATALOG_INVENTORY')).templates.some(t=>t.id===oosVersion.id));
  assert.ok(!(await options('CATALOG_GMS_ADS')).templates.some(t=>t.id===oosVersion.id));
  assert.ok(!(await options('ACCOUNTING_PRICING')).templates.some(t=>t.id===priceVersion.id));
  assert.ok((await options('ACCOUNTING_PRICING',{baselineVersionId:priceVersion.id})).templates.some(t=>t.id===priceVersion.id));
  assert.ok((await options('CATALOG_QUALITY')).templates.some(t=>t.id===bulkVersion.id));
  const baseCondition={field:'asin',operator:'eq',value:'B000000001'};
  const cases=[
    {profile:'OOS_REPLENISHMENT',version:oosVersion,source:'CATALOG_INVENTORY',snapshot:{maxAgeDays:0,asOfDate:'2024-03-01'},condition:{mode:'ALL',children:[baseCondition,{field:'vcQuantity',operator:'gt',value:0}]}},
    {profile:'ASP_RECONCILIATION',version:priceVersion,source:'ACCOUNTING_PRICING',snapshot:{maxAgeDays:3},baselineVersionId:priceVersion.id,condition:{field:'approvedPaise',operator:'gt',value:0}},
    {profile:'LISTING_MANUAL',version:manualVersion,source:'CATALOG_QUALITY',condition:{mode:'ALL',children:[baseCondition,{field:'qualityScore',operator:'lt',value:70}]}},
    {profile:'LISTING_BULK',version:bulkVersion,source:'CATALOG_QUALITY',condition:baseCondition},
  ];
  for(const {profile,version,...params} of cases){
    const input={name:'RS20 '+profile,action:'CREATE_TASK',sellerIds:['s1'],task:{templateVersionId:version.id},...params};
    const preview=await rules.preview({...manager,input,coverage:'full'});
    assert.equal(preview.matched,1);
    assert.equal(preview.sample[0].catalogId,'a1');
    assert.ok(preview.taskRouting.ready);
    const ruleId=await activeRule(['s1'],'rs20-'+profile,input);
    const execute=requestId=>rules.execute({...manager,ruleId,input:{requestId,expectedRevision:3,expectedVersion:1}});
    const first=await execute('rs20-first-'+profile);
    assert.equal(first.status,'SUCCEEDED',first.failureCode);
    const pins=(await rules.getRunItems({...manager,ruleId,runId:first.id})).items.filter(i=>i.taskId);
    assert.equal(pins.length,1);assert.equal(pins[0].catalogId,'a1');
    const taskId=pins[0].taskId;
    const task=await workspace.detail({actorId:'worker',taskId,mode:'employee'});
    assert.equal(task.task.profileKey,profile);assert.equal(task.task.reviewerId,'reviewer');
    assert.deepEqual(task.ruleItems.map(p=>p.catalogId),['a1']);
    await assert.rejects(workspace.detail({actorId:'peer',taskId,mode:'employee'}),{status:403});
    if(profile==='OOS_REPLENISHMENT'){
      const rows=(await pool.request().input('task',sql.VarChar(50),taskId).query('SELECT CatalogId,LegacyIncidentId FROM dbo.PemsR6OosItems WHERE TaskInstanceId=@task')).recordset;
      assert.deepEqual(rows,[{CatalogId:'a1',LegacyIncidentId:'rs20-oos-a1'}]);
    }
    if(profile==='ASP_RECONCILIATION'){
      const rows=(await pool.request().input('task',sql.VarChar(50),taskId).query('SELECT CatalogId,BaselineId FROM dbo.PemsR7AspItems WHERE TaskInstanceId=@task')).recordset;
      assert.deepEqual(rows,[{CatalogId:'a1',BaselineId:pins[0].evidence.approvedBaselineId}]);
    }
    if(profile.startsWith('LISTING_')){
      const catalog=await listing.catalog({actorId:'worker',taskId,sellerId:'s1'});
      assert.deepEqual(catalog.items.map(p=>p.catalogId),['a1']);
      assert.deepEqual((await listing.catalog({actorId:'worker',taskId,sellerId:'s1',search:'stocked'})).items,[]);
      await query("UPDATE dbo.Asins SET Sku='rs20-changed' WHERE Id='a1'");
      try{assert.deepEqual((await listing.catalog({actorId:'worker',taskId,sellerId:'s1'})).items,[]);}
      finally{await query("UPDATE dbo.Asins SET Sku='revised-sku' WHERE Id='a1'");}
    }
    const again=await execute('rs20-repeat-'+profile);
    assert.equal(again.status,'SUCCEEDED',again.failureCode);
    const repeat=(await rules.getRunItems({...manager,ruleId,runId:again.id})).items.filter(i=>i.taskId);
    assert.equal(repeat[0].taskId,taskId);assert.equal(repeat[0].taskDisposition,'REUSED');
  }
  const bad={name:'RS20 missing incident',source:'AMAZON_CATALOG',sellerIds:['s1'],action:'CREATE_TASK',task:{templateVersionId:oosVersion.id},condition:{field:'asin',operator:'eq',value:'B000000003'}};
  const ruleId=await activeRule(['s1'],'rs20-no-oos',bad);
  const failed=await rules.execute({...manager,ruleId,input:{requestId:'rs20-no-oos-run',expectedRevision:3,expectedVersion:1}});
  assert.equal(failed.status,'FAILED');assert.equal((await rules.getRunItems({...manager,ruleId,runId:failed.id})).pagination.total,0);
}

async function verifyOngoingWorkflow({deps,draft,calendar,query,permissions}){
  const {makeSchedules}=require('../services/tasks/r18ScheduleService');
  const {localDate,addDays}=require('../services/tasks/r18SchedulePolicy');
  let time=new Date();
  const schedules=makeSchedules({...deps,clock:()=>time,isEnabled:()=>true});
  const manager={actorId:'admin'};
  const startDate=addDays(localDate(time,'Asia/Kolkata'),1);
  const input={versionId:draft.id,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],
    calendarId:calendar.id,calendarRevision:calendar.revision,frequency:'DAILY',localTime:'10:00',weekdays:null,monthDay:null,
    missedRun:'SKIP',startDate,graceMinutes:30,reason:'Reviewed ongoing workload',
    extras:{category:'GENERAL',objective:'Check assigned products for exceptions',successCriteria:'Record and review results',deliverableKind:'TEXT',deliverableLabel:'Work summary',minimumEvidence:0},
    taskRule:{name:'RS20 ongoing workflow',trigger:'NO_OPEN_TASK'}};
  assert.equal((await schedules.status(manager)).ongoingSupported,true);
  const preview=await schedules.preview({...manager,input});
  assert.equal(preview.slots.length,45);assert.equal(Object.hasOwn(preview.config,'endDate'),false);
  const plan=await schedules.create({...manager,requestId:'rs20-rolling-plan',expectedRevision:0,input:preview.config,previewHash:preview.previewHash});
  let detail=await schedules.detail({...manager,planId:plan.id});
  assert.equal(detail.pagination.total,45);assert.equal(detail.plannedThrough,addDays(startDate,44));
  await assert.rejects(schedules.preview({...manager,input}),{status:409});
  time=new Date(preview.slots[0].atUtc);
  const due=await schedules.runOnce();
  assert.equal(due.state,'DEFERRED');assert.equal(due.reason,'OPEN_WORK_ALREADY_ASSIGNED');
  time=new Date(time.getTime()+30*86400000);
  const renewed=await schedules.refreshOngoing();
  assert.equal(renewed.planId,plan.id);assert.equal(renewed.planningFailureCode,null);
  detail=await schedules.detail({...manager,planId:plan.id,page:2,limit:45});
  assert.equal(detail.pagination.total,90);assert.equal(detail.slots.length,45);
  assert.equal(detail.plannedThrough,addDays(startDate,89));
  assert.equal((await schedules.refreshOngoing()).processed,false);
  time=new Date(time.getTime()+45*86400000);
  const old=permissions.admin;permissions.admin=['tasks_view','tasks_manage'];
  try{
    const blocked=await schedules.refreshOngoing();
    assert.equal(blocked.planId,plan.id);assert.ok(blocked.planningFailureCode);
  }finally{permissions.admin=old;}
  assert.equal((await schedules.detail({...manager,planId:plan.id})).pagination.total,90);
  await schedules.stop({...manager,planId:plan.id,requestId:'rs20-rolling-stop',expectedRevision:0,reason:'Stop future workflow assignments'});
  assert.equal((await schedules.refreshOngoing()).processed,false);
  assert.equal((await schedules.detail({...manager,planId:plan.id})).state,'STOPPED');
  assert.equal((await query("SELECT COUNT(*) n FROM dbo.PemsTaskOccurrenceIdentities WHERE OccurrenceKey LIKE 'schedule:%'")).recordset[0].n,0);
}

async function verifyAllSellerWorkflow({deps,draft,calendar,query,rules,priceVersion}){
 const {makeSchedules}=require('../services/tasks/r18ScheduleService');
 const {localDate,addDays}=require('../services/tasks/r18SchedulePolicy');
 let time=new Date();
 const schedules=makeSchedules({...deps,clock:()=>time,isEnabled:()=>true});
 const manager={actorId:'admin'};
 const input={sellerScope:'ALL_ASSIGNED',versionId:draft.id,calendarId:calendar.id,calendarRevision:calendar.revision,
   frequency:'DAILY',localTime:'10:00',weekdays:null,monthDay:null,startDate:addDays(localDate(time,'Asia/Kolkata'),1),
   graceMinutes:60,reason:'Reviewed all seller workflow',taskRule:{name:'All seller management workflow',trigger:'SCHEDULED'}};
 assert.equal((await schedules.status(manager)).portfolioSupported,true);
 const product={name:'All-seller authoring',source:'AMAZON_CATALOG',action:'CREATE_TASK',condition:{field:'stock',operator:'eq',value:0},task:{templateVersionId:draft.id}};
 await assert.rejects(rules.mutate({...manager,kind:'CREATE',authoring:true,input:{requestId:'rs201-selected-denied',expectedRevision:0,config:{...product,sellerIds:['s1']}}}),{status:400});
 await assert.rejects(rules.preview({...manager,authoring:true,input:{...product,source:'ACCOUNTING_PRICING',sellerScope:'ALL_ASSIGNED',baselineVersionId:priceVersion.id,snapshot:{maxAgeDays:3},condition:{field:'approvedPaise',operator:'gt',value:0},task:{templateVersionId:priceVersion.id}}}),{code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
 const filtered=await rules.listOptions({...manager,kind:'templates',query:{scope:'ALL_ASSIGNED',source:'ACCOUNTING_PRICING',baselineVersionId:priceVersion.id}});
 assert.ok(!filtered.templates.some(t=>t.id===priceVersion.id));
 const p=await schedules.preview({...manager,input});
 assert.equal(p.sellerScope,'ALL_ASSIGNED');assert.equal(Object.hasOwn(p.config,'sellerIds'),false);assert.equal(Object.hasOwn(p.config,'assigneeId'),false);
 await assert.rejects(schedules.preview({...manager,input:{...input,sellerIds:['s1']}}),{status:400});
 await assert.rejects(schedules.preview({actorId:'worker',input}),{status:403});
 const plan=await schedules.create({...manager,input:p.config,previewHash:p.previewHash,requestId:'rs201-all-seller',expectedRevision:0});
 assert.equal((await schedules.create({...manager,input:p.config,previewHash:p.previewHash,requestId:'rs201-all-seller',expectedRevision:0})).id,plan.id);
 assert.ok((await schedules.list({...manager,scope:'ALL_ASSIGNED'})).plans.some(r=>r.id===plan.id));
 await assert.rejects(schedules.preview({...manager,input}),{status:409});
 // Added AFTER approval: no selection or reapproval is needed.
 await query("INSERT dbo.Sellers VALUES('rs201-new','New seller','amazon.in',1),('rs201-unowned','Unowned seller','amazon.in',1),('rs22-delivery-a','Escalation seller A','amazon.in',1),('rs22-delivery-b','Escalation seller B','amazon.in',1);INSERT dbo.UserSellers VALUES('peer','rs201-new')");
 time=new Date(p.slots[0].atUtc);
 assert.equal((await schedules.runPortfolioOnce()).planned,true);
 // Two workers observed attempt zero. The stale failure must not charge attempt one,
 // another seller, or a different occurrence after the first result is committed.
 const pendingRun=(await schedules.detail({...manager,planId:plan.id})).slots[0];
 const {recordFailedAttempts}=require('../services/tasks/portfolioScheduleService');
 const persistence=require('../services/tasks/corePersistence').makePersistence(deps);
 const failed={ruleId:plan.id,runId:pendingRun.id,sellers:[{sellerId:'s1',attempts:0}],
   terminal:false,code:'RS24_RETRY_TEST',next:time};
 const retry=await persistence.transaction(tx=>recordFailedAttempts(tx,deps.sql,failed));
 assert.deepEqual(retry,{count:1,blocked:[]});
 assert.deepEqual(await persistence.transaction(tx=>recordFailedAttempts(tx,deps.sql,failed)),{count:0,blocked:[]});
 assert.deepEqual(await persistence.transaction(tx=>recordFailedAttempts(tx,deps.sql,{...failed,ruleId:'wrong-rule',sellers:[{sellerId:'s1',attempts:1}]})),{count:0,blocked:[]});
 const retryState=(await query("SELECT SellerId,AttemptCount FROM dbo.PemsR18PortfolioWork WHERE RunId='"+pendingRun.id+"'")).recordset;
 assert.equal(retryState.find(x=>x.SellerId==='s1').AttemptCount,1);
 assert.ok(retryState.filter(x=>x.SellerId!=='s1').every(x=>x.AttemptCount===0));
 for(let i=0;i<40;i++){const x=await schedules.runPortfolioOnce();if(!x.processed)break;}
 let detail=await schedules.detail({...manager,planId:plan.id});
 const first=detail.slots[0];
 assert.equal(first.state,'COMPLETE');
 assert.equal(detail.workPagination.total,p.sellerCount+4);
 const work=Object.fromEntries(detail.work.map(s=>[s.sellerId,s]));
 assert.equal(work.s1.state,'ASSIGNED');assert.equal(work.s2.state,'ASSIGNED');assert.equal(work.s1.taskId,work.s2.taskId);
 assert.equal(work['rs201-new'].state,'ASSIGNED');assert.equal(work['rs201-new'].taskId,work.s3.taskId);
 assert.equal(work['rs201-unowned'].state,'BLOCKED');assert.equal(work['rs201-unowned'].taskId,null);
 assert.ok(!work.paused&&!work.ajio);
 // Complete the actual generated management assignment, including the
 // zero-file minimum case that previously allowed unchanged returned work.
 const execution=require('../services/tasks/managementR4').makeManagementR4(deps);
 const actualTask=work.s1.taskId;
 let sequence=0;
 let revision=(await execution.detail({actorId:'worker',taskId:actualTask})).task.revision;
 async function lifecycle(action,output){
  const body={actorId:'worker',taskId:actualTask,requestId:'rs26-management-command-'+(++sequence),expectedRevision:revision,action,...(output&&{output:{value:output}})};
  const result=await execution.command(body);revision=result.revision;
  assert.equal((await execution.command(body)).revision,revision);
  return result;
 }
 await lifecycle('ACCEPT');await lifecycle('START');
 const firstOutput='Recorded checked stock for both assigned sellers';
 await lifecycle('SAVE',firstOutput);await lifecycle('SUBMIT');
 const sealed=(await execution.detail({actorId:'reviewer',taskId:actualTask})).submissions[0];
 const review={actorId:'reviewer',taskId:actualTask,requestId:'rs26-management-return',expectedRevision:revision,submissionId:sealed.id,decision:'REWORK',feedback:'Include the updated stock observations'};
 await assert.rejects(execution.review({...review,actorId:'worker'}),{status:403});
 const returned=await execution.review(review);assert.equal(returned.status,'REWORK');revision=returned.revision;
 assert.equal((await execution.review(review)).revision,revision);
 await lifecycle('RESTART_REWORK');
 await assert.rejects(execution.command({actorId:'worker',taskId:actualTask,requestId:'rs26-management-unchanged',expectedRevision:revision,action:'SUBMIT'}),{status:400});
 await lifecycle('SAVE','Rechecked both sellers: stock observations updated and follow-up recorded');await lifecycle('SUBMIT');
 const corrected=(await execution.detail({actorId:'reviewer',taskId:actualTask})).submissions[0];
 assert.notEqual(corrected.id,sealed.id);
 const approval={...review,requestId:'rs26-management-approve',expectedRevision:revision,submissionId:corrected.id,decision:'APPROVE',feedback:null};
 await assert.rejects(execution.review({...approval,submissionId:sealed.id}),{status:409});
 assert.equal((await execution.review(approval)).status,'APPROVED');
 assert.equal((await execution.detail({actorId:'worker',taskId:actualTask})).task.status,'APPROVED');
 const blocked=await schedules.detail({...manager,planId:plan.id,runId:first.id,workState:'BLOCKED'});
 assert.equal(blocked.workState,'BLOCKED');
 assert.ok(blocked.work.every(row=>row.state==='BLOCKED'));
 assert.ok(blocked.work.some(row=>row.sellerId==='rs201-unowned'&&row.taskId===null));
 assert.equal(blocked.workPagination.total,first.blocked);
 const assignedOnly=await schedules.detail({...manager,planId:plan.id,runId:first.id,workState:'ASSIGNED'});
 assert.equal(assignedOnly.workPagination.total,first.assigned);
 assert.ok(assignedOnly.work.every(row=>row.state==='ASSIGNED'));
 const pendingOnly=await schedules.detail({...manager,planId:plan.id,runId:first.id,workState:'PENDING'});
 assert.equal(pendingOnly.workPagination.total,0);
 await assert.rejects(schedules.detail({...manager,planId:plan.id,workState:'INVALID'}),{status:400});
 const issueQuery={...manager,profile:'MANAGEMENT_REQUEST',state:'BLOCKED',search:'Unowned seller'};
 const queue=await schedules.failures(issueQuery);
 assert.equal(queue.escalationsSupported,true);
 assert.equal(queue.pagination.total,1);
 assert.equal(queue.failures[0].sellerId,'rs201-unowned');
 assert.equal(queue.failures[0].runId,first.id);
 assert.equal(queue.failures[0].escalationStatus,'PENDING');
 assert.equal((await schedules.failures({...issueQuery,state:'RETRY'})).pagination.total,0);
 await assert.rejects(schedules.failures({...issueQuery,actorId:'worker'}),{status:403});
 await assert.rejects(schedules.failures({...issueQuery,state:'INVALID'}),{status:400});
 await assert.rejects(schedules.failures({...issueQuery,search:['bad']}),{status:400});
 await query("UPDATE dbo.Sellers SET Marketplace='ajio' WHERE Id='rs201-unowned'");
 assert.equal((await schedules.failures(issueQuery)).pagination.total,0);
 await query("UPDATE dbo.Sellers SET Marketplace='amazon.in' WHERE Id='rs201-unowned'");
 // Resolve two seller mappings after immutable failure receipts were recorded,
 // but before escalation is delivered. A fresh supervisor route is required.
 await query("INSERT dbo.UserSellers VALUES('worker','rs22-delivery-a'),('worker','rs22-delivery-b')");
 for(let i=0;i<50;i++){const e=await schedules.escalatePortfolioOnce();if(!e.processed)break;}
 const delivered=await schedules.failures({...manager,profile:'MANAGEMENT_REQUEST',state:'BLOCKED',search:'Escalation seller'});
 assert.equal(delivered.pagination.total,2);
 assert.deepEqual(delivered.failures.map(x=>x.escalationStatus).sort(),['COALESCED','DELIVERED']);
 assert.equal((await schedules.failures(issueQuery)).failures[0].escalationStatus,'MANAGER_REVIEW');
 const notifications=async()=>(await query("SELECT Id,RecipientId,Message FROM dbo.Notifications WHERE ReferenceModel='TaskAutomationFailure' AND ReferenceId='"+first.id+"'")).recordset;
 const notices=await notifications();
 assert.equal(notices.length,1);assert.equal(notices[0].RecipientId,'reviewer');
 assert.ok(!/Escalation seller|rs22-delivery|Unowned seller/.test(notices[0].Message));
 // Dismissing an inbox message does not erase its immutable delivery receipt.
 await query("DELETE dbo.Notifications WHERE Id='"+notices[0].Id+"'");
 assert.equal((await schedules.escalatePortfolioOnce()).processed,false);
 assert.equal((await notifications()).length,0);
 const recover={...manager,planId:plan.id,runId:first.id,sellerId:'rs22-delivery-a',requestId:'rs22-recover-a',expectedRevision:0,expectedAttempts:0,action:'RECOVER',reason:'Corrected seller owner mapping'};
 await assert.rejects(schedules.failureAction({...recover,actorId:'worker'}),{status:403});
 await assert.rejects(schedules.failureAction({...recover,expectedAttempts:1}),{status:409});
 const recovery=await schedules.failureAction(recover);
 assert.equal(recovery.action,'RECOVERED');assert.ok(recovery.taskId);
 assert.equal((await schedules.failureAction(recover)).taskId,recovery.taskId);
 await assert.rejects(schedules.failureAction({...recover,requestId:'rs22-recover-a-duplicate'}),{status:409});
 const recorded=(await schedules.failures({...manager,state:'BLOCKED',search:'Escalation seller A'})).failures[0];
 assert.equal(recorded.actions[0].taskId,recovery.taskId);assert.equal(recorded.state,'BLOCKED');
 const reviewCommand={...recover,sellerId:'rs201-unowned',requestId:'rs22-reviewed-unowned',action:'REVIEWED',reason:'Requires owner assignment'};
 assert.equal((await schedules.failureAction(reviewCommand)).action,'REVIEWED');
 assert.equal((await schedules.failureAction(reviewCommand)).replayed,true);
 await assert.rejects(schedules.failureAction({...recover,sellerId:'rs22-delivery-b',requestId:'rs22-link-wrong',action:'LINK_TASK',taskId:recovery.taskId}),{status:409});
 const retained=await schedules.detail({...manager,planId:plan.id,runId:first.id,workState:'BLOCKED'});
 assert.ok(retained.work.some(x=>x.sellerId==='rs22-delivery-a'&&x.taskId===null));
 const monitoredRules=require('../services/rulesV2/service').makeService({...deps,monitoringClock:()=>time});
 const nativeInput={...manager,engine:'NATIVE',days:7,limit:100};
 const nativeMonitor=await monitoredRules.monitoring({...nativeInput,section:'RULES'});
 const nativeRule=nativeMonitor.rows.find(row=>row.ruleId===plan.id);
 const expectedTasks=new Set([...Object.values(work).map(row=>row.taskId).filter(Boolean),recovery.taskId]).size;
 assert.ok(nativeRule);
 assert.deepEqual([Number(nativeRule.total),Number(nativeRule.partial),Number(nativeRule.generated)],[1,1,expectedTasks]);
 const nativeRuns=await monitoredRules.monitoring({...nativeInput,section:'RUNS'});
 assert.ok(nativeRuns.rows.some(row=>row.runId===first.id&&row.outcome==='PARTIAL'));
 const nativeSellers=await monitoredRules.monitoring({...nativeInput,section:'SELLERS',search:'Unowned seller'});
 assert.equal(Number(nativeSellers.rows.find(row=>row.sellerId==='rs201-unowned').blocked),1);
 const nativeAudit=await monitoredRules.monitoring({...nativeInput,section:'AUDIT'});
 assert.ok(nativeAudit.rows.some(row=>row.runId===first.id&&row.action==='RECOVERED'));
 assert.ok(nativeAudit.rows.some(row=>row.runId===first.id&&row.action==='ESCALATION_MANAGER_REVIEW'));
 await assert.rejects(monitoredRules.monitoring({...nativeInput,actorId:'reader'}),{status:403});


 assert.equal((await schedules.runPortfolioOnce()).processed,false);
 // Current ownership changes between occurrences, never between approvals.
 await query("DELETE dbo.UserSellers WHERE UserId='peer' AND SellerId='rs201-new';INSERT dbo.UserSellers VALUES('worker','rs201-new')");
 time=new Date(p.slots[1].atUtc);
 assert.equal((await schedules.runPortfolioOnce()).planned,true);
 for(let i=0;i<40;i++){const x=await schedules.runPortfolioOnce();if(!x.processed)break;}
 detail=await schedules.detail({...manager,planId:plan.id});
 assert.equal(detail.slots.length,2);
 const second=Object.fromEntries(detail.work.map(s=>[s.sellerId,s]));
 await assert.rejects(schedules.failureAction({...recover,sellerId:'rs22-delivery-b',requestId:'rs22-late-recovery'}),{status:409});
 const linked=await schedules.failureAction({...recover,sellerId:'rs22-delivery-b',requestId:'rs22-link-later',action:'LINK_TASK',taskId:second['rs22-delivery-b'].taskId,reason:'Linked next reviewed assignment'});
 assert.equal(linked.action,'LINKED_TASK');assert.equal(linked.taskId,second['rs22-delivery-b'].taskId);
 assert.equal(second['rs201-new'].taskId,second.s1.taskId);
 assert.notEqual(second['rs201-new'].taskId,work['rs201-new'].taskId);
 assert.equal((await schedules.detail({...manager,planId:plan.id,runId:first.id})).work.find(s=>s.sellerId==='rs201-new').taskId,work['rs201-new'].taskId);
 await schedules.stop({...manager,planId:plan.id,requestId:'rs201-stop',expectedRevision:0,reason:'Stop all seller workflow'});
 time=new Date(p.slots[2].atUtc);
 assert.equal((await schedules.runPortfolioOnce()).processed,false);
 assert.equal((await schedules.detail({...manager,planId:plan.id})).state,'STOPPED');
 // The product-rule queue uses the actual committed skipped-seller evidence,
 // not a guessed seller attached to a run-wide failure.
 const productRule=await rules.mutate({...manager,kind:'CREATE',authoring:true,input:{requestId:'rs22-product-coverage',expectedRevision:0,config:{...product,sellerScope:'ALL_ASSIGNED'}}});
 await rules.mutate({...manager,ruleId:productRule.id,kind:'PUBLISH',input:{requestId:'rs22-product-publish',expectedRevision:1}});
 await rules.mutate({...manager,ruleId:productRule.id,kind:'ACTIVATE',input:{requestId:'rs22-product-activate',expectedRevision:2}});
 const productRun=await rules.execute({...manager,ruleId:productRule.id,input:{requestId:'rs22-product-run',expectedRevision:3,expectedVersion:1}});
 assert.equal(productRun.status,'SUCCEEDED',productRun.failureCode);
 assert.ok(productRun.metadata.taskRouting.skippedSellers.some(x=>x.sellerId==='rs201-unowned'));
 const productIssues=await rules.sellerFailures({...manager,search:'Unowned seller'});
 assert.ok(productIssues.issues.some(x=>x.sellerId==='rs201-unowned'&&x.runId===productRun.id));
 assert.equal((await rules.sellerFailures({actorId:'reader',search:'Unowned seller'})).pagination.total,0);
 await assert.rejects(rules.sellerFailures({...manager,search:['invalid']}),{status:400});
}

async function verifyAdvancedAlerts({rules,draft,query,pool,sql,activeRule,schedule}){
  const actorId='admin';
  const make=async(config,suffix)=>{
    const created=await rules.mutate({actorId,kind:'CREATE',authoring:true,input:{requestId:'rs21-create-'+suffix,expectedRevision:0,config}});
    for(const [kind,expectedRevision] of [['PUBLISH',1],['ACTIVATE',2]])await rules.mutate({actorId,ruleId:created.id,kind,
      input:{requestId:'rs21-'+suffix+'-'+kind,expectedRevision}});
    return created.id;
  };
  const execute=(ruleId,requestId)=>rules.execute({actorId,ruleId,input:{requestId,expectedRevision:3,expectedVersion:1}});
  const receipts=async(runId)=>(await pool.request().input('id',sql.VarChar(50),runId).query(
    'SELECT RecipientId recipientId,RecipientKind kind,Status status,NotificationId notificationId FROM dbo.RulesV2AlertDeliveries WHERE RunId=@id ORDER BY RecipientKind,RecipientId')).recordset;
  const inbox=async(id)=>(await pool.request().input('id',sql.VarChar(50),id).query(
    'SELECT Id,RecipientId,Type,ReferenceModel,ReferenceId,Message FROM dbo.Notifications WHERE Id=@id')).recordset[0];
  const count=async()=>(await query('SELECT COUNT(*) n FROM dbo.PemsTaskInstances')).recordset[0].n;
  const before=await count();
  // This active seller has no owner. Alert-only rules still evaluate it.
  await query("INSERT dbo.Asins(Id,SellerId,AsinCode,Sku,Brand,Status,SellerPauseOwned,StockLevel) VALUES('rs21-unowned-product','rs201-unowned','B000000099','rs21-sku','Brand','Active',0,0);INSERT dbo.GmsDailyPerformance([Date],Asin,SellerId,StoreCode,OrderedUnits) VALUES('2024-03-01','B000000099','rs201-unowned','IN',7)");
  const config={name:'RS21 portfolio demand alert',source:'CATALOG_GMS',sellerScope:'ALL_ASSIGNED',action:'SEND_ALERT',
    window:{days:1,endDate:'2024-03-01'},condition:{mode:'ALL',children:[
      {field:'stock',operator:'eq',value:0},{field:'gmsOrderedUnits',operator:'gt',value:0}]},
    alert:{severity:'CRITICAL',minimumMatches:1,cooldownMinutes:60}};
  const preview=await rules.preview({actorId,input:config,coverage:'full',authoring:true});
  assert.ok(preview.sample.some(row=>row.sellerId==='rs201-unowned'));
  assert.equal(Object.hasOwn(preview,'taskRouting'),false);
  const id=await make(config,'portfolio');
  const first=await execute(id,'rs21-alert-first');
  assert.equal(first.status,'SUCCEEDED',first.failureCode);
  assert.equal(first.metadata.alert.status,'CREATED');
  assert.ok(first.metadata.scopeSellerIds.includes('rs201-unowned'));
  assert.equal(first.metadata.alert.severity,'CRITICAL');
  assert.deepEqual(await receipts(first.id),[{recipientId:'admin',kind:'RUN_ACTOR',status:'CREATED',notificationId:first.id}]);
  const notice=await inbox(first.id);
  assert.equal(notice.Type,'RULESET_CRITICAL');assert.equal(notice.ReferenceId,id);
  assert.equal(notice.RecipientId,'admin');
  assert.ok(!notice.Message.includes('B000000099'));
  assert.equal((await execute(id,'rs21-alert-first')).id,first.id);
  assert.equal(await count(),before);
  // Dismissal does not erase the cooldown history or allow another alert.
  await pool.request().input('id',sql.VarChar(50),first.id).query('DELETE dbo.Notifications WHERE Id=@id');
  const again=await execute(id,'rs21-alert-repeat');
  assert.equal(again.status,'SUCCEEDED',again.failureCode);
  assert.equal(again.metadata.alert.status,'COOLDOWN');
  assert.deepEqual(await receipts(again.id),[{recipientId:'admin',kind:'RUN_ACTOR',status:'COOLDOWN',notificationId:null}]);
  assert.equal(await inbox(again.id),undefined);
  await assert.rejects(pool.request().input('id',sql.VarChar(50),first.id).query("UPDATE dbo.RulesV2AlertDeliveries SET Status='NO_MATCH',NotificationId=NULL WHERE RunId=@id"));
  const belowId=await make({...config,name:'High threshold',alert:{...config.alert,minimumMatches:50000,cooldownMinutes:0}},'threshold');
  const below=await execute(belowId,'rs21-below');
  assert.equal(below.status,'SUCCEEDED',below.failureCode);
  assert.equal(below.metadata.alert.status,'BELOW_THRESHOLD');
  assert.equal(await inbox(below.id),undefined);
  const noId=await make({...config,name:'No matches',condition:{field:'stock',operator:'eq',value:123456}},'none');
  const none=await execute(noId,'rs21-none');
  assert.equal(none.status,'SUCCEEDED',none.failureCode);assert.equal(none.metadata.alert.status,'NO_MATCH');
  assert.equal((await receipts(none.id))[0].status,'NO_MATCH');
  // New tasks notify actual assigned users, not a user selected in the rule.
  // A high manager threshold must not hide new work from the task team.
  const taskId=await activeRule(null,'rs21-team',{sellerScope:'ALL_ASSIGNED',task:{templateVersionId:draft.id,notifyOnMatch:true},
    alert:{severity:'WARNING',minimumMatches:50000,cooldownMinutes:60,notifyTaskTeam:true}});
  const taskRun=await execute(taskId,'rs21-task-first');
  assert.equal(taskRun.status,'SUCCEEDED',taskRun.failureCode);
  assert.equal(taskRun.metadata.alert.status,'BELOW_THRESHOLD');
  const items=(await rules.getRunItems({actorId,ruleId:taskId,runId:taskRun.id,limit:100})).items.filter(x=>x.taskDisposition==='CREATED');
  assert.ok(items.length>0);
  const taskRows=(await pool.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify([...new Set(items.map(x=>x.taskId))])).query(
    'SELECT AssignedTo,ReviewerId FROM dbo.PemsTaskInstances WHERE Id IN(SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@ids))')).recordset;
  const expected=new Set(taskRows.flatMap(t=>['TASK_ASSIGNEE:'+t.AssignedTo,'TASK_REVIEWER:'+t.ReviewerId]));
  const delivered=(await receipts(taskRun.id)).filter(x=>x.kind!=='RUN_ACTOR');
  assert.deepEqual(new Set(delivered.map(x=>x.kind+':'+x.recipientId)),expected);
  assert.equal(delivered.length,expected.size);
  assert.equal(taskRun.metadata.alert.taskAssigneeNotifications,new Set(taskRows.map(x=>x.AssignedTo)).size);
  assert.equal(taskRun.metadata.alert.taskReviewerNotifications,new Set(taskRows.map(x=>x.ReviewerId)).size);
  for(const row of delivered){
    const n=await inbox(row.notificationId);
    assert.equal(n.RecipientId,row.recipientId);assert.equal(n.ReferenceModel,'RulesetTaskV2');assert.equal(n.ReferenceId,taskRun.id);
    assert.equal(n.Type,row.kind==='TASK_ASSIGNEE'?'RULESET_TASK_ASSIGNED':'RULESET_TASK_REVIEWER');
  }
  const replay=await execute(taskId,'rs21-task-repeat');
  assert.equal(replay.status,'SUCCEEDED',replay.failureCode);
  assert.equal(replay.metadata.alert.taskAssigneeNotifications,0);
  assert.equal(replay.metadata.alert.taskReviewerNotifications,0);
  assert.equal((await receipts(replay.id)).length,1);
  const scheduledId=await make({...config,name:'Ongoing portfolio alert',alert:{...config.alert,cooldownMinutes:0}},'scheduled');
  const trigger={...schedule.trigger};delete trigger.endDate;
  const target={actorId,ruleId:scheduledId};
  const binding=await schedule.scheduler.setDispatch({...target,input:{expectedRevision:3,expectedVersion:1,expectedGeneration:0,trigger}});
  try{
    assert.equal(Object.hasOwn(binding.config,'endDate'),false);
    await rules.tick();
    const occurrence=(await rules.listDispatch({...target,limit:100})).occurrences.find(o=>o.status==='SUCCEEDED');
    assert.ok(occurrence,'ongoing all-seller alert must execute through the existing dispatcher');
    const scheduled=await rules.getRun({...target,runId:occurrence.runId});
    assert.equal(scheduled.metadata.alert.status,'CREATED');assert.ok(scheduled.metadata.scopeSellerIds.includes('rs201-unowned'));
  }finally{await rules.stopDispatch({...target,input:{expectedGeneration:binding.generation}});}
  // Failure after delivery insertion must roll back BOTH inbox and ledger.
  const rollbackId=await make({...config,name:'Rollback alert',alert:{...config.alert,cooldownMinutes:0}},'rollback');
  await query("CREATE TRIGGER dbo.TR_TestAdvancedAlertRollback ON dbo.RulesV2RunItems AFTER INSERT AS THROW 54158,'Test advanced alert rollback',1;");
  try{
    const failed=await execute(rollbackId,'rs21-rollback');
    assert.equal(failed.status,'FAILED');assert.deepEqual(await receipts(failed.id),[]);assert.equal(await inbox(failed.id),undefined);
  }finally{await query('DROP TRIGGER dbo.TR_TestAdvancedAlertRollback');}
}

test('manual and scheduled rules create exact catalog tasks for selected sellers and current employee groups', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 240000,
}, async () => {
  const sql = require('mssql');
  const database = 'RulesTask_' + randomUUID().replaceAll('-', '');
  const config = { server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    requestTimeout: 90000, options: { encrypt: false, trustServerCertificate: true } };
  const flags = ['TASKS_R4_MANAGEMENT_ENABLED', 'TASKS_R4_CALENDAR_ENABLED', 'TASKS_R5_BUY_BOX_ENABLED',
    'TASKS_TEMPLATE_STUDIO_ENABLED', 'TASKS_RUNTIME_CONTROL_ENABLED', 'TASKS_R7_ASP_ENABLED','TASKS_R6_OOS_ENABLED','TASKS_R11_LISTING_ENABLED','TASKS_R18_RECURRENCE_ENABLED', 'AUTOMATION_ENABLED', 'RULES_V2_DISPATCH_ENABLED'];
  const previous = Object.fromEntries(flags.map(f => [f, process.env[f]]));
  const admin = await new sql.ConnectionPool(config).connect();
  let pool, databaseCreated = false;
  try {
    for (const flag of flags) process.env[flag] = 'true';
    await admin.request().query('CREATE DATABASE [' + database + '] COLLATE SQL_Latin1_General_CP1_CI_AS');
    databaseCreated = true;
    pool = await new sql.ConnectionPool({ ...config, database }).connect();
    const query = statement => pool.request().query(statement);
    await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
    await query(fs.readFileSync(path.join(__dirname, '../__tests__/fixtures/tasksReplacementPhase1.sql'), 'utf8'));
    await query(legacySchema);
    await query(`IF OBJECT_ID('dbo.Notifications','U') IS NULL
      CREATE TABLE dbo.Notifications(Id varchar(50) PRIMARY KEY, RecipientId varchar(50) NOT NULL,
        Type nvarchar(50), ReferenceModel nvarchar(50), ReferenceId varchar(50), Message nvarchar(max),
        IsRead bit NOT NULL DEFAULT 0,CreatedAt datetime2);`);
    // R6 retains the production legacy OOS table as a migration prerequisite.
    await query(`CREATE TABLE dbo.OosIncidents(Id varchar(50) PRIMARY KEY, SellerId varchar(50),
      Channel varchar(30), AsinCode varchar(50), EpisodeKey varchar(100), Status varchar(20));`);
    await query(`ALTER TABLE dbo.Asins ADD Sku nvarchar(100), ParentAsin nvarchar(100), Marketplace varchar(50), StockLevel int,
      Category nvarchar(100),Title nvarchar(500),CurrentPrice decimal(18,2),UploadedPrice decimal(18,2),
      Rating decimal(5,2),ReviewCount int,LQS int,BSR int,AvailabilityStatus nvarchar(100),
      FeaturedOfferMerchantId varchar(50),SoldBy nvarchar(200),LastScrapedAt datetime2,Availability nvarchar(200),BuyBoxWin bit;
      UPDATE dbo.Users SET FirstName='Assigned',LastName='Employee' WHERE Id='worker';
      UPDATE dbo.Users SET FirstName='Direct',LastName='Supervisor' WHERE Id='reviewer';
      INSERT dbo.Users(Id,RoleId,IsActive,ForcePasswordReset,IsFirstLogin) VALUES ('reader','admin-role',1,0,0), ('peer','worker-role',1,0,0);
      INSERT dbo.UserSellers(UserId,SellerId) VALUES('peer','s1');`);
    await query(`UPDATE dbo.Asins SET AsinCode='B000000001',Sku='own-sku',StockLevel=0 WHERE Id='a1';
      UPDATE dbo.Asins SET AsinCode='B000000001',Sku='other-seller-sku',StockLevel=0 WHERE Id='a2';
      INSERT dbo.Asins(Id,SellerId,AsinCode,Sku,Brand,Status,SellerPauseOwned,StockLevel)
        VALUES ('positive','s1','B000000002','stocked','Brand','Active',0,7),
               ('missing','s1','B000000003','unknown','Brand','Active',0,NULL);`);
    await query('CREATE TABLE dbo.SchemaMigrations(Id varchar(50) PRIMARY KEY,Name nvarchar(200) NOT NULL,AppliedAt datetime2 DEFAULT dbo.GetEnvDate())');
    for (const name of names) {
      await require('../migrations/' + name).up(pool, sql);
      await pool.request().input('name', sql.NVarChar(200), name + '.js').input('id', sql.VarChar(50), name.slice(0, 3))
        .query('INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)');
    }

    const permissions = {
      admin: ['*'], reader: ['rules_view', 'rules_manage','asinmanager_view'],
      worker: ['tasks_view','tasks_execute','asinmanager_view'], peer: ['tasks_view','tasks_execute','asinmanager_view'],
      reviewer: ['tasks_view','tasks_approve','asinmanager_view'],
    };
    const deps = { sql, getPool: async () => pool, getRulesExecutionPool: async () => pool,
      security: require('../services/sellerSecurity'),
      explicitSeller: require('../services/adsCanonicalScope').explicitSeller,
      resolveAccessProfile: async (row, tx) => ({ permissions: permissions[row.Id], role: { Name: row.RoleName },
        assignedSellers: (await (tx || pool).request().input('user',sql.VarChar(50),row.Id)
          .query('SELECT SellerId FROM dbo.UserSellers WHERE UserId=@user')).recordset.map(s => s.SellerId) }) };
    const studio = require('../services/tasks/coreService').makeCore(deps);
    const management = require('../services/tasks/managementR4').makeManagementR4(deps);
    const calendars = require('../services/tasks/r4BusinessCalendars').makeBusinessCalendars(deps);
    const rules = require('../services/rulesV2/service').makeService(deps);
    const calendar = await calendars.create({ actorId: 'admin', requestId: 'calendar', expectedRevision: 0,
      definition: { name: 'Store operations', timeZone: 'Asia/Kolkata', workingDays: [1,2,3,4,5,6,7],
        startLocal: '09:00', endLocal: '18:00', closedDates: [] } });
    const draft = await studio.createDraft({ actorId: 'admin', requestId: 'template', expectedRevision: 0,
      definition: definition(calendar.id) });
    await management.publish({ actorId: 'admin', requestId: 'publish-template', templateId: draft.templateId,
      versionId: draft.id, expectedRevision: 0 });

    const priceVersion=await verifyEditorOptions({ rules, deps, studio, management, calendar, draft, query, permissions });
    await verifyLegacyMigration({ rules, draft, sql, pool, permissions });

    async function activeRule(sellerIds, suffix, overrides = {}) {
      const newConfig = { name: 'Stock exceptions ' + suffix, source: 'AMAZON_CATALOG', ...(sellerIds && {sellerIds}),
        condition: { field: 'stock', operator: 'eq', value: 0 }, action: 'CREATE_TASK',
        task: { templateVersionId: draft.id }, ...overrides };
      const rule = await rules.mutate({ actorId: 'admin', kind: 'CREATE',
        input: { requestId: 'create-' + suffix, expectedRevision: 0, config: newConfig } });
      for (const [kind, expectedRevision] of [['PUBLISH', 1], ['ACTIVATE', 2]]) {
        await rules.mutate({ actorId: 'admin', ruleId: rule.id, kind,
          input: { requestId: kind + '-' + suffix, expectedRevision } });
      }
      return rule.id;
    }

    const ruleId = await activeRule(['s1'], 'single', {task:{templateVersionId:draft.id,notifyOnMatch:true}});
    const alerts=async()=> (await query("SELECT Id,RecipientId,ReferenceModel,ReferenceId FROM dbo.Notifications WHERE ReferenceModel='RulesetV2'")).recordset;
    const execute = (requestId, id = ruleId) => rules.execute({ actorId: 'admin', ruleId: id,
      input: { requestId, expectedRevision: 3, expectedVersion: 1 } });
    const tasks = async () => (await pool.request().input('version', sql.VarChar(50), draft.id)
      .query('SELECT Id,AssignedTo,ReviewerId,Status,DueDate FROM dbo.PemsTaskInstances WHERE ReplacementVersionId=@version')).recordset;
    const configured = await rules.detail({ actorId: 'admin', ruleId });
    await verifyRoutingPreview({ rules, config: configured.published.config, query, permissions });
    assert.deepEqual(await tasks(), [], 'preview and lifecycle approval create no task');
    assert.equal((await alerts()).length,0,'preview and approval create no alert');
    const first = await execute('first');
    assert.equal(first.status, 'SUCCEEDED');
    assert.deepEqual(first.metadata.alert,{status:'CREATED',recipient:'RUN_ACTOR',notificationId:first.id});
    assert.deepEqual(await alerts(),[{Id:first.id,RecipientId:'admin',ReferenceModel:'RulesetV2',ReferenceId:ruleId}]);
    assert.deepEqual([first.matched, first.unmatched, first.unknown], [1, 1, 1]);
    const assigned = await tasks();
    assert.equal(assigned.length, 1);
    assert.deepEqual([assigned[0].AssignedTo, assigned[0].ReviewerId, assigned[0].Status], ['worker','reviewer','ASSIGNED']);
    assert.ok(new Date(assigned[0].DueDate).getTime() > Date.now());
    const pins = (await pool.request().input('id', sql.VarChar(50), assigned[0].Id)
      .query('SELECT SellerId,CatalogId,AsinCode FROM dbo.PemsTaskCatalogItems WHERE TaskInstanceId=@id')).recordset;
    assert.deepEqual(pins, [{ SellerId: 's1', CatalogId: 'a1', AsinCode: 'B000000001' }]);
    async function linkedItem(runId) {
      const result = await rules.getRunItems({ actorId: 'admin', ruleId, runId });
      return result.items.find(i => i.catalogId === 'a1');
    }
    const opened = await linkedItem(first.id);
    assert.deepEqual([opened.taskId, opened.taskDisposition], [assigned[0].Id, 'CREATED']);
    const directory=await rules.list({actorId:'admin',limit:100});
    const directoryRow=directory.rules.find(row=>row.id===ruleId);
    assert.equal(directoryRow.sellerScope,'SELECTED');assert.equal(directoryRow.sellerCount,1);
    const ops=await rules.operations({actorId:'admin',limit:100});
    assert.equal(ops.contractVersion,3);
    const taskRule=ops.rules.find(row=>row.id===ruleId);
    assert.deepEqual([taskRule.automationState,taskRule.lastRunStatus,taskRule.lastMatched,taskRule.lastCreatedTasks,taskRule.lastReusedTasks],
      ['MANUAL','SUCCEEDED',1,1,0]);
    const readerOps=await rules.operations({actorId:'reader',limit:100});
    assert.equal(readerOps.rules.some(row=>row.id===ruleId),false);
    const searchOps=await rules.operations({actorId:'admin',search:taskRule.name,state:'ACTIVE',limit:100});
    assert.ok(searchOps.rules.some(row=>row.id===ruleId));assert.equal(searchOps.summary.total,ops.summary.total);
    assert.ok(searchOps.summary.active>=1);
    const hiddenSearch=await rules.operations({actorId:'reader',search:taskRule.name,limit:100});
    assert.equal(hiddenSearch.rules.some(row=>row.id===ruleId),false);
    const missingSearch=await rules.operations({actorId:'admin',search:'__no_rs18_match__',limit:100});
    assert.equal(missingSearch.pagination.total,0);assert.deepEqual(missingSearch.rules,[]);
    assert.equal(missingSearch.summary.total,ops.summary.total);
    await assert.rejects(rules.operations({actorId:'admin',search:'x'.repeat(101)}),{status:400});
    await assert.rejects(rules.operations({actorId:'admin',search:['a','b']}),{status:400});
    await assert.rejects(rules.operations({actorId:'worker'}),{status:403});
    await assert.rejects(rules.operations({actorId:'admin',state:'INVALID'}),{status:400});
    const taskCsv=await rules.exportRun({actorId:'admin',ruleId,runId:first.id,selection:'MATCHED'});
    assert.equal(taskCsv.count,1);assert.match(taskCsv.csv,new RegExp(assigned[0].Id));
    await assert.rejects(rules.exportRun({actorId:'reader',ruleId,runId:first.id,selection:'MATCHED'}),{status:403});
    const workspace = require('../services/tasks/taskDetailService').makeTaskDetails(deps);
    await query("UPDATE dbo.Asins SET Sku='revised-sku' WHERE Id='a1'");
    const taskView = { actorId: 'worker', taskId: assigned[0].Id, mode: 'employee' };
    const workerDetail = await workspace.detail(taskView);
    assert.equal(workerDetail.task.status, 'ASSIGNED');
    assert.deepEqual(workerDetail.ruleItems, [{ catalogId: 'a1', asin: 'B000000001', sku: 'own-sku' }]);
    await assert.rejects(workspace.detail({ ...taskView, actorId: 'peer' }), { status: 403 });
    await assert.rejects(rules.getRunItems({ actorId: 'reader', ruleId, runId: first.id }), { status: 403 });

    assert.equal((await execute('first')).id, first.id);
    assert.equal((await alerts()).length,1,'exact replay does not send another alert');
    const repeated = await execute('same-incident');
    assert.equal(repeated.status, 'SUCCEEDED');
    const reused = await linkedItem(repeated.id);
    assert.deepEqual([reused.taskId, reused.taskDisposition], [assigned[0].Id, 'REUSED']);
    const repeatedOps=(await rules.operations({actorId:'admin',limit:100})).rules.find(row=>row.id===ruleId);
    assert.deepEqual([repeatedOps.lastCreatedTasks,repeatedOps.lastReusedTasks],[0,1]);
    await query("UPDATE dbo.Asins SET StockLevel=NULL WHERE Id='a1'");
    assert.equal((await execute('inconclusive')).unknown, 2);
    await query("UPDATE dbo.Asins SET StockLevel=0 WHERE Id='a1'");
    assert.equal((await execute('still-affected')).matched, 1);
    assert.equal((await tasks()).length, 1);
    await query("UPDATE dbo.Asins SET StockLevel=9 WHERE Id='a1'");
    const beforeRecovery=(await alerts()).length;
    const recovered=await execute('recovered');
    assert.equal(recovered.matched,0);
    assert.equal(recovered.metadata.alert.status,'NO_MATCH');
    assert.equal((await alerts()).length,beforeRecovery);
    await query("UPDATE dbo.Asins SET StockLevel=0 WHERE Id='a1'");
    assert.equal((await execute('new-incident')).matched, 1);
    assert.equal((await tasks()).length, 2);

    // A standalone alert is available without Tasks grants and never creates a task.
    const alertConfig={name:'Stock alert',source:'AMAZON_CATALOG',sellerIds:['s1'],
      condition:{field:'stock',operator:'eq',value:0},action:'SEND_ALERT'};
    const alertRule=await rules.mutate({actorId:'reader',kind:'CREATE',input:{requestId:'alert-draft',expectedRevision:0,config:alertConfig}});
    for(const [kind,revision] of [['PUBLISH',1],['ACTIVATE',2]]) await rules.mutate({actorId:'reader',ruleId:alertRule.id,kind,
      input:{requestId:'alert-'+kind,expectedRevision:revision}});
    const taskCount=(await tasks()).length,alertCount=(await alerts()).length;
    await rules.preview({actorId:'reader',input:alertConfig});
    assert.equal((await alerts()).length,alertCount);
    const alertRequest={actorId:'reader',ruleId:alertRule.id,input:{requestId:'alert-run',expectedRevision:3,expectedVersion:1}};
    const alertRun=await rules.execute(alertRequest);
    assert.equal(alertRun.status,'SUCCEEDED');
    assert.equal(alertRun.metadata.alert.notificationId,alertRun.id);
    assert.equal((await tasks()).length,taskCount);
    assert.equal((await alerts()).length,alertCount+1);
    assert.ok((await alerts()).some(row=>row.Id===alertRun.id&&row.RecipientId==='reader'));
    assert.equal((await rules.execute(alertRequest)).id,alertRun.id);
    assert.equal((await alerts()).length,alertCount+1);
    const alertItems=await rules.getRunItems({actorId:'reader',ruleId:alertRule.id,runId:alertRun.id});
    assert.equal(alertItems.items.find(item=>item.verdict==='MATCHED').action,'SEND_ALERT');
    assert.ok(alertItems.items.every(item=>!item.taskId));
    await assert.rejects(rules.execute({...alertRequest,actorId:'worker'}),{status:403});
    // Force failure after notification insertion: the transaction must leave
    // neither a notification nor any partial product receipts behind.
    await query("CREATE TRIGGER dbo.TR_TestAlertRollback ON dbo.RulesV2RunItems AFTER INSERT AS THROW 54158,'Test alert rollback',1;");
    try {
      const rejected=await rules.execute({...alertRequest,input:{...alertRequest.input,requestId:'alert-rollback'}});
      assert.equal(rejected.status,'FAILED');
      assert.equal((await alerts()).length,alertCount+1);
      assert.equal((await rules.getRunItems({actorId:'reader',ruleId:alertRule.id,runId:rejected.id})).pagination.total,0);
    }finally{await query('DROP TRIGGER dbo.TR_TestAlertRollback');}

    const multi = await activeRule(['s1','s2'], 'multi');
    const multiVersion = (await rules.detail({ actorId: 'admin', ruleId: multi })).published;
    assert.equal((await rules.preview({ actorId: 'admin', input: multiVersion.config })).taskRouting.ready, true);
    await query("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2'");
    const failed = await execute('cannot-route-second-seller', multi);
    assert.equal(failed.status, 'FAILED');
    const attention=await rules.operations({actorId:'admin',state:'ATTENTION',limit:100});
    assert.ok(attention.rules.some(row=>row.id===multi&&row.lastRunStatus==='FAILED'));
    const failedOps=await rules.operations({actorId:'admin',state:'FAILED',limit:100});
    assert.ok(failedOps.rules.some(row=>row.id===multi&&row.lastRunId===failed.id));assert.ok(failedOps.summary.failed>=1);
    await assert.rejects(rules.exportRun({actorId:'admin',ruleId:multi,runId:failed.id}),{status:409});
    assert.equal((await tasks()).length, 2, 'failed second seller rolls back the task for the first seller');
    const failedItems = await rules.getRunItems({ actorId: 'admin', ruleId: multi, runId: failed.id });
    assert.equal(failedItems.pagination.total, 0);
    assert.equal(failed.retryable, true);
    await query("INSERT dbo.UserSellers(UserId,SellerId) VALUES('worker','s2')");
    const retried = await execute('cannot-route-second-seller', multi);
    assert.deepEqual([retried.id, retried.status, retried.attempts], [failed.id, 'SUCCEEDED', 2]);
    assert.equal((await tasks()).length, 4);
    const schedule = await verifyAutomaticDispatch({ rules, sql, pool, deps, activeRule, tasks, permissions, calendars, multi });
    const buyBoxDefinition = await verifyBuyBoxRuleRouting({ rules, studio, deps, calendar, query, activeRule, pool });
    await verifyEmployeeGroups({ rules, deps, studio, draft, buyBoxDefinition, schedule, permissions, query, activeRule });
    if(process.env.RULES_LARGE_SQL_SMOKE!=='1'){
      await verifyCombinedTasks({rules,query,draft,activeRule,tasks,permissions,schedule,workspace,pool,sql});
      await verifySpecialistRules({rules,deps,studio,calendar,priceVersion,activeRule,query,pool,sql,workspace});
      await verifyOngoingWorkflow({deps,draft,calendar,query,permissions});
      await verifyAllSellerWorkflow({deps,draft,calendar,query,rules,priceVersion});
      await verifyAdvancedAlerts({rules,draft,query,pool,sql,activeRule,schedule});
    }
    if(process.env.RULES_LARGE_SQL_SMOKE==='1'){
      const executionPool=await new sql.ConnectionPool({...config,database,requestTimeout:25000,pool:{min:0,max:2,acquireTimeoutMillis:5000}}).connect();
      try{await require('./rulesLargeWorkload.cjs')({rules:require('../services/rulesV2/service').makeService({...deps,getRulesExecutionPool:async()=>executionPool}),
        deps,studio,buyBoxDefinition,query,activeRule,workspaceRead:()=>workspace.detail(taskView)});}finally{await executionPool.close();}
    }
  } finally {
    for (const flag of flags) {
      if (previous[flag] === undefined) delete process.env[flag];
      else process.env[flag] = previous[flag];
    }
    if (pool) await pool.close();
    try {
      if (databaseCreated) await admin.request().query('ALTER DATABASE [' + database + '] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [' + database + ']');
    } finally { await admin.close(); }
  }
});
