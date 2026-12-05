import { test, expect } from '@playwright/test';

const actor = {
  Id:'intelligence-admin',_id:'intelligence-admin',firstName:'Seller',lastName:'Reviewer',
  role:{name:'admin'},assignedSellers:[],permissions:[
    'seller_view','seller_manage','gms_tracker_view','adsreport_view','targets_view','monthlyreport_view','tasks_view','asinmanager_view',
  ],
};
const seller = {
  _id:'seller-one',name:'Northstar Store',sellerId:'000123-MERCHANT',marketplace:'amazon.in',status:'Active',isActive:true,
  totalAsins:420,activeAsins:400,managers:[{_id:'manager-one',firstName:'Meera',lastName:'Manager'}],
  createdAt:'2026-11-01T10:00:00',lastScraped:'2026-11-29T10:00:00',
};
const section = (data,status='ready',message=null) => ({status,data,message});
const deferred = () => { let release;const promise=new Promise(resolve=>{release=resolve;});return {promise,release}; };
const day = (value,offset) => new Date(Date.parse(value+'T00:00:00Z')+offset*86400000).toISOString().slice(0,10);
const target = (index=1) => ({id:`target-${index}`,goalType:'GMS',targetType:'MONTHLY',currency:'INR',unit:'money',period:{start:'2026-11-01',end:'2026-11-30'},targetValue:200000+index,
  actual:216652.25,observedActual:216652.25,progressPct:108.33,status:'met',sourceStatus:'ready',through:'2026-11-30',coverage:{coveredDays:30,expectedDays:30,complete:true}});
