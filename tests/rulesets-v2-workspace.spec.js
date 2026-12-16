import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const fixtureName = 'Stock exceptions for Delhi';
const asin = 'B0RS070001';
const product = { asin, catalogId:'item-1', sellerId:'seller-1', sellerName:'Delhi Retail', sku:'DELHI-100', stock:0, brand:'Acme' };
const config = { name:fixtureName, source:'AMAZON_CATALOG', sellerIds:['seller-1'], action:'CREATE_TASK',
  task:{templateVersionId:'template-v2'}, condition:{field:'stock',operator:'eq',value:0} };
const schema = {
  sources:[{key:'AMAZON_CATALOG',label:'Amazon catalog',temporal:'current',marketplace:'amazon.in',
    fields:{stock:{type:'number',label:'Recorded stock'},brand:{type:'text',label:'Brand'}}},
    {key:'ACCOUNTING_PRICING',label:'Accounting Central approved pricing',temporal:'snapshot',marketplace:'amazon.in',
      fields:{approvedPaise:{type:'number',label:'Approved price (INR paise)'}}}],
  operators:{number:['eq','lt','between','present'],text:['eq','contains','present']}, actions:['REPORT','CREATE_TASK','SEND_ALERT'],
  alertAction:{channel:'IN_APP',recipient:'RUN_ACTOR',frequency:'PER_MATCHING_RUN'},
  limits:{sellers:100,rows:10000,sample:100},
  automaticDispatch:{enabled:true,kinds:['SCHEDULE','POST_SYNC'],postSyncSource:'AMAZON_CATALOG',postSyncSellerLimit:1,maxCalendarDays:90},
};
const version = {version:1,config};
const initialRule = {id:'rule-1',name:fixtureName,revision:3,state:'ACTIVE',draftVersion:1,publishedVersion:1,
  draft:version,published:version,updatedAtUtc:'2026-12-01T05:00:00Z'};
const run = {id:'run-1',ruleId:'rule-1',status:'SUCCEEDED',requestId:'run-request-1',version:1,revision:3,
  source:'AMAZON_CATALOG',createdAtUtc:'2026-12-02T05:00:00Z',evaluated:3,matched:1,unmatched:1,unknown:1};
const calendar = {id:'cal-1',name:'India business days',revision:7,timeZone:'Asia/Kolkata',
  definition:{startLocal:'09:00',endLocal:'18:00',workdays:[1,2,3,4,5]}};
const rulesPath = '/api/rulesets-v2/rules';
const routingSellers = [
  {sellerId:'seller-1',sellerName:'Delhi Retail',status:'READY',
    assignee:{id:'employee-1',name:'Asha Patel'},reviewer:{id:'supervisor-1',name:'Mira Shah'}},
  {sellerId:'seller-2',sellerName:'Mumbai Retail',status:'UNAVAILABLE',assignee:null,reviewer:null},
  {sellerId:'seller-3',sellerName:'Pune Retail',status:'AMBIGUOUS',assignee:null,reviewer:null},
  {sellerId:'seller-4',sellerName:'Surat Retail',status:'UNAVAILABLE',reason:'CANDIDATE_LIMIT',assignee:null,reviewer:null},
];

const dynamicRouting = {
  ready:false, selectedSellerCount:5, evaluatedSellerCount:2,
  groups:[{assignee:routingSellers[0].assignee,reviewer:routingSellers[0].reviewer,matched:3,sellers:[
    {sellerId:'seller-1',sellerName:'Delhi Retail',matched:2},{sellerId:'seller-5',sellerName:'Kolkata Retail',matched:1},
  ]}],
  skippedSellers:[routingSellers[2],routingSellers[3],{...routingSellers[1],reason:'MERCHANT_MAPPING_MISSING'}],
};

