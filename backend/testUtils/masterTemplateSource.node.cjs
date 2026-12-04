'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {loadMaster}=require('../services/tasks/masterTemplateSource');
const registry=require('../services/tasks/profileRegistry');
const contracts=require('../services/tasks/canonicalContracts');
const reader=require('../services/tasks/workbookReader');
const fixture=require('./fixtures/tasksRebuildR3Workbook.cjs');
test('runtime source is an exact copy of the reviewed export',()=>{
 assert.deepEqual(fs.readFileSync(path.join(__dirname,'../services/tasks/data/dailyOpsMaster.csv')),fs.readFileSync(path.join(__dirname,'../__tests__/fixtures/dailyOpsMaster.csv')));
});
test('master sheet covers 92 rows, 13 task IDs, 14 profiles and 91 activities with truthful provenance',async()=>{
 const master=loadMaster(),original=reader.normalizeWorkbook({fileName:'trainer.xlsx',buffer:await fixture.workbook()});
 assert.deepEqual(master.summary,{profileCount:14,sourceTaskIdCount:13,rowCount:92,activityCount:91});
 assert.equal(master.file.fileName.endsWith('.csv'),true);
 assert.notEqual(master.file.sha256,registry.SOURCE.sha256);
 for(const p of master.profiles){
  const old=original.profiles.find(x=>x.profileKey===p.profileKey);
  assert.equal(p.sourceContentHash,old.sourceContentHash,p.profileKey);
  assert.deepEqual(reader.semantic(p),reader.semantic(old));
  assert.equal(p.definition.activities.length,p.sourceRows.length-(p.sourceRows.includes(43)?1:0));
  assert.equal(contracts.definition(p.definition).hash,contracts.hash(p.definition));
  assert.equal(contracts.readiness(p.definition).policyComplete,false);
  assert.ok(p.definition.activities.every(a=>a.required===false&&a.outputKind==='TEXT'&&!a.dependsOn.length));
  for(const row of p.sourceRowsDetail){
   const activity=p.definition.activities.find(a=>a.key==='ROW_'+(row.mergedFrom?Number(row.mergedFrom.slice(1)):row.row));
   assert.ok(activity,p.profileKey+' row '+row.row);
   if(row.cells.G.trim())assert.ok(activity.instructions.includes(row.cells.G.trim()),'Missing SOP for row '+row.row);
   if(!row.mergedFrom&&row.resolvedSubTask.trim().length>180)assert.ok(activity.instructions.includes(row.resolvedSubTask.trim()));
  }
 }
});
