'use strict';
const {strictScope,explicitSeller,AdsScopeError}=require('./adsCanonicalScope');
const {isGlobalUserRole}=require('../utils/roleUtils');
const MARKETPLACES={'amazon.in':'marketplace_amazon',ajio:'marketplace_ajio',myntra:'marketplace_myntra'};
const norm=v=>String(v||'').trim().toLowerCase();
const market=v=>['amazon','amazon india','amazon_in','amazon-in'].includes(norm(v))?'amazon.in':norm(v);
const has=(user,p)=>Array.isArray(user?.permissions)&&(user.permissions.includes('*')||user.permissions.includes(p));
const globalUser=user=>isGlobalUserRole(user?.role?.Name||user?.role?.name||user?.RoleName||user?.role);
const deny=(message='Seller operation not authorized.')=>new AdsScopeError('seller_forbidden',message,403);
const invalid=message=>new AdsScopeError('invalid_seller_input',message,400);
const conflict=message=>new AdsScopeError('seller_conflict',message,409);
// Legacy assigned roles were seeded without marketplace grants. Preserve their
// existing assigned-seller entitlement, never grant additional sellers.
// Where marketplace grants exist they narrow the scope, including global roles.
function marketScope(user){
 const keys=Object.keys(MARKETPLACES);
 if(has(user,'*'))return null;
 const granted=keys.filter(m=>has(user,MARKETPLACES[m]));
 return granted.length?granted:null;
}
function assertMarket(user,value){
 const allowed=marketScope(user);
 if(allowed&&!allowed.includes(market(value)))throw deny('Marketplace access denied.');
}
function assertGlobal(user){
 if(!globalUser(user)||marketScope(user)!==null)throw deny('Global seller operations require unrestricted seller and marketplace access.');
}
function assertCredentialWrite(user){
 if(!globalUser(user)||!has(user,'scraping_manage'))throw deny('Integration configuration requires global seller access and scraping_manage.');
}
function contactAllowed(user){return globalUser(user)&&has(user,'seller_manage');}
function parseFilters(query={}){
 const int=(v,def,min,max,label)=>{
  if(v===undefined)return def;
  if(typeof v!=='string'&&typeof v!=='number'||!/^\d+$/.test(String(v)))throw invalid('Invalid '+label+'.');
  const n=Number(v);if(!Number.isSafeInteger(n)||n<min||n>max)throw invalid('Invalid '+label+'.');return n;
 };
 const str=(k,max)=>{const v=query[k];if(v==null||v==='all'||v==='')return null;if(typeof v!=='string'||v.length>max)throw invalid('Invalid '+k+'.');return v.trim()||null;};
 const status=str('status',20);
 if(status&&!['Active','Inactive','Paused'].includes(status))throw invalid('Invalid seller status.');
 const marketplace=str('marketplace',50);
 if(marketplace&&!Object.hasOwn(MARKETPLACES,market(marketplace)))throw invalid('Unsupported marketplace.');
 const manager=str('manager',50);if(manager&&/[,\s*]/.test(manager))throw invalid('Invalid manager.');
 // Existing consumers request 500/1000/5000. Bound rather than silently returning
 // an unlabelled huge list: page metadata always reports the effective limit.
 const requestedLimit=int(query.limit,200,1,100000,'page size');
 const limit=Math.min(requestedLimit,1000),page=int(query.page,1,1,1000000,'page');
 return {page,limit,status,marketplace:marketplace?market(marketplace):null,manager,search:str('search',200)};
}
// Trusted SQL identifiers only. Reuse the exact same normalization for scope,
// filtering, sorting and aggregate groups without rewriting stored identities.
function marketplaceSql(alias='S'){
 if(!/^[A-Za-z][A-Za-z0-9_]*$/.test(alias))throw new Error('Invalid seller SQL alias.');
 const value='LOWER(LTRIM(RTRIM('+alias+'.Marketplace)))';
 return "CASE WHEN "+value+" IN ('amazon','amazon india','amazon_in','amazon-in') THEN 'amazon.in' ELSE "+value+' END';
}
function bindScope(req,sql,user,filters={},alias='S'){
 const scope=strictScope(user,undefined);let where=' WHERE 1=1';
 if(filters.marketplace)assertMarket(user,filters.marketplace);
 if(scope.empty)return ' WHERE 1=0';
 if(!scope.unrestricted){
  req.input('scopeIds',sql.NVarChar(sql.MAX),JSON.stringify([...new Set(scope.sellerIds)]));
  where+=' AND '+alias+'.Id IN (SELECT value FROM OPENJSON(@scopeIds))';
 }
 const markets=marketScope(user);
 const expr=marketplaceSql(alias);
 if(markets){req.input('allowedMarkets',sql.NVarChar(sql.MAX),JSON.stringify(markets));where+=' AND '+expr+' IN (SELECT value FROM OPENJSON(@allowedMarkets))';}
 if(filters.marketplace){assertMarket(user,filters.marketplace);req.input('marketplace',sql.NVarChar,filters.marketplace);where+=' AND '+expr+'=@marketplace';}
 if(filters.status){req.input('active',sql.Bit,filters.status==='Active');where+=' AND ISNULL('+alias+'.IsActive,0)=@active';}
 if(filters.manager){req.input('manager',sql.VarChar,filters.manager);where+=' AND EXISTS(SELECT 1 FROM dbo.UserSellers us WHERE us.SellerId='+alias+'.Id AND us.UserId=@manager)';}
 // SQL Server treats ] literally outside a bracket expression. Wrapping it in
 // []] does not escape it; only the opening bracket, % and _ need protection.
 if(filters.search){req.input('search',sql.NVarChar,'%'+filters.search.replace(/[\[%_]/g,c=>'['+c+']')+'%');where+=' AND ('+alias+'.Name LIKE @search OR '+alias+'.SellerId LIKE @search)';}
 return where;
}
async function checkedSeller({pool,sql,user,id,lock=false,active=false}){
 explicitSeller(user,id);
 const row=(await pool.request().input('id',sql.VarChar,id).query('SELECT Id,Name,Marketplace,IsActive,SellerId FROM dbo.Sellers '+(lock?'WITH (UPDLOCK,HOLDLOCK) ':'')+'WHERE Id=@id')).recordset[0];
 if(!row)throw new AdsScopeError('seller_not_found','Seller not found.',404);
 assertMarket(user,row.Marketplace);
 if(active&&!row.IsActive)throw conflict('Seller is paused. Resume the seller before starting synchronization.');
 return row;
}
const CONFIG_FIELDS=['plan','scrapeLimit','liveSyncClientId','liveSyncClientSecret','partnerTag','liveSyncEnabled'];
function validateWrite(user,body,{create=false}={}){
 if(!body||typeof body!=='object'||Array.isArray(body))throw invalid('Invalid seller payload.');
 const out={};
 const fields={name:255,email:255,marketplace:50,sellerId:100,plan:500,liveSyncClientId:500,liveSyncClientSecret:500,partnerTag:200,poCode:100,dfCode:100,warehouseCode:255};
 const allowed=new Set([...Object.keys(fields),'isActive','status','isPriority','liveSyncEnabled','scrapeLimit','assignedUserIds','taskRouting']);
 for(const k of Object.keys(body))if(!allowed.has(k))throw invalid('Unsupported seller field: '+k+'.');
 for(const [k,max] of Object.entries(fields)){
  if(body[k]===undefined)continue;
  const v=body[k];
  if(v!==null&&typeof v!=='string'||typeof v==='string'&&v.length>max)throw invalid('Invalid '+k+'.');
  // Credential values are opaque and must never be sanitized/truncated.
  out[k]=k==='liveSyncClientSecret'||k==='liveSyncClientId'?v:v?.trim()||null;
 }
 if(create||out.name!==undefined){if(!out.name||out.name.length<2)throw invalid('Seller name is required.');}
 if(create||out.marketplace!==undefined){
  out.marketplace=market(out.marketplace);
  if(!Object.hasOwn(MARKETPLACES,out.marketplace))throw invalid('Unsupported marketplace.');
  assertMarket(user,out.marketplace);
 }
 if((create&&out.marketplace==='amazon.in'||out.sellerId!==undefined&&out.marketplace==='amazon.in')&&!out.sellerId)throw invalid('Amazon merchant ID is required.');
 if(out.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email))throw invalid('Invalid seller email.');
 for(const k of ['isActive','isPriority','liveSyncEnabled'])if(body[k]!==undefined){if(typeof body[k]!=='boolean')throw invalid('Invalid '+k+'.');out[k]=body[k];}
 if(body.status!==undefined){
  if(!['Active','Paused','Inactive'].includes(body.status))throw invalid('Invalid seller status.');
  const active=body.status==='Active';
  if(out.isActive!==undefined&&out.isActive!==active)throw invalid('Conflicting seller status.');
  out.isActive=active;
 }
 if(body.scrapeLimit!==undefined){if(!Number.isInteger(body.scrapeLimit)||body.scrapeLimit<0||body.scrapeLimit>1000000)throw invalid('Invalid scrape limit.');out.scrapeLimit=body.scrapeLimit;}
 if(body.assignedUserIds!==undefined){
  if(!globalUser(user))throw deny('Manager assignments require global seller access.');
  if(!Array.isArray(body.assignedUserIds)||body.assignedUserIds.length>500||body.assignedUserIds.some(id=>typeof id!=='string'||!id||id.length>50||/[,\s*]/.test(id)))throw invalid('Invalid manager assignments.');
  out.assignedUserIds=[...new Set(body.assignedUserIds)];
 }
 if(body.taskRouting!==undefined){
  if(!globalUser(user)||!has(user,'tasks_manage'))throw deny('Task owner assignment requires global seller and task management access.');
  const pair=body.taskRouting;
  if(pair===null)out.taskRouting=null;
  else{
   const valid=id=>typeof id==='string'&&id.length>0&&id.length<=50&&!/[,\s*\x00-\x1f\x7f]/.test(id);
   if(!pair||typeof pair!=='object'||Array.isArray(pair)||
     Object.keys(pair).sort().join(',')!=='assigneeId,reviewerId'||
     !valid(pair.assigneeId)||!valid(pair.reviewerId)||pair.assigneeId===pair.reviewerId)
    throw invalid('Choose one assigned employee and a different direct supervisor.');
   out.taskRouting={assigneeId:pair.assigneeId,reviewerId:pair.reviewerId};
  }
 }
 if(create&&!globalUser(user))throw deny('Creating sellers requires global seller access.');
 if(CONFIG_FIELDS.some(k=>Object.hasOwn(out,k)))assertCredentialWrite(user);
 if(out.email!==undefined&&!contactAllowed(user))throw deny('Seller contact management requires global seller access.');
 if(out.isPriority!==undefined&&!globalUser(user))throw deny('Priority configuration requires global seller access.');
 if(!create&&Object.keys(out).length===0)throw invalid('No seller changes supplied.');
 return out;
}
function publicSeller(row,user){
 // Never spread database rows into a response. Credentials, settings and
 // future columns are excluded by default.
 const p={_id:row.Id,name:row.Name,marketplace:row.Marketplace,sellerId:row.SellerId,status:row.IsActive?'Active':'Inactive',isActive:!!row.IsActive,isPriority:!!row.IsPriority,plan:row.Plan,sellerPlan:row.Plan,scrapeLimit:row.ScrapeLimit,createdAt:row.CreatedAt,updatedAt:row.UpdatedAt,lastScraped:row.LastScrapedAt,lastSyncAt:row.LastSyncAt??null,liveSyncEnabled:!!row.LiveSyncEnabled,liveSyncConfigured:!!row.LiveSyncConfigured,poCode:row.PoCode||'',dfCode:row.DfCode||'',warehouseCode:row.WarehouseCode||''};
 if(contactAllowed(user))p.email=row.Email||'';
 // Remote task identifiers are not credentials but are integration metadata.
 return p;
}
function sendError(res,e){
 if(res.headersSent)return;
 const status=e instanceof AdsScopeError?e.status:([2601,2627].includes(e.number)?409:500);
 if(status===500)console.error('[seller operation failed]',e.code||e.name||'unknown',e.number||'');
 res.status(status).json({success:false,error:e instanceof AdsScopeError?e.message:status===409?'Seller identity already exists.':'Seller operation unavailable.'});
}
module.exports={MARKETPLACES,has,globalUser,marketScope,assertMarket,assertGlobal,assertCredentialWrite,contactAllowed,market,marketplaceSql,parseFilters,bindScope,checkedSeller,validateWrite,publicSeller,sendError,deny,invalid,conflict};
