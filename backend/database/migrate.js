/**
 * Migration runner — applies numbered migration files in backend/migrations in order.
 *
 * Supported shapes:
 *   legacy: module.exports = { runMigration, migrations }   (001–003, self-contained & idempotent)
 *   modern: module.exports = { up: async (pool, sql) => {} } (004+)
 *
 * Applied files are tracked in SchemaMigrations so re-runs are no-ops.
 */
const fs = require('fs');
const path = require('path');
const { sql, getPool, generateId } = require('./db');
const logger = require('../utils/logger');

async function ensureSchemaMigrationsTable(pool) {
  await pool.request().query(`
    IF OBJECT_ID(N'dbo.SchemaMigrations', N'U') IS NULL
    BEGIN
      CREATE TABLE SchemaMigrations (
        Id VARCHAR(50) PRIMARY KEY,
        Name NVARCHAR(200) NOT NULL,
        AppliedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate()
      );
      CREATE UNIQUE INDEX UX_SchemaMigrations_Name ON SchemaMigrations(Name);
    END
  `);
}

async function getApplied(pool) {
  const r = await pool.request().query('SELECT Name FROM SchemaMigrations');
  return new Set(r.recordset.map(row => row.Name));
}

async function recordApplied(pool, name) {
  const id = generateId ? generateId() : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await pool.request()
    .input('id', sql.VarChar, id)
    .input('name', sql.NVarChar, name)
    .query('INSERT INTO SchemaMigrations (Id, Name) VALUES (@id, @name)');
}

/**
 * Run all pending migrations. Stops at the first failure to keep the DB consistent.
 * @returns {{ applied: number, skipped: number, failed: number, errors: Array }}
 */
async function runMigrations({ quiet = false } = {}) {
  const pool = await getPool();
  // PM2 cluster workers and multiple application hosts must never execute
  // pending DDL against the same database concurrently. Hold a transaction
  // application lock across reading receipts, applying DDL and recording each
  // receipt. The migrations themselves still run using the existing pool.
  const lock = new sql.Transaction(pool);
  await lock.begin();
  try {
    const acquired = await lock.request().query(`
      DECLARE @result int;
      EXEC @result = sys.sp_getapplock
        @Resource = N'RetailOps.SchemaMigrations',
        @LockMode = 'Exclusive',
        @LockOwner = 'Transaction',
        @LockTimeout = 600000;
      SELECT @result AS LockResult;
    `);
    if (acquired.recordset[0]?.LockResult < 0 ||
        !Number.isInteger(acquired.recordset[0]?.LockResult)) {
      throw new Error('Could not acquire the database migration lock');
    }

    await ensureSchemaMigrationsTable(pool);
    const applied = await getApplied(pool);
    const dir = path.join(__dirname, '..', 'migrations');
    const files = fs.readdirSync(dir).filter(f => /^\d{3}_.*\.js$/.test(f)).sort();
    const results = { applied: 0, skipped: 0, failed: 0, errors: [] };

    for (const file of files) {
      if (applied.has(file)) { results.skipped += 1; continue; }
      try {
        const mod = require(path.join(dir, file));
        if (typeof mod === 'function') await mod(pool, sql);
        else if (typeof mod.up === 'function') await mod.up(pool, sql);
        else if (typeof mod.runMigration === 'function') await mod.runMigration();
        else throw new Error(`Migration ${file} must export up(), runMigration(), or be a function`);
        await recordApplied(pool, file);
        results.applied += 1;
        if (!quiet) logger.info(`Migration applied: ${file}`);
      } catch (err) {
        results.failed = 1;
        // mssql often exposes only "Could not create constraint or index"
        // as the top-level message. Retain SQL Server's preceding diagnostics
        // so production logs identify the failed constraint or orphan rows.
        const sqlDetails = [
          ...(Array.isArray(err.precedingErrors) ? err.precedingErrors : []),
          err.originalError?.info,
        ].filter(Boolean).map(item => ({
          number: item.number ?? item.info?.number ?? null,
          message: item.message ?? item.info?.message ?? String(item),
        }));
        results.errors.push({ file, error: err.message, sqlDetails });
        logger.error(`Migration FAILED: ${file}`, { error: err.message, sqlDetails });
        break;
      }
    }
    await lock.commit();
    return results;
  } catch (error) {
    await lock.rollback().catch(() => {});
    throw error;
  }
}

/**
 * Server restart is the migration deployment entry point. Pending migrations
 * are never silently skipped or treated as a successful boot.
 */
async function runMigrationsAtStartup() {
  const results = await runMigrations();
  if (results.failed) {
    const first = results.errors[0];
    throw new Error(`Migration failed (${first?.file || 'unknown'}): ${first?.error || 'unknown error'}`);
  }
  logger.info(`Startup migrations complete: ${results.applied} applied, ${results.skipped} already applied`);
  return results;
}

module.exports = { runMigrations, runMigrationsAtStartup };