function snapshot(params,options={}) {
  const startDate=params.startDate||'2026-11-01',endDate=params.endDate||'2026-11-30';
  const days=(Date.parse(endDate)-Date.parse(startDate))/86400000+1;
  const period={startDate,endDate,days},comparisonPeriod={startDate:day(startDate,-days),endDate:day(startDate,-1),days};
  const coverage={current:{observedDays:days,expectedDays:days,complete:true},previous:{observedDays:days,expectedDays:days,complete:true}};
  const freshness={state:'current',latestDate:'2026-11-29',observedDays:7,expectedDays:7,lagDays:1};
  const targets=options.targets||[target(),{...target(2),goalType:'ADS',targetValue:5000,actual:null,observedActual:1000,progressPct:null,status:'unknown',sourceStatus:'partial',coverage:{coveredDays:7,expectedDays:30,complete:false}}];
  const targetPage=Number(params.targetPage||1),limit=5;
  return {
    seller:{id:seller._id,name:seller.name,marketplace:seller.marketplace,externalSellerId:seller.sellerId,isActive:true},
    asOf:'2026-11-30T10:00:00.000',today:'2026-11-30',clock:'database_business_clock',period,comparisonPeriod,
    permissions:{gms:true,ads:true,targets:true,catalog:true,tasks:true},
    sections:{
      gms:section({currency:'INR',totals:{orderedRevenue:216652.25,orderedUnits:938,shippedRevenue:190000,customerReturns:0},
        previous:{orderedRevenue:180000,orderedUnits:800,shippedRevenue:170000,customerReturns:2},changePct:{orderedRevenue:20.36,orderedUnits:17.25,shippedRevenue:11.76,customerReturns:-100},coverage,
        trend:[{date:startDate,orderedRevenue:0,orderedUnits:0},{date:endDate,orderedRevenue:216652.25,orderedUnits:938}],freshness}),
      ads:section({currency:'INR',marketplace:'amazon.in',totals:{spend:1000,adSales:5000,totalSales:10000,organicSales:5000,orders:50,impressions:10000,clicks:500,conversions:50,units:75},
        exactTotals:{spend:'1000.0000000000',adSales:'5000.0000000000',totalSales:'10000.0000000000',organicSales:'5000.0000000000',orders:'50',impressions:'10000',clicks:'500',conversions:'50',units:'75'},
        ratios:{acos:20,tacos:10,roas:5,ctr:5,cpc:2,cvr:10,adShare:50},previous:{totals:{spend:800,adSales:4000,totalSales:8000,organicSales:4000},ratios:{acos:20,tacos:10,roas:5}},changePct:{spend:25,adSales:25,totalSales:25,organicSales:25},
        metricCoverage:Object.fromEntries(['spend','adSales','totalSales','organicSales','orders','impressions','clicks','conversions','units'].map(key=>[key,{populated:days,missing:0,status:'complete'}])),
        ratioCoverage:Object.fromEntries(['acos','tacos','roas','ctr','cpc','cvr','adShare'].map(key=>[key,'complete'])),coverage,freshness,
        trend:[{date:startDate,spend:0,adSales:0,totalSales:0},{date:endDate,spend:1000,adSales:5000,totalSales:10000}]}),
      targets:section({items:targets.slice((targetPage-1)*limit,targetPage*limit),pagination:{page:targetPage,limit,total:targets.length,totalPages:Math.ceil(targets.length/limit)}},'partial',
        'Targets use the complete target period. Partial observations do not confirm achievement.'),
      catalog:section({totalRows:420,activeRows:400,inactiveRows:20,knownStockRows:400,outOfStockRows:48,unknownStockRows:0,outOfStockPct:12,
        refreshObservedRows:400,freshRows:380,staleRows:20,unknownRefreshRows:0,lastScrapedAt:'2026-11-29T10:00:00'}),
      tasks:section({total:15,open:5,overdue:2,slaBreached:1,completed30d:10,completedWithDue30d:8,onTime30d:6,onTimePct:75,reworked30d:1,sampleLimit:5,
        items:[{id:'task-one',title:'Resolve missing listing images',status:'IN_PROGRESS',priority:'HIGH',dueDate:'2026-11-29T18:00:00',slaStatus:'BREACHED'},
          {id:'task-two',title:'Review inventory replenishment',status:'ASSIGNED',priority:'NORMAL',dueDate:'2026-11-30T18:00:00',slaStatus:null}]}),
    },
    health:{policyVersion:'operations-v1',status:'critical',score:92,observedWeight:100,maxWeight:100,assessmentComplete:true,missingSections:[],
      risks:[{code:'sla_breached',severity:'critical',message:'1 open task instance is marked SLA breached.',action:'Review breached tasks and assign recovery actions.'},
        {code:'stock',severity:'warning',message:'48 of 400 active rows with known availability are out of stock.',action:'Review affected listings and replenish stock.'}],
      policy:{minScoreWeight:70,staleHours:48}},
  };
}
async function mockWorkspace(page,options={}) {
  const state={principal:structuredClone(actor),calls:[],gmsCalls:[],adsCalls:[],taskCalls:[],catalogCalls:[],authCalls:0,
    hold:null,fail:false,transform:null,targets:null,...options};
  await page.clock.setFixedTime(new Date('2026-11-30T10:00:00Z'));
  await page.route('**/socket.io/**',route=>route.abort());
  await page.routeWebSocket('**/socket.io/**',socket=>socket.close());
  await page.addInitScript(()=>{
    localStorage.setItem('retailops_onboarding_complete','true');
    window.__sellerIntelligenceAborts=[];
    const original=window.fetch;
    window.fetch=function(input,options={}){
      const url=new URL(typeof input==='string'?input:input.url,location.href);
      if(url.pathname.endsWith('/intelligence')&&options.signal)options.signal.addEventListener('abort',()=>window.__sellerIntelligenceAborts.push(url.pathname),{once:true});
      return original.call(this,input,options);
    };
  });
  await page.route('**/api/**',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname;
    const send=(data,status=200)=>route.fulfill({status,json:{success:true,data}});
    if(path==='/api/auth/me'){state.authCalls++;return send(state.principal);}
    if(path===`/api/sellers/${seller._id}/intelligence`){
      const params=Object.fromEntries(url.searchParams),hold=state.hold;
      state.calls.push(params);
      let data=snapshot(params,{targets:state.targets});
      if(state.transform)data=state.transform(data,params);
      if(hold)await hold.promise;
      try{return state.fail?await route.fulfill({status:503,json:{success:false,error:'Seller intelligence could not reach the reporting database.'}}):await send(data);}
      catch(error){if(!hold&&!request.failure())throw error;}
      return;
    }
    if(path==='/api/sellers/stats')return send({totalStores:1,activeStores:1,pausedStores:0,totalAsins:420,activeAsins:400,marketplaces:1,activeToday:1,
      marketplaceBreakdown:[{marketplace:'amazon.in',stores:1,activeStores:1,pausedStores:0,totalAsins:420,activeAsins:400}],
      freshness:{within24Hours:1,oneToSevenDays:0,olderThanSevenDays:0,neverSynced:0,futureDated:0},asOf:'2026-11-30T10:00:00'});
    if(path==='/api/sellers/options')return send([]);
    if(path==='/api/sellers')return send({sellers:[seller],pagination:{page:1,limit:50,total:1,totalPages:1,sortBy:'name',sortOrder:'asc'}});
    if(path===`/api/sellers/${seller._id}`)return route.fulfill({status:200,json:{seller,asins:[],pagination:{page:1,limit:1,total:0,totalPages:0}}});
    if(path===`/api/asins/seller/${seller._id}`){state.catalogCalls.push(Object.fromEntries(url.searchParams));return route.fulfill({status:200,json:{asins:[],pagination:{page:1,limit:50,total:0,totalPages:0},catalogTotal:420}});}
    if(path==='/api/upload/gms-filters')return send({sellers:[{id:seller._id,name:seller.name}],managers:[]});
    if(path==='/api/upload/gms-analytics'){
      state.gmsCalls.push(request.postDataJSON());
      return send({matrixRows:[],monthGroups:{},kpis:{},comparison:{window:null},daily:[],meta:{records:0,asins:0,sellers:0,unmatchedRecords:0,last:null},pagination:{page:1,pageSize:50,totalRows:0}});
    }
    if(path==='/api/ads/canonical-options')return send({sellers:[{id:seller._id,name:seller.name}],brands:[],categories:[],currencies:['INR'],marketplaces:['amazon.in']});
    if(path==='/api/ads/canonical-overview'||path==='/api/ads/canonical-report'){
      const params=Object.fromEntries(url.searchParams);state.adsCalls.push(params);
      return send({empty:true,period:{startDate:params.startDate,endDate:params.endDate,prevStart:'2026-10-02',prevEnd:'2026-10-31'},rows:[],total:0,page:1});
    }
    if(path==='/api/tasks-workspace/r14/operations/status')return send({enabled:true,canManage:true,canReview:true});
    if(path==='/api/tasks-workspace/r14/operations/overview'){const q=Object.fromEntries(url.searchParams);state.taskCalls.push(q);return send({mode:q.mode,asOfUtc:new Date().toISOString(),runtime:{mode:'OPEN'},profiles:[],counts:{total:0,openCount:0,awaitingReview:0,approved:0,overdue:0,routingRequired:0},rows:[],pagination:{total:0},actions:[],actionCounts:{total:0,overdue:0,unowned:0},actionPagination:{total:0},verification:[]});}
    if(path==='/api/pems/dashboard/summary')return send({total:0,pending:0,inProgress:0,completed:0,overdue:0});
    return send([]);
  });
  return state;
}
const dialog=page=>page.getByRole('dialog',{name:`Seller intelligence: ${seller.name}`,exact:true});
const sectionOf=(page,name)=>page.getByTestId(`seller-intelligence-${name}`);
async function openWorkspace(page,entry='/sellers'){
  await page.goto('/tests/fixtures/sellers-phase5.html?entry='+encodeURIComponent(entry));
  if(entry==='/sellers')await expect(page.getByTestId('seller-table').getByText(seller.name,{exact:true})).toBeVisible({timeout:20000});
}
async function openIntelligence(page){
  const trigger=page.getByRole('button',{name:`Actions for ${seller.name}`,exact:true});
  await trigger.click();
  // Keep drawer tests independent of the popup's scale/placement animation.
  const item=page.getByRole('menuitem',{name:'Seller intelligence',exact:true});
  await expect(item).toBeVisible();await item.focus();await expect(item).toBeFocused();await item.press('Enter');
  await expect(dialog(page)).toBeVisible();return trigger;
}
async function loaded(page){await expect(sectionOf(page,'health')).toBeVisible();}
async function screenshot(page,testInfo,name){await page.screenshot({path:testInfo.outputPath(`${name}.png`),animations:'disabled'});}
async function fit(page){
  // The drawer is visible while its entrance transform is still moving.
  // Wait for the same viewport constraints to hold after that transition.
  await expect(async()=>{
    const bounds=await dialog(page).evaluate(node=>{const r=node.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight};});
    expect(bounds.left).toBeGreaterThanOrEqual(-1);expect(bounds.right).toBeLessThanOrEqual(bounds.width+1);
    expect(bounds.top).toBeGreaterThanOrEqual(-1);expect(bounds.bottom).toBeLessThanOrEqual(bounds.height+1);
  }).toPass({timeout:5000});
  const workspace=await page.getByTestId('seller-intelligence').evaluate(node=>({width:node.clientWidth,scroll:node.scrollWidth}));
  expect(workspace.scroll).toBeLessThanOrEqual(workspace.width+1);
  await expect(dialog(page).getByRole('button',{name:'Close seller intelligence',exact:true})).toBeInViewport({ratio:1});
}
async function isolatedObservations(page,name,label,series){
  const chart=sectionOf(page,name).locator(`[aria-label="${label}"]`);
  await chart.scrollIntoViewIfNeeded();
  const points=chart.getByTestId('seller-intelligence-observation-point');
  await expect(points).toHaveCount(series.length*2);
  for(const key of series){
    const metricPoints=chart.locator(`[data-testid="seller-intelligence-observation-point"][data-series="${key}"]`);
    await expect(metricPoints).toHaveCount(2);
    // Read the actual rendered SVG points, including zero-valued observations.
    // Missing calendar days must not acquire a fabricated zero point.
    const rows=await metricPoints.evaluateAll(nodes=>nodes.map(node=>({date:node.getAttribute('data-date'),value:node.getAttribute('data-value')})));
    expect(rows.map(row=>row.date)).toEqual(['2026-11-01','2026-11-30']);
    expect(rows[0].value).toBe('0');expect(Number(rows[1].value)).toBeGreaterThan(0);
  }
  for(let index=0;index<await points.count();index++){
    const point=points.nth(index);await expect(point).toBeVisible();await expect(point).toBeInViewport({ratio:0.5});
    const bounds=await point.boundingBox();expect(bounds.width).toBeGreaterThan(0);expect(bounds.height).toBeGreaterThan(0);
  }
  // With only isolated observations, a real curve may contain move/close
  // commands, but never a line or curve joining the intervening null dates.
  const curves=await chart.locator('.recharts-line-curve').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('d')||''));
  for(const curve of curves)expect(curve).not.toMatch(/[LCHVQSTA]/i);
  return chart;
}
async function revoke(page){await page.evaluate(async()=>{const{getSocket}=await import('/src/services/realtimeService.ts');getSocket().emitEvent(['access_profile_changed',{}]);});}

