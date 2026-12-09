import { test, expect } from '@playwright/test';

// The retired Rulesets UI is intentionally not mounted in the app. These
// regression checks protect the single V2 workspace and historical redirects.
const actor = {Id:'rs14-manager',_id:'rs14-manager',firstName:'Rule',lastName:'Manager',
  role:{name:'admin'},permissions:['rules_view','rules_manage','asinmanager_view','tasks_view','tasks_manage']};
const rule = {
  id:'r-stock',name:'Inventory follow-up',revision:3,state:'ACTIVE',draftVersion:1,
  publishedVersion:1,createdBy:'rs14-manager',updatedAtUtc:'2026-12-08T06:00:00Z',
  draft:{version:1,config:{name:'Inventory follow-up',source:'AMAZON_CATALOG',sellerIds:['s1'],
    condition:{field:'stock',operator:'eq',value:0},action:'REPORT'}},
};
rule.published = structuredClone(rule.draft);
const schema = { sources:[{key:'AMAZON_CATALOG',label:'Amazon catalog',temporal:'current',marketplace:'amazon.in',
  fields:{stock:{type:'number',label:'Available stock'},brand:{type:'text',label:'Brand'}}}],
  operators:{number:['eq','lt','gt','present'],text:['eq','contains','present']},
  actions:['REPORT','CREATE_TASK'],
  limits:{sellers:100,rows:50000,sample:100},
  automaticDispatch:{enabled:false,kinds:['SCHEDULE','POST_SYNC'],
    postSyncSource:'AMAZON_CATALOG',postSyncSellerLimit:1,maxCalendarDays:90} };

async function mockRules(page) {
  const calls = [];
  await page.addInitScript(user => {
    localStorage.setItem('authToken','rs14-workspace');
    localStorage.setItem('user',JSON.stringify(user));
    localStorage.setItem('retailops_onboarding_complete','true');
    sessionStorage.setItem('landing.myday','1');
  },actor);
  await page.route('**/socket.io/**',route => route.abort());
  await page.route('**/api/**',async route => {
    const request=route.request(),url=new URL(request.url()),path=url.pathname;
    calls.push({path,method:request.method(),query:Object.fromEntries(url.searchParams)});
    const send=(value,status=200)=>route.fulfill({status,contentType:'application/json',
      body:JSON.stringify({success:status<400,data:value})});
    if(path==='/api/auth/me')return send(actor);
    if(path==='/api/rulesets-v2/schema')return send(schema);
    if(path==='/api/rulesets-v2/rules'){
      const search=(url.searchParams.get('search')||'').toLowerCase();
      const state=url.searchParams.get('state')||'ALL';
      const source=url.searchParams.get('source')||'ALL',action=url.searchParams.get('action')||'ALL';
      const rows=[rule].filter(item=>(state==='ALL'||item.state===state)
        &&(source==='ALL'||source===item.published.config.source)
        &&(action==='ALL'||action===item.published.config.action)&&item.name.toLowerCase().includes(search));
      return send({rules:rows.map(({draft:_draft,published,...item})=>({...item,action:published.config.action,
        source:published.config.source,sellerScope:'SELECTED',sellerCount:1,needsPublication:false})),
        summary:{total:1,active:1,paused:0,draft:0,needsPublication:0},
        pagination:{page:1,limit:25,total:rows.length}});
    }
    if(path==='/api/rulesets-v2/rules/r-stock')return send(rule);
    if(path.endsWith('/trigger'))return send({binding:null,dispatchEnabled:false,ruleApprovalCurrent:false});
    if(path.endsWith('/runs'))return send({runs:[],pagination:{page:1,limit:25,total:0}});
    if(path.endsWith('/history'))return send({events:[],pagination:{page:1,limit:25,total:0}});
    if(path.includes('/options/sellers'))return send({sellers:[{id:'s1',name:'Our seller'}],
      pagination:{page:1,limit:25,total:1}});
    if(path.includes('/options/templates'))return send({templates:[],pagination:{page:1,limit:25,total:0}});
    if(path.includes('/options/baselines'))return send({baselines:[],pagination:{page:1,limit:25,total:0}});
    if(path==='/api/rulesets-v2/legacy')return send({rules:[],pagination:{page:1,limit:25,total:0}});
    if(path.startsWith('/api/rulesets-v2/legacy/'))return send({id:'old-rule',status:'BLOCKED',
      history:[],explanation:'Legacy rules are archived.'});
    return send({},404);
  });
  return calls;
}

