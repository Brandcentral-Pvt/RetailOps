'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
test('Seller Phase 1 SQL: scoped reads, redaction, transactional rollback, pause provenance and safe deletion',{skip:process.env.ADS_SQL_SMOKE!=='1',timeout:120000},async()=>{
 const sql=require(process.env.ADS_TEST_MSSQL_MODULE||'mssql');
 const cfg={server:'127.0.0.1',user:'sa',password:process.env.ADS_TEST_SQL_PASSWORD,options:{trustServerCertificate:true,encrypt:false,useUTC:false}};
 let admin,pool;const database='SellerPhase1_'+Date.now();
 for(let i=0;i<40;i++){const c=new sql.ConnectionPool(cfg);try{admin=await c.connect();break;}catch{await c.close().catch(()=>{});await new Promise(r=>setTimeout(r,1000));}}
 assert.ok(admin);
 try{
  await admin.request().query('CREATE DATABASE ['+database+']');
  pool=await new sql.ConnectionPool({...cfg,database}).connect();
  await pool.request().query("CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN CONVERT(datetime2,'2026-11-30T10:00:00'); END;");
  await pool.request().query(`
  CREATE TABLE dbo.Sellers(Id varchar(50) PRIMARY KEY,Name nvarchar(255) NOT NULL,Email nvarchar(255),Marketplace nvarchar(50) NOT NULL,SellerId nvarchar(100) NOT NULL UNIQUE,OctoparseId nvarchar(100),IsActive bit NOT NULL,IsPriority bit,[Plan] nvarchar(500),ScrapeLimit int,CreatedAt datetime2,UpdatedAt datetime2,LastScrapedAt datetime2,LastSyncAt datetime2,LiveSyncEnabled bit,LiveSyncClientId nvarchar(500),LiveSyncClientSecret nvarchar(500),PartnerTag nvarchar(200),Credentials nvarchar(max),Settings nvarchar(max));
  INSERT dbo.Sellers(Id,Name,Email,Marketplace,SellerId,IsActive,LiveSyncEnabled,LiveSyncClientId,LiveSyncClientSecret,Credentials,Settings,LastScrapedAt)
   VALUES('s1','Alpha','contact@example.invalid','amazon.in','merchant1',1,1,'fixture-client','fixture-secret','private-json','private-settings','2026-11-30'),
   ('s2','Beta','foreign@example.invalid','ajio','merchant2',1,0,NULL,NULL,NULL,NULL,NULL),('s3','Gamma',NULL,'amazon.in','merchant3',0,0,NULL,NULL,NULL,NULL,NULL);
  CREATE TABLE dbo.Roles(Id varchar(50) PRIMARY KEY,Name nvarchar(50));
  INSERT dbo.Roles VALUES('r1','brand_manager'),('r2','seller_client'),('r3','admin');
  CREATE TABLE dbo.Users(Id varchar(50) PRIMARY KEY,FirstName nvarchar(100),LastName nvarchar(100),Email nvarchar(255),RoleId varchar(50),IsActive bit);
  INSERT dbo.Users VALUES('admin','Test','Administrator','admin@example.invalid','r3',1),('m1','One','Manager','m1@example.invalid','r1',1),('m2','Two','Manager','m2@example.invalid','r1',1),('m3','Inactive','Manager',NULL,'r1',0),('c1','Client','User',NULL,'r2',1);
  CREATE TABLE dbo.UserSellers(UserId varchar(50) NOT NULL,SellerId varchar(50) NOT NULL,PRIMARY KEY(UserId,SellerId),FOREIGN KEY(UserId) REFERENCES dbo.Users(Id),FOREIGN KEY(SellerId) REFERENCES dbo.Sellers(Id));
  CREATE TABLE dbo.UserSupervisors(UserId varchar(50) NOT NULL,SupervisorId varchar(50) NOT NULL,PRIMARY KEY(UserId,SupervisorId));
  INSERT dbo.UserSupervisors VALUES('m2','c1');
  INSERT dbo.UserSellers VALUES('m1','s1'),('m2','s2'),('c1','s1');
  CREATE TABLE dbo.Asins(Id varchar(50) PRIMARY KEY,AsinCode nvarchar(30),Title nvarchar(255),Sku nvarchar(100),SellerId varchar(50) NOT NULL,Status nvarchar(50),Marketplace nvarchar(50),AvailabilityStatus nvarchar(50),CurrentPrice decimal(18,2),LastScrapedAt datetime2,CreatedAt datetime2,UpdatedAt datetime2,FOREIGN KEY(SellerId) REFERENCES dbo.Sellers(Id));
  INSERT dbo.Asins(Id,AsinCode,SellerId,Status,Marketplace,CreatedAt) VALUES
   ('active','B000000001','s1','Active','amazon.in','2026-11-01'),
   ('error','B000000002','s1','Error','amazon.in','2026-11-01'),
   ('archive','B000000003','s1','Archived','amazon.in','2026-11-01'),
   ('inactive','B000000004','s1','Inactive','amazon.in','2026-11-01'),
   ('null','B000000005','s1',NULL,'amazon.in','2026-11-01'),
   ('foreign','B000000001','s2','Active','ajio','2026-11-01'),
   ('paused','B000000006','s3','Archived','amazon.in','2026-11-01');
  CREATE TABLE dbo.AdsProductDailyFacts(Id int PRIMARY KEY,SellerId varchar(50) REFERENCES dbo.Sellers(Id));
  INSERT dbo.AdsProductDailyFacts VALUES(1,'s1');
  `);
  const migration=require('../migrations/110_seller_pause_provenance');
  await migration.up(pool);await migration.up(pool);
  await require('../migrations/154_seller_task_owner').up(pool);
  const dbPath=require.resolve('../database/db');
  const old=require.cache[dbPath];let generated=0;
  require.cache[dbPath]={id:dbPath,filename:dbPath,loaded:true,exports:{sql,getPool:async()=>pool,generateId:()=> 'generated-'+(++generated),withTransaction:async fn=>{
   const tx=new sql.Transaction(pool);await tx.begin();try{const result=await fn(tx);await tx.commit();return result;}catch(e){try{await tx.rollback();}catch{}throw e;}
  }}};
  const stubs=[['../services/SystemLogService',{log:async()=>{}}],['../services/emailService',{send:async()=>{}}],['../emails',{brandAssigned:()=>'',brandRemoved:()=>''}]];
  const saved=[];
  for(const [module,exports] of stubs){const id=require.resolve(module);saved.push([id,require.cache[id]]);require.cache[id]={id,filename:id,loaded:true,exports};}
  try{
   const controller=require('../controllers/sellerController');
   const adminUser={Id:'admin',role:{name:'admin'},permissions:['*']};
   const user={Id:'m1',role:{name:'brand_manager'},permissions:['seller_view','seller_manage','marketplace_amazon','scraping_manage'],assignedSellers:['s1','s2']};
   const invoke=async(name,actor,opts={})=>{let status=200,body;const headers={};const res={set(k,v){headers[k]=v;},status(s){status=s;return this;},json(v){body=v;this.headersSent=true;return this;}};
    await controller[name]({user:actor,params:{id:'s1',...opts.params},query:opts.query||{},body:opts.body||{}},res);return {status,body,headers};};
   const check=(r,status=200)=>{assert.equal(r.status,status,JSON.stringify(r.body));return r.body;};
   const safe=r=>{const raw=JSON.stringify(r);for(const v of ['fixture-secret','fixture-client','private-json','private-settings','LiveSyncClientSecret'])assert.ok(!raw.includes(v),v);};
   const scoped=check(await invoke('getSellers',user));safe(scoped);
   assert.deepEqual(scoped.data.sellers.map(s=>s._id),['s1']);assert.equal(scoped.data.pagination.total,1);
   assert.equal(scoped.data.sellers[0].activeAsins,1);assert.equal(scoped.data.sellers[0].totalAsins,5);
   assert.ok(!Object.hasOwn(scoped.data.sellers[0],'email'));assert.ok(!Object.hasOwn(scoped.data.sellers[0].managers[0],'email'));
   const all=check(await invoke('getSellers',adminUser));safe(all);assert.equal(all.data.pagination.total,3);
   assert.equal(all.data.sellers[0].email,'contact@example.invalid');
   const detail=check(await invoke('getSeller',user,{query:{limit:'2'}}));safe(detail);assert.equal(detail.asins.length,2);assert.equal(detail.pagination.total,5);
   check(await invoke('getSeller',user,{params:{id:'s2'}}),403);
   check(await invoke('getSellers',user,{query:{marketplace:'ajio'}}),403);
   assert.equal(check(await invoke('getSellers',{...user,assignedSellers:[]})).data.pagination.total,0);
   assert.deepEqual(check(await invoke('getSellerOptions',user)).data.map(m=>m._id),['m1']);
   const stats=check(await invoke('getSellerStats',adminUser,{query:{status:'Paused'}}));
   assert.equal(stats.data.totalStores,1);assert.equal(stats.data.totalAsins,1);
   assert.equal((await invoke('getSellers',user)).headers['Cache-Control'],'private, no-store');
   check(await invoke('updateSeller',user,{body:{liveSyncClientSecret:'blocked'}}),403);
   check(await invoke('updateSeller',user,{body:{assignedUserIds:['m2']}}),403);
   check(await invoke('updateSeller',adminUser,{body:{marketplace:'ajio'}}),409);
   check(await invoke('updateSeller',adminUser,{body:{name:'Must rollback',status:'Paused',assignedUserIds:['m3']}}),400);
   const before=(await pool.request().query("SELECT Name,IsActive FROM dbo.Sellers WHERE Id='s1'")).recordset[0];
   assert.equal(before.Name,'Alpha');assert.equal(before.IsActive,true);
   const states=async()=>Object.fromEntries((await pool.request().query("SELECT Id,Status,SellerPauseOwned,SellerPausePreviousStatus FROM dbo.Asins WHERE SellerId='s1'")).recordset.map(r=>[r.Id,r]));
   assert.equal((await states()).active.Status,'Active');
   check(await invoke('updateSeller',adminUser,{body:{status:'Paused',assignedUserIds:['m2']}}));
   let rows=await states();
   assert.equal(rows.active.Status,'Archived');assert.equal(rows.error.SellerPausePreviousStatus,'Error');assert.equal(rows.null.SellerPauseOwned,true);assert.equal(rows.archive.SellerPauseOwned,false);assert.equal(rows.inactive.Status,'Inactive');
   const mappings=(await pool.request().query("SELECT UserId FROM dbo.UserSellers WHERE SellerId='s1' ORDER BY UserId")).recordset.map(r=>r.UserId);
   assert.deepEqual(mappings,['c1','m2']);
   const taskOwners=check(await invoke('getTaskOwnerOptions',adminUser)).data;
   // Automatic ownership is recorded only when the new membership has one direct supervisor pair.
   assert.deepEqual(taskOwners.current,{assigneeId:'m2',reviewerId:'c1'});
   assert.equal((await pool.request().query("SELECT UpdatedBy FROM dbo.SellerTaskOwners WHERE SellerId='s1'")).recordset[0].UpdatedBy,'admin');
   assert.deepEqual(taskOwners.options.map(pair=>[pair.assigneeId,pair.reviewerId]),[['m2','c1']]);
   check(await invoke('getTaskOwnerOptions',user),403);
   check(await invoke('updateSeller',adminUser,{body:{taskRouting:{assigneeId:'m1',reviewerId:'c1'}}}),409);
   check(await invoke('updateSeller',adminUser,{body:{taskRouting:{assigneeId:'m2',reviewerId:'c1'}}}));
   assert.deepEqual((await pool.request().query("SELECT AssigneeId,ReviewerId FROM dbo.SellerTaskOwners WHERE SellerId='s1'")).recordset[0],
    {AssigneeId:'m2',ReviewerId:'c1'});
   check(await invoke('updateSeller',adminUser,{body:{assignedUserIds:[]}}),409);
   assert.ok((await pool.request().query("SELECT 1 AS ok FROM dbo.UserSellers WHERE UserId='m2' AND SellerId='s1'")).recordset.length);
   // Reviewer changes must never silently overwrite an approved pair on an
   // unrelated seller edit. The rule engine will separately fail closed until
   // the designated supervisor is reviewed and corrected.
   await pool.request().query("DELETE FROM dbo.UserSupervisors WHERE UserId='m2'; INSERT dbo.UserSupervisors VALUES('m2','m1')");
   check(await invoke('updateSeller',adminUser,{body:{name:'Alpha with stale reviewer'}}));
   assert.equal((await pool.request().query("SELECT ReviewerId FROM dbo.SellerTaskOwners WHERE SellerId='s1'")).recordset[0].ReviewerId,'c1');
   await pool.request().query("DELETE FROM dbo.UserSupervisors WHERE UserId='m2'; INSERT dbo.UserSupervisors VALUES('m2','c1')");
   check(await invoke('updateSeller',adminUser,{body:{taskRouting:null}}));
   assert.equal((await pool.request().query("SELECT 1 AS ok FROM dbo.SellerTaskOwners WHERE SellerId='s1'")).recordset.length,0);
   await pool.request().query("UPDATE dbo.Asins SET Status='Inactive' WHERE Id='error'");
   check(await invoke('updateSeller',adminUser,{body:{isActive:true}}));rows=await states();
   assert.equal(rows.active.Status,'Active');assert.equal(rows.archive.Status,'Archived');assert.equal(rows.error.Status,'Inactive');assert.equal(rows.null.Status,null);assert.ok(Object.values(rows).every(r=>r.SellerPauseOwned===false));
   check(await invoke('updateSeller',adminUser,{body:{liveSyncClientId:'new-id',liveSyncClientSecret:' opaque<&> '}}));
   assert.equal((await pool.request().query("SELECT LiveSyncClientSecret FROM dbo.Sellers WHERE Id='s1'")).recordset[0].LiveSyncClientSecret,' opaque<&> ');
   safe(check(await invoke('getSeller',adminUser)));
   check(await invoke('deleteSeller',adminUser),409);
   assert.equal((await pool.request().query('SELECT COUNT(*) AS n FROM dbo.AdsProductDailyFacts')).recordset[0].n,1);
   assert.equal(Object.keys(await states()).length,5);
   check(await invoke('createSeller',adminUser,{body:{name:'Bad assignment',marketplace:'amazon.in',sellerId:'new-merchant',assignedUserIds:['m3']}}),400);
   assert.equal((await pool.request().query("SELECT COUNT(*) AS n FROM dbo.Sellers WHERE SellerId='new-merchant'")).recordset[0].n,0);
   const created=check(await invoke('createSeller',adminUser,{body:{name:'New Seller',marketplace:'amazon.in',sellerId:'new-merchant',assignedUserIds:['m1'],liveSyncEnabled:true}}),201);
   assert.equal(created.data.managers[0]._id,'m1');assert.equal(created.data.liveSyncConfigured,false);
   const access=require('../middleware/sellerSyncAccess');
   await assert.rejects(access.checkAsinRows({user},['active','foreign']),e=>e.status===403);
   await assert.rejects(access.checkAsinRows({user:adminUser},['paused']),e=>e.status===409);
   await access.checkAsinRows({user},['active']);
  }finally{
   if(old)require.cache[dbPath]=old;else delete require.cache[dbPath];
   for(const [id,previous] of saved){if(previous)require.cache[id]=previous;else delete require.cache[id];}
  }
 }finally{if(pool)await pool.close();await admin.request().query('ALTER DATABASE ['+database+'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ['+database+']');await admin.close();}
});