for(const viewport of [{width:1366,height:768},{width:390,height:800}]){
  test(`seller intelligence remains bounded with reachable controls at ${viewport.width}px`,async({page},testInfo)=>{
    await page.setViewportSize(viewport);const state=await mockWorkspace(page);await openWorkspace(page);const trigger=await openIntelligence(page);await loaded(page);await fit(page);
    await screenshot(page,testInfo,`seller-intelligence-overview-${viewport.width}`);
    if(viewport.width===390){
      await page.locator('#seller-intelligence-range').click();
      const popup=page.locator('.ant-picker-dropdown:visible');await expect(popup).toBeVisible();
      const bounds=await popup.evaluate(node=>{const r=node.getBoundingClientRect();return {left:r.left,right:r.right,width:innerWidth};});
      expect(bounds.left).toBeGreaterThanOrEqual(-1);expect(bounds.right).toBeLessThanOrEqual(bounds.width+1);
      await expect(popup.getByText('Last 7 days',{exact:true})).toBeInViewport({ratio:1});
      await screenshot(page,testInfo,'seller-intelligence-calendar-390');
      await page.keyboard.press('Escape');await expect(popup).not.toBeVisible();await expect(dialog(page)).toBeVisible();
    }
    await sectionOf(page,'gms').scrollIntoViewIfNeeded();await expect(sectionOf(page,'gms')).toContainText('INR 2,16,652.25');
    await expect(sectionOf(page,'gms')).toContainText('Customer returns');await fit(page);
    await screenshot(page,testInfo,`seller-intelligence-gms-${viewport.width}`);
    await isolatedObservations(page,'gms','Daily GMS ordered revenue',['orderedRevenue']);
    await screenshot(page,testInfo,`seller-intelligence-gms-isolated-observations-${viewport.width}`);
    await sectionOf(page,'ads').scrollIntoViewIfNeeded();await expect(sectionOf(page,'ads')).toContainText('TACoS');await expect(sectionOf(page,'ads')).toContainText('10%');
    await expect(sectionOf(page,'ads')).not.toContainText('1000.0000000000');await fit(page);
    await screenshot(page,testInfo,`seller-intelligence-ads-${viewport.width}`);
    await isolatedObservations(page,'ads','Daily advertising sales and spend',['totalSales','spend']);
    await screenshot(page,testInfo,`seller-intelligence-ads-isolated-observations-${viewport.width}`);
    await sectionOf(page,'targets').scrollIntoViewIfNeeded();await expect(sectionOf(page,'targets')).toContainText('Observed partial actual: INR 1,000.00');
    await screenshot(page,testInfo,`seller-intelligence-targets-${viewport.width}`);
    await sectionOf(page,'tasks').scrollIntoViewIfNeeded();await expect(sectionOf(page,'tasks')).toContainText('Resolve missing listing images');await fit(page);
    expect(await page.getByTestId('seller-intelligence-scroll').evaluate(node=>node.scrollTop)).toBeGreaterThan(0);
    await screenshot(page,testInfo,`seller-intelligence-operations-${viewport.width}`);
    await page.keyboard.press('Escape');await expect(dialog(page)).not.toBeVisible();await expect(trigger).toBeFocused();
    expect(state.calls).toHaveLength(1);expect(state.calls[0]).toEqual({startDate:'2026-11-01',endDate:'2026-11-30',targetPage:'1'});
  });
}

