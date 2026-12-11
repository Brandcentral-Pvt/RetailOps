'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {selectCandidates}=require('../services/rulesV2/buyBoxPortfolio');

// This fixture exercises the actual SQL selector, not a mock filtering the
// same data in JavaScript. Thousands of healthy rows must not take the cap.
test('Buy Box candidate query excludes owned and unknown offers but rechecks open incidents and respects seller scope',{
  skip:process.env.ADS_SQL_SMOKE!=='1',timeout:120000
},async()=>{
  const sql=require('mssql');
  const connect={server:'127.0.0.1',user:'sa',password:process.env.ADS_TEST_SQL_PASSWORD,
    options:{encrypt:false,trustServerCertificate:true}};
  const database='RulesBuyBox_'+randomUUID().replaceAll('-','');
  const admin=await new sql.ConnectionPool(connect).connect();
  let pool,created=false;
  try{
    await admin.request().query('CREATE DATABASE ['+database+']');
    created=true;pool=await new sql.ConnectionPool({...connect,database}).connect();
    await pool.request().query(`
      CREATE TABLE dbo.Asins(Id varchar(50) PRIMARY KEY,SellerId varchar(50),FeaturedOfferMerchantId varchar(50),SoldBy nvarchar(200),BuyBoxes nvarchar(max));
      CREATE TABLE dbo.RulesV2TaskIncidents(RuleId varchar(50),SellerId varchar(50),CatalogId varchar(50),ClosedByRunId varchar(50));
      INSERT dbo.Asins VALUES ('loss','s1','RIVAL01','Competitor',NULL),('owned','s1','A1WYWER0W24N8S','Cocoblu Retail',NULL),
        ('mapped','s1','MYMERCHANT','Custom owner',NULL),('unknown','s1',NULL,NULL,NULL),
        ('recovered','s1','A2AL6IVND0I91F','ETrade Online',NULL),('pending','s1',NULL,NULL,NULL),
        ('other','s2','RIVAL01','Competitor',NULL),('other-map','s2','MYMERCHANT','Competitor',NULL),
        ('historical','s1',NULL,NULL,N'[{"sellerId":"RIVAL02","isBuyBoxWinner":true}]');
      INSERT dbo.RulesV2TaskIncidents VALUES ('r1','s1','recovered',NULL),('r1','s1','pending',NULL),
        ('r2','s1','owned',NULL),('r1','s1','unknown','closed-run');
      WITH nums AS (SELECT TOP(50100) ROW_NUMBER() OVER(ORDER BY (SELECT NULL)) n FROM sys.all_objects x CROSS JOIN sys.all_objects y)
      INSERT dbo.Asins SELECT CONCAT('healthy-',n),'s1','AJ6SIZC8YQDZX','Clicktech Retail',NULL FROM nums;
    `);
    const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      const args={sellerIds:['s1'],buyBox:{mappings:new Map([['s1',['MYMERCHANT']]]),
        schema:{FeaturedOfferMerchantId:50,BuyBoxes:-1}},columns:['a.Id catalogId','a.SellerId sellerId'],
        from:'FROM dbo.Asins a',where:'WHERE a.SellerId IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@ids))',limit:50001};
      const sample=await selectCandidates(tx,sql,args);
      assert.deepEqual(sample.map(x=>[x.catalogId,x.buyBox]),[['historical','LOST'],['loss','LOST']]);
      const run=await selectCandidates(tx,sql,{...args,ruleId:'r1'});
      assert.deepEqual(run.map(x=>[x.catalogId,x.buyBox]),[['historical','LOST'],['loss','LOST'],['pending','UNKNOWN'],['recovered','WON']]);
      const multi=await selectCandidates(tx,sql,{...args,sellerIds:['s1','s2']});
      assert.deepEqual(multi.map(x=>x.catalogId).sort(),['historical','loss','other','other-map']);
      assert.equal((await selectCandidates(tx,sql,{...args,limit:1})).length,1);
      await tx.commit();
    }catch(e){await tx.rollback().catch(()=>{});throw e;}
  }finally{
    if(pool)await pool.close();
    try{if(created)await admin.request().query('ALTER DATABASE ['+database+'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ['+database+']');}
    finally{await admin.close();}
  }
});
