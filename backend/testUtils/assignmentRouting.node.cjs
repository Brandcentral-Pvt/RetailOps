'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {assertAssignmentRouting,sellerIds}=require('../services/tasks/assignmentRouting');
const {issueManual,assertAdmissionContext}=require('../services/tasks/r18AdmissionContext');
const sql={VarChar:n=>n,NVarChar:n=>n,MAX:-1};
function fixture(supervisors,owned){
 const request={input:()=>request,query:async statement=>statement.includes('SchemaMigrations')?{recordset:[{installed:0,present:0,guarded:0}]}:{recordsets:[supervisors,owned]}};
 return {request:()=>request};
}
test('admission requires exact current employee, direct seller ownership and direct supervisor mapping',async()=>{
 const supervisors=[{UserId:'worker',SupervisorId:'supervisor'}],owned=[{UserId:'worker',SellerId:'s1'},{UserId:'worker',SellerId:'s2'}];
 await assert.doesNotReject(assertAssignmentRouting(fixture(supervisors,owned),sql,'worker','supervisor',['s2','s1']));
 await assert.rejects(assertAssignmentRouting(fixture([],owned),sql,'worker','supervisor',['s1']),{status:409});
 await assert.rejects(assertAssignmentRouting(fixture(supervisors,owned),sql,'worker','supervisor',['s1','s3']),{status:409});
 await assert.rejects(assertAssignmentRouting(fixture(supervisors,owned),sql,'worker','worker',['s1']),{status:400});
 await assert.rejects(assertAssignmentRouting(fixture(supervisors,owned),sql,'worker','Supervisor',['s1']),{status:409});
 assert.throws(()=>sellerIds(['s1','s1']),{status:400});
 assert.throws(()=>sellerIds([]),{status:400});
});
test('manual admission context cannot be supplied over HTTP and cannot reuse scheduler identities',()=>{
 const tx=fixture([],[]),ctx=issueManual(tx,'manual-1','CUSTOM');
 assert.doesNotThrow(()=>assertAdmissionContext(ctx,'manual-1'));
 assert.throws(()=>assertAdmissionContext({...ctx},'manual-1'),{status:400});
 assert.throws(()=>issueManual(tx,'r18_reserved'),{status:400});
 assert.throws(()=>assertAdmissionContext(ctx,'manual-other'),{status:400});
});

