import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfig, conditionRow, dateLimits, initialForm, sizeOf, addMetricCondition } from './ruleEditorModel.mjs';

const schema = {
  sources: [
    { key: 'AMAZON_CATALOG', temporal: 'current', fields: {
      brand: { type: 'text', label: 'Brand' },
      stock: { type: 'number', label: 'Recorded stock' },
      buyBox: { type: 'enum', label: 'Buy Box ownership', values: ['WON', 'LOST', 'UNKNOWN'] },
    } },
    { key: 'GMS_SALES', temporal: 'window', fields: { units: { type: 'number', label: 'Units' } } },
    { key: 'ACCOUNTING_PRICING', temporal: 'snapshot', fields: { approvedPaise: { type: 'number', label: 'Price in paise' } } },
  ],
  operators: { number: ['eq', 'between', 'missing', 'present'], text: ['eq', 'contains', 'missing'], enum: ['eq', 'ne'] },
  actions: ['REPORT', 'CREATE_TASK','SEND_ALERT'],
};
const now = Date.parse('2026-02-02T18:30:00Z');
const leaf = { field: 'stock', operator: 'eq', value: 0 };
const existing = {
  name: 'Low stock', source: 'AMAZON_CATALOG', sellerIds: ['A', 'B'], condition: leaf, action: 'REPORT',
};
const form = (patch = {}) => ({ ...initialForm(schema, existing), ...patch });

test('an existing single-condition draft round trips without mutable UI keys or stray options', () => {
  const model = form({ baselineVersionId: 'old', endDate: 'bad', asOfDate: 'bad', templateVersionId: 'old-task' });
  assert.deepEqual(buildConfig(model, schema, now), existing);
  assert.notEqual(model.sellerIds, existing.sellerIds);
  assert.notEqual(model.condition, existing.condition);
});

test('nested ALL/ANY retain order, support zero, and omit values for presence checks', () => {
  const conditions = { mode: 'ALL', children: [
    { field: 'stock', operator: 'between', value: '0', value2: '2.5' },
    { mode: 'ANY', children: [
      { field: 'brand', operator: 'contains', value: ' Shoes ' },
      { field: 'stock', operator: 'missing', value: '3', value2: '4' },
      { field: 'buyBox', operator: 'eq', value: 'LOST' },
    ] },
  ] };
  const model = form({ name: '  Check  ', sellerIds: ['B','A'], condition: conditionRow(conditions) });
  const config = buildConfig(model, schema, now);
  assert.deepEqual(config.sellerIds, ['A','B']);
  assert.deepEqual(model.sellerIds, ['B','A']);
  assert.equal(config.name, 'Check');
  assert.equal(sizeOf(model.condition), 6);
  assert.deepEqual(config.condition, { mode: 'ALL', children: [
    { field:'stock', operator:'between', value:0, value2:2.5 },
    { mode:'ANY', children:[
      { field:'brand', operator:'contains', value:'Shoes' },
      { field:'stock', operator:'missing' },
      { field:'buyBox', operator:'eq', value:'LOST' },
    ] },
  ] });
});

test('each typed input is checked against the selected source and comparison', () => {
  const cases = [
    [{ ...leaf, value: '' }, /valid number/],
    [{ ...leaf, value: '1e13' }, /valid number/],
    [{ field:'stock', operator:'between', value:'2', value2:'1' }, /upper limit/],
    [{ field:'brand', operator:'contains', value:' ' }, /value of 1 to 200/],
    [{ field:'buyBox', operator:'eq', value:'maybe' }, /Choose a value/],
    [{ field:'buyBox', operator:'between', value:0, value2:1 }, /comparison/],
    [{ field:'unknown', operator:'eq', value:1 }, /field and a comparison/],
  ];
  for (const [condition, message] of cases) {
    assert.throws(() => buildConfig(form({ condition: conditionRow(condition) }), schema, now), message);
  }
});

