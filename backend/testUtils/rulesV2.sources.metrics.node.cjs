'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const gms = require('../services/rulesV2/sources/gms');
const ads = require('../services/rulesV2/sources/ads');

test('GMS and Ads expose rule fields from their own protected report sources', () => {
  for (const [source, capability, prefix] of [
    [gms, 'gms_tracker_view', 'gms'], [ads, 'adsreport_view', 'ads']
  ]) {
    assert.deepEqual(source.capabilities, [capability]);
    assert.equal(source.temporal, 'window');
    for (const [field, definition] of Object.entries(source.fields)) {
      assert.ok(field.startsWith(prefix));
      assert.ok(definition.label);
      assert.ok(source.query.includes('[' + field + ']'), field + ' must exist in the reader');
    }
    assert.equal(source.fields[prefix + 'LatestDate'].type, 'text');
    assert.equal(source.fields[prefix + 'ObservedDays'].type, 'number');
  }
});

test('SQL Server report windows isolate sellers, reject partial data and preserve real zeroes', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 120000
}, async () => {
  const sql = require('mssql');
  const config = {
    server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    options: { trustServerCertificate: true, encrypt: false }
  };
  let pool;
  for (let attempt = 0; attempt < 40; attempt++) {
    const candidate = new sql.ConnectionPool(config);
    try {
      pool = await candidate.connect();
      break;
    } catch {
      await candidate.close().catch(() => {});
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  assert.ok(pool, 'SQL Server must be ready');
  const tx = new sql.Transaction(pool);
  try {
    await tx.begin();
    await tx.request().batch(`
      CREATE TABLE #eligible(catalogId varchar(30), sellerId varchar(50), asin varchar(20));
      CREATE TABLE #catalog(AsinCode varchar(20), SellerId varchar(50));
      CREATE TABLE #gms([Date] datetime2, Asin varchar(20), SellerId varchar(50), StoreCode varchar(20),
        OrderedRevenue decimal(18,2), OrderedUnits int, ShippedRevenue decimal(18,2),
        ShippedCOGS decimal(18,2), ShippedUnits int, CustomerReturns int);
      CREATE TABLE #ads([Date] date, Asin varchar(10), SellerId varchar(50), ReportType varchar(20),
        Marketplace nvarchar(50), Currency char(3), AdSpend decimal(28,10), AdSales decimal(28,10),
        TotalSales decimal(28,10), Orders bigint, Conversions bigint, Clicks bigint, Impressions bigint);

      INSERT #eligible VALUES ('A1','S1','B000000001'),('A2','S1',' b000000001 '),
        ('SHARED','S1','B000000002'),('PARTIAL','S1','B000000003'),('DUP','S1','B000000004'),
        ('STALE','S1','B000000005'),('MISSING','S1','B000000006');
      INSERT #catalog SELECT asin, sellerId FROM #eligible;
      INSERT #catalog VALUES (' b000000002 ', 'OTHER');

      INSERT #gms([Date],Asin,SellerId,StoreCode,OrderedRevenue,OrderedUnits) VALUES
        ('2024-02-27','B000000001','S1','IN',10,0),('2024-02-28','B000000001','S1','IN',10,0),
        ('2024-02-29','B000000001',NULL,'amazon.in',0,2),('2024-03-01T23:59:00','B000000001','S1','IN',40,1),
        ('2024-03-01','B000000001','OTHER','IN',200,2),('2024-03-01','B000000001','S1','US',200,2),
        ('2024-02-29','B000000002',NULL,'IN',111,2),('2024-03-01','B000000002','S1','IN',27,2),
        ('2024-02-29','B000000003','S1','IN',NULL,0),('2024-03-01','B000000003','S1','IN',0,0),
        ('2024-02-29','B000000004','S1','IN',10,1),('2024-02-29','B000000004','S1','IN',10,1),
        ('2024-03-01','B000000004','S1','IN',10,1),
        ('2024-02-27','B000000005','S1','IN',15,3),('2024-02-28','B000000005','S1','IN',15,3),
        ('2024-03-02','B000000005','S1','IN',999,99);

      INSERT #ads([Date],Asin,SellerId,ReportType,Marketplace,Currency,AdSpend,AdSales,TotalSales,Clicks,Impressions) VALUES
        ('2024-02-27','B000000001','S1','daily','amazon.in','INR',0,1,1,0,100),
        ('2024-02-28','B000000001','S1','daily','amazon.in','INR',0,1,1,0,100),
        ('2024-02-29','B000000001','S1','daily','amazon.in','INR',2,2,2,2,4),
        ('2024-03-01','B000000001','S1','daily','amazon.in','INR',3,8,18,4,20),
        ('2024-03-01','B000000001','OTHER','daily','amazon.in','INR',100,200,300,10,50),
        ('2024-03-01','B000000001','S1','daily','amazon.com','INR',100,200,300,10,50),
        ('2024-03-01','B000000001','S1','daily','amazon.in','USD',100,200,300,10,50),
        ('2024-03-01','B000000001','S1','monthly','amazon.in','INR',100,200,300,10,50),
        ('2024-02-29','B000000003','S1','daily','amazon.in','INR',NULL,0,NULL,0,0),
        ('2024-03-01','B000000003','S1','daily','amazon.in','INR',0,0,NULL,0,0),
        ('2024-02-29','B000000004','S1','daily','amazon.in','INR',0,10000000000.0000000001,1,0,0),
        ('2024-03-01','B000000004','S1','daily','amazon.in','INR',0,0,1,0,0);
    `);
    async function run(source) {
      const statement = source.query.replaceAll('dbo.Asins', '#catalog')
        .replaceAll('dbo.GmsDailyPerformance', '#gms').replaceAll('dbo.AdsProductDailyFacts', '#ads');
      const request = tx.request();
      const dates = { startDate: '2024-02-29', endDate: '2024-03-01',
        previousStartDate: '2024-02-27', previousEndDate: '2024-02-28' };
      for (const [name, day] of Object.entries(dates)) request.input(name, sql.Date, day);
      const { recordset } = await request.query(';WITH eligible AS (SELECT * FROM #eligible) ' + statement);
      const rows = new Map(recordset.map(row => [row.catalogId, row]));
      assert.equal(rows.size, recordset.length, 'each catalog item gets at most one aggregate');
      return rows;
    }

    const sales = await run(gms);
    for (const id of ['A1','A2']) {
      const row = sales.get(id);
      assert.equal(row.gmsOrderedRevenue, 40);
      assert.equal(row.gmsOrderedRevenuePrevious, 20);
      assert.equal(row.gmsOrderedRevenueChangePct, 100);
      assert.equal(row.gmsOrderedUnitsPrevious, 0);
      assert.equal(row.gmsOrderedUnitsChangePct, null);
      assert.equal(row.gmsLatestDate, '2024-03-01');
    }
    assert.equal(sales.get('SHARED').gmsObservedDays, 1);
    assert.equal(sales.get('SHARED').gmsOrderedRevenue, null);
    assert.equal(sales.get('PARTIAL').gmsOrderedRevenue, null);
    assert.equal(sales.get('PARTIAL').gmsOrderedUnits, 0);
    assert.equal(sales.get('DUP').gmsOrderedUnits, null);
    assert.equal(sales.get('STALE').gmsOrderedRevenue, null);
    assert.equal(sales.get('STALE').gmsOrderedRevenuePrevious, 30);
    assert.equal(sales.has('MISSING'), false);

    const advertising = await run(ads);
    for (const id of ['A1','A2']) {
      const row = advertising.get(id);
      assert.equal(row.adsSpend, 5);
      assert.equal(row.adsSpendChangePct, null);
      assert.equal(row.adsAcosPct, 50);
      assert.equal(row.adsTacosPct, 25);
      assert.equal(row.adsRoas, 2);
      assert.equal(row.adsCtrPct, 25);
      assert.equal(row.adsSalesChangePct, 400);
    }
    assert.equal(advertising.get('PARTIAL').adsAcosPct, null);
    assert.equal(advertising.get('PARTIAL').adsSales, 0);
    assert.equal(advertising.get('PARTIAL').adsSpend, null);
    assert.equal(advertising.get('PARTIAL').adsCtrPct, null);
    assert.equal(advertising.get('DUP').adsSales, null, 'precision loss cannot silently change a comparison');
    assert.equal(advertising.has('MISSING'), false);

    // Exercise the actual combined portfolio evaluator and both production
    // report adapters on the same disposable SQL Server transaction.
    await tx.request().batch(`
      CREATE TABLE #comboCatalog(Id varchar(30),SellerId varchar(50),AsinCode varchar(20),Sku varchar(50),
        StockLevel int,Marketplace varchar(40),Status varchar(20),SellerPauseOwned bit);
      CREATE TABLE #comboSellers(Id varchar(50),Name nvarchar(100),Marketplace varchar(40),IsActive bit);
      INSERT #comboSellers VALUES('S1','Selected seller','amazon.in',1),('OTHER','Other seller','amazon.in',1);
      INSERT #comboCatalog SELECT catalogId,sellerId,asin,catalogId,CASE WHEN catalogId='A2' THEN 5 ELSE 0 END,'amazon.in','Active',0 FROM #eligible;
      INSERT #comboCatalog VALUES('OUTSIDE','OTHER','B000000002','OUTSIDE',0,'amazon.in','Active',0);
    `);
    const scopedTx={request(){
      const request=tx.request();
      return {
        input(...args){request.input(...args);return this;},
        query(statement){return request.query(statement.replaceAll('dbo.Asins','#comboCatalog')
          .replaceAll('dbo.Sellers','#comboSellers').replaceAll('dbo.GmsDailyPerformance','#gms')
          .replaceAll('dbo.AdsProductDailyFacts','#ads'));}
      };
    }};
    const {normalize}=require('../services/rulesV2/contract');
    const {preview,evaluateRun}=require('../services/rulesV2/catalog');
    for(const [source,field] of [['CATALOG_GMS','gmsOrderedUnits'],['CATALOG_ADS','adsSpend']]){
      const config=normalize({name:'Stock and performance',source,sellerIds:['S1'],action:'REPORT',
        window:{days:2,endDate:'2024-03-01'},condition:{mode:'ALL',children:[
          {field:'stock',operator:'eq',value:0},{field,operator:'gt',value:0}]}});
      const now=Date.parse('2024-03-02T12:00:00Z');
      const outcome=await evaluateRun(scopedTx,sql,config,now);
      const sample=await preview(scopedTx,sql,config,now,undefined,'full');
      assert.equal(outcome.evaluated,7);
      assert.equal(outcome.matched,1);
      assert.equal(outcome.items.find(row=>row.catalogId==='A1').verdict,'MATCHED');
      assert.equal(outcome.items.find(row=>row.catalogId==='A2').verdict,'UNMATCHED');
      assert.equal(outcome.items.find(row=>row.catalogId==='MISSING').verdict,'UNKNOWN');
      assert.ok(outcome.items.every(row=>row.sellerId==='S1'));
      assert.deepEqual(sample.sample.map(row=>row.catalogId),['A1']);
      for(const key of ['evaluated','matched','unmatched','unknown'])assert.equal(sample[key],outcome[key]);
    }
  } finally {
    try { await tx.rollback(); } finally { await pool.close(); }
  }
});
