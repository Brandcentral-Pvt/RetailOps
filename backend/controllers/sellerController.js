'use strict';
const {sql,getPool,generateId,withTransaction}=require('../database/db');
const security=require('../services/sellerSecurity');
const {AdsScopeError}=require('../services/adsCanonicalScope');
const {normalizeRoleName}=require('../utils/roleUtils');
const MANAGER_ROLES=new Set(['brand_manager','manager','operational_manager','admin','super_admin','developer']);
const SELECT_COLUMNS="S.Id,S.Name,S.Email,S.Marketplace,S.SellerId,S.OctoparseId,S.IsActive,S.IsPriority,S.[Plan],S.ScrapeLimit,S.CreatedAt,S.UpdatedAt,S.LastScrapedAt,S.LiveSyncEnabled,CASE WHEN NULLIF(S.LiveSyncClientId,'') IS NOT NULL AND NULLIF(S.LiveSyncClientSecret,'') IS NOT NULL THEN 1 ELSE 0 END AS LiveSyncConfigured";
const noStore=res=>res.set?.('Cache-Control','private, no-store');
// Compatibility hook for existing ASIN/import callers; no seller payload cache.
exports.clearSellerCache=()=>{};
const error=(res,e)=>security.sendError(res,e);
const reqIds=(request,name,ids)=>request.input(name,sql.NVarChar(sql.MAX),JSON.stringify(ids));
const scoped=(pool,user,filters)=>{const request=pool.request();return {request,where:security.bindScope(request,sql,user,filters)};};
const requireManage=user=>{if(!security.has(user,'seller_manage'))throw security.deny();};
const managerRole=row=>MANAGER_ROLES.has(normalizeRoleName(row.RoleName));
async function managerRows(pool,ids){
 if(!ids.length)return [];
 return (await reqIds(pool.request(),'ids',ids).query(`
 SELECT u.Id,u.FirstName,u.LastName,u.Email,u.IsActive,r.Name AS RoleName,us.SellerId
 FROM dbo.UserSellers us JOIN dbo.Users u ON u.Id=us.UserId LEFT JOIN dbo.Roles r ON r.Id=u.RoleId
 WHERE us.SellerId IN (SELECT value FROM OPENJSON(@ids))`)).recordset;
}
async function enrich(pool,rows,user){
 if(!rows.length)return [];
 const ids=rows.map(s=>s.Id);
 const [people,counts]=await Promise.all([
  managerRows(pool,ids),
  reqIds(pool.request(),'ids',ids).query(`SELECT SellerId,COUNT_BIG(*) AS totalAsins,
  COUNT_BIG(CASE WHEN Status IN ('Active','Scraping') THEN 1 END) AS activeAsins
  FROM dbo.Asins WHERE SellerId IN (SELECT value FROM OPENJSON(@ids)) GROUP BY SellerId`)
 ]);
 const managers=new Map(),stats=new Map(counts.recordset.map(r=>[r.SellerId,r]));
 for(const row of people.filter(managerRole)){
  if(!managers.has(row.SellerId))managers.set(row.SellerId,[]);
  const m={_id:row.Id,firstName:row.FirstName,lastName:row.LastName,isActive:!!row.IsActive};
  if(security.contactAllowed(user))m.email=row.Email;
  managers.get(row.SellerId).push(m);
 }
 return rows.map(row=>({...security.publicSeller(row,user),managers:managers.get(row.Id)||[],totalAsins:Number(stats.get(row.Id)?.totalAsins??0),activeAsins:Number(stats.get(row.Id)?.activeAsins??0)}));
}
exports.getSellers=async(req,res)=>{
 noStore(res);
 try{
  const filters=security.parseFilters(req.query),pool=await getPool();
  const {request,where}=scoped(pool,req.user,filters);
  const total=Number((await request.query('SELECT COUNT_BIG(*) AS total FROM dbo.Sellers S'+where)).recordset[0].total);
  const rows=(await request.input('offset',sql.Int,(filters.page-1)*filters.limit).input('limit',sql.Int,filters.limit).query(
   'SELECT '+SELECT_COLUMNS+' FROM dbo.Sellers S'+where+' ORDER BY S.Name,S.Id OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY')).recordset;
  const sellers=await enrich(pool,rows,req.user);
  return res.json({success:true,data:{sellers,pagination:{page:filters.page,limit:filters.limit,total,totalPages:Math.ceil(total/filters.limit)}}});
 }catch(e){return error(res,e);}
};
exports.getSellerStats=async(req,res)=>{
 noStore(res);
 try{
  const filters=security.parseFilters(req.query),pool=await getPool();
  const {request,where}=scoped(pool,req.user,filters);
  const result=await request.query(`
  SET NOCOUNT ON;
  SELECT S.Id,S.IsActive,S.Marketplace,S.LastScrapedAt INTO #SellerStatsScope FROM dbo.Sellers S ${where};
  SELECT COUNT_BIG(*) AS totalStores,COUNT_BIG(CASE WHEN IsActive=1 THEN 1 END) AS activeStores,
   COUNT_BIG(CASE WHEN ISNULL(IsActive,0)=0 THEN 1 END) AS pausedStores,COUNT(DISTINCT Marketplace) AS marketplaces,
   COUNT_BIG(CASE WHEN LastScrapedAt BETWEEN DATEADD(hour,-24,dbo.GetEnvDate()) AND dbo.GetEnvDate() THEN 1 END) AS activeToday
  FROM #SellerStatsScope;
  SELECT COUNT_BIG(*) AS totalAsins,COUNT_BIG(CASE WHEN A.Status IN ('Active','Scraping') THEN 1 END) AS activeAsins
  FROM dbo.Asins A JOIN #SellerStatsScope S ON S.Id=A.SellerId;
  DROP TABLE #SellerStatsScope;`);
  const data={...result.recordsets[0][0],...result.recordsets[1][0]};
  return res.json({success:true,data:Object.fromEntries(Object.entries(data).map(([k,v])=>[k,Number(v??0)]))});
 }catch(e){return error(res,e);}
};
exports.getSeller=async(req,res)=>{
 noStore(res);
 try{
  const pool=await getPool(),id=req.params.id,filters=security.parseFilters(req.query);
  await security.checkedSeller({pool,sql,user:req.user,id});
  const row=(await pool.request().input('id',sql.VarChar,id).query('SELECT '+SELECT_COLUMNS+' FROM dbo.Sellers S WHERE S.Id=@id')).recordset[0];
  if(!row)throw new AdsScopeError('seller_not_found','Seller not found.',404);
  const [seller]=await enrich(pool,[row],req.user);
  // Bounded explicit product fields rather than returning an entire database row.
  const limit=Math.min(filters.limit,200);
  const rows=(await pool.request().input('id',sql.VarChar,id).input('offset',sql.Int,(filters.page-1)*limit).input('limit',sql.Int,limit).query(
   'SELECT Id,AsinCode,Title,Sku,Status,Marketplace,AvailabilityStatus,CurrentPrice,LastScrapedAt FROM dbo.Asins WHERE SellerId=@id ORDER BY CreatedAt DESC,Id OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY')).recordset;
  return res.json({seller,asins:rows.map(a=>({_id:a.Id,Id:a.Id,AsinCode:a.AsinCode,Title:a.Title,Sku:a.Sku,Status:a.Status,Marketplace:a.Marketplace,AvailabilityStatus:a.AvailabilityStatus,CurrentPrice:a.CurrentPrice,LastScrapedAt:a.LastScrapedAt})),pagination:{page:filters.page,limit,total:seller.totalAsins,totalPages:Math.ceil(seller.totalAsins/limit)}});
 }catch(e){return error(res,e);}
};
async function resolveManagers(tx,ids){
 if(!ids.length)return [];
 const rows=(await reqIds(tx.request(),'ids',ids).query(`
 SELECT u.Id,u.FirstName,u.LastName,u.Email,u.IsActive,r.Name AS RoleName
 FROM dbo.Users u WITH (UPDLOCK,HOLDLOCK) JOIN dbo.Roles r ON r.Id=u.RoleId
 WHERE u.Id IN (SELECT value FROM OPENJSON(@ids))`)).recordset;
 if(rows.length!==ids.length||rows.some(u=>!u.IsActive||!managerRole(u)))throw security.invalid('Every selected manager must be active and eligible.');
 return rows;
}
async function replaceManagers(tx,id,ids){
 const desired=await resolveManagers(tx,ids);
 const previous=(await managerRows(tx,[id])).filter(managerRole);
 const old=new Set(previous.map(m=>m.Id)),next=new Set(desired.map(m=>m.Id));
 const removed=previous.filter(m=>!next.has(m.Id)),added=desired.filter(m=>!old.has(m.Id));
 // Only manager mappings are replaced. Other direct assignments remain.
 if(removed.length)await reqIds(tx.request().input('id',sql.VarChar,id),'removed',removed.map(u=>u.Id)).query('DELETE FROM dbo.UserSellers WHERE SellerId=@id AND UserId IN (SELECT value FROM OPENJSON(@removed))');
 if(added.length)await reqIds(tx.request().input('id',sql.VarChar,id),'added',added.map(u=>u.Id)).query('INSERT INTO dbo.UserSellers(UserId,SellerId) SELECT value,@id FROM OPENJSON(@added)');
 return {added,removed};
}
const FIELDS={
 name:['Name',sql.NVarChar],email:['Email',sql.NVarChar],marketplace:['Marketplace',sql.NVarChar],sellerId:['SellerId',sql.NVarChar],
 isActive:['IsActive',sql.Bit],isPriority:['IsPriority',sql.Bit],octoparseId:['OctoparseId',sql.NVarChar],plan:['[Plan]',sql.NVarChar],scrapeLimit:['ScrapeLimit',sql.Int],
 liveSyncClientId:['LiveSyncClientId',sql.NVarChar],liveSyncClientSecret:['LiveSyncClientSecret',sql.NVarChar],partnerTag:['PartnerTag',sql.NVarChar],liveSyncEnabled:['LiveSyncEnabled',sql.Bit]
};
function bindWrite(request,values){
 const assignments=[],columns=[],params=[];
 for(const [k,[column,type]] of Object.entries(FIELDS)){
  if(!Object.hasOwn(values,k))continue;
  request.input(k,type,values[k]);assignments.push(column+'=@'+k);columns.push(column);params.push('@'+k);
 }
 return {assignments,columns,params};
}
async function postCommit(user,id,name,marketplace,type,changes){
 // No external effects run before commit. A notification failure cannot
 // change a committed mutation into a misleading HTTP failure.
 try{await require('../services/SystemLogService').log({type,entityType:'SELLER',entityId:id,entityTitle:name,user:user.Id||user._id,description:type+' seller profile: '+name,metadata:{addedManagerIds:changes.added.map(m=>m.Id),removedManagerIds:changes.removed.map(m=>m.Id)}});}catch(e){console.warn('[seller audit notification failed]',e.code||e.name);}
 try{
  const emailService=require('../services/emailService'),{brandAssigned,brandRemoved}=require('../emails');
  const baseUrl=process.env.APP_URL||process.env.FRONTEND_URL||process.env.DASHBOARD_URL||'https://data.brandcentral.in';
  for(const [list,template,subject] of [[changes.added,brandAssigned,'Assigned to '],[changes.removed,brandRemoved,'Removed from ']]){
   for(const m of list)if(m.Email)await emailService.send({to:m.Email,subject:subject+name,html:template({userName:m.FirstName+' '+m.LastName,sellerName:name,marketplace,changedBy:user.FirstName||'Administrator',baseUrl})}).catch(()=>{});
  }
 }catch(e){console.warn('[seller assignment notification failed]',e.code||e.name);}
}
exports.createSeller=async(req,res)=>{
 noStore(res);
 try{
  requireManage(req.user);
  const v=security.validateWrite(req.user,req.body,{create:true});
  if(!v.sellerId)throw security.invalid('External seller identifier is required.');
  const id=generateId();
  const created=await withTransaction(async tx=>{
   const values={isActive:true,isPriority:false,plan:'Starter',scrapeLimit:100,liveSyncEnabled:false,...v};
   if(Boolean(values.liveSyncClientId)!==Boolean(values.liveSyncClientSecret))throw security.invalid('Supply both integration credentials or neither.');
   const request=tx.request().input('id',sql.VarChar,id),bound=bindWrite(request,values);
   await request.query('INSERT INTO dbo.Sellers(Id,'+bound.columns.join(',')+',CreatedAt,UpdatedAt) VALUES(@id,'+bound.params.join(',')+',dbo.GetEnvDate(),dbo.GetEnvDate())');
   const changes=await replaceManagers(tx,id,v.assignedUserIds||[]);
   const row=(await tx.request().input('id',sql.VarChar,id).query('SELECT '+SELECT_COLUMNS+' FROM dbo.Sellers S WHERE S.Id=@id')).recordset[0];
   return {changes,data:{...security.publicSeller(row,req.user),managers:changes.added.map(m=>({_id:m.Id,firstName:m.FirstName,lastName:m.LastName,...(security.contactAllowed(req.user)?{email:m.Email}:{})})),totalAsins:0,activeAsins:0}};
  });
  res.status(201).json({success:true,data:created.data});
  await postCommit(req.user,id,v.name,v.marketplace,'CREATE',created.changes);
 }catch(e){return error(res,e);}
};
async function lifecycle(tx,id,before,after){
 if(Boolean(before)===Boolean(after))return;
 if(!after){
  // In-flight sync must finish before we archive its catalog. Never overwrite
  // independently archived/inactive rows or their history.
  const busy=(await tx.request().input('id',sql.VarChar,id).query("SELECT TOP(1) Id FROM dbo.Asins WITH(UPDLOCK,HOLDLOCK) WHERE SellerId=@id AND Status='Scraping'")).recordset[0];
  if(busy)throw security.conflict('A catalog synchronization is in progress. Retry after it finishes.');
  await tx.request().input('id',sql.VarChar,id).query("UPDATE dbo.Asins SET SellerPausePreviousStatus=Status,SellerPauseOwned=1,Status='Archived',UpdatedAt=dbo.GetEnvDate() WHERE SellerId=@id AND SellerPauseOwned=0 AND (Status IS NULL OR Status NOT IN ('Inactive','Archived'))");
 }else{
  await tx.request().input('id',sql.VarChar,id).query("UPDATE dbo.Asins SET Status=CASE WHEN Status='Archived' THEN SellerPausePreviousStatus ELSE Status END,SellerPausePreviousStatus=NULL,SellerPauseOwned=0,UpdatedAt=dbo.GetEnvDate() WHERE SellerId=@id AND SellerPauseOwned=1");
 }
}
exports.updateSeller=async(req,res)=>{
 noStore(res);
 try{
  requireManage(req.user);
  const id=req.params.id,v=security.validateWrite(req.user,req.body);
  const saved=await withTransaction(async tx=>{
   const current=await security.checkedSeller({pool:tx,sql,user:req.user,id,lock:true});
   // Marketplace/merchant identity keys already participate in financial and
   // catalog ownership. Re-keying requires a separate explicit migration.
   if(v.marketplace!==undefined&&v.marketplace!==security.market(current.Marketplace)||v.sellerId!==undefined&&v.sellerId!==current.SellerId)throw security.conflict('Seller identity cannot be changed here. A controlled identity migration is required.');
   delete v.marketplace;delete v.sellerId;
   if(v.liveSyncEnabled!==undefined||v.liveSyncClientId!==undefined||v.liveSyncClientSecret!==undefined){
    const existing=(await tx.request().input('id',sql.VarChar,id).query("SELECT LiveSyncEnabled,CASE WHEN NULLIF(LiveSyncClientId,'') IS NOT NULL THEN 1 ELSE 0 END AS HasId,CASE WHEN NULLIF(LiveSyncClientSecret,'') IS NOT NULL THEN 1 ELSE 0 END AS HasSecret FROM dbo.Sellers WHERE Id=@id")).recordset[0];
    if((v.liveSyncClientId!==undefined||v.liveSyncClientSecret!==undefined)&&Boolean(v.liveSyncClientId===undefined?existing.HasId:v.liveSyncClientId)!==Boolean(v.liveSyncClientSecret===undefined?existing.HasSecret:v.liveSyncClientSecret))throw security.invalid('Supply both integration credentials or neither.');
   }
   if(v.isActive!==undefined)await lifecycle(tx,id,current.IsActive,v.isActive);
   const request=tx.request().input('id',sql.VarChar,id),bound=bindWrite(request,v);
   if(bound.assignments.length)await request.query('UPDATE dbo.Sellers SET '+bound.assignments.join(',')+',UpdatedAt=dbo.GetEnvDate() WHERE Id=@id');
   const changes=v.assignedUserIds===undefined?{added:[],removed:[]}:await replaceManagers(tx,id,v.assignedUserIds);
   return {changes,name:v.name||current.Name,marketplace:current.Marketplace};
  });
  res.json({success:true});
  await postCommit(req.user,id,saved.name,saved.marketplace,'UPDATE',saved.changes);
 }catch(e){return error(res,e);}
};
exports.deleteSeller=async(req,res)=>{
 noStore(res);
 try{
  requireManage(req.user);
  const pool=await getPool();
  await security.checkedSeller({pool,sql,user:req.user,id:req.params.id});
  throw security.conflict('Permanent seller deletion is disabled to protect catalog, financial and task history. Pause the seller instead.');
 }catch(e){return error(res,e);}
};
exports.importSellers=async(req,res)=>{
 noStore(res);
 return res.status(501).json({success:false,error:'Seller bulk onboarding is not implemented yet.'});
};
exports.lifecycle=lifecycle;
exports.replaceManagers=replaceManagers;

exports.getSellerOptions=async(req,res)=>{
 noStore(res);
 try{
  const pool=await getPool(),user=req.user;
  const canAssign=security.globalUser(user)&&security.has(user,'seller_manage');
  let request=pool.request(),where='';
  if(!canAssign){
   where=security.bindScope(request,sql,user,{});
   where=' AND EXISTS(SELECT 1 FROM dbo.UserSellers us JOIN dbo.Sellers S ON S.Id=us.SellerId'+where+' AND us.UserId=u.Id)';
  }
  const rows=(await request.query("SELECT DISTINCT u.Id,u.FirstName,u.LastName,u.Email,u.IsActive,r.Name AS RoleName FROM dbo.Users u JOIN dbo.Roles r ON r.Id=u.RoleId WHERE u.IsActive=1"+where+" ORDER BY u.FirstName,u.LastName,u.Id")).recordset;
  return res.json({success:true,data:rows.filter(managerRole).map(u=>({_id:u.Id,firstName:u.FirstName,lastName:u.LastName,role:{name:normalizeRoleName(u.RoleName)},...(security.contactAllowed(user)?{email:u.Email}:{})}))});
 }catch(e){return error(res,e);}
};
