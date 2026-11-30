import test from 'node:test';
import assert from 'node:assert/strict';
import {createDashboardInvalidator,FINANCIAL_KEYS,REALTIME_KEYS} from '../../utils/dashboardInvalidation.mjs';
test('realtime bursts coalesce duplicate queries and preserve a fixed trailing deadline',()=>{
 const callbacks=[],calls=[];
 const invalidator=createDashboardInvalidator({invalidate:k=>calls.push(k),schedule:fn=>{callbacks.push(fn);return callbacks.length;},cancel:()=>{}});
 for(let i=0;i<100;i++)for(const key of REALTIME_KEYS.dataUpdate)invalidator.add(key);
 assert.equal(callbacks.length,1);
 assert.deepEqual(calls,[]);
 callbacks[0]();
 assert.deepEqual(calls,FINANCIAL_KEYS);
 invalidator.add(['dashboard','scoped']);invalidator.dispose();callbacks[1]();
 assert.equal(calls.length,3);
});
test('financial refresh does not invalidate live tasks, logs, pipeline or options',()=>{
 assert.ok(FINANCIAL_KEYS.every(k=>k.length===2));
 assert.ok(!REALTIME_KEYS.dataUpdate.some(k=>['tasks','alerts','options','pipeline','activity'].some(x=>k.includes(x))));
 assert.deepEqual(REALTIME_KEYS.alerts,[['alerts','dashboard'],['dashboard','operations']]);
});