test('R35 explains account, mapping, permissions, seller scope and availability without altering eligibility',async()=>{
 const {explainPairs}=require('../services/tasks/routingDiagnostics');
 const denied=()=>Object.assign(Error('not authorized'),{status:403});
 const workers={w1:{Id:'w1',permissions:['tasks_view']},r1:{Id:'r1',permissions:['tasks_view','tasks_approve']},w2:{Id:'w2',permissions:['tasks_view','tasks_execute','adsreport_view']},r2:{Id:'r2',permissions:['tasks_view']},w3:{Id:'w3',permissions:['tasks_view','tasks_execute']}};
 const access={actor:async(_tx,id)=>{if(!workers[id])throw denied();return workers[id];},assertPortfolio:user=>{if(user.Id==='r1')throw denied();}};
 const portfolio=[{Id:'s1'}];
 const candidates=[
  {assigneeId:'w1',reviewerId:'r1',firstName:'First worker',reviewerFirst:'First supervisor'},
  {assigneeId:'w2',reviewerId:'r2'},
  {assigneeId:'w3',reviewerId:null},
  {assigneeId:'inactive',reviewerId:'r1'}
 ];
 const result=await explainPairs({tx:{},access,candidates,portfolio,permissions:['adsreport_view'],assertAvailable:async ids=>{if(ids.includes('w2'))throw Object.assign(Error('paused'),{status:409});}});
 const byCode=new Map(result.reasons.map(r=>[r.code,r]));
 for(const code of ['EMPLOYEE_PERMISSION','SUPERVISOR_PERMISSION','SUPERVISOR_SCOPE','UNAVAILABLE','NO_SUPERVISOR','EMPLOYEE_ACCOUNT'])assert.ok(byCode.has(code),code);
 assert.ok(byCode.get('EMPLOYEE_PERMISSION').examples.some(x=>x.includes('First worker')&&x.includes('tasks_execute')));
 assert.ok(byCode.get('SUPERVISOR_PERMISSION').examples.some(x=>x.includes('tasks_approve')));
 const pinned=await explainPairs({tx:{},access,candidates:[candidates[0]],portfolio,pinned:{workers:['another'],reviewer:'r1'},assertAvailable:async()=>{}});
 assert.deepEqual(pinned.reasons.map(x=>x.code),['TEMPLATE_EMPLOYEE']);
 const team=await explainPairs({tx:{},access,candidates:[{...candidates[1],reviewerMember:0}],team:true,assertAvailable:async()=>{}});
 assert.ok(team.reasons.some(x=>x.code==='SUPERVISOR_TEAM'));
});
test('R35 seller diagnostics identify missing seller ownership versus no common employee',async()=>{
 const {sellerDiagnostics}=require('../services/tasks/routingDiagnostics');
 const portfolio=[{Id:'s1',Name:'Seller One'},{Id:'s2',Name:'Seller Two'}];
 const makeTx=mapped=>{const q={input:()=>q,query:async()=>({recordsets:[mapped,[]]})};return {request:()=>q};};
 const run=mapped=>sellerDiagnostics({tx:makeTx(mapped),sql,access:{},portfolio,permissions:[],pinned:null,assertAvailable:async()=>{}});
 assert.deepEqual((await run([{SellerId:'s1'}])).reasons.map(r=>[r.code,r.examples]),[['NO_SELLER_OWNER',['Seller Two']]]);
 assert.deepEqual((await run([{SellerId:'s1'},{SellerId:'s2'}])).reasons.map(r=>r.code),['NO_COMMON_OWNER']);
});
test('R35 optional diagnostics do not swallow infrastructure errors or accidentally admit self-review',async()=>{
 const {explainPairs}=require('../services/tasks/routingDiagnostics');
 const data={tx:{},candidates:[{assigneeId:'w',reviewerId:'w'}],portfolio:[],assertAvailable:async()=>{}};
 await assert.rejects(explainPairs({...data,access:{actor:async()=>{throw Object.assign(Error('SQL unavailable'),{status:503});}}}),{status:503});
 const result=await explainPairs({...data,access:{actor:async()=>({Id:'w',permissions:['*']}),assertPortfolio:()=>{}}});
 assert.deepEqual(result.reasons.map(r=>r.code),['SELF_REVIEW']);
});

test('R35 route diagnostics are opt-in and inaccessible before seller scope authorization',async()=>{
 const {candidateRoutes}=require('../services/tasks/assignmentRouting');
 const rows=[{Id:'s1',Name:'Seller One',Marketplace:'amazon.in',IsActive:true}];
 const manager={Id:'admin',permissions:['*']};
 const req={input:()=>req,query:async statement=>{
  if(statement.includes('SELECT s.Id,s.Name'))return {recordset:rows};
  if(statement.includes('SELECT DISTINCT us.SellerId'))return {recordsets:[[],[]]};
  if(statement.includes('WITH owners AS'))return {recordset:[]};
  throw Error('Unexpected query');
 }};
 const tx={request:()=>req},types={...sql,Int:0,Bit:0},profile={permissions:[]};
 const access={assertPortfolio:()=>{}};
 const ordinary=await candidateRoutes(tx,types,access,manager,['s1'],profile);
 assert.deepEqual(ordinary,{sellers:[{id:'s1',name:'Seller One'}],routes:[]});
 const diagnostic=await candidateRoutes(tx,types,access,manager,['s1'],profile,null,{diagnose:true});
 assert.equal(diagnostic.diagnostics.reasons[0].code,'NO_SELLER_OWNER');
 let queries=0;const forbiddenReq={input:()=>forbiddenReq,query:async()=>{queries++;return {recordset:rows};}};
 await assert.rejects(candidateRoutes({request:()=>forbiddenReq},types,{assertPortfolio:()=>{throw Object.assign(Error('scope denied'),{status:403});}},manager,['s1'],profile,null,{diagnose:true}),{status:403});
 assert.equal(queries,1);
});
