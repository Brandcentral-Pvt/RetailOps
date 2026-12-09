'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {trace,measure}=require('../services/rulesV2/runDiagnostics');
test('concurrent runs retain the innermost driver failure without exposing provider details',async()=>{
  const events=[],logger={info:(_,e)=>events.push(e),warn:(_,e)=>events.push(e)};
  const cause=Object.assign(Error('private sql'),{code:'ETIMEOUT'});
  const good=trace(logger,{attempt:1},()=>measure('catalog',async()=>42));
  const bad=trace(logger,{attempt:2},async()=>{try{await measure('admit',()=>measure('pins',async()=>{throw cause;}));}catch(e){throw Error('private context',{cause:e});}});
  await assert.rejects(bad);assert.equal(await good,42);
  const failure=events.find(e=>e.attempt===2);assert.deepEqual(failure.failure,{operation:'pins',driverCode:'ETIMEOUT'});
  assert.equal(failure.operations.pins.count,1);assert.ok(!JSON.stringify(events).includes('private'));
  assert.ok(!events.find(e=>e.attempt===1).operations.pins);
});
