'use strict';
const { sql, getPool } = require('../database/db');

async function up(pool, sql) {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const q = s => tx.request().query(s);

    // Add new columns to PemsR5BuyBoxItems for price/availability/remarks
    await q(`
      IF COL_LENGTH('dbo.PemsR5BuyBoxItems', 'AvailabilityStatus') IS NULL
        ALTER TABLE dbo.PemsR5BuyBoxItems ADD AvailabilityStatus NVARCHAR(200) NULL;

      IF COL_LENGTH('dbo.PemsR5BuyBoxItems', 'CurrentPrice') IS NULL
        ALTER TABLE dbo.PemsR5BuyBoxItems ADD CurrentPrice DECIMAL(18,2) NULL;

      IF COL_LENGTH('dbo.PemsR5BuyBoxItems', 'ChannelPrice') IS NULL
        ALTER TABLE dbo.PemsR5BuyBoxItems ADD ChannelPrice DECIMAL(18,2) NULL;

      IF COL_LENGTH('dbo.PemsR5BuyBoxItems', 'StockLevel') IS NULL
        ALTER TABLE dbo.PemsR5BuyBoxItems ADD StockLevel INT NULL;

      IF COL_LENGTH('dbo.PemsR5BuyBoxItems', 'Availability') IS NULL
        ALTER TABLE dbo.PemsR5BuyBoxItems ADD Availability NVARCHAR(200) NULL;

      IF COL_LENGTH('dbo.PemsR5BuyBoxItems', 'Remarks') IS NULL
        ALTER TABLE dbo.PemsR5BuyBoxItems ADD Remarks NVARCHAR(MAX) NULL;

      IF COL_LENGTH('dbo.PemsR5BuyBoxItems', 'RecoveryProofStatus') IS NULL
        ALTER TABLE dbo.PemsR5BuyBoxItems ADD RecoveryProofStatus NVARCHAR(50) NULL DEFAULT 'PENDING';

      PRINT 'Added new columns to PemsR5BuyBoxItems';
    `);

    // Add index for filtering by recovery proof status
    await q(`
      IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_PemsR5BuyBoxItems_RecoveryProof' AND object_id = OBJECT_ID('dbo.PemsR5BuyBoxItems'))
        CREATE INDEX IX_PemsR5BuyBoxItems_RecoveryProof ON dbo.PemsR5BuyBoxItems(RecoveryProofStatus) INCLUDE (TaskInstanceId, SellerId, AsinCode);
    `);

    console.log('[Migration 134] Buy Box enhancements applied successfully');
    await tx.commit();
  } catch (e) {
    await tx.rollback().catch(() => {});
    throw e;
  }
}

module.exports = { up };