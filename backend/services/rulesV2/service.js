'use strict';
const contract=require('./contract'),catalog=require('./catalog');
const {makeAccess,assertCapability}=require('../tasks/currentAccess');
const {makePersistence}=require('../tasks/corePersistence');
const security=require('../sellerSecurity');
const {explicitSeller}=require('../adsCanonicalScope');
function makeService({sql,getPool,resolveAccessProfile}){
 const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contract.id});
 const db=makePersistence({sql,getPool,generateId:()=>require('node:crypto').randomUUID()});
 async function schema({actorId}){
  return db.transaction(async tx=>{
   const user=await access.actor(tx,actorId);assertCapability(user,'rules_view');
   return {sources:[{key:'AMAZON_CATALOG',label:'Amazon catalog',fields:contract.fields}],operators:contract.operators,actions:contract.actions,limits:{sellers:100,rows:catalog.MAX,sample:100}};
  });
 }
 async function authorize(tx,actorId,write){
  const user=await access.actor(tx,actorId);assertCapability(user,'rules_view');
  security.assertGlobal(user);assertCapability(user,'asinmanager_view');
  if(write)assertCapability(user,'rules_manage');
  return user;
 }
 async function portfolio(tx,user,config,active){
  const sellers=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(config.sellerIds)).query(
   'SELECT s.Id,s.Marketplace,s.IsActive FROM dbo.Sellers s WITH(HOLDLOCK) JOIN OPENJSON(@ids) j ON j.value COLLATE DATABASE_DEFAULT=s.Id'
  )).recordset;
  if(sellers.length!==config.sellerIds.length||sellers.some(s=>security.market(s.Marketplace)!=='amazon.in'))throw security.deny();
  access.assertPortfolio(user,sellers,{active});
 }
 async function preview({actorId,input}){
  const config=contract.normalize(input);
  return db.transaction(async tx=>{
   const user=await authorize(tx,actorId,false);await portfolio(tx,user,config,true);
   return catalog.preview(tx,sql,config);
  });
 }
 const repository=require('./repository').makeRepository({sql,db,authorize,portfolio});
 return {schema,preview,...repository};
}
module.exports={makeService};
