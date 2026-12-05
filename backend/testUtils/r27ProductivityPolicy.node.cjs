'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const p=require('../services/tasks/r27ProductivityPolicy'),sources=require('../services/tasks/r27ProductivitySources'),ops=require('../services/tasks/r14OperationsPolicy');
const now=new Date('2026-12-05T12:00:00.000Z');
const f=(extra={})=>p.input({from:'2026-12-04',to:'2026-12-05',...extra},now);
const row=(id,extra={})=>({id,profileKey:'BUY_BOX_RECOVERY',status:'APPROVED',assignedTo:'worker',reviewerId:'supervisor',assigneeName:'Worker',
 occurrenceAtUtc:new Date('2026-12-04T18:30:00.000Z'),dueAtUtc:new Date('2026-12-05T08:00:00.000Z'),submissionId:'receipt-'+id,submittedBy:'worker',submittedAtUtc:new Date('2026-12-05T07:00:00.000Z'),submissionCount:1,reviewedBy:'supervisor',reviewedAtUtc:new Date('2026-12-05T07:45:00.000Z'),decision:'APPROVE_WORK',reviewCount:1,...extra});
test('IST date range is inclusive, exact, bounded and defaults to thirty calendar days',()=>{
 const q=f();assert.equal(q.beginUtc.toISOString(),'2026-12-03T18:30:00.000Z');assert.equal(q.endUtc.toISOString(),'2026-12-05T18:30:00.000Z');
 assert.equal(p.input({},now).from,'2026-11-06');
 for(const raw of [{from:'2026-02-30'},{from:'2026-12-06'},{from:'2026-08-01'},{groupBy:'sql'},{actorId:'other'},{page:0},{limit:101}])assert.throws(()=>f(raw),e=>e.status===400);
});
test('uses actual latest matched review receipts, reports missing data and never treats approval status as external recovery',()=>{
 const report=p.build([
  row('ok'),
  row('late',{submissionCount:2,submittedAtUtc:new Date('2026-12-05T09:00:00Z'),reviewedAtUtc:new Date('2026-12-05T10:30:00Z')}),
  row('return',{status:'REWORK',decision:'RETURN_REWORK'}),
  row('missing',{submissionId:null,reviewedAtUtc:null}),
  row('wrong',{reviewedBy:'other'}),
  row('pending',{status:'IN_PROGRESS',submissionId:null,reviewCount:null}),
  row('self',{reviewerId:'worker',reviewedBy:'worker'}),
  row('nodue',{dueAtUtc:null})
 ],[],f(),now);
 const s=report.totals;
 assert.equal(s.total,8);assert.equal(s.humanApproved,3);assert.equal(s.approvedStatus,6);assert.equal(s.missingApproval,3);
 assert.equal(s.missingSubmission,1);assert.equal(s.open,2);assert.equal(s.overdue,2);assert.equal(s.returned,1);
 assert.equal(s.timedSubmissions,5);assert.equal(s.onTime,4);assert.equal(s.late,1);assert.equal(s.onTimePct,80);
 assert.equal(s.reviewSamples,4);assert.equal(s.avgReviewMinutes,56.3);assert.equal(s.firstPassPct,66.7);
 assert.equal(s.resubmitted,1);assert.equal(s.missingDeadline,1);assert.equal(report.daily[0].total,0);assert.equal(report.daily[1].total,8);
 assert.equal(report.groups.length,1);assert.equal(report.groups[0].total,8);
 assert.match(report.semantics.approval,/not inferred/);
});
test('empty cohorts and duplicate seller links do not inflate unique task totals; export neutralizes formulas',()=>{
 const empty=p.build([],[],f(),now);assert.equal(empty.totals.onTimePct,null);assert.equal(empty.totals.avgReviewMinutes,null);assert.equal(empty.totals.firstPassPct,null);
 const report=p.build([row('a'),row('b')],[
  {taskId:'a',kind:'seller',groupId:'s1',label:'=formula'},{taskId:'a',kind:'seller',groupId:'s1',label:'=formula'},
  {taskId:'a',kind:'seller',groupId:'s2',label:'Seller 2'},{taskId:'b',kind:'seller',groupId:'s1',label:'=formula'}
 ],f({groupBy:'seller',limit:1}),now);
 assert.equal(report.totals.total,2);assert.equal(report.pagination.total,2);assert.equal(report.groups.length,1);assert.equal(report.groups[0].total,2);
 assert.equal(report.allGroups.reduce((sum,g)=>sum+g.total,0),3);assert.equal(report.semantics.sellerGroupsNonAdditive,true);
 assert.match(p.csv(report),/"'=formula"/);assert.match(p.csv(report),/Unique task total/);
 assert.throws(()=>p.build([row('a'),row('a')],[],f(),now),/Duplicate/);
});
test('current permissions constrain profile filters and all export calls',()=>{
 const u={Id:'worker',permissions:['tasks_view','tasks_execute']},security={globalUser:()=>false};
 p.authorize(u,f(),security);
 assert.throws(()=>p.authorize(u,f({mode:'management'}),security),e=>e.status===403);
 assert.throws(()=>p.authorize(u,f({mode:'review'}),security),e=>e.status===403);
 assert.throws(()=>p.authorize(u,f({profile:'ADS_WALLET_REPORT'}),security),e=>e.status===403);
 assert.throws(()=>p.authorize(u,f(),security,true),e=>e.status===403);
});
test('all fourteen canonical profiles have exactly one reviewed submission source; no private content is projected',()=>{
 assert.deepEqual(sources.RECEIPTS.flatMap(x=>x[0].split('|')).sort(),ops.profiles.map(x=>x.profileKey).sort());
 const query=sources.query(true);
 assert.match(query,/R7_DISPUTE_APPROVED/);assert.match(query,/r.SubmissionId=sub.Id/);assert.match(query,/#R14Selected/);
 assert.doesNotMatch(query,/SnapshotJson|OutputJson|Feedback|Content|Payload/);
 assert.doesNotMatch(sources.query(false),/PemsTaskInternalScopes/);
});