test('mobile reporting presets remain fully visible and apply their dates without clipped controls',async({page},testInfo)=>{
  await page.setViewportSize({width:390,height:800});
  const state=await mockWorkspace(page);await openWorkspace(page);await openIntelligence(page);await loaded(page);
  await page.locator('#seller-intelligence-range').click();
  const popup=page.locator('.ant-picker-dropdown:visible');await expect(popup).toBeVisible();
  for(const label of ['Today','Yesterday','Last 7 days','Last 30 days','This month','Previous month']){
    const option=popup.getByText(label,{exact:true});
    await expect(option).toBeVisible();await expect(option).toBeInViewport({ratio:1});
    const text=await option.evaluate(node=>{
      const range=document.createRange();range.selectNodeContents(node);
      const rect=node.getBoundingClientRect();
      return {clientWidth:node.clientWidth,scrollWidth:node.scrollWidth,clientHeight:node.clientHeight,scrollHeight:node.scrollHeight,
        bounds:{left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom},
        textRects:Array.from(range.getClientRects()).filter(value=>value.width>0&&value.height>0)
          .map(value=>({left:value.left,right:value.right,top:value.top,bottom:value.bottom}))};
    });
    expect(text.scrollWidth,`${label} must fit horizontally`).toBeLessThanOrEqual(text.clientWidth+1);
    expect(text.scrollHeight,`${label} must fit vertically`).toBeLessThanOrEqual(text.clientHeight+1);
    expect(text.textRects.length,`${label} must render its text`).toBeGreaterThan(0);
    for(const rect of text.textRects){
      expect(rect.left,`${label} text left`).toBeGreaterThanOrEqual(text.bounds.left-1);
      expect(rect.right,`${label} text right`).toBeLessThanOrEqual(text.bounds.right+1);
      expect(rect.top,`${label} text top`).toBeGreaterThanOrEqual(text.bounds.top-1);
      expect(rect.bottom,`${label} text bottom`).toBeLessThanOrEqual(text.bounds.bottom+1);
    }
  }
  const preset=popup.getByText('Last 7 days',{exact:true});
  await expect(preset).toBeVisible();await expect(preset).toBeInViewport({ratio:1});
  const bounds=await preset.boundingBox();expect(bounds.width).toBeGreaterThanOrEqual(48);expect(bounds.height).toBeGreaterThanOrEqual(20);
  await screenshot(page,testInfo,'seller-intelligence-mobile-usable-calendar');
  await preset.click();await expect(popup).not.toBeVisible();await loaded(page);await fit(page);
  await expect.poll(()=>state.calls.length).toBe(2);
  expect(state.calls.at(-1)).toEqual({startDate:'2026-11-24',endDate:'2026-11-30',targetPage:'1'});
  await expect(dialog(page)).toContainText('Performance: 24 Nov 2026 to 30 Nov 2026');
  await screenshot(page,testInfo,'seller-intelligence-mobile-applied-preset');
});

