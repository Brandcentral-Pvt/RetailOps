'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const sql=fs.readFileSync(path.join(__dirname,'../../init-database.sql'),'utf8');
test('base schema has no SQL Server multiple delete-cascade paths',()=>{
 const graph=new Map();
 for(const table of sql.matchAll(/CREATE TABLE\s+(?:dbo\.)?(\w+)\s*\(\s*([\s\S]*?)\n\s*\);/gi)){
  for(const fk of table[2].matchAll(/FOREIGN KEY\s*\([^)]*\)\s*REFERENCES\s+(?:dbo\.)?(\w+)\s*\([^)]*\)\s*ON DELETE CASCADE/gi)){
   const parent=fk[1].toLowerCase(),child=table[1].toLowerCase();
   const list=graph.get(parent)||[];list.push(child);graph.set(parent,list);
  }
 }
 assert.ok(graph.size>10,'bootstrap FK inventory must be present');
 for(const root of graph.keys()){
  const visited=new Set();
  function walk(node){assert.ok(!visited.has(node),'duplicate cascade or cycle: '+root+' -> '+node);visited.add(node);for(const child of graph.get(node)||[])walk(child);}
  walk(root);
 }
 assert.match(sql,/FK_Alerts_Seller FOREIGN KEY \(SellerId\) REFERENCES Sellers\(Id\) ON DELETE NO ACTION/);
 assert.match(sql,/FK_Alerts_Asin FOREIGN KEY \(AsinId\) REFERENCES Asins\(Id\) ON DELETE CASCADE/);
});

test('all declared bootstrap index keys and included columns exist in the base tables',()=>{
 const tables=new Map();
 for(const m of sql.matchAll(/CREATE TABLE\s+(?:dbo\.)?(\w+)\s*\(\s*([\s\S]*?)\n\s*\);/gi)){
  const cols=new Set();
  for(const c of m[2].matchAll(/^\s*(\w+)\s+(?:(?:N?VARCHAR|N?CHAR|DECIMAL|NUMERIC|DATETIME2|VARBINARY|BINARY)\s*\([^)]*\)|INT|BIGINT|BIT|DATE|DATETIME|FLOAT|UNIQUEIDENTIFIER|TINYINT|SMALLINT|MONEY|TIME|TEXT|NTEXT|IMAGE)/gim)){
   cols.add(c[1].toLowerCase());
  }
  tables.set(m[1].toLowerCase(),cols);
 }
 assert.ok(tables.size>=58,'bootstrap table inventory is incomplete');
 assert.ok(!tables.has('pemsnotifications'),'notifications must be owned by the numbered PEMS migration');
 assert.ok(!tables.has('pemsassignmentrules'),'assignment rules must be owned by the numbered PEMS migration');
 let count=0;
 for(const index of sql.matchAll(/CREATE\s+(?:UNIQUE\s+)?(?:NONCLUSTERED\s+|CLUSTERED\s+)?INDEX\s+(\w+)\s+ON\s+(?:dbo\.)?(\w+)\s*\(([^)]*)\)(?:\s*INCLUDE\s*\(([^)]*)\))?/gi)){
  count++;
  const columns=tables.get(index[2].toLowerCase());
  assert.ok(columns,'missing table for '+index[1]);
  const names=[index[3],index[4]||''].join(',').split(',').map(v=>v.trim().replace(/\s+(ASC|DESC)$/i,'')).filter(Boolean);
  for(const name of names)assert.ok(columns.has(name.toLowerCase()),'missing column '+index[2]+'.'+name+' for '+index[1]);
 }
 assert.ok(count>=140,'bootstrap index inventory is incomplete');
});
