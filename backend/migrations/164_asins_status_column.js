'use strict';
/**
 * Migration 164 — ensure Status column exists on Asins for bulkUploadAllSellers.
 */
module.exports = {
  async up(pool) {
    const col = 'Status';
    const exists = await pool.request()
      .input('col', require('mssql').NVarChar, col)
      .query("SELECT 1 c FROM sys.columns WHERE object_id = OBJECT_ID('dbo.Asins') AND name = @col");
    if (exists.recordset.length === 0) {
      await pool.request().query(`ALTER TABLE dbo.Asins ADD ${col} NVARCHAR(50) NULL`);
      return { columnsAdded: 1 };
    }
    return { columnsAdded: 0 };
  },
};
