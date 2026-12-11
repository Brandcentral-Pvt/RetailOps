'use strict';

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { sql, getPool } = require('./database/db');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// Path inside SQL Server container (used by BACKUP DATABASE command)
const CONTAINER_BACKUP_DIR = process.env.BACKUP_DIR || path.join('/var/opt/mssql', 'backup');
// Host-accessible path where Docker volume maps the container backup dir
const HOST_BACKUP_DIR = process.env.HOST_BACKUP_DIR || '/var/lib/docker/volumes/sqlserver_data/_data/backup';
// Public backup directory for upload script to find files
const PUBLIC_BACKUP_DIR = path.join(__dirname, '..', 'backups');

const DB_NAME = process.env.DB_NAME || 'retailops';

function ensureBackupDir() {
  if (!fs.existsSync(PUBLIC_BACKUP_DIR)) {
    fs.mkdirSync(PUBLIC_BACKUP_DIR, { recursive: true });
  }
}

function timestamp() {
  const now = new Date();
  return now.toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
}

function findHostBackupFile(fileName) {
  const hostPath = path.join(HOST_BACKUP_DIR, fileName);
  if (fs.existsSync(hostPath)) {
    return hostPath;
  }
  // Fallback: check if BACKUP_DIR is directly accessible on host
  const altPath = path.join(CONTAINER_BACKUP_DIR, fileName);
  if (fs.existsSync(altPath)) {
    return altPath;
  }
  return null;
}

async function runBackup() {
  ensureBackupDir();
  const fileName = `retailops_${timestamp()}.bak`;
  const containerFilePath = path.join(CONTAINER_BACKUP_DIR, fileName);

  console.log(`[${new Date().toISOString()}] Starting database backup: ${DB_NAME} -> ${containerFilePath}`);

  const pool = await getPool();
  const request = pool.request();

  const backupSql = `
    BACKUP DATABASE [${DB_NAME}]
    TO DISK = N'${containerFilePath}'
    WITH INIT, COMPRESSION, STATS = 10, SKIP, NOREWIND, NOUNLOAD;
  `;

  try {
    const result = await request.query(backupSql);
    console.log(`[${new Date().toISOString()}] Backup completed successfully in container.`);

    // Copy from Docker volume host path to public backup dir
    const hostSourcePath = findHostBackupFile(fileName);
    if (hostSourcePath) {
      const publicDestPath = path.join(PUBLIC_BACKUP_DIR, fileName);
      fs.copyFileSync(hostSourcePath, publicDestPath);
      console.log(`[${new Date().toISOString()}] Copied to public backup dir: ${publicDestPath}`);
      return { success: true, filePath: publicDestPath, fileName, timestamp: new Date().toISOString() };
    } else {
      console.warn(`[${new Date().toISOString()}] Warning: Could not find backup file on host at ${HOST_BACKUP_DIR}`);
      return { success: true, filePath: containerFilePath, fileName, timestamp: new Date().toISOString() };
    }
  } catch (error) {
    console.error(`[${new Date().toISOString()}] Backup failed:`, error.message);
    throw error;
  } finally {
    try { await pool.close(); } catch { /* ignore */ }
  }
}

// Keep only the last 10 backups in public dir
function cleanupOldBackups() {
  try {
    if (!fs.existsSync(PUBLIC_BACKUP_DIR)) return;
    const files = fs.readdirSync(PUBLIC_BACKUP_DIR)
      .filter(f => f.endsWith('.bak'))
      .map(f => ({ name: f, mtime: fs.statSync(path.join(PUBLIC_BACKUP_DIR, f)).mtime.getTime() }))
      .sort((a, b) => b.mtime - a.mtime);

    if (files.length > 10) {
      files.slice(10).forEach(f => {
        try { fs.unlinkSync(path.join(PUBLIC_BACKUP_DIR, f.name)); } catch { /* ignore */ }
      });
    }
  } catch { /* ignore */ }
}

runBackup()
  .then(() => {
    cleanupOldBackups();
    console.log(`[${new Date().toISOString()}] Backup script finished.`);
    process.exit(0);
  })
  .catch((error) => {
    console.error(`[${new Date().toISOString()}] Backup script failed:`, error.message);
    process.exit(1);
  });