test('loading and fatal failure preserve an actionable retry and do not display stale metrics',async({page},testInfo)=>{
  const hold=deferred(),state=await mockWorkspace(page,{hold,fail:true});await openWorkspace(page);await openIntelligence(page);
  await expect(page.getByRole('status',{name:'Loading seller intelligence',exact:true})).toBeVisible();await fit(page);
  hold.release();await expect(dialog(page)).toContainText('Seller intelligence could not reach the reporting database.');
  await expect(sectionOf(page,'gms')).toHaveCount(0);await screenshot(page,testInfo,'seller-intelligence-fatal-error');
  state.fail=false;state.hold=null;await dialog(page).getByRole('button',{name:'Retry seller intelligence',exact:true}).click();await loaded(page);
  expect(state.calls).toHaveLength(2);
});

test('partial source failure keeps other evidence and restricted sections expose no source action',async({page},testInfo)=>{
  const state=await mockWorkspace(page,{transform:data=>{
    data.sections.ads=section(null,'unavailable','Advertising reports are temporarily unavailable. Retry the snapshot.');
    data.sections.gms=section(null,'restricted','Your account does not have access to this source.');data.permissions.gms=false;
    data.sections.catalog=section(null,'not_applicable','No catalog source is configured for this seller.');
    data.health={...data.health,status:'unknown',score:null,assessmentComplete:false,missingSections:['gms','ads','catalog'],risks:[]};return data;
  }});
  await openWorkspace(page);await openIntelligence(page);await loaded(page);
  await expect(sectionOf(page,'health')).toContainText('N/A');await expect(sectionOf(page,'health')).toContainText('The assessment is incomplete.');
  await expect(sectionOf(page,'gms').getByRole('button',{name:/Open GMS Tracker/})).toHaveCount(0);
  await expect(sectionOf(page,'gms')).not.toContainText('INR 2,16,652.25');
  await sectionOf(page,'ads').scrollIntoViewIfNeeded();await expect(sectionOf(page,'ads')).toContainText('Advertising reports are temporarily unavailable.');
  await screenshot(page,testInfo,'seller-intelligence-partial-sources');
  await sectionOf(page,'tasks').scrollIntoViewIfNeeded();await expect(sectionOf(page,'tasks')).toContainText('Resolve missing listing images');
  state.transform=null;await sectionOf(page,'ads').getByRole('button',{name:'Retry seller intelligence',exact:true}).click();await loaded(page);
  await expect(sectionOf(page,'gms')).toContainText('INR 2,16,652.25');
});

