import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const workspace = '/rule-sets?view=legacy-migration';
const apiPath = '/api/rulesets-v2/legacy';
const reviewIdFor = counter => '00000000-0000-4000-8000-' + String(counter).padStart(12, '0');
const legacy = { id:'old-stock', name:'Stock review for Delhi', sellerId:'s1', sellerName:'Delhi Retail',
  sellerIds:['s1'], isActive:true, isAutomated:true, runFrequency:'Daily', runTime:'08 AM', status:'NEEDS_TEMPLATE',
  reasons:[], warnings:['The selected template supplies the assignment and deadline.'], legacyActions:['create_task'], targetRuleId:null, mappedCondition:{field:'stock',operator:'eq',value:0} };
const blocked = { ...legacy, id:'old-mail', name:'Email for low stock', status:'BLOCKED', isActive:false, isAutomated:false, reasons:['This rule requests email delivery.'], legacyActions:['send_email'] };
const schema = { sources:[{ key:'AMAZON_CATALOG', label:'Amazon catalog', fields:{stock:{label:'Stock',type:'number'}} }],
  limits:{sellers:100}, actions:['REPORT','CREATE_TASK'], automaticDispatch:{ enabled:false } };
const config = { name:legacy.name, source:'AMAZON_CATALOG', condition:{field:'stock',operator:'eq',value:0},
  sellerIds:['s1'], action:'CREATE_TASK', task:{templateVersionId:'version-5'} };
const comparison = { equal:true,legacyEligible:4, legacyEvaluated:4,legacyMatched:2,v2Evaluated:4,v2Matched:2,v2Unknown:0,
  legacyOnly:0,v2Only:0,scopeOnlyLegacy:0,scopeOnlyV2:0,differences:[] };

