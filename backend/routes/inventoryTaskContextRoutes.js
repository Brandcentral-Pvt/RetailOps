'use strict';

const express = require('express');
const { normalizeError } = require('../services/tasks/corePersistence');
const { auth, requirePermission } = require('../middleware/auth');
const details = require('../services/tasks/taskDetailService');

const router = express.Router();
router.get('/:taskId', auth, requirePermission('tasks_view'), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const actorId = req.user?.Id || req.user?.id;
  if (!actorId) return res.status(401).json({ success: false, error: 'Authentication required.' });
  try {
    const data = await details.dailyInventory({ actorId, taskId: req.params.taskId, query: req.query || {} });
    return res.json({ success: true, data });
  } catch (cause) {
    const error = normalizeError(cause);
    const known = String(error.code || '').startsWith('TASK') && [400, 403, 404, 409, 503].includes(error.status);
    return res.status(known ? error.status : 500).json({
      success: false,
      code: known ? error.code : 'TASKS_INVENTORY_UNAVAILABLE',
      error: known ? error.message : 'Daily inventory is unavailable.',
    });
  }
});
module.exports = router;
