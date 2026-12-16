'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const access=require('../services/asinCatalogAccess');
test('AM1 SQL: same ASIN across sellers, ambiguous legacy facts, same-owner duplicate and marketplace scope', {
 skip:process.env.ADS_SQL_SMOKE!=='1',timeout:120000
},async()=>{
 const sql=require(process.env.ADS_TEST_MSSQL_MODULE||'mssql');
 const config={server:'127.0.0.1',user:'sa',password:process.env.ADS_TEST_SQL_PASSWORD,connectionTimeout:2000,requestTimeout:30000,options:{trustServerCertificate:true,encrypt:false}};
 const name='AM1_'+process.pid+'_'+Date.now();
 let admin,pool,created=false;
 for(let attempt=0;attempt<40;attempt++){
  const candidate=new sql.ConnectionPool(config);
  try{admin=await candidate.connect();break;}catch{await candidate.close().catch(()=>{});await new Promise(r=>setTimeout(r,1000));}
 }
 assert.ok(admin,'SQL Server did not become available');
 try{
  await admin.request().query(`CREATE DATABASE [${name}]`);created=true;
  pool=await new sql.ConnectionPool({...config,database:name}).connect();
  await pool.request().query(`
   CREATE TABLE dbo.Sellers(Id varchar(50) PRIMARY KEY, Marketplace nvarchar(50));
   INSERT dbo.Sellers VALUES('a','Amazon India'),('b','amazon.in'),('c','ajio');
   CREATE TABLE dbo.Asins(Id varchar(50) PRIMARY KEY,AsinCode varchar(30),SellerId varchar(50),ParentAsin varchar(30));
   INSERT dbo.Asins VALUES('a1','B000000001','a','P1'),('a2','B000000001','a','P1'),
     ('b1','B000000001','b','P1'),('a3','B000000002','a','P1'),('c1','C000000001','c','P2');
   CREATE TABLE dbo.GmsDailyPerformance(Asin varchar(30),SellerId varchar(50),OrderedRevenue decimal(18,2));
   INSERT dbo.GmsDailyPerformance VALUES('B000000001','a',100),('B000000001','b',900),('B000000001',NULL,777),
      ('B000000002',NULL,40),('C000000001','c',500);
  `);
  const project=async(user,seller)=>{
   const request=pool.request();
   const scope=access.predicate(request,sql,user,{seller});
   return (await request.query(`SELECT a.SellerId, SUM(g.OrderedRevenue) AS revenue
     FROM dbo.Asins a INNER JOIN dbo.GmsDailyPerformance g ON ${access.ownedFact()}
     WHERE 1=1 ${scope} GROUP BY a.SellerId ORDER BY a.SellerId`)).recordset;
  };
  const manager={role:{name:'brand_manager'},assignedSellers:['a'],permissions:['marketplace_amazon']};
  assert.deepEqual(await project(manager),[{SellerId:'a',revenue:140}]);
  await assert.rejects(project(manager,'b'),{status:403});
  assert.deepEqual(await project({...manager,assignedSellers:[]}),[]);
  assert.deepEqual(await project({role:{name:'admin'},permissions:['marketplace_amazon']}),[{SellerId:'a',revenue:140},{SellerId:'b',revenue:900}]);
  assert.deepEqual(await project({role:{name:'admin'},permissions:['*']}),[{SellerId:'a',revenue:140},{SellerId:'b',revenue:900},{SellerId:'c',revenue:500}]);
 }finally{
  if(pool)await pool.close();
  if(created)await admin.request().query(`ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]`);
  if(admin)await admin.close();
 }
});
