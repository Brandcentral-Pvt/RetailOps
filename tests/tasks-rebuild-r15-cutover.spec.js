import {test,expect} from '@playwright/test';
const user={Id:'worker',_id:'worker',firstName:'Brand',lastName:'Manager',role:{name:'brand_manager'},permissions:['tasks_view','tasks_execute']};
async function mock(page){
 const state={denied:false,calls:[]};
 await page.addInitScript(u=>{localStorage.setItem('authToken','r15-browser-contract');localStorage.setItem('user',JSON.stringify(u));localStorage.setItem('retailops_onboarding_complete','true');sessionStorage.setItem('landing.myday','1');},user);
 await page.route('**/socket.io/**',r=>r.abort());
 await page.route('**/api/**',route=>{
  const p=new URL(route.request().url()).pathname;state.calls.push(p);
  const send=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify({success:status<400,data,error:status===403?'Permission revoked':undefined})});
  if(p==='/api/auth/me')return send(user);
  if(p==='/api/pems/r15/cutover/status')return send({mode:'ARCHIVED',epoch:2,installed:true});
  if(p==='/api/pems/r14/operations/status')return send({enabled:true,legacyMode:'ARCHIVED',canManage:false,canReview:false});
  if(p==='/api/pems/r14/operations/overview')return send({mode:'employee',asOfUtc:'2026-12-03T12:00:00Z',runtime:{mode:'OPEN',epoch:0},profiles:[],counts:{total:0,openCount:0,awaitingReview:0,approved:0,overdue:0,routingRequired:0},rows:[],pagination:{total:0},actions:[],actionCounts:{total:0,overdue:0,unowned:0},actionPagination:{total:0},verification:[],semantics:{}});
  if(p==='/api/pems/r15/cutover/archive')return state.denied?send(null,403):send({state:{mode:'ARCHIVED'},rows:[{id:'old1',title:'Retained history',generation:'EXISTING',status:'APPROVED',evidenceCount:1,reviewCount:1}],pagination:{total:1},evidence:[{id:'file1',fileName:'Historical receipt',mimeType:'text/plain',fileSize:20}],reviews:[{id:'review1',reviewerId:'reviewer',decision:'APPROVED',createdAt:'2026-12-03T10:00:00Z'}],readOnly:true});
  if(p.endsWith('/status'))return send({enabled:false});return send([]);
 });
 return state;
}
test('archived My Day does not mount legacy employee editor and historical link retains identity',async({page})=>{
 const s=await mock(page);await page.goto('/tasks/my-day?task=old1&taskSystem=existing');
 await expect(page.getByText('Legacy workflows archived',{exact:true})).toBeVisible();
 expect(s.calls.some(p=>p.includes('/replacement/employee/'))).toBe(false);
 await page.getByRole('link',{name:'Open historical archive'}).click();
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
