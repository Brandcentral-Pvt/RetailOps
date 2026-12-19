'use strict';
const {sql,getPool,generateId,withTransaction}=require('../database/db');
const security=require('../services/sellerSecurity');
const reads=require('../services/sellerReadService');
const {AdsScopeError}=require('../services/adsCanonicalScope');
const {normalizeRoleName}=require('../utils/roleUtils');
const {SELECT_COLUMNS,managerRole}=reads;
const noStore=res=>res.set?.('Cache-Control','private, no-store');
// Compatibility hook for existing ASIN/import callers; no seller payload cache.
exports.clearSellerCache=()=>{};
const error=(res,e)=>security.sendError(res,e);
const reqIds=(request,name,ids)=>request.input(name,sql.NVarChar(sql.MAX),JSON.stringify(ids));
const requireManage=user=>{if(!security.has(user,'seller_manage'))throw security.deny();};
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
 const session=reads.createReadSession(req,res);
 try{
  const filters=reads.parseReadQuery(req.query),pool=await getPool();
  const data=await reads.getSellers({pool,sql,user:req.user,filters,session});
  if(!session.aborted)return res.json({success:true,data});
 }catch(e){if(!session.aborted)return error(res,e);}
 finally{session.dispose();}
};
exports.getSellerStats=async(req,res)=>{
 noStore(res);
 const session=reads.createReadSession(req,res);
 try{
  const filters=reads.parseReadQuery(req.query),pool=await getPool();
  const data=await reads.getStats({pool,sql,user:req.user,filters,session});
  if(!session.aborted)return res.json({success:true,data});
 }catch(e){if(!session.aborted)return error(res,e);}
 finally{session.dispose();}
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
// Task ownership is distinct from UserSellers access memberships. The selected
// pair is approved by a global seller and task manager and checked again when
// the Rulesets engine creates work.
async function setTaskOwner(tx,sellerId,pair,actorId){
 const base=tx.request().input('seller',sql.VarChar(50),sellerId);
 if(pair===null){
  await base.query('DELETE FROM dbo.SellerTaskOwners WHERE SellerId=@seller;');
  return;
 }
 const permitted=(await tx.request().input('seller',sql.VarChar(50),sellerId)
  .input('employee',sql.VarChar(50),pair.assigneeId)
  .input('reviewer',sql.VarChar(50),pair.reviewerId).query(`
    SELECT COUNT_BIG(*) AS number FROM dbo.UserSellers us WITH(HOLDLOCK)
    JOIN dbo.UserSupervisors sp WITH(HOLDLOCK) ON sp.UserId=us.UserId
    JOIN dbo.Users e WITH(HOLDLOCK) ON e.Id=us.UserId
    JOIN dbo.Users r WITH(HOLDLOCK) ON r.Id=sp.SupervisorId
    WHERE us.SellerId=@seller AND us.UserId=@employee AND sp.SupervisorId=@reviewer
      AND e.IsActive=1 AND r.IsActive=1 AND e.Id<>r.Id;`)).recordset[0];
 if(Number(permitted?.number)!==1)throw security.conflict('The selected employee is not assigned to this seller or their supervisor mapping has changed.');
 await tx.request().input('seller',sql.VarChar(50),sellerId)
   .input('employee',sql.VarChar(50),pair.assigneeId)
   .input('reviewer',sql.VarChar(50),pair.reviewerId)
   .input('actor',sql.VarChar(50),actorId).query(`
      UPDATE dbo.SellerTaskOwners WITH(UPDLOCK,HOLDLOCK)
      SET AssigneeId=@employee,ReviewerId=@reviewer,UpdatedBy=@actor,UpdatedAtUtc=SYSUTCDATETIME()
      WHERE SellerId=@seller;
      IF @@ROWCOUNT=0
        INSERT dbo.SellerTaskOwners(SellerId,AssigneeId,ReviewerId,UpdatedBy)
        VALUES(@seller,@employee,@reviewer,@actor);`);
}

// Auto-assign primary task owner when a seller has exactly one eligible
// employee+supervisor pair and no task routing was explicitly supplied.
// Prevents sellers from being marked AMBIGUOUS in rule evaluation.
async function autoAssignTaskOwner(tx,sellerId,actorId){
  // A normal seller profile edit must never silently override an approved
  // task owner. Lock even a missing mapping against concurrent owner writes.
  const current=(await tx.request().input('seller',sql.VarChar(50),sellerId).query(
    'SELECT AssigneeId FROM dbo.SellerTaskOwners WITH(UPDLOCK,HOLDLOCK) WHERE SellerId=@seller;')).recordset;
  if(current.length) return false;
  const pairs=await tx.request().input('seller',sql.VarChar(50),sellerId).query(`
    SELECT TOP(2) us.UserId AS assigneeId,sp.SupervisorId AS reviewerId
    FROM dbo.UserSellers us
    JOIN dbo.UserSupervisors sp ON sp.UserId=us.UserId
    WHERE us.SellerId=@seller
      AND EXISTS (SELECT 1 FROM dbo.Users e WHERE e.Id=us.UserId AND e.IsActive=1)
      AND EXISTS (SELECT 1 FROM dbo.Users r WHERE r.Id=sp.SupervisorId AND r.IsActive=1)
      AND us.UserId<>sp.SupervisorId`);
  if(pairs.recordset.length!==1) return false;
  await setTaskOwner(tx,sellerId,pairs.recordset[0],actorId);
  return true;
}
exports.getTaskOwnerOptions=async(req,res)=>{
 noStore(res);
 try{
  requireManage(req.user);
  if(!security.globalUser(req.user)||!security.has(req.user,'tasks_manage'))throw security.deny();
  const pool=await getPool(),sellerId=req.params.id;
  await security.checkedSeller({pool,sql,user:req.user,id:sellerId});
  const rows=(await pool.request().input('seller',sql.VarChar(50),sellerId).query(`
    SELECT TOP(201) us.UserId AS assigneeId,
      CONCAT(LTRIM(RTRIM(COALESCE(e.FirstName,''))),' ',LTRIM(RTRIM(COALESCE(e.LastName,'')))) AS assigneeName,
      sp.SupervisorId AS reviewerId,
      CONCAT(LTRIM(RTRIM(COALESCE(r.FirstName,''))),' ',LTRIM(RTRIM(COALESCE(r.LastName,'')))) AS reviewerName
    FROM dbo.UserSellers us JOIN dbo.UserSupervisors sp ON sp.UserId=us.UserId
    JOIN dbo.Users e ON e.Id=us.UserId JOIN dbo.Users r ON r.Id=sp.SupervisorId
    WHERE us.SellerId=@seller AND e.IsActive=1 AND r.IsActive=1 AND e.Id<>r.Id
    ORDER BY us.UserId,sp.SupervisorId;`)).recordset;
  if(rows.length>200)throw security.conflict('More than 200 possible owner pairs. Reduce direct seller memberships first.');
  const current=(await pool.request().input('seller',sql.VarChar(50),sellerId)
    .query('SELECT AssigneeId AS assigneeId,ReviewerId AS reviewerId FROM dbo.SellerTaskOwners WHERE SellerId=@seller;')).recordset[0]||null;
  res.json({success:true,data:{current,options:rows}});
 }catch(e){return error(res,e);}
};

const FIELDS={
 name:['Name',sql.NVarChar],email:['Email',sql.NVarChar],marketplace:['Marketplace',sql.NVarChar],sellerId:['SellerId',sql.NVarChar],
 isActive:['IsActive',sql.Bit],isPriority:['IsPriority',sql.Bit],plan:['[Plan]',sql.NVarChar],scrapeLimit:['ScrapeLimit',sql.Int],
 liveSyncClientId:['LiveSyncClientId',sql.NVarChar],liveSyncClientSecret:['LiveSyncClientSecret',sql.NVarChar],partnerTag:['PartnerTag',sql.NVarChar],liveSyncEnabled:['LiveSyncEnabled',sql.Bit],
 poCode:['PoCode',sql.NVarChar],dfCode:['DfCode',sql.NVarChar],warehouseCode:['WarehouseCode',sql.NVarChar]
};
function bindWrite(request,values){
 const assignments=[],columns=[],params=[];
 for(const [k,[column,type]] of Object.entries(FIELDS)){
  if(!Object.hasOwn(values,k))continue;
  request.input(k,type,values[k]);assignments.push(column+'=@'+k);columns.push(column);params.push('@'+k);
 }
 return {assignments,columns,params};
}
async function postCommit(user,id,name,marketplace,type,changes,taskRoutingChanged=false){
 // No external effects run before commit. A notification failure cannot
 // change a committed mutation into a misleading HTTP failure.
 try{await require('../services/SystemLogService').log({type,entityType:'SELLER',entityId:id,entityTitle:name,user:user.Id||user._id,description:type+' seller profile: '+name,metadata:{addedManagerIds:changes.added.map(m=>m.Id),removedManagerIds:changes.removed.map(m=>m.Id),taskRoutingChanged}});}catch(e){console.warn('[seller audit notification failed]',e.code||e.name);}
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
    if(v.taskRouting!==undefined)await setTaskOwner(tx,id,v.taskRouting,req.user.Id||req.user._id);
    else if(security.has(req.user,'tasks_manage')&&security.globalUser(req.user))await autoAssignTaskOwner(tx,id,req.user.Id||req.user._id);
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
    if(v.assignedUserIds!==undefined&&v.taskRouting===undefined){
      const prior=(await tx.request().input('seller',sql.VarChar(50),id).query(
        'SELECT AssigneeId FROM dbo.SellerTaskOwners WITH(UPDLOCK,HOLDLOCK) WHERE SellerId=@seller;')).recordset[0];
      if(prior && changes.removed.some(person=>person.Id===prior.AssigneeId))
        throw security.conflict('Select a new primary task owner before removing the current owner from this seller.');
    }
    let ownerChanged=v.taskRouting!==undefined;
    if(v.taskRouting!==undefined)await setTaskOwner(tx,id,v.taskRouting,req.user.Id||req.user._id);
    else if(security.has(req.user,'tasks_manage')&&security.globalUser(req.user))
      ownerChanged=await autoAssignTaskOwner(tx,id,req.user.Id||req.user._id);
    return {changes,name:v.name||current.Name,marketplace:current.Marketplace,taskRoutingChanged:ownerChanged};
  });
  res.json({success:true});
  await postCommit(req.user,id,saved.name,saved.marketplace,'UPDATE',saved.changes,saved.taskRoutingChanged);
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
 return res.status(409).json({success:false,code:'seller_import_preview_required',error:'Seller onboarding now requires a saved CSV preview and explicit confirmation. Refresh the application and use Import sellers.'});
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
