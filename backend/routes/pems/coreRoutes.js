'use strict';
const {validateRequest}=require('../../services/tasks/httpContract');

const express = require('express');
const multer = require('multer');
const { normalizeError, invalid } = require('../../services/tasks/corePersistence');

function makeRouter({ core = require('../../services/tasks/coreService'),
  auth = require('../../middleware/auth').auth, requirePermission = require('../../middleware/auth').requirePermission } = {}) {
  const router = express.Router();
  router.use((req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); }, auth);
  const manage = requirePermission('tasks_manage');
  const view = requirePermission('tasks_view');
  const execute = requirePermission('tasks_execute');
  const receiveWorkbook = multer({ storage: multer.memoryStorage(), limits: {
    fileSize: 2 * 1024 * 1024, files: 1, fields: 5, parts: 6, fieldSize: 32 * 1024,
  } }).single('file');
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
    validateRequest(req);
      const data = await handler(req, actorId, res);
      return res.json({ success: true, data });
    } catch (error) {
      const err = normalizeError(error);
      const trusted = typeof err.code === 'string' && (err.code.startsWith('TASKS_') || err.code === 'TASK_FOUNDATION_FORBIDDEN')
        && [400, 401, 403, 404, 409, 410, 413, 415, 503].includes(err.status);
      if (!trusted) return res.status(500).json({ success: false, error: 'Canonical task operation failed.' });
      return res.status(err.status).json({ success: false, code: err.code, error: err.message });
    }
  };
  async function workbook(req, res, commit = false) {
    await new Promise((resolve, reject) => receiveWorkbook(req, res, err => {
      if (err) reject(invalid('Upload one XLSX file of at most 2 MiB with the supported import fields.'));
      else resolve();
    }));
    query(req);
    const b = body(req, commit ? ['profileMappings', 'requestId', 'expectedRevision', 'previewHash'] : ['profileMappings']);
    if (!req.file?.buffer?.length) throw invalid('An XLSX workbook file is required.');
    let profileMappings;
    if (b.profileMappings !== undefined) {
      if (typeof b.profileMappings !== 'string') throw invalid('Profile mappings must be a JSON array.');
      try { profileMappings = JSON.parse(b.profileMappings); } catch { throw invalid('Profile mappings must be a JSON array.'); }
      if (!Array.isArray(profileMappings)) throw invalid('Profile mappings must be a JSON array.');
    }
    if (commit && b.expectedRevision !== '0') throw invalid('New workbook imports require expectedRevision 0.');
    if (commit && (typeof b.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,50}$/.test(b.requestId)
      || typeof b.previewHash !== 'string' || !/^[a-f0-9]{64}$/.test(b.previewHash))) {
      throw invalid('A request identity and the exact reviewed preview hash are required.');
    }
    return { fileName: req.file.originalname, buffer: req.file.buffer,
      ...(profileMappings === undefined ? {} : { profileMappings }),
      ...(commit ? { requestId: b.requestId, expectedRevision: 0, previewHash: b.previewHash } : {}) };
  }
  router.get('/status', manage, run((req, actorId) => { query(req); return core.status({ actorId }); }));
  router.get('/profiles', manage, run((req, actorId) => { query(req); return core.listProfiles({ actorId }); }));
  router.get('/options', manage, run((req, actorId) => {
    const q = query(req, ['search', 'page', 'limit']);
    return core.getStudioOptions({ actorId, ...(q.search === undefined ? {} : { search: q.search }),
      page: page(q.page, 1), limit: page(q.limit, 100) });
  }));
  router.post('/validate', manage, run((req, actorId) => {
    query(req); const value = body(req, ['definition']); return core.validateDefinition({ actorId, definition: value.definition });
  }));
  router.get('/versions', manage, run((req, actorId) => {
    const q = query(req, ['page', 'limit', 'templateId', 'latestOnly']);
    if (q.latestOnly !== undefined && !['true', 'false'].includes(q.latestOnly)) throw invalid('Invalid latest version filter.');
    return core.listVersions({ actorId, page: page(q.page, 1), limit: page(q.limit, 25),
      ...(q.latestOnly === undefined ? {} : { latestOnly: q.latestOnly === 'true' }),
      ...(q.templateId === undefined ? {} : { templateId: q.templateId }) });
  }));
  router.get('/templates/:templateId', manage, run((req, actorId) => {
    const q = query(req, ['versionId']);
    return core.getTemplateIdentity({ actorId, templateId: req.params.templateId,
      ...(q.versionId === undefined ? {} : { versionId: q.versionId }) });
  }));
  router.get('/templates/:templateId/versions/:versionId', manage, run((req, actorId) => {
    query(req); return core.getVersion({ actorId, templateId: req.params.templateId, versionId: req.params.versionId });
  }));
  router.get('/templates/:templateId/versions/:versionId/source', manage, run((req, actorId) => {
    query(req); return core.getVersionSource({ actorId, templateId: req.params.templateId, versionId: req.params.versionId });
  }));
  router.get('/master/preview',manage,run((req,actorId)=>{query(req);return core.previewMaster({actorId});}));
  router.post('/master/prepare',manage,run((req,actorId)=>{query(req);return core.prepareMaster({actorId,...body(req,['requestId','expectedRevision','previewHash'])});}));
  router.post('/imports/preview', manage, run(async (req, actorId, res) => {
    return core.previewWorkbook({ actorId, ...await workbook(req, res) });
  }));
  router.post('/imports/commit', manage, run(async (req, actorId, res) => {
    return core.importWorkbook({ actorId, ...await workbook(req, res, true) });
  }));
  router.get('/imports/:importId', manage, run((req, actorId) => {
    query(req); return core.getImport({ actorId, importId: req.params.importId });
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