async function mock(page, { manager=true }={}) {
  const actor={id:'m1',Id:'m1',_id:'m1',firstName:'Rule',lastName:'Manager',role:{name:manager ? 'admin' : 'brand_manager'},
    permissions:['rules_view','asinmanager_view','tasks_view',...(manager ? ['rules_manage','tasks_manage'] : [])]};
  const state={ calls:[], deny:false, different:false, stale:false, loseAck:false, cutover:null, reviews:0 };
  await page.addInitScript(user => {
    localStorage.setItem('user',JSON.stringify(user));
    localStorage.setItem('authToken','rs08-session-fixture');
    localStorage.setItem('retailops_onboarding_complete','true');
    sessionStorage.setItem('landing.myday','1');
  },actor);
  await page.route('**/socket.io/**',r=>r.abort());
  await page.route('**/api/**',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname,body=req.postData() ? req.postDataJSON() : null;
    state.calls.push({path,body,query:Object.fromEntries(url.searchParams),method:req.method()});
    const send=(data,status=200,error)=>route.fulfill({status,json:{success:status<400,data,error}});
    const rule=state.cutover ? {...legacy,status:'MIGRATED',isActive:false,isAutomated:false,targetRuleId:state.cutover.targetRuleId,cutover:state.cutover} : legacy;
    const paged=(key,rows,total=rows.length)=>({[key]:rows,pagination:{page:Number(url.searchParams.get('page')||1),limit:Number(url.searchParams.get('limit')||25),total}});
    if(path==='/api/auth/me')return send(actor);
    if(path.startsWith(apiPath)&&(!manager||state.deny))return send(null,403,'Management access required.');
    if(path==='/api/rulesets-v2/schema')return send(manager ? schema : {...schema,actions:['REPORT'],automaticDispatch:null});
    if(path==='/api/rulesets-v2/rules')return send(paged('rules',[]));
    if(path==='/api/rulesets-v2/options/templates')return send(paged('templates',[{id:'version-5',name:'Stock follow-up',version:5}]));
    if(path==='/api/rulesets-v2/options/sellers')return send(paged('sellers',[{id:'s1',name:'Delhi Retail'}]));
    if(path===apiPath){
      const search=url.searchParams.get('search')||'',filter=url.searchParams.get('state')||'ALL';
      const summary={total:26,pending:state.cutover?25:26,active:state.cutover?24:25,paused:1,migrated:state.cutover?1:0};
      if(!search&&filter==='ALL')return send({...paged('rules',url.searchParams.get('page')==='2'?[blocked]:[rule],26),summary});
      const matches=[rule,blocked].filter(row=>{
        const migrationState=row.status==='MIGRATED'?'MIGRATED':row.isActive?'ACTIVE':'PAUSED';
        return (filter==='ALL'||filter===migrationState||filter==='PENDING'&&migrationState!=='MIGRATED')&&
          [row.name,row.id,row.sellerName,row.sellerId].some(value=>String(value||'').toLowerCase().includes(search.toLowerCase()));
      });
      return send({...paged('rules',matches,matches.length),summary});
    }
    if(path===apiPath+'/old-mail')return send(blocked);
    if(path===apiPath+'/old-stock/history')return send(paged('history',url.searchParams.get('page')==='2'?[
      {id:'log2',executedAt:'2026-11-01T10:00:00Z',status:'FAILED',matched:0,actioned:0,trigger:'Automatic'}
    ]:[
      {id:'log1',executedAt:'2026-12-01T10:00:00Z',status:'SUCCESS',matched:2,actioned:1,trigger:'Manual'}
    ],26));
    if(path===apiPath+'/old-stock')return send(rule);
    if(path===apiPath+'/old-stock/compare'){
      const data=state.different ? {...comparison,equal:false,legacyOnly:1,v2Only:1,differences:[
        {kind:'MATCH_ONLY_LEGACY',sellerId:'s1',catalogId:'c1',asin:'B0RS080001'},
        {kind:'MATCH_ONLY_V2',sellerId:'s1',catalogId:'c2',asin:'B0RS080002'},
      ]} : comparison;
      return send({reviewId:reviewIdFor(++state.reviews),legacyId:rule.id,config,comparison:data,legacyActions:rule.legacyActions,warnings:rule.warnings});
    }
    if(path===apiPath+'/old-stock/apply'){
      if(state.stale)return send(null,409,'Catalog matches changed.');
      state.cutover={targetRuleId:'new-stock',legacyId:rule.id,reviewId:body.reviewId,appliedAtUtc:'2026-12-01T10:00:00Z'};
      if(state.loseAck){state.loseAck=false;return send(null,503,'Connection lost after commit.');}
      return send({...state.cutover,state:'DRAFT'});
    }
    if(path==='/api/rulesets/old-stock/history')return send([{Id:'log1',Status:'SUCCESS',MatchedCount:2,ActionedCount:1,TriggeredBy:'manual',ExecutedAt:'2026-12-01T10:00:00Z'}]);
    if(path==='/api/rulesets/old-stock')return send({...legacy,isMigrated:!!state.cutover,rules:[]});
    if(path==='/api/rulesets')return send([{...rule,_id:rule.id,type:'ASIN',isMigrated:!!state.cutover,rules:[]},
      {...blocked,_id:blocked.id,type:'ASIN',isActive:false,isAutomated:false,rules:[]}]);
    if(path==='/api/rulesets-v2/rules/new-stock')return send({id:'new-stock',name:legacy.name,state:'DRAFT',revision:1,draftVersion:1,publishedVersion:null,
      published:null,draft:{version:1,config}});
    if(path.startsWith('/api/rulesets-v2/'))return send(null,404,'Unknown route.');
    return send(path.endsWith('/status') ? {enabled:false} : []);
  });
  return state;
}
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const link=(page,name)=>page.getByRole('link',{name,exact:true});
const commands=(state,suffix)=>state.calls.filter(x=>x.path===apiPath+'/old-stock/'+suffix);
async function chooseTemplate(page){
  await button(page,'Choose task template').click();
  await page.getByRole('radio',{name:'Stock follow-up (version 5)'}).click();
  await expect(page.getByRole('list',{name:'Selected replacement task template'})).toContainText('Stock follow-up (version 5)');
}
async function prepare(page){
  await page.goto(workspace+'&legacy=old-stock');
  await expect(page.getByRole('heading',{name:'Mapped conditions'})).toBeVisible();
  await chooseTemplate(page);
  await button(page,'Compare both rules').click();
  await expect(page.getByRole('region',{name:'Comparison results'})).toBeVisible();
}
async function checkAccessible(page){
  const report=await new AxeBuilder({page}).include('.rs8-migration').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();
  expect(report.violations.map(rule=>({id:rule.id,targets:rule.nodes.map(node=>node.target)}))).toEqual([]);
}
async function fits(page){
  const width=await page.locator('.rs8-migration').evaluate(node=>({right:node.getBoundingClientRect().right,
    viewport:document.documentElement.clientWidth,page:document.documentElement.scrollWidth}));
  expect(width.right).toBeLessThanOrEqual(width.viewport+1);expect(width.page).toBeLessThanOrEqual(width.viewport+1);
}

