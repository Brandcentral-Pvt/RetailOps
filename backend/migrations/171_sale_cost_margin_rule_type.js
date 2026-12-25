'use strict';

/**
 * 171 — Add RuleType ('MANUAL' | 'TP') to dbo.SaleCostMarginRules (strictly additive).
 *
 * MANUAL: Seller uses manually configured price-range slabs (PURCHASE / SALE).
 * TP    : Transfer-price / sheet-derived mode — no manual slabs; Complete Mapped View
 *         automatically derives PurchaseMarginPct and SaleMarginPct from the uploaded
 *         cost sheet for ASINs linked to this seller.
 *
 * Existing rows default to 'MANUAL'. Does NOT alter or delete any existing rows.
 */

const { tableExists, columnExists } = require('./_helpers');

module.exports = {
  up: async (pool) => {
    if (!(await tableExists(pool, 'SaleCostMarginRules'))) {
      console.log('  - skip SaleCostMarginRules.RuleType (table missing)');
      return {};
    }

    if (!(await columnExists(pool, 'SaleCostMarginRules', 'RuleType'))) {
      await pool.request().query(`
        ALTER TABLE dbo.SaleCostMarginRules
        ADD RuleType NVARCHAR(20) NOT NULL
          CONSTRAINT DF_SaleCostMarginRules_RuleType DEFAULT ('MANUAL') WITH VALUES;
      `);
      console.log('  + added SaleCostMarginRules.RuleType');
    } else {
      console.log('  - skip SaleCostMarginRules.RuleType (exists)');
    }

    const ck = await pool.request().query(`
      SELECT 1 AS found FROM sys.check_constraints
      WHERE name = 'CK_SaleCostMarginRules_RuleType'
        AND parent_object_id = OBJECT_ID('dbo.SaleCostMarginRules')
    `);
    if (ck.recordset.length === 0) {
      await pool.request().query(`
        ALTER TABLE dbo.SaleCostMarginRules
        ADD CONSTRAINT CK_SaleCostMarginRules_RuleType CHECK (RuleType IN ('MANUAL', 'TP'));
      `);
      console.log('  + added constraint CK_SaleCostMarginRules_RuleType');
    }

    return {};
  },
};
