import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {hasEffectivePermission,hasAnyEffectivePermission} from './effectivePermissions.mjs';
import {ROUTE_POLICIES,NAVIGATION_SECTIONS,NAVIGATION_ITEMS,canAccessRoute,visibleNavigation,activeNavigationItem,selectLanding} from './navigationRegistry.mjs';
import {taskLanding,visibleTaskSections} from '../modules/tasks/utils/taskNavigation.js';

const actor=(permissions,role='brand_manager',scope='assigned')=>({Id:'fixture',permissions,role:{name:role},scope});
const can=(permissions,path)=>canAccessRoute(actor(permissions),path);

test('only verified effective grants authorize navigation; empty, missing and malformed lists fail closed',()=>{
 for(const role of ['admin','super_admin','operational_manager','brand_manager','supervisor','super_custom']){
  for(const permissions of [[],undefined,null,'*',{name:'settings_manage'}]){
   const user=actor(permissions,role,'global');
   user.role.permissions=[{name:'settings_manage'}];
   assert.equal(hasEffectivePermission(user,'settings_manage'),false);
   assert.equal(hasAnyEffectivePermission(user,['settings_manage']),false);
   assert.deepEqual(visibleNavigation(user).all,[]);
  }
 }
 assert.equal(hasEffectivePermission(actor(['*']),'settings_manage'),true);
 assert.equal(hasEffectivePermission(actor(['seller_view']),'seller_view'),true);
 assert.equal(hasEffectivePermission(actor(['seller_view']),'seller_manage'),false);
 assert.equal(hasAnyEffectivePermission(actor(['seller_view']),['seller_manage','seller_view']),true);
 assert.equal(hasAnyEffectivePermission(actor(['*']),[]),false);
 assert.equal(hasEffectivePermission(null,'seller_view'),false);
});

test('single registry contains unique, known and authorized destinations for every section',()=>{
 assert.equal(new Set(NAVIGATION_ITEMS.map(i=>i.key)).size,NAVIGATION_ITEMS.length);
 assert.equal(new Set(NAVIGATION_ITEMS.map(i=>i.path)).size,NAVIGATION_ITEMS.length);
 assert.ok(NAVIGATION_ITEMS.every(i=>Object.hasOwn(ROUTE_POLICIES,i.path)));
 const nav=visibleNavigation(actor(['*']));
 assert.equal(nav.all.length,NAVIGATION_ITEMS.length);
 assert.equal(nav.all.filter(i=>i.key==='tasks').length,1);
 assert.equal(nav.all.filter(i=>i.path.startsWith('/tasks')).length,1);
 assert.equal(nav.all.filter(i=>i.path.includes('live-data-inspector')).length,0);
 assert.equal(nav.all.length,NAVIGATION_SECTIONS.reduce((n,s)=>n+nav[s.id].length,0));
 for(const permission of new Set(Object.values(ROUTE_POLICIES).flatMap(p=>[...(p.all||[]),...(p.any||[])]))){
  const user=actor([permission]);
  assert.ok(visibleNavigation(user).all.every(i=>canAccessRoute(user,i.path)));
 }
 assert.equal(canAccessRoute(actor(['*']),'/unknown'),false);
});

test('route-specific grants match the actual reporting and keyword access contracts',()=>{
 assert.equal(can(['targets_view'],'/dashboard'),true);
 assert.equal(can(['targets_view'],'/dashboard-v2'),false);
 assert.equal(can(['targets_view'],'/target-achievement'),true);
 assert.equal(can(['targets_view'],'/month-wise-report'),false);
 assert.equal(can(['monthlyreport_view'],'/month-wise-report'),true);
 assert.equal(can(['monthlyreport_view'],'/target-achievement'),false);
 assert.equal(can(['targets_view'],'/target-achievement/create'),false);
 assert.equal(can(['targets_create'],'/target-achievement/create'),false);
 assert.equal(can(['targets_view','targets_create'],'/target-achievement/create'),true);
 assert.equal(can(['targets_view','targets_edit'],'/target-achievement/create'),true);
 assert.equal(can(['tasks_view'],'/keyword-research'),false);
 assert.equal(can(['keywords_view'],'/keyword-research'),true);
 for(const route of ['/live-sync','/live-sync-tracker','/live-data-inspector']){
  assert.equal(can(['tasks_view'],route),false);
  assert.equal(can(['scraping_view'],route),true);
 }
 assert.equal(can(['alerts_view'],'/activity-log'),false);
 assert.equal(can(['activitylogs_view'],'/activity-log'),true);
});

