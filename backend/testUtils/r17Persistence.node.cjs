'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {makePersistence,makeTaskReadPersistence,normalizeError}=require('../services/tasks/corePersistence');
function fixture({begin,commit}={}){
 const calls=[];
 class Transaction{
  async begin(){calls.push('begin');if(begin)throw begin;}
  async commit(){calls.push('commit');if(commit)throw commit;}
  async rollback(){calls.push('rollback');}
 }
 const db=makePersistence({sql:{Transaction,ISOLATION_LEVEL:{SERIALIZABLE:1}},getPool:async()=>({})});
 return {db,calls};
}
test('confirmed pre-commit SQL deadlocks are retried, including nested driver errors',async()=>{
 const {db,calls}=fixture();let n=0;
 const result=await db.transaction(async()=>{if(++n<3)throw Object.assign(Error('deadlock'),{originalError:{info:{number:1205}}});return 'ok';});
 assert.equal(result,'ok');assert.deepEqual(calls,['begin','rollback','begin','rollback','begin','commit']);
});
test('ambiguous commit failure is never automatically replayed',async()=>{
 const {db,calls}=fixture({commit:Object.assign(Error('connection lost'),{code:'ESOCKET'})});let n=0;
 await assert.rejects(db.transaction(async()=>++n),{status:503,code:'TASKS_COMMIT_OUTCOME_UNKNOWN'});
 assert.equal(n,1);assert.deepEqual(calls,['begin','commit','rollback']);
});
test('transaction begin and connection failures are normalized without claiming commit',async()=>{
 const {db,calls}=fixture({begin:Object.assign(Error('private connection error'),{code:'ETIMEOUT'})});
 await assert.rejects(db.transaction(async()=>{throw Error('must not execute');}),{status:503,code:'TASKS_DATABASE_UNAVAILABLE'});
 assert.deepEqual(calls,['begin']);
 assert.equal(normalizeError(Object.assign(Error('dup'),{number:2627})).status,409);
});
test('non-deadlock work failures roll back once and keep integrity errors',async()=>{
 const {db,calls}=fixture();let n=0;
 await assert.rejects(db.transaction(async()=>{n++;throw Object.assign(Error('guard'),{number:52103});}),{status:409,number:52103});
 assert.equal(n,1);assert.deepEqual(calls,['begin','rollback']);
});

test('task reads use their dedicated pool, bounded SQL lock waits and no deadlock replay',async()=>{
 const calls=[],readPool={name:'read'};
 class Transaction{
  constructor(pool){assert.equal(pool,readPool);}
  async begin(level){assert.equal(level,1);calls.push('begin');}
  request(){return {query:async sql=>{calls.push(sql);}};}
  async commit(){calls.push('commit');}
  async rollback(){calls.push('rollback');}
 }
 const db=makeTaskReadPersistence({sql:{Transaction,ISOLATION_LEVEL:{SERIALIZABLE:1}},
   getPool:async()=>{throw Error('read must never fall back to write pool');},
   getTaskWorkspaceReadPool:async()=>readPool});
 let work=0;
 await assert.rejects(db.transaction(async()=>{work++;throw Object.assign(Error('lock wait'),{number:1222});}),
   {code:'TASKS_READ_BUSY',status:503});
 assert.equal(work,1);assert.deepEqual(calls,['begin','SET LOCK_TIMEOUT 4000;','rollback']);
 calls.length=0;
 await assert.rejects(db.transaction(async()=>{work++;throw Object.assign(Error('deadlock'),{number:1205});}),{status:409});
 assert.equal(work,2);assert.deepEqual(calls,['begin','SET LOCK_TIMEOUT 4000;','rollback']);
 assert.equal(await db.transaction(async()=>42),42);
 assert.deepEqual(calls.slice(-3),['begin','SET LOCK_TIMEOUT 4000;','commit']);
});
