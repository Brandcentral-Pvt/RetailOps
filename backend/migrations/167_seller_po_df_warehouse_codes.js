'use strict';

/**
 * 167 — Add PO/DF/warehouse codes to Sellers.
 *
 * Sellers can carry the vendor/warehouse identifiers used by the Sale Cost
 * Margin module (PO code, DF code, warehouse code). Nullable and additive so
 * existing rows and seller flows are unchanged.
 */

const { columnExists, addColumn } = require('./_helpers');

const COLUMNS = [
  ['PoCode', "NVARCHAR(100) NULL"],
  ['DfCode', "NVARCHAR(100) NULL"],
  ['WarehouseCode', "NVARCHAR(255) NULL"],
];

module.exports = {
  up: async (pool) => {
    for (const [name, ddl] of COLUMNS) {
      if (await columnExists(pool, 'Sellers', name)) {
        console.log(`  - skip Sellers.${name} (exists)`);
        continue;
      }
      await addColumn(pool, 'Sellers', name, ddl);
      console.log(`  + added Sellers.${name}`);
    }
  },
};
