'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const inventory = require('../services/rulesV2/sources/inventory');
const quality = require('../services/rulesV2/sources/listingQuality');

// The same quality rows exercise the query locally and on the SQL Server CI job.
const qualityFixture = `
  CREATE TABLE QualityFixture (
    Id varchar(20), SellerId varchar(20), LQS decimal(5,2), LQSGrade varchar(2),
    TitleScore int, BulletScore int, ImageScore int, DescriptionScore int
  );
  INSERT INTO QualityFixture VALUES
    ('good', 's', 70, 'B', 100, 100, 60, 0),
    ('low', 's', 6, 'D', 20, 0, 0, 0),
    ('half', 's', 70, 'B', 100, 100, 50, 10),
    ('rounded-down', 's', 69, 'C', 100, 100, 50, 10),
    ('legacy', 's', 7, 'B', 0, 0, 0, 0),
    ('zero', 's', 0, 'D', 0, 0, 0, 0),
    ('partial', 's', 70, 'B', NULL, 100, 60, 0),
    ('wrong-grade', 's', 70, 'A', 100, 100, 60, 0),
    ('wrong-score', 's', 80, 'A', 100, 100, 60, 0),
    ('foreign', 'another', 70, 'B', 100, 100, 60, 0);
`;
const qualitySql = ';WITH eligible AS (SELECT Id AS catalogId, \'s\' AS sellerId FROM QualityFixture) '
  + quality.query.replace('dbo.Asins', 'QualityFixture') + ' ORDER BY e.catalogId;';
function assertQuality(rows) {
  assert.deepEqual(rows.map(r => [r.catalogId, r.qualityScore, r.qualityGrade, r.titleScore, r.descriptionScore]),
    [['good', 70, 'B', 100, 0], ['half', 70, 'B', 100, 10], ['low', 6, 'D', 20, 0]]);
}

test('stored listing quality admits genuine low scores and rejects mixed scales and incomplete analysis', () => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(qualityFixture);
    assertQuality(db.prepare(qualitySql.replace('Latin1_General_100_BIN2', 'BINARY')).all());
  } finally {
    db.close();
  }
});

test('published inventory and listing analysis use exact source evidence on SQL Server', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 120000,
}, async () => {
  const sql = require('mssql');
  const cfg = { server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    options: { trustServerCertificate: true, encrypt: false } };
  let pool;
  for (let attempt = 0; attempt < 40; attempt++) {
    const candidate = new sql.ConnectionPool(cfg);
    try {
      pool = await candidate.connect();
      break;
    } catch {
      await candidate.close().catch(() => {});
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  assert.ok(pool, 'SQL Server must be reachable for the SQL regression job');
  try {
    const query = inventory.query.replaceAll('dbo.DailyInventorySnapshots', '#Publications')
      .replaceAll('dbo.DailyInventoryRows', '#InventoryRows');
    const result = await pool.request().query(`
      DECLARE @asOfDate date='2025-05-02', @maxAgeDays int=1;
      CREATE TABLE #Publications (Id int, SellerId varchar(20), ReportDate date, Revision int, PublishedAtUtc datetime2);
      INSERT #Publications VALUES
        (1,'s','2025-05-01',1,'2025-05-01T09:00:00'),
        (2,'s','2025-05-02',1,'2025-05-02T04:00:00'),
        (3,'s','2025-05-02',2,'2025-05-02T18:29:59'),
        (4,'s','2025-05-02',3,'2025-05-02T18:30:00'),
        (5,'s','2025-05-03',1,'2025-05-02T10:00:00'),
        (6,'foreign','2025-05-02',1,'2025-05-02T10:00:00'),
        (7,'stale','2025-04-30',1,'2025-05-01T10:00:00'),
        (8,'edge','2025-05-01',1,'2025-05-01T10:00:00');
      CREATE TABLE #InventoryRows (SnapshotId int, Asin nvarchar(20), Sku nvarchar(20),
        MatchStatus varchar(24), BrandQuantity int, VcQuantity int);
      INSERT #InventoryRows VALUES
        (1,'B000000001','old','MATCHED',8,8),(2,'B000000001','Abc','MATCHED',2,2),
        (3,'B000000001','Abc','BRAND_ONLY',0,NULL),(3,'B000000001','two','VC_ONLY',NULL,5),
        (3,'B000000002','conflict','IDENTITY_CONFLICT',4,5),(3,'B000000003','dup','MATCHED',1,1),
        (3,'B000000004','badrow','MATCHED',1,1),(3,'B000000004','badrow','MATCHED',7,7),
        (4,'B000000001','Abc','MATCHED',4,4),(5,'B000000001','Abc','MATCHED',5,5),
        (6,'B000000005','outsider','MATCHED',9,9),(7,'B000000006','A','MATCHED',0,0),
        (8,'B000000007','A','MATCHED',0,0);
      ;WITH eligible (catalogId,sellerId,asin,sku) AS (
        SELECT * FROM (VALUES
          ('one','s','b000000001',' Abc '),('two','s','B000000001','two'),
          ('wrong-case','s','B000000001','abc'),('no-fallback','s','B000000001','old'),
          ('identity','s','B000000002','conflict'),('dup1','s','B000000003','dup'),
          ('dup2','s','B000000003','dup'),('badrow','s','B000000004','badrow'),
          ('foreign','s','B000000005','outsider'),('stale','stale','B000000006','A'),
          ('edge','edge','B000000007','A')
        ) AS fixture(catalogId,sellerId,asin,sku)
      ) ${query} ORDER BY i.catalogId;
      ${qualityFixture.replaceAll('QualityFixture', '#QualityFixture')}
      ${qualitySql.replaceAll('QualityFixture', '#QualityFixture')}
    `);
    assert.deepEqual(result.recordsets[0].map(r =>
      [r.catalogId, r.reportRevision, r.reportAgeDays, r.matchStatus, r.brandQuantity, r.vcQuantity]), [
      ['edge', 1, 1, 'MATCHED', 0, 0], ['identity', 2, 0, 'IDENTITY_CONFLICT', null, null],
      ['one', 2, 0, 'BRAND_ONLY', 0, null], ['two', 2, 0, 'VC_ONLY', null, 5],
    ]);
    assertQuality(result.recordsets[1]);
  } finally {
    await pool.close();
  }
});
