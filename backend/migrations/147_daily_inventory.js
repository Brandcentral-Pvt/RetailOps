'use strict';

const { randomUUID } = require('node:crypto');

async function up(pool, sql) {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    await tx.request().query(`
      IF OBJECT_ID(N'dbo.DailyInventorySnapshots', N'U') IS NULL
      BEGIN
        CREATE TABLE dbo.DailyInventorySnapshots (
          Id varchar(36) NOT NULL PRIMARY KEY,
          SellerId varchar(50) NOT NULL REFERENCES dbo.Sellers(Id),
          ReportDate date NOT NULL,
          Revision int NOT NULL CHECK (Revision >= 1),
          PublishedBy varchar(50) NOT NULL REFERENCES dbo.Users(Id),
          PublishedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
          BrandHash char(64) NOT NULL,
          VcHash char(64) NOT NULL,
          PreviewHash char(64) NOT NULL UNIQUE,
          SummaryJson nvarchar(max) NOT NULL CHECK (ISJSON(SummaryJson)=1),
          CONSTRAINT UQ_DailyInventorySnapshots_SellerDateRevision UNIQUE (SellerId,ReportDate,Revision)
        );
      END;
      IF OBJECT_ID(N'dbo.DailyInventoryRows', N'U') IS NULL
      BEGIN
        CREATE TABLE dbo.DailyInventoryRows (
          SnapshotId varchar(36) NOT NULL REFERENCES dbo.DailyInventorySnapshots(Id),
          RowNumber int NOT NULL CHECK (RowNumber >= 1),
          Asin nvarchar(100) NULL,
          Sku nvarchar(255) NULL,
          BrandQuantity decimal(18,0) NULL CHECK (BrandQuantity >= 0),
          VcQuantity decimal(18,0) NULL CHECK (VcQuantity >= 0),
          MatchStatus varchar(24) NOT NULL CHECK (MatchStatus IN ('MATCHED','QUANTITY_DIFF','BRAND_ONLY','VC_ONLY','IDENTITY_CONFLICT')),
          RowJson nvarchar(max) NOT NULL CHECK (ISJSON(RowJson)=1),
          PRIMARY KEY (SnapshotId,RowNumber)
        );
        CREATE INDEX IX_DailyInventoryRows_Asin ON dbo.DailyInventoryRows(SnapshotId,Asin)
          INCLUDE(Sku,BrandQuantity,VcQuantity,MatchStatus);
      END;
    `);
    for (const table of ['DailyInventorySnapshots','DailyInventoryRows']) {
      await tx.request().query(`CREATE OR ALTER TRIGGER dbo.TR_${table}_Immutable ON dbo.${table}
        INSTEAD OF UPDATE, DELETE AS BEGIN
          THROW 50001, 'Published inventory revisions are immutable. Publish a correction as a new revision.', 1;
        END;`);
    }
    await tx.request().input('id', sql.VarChar(50), randomUUID()).query(`
      IF NOT EXISTS (SELECT 1 FROM dbo.Permissions WHERE Name='inventoryreport_upload')
        INSERT dbo.Permissions(Id,Name,DisplayName,Description,Category,Action,CreatedAt)
        VALUES(@id,'inventoryreport_upload','Publish daily inventory','Preview and publish seller-scoped daily inventory reports','Inventory Report','upload',dbo.GetEnvDate());
    `);
    await tx.commit();
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
}
module.exports = { up };
