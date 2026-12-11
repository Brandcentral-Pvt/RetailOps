'use strict';

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// Host-accessible backup directory (where backup-db.js copies files)
const BACKUP_DIR = path.join(__dirname, '..', 'backups');
const RCLONE_REMOTE = process.env.RCLONE_REMOTE || 'Developer';
const RCLONE_DEST = process.env.RCLONE_DEST || 'retailops-backups';

function findLatestBackup() {
  if (!fs.existsSync(BACKUP_DIR)) {
    return null;
  }
  const files = fs.readdirSync(BACKUP_DIR)
    .filter(f => f.endsWith('.bak'))
    .map(f => ({
      name: f,
      path: path.join(BACKUP_DIR, f),
      mtime: fs.statSync(path.join(BACKUP_DIR, f)).mtime.getTime(),
    }))
    .sort((a, b) => b.mtime - a.mtime);

  return files.length > 0 ? files[0] : null;
}

function runUpload() {
  const latest = findLatestBackup();
  if (!latest) {
    console.log(`[${new Date().toISOString()}] No backup files found to upload.`);
    process.exit(0);
  }

  console.log(`[${new Date().toISOString()}] Found latest backup: ${latest.name}`);
  console.log(`[${new Date().toISOString()}] Uploading to ${RCLONE_REMOTE}:${RCLONE_DEST}/`);

  try {
    const result = execSync(
      `rclone copy "${latest.path}" "${RCLONE_REMOTE}:${RCLONE_DEST}/" --progress`,
      { encoding: 'utf8', maxAge: 10 * 60 * 1000 }
    );
    console.log(result);
    console.log(`[${new Date().toISOString()}] Upload completed successfully: ${latest.name}`);
    process.exit(0);
  } catch (error) {
    console.error(`[${new Date().toISOString()}] Upload failed:`, error.message);
    if (error.stdout) console.error('STDOUT:', error.stdout);
    if (error.stderr) console.error('STDERR:', error.stderr);
    process.exit(1);
  }
}

runUpload();
