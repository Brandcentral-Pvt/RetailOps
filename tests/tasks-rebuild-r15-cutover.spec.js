import {test,expect} from '@playwright/test';
const user={Id:'worker',_id:'worker',firstName:'Brand',lastName:'Manager',role:{name:'brand_manager'},permissions:['tasks_view','tasks_execute']};
async function mock(page,actor=user){
 const state={denied:false,calls:[],requests:[],identityError:null,hold:null};
 await page.addInitScript(u=>{localStorage.setItem('authToken','r15-browser-contract');localStorage.setItem('user',JSON.stringify(u));localStorage.setItem('retailops_onboarding_complete','true');sessionStorage.setItem('landing.myday','1');},actor);
 await page.route('**/socket.io/**',r=>r.abort());
 await page.route('**/api/**',route=>{
  const url=new URL(route.request().url()),p=url.pathname;state.calls.push(p);state.requests.push({path:p,query:Object.fromEntries(url.searchParams),method:route.request().method()});
  const send=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify({success:status<400,data,error:status===403?'Permission revoked':undefined})});
  if(p==='/api/auth/me')return send(actor);
  if(p==='/api/pems/r15/cutover/status')return send({mode:'ARCHIVED',epoch:2,installed:true});
  if(p==='/api/tasks-workspace/r14/operations/status')return send({enabled:true,legacyMode:'ARCHIVED',canManage:false,canReview:false});
  if(p==='/api/tasks-workspace/r14/operations/overview')return send({mode:'employee',asOfUtc:'2026-12-03T12:00:00Z',runtime:{mode:'OPEN',epoch:0},profiles:[],counts:{total:0,openCount:0,awaitingReview:0,approved:0,overdue:0,routingRequired:0},rows:[],pagination:{total:0},actions:[],actionCounts:{total:0,overdue:0,unowned:0},actionPagination:{total:0},verification:[],semantics:{}});
  if(p==='/api/tasks-workspace/core/templates/legacy')return state.identityError?send(null,state.identityError):send({id:'legacy',isCanonical:false,canonicalProfileKey:'MANAGEMENT_REQUEST',latestCanonicalVersionId:'live-v3'});
  if(p==='/api/pems/r15/cutover/archive'){
   const id=url.searchParams.get('taskId'),search=url.searchParams.get('search');
   if(state.denied||id==='private')return send(null,403);
   const history=[{id:'old1',title:'Retained history',generation:'EXISTING',status:'APPROVED',evidenceCount:1,reviewCount:1},{id:'old2',title:'Second historical task',generation:'FOUNDATION',status:'REWORK',evidenceCount:1,reviewCount:1}];
   const records=history.filter(row=>id?row.id===id:!search||row.title.includes(search)||row.id===search);
   const result={state:{mode:'ARCHIVED'},rows:records,pagination:{total:records.length},evidence:id?[{id:'file1',fileName:id==='old1'?'Historical receipt':'Second receipt',mimeType:'text/plain',fileSize:20}]:[],reviews:id?[{id:'review1',reviewerId:'reviewer',decision:id==='old1'?'APPROVED':'REWORK',createdAt:'2026-12-03T10:00:00Z'}]:[],readOnly:true};
   if(state.hold&&state.hold.search===search)return state.hold.promise.then(()=>send(result)).catch(()=>{});
   return send(result);
  }
  if(p.endsWith('/status'))return send({enabled:false});return send([]);
 });
 return state;
}
test('archived My Day does not mount legacy employee editor and historical link retains identity',async({page})=>{
 const s=await mock(page);await page.goto('/tasks/my-day?task=old1&taskSystem=existing');
 await expect(page.getByTestId('historical-task-archive')).toBeVisible();
 expect(s.calls.some(p=>p.includes('/replacement/employee/'))).toBe(false);
 await expect(page).toHaveURL(/\/tasks\/archive\?task=old1/);
 await expect(page.getByText('Historical receipt',{exact:true})).toBeVisible();
 await expect(page.getByText('review1',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Edit',exact:true})).toHaveCount(0);
});
test('archive clears private evidence after refreshed access denial',async({page})=>{
 const s=await mock(page);await page.goto('/tasks/archive?task=old1');
 await expect(page.getByText('Historical receipt',{exact:true})).toBeVisible();
 s.denied=true;await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText('Historical data unavailable',{exact:true})).toBeVisible();
 await expect(page.getByText('Historical receipt',{exact:true})).toHaveCount(0);
});

const manager={...user,Id:'manager',_id:'manager',role:{name:'operational_manager'},permissions:['tasks_view','tasks_execute','tasks_manage','tasks_approve']};
const templateManager={...manager,permissions:['tasks_manage']};
const noRetiredExecution=state=>expect(state.requests.filter(r=>/^\/api\/pems\/(replacement|instances|my-day|dashboard|templates)(\/|$)/.test(r.path))).toEqual([]);
for(const [path,actor] of [
 ['/tasks/workspace?task=old2',user],
 ['/pems/tasks?instanceId=old2',manager],
 ['/pems/reviews?id=old2',manager],
 ['/tasks/dashboard?taskId=old2',manager],
 ['/tasks/analytics?task=old2',manager],
 ['/pems/analytics?task=old2',manager],
]){
 test('retired bookmark preserves exact historical identity: '+path,async({page})=>{
  const state=await mock(page,actor);await page.goto(path);
  await expect(page).toHaveURL(/\/tasks\/archive\?task=old2$/);
  await expect(page.getByText('Second receipt',{exact:true})).toBeVisible();
  await expect(page.getByText('Historical receipt',{exact:true})).toHaveCount(0);
  await expect(page.getByText('REWORK',{exact:true}).first()).toBeVisible();
  await expect(page.getByRole('button',{name:/^(Approve|Reject|Submit|Start|Download|Upload)$/i})).toHaveCount(0);
  expect(state.requests.find(r=>r.path.endsWith('/cutover/archive')).query).toEqual({taskId:'old2'});
  noRetiredExecution(state);
 });
}
test('direct review URL remains forbidden without review grant',async({page})=>{
 const state=await mock(page);await page.goto('/tasks/reviews');
 await expect(page).toHaveURL(/\/unauthorized$/);
 expect(state.calls.some(p=>p.includes('/operations/overview')||p.includes('/cutover/archive'))).toBe(false);
});
test('manager navigation exposes current destinations and no duplicate legacy destinations',async({page})=>{
 await mock(page,manager);await page.goto('/tasks/my-day');
 const nav=page.getByRole('navigation',{name:'Tasks sections'});
 await expect(nav.getByRole('link')).toHaveCount(7);
 for(const name of ['My Tasks','Task Templates','Operations Center','Review Queue','Task Reports','Schedules','History'])await expect(nav.getByRole('link',{name,exact:true})).toBeVisible();
 await expect(nav.getByRole('link',{name:'Tasks Workspace',exact:true})).toHaveCount(0);
});
test('template-only grant remains independent of operational access',async({page})=>{
 await mock(page,templateManager);await page.goto('/tasks');
 await expect(page).toHaveURL(/\/tasks\/templates$/);
 const nav=page.getByRole('navigation',{name:'Tasks sections'});
 await expect(nav.getByRole('link')).toHaveCount(1);
 await expect(nav.getByRole('link',{name:'Task Templates'})).toBeVisible();
 await page.goto('/tasks/operations');await expect(page).toHaveURL(/\/unauthorized$/);
});
test('pinned historical template bookmark never opens latest canonical version',async({page})=>{
 const state=await mock(page,manager);await page.goto('/pems/templates/legacy?version=old-v1#evidence');
 await expect(page).toHaveURL(/\/tasks\/templates\/legacy\?version=old-v1#evidence$/);
 await expect(page.getByText('Historical template is not part of the operational workspace')).toBeVisible();
 expect(state.requests.find(r=>r.path==='/api/tasks-workspace/core/templates/legacy').query).toEqual({versionId:'old-v1'});
 expect(state.calls.some(p=>p.includes('/versions/live-v3')||p.includes('/replacement/studio/'))).toBe(false);
 await page.getByRole('button',{name:'Historical archive'}).click();
 await expect(page.getByTestId('historical-task-archive')).toBeVisible();
});
test('unavailable template identity fails closed and retries exact version',async({page})=>{
 const state=await mock(page,manager);state.identityError=503;
 await page.goto('/tasks/templates/legacy?version=old-v1');
 await expect(page.getByText('This template could not be opened')).toBeVisible();
 state.identityError=null;
 await page.getByRole('button',{name:'Retry',exact:true}).click();
 await expect(page.getByText('Historical template is not part of the operational workspace')).toBeVisible();
 expect(state.requests.filter(r=>r.path==='/api/tasks-workspace/core/templates/legacy').map(r=>r.query)).toEqual([{versionId:'old-v1'},{versionId:'old-v1'}]);
});
test('archive verifies permission for original identity and never shows other evidence',async({page})=>{
 await mock(page,manager);await page.goto('/tasks/archive?task=private');
 await expect(page.getByText('Historical data unavailable',{exact:true})).toBeVisible();
 await expect(page.getByText('Historical receipt',{exact:true})).toHaveCount(0);
 await expect(page.getByText('Evidence metadata',{exact:true})).toHaveCount(0);
});
test('archive reconnect rechecks scope and clears revoked private history',async({page})=>{
 const state=await mock(page);await page.goto('/tasks/archive?task=old1');
 await expect(page.getByText('Historical receipt',{exact:true})).toBeVisible();
 state.denied=true;
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect(page.getByText('Historical data unavailable',{exact:true})).toBeVisible();
 await expect(page.getByText('Historical receipt',{exact:true})).toHaveCount(0);
 await expect(page.getByText('review1',{exact:true})).toHaveCount(0);
});
test('older archive search cannot overwrite newer scoped results',async({page})=>{
 const state=await mock(page,manager);await page.goto('/tasks/archive');
 await expect(page.getByText('Retained history',{exact:true})).toBeVisible();
 let release;state.hold={search:'Retained',promise:new Promise(resolve=>{release=resolve;})};
 const search=page.getByPlaceholder('Search title or exact ID');
 await search.fill('Retained');await search.press('Enter');
 await expect.poll(()=>state.requests.some(r=>r.query.search==='Retained')).toBe(true);
 await search.fill('Second');await search.press('Enter');
 await expect(page.getByText('Second historical task',{exact:true})).toBeVisible();
 release();
 await expect(page.getByText('Retained history',{exact:true})).toHaveCount(0);
 await expect(page.getByText('Second historical task',{exact:true})).toBeVisible();
});
test('historical task details and history navigation remain usable on mobile',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mock(page);await page.goto('/tasks/archive?task=old2');
 await expect(page.getByText('Second receipt',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'All historical records'})).toBeVisible();
 await page.getByRole('button',{name:'All historical records'}).click();
 await expect(page.getByText('Retained history',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2)).toBe(true);
});
