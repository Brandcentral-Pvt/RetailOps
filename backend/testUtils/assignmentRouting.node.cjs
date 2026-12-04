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
