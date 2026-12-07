'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const contracts=require('../services/tasks/r5BuyBoxPolicy');

const now='2026-12-02T12:00:00.000Z';
const submitted='2026-12-02T11:00:00.000Z';
const config=()=>({context:contracts.CONTEXT,maxObservationAgeMinutes:60,
  verificationDelayMinutes:5,retryIntervalMinutes:10,deadlineMinutes:90,maxAttempts:5,
  requiredSuccesses:2,fallbackQueue:'OPERATIONS_ESCALATION',
  merchantMappings:[{sellerId:'sellerA',merchantIds:['A001','A002']}]});
const expected={sellerId:'sellerA',catalogId:'catalogA',asinCode:'B012345678',marketplace:'amazon.in'};
const proof=()=>({trust:'PROVIDER_ATTESTED',adapterKey:'VERIFIED_PROVIDER',
  providerRequestId:'request-2',context:contracts.CONTEXT,
  sellerId:'sellerA',catalogId:'catalogA',asinCode:'B012345678',marketplace:'amazon.in',
  kind:'MARKED_WINNER',winnerMerchantId:'A001',requestStartedAtUtc:'2026-12-02T11:48:00.000Z',
  observedAtUtc:'2026-12-02T11:50:00.000Z',receivedAtUtc:'2026-12-02T11:51:00.000Z'});
function assess(value,options={}){return contracts.assess({
  proof:value,mapping:['A001','A002'],asOfUtc:now,submittedAtUtc:submitted,
  policy:config(),expected,...options});
}
test('merchant matching requires exact uppercase pinned merchant IDs',()=>{
  const p=contracts.policy(config());
  assert.equal(p.merchantMappings[0].merchantIds.length,2);
  assert.equal(assess(proof()).decision,'WON');
  assert.equal(assess({...proof(),winnerMerchantId:'A0011'}).decision,'LOST');
  assert.equal(assess({...proof(),winnerMerchantId:'a001'}).decision,'UNKNOWN');
  assert.equal(assess({...proof(),kind:'NO_FEATURED_OFFER',winnerMerchantId:null}).decision,'NO_FEATURED_OFFER');
});
test('no trust, no timestamp, no context or stale observation never means recovered',()=>{
  const cases=[
    null,{...proof(),trust:'MANUAL_ATTESTATION'},
    {...proof(),observedAtUtc:null},
    {...proof(),context:'CREATORS_DEFAULT_US'},
    {...proof(),sellerId:'sellerB'},
    {...proof(),catalogId:'catalogB'},
    {...proof(),asinCode:'B098765432'},
    {...proof(),marketplace:'amazon.com'},
    {...proof(),observedAtUtc:'2026-12-01T11:50:00.000Z'},
    {...proof(),requestStartedAtUtc:'2026-12-02T10:30:00.000Z'},
    {...proof(),kind:'UNKNOWN',winnerMerchantId:'A001'},
    {...proof(),winnerMerchantId:null},
    {...proof(),observedAtUtc:'2027-09-01T00:00:00.000Z'},
  ];
  for(const item of cases)assert.notEqual(assess(item).decision,'WON',JSON.stringify(item));
});
test('policy cannot invent provider timing, defaults or escalation recipients',()=>{
  assert.throws(()=>contracts.policy({...config(),merchantMappings:[]}));
  assert.throws(()=>contracts.policy({...config(),verificationDelayMinutes:0}));
  assert.throws(()=>contracts.policy({...config(),maxAttempts:1,requiredSuccesses:2}),
    /Verification attempts must allow/);
  assert.doesNotThrow(()=>contracts.policy({...config(),maxAttempts:2,requiredSuccesses:2}));
  assert.throws(()=>contracts.policy({...config(),maxObservationAgeMinutes:null}));
  assert.throws(()=>contracts.policy({...config(),deadlineMinutes:1}));
  assert.throws(()=>contracts.policy({...config(),requiredSuccesses:5,deadlineMinutes:10}));
  assert.throws(()=>contracts.policy({...config(),fallbackQueue:''}));
  assert.throws(()=>contracts.policy({...config(),merchantMappings:[
    {sellerId:'sellerA',merchantIds:['A001']},{sellerId:'sellerA',merchantIds:['A002']}]}));
  assert.throws(()=>contracts.policy({...config(),merchantMappings:[
    {sellerId:'sellerA',merchantIds:['a001']}]}));
});
test('employee cause is a hypothesis unless a direct external reference is supplied',()=>{
  const basic={itemId:'itemA',reason:'PRICE',evidenceLevel:'SUSPECTED',
    disposition:'INVESTIGATING',note:'Investigate offer status'};
  assert.equal(contracts.action(basic).evidenceLevel,'SUSPECTED');
  assert.throws(()=>contracts.action({...basic,evidenceLevel:'EXTERNALLY_CONFIRMED'}));
  assert.throws(()=>contracts.action({...basic,evidenceLevel:'EXTERNALLY_CONFIRMED',
    caseReference:'EXACT_CASE_45'}),/verified case-source receipt/);
});
test('timestamp parsing fails safely on invalid values',()=>{
  assert.ok(Number.isNaN(contracts.timestamp('2026-02-30T00:00:00.000Z')));
  assert.ok(Number.isNaN(contracts.timestamp(null)));
  assert.ok(Number.isFinite(contracts.timestamp(now)));
});