test('reporting dates use completed India days including the midnight boundary', () => {
  assert.deepEqual(dateLimits(now-1), { today:'2026-02-02', yesterday:'2026-02-01' });
  assert.deepEqual(dateLimits(now), { today:'2026-02-03', yesterday:'2026-02-02' });
  const win = form({ source:'GMS_SALES', condition: conditionRow({ field:'units', operator:'present' }), days:'2' });
  assert.deepEqual(buildConfig(win, schema, now).window, { days:2 });
  assert.deepEqual(buildConfig({ ...win, endDate:'2026-02-02' }, schema, now).window, { days:2, endDate:'2026-02-02' });
  for (const endDate of ['2026-02-03', '2025-02-29', '0001-01-02']) {
    assert.throws(() => buildConfig({ ...win, endDate }, schema, now));
  }
  for (const days of [0, 91, 1.5]) assert.throws(() => buildConfig({ ...win, days }, schema, now));
});

test('accounting requires an approved version, supports same-day snapshots and zero report age', () => {
  const pricing = form({ source:'ACCOUNTING_PRICING', condition: conditionRow({ field:'approvedPaise', operator:'present' }),
    asOfDate:'2026-02-03', maxAgeDays:'0', action:'CREATE_TASK', templateVersionId:'template-v2' });
  assert.throws(() => buildConfig(pricing, schema, now), /pricing baseline/);
  const selected = { ...pricing, baselineVersionId:'baseline-v3' };
  const built = buildConfig(selected, schema, now);
  assert.deepEqual(built.snapshot, { maxAgeDays:0, asOfDate:'2026-02-03' });
  assert.equal(built.baselineVersionId, 'baseline-v3');
  assert.deepEqual(built.task, { templateVersionId:'template-v2' });
  assert.deepEqual(buildConfig(initialForm(schema, built), schema, now), built);
  for (const asOfDate of ['2026-02-04', '0001-01-01']) assert.throws(() => buildConfig({ ...selected, asOfDate }, schema, now));
  assert.throws(() => buildConfig({ ...selected, templateVersionId:'' }, schema, now), /published task template/);
  assert.throws(() => buildConfig(selected, { ...schema, actions:['REPORT'] }, now), /available action/);
});

test('only explicitly selected sellers and authorized sources can be submitted', () => {
  for (const sellerIds of [[], ['A','A'], ['all'], ['A,B'], Array.from({length:101}, (_,i) => 's' + i)]) {
    assert.throws(() => buildConfig(form({ sellerIds }), schema, now), /sellers/);
  }
  assert.throws(() => buildConfig(form(), { ...schema, sources:[] }, now), /available data source/);
});

test('group depth, width and total nodes respect server limits', () => {
  const nested = (levels) => levels ? { mode:'ALL', children:[nested(levels - 1)] } : leaf;
  for (const condition of [{ mode:'ALL', children:[] }, { mode:'ALL', children:Array(21).fill(leaf) }, nested(6),
    { mode:'ALL', children:Array.from({length:5}, () => ({ mode:'ANY', children:Array(19).fill(leaf) })) }]) {
    assert.throws(() => buildConfig(form({ condition:conditionRow(condition) }), schema, now));
  }
  assert.deepEqual(buildConfig(form({ condition:conditionRow(nested(5)) }), schema, now).condition, nested(5));
});

test('employee task rules default to dynamic ownership and preserve older fixed scopes', () => {
  const newForm = {...initialForm(schema), name:'New employee tasks', action:'CREATE_TASK',
    condition:conditionRow(leaf), templateVersionId:'template-v2'};
  const dynamic = buildConfig({...newForm, sellerIds:['ignored']},schema);
  assert.equal(dynamic.sellerScope,'ALL_ASSIGNED');
  assert.equal(Object.hasOwn(dynamic,'sellerIds'),false);
  assert.deepEqual(buildConfig(initialForm(schema,dynamic),schema),dynamic);
  assert.throws(()=>buildConfig({...newForm,action:'REPORT'},schema), /sellers/);
  const report = buildConfig({...newForm,action:'REPORT',sellerIds:['A']},schema);
  assert.deepEqual(report.sellerIds,['A']);
  assert.equal(Object.hasOwn(report,'sellerScope'),false);
  const explicit = {...existing,action:'CREATE_TASK',task:{templateVersionId:'template-v2'}};
  assert.equal(initialForm(schema,explicit).sellerScope,'SELECTED');
  assert.deepEqual(buildConfig(initialForm(schema,explicit),schema),explicit);
});

