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

function missingTablesFixture(type, existing=[]) {
 const statements=[],lookups=[],created=new Set(existing);
 const source=fs.readFileSync(path.join(__dirname,'../migrations/020_missing_tables.js'),'utf8');
 const module={exports:{}};
 const pool={request:()=>({query:async statement=>{
  statements.push(statement);
  const name=/CREATE TABLE (\w+)/.exec(statement)?.[1];
  if(name)created.add(name);
 }})};
 vm.runInNewContext(source,{module,console:{log(){}},require(name){
  assert.equal(name,'./_helpers');
  return {
   tableExists:async(p,table)=>{assert.equal(p,pool);return created.has(table);},
   columnTypeDdl:async(p,table,column)=>{assert.equal(p,pool);lookups.push([table,column]);return type;}
  };
 }},{filename:'020_missing_tables.js'});
 return {run:()=>module.exports.up(pool),statements,lookups,created};
}
test('migration 020 preserves both ASIN history foreign keys on fresh and legacy ID lengths',async()=>{
 for(const type of ['varchar(50)','varchar(24)','nvarchar(100)']){
  const f=missingTablesFixture(type);
  await f.run();
  assert.deepEqual(f.lookups,[['Asins','Id'],['Asins','Id']]);
  for(const table of ['TagsHistory','SubBsrHistory']){
   const ddl=f.statements.find(s=>s.includes('CREATE TABLE '+table+' ('));
   assert.ok(ddl);
   assert.ok(ddl.includes('AsinId '+type+' NOT NULL'));
   assert.ok(ddl.includes('FOREIGN KEY (AsinId) REFERENCES Asins(Id) ON DELETE CASCADE'));
   assert.ok(ddl.includes('CREATE INDEX IX_'+table+'_Asin_'));
  }
  const count=f.statements.length;
  await f.run();
  assert.equal(f.statements.length,count);
  assert.equal(f.lookups.length,2);
 }
});
test('migration 020 refuses to create an ASIN history table when the referenced type is missing or unsafe',async()=>{
 for(const type of [null,'varchar(MAX)','varchar(50); DROP TABLE Asins;']){
  const f=missingTablesFixture(type);
  await assert.rejects(f.run(),/cannot resolve a supported Asins.Id type/);
  assert.ok(!f.statements.some(s=>s.includes('CREATE TABLE TagsHistory')));
  assert.ok(!f.statements.some(s=>s.includes('CREATE TABLE SubBsrHistory')));
 }
});