test('empty seller evidence does not show zero revenue or a healthy score',async({page},testInfo)=>{
  await mockWorkspace(page,{transform:data=>{
    for(const key of ['gms','ads','targets','catalog','tasks'])data.sections[key]=section(null,'empty','No observations were found.');
    data.health={...data.health,status:'unknown',score:null,observedWeight:0,assessmentComplete:false,missingSections:['catalog','gms','ads'],risks:[]};return data;
  }});
  await openWorkspace(page);await openIntelligence(page);await loaded(page);
  await expect(sectionOf(page,'health')).toContainText('Insufficient evidence');await expect(sectionOf(page,'health')).toContainText('N/A');
  await expect(sectionOf(page,'gms')).toContainText('No records');await expect(sectionOf(page,'gms')).not.toContainText('INR 0.00');
  await screenshot(page,testInfo,'seller-intelligence-empty');
});

test('target pagination retains server totals and retries a failed page without presenting old targets as current',async({page})=>{
  const state=await mockWorkspace(page,{targets:Array.from({length:7},(_,i)=>target(i+1))});await openWorkspace(page);await openIntelligence(page);await loaded(page);
  const targets=sectionOf(page,'targets');await targets.scrollIntoViewIfNeeded();await expect(targets.locator('article')).toHaveCount(5);await expect(targets).toContainText('7 target plans');
  await targets.locator('.ant-pagination-next').getByRole('button').click();
  await expect(targets.locator('article')).toHaveCount(2);expect(state.calls.at(-1).targetPage).toBe('2');
  state.fail=true;await targets.locator('.ant-pagination-prev').getByRole('button').click();await expect(targets).toContainText('Targets could not be refreshed');
  await expect(targets.locator('article')).toHaveCount(0);await expect(sectionOf(page,'gms')).toContainText('INR 2,16,652.25');
  state.fail=false;await targets.getByRole('button',{name:'Retry seller intelligence',exact:true}).click();await expect(targets.locator('article')).toHaveCount(5);
});

