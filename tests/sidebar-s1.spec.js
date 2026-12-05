import {test,expect} from '@playwright/test';

const user=(permissions,role='brand_manager',scope='assigned')=>({Id:'s1-user',_id:'s1-user',firstName:'Navigation',lastName:'Fixture',role:{name:role},permissions,scope});
const menu=page=>page.locator('#sidebar');
const item=(page,name)=>menu(page).getByRole('menuitem',{name,exact:true});
async function setup(page,actor){
 const calls=[];
 await page.addInitScript(u=>{
  localStorage.setItem('authToken','sidebar-s1-test');
  localStorage.setItem('user',JSON.stringify(u));
  localStorage.setItem('retailops_onboarding_complete','true');
  sessionStorage.setItem('landing.myday','1');
 },actor);
 await page.route('**/socket.io/**',r=>r.abort());
 await page.route('**/api/**',route=>{
  const path=new URL(route.request().url()).pathname;
  calls.push(path);
  const send=data=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data})});
  if(path==='/api/auth/me')return send(actor);
  if(path.endsWith('/status'))return send({enabled:false});
  return send([]);
 });
 return calls;
}

test('role names cannot expose administration or scraping without effective grants',async({page})=>{
 const calls=await setup(page,user(['tasks_view','seller_view'],'operational_manager','global'));
 await page.goto('/tasks/my-day');
 await expect(item(page,'Tasks')).toBeVisible();
 await expect(item(page,'Sellers')).toBeVisible();
 await expect(item(page,'Tasks')).toHaveClass(/ant-menu-item-selected/);
 for(const label of ['Settings','Users','Roles & Permissions','ASIN Manager','Live Sync Tracker','Keyword Research','Dashboard']) await expect(item(page,label)).toHaveCount(0);
 await expect(menu(page).getByRole('button',{name:'Open your profile'})).toBeVisible();
 await page.goto('/live-data-inspector');
 await expect(page).toHaveURL(/\/unauthorized$/);
 await page.goto('/keyword-research');
 await expect(page).toHaveURL(/\/unauthorized$/);
 await page.goto('/settings');
 await expect(page).toHaveURL(/\/unauthorized$/);
 expect(calls.filter(p=>p==='/api/asins/stats')).toHaveLength(0);
});

test('Tasks is one sidebar entry and preserves role-specific destinations',async({page})=>{
 await setup(page,user(['tasks_view','tasks_approve'],'operations_manager','assigned'));
 await page.goto('/tasks');
 await expect(page).toHaveURL(/\/tasks\/reviews$/);
 await expect(item(page,'Tasks')).toHaveClass(/ant-menu-item-selected/);
 const nav=page.getByRole('navigation',{name:'Tasks sections'});
 await expect(nav.getByRole('link',{name:'Review Queue',exact:true})).toBeVisible();
 await expect(nav.getByRole('link',{name:'Task Templates',exact:true})).toHaveCount(0);
 await expect(item(page,'Review Queue')).toHaveCount(0);
 await page.goto('/tasks/templates');
 await expect(page).toHaveURL(/\/unauthorized$/);
});

test('template-only staff can enter Tasks without receiving general task or review access',async({page})=>{
 await setup(page,user(['tasks_manage'],'catalog_manager','assigned'));
 await page.goto('/tasks');
 await expect(page).toHaveURL(/\/tasks\/templates$/);
 await expect(item(page,'Tasks')).toBeVisible();
 const nav=page.getByRole('navigation',{name:'Tasks sections'});
 await expect(nav.getByRole('link')).toHaveCount(1);
 await expect(nav.getByRole('link',{name:'Task Templates',exact:true})).toBeVisible();
 await page.goto('/tasks/my-day');
 await expect(page).toHaveURL(/\/unauthorized$/);
 await page.goto('/tasks/schedules');
 await expect(page).toHaveURL(/\/unauthorized$/);
});

test('verified permissions, not admin labels or sidebar counts, govern the visible menu',async({page})=>{
 const calls=await setup(page,user(['tasks_view','asinmanager_view','roles_view','scraping_view'],'super_admin','global'));
 await page.goto('/tasks/my-day');
 for(const label of ['Tasks','ASIN Manager','Roles & Permissions','Live Sync Tracker'])await expect(item(page,label)).toBeVisible();
 for(const label of ['Live Data Inspector','Ads Intelligence','Settings'])await expect(item(page,label)).toHaveCount(0);
 await expect(menu(page).getByText(/PIPELINE IDLE|PIPELINE ACTIVE/)).toHaveCount(0);
 expect(calls.filter(p=>p==='/api/asins/stats')).toHaveLength(0);
});

test('a mobile navigation selection closes the drawer once',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await setup(page,user(['tasks_view','tasks_execute']));
 await page.goto('/tasks/my-day');
 await expect(menu(page)).toHaveClass(/mobile-hidden/);
 await page.getByRole('button',{name:'Open navigation menu',exact:true}).click();
 await expect(menu(page)).not.toHaveClass(/mobile-hidden/);
 await item(page,'Tasks').click();
 await expect(page).toHaveURL(/\/tasks\/my-day$/);
 await expect(menu(page)).toHaveClass(/mobile-hidden/);
});