test('server-managed monitoring has no typed merchant mappings or client timing input',()=>{
  const p=contracts.managedPolicy({policy:{sources:{maxAgeMinutes:60},escalation:{}}});
  assert.equal(p.catalogMonitoring,true);
  assert.equal(p.maxObservationAgeMinutes,60);
  assert.equal(p.verificationDelayMinutes,15);
  assert.equal(p.retryIntervalMinutes,30);
  assert.equal(p.deadlineMinutes,240);
  assert.equal(p.maxAttempts,8);
  assert.equal(p.requiredSuccesses,2);
  assert.equal(p.fallbackQueue,'OPERATIONS_ESCALATION');
  assert.deepEqual(p.merchantMappings,[]);
  assert.equal(contracts.hash(contracts.policy(JSON.parse(JSON.stringify(p)))),contracts.hash(p));
  assert.equal(assess(proof(),{policy:p,mapping:[]}).decision,'UNKNOWN');
  assert.throws(()=>contracts.policy({...p,merchantMappings:config().merchantMappings}));
  assert.throws(()=>contracts.managedPolicy({policy:{sources:{maxAgeMinutes:1}}}));
  assert.equal(contracts.policy(config()).catalogMonitoring,undefined);
});

test('R38 affected ASIN filters and selected export IDs are bounded and exact',()=>{
 const a=require('../services/tasks/r5AffectedItems');
 assert.equal(a.filters({search:'  SKU A  ',stock:'OUT_OF_STOCK'}).search,'SKU A');
 assert.equal(a.scopedFilter({sellerId:'s1'},[{Id:'s1'}]).sellerId,'s1');
 for(const raw of [{sellerId:'all'},{outcome:'WON'},{stock:'arbitrary'},{proofStatus:'RECOVERED'},{search:['bad']},{query:'SELECT *'}])assert.throws(()=>a.filters(raw),{status:400});
 assert.throws(()=>a.scopedFilter({sellerId:'s2'},[{Id:'s1'}]),{status:400});
 assert.equal(a.selection(undefined),null);
 assert.deepEqual(a.selection(['row-b','row-a']),['row-a','row-b']);
 for(const raw of [null,[],['row-a','row-a'],['bad/id'],'row-a',Array.from({length:2501},(_,i)=>'row-'+i)])assert.throws(()=>a.selection(raw),{status:400});
});
test('R38 CSV and XLSX export preserve numeric zero, quotes, and safe text cells',()=>{
 const a=require('../services/tasks/r5AffectedItems'),XLSX=require('xlsx');
 const rows=[{asin:'B000000001',sellerName:'Seller One',sku:'SKU-1',currentPrice:0,stockLevel:0,remarks:'=HYPERLINK("bad")',proofStatus:'PENDING'}];
 const csv=a.exportFile(rows,'csv','task-1');
 assert.equal(csv.count,1);assert.equal(csv.fileName,'buy-box-affected-task-1.csv');
 assert.ok(csv.data.includes('"0"'));assert.ok(csv.data.includes("'=HYPERLINK"));
 const excel=a.exportFile(rows,'xlsx','task-1');
 assert.equal(excel.encoding,'base64');assert.equal(excel.format,'xlsx');
 const book=XLSX.read(excel.data,{type:'base64'}),sheet=book.Sheets['Affected ASINs'],data=XLSX.utils.sheet_to_json(sheet);
 assert.equal(data[0]['Current catalog price (INR)'],0);
 assert.equal(data[0]['Recorded stock quantity'],0);
 assert.equal(data[0].Remarks,'=HYPERLINK("bad")');
 assert.ok(Object.keys(sheet).filter(k=>!k.startsWith('!')).every(k=>!sheet[k].f));
 assert.throws(()=>a.exportFile(rows,'pdf','task-1'),{status:400});
 assert.equal(a.exportFile([],'csv','task-1').count,0);
});