test('one workspace keeps rule list, overview, preview, automation, runs and history together',async({page})=>{
  const calls=await mockRules(page);
  await page.goto('/rule-sets');
  await expect(page.getByRole('heading',{name:'Rulesets',exact:true})).toBeVisible();
  await expect(page.getByRole('region',{name:'Rule directory'})).toBeVisible();
  await expect(page.getByRole('region',{name:'Rule workspace',exact:true})).toBeVisible();
  const table=page.getByRole('table',{name:'Saved rules',exact:true});
  await expect(table.getByRole('link',{name:'Inventory follow-up'})).toBeVisible();
  await expect(table.getByRole('row').filter({hasText:'Inventory follow-up'})).toContainText('1 selected');
  await expect(page.getByRole('link',{name:'Legacy ASIN rules'})).toHaveCount(0);
  await expect(page.getByRole('link',{name:'Automatic task rules'})).toHaveCount(0);
  await page.getByRole('link',{name:'Inventory follow-up'}).click();
  const right=page.getByRole('region',{name:'Rule workspace',exact:true});
  await expect(right.getByRole('heading',{name:'Inventory follow-up'})).toBeVisible();
  await expect(right.getByRole('region',{name:'Rule overview'})).toBeVisible();
  await expect(right.getByRole('region',{name:'Automatic runs'})).toBeVisible();
  await expect(right.getByRole('region',{name:'Rule runs'})).toBeVisible();
  await expect(right.getByRole('region',{name:'Rule change history'})).toBeVisible();
  await expect(page.getByRole('region',{name:'Rule directory'})).toBeVisible();
  expect(calls.some(call=>call.path==='/api/rulesets'||call.path==='/api/rulesets-stats')).toBe(false);
});

test('directory searches and filters before pagination using canonical API',async({page})=>{
  const calls=await mockRules(page);
  await page.goto('/rule-sets');
  await expect(page.getByRole('link',{name:'Inventory follow-up'})).toBeVisible();
  await page.getByRole('searchbox',{name:'Search saved rules'}).fill('missing');
  await expect(page.getByText('No rules found')).toBeVisible();
  await expect.poll(()=>calls.filter(call=>call.path==='/api/rulesets-v2/rules').at(-1)?.query.search).toBe('missing');
  await page.getByRole('searchbox',{name:'Search saved rules'}).fill('');
  await page.getByRole('combobox',{name:'Filter rules by status'}).selectOption('PAUSED');
  await expect.poll(()=>calls.filter(call=>call.path==='/api/rulesets-v2/rules').at(-1)?.query.state).toBe('PAUSED');
  await expect(page.getByText('No rules found')).toBeVisible();
  await page.getByRole('combobox',{name:'Filter rules by status'}).selectOption('ACTIVE');
  await expect(page.getByRole('link',{name:'Inventory follow-up'})).toBeVisible();
});

test('unsaved edits cannot be discarded by switching to another rule form',async({page})=>{
  await mockRules(page);
  await page.goto('/rule-sets?rule=r-stock&mode=edit');
  const name=page.getByLabel('Rule name');
  await expect(name).toHaveValue('Inventory follow-up');
  await name.fill('Unsaved change');
  await page.getByRole('button',{name:'Create rule',exact:true}).click();
  await expect(page.getByRole('group',{name:'Unsaved changes'})).toBeVisible();
  await page.getByRole('button',{name:'Keep editing'}).click();
  await expect(name).toHaveValue('Unsaved change');
  await page.getByRole('button',{name:'Create rule',exact:true}).click();
  await page.getByRole('button',{name:'Discard changes'}).click();
  await expect(page.getByRole('form',{name:'Create rule'})).toBeVisible();
  await expect(page.getByRole('group',{name:'Unsaved changes'})).toHaveCount(0);
});

