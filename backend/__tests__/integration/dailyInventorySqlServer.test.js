'use strict';

const { randomUUID } = require('node:crypto');
const sql = require('mssql');
let mockPool;
jest.mock('../../database/db',()=>({sql:require('mssql'),getPool:async()=>mockPool}));
jest.mock('../../config/env',()=>({jwt:{secret:'daily-inventory-test-key'}}));

const migration=require('../../migrations/147_daily_inventory');
const inventory=require('../../services/inventory/dailyInventoryService');
const suite=process.env.DAILY_INVENTORY_SQL_SMOKE==='1'?describe:describe.skip;
jest.setTimeout(180000);

async function connect(database) {
  const config={server:'127.0.0.1',port:1433,user:'sa',password:process.env.PEMS_TEST_SQLSERVER_PASSWORD,
    database,connectionTimeout:3500,requestTimeout:60000,options:{encrypt:false,trustServerCertificate:true},pool:{max:10,min:0}};
  for(let attempt=0; ; attempt++) {
    const pool=new sql.ConnectionPool(config);
    try { await pool.connect(); return pool; }
    catch(err){ await pool.close().catch(()=>{}); if(attempt>=35)throw err; await new Promise(done=>setTimeout(done,700)); }
  }
}

const reportDate='2025-10-29';
const source=quantity=>({
  brandCentral:Buffer.from('SKU,model no,old_quantity\nSKU-A,B000000001,'+quantity+'\n'),
  vendorCentral:Buffer.from('SKU,ASIN,Warehouse,Available Units\nSKU-A,B000000001,DEL1,4\nSKU-A,B000000001,BOM1,2\n')
});
const request={sellerId:'s1',reportDate};
const confirmation=preview=>({...request,expectedRevision:preview.expectedRevision,previewHash:preview.previewHash});

