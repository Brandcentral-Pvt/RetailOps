'use strict';
// Durable, owner-scoped onboarding previews and atomic commit receipts.
module.exports = { up: async pool => {
  await pool.request().query(`
    SET XACT_ABORT ON;
    BEGIN TRY
      BEGIN TRANSACTION;
      DECLARE @lock int;
      EXEC @lock=sp_getapplock @Resource='retailops:seller-import-schema-112',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=30000;
      IF @lock<0 THROW 51120,'Seller import schema lock unavailable',1;
      IF OBJECT_ID(N'dbo.Sellers',N'U') IS NULL THROW 51121,'Seller schema is missing',1;
      IF OBJECT_ID(N'dbo.SellerImportBatches',N'U') IS NULL
      BEGIN
        CREATE TABLE dbo.SellerImportBatches(
          Id varchar(50) NOT NULL PRIMARY KEY,
          OwnerId varchar(50) NOT NULL,
          FileName nvarchar(255) NOT NULL,
          SourceSha256 char(64) NOT NULL,
          Status varchar(16) NOT NULL,
          RowsJson nvarchar(max) NULL,
          SummaryJson nvarchar(max) NOT NULL,
          ResultJson nvarchar(max) NULL,
          MarketplacesJson nvarchar(500) NOT NULL,
          CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_SellerImportBatches_Created DEFAULT SYSUTCDATETIME(),
          ExpiresAt datetime2(3) NOT NULL,
          CompletedAt datetime2(3) NULL,
          CONSTRAINT CK_SellerImportBatches_Status CHECK(Status IN ('READY','INVALID','COMPLETED','CANCELLED','EXPIRED')),
          CONSTRAINT CK_SellerImportBatches_Json CHECK(ISJSON(SummaryJson)=1 AND ISJSON(MarketplacesJson)=1 AND (RowsJson IS NULL OR ISJSON(RowsJson)=1) AND (ResultJson IS NULL OR ISJSON(ResultJson)=1))
        );
        CREATE INDEX IX_SellerImportBatches_OwnerCreated ON dbo.SellerImportBatches(OwnerId,CreatedAt DESC,Id DESC);
        CREATE INDEX IX_SellerImportBatches_Expiry ON dbo.SellerImportBatches(Status,ExpiresAt);
      END;
      COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
      IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
      THROW;
    END CATCH;
  `);
} };
