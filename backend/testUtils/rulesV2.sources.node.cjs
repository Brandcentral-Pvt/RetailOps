'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalize } = require('../services/rulesV2/contract');
const { decode, hash } = require('../services/rulesV2/lifecycle');
const { resolveDates } = require('../services/rulesV2/sourceDates');
const { makeService } = require('../services/rulesV2/service');
const { sources } = require('../services/rulesV2/sources/registry');

const stock = { name: 'Stock rule', source: 'AMAZON_CATALOG', sellerIds: ['s2', 's1'],
  condition: { field: 'stock', operator: 'eq', value: 0 }, action: 'REPORT' };
const inventory = { ...stock, sellerIds: ['s1'], source: 'PUBLISHED_INVENTORY', snapshot: { maxAgeDays: 1 },
  condition: { field: 'brandQuantity', operator: 'eq', value: 0 } };
const gms = { ...stock, sellerIds: ['s1'], source: 'GMS_SALES', window: { days: 3 },
  condition: { field: 'gmsOrderedUnits', operator: 'gt', value: 10 } };
const pricing = { ...inventory, source: 'ACCOUNTING_PRICING', baselineVersionId: 'v7',
  condition: { field: 'approvedPaise', operator: 'gt', value: 0 } };
const grants = ['rules_view', 'asinmanager_view'];
const identity = { Id: 'u', IsActive: true, RoleActive: true };
const seller = { Id: 's1', IsActive: true, Marketplace: 'amazon.in' };

function serviceFixture({ permissions = grants, role = 'admin', sellers = [seller], rows = [], evidence = [] } = {}) {
  const queries = [];
  class Transaction {
    async begin() {}
    async commit() {}
    async rollback() {}
    request() {
      const parameters = {};
      return {
        input(name, _type, value) { parameters[name] = value; return this; },
        async query(statement) {
          queries.push({ statement, parameters });
          if (statement.includes('FROM dbo.Users U')) return { recordset: [identity] };
          if (statement.includes('s.IsActive FROM dbo.Sellers s WITH')) return { recordset: sellers };
          if (statement.includes('SELECT s.Id FROM dbo.Sellers s WITH')) return {recordset:sellers.filter(s=>s.IsActive&&s.Marketplace==='amazon.in').map(s=>({Id:s.Id}))};
          const top = statement.match(/SELECT TOP \((\d+)\)/)?.[1];
          if (top && [500,50001].includes(Number(top))) {
            return {recordset:rows.slice(0,Number(top)).map(row=>({...row}))};
          }
          if (statement.includes('WITH eligible AS')) return { recordset: evidence };
          throw Error('Unexpected fixture query: ' + statement);
        },
      };
    }
  }
  const sql = { Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 4 }, Char: n => n, VarChar: n => n, NVarChar: n => n, Int: 1 };
  return { queries, sql, tx:new Transaction(), service: makeService({ sql, getPool: async () => ({}),
    resolveAccessProfile: async () => ({ permissions, role: { Name: role } }) }) };
}

test('the deployed RS02 catalog config retains its exact hash and decodes intact', () => {
  const config = normalize(stock);
  const expected = '9d9f1cd9b855858f9aab71d19d8b1466b3bdb4bda915d7a7c8c952a9fe6ad38c';
  assert.equal(hash(config), expected);
  assert.deepEqual(decode({ ConfigJson: JSON.stringify(config), Name: config.name, ConfigHash: expected }), config);
});

test('fixed and relative calendar windows resolve across the India midnight, leap day and year boundary', () => {
  const before = Date.parse('2024-03-01T18:29:59.999Z'), after = before + 1;
  assert.deepEqual(resolveDates(gms, before), { startDate: '2024-02-27', endDate: '2024-02-29', previousStartDate: '2024-02-24', previousEndDate: '2024-02-26' });
  assert.deepEqual(resolveDates(gms, after), { startDate: '2024-02-28', endDate: '2024-03-01', previousStartDate: '2024-02-25', previousEndDate: '2024-02-27' });
  assert.equal(resolveDates(inventory, after).asOfDate, '2024-03-02');
  assert.equal(resolveDates({ window: { days: 1, endDate: '2024-01-01' } }, after).previousStartDate, '2023-12-31');
  for (const cfg of [
    { window: { days: 2, endDate: '2024-03-02' } }, { snapshot: { maxAgeDays: 0, asOfDate: '2024-03-03' } },
    { window: { days: 90, endDate: '0001-01-02' } }, { snapshot: { maxAgeDays: 4, asOfDate: '0001-01-05' } },
  ]) assert.throws(() => resolveDates(cfg, after), { status: 400 });
});

