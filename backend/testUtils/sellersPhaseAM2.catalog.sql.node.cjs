'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const migration=require('../migrations/163_catalog_identity');
const {canonical,parentKey}=require('../services/catalogIdentity');
const {filter}=require('../services/catalogReadFilters');
const access=require('../services/asinCatalogAccess');
test('AM2 SQL: migration preserves legacy IDs, blocks new duplicates, isolates seller groups and executes shared filters',{
 skip:process.env.ADS_SQL_SMOKE!=='1',timeout:120000
},async()=>{
 const sql=require(process.env.ADS_TEST_MSSQL_MODULE||'mssql');
 const config={server:'127.0.0.1',user:'sa',password:process.env.ADS_TEST_SQL_PASSWORD,connectionTimeout:2000,requestTimeout:30000,options:{trustServerCertificate:true,encrypt:false,enableArithAbort:true}};
 const name='AM2_'+process.pid+'_'+Date.now();
 let admin,pool,created=false;
 for(let i=0;i<40;i++){
  const candidate=new sql.ConnectionPool(config);
  try{admin=await candidate.connect();break;}catch{await candidate.close().catch(()=>{});await new Promise(r=>setTimeout(r,1000));}
 }
 assert.ok(admin,'SQL Server did not become available');
 try{
  await admin.request().query(`CREATE DATABASE [${name}]`);created=true;
  pool=await new sql.ConnectionPool({...config,database:name}).connect();
  await pool.request().query(`
   CREATE TABLE dbo.Sellers(Id varchar(50) PRIMARY KEY,Name nvarchar(100),Marketplace nvarchar(50));
   INSERT dbo.Sellers VALUES('a','Seller A','amazon.in'),('b','Seller B','amazon.in');
   CREATE TABLE dbo.Asins(Id varchar(50) PRIMARY KEY,AsinCode nvarchar(30) NOT NULL,
    SellerId varchar(50) NOT NULL,ParentAsin nvarchar(30),Status varchar(30),CurrentPrice decimal(18,2),
    Tags nvarchar(max),AvailabilityStatus nvarchar(100),Title nvarchar(100),Sku nvarchar(100),Brand nvarchar(100));
   INSERT dbo.Asins(Id,AsinCode,SellerId,ParentAsin,Status,CurrentPrice,Tags,AvailabilityStatus) VALUES
    ('a1','B000000001','a',' PARENT1 ','Active',0,'["Sale"]','In Stock'),
    ('a2',' b000000001','a','PARENT1','Active',0,'["Sale"]','In Stock'),
    ('a3','B000000002','a',NULL,'Active',0,'["Wholesale"]','Currently unavailable.'),
    ('a4','B000000003','a','PARENT1','Archived',0,'["Sale"]','In Stock'),
    ('b1','B000000001','b','PARENT1','Active',0,'["Sale"]','In Stock');
  `);
  await migration.up(pool,sql);
  await migration.up(pool,sql);
  const rows=(await pool.request().query('SELECT Id,CatalogIdentityDuplicate FROM dbo.Asins ORDER BY Id')).recordset;
  assert.deepEqual(rows.map(r=>[r.Id,r.CatalogIdentityDuplicate]),[['a1',false],['a2',true],['a3',false],['a4',false],['b1',false]]);
  await assert.rejects(pool.request().query("INSERT dbo.Asins(Id,AsinCode,SellerId) VALUES('a5',' b000000001 ','a')"),/duplicate/i);
  await pool.request().query("INSERT dbo.Asins(Id,AsinCode,SellerId) VALUES('b2','B000000002','b')");
  const request=pool.request();
  const scope=access.predicate(request,sql,{role:{name:'brand_manager'},assignedSellers:['a'],permissions:['marketplace_amazon']});
  const filters=filter(request,sql,{maxPrice:0,tag:'Sale',availabilityStatus:'In Stock'});
  const matched=(await request.query(`SELECT a.Id,${parentKey()} AS parent FROM Asins a JOIN Sellers s ON a.SellerId=s.Id WHERE 1=1 ${scope} ${filters} AND ${canonical()} ORDER BY a.Id`)).recordset;
  assert.deepEqual(matched,[{Id:'a1',parent:'PARENT1'}]);
  const standalone=(await pool.request().query(`SELECT ${parentKey()} AS parent FROM Asins a WHERE Id='a3'`)).recordset;
  assert.equal(standalone[0].parent,'B000000002');
 }finally{
  if(pool)await pool.close();
  if(created)await admin.request().query(`ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]`);
  if(admin)await admin.close();
 }
});
