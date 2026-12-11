'use strict';

const { grant } = require('../tasks/currentAccess');
const {measure}=require('./runDiagnostics');
const workflow=require('../tasks/ruleWorkflowPolicy');

const { MAX_ITEMS: BATCH_SIZE, MAX_SELLERS, PROFILES } = require('../tasks/ruleTaskScope');
function canManageRuleTasks(user) {
  return grant(user, 'tasks_view') && grant(user, 'tasks_manage');
}
function inconsistent() {
  return Object.assign(new Error('Rule task catalog identities are inconsistent.'), { status: 503, code: 'RULES_SOURCE_INTEGRITY' });
}

const pairKey = (assigneeId, reviewerId) => JSON.stringify([assigneeId, reviewerId]);

function countAssignmentChange(changes, { taskId, sellerId }) {
  const key = JSON.stringify([taskId, sellerId]);
  const entry = changes.get(key);
  if (entry) entry.matched++;
  else changes.set(key, { taskId, sellerId, matched: 1 });
}

// Items arrive in durable run order. A seller can span two tasks when its
// items fill a batch, and each task carries only sellers with an actual pin.
function* taskBatches(groups,limits={items:BATCH_SIZE,sellers:MAX_SELLERS}) {
  let sellerIds = [], items = [];
  for (const [sellerId, matches] of groups) {
    for (const match of matches) {
      if (items.length === limits.items || (sellerIds.at(-1) !== sellerId && sellerIds.length === limits.sellers)) {
        yield { sellerIds, items };
        sellerIds = [];
        items = [];
      }
      if (sellerIds.at(-1) !== sellerId) sellerIds.push(sellerId);
      items.push(match);
    }
  }
  if (items.length) yield { sellerIds, items };
}

function makeRuleTasks({ admission, incidents }) {
  const plans = new WeakMap();
  async function prepare(tx, actorId, config, options) {
    if (config.action !== 'CREATE_TASK') return;
    await incidents.ready(tx);
    const prepared=await admission.prepare(tx, actorId, config.task.templateVersionId,options);
    if(config.source)workflow.assertProfile(config,prepared);
    return prepared;
  }

  async function planAssigned(tx, { actorId, config, requireSellerOwner=false }) {
    if (config.action !== 'CREATE_TASK' || config.sellerScope !== 'ALL_ASSIGNED') throw inconsistent();
    const prepared = await prepare(tx, actorId, config, {requireSellerOwner});
    const { sellers } = await measure('routing',()=>admission.planRouting(tx, {
      actorId, versionId: config.task.templateVersionId, sellerIds: config.sellerIds, prepared,
    }));
    if (sellers.length !== config.sellerIds.length || sellers.some((row,i) => row.sellerId !== config.sellerIds[i])) throw inconsistent();
    const routes = sellers.filter(row => row.status === 'READY');
    const skippedSellers = sellers.filter(row => row.status !== 'READY').map(({ sellerId, sellerName, status, reason }) =>
      ({ sellerId, sellerName, status, ...(reason && {reason}) }));
    const plan = { prepared, routes, sellerIds: routes.map(row => row.sellerId), skippedSellers };
    const pairs = new Map(routes.map(row => [row.sellerId, pairKey(row.assignee.id,row.reviewer.id)]));
    plans.set(prepared, { tx, actorId, versionId: config.task.templateVersionId, pairs });
    return plan;
  }

  async function apply(tx, { actorId, run, config, items, routingPlan }) {
    if (config.action !== 'CREATE_TASK') throw inconsistent();
    const grouped = config.sellerScope === 'ALL_ASSIGNED';
    const plan = grouped ? plans.get(routingPlan?.prepared) : null;
    const evaluated = grouped ? new Set(config.sellerIds) : null;
    if (grouped && (!plan || plan.tx !== tx || plan.actorId !== actorId || plan.versionId !== config.task.templateVersionId ||
        items.some(item => !evaluated.has(item.sellerId) || !plan.pairs.has(item.sellerId)))) throw inconsistent();
    const prepared = grouped ? routingPlan.prepared : await prepare(tx, actorId, config);
    if(config.source)workflow.assertProfile(config,prepared);
    await incidents.assertOrdered(tx, run.ruleId, run.id);
    const specialist=['OOS_REPLENISHMENT','ASP_RECONCILIATION','LISTING_MANUAL','LISTING_BULK'].includes(prepared.profileKey);
    const active = await measure('incidentLookup',()=>incidents.existing(tx, run.ruleId, items, { includeAssignment: grouped,...(specialist&&{includeTemplate:true}) }));
    if(specialist&&active.some(item=>item.templateVersionId!==config.task.templateVersionId))throw Object.assign(
      new Error('An open matched-product incident belongs to a different workflow version. Review existing work before changing the rule template.'),
      {status:409,code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
    const changes = new Map();
    const known = new Map(active.map(item => [item.catalogId, item]));
    const groups = new Map();
    for (const item of items) {
      if (item.verdict !== 'MATCHED') continue;
      const existing = known.get(item.catalogId);
      if (existing) {
        if (existing.sellerId !== item.sellerId) throw inconsistent();
        // Keep the original incident and receipt. A later owner or supervisor
        // change needs management review without duplicating the employee task.
        if (grouped && plan.pairs.get(item.sellerId) !== pairKey(existing.assigneeId, existing.reviewerId)) {
          countAssignmentChange(changes, existing);
        }
        known.delete(item.catalogId);
        continue;
      }
      if (!groups.has(item.sellerId)) groups.set(item.sellerId, []);
      groups.get(item.sellerId).push(item);
    }
    if (known.size) throw inconsistent();

    const byRoute = new Map();
    for (const [sellerId,matches] of groups) {
      const key = grouped ? plan.pairs.get(sellerId) : sellerId;
      if (!byRoute.has(key)) byRoute.set(key, []);
      byRoute.get(key).push([sellerId,matches]);
    }
    const newTaskLinks = [];
    for (const sellers of byRoute.values()) {
      for (const { sellerIds, items: batch } of taskBatches(sellers,workflow.batchLimits(prepared.profileKey))) {
        const task = await measure('admitBatch',()=>admission.admit(tx, { actorId, ruleId: run.ruleId, runId: run.id,
          versionId: config.task.templateVersionId, ...(grouped ? {sellerIds} : {sellerId: sellerIds[0]}), items: batch, prepared }));
        if (!task?.id) throw inconsistent();
        for (const { sellerId, catalogId } of batch) newTaskLinks.push({ sellerId, catalogId, taskId: task.id });
      }
    }
    // Even an empty list is significant: a definite nonmatch can close an earlier incident.
    return { newTaskLinks,taskImpact:{createdTasks:new Set(newTaskLinks.map(l=>l.taskId)).size,
      reusedTasks:new Set(active.map(l=>l.taskId)).size,newItems:newTaskLinks.length,reusedItems:active.length},
      ...(grouped && { assignmentChanges: [...changes.values()] }) };
  }
  return { prepare, planAssigned, apply };
}

module.exports = { makeRuleTasks, canManageRuleTasks, BATCH_SIZE, PROFILES };