test('a manager approves an exact comparison, safely retries a lost reply and opens archived history',async({page},info)=>{
  const state=await mock(page);state.loseAck=true;
  await page.goto('/rule-sets');
  await button(page,'Legacy archive').click();
  await expect(link(page,legacy.name)).toBeVisible();
  await page.locator('.rs8-migration').screenshot({path:info.outputPath('desktop-migration-inventory.png')});
  await link(page,legacy.name).click();
  await chooseTemplate(page);
  await button(page,'Compare both rules').click();
  await expect(page.getByRole('heading',{name:'Product sets match'})).toBeVisible();
  await expect(page.getByRole('region',{name:'Comparison results'})).toContainText('Stock follow-up (version 5)');
  await checkAccessible(page);await fits(page);
  await page.locator('.rs8-migration').screenshot({path:info.outputPath('desktop-migration-comparison.png')});
  expect(commands(state,'compare')[0].body).toEqual({templateVersionId:'version-5'});
  const apply=button(page,'Retire legacy rule and create draft');
  await expect(apply).toBeDisabled();
  expect(commands(state,'apply')).toHaveLength(0);
  await page.getByRole('checkbox',{name:/I reviewed the seller/}).check();
  await apply.click();
  await button(page,'Retry same migration').click();
  await expect(page.getByRole('heading',{name:'Legacy execution retired'})).toBeVisible();
  expect(commands(state,'apply').map(x=>x.body)).toEqual([{reviewId:reviewIdFor(1),confirm:true},{reviewId:reviewIdFor(1),confirm:true}]);
  await expect(link(page,'Open replacement rule')).toHaveAttribute('href','/rule-sets?rule=new-stock');
  await page.reload();
  await button(page,'View legacy execution history').click();
  await expect(page.getByRole('region',{name:'Archived execution history'})).toContainText('SUCCESS');
  await expect(page.getByRole('region',{name:'Archived execution history'})).toContainText('2');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(button(page,'Save Changes')).toHaveCount(0);
  await expect(button(page,'Run Now')).toHaveCount(0);
  await expect(page).toHaveURL(/view=legacy-migration&legacy=old-stock/);
});

test('the inventory is paginated and explains unsupported rules without offering execution',async({page})=>{
  const state=await mock(page);
  await page.goto(workspace);
  await expect(link(page,legacy.name)).toBeVisible();
  await link(page,'Next').click();
  await link(page,blocked.name).click();
  await expect(page.getByRole('heading',{name:'Manual review required'})).toBeVisible();
  await expect(link(page,'Open original definition (new tab)')).toHaveCount(0);
  await expect(button(page,'View legacy execution history')).toBeVisible();
  await expect(page.getByText('This rule requests email delivery.')).toBeVisible();
  await expect(button(page,'Compare both rules')).toHaveCount(0);
  await link(page,'Legacy rule migration').click();
  await expect(link(page,blocked.name)).toBeVisible();
  expect(state.calls.some(x=>x.path===apiPath&&x.query.page==='2')).toBe(true);
});

