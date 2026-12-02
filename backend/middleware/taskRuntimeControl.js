'use strict';

const control = require('../services/taskRuntimeControl');

// SQL triggers are the final write boundary. Preserve their deliberate control
// responses even when a mode changes after an application's preflight check.
function respondIfBlocked(res, error) {
  if (!control.isControlError(error)) return false;
  const normalized = control.normalizeError(error);
  res.status(normalized.status).json({
    success: false,
    code: normalized.code,
    error: normalized.message,
    message: normalized.message,
  });
  return true;
}

module.exports = { respondIfBlocked };
