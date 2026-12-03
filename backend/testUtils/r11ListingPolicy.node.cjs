'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),p=require('../services/tasks/r11ListingPolicy');
const config=p.policy({allowedFields:['title','description','bullet1'],clearableFields:['description'],recheckMinutes:20,deadlineMinutes:120,maxRows:50,maxSourceAgeMinutes:1440,fallbackQueue:'CATALOG_REVIEW',schemaVersion:p.schema});
const now='2026-12-03T12:00:00Z',before='2026-12-03T09:00:00Z',submitted='2026-12-03T10:00:00Z',later='2026-12-03T10:30:00Z';
const row=(over={})=>({sellerId:'s1',marketplace:'amazon.in',sourceAccountId:'acct',catalogId:'a1',asin:'B000000001',sku:'SKU-1',parentAsin:null,parentSku:null,parentage:'STANDALONE',relationshipType:'',updateDelete:'PartialUpdate',before:{title:'Old title'},changes:{title:{operation:'SET',value:'New title'}},sourceReceipt:'source-ref',observedAtUtc:before,rationale:'Reviewed optimization rationale',...over});
const manual=r=>p.batch({schemaVersion:p.schema,rows:[r]},config,'LISTING_MANUAL',now);
const csv=rows=>[p.headers.join(','),...rows.map(r=>p.headers.map(k=>'"'+String(k==='beforeJson'?JSON.stringify(r.before):k==='changesJson'?JSON.stringify(r.changes):r[k]??'').replaceAll('"','""')+'"').join(','))].join('\r\n');
const bulk=rows=>p.batch({schemaVersion:p.schema,sourceText:csv(rows)},config,'LISTING_BULK',now);
const approved=b=>[{kind:'APPROVE_DIFF',snapshotHash:p.hash(b)},{kind:'SUBMITTED_EXTERNAL',snapshotHash:p.hash(b),externalReceipt:'upload-1',occurredAtUtc:submitted}];
const observation=(rowNo=1,over={})=>({kind:'OBSERVE',rowNo,externalReceipt:'later-1',occurredAtUtc:later,observed:{title:'New title'},...over});
test('exact field mask, no implicit blank clear or variation modification',()=>{
 assert.equal(manual(row()).rows[0].changes.title.value,'New title');
 assert.throws(()=>manual(row({changes:{title:{operation:'CLEAR',value:null}}})),/clear/);
 assert.throws(()=>manual(row({changes:{title:{operation:'SET',value:''}}})),/Invalid/);
 assert.throws(()=>manual(row({changes:{title:{operation:'SET',value:'Old title'}}})),/Unchanged/);
 assert.throws(()=>manual(row({updateDelete:'Update'})),/PartialUpdate/);
 assert.throws(()=>manual(row({parentage:'CHILD',parentAsin:'B000000001',parentSku:'SKU-1',relationshipType:'variation'})),/variation/);
});
test('explicit CLEAR and exact text retained, unknown is not absence',()=>{
 const b=manual(row({before:{description:'Existing'},changes:{description:{operation:'CLEAR',value:null}}}));
 const missing=p.progress(b,[...approved(b),observation(1,{observed:{}})],config);
 assert.equal(missing.rows[0].verification,'PARTIAL_OR_UNKNOWN');
 assert.equal(p.progress(b,[...approved(b),observation(1,{observed:{description:null}})],config).rows[0].verification,'MANUALLY_OBSERVED_MATCH');
 assert.equal(manual(row({changes:{title:{operation:'SET',value:' New title '}}})).rows[0].changes.title.value,' New title ');
});
test('normalized CSV preserves quotes, duplicate and foreign seller rows are rejected',()=>{
 const r=row({changes:{title:{operation:'SET',value:'New, "quoted" title'}}});
 const b=bulk([r]);assert.equal(b.rows[0].changes.title.value,'New, "quoted" title');assert.equal(b.sourceHash,p.fileHash(csv([r])));
 assert.throws(()=>bulk([row(),row()]),/Duplicate/);
 assert.throws(()=>bulk([row(),row({sellerId:'s2',catalogId:'a2',sku:'SKU-2'})]),/one seller/);
 assert.throws(()=>p.parseCsv('wrong,headers\n1,2'),/headers/);
 assert.throws(()=>manual(row({observedAtUtc:'2026-12-01T00:00:00Z'})),/stale/);
});
test('exact preapproval and observed recheck window',()=>{
 const b=manual(row());
 assert.throws(()=>p.progress(b,[{kind:'APPROVE_DIFF',snapshotHash:'a'.repeat(64)}],config),/exact/);
 assert.throws(()=>p.progress(b,[approved(b)[1]],config),/approved/);
 assert.throws(()=>p.progress(b,[...approved(b),observation(1,{occurredAtUtc:'2026-12-03T10:10:00Z'})],config),/earlier/);
 assert.equal(p.progress(b,[...approved(b),observation()],config).rows[0].verification,'MANUALLY_OBSERVED_MATCH');
});
test('parent check absence or unknown remains partial; wrong parent is rejected',()=>{
 const b=manual(row({parentage:'CHILD',parentAsin:'B000000002',parentSku:'PARENT-1',relationshipType:'variation'}));
 assert.equal(p.progress(b,[...approved(b),observation()],config).rows[0].parentPending,true);
 const parent={asin:'B000000002',sku:'PARENT-1',receipt:'parent-observed',observedAtUtc:later,present:false};
 assert.equal(p.progress(b,[...approved(b),observation(1,{parentCheck:parent})],config).rows[0].verification,'PARTIAL_OR_UNKNOWN');
 assert.throws(()=>p.progress(b,[...approved(b),observation(1,{parentCheck:{...parent,sku:'WRONG'}})],config),/Parent evidence/);
 assert.equal(p.progress(b,[...approved(b),observation(1,{parentCheck:{...parent,present:true}})],config).rows[0].verification,'MANUALLY_OBSERVED_MATCH');
});
test('bulk processing accepted is not verified, report must match exact row and SKU',()=>{
 const b=bulk([row(),row({catalogId:'a2',asin:'B000000002',sku:'SKU-2'})]);
 const initial=p.progress(b,approved(b),config);
 assert.throws(()=>p.progress(b,[...approved(b),observation()],config),/accepted processing/);
 const input={sourceText:'rowNo,sku,outcome,fieldErrorsJson,rowReceipt\n1,SKU-1,ACCEPTED,[],r1\n2,SKU-2,REJECTED,"[{""field"":""title"",""reason"":""Rejected value"",""correction"":""Correct title""}]",r2',reportReceipt:'report1',submissionReceipt:'upload-1',occurredAtUtc:'2026-12-03T10:10:00Z'};
 const report=p.processingReport(input,b,initial,now),progress=p.progress(b,[...approved(b),...report.results],config);
 assert.equal(progress.rows[0].processing,'ACCEPTED');assert.equal(progress.rows[0].verification,'UNKNOWN');assert.equal(progress.rows[1].processing,'REJECTED');
 assert.throws(()=>p.processingReport({...input,sourceText:input.sourceText.replace('SKU-2','OTHER')},b,initial,now),/mismatched/);
 assert.equal(p.progress(b,[...approved(b),...report.results,observation()],config).rows[0].verification,'MANUALLY_OBSERVED_MATCH');
});
test('owned unresolved followup and correction lineage do not manufacture completion',()=>{
 const b=manual(row()),progress=p.progress(b,[...approved(b),observation(1,{observed:{title:'Wrong'}})],config);
 assert.equal(p.disposition([{id:'old',batch:b,progress}],now).complete,false);
 const fixed=p.batch({schemaVersion:p.schema,rows:[row({before:{title:'Wrong'}})],correctionOf:'old',correctionRows:[1]},config,'LISTING_MANUAL',now);
 const newer=p.progress(fixed,[],config);assert.equal(p.disposition([{id:'old',batch:b,progress},{id:'new',batch:fixed,progress:newer}],now).complete,false);
 assert.equal(p.disposition([{id:'old',batch:b,progress},{id:'new',batch:fixed,progress:p.progress(fixed,[...approved(fixed),observation()],config)}],now).complete,true);
 const pending=p.progress(b,[...approved(b),{kind:'FOLLOW_UP',rowNo:1,externalReceipt:'followup-ref',occurredAtUtc:later,ownerId:'worker',dueAtUtc:'2026-12-03T13:00:00Z',nextAction:'Check external propagation'}],config);
 assert.equal(p.disposition([{id:'old',batch:b,progress:pending}],now).complete,true);
 assert.equal(p.disposition([{id:'old',batch:b,progress:pending}],'2026-12-03T14:00:00Z').complete,false);
});
