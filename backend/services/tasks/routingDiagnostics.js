'use strict';
// Manager-only diagnostics, called after the existing scope authorization.
// These explanations never grant access, change assignments, or pick a fallback.
const {grant}=require('./currentAccess');
const {conflict}=require('./corePersistence');
const messages={
 NO_SELLER_OWNER:'A selected seller has no directly assigned employee.',
 NO_COMMON_OWNER:'The selected sellers do not share one directly assigned employee. Select sellers belonging to one employee.',
 NO_TEAM_MEMBER:'The selected team has no members.',
 TEMPLATE_EMPLOYEE:'The published template restricts assignment to other employees. Use an eligible employee or publish a new supervisor-routed version.',
 NO_SUPERVISOR:'The employee has no direct supervisor mapping. Set their reporting supervisor in User Management.',
 TEMPLATE_SUPERVISOR:'The current supervisor differs from the published template reviewer. Publish an updated version or correct the reviewed mapping.',
 SELF_REVIEW:'An employee cannot review their own task.',
 SUPERVISOR_TEAM:'The supervisor is not a member of the selected team.',
 EMPLOYEE_ACCOUNT:'The employee account or role is inactive or requires account setup/password reset.',
 SUPERVISOR_ACCOUNT:'The supervisor account or role is inactive or requires account setup/password reset.',
 EMPLOYEE_PERMISSION:'The employee lacks a required task or workflow permission.',
 SUPERVISOR_PERMISSION:'The supervisor lacks a required task or workflow permission.',
 EMPLOYEE_SCOPE:'The employee does not have access to every selected seller and marketplace.',
 SUPERVISOR_SCOPE:'The supervisor does not have access to every selected seller and marketplace.',
 UNAVAILABLE:'The employee or supervisor is paused for new assignments.',
 ROUTING_CHANGED:'No eligible pair remains. Refresh the assignment choices and review current mappings.'
};
const name=(a,b,id)=>[a,b].filter(Boolean).join(' ')||id;
function collector(){
 const found=new Map();
 return {add(code,example){
  const r=found.get(code)||{code,message:messages[code],count:0,examples:[]};
  r.count++;
  if(example&&!r.examples.includes(example)&&r.examples.length<8)r.examples.push(example);
  found.set(code,r);
 },result(){
  return [...found.values()].sort((a,b)=>a.code.localeCompare(b.code));
 }};
}
function missingPermissions(user,required){return [...new Set(required)].filter(p=>!grant(user,p));}
async function explainPairs({tx,access,candidates,portfolio,permissions=[],pinned=null,team=false,assertAvailable,summary=collector()}){
 if(candidates.length>200)throw conflict('Too many mapped people. Choose a smaller assignment scope.');
 const users=new Map();
 async function current(id){
  if(!users.has(id)){
   try{users.set(id,await access.actor(tx,id));}
   catch(e){if(e.status!==403)throw e;users.set(id,null);}
  }
  return users.get(id);
 }
 for(const row of candidates){
  const employee=name(row.firstName,row.lastName,row.assigneeId);
  const supervisor=name(row.reviewerFirst,row.reviewerLast,row.reviewerId);
  if(pinned&&!pinned.workers.includes(row.assigneeId)){summary.add('TEMPLATE_EMPLOYEE',employee);continue;}
  const worker=await current(row.assigneeId);
  if(!worker||worker.Id!==row.assigneeId)summary.add('EMPLOYEE_ACCOUNT',employee);
  else{
   const missing=missingPermissions(worker,['tasks_view','tasks_execute',...permissions]);
   if(missing.length)summary.add('EMPLOYEE_PERMISSION',employee+' ('+missing.join(', ')+')');
   if(!team){try{access.assertPortfolio(worker,portfolio,{active:true});}catch(e){if(e.status!==403)throw e;summary.add('EMPLOYEE_SCOPE',employee);}}
  }
  if(!row.reviewerId){summary.add('NO_SUPERVISOR',employee);continue;}
  if(row.assigneeId===row.reviewerId){summary.add('SELF_REVIEW',employee);continue;}
  if(pinned&&pinned.reviewer!==row.reviewerId){summary.add('TEMPLATE_SUPERVISOR',employee+' / '+supervisor);continue;}
  if(team&&!row.reviewerMember)summary.add('SUPERVISOR_TEAM',supervisor);
  const reviewer=await current(row.reviewerId);
  if(!reviewer||reviewer.Id!==row.reviewerId)summary.add('SUPERVISOR_ACCOUNT',supervisor);
  else{
   const missing=missingPermissions(reviewer,['tasks_view','tasks_approve',...permissions]);
   if(missing.length)summary.add('SUPERVISOR_PERMISSION',supervisor+' ('+missing.join(', ')+')');
   if(!team){try{access.assertPortfolio(reviewer,portfolio,{active:true});}catch(e){if(e.status!==403)throw e;summary.add('SUPERVISOR_SCOPE',supervisor);}}
  }
  if(worker&&reviewer){try{await assertAvailable([worker.Id,reviewer.Id]);}catch(e){if(e.status!==409)throw e;summary.add('UNAVAILABLE',employee+' / '+supervisor);}}
 }
 if(!summary.result().length)summary.add('ROUTING_CHANGED');
 return {reasons:summary.result()};
}
async function sellerDiagnostics({tx,sql,access,portfolio,permissions,pinned,assertAvailable}){
 const summary=collector(),ids=portfolio.map(s=>s.Id);
 const q=await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(ids)).input('count',sql.Int,ids.length).query(
  "SELECT DISTINCT us.SellerId FROM dbo.UserSellers us WITH(HOLDLOCK) JOIN OPENJSON(@ids) j ON us.SellerId=j.value COLLATE DATABASE_DEFAULT;"+
  "WITH owners AS(SELECT us.UserId FROM dbo.UserSellers us WITH(HOLDLOCK) JOIN OPENJSON(@ids) j ON us.SellerId=j.value COLLATE DATABASE_DEFAULT GROUP BY us.UserId HAVING COUNT(DISTINCT us.SellerId)=@count) "+
  "SELECT DISTINCT TOP(201) o.UserId assigneeId,sp.SupervisorId reviewerId,u.FirstName firstName,u.LastName lastName,r.FirstName reviewerFirst,r.LastName reviewerLast "+
  "FROM owners o LEFT JOIN dbo.Users u WITH(HOLDLOCK) ON u.Id=o.UserId LEFT JOIN dbo.UserSupervisors sp WITH(HOLDLOCK) ON sp.UserId=o.UserId "+
  "LEFT JOIN dbo.Users r WITH(HOLDLOCK) ON r.Id=sp.SupervisorId ORDER BY assigneeId,reviewerId;");
 const [mapped,candidates]=q.recordsets;
 for(const seller of portfolio)if(!mapped.some(r=>r.SellerId===seller.Id))summary.add('NO_SELLER_OWNER',seller.Name||seller.Id);
 if(!candidates.length&&!summary.result().length)summary.add('NO_COMMON_OWNER');
 return explainPairs({tx,access,candidates,portfolio,permissions,pinned,assertAvailable,summary});
}
async function teamDiagnostics({tx,sql,access,teamId,assertAvailable}){
 const summary=collector();
 const candidates=(await tx.request().input('team',sql.VarChar(50),teamId).query(
  "SELECT DISTINCT TOP(201) m.UserId assigneeId,sp.SupervisorId reviewerId,w.FirstName firstName,w.LastName lastName,r.FirstName reviewerFirst,r.LastName reviewerLast,CASE WHEN rm.UserId IS NULL THEN 0 ELSE 1 END reviewerMember "+
  "FROM dbo.TeamMembers m WITH(HOLDLOCK) LEFT JOIN dbo.Users w WITH(HOLDLOCK) ON w.Id=m.UserId LEFT JOIN dbo.UserSupervisors sp WITH(HOLDLOCK) ON sp.UserId=m.UserId "+
  "LEFT JOIN dbo.Users r WITH(HOLDLOCK) ON r.Id=sp.SupervisorId LEFT JOIN dbo.TeamMembers rm WITH(HOLDLOCK) ON rm.TeamId=m.TeamId AND rm.UserId=sp.SupervisorId "+
  "WHERE m.TeamId=@team ORDER BY assigneeId,reviewerId;")).recordset;
 if(!candidates.length)summary.add('NO_TEAM_MEMBER');
 return explainPairs({tx,access,candidates,team:true,assertAvailable,summary});
}
module.exports={sellerDiagnostics,teamDiagnostics,explainPairs,missingPermissions};