test('custom alerts and optional task notifications round trip without stray options',()=>{
  const model=form({action:'SEND_ALERT',notifyOnMatch:true,templateVersionId:'v1'});
  assert.deepEqual(buildConfig(model,schema,now),{...existing,action:'SEND_ALERT'});
  const cfg=buildConfig(form({action:'CREATE_TASK',templateVersionId:'v1',notifyOnMatch:true}),schema,now);
  assert.deepEqual(cfg.task,{templateVersionId:'v1',notifyOnMatch:true});
  assert.equal(initialForm(schema,cfg).notifyOnMatch,true);
  assert.deepEqual(buildConfig(form({action:'CREATE_TASK',templateVersionId:'v1'}),schema,now).task,{templateVersionId:'v1'});
});
test('choosing metrics fills empty rows and preserves configured conditions',()=>{
  const empty=conditionRow({mode:'ALL',children:[{}]});
  const first=addMetricCondition(empty,'stock','eq');
  assert.equal(first.children[0].field,'stock');
  const second=addMetricCondition(first,'brand','eq');
  assert.deepEqual(second.children.map(child=>child.field),['stock','brand']);
  assert.equal(empty.children[0].field,'');
});

test('combined reporting source encodes catalog and secondary criteria without enabling side effects',()=>{
  const combined={key:'CATALOG_GMS',temporal:'window',componentSources:['AMAZON_CATALOG','GMS_SALES'],actions:['REPORT'],
    fields:{stock:schema.sources[0].fields.stock,units:schema.sources[1].fields.units}};
  const available={...schema,sources:[...schema.sources,combined]};
  const condition={mode:'ALL',children:[leaf,{field:'units',operator:'present'}]};
  const model=form({source:combined.key,condition:conditionRow(condition),days:'7'});
  const result=buildConfig(model,available,now);
  assert.deepEqual(result,{...existing,source:combined.key,condition,window:{days:7}});
  assert.deepEqual(buildConfig(initialForm(available,result),available,now),result);
  assert.throws(()=>buildConfig({...model,action:'CREATE_TASK',sellerScope:'SELECTED',templateVersionId:'v1'},available,now),/action supported by the selected source/);
  assert.throws(()=>buildConfig({...model,action:'SEND_ALERT'},available,now),/action supported by the selected source/);
  assert.throws(()=>buildConfig(model,schema,now),/available data source/);
});

test('combined task configuration preserves exact criteria and dynamic seller ownership',()=>{
  const combined={key:'CATALOG_GMS',temporal:'window',componentSources:['AMAZON_CATALOG','GMS_SALES'],actions:['REPORT','CREATE_TASK'],taskProfiles:['MANAGEMENT_REQUEST'],fields:{stock:schema.sources[0].fields.stock,units:schema.sources[1].fields.units}};
  const available={...schema,sources:[...schema.sources,combined]};
  const condition={mode:'ALL',children:[leaf,{field:'units',operator:'present'}]};
  const model=form({source:combined.key,condition:conditionRow(condition),days:'7',action:'CREATE_TASK',sellerScope:'ALL_ASSIGNED',templateVersionId:'v1'});
  const result=buildConfig(model,available,now);
  assert.equal(result.sellerScope,'ALL_ASSIGNED');assert.equal(Object.hasOwn(result,'sellerIds'),false);
  assert.deepEqual(result.condition,condition);assert.deepEqual(result.task,{templateVersionId:'v1'});
  assert.deepEqual(buildConfig(initialForm(available,result),available,now),result);
  assert.deepEqual(buildConfig({...model,sellerScope:'SELECTED'},available,now).sellerIds,['A','B']);
  assert.throws(()=>buildConfig({...model,action:'SEND_ALERT'},available,now),/action supported/);
});

