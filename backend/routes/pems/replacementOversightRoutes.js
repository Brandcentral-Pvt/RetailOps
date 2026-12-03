'use strict';
const { respondIfBlocked } = require('../../middleware/taskRuntimeControl');

const router = require('express').Router();
const { auth, requirePermission } = require('../../middleware/auth');
const {legacyMutation}=require('../../middleware/legacyTaskCutover');
const oversight = require('../../services/pems/replacementOversightService');
router.use(auth, requirePermission('tasks_view'), (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
const actorId = req => req.user?.Id || req.user?.id;
const sendError = (res, e) => {
  if (respondIfBlocked(res, e)) return;
  const trusted = typeof e.code === 'string' && e.code.startsWith('TASK_') && [400, 403, 404, 409].includes(e.status);
  return res.status(trusted ? e.status : 500).json({ success: false,
    error: trusted ? e.message : 'Task oversight is unavailable.', ...(trusted ? { code: e.code } : {}) });
};
const run = handler => async (req, res) => {
  try { return res.json({ success: true, data: await handler(req) }); }
  catch (e) { return sendError(res, e); }
};
router.get('/status', run(req => oversight.status({ actorId: actorId(req), mode: req.query.mode })));
router.get('/events', run(req => oversight.events({ actorId: actorId(req), mode: req.query.mode, cursor: req.query.cursor, limit: req.query.limit })));
router.get('/tasks', run(req => oversight.list({ actorId: actorId(req), query: req.query })));
router.post('/tasks/:taskId/decisions', requirePermission('tasks_approve'),legacyMutation,run(req => oversight.reviewDecision({ actorId: actorId(req), taskId: req.params.taskId, command: req.body })));
router.get('/tasks/:taskId', run(req => oversight.detail({ actorId: actorId(req), taskId: req.params.taskId, mode: req.query.mode })));
router.get('/tasks/:taskId/review-history', run(req => oversight.reviewHistory({ actorId: actorId(req), taskId: req.params.taskId, mode: req.query.mode, query: { page: req.query.page, limit: req.query.limit } })));
router.get('/tasks/:taskId/submission-items', run(req => oversight.submissionItems({ actorId: actorId(req), taskId: req.params.taskId, query: req.query })));
router.get('/tasks/:taskId/evidence/:evidenceId', async (req, res) => {
  try {
    const file = await oversight.downloadEvidence({ actorId: actorId(req), taskId: req.params.taskId,
      evidenceId: req.params.evidenceId, mode: req.query.mode });
    res.set('Content-Type', 'application/octet-stream');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Disposition', 'attachment; filename="' + String(file.name).replace(/[^A-Za-z0-9_. -]/g, '_') + '"');
    return res.send(file.bytes);
  } catch (e) { return sendError(res, e); }
});
module.exports = router;
