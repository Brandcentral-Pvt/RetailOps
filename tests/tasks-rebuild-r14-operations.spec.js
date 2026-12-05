import {test,expect} from '@playwright/test';
const source=[
 ['TOP_ASIN_MONITORING','DLY-001','R12','performance-monitoring'],['BUY_BOX_RECOVERY','DLY-002','R5','buy-box'],['ASP_RECONCILIATION','DLY-003','R7','asp'],['OOS_REPLENISHMENT','DLY-004','R6','oos-replenishment'],['DF_ORDER_OPERATIONS','DLY-005','R9','df-orders'],['PO_LIFECYCLE','DLY-006','R10','purchase-orders'],['SUPPORT_CASES','DLY-007','R8','support-cases'],['SELLER_COMMUNICATION','DLY-008','R8','seller-communications'],['MANAGEMENT_REQUEST','DLY-009','R4','management'],['LISTING_MANUAL','DLY-0010A','R11','listing-optimization'],['GMS_ANALYSIS','DLY-0011','R12','performance-monitoring'],['ADS_WALLET_REPORT','DLY-0012','R13','daily-business-reports'],['GMS_DAILY_REPORT','DLY-0012','R13','daily-business-reports'],['LISTING_BULK','DLY-0010B','R11','listing-optimization']
];
const finance=['gms_tracker_view','asinmanager_view','adsreport_view','targets_view','gms_tracker_export','adsreport_export'];
const users={
 employee:{Id:'worker',_id:'worker',firstName:'Brand',lastName:'Manager',role:{name:'brand_manager'},permissions:['tasks_view','tasks_execute',...finance]},
 review:{Id:'reviewer',_id:'reviewer',firstName:'Review',lastName:'Manager',role:{name:'operational_manager'},permissions:['tasks_view','tasks_approve',...finance]},
 management:{Id:'admin',_id:'admin',firstName:'Ops',lastName:'Admin',role:{name:'admin'},permissions:['tasks_view','tasks_manage','tasks_execute','tasks_approve',...finance]}
};
const link=(p,mode,id=null)=>'/tasks/'+p[3]+'?mode='+(mode==='management'&&['R4','R5'].includes(p[2])?'manager':mode)+(id?'&task='+id:'');
function model(mode){
 const profiles=source.map(p=>({profileKey:p[0],sourceTaskId:p[1],phase:p[2],label:p[0],enabled:true,schemaReady:true,state:'CONFIGURED',source:'MANUAL_SOURCE_EVIDENCE',releaseBlocker:'Live source acceptance required',liveCertified:false,counts:{total:1,openCount:1,awaitingReview:0,approved:0,overdue:0},link:link(p,mode)}));
 return {mode,asOfUtc:'2026-12-03T12:00:00Z',runtime:{mode:'OPEN',epoch:1},profiles,counts:{total:14,openCount:14,awaitingReview:2,approved:0,overdue:3,routingRequired:0},rows:source.map((p,i)=>({id:'task-'+i,profileKey:p[0],title:'Private scoped task '+i,priority:'P2',status:mode==='review'?'SUBMITTED':'ASSIGNED',sellerCount:1,assignedTo:'worker',reviewerId:'reviewer',dueAtUtc:'2026-12-04T12:00:00Z',overdue:false,link:link(p,mode,'task-'+i)})),pagination:{page:1,limit:25,total:14},
 actions:[{id:'action1',kind:'REPORT_DELIVERY',taskId:'task-12',profileKey:'GMS_DAILY_REPORT',sellerId:'s1',ownerId:'worker',dueAtUtc:null,state:'NOT_ATTEMPTED',label:'Approved artifact delivery',overdue:false,link:link(source[12],mode,'task-12')}],actionCounts:{total:1,overdue:0,unowned:0},actionGroups:[{kind:'REPORT_DELIVERY',total:1,overdue:0}],actionPagination:{page:1,limit:25,total:1},verification:[{phase:'R5',state:'RETRY',total:1,dueJobs:1,expiredLeases:0,staleEpoch:0}],semantics:{actionQueue:'Recorded evidence only; not independent recovery.'}};
}
async function mock(page,{mode='management',enabled=true}={}){
 const s={calls:[],revoked:false};
 await page.addInitScript(actor=>{localStorage.setItem('authToken','r14-browser-contract');localStorage.setItem('user',JSON.stringify(actor));localStorage.setItem('retailops_onboarding_complete','true');sessionStorage.setItem('landing.myday','1');},users[mode]);
 await page.route('**/socket.io/**',r=>r.abort());
 await page.route('**/api/**',route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname;s.calls.push({p,method:req.method(),query:Object.fromEntries(url.searchParams)});
  const send=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify({success:status<400,data,error:status===403?'Current seller permission revoked':undefined})});
  if(p==='/api/auth/me')return send(users[mode]);
  if(p==='/api/tasks-workspace/r14/operations/status')return send({enabled,canManage:mode==='management',canReview:mode!=='employee'});
  if(p==='/api/tasks-workspace/r14/operations/overview')return s.revoked?send(null,403):send(model(mode));
  if(p==='/api/tasks-workspace/r14/operations/export')return send({fileName:'r14.csv',csv:'Task ID,Status\ntask-1,ASSIGNED',count:1});
  if(p.endsWith('/status'))return send({enabled:false});
  return send([]);
 });
 return s;
}
for(const [device,viewport] of [['mobile',{width:390,height:844}],['tablet',{width:768,height:1024}],['desktop',{width:1440,height:960}]]){
 for(const mode of ['employee','review','management']){
  test(device+' '+mode+' retains all 14 canonical profile links and exact role destinations',async({page})=>{
   await page.setViewportSize(viewport);
   const s=await mock(page,{mode});
   await page.goto(mode==='review'?'/tasks/reviews':'/tasks/operations');
   const workspace=page.getByTestId('clean-task-'+(mode==='review'?'review':'management'));
   await workspace.getByRole('tab',{name:'Workflows',exact:true}).click();
   const grid=workspace.getByRole('tabpanel',{name:'Workflows',exact:true});
   await expect(grid.getByRole('link',{name:'Open workspace'})).toHaveCount(14);
   const expected=source.map(p=>link(p,mode)).sort();
   const actual=await grid.getByRole('link',{name:'Open workspace'}).evaluateAll(nodes=>nodes.map(n=>n.getAttribute('href')).sort());
   expect(actual).toEqual(expected);
   expect(s.calls.filter(x=>x.p==='/api/tasks-workspace/r14/operations/status').length).toBeGreaterThanOrEqual(1);
   expect(s.calls.some(x=>x.p==='/api/tasks-workspace/r14/operations/overview'&&x.query.mode===mode)).toBe(true);
   expect(s.calls.filter(x=>/\/r(?:[4-9]|1[0-3])\/.+\/status$/.test(x.p))).toHaveLength(0);
   await expect(page.getByRole('button',{name:'Export workload CSV'})).toHaveCount(mode==='management'?1:0);
   await page.getByRole('tab',{name:'Follow-ups',exact:true}).click();
   await expect(page.getByText('Approved artifact delivery',{exact:true})).toBeVisible();
   await page.getByRole('tab',{name:'Verification & readiness',exact:true}).click();
   await expect(page.getByText('Configuration is not source certification',{exact:true})).toBeVisible();
  });
 }
}
test('refresh after current access revocation immediately clears prior task metadata',async({page})=>{
 const s=await mock(page);await page.goto('/tasks/operations');await expect(page.getByText('Private scoped task 0',{exact:true})).toBeVisible();
 s.revoked=true;await page.getByTestId('clean-task-management').getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText('Current operational access unavailable or revoked',{exact:true})).toBeVisible();
 await expect(page.getByText('Private scoped task 0',{exact:true})).toHaveCount(0);
 await expect(page.getByTestId('clean-task-management')).toHaveCount(0);
});
test('Reports has canonical workload export and separate retained history',async({page})=>{
 await mock(page);await page.goto('/tasks/reports');
 await expect(page.getByRole('heading',{name:'Task Reports',exact:true})).toBeVisible();
 await expect(page.getByRole('navigation',{name:'Tasks sections'}).getByRole('link',{name:'History',exact:true})).toHaveAttribute('href','/tasks/archive');
 const [file]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Export workload CSV'}).click()]);
 expect(file.suggestedFilename()).toBe('r14.csv');
});