test('source contracts reject mixed fields, invalid windows and unpinned pricing', () => {
  for (const input of [inventory, gms, pricing]) {
    const config = normalize(input);
    assert.deepEqual(decode({ ConfigJson: JSON.stringify(config), Name: config.name, ConfigHash: hash(config) }), config);
  }
  for (const input of [
    { ...inventory, condition: stock.condition }, { ...stock, snapshot: { maxAgeDays: 2 } },
    { ...inventory, snapshot: { maxAgeDays: -1 } }, { ...pricing, baselineVersionId: 'all' },
    { ...gms, window: { days: 91 } }, { ...gms, window: { days: 1, endDate: '2023-02-29' } },
    { ...gms, window: { days: 1, previousStartDate: '2020-01-01' } }, { ...gms, window: undefined },
    { ...gms, condition: { field: ['gmsOrderedUnits'], operator: 'gt', value: 2 } },
  ]) assert.throws(() => normalize(input), { status: 400 });
});

test('schema lists only authorized data sources and keeps SQL private', async () => {
  const limited = await serviceFixture().service.schema({ actorId: 'u' });
  assert.deepEqual(limited.sources.map(s => s.key), ['AMAZON_CATALOG', 'LISTING_QUALITY', 'CATALOG_QUALITY']);
  const admin = await serviceFixture({ permissions: ['*'] }).service.schema({ actorId: 'u' });
  assert.equal(admin.sources.length, 12);
  assert.equal(new Set(sources.map(source => source.key)).size, 12);
  assert.equal(admin.sources.some(s => 'query' in s), false);
  assert.deepEqual(admin.sources.find(s => s.key === gms.source).window.days, [1, 90]);
  for (const source of sources) assert.ok(Object.keys(source.fields).length);
});

test('revoked grants, mixed seller aliases, inactive sellers and wrong marketplaces stop before evidence is read', async () => {
  for (const [opts, input] of [
    [{}, inventory], [{ permissions: [...grants, 'tasks_view'] }, pricing],
    [{ permissions: ['*'], role: 'brand_manager' }, inventory],
    [{ permissions: ['*'] }, { ...inventory, sellerIds: ['s1', 'S1'] }],
    [{ permissions: ['*'], sellers: [{ ...seller, IsActive: false }] }, gms],
    [{ permissions: ['*'], sellers: [{ ...seller, Marketplace: 'myntra' }] }, gms],
  ]) {
    const { service, queries } = serviceFixture(opts);
    await assert.rejects(service.preview({ actorId: 'u', input }), { status: 403 });
    assert.equal(queries.some(q => /SELECT TOP \((500|50001)\)/.test(q.statement)), false);
  }
});

test('preview preserves zero, absent and missing evidence and binds exact calendar strings', async () => {
  const rows = ['c1', 'c2', 'c3'].map(catalogId => ({ catalogId, sellerId: 's1', asin: 'A', sku: catalogId }));
  const opts = { permissions: ['*'], rows, evidence: [{ catalogId: 'c1', brandQuantity: 0 }, { catalogId: 'c2', brandQuantity: 3 }] };
  const { service, queries } = serviceFixture(opts);
  const input = { ...inventory, snapshot: { asOfDate: '2024-02-29', maxAgeDays: 0 } };
  const result = await service.preview({ actorId: 'u', input });
  assert.deepEqual([result.evaluated, result.matched, result.unmatched, result.unknown], [3, 1, 1, 1]);
  assert.equal(result.source, 'PUBLISHED_INVENTORY');
  assert.equal(result.liveProof, false);
  assert.equal(result.sample[0].brandQuantity, 0);
  const query = queries.at(-1);
  assert.equal(query.parameters.asOfDateIso, '2024-02-29');
  assert.equal(query.parameters.maxAgeDays, 0);
  assert.deepEqual(JSON.parse(query.parameters.ids), ['s1']);
  assert.equal(result.timeZone, 'Asia/Kolkata');
  const missing = await service.preview({ actorId: 'u', input: { ...input, condition: { field: 'brandQuantity', operator: 'missing' } } });
  assert.deepEqual(missing.sample.map(r => r.catalogId), ['c3']);
  assert.equal(missing.sample[0].brandQuantity, null);
});

