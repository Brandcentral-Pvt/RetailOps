'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { setImmediate:yieldToJob } = require('node:timers/promises');

const page = (asin, values = {}) => ({asin,url:'https://www.amazon.in/dp/'+asin,scrapedAt:new Date().toISOString(),
  title:'Page '+asin,currentPrice:149,rating:4.2,hasAplus:false,...values});
const listing = (id,name,winner=true) => ({isBuyBoxWinner:winner,merchantInfo:{id,name},price:{money:{amount:299}}});
const item = (asin, listings) => ({asin,offersV2:{listings},itemInfo:{title:{displayValue:'API '+asin}}});
function reply() { return {statusCode:200,status(code){this.statusCode=code;return this;},json(body){this.body=body;}}; }

function harness({items=[],pages={},rows=[],invalidateToken=false}={}) {
  const memory=new Map(), requests=[];
  class Redis {
    constructor(){this.status='ready';}
    on() {}
    async connect() {}
    async mget(...keys){return keys.map(key=>memory.get(key) || null);}
    async get(key){return memory.get(key) || null;}
    async setex(key,ttl,value){assert.ok(ttl>0);memory.set(key,value);}
  }
  const cred={id:'secondary',clientId:'test-id',clientSecret:'test',partnerTag:'test'};
  const stubs={
    '../../utils/buyBoxUtils':require('../utils/buyBoxUtils'),
    fs:{existsSync:()=>true,promises:{writeFile:async()=>{}}},
    xlsx:{read:()=>({Sheets:{data:{}},SheetNames:['data']}),write:()=>Buffer.alloc(0),
      utils:{sheet_to_json:()=>rows,json_to_sheet:()=>({}),book_new:()=>({}),book_append_sheet(){}}},
    axios:{async post(url){
      if (url.includes('oauth')||url.endsWith('/auth/o2/token')) {
        if (invalidateToken) throw new Error('token unavailable');
        return {data:{access_token:'test',expires_in:3600}};
      }
      return {data:{itemsResult:{items}}};
    }},
    ioredis:Redis,
    '../../services/creatorsApiCredentials':{count:1,credentials:[cred],get:()=>cred,markSuccess(){}},
    '../../services/creatorsApiRateGate':{accountKeyFor:()=> 'test',waitForTps:async()=>{},recordRequest:async()=>true},
    '../../services/playwrightScraperService':{async scrapeAsin(asin, options) {
      requests.push(asin);assert.equal(options.full,true);
      if (!Object.hasOwn(pages,asin))throw new Error('no product page');
      return pages[asin];
    }},
    '../../services/SystemLogService':{log:async()=>{}},'../../services/aiLqsService':{isAvailable:()=>false},
    '../../utils/lqs':{},'../../utils/titleAnalyzer':{},'../../utils/bulletPointsAnalyzer':{},'../../utils/imageAnalyzer':{},
  };
  const filename=path.resolve(__dirname,'../controllers/catalog/liveDataController.js');
  const module=new Module(filename),from=Module.createRequire(filename);
  module.require=name=>{
    if(name.startsWith('node:')||name==='path')return from(name);
    assert.ok(Object.hasOwn(stubs,name),'Unexpected inspector dependency '+name);
    return stubs[name];
  };
  module._compile(fs.readFileSync(filename,'utf8'),filename);
  return {ctrl:module.exports,requests,memory,async fetch(asins,metrics){
    const res=reply();await module.exports.fetchLiveDataV2({headers:{},body:{asins,metrics,ai:false}},res);
    assert.equal(res.statusCode,200,JSON.stringify(res.body));return res.body;
  }};
}

test('a missing API item, an unmarked listing, an explicit foreign winner and a failed page stay distinct',async()=>{
  const [a,b,c,d]=['B000000001','B000000002','B000000003','B000000004'];
  const h=harness({items:[item(b,[listing('FOREIGN1','RetailEZ Pvt Ltd',false)]),item(c,[listing('FOREIGN2','Cocoblu Retail')])],
    pages:{[a]:page(a,{soldBy:'ETrade Online',merchantId:'A2AL6IVND0I91F'}),
           [b]:page(b,{soldBy:null,merchantId:null}),[d]:page(d,{url:'https://www.amazon.in/dp/'+a})}});
  const data=await h.fetch([c,b,a,d],['seller','merchantId','buyBoxWinner','title','price','hasAplus']);
  assert.deepEqual(data.data.map(row=>row.asin),[c,b,a]);
  assert.deepEqual(data.notFound.map(row=>row.asin),[d]);
  assert.deepEqual(data.data.map(row=>[row.buyBoxWinner,row.seller,row.price]),[
    ['No','Cocoblu Retail',299],[null,null,149],['Yes','ETrade Online',149]]);
  assert.equal(data.data[2].merchantId,'A2AL6IVND0I91F');
  assert.equal(data.data[2].hasAplus,'No');
  const cached=await h.fetch([a],['buyBoxWinner','seller','merchantId']);
  assert.equal(cached.data[0].buyBoxWinner,'Yes');
  assert.equal(h.requests.filter(code=>code===a).length,1);
});

