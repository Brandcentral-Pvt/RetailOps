'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const access = require('../services/asinCatalogAccess');
const sql = { NVarChar: () => 'nvarchar', VarChar: 'varchar', MAX: -1 };
const user = { Id: 'manager', role: { name: 'brand_manager' }, assignedSellers: ['a'], permissions: ['marketplace_amazon','asinmanager_manage'] };
function request() {
 const inputs = {};
 return { inputs, input(key, _type, value) { inputs[key] = value; return this; } };
}
test('AM1: missing and mixed seller selections fail closed; explicit marketplace narrowing is enforced', () => {
 const req = request();
 const predicate = access.predicate(req, sql, user);
 assert.match(predicate, /cs.Id=a.SellerId/);
 assert.deepEqual(JSON.parse(req.inputs.catalogIds), ['a']);
 assert.deepEqual(JSON.parse(req.inputs.catalogMarkets), ['amazon.in']);
 assert.throws(() => access.predicate(request(), sql, user, {seller: ['a','b']}), { status: 403 });
 assert.throws(() => access.predicate(request(), sql, user, {marketplace:'ajio'}), { status: 403 });
 assert.equal(access.predicate(request(), sql, {...user, assignedSellers: []}), ' AND 1=0');
 assert.match(access.predicate(request(), sql, {...user, role:{name:'admin'}},{column:'SellerId'}), /SellerId IN \(SELECT cs.Id.*Marketplace/);
 assert.throws(() => access.predicate(request(), sql, null), { status:401 });
});
test('AM1: explicit record IDs and lifecycle values are bounded; zero is a valid numeric value', () => {
 for (const ids of [[], null, ['all,foreign'], Array(501).fill('a'), ['']]) assert.throws(() => access.idsOf(ids), {status:400});
 assert.deepEqual(access.idsOf(['a','a','b']), ['a','b']);
 assert.doesNotThrow(() => access.validateStatus('Archived'));
 assert.throws(() => access.validateStatus('enable-anything'), {status:400});
 assert.doesNotThrow(() => access.validateNumeric(0,'price',100));
 assert.throws(() => access.validateNumeric(-1,'price',100), {status:400});
});
function fixture({changed = false, paused = false, protectedRow = false, revoked = false, fail = false} = {}) {
 const events = [];
 const state = { changed, paused, protectedRow, revoked, fail };
 const fixtureFile = path.resolve(__dirname,'../services/asinCatalogAccess.js');
 const mod = new Module(fixtureFile, module);
 mod.filename=fixtureFile; mod.paths=Module._nodeModulePaths(path.dirname(fixtureFile));
 const original=mod.require.bind(mod);
 mod.require = name => name === './accessProfileService' ? {resolveAccessProfile: async () => ({
   ...user, assignedSellers: state.revoked ? [] : ['a']
 })} : original(name);
 mod._compile(require('node:fs').readFileSync(fixtureFile,'utf8'),fixtureFile);
 class Transaction {
   async begin() {events.push('begin');}
   async commit() {events.push('commit');}
   async rollback() {events.push('rollback');}
   request() {const req=request();return {...req,async query(q){
     if(q.includes('FROM dbo.Sellers')) return {recordset:[{ Id:'a', Marketplace:'amazon.in',IsActive:!paused }]};
     if(q.includes('FROM dbo.Users')) return {recordset:[{ Id:'manager',IsActive:true,RoleActive:true }]};
     if(q.includes('FROM dbo.Asins')) return {recordset:[{Id:'one', SellerId:changed&&q.includes('UPDLOCK')?'b':'a',SellerPauseOwned:protectedRow}]};
     throw Error('Unexpected query: '+q);
   }};}
 }
 const driver={...sql,Transaction,ISOLATION_LEVEL:{SERIALIZABLE:4}};
 const run = () => mod.exports.withWrite({},driver,async tx=>{
   await mod.exports.lockRows(tx,driver,user,['one']);
   events.push('write');
   if(state.fail) throw Error('write failed');
 });
 return {events,run};
}
test('AM1: writes reacquire owner and permission before effects; any failure rolls back',async()=>{
 for (const mode of ['changed','paused','protectedRow','revoked']) {
   const f=fixture({[mode]:true});
   await assert.rejects(f.run());
   assert.deepEqual(f.events,['begin','rollback']);
 }
 const failure=fixture({fail:true});
 await assert.rejects(failure.run());
 assert.deepEqual(failure.events,['begin','write','rollback']);
 const valid=fixture();
 await valid.run();
 assert.deepEqual(valid.events,['begin','write','commit']);
});
test('AM1: fact ownership uses the full catalog to resolve ambiguity and canonical IDs to prevent fanout',()=>{
 const query=access.ownedFact();
 assert.match(query,/g\.SellerId=a\.SellerId/);
 assert.match(query,/g\.SellerId IS NULL/);
 assert.match(query,/NOT EXISTS \(SELECT 1 FROM dbo\.Asins otherOwner/);
 assert.match(query,/MIN\(canonical.Id\)/);
 assert.throws(()=>access.ownedFact('g;drop table','a'));
});
