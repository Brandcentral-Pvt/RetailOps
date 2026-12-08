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

test('rule lifecycle preserves published version on edit and requires explicit activation after publish',()=>{
 const {transition}=require('../services/rulesV2/lifecycle');
 const draft={State:'DRAFT',Revision:1,DraftVersion:1,PublishedVersion:null};
 const step=(row,kind)=>{const n=transition(row,kind,row.Revision);return {State:n.state,Revision:n.revision,DraftVersion:n.draftVersion,PublishedVersion:n.publishedVersion};};
 assert.throws(()=>step(draft,'ACTIVATE'),{status:409});
 const paused=step(draft,'PUBLISH');assert.equal(paused.State,'PAUSED');
 const active=step(paused,'ACTIVATE');assert.equal(active.State,'ACTIVE');
 const edited=step(active,'SAVE');assert.equal(edited.PublishedVersion,1);assert.equal(edited.DraftVersion,2);
 const republished=step(edited,'PUBLISH');assert.equal(republished.State,'PAUSED');assert.equal(republished.PublishedVersion,2);
 assert.equal(step(step(republished,'ACTIVATE'),'PAUSE').State,'PAUSED');
 assert.throws(()=>transition(active,'PAUSE',1),{status:409});
});
test('lifecycle commands reject client-owned state and version hashes detect tampering',()=>{
 const l=require('../services/rulesV2/lifecycle');
 const cfg=normalize(config(leaf('stock','eq',0)));
 const row={ConfigJson:JSON.stringify(cfg),ConfigHash:l.hash(cfg),Name:cfg.name};
 assert.deepEqual(l.decode(row),cfg);
 assert.throws(()=>l.decode({...row,Name:'Other'}),{status:503});
 assert.throws(()=>l.command({requestId:'r1',expectedRevision:0,config:cfg,state:'ACTIVE'},'CREATE'),{status:400});
 assert.throws(()=>l.command({requestId:'r1',expectedRevision:1,config:cfg},'CREATE'),{status:400});
});

test('an employee-grouped task rule is explicit about dynamic scope and preserves old version hashes', () => {
 const {hash, decode} = require('../services/rulesV2/lifecycle');
 const base = {name:'Stock', source:'AMAZON_CATALOG', condition:leaf('stock','eq',0),
   action:'CREATE_TASK', task:{templateVersionId:'v1'}};
 const fixed = normalize({...base, sellerIds:['s2','s1']});
 const original = {name:'Stock', source:'AMAZON_CATALOG', sellerIds:['s1','s2'], condition:base.condition, action:'CREATE_TASK', task:base.task};
 assert.equal(hash(fixed), hash(original));
 const dynamic = normalize({...base, sellerScope:'ALL_ASSIGNED'});
 assert.deepEqual(decode({ConfigJson:JSON.stringify(dynamic), ConfigHash:hash(dynamic), Name:'Stock'}), dynamic);
 assert.notEqual(hash(dynamic), hash(fixed));
 for (const patch of [{sellerScope:'ALL_ASSIGNED',sellerIds:[]}, {sellerScope:'ALL_ASSIGNED',sellerIds:['s1']},
   {sellerScope:'ALL_ASSIGNED', action:'REPORT', task:undefined}, {sellerScope:'ALL'}, {}]) {
   assert.throws(() => normalize({...base,...patch}), {status:400});
 }
});
