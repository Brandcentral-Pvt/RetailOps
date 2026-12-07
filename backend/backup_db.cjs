'use strict';

// CommonJS entry point for the internal scheduler cron (schedulerService.js references this).
// Simply delegates to backup-db.js which uses ESM-compatible require().
require('./backup-db.js');
