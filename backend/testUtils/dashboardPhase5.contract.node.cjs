'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createFinancialCache,identity,readRevision}=require('../services/dashboardFinancialCache');
const {createAdmission,queryWithDeadline}=require('../services/dashboardReadBudget');
const blank=()=>({gmsDaily:[],adsDaily:[],sellerRows:[],sellingRows:[],topRows:[],sparkRows:[],portfolioRows:[]});
const args={user:{Id:'u1',role:{name:'brand_manager'},permissions:['dashboard_view']},scope:{isGlobal:false,unrestricted:false,empty:false,sellerIds:['s1','s2'],managerId:null},startDate:'2026-11-01',endDate:'2026-11-30',days:30,mode:'overview',pool:{}};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const fakeCache=()=>{const map=new Map();return {map,key:(...p)=>p.join(':'),isEnabled:async()=>true,get:async k=>map.has(k)?JSON.parse(map.get(k)):null,set:async(k,v)=>map.set(k,JSON.stringify(v))};};
test('financial cache hits require exact principal, dates, mode, manager and authorized seller scope',async()=>{
 const cache=fakeCache();let rev='r1',reads=0,clock=Date.parse('2026-11-30T00:00:00Z');
 const load=createFinancialCache({cache,read:async()=>rev,now:()=>clock});
 const read=over=>load({...args,load:async()=>{reads++;return {...blank(),gmsDaily:[{Date:'2026-11-01',Revenue:'123.45'}]};},...over});
 const a=await read();assert.equal(a.status,'miss');
 clock+=1000;
 const b=await read({scope:{...args.scope,sellerIds:['s2','s1']}});assert.equal(b.status,'hit');assert.equal(b.readAt,a.readAt);assert.deepEqual(a.data,b.data);assert.equal(reads,1);
 assert.equal((await read({user:{...args.user,Id:'u2'}})).status,'miss');
 assert.equal((await read({scope:{...args.scope,sellerIds:['s1']}})).status,'miss');
 assert.equal((await read({scope:{...args.scope,sellerIds:['s1'],managerId:'m1'}})).status,'miss');
 assert.equal((await read({mode:'products'})).status,'miss');
 assert.equal((await read({startDate:'2026-11-02',days:29})).status,'miss');
 assert.equal((await read({refresh:true})).status,'refresh');
 rev='r2';assert.equal((await read()).status,'miss');
 clock+=121000;assert.equal((await read()).status,'miss');
 assert.equal((await read({scope:{...args.scope,empty:true,sellerIds:[]}})).status,'bypass');
 assert.ok(cache.map.size<=3,'bounded keys per principal and mode');
});
test('uncertain revision, cache failure and revision changes bypass cache',async()=>{
 const cache=fakeCache();let rev='old',loads=0;
 const read=createFinancialCache({cache,read:async()=>rev});
 const load=async()=>{loads++;rev='new';return blank();};
 assert.equal((await read({...args,load})).status,'revision-changed');
 assert.equal(cache.map.size,0);
 rev=null;assert.equal((await read({...args,load:async()=>blank()})).status,'no-revision');
 const down=createFinancialCache({cache:{...cache,isEnabled:async()=>{throw Error('redis unavailable');}}});
 assert.equal((await down({...args,load:async()=>blank()})).status,'bypass');
 assert.equal(loads,1);
});
test('revision reader rejects partial source tokens and missing/disabled triggers',async()=>{
 let query;
 const names=['facts','catalog','sellers'];
 const rows=['gms','ads'].flatMap(domain=>names.map(source=>({domain,source,revision:'12345678-1234-1234-1234-123456789abc'})));
 const pool={request:()=>({query:async q=>{query=q;return {recordset:rows};}})};
 assert.ok(await readRevision(pool));assert.match(query,/dbo\.GmsReportRevision/);assert.match(query,/dbo\.AdsReportRevision/);assert.match(query,/is_disabled=0/);
 rows.pop();assert.equal(await readRevision(pool),null);
});
test('admission bounds running work and rejects excess/cancelled queue entries',async()=>{
 const gate=createAdmission({limit:1,maxQueued:1,waitMs:40});
 let release;const running=gate.run(()=>new Promise(r=>{release=r;}));await sleep(1);
 const c=new AbortController();const queued=gate.run(()=>assert.fail('cancelled read started'),c.signal);
 assert.deepEqual(gate.stats(),{active:1,queued:1,limit:1});
 await assert.rejects(gate.run(()=>null),e=>e.status===429);
 c.abort();await assert.rejects(queued,e=>e.code==='ECANCEL');
 const next=gate.run(()=>42);release(1);assert.equal(await running,1);assert.equal(await next,42);assert.equal(gate.stats().active,0);
});
test('queue wait and SQL deadline cancel the actual request, not just the HTTP promise',async()=>{
 const gate=createAdmission({limit:1,maxQueued:1,waitMs:10});
 let release;const running=gate.run(()=>new Promise(r=>{release=r;}));await sleep(1);
 await assert.rejects(gate.run(()=>null),e=>e.status===429);
 release();await running;
 let reject,cancelled=0;
 const req={query:()=>new Promise((_,r)=>{reject=r;}),cancel(){cancelled++;reject(Error('cancel'));}};
 // Keep the process alive for the intentionally short unref'ed deadline.
 const keep=sleep(30);
 await assert.rejects(queryWithDeadline(req,'select',undefined,5),e=>e.code==='ETIMEOUT');
 assert.equal(cancelled,1);await keep;
});
