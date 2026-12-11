'use strict';

// Old PM2 workers may still have the former Sunday timer registered until reloaded.
// Do not create a second backup when that timer spawns this file.
console.info('Weekly database backups are managed by the host cron job.');