async function mockApi(page, {manager=true, draft=false}={}) {
  const permissions = ['rules_view','asinmanager_view','tasks_view',...(manager ? ['rules_manage','tasks_manage'] : [])];
  const actor = {Id:'author',_id:'author',firstName:'Rule',lastName:'Operator',role:{name:manager ? 'admin' : 'brand_manager'},permissions};
  const state = {calls:[],binding:null,rule:structuredClone(initialRule),deny:false,failCreate:false,failRun:false};
  if (!manager) {
    const {task:_task,...reportConfig}=config;
    const reportVersion={version:1,config:{...reportConfig,action:'REPORT'}};
    Object.assign(state.rule,{draft:reportVersion,published:reportVersion});
  }
  if (draft) Object.assign(state.rule,{state:'DRAFT',revision:1,published:null,publishedVersion:null});
  await page.addInitScript(actor => {
    localStorage.setItem('authToken','rs07-browser-contract');
    localStorage.setItem('user',JSON.stringify(actor));
    localStorage.setItem('retailops_onboarding_complete','true');
    sessionStorage.setItem('landing.myday','1');
  },actor);
  await page.route('**/socket.io/**',route=>route.abort());
  await page.route('**/api/**',async route => {
    const request=route.request(), url=new URL(request.url()), path=url.pathname, method=request.method();
    const body = request.postData() ? request.postDataJSON() : null;
    state.calls.push({path,method,body,query:Object.fromEntries(url.searchParams)});
    const respond = (data,status=200) => route.fulfill({status,contentType:'application/json',
      body:JSON.stringify({success:status<400,data,...(status>=400 && {error:status===403 ? 'Permission revoked' : 'Response unavailable'})})});
    const paged = (collection,rows,total=rows.length) => ({[collection]:rows,pagination:{
      page:Number(url.searchParams.get('page')||1),limit:Number(url.searchParams.get('limit')||25),total}});
    if (path === '/api/auth/me') return respond(actor);
    if (path.startsWith('/api/rulesets-v2/') && state.deny) return respond(null,403);
    if (path === '/api/rulesets-v2/schema') {
      if (manager) return respond(schema);
      const {automaticDispatch:_automaticDispatch, ...readOnly} = schema;
      return respond({...readOnly,sources:[readOnly.sources[0]],actions:['REPORT']});
    }
    if (path.startsWith('/api/rulesets-v2/options/')) {
      const kind=path.split('/').pop();
      let rows={sellers:state.directory || routingSellers.map(row=>({id:row.sellerId,name:row.sellerName})),templates:[{id:'template-v2',name:'Restock check',version:2}],baselines:[{id:'price-v4',name:'India price policy',version:4}]}[kind];
      const search=(url.searchParams.get('search') || '').toLowerCase(), ids=url.searchParams.get('ids');
      if(ids) rows=rows.filter(row=>ids.split(',').includes(row.id));
      if(search) rows=rows.filter(row=>(row.name+' '+row.id).toLowerCase().includes(search));
      const total=rows.length, limit=Number(url.searchParams.get('limit')||25), offset=(Number(url.searchParams.get('page')||1)-1)*limit;
      return respond(paged(kind,rows.slice(offset,offset+limit),total));
    }
    if (path === '/api/rulesets-v2/preview') {
      if(body.sellerScope==='ALL_ASSIGNED') return respond({...run,evaluated:4,matched:3,unmatched:1,unknown:0,
        sample:[product,{...product,catalogId:'item-2',sku:'DELHI-200'}],taskRouting:dynamicRouting,...state.previewCounts});
      const sellers=routingSellers.filter(row=>body.sellerIds.includes(row.sellerId));
      return respond({...run,sample:[product],...state.previewCounts,
        ...(body.action==='CREATE_TASK' && {taskRouting:{ready:sellers.every(row=>row.status==='READY'), sellers}})});
    }
    if(path==='/api/rulesets-v2/operations/monitoring'){
      if(!manager)return respond(null,403);
      const engine=url.searchParams.get('engine')||'PRODUCT',section=url.searchParams.get('section')||'RULES',days=Number(url.searchParams.get('days')||7);
      const summary={rules:1,readyRules:1,upcomingRules:1,total:2,succeeded:1,partial:1,failed:0,missed:0,skipped:0,running:0,pending:0,evaluated:3,matched:1,unknown:1};
      const metrics={generated:1,approved:0,completed:0,awaitingReview:0,overdue:1};
      const native=engine==='NATIVE',ruleId=native?'pa_123456789012345678901234':state.rule.id;
      const rows=section==='RULES'?[{ruleId,name:native?'Daily native fixture':fixtureName,source:native?'MANAGEMENT_REQUEST':'AMAZON_CATALOG',state:'ACTIVE',ready:true,...summary,...metrics}]:
        section==='RUNS'?[{ruleId,name:fixtureName,source:'AMAZON_CATALOG',runId:run.id,occurrenceId:'occ-monitor',atUtc:run.createdAtUtc,outcome:'PARTIAL',attempts:1,evaluated:3,matched:1,unknown:1}]:
        section==='SELLERS'?[{sellerId:'seller-1',sellerName:native?'Native seller fixture':'Product seller fixture',observations:2,evaluated:3,matched:1,unknown:1,blocked:1,assigned:1,deferred:0,pending:0}]:
        section==='TEAM'?[{personId:'employee-1',role:'EMPLOYEE',personName:'Asha Patel',...metrics}]:
        section==='UPCOMING'?[{ruleId,name:fixtureName,source:'AMAZON_CATALOG',kind:'SCHEDULE',atUtc:'2026-12-10T05:00:00Z',nextAttemptAtUtc:'2026-12-10T05:00:00Z',attempts:0}]:
        [{ruleId,name:fixtureName,runId:run.id,occurrenceId:'occ-monitor',sellerName:'Delhi Retail',actorName:'Rule Operator',action:'REVIEWED',eventAtUtc:run.createdAtUtc}];
      return respond({contractVersion:1,engine,section,days,enabled:true,taskMetricsAvailable:true,auditAvailable:true,
        asOfUtc:'2026-12-09T05:00:00Z',fromUtc:new Date(Date.parse('2026-12-09T00:00:00+05:30')-(days-1)*86400000).toISOString(),summary,tasks:metrics,
        trend:[{day:'2026-12-09',...summary}],...paged('rows',rows)});
    }
    if(path==='/api/rulesets-v2/operations'){
      const enabled=state.binding?.enabled===true, active=state.rule.state==='ACTIVE';
      const automationState=state.binding?(enabled?(active?'APPROVED':'APPROVAL_REQUIRED'):'STOPPED'):'APPROVAL_REQUIRED';
      const rule={id:state.rule.id,name:state.rule.name,ruleState:state.rule.state,revision:state.rule.revision,draftVersion:state.rule.draftVersion,version:state.rule.publishedVersion,
        source:'AMAZON_CATALOG',automationState,stopGeneration:enabled?state.binding.generation:null,triggerKind:state.binding?.config.kind,
        cadence:state.binding?.config.frequency,localTime:state.binding?.config.localTime,legacyEndDate:state.binding?.config.endDate??null,
        lastRunId:run.id,lastRunStatus:'FAILED',lastFailureCode:'RULES_PORTFOLIO_LIMIT',lastAttempts:1,lastRetryable:false};
      const summary={total:1,approved:automationState==='APPROVED'?1:0,attention:1,manual:0,stopped:automationState==='STOPPED'?1:0,active:active?1:0,paused:active?0:1,
        scheduled:automationState==='APPROVED'&&rule.triggerKind==='SCHEDULE'?1:0,postSync:0,running:0,due:0,failed:1};
      if(state.rs22){
        Object.assign(rule,{failureOccurrenceId:state.rs22.id,failureOccurrenceStatus:state.rs22.status,
          failureOccurrenceCode:state.rs22.failureCode,failureOccurrenceAttempts:state.rs22.attempts,
          failureOccurrenceAtUtc:state.rs22.atUtc,failureOccurrenceRetryAtUtc:state.rs22.availableAtUtc});
        summary.occurrenceIssues=1;
      }
      const search=url.searchParams.get('search')||'',filter=url.searchParams.get('state')||'ALL';
      const matches=rule.name.toLowerCase().includes(search.toLowerCase())&&(['ALL','ATTENTION','FAILED'].includes(filter)||filter==='ISSUES'&&Boolean(state.rs22)||filter===rule.ruleState||filter===automationState);
      return respond({contractVersion:state.rs22?3:2,dispatchEnabled:true,summary,rules:matches?[rule]:[],pagination:{page:1,limit:25,total:matches?1:0}});
    }
    if (path===rulesPath && method==='GET') return respond(paged('rules',[state.rule]));
    if (path===rulesPath && method==='POST') {
      if (state.failCreate) {state.failCreate=false;return respond(null,503);}
      state.rule={id:'new-rule',state:'DRAFT',revision:1,draftVersion:1,publishedVersion:null,
        published:null,name:body.config.name,draft:{version:1,config:body.config}};
      return respond({id:state.rule.id,state:'DRAFT',revision:1,draftVersion:1,publishedVersion:null});
    }
    const rulePath=rulesPath+'/'+state.rule.id, suffix=path.slice(rulePath.length);
    if (path===rulePath) return respond(state.rule);
    if (path.startsWith(rulePath+'/')) {
      if (['/publish','/activate','/pause','/draft'].includes(suffix) && method==='POST') {
        state.rule.revision++;
        if (suffix==='/publish') Object.assign(state.rule,{published:state.rule.draft,publishedVersion:state.rule.draftVersion,state:'PAUSED'});
        if (suffix==='/activate') state.rule.state='ACTIVE';
        if (suffix==='/pause') state.rule.state='PAUSED';
        if (suffix==='/draft') {
          state.rule.draftVersion++;
          Object.assign(state.rule,{draft:{version:state.rule.draftVersion,config:body.config},name:body.config.name});
        }
        return respond({id:state.rule.id,state:state.rule.state,revision:state.rule.revision,
          draftVersion:state.rule.draftVersion,publishedVersion:state.rule.publishedVersion});
      }
      if (suffix==='/history') return respond(paged('events',[{revision:1,event:'CREATE',actorId:'author',
        createdAtUtc:initialRule.updatedAtUtc,details:{draftVersion:1}}]));
      if (suffix==='/versions/1') return respond(version);
      if (suffix==='/runs' && method==='GET') return respond(paged('runs',[run]));
      if (suffix==='/runs' && method==='POST') {
        if (state.failRun) {state.failRun=false;return respond(null,503);}
        return respond(run);
      }
      if (suffix==='/runs/run-1') return respond({...run,...state.run});
      if (suffix==='/runs/run-1/export') return respond({fileName:'ruleset-run-1-matched.csv',count:1,csv:'ASIN,SKU\n'+asin+',DELHI-100\n'});
      if (suffix==='/runs/run-1/items') return respond(paged('items',state.items || [{...product,ordinal:1,verdict:'MATCHED',
        evidence:{stock:0,brand:'Acme'},taskId:manager ? 'task-1' : null,taskDisposition:manager ? 'CREATED' : null}]));
      if (suffix==='/trigger' && method==='GET') return respond({binding:state.binding,dispatchEnabled:true,ruleApprovalCurrent:true});
      if (suffix==='/trigger' && method==='PUT') {
        if (body.expectedRevision!==state.rule.revision || body.expectedGeneration!==(state.binding?.generation ?? 0)) return respond(null,409);
        state.binding={config:body.trigger,enabled:true,generation:body.expectedGeneration+1,version:body.expectedVersion};
        return respond(state.binding);
      }
      if (suffix==='/trigger/stop') {
        if (body.expectedGeneration!==state.binding?.generation) return respond(null,409);
        state.binding={...state.binding,enabled:false,generation:state.binding.generation+1};
        return respond(state.binding);
      }
      if(suffix==='/trigger/occurrences'&&state.rs22){
        const rows=[state.rs22,{...state.rs22,id:'22222222-3333-4444-8555-666666666666',status:'FAILED',
          failureCode:'RULES_DISPATCH_EXHAUSTED',attempts:6,retryEligible:false,actions:[],escalationStatus:null}];
        return respond({...paged('occurrences',state.binding?.enabled?rows:[]),retryAllowed:state.binding?.enabled===true,auditSupported:true});
      }
      if(state.rs22&&suffix==='/trigger/occurrences/'+state.rs22.id+'/review'&&method==='POST'){
        if(body.expectedGeneration!==state.binding.generation||body.expectedAttempts!==state.rs22.attempts||state.rs22.status!=='FAILED')return respond(null,409);
        state.rs22={...state.rs22,actions:[{action:'REVIEWED',attempts:state.rs22.attempts,actorId:'author',reason:body.reason,createdAtUtc:run.createdAtUtc}]};
        return respond({reviewed:true,occurrenceId:state.rs22.id});
      }
      if(state.rs22&&suffix==='/trigger/occurrences/'+state.rs22.id+'/retry'&&method==='POST'){
        if(body.expectedGeneration!==state.binding.generation||body.expectedAttempts!==state.rs22.attempts||!state.rs22.retryEligible)return respond(null,409);
        state.rs22={...state.rs22,availableAtUtc:run.createdAtUtc,retryEligible:false};
        return respond({queued:true,occurrenceId:state.rs22.id,availableAtUtc:state.rs22.availableAtUtc});
      }
      if (suffix==='/trigger/occurrences') return respond(paged('occurrences',state.binding?.enabled ? [{
        id:'occ-1',atUtc:run.createdAtUtc,runId:run.id,attempts:1,status:'SUCCEEDED',generation:state.binding.generation,
      }] : []));
    }
    if (path==='/api/tasks-workspace/r4/calendars') return respond(paged('calendars',[calendar]));
    if (path==='/api/tasks-workspace/r4/calendars/cal-1') return respond(calendar);
    if (path==='/api/tasks-workspace/detail/tasks/task-1') return respond({
      mode:'management',task:{id:'task-1',profileKey:'MANAGEMENT_REQUEST',title:'Review the Delhi stock exception',status:'ASSIGNED',priority:'P2'},
      template:{id:'restock',versionId:'template-v2',version:2,sourceTaskId:'DLY-009',name:'Restock check'},
      sellers:[{id:'seller-1',name:'Delhi Retail'}],activities:[],ruleItems:[{catalogId:product.catalogId,asin,sku:product.sku,sellerName:product.sellerName}],
      canUpdate:false,workflowAvailable:false});
    if (path.startsWith('/api/rulesets-v2/')) return respond(null,404);
    return respond(path.endsWith('/status') ? {enabled:false} : []);
  });
  return state;
}

const button=(page,name)=>page.getByRole('button',{name,exact:true});
const requests=(state,suffix,method)=>state.calls.filter(c=>c.path.endsWith(suffix)&&c.method===method);
async function fitsViewport(page) {
  const width = await page.locator('.rs7-workspace').evaluate(node => {
    const bounds=node.getBoundingClientRect();
    return {left:bounds.left,right:bounds.right,viewport:document.documentElement.clientWidth,
      page:document.documentElement.scrollWidth};
  });
  if (width.viewport >= 1200) expect(width.right - width.left).toBeGreaterThan(800);
  expect(width.left).toBeGreaterThanOrEqual(-1);
  expect(width.right).toBeLessThanOrEqual(width.viewport+1);
  expect(width.page).toBeLessThanOrEqual(width.viewport+1);
}

async function checkAccessibility(page) {
  const report=await new AxeBuilder({page}).include('.rs7-workspace')
    .withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();
  expect(report.violations.map(rule=>({id:rule.id, targets:rule.nodes.map(node=>node.target)}))).toEqual([]);
}