test('Tasks parent, internal tabs and direct routes enforce exact view, management and review grants',()=>{
 const grants=['tasks_view','tasks_execute','tasks_manage','tasks_approve'];
 for(let mask=0;mask<2**grants.length;mask++){
  const permissions=grants.filter((_,i)=>mask&(1<<i)),user=actor(permissions);
  const has=p=>hasEffectivePermission(user,p);
  const taskEntry=visibleNavigation(user).all.find(i=>i.key==='tasks');
  assert.equal(Boolean(taskEntry),has('tasks_view')||has('tasks_manage'));
  assert.equal(canAccessRoute(user,'/tasks/reviews'),has('tasks_view')&&has('tasks_approve'));
  assert.equal(canAccessRoute(user,'/tasks/schedules'),has('tasks_view')&&has('tasks_manage'));
  assert.ok(visibleTaskSections(has).every(i=>canAccessRoute(user,i.path)));
  if(taskEntry){
   assert.equal(selectLanding(user),taskLanding(has));
   assert.equal(canAccessRoute(user,selectLanding(user)),true);
  }else assert.equal(selectLanding(user),'/profile');
 }
});

test('active state uses route segments, aliases, nested paths and the longest match',()=>{
 const items=visibleNavigation(actor(['*'])).all;
 const active=path=>activeNavigationItem(items,path)?.key||null;
 assert.equal(active('/'),'dashboard');
 assert.equal(active('/dashboard-v2'),'dashboard');
 assert.equal(active('/dashboarding'),null);
 assert.equal(active('/tasks/management'),'tasks');
 assert.equal(active('/tasks/templates/version-1'),'tasks');
 assert.equal(active('/tasks-other'),null);
 assert.equal(active('/seller-tracker/seller-1'),'seller-tracker');
 assert.equal(active('/live-data-inspector'),'live-sync-tracker');
 assert.equal(active('/alerts'),'activity-log');
 assert.equal(active('/target-achievement/dashboard'),'target-achievement');
 assert.equal(active('/profile'),null);
 assert.equal(activeNavigationItem([{key:'parent',path:'/tasks'},{key:'child',path:'/tasks/reviews'}],'/tasks/reviews')?.key,'child');
});

test('initial landing never redirects to a page outside the effective grants',()=>{
 assert.equal(selectLanding(null),'/login');
 assert.equal(selectLanding(actor([])), '/profile');
 assert.equal(selectLanding(actor(['adsreport_view'])), '/ads-manager');
 assert.equal(selectLanding(actor(['targets_view'])), '/dashboard');
 assert.equal(selectLanding(actor(['tasks_view','dashboard_view'])), '/tasks/my-day');
 assert.equal(selectLanding(actor(['tasks_view','dashboard_view']),{greeted:true}), '/dashboard');
 assert.equal(selectLanding(actor(['tasks_view','dashboard_view'],'operational_manager','global')), '/dashboard');
 assert.equal(selectLanding(actor(['tasks_manage'])), '/tasks/templates');
 assert.equal(selectLanding(actor(['tasks_view','tasks_approve'])), '/tasks/reviews');
});

test('App protected destinations consume the exact shared policy keys',()=>{
 const source=readFileSync(new URL('../App.jsx',import.meta.url),'utf8').replace(/\{\/\*[\s\S]*?\*\/\}/g,'');
 const wired=[...source.matchAll(/<ProtectedRoute routePath="([^"]+)"/g)].map(m=>m[1]);
 assert.deepEqual([...new Set(wired)].sort(),Object.keys(ROUTE_POLICIES).sort());
 for(const match of source.matchAll(/<Route path="([^"]+)" element=\{<ProtectedRoute routePath="([^"]+)"/g)) assert.equal(match[1],match[2]);
 assert.doesNotMatch(source,/<ProtectedRoute permission=/);
 assert.match(source,/<ProtectedRoute routePath="\/tasks"><TasksModuleLayout/);
 const sidebar=readFileSync(new URL('../hooks/useNavigationItems.js',import.meta.url),'utf8');
 assert.match(sidebar,/visibleNavigation\(/);
 assert.doesNotMatch(sidebar,/asinApi|getStats|isAdmin|isGlobalUser|roleName/);
});
