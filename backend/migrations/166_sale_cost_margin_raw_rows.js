'use strict';

/**
 * 166 — Keep the full source row for Sale Cost and PO/DF Cost imports.
 *
 * RawRow stores every cell of the uploaded sheet row as JSON
 * ({ "<header>": <value> }), so columns the module does not map yet are not
 * lost on import.
 */

const { columnExists } = require('./_helpers');

module.exports = {
  up: async (pool) => {
    for (const table of ['SaleCostData', 'PoDfCostData']) {
      if (await columnExists(pool, table, 'RawRow')) {
        console.log(`  - skip ${table}.RawRow (exists)`);
        continue;
      }
      await pool.request().query(`ALTER TABLE dbo.${table} ADD RawRow NVARCHAR(MAX) NULL`);
      console.log(`  + added ${table}.RawRow`);
    }
    return {};
  },
};