test('desktop author chooses sellers, groups and a template, previews, and retries the same draft',async({page},testInfo)=>{
  const state=await mockApi(page); state.failCreate=true;
  await page.goto('/rule-sets');
  await expect(page.getByRole('link',{name:fixtureName})).toBeVisible();
  await expect(page.getByRole('region',{name:'Rule directory'})).toBeVisible();
  await expect(page.getByRole('link',{name:'Automatic task rules'})).toHaveCount(0);
  await button(page,'Create rule').click();
  await page.getByLabel('Rule name').fill('Stock and brand review');
  await page.getByLabel('Action',{exact:true}).selectOption('CREATE_TASK');
  await page.getByLabel('Seller scope').selectOption('SELECTED');
  const sellers=page.getByRole('combobox',{name:'Sellers',exact:true});
  await sellers.fill('Delhi');
  await page.getByRole('option',{name:/Delhi Retail/}).click();
  await sellers.press('Escape');
  await page.getByLabel('Condition field').selectOption('stock');
  await page.getByLabel('Condition value').fill('0');
  await button(page,'Add group').click();
  const group=page.getByRole('group',{name:'Condition group 2',exact:true});
  await group.getByLabel('Match conditions').selectOption('ANY');
  await group.getByLabel('Condition field').selectOption('brand');
  await group.getByLabel('Comparison').selectOption('contains');
  await group.getByLabel('Condition value').fill('Acme');
  await page.getByLabel('Action',{exact:true}).selectOption('CREATE_TASK');
  await button(page,'Choose task template').click();
  await page.getByRole('radio',{name:'Restock check (version 2)'}).click();
  await expect(page.getByRole('list',{name:'Selected task template'})).toContainText('Restock check (version 2)');
  await button(page,'Preview matches').click();
  await expect(page.getByRole('region',{name:'Preview results'}).getByText(asin)).toBeVisible();
  await expect(page.getByText('Showing 1 of 1 matching products.')).toBeVisible();
  await expect(page.getByRole('region',{name:'Task assignments'})).toContainText('Every selected seller has one eligible employee and supervisor.');
  await expect(page.getByRole('row',{name:/Delhi Retail Asha Patel Mira Shah/})).toBeVisible();
  await fitsViewport(page);
  await checkAccessibility(page);
  await page.getByRole('heading',{name:'Create rule',exact:true}).scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath('desktop-rule-editor.png'),fullPage:true});
  await button(page,'Save draft').click();
  await button(page,'Retry same save').click();
  await expect(page.getByRole('heading',{name:'Stock and brand review'})).toBeVisible();
  const writes=requests(state,'/rules','POST').map(r=>r.body);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0].expectedRevision).toBe(0);
  expect(writes[0].config).toEqual({...config,name:'Stock and brand review',condition:{mode:'ALL',children:[
    {field:'stock',operator:'eq',value:0},{mode:'ANY',children:[{field:'brand',operator:'contains',value:'Acme'}]}]}});
  expect(requests(state,'/preview','POST')[0].body).toEqual(writes[0].config);
});

test('new employee tasks default to current ownership, group matches and show skipped sellers',async({page})=>{
  const state=await mockApi(page);
  await page.setViewportSize({width:390,height:844});
  await page.goto('/rule-sets');
  const create=page.getByRole('button',{name:'Create task rule',exact:true});
  await create.click();
  await page.getByLabel('Rule name').fill('Assigned account stock checks');
  await expect(page.getByLabel('Action',{exact:true})).toHaveValue('CREATE_TASK');
  await expect(page.getByLabel('Seller scope')).toHaveValue('ALL_ASSIGNED');
  await expect(page.getByRole('combobox',{name:'Sellers',exact:true})).toHaveCount(0);
  await page.getByLabel('Condition field').selectOption('stock');
  await page.getByLabel('Condition value').fill('0');
  await button(page,'Choose task template').click();
  await page.getByRole('radio',{name:'Restock check (version 2)'}).click();
  await button(page,'Preview matches').click();
  const assignments=page.getByRole('region',{name:'Task assignments'});
  await expect(assignments).toContainText('Evaluated 2 of 5 sellers in scope.');
  await expect(assignments).toContainText('Add this seller’s merchant IDs to the Buy Box task template.');
  await expect(assignments).toContainText('Several employees or supervisors have access. In Sellers, edit this account and select one Primary task owner and reviewer.');
  await expect(assignments).toContainText('Too many possible assignments');
  const group=assignments.locator('details');
  await expect(group.locator('summary')).toHaveText('Asha Patel · Supervisor Mira Shah · 2 sellers · 3 matching rows');
  await group.locator('summary').click();
  await expect(group).toContainText('Kolkata Retail · 1 matching row');
  await expect(group).toContainText('Delhi Retail · 2 matching rows');
  await expect(group).toContainText('Showing 2 of 3 matching rows');
  await expect(group.getByRole('row',{name:/DELHI-200/})).toContainText(asin);
  await fitsViewport(page);
  await checkAccessibility(page);
  await button(page,'Save draft').click();
  await expect(page.getByRole('heading',{name:'Assigned account stock checks'})).toBeVisible();
  const submitted=requests(state,'/rules','POST')[0].body.config;
  expect(submitted.sellerScope).toBe('ALL_ASSIGNED');
  expect(submitted).not.toHaveProperty('sellerIds');
  expect(requests(state,'/preview','POST')[0].body).toEqual(submitted);
  await expect(page.getByText('All assigned sellers',{exact:true})).toBeVisible();
});

test('direct product task creation requires the task action in the current schema',async({page})=>{
  await mockApi(page);
  await page.route('**/api/rulesets-v2/schema',route=>route.fulfill({json:{success:true,data:{...schema,actions:['REPORT']}}}));
  await page.goto('/rule-sets?mode=new&action=create-tasks');
  await expect(page.getByRole('heading',{name:'Rule access unavailable'})).toBeVisible();
  await expect(button(page,'Save draft')).toHaveCount(0);
});

test('run results preserve skipped-seller reasons when all sellers were skipped',async({page})=>{
  const state=await mockApi(page);
  state.run={evaluated:0,matched:0,unmatched:0,unknown:0,metadata:{source:'STORED_CATALOG',
    taskRouting:{selectedSellerCount:3,evaluatedSellerCount:0,skippedSellers:dynamicRouting.skippedSellers}}};
  state.items=[];
  await page.goto('/rule-sets?rule=rule-1');
  await button(page,'Runs').click();
  await button(page,'View results').click();
  const coverage=page.getByRole('region',{name:'Seller coverage'});
  await expect(coverage).toContainText('Evaluated 0 of 3 sellers in scope.');
  await expect(coverage).toContainText('Mumbai Retail · Add this seller’s merchant IDs');
  await expect(coverage).toContainText('Pune Retail · Several employees or supervisors have access. In Sellers, edit this account and select one Primary task owner and reviewer.');
  await expect(coverage).toContainText('Surat Retail · Too many possible assignments');
});

test('managers can identify reused tasks that need their employee or supervisor reviewed',async({page})=>{
  const state=await mockApi(page);
  state.run={metadata:{source:'STORED_CATALOG',taskRouting:{selectedSellerCount:2,evaluatedSellerCount:2,skippedSellers:[],
    assignmentChanges:[{sellerId:'seller-1',taskId:'existing-task-123',matched:2},{sellerId:'seller-2',taskId:'existing-task-456',matched:1}]}}};
  await page.goto('/rule-sets?rule=rule-1');
  await button(page,'Runs').click();
  await button(page,'View results').click();
  const changes=page.getByRole('region',{name:'Seller coverage'}).locator('details');
  await expect(changes.locator('summary')).toHaveText('Seller assignments to review (2)');
  await changes.locator('summary').click();
  await expect(changes).toContainText('Their matching items are already attached to the tasks listed below.');
  await expect(changes.getByRole('listitem').filter({has:page.getByRole('button',{name:'Open task existing-task-123',exact:true})})).toHaveText('Delhi Retail · Task existing-task-123 · 2 matches need review');
  await expect(changes.getByRole('listitem').filter({has:page.getByRole('button',{name:'Open task existing-task-456',exact:true})})).toHaveText('Mumbai Retail · Task existing-task-456 · 1 match needs review');
  expect(state.calls.filter(call=>call.method!=='GET')).toEqual([]);
  let requestedMode;
  await page.route('**/api/tasks-workspace/detail/tasks/existing-task-123?*',route=>{
    requestedMode=new URL(route.request().url()).searchParams.get('mode');
    return route.fulfill({status:403,json:{success:false,error:'Current task access denied'}});
  });
  await changes.getByRole('button',{name:'Open task existing-task-123',exact:true}).click();
  await expect(page.getByText('You no longer have access to this task.',{exact:true})).toBeVisible();
  expect(requestedMode).toBe('management');
});

test('seller multiselect searches, pages, selects and removes with the keyboard',async({page})=>{
  const state=await mockApi(page);
  state.directory=[...routingSellers.map(row=>({id:row.sellerId,name:row.sellerName})),
    ...Array.from({length:48},(_,i)=>({id:'extra-'+i,name:'Extra seller '+i}))];
  await page.goto('/rule-sets?rule=rule-1&mode=edit');
  const picker=page.getByRole('combobox',{name:'Sellers',exact:true});
  await expect(page.getByLabel('Seller scope')).toHaveValue('SELECTED');
  await expect(page.locator('.rs7-seller-select')).toContainText('Delhi Retail');
  await picker.click();
  await expect(button(page,'Next seller page')).toBeEnabled();
  await picker.press('PageDown');
  await expect(page.getByRole('option',{name:/Extra seller 47/})).toBeVisible();
  await picker.fill('mumbai');
  await expect(page.getByRole('option',{name:/Mumbai Retail/})).toBeVisible();
  await expect.poll(()=>requests(state,'/options/sellers','GET').some(call=>call.query.search==='mumbai'&&call.query.page==='1')).toBe(true);
  await page.getByRole('option',{name:/Mumbai Retail/}).click();
  await picker.press('Escape');
  await expect(page.locator('.rs7-seller-select')).toContainText('Mumbai Retail');
  await picker.press('Backspace');
  await expect(page.locator('.rs7-seller-select')).not.toContainText('Mumbai Retail');
  await picker.fill('pune');
  await expect(page.getByRole('option',{name:/Pune Retail/})).toBeVisible();
  await picker.press('ArrowDown');
  await picker.press('Enter');
  await picker.press('Escape');
  await button(page,'Save draft').click();
  await expect(page.getByRole('heading',{name:fixtureName})).toBeVisible();
  expect(requests(state,'/draft','POST')[0].body.config.sellerIds).toEqual(['seller-1','seller-3']);
});

