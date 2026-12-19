'use strict';
/**
 * Migration 163 — ensure catalog import columns exist on Asins and AsinHistory.
 *
 * The catalog sync / bulk import code writes Tags, ParentAsin, ReleaseDate,
 * UploadedPrice, Brand, Marketplace, ScrapeStatus to dbo.Asins and reads/writes
 * dbo.AsinHistory. These columns/tables come from the legacy .NET EF schema and
 * may be missing on fresh or partially migrated databases. Idempotent.
 */
module.exports = {
  async up(pool) {
    // Ensure Asins columns exist
    const asinCols = [
      ['Tags', 'NVARCHAR(MAX) NULL'],
      ['ParentAsin', 'NVARCHAR(100) NULL'],
      ['ReleaseDate', 'DATETIME2 NULL'],
      ['UploadedPrice', 'DECIMAL(18,2) NULL'],
      ['Brand', 'NVARCHAR(255) NULL'],
      ['Marketplace', 'NVARCHAR(50) NULL'],
      ['Status', 'NVARCHAR(50) NULL'],
      ['ScrapeStatus', 'NVARCHAR(50) NULL'],
      ['Mrp', 'DECIMAL(18,2) NULL'],
    ];
    for (const [col, def] of asinCols) {
      const exists = await pool.request()
        .input('col', require('mssql').NVarChar, col)
        .query("SELECT 1 c FROM sys.columns WHERE object_id = OBJECT_ID('dbo.Asins') AND name = @col");
      if (exists.recordset.length === 0) {
        await pool.request().query(`ALTER TABLE dbo.Asins ADD ${col} ${def}`);
      }
    }

    // Ensure AsinHistory table exists
    const histExists = await pool.request()
      .query("SELECT 1 c FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = 'AsinHistory'");
    if (histExists.recordset.length === 0) {
      await pool.request().query(`
        CREATE TABLE dbo.AsinHistory (
          Id VARCHAR(50) PRIMARY KEY,
          AsinId VARCHAR(50) NOT NULL,
          AsinCode NVARCHAR(30) NOT NULL,
          SellerId VARCHAR(50) NOT NULL,
          [Date] DATE NOT NULL,
          Price DECIMAL(18,2) NULL,
          CreatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate()
        );
        CREATE INDEX IX_AsinHistory_AsinId_Date ON dbo.AsinHistory(AsinId, [Date] DESC);
      `);
    } else {
      // Ensure AsinHistory columns exist
      const histCols = [
        ['AsinId', 'VARCHAR(50) NULL'],
        ['AsinCode', 'NVARCHAR(30) NULL'],
        ['SellerId', 'VARCHAR(50) NULL'],
        ['[Date]', 'DATE NULL'],
        ['Price', 'DECIMAL(18,2) NULL'],
      ];
      for (const [col, def] of histCols) {
        const colExists = await pool.request()
          .input('col', require('mssql').NVarChar, col.replace(/[\[\]]/g, ''))
          .query("SELECT 1 c FROM sys.columns WHERE object_id = OBJECT_ID('dbo.AsinHistory') AND name = @col");
        if (colExists.recordset.length === 0) {
          await pool.request().query(`ALTER TABLE dbo.AsinHistory ADD ${col} ${def}`);
        }
      }
    }

    return { columnsAdded: asinCols.length };
  },
};
