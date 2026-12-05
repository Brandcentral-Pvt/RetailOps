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
