'use strict';

/**
 * Migration 043: Seller live-sync priority.
 *
 * Legacy versions executed on require() and called process.exit(), which
 * terminated PM2 API workers during startup migration discovery.
 * Only the central runner may invoke migrations and record receipts.
 */
module.exports = {
  up: async (pool) => {
    if (!pool || typeof pool.request !== 'function') {
      throw new Error('Migration 043 requires an SQL connection pool');
    }
    // Column and index are checked separately. A prior partial attempt could
    // have added the column but failed before creating its index.
    await pool.request().query(`
      IF OBJECT_ID(N'dbo.Sellers', N'U') IS NULL
        THROW 51043, 'Sellers table must exist before live-sync priority migration', 1;

      IF COL_LENGTH(N'dbo.Sellers', N'SyncPriority') IS NULL
        ALTER TABLE dbo.Sellers ADD SyncPriority INT NULL;

      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE object_id = OBJECT_ID(N'dbo.Sellers', N'U')
          AND name = N'IX_Sellers_SyncPriority'
      )
        CREATE INDEX IX_Sellers_SyncPriority ON dbo.Sellers(SyncPriority);
    `);
  },
};