test('equal totals with different products cannot retire a legacy rule',async({page},info)=>{
  const state=await mock(page);state.different=true;
  await page.setViewportSize({width:390,height:844});
  await page.goto(workspace);
  await expect(link(page,legacy.name)).toBeVisible();
  await checkAccessible(page);await fits(page);
  await page.locator('.rs8-migration').screenshot({path:info.outputPath('mobile-migration-inventory.png')});
  await prepare(page);
  await expect(page.getByRole('heading',{name:'Product sets differ'})).toBeVisible();
  await page.getByText('View product differences (2 shown)').click();
  await expect(page.getByRole('region',{name:'Product differences'})).toContainText('Matched only by legacy rule');
  await expect(page.getByText('B0RS080002')).toBeVisible();
  await expect(button(page,'Retire legacy rule and create draft')).toHaveCount(0);
  await checkAccessible(page);await fits(page);
  await page.locator('.rs8-migration').screenshot({path:info.outputPath('mobile-migration-comparison.png')});
  expect(commands(state,'apply')).toHaveLength(0);
});

test('stale evidence requires a new comparison and a separate approval',async({page})=>{
  const state=await mock(page);state.stale=true;
  await prepare(page);
  await page.getByRole('checkbox',{name:/I reviewed the seller/}).check();
  await button(page,'Retire legacy rule and create draft').click();
  await expect(page.getByRole('alert')).toContainText('Catalog matches changed.');
  await expect(page.getByRole('checkbox',{name:/I reviewed the seller/})).toHaveCount(0);
  await button(page,'Reload legacy rule').click();
  await chooseTemplate(page);
  await button(page,'Compare both rules').click();
  await expect(button(page,'Retire legacy rule and create draft')).toBeDisabled();
  expect(commands(state,'apply')).toHaveLength(1);
});

