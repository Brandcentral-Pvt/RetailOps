'use strict';

const { grant } = require('../tasks/currentAccess');

const { MAX_ITEMS: BATCH_SIZE, PROFILES } = require('../tasks/ruleTaskScope');
function canManageRuleTasks(user) {
  return grant(user, 'tasks_view') && grant(user, 'tasks_manage');
}
function inconsistent() {
  return Object.assign(new Error('Rule task catalog identities are inconsistent.'), { status: 503, code: 'RULES_SOURCE_INTEGRITY' });
}

function makeRuleTasks({ admission, incidents }) {
  async function prepare(tx, actorId, config) {
    if (config.action !== 'CREATE_TASK') return;
    await incidents.ready(tx);
    return admission.prepare(tx, actorId, config.task.templateVersionId);
  }

  async function apply(tx, { actorId, run, config, items }) {
    if (config.action !== 'CREATE_TASK') throw inconsistent();
    const prepared = await prepare(tx, actorId, config);
    await incidents.assertOrdered(tx, run.ruleId, run.id);
    const active = await incidents.existing(tx, run.ruleId, items);
    const known = new Map(active.map(item => [item.catalogId, item]));
    const groups = new Map();
    for (const item of items) {
      if (item.verdict !== 'MATCHED') continue;
      const existing = known.get(item.catalogId);
      if (existing) {
        if (existing.sellerId !== item.sellerId) throw inconsistent();
        known.delete(item.catalogId);
        continue;
      }
      if (!groups.has(item.sellerId)) groups.set(item.sellerId, []);
      groups.get(item.sellerId).push(item);
    }
    if (known.size) throw inconsistent();

    const newTaskLinks = [];
    for (const [sellerId, matches] of groups) {
      for (let offset = 0; offset < matches.length; offset += BATCH_SIZE) {
        const batch = matches.slice(offset, offset + BATCH_SIZE);
        const task = await admission.admit(tx, { actorId, ruleId: run.ruleId, runId: run.id,
          versionId: config.task.templateVersionId, sellerId, items: batch, prepared });
        if (!task?.id) throw inconsistent();
        for (const { catalogId } of batch) newTaskLinks.push({ sellerId, catalogId, taskId: task.id });
      }
    }
    // Even an empty list is significant: a definite nonmatch can close an earlier incident.
    return { newTaskLinks };
  }
  return { prepare, apply };
}

module.exports = { makeRuleTasks, canManageRuleTasks, BATCH_SIZE, PROFILES };
