'use strict';
const {makePersistence,invalid,error}=require('./corePersistence');
const {makeAccess,assertCapability}=require('./currentAccess');
const {id}=require('./canonicalContracts');
const {boundedPage}=require('./httpContract');
function parseDirectoryQuery(query={}){
 if(Object.keys(query).some(key=>!['page','limit','search'].includes(key)))throw invalid('Unexpected seller directory query.');
 if(!Object.keys(query).length)return null;
 const search=query.search??'';
 if(typeof search!=='string'||search.length>100||/[\u0000-\u001f\u007f]/.test(search))throw invalid('Invalid seller directory search.');
 return {page:query.page===undefined?1:boundedPage(query.page,100000),
  limit:query.limit===undefined?50:boundedPage(query.limit,100),search:search.trim()};
}
function makeDirectory({sql,getPool,security,resolveAccessProfile,explicitSeller}){
 const db=makePersistence({sql,getPool});
 const access=makeAccess({sql,security,id,resolveAccessProfile,explicitSeller});
 return async function listSellers(actorId,filters=null){
  return db.transaction(async tx=>{
   const user=await access.actor(tx,actorId);
   assertCapability(user,'tasks_view');assertCapability(user,'tasks_manage');
   const req=tx.request(),scope=security.bindScope(req,sql,user,{status:'Active'},'S');
   const market=security.marketplaceSql('S');
   const base=" FROM dbo.Sellers S"+scope+" AND "+market+"='amazon.in'";
   const columns="S.Id,S.Name,"+market+" AS Marketplace";
   if(!filters){
    const {recordset}=await req.query("SELECT TOP (5001) "+columns+base+" ORDER BY S.Name,S.Id");
    if(recordset.length>5000)throw error('TASKS_DIRECTORY_LIMIT','Use the paginated seller directory.',503);
    return recordset;
   }
   const {page,limit,search}=filters;
   if(!Number.isSafeInteger(page)||page<1||page>100000||!Number.isSafeInteger(limit)||limit<1||limit>100||
    typeof search!=='string'||search.length>100)throw invalid('Invalid directory page.');
   req.input('needle',sql.NVarChar(100),search).input('skip',sql.Int,(page-1)*limit).input('take',sql.Int,limit);
   const where=base+" AND (@needle='' OR CHARINDEX(@needle,COALESCE(S.Name,''))>0 OR CHARINDEX(@needle,S.Id)>0)";
   const result=await req.query("SELECT COUNT_BIG(*) total"+where+";SELECT "+columns+where+" ORDER BY S.Name,S.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;");
   const total=Number(result.recordsets[0][0].total);
   if(!Number.isSafeInteger(total)||total<0)throw error('TASKS_DIRECTORY_UNAVAILABLE','Seller directory count unavailable.',503);
   return {sellers:result.recordsets[1],pagination:{page,limit,total,hasMore:page*limit<total}};
  });
 };
}
async function directory(actorId,filters){
 const {sql,getPool}=require('../../database/db');
 return makeDirectory({sql,getPool,security:require('../sellerSecurity'),
  resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,
  explicitSeller:require('../adsCanonicalScope').explicitSeller})(actorId,filters);
}
module.exports={makeDirectory,parseDirectoryQuery,directory};
