'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const s=require('../services/sellerSecurity');
const admin={Id:'admin',role:{name:'admin'},permissions:['*']};
const restricted={Id:'m',role:{name:'brand_manager'},permissions:['seller_view','seller_manage','marketplace_amazon','scraping_manage'],assignedSellers:['s1']};
const legacy={...restricted,permissions:['seller_view'],assignedSellers:['s1','s2']};
test('public seller DTO never exposes secret, raw config, or unauthorized contacts',()=>{
 const row={Id:'s1',Name:'Seller',Email:'contact@example.invalid',Marketplace:'amazon.in',SellerId:'merchant',IsActive:true,LiveSyncClientSecret:'secret-fixture',LiveSyncClientId:'client-fixture',Credentials:'private',Settings:'private',PartnerTag:'private',FutureSecret:'private',LiveSyncConfigured:1,OctoparseId:'task'};
 for(const user of [admin,restricted,legacy]){
  const dto=s.publicSeller(row,user),json=JSON.stringify(dto);
  for(const forbidden of ['secret-fixture','client-fixture','private','FutureSecret','LiveSyncClientSecret','Credentials','Settings','PartnerTag'])assert.ok(!json.includes(forbidden),forbidden);
  assert.equal(dto.liveSyncConfigured,true);
  assert.equal(Object.hasOwn(dto,'email'),user===admin);
 }
 assert.equal(Object.hasOwn(s.publicSeller(row,legacy),'octoparseId'),false);
});
test('seller scope combines explicit marketplace permissions with seller assignments',()=>{
 const inputs={};const request={input(k,t,v){inputs[k]=v;return this}};
 const sql={NVarChar:()=>{},MAX:999,VarChar:'varchar',Bit:'bit'};
 const q=s.bindScope(request,sql,restricted,{marketplace:'amazon.in',status:'Active',manager:'m1',search:'%_store'});
 assert.match(q,/OPENJSON\(@scopeIds\)/);assert.match(q,/OPENJSON\(@allowedMarkets\)/);assert.match(q,/us.UserId=@manager/);
 assert.deepEqual(JSON.parse(inputs.scopeIds),['s1']);
 assert.deepEqual(JSON.parse(inputs.allowedMarkets),['amazon.in']);assert.equal(inputs.active,true);
 assert.equal(inputs.search,'%[%][_]store%');
 assert.throws(()=>s.assertMarket(restricted,'ajio'),e=>e.status===403);
 assert.throws(()=>s.assertGlobal(restricted),e=>e.status===403);
 assert.throws(()=>s.assertGlobal({...admin,permissions:['scraping_manage','marketplace_amazon']}),e=>e.status===403);
 assert.doesNotThrow(()=>s.assertGlobal(admin));
 assert.equal(s.marketScope(legacy),null);
 assert.equal(s.bindScope(request,sql,{...legacy,assignedSellers:[]},{}),' WHERE 1=0');
});
test('strict query validation bounds pagination and rejects ambiguous filters',()=>{
 assert.deepEqual(s.parseFilters({limit:'5000',status:'Paused',marketplace:'Amazon',page:'2'}),{page:2,limit:1000,status:'Paused',marketplace:'amazon.in',manager:null,search:null});
 for(const q of [{page:'0'},{limit:'NaN'},{limit:'100001'},{status:['Active']},{marketplace:'invalid'},{manager:'x,y'},{search:'x'.repeat(201)}])assert.throws(()=>s.parseFilters(q),e=>e.status===400);
});
test('write validation rejects restricted configuration, assignment and contradictory lifecycle state',()=>{
 const bad=[{status:'wrong'},{status:'Active',isActive:false},{scrapeLimit:-1},{isActive:'false'},{assignedUserIds:['x','']},{unexpected:'field'},{email:'bad'}];
 for(const body of bad)assert.throws(()=>s.validateWrite(admin,body),e=>e.status===400);
 for(const body of [{assignedUserIds:['m2']},{liveSyncClientSecret:'opaque'},{email:'a@b.in'},{isPriority:true}])assert.throws(()=>s.validateWrite(restricted,body),e=>e.status===403);
 assert.throws(()=>s.validateWrite(restricted,{name:'Seller',marketplace:'amazon.in',sellerId:'merchant'},{create:true}),e=>e.status===403);
 assert.deepEqual(s.validateWrite(admin,{status:'Paused'}),{isActive:false});
 assert.deepEqual(s.validateWrite(admin,{assignedUserIds:['a','a','b']}),{assignedUserIds:['a','b']});
 const secret=' <opaque>&="quoted" ';
 assert.equal(s.validateWrite(admin,{liveSyncClientSecret:secret}).liveSyncClientSecret,secret);
});
test('only a global seller and tasks manager can designate a single task owner and supervisor',()=>{
 const pair={assigneeId:'employee',reviewerId:'supervisor'};
 assert.deepEqual(s.validateWrite(admin,{taskRouting:pair}),{taskRouting:pair});
 assert.deepEqual(s.validateWrite(admin,{taskRouting:null}),{taskRouting:null});
 for(const malformed of [null,{},[],{assigneeId:'a',reviewerId:'a'},{assigneeId:'a'},
  {assigneeId:'a',reviewerId:'b',extra:true},{assigneeId:'not allowed',reviewerId:'b'}]){
   if(malformed===null)continue;
   assert.throws(()=>s.validateWrite(admin,{taskRouting:malformed}),e=>e.status===400);
 }
 assert.throws(()=>s.validateWrite(restricted,{taskRouting:pair}),e=>e.status===403);
 assert.throws(()=>s.validateWrite({...admin,permissions:['seller_manage']},{taskRouting:pair}),e=>e.status===403);
});

test('explicit seller authorization fails closed before querying a foreign ID',async()=>{
 let reads=0;const pool={request(){return {input(){return this},async query(){reads++;return {recordset:[{Id:'s1',Marketplace:'ajio',IsActive:true}]}}}}};
 const sql={VarChar:'varchar'};
 await assert.rejects(s.checkedSeller({pool,sql,user:restricted,id:'s2'}),e=>e.status===403);assert.equal(reads,0);
 await assert.rejects(s.checkedSeller({pool,sql,user:restricted,id:'s1'}),e=>e.status===403);assert.equal(reads,1);
});