test('retired new-rule URL opens builder inside the same workspace',async({page})=>{
  await mockRules(page);
  await page.goto('/rule-sets/new');
  await expect(page).toHaveURL(/\/rule-sets\?mode=new/);
  await expect(page.getByRole('heading',{name:'Create rule',exact:true})).toBeVisible();
  await expect(page.getByRole('region',{name:'Rule directory'})).toBeVisible();
  await expect(page.getByRole('form',{name:'Create rule'})).toBeVisible();
});

test('mobile workspace does not leak the retired rules UI or create a second screen',async({page})=>{
  await mockRules(page);
  await page.setViewportSize({width:390,height:844});
  await page.goto('/rule-sets');
  await expect(page.getByRole('region',{name:'Rule directory'})).toBeVisible();
  await page.getByRole('link',{name:'Inventory follow-up'}).click();
  await expect(page.getByRole('region',{name:'Rule workspace',exact:true})).toBeVisible();
  const sizes=await page.evaluate(()=>({body:document.documentElement.scrollWidth,viewport:window.innerWidth}));
  expect(sizes.body).toBeLessThanOrEqual(sizes.viewport+1);
});

test('inventory totals are actionable and advanced filters apply on the server',async({page})=>{
  const calls=await mockRules(page);
  await page.goto('/rule-sets');
  const summary=page.getByRole('region',{name:'Ruleset inventory summary'});
  await expect(summary.getByRole('button',{name:'Filter rules: Active'})).toContainText('1');
  await summary.getByRole('button',{name:'Filter rules: Needs publication'}).click();
  await expect(page.getByText('No rules found')).toBeVisible();
  await expect(summary.getByRole('button',{name:'Filter rules: All rules'})).toContainText('1');
  await expect(summary.getByRole('button',{name:'Filter rules: Needs publication'})).toHaveAttribute('aria-pressed','true');
  await summary.getByRole('button',{name:'Filter rules: All rules'}).click();
  await expect(page.getByRole('link',{name:'Inventory follow-up'})).toBeVisible();
  await page.getByText('More filters',{exact:true}).click();
  await page.getByRole('combobox',{name:'Filter rules by source'}).selectOption('AMAZON_CATALOG');
  await page.getByRole('combobox',{name:'Filter rules by action'}).selectOption('CREATE_TASK');
  await page.getByRole('combobox',{name:'Sort rules'}).selectOption('NAME');
  await expect.poll(()=>calls.filter(call=>call.path==='/api/rulesets-v2/rules').at(-1)?.query).toMatchObject({
    page:'1',source:'AMAZON_CATALOG',action:'CREATE_TASK',sort:'NAME'});
  await expect(page.getByText('No rules found')).toBeVisible();
  await page.getByRole('button',{name:'Clear filters'}).click();
  await expect(page.getByRole('link',{name:'Inventory follow-up'})).toBeVisible();
});

test('focused editor can hide and restore its saved-rule directory without losing the draft',async({page})=>{
  await mockRules(page);
  await page.goto('/rule-sets?rule=r-stock&mode=edit');
  const name=page.getByLabel('Rule name');
  await expect(name).toHaveValue('Inventory follow-up');
  await name.fill('Draft still in progress');
  await page.getByRole('button',{name:'Hide rule directory'}).click();
  await expect(page.getByRole('region',{name:'Rule directory'})).toHaveCount(0);
  await expect(name).toHaveValue('Draft still in progress');
  await page.getByRole('button',{name:'Show rule directory'}).click();
  await expect(page.getByRole('region',{name:'Rule directory'})).toBeVisible();
  await expect(name).toHaveValue('Draft still in progress');
});
