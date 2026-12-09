'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const pricing = require('../services/rulesV2/sources/pricing');

test('accounting rules expose integer paise and the reviewed currency, tax and unit basis', () => {
  assert.equal(pricing.key, 'ACCOUNTING_PRICING');
  assert.equal(pricing.temporal, 'snapshot');
  assert.deepEqual(pricing.capabilities, ['tasks_view', 'tasks_manage']);
  assert.equal(pricing.fields.approvedPaise.type, 'number');
  assert.deepEqual(pricing.fields.currency.values, ['INR']);
  assert.deepEqual(pricing.fields.taxBasis.values, ['INCLUSIVE', 'EXCLUSIVE']);
  assert.deepEqual(pricing.fields.unitBasis.values, ['EACH', 'PACK']);
});

test('SQL picks an effective in-scope price available by the India cutoff', {
  skip: process.env.ADS_SQL_SMOKE !== '1',
  timeout: 120000,
}, async () => {
  const sql = require('mssql');
  const pool = new sql.ConnectionPool({
    server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    options: { trustServerCertificate: true, encrypt: false },
  });
  try {
    await pool.connect();
    // Run the adapter SQL against connection-local fixtures in a single batch.
    const adapter = pricing.query
      .replace('dbo.PemsR7AspPolicies', '#policies')
      .replace('dbo.PemsR7ApprovedBaselines', '#prices');
    const result = await pool.request()
      .input('asOfDate', sql.Date, new Date('2020-01-10T00:00:00Z'))
      .input('maxAgeDays', sql.Int, 2)
      .input('baselineVersionId', sql.VarChar(50), 'p1')
      .query(`
        SET NOCOUNT ON;
        CREATE TABLE #policies (VersionId varchar(50), ConfigJson nvarchar(max));
        INSERT #policies VALUES
          ('p1','{"baselineSource":"ACCOUNTING_CENTRAL","currency":"INR","taxBasis":"INCLUSIVE","unitBasis":"EACH"}'),
          ('p2','{"baselineSource":"ACCOUNTING_CENTRAL","currency":"INR","taxBasis":"INCLUSIVE","unitBasis":"EACH"}');
        CREATE TABLE #prices (
          Id int IDENTITY(1,1) PRIMARY KEY,
          VersionId varchar(50), SellerId varchar(50), CatalogId varchar(50), AsinCode nvarchar(100),
          Marketplace varchar(50), EffectiveAtUtc datetime2, CreatedAtUtc datetime2,
          ApprovedPaise bigint, Currency varchar(3), TaxBasis varchar(12), UnitBasis varchar(8),
          ApprovedVersion nvarchar(100)
        );
        INSERT #prices VALUES
          ('p1','s1','c1','A','amazon.in','2020-01-08','2020-01-08',100,'INR','INCLUSIVE','EACH','old'),
          ('p1','s1','c1','A','amazon.in','2020-01-10T18:29:59.999','2020-01-10T18:29:59.999',0,'INR','INCLUSIVE','EACH','approved'),
          ('p1','s1','c1','A','amazon.in','2020-01-10T18:30:00','2020-01-10',222,'INR','INCLUSIVE','EACH','future'),
          ('p1','s1','c1','A','amazon.in','2020-01-10T18:29:59.9999','2020-01-10T18:30:00',333,'INR','INCLUSIVE','EACH','imported later'),
          ('p1','s2','c1','A','amazon.in','2020-01-10T18:29:59.9999','2020-01-10',444,'INR','INCLUSIVE','EACH','other seller'),
          ('p1','s1','c1','X','amazon.in','2020-01-10T18:29:59.9999','2020-01-10',555,'INR','INCLUSIVE','EACH','other asin'),
          ('p1','s1','c1','A','amazon.com','2020-01-10T18:29:59.9999','2020-01-10',666,'INR','INCLUSIVE','EACH','other market'),
          ('p2','s1','c1','A','amazon.in','2020-01-10T18:29:59.9999','2020-01-10',777,'INR','INCLUSIVE','EACH','other policy'),
          ('p1','s1','c2','B','amazon.in','2020-01-07T18:29:59.999','2020-01-07',888,'INR','INCLUSIVE','EACH','expired'),
          ('p1','s1','c3','C','amazon.in','2020-01-07T18:30:00','2020-01-07',999999999999,'INR','INCLUSIVE','EACH','inclusive boundary'),
          ('p1','s1','c4','D','amazon.in','2020-01-09','2020-01-09',400,'INR','INCLUSIVE','EACH','earlier'),
          ('p1','s1','c4','D','amazon.in','2020-01-10','2020-01-10',450,'INR','EXCLUSIVE','EACH','basis mismatch');
        ;WITH eligible AS (
          SELECT * FROM (VALUES ('c1','s1','A'), ('c2','s1','B'), ('c3','s1','C'),
                                ('c4','s1','D'), ('c5','s1','E')) e(catalogId,sellerId,asin)
        ) ${adapter} ORDER BY e.catalogId;
      `);
    assert.deepEqual(result.recordset.map(row => [row.catalogId, row.approvedPaise, row.approvedVersion]), [
      ['c1', 0, 'approved'], ['c3', 999999999999, 'inclusive boundary'],
    ]);
    assert.deepEqual(result.recordset.map(row=>row.approvedBaselineId),[2,10]);
    assert.equal(result.recordset[0].effectiveOn, '2020-01-10');
    assert.equal(result.recordset[1].effectiveOn, '2020-01-08');
    assert.equal(result.recordset[1].importedOn, '2020-01-07');
  } finally {
    await pool.close();
  }
});