test('duplicate and out-of-portfolio evidence fail closed and oversized portfolios skip the source query', async () => {
  const row = { catalogId: 'c1' };
  for (const evidence of [[row, row], [{ catalogId: 'outside' }]]) {
    const { service } = serviceFixture({ permissions: ['*'], rows: [row], evidence });
    await assert.rejects(service.preview({ actorId: 'u', input: inventory }), { code: 'RULES_SOURCE_INTEGRITY' });
  }
  // Preview is an exploratory 500-row sample. Execution still rejects an
  // oversized 50,000-row portfolio before reading external source facts.
  const catalogRows=Array.from({length:50001},(_,i)=>({catalogId:'c'+i,sellerId:'s1',asin:'A'+i,sku:'S'+i}));
  const { service, sql, tx, queries } = serviceFixture({ permissions: ['*'], rows: catalogRows });
  const sampled=await service.preview({actorId:'u',input:inventory});
  assert.equal(sampled.evaluated,500);
  assert.equal(sampled.matched,0);
  assert.ok(queries.some(q=>q.statement.includes('SELECT TOP (500)')));
  const before=queries.length;
  await assert.rejects(require('../services/rulesV2/catalog').evaluateRun(tx,sql,normalize(inventory)),{status:400});
  assert.ok(queries.slice(before).some(q=>q.statement.includes('SELECT TOP (50001)')));
  assert.equal(queries.slice(before).some(q=>q.statement.includes('WITH eligible AS')),false,
    'oversized execution must fail before querying source evidence');
});

test('task rules pin exactly one published template and preserve REPORT configuration hashes', () => {
  const task = { templateVersionId: 'published-1' };
  const bound = normalize({ ...stock, action: 'CREATE_TASK', task });
  assert.deepEqual(bound.task, task);
  assert.deepEqual(decode({ ConfigJson: JSON.stringify(bound), ConfigHash: hash(bound), Name: bound.name }), bound);
  for (const options of [
    { action: 'REPORT', task }, { action: 'CREATE_TASK' }, { action: 'CREATE_TASK', task: { templateVersionId: 'all' } },
    { action: 'CREATE_TASK', task: { ...task, reviewerId: 'someone' } },
    { action: 'CREATE_TASK', task, sellerOverride: 's1' },
  ]) assert.throws(() => normalize({ ...stock, ...options }), { status: 400 });
});
test('rule action discovery and previews respect both Tasks grants', async () => {
  const input = { ...stock, action: 'CREATE_TASK', task: { templateVersionId: 'published-1' } };
  for (const permissions of [grants, [...grants, 'tasks_manage'], [...grants, 'tasks_view']]) {
    const { service, queries } = serviceFixture({ permissions });
    const schema = await service.schema({ actorId: 'u' });
    assert.deepEqual(schema.actions, ['REPORT','SEND_ALERT']);
    assert.equal(schema.taskAction, undefined);
    await assert.rejects(service.preview({ actorId: 'u', input }), { status: 403 });
    assert.equal(queries.some(q => /SELECT TOP \((500|50001)\)/.test(q.statement)), false);
  }
  const schema = await serviceFixture({ permissions: ['*'] }).service.schema({ actorId: 'u' });
  assert.deepEqual(schema.actions, ['REPORT', 'CREATE_TASK','SEND_ALERT']);
  assert.deepEqual(schema.taskAction.profiles, ['MANAGEMENT_REQUEST','BUY_BOX_RECOVERY','OOS_REPLENISHMENT','ASP_RECONCILIATION','LISTING_MANUAL','LISTING_BULK']);
  assert.ok(schema.taskAction.workflowCompatibility.every(s=>s.profiles.length===14));
  assert.equal(schema.taskAction.maxItemsPerTask, 200);
  assert.deepEqual(schema.taskAction.sellerScopes,['ALL_ASSIGNED']);
});

