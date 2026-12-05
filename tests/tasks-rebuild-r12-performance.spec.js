import {registerTaskDetailFixture} from './fixtures/canonical-task-detail.mjs';
import {test,expect} from '@playwright/test';
const financial=['gms_tracker_view','asinmanager_view','adsreport_view','targets_view','gms_tracker_export','adsreport_export'];
const users={employee:{Id:'worker',_id:'worker',firstName:'Brand',lastName:'Manager',role:{name:'brand_manager'},permissions:['tasks_view','tasks_execute',...financial]},review:{Id:'reviewer',_id:'reviewer',firstName:'Line',lastName:'Reviewer',role:{name:'operations_manager'},permissions:['tasks_view','tasks_approve',...financial]}};
const config={currency:'INR',rankMetric:'orderedRevenue',cohortPercent:80,declinePercent:10,ratingThreshold:4,maxCatalogAgeMinutes:1440,maxRangeDays:31,maxCatalogItems:5000,includeAds:false,includeTargets:true,allowMissingTarget:true,manualChecks:[],fallbackQueue:'PERFORMANCE_REVIEW'};
const now='2026-12-03T12:00:00Z',hash='a'.repeat(64);
const row={id:'row1',data:{subjectKey:'CATALOG:a1',kind:'CATALOG',sellerId:'s1',marketplace:'amazon.in',catalogId:'a1',mappingStatus:'UNIQUE',catalog:{asin:'B000000001',sku:'SKU1',brand:'Brand A',title:'Test product',freshness:'CURRENT',rating:4.3},gms:{currentRevenue:'100',previousRevenue:'200',currentUnits:'2',previousUnits:'4',currentDays:1,previousDays:1,expectedDays:1,currentCoverage:'OBSERVED_DAYS_COMPLETE',previousCoverage:'OBSERVED_DAYS_COMPLETE',revenueChangePct:-50,unitChangePct:-50},cohort:{state:'PRIORITY',rank:1},ads:{status:'NOT_CONFIGURED'},target:null,flags:['GMS_MATERIAL_DECLINE'],issueRefs:[]}};
async function mock(page,{mode='employee',enabled=true,captured=false}={}){
 const user=users[mode],task={id:'perf-task',title:'Performance task',status:mode==='review'?'SUBMITTED':'IN_PROGRESS',revision:4,profileKey:'TOP_ASIN_MONITORING',assignedTo:'worker',reviewerId:'reviewer',dueAtUtc:now};
 const snapshot={id:'snap1',hash,latest:true,count:1,meta:{window:{current:{from:'2026-11-28',to:'2026-11-28'},previous:{from:'2026-11-27',to:'2026-11-27'}},capturedAtUtc:now,cohorts:[{sellerId:'s1',eligibleItems:1,priorityItems:1,unknownItems:0,nonPositiveItems:0,incompleteItems:0,priorityContributionPct:'100',fullCoverage:true}],brandSummaries:[],sources:{},coverageNotes:[]}};
 const s={task,captured:captured||mode==='review',calls:[]};
 await page.addInitScript(actor=>{localStorage.setItem('authToken','r12-browser-contract');localStorage.setItem('user',JSON.stringify(actor));localStorage.setItem('retailops_onboarding_complete','true');sessionStorage.setItem('landing.myday','1');},user);
 await page.route('**/socket.io/**',r=>r.abort());
 await page.route('**/api/**',route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname,method=req.method(),body=method==='GET'?null:req.postDataJSON();s.calls.push({p,method,body,query:Object.fromEntries(url.searchParams)});
  const send=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify({success:status<400,data})});
  const root='/api/tasks-workspace/r12/performance';
  if(p==='/api/auth/me')return send(user);
  if(p===root+'/status')return send({enabled,profiles:['TOP_ASIN_MONITORING','GMS_ANALYSIS']});
  if(p===root+'/tasks'&&method==='GET')return send({tasks:[s.task],pagination:{hasMore:false}});
  if(p===root+'/tasks/perf-task'&&method==='GET')return send({task:s.task,config,portfolio:[{Id:'s1',Marketplace:'amazon.in'}],snapshot:s.captured?snapshot:null,history:[],rows:s.captured?[row]:[],pagination:{total:s.captured?1:0},disposition:{reviewed:mode==='review'?1:0,total:1,ready:mode==='review'?1:0,followups:1,expired:0,targetBlocked:0,complete:mode==='review'},submission:mode==='review'&&url.searchParams.get('sealed')==='true'?{id:'submission1',hash}:null});
  if(p===root+'/tasks/perf-task/capture'&&method==='POST'){s.captured=true;s.task.revision++;return send({snapshotId:'snap1',revision:s.task.revision});}
  if(p===root+'/tasks/perf-task/reviews'&&method==='POST'){s.task.status='APPROVED';s.task.revision++;return send({revision:s.task.revision});}
  if(p.endsWith('/status'))return send({enabled:false});return send([]);
 });
 await registerTaskDetailFixture(page,{getTask:()=>s.task,profileKey:"TOP_ASIN_MONITORING",sourceTaskId:"DLY-001",mode:mode,enabled:enabled});
 return s;
}
test('R12 remains disabled until reviewed activation',async({page})=>{
 await mock(page,{enabled:false});await page.goto('/tasks/performance-monitoring');
 await expect(page.getByText('Performance monitoring is not enabled',{exact:true})).toBeVisible();
});
test('employee captures exact period and sees pinned population on mobile',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const s=await mock(page);await page.goto('/tasks/performance-monitoring?mode=employee&task=perf-task');
 const start=page.locator('#r12-report-period'),end=page.locator('#r12-report-period-end');
 await start.fill('28 Nov 2026');
 await start.press('Enter');
 await end.fill('28 Nov 2026');
 await end.press('Enter');
 await expect(start).toHaveValue('28 Nov 2026');
 await expect(end).toHaveValue('28 Nov 2026');
 await page.getByRole('button',{name:'Capture canonical source snapshot'}).click();
 await expect(page.getByText('Full monitoring population',{exact:true})).toBeVisible();
 await expect(page.getByText('B000000001',{exact:true})).toBeVisible();
 expect(s.calls.find(x=>x.method==='POST'&&x.p.endsWith('/capture'))?.body.period).toEqual({startDate:'2026-11-28',endDate:'2026-11-28'});
 await expect(page.getByRole('button',{name:'Approve work'})).toHaveCount(0);
});
test('reviewer receives sealed snapshot and cannot capture or change row dispositions',async({page})=>{
 const s=await mock(page,{mode:'review'});await page.goto('/tasks/performance-monitoring?mode=review&task=perf-task');
 await expect(page.getByText('Exact sealed work submission',{exact:true})).toBeVisible();
 expect(s.calls.some(x=>x.query.sealed==='true')).toBe(true);
 await expect(page.getByRole('button',{name:'Capture canonical source snapshot'})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Review row'})).toHaveCount(0);
 await page.getByRole('button',{name:'Approve work',exact:true}).click();
 await expect.poll(()=>s.calls.find(x=>x.method==='POST'&&x.p.endsWith('/reviews'))?.body.submissionId).toBe('submission1');
});
