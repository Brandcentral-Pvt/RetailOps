'use strict';

/**
 * 164 — Sale Cost Margin & DF PO Cost Module
 *
 * Independent module for:
 * - Master SKU registry (cross-marketplace product identifier)
 * - Sale Cost Data (from Accounting panel sheets)
 * - Vendor PO/DF Codes registry (for validation)
 * - PO/DF Cost Data (from Amazon cost sheets) - supports same ASIN for PO and DF
 * - Upload Batches (audit trail)
 *
 * NOTE: dbo.Asins is uniquely indexed on (SellerId, CatalogIdentityKey), NOT on
 * AsinCode alone (see migration 163_catalog_identity.js). Therefore AsinCode
 * references in SaleCostData / PoDfCostData are indexed and validated at import
 * time rather than constrained with a single-column FK to Asins(AsinCode).
 */

const { tableExists, columnExists, columnTypeDdl } = require('./_helpers');

module.exports = {
  up: async (pool) => {
    async function createIfMissing(name, createSql) {
      if (await tableExists(pool, name)) {
        console.log(`  - skip ${name} (exists)`);
        return false;
      }
      await pool.request().query(typeof createSql === 'function' ? await createSql() : createSql);
      console.log(`  + created ${name}`);
      return true;
    }

    async function addColumnIfMissing(table, column, ddl) {
      if (!(await columnExists(pool, table, column))) {
        await pool.request().query(`ALTER TABLE dbo.${table} ADD ${column} ${ddl};`);
        console.log(`  + added ${table}.${column}`);
      }
    }

    // 1. Master SKUs - Cross-marketplace product identifier
    await createIfMissing('MasterSkus', `
      CREATE TABLE MasterSkus (
        Id VARCHAR(50) PRIMARY KEY,
        MasterSku NVARCHAR(255) NOT NULL,
        ProductName NVARCHAR(MAX) NULL,
        Brand NVARCHAR(255) NULL,
        Category NVARCHAR(255) NULL,
        Type NVARCHAR(100) NULL,
        HsnCode NVARCHAR(50) NULL,
        DefaultMarketplace NVARCHAR(100) NULL,
        Description NVARCHAR(MAX) NULL,
        IsActive BIT NOT NULL DEFAULT 1,
        Color NVARCHAR(100) NULL,
        Weight DECIMAL(10,2) NULL,
        WeightUnit NVARCHAR(20) NULL,
        Dimensions NVARCHAR(MAX) NULL, -- JSON: {length, width, height, unit}
        CreatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
        UpdatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
        CONSTRAINT UQ_MasterSkus_MasterSku UNIQUE (MasterSku)
      );
      CREATE INDEX IX_MasterSkus_Brand ON MasterSkus(Brand);
      CREATE INDEX IX_MasterSkus_Category ON MasterSkus(Category);
    `);
    await addColumnIfMissing('MasterSkus', 'DefaultMarketplace', 'NVARCHAR(100) NULL');
    await addColumnIfMissing('MasterSkus', 'Description', 'NVARCHAR(MAX) NULL');
    await addColumnIfMissing('MasterSkus', 'IsActive', 'BIT NOT NULL CONSTRAINT DF_MasterSkus_IsActive DEFAULT (1) WITH VALUES');

    // 2. Vendor Codes - PO/DF validation registry
    await createIfMissing('VendorCodes', `
      CREATE TABLE VendorCodes (
        Id VARCHAR(50) PRIMARY KEY,
        VendorCode NVARCHAR(50) NOT NULL,
        VendorName NVARCHAR(255) NULL,
        Description NVARCHAR(MAX) NULL,
        CodeType NVARCHAR(10) NOT NULL CHECK (CodeType IN ('PO', 'DF')),
        IsActive BIT NOT NULL DEFAULT 1,
        CreatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
        UpdatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
        CONSTRAINT UQ_VendorCodes_Code_Type UNIQUE (VendorCode, CodeType)
      );
      CREATE INDEX IX_VendorCodes_Type ON VendorCodes(CodeType);
      CREATE INDEX IX_VendorCodes_Active ON VendorCodes(IsActive);
    `);
    await addColumnIfMissing('VendorCodes', 'Description', 'NVARCHAR(MAX) NULL');

    // 3. Sale Cost Data - From Accounting Panel sheets
    await createIfMissing('SaleCostData', async () => {
      const masterSkuIdType = (await columnTypeDdl(pool, 'MasterSkus', 'Id')) || 'VARCHAR(50)';

      return `
        CREATE TABLE SaleCostData (
          Id VARCHAR(50) PRIMARY KEY,
          MasterSkuId ${masterSkuIdType} NOT NULL,
          AsinCode VARCHAR(50) NULL,
          SellerSku VARCHAR(100) NULL,
          SellerName NVARCHAR(255) NULL,
          MrpPrice DECIMAL(18,2) NULL,
          ChannelPrice DECIMAL(18,2) NULL, -- ASP (Average Selling Price)
          PurchaseMarginPct DECIMAL(8,4) NULL,
          PurchaseCost DECIMAL(18,2) NULL,
          PurchaseTaxPct DECIMAL(8,4) NULL,
          PurchaseTaxAmt DECIMAL(18,2) NULL,
          FinalPurchaseCost DECIMAL(18,2) NULL,
          SaleMarginPct DECIMAL(8,4) NULL,
          SaleCost DECIMAL(18,2) NULL,
          SaleTaxPct DECIMAL(8,4) NULL,
          SaleTaxAmt DECIMAL(18,2) NULL,
          FinalSaleCost DECIMAL(18,2) NULL,
          UploadBatchId VARCHAR(50) NOT NULL,
          SourceFileName NVARCHAR(255) NULL,
          SourceRowNumber INT NULL,
          CreatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
          UpdatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
          -- No FK on AsinCode: Asins is unique on (AsinCode, SellerId), not AsinCode alone,
          -- so it cannot be an FK target (SQL error 1776). Cost data is keyed by ASIN across sellers.
          CONSTRAINT FK_SaleCostData_MasterSku FOREIGN KEY (MasterSkuId) REFERENCES MasterSkus(Id)
        );
        CREATE INDEX IX_SaleCostData_MasterSku ON SaleCostData(MasterSkuId);
        CREATE INDEX IX_SaleCostData_Asin ON SaleCostData(AsinCode);
        CREATE INDEX IX_SaleCostData_Batch ON SaleCostData(UploadBatchId);
        CREATE INDEX IX_SaleCostData_SellerName ON SaleCostData(SellerName);
      `;
    });

    // 4. PO/DF Cost Data - From Amazon Cost sheets (supports same ASIN for PO and DF)
    await createIfMissing('PoDfCostData', async () => {
      const vendorCodeIdType = (await columnTypeDdl(pool, 'VendorCodes', 'Id')) || 'VARCHAR(50)';

      return `
        CREATE TABLE PoDfCostData (
          Id VARCHAR(50) PRIMARY KEY,
          VendorCodeId ${vendorCodeIdType} NOT NULL,
          AsinCode VARCHAR(50) NOT NULL,
          ExternalId NVARCHAR(100) NULL, -- EAN/UPC/Model
          ModelNumber NVARCHAR(100) NULL,
          ProductDescription NVARCHAR(MAX) NULL,
          ReplenishmentStatus NVARCHAR(100) NULL,
          ProposedEffectiveDate DATE NULL,
          CurrentCost DECIMAL(18,4) NULL,
          CostPrice DECIMAL(18,4) NULL,
          CurrentCostCurrency CHAR(3) NULL,
          CostCurrency CHAR(3) NULL,
          CodeType NVARCHAR(10) NOT NULL CHECK (CodeType IN ('PO', 'DF')), -- Critical: distinguishes PO vs DF for same ASIN
          UploadBatchId VARCHAR(50) NOT NULL,
          SourceFileName NVARCHAR(255) NULL,
          SourceRowNumber INT NULL,
          CreatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
          UpdatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
          -- No FK on AsinCode (see SaleCostData): Asins.AsinCode is not unique on its own.
          CONSTRAINT FK_PoDfCostData_VendorCode FOREIGN KEY (VendorCodeId) REFERENCES VendorCodes(Id)
        );
        CREATE INDEX IX_PoDfCostData_Asin_Type ON PoDfCostData(AsinCode, CodeType); -- Critical composite index
        CREATE INDEX IX_PoDfCostData_VendorCode ON PoDfCostData(VendorCodeId);
        CREATE INDEX IX_PoDfCostData_Batch ON PoDfCostData(UploadBatchId);
        CREATE INDEX IX_PoDfCostData_EffectiveDate ON PoDfCostData(ProposedEffectiveDate);
      `;
    });

    // 5. Upload Batches - Audit trail for all imports
    await createIfMissing('SaleCostUploadBatches', async () => {
      const userIdType = await columnTypeDdl(pool, 'Users', 'Id');
      const uploadedByCol = userIdType ? `UploadedBy ${userIdType} NULL` : 'UploadedBy VARCHAR(50) NULL';
      const uploadedByFk = userIdType
        ? ',\n          CONSTRAINT FK_SaleCostUploadBatches_User FOREIGN KEY (UploadedBy) REFERENCES Users(Id)'
        : '';

      return `
        CREATE TABLE SaleCostUploadBatches (
          Id VARCHAR(50) PRIMARY KEY,
          BatchType NVARCHAR(20) NOT NULL CHECK (BatchType IN ('SALE_COST', 'PO_DF_COST', 'VENDOR_CODES', 'MASTER_SKUS')),
          FileName NVARCHAR(255) NULL,
          ${uploadedByCol},
          Status NVARCHAR(20) NOT NULL DEFAULT 'PROCESSING' CHECK (Status IN ('PROCESSING', 'COMPLETED', 'FAILED', 'PARTIAL', 'PREVIEW')),
          TotalRows INT NOT NULL DEFAULT 0,
          ProcessedRows INT NOT NULL DEFAULT 0,
          SkippedRows INT NOT NULL DEFAULT 0,
          ErrorRows INT NOT NULL DEFAULT 0,
          ErrorDetails NVARCHAR(MAX) NULL, -- JSON array of errors
          PreviewData NVARCHAR(MAX) NULL, -- JSON preview for confirmation step
          StartedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
          CompletedAt DATETIME2 NULL${uploadedByFk}
        );
        CREATE INDEX IX_SaleCostUploadBatches_Type ON SaleCostUploadBatches(BatchType);
        CREATE INDEX IX_SaleCostUploadBatches_User ON SaleCostUploadBatches(UploadedBy);
        CREATE INDEX IX_SaleCostUploadBatches_Status ON SaleCostUploadBatches(Status);
        CREATE INDEX IX_SaleCostUploadBatches_StartedAt ON SaleCostUploadBatches(StartedAt DESC);
      `;
    });

    console.log('  ✓ Sale Cost Margin & DF PO Cost module tables created');
    return {};
  },

  down: async (pool) => {
    const sql = require('mssql');
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      await tx.request().query('DROP TABLE IF EXISTS SaleCostData');
      await tx.request().query('DROP TABLE IF EXISTS PoDfCostData');
      await tx.request().query('DROP TABLE IF EXISTS VendorCodes');
      await tx.request().query('DROP TABLE IF EXISTS MasterSkus');
      await tx.request().query('DROP TABLE IF EXISTS SaleCostUploadBatches');
      await tx.commit();
      console.log('  ✓ Sale Cost Margin module tables dropped');
    } catch (error) {
      await tx.rollback();
      throw error;
    }
  }
};
