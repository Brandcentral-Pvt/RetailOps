const path = require('path');
const fs = require('fs');
const sql = require('mssql');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const EXPORTS_DIR = path.resolve(__dirname, '../uploads/exports');
const ORPHAN_AGE_MS = 24 * 60 * 60 * 1000;

const config = {
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  server: process.env.DB_SERVER,
  database: process.env.DB_NAME,
  port: parseInt(process.env.DB_PORT, 10),
  options: {
    encrypt: process.env.DB_ENCRYPT === 'true',
    trustServerCertificate: process.env.DB_TRUST_SERVER_CERT === 'true',
    enableArithAbort: true
  },
  connectionTimeout: 15000,
  requestTimeout: 0
};

async function main() {
  const pool = await sql.connect(config);
  try {
    let expiredFiles = 0;
    const expired = await pool.request()
      .query("SELECT Id, FilePath FROM Downloads WHERE Status = 'completed' AND ExpiresAt < dbo.GetEnvDate()");
    for (const row of expired.recordset) {
      if (row.FilePath) {
        const name = path.basename(String(row.FilePath).replace(/\\/g, '/'));
        if (name.startsWith(row.Id + '_')) {
          try {
            await fs.promises.unlink(path.join(EXPORTS_DIR, name));
            expiredFiles += 1;
          } catch (err) {
            if (err.code !== 'ENOENT') console.error(new Date().toISOString(), 'unlink failed:', name, err.message);
          }
        }
      }
      await pool.request()
        .input('id', sql.VarChar, row.Id)
        .query("UPDATE Downloads SET Status = 'expired' WHERE Id = @id");
    }

    const active = await pool.request()
      .query("SELECT Id FROM Downloads WHERE Status IN ('queued','processing','completed') AND (ExpiresAt IS NULL OR ExpiresAt >= dbo.GetEnvDate())");
    const activeIds = new Set(active.recordset.map(r => r.Id));
    let orphans = 0;
    const cutoff = Date.now() - ORPHAN_AGE_MS;
    const entries = await fs.promises.readdir(EXPORTS_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const id = entry.name.split('_')[0];
      if (activeIds.has(id)) continue;
      const st = await fs.promises.stat(path.join(EXPORTS_DIR, entry.name));
      if (st.mtimeMs >= cutoff) continue;
      try {
        await fs.promises.unlink(path.join(EXPORTS_DIR, entry.name));
        orphans += 1;
      } catch (err) {
        if (err.code !== 'ENOENT') console.error(new Date().toISOString(), 'orphan unlink failed:', entry.name, err.message);
      }
    }
    if (expired.recordset.length || orphans) {
      console.log(new Date().toISOString(), `Cleaned ${expired.recordset.length} expired downloads (${expiredFiles} files) and ${orphans} orphan files`);
    }
  } finally {
    await pool.close();
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(new Date().toISOString(), 'export cleanup FAILED:', err.message);
  process.exit(1);
});