test('R5 affected list and selected exports use only CTE columns in outer filters',async()=>{
 const affected=require('../services/tasks/r5AffectedItems');
 const statements=[];
 const tx={request(){return {input(){return this;},async query(statement){
  statements.push(statement);
  return {recordset:statement.includes('SELECT COUNT_BIG(*) n FROM items')?[{n:1}]:[{id:'row-a'}]};
 }}}};
 const type=()=>null,sql={VarChar:type,NVarChar:type,Bit:type,Int:type,MAX:-1};
 const schema={FeaturedOfferMerchantId:50,Marketplace:50};
 for(const raw of [{},{outcome:'VERIFIED'},{proofStatus:'NOT_REQUIRED'}]){
  const f=affected.filters(raw);
  await affected.read(tx,sql,'task-a',f,{schema,page:{skip:0,limit:50}});
  await affected.read(tx,sql,'task-a',f,{schema,ids:['row-a']});
 }
 assert.equal(statements.length,9);
 for(const statement of statements){
  const outer=statement.slice(statement.lastIndexOf('FROM items WHERE'));
  assert.ok(outer.startsWith('FROM items WHERE'));
  assert.doesNotMatch(outer,/\\bcatalog\\./i);
  assert.doesNotMatch(statement,/OPENJSON\\(ISNULL\\(catalog\\.BuyBoxes/i);
 }
 assert.match(statements[0],/catalog\\.FeaturedOfferMerchantId/);
 assert.doesNotMatch(statements[3],/catalog\\.FeaturedOfferMerchantId/);
});

test('configured R5 provider accepts only fresh nonce-bound merchant evidence',async()=>{
 const {makeProvider,configuration}=require('../services/tasks/r5TrustedProvider');
 const env={TASKS_R5_TRUSTED_PROVIDER_ENABLED:'true',TASKS_R5_PROOF_PROVIDER_URL:'https://provider.example/offer',TASKS_R5_PROOF_PROVIDER_TOKEN:'test-token'};
 const scope={context:contracts.CONTEXT,marketplace:'amazon.in',sellerId:'sellerA',catalogId:'catalogA',asinCode:'B012345678',merchantIds:['A001'],submittedAtUtc:'2026-12-02T11:00:00.000Z'};
 const clock=()=>new Date('2026-12-02T12:00:00.000Z');
 const run=override=>makeProvider({env,clock,fetchImpl:async(url,options)=>({ok:true,json:async()=>({...JSON.parse(options.body),providerRequestId:'request1',observedAtUtc:clock().toISOString(),kind:'MARKED_WINNER',winnerMerchantId:'A001',...override})})}).verifyOffer(scope);
 assert.equal(configuration(env).installed,true);
 assert.equal(configuration({...env,TASKS_R5_PROOF_PROVIDER_URL:'http://provider.example'}).installed,false);
 assert.equal((await run({})).proof.winnerMerchantId,'A001');
 for(const bad of [{nonce:'different'},{asinCode:'B000000001'},{observedAtUtc:'2026-12-02T11:59:00.000Z'},{winnerMerchantId:null}])assert.equal((await run(bad)).status,'UNAVAILABLE');
});

test('resolution workbook round trips exact identity and quoted multiline remarks, skips blank rows, rejects invalid actions',()=>{
 const XLSX=require('xlsx'),bulk=require('../services/tasks/r5BulkWorkbook'),affected=require('../services/tasks/r5AffectedItems');
 const items=[1,2,3].map(i=>({id:'item-'+i,sellerId:'s'+i,sellerName:'Same seller',asin:'B000000001',outcome:'OPEN'}));
 const book=XLSX.read(affected.exportFile(items,'xlsx','task-a').data,{type:'base64'});
 assert.deepEqual(book.SheetNames,['Affected ASINs','Resolution Template','Instructions']);
 const sheet=book.Sheets['Resolution Template'];
 for(const [address,v] of Object.entries({K2:'PRICE',L2:'ACTION_TAKEN',M2:'Price updated, seller confirmed.\nCheck again tomorrow.',K4:'OTHER',L4:'ACTION_TAKEN',M4:'bad'}))sheet[address]={t:'s',v};
 const parse=()=>bulk.parse(XLSX.write(book,{type:'buffer',bookType:'xlsx'}),'resolution.xlsx');
 const result=parse();
 assert.equal(result.rows.length,1);assert.equal(result.skipped,1);assert.equal(result.errors.length,1);
 assert.equal(result.rows[0].seller,'s1');assert.equal(result.rows[0].action.note,'Price updated, seller confirmed.\nCheck again tomorrow.');
 sheet.B4={t:'s',v:'item-1'};
 assert.throws(parse,/Duplicate item ID/);
});

test('native page verification is opt-in, scoped to managed tasks and rejects ambiguous evidence',async()=>{
 const {configuration,makeProvider}=require('../services/tasks/r5TrustedProvider');
 const env={TASKS_R5_TRUSTED_PROVIDER_ENABLED:'true'};
 assert.equal(configuration(env).adapterKey,'R5_AMAZON_IN_PAGE');
 assert.equal(configuration({}).installed,false);
 const scope={catalogMonitoring:true,context:contracts.CONTEXT,marketplace:'amazon.in',sellerId:'sellerA',catalogId:'catalogA',asinCode:'B012345678',merchantIds:['A001'],submittedAtUtc:'2026-12-02T11:00:00.000Z'};
 const observed={source:'AMAZON_IN_PRODUCT_PAGE',asin:scope.asinCode,merchantId:'A001',startedAtUtc:'2026-12-02T11:59:00.000Z',observedAtUtc:'2026-12-02T11:59:30.000Z'};
 const run=(record,request=scope)=>makeProvider({env,clock:()=>new Date('2026-12-02T12:00:00.000Z'),observe:async()=>record}).verifyOffer(request);
 const {proof}=await run(observed);
 assert.equal(proof.trust,'DIRECT_PAGE_OBSERVATION');
 const input={proof,mapping:scope.merchantIds,asOfUtc:'2026-12-02T12:00:00.000Z',submittedAtUtc:scope.submittedAtUtc,expected:scope,policy:{catalogMonitoring:true,maxObservationAgeMinutes:5}};
 assert.equal(contracts.assess(input).decision,'WON');
 assert.equal(contracts.assess({...input,policy:{maxObservationAgeMinutes:5}}).decision,'UNKNOWN');
 assert.equal((await run({...observed,merchantId:null})).status,'UNAVAILABLE');
 assert.equal((await run({...observed,asin:'B000000001'})).status,'UNAVAILABLE');
 assert.equal((await run(observed,{...scope,catalogMonitoring:false})).status,'UNAVAILABLE');
});