test('changing the reporting range aborts the earlier request and ignores its late response',async({page})=>{
  const hold=deferred(),state=await mockWorkspace(page,{hold});await openWorkspace(page);await openIntelligence(page);
  await expect.poll(()=>state.calls.length).toBe(1);
  state.hold=null;await page.locator('#seller-intelligence-range').click();await page.getByText('Last 7 days',{exact:true}).click();
  await loaded(page);expect(state.calls.at(-1)).toEqual({startDate:'2026-11-24',endDate:'2026-11-30',targetPage:'1'});
  await expect(dialog(page)).toContainText('Performance: 24 Nov 2026 to 30 Nov 2026');
  hold.release();await expect.poll(()=>page.evaluate(()=>window.__sellerIntelligenceAborts.length)).toBeGreaterThan(0);
  await expect(dialog(page)).toContainText('Performance: 24 Nov 2026 to 30 Nov 2026');
  await expect(dialog(page)).not.toContainText('Performance: 01 Nov 2026 to 30 Nov 2026');
});

test('access profile changes close intelligence and abort pending reads before restricted results can reappear',async({page})=>{
  const hold=deferred(),state=await mockWorkspace(page,{hold});await openWorkspace(page);await openIntelligence(page);await expect.poll(()=>state.calls.length).toBe(1);
  state.principal={...actor,role:{name:'brand_manager'},permissions:['seller_view'],assignedSellers:[seller._id]};
  await revoke(page);await expect(dialog(page)).not.toBeVisible();
  hold.release();await expect.poll(()=>page.evaluate(()=>window.__sellerIntelligenceAborts.length)).toBeGreaterThan(0);
  await expect(sectionOf(page,'gms')).toHaveCount(0);await expect.poll(()=>state.authCalls).toBeGreaterThan(1);
});

test('a response for the wrong seller is rejected instead of rendering its metrics',async({page})=>{
  await mockWorkspace(page,{transform:data=>({...data,seller:{...data.seller,id:'other-seller'}})});await openWorkspace(page);await openIntelligence(page);
  await expect(dialog(page)).toContainText('does not match this seller and reporting period');await expect(sectionOf(page,'gms')).toHaveCount(0);
});

for(const source of ['gms','ads']){
  test(`${source} source navigation retains seller and dates in the first report request`,async({page})=>{
    const state=await mockWorkspace(page);await openWorkspace(page);await openIntelligence(page);await loaded(page);
    await sectionOf(page,source).getByRole('button',{name:`Open ${source==='gms'?'GMS Tracker':'Ads Intelligence'} for ${seller.name}`,exact:true}).click();
    await expect(dialog(page)).not.toBeVisible();
    const calls=source==='gms'?state.gmsCalls:state.adsCalls;await expect.poll(()=>calls.length).toBeGreaterThan(0);
    expect(calls[0].startDate).toBe('2026-11-01');expect(calls[0].endDate).toBe('2026-11-30');
    if(source==='gms')expect(calls[0].sellerIds).toEqual([seller._id]);else {
      expect(calls[0].sellerId).toBe(seller._id);expect(calls[0].marketplace).toBe('amazon.in');expect(calls[0].currency).toBe('INR');
    }
    expect(calls.every(call=>source==='gms'?JSON.stringify(call.sellerIds)===JSON.stringify([seller._id]):call.sellerId===seller._id)).toBe(true);
  });
}

