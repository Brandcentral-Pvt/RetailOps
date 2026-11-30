'use strict';
const {sql,getPool}=require('../database/db');
const s=require('../services/sellerSecurity');
function guard(fn){return async(req,res,next)=>{
 try{await fn(req);next();}catch(e){s.sendError(res,e);}
};}
const globalSync=guard(req=>s.assertGlobal(req.user));
const singleSeller=(active=true)=>guard(async req=>{
 await s.checkedSeller({pool:await getPool(),sql,user:req.user,id:req.params.sellerId,active});
});
const bodySeller=guard(async req=>{
 await s.checkedSeller({pool:await getPool(),sql,user:req.user,id:req.body?.sellerId,active:true});
});
async function checkAsinRows(req,ids,{active=true}={}){
 if(!Array.isArray(ids)||!ids.length||ids.length>500||ids.some(x=>typeof x!=='string'||!x||x.length>50))throw s.invalid('Select between 1 and 500 valid ASIN record IDs.');
 const unique=[...new Set(ids)],pool=await getPool();
 const r=await pool.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(unique)).query('SELECT a.Id,a.SellerId,s.Marketplace,s.IsActive FROM dbo.Asins a JOIN dbo.Sellers s ON s.Id=a.SellerId WHERE a.Id IN (SELECT value FROM OPENJSON(@ids))');
 if(r.recordset.length!==unique.length)throw s.deny('One or more ASINs are unavailable or unauthorized.');
 const {explicitSeller}=require('../services/adsCanonicalScope');
 for(const a of r.recordset){explicitSeller(req.user,a.SellerId);s.assertMarket(req.user,a.Marketplace);if(active&&!a.IsActive)throw s.conflict('A selected seller is paused.');}
}
const singleAsin=guard(req=>checkAsinRows(req,[req.params.id]));
const bodyAsin=guard(req=>checkAsinRows(req,[req.body?.asinId]));
const bulkAsins=guard(req=>checkAsinRows(req,req.body?.asinIds));
// Provider task IDs can refer to other sellers; only unrestricted operators
// may invoke arbitrary task ingestion or global task-pool operations.
const catalogSeller=(field,active=true)=>guard(async req=>{
 await s.checkedSeller({pool:await getPool(),sql,user:req.user,id:req.body?.[field],active});
});
const catalogAsins=(field,active=true)=>guard(req=>checkAsinRows(req,field==='id'?[req.params.id]:req.body?.[field],{active}));
module.exports={globalSync,singleSeller,bodySeller,singleAsin,bodyAsin,bulkAsins,checkAsinRows,catalogSeller,catalogAsins};
