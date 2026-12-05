'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const p=require('../services/tasks/r26AttentionPolicy');
const d={policy:{escalation:{afterMinutes:60},review:{mode:'HUMAN'}}};
const due='2026-12-05T10:00:00Z',row={Status:'IN_PROGRESS',DueDate:due};
test('deadline, reminder and escalation grace boundaries',()=>{
 assert.equal(p.snapshot(row,d,'2026-12-05T09:29:59Z').state,'ON_TRACK');
 assert.deepEqual(p.timing(row,d,'2026-12-05T08:00:00Z','2026-12-05T09:30:00Z'),['DUE_SOON']);
 assert.deepEqual(p.timing(row,d,'2026-12-05T08:00:00Z',due),['OVERDUE']);
 assert.deepEqual(p.timing(row,d,'2026-12-05T08:00:00Z','2026-12-05T11:00:00Z'),['OVERDUE','SLA_ESCALATED']);
 assert.deepEqual(p.timing({...row,Status:'APPROVED'},d,due,'2026-12-06T11:00:00Z'),[]);
});
test('late submission gets a new grace period; approval is not verified recovery',()=>{
 const r={...row,Status:'SUBMITTED'};
 assert.equal(p.snapshot(r,d,'2026-12-05T12:00:00Z').stage,'REVIEW');
 assert.deepEqual(p.timing(r,d,'2026-12-05T11:59:00Z','2026-12-05T12:00:00Z'),['OVERDUE']);
 assert.deepEqual(p.timing(r,d,'2026-12-05T11:59:00Z','2026-12-05T12:59:00Z'),['OVERDUE','SLA_ESCALATED']);
 assert.match(p.label('SUBMITTED','REVIEW',true),/verification is separate/);
 assert.equal(p.snapshot({...row,DueDate:null},d).state,'NO_DEADLINE');
 assert.equal(p.snapshot({...row,Status:'CANCELLED'},d).state,'CLOSED');
});
test('assignment and phase changes hide stale attention',()=>{
 const r={Status:'SUBMITTED',CurrentAssignmentRevision:1,CurrentCycleRevision:5,AssignedTo:'employee',ReviewerId:'supervisor'};
 const e={AssignmentRevision:1,CycleRevision:4,AssigneeId:'employee',ReviewerId:'supervisor',Kind:'OVERDUE',Audience:'EMPLOYEE'};
 assert.equal(p.stillRelevant(e,r),false);
 assert.equal(p.stillRelevant({...e,CycleRevision:5},r),true);
 assert.equal(p.stillRelevant({...e,CycleRevision:5},{...r,CurrentAssignmentRevision:2}),false);
 assert.equal(p.stillRelevant({...e,CycleRevision:5},{...r,AssignedTo:'another'}),false);
 assert.equal(p.label('APPROVED','CLOSED',true),'Task work approved');
});

test('migration 145 declares the revision invariant as a table-level CHECK',async()=>{
 const migration=require('../migrations/145_tasks_attention');
 const statements=[];let committed=false,rolledBack=false;
 class Transaction{
  async begin(){}
  request(){return {query:async statement=>{statements.push(statement);return {recordset:[]};}};}
  async commit(){committed=true;}
  async rollback(){rolledBack=true;}
 }
 await migration.up({}, {Transaction});
 const ddl=statements.find(s=>s.includes('CREATE TABLE dbo.PemsTaskAttentionCycles'));
 assert.match(ddl,/CycleRevision int NOT NULL,\s*Phase/);
 assert.match(ddl,/CONSTRAINT CK_TaskAttentionCycle_RevisionOrder CHECK\(CycleRevision>=AssignmentRevision\)/);
 assert.doesNotMatch(ddl,/CycleRevision int NOT NULL CHECK\(CycleRevision>=AssignmentRevision\)/);
 assert.ok(statements.some(s=>s.includes('WITH CHECK CHECK CONSTRAINT CK_TaskAttentionCycle_RevisionOrder')));
 assert.equal(committed,true);
 assert.equal(rolledBack,false);
});
test('migration 145 rolls back when the database rejects a constraint',async()=>{
 const migration=require('../migrations/145_tasks_attention');
 let committed=false,rolledBack=false;
 class Transaction{
  async begin(){}
  request(){return {query:async()=>{throw Error('SQL constraint rejected');}};}
  async commit(){committed=true;}
  async rollback(){rolledBack=true;}
 }
 await assert.rejects(migration.up({}, {Transaction}),/SQL constraint rejected/);
 assert.equal(committed,false);
 assert.equal(rolledBack,true);
});