test('saved versions show current assignment for each selected seller even without matching products',async({page})=>{
  const state=await mockApi(page);
  const {task:_task,...report}=config;
  state.rule.published={version:1,config:{...report,action:'REPORT'}};
  state.rule.draft={version:2,config:{...config,sellerIds:routingSellers.map(s=>s.sellerId)}};
  state.rule.draftVersion=2;
  state.previewCounts={matched:0,unmatched:3,unknown:0,sample:[]};
  await page.setViewportSize({width:390,height:844});
  await page.goto('/rule-sets?rule=rule-1');
  await button(page,'Preview matches').click();
  const assignments=page.getByRole('region',{name:'Task assignments'});
  await expect(assignments.getByRole('row',{name:/Delhi Retail Asha Patel Mira Shah/})).toBeVisible();
  await expect(assignments.getByRole('row',{name:/Mumbai Retail/})).toContainText('No eligible pair.');
  await expect(assignments.getByRole('row',{name:/Pune Retail/})).toContainText('Several employees or supervisors have access. In Sellers, edit this account and select one Primary task owner and reviewer.');
  const limited=assignments.getByRole('row',{name:/Surat Retail/});
  await expect(limited).toContainText('Too many possible assignments for this seller to check.');
  await expect(limited).toContainText('published task template');
  await expect(limited).not.toContainText('No eligible pair');
  await expect(page.getByText('No products matched the conditions.')).toBeVisible();
  await fitsViewport(page);
  await checkAccessibility(page);
  await page.getByLabel('Version to inspect').selectOption('published');
  await expect(assignments).toHaveCount(0);
  await button(page,'Preview matches').click();
  await expect(page.getByRole('region',{name:'Preview results'})).toBeVisible();
  await expect(assignments).toHaveCount(0);
  expect(state.calls.filter(call=>call.method!=='GET').map(call=>call.path)).toEqual([
    '/api/rulesets-v2/preview','/api/rulesets-v2/preview',
  ]);
});

test('task assignment evidence clears on an edit and on return after permission revocation',async({page})=>{
  const state=await mockApi(page);
  await page.goto('/rule-sets?rule=rule-1&mode=edit');
  await button(page,'Preview matches').click();
  const employee=page.getByText('Asha Patel',{exact:true});
  await expect(employee).toBeVisible();
  await page.getByLabel('Condition value').fill('1');
  await expect(employee).toHaveCount(0);
  const held=Promise.withResolvers();
  const release=Promise.withResolvers();
  const path='**/api/rulesets-v2/preview';
  await page.route(path,async route=>{
    held.resolve();
    await release.promise;
    await route.fallback();
  });
  await button(page,'Preview matches').click();
  await held.promise;
  const cancelled=page.waitForEvent('requestfailed',request=>request.url().endsWith('/preview'));
  await page.getByLabel('Condition value').fill('2');
  release.resolve();
  await cancelled;
  await page.unroute(path);
  await expect(employee).toHaveCount(0);
  await button(page,'Preview matches').click();
  await expect(employee).toBeVisible();
  state.deny=true;
  await page.evaluate(()=>{
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
  });
  await expect(employee).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'Rule access unavailable'})).toBeVisible();
});

test('switching sources restores the authored conditions and serializes only applicable pricing settings',async({page})=>{
  const state=await mockApi(page);
  await page.goto('/rule-sets?rule=rule-1&mode=edit');
  await page.getByLabel('Data source').selectOption('ACCOUNTING_PRICING');
  await page.getByLabel('Maximum report age').fill('12');
  await page.getByLabel('Snapshot date').fill('2026-01-04');
  await button(page,'Choose pricing baseline').click();
  await page.getByRole('radio',{name:'India price policy (version 4)'}).click();
  await expect(page.getByRole('list',{name:'Selected pricing baseline'})).toContainText('India price policy (version 4)');
  await page.getByLabel('Condition field').selectOption('approvedPaise');
  await page.getByLabel('Comparison').selectOption('between');
  await page.getByLabel('Lower limit').fill('100');
  await page.getByLabel('Upper limit').fill('250');
  await page.getByLabel('Data source').selectOption('AMAZON_CATALOG');
  await expect(page.getByLabel('Condition field')).toHaveValue('stock');
  await expect(page.getByLabel('Condition value')).toHaveValue('0');
  await expect(button(page,'Choose pricing baseline')).toHaveCount(0);
  await page.getByLabel('Data source').selectOption('ACCOUNTING_PRICING');
  await expect(page.getByLabel('Upper limit')).toHaveValue('250');
  await page.getByLabel('Action',{exact:true}).selectOption('REPORT');
  await button(page,'Save draft').click();
  await expect(page.getByRole('heading',{name:fixtureName})).toBeVisible();
  expect(requests(state,'/draft','POST')[0].body).toMatchObject({expectedRevision:3,
    config:{name:fixtureName,source:'ACCOUNTING_PRICING',action:'REPORT',baselineVersionId:'price-v4',snapshot:{maxAgeDays:12,asOfDate:'2026-01-04'},
      condition:{mode:'ALL',children:[{field:'approvedPaise',operator:'between',value:100,value2:250}]}}});
  const saved=requests(state,'/draft','POST')[0].body.config;
  expect(saved).not.toHaveProperty('task');
  expect(saved).not.toHaveProperty('window');
});

test('publish, activate and run require confirmation and a failed acknowledgement reuses the command',async({page})=>{
  const state=await mockApi(page,{draft:true}); state.failRun=true;
  await page.goto('/rule-sets?rule=rule-1');
  await button(page,'Publish version').click();
  expect(requests(state,'/publish','POST')).toHaveLength(0);
  await button(page,'Confirm publish').click();
  await button(page,'Activate rule').click();
  await button(page,'Confirm activation').click();
  await button(page,'Run now').click();
  expect(requests(state,'/runs','POST')).toHaveLength(0);
  await button(page,'Confirm run').click();
  await button(page,'Retry same request').click();
  const results=page.getByRole('region',{name:'Run results'});
  await expect(results.getByText(asin)).toBeVisible();
  expect(requests(state,'/publish','POST')[0].body.expectedRevision).toBe(1);
  expect(requests(state,'/activate','POST')[0].body.expectedRevision).toBe(2);
  const submitted=requests(state,'/runs','POST').map(r=>r.body);
  expect(submitted).toHaveLength(2);
  expect(submitted[1]).toEqual(submitted[0]);
  expect(submitted[0]).toMatchObject({expectedVersion:1,expectedRevision:3});
  await results.getByText('View values').click();
  await expect(results.getByText('Acme')).toBeVisible();
  await results.getByRole('button',{name:'Open task'}).click();
  const modal=page.getByRole('dialog');
  await expect(modal.getByRole('heading',{name:'Review the Delhi stock exception'})).toBeVisible();
  const assigned=modal.getByRole('table',{name:'ASINs and SKUs assigned to this task'});
  await expect(assigned.getByRole('cell',{name:asin})).toBeVisible();
  await expect(assigned.getByRole('cell',{name:product.sku})).toBeVisible();
  expect(requests(state,'/detail/tasks/task-1','GET').at(-1).query.mode).toBe('management');
  await page.keyboard.press('Escape');
  await expect(modal).not.toBeVisible();
  await button(page,'Change history').click();
  await page.getByRole('table',{name:'Changes to this rule'}).getByRole('button',{name:'View version 1'}).click();
  await expect(page.getByRole('region',{name:'Saved version 1'})).toContainText(fixtureName);
  await button(page,'Pause rule').click();
  await button(page,'Confirm pause').click();
  await expect(button(page,'Activate rule')).toBeVisible();
});

test('a manager reviews, replaces and stops automatic runs with current rule and calendar versions',async({page})=>{
  const state=await mockApi(page);
  await page.goto('/rule-sets?rule=rule-1');
  await button(page,'Automation').click();
  await button(page,'Set up automatic runs').click();
  await page.getByLabel('Run this rule').selectOption('POST_SYNC');
  await button(page,'Review trigger').click();
  expect(requests(state,'/trigger','PUT')).toHaveLength(0);
  await button(page,'Approve trigger').click();
  await expect(button(page,'Change trigger')).toBeVisible();
  expect(requests(state,'/trigger','PUT')[0].body).toEqual({
    expectedGeneration:0,expectedVersion:1,expectedRevision:3,trigger:{kind:'POST_SYNC'}});
  await button(page,'Change trigger').click();
  await page.getByLabel('Run this rule').selectOption('SCHEDULE');
  await page.getByLabel('Business calendar').selectOption('cal-1');
  await page.getByLabel('Frequency').selectOption('TWICE_WEEKLY');
  await page.getByLabel('Monday',{exact:true}).check();
  await page.getByLabel('Friday',{exact:true}).check();
  await page.getByLabel('Local run time').fill('10:15');
  const startDate=await page.getByLabel('Start date',{exact:true}).inputValue();
  await expect(page.getByLabel('End date',{exact:true})).toHaveCount(0);
  await expect(page.getByText(/No end date\. The schedule continues/)).toBeVisible();
  await button(page,'Review trigger').click();
  const confirm=page.getByRole('group',{name:'Confirm trigger approval'});
  await expect(confirm).toContainText('Monday and Friday');
  await expect(confirm).toContainText('Asia/Kolkata');
  await confirm.getByRole('button',{name:'Approve trigger'}).click();
  await expect(button(page,'Change trigger')).toBeVisible();
  expect(requests(state,'/trigger','PUT')[1].body).toEqual({expectedGeneration:1,expectedVersion:1,expectedRevision:3,
    trigger:{kind:'SCHEDULE',frequency:'TWICE_WEEKLY',calendarId:'cal-1',calendarRevision:7,weekdays:[1,5],
      localTime:'10:15',startDate,graceMinutes:30,missedRun:'SKIP'}});
  await button(page,'View run').click();
  await expect(page.getByRole('region',{name:'Run results'}).getByText(asin)).toBeVisible();
  await button(page,'Automation').click();
  await button(page,'Stop trigger').click();
  expect(requests(state,'/trigger/stop','POST')).toHaveLength(0);
  await button(page,'Confirm stop').click();
  await expect(page.getByText('The trigger is stopped.')).toBeVisible();
  expect(requests(state,'/trigger/stop','POST')[0].body).toEqual({expectedGeneration:2});
});

