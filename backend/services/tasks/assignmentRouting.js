'use strict';
const {invalid,conflict,forbidden}=require('./corePersistence');
const {grant}=require('./currentAccess');
const {id}=require('./canonicalContracts');
const scope=require('./r25Scope');
const routing=require('./r25RoutingPolicy');
const {sellerDiagnostics}=require('./routingDiagnostics');
const DENIED=new Set(['TASK_FOUNDATION_FORBIDDEN','TASKS_CORE_FORBIDDEN']);
function sellerIds(input){
 if(!Array.isArray(input)||input.length<1||input.length>20||new Set(input).size!==input.length)throw invalid('Choose one to twenty distinct sellers.');
 return input.map(id).sort();
}
function routeError(){return conflict('The assigned employee or supervisor mapping is missing or has changed. Review seller ownership and supervisor setup.');}
// Authoritative relationships checked inside the same serializable transaction.
async function assertAssignmentRouting(tx,sql,assigneeId,reviewerId,sellers){
 id(assigneeId);id(reviewerId);
 const selected=sellerIds(sellers);
 if(assigneeId===reviewerId)throw invalid('An employee cannot review their own work.');
 const q=await tx.request().input('worker',sql.VarChar(50),assigneeId).input('reviewer',sql.VarChar(50),reviewerId)
  .input('ids',sql.NVarChar(sql.MAX),JSON.stringify(selected)).query(
   "SELECT UserId,SupervisorId FROM dbo.UserSupervisors WITH(HOLDLOCK) WHERE UserId=@worker AND SupervisorId=@reviewer;"+
   "SELECT us.UserId,us.SellerId FROM dbo.UserSellers us WITH(HOLDLOCK) JOIN OPENJSON(@ids) j ON us.SellerId=j.value COLLATE DATABASE_DEFAULT WHERE us.UserId=@worker;");
 const [supervisors,owned]=q.recordsets;
 if(!supervisors.some(r=>r.UserId===assigneeId&&r.SupervisorId===reviewerId)||
    selected.some(s=>!owned.some(r=>r.UserId===assigneeId&&r.SellerId===s)))throw routeError();
 await scope.assertAvailable(tx,sql,[assigneeId,reviewerId]);
}
// Existing work requires current ownership but not new-assignment
// availability. Planned leave must not prevent review of already submitted work.
async function assertCurrentOwner(tx,sql,assigneeId,sellers){
 const selected=sellerIds(sellers.map(s=>typeof s==='string'?s:s.Id));
 const rows=(await tx.request().input('worker',sql.VarChar(50),id(assigneeId)).input('ids',sql.NVarChar(sql.MAX),JSON.stringify(selected)).query(
  "SELECT SellerId FROM dbo.UserSellers WITH(HOLDLOCK) WHERE UserId=@worker AND SellerId IN(SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@ids));")).recordset;
 if(selected.some(s=>!rows.some(r=>r.SellerId===s)))throw forbidden();
}
function eligible(user,permission,profile){
 return grant(user,'tasks_view')&&grant(user,permission)&&profile.permissions.every(k=>grant(user,k));
}
async function candidateRoutes(tx,sql,access,manager,sellers,profile,definition=null,{diagnose=false,rulePreview=null,ruleTask=false}={}){
 const selected=sellerIds(sellers);
 const rows=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(selected)).query(
  "SELECT s.Id,s.Name,s.Marketplace,s.IsActive FROM dbo.Sellers s WITH(HOLDLOCK) JOIN OPENJSON(@ids) j ON s.Id=j.value COLLATE DATABASE_DEFAULT ORDER BY s.Id;")).recordset;
 if(rows.length!==selected.length||selected.some(s=>!rows.some(r=>r.Id===s)))throw forbidden();
 access.assertPortfolio(manager,rows,{active:true});
 if(!profile.permissions.every(k=>grant(manager,k)))throw forbidden();
 if(definition&&routing.internal(definition.policy))throw invalid('Choose an internal team instead of a seller.');
 // Rules-driven work may use an explicitly approved primary owner/reviewer for
 // this seller. General seller memberships remain access grants, not ownership.
 if(ruleTask&&selected.length!==1)throw invalid('A rule must resolve each seller independently.');
 const taskOwner=ruleTask?(await tx.request().input('taskSeller',sql.VarChar(50),selected[0]).query(
  'SELECT AssigneeId,ReviewerId FROM dbo.SellerTaskOwners WITH(HOLDLOCK) WHERE SellerId=@taskSeller;')).recordset[0]:null;
 const pinned=definition&&!routing.dynamic(definition.policy)?{workers:definition.policy.assignment?.assigneeIds||[],reviewer:definition.policy.review?.reviewerId}:null;
 const candidates=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(selected)).input('count',sql.Int,selected.length)
  .input('pinned',sql.Bit,!!pinned).input('workers',sql.NVarChar(sql.MAX),JSON.stringify(pinned?.workers||[]))
  .input('reviewer',sql.VarChar(50),pinned?.reviewer||null)
  .input('taskOwner',sql.VarChar(50),taskOwner?.AssigneeId||null)
  .input('taskReviewer',sql.VarChar(50),taskOwner?.ReviewerId||null).query(
   "WITH owners AS(SELECT us.UserId FROM dbo.UserSellers us WITH(HOLDLOCK) JOIN OPENJSON(@ids) j ON us.SellerId=j.value COLLATE DATABASE_DEFAULT "+
   "WHERE @pinned=0 OR EXISTS(SELECT 1 FROM OPENJSON(@workers) w WHERE w.value COLLATE DATABASE_DEFAULT=us.UserId) GROUP BY us.UserId HAVING COUNT(DISTINCT us.SellerId)=@count) "+
   "SELECT DISTINCT TOP(201) o.UserId assigneeId,sp.SupervisorId reviewerId,u.FirstName firstName,u.LastName lastName,r.FirstName reviewerFirst,r.LastName reviewerLast "+
   "FROM owners o JOIN dbo.UserSupervisors sp WITH(HOLDLOCK) ON sp.UserId=o.UserId JOIN dbo.Users u WITH(HOLDLOCK) ON u.Id=o.UserId "+
   "JOIN dbo.Users r WITH(HOLDLOCK) ON r.Id=sp.SupervisorId WHERE o.UserId<>sp.SupervisorId AND u.IsActive=1 AND r.IsActive=1 "+
   "AND (@pinned=0 OR sp.SupervisorId=@reviewer) "+
   "AND (@taskOwner IS NULL OR (o.UserId=@taskOwner AND sp.SupervisorId=@taskReviewer)) "+
   "ORDER BY assigneeId,reviewerId;")).recordset;
 const sellerNames=rows.map(r=>({id:r.Id,name:r.Name}));
 if(candidates.length>200){
  if(rulePreview)return {sellers:sellerNames,routes:[],reason:'CANDIDATE_LIMIT'};
  throw conflict('Too many matching people. Choose a smaller seller scope.');
 }
 const users=rulePreview?.actors || new Map(),routes=[];
 async function current(person){
  if(!users.has(person)){
   try{users.set(person,await access.actor(tx,person));}
   catch(e){if(!DENIED.has(e.code))throw e;users.set(person,null);}
  }
  return users.get(person);
 }
 for(const c of candidates){
  if(pinned&&(!pinned.workers.includes(c.assigneeId)||pinned.reviewer!==c.reviewerId))continue;
  const worker=await current(c.assigneeId),reviewer=await current(c.reviewerId);
  if(!worker||!reviewer||worker.Id!==c.assigneeId||reviewer.Id!==c.reviewerId||
    !eligible(worker,'tasks_execute',profile)||!eligible(reviewer,'tasks_approve',profile))continue;
  try{access.assertPortfolio(worker,rows,{active:true});access.assertPortfolio(reviewer,rows,{active:true});await scope.assertAvailable(tx,sql,[worker.Id,reviewer.Id]);}
  catch(e){if(!DENIED.has(e.code)&&e.status!==409)throw e;continue;}
  routes.push({assigneeId:c.assigneeId,assigneeName:[c.firstName,c.lastName].filter(Boolean).join(' ')||c.assigneeId,
   reviewerId:c.reviewerId,reviewerName:[c.reviewerFirst,c.reviewerLast].filter(Boolean).join(' ')||c.reviewerId});
  if(rulePreview&&routes.length===2)break;
 }
 const result={sellers:sellerNames,routes};
 if(ruleTask&&taskOwner&&!routes.length)result.reason='TASK_OWNER_UNAVAILABLE';
 if(diagnose&&!routes.length)result.diagnostics=await sellerDiagnostics({tx,sql,access,portfolio:rows,permissions:profile.permissions,pinned,assertAvailable:ids=>scope.assertAvailable(tx,sql,ids)});
 return result;
}
module.exports={sellerIds,assertAssignmentRouting,assertCurrentOwner,candidateRoutes};
