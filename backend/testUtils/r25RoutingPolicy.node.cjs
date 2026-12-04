'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const p=require('../services/tasks/r25RoutingPolicy');
const scope=require('../services/tasks/r25Scope');
const explicit={assignment:{strategy:'EXPLICIT',assigneeIds:['worker']},review:{mode:'HUMAN',reviewerId:'reviewer'}};
const seller={assignment:{strategy:'SELLER_OWNER',assigneeIds:null},review:{mode:'HUMAN',routing:'SUPERVISOR',reviewerId:null}};
const internal={...seller,assignment:{strategy:'MANAGER_ASSIGNMENT',assigneeIds:null}};
test('explicit versions remain pinned and dynamic supervisor policies do not confuse seller and team scopes',()=>{
 assert.equal(p.matches(explicit,'worker','reviewer'),true);
 assert.equal(p.matches(explicit,'other','reviewer'),false);
 assert.equal(p.matches(explicit,'worker','reviewer','team1'),false);
 assert.equal(p.matches(seller,'other','reviewer'),true);
 assert.equal(p.matches(seller,'other','reviewer','team1'),false);
 assert.equal(p.matches(internal,'worker','reviewer','team1'),true);
 assert.equal(p.matches(internal,'worker','reviewer'),false);
 assert.equal(p.matches(internal,'worker','worker','team1'),false);
 assert.equal(p.valid({...seller,review:{...seller.review,reviewerId:'fixed'}}),false);
 assert.equal(p.valid({...seller,assignment:{strategy:'SELLER_OWNER',assigneeIds:['fixed']}}),false);
 assert.equal(p.valid({...seller,review:{...seller.review,mode:'NONE'}}),false);
});
test('membership, exact assignee and current supervisor are required for internal data access',async()=>{
 const sql={VarChar:n=>n},security={globalUser:u=>u.Id==='admin'};
 const task={AssignedTo:'worker',ReviewerId:'reviewer',Status:'SUBMITTED'},team={id:'team1'};
 const worker={Id:'worker',permissions:['tasks_view','tasks_execute']},reviewer={Id:'reviewer',permissions:['tasks_view','tasks_approve']};
 function fixture(memberIds,supervisors){
  const params={};const req={input:(k,_t,v)=>{params[k]=v;return req;},query:async s=>({recordset:s.includes('TeamMembers')?(memberIds.includes(params.user)?[{TeamId:params.team,UserId:params.user}]:[]):supervisors})};
  return {request:()=>req};
 }
 const all=fixture(['worker','reviewer','peer'],[{UserId:'worker',SupervisorId:'reviewer'}]);
 await assert.doesNotReject(scope.assertInternalAccess(all,sql,worker,task,team,'execute',security));
 await assert.doesNotReject(scope.assertInternalAccess(all,sql,reviewer,task,team,'review',security));
 await assert.rejects(scope.assertInternalAccess(all,sql,{Id:'peer',permissions:['tasks_view','tasks_execute']},task,team,'view',security),{status:403});
 await assert.rejects(scope.assertInternalAccess(fixture([],[]),sql,worker,task,team,'execute',security),{status:403});
 await assert.rejects(scope.assertInternalAccess(fixture(['reviewer'],[]),sql,reviewer,task,team,'review',security),{status:403});
 await assert.rejects(scope.assertInternalAccess(all,sql,reviewer,{...task,Status:'IN_PROGRESS'},team,'view',security),{status:403});
});
