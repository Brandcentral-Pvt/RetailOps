'use strict';
module.exports = {
  async up(pool) {
    await pool.request().query(`
      IF OBJECT_ID('dbo.PemsR5BuyBoxInventory', 'U') IS NULL
      BEGIN
        CREATE TABLE dbo.PemsR5BuyBoxInventory (
          Id varchar(50) NOT NULL PRIMARY KEY,
          TaskInstanceId varchar(50) NOT NULL,
          SellerId varchar(50) NOT NULL,
          AsinCode nvarchar(100) NOT NULL,
          Source varchar(30) NOT NULL,
          Quantity decimal(18,4) NULL,
          RawStatus nvarchar(200) NULL,
          FileName nvarchar(260) NULL,
          UploadedBy varchar(50) NULL,
          UploadedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
        );
        CREATE INDEX IX_PemsR5BuyBoxInventory_TaskAsin ON dbo.PemsR5BuyBoxInventory(TaskInstanceId, SellerId, AsinCode, Source, UploadedAtUtc DESC);
      END
    `);
  }
};
