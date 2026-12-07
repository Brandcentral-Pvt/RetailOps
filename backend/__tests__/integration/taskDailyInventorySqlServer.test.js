'use strict';

const { randomUUID } = require('node:crypto');
const sql = require('mssql');
const migration = require('../../migrations/147_daily_inventory');
const inventory = require('../../services/tasks/taskInventoryContext');

const suite = process.env.DAILY_INVENTORY_SQL_SMOKE === '1' ? describe : describe.skip;
suite('daily inventory task scope on disposable SQL Server', () => {
  jest.setTimeout(120000);
  const name = 'TaskInventory_' + randomUUID().replace(/-/g, '');
  const connection = database => new sql.ConnectionPool({
    server: '127.0.0.1', port: 1433, user: 'sa', password: process.env.PEMS_TEST_SQLSERVER_PASSWORD,
    database, options: { encrypt: false, trustServerCertificate: true },
  });
  const context = {
    row: {Id:'task1'},profile:{profileKey:'BUY_BOX_RECOVERY'},
    portfolio:[{Id:'seller1',MarketplaceSnapshot:'amazon.in'},{Id:'seller2',MarketplaceSnapshot:'amazon.in'}],
  };
  const filters = { sellerId:'seller1',asOfDate:'2026-12-02',page:1,search:'' };
  let master, pool;
  beforeAll(async () => {
    master = await connection('master').connect();
    await master.request().query('CREATE DATABASE [' + name + ']');
    pool = await connection(name).connect();
    await pool.request().query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN SYSUTCDATETIME(); END');
    await pool.request().query(`
      CREATE TABLE dbo.Sellers(Id varchar(50) PRIMARY KEY);
      CREATE TABLE dbo.Users(Id varchar(50) PRIMARY KEY);
      CREATE TABLE dbo.Permissions(Id varchar(50) PRIMARY KEY,Name varchar(150),DisplayName nvarchar(200),
        Description nvarchar(500),Category nvarchar(100),Action varchar(100),CreatedAt datetime2);
      CREATE TABLE dbo.Asins(Id varchar(50),SellerId varchar(50),AsinCode nvarchar(100),Sku nvarchar(255));
      CREATE TABLE dbo.PemsTaskCatalogItems(TaskInstanceId varchar(50),Marketplace varchar(50),SellerId varchar(50),CatalogId varchar(50),AsinCode nvarchar(100));
      INSERT dbo.Sellers VALUES('seller1'),('seller2');
      INSERT dbo.Users VALUES('manager');
      INSERT dbo.Asins VALUES('cat1','seller1','B000000001','CaseSensitiveSku'),('cat2','seller1','B000000002','OtherSku');
      INSERT dbo.PemsTaskCatalogItems VALUES('task1','amazon.in','seller1','cat1','B000000001'),
        ('task2','amazon.in','seller1','cat2','B000000002');`);
    await migration.up(pool,sql);
    await pool.request().query(`
      INSERT dbo.DailyInventorySnapshots(Id,SellerId,ReportDate,Revision,PublishedBy,BrandHash,VcHash,PreviewHash,SummaryJson)
      VALUES ('previous','seller1','2026-12-01',1,'manager','x','z','a','{}'),
        ('original','seller1','2026-12-02',1,'manager','x','z','b','{}'),
        ('selected','seller1','2026-12-02',2,'manager','x','z','c','{}'),
        ('future','seller1','2026-12-03',1,'manager','x','z','d','{}'),
        ('foreign','seller2','2026-12-02',1,'manager','x','z','e','{}');
      INSERT dbo.DailyInventoryRows(SnapshotId,RowNumber,Asin,Sku,BrandQuantity,VcQuantity,MatchStatus,RowJson) VALUES
        ('selected',1,'B000000001','CaseSensitiveSku',0,NULL,'BRAND_ONLY','{}'),
        ('selected',2,'B000000001','casesensitivesku',12,12,'MATCHED','{}'),
        ('selected',3,'B000000002','OtherSku',42,42,'MATCHED','{}'),
        ('original',1,'B000000001','CaseSensitiveSku',2,2,'MATCHED','{}'),
        ('foreign',1,'B000000001','CaseSensitiveSku',4,4,'MATCHED','{}');`);
  });
  afterAll(async () => {
    await pool?.close();
    if (master) {
      await master.request().query("IF DB_ID('" + name + "') IS NOT NULL BEGIN ALTER DATABASE [" + name + '] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [' + name + ']; END');
      await master.close();
    }
  });
  test('limits latest as-of quantities to the bound marketplace, task, seller, ASIN and case-sensitive SKU', async () => {
    const result = await inventory.read(pool,sql,context,filters);
    expect(result.snapshot).toMatchObject({reportDate:'2026-12-02',revision:2});
    expect(result.summary).toMatchObject({totalRows:1,oneSourceRows:1,identityConflicts:0,taskItemsOnly:true});
    expect(result.rows).toEqual([{rowNumber:1,asin:'B000000001',sku:'CaseSensitiveSku',brandQuantity:0,vcQuantity:null,matchStatus:'BRAND_ONLY'}]);
  });
  test('never expands an empty item scope or silently includes wildcard matches', async () => {
    const foreignSeller = await inventory.read(pool,sql,context,{...filters,sellerId:'seller2'});
    expect(foreignSeller.rows).toEqual([]);
    expect(foreignSeller.summary.totalRows).toBe(0);
    const wildcard = await inventory.read(pool,sql,context,{...filters,search:'%'});
    expect(wildcard.rows).toEqual([]);
    const missing = await inventory.read(pool,sql,context,{...filters,asOfDate:'2025-12-02'});
    expect(missing.snapshot).toBeNull();
    expect(missing.rows).toEqual([]);
  });
});
