'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../migrations/014_node_schema_align.js'),'utf8');
function harness(rows,sqlSource='INSERT INTO Example (ID, provided) VALUES (@id,@value)'){
 const module={exports:{}};
 const requests=[];
 const scan=path.join('/virtual','backend','controllers');
 const fakeFs={
  existsSync(p){return p===scan;},
  readdirSync(){return [{name:'sample.js',isDirectory:()=>false}];},
  readFileSync(){return sqlSource;}
 };
 vm.runInNewContext(source,{module,__dirname:'/virtual/backend/migrations',console:{log(){}},require(name){
  if(name==='fs')return fakeFs;
  if(name==='path')return path;
  if(name==='../database/db')return {sql:{NVarChar:'nvarchar'}};
  throw Error('Unexpected dependency '+name);
 }});
 const pool={request(){
  const input={};
  return {input(name,_type,value){input[name]=value;return this;},async query(query){
   requests.push({query,input:{...input}});
   return {recordset:query.includes('FROM sys.columns c')&&input.t?rows:[]};
  }};
 }};
 return {up:()=>module.exports.up(pool),requests};
}
const col=(name,type,extra={})=>({name,TypeName:type,is_identity:false,is_nullable:false,is_computed:false,default_object_id:0,IsPk:0,IsFk:1,IsReferencedKey:0,IsUserDefined:false,...extra});
test('uses actual flat sys.columns lengths and scale instead of nested type metadata',async()=>{
 const h=harness([
  col('Id','varchar',{IsPk:1,max_length:24}),col('Provided','nvarchar',{max_length:100}),
  col('SellerId','varchar',{max_length:50,collation_name:'SQL_Latin1_General_CP1_CI_AS'}),
  col('LongText','nvarchar',{max_length:-1}),col('ShortText','nvarchar',{max_length:80}),
  col('BinaryValue','varbinary',{max_length:-1}),col('DecimalValue','decimal',{precision:18,scale:4}),
  col('PreciseDate','datetime2',{scale:3}),col('FloatValue','float',{precision:24})
 ]);
 await h.up();
 const ddl=h.requests.map(r=>r.input.ddl).filter(Boolean);
 for(const expected of [
  '[SellerId] VARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NULL',
  '[LongText] NVARCHAR(MAX) NULL','[ShortText] NVARCHAR(40) NULL',
  '[BinaryValue] VARBINARY(MAX) NULL','[DecimalValue] DECIMAL(18,4) NULL',
  '[PreciseDate] DATETIME2(3) NULL','[FloatValue] FLOAT(24) NULL'
 ])assert.ok(ddl.some(s=>s.includes(expected)),expected);
 assert.equal(ddl.length,7);
 const read=h.requests.find(r=>r.input.t);
 assert.match(read.query,/c\.max_length, c\.precision, c\.scale/);
 assert.match(read.query,/tbl\.schema_id = SCHEMA_ID\('dbo'\)/);
});
test('never alters keys, computed columns, or unsupported/invalid types',async()=>{
 const h=harness([
  col('Id','varchar',{IsPk:1,max_length:24}),
  col('Referenced','varchar',{max_length:24,IsReferencedKey:1}),
  col('Computed','int',{is_computed:true,IsFk:0}),
  col('InvalidLength','nvarchar',{max_length:7}),
  col('Custom','varchar',{max_length:20,IsUserDefined:1}),
  col('BadPrecision','decimal',{precision:10,scale:11}),
  col('NotTyped',undefined),col('AuditFlag','bit',{IsFk:0})
 ]);
 await h.up();
 const ddl=h.requests.map(r=>r.input.ddl).filter(Boolean);
 assert.equal(ddl.length,1);
 assert.match(ddl[0],/DEFAULT \(0\) FOR \[AuditFlag\]/);
});
