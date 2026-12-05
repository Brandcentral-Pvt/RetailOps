'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const files=['001_pems_schema.js','002_pems_v2_schema.js','003_pems_v3_schema.js','004_pems_v4.js'];
function load(file){
 const source=fs.readFileSync(path.join(__dirname,'../migrations',file),'utf8');
 const module={exports:{}};
 vm.runInNewContext(source,{module,console:{log(){}},require(name){
  assert.equal(name,'../database/db');return {getPool:async()=>{throw Error('Expected supplied migration pool');}};
 }},{filename:file});
 return module.exports;
}
test('legacy migrations propagate SQL failures instead of acknowledging partial installs',async()=>{
 for(const file of files.slice(0,3)){
  const migration=load(file);
  let calls=0;
  const failure=Object.assign(Error('duplicate constraint or index'),{number:1750});
  const pool={request:()=>({query:async()=>{if(++calls===2)throw failure;}})};
  await assert.rejects(migration.up(pool),err=>err===failure);
  assert.equal(calls,2,file+' executed statements after a failure');
  calls=0;
  await migration.up({request:()=>({query:async()=>{calls++;}})});
  assert.equal(calls,migration.migrations.length);
 }
});
test('activity cascade is unique; legacy PEMS references point at canonical parent tables',()=>{
 const one=load(files[0]).migrations.join('\n');
 assert.match(one,/FK_PemsActivity_SubTask FOREIGN KEY \(SubTaskId\) REFERENCES PemsSubTasks\(Id\) ON DELETE CASCADE/);
 assert.match(one,/FK_PemsActivity_Instance FOREIGN KEY \(TaskInstanceId\) REFERENCES PemsTaskInstances\(Id\) ON DELETE NO ACTION/);
 const two=load(files[1]).migrations.join('\n'),three=load(files[2]).migrations.join('\n');
 assert.match(two,/FK_PemsNotif_Instance FOREIGN KEY \(TaskInstanceId\) REFERENCES PemsTaskInstances\(Id\)/);
 assert.match(three,/FK_AssignRule_Template FOREIGN KEY \(TemplateId\) REFERENCES PemsTaskTemplates\(Id\)/);
});
test('migration 004 creates event store before requiring its unique revision index',async()=>{
 const statements=[];
 await load(files[3]).up({request:()=>({query:async s=>{statements.push(s);}})});
 const create=statements.findIndex(s=>s.includes('CREATE TABLE dbo.PemsTaskEvents'));
 const unique=statements.findIndex(s=>s.includes('CREATE UNIQUE INDEX UX_PemsTaskEvents_TaskVersion'));
 assert.ok(create>=0&&unique>create);
 assert.match(statements[create],/TaskInstanceId varchar\(24\) NOT NULL/);
 assert.match(statements[unique],/PemsTaskEvents\(TaskInstanceId, Version\)/);
});
