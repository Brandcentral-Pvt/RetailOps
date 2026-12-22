'use strict';

/**
 * 168 — Seller-wise Margin Rules & Price-Range Slabs (strictly additive).
 *
 * Adds:
 *   - dbo.SaleCostMarginRules : one configuration record per saved seller margin set
 *                               (DRAFT during step-by-step editing, SUBMITTED after final submit)
 *   - dbo.SaleCostMarginSlabs : ordered price-range slabs for PURCHASE and SALE stages.
 *                               MetricType enforces either 'RUPEE' or 'PERCENT' per slab (never both).
 *
 * Does NOT alter or delete any existing tables or rows.
 */

const { tableExists, indexExists, columnTypeDdl } = require('./_helpers');

module.exports = {
  up: async (pool) => {
    if (!(await tableExists(pool, 'SaleCostMarginRules'))) {
      const sellerIdType = await columnTypeDdl(pool, 'Sellers', 'Id');
      const userIdType = await columnTypeDdl(pool, 'Users', 'Id');
      const sellerColType = sellerIdType || 'VARCHAR(50)';
      const userColType = userIdType || 'VARCHAR(100)';
      const sellerFk = sellerIdType
        ? ',\n        CONSTRAINT FK_SaleCostMarginRules_Seller FOREIGN KEY (SellerId) REFERENCES dbo.Sellers(Id)'
        : '';

      await pool.request().query(`
        CREATE TABLE dbo.SaleCostMarginRules (
          Id VARCHAR(50) PRIMARY KEY,
          SellerId ${sellerColType} NOT NULL,
          SellerName NVARCHAR(255) NOT NULL,
          Status NVARCHAR(20) NOT NULL DEFAULT 'DRAFT'
            CONSTRAINT CK_SaleCostMarginRules_Status CHECK (Status IN ('DRAFT', 'SUBMITTED')),
          PurchaseSavedAt DATETIME2 NULL,
          SaleSavedAt DATETIME2 NULL,
          SubmittedAt DATETIME2 NULL,
          CreatedBy ${userColType} NULL,
          UpdatedBy ${userColType} NULL,
          CreatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
          UpdatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate()${sellerFk}
        );
      `);
      console.log('  + created SaleCostMarginRules');
    } else {
      console.log('  - skip SaleCostMarginRules (exists)');
    }

    for (const [name, ddl] of [
      ['IX_SaleCostMarginRules_Seller', 'CREATE INDEX IX_SaleCostMarginRules_Seller ON dbo.SaleCostMarginRules(SellerId)'],
      ['IX_SaleCostMarginRules_Status', 'CREATE INDEX IX_SaleCostMarginRules_Status ON dbo.SaleCostMarginRules(Status)'],
      ['IX_SaleCostMarginRules_UpdatedAt', 'CREATE INDEX IX_SaleCostMarginRules_UpdatedAt ON dbo.SaleCostMarginRules(UpdatedAt DESC)'],
    ]) {
      if (!(await indexExists(pool, name))) {
        await pool.request().query(ddl);
        console.log(`  + created index ${name}`);
      }
    }

    if (!(await tableExists(pool, 'SaleCostMarginSlabs'))) {
      await pool.request().query(`
        CREATE TABLE dbo.SaleCostMarginSlabs (
          Id VARCHAR(50) PRIMARY KEY,
          MarginRuleId VARCHAR(50) NOT NULL,
          MarginStage NVARCHAR(20) NOT NULL
            CONSTRAINT CK_SaleCostMarginSlabs_Stage CHECK (MarginStage IN ('PURCHASE', 'SALE')),
          FromPrice DECIMAL(18,2) NOT NULL
            CONSTRAINT CK_SaleCostMarginSlabs_FromNonNeg CHECK (FromPrice >= 0),
          ToPrice DECIMAL(18,2) NOT NULL,
          MetricType NVARCHAR(10) NOT NULL
            CONSTRAINT CK_SaleCostMarginSlabs_Metric CHECK (MetricType IN ('RUPEE', 'PERCENT')),
          MarginValue DECIMAL(18,4) NOT NULL
            CONSTRAINT CK_SaleCostMarginSlabs_ValueNonNeg CHECK (MarginValue >= 0),
          SortOrder INT NOT NULL DEFAULT 0,
          CreatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
          UpdatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
          CONSTRAINT CK_SaleCostMarginSlabs_Range CHECK (ToPrice >= FromPrice),
          CONSTRAINT FK_SaleCostMarginSlabs_Rule FOREIGN KEY (MarginRuleId) REFERENCES dbo.SaleCostMarginRules(Id) ON DELETE CASCADE
        );
      `);
      console.log('  + created SaleCostMarginSlabs');
    } else {
      console.log('  - skip SaleCostMarginSlabs (exists)');
    }

    if (!(await indexExists(pool, 'IX_SaleCostMarginSlabs_Rule_Stage'))) {
      await pool.request().query(
        'CREATE INDEX IX_SaleCostMarginSlabs_Rule_Stage ON dbo.SaleCostMarginSlabs(MarginRuleId, MarginStage, SortOrder)'
      );
      console.log('  + created index IX_SaleCostMarginSlabs_Rule_Stage');
    }

    return {};
  },
};
