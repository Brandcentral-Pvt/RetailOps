'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { assess, compare } = require('../services/rulesV2/legacyMapping');

test('RS08 compares the SQL prefilter plus JavaScript matcher against complete, locked canonical catalog identities', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 120000,
}, async () => {
  const sql = require('mssql');
  const database = 'RulesCompare_' + randomUUID().replaceAll('-', '');
  const cfg = { server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    options: { trustServerCertificate: true, encrypt: false } };
  const action = { actionType: 'create_task' };
  const branch = conditions => ({ isActive: true, action, conditions });
  const legacy = (...rules) => ({ Name: 'Inventory exception', SellerId: 's1', Type: 'ASIN', Rules: JSON.stringify(rules) });
  const stock = { attribute: 'stockLevel', operator: '=', value: '0' };
  let admin, pool;
  try {
    admin = await new sql.ConnectionPool(cfg).connect();
    await admin.request().query('CREATE DATABASE [' + database + '] COLLATE SQL_Latin1_General_CP1_CI_AS');
    pool = await new sql.ConnectionPool({ ...cfg, database }).connect();
    await pool.request().query(`
      CREATE TABLE dbo.Sellers (Id varchar(50) PRIMARY KEY, Name nvarchar(80), Marketplace varchar(50), IsActive bit);
      CREATE TABLE dbo.Asins (Id varchar(50) COLLATE Latin1_General_100_BIN2 PRIMARY KEY,
        SellerId varchar(50), AsinCode nvarchar(30), Sku varchar(50), Status varchar(20), SellerPauseOwned bit,
        Marketplace varchar(50), StockLevel int NULL, Brand nvarchar(80), Rating decimal(8,2));
      INSERT dbo.Sellers VALUES ('s1','Delhi','amazon.in',1),('s2','Pune','amazon.in',1);
      INSERT dbo.Asins VALUES
        ('cat-1','s1','B000000001','sku-1','Active',0,NULL,0,'Other',0),
        ('cat-2','s1','B000000001','sku-2','Active',0,NULL,NULL,'Needle',0),
        ('cat-3','s1','B000000003','sku-3','Active',0,NULL,4,'Other',0),
        ('cat-4','s2','B000000001','sku-4','Active',0,NULL,0,'Other',0);`);
    async function check(row) {
      const mapping = assess(row, { templateVersionId: 'reviewed-v1' });
      assert.equal(mapping.status, 'READY');
      const tx = new sql.Transaction(pool);
      await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try { return await compare(tx, sql, row, mapping.config); }
      finally { await tx.rollback(); }
    }

    const simple = legacy(branch([stock]));
    const same = await check(simple);
    assert.equal(same.equal, true);
    assert.deepEqual([same.legacyEligible, same.legacyEvaluated, same.legacyMatched,
      same.v2Evaluated, same.v2Matched, same.v2Unknown], [3, 1, 1, 3, 1, 1]);
    // The second branch passes the SQL prefilter due to SQL operator precedence.
    // The first JS branch then treats the NULL stock as zero. The canonical
    // evaluator keeps that product unknown. The ASIN also belongs to another SKU.
    const mixed = await check(legacy(branch([stock]), branch([
      { attribute: 'brand', operator: '=', value: 'Needle' }, { attribute: 'stockLevel', operator: '>', value: '50', logicalOp: 'OR' },
      { attribute: 'rating', operator: '>', value: '3', logicalOp: 'AND' },
    ])));
    assert.equal(mixed.equal, false);
    assert.equal(mixed.legacyOnly, 1);
    assert.deepEqual(mixed.differences, [{ kind: 'MATCH_ONLY_LEGACY', catalogId: 'cat-2', sellerId: 's1', asin: 'B000000001' }]);
    // Even a nonmatching legacy Error row makes the old eligibility scope broader.
    await pool.request().query("UPDATE dbo.Asins SET Status = 'Error' WHERE Id = 'cat-3'");
    const broader = await check(simple);
    assert.equal(broader.equal, false);
    assert.equal(broader.legacyOnly + broader.v2Only, 0);
    assert.equal(broader.scopeOnlyLegacy, 1);
    assert.equal(broader.differences[0].catalogId, 'cat-3');
  } finally {
    if (pool) await pool.close();
    if (admin) {
      try { await admin.request().query('IF DB_ID(\'' + database + '\') IS NOT NULL DROP DATABASE [' + database + ']'); }
      finally { await admin.close(); }
    }
  }
});