test('custom alert definitions and optional task alerts reject arbitrary delivery data',()=>{
  const alert=normalize({...stock,action:'SEND_ALERT'});
  assert.equal(alert.action,'SEND_ALERT');
  const task=normalize({...stock,action:'CREATE_TASK',task:{templateVersionId:'v1',notifyOnMatch:true}});
  assert.equal(task.task.notifyOnMatch,true);
  for(const input of [
    {...alert,recipientId:'other'}, {...alert,message:'custom'}, {...alert,task:{templateVersionId:'v1'}},
    {...task,task:{...task.task,notifyOnMatch:false}}, {...task,task:{...task.task,recipientId:'other'}}
  ]) assert.throws(()=>normalize(input),{status:400});
});

test('extra daily metrics expose validated period totals and their comparison fields',()=>{
  const {byKey}=require('../services/rulesV2/sources/registry');
  for(const [source,field] of [['AMAZON_ADS','adsCpc'],['AMAZON_ADS','adsCostPerOrderChangePct'],
    ['GMS_SALES','gmsOrderedRevenuePerUnit'],['GMS_SALES','gmsReturnsToShippedUnitsPctPrevious']]){
    assert.equal(byKey.get(source).fields[field].type,'number');
    assert.equal(normalize({...stock,action:'SEND_ALERT',source,window:{days:7},
      condition:{field,operator:'gt',value:5}}).condition.field,field);
  }
});

test('combined report and task sources require each component grant and keep existing sources independent',async()=>{
  const cases=[
    ['CATALOG_INVENTORY','PUBLISHED_INVENTORY','inventoryreport_view',{snapshot:{maxAgeDays:1}},'brandQuantity'],
    ['CATALOG_GMS','GMS_SALES','gms_tracker_view',{window:{days:7}},'gmsOrderedUnits'],
    ['CATALOG_ADS','AMAZON_ADS','adsreport_view',{window:{days:7}},'adsSpend']
  ];
  for(const [source,component,permission,dates,field] of cases){
    const input={...stock,source,sellerIds:['s1'],...dates,condition:{mode:'ALL',children:[stock.condition,{field,operator:'gt',value:0}]}};
    const denied=serviceFixture();
    const before=await denied.service.schema({actorId:'u'});
    assert.equal(before.sources.some(s=>s.key===source),false);
    await assert.rejects(denied.service.preview({actorId:'u',input}),{status:403});
    assert.equal(denied.queries.some(q=>/SELECT TOP \((500|50001)\)/.test(q.statement)),false);
    const permitted=serviceFixture({permissions:[...grants,permission],rows:[{catalogId:'c1',sellerId:'s1',asin:'B000000001',sku:'sku1',stock:0}],evidence:[{catalogId:'c1',[field]:2}]});
    const available=await permitted.service.schema({actorId:'u'});
    const combined=available.sources.find(s=>s.key===source);
    assert.deepEqual(combined.componentSources,['AMAZON_CATALOG',component]);
    assert.deepEqual(combined.actions,['REPORT','CREATE_TASK','SEND_ALERT']);
    assert.deepEqual(combined.taskProfiles,source==='CATALOG_INVENTORY'?['MANAGEMENT_REQUEST','OOS_REPLENISHMENT']:['MANAGEMENT_REQUEST']);
    assert.equal(Object.hasOwn(combined,'query'),false);
    assert.ok(available.sources.some(s=>s.key==='CATALOG_QUALITY'));
    assert.equal(available.sources.some(s=>s.key==='CATALOG_GMS_ADS'),false);
    assert.equal(available.sources.some(s=>s.key==='CATALOG_INVENTORY_QUALITY'),permission==='inventoryreport_view');
    const cfg=normalize(input);
    assert.deepEqual(decode({ConfigJson:JSON.stringify(cfg),Name:cfg.name,ConfigHash:hash(cfg)}),cfg);
    const result=await permitted.service.preview({actorId:'u',input,coverage:'full'});
    assert.equal(result.matched,1);
    assert.deepEqual(result.componentSources,['AMAZON_CATALOG',component]);
    assert.equal(result.catalogObservation,'CURRENT_STORED');
    const task=normalize({...input,action:'CREATE_TASK',task:{templateVersionId:'v1'}});
    assert.equal(task.action,'CREATE_TASK');
    const {sellerIds,...dynamic}=task;
    assert.deepEqual(normalize({...dynamic,sellerScope:'ALL_ASSIGNED'}).sellerScope,'ALL_ASSIGNED');
    await assert.rejects(permitted.service.preview({actorId:'u',input:task}),{status:403});
    const noSource=serviceFixture({permissions:[...grants,'rules_manage','tasks_view','tasks_manage']});
    await assert.rejects(noSource.service.preview({actorId:'u',input:task}),{status:403});
    await assert.rejects(noSource.service.listOptions({actorId:'u',kind:'templates',query:{source}}),{status:403});
    assert.equal(noSource.queries.some(q=>/SELECT TOP \((500|50001)\)/.test(q.statement)),false);
    assert.equal(normalize({...input,action:'SEND_ALERT'}).action,'SEND_ALERT');
    assert.throws(()=>normalize({...input,componentSources:['AMAZON_CATALOG',component]}),{status:400});
  }
});