test('a missing seller label keeps the known API merchant ID and cannot be replaced by a different page winner',async()=>{
  const a='B000000005';
  const h=harness({items:[item(a,[listing('FOREIGNSELLER',null)])],pages:{[a]:page(a,{soldBy:'RetailEZ',merchantId:'AXOGFIT0PZZ7G'})}});
  const data=await h.fetch([a],['buyBoxWinner','merchantId','hasAplus']);
  assert.deepEqual([data.data[0].seller,data.data[0].merchantId,data.data[0].buyBoxWinner],['FOREIGNSELLER','FOREIGNSELLER','No']);
});

test('an upload with an unavailable API token returns the verified page and clears its persisted not-found list',async()=>{
  const a='B000000006';
  const h=harness({rows:[{ASIN:a}],invalidateToken:true,pages:{[a]:page(a,{merchantId:'AJ6SIZC8YQDZX'})}});
  const start=reply();await h.ctrl.uploadAndProcessV2({headers:{},body:{metrics:['merchantId','seller','buyBoxWinner']},file:{buffer:Buffer.alloc(0)}},start);
  assert.equal(start.statusCode,200);
  const id=start.body.jobId;
  for(let n=0;n<20;n++){await yieldToJob();if(JSON.parse(h.memory.get('ldi:job:'+id)).status==='completed')break;}
  const stored=JSON.parse(h.memory.get('ldi:job:'+id));
  assert.deepEqual([stored.status,stored.processed,stored.found,stored.notFound],['completed',1,1,0]);
  const res=reply();await h.ctrl.getResultsV2({params:{jobId:id}},res);
  assert.equal(res.body.notFound,undefined);
  assert.equal(res.body.data[0].buyBoxWinner,'Yes');
  assert.equal(res.body.data[0].seller,'AJ6SIZC8YQDZX');
});

test('the same seller on API and page can supply its missing merchant ID and that ID takes precedence',async()=>{
  const a='B000000007';
  const h=harness({items:[item(a,[listing(null,'Cocoblu Retail')])],
    pages:{[a]:page(a,{soldBy:'Cocoblu Retail',merchantId:'FOREIGNMERCHANT'})}});
  const data=await h.fetch([a],['merchantId','seller','buyBoxWinner']);
  assert.equal(data.data[0].seller,'Cocoblu Retail');
  assert.equal(data.data[0].merchantId,'FOREIGNMERCHANT');
  assert.equal(data.data[0].buyBoxWinner,'No');
});


test('an upload exceeding the page budget records every deferred ASIN in the results', async () => {
  const previousLimit = process.env.LIVE_SYNC_SCRAPE_MAX_ASINS;
  process.env.LIVE_SYNC_SCRAPE_MAX_ASINS = '1';
  try {
    const codes = ['B000000011', 'B000000012', 'B000000013'];
    const pages = Object.fromEntries(codes.map(asin => [asin, page(asin, {soldBy: 'ETrade Online'})]));
    const h = harness({rows: codes.map(asin => ({ASIN: asin})), invalidateToken: true, pages});
    const start = reply();
    await h.ctrl.uploadAndProcessV2({headers: {}, body: {metrics: ['seller']}, file: {buffer: Buffer.alloc(0)}}, start);
    const id = start.body.jobId;
    for (let i = 0; i < 20 && JSON.parse(h.memory.get('ldi:job:' + id)).status !== 'completed'; i++) await yieldToJob();
    const result = reply();
    await h.ctrl.getResultsV2({params: {jobId: id}}, result);
    assert.deepEqual(h.requests, codes.slice(0, 1));
    assert.deepEqual(result.body.data.map(row => row.asin), codes.slice(0, 1));
    assert.deepEqual(result.body.notFound.map(row => row.asin), codes.slice(1));
    for (const row of result.body.notFound) assert.match(row.pageLookupStatus, /deferred/i);

    const cached = harness({items: [
      item(codes[0], [listing(null, 'Cocoblu Retail')]),
      item(codes[1], [listing(null, 'RetailEZ')]),
      item(codes[2], [listing('KNOWN', 'Known seller')]),
    ], pages});
    const response = await cached.fetch(codes, ['buyBoxWinner']);
    assert.deepEqual(cached.requests, [codes[0]]);
    assert.match(response.data[1].pageLookupStatus, /deferred/i);
    assert.equal(response.data[2].pageLookupStatus, undefined);
  } finally {
    if (previousLimit === undefined) delete process.env.LIVE_SYNC_SCRAPE_MAX_ASINS;
    else process.env.LIVE_SYNC_SCRAPE_MAX_ASINS = previousLimit;
  }
});
