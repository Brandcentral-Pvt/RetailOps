'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {makeRuleAlerts}=require('../services/rulesV2/ruleAlerts');
const {alertOptions,alertDecision}=require('../services/rulesV2/actions');
const fs=require('node:fs'),path=require('node:path');
const sql={VarChar:n=>n,NVarChar:n=>n,Int:1,MAX:-1};
const run={id:'run1',ruleId:'rule1',actorId:'manager',version:1},user={Id:'manager'};
const base={action:'SEND_ALERT',alert:{severity:'WARNING',minimumMatches:2,cooldownMinutes:60}};
function fixture({prior=false,ready=true,tasks=[]}={}){
 const calls=[],tx={request(){const params={};return {input(k,t,v){params[k]=v;return this;},async query(statement){
  calls.push({statement,params});
  if(statement.includes('THEN 1 ELSE 0 END'))return {recordset:[{ready:ready?1:0}]};
  if(statement.includes('SELECT TOP(1) RunId'))return {recordset:prior?[{RunId:'earlier'}]:[]};
  if(statement.includes('SELECT t.Id id,t.AssignedTo'))return {recordset:tasks};
  if(statement.includes('INSERT dbo.RulesV2AlertDeliveries'))return {recordset:[]};
  throw Error('Unexpected statement '+statement);
 }}}};
 return {tx,calls,deliveries:()=>JSON.parse(calls.find(c=>c.params.deliveries).params.deliveries)};
}
test('alert decisions are typed, bounded and deterministic',()=>{
 assert.deepEqual(alertOptions('SEND_ALERT',undefined,base.alert),{alert:base.alert});
 assert.equal(alertDecision(base.alert,0),'NO_MATCH');
 assert.equal(alertDecision(base.alert,1),'BELOW_THRESHOLD');
 assert.equal(alertDecision(base.alert,2),'ELIGIBLE');
 assert.equal(alertDecision(base.alert,50000),'ELIGIBLE');
});
test('advanced notifications record every manager delivery decision',async()=>{
 const service=makeRuleAlerts(sql);
 for(const [matched,prior,status] of [[0,false,'NO_MATCH'],[1,false,'BELOW_THRESHOLD'],[2,false,'CREATED'],[2,true,'COOLDOWN']]){
  const f=fixture({prior});
  const result=await service.deliver(f.tx,{user,run,config:base,matched});
  assert.equal(result.status,status);
  assert.deepEqual(f.deliveries(),[{recipientId:'manager',kind:'RUN_ACTOR',status,notificationId:status==='CREATED'?'run1':null}]);
  assert.equal(f.calls.some(c=>c.statement.includes('SELECT TOP(1) RunId')),matched>=2);
 }
 const unavailable=fixture({ready:false});
 await assert.rejects(service.deliver(unavailable.tx,{user,run,config:base,matched:2}),{code:'RULES_ALERT_UNAVAILABLE'});
 assert.equal(unavailable.calls.length,1);
});
test('team notifications aggregate exact newly assigned work, not reused tasks or chosen recipients',async()=>{
 const tasks=[{id:'t1',assigneeId:'a',reviewerId:'r'},{id:'t2',assigneeId:'a',reviewerId:'r'},{id:'t3',assigneeId:'b',reviewerId:'r'}];
 const config={action:'CREATE_TASK',task:{templateVersionId:'v1',notifyOnMatch:true},alert:{...base.alert,minimumMatches:100,notifyTaskTeam:true}};
 const links=[{taskId:'t1'},{taskId:'t1'},{taskId:'t2'},{taskId:'t3'}];
 const f=fixture({tasks});
 const result=await makeRuleAlerts(sql).deliver(f.tx,{user,run,config,matched:4,newTaskLinks:links});
 assert.equal(result.status,'BELOW_THRESHOLD');assert.equal(result.taskAssigneeNotifications,2);assert.equal(result.taskReviewerNotifications,1);
 const delivered=f.deliveries();
 assert.equal(delivered.length,4);assert.equal(new Set(delivered.filter(x=>x.notificationId).map(x=>x.notificationId)).size,3);
 assert.deepEqual(delivered.slice(1).map(d=>[d.recipientId,d.kind]),[['a','TASK_ASSIGNEE'],['r','TASK_REVIEWER'],['b','TASK_ASSIGNEE']]);
 const repeat=fixture();
 const noNew=await makeRuleAlerts(sql).deliver(repeat.tx,{user,run,config,matched:4,newTaskLinks:[]});
 assert.equal(noNew.taskAssigneeNotifications,0);assert.equal(noNew.taskReviewerNotifications,0);
 assert.equal(repeat.calls.some(c=>c.statement.includes('PemsTaskInstances')),false);
 const missing=fixture({tasks:tasks.slice(0,2)});
 await assert.rejects(makeRuleAlerts(sql).deliver(missing.tx,{user,run,config,matched:4,newTaskLinks:links}),/scope mismatch/);
 assert.equal(missing.calls.some(c=>c.params.deliveries),false);
});
test('personal inbox list and unread counter always bind authenticated recipient, including administrator and brand manager',async()=>{
 const calls=[];
 const pool={request(){const params={};return {input(k,t,v){params[k]=v;return this;},async query(statement){
  calls.push({statement,params});
  assert.match(statement,/RecipientId\s*=\s*@userId/);
  assert.ok(['admin','brand-manager'].includes(params.userId));
  if(statement.includes('as total'))return {recordset:[{total:1}]};
  if(statement.includes('as count'))return {recordset:[{count:1}]};
  return {recordset:[{Id:'own',RecipientId:params.userId,IsRead:0}]};
 }}}};
 const exports={};
 const source=fs.readFileSync(path.join(__dirname,'../controllers/notificationController.js'),'utf8');
 new Function('require','exports',source)(name=>{assert.equal(name,'../database/db');return {sql,getPool:async()=>pool,generateId:()=>''};},exports);
 const response=()=>({code:200,body:null,status(code){this.code=code;return this;},json(body){this.body=body;return this;}});
 for(const id of ['admin','brand-manager']){
  const req={user:{Id:id},query:{page:'1',limit:'20',unreadOnly:'true',recipientId:'foreign'}};
  const res=response();await exports.getNotifications(req,res);
  assert.equal(res.code,200);assert.equal(res.body.data[0].RecipientId,id);assert.equal(res.body.unreadCount,1);
  const count=response();await exports.getUnreadCount(req,count);assert.equal(count.body.unreadCount,1);
 }
 const prior=calls.length,res=response();await exports.getNotifications({user:{Id:'admin'},query:{limit:'100000'}},res);
 assert.equal(res.code,400);assert.equal(calls.length,prior);
});
