'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
function loadCache({fail=false,pong='PONG'}={}){
 const instances=[];let release;
 const gate=new Promise(resolve=>{release=resolve;});
 class Redis{
  constructor(){this.status='wait';this.handlers={};this.pings=0;instances.push(this);}
  on(event,fn){this.handlers[event]=fn;}
  async connect(){this.status='connecting';await gate;if(fail)throw Error('fixture offline');this.status='ready';this.handlers.ready?.();}
  async ping(){this.pings++;return pong;}
  disconnect(){this.status='end';}
  async quit(){this.status='end';}
 }
 const module={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../services/cacheService.js'),'utf8'),{module,process:{env:{}},require:name=>name==='ioredis'?Redis:{warn(){},info(){}},setTimeout,clearTimeout});
 return {cache:module.exports,instances,release};
}
test('exported Redis probe awaits the same initial connection and verifies PONG',async()=>{
 const {cache,instances,release}=loadCache();
 assert.equal(typeof cache.ping,'function');
 const connecting=cache.connect(),one=cache.ping(),two=cache.ping();
 assert.equal(instances.length,1);assert.equal(instances[0].pings,0);
 release();assert.ok(await connecting);assert.equal(await one,true);assert.equal(await two,true);
 assert.equal(instances[0].pings,2);assert.equal(instances.length,1);
});
test('deep health rejects failed Redis connection and non-PONG reply',async()=>{
 for(const options of [{fail:true},{pong:'NO'}]){
  const {cache,release}=loadCache(options);const checked=cache.ping();release();assert.equal(await checked,false);
 }
});