test('a second manager pausing a rule invalidates an open trigger approval',async({page})=>{
  const state=await mockApi(page);
  await page.goto('/rule-sets?rule=rule-1');
  await button(page,'Automation').click();
  await button(page,'Set up automatic runs').click();
  await button(page,'Review trigger').click();
  await expect(page.getByRole('heading',{name:'Approve this trigger?'})).toBeFocused();
  state.rule.revision++;
  state.rule.state='PAUSED';
  await button(page,'Approve trigger').click();
  await expect(button(page,'Activate rule')).toBeVisible();
  await expect(button(page,'Set up automatic runs')).toHaveCount(0);
  expect(requests(state,'/trigger','PUT')).toHaveLength(1);
  expect(state.binding).toBeNull();
});

test('returning to an unchanged trigger preserves review and a replaced trigger requires a fresh review',async({page})=>{
  const state=await mockApi(page);
  await page.goto('/rule-sets?rule=rule-1');
  await button(page,'Automation').click();
  await button(page,'Set up automatic runs').click();
  await button(page,'Review trigger').click();
  async function returnToTab() {
    const refreshed=page.waitForResponse(r=>r.url().endsWith('/rule-1/trigger') && r.request().method()==='GET');
    await page.evaluate(()=>{
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await refreshed;
  }
  await returnToTab();
  await expect(button(page,'Approve trigger')).toBeVisible();
  state.binding={enabled:true,version:1,generation:1,config:{kind:'POST_SYNC'}};
  await returnToTab();
  await expect(button(page,'Approve trigger')).toHaveCount(0);
  await expect(button(page,'Change trigger')).toBeVisible();
  await expect(page.getByText(/Another manager changed this trigger/)).toBeVisible();
  expect(requests(state,'/trigger','PUT')).toHaveLength(0);
});

test('a read-only user can inspect a run and loses access to loaded evidence on revocation',async({page})=>{
  const state=await mockApi(page,{manager:false});
  await page.goto('/rule-sets');
  await expect(page.getByRole('link',{name:fixtureName})).toBeVisible();
  await expect(button(page,'Create rule')).toHaveCount(0);
  await page.getByRole('link',{name:fixtureName}).click();
  await expect(page.getByRole('heading',{name:fixtureName})).toBeVisible();
  for (const command of ['Edit draft','Run now','Pause rule','Automation']) await expect(button(page,command)).toHaveCount(0);
  await button(page,'Runs').click();
  await button(page,'View results').click();
  await expect(page.getByText(asin,{exact:true})).toBeVisible();
  state.deny=true;
  await button(page,'Refresh result').click();
  await expect(page.getByRole('heading',{name:'Rule access unavailable'})).toBeVisible();
  await expect(page.getByText(asin,{exact:true})).toHaveCount(0);
  await expect(page.getByText(fixtureName,{exact:true})).toHaveCount(0);
  expect(requests(state,'/trigger','GET')).toHaveLength(0);
  state.deny=false;
  await page.goto('/rule-sets?mode=new');
  await expect(page.getByRole('heading',{name:'Rule access unavailable'})).toBeVisible();
  await expect(page.getByLabel('Rule name')).toHaveCount(0);
});

test('returning to a run clears revoked evidence without a refresh click',async({page})=>{
  const state=await mockApi(page,{manager:false});
  await page.goto('/rule-sets?rule=rule-1');
  await button(page,'Runs').click();
  await button(page,'View results').click();
  await expect(page.getByRole('heading',{name:fixtureName})).toBeVisible();
  await expect(page.getByText(asin,{exact:true})).toBeVisible();
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  state.deny=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('heading',{name:'Rule access unavailable'})).toBeVisible();
  await expect(page.getByText(fixtureName,{exact:true})).toHaveCount(0);
  await expect(page.getByText(asin,{exact:true})).toHaveCount(0);
});

test('mobile list, editor and run evidence fit the viewport and support keyboard navigation',async({page},testInfo)=>{
  await page.setViewportSize({width:390,height:844});
  await mockApi(page);
  await page.goto('/rule-sets');
  const link=page.getByRole('link',{name:fixtureName});
  await expect(link).toBeVisible();
  await fitsViewport(page);
  await checkAccessibility(page);
  await page.screenshot({path:testInfo.outputPath('mobile-rules-list.png'),fullPage:true});
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading',{name:fixtureName})).toBeVisible();
  await button(page,'Edit draft').click();
  await expect(page.getByLabel('Rule name')).toHaveValue(fixtureName);
  await expect(page.locator('.rs7-seller-select')).toContainText('Delhi Retail');
  await fitsViewport(page);
  await checkAccessibility(page);
  await page.getByLabel('Rule name').fill('Edited stock review');
  await button(page,'Save draft').click();
  await expect(page.getByRole('heading',{name:'Edited stock review'})).toBeVisible();
  await button(page,'Runs').click();
  await button(page,'View results').click();
  await expect(page.getByText(asin,{exact:true})).toBeVisible();
  await fitsViewport(page);
});


test('task origin URLs resolve V2 rules and offer a manager-only legacy fallback', async ({page}) => {
  await mockApi(page);
  await page.goto('/rule-sets?rule=rule-1');
  await expect(page.getByRole('heading', {name:fixtureName})).toBeVisible();
  await page.goto('/rule-sets?rule=legacy-123');
  await expect(page.getByRole('heading', {name:'Rule unavailable'})).toBeVisible();
  await button(page,'Look in legacy archive').click();
  await expect(page).toHaveURL(/view=legacy-migration/);
  await expect(page).toHaveURL(/legacy=legacy-123/);
});

test('read-only operator cannot navigate from missing V2 rule into legacy archive', async ({page}) => {
  await mockApi(page,{manager:false});
  await page.goto('/rule-sets?rule=legacy-123');
  await expect(page.getByRole('heading', {name:'Rule unavailable'})).toBeVisible();
  await expect(button(page,'Look in legacy archive')).toHaveCount(0);
});

test('custom rule discovers authorized metrics and saves a standalone alert',async({page})=>{
  const state=await mockApi(page);
  await page.goto('/rule-sets?mode=new');
  await page.getByLabel('Rule name').fill('Custom stock alert');
  await page.getByLabel('Action',{exact:true}).selectOption('SEND_ALERT');
  await page.getByText('Browse metrics (3)',{exact:true}).click();
  await page.getByRole('searchbox',{name:'Search metrics'}).fill('stock');
  await page.getByRole('button',{name:'Use Recorded stock from Amazon catalog'}).click();
  await page.getByLabel('Condition value').fill('0');
  await page.getByRole('combobox',{name:'Sellers',exact:true}).fill('Delhi');
  await page.getByRole('option',{name:/Delhi Retail/}).click();
  await page.getByRole('combobox',{name:'Sellers',exact:true}).press('Escape');
  await button(page,'Preview matches').click();
  await expect(page.getByText(/Preview never sends an alert/)).toBeVisible();
  await button(page,'Save draft').click();
  await expect(page.getByRole('heading',{name:'Custom stock alert'})).toBeVisible();
  const write=state.calls.find(call=>call.path===rulesPath&&call.method==='POST');
  expect(write.body.config.action).toBe('SEND_ALERT');
  expect(write.body.config.task).toBeUndefined();
  expect(write.body.config.condition.children[0].field).toBe('stock');
});

test('Rulesets starters preselect the action and discarding a new draft resets the same editor',async({page})=>{
  const state=await mockApi(page);
  await page.goto('/rule-sets');
  const start=page.getByRole('region',{name:'Rule workspace start'});
  await expect(start.getByRole('button',{name:'Create report rule'})).toBeVisible();
  await expect(start.getByRole('button',{name:'Create task rule'})).toBeVisible();
  await start.getByRole('button',{name:'Create alert rule'}).click();
  await expect(page.getByLabel('Action',{exact:true})).toHaveValue('SEND_ALERT');
  const summary=page.getByRole('region',{name:'Current rule configuration'});
  await expect(summary).toContainText('Send in-app alert');
  await expect(summary).toContainText('Setup in progress');
  await page.getByLabel('Rule name').fill('Discard this alert draft');
  await button(page,'Create rule').click();
  const confirm=page.getByRole('group',{name:'Unsaved changes'});
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button',{name:'Keep editing'}).click();
  await expect(page.getByLabel('Rule name')).toHaveValue('Discard this alert draft');
  await button(page,'Create rule').click();
  await confirm.getByRole('button',{name:'Discard changes'}).click();
  await expect(page.getByLabel('Rule name')).toHaveValue('');
  await expect(page.getByLabel('Action',{exact:true})).toHaveValue('REPORT');
  await page.getByLabel('Rule name').fill('Discard another report draft');
  await button(page,'Create rule').click();
  await confirm.getByRole('button',{name:'Discard changes'}).click();
  await expect(page.getByLabel('Rule name')).toHaveValue('');
  expect(requests(state,'/rules','POST')).toHaveLength(0);
});

test('an unavailable action is not exposed through shortcuts or a direct alert builder URL',async({page})=>{
  await mockApi(page);
  await page.route('**/api/rulesets-v2/schema',route=>route.fulfill({json:{success:true,data:{...schema,actions:['REPORT']}}}));
  await page.goto('/rule-sets');
  await expect(page.getByRole('button',{name:'Create report rule'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Create task rule'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Create alert rule'})).toHaveCount(0);
  await page.goto('/rule-sets?mode=new&action=send-alert');
  await expect(page.getByRole('heading',{name:'Rule access unavailable'})).toBeVisible();
  await expect(button(page,'Save draft')).toHaveCount(0);
});

test('builder summary, section navigation and metric source filters stay in one form',async({page})=>{
  await mockApi(page);
  await page.goto('/rule-sets?mode=new');
  const summary=page.getByRole('region',{name:'Current rule configuration'});
  await page.getByLabel('Rule name').fill('Inventory report');
  await page.getByRole('combobox',{name:'Sellers',exact:true}).fill('Delhi');
  await page.getByRole('option',{name:/Delhi Retail/}).click();
  await page.getByRole('combobox',{name:'Sellers',exact:true}).press('Escape');
  const nav=page.getByRole('navigation',{name:'Jump to builder section'});
  await nav.getByRole('button',{name:'Conditions',exact:true}).click();
  await expect(page.getByLabel('Condition field')).toBeVisible();
  await page.getByText('Browse metrics (3)',{exact:true}).click();
  const catalog=page.getByRole('region',{name:'Available rule metrics'});
  await page.getByLabel('Metric source',{exact:true}).selectOption('ACCOUNTING_PRICING');
  await expect(catalog.getByRole('button',{name:'Use Recorded stock from Amazon catalog'})).toHaveCount(0);
  await page.getByRole('button',{name:'Clear metric filters'}).click();
  await page.getByRole('searchbox',{name:'Search metrics'}).fill('stock');
  await catalog.getByRole('button',{name:'Use Recorded stock from Amazon catalog'}).click();
  await page.getByLabel('Condition value').fill('0');
  await expect(summary).toContainText('1 of 1 fields chosen');
  await expect(summary).toContainText('Ready for preview');
  await expect(page.getByRole('region',{name:'Rule directory'})).toBeVisible();
  await expect(page.getByRole('form',{name:'Create rule'})).toBeVisible();
});

test('saved rule clearly separates published version and trigger approval',async({page})=>{
  const state=await mockApi(page);
  await page.goto('/rule-sets?rule=rule-1');
  const publication=page.locator('[aria-label="Publication status"]');
  await expect(publication).toContainText('Uses published v1');
  const automation=page.getByRole('region',{name:'Automatic runs'});
  await expect(automation).toContainText('Not configured');
  state.binding={enabled:true,version:1,generation:1,config:{kind:'POST_SYNC'}};
  await automation.getByRole('button',{name:'Refresh automatic runs'}).click();
  await expect(automation).toContainText('Trigger approved');
  await expect(automation.getByRole('button',{name:'Stop trigger'})).toBeVisible();
});

test('completed run exports server-authorized matched results and clears access on denial',async({page})=>{
  const state=await mockApi(page);
  await page.goto('/rule-sets?rule=rule-1');
  await page.getByRole('button',{name:'View results',exact:true}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Export matched CSV'}).click()]);
  expect(download.suggestedFilename()).toBe('ruleset-run-1-matched.csv');
  expect(requests(state,'/runs/run-1/export','GET').at(-1).query.selection).toBe('MATCHED');
  state.deny=true;
  await page.getByRole('button',{name:'Export all evaluated CSV'}).click();
  await expect(page.getByRole('heading',{name:'Rule access unavailable'})).toBeVisible();
});

test('full preview sends an explicit read-only coverage option and displays complete counts',async({page})=>{
  const state=await mockApi(page);
  state.previewCounts={previewCoverage:'full',previewMayBePartial:false,previewLimit:50000,sampleLimit:100,
    evaluated:601,matched:601,unmatched:0,unknown:0};
  await page.goto('/rule-sets?rule=rule-1');
  await page.getByRole('button',{name:'Full preview',exact:true}).click();
  await expect(page.getByText(/Complete candidate evaluation/)).toBeVisible();
  expect(requests(state,'/preview','POST').at(-1).query.coverage).toBe('full');
  expect(requests(state,'/runs','POST')).toHaveLength(0);
});

test('automation overview stays in the unified workspace and opens the authorized rule',async({page})=>{
  const state=await mockApi(page);
  await page.goto('/rule-sets');
  await page.getByRole('button',{name:'Automation overview',exact:true}).click();
  const overview=page.getByRole('region',{name:'Automation overview',exact:true});
  await expect(overview).toContainText('Approval required');
  await overview.getByText('Failure details',{exact:true}).click();
  await expect(overview.getByText(/50,000 candidate-row/)).toBeVisible();
  await expect(page.getByRole('region',{name:'Rule directory',exact:true})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Ruleset inventory summary'})).toHaveCount(0);
  await overview.getByRole('button',{name:/Needs attention/}).click();
  await expect.poll(()=>requests(state,'/operations','GET').at(-1).query.state).toBe('ATTENTION');
  await overview.getByRole('button',{name:fixtureName,exact:true}).click();
  await expect(page.getByRole('heading',{name:fixtureName,exact:true})).toBeVisible();
});

test('automation control center searches, pauses, activates and stops only the reviewed generation',async({page})=>{
  const state=await mockApi(page);
  state.binding={enabled:true,generation:3,version:1,config:{kind:'SCHEDULE',frequency:'DAILY',localTime:'10:00'}};
  await page.goto('/rule-sets?view=operations');
  const overview=page.getByRole('region',{name:'Automation overview',exact:true});
  await expect(overview.getByRole('heading',{name:'Automation Control Center'})).toBeVisible();
  await expect(overview.getByText('Runs until stopped',{exact:false})).toBeVisible();
  await overview.getByLabel('Search automation rules').fill('not-a-match');
  await overview.getByRole('button',{name:'Search',exact:true}).click();
  await expect(overview.getByText('No rules match this overview filter.')).toBeVisible();
  expect(requests(state,'/operations','GET').at(-1).query.search).toBe('not-a-match');
  await overview.getByRole('button',{name:'Clear filters'}).click();
  await overview.locator('summary[aria-label="More actions for '+fixtureName+'"]').click();
  await overview.getByRole('button',{name:'Pause rule',exact:true}).click();
  const pause=overview.getByRole('group',{name:'Pause rule confirmation'});
  await expect(pause).toBeVisible();expect(requests(state,'/pause','POST')).toHaveLength(0);
  await pause.getByRole('button',{name:'Confirm pause rule'}).click();
  await expect(overview.getByText('Rule paused. Automatic runs need fresh approval after reactivation.')).toBeVisible();
  expect(requests(state,'/pause','POST').at(-1).body.expectedRevision).toBe(3);
  await overview.locator('summary[aria-label="More actions for '+fixtureName+'"]').click();
  await overview.getByRole('button',{name:'Activate rule',exact:true}).click();
  await overview.getByRole('button',{name:'Confirm activate rule'}).click();
  await expect(overview.getByText('Rule activated. Review and approve its automatic trigger separately.')).toBeVisible();
  expect(requests(state,'/activate','POST').at(-1).body.expectedRevision).toBe(4);
  expect(requests(state,'/trigger','PUT')).toHaveLength(0);
  await overview.locator('summary[aria-label="More actions for '+fixtureName+'"]').click();
  await overview.getByRole('button',{name:'Stop trigger',exact:true}).click();
  const stop=overview.getByRole('group',{name:'Stop trigger confirmation'});
  expect(requests(state,'/trigger/stop','POST')).toHaveLength(0);
  await stop.getByRole('button',{name:'Confirm stop trigger'}).click();
  await expect(overview.getByText('Automatic runs stopped. Manual execution remains available for an active rule.')).toBeVisible();
  expect(requests(state,'/trigger/stop','POST').at(-1).body).toEqual({expectedGeneration:3});
  await expect(overview.getByRole('button',{name:'Stop trigger',exact:true})).toHaveCount(0);
  expect(requests(state,'/runs','POST')).toHaveLength(0);
  await overview.getByRole('button',{name:'Inspect latest run',exact:true}).click();
  await expect.poll(()=>new URL(page.url()).searchParams.get('run')).toBe(run.id);
  await expect.poll(()=>requests(state,'/runs/'+run.id,'GET').length).toBeGreaterThan(0);
});

test('automation control center fails closed when management permission is unavailable',async({page})=>{
  const state=await mockApi(page,{manager:false});
  await page.goto('/rule-sets?view=operations');
  await expect(page.getByText('Rule management access is required for the automation overview.')).toBeVisible();
  expect(requests(state,'/operations','GET')).toHaveLength(0);
});

test('older automation API response remains readable without guessed totals or mutation controls',async({page})=>{
  const state=await mockApi(page);
  await page.route('**/api/rulesets-v2/operations?*',route=>route.fulfill({json:{success:true,data:{
    dispatchEnabled:true,summary:{total:1,approved:1,attention:0,manual:0,stopped:0},
    rules:[{id:initialRule.id,name:fixtureName,ruleState:'ACTIVE',source:'AMAZON_CATALOG',version:1,
      automationState:'APPROVED',triggerKind:'SCHEDULE',lastRunStatus:'SUCCEEDED',lastRunId:run.id,lastMatched:3}],
    pagination:{page:1,limit:25,total:1}
  }}}));
  await page.goto('/rule-sets?view=operations');
  const overview=page.getByRole('region',{name:'Automation overview',exact:true});
  await expect(overview.getByRole('alert')).toContainText('Automation API update required');
  await expect(overview.getByRole('button',{name:fixtureName,exact:true})).toBeVisible();
  await expect(overview.getByRole('button',{name:'Manage trigger',exact:true})).toBeVisible();
  await expect(overview.getByRole('button',{name:'Pause rule',exact:true})).toHaveCount(0);
  await expect(overview.getByRole('button',{name:'Stop trigger',exact:true})).toHaveCount(0);
  await expect(overview.getByLabel('Search automation rules')).toBeDisabled();
  await expect(overview.getByText('Runs until stopped',{exact:true})).toHaveCount(0);
  await expect(overview.getByText('Unavailable',{exact:true})).toHaveCount(0);
  expect(requests(state,'/pause','POST')).toHaveLength(0);
  expect(requests(state,'/trigger/stop','POST')).toHaveLength(0);
});

test('RS19 combined source builder preserves both criteria in one read-only preview',async({page})=>{
  const state=await mockApi(page);
  const combined={key:'CATALOG_GMS',label:'Catalog + GMS sales',temporal:'window',marketplace:'amazon.in',
    componentSources:['AMAZON_CATALOG','GMS_SALES'],actions:['REPORT'],
    fields:{stock:{type:'number',label:'Catalog: Recorded stock'},gmsOrderedUnits:{type:'number',label:'GMS sales: Ordered units'}}};
  await page.route('**/api/rulesets-v2/schema',route=>route.fulfill({json:{success:true,data:{...schema,sources:[...schema.sources,combined]}}}));
  state.previewCounts={sample:[{...product,gmsOrderedUnits:12}]};
  await page.goto('/rule-sets?mode=new');
  await page.getByLabel('Rule name').fill('Stock and demand report');
  await page.getByLabel('Data source',{exact:true}).selectOption(combined.key);
  await expect(page.getByText(/Combined data:/)).toBeVisible();
  await expect(page.getByLabel('Action',{exact:true}).locator('option')).toHaveCount(1);
  await expect(page.getByLabel('Action',{exact:true})).toHaveValue('REPORT');
  const sellers=page.getByRole('combobox',{name:'Sellers',exact:true});
  await sellers.fill('Delhi');
  await page.getByRole('option',{name:/Delhi Retail/}).click();
  await sellers.press('Escape');
  await page.getByLabel('Reporting window (days)').fill('7');
  await page.getByLabel('Condition field').selectOption('stock');
  await page.getByLabel('Condition value').fill('0');
  await button(page,'Add condition').click();
  await page.getByLabel('Condition field').nth(1).selectOption('gmsOrderedUnits');
  await page.getByLabel('Condition value').nth(1).fill('12');
  await button(page,'Preview matches').click();
  const preview=page.getByRole('region',{name:'Preview results'});
  await expect(preview.getByText(/Catalog: Recorded stock/)).toBeVisible();
  await expect(preview.getByText(/GMS sales: Ordered units/)).toBeVisible();
  const request=requests(state,'/preview','POST').at(-1);
  expect(request.body).toMatchObject({source:'CATALOG_GMS',action:'REPORT',sellerIds:['seller-1'],window:{days:7},
    condition:{mode:'ALL',children:[{field:'stock',operator:'eq',value:0},{field:'gmsOrderedUnits',operator:'eq',value:12}]}});
  expect(requests(state,'/rules','POST')).toHaveLength(0);
});

test('RS19.2 combined task builder uses current ownership and source-filtered templates',async({page})=>{
  const state=await mockApi(page);
  const combined={key:'CATALOG_GMS',label:'Catalog + GMS sales',temporal:'window',marketplace:'amazon.in',
    componentSources:['AMAZON_CATALOG','GMS_SALES'],actions:['REPORT','CREATE_TASK'],taskProfiles:['MANAGEMENT_REQUEST'],
    fields:{stock:{type:'number',label:'Catalog: Recorded stock'},gmsOrderedUnits:{type:'number',label:'GMS sales: Ordered units'}}};
  await page.route('**/api/rulesets-v2/schema',route=>route.fulfill({json:{success:true,data:{...schema,sources:[...schema.sources,combined]}}}));
  state.previewCounts={sample:[{...product,gmsOrderedUnits:12}]};
  await page.goto('/rule-sets?mode=new&action=create-tasks');
  await page.getByLabel('Rule name').fill('Stock and sales task');
  await expect(page.getByLabel('Action',{exact:true})).toHaveValue('CREATE_TASK');
  await page.getByLabel('Data source',{exact:true}).selectOption(combined.key);
  await expect(page.getByLabel('Action',{exact:true}).locator('option')).toHaveCount(2);
  await expect(page.getByLabel('Seller scope')).toHaveValue('ALL_ASSIGNED');
  await page.getByLabel('Reporting window (days)').fill('7');
  await page.getByLabel('Condition field').selectOption('stock');
  await page.getByLabel('Condition value').fill('0');
  await button(page,'Add condition').click();
  await page.getByLabel('Condition field').nth(1).selectOption('gmsOrderedUnits');
  await page.getByLabel('Condition value').nth(1).fill('12');
  await button(page,'Choose task template').click();
  await page.getByRole('radio',{name:'Restock check (version 2)'}).click();
  await expect.poll(()=>requests(state,'/options/templates','GET').at(-1)?.query.source).toBe('CATALOG_GMS');
  await button(page,'Preview matches').click();
  const assignments=page.getByRole('region',{name:'Task assignments'});
  await expect(assignments).toContainText('Asha Patel');
  await expect(assignments).toContainText('Mira Shah');
  expect(requests(state,'/rules','POST')).toHaveLength(0);
  await button(page,'Save draft').click();
  await expect(page.getByRole('heading',{name:'Stock and sales task'})).toBeVisible();
  const saved=requests(state,'/rules','POST').at(-1).body.config;
  expect(saved).toMatchObject({source:'CATALOG_GMS',action:'CREATE_TASK',sellerScope:'ALL_ASSIGNED',
    window:{days:7},task:{templateVersionId:'template-v2'},condition:{mode:'ALL',children:[
      {field:'stock',operator:'eq',value:0},{field:'gmsOrderedUnits',operator:'eq',value:12}]}});
  expect(saved).not.toHaveProperty('sellerIds');
  expect(requests(state,'/preview','POST').at(-1).body).toEqual(saved);
});

test('RS19.3 triple-source rules preview and save approved metric comparisons',async({page})=>{
  const state=await mockApi(page);
  const combined={key:'CATALOG_GMS_ADS',label:'Catalog + GMS sales + Amazon Ads',temporal:'window',marketplace:'amazon.in',
    componentSources:['AMAZON_CATALOG','GMS_SALES','AMAZON_ADS'],actions:['REPORT','CREATE_TASK'],taskProfiles:['MANAGEMENT_REQUEST'],
    fields:{stock:{type:'number',label:'Catalog: Recorded stock'},
      gmsOrderedUnits:{type:'number',label:'GMS: Ordered units',compareWith:['gmsOrderedUnitsPrevious']},
      gmsOrderedUnitsPrevious:{type:'number',label:'GMS: Previous ordered units',compareWith:['gmsOrderedUnits']},
      adsSpend:{type:'number',label:'Ads: Spend'}}};
  await page.route('**/api/rulesets-v2/schema',route=>route.fulfill({json:{success:true,data:{...schema,sources:[...schema.sources,combined],operators:{...schema.operators,number:[...new Set([...schema.operators.number,'gt'])]}}}}));
  state.previewCounts={sample:[{...product,gmsOrderedUnits:12,gmsOrderedUnitsPrevious:4,adsSpend:150}]};
  await page.goto('/rule-sets?mode=new');
  await page.getByLabel('Rule name').fill('Stock, sales trend and ads report');
  await page.getByLabel('Data source',{exact:true}).selectOption(combined.key);
  const sellers=page.getByRole('combobox',{name:'Sellers',exact:true});
  await sellers.fill('Delhi');
  await page.getByRole('option',{name:/Delhi Retail/}).click();
  await sellers.press('Escape');
  await page.getByLabel('Condition field').selectOption('stock');
  await page.getByLabel('Condition value').fill('0');
  await button(page,'Add condition').click();
  const second=page.getByRole('group',{name:'Condition 2',exact:true});
  await second.getByLabel('Condition field').selectOption('gmsOrderedUnits');
  await second.getByLabel('Comparison',{exact:true}).selectOption('gt');
  await second.getByLabel('Compare with',{exact:true}).selectOption('FIELD');
  await expect(second.getByLabel('Comparison metric').locator('option')).toHaveCount(2);
  await second.getByLabel('Comparison metric').selectOption('gmsOrderedUnitsPrevious');
  await button(page,'Add condition').click();
  const third=page.getByRole('group',{name:'Condition 3',exact:true});
  await third.getByLabel('Condition field').selectOption('adsSpend');
  await third.getByLabel('Comparison',{exact:true}).selectOption('gt');
  await third.getByLabel('Condition value').fill('100');
  await button(page,'Preview matches').click();
  const preview=page.getByRole('region',{name:'Preview results'});
  await expect(preview.getByText(/GMS: Previous ordered units/)).toBeVisible();
  await expect(preview.getByText(/Ads: Spend/)).toBeVisible();
  const body=requests(state,'/preview','POST').at(-1).body;
  expect(body).toMatchObject({source:combined.key,action:'REPORT',sellerIds:['seller-1'],window:{days:7},
    condition:{mode:'ALL',children:[{field:'stock',operator:'eq',value:0},
      {field:'gmsOrderedUnits',operator:'gt',valueField:'gmsOrderedUnitsPrevious'},{field:'adsSpend',operator:'gt',value:100}]}});
  expect(body.condition.children[1]).not.toHaveProperty('value');
  await button(page,'Save draft').click();
  await expect(page.getByRole('heading',{name:'Stock, sales trend and ads report'})).toBeVisible();
  expect(requests(state,'/rules','POST').at(-1).body.config).toEqual(body);
});

test('RS20 all-seller authoring removes seller selection and saves only dynamic scope',async({page})=>{
 const state=await mockApi(page);
 await page.route('**/api/rulesets-v2/schema',route=>route.fulfill({json:{success:true,data:{...schema,taskAction:{sellerScopes:['ALL_ASSIGNED']}}}}));
 await page.goto('/rule-sets?mode=new&action=create-tasks');
 await expect(page.getByLabel('Action',{exact:true})).toHaveValue('CREATE_TASK');
 await expect(page.getByText('All assigned sellers',{exact:true})).toBeVisible();
 await expect(page.getByLabel('Seller scope',{exact:true})).toHaveCount(0);
 await expect(page.getByRole('combobox',{name:'Sellers',exact:true})).toHaveCount(0);
 await page.getByLabel('Rule name').fill('Entire seller portfolio');
 await page.getByLabel('Condition field').selectOption('stock');
 await page.getByLabel('Condition value').fill('0');
 await page.getByRole('button',{name:'Choose task template'}).click();
 await page.getByRole('radio',{name:'Restock check (version 2)'}).click();
 await expect.poll(()=>requests(state,'/options/templates','GET').some(c=>c.query.scope==='ALL_ASSIGNED')).toBe(true);
 await page.getByRole('button',{name:'Preview matches'}).click();
 await expect(page.getByRole('region',{name:'Preview results'})).toBeVisible();
 await page.getByRole('button',{name:'Save draft'}).click();
 await expect(page.getByRole('heading',{name:'Entire seller portfolio'})).toBeVisible();
 const saved=requests(state,'/rules','POST').at(-1).body.config;
 expect(saved.sellerScope).toBe('ALL_ASSIGNED');expect(saved).not.toHaveProperty('sellerIds');
 expect(requests(state,'/preview','POST').at(-1).body).toEqual(saved);
});

test('RS21 alert editor has no seller or recipient picker and saves severity, threshold and cooldown',async({page})=>{
  const state=await mockApi(page);
  const source={key:'CATALOG_GMS',label:'Catalog + GMS sales',temporal:'window',
    componentSources:['AMAZON_CATALOG','GMS_SALES'],actions:['REPORT','CREATE_TASK','SEND_ALERT'],
    fields:{stock:{type:'number',label:'Catalog: Stock'},gmsOrderedUnits:{type:'number',label:'GMS ordered units'}}};
  const advanced={...schema,sources:[...schema.sources,source],alertAction:{...schema.alertAction,
    sellerScopes:['ALL_ASSIGNED'],policy:{severities:['INFO','WARNING','CRITICAL'],minimumMatches:[1,50000],cooldownMinutes:[0,10080]}}};
  await page.route('**/api/rulesets-v2/schema',route=>route.fulfill({json:{success:true,data:advanced}}));
  state.previewCounts={alertScope:{sellerCount:6},taskRouting:undefined};
  await page.goto('/rule-sets?mode=new');
  await page.getByLabel('Rule name').fill('Portfolio demand alerts');
  await page.getByLabel('Action',{exact:true}).selectOption('SEND_ALERT');
  await page.getByLabel('Data source',{exact:true}).selectOption(source.key);
  await expect(page.getByText('All assigned sellers',{exact:true})).toBeVisible();
  await expect(page.getByRole('combobox',{name:'Sellers',exact:true})).toHaveCount(0);
  await page.getByLabel('Condition field').selectOption('stock');
  await page.getByLabel('Condition value').fill('0');
  await page.getByLabel('Alert severity').selectOption('CRITICAL');
  await page.getByLabel('Minimum matching products').fill('3');
  await page.getByLabel('Notification cooldown (minutes)').fill('120');
  await button(page,'Preview matches').click();
  await expect(page.getByText('Current alert scope: 6 active sellers.')).toBeVisible();
  await expect(page.getByText(/Preview never sends an alert/)).toBeVisible();
  await button(page,'Save draft').click();
  await expect(page.getByRole('heading',{name:'Portfolio demand alerts'})).toBeVisible();
  const saved=requests(state,'/rules','POST').at(-1).body.config;
  expect(saved).toMatchObject({source:source.key,sellerScope:'ALL_ASSIGNED',action:'SEND_ALERT',
    alert:{severity:'CRITICAL',minimumMatches:3,cooldownMinutes:120}});
  expect(saved).not.toHaveProperty('sellerIds');expect(saved).not.toHaveProperty('task');
  expect(requests(state,'/preview','POST').at(-1).body).toEqual(saved);
});

test('RS21 Notification Center shows unread alerts before opening and links to exact authorized work',async({page})=>{
 await mockApi(page);
 await page.route('**/api/notifications/unread-count',route=>route.fulfill({json:{success:true,unreadCount:2}}));
 await page.route('**/api/notifications?*',route=>route.fulfill({json:{success:true,unreadCount:2,pagination:{page:1,limit:30,total:2,pages:1},data:[
  {Id:'run-1',Type:'RULESET_CRITICAL',ReferenceModel:'RulesetV2',ReferenceId:'rule-1',Message:'A Rulesets alert reached its configured match threshold.',IsRead:0,CreatedAt:'2026-12-02T05:00:00Z'},
  {Id:'task-alert-1',Type:'RULESET_TASK_ASSIGNED',ReferenceModel:'RulesetTaskV2',ReferenceId:'run-2',Message:'New automated work has been assigned.',IsRead:0,CreatedAt:'2026-12-02T05:00:00Z'}
 ]}}));
 await page.goto('/rule-sets');
 const bell=page.getByRole('button',{name:'Notifications, 2 unread',exact:true});
 await expect(bell).toBeVisible();
 await bell.click();
 await expect(page.getByText('Critical ruleset alert',{exact:true})).toBeVisible();
 await expect(page.getByRole('link',{name:'Open run results'})).toHaveAttribute('href','/rule-sets?rule=rule-1&run=run-1');
 await expect(page.getByRole('link',{name:'Open My Day',exact:true})).toHaveAttribute('href','/tasks/my-day');
 await expect(page.getByRole('button',{name:'Refresh notifications'})).toBeVisible();
});

test('RS22 issue overview opens filtered history and only queues the same eligible occurrence',async({page})=>{
  const state=await mockApi(page);
  state.binding={enabled:true,generation:2,version:1,config:{kind:'POST_SYNC'}};
  state.rs22={id:'11111111-2222-4333-8444-555555555555',generation:2,status:'PENDING',attempts:1,
    atUtc:run.createdAtUtc,availableAtUtc:'2026-12-02T05:05:00Z',failureCode:'RULES_TEMPORARILY_UNAVAILABLE',runId:null,retryEligible:true};
  await page.goto('/rule-sets?view=operations');
  const overview=page.getByRole('region',{name:'Automation overview'});
  await overview.getByRole('combobox',{name:'Automation status'}).selectOption('ISSUES');
  await expect.poll(()=>state.calls.some(call=>call.path.endsWith('/operations')&&call.query.state==='ISSUES')).toBe(true);
  await overview.getByText('Automatic execution issue',{exact:true}).click();
  await button(page,'Inspect automatic history').click();
  await expect(page).toHaveURL(/section=automation-issues/);
  const history=page.getByRole('region',{name:'Automatic run history'});
  await expect(history.getByLabel('Occurrence status')).toHaveValue('ATTENTION');
  await expect.poll(()=>requests(state,'/trigger/occurrences','GET').some(call=>call.query.state==='ATTENTION')).toBe(true);
  await expect(history.getByText('Retry pending',{exact:true})).toBeVisible();
  await expect(history.getByRole('button',{name:'Retry now',exact:true})).toHaveCount(1);
  await history.getByRole('button',{name:'Retry now',exact:true}).click();
  await expect(history.getByRole('group',{name:'Confirm occurrence retry'})).toBeVisible();
  expect(requests(state,'/retry','POST')).toHaveLength(0);
  await button(page,'Confirm retry').click();
  await expect(history.getByText('Original occurrence queued for the next available worker. No extra attempt or task was created.')).toBeVisible();
  await expect(history.getByRole('button',{name:'Retry now',exact:true})).toHaveCount(0);
  const writes=requests(state,'/retry','POST');
  expect(writes).toHaveLength(1);
  expect(writes[0].path).toContain('/trigger/occurrences/11111111-2222-4333-8444-555555555555/retry');
  expect(writes[0].body).toEqual({expectedGeneration:2,expectedAttempts:1});
  expect(requests(state,'/runs','POST')).toHaveLength(0);
});

test('RS22 terminal product failure records an immutable review without starting a run',async({page})=>{
  const state=await mockApi(page);
  state.binding={enabled:true,generation:2,version:1,config:{kind:'POST_SYNC'}};
  state.rs22={id:'11111111-2222-4333-8444-555555555555',generation:2,status:'FAILED',attempts:6,
    atUtc:run.createdAtUtc,failureCode:'RULES_DISPATCH_EXHAUSTED',runId:null,retryEligible:false,escalationStatus:'DELIVERED'};
  await page.goto('/rule-sets?rule=rule-1&section=automation-issues');
  const history=page.getByRole('region',{name:'Automatic run history'});
  const row=history.getByRole('row').filter({hasText:'Escalation: DELIVERED'});
  await expect(row).toHaveCount(1);
  await row.first().getByRole('button',{name:'Record review',exact:true}).click();
  const confirmation=history.getByRole('group',{name:'Confirm failure review'});
  await confirmation.getByLabel('Review reason').fill('Corrected owner mapping and reviewed failure');
  await confirmation.getByRole('button',{name:'Confirm review',exact:true}).click();
  await expect(history.getByText('Manager review recorded. The original execution outcome is unchanged.')).toBeVisible();
  await expect(history.getByText('Failure action history',{exact:true})).toBeVisible();
  expect(requests(state,'/review','POST')).toHaveLength(1);
  expect(requests(state,'/runs','POST')).toHaveLength(0);
});

test('RS23 performance dashboard changes period and engine, uses exact history, and clears data on revocation',async({page})=>{
  const state=await mockApi(page);
  await page.goto('/rule-sets?view=monitoring');
  const dashboard=page.getByRole('region',{name:'Automation performance dashboard'});
  await expect(dashboard.getByRole('heading',{name:'Automation performance dashboard'})).toBeVisible();
  const breakdown=dashboard.getByRole('region',{name:'Automation monitoring breakdown'});
  await expect(breakdown.getByText(fixtureName,{exact:true})).toBeVisible();
  await expect(dashboard.getByRole('region',{name:'Daily automation execution trend'})).toBeVisible();
  await dashboard.getByLabel('Monitoring period').selectOption('30');
  await expect.poll(()=>state.calls.some(c=>c.path.endsWith('/operations/monitoring')&&c.query.days==='30')).toBe(true);
  await button(dashboard,'Seller performance').click();
  await expect(breakdown.getByText('Product seller fixture',{exact:true})).toBeVisible();
  await button(dashboard,'Recurring workflows').click();
  await expect(breakdown.getByText('Native seller fixture',{exact:true})).toBeVisible();
  await expect(breakdown.getByText('Product seller fixture',{exact:true})).toHaveCount(0);
  await button(dashboard,'Employee / supervisor workload').click();
  await expect(breakdown.getByText('Asha Patel',{exact:true})).toBeVisible();
  await button(dashboard,'Product rules').click();
  await button(dashboard,'Execution history').click();
  await expect(breakdown.getByText('PARTIAL',{exact:true})).toBeVisible();
  await button(breakdown,'Open history').click();
  await expect(page).toHaveURL(/rule=rule-1.*run=run-1/);
  await page.goto('/rule-sets?view=monitoring');
  await expect(breakdown.getByText(fixtureName,{exact:true})).toBeVisible();
  state.deny=true;
  await button(dashboard,'Refresh dashboard').click();
  await expect(page.getByRole('heading',{name:'Rule access unavailable'})).toBeVisible();
  await expect(page.getByText(fixtureName,{exact:true})).toHaveCount(0);
  expect(state.calls.filter(c=>c.path.endsWith('/operations/monitoring')).every(c=>c.method==='GET')).toBe(true);
});

test('RS23 read-only actor cannot load monitoring even through a direct URL',async({page})=>{
  const state=await mockApi(page,{manager:false});
  await page.goto('/rule-sets?view=monitoring');
  await expect(page.getByText('Rule management access is required for monitoring.',{exact:true})).toBeVisible();
  expect(state.calls.some(c=>c.path.endsWith('/operations/monitoring'))).toBe(false);
});