test('three-source contracts require the union of component grants and disclose no SQL',async()=>{
  const config={...stock,source:'CATALOG_GMS_ADS',sellerIds:['s1'],window:{days:7},condition:{mode:'ALL',children:[
    stock.condition,{field:'gmsOrderedUnits',operator:'gt',valueField:'gmsOrderedUnitsPrevious'},
    {field:'adsSpend',operator:'gt',value:0}
  ]}};
  for(const missing of ['gms_tracker_view','adsreport_view']){
    const permissions=[...grants,'gms_tracker_view','adsreport_view'].filter(p=>p!==missing);
    const fixture=serviceFixture({permissions});
    assert.equal((await fixture.service.schema({actorId:'u'})).sources.some(s=>s.key===config.source),false);
    await assert.rejects(fixture.service.preview({actorId:'u',input:config}),{status:403});
    assert.equal(fixture.queries.some(q=>/SELECT TOP \((500|50001)\)/.test(q.statement)),false);
  }
  const available=await serviceFixture({permissions:[...grants,'gms_tracker_view','adsreport_view']}).service.schema({actorId:'u'});
  const combined=available.sources.find(s=>s.key===config.source);
  assert.deepEqual(combined.componentSources,['AMAZON_CATALOG','GMS_SALES','AMAZON_ADS']);
  assert.deepEqual(combined.fields.gmsOrderedUnits.compareWith,['gmsOrderedUnitsPrevious']);
  assert.equal(Object.hasOwn(combined,'query'),false);
  const normalized=normalize(config);
  assert.deepEqual(decode({ConfigJson:JSON.stringify(normalized),Name:normalized.name,ConfigHash:hash(normalized)}),normalized);
  for(const condition of [
    {field:'gmsOrderedUnits',operator:'gt',valueField:'adsSpend'},
    {field:'gmsOrderedUnits',operator:'gt',valueField:'gmsOrderedUnits'},
    {field:'gmsOrderedUnits',operator:'between',valueField:'gmsOrderedUnitsPrevious'},
    {field:'gmsOrderedUnits',operator:'missing',valueField:'gmsOrderedUnitsPrevious'},
    {field:'gmsOrderedUnits',operator:'gt',valueField:'gmsOrderedUnitsPrevious',value:0},
    {field:'gmsOrderedUnits',operator:'gt',valueField:'gmsOrderedUnitsPrevious',value2:1},
    {field:'gmsOrderedUnits',operator:'gt',valueField:'__proto__'}
  ])assert.throws(()=>normalize({...config,condition}),{status:400});
  const quality=normalize({...stock,source:'CATALOG_QUALITY',condition:{field:'qualityScore',operator:'lt',value:70}});
  assert.equal(Object.hasOwn(quality,'window'),false);
  assert.equal(Object.hasOwn(quality,'snapshot'),false);
  const inventoryQuality=normalize({...stock,source:'CATALOG_INVENTORY_QUALITY',snapshot:{maxAgeDays:1},
    condition:{mode:'ALL',children:[{field:'brandQuantity',operator:'ne',valueField:'vcQuantity'},{field:'qualityScore',operator:'lt',value:70}]}});
  assert.deepEqual(inventoryQuality.snapshot,{maxAgeDays:1});
  assert.throws(()=>normalize({...inventoryQuality,window:{days:7}}),{status:400});
});

