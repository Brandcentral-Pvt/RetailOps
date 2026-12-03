import {test,expect} from '@playwright/test';
const financial=['gms_tracker_view','asinmanager_view','adsreport_view','targets_view','gms_tracker_export','adsreport_export'];
const users={employee:{Id:'worker',_id:'worker',firstName:'Brand',lastName:'Manager',role:{name:'brand_manager'},permissions:['tasks_view','tasks_execute',...financial]},review:{Id:'reviewer',_id:'reviewer',firstName:'Line',lastName:'Reviewer',role:{name:'operations_manager'},permissions:['tasks_view','tasks_approve',...financial]}};
const now='2026-12-03T12:00:00Z',hash='a'.repeat(64),config={profileKey:'ADS_WALLET_REPORT',currency:'INR',timeZone:'Asia/Kolkata',lagDays:1,cutoffLocal:'09:00',includeToday:false,adsSource:'CANONICAL_ADS',walletMaxAgeMinutes:1440,allowIncomplete:true,distributionRequired:true,materialChangePct:20,asinLimit:10,fallbackQueue:'REPORT_REVIEW'};
const brand={id:'brand1',sellerId:'s1',sellerName:'Brand One',marketplace:'amazon.in',walletAccountRef:'acct1',walletThresholdMinor:50000,destinationId:'group1',destinationLabel:'Reviewed seller group',destinationChannel:'WHATSAPP'};
const period={from:'2026-12-02',to:'2026-12-02',days:1};
const sales={period,status:'OBSERVED_DAYS_COMPLETE',observedDays:1,expectedDays:1,metrics:{orderedRevenue:'100',orderedUnits:'2',shippedRevenue:'80',shippedUnits:'1',asp:'50'}};
const source={id:'source1',brandId:'brand1',sellerId:'s1',hash,data:{sellerId:'s1',sellerName:'Brand One',capturedAtUtc:now,reportDate:'2026-12-03',performancePeriod:period,ads:{source:'CANONICAL_DAILY_ADS',status:'OBSERVED_DAYS_COMPLETE',totals:{spend:'10',sales:'50',totalSales:'100'},ratios:{acos:{value:'20'},tacos:{value:'10'},roas:{value:'5'}}},sales,issueRefs:[]}};
const capture={id:'cap1',hash,latest:true,revision:4,meta:{capturedAtUtc:now,sourceMode:'CANONICAL_ADS',periods:{reportDate:'2026-12-03',performance:period}}};
const artifact={id:'art1',hash,fileName:'retailops-report.html'};
async function mock(page,{mode='employee',enabled=true,captured=false,approved=false}={}){
 const user=users[mode],task={id:'report-task',title:'Daily business report',status:approved?'APPROVED':mode==='review'?'SUBMITTED':'IN_PROGRESS',revision:4,profileKey:config.profileKey,assignedTo:'worker',reviewerId:'reviewer',dueAtUtc:now};
 const s={task,captured:captured||mode==='review'||approved,approved,events:[],walletBalance:null,calls:[]};
 await page.addInitScript(actor=>{localStorage.setItem('authToken','r13-browser-contract');localStorage.setItem('user',JSON.stringify(actor));localStorage.setItem('retailops_onboarding_complete','true');sessionStorage.setItem('landing.myday','1');},user);
 await page.route('**/socket.io/**',r=>r.abort());
 await page.route('**/api/**',route=>{
  const req=route.request(),p=new URL(req.url()).pathname,method=req.method(),body=method==='GET'?null:req.postDataJSON();s.calls.push({p,method,body});
  const send=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify({success:status<400,data})}),root='/api/pems/r13/reports';
  if(p==='/api/auth/me')return send(user);
  if(p===root+'/status')return send({enabled,profiles:['ADS_WALLET_REPORT','GMS_DAILY_REPORT']});
  if(p===root+'/tasks')return send({tasks:[s.task],pagination:{hasMore:false}});
  if(p===root+'/tasks/report-task'&&method==='GET'){
   const sealed=s.task.status==='SUBMITTED'||s.task.status==='APPROVED',deliveryState=s.events.at(-1)?.data.kind||'NOT_ATTEMPTED';
   return send({task:s.task,config,reportDate:'2026-12-03',capture:s.captured?capture:null,history:[],submissionHistory:[],brands:[{brand,source:s.captured?source:null,wallet:{balanceMinor:s.walletBalance,balanceObservedAtUtc:s.walletBalance===null?null:now,thresholdMinor:50000,status:s.walletBalance===null?'MISSING_BALANCE':'LOW_BALANCE'},walletEvents:[],narrative:sealed?{data:{shareSummary:'Reviewed seller summary',internalNote:'Private validation',findings:[],actions:[]}}:null,narrativeCurrent:sealed,readiness:{ready:sealed,status:sealed?'READY':'BLOCKED',exceptions:sealed?[]:['MISSING_BALANCE']},...(sealed?{artifact,delivery:s.events,deliveryState}:{})}],readiness:{total:1,ready:sealed?1:0,complete:sealed},submission:sealed?{id:'sub1',hash}:null,distribution:{required:true,approved:s.approved,artifactCount:sealed?1:0,total:1,confirmed:deliveryState==='CONFIRMED_MANUAL'?1:0,status:s.approved?(deliveryState==='CONFIRMED_MANUAL'?'MANUAL_DELIVERY_CONFIRMED':'PENDING_DELIVERY'):'NOT_APPROVED'}});
  }
  if(p===root+'/tasks/report-task/capture'&&method==='POST'){s.captured=true;s.task.revision++;return send({captureId:'cap1',revision:s.task.revision});}
  if(p===root+'/tasks/report-task/brands/s1/wallet'&&method==='POST'){s.walletBalance=body.evidence.balanceMinor;s.task.revision++;return send({revision:s.task.revision});}
  if(p===root+'/tasks/report-task/reviews'&&method==='POST'){s.task.status='APPROVED';s.approved=true;s.task.revision++;return send({revision:s.task.revision});}
  if(p===root+'/tasks/report-task/artifacts/art1'&&method==='GET')return send({fileName:artifact.fileName,html:'<!doctype html><title>Approved report</title>',mediaType:'text/html;charset=utf-8',artifactHash:hash,deliveryConfirmed:false});
  if(p===root+'/tasks/report-task/artifacts/art1/delivery'&&method==='POST'){const e={id:'event'+(s.events.length+1),sequence:s.events.length+1,data:{...body.evidence,attempt:1}};s.events.push(e);return send({sequence:e.sequence,status:e.data.kind});}
  if(p.endsWith('/status'))return send({enabled:false});return send([]);
 });
 return s;
}
test('R13 is feature gated',async({page})=>{
 await mock(page,{enabled:false});await page.goto('/tasks/daily-business-reports');
 await expect(page.getByText('Daily business reports are not enabled',{exact:true})).toBeVisible();
});
test('mobile worker captures sources and records observed zero wallet balance without approving',async({page})=>{
 await page.setViewportSize({width:390,height:844});const s=await mock(page);
 await page.goto('/tasks/daily-business-reports?mode=employee&task=report-task');
 await page.getByRole('button',{name:'Capture daily report sources'}).click();
 await expect(page.getByRole('button',{name:'Preview report'})).toBeVisible();
 await page.getByRole('button',{name:'Record wallet',exact:true}).click();
 const drawer=page.locator('.ant-drawer-content').filter({hasText:'Wallet evidence / Brand One'});
 await drawer.locator('label.r9-field').filter({hasText:'Observed balance (INR)'}).locator('input').fill('0');
 await drawer.locator('label.r9-field').filter({hasText:'Actual observation or claim time'}).locator('input').fill('2026-12-03T11:00');
 await drawer.locator('label.r9-field').filter({hasText:'Actual source receipt'}).locator('input').fill('receipt1');
 await drawer.locator('label.r9-field').filter({hasText:'Attributed evidence note'}).locator('textarea').fill('Actual observed zero');
 await drawer.getByRole('button',{name:'Record wallet evidence'}).click();
 await expect.poll(()=>s.calls.find(x=>x.method==='POST'&&x.p.endsWith('/wallet'))?.body.evidence.balanceMinor).toBe(0);
 await expect(page.getByRole('button',{name:'Approve report'})).toHaveCount(0);
});
test('reviewer approves exact sealed report and sees no worker wallet or delivery mutation',async({page})=>{
 const s=await mock(page,{mode:'review'});await page.goto('/tasks/daily-business-reports?mode=review&task=report-task');
 await expect(page.getByText('Exact sealed report submission',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Record wallet',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Download approved printable report'})).toHaveCount(0);
 await page.getByRole('button',{name:'Approve report',exact:true}).click();
 await expect.poll(()=>s.calls.find(x=>x.method==='POST'&&x.p.endsWith('/reviews'))?.body.submissionId).toBe('sub1');
 await expect(page.getByRole('button',{name:'Record delivery',exact:true})).toHaveCount(0);
});
test('approved download is not delivery and real send attempt uses exact artifact and sequence',async({page})=>{
 const s=await mock(page,{approved:true});await page.goto('/tasks/daily-business-reports?mode=employee&task=report-task');
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Download approved printable report'}).click()]);
 expect(download.suggestedFilename()).toBe(artifact.fileName);
 await expect(page.getByText('Manual delivery confirmations 0/1',{exact:true})).toBeVisible();
 expect(s.calls.filter(x=>x.p.endsWith('/delivery'))).toHaveLength(0);
 await page.getByRole('button',{name:'Record delivery',exact:true}).click();
 const drawer=page.locator('.ant-drawer-content').filter({hasText:'Record actual delivery / Brand One'});
 await drawer.locator('label.r9-field').filter({hasText:'Actual event date and time'}).locator('input').fill('2026-12-03T12:15');
 await drawer.locator('label.r9-field').filter({hasText:'Actual delivery receipt or message reference'}).locator('input').fill('send1');
 await drawer.locator('label.r9-field').filter({hasText:'Evidence and result'}).locator('textarea').fill('Actual send attempt');
 await drawer.getByRole('button',{name:'Record delivery evidence'}).click();
 await expect.poll(()=>s.calls.find(x=>x.method==='POST'&&x.p.endsWith('/delivery'))?.body).toMatchObject({expectedRevision:0,evidence:{kind:'ATTEMPTED',artifactHash:hash,destinationId:'group1'}});
 await expect(page.getByText('Manual delivery confirmations 0/1',{exact:true})).toBeVisible();
});
