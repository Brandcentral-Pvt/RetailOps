'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {available,parseQuery,read} = require('../services/tasks/taskInventoryContext');

const clock = new Date('2026-12-05T19:10:00.000Z');
const ctx = {
  row: {Id:'task-1'}, profile: {profileKey:'OOS_REPLENISHMENT'},
  portfolio: [{Id:'in-1',MarketplaceSnapshot:'amazon.in'}, {Id:'other',MarketplaceSnapshot:'ajio'}],
};
const data = [[{reportDate:'2026-12-03',revision:3}],[{totalRows:1,taskItemsOnly:true}],[{sku:'Sku1',brandQuantity:0,vcQuantity:null,matchStatus:'BRAND_ONLY'}]];
function reader() {
  const bound = {};
  let statement;
  const req = {input(name,_type,value){bound[name]=value;return this;},async query(input){statement=input;return {recordsets:data};}};
  return {tx:{request:()=>req},sql:{VarChar:()=>1,NVarChar:()=>2,Date:3,Int:4},bound,sqlText:()=>statement};
}
test('defaults to the Indian business date and validates scalar parameters',()=>{
  assert.equal(parseQuery({sellerId:'in-1'},clock).asOfDate,'2026-12-06');
  for (const fields of [{page:'0'},{asOfDate:'2026-02-31'},{asOfDate:'2026-12-07'},{search:['x']},{scope:'all'}]) {
    assert.throws(()=>parseQuery({sellerId:'in-1',...fields},clock),{status:400});
  }
});
test('portfolio, marketplace, task profile and internal task scope must all be eligible before inventory SQL',async()=>{
  const r=reader(), f=parseQuery({sellerId:'in-1'},clock);
  for(const c of [{...ctx,profile:{profileKey:'LISTING_MANUAL'}},{...ctx,scope:{id:'team'}},{...ctx,portfolio:[]}]) {
    assert.equal(available(c),false);
    await assert.rejects(read(r.tx,r.sql,c,f),{status:403});
  }
  for (const sellerId of ['other','foreign']) {
    await assert.rejects(read(r.tx,r.sql,ctx,{...f,sellerId}),{status:403});
  }
  assert.deepEqual(r.bound,{});
});
test('uses published seller/date records and exact scoped task pins with literal search and bounded pagination',async()=>{
  const r=reader(),f=parseQuery({sellerId:'in-1',page:'3',search:' Sku% '},clock);
  const v=await read(r.tx,r.sql,ctx,f);
  assert.deepEqual(r.bound,{task:'task-1',seller:'in-1',asOfDate:'2026-12-06',search:'Sku%',offset:50,limit:25});
  assert.match(r.sqlText(),/p\.TaskInstanceId=@task AND p\.SellerId=@seller AND p\.Marketplace='amazon\.in'/);
  assert.match(r.sqlText(),/ReportDate<=@asOfDate ORDER BY ReportDate DESC,Revision DESC/);
  assert.match(r.sqlText(),/p\.sku IS NULL OR p\.sku=r\.Sku COLLATE Latin1_General_100_BIN2/);
  assert.match(r.sqlText(),/CHARINDEX\(@search/);
  assert.equal(v.rows[0].brandQuantity,0);
  assert.equal(v.rows[0].vcQuantity,null);
  assert.equal(v.snapshot.reportDate,'2026-12-03');
});