test('metric operand mode round trips without leaking UI-only fields or fixed thresholds',()=>{
  const units={type:'number',label:'Current units',compareWith:['unitsPrevious']};
  const previous={type:'number',label:'Previous units',compareWith:['units']};
  const source={key:'CATALOG_GMS_ADS',temporal:'window',actions:['REPORT','CREATE_TASK'],fields:{stock:schema.sources[0].fields.stock,units,unitsPrevious:previous,spend:{type:'number',label:'Spend'}}};
  const available={...schema,sources:[...schema.sources,source],operators:{...schema.operators,number:[...schema.operators.number,'gt','ne']}};
  const condition={mode:'ALL',children:[leaf,{field:'units',operator:'gt',valueField:'unitsPrevious'},{field:'spend',operator:'gt',value:100}]};
  const model=form({source:source.key,condition:conditionRow(condition),days:'7'});
  const cfg=buildConfig(model,available,now);
  assert.deepEqual(cfg.condition,condition);
  assert.deepEqual(buildConfig(initialForm(available,cfg),available,now),cfg);
  for(const invalid of ['spend','units','__proto__',''])assert.throws(()=>buildConfig({...model,condition:conditionRow({field:'units',operator:'gt',valueMode:'FIELD',valueField:invalid})},available,now),/compatible comparison metric/);
  assert.throws(()=>buildConfig({...model,condition:conditionRow({field:'units',operator:'between',valueField:'unitsPrevious'})},available,now),/compatible comparison metric/);
  const fixed=buildConfig({...model,condition:conditionRow({field:'units',operator:'gt',value:0})},available,now);
  assert.deepEqual(fixed.condition,{field:'units',operator:'gt',value:0});
});

test('portfolio-only schema never serializes selected sellers for a new task draft',()=>{
 const available={...schema,taskAction:{sellerScopes:['ALL_ASSIGNED']}};
 const model=form({action:'CREATE_TASK',sellerScope:'SELECTED',sellerIds:['A'],templateVersionId:'v1'});
 const saved=buildConfig(model,available,now);
 assert.equal(saved.sellerScope,'ALL_ASSIGNED');
 assert.equal(Object.hasOwn(saved,'sellerIds'),false);
 assert.deepEqual(buildConfig(form(),available,now),existing);
});

test('advanced alerts always cover all sellers and round-trip typed delivery settings',()=>{
 const available={...schema,alertAction:{sellerScopes:['ALL_ASSIGNED'],policy:{severities:['INFO','WARNING','CRITICAL'],minimumMatches:[1,50000],cooldownMinutes:[0,10080]}}};
 const model=form({action:'SEND_ALERT',alertSeverity:'CRITICAL',alertMinimumMatches:'3',alertCooldownMinutes:'90'});
 const config=buildConfig(model,available,now);
 assert.equal(config.sellerScope,'ALL_ASSIGNED');assert.equal(Object.hasOwn(config,'sellerIds'),false);
 assert.deepEqual(config.alert,{severity:'CRITICAL',minimumMatches:3,cooldownMinutes:90});
 assert.deepEqual(buildConfig(initialForm(available,config),available,now),config);
 for(const patch of [{alertSeverity:'INVALID'},{alertMinimumMatches:'0'},{alertMinimumMatches:'1.5'},{alertCooldownMinutes:'10081'},{alertCooldownMinutes:''}])assert.throws(()=>buildConfig({...model,...patch},available,now));
 const task=buildConfig({...model,action:'CREATE_TASK',templateVersionId:'v1',notifyOnMatch:true,notifyTaskTeam:true},available,now);
 assert.equal(task.alert.notifyTaskTeam,true);
 assert.equal(Object.hasOwn(buildConfig({...model,action:'CREATE_TASK',templateVersionId:'v1',notifyOnMatch:false,notifyTaskTeam:true},available,now),'alert'),false);
 assert.equal(Object.hasOwn(buildConfig({...model,notifyTaskTeam:true},available,now).alert,'notifyTaskTeam'),false);
});
