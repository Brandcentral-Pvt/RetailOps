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
 async function preview({actorId,input}){
  const config=contract.normalize(input);
  return db.transaction(async tx=>{
   const user=await access.actor(tx,actorId);assertCapability(user,'rules_view');
   // First release is restricted to unrestricted administrators with catalog permission.
   security.assertGlobal(user);assertCapability(user,'asinmanager_view');
   const sellers=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(config.sellerIds)).query(
    'SELECT s.Id,s.Marketplace,s.IsActive FROM dbo.Sellers s WITH(HOLDLOCK) JOIN OPENJSON(@ids) j ON j.value COLLATE DATABASE_DEFAULT=s.Id'
   )).recordset;
   if(sellers.length!==config.sellerIds.length||sellers.some(s=>security.market(s.Marketplace)!=='amazon.in'))throw security.deny();
   access.assertPortfolio(user,sellers,{active:true});
   return catalog.preview(tx,sql,config);
  });
 }
 return {schema,preview};
}
module.exports={makeService};