test('advanced alert definitions remain versioned, typed and free of arbitrary recipients',()=>{
 const {sellerIds,...base}=stock;
 const alert={severity:'CRITICAL',minimumMatches:2,cooldownMinutes:60};
 const config=normalize({...base,action:'SEND_ALERT',sellerScope:'ALL_ASSIGNED',alert});
 assert.deepEqual(config.alert,alert);
 assert.equal(Object.hasOwn(config,'sellerIds'),false);
 assert.deepEqual(decode({ConfigJson:JSON.stringify(config),Name:config.name,ConfigHash:hash(config)}),config);
 for(const bad of [
  {...alert,severity:'URGENT'},{...alert,minimumMatches:0},{...alert,minimumMatches:50001},{...alert,cooldownMinutes:-1},
  {...alert,cooldownMinutes:10081},{...alert,recipientId:'worker'},{...alert,notifyTaskTeam:true},{...alert,message:'custom'},
  {...alert,minimumMatches:'2'}
 ])assert.throws(()=>normalize({...config,alert:bad}),{status:400});
 assert.throws(()=>normalize({...config,action:'REPORT'}),{status:400});
 assert.throws(()=>normalize({...config,sellerIds:['s1']}),{status:400});
 const task={...config,action:'CREATE_TASK',task:{templateVersionId:'v1',notifyOnMatch:true},alert:{...alert,notifyTaskTeam:true}};
 assert.deepEqual(normalize(task).alert,task.alert);
 assert.throws(()=>normalize({...task,task:{templateVersionId:'v1'}}),{status:400});
 const legacy=normalize({...stock,action:'SEND_ALERT'});
 assert.equal(Object.hasOwn(legacy,'alert'),false);
});
test('all-seller standalone alert preview checks every supported seller without task admission',async()=>{
 const {sellerIds,...base}=stock;
 const input={...base,sellerScope:'ALL_ASSIGNED',action:'SEND_ALERT',source:'CATALOG_GMS',window:{days:7},
  condition:{mode:'ALL',children:[stock.condition,{field:'gmsOrderedUnits',operator:'gt',value:0}]},
  alert:{severity:'WARNING',minimumMatches:1,cooldownMinutes:60}};
 const fixture=serviceFixture({permissions:[...grants,'rules_manage','gms_tracker_view'],sellers:[seller,{Id:'s2',Marketplace:'amazon.in',IsActive:true},{Id:'paused',Marketplace:'amazon.in',IsActive:false},{Id:'other',Marketplace:'ajio',IsActive:true}],
  rows:[{catalogId:'c1',sellerId:'s1',stock:0},{catalogId:'c2',sellerId:'s2',stock:0}],evidence:[{catalogId:'c1',gmsOrderedUnits:1},{catalogId:'c2',gmsOrderedUnits:2}]});
 const result=await fixture.service.preview({actorId:'u',input,coverage:'full',authoring:true});
 assert.equal(result.matched,2);assert.deepEqual(result.alertScope,{sellerCount:2});
 assert.equal(Object.hasOwn(result,'taskRouting'),false);
 assert.equal(fixture.queries.some(q=>q.statement.includes('PemsTaskTemplateVersions')),false);
 assert.ok(fixture.queries.some(q=>q.parameters.ids==='["s1","s2"]'));
 await assert.rejects(serviceFixture({permissions:[...grants,'rules_manage']}).service.preview({actorId:'u',input}),{status:403});
});
