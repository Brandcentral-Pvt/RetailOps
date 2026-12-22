'use strict';

/**
 * 170 — Global GST Tax Configuration Slabs (strictly additive).
 *
 * Stores price-range -> GST % slabs applied to the post-margin amount
 * when computing live Purchase / Sale amounts in Complete Mapped View.
 * Overlapping ranges are disallowed across active slabs.
 *
 * Does NOT alter or delete any existing tables or rows.
 */

const { tableExists, indexExists, columnTypeDdl } = require('./_helpers');

module.exports = {
  up: async (pool) => {
    if (!(await tableExists(pool, 'SaleCostTaxSlabs'))) {
      const userIdType = (await columnTypeDdl(pool, 'Users', 'Id')) || 'VARCHAR(100)';
      await pool.request().query(`
        CREATE TABLE dbo.SaleCostTaxSlabs (
          Id VARCHAR(50) PRIMARY KEY,
          Name NVARCHAR(120) NULL,
          FromPrice DECIMAL(18,2) NOT NULL
            CONSTRAINT CK_SaleCostTaxSlabs_FromNonNeg CHECK (FromPrice >= 0),
          ToPrice DECIMAL(18,2) NOT NULL,
          TaxPct DECIMAL(8,4) NOT NULL
            CONSTRAINT CK_SaleCostTaxSlabs_PctRange CHECK (TaxPct >= 0 AND TaxPct <= 100),
          IsActive BIT NOT NULL DEFAULT 1,
          Notes NVARCHAR(MAX) NULL,
          CreatedBy ${userIdType} NULL,
          UpdatedBy ${userIdType} NULL,
          CreatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
          UpdatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
          CONSTRAINT CK_SaleCostTaxSlabs_Range CHECK (ToPrice >= FromPrice)
        );
      `);
      console.log('  + created SaleCostTaxSlabs');
    } else {
      console.log('  - skip SaleCostTaxSlabs (exists)');
    }

    if (!(await indexExists(pool, 'IX_SaleCostTaxSlabs_Active_Range'))) {
      await pool.request().query(
        'CREATE INDEX IX_SaleCostTaxSlabs_Active_Range ON dbo.SaleCostTaxSlabs(IsActive, FromPrice, ToPrice)'
      );
      console.log('  + created index IX_SaleCostTaxSlabs_Active_Range');
    }

    return {};
  },
};
