'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalize,evaluate}=require('../services/rulesV2/contract');
const config=condition=>({name:'Catalog rule',source:'AMAZON_CATALOG',sellerIds:['s1'],condition,action:'REPORT'});
const leaf=(field,operator,value)=>({field,operator,value});
test('nested condition evaluation respects explicit groups and preserves unknown data',()=>{
 const n=normalize(config({mode:'ALL',children:[{mode:'ANY',children:[leaf('stock','eq',0),leaf('rating','lt',3)]},leaf('buyBox','eq','LOST')]})).condition;
 assert.equal(evaluate(n,{stock:0,rating:5,buyBox:'LOST'}),true);
 assert.equal(evaluate(n,{stock:null,rating:5,buyBox:'LOST'}),null);
 assert.equal(evaluate(n,{stock:0,buyBox:'UNKNOWN'}),null);
 assert.equal(evaluate(n,{stock:1,rating:5,buyBox:'LOST'}),false);
});
test('typed zero and one remain numbers; missing is not zero',()=>{
 const n=normalize(config(leaf('stock','lt',1))).condition;
 assert.equal(evaluate(n,{stock:0}),true);assert.equal(evaluate(n,{stock:null}),null);
 assert.equal(evaluate(n,{stock:1}),false);
 assert.equal(evaluate(normalize(config({field:'stock',operator:'missing'})).condition,{stock:0}),false);
});
test('reject unsupported actions, fields, operators, wildcard scopes and malformed values',()=>{
 for(const input of [config(leaf('password','eq','x')),config(leaf('stock','OR 1=1',0)),config(leaf('stock','eq','0')),config({mode:'OR; DROP TABLE',children:[leaf('stock','eq',0)]}),{...config(leaf('stock','eq',0)),sellerIds:['all']},{...config(leaf('stock','eq',0)),action:'SQL'}])assert.throws(()=>normalize(input),{status:400});
});