test('foreign-currency Ads targets and source navigation preserve the configured currency and marketplace',async({page})=>{
  const state=await mockWorkspace(page,{transform:data=>{
    data.sections.ads.data={...data.sections.ads.data,currency:'USD',marketplace:'amazon.com'};
    data.sections.targets=section({items:[{...target(),goalType:'ADS',currency:'USD',marketplace:'amazon.com',targetValue:'10000.00',actual:1000,observedActual:1000,progressPct:10,status:'within_limit'}],pagination:{page:1,limit:5,total:1,totalPages:1}});
    return data;
  }});
  await openWorkspace(page);await openIntelligence(page);await loaded(page);
  await sectionOf(page,'targets').scrollIntoViewIfNeeded();
  await expect(sectionOf(page,'targets')).toContainText('USD 10,000.00');await expect(sectionOf(page,'targets')).toContainText('USD 1,000.00');
  await expect(sectionOf(page,'targets')).not.toContainText('INR');
  await sectionOf(page,'ads').getByRole('button',{name:`Open Ads Intelligence for ${seller.name}`,exact:true}).click();
  await expect.poll(()=>state.adsCalls.length).toBeGreaterThan(0);
  expect(state.adsCalls[0]).toMatchObject({sellerId:seller._id,marketplace:'amazon.com',currency:'USD',startDate:'2026-11-01',endDate:'2026-11-30'});
});

test('task source navigation starts with the exact seller filter and catalog opens the selected seller',async({page})=>{
  const state=await mockWorkspace(page);await openWorkspace(page);await openIntelligence(page);await loaded(page);
  await sectionOf(page,'tasks').getByRole('button',{name:`Open Task operations for ${seller.name}`,exact:true}).click();
  await expect.poll(()=>state.taskCalls.length).toBeGreaterThan(0);expect(state.taskCalls[0].sellerId).toBe(seller._id);
  await openWorkspace(page);await openIntelligence(page);await loaded(page);
  await sectionOf(page,'catalog').getByRole('button',{name:`Open catalog for ${seller.name}`,exact:true}).click();
  await expect(dialog(page)).not.toBeVisible();await expect.poll(()=>state.catalogCalls.length).toBeGreaterThan(0);
});

test('malformed and repeated source filters block report loading until explicitly cleared',async({page})=>{
  const state=await mockWorkspace(page);
  await openWorkspace(page,'/gms-tracker?sellerId=seller-one&startDate=2026-02-31&endDate=2026-03-02');
  await expect(page.getByText('Cannot open seller report',{exact:true})).toBeVisible();expect(state.gmsCalls).toHaveLength(0);
  await page.getByRole('button',{name:'Clear report link',exact:true}).click();await expect.poll(()=>state.gmsCalls.length).toBeGreaterThan(0);
  await openWorkspace(page,'/ads-manager?sellerId=seller-one&sellerId=other&startDate=2026-11-01&endDate=2026-11-30');
  await expect(page.getByText('Cannot open seller report',{exact:true})).toBeVisible();expect(state.adsCalls).toHaveLength(0);
});

test('target source navigation requires both the intelligence grant and the existing target workspace grant',async({page})=>{
  const principal={...actor,permissions:actor.permissions.filter(permission=>permission!=='monthlyreport_view')};
  await mockWorkspace(page,{principal});await openWorkspace(page);await openIntelligence(page);await loaded(page);
  await expect(sectionOf(page,'targets')).toContainText('GMS revenue target');
  await expect(sectionOf(page,'targets').getByRole('button',{name:/Open Target workspace/})).toHaveCount(0);
});