test('returning to a comparison purges its evidence after access revocation',async({page})=>{
  const state=await mock(page);
  await prepare(page);
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')));state.deny=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('heading',{name:'Migration access unavailable'})).toBeVisible();
  await expect(page.getByText(legacy.name,{exact:true})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Comparison results'})).toHaveCount(0);
  expect(commands(state,'apply')).toHaveLength(0);
});

test('a retired rule keeps its legacy history when the replacement is outside current permissions',async({page})=>{
  const state=await mock(page);
  state.cutover={targetRuleId:null,legacyId:legacy.id,appliedAtUtc:'2026-12-01T10:00:00Z'};
  await page.goto(workspace+'&legacy='+legacy.id);
  await expect(page.getByRole('heading',{name:'Legacy execution retired'})).toBeVisible();
  await expect(button(page,'View legacy execution history')).toBeVisible();
  await expect(link(page,'Open replacement rule')).toHaveCount(0);
  await expect(button(page,'Compare both rules')).toHaveCount(0);
});

test('an unavailable archived rule offers an inline retry without invoking the old module',async({page})=>{
  const state=await mock(page);
  state.cutover={targetRuleId:'new-stock',legacyId:legacy.id,appliedAtUtc:'2026-12-01T10:00:00Z'};
  const source='**/api/rulesets-v2/legacy/old-stock';
  await page.route(source,route=>route.fulfill({status:503,json:{success:false,error:'Archive temporarily unavailable.'}}));
  await page.goto('/rule-sets?view=legacy-migration&legacy=old-stock');
  await expect(page.getByRole('alert')).toContainText('Archive temporarily unavailable.');
  await expect(button(page,'Save Changes')).toHaveCount(0);
  await expect(button(page,'Run Now')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.unroute(source);
  await button(page,'Retry').click();
  await expect(page.getByRole('heading',{name:'Legacy execution retired'})).toBeVisible();
  await button(page,'View legacy execution history').click();
  await expect(page.getByRole('region',{name:'Archived execution history'})).toContainText('SUCCESS');
  expect(state.calls.some(call=>call.path==='/api/rulesets/old-stock/history')).toBe(false);
});

test('retired and paused legacy rules remain distinguishable in the read-only archive',async({page})=>{
  const state=await mock(page);
  state.cutover={targetRuleId:'new-stock',legacyId:legacy.id,appliedAtUtc:'2026-12-01T10:00:00Z'};
  await page.goto('/rule-sets?view=legacy-migration');
  const archive=page.getByRole('region',{name:'Legacy rule inventory'});
  const retired=archive.getByRole('row').filter({has:link(page,legacy.name)});
  await expect(retired).toContainText('Retired');
  await expect(retired).toContainText('Migrated');
  await link(page,'Next').click();
  await expect(archive.getByRole('row').filter({has:link(page,blocked.name)})).toContainText('Paused');
  await expect(retired).toHaveCount(0);
  expect(state.calls.some(call=>call.path===apiPath&&call.query.page==='2')).toBe(true);
});

test('a viewer cannot open the migration inventory through a direct URL',async({page})=>{
  const state=await mock(page,{manager:false});
  await page.goto('/rule-sets');
  await expect(page.getByRole('heading',{name:'Saved rules',exact:true})).toBeVisible();
  await expect(link(page,'Migrate legacy rules')).toHaveCount(0);
  await page.goto(workspace+'&legacy=old-stock');
  await expect(page.getByRole('heading',{name:'Migration access unavailable'})).toBeVisible();
  expect(state.calls.some(x=>x.path.startsWith(apiPath))).toBe(false);
});


test('archive uses server-side filters, preserves navigation context and separates the legacy directory',async({page},info)=>{
  const state=await mock(page);
  await page.goto(workspace);
  const archive=page.getByRole('region',{name:'Legacy rule inventory'});
  await expect(archive.getByRole('link',{name:/All legacy rules/})).toContainText('26');
  await expect(page.getByRole('region',{name:'Rule directory'})).toHaveCount(0);
  await link(page,'Next').click();
  await expect(link(page,blocked.name)).toBeVisible();
  await archive.getByLabel('Search legacy rules').fill('Email');
  await archive.getByLabel('Migration status').selectOption('PAUSED');
  await button(page,'Apply filters').click();
  await expect(link(page,blocked.name)).toBeVisible();
  await expect(link(page,legacy.name)).toHaveCount(0);
  await expect(page).toHaveURL(/legacySearch=Email/);
  expect(state.calls.some(call=>call.path===apiPath&&call.query.search==='Email'&&call.query.state==='PAUSED'&&call.query.page==='1')).toBe(true);
  await expect(archive.getByRole('link',{name:/All legacy rules/})).toContainText('26');
  await link(page,blocked.name).click();
  await expect(page.getByRole('heading',{name:'Manual review required'})).toBeVisible();
  await expect(button(page,'Retire legacy rule and create draft')).toHaveCount(0);
  await link(page,'Legacy rule migration').click();
  await expect(archive.getByLabel('Search legacy rules')).toHaveValue('Email');
  await expect(archive.getByLabel('Migration status')).toHaveValue('PAUSED');
  await link(page,'Clear filters').click();
  await expect(link(page,legacy.name)).toBeVisible();
  await checkAccessible(page);
  await fits(page);
  await page.locator('.rs8-migration').screenshot({path:info.outputPath('upgraded-archive.png')});
  expect(state.calls.filter(call=>call.path===apiPath+'/old-stock/apply')).toHaveLength(0);
});

test('archive history can navigate past the most recent page without enabling execution',async({page})=>{
  const state=await mock(page);
  await page.goto(workspace+'&legacy=old-stock');
  await button(page,'View legacy execution history').click();
  const history=page.getByRole('region',{name:'Archived execution history'});
  await expect(history).toContainText('Manual');
  await button(page,'Next runs').click();
  await expect(history).toContainText('Automatic');
  await expect(history).toContainText('FAILED');
  expect(state.calls.some(call=>call.path===apiPath+'/old-stock/history'&&call.query.page==='2')).toBe(true);
  await button(page,'Previous runs').click();
  await expect(history).toContainText('SUCCESS');
  expect(state.calls.filter(call=>call.method!=='GET'&&call.path.startsWith(apiPath))).toHaveLength(0);
});
