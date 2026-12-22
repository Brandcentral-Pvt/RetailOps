'use strict';

/**
 * 169 — Ensure optional MasterSkus / VendorCodes columns exist on existing DBs.
 *
 * Strictly additive: migration 164 gained DefaultMarketplace, Description and
 * IsActive on MasterSkus and Description on VendorCodes after some databases
 * had already applied it. Migrate tracks applied files by name, so those DBs
 * need an additive follow-up migration.
 */

const { tableExists, columnExists } = require('./_helpers');

async function addIfMissing(pool, table, column, ddl) {
  if (!(await tableExists(pool, table))) {
    console.log(`  - skip ${table}.${column} (table missing)`);
    return;
  }
  if (await columnExists(pool, table, column)) {
    console.log(`  - skip ${table}.${column} (exists)`);
    return;
  }
  await pool.request().query(`ALTER TABLE dbo.${table} ADD ${column} ${ddl};`);
  console.log(`  + added ${table}.${column}`);
}

module.exports = {
  up: async (pool) => {
    await addIfMissing(pool, 'MasterSkus', 'DefaultMarketplace', 'NVARCHAR(100) NULL');
    await addIfMissing(pool, 'MasterSkus', 'Description', 'NVARCHAR(MAX) NULL');
    await addIfMissing(
      pool,
      'MasterSkus',
      'IsActive',
      'BIT NOT NULL CONSTRAINT DF_MasterSkus_IsActive DEFAULT (1) WITH VALUES'
    );
    await addIfMissing(pool, 'VendorCodes', 'Description', 'NVARCHAR(MAX) NULL');
    return {};
  },
};
