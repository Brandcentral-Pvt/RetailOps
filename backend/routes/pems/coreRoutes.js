'use strict';

const express = require('express');
const { normalizeError, invalid } = require('../../services/tasks/corePersistence');

function makeRouter({ core = require('../../services/tasks/coreService'),
  auth = require('../../middleware/auth').auth, requirePermission = require('../../middleware/auth').requirePermission } = {}) {
  const router = express.Router();
  router.use((req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); }, auth);
  const manage = requirePermission('tasks_manage');
  const view = requirePermission('tasks_view');
  const execute = requirePermission('tasks_execute');
  function strict(value, keys, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) {
      throw invalid(`Unsupported ${label} properties.`);
    }
    return value;
  }
  function body(req, keys) {
    const value = strict(req.body, keys, 'request');
    if (Buffer.byteLength(JSON.stringify(value), 'utf8') > 160 * 1024) throw invalid('Request exceeds its byte limit.');
    return value;
  }
  function query(req, keys = []) { return strict(req.query || {}, keys, 'query'); }
  function page(value, fallback) {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^[1-9]\d{0,5}$/.test(value)) throw invalid('Invalid page or page size.');
    return Number(value);
  }
  const run = handler => async (req, res) => {
    try {
      const actorId = req.user?.Id || req.user?.id;
      if (!actorId) return res.status(401).json({ success: false, error: 'Authentication is required.' });
      const data = await handler(req, actorId);
      return res.json({ success: true, data });
    } catch (error) {
      const err = normalizeError(error);
      const trusted = typeof err.code === 'string' && (err.code.startsWith('TASKS_') || err.code === 'TASK_FOUNDATION_FORBIDDEN')
        && [400, 403, 404, 409, 410, 503].includes(err.status);
      if (!trusted) return res.status(500).json({ success: false, error: 'Canonical task operation failed.' });
      return res.status(err.status).json({ success: false, code: err.code, error: err.message });
    }
  };
  router.get('/status', manage, run((req, actorId) => { query(req); return core.status({ actorId }); }));
  router.get('/profiles', manage, run((req, actorId) => { query(req); return core.listProfiles({ actorId }); }));
  router.post('/validate', manage, run((req, actorId) => {
    query(req); const value = body(req, ['definition']); return core.validateDefinition({ actorId, definition: value.definition });
  }));
  router.get('/versions', manage, run((req, actorId) => {
    const q = query(req, ['page', 'limit', 'templateId']);
    return core.listVersions({ actorId, page: page(q.page, 1), limit: page(q.limit, 25), ...(q.templateId === undefined ? {} : { templateId: q.templateId }) });
  }));
  router.get('/templates/:templateId/versions/:versionId', manage, run((req, actorId) => {
    query(req); return core.getVersion({ actorId, templateId: req.params.templateId, versionId: req.params.versionId });
  }));
  router.post('/drafts', manage, run((req, actorId) => {
    query(req); const b = body(req, ['templateId', 'requestId', 'expectedRevision', 'definition']);
    return core.createDraft({ actorId, ...b });
  }));
  router.put('/templates/:templateId/versions/:versionId', manage, run((req, actorId) => {
    query(req); const b = body(req, ['requestId', 'expectedRevision', 'definition']);
    return core.updateDraft({ actorId, templateId: req.params.templateId, versionId: req.params.versionId, ...b });
  }));
  router.post('/templates/:templateId/aliases', manage, run((req, actorId) => {
    query(req); const b = body(req, ['requestId', 'expectedRevision', 'alias']);
    return core.bindAlias({ actorId, templateId: req.params.templateId, ...b });
  }));
  router.get('/aliases/resolve', manage, run((req, actorId) => {
    const q = query(req, ['namespace', 'sourceTaskId', 'variantKey']); return core.resolveAlias({ actorId, ...q });
  }));
  router.post('/occurrences', manage, run((req, actorId) => {
    query(req); const b = body(req, ['requestId', 'expectedRevision', 'occurrence', 'versionId', 'taskId', 'disposition', 'reason']);
    return core.recordOccurrence({ actorId, ...b });
  }));
  router.get('/tasks/:taskId/items', view, run((req, actorId) => {
    const q = query(req, ['page', 'limit']); return core.listItems({ actorId, taskId: req.params.taskId, page: page(q.page, 1), limit: page(q.limit, 25) });
  }));
  const itemCommand = run((req, actorId) => {
    query(req); const b = body(req, ['requestId', 'expectedRevision', 'item']);
    return core.putItem({ actorId, taskId: req.params.taskId, ...(req.params.itemId ? { itemId: req.params.itemId } : {}), ...b });
  });
  router.post('/tasks/:taskId/items', view, execute, itemCommand);
  router.put('/tasks/:taskId/items/:itemId', view, execute, itemCommand);
  router.get('/tasks/:taskId/handoffs', view, run((req, actorId) => {
    const q = query(req, ['page', 'limit']); return core.listHandoffs({ actorId, taskId: req.params.taskId, page: page(q.page, 1), limit: page(q.limit, 25) });
  }));
  router.post('/tasks/:taskId/handoffs', view, execute, run((req, actorId) => {
    query(req); const b = body(req, ['requestId', 'expectedRevision', 'handoff']);
    const handoff = strict(b.handoff, ['itemId', 'requestedAction', 'recipient', 'ownerId', 'dueAtUtc', 'nextAction', 'reason'], 'handoff');
    return core.requestHandoff({ actorId, requestId: b.requestId, expectedRevision: b.expectedRevision, handoff: { ...handoff, taskId: req.params.taskId } });
  }));
  router.post('/handoffs/:handoffId/transitions', view, run((req, actorId) => {
    query(req); const b = body(req, ['requestId', 'expectedRevision', 'toState', 'result', 'reason', 'nextAction', 'dueAtUtc']);
    return core.transitionHandoff({ actorId, handoffId: req.params.handoffId, ...b });
  }));
  return router;
}

module.exports = makeRouter();
module.exports.makeRouter = makeRouter;
