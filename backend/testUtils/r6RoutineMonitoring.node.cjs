'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {summarize,validatePins,seal,readSealed}=require('../services/tasks/r6RoutineMonitoring');
const {hash}=require('../services/tasks/r6OosPolicy');
const at='2026-12-09T06:30:00.000Z';
const row={sellerId:'s1',sellerName:'One',eligible:10,reportedOos:0,unresolved:0,openIncidents:0,assignedHere:0,assignedElsewhere:0,unassignedIncidents:0,unlinkedOos:0};
test('routine checked scope can seal an empty incident report without certifying recovery',()=>{
 const report=summarize([row],[],at,true);
 assert.equal(report.state,'NO_REPORTED_ISSUES');assert.equal(report.requiresNote,false);assert.equal(report.liveProviderCertified,false);
 const snapshot=seal([],report);
 assert.deepEqual(readSealed(JSON.stringify(snapshot),hash(snapshot),hash),snapshot);
 assert.throws(()=>readSealed(JSON.stringify(snapshot),'invalid',hash),{status:409});
});
test('missing, stale, conflicting, unlinked and unmapped stock information requires a follow-up plan',()=>{
 for(const rows of [[{...row,eligible:0}],[{...row,unresolved:2}],[{...row,reportedOos:1,unlinkedOos:1}],[{...row,openIncidents:1,unassignedIncidents:1}],[]]){
  const report=summarize(rows,[],at,true);assert.equal(report.state,'FOLLOW_UP_REQUIRED');
  assert.throws(()=>seal([],report),{status:400});
  assert.equal(seal([],report,'Follow up with seller').monitoringNote,'Follow up with seller');
 }
 assert.equal(summarize([row],[],at,false).requiresNote,true);
 assert.throws(()=>seal([],null),{status:400});
});
test('incidents assigned elsewhere remain reported without duplicate task pins',()=>{
 const report=summarize([{...row,openIncidents:2,assignedElsewhere:2}],[],at,true);
 assert.equal(report.state,'INCIDENTS_REPORTED');assert.equal(report.requiresNote,false);
 assert.doesNotThrow(()=>validatePins([]));
 assert.throws(()=>validatePins([{incidentId:'i',catalogId:'a'},{incidentId:'i',catalogId:'b'}]),{status:409});
 assert.throws(()=>validatePins([{incidentId:'i',catalogId:'a'},{incidentId:'j',catalogId:'a'}]),{status:409});
 assert.throws(()=>validatePins([{incidentId:'i',catalogId:'a'}],200),{status:400});
});

test('SQL recordset metadata cannot enter the canonical monitoring audit or sealed report',()=>{
 const {canonical}=require('../services/tasks/canonicalContracts');
 const sqlRows=[row];
 const sample=[{catalogId:'a1',sellerId:'s1',asin:'B000000001',quantity:0,availability:'outofstock',availabilityStatus:'out of stock',
 observedAtUtc:at,stockState:'REPORTED_OOS',hasOpenIncident:false}];
 Object.defineProperty(sqlRows,'columns',{value:{sellerId:{type:'varchar'}},enumerable:false});
 Object.defineProperty(sample,'columns',{value:{quantity:{type:'int'}},enumerable:false});
 assert.throws(()=>canonical({sample}),{status:400});
 const report=summarize(sqlRows,sample,at,true);
 assert.doesNotThrow(()=>canonical({revision:3,monitoring:report}));
 assert.deepEqual(report.sample,[sample[0]]);
 assert.equal(Object.hasOwn(report.sample,'columns'),false);
 const empty=[];
 Object.defineProperty(empty,'columns',{value:{},enumerable:false});
 assert.doesNotThrow(()=>canonical({monitoring:summarize(sqlRows,empty,at,true)}));
});