suite('central daily inventory on real SQL Server',()=>{
  let master,database,snapshotId;
  const query=text=>mockPool.request().query(text);

  beforeAll(async()=>{
    if(!process.env.PEMS_TEST_SQLSERVER_PASSWORD)throw Error('A disposable localhost SQL Server password is required.');
    master=await connect('master');
    database='DailyInventory_'+randomUUID().replaceAll('-','');
    await master.request().query('CREATE DATABASE ['+database+']');
    mockPool=await connect(database);
    await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN SYSUTCDATETIME(); END');
    await query(`
      CREATE TABLE dbo.Roles(Id varchar(50) PRIMARY KEY,Name nvarchar(50),DisplayName nvarchar(50),IsActive bit);
      CREATE TABLE dbo.Users(Id varchar(50) PRIMARY KEY,RoleId varchar(50),ExtraPermissions nvarchar(max),ExcludedPermissions nvarchar(max),
        IsActive bit,ForcePasswordReset bit,IsFirstLogin bit,SetupCompletedAt datetime2,PasswordExpiresAt datetime2);
      CREATE TABLE dbo.Permissions(Id varchar(50) PRIMARY KEY,Name varchar(100) UNIQUE,DisplayName nvarchar(120),Description nvarchar(255),Category nvarchar(100),Action nvarchar(40),CreatedAt datetime2);
      CREATE TABLE dbo.RolePermissions(RoleId varchar(50),PermissionId varchar(50),PRIMARY KEY(RoleId,PermissionId));
      CREATE TABLE dbo.UserSellers(UserId varchar(50),SellerId varchar(50),PRIMARY KEY(UserId,SellerId));
      CREATE TABLE dbo.Sellers(Id varchar(50) PRIMARY KEY,Name nvarchar(100),Marketplace nvarchar(50),IsActive bit);
      CREATE TABLE dbo.Asins(Id varchar(50) PRIMARY KEY,SellerId varchar(50),AsinCode nvarchar(30),Sku nvarchar(100));
      CREATE TABLE dbo.GmsDailyPerformance(Asin nvarchar(30),SellerId varchar(50),[Date] date,OrderedRevenue decimal(18,2),
        OrderedUnits int,ShippedRevenue decimal(18,2),CustomerReturns int);
      INSERT dbo.Roles VALUES('operator','brand_manager','Brand manager',1),('reader','brand_manager','Reader',1),('ajio','brand_manager','Scoped Ajio',1);
      INSERT dbo.Users(Id,RoleId,IsActive) VALUES('worker','operator',1),('viewer','reader',1),('other-market','ajio',1);
      INSERT dbo.Sellers VALUES('s1','Seller One','Amazon India',1),('s2','Seller Two','amazon.in',1),('s3','Ajio Seller','ajio',1);
      INSERT dbo.UserSellers VALUES('worker','s1'),('worker','s3'),('viewer','s1'),('other-market','s1');
      INSERT dbo.Permissions(Id,Name) VALUES('view','inventoryreport_view'),('sales','gms_tracker_view'),('ajio-market','marketplace_ajio');
      INSERT dbo.RolePermissions VALUES('operator','view'),('reader','view'),('ajio','view'),('ajio','ajio-market');
      INSERT dbo.Asins VALUES('catalog-1','s1','B000000001','SKU-A');
    `);
    await migration.up(mockPool,sql);
    await migration.up(mockPool,sql);
  });

  afterAll(async()=>{
    if(mockPool)await mockPool.close();
    if(master){
      try { if(database)await master.request().query('ALTER DATABASE ['+database+'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ['+database+'];'); }
      finally { await master.close(); }
    }
  });

  test('source files, sellers, roles and marketplace permissions are enforced before publication',async()=>{
    expect(await inventory.listSellers('worker')).toEqual({sellers:[{id:'s1',name:'Seller One'}],canUpload:false});
    await expect(inventory.preview('worker',request,source(14))).rejects.toHaveProperty('status',403);
    expect(await inventory.listSellers('other-market')).toEqual({sellers:[],canUpload:false});
    await expect(inventory.latest('other-market','s1',reportDate)).rejects.toHaveProperty('status',403);
    await expect(inventory.history('worker','s2')).rejects.toHaveProperty('status',403);
    await expect(inventory.latest('worker','s3',reportDate)).rejects.toHaveProperty('status',404);
    await query("INSERT dbo.RolePermissions SELECT 'operator',Id FROM dbo.Permissions WHERE Name='inventoryreport_upload';");
    await expect(inventory.preview('worker',request,{brandCentral:source(14).brandCentral})).rejects.toHaveProperty('status',400);
    expect(await inventory.latest('worker','s1',reportDate)).toEqual({snapshot:null,rows:[],summary:null});
    const prepared=await inventory.preview('worker',request,source(14));
    await query("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s1';");
    try {await expect(inventory.publish('worker',confirmation(prepared),source(14))).rejects.toHaveProperty('status',403);}
    finally {await query("INSERT dbo.UserSellers VALUES('worker','s1');");}
    await expect(inventory.publish('worker',confirmation(prepared),source(15))).rejects.toHaveProperty('status',409);
    expect((await inventory.history('worker','s1')).history).toEqual([]);
  });

  test('concurrent identical publications produce one immutable snapshot and its complete warehouse rows',async()=>{
    const files=source(14);
    const preview=await inventory.preview('worker',request,files);
    expect(preview.expectedRevision).toBe(0);
    expect(preview.summary).toMatchObject({brandRows:1,vcRows:2,brandUnits:14,vcUnits:6,differentPairs:1});
    const [one,two]=await Promise.all([inventory.publish('worker',confirmation(preview),files),inventory.publish('worker',confirmation(preview),files)]);
    expect(one.snapshot.id).toBe(two.snapshot.id);
    expect([one.replayed,two.replayed].sort()).toEqual([false,true]);
    snapshotId=one.snapshot.id;
    const result=await inventory.latest('viewer','s1',reportDate);
    expect(result.snapshot).toMatchObject({id:snapshotId,reportDate,revision:1,publishedBy:'worker'});
    expect(result.rows[0]).toMatchObject({sku:'SKU-A',asin:'B000000001',matchStatus:'QUANTITY_DIFF',brandQuantity:14,vcQuantity:6,forecast:{status:'SALES_ACCESS_REQUIRED'}});
    expect(result.rows[0].warehouses.map(w=>[w.code,w.quantity])).toEqual([['DEL1',4],['BOM1',2]]);
    expect((await inventory.latest('worker','s1','2025-10-28')).snapshot).toBeNull();
    await expect(query("UPDATE dbo.DailyInventorySnapshots SET Revision=4 WHERE SellerId='s1';")).rejects.toThrow();
    await expect(query('DELETE FROM dbo.DailyInventoryRows;')).rejects.toThrow();
  });

  test('forecast uses only the selected seller, exact catalog SKU and 28 completed days before the report',async()=>{
    await query("INSERT dbo.RolePermissions VALUES('operator','sales');");
    const empty=await inventory.latest('worker','s1',reportDate);
    expect(empty.rows[0].forecast.status).toBe('INSUFFICIENT_HISTORY');
    await query(`
      ;WITH days AS (SELECT 1 n UNION ALL SELECT n+1 FROM days WHERE n<28)
      INSERT dbo.GmsDailyPerformance(Asin,SellerId,[Date],OrderedUnits)
      SELECT 'B000000001','s1',DATEADD(day,-n,CONVERT(date,'20251029')),2 FROM days;
      INSERT dbo.GmsDailyPerformance(Asin,SellerId,[Date],OrderedUnits) VALUES
        ('B000000001','s1','20251029',999),('B000000001','s2','20251028',999),('B000000001','s1','20250930',999);
    `);
    const data=await inventory.latest('worker','s1','2025-10-30');
    expect(data.rows[0].forecast).toMatchObject({status:'READY',daysObserved:28,unitsPerDay:2,demand7d:14,
      brandDaysCover:7,vcDaysCover:3,brandStockoutDate:'2025-11-05',vcStockoutDate:'2025-11-01'});
    await query("UPDATE dbo.Asins SET Sku='WRONG' WHERE Id='catalog-1';");
    try {expect((await inventory.latest('worker','s1',reportDate)).rows[0].forecast.status).toBe('AMBIGUOUS_ITEM');}
    finally {await query("UPDATE dbo.Asins SET Sku='SKU-A' WHERE Id='catalog-1';");}
  });

  test('a correction supersedes only its day and rejects other previews of the stale base',async()=>{
    const filesA=source(11),filesB=source(22);
    const [a,b]=await Promise.all([inventory.preview('worker',request,filesA),inventory.preview('worker',request,filesB)]);
    expect(a.expectedRevision).toBe(1);expect(b.expectedRevision).toBe(1);
    const outcomes=await Promise.allSettled([inventory.publish('worker',confirmation(a),filesA),inventory.publish('worker',confirmation(b),filesB)]);
    expect(outcomes.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(outcomes.find(r=>r.status==='rejected').reason.status).toBe(409);
    const versions=await inventory.history('worker','s1');
    expect(versions.history.map(s=>s.revision)).toEqual([2,1]);
    const original=await inventory.latest('worker','s1',reportDate,'1');
    expect(original.snapshot.id).toBe(snapshotId);
    expect(original.rows[0].brandQuantity).toBe(14);
    expect((await inventory.latest('worker','s1','2025-10-30','1')).snapshot).toBeNull();
  });
  test('a rejected detail batch rolls back its header and retries can use the same preview',async()=>{
    const day={sellerId:'s1',reportDate:'2025-10-30'};
    const files=source(123);
    const preview=await inventory.preview('worker',day,files);
    const command={...day,previewHash:preview.previewHash,expectedRevision:preview.expectedRevision};
    await query(`CREATE TRIGGER dbo.TR_DailyInventoryTestFailure ON dbo.DailyInventoryRows AFTER INSERT AS BEGIN
      IF EXISTS(SELECT 1 FROM inserted WHERE BrandQuantity=123) THROW 50002,'fixture detail failure',1;
    END`);
    try {
      await expect(inventory.publish('worker',command,files)).rejects.toThrow();
      expect((await inventory.latest('worker','s1',day.reportDate,'1')).snapshot).toBeNull();
    } finally {await query('DROP TRIGGER dbo.TR_DailyInventoryTestFailure;');}
    const saved=await inventory.publish('worker',command,files);
    expect(saved.snapshot).toMatchObject({reportDate:day.reportDate,revision:1});
  });

  describe('portfolio inventory reads', () => {
    const cutoff = '2025-11-12';
    beforeAll(async () => {
      await query(`
        INSERT dbo.Roles VALUES('portfolio-global','operational_manager','Operations manager',1);
        INSERT dbo.RolePermissions VALUES('portfolio-global','view');
        INSERT dbo.Users(Id,RoleId,IsActive) VALUES ('portfolio-reader','reader',1),('no-sellers','reader',1),
          ('all-read','portfolio-global',1);
        INSERT dbo.Sellers VALUES('p1','Apparel','amazon.in',1),('p2','Books','Amazon India',1),
          ('p3','Home','amazon.in',1),('p4','Restricted','amazon.in',1),('p5','Inactive','amazon.in',0);
        INSERT dbo.UserSellers VALUES('portfolio-reader','p1'),('portfolio-reader','p2'),
          ('portfolio-reader','p3'),('portfolio-reader','p5'),('portfolio-reader','s3');
        INSERT dbo.DailyInventorySnapshots
          (Id,SellerId,ReportDate,Revision,PublishedBy,BrandHash,VcHash,PreviewHash,SummaryJson)
        SELECT id,seller,day,revision,'worker','a','b',id,summary FROM (VALUES
          ('p1-old','p1','2025-11-10',1,'{"brandUnits":90,"vcUnits":80}'),
          ('p1-v1','p1','2025-11-12',1,'{"brandUnits":75,"vcUnits":50}'),
          ('p1-v2','p1','2025-11-12',2,'{"brandUnits":0,"vcUnits":4,"brandZeroItems":1,"vcZeroItems":0,"differentPairs":1,"conflictingSkus":0}'),
          ('p1-next','p1','2025-11-13',1,'{"brandUnits":61,"vcUnits":57}'),
          ('p2-old','p2','2025-11-09',1,'{"brandUnits":17,"vcUnits":0}'),
          ('p4-secret','p4','2025-11-12',1,'{"brandUnits":987,"vcUnits":987}'),
          ('p5-hidden','p5','2025-11-12',1,'{"brandUnits":975,"vcUnits":975}'),
          ('ajio-hid','s3','2025-11-12',1,'{"brandUnits":964,"vcUnits":964}')
        ) AS data(id,seller,day,revision,summary);
        INSERT dbo.DailyInventoryRows
          (SnapshotId,RowNumber,Asin,Sku,BrandQuantity,VcQuantity,MatchStatus,RowJson)
        SELECT id,1,'B000000099',sku,b,v,'QUANTITY_DIFF','{}' FROM (VALUES
          ('p1-old','REMOVED-SKU',90,80),('p1-v1','SUPERSEDED-SKU',75,50),('p1-v2','Shared%_Sku',0,4),
          ('p1-next','FUTURE-SKU',61,57),('p2-old','Shared%_Sku',NULL,0),('p4-secret','Shared%_Sku',987,987),
          ('p5-hidden','Shared%_Sku',975,975),('ajio-hid','Shared%_Sku',964,964)
        ) AS data(id,sku,b,v);
        ;WITH numbers AS (SELECT 1 n UNION ALL SELECT n+1 FROM numbers WHERE n<27)
        INSERT dbo.DailyInventoryRows(SnapshotId,RowNumber,Asin,Sku,BrandQuantity,VcQuantity,MatchStatus,RowJson)
          SELECT 'p2-old',n+1,'B000000100',CONCAT('PAGE-',n),NULL,0,'VC_ONLY','{}' FROM numbers;
      `);
    });

    test('the overview selects one eligible revision per active Amazon seller, with unknown quantities distinct from zero', async () => {
      const result = await inventory.overview('portfolio-reader',cutoff);
      expect(result).toMatchObject({asOfDate:cutoff,canUpload:false});
      expect(result.sellers.map(s => s.id).sort()).toEqual(['p1','p2','p3']);
      const bySeller = Object.fromEntries(result.sellers.map(s => [s.id,s]));
      expect(bySeller.p1).toEqual({id:'p1',name:'Apparel',reportDate:cutoff,revision:2,brandUnits:0,vcUnits:4,
        brandZeroItems:1,vcZeroItems:0,differentPairs:1,conflictingSkus:0});
      expect(bySeller.p2).toMatchObject({reportDate:'2025-11-09',revision:1,brandUnits:17,vcUnits:0,
        differentPairs:null,brandZeroItems:null});
      expect(bySeller.p3).toMatchObject({reportDate:null,revision:null,brandUnits:null,vcUnits:null});
      const older = await inventory.overview('portfolio-reader','2025-11-10');
      expect(older.sellers.find(s => s.id==='p1')).toMatchObject({reportDate:'2025-11-10',revision:1,brandUnits:90,vcUnits:80});
      const global = await inventory.overview('all-read',cutoff);
      const globalIds = global.sellers.map(s => s.id);
      expect(globalIds).toContain('p4');
      expect(globalIds).not.toContain('s3');
      expect(globalIds).not.toContain('p5');
    });

    test('portfolio reads recheck seller, role and marketplace access and validate the report cutoff', async () => {
      for (const actor of ['no-sellers','other-market']) {
        expect((await inventory.overview(actor,cutoff)).sellers).toEqual([]);
        expect(await inventory.searchItems(actor,'Shared',cutoff)).toMatchObject({items:[],total:0});
      }
      await query("DELETE dbo.UserSellers WHERE UserId='portfolio-reader' AND SellerId='p2'");
      try {
        expect((await inventory.overview('portfolio-reader',cutoff)).sellers.map(s=>s.id)).not.toContain('p2');
        expect((await inventory.searchItems('portfolio-reader','Shared',cutoff)).items.map(row=>row.sellerId)).toEqual(['p1']);
      } finally {
        await query("INSERT dbo.UserSellers VALUES('portfolio-reader','p2')");
      }
      await query("UPDATE dbo.Users SET IsActive=0 WHERE Id='portfolio-reader'");
      try {
        await expect(inventory.overview('portfolio-reader',cutoff)).rejects.toHaveProperty('status',403);
        await expect(inventory.searchItems('portfolio-reader','Shared',cutoff)).rejects.toHaveProperty('status',403);
      } finally {
        await query("UPDATE dbo.Users SET IsActive=1 WHERE Id='portfolio-reader'");
      }
      for (const invalid of ['2025-02-30','2999-01-01']) {
        await expect(inventory.overview('portfolio-reader',invalid)).rejects.toHaveProperty('status',400);
        await expect(inventory.searchItems('portfolio-reader','Shared',invalid)).rejects.toHaveProperty('status',400);
      }
    });

    test('SKU and ASIN searches stay within each seller’s selected snapshot and preserve literal wildcard text', async () => {
      for (const term of ['shared%_sku','%_','b000000099']) {
        const result = await inventory.searchItems('portfolio-reader',term,cutoff);
        expect(result).toMatchObject({asOfDate:cutoff,page:1,pageSize:25,total:2});
        expect(result.items).toHaveLength(2);
        expect(result.items).toEqual(expect.arrayContaining([
          expect.objectContaining({sellerId:'p1',sellerName:'Apparel',sku:'Shared%_Sku',asin:'B000000099',
            reportDate:cutoff,revision:2,brandQuantity:0,vcQuantity:4}),
          expect.objectContaining({sellerId:'p2',sellerName:'Books',sku:'Shared%_Sku',asin:'B000000099',
            reportDate:'2025-11-09',revision:1,brandQuantity:null,vcQuantity:0})
        ]));
      }
      for (const term of ['REMOVED','SUPERSEDED','FUTURE']) {
        expect(await inventory.searchItems('portfolio-reader',term,cutoff)).toMatchObject({items:[],total:0});
      }
      expect((await inventory.searchItems('portfolio-reader','REMOVED','2025-11-10')).total).toBe(1);
      expect((await inventory.searchItems('portfolio-reader','FUTURE','2025-11-13')).total).toBe(1);
      for (const term of [undefined,' ','a','x'.repeat(256)]) {
        await expect(inventory.searchItems('portfolio-reader',term,cutoff)).rejects.toHaveProperty('status',400);
      }
    });

    test('item pagination returns every result once and retains the true total on an empty page', async () => {
      const lookup = page => inventory.searchItems('portfolio-reader','PAGE-',cutoff,page);
      const [first, second, last] = await Promise.all([lookup('1'),lookup('2'),lookup('3')]);
      expect(first).toMatchObject({page:1,pageSize:25,total:27});
      expect(first.items).toHaveLength(25);
      expect(second).toMatchObject({page:2,pageSize:25,total:27});
      expect(second.items).toHaveLength(2);
      expect(last).toMatchObject({page:3,pageSize:25,total:27,items:[]});
      expect(new Set([...first.items,...second.items].map(row => row.sku)).size).toBe(27);
      expect((await lookup('1')).items).toEqual(first.items);
      await expect(lookup('0')).rejects.toHaveProperty('status',400);
    });
  });
});
