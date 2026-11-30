import {test,expect} from '@playwright/test';
const user={Id:'dashboard-user',_id:'dashboard-user',role:{name:'brand_manager'},permissions:['dashboard_view'],assignedSellers:['s1']};
const scope={sellerIds:['s1'],unrestricted:false,empty:false,managerId:null};
const pad=n=>String(n).padStart(2,'0');
const localDay=d=>d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
const dayShift=(d,n)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()+n);
function response(start,end,revenue,products=false,manyProducts=false){
 const days=(Date.parse(end)-Date.parse(start))/86400000+1;
 const period={startDate:start,endDate:end,days,granularity:'day',prevStartDate:start,prevEndDate:start};
 const tableData=products?Array.from({length:manyProducts?26:1},(_,i)=>({id:'a'+i,asin:'B'+String(i+1).padStart(9,'0'),sellerId:'s1',sellerName:'Seller with a very long business name for responsive testing',title:manyProducts?'Product '+String(i+1).padStart(2,'0')+' '+('Long product name '.repeat(5)):'Product '+start,rank:i+1,gmsRevenue:revenue-i,gmsUnits:1,share:100,deltaPct:null,sku:'SKU-'+i,category:'Long category',tacos:10})):[];
 return products?{scope,period,tableData,gmsRevenue:revenue,portfolio:{positiveProducts:206,headProducts:145,tailProducts:61,headProductShare:70.39,headRevenueShare:80.01,positiveRevenue:305.03,headRevenue:244.03,tailRevenue:61,top3RevenueShare:33.45,top3Revenue:102.03,observedDays:days,expectedDays:days,unknownProducts:0,unmatchedProducts:0,zeroProducts:0,negativeProducts:0,status:'observed_complete'}}:{scope,period,productsIncluded:false,kpi:[],tableData:[],stats:{totalSellers:1,totalAsins:1,activeAsins:1},labels:[],gms:{revenue,units:1,series:[],unitsSeries:[],coverage:{complete:true,observedDays:days,expectedDays:days},dailyAverage:revenue,asinsWithSales:1},ads:{roas:2,tacos:10,cvr:20,adSales:20,adSpend:10},roasSeries:[2],previous:{},gmsBySeller:[],gmsByMarketplace:[],category:[]};
}
async function mock(page,{failYesterday=false,withOperations=false,manyProducts=false}={}){
 const calls=[];let release;
 const firstProducts=new Promise(r=>{release=r;});
 const yesterday=await page.evaluate(()=>{const d=new Date();d.setDate(d.getDate()-1);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');});
 await page.route('**/socket.io/**',r=>r.abort());
 await page.route('**/api/**',async route=>{
  const u=new URL(route.request().url()),path=u.pathname;
  const send=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(path.endsWith('/auth/me'))return send({success:true,data:withOperations?{...user,permissions:[...user.permissions,'tasks_view','targets_view']}:user});
  if(path.endsWith('/dashboard/options'))return send({success:true,data:{sellers:[{id:'s1',name:'Seller'}],managers:[]}});
  if(path.endsWith('/dashboard/operations')){
   const sellerId=u.searchParams.get('sellerId'),managerId=u.searchParams.get('managerId');
   const effectiveScope={...scope,managerId};
   calls.push({mode:'operations',sellerId,managerId,start:u.searchParams.get('startDate'),end:u.searchParams.get('endDate')});
   const seller={sellerId:'s1',sellerName:'Seller',marketplace:'amazon.in',health:{score:null,observedWeight:30,maxWeight:100,severity:'critical',evidence:{stock:{weight:40,value:null},catalog:{weight:30,value:null},gms:{weight:15,value:28.57},ads:{weight:15,value:14.29}}},catalog:{active:3,knownStock:2,outOfStock:1,oosPct:50,fresh:1,stale:1,unknownScrape:1,lastScrapedAt:'2026-11-28T10:00:00'},sources:{gms:{state:'partial',latestDate:'2026-11-28',observedDays:2,expectedDays:7,lagDays:2},ads:{state:'stale',latestDate:'2026-11-25',observedDays:1,expectedDays:7,lagDays:5}},tasks:withOperations?{open:3,overdue:2,slaBreached:1,completed30d:3,completedWithDue30d:2,onTime30d:1,onTimePct:50,reworked30d:1}:null,sync:null};
   return send({success:true,scope:effectiveScope,data:{asOf:'2026-11-30T10:00:00',sellerCount:1,policy:{minScoreWeight:70},sellers:[seller],riskCount:2,riskCounts:{critical:1,warning:1,info:0},risks:[{id:'s1:stock',code:'stock',sellerId:'s1',sellerName:'Seller',severity:'critical',message:'Last reported stock risk',action:'Review affected listings.',panel:'ops-seller-health'},{id:'s1:ads_stale',code:'ads_stale',sellerId:'s1',sellerName:'Seller',severity:'warning',message:'Advertising report date is stale',action:'Check reporting coverage.',panel:'ops-source-freshness'}]}});
  }
  if(path.endsWith('/dashboard/tasks'))return send({success:true,scope,instances:[{Id:'t1',Title:'Priority example',Status:'ASSIGNED',DashboardStatus:'PENDING',SellerId:'s1',SellerName:'Seller',Priority:'HIGH'}],summary:{total:205,overdue:40,slaBreached:2,slaAtRisk:3,counts:{PENDING:205}}});
  if(path.endsWith('/dashboard/targets'))return send({success:true,scope,data:[{Id:'goal1',SellerId:'s1',SellerName:'Seller',GoalType:'GMS',TotalTargetValue:'1000',overallAchieved:null,observedActual:100,period:{start:'2026-11-01',end:'2026-11-30'},coverage:{coveredDays:1,expectedDays:28},status:'unknown'}]});
  if(path.endsWith('/dashboard')){
   const start=u.searchParams.get('startDate'),end=u.searchParams.get('endDate'),mode=u.searchParams.get('mode');
   calls.push({start,end,mode,sellerId:u.searchParams.get('sellerId'),managerId:u.searchParams.get('managerId'),refresh:u.searchParams.get('refresh')});
   const selected=start===yesterday&&end===yesterday;
   if(selected&&failYesterday)return send({error:'Gateway timeout'},504);
   if(mode==='products'&&!selected)await firstProducts;
   try{return await send(response(start,end,selected?222:111,mode==='products',manyProducts));}catch(e){if(!route.request().failure())throw e;}
  }
  return send({success:true,data:[]});
 });
 return {calls,yesterday,release};
}
const gmsTile=page=>page.locator('.ops-tile').filter({has:page.locator('.ops-tile__label').getByText('GMS',{exact:true})}).locator('.ops-tile__value');
test('overview renders before products and changing the header date rejects old data',async({page})=>{
 const {calls,yesterday,release}=await mock(page);
 try{
  await page.goto('/tests/fixtures/dashboard-range.html');
  await expect(gmsTile(page)).toHaveText('₹111');
  await expect(page.getByText('Loading product analytics',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:/Date range:/}).click();
  await page.getByRole('button',{name:'Yesterday',exact:true}).click();
  await expect(gmsTile(page)).toHaveText('₹222');
  await expect(page.getByText('Product '+yesterday,{exact:true})).toBeVisible();
  expect(calls.filter(c=>c.start===yesterday&&c.end===yesterday).map(c=>c.mode)).toEqual(['overview','products']);
  release();
  await expect(gmsTile(page)).toHaveText('₹222');
 }finally{release();}
});
test('failed range stays actionable and does not retry a gateway timeout',async({page})=>{
 const {calls,yesterday,release}=await mock(page,{failYesterday:true});
 try{
  await page.goto('/tests/fixtures/dashboard-range.html');
  await expect(gmsTile(page)).toHaveText('₹111');
  await page.getByRole('button',{name:/Date range:/}).click();
  await page.getByRole('button',{name:'Yesterday',exact:true}).click();
  await expect(page.getByText(/Dashboard request timed out/).first()).toBeVisible();
  await expect(page.getByRole('button',{name:/Date range:/})).toBeVisible();
  expect(calls.filter(c=>c.start===yesterday&&c.end===yesterday).map(c=>c.mode)).toEqual(['overview']);
 }finally{release();}
});

test('Phase 3 shows independent ratio KPIs, full portfolio and task counts, and unknown target actuals',async({page})=>{
 const {release}=await mock(page,{withOperations:true});
 try{
  await page.goto('/tests/fixtures/dashboard-range.html');
  await expect(gmsTile(page)).toHaveText('₹111');
  const tile=label=>page.locator('.ops-tile').filter({has:page.locator('.ops-tile__label').getByText(label,{exact:true})});
  await expect(tile('TACoS').locator('.ops-tile__value')).toHaveText('10.0%');
  await tile('ROAS').click();
  await expect(page.getByRole('tab',{name:'ROAS',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(page.locator('#ops-tasks')).toContainText('205 workspace instances');
  await expect(page.locator('#ops-tasks')).toContainText('40 overdue');
  await expect(page.locator('#ops-goals')).toContainText('Insufficient coverage');
  await expect(page.locator('#ops-goals')).toContainText('Observed only:');
  release();
  await expect(page.locator('#ops-portfolio')).toContainText('145 / 206');
  await expect(page.locator('#ops-portfolio')).toContainText('Full scoped population');
 }finally{release();}
});

async function assertDashboardFits(page){
 const sizes=await page.getByTestId('dashboard-root').evaluate(root=>{
  const r=root.getBoundingClientRect();
  const panels=[...root.querySelectorAll('.ops-panel,.ops-command-header,.ops-section-nav,.ops-filterbar')].filter(x=>x.getClientRects().length);
  return {left:r.left,right:r.right,width:root.clientWidth,scroll:root.scrollWidth,viewport:window.innerWidth,
    panels:panels.map(x=>({name:x.getAttribute('aria-label')||x.className,left:x.getBoundingClientRect().left,right:x.getBoundingClientRect().right}))};
 });
 expect(sizes.scroll).toBeLessThanOrEqual(sizes.width+2);
 expect(sizes.right).toBeLessThanOrEqual(sizes.viewport+2);
 for(const p of sizes.panels){
  expect(p.left,p.name+' left').toBeGreaterThanOrEqual(sizes.left-2);
  expect(p.right,p.name+' right').toBeLessThanOrEqual(sizes.right+2);
 }
}
for(const width of [1600,1100,768,390]){
 test('Phase 4 executive layout stays contained at '+width+'px',async({page})=>{
  await page.setViewportSize({width,height:950});
  const {release}=await mock(page,{withOperations:true,manyProducts:true});
  release();
  await page.goto('/tests/fixtures/dashboard-range.html');
  await expect(page.getByRole('heading',{name:'Operations Command Center'})).toBeVisible();
  await expect(gmsTile(page)).toHaveText('₹111');
  await expect(page.getByTestId('dashboard-product-table')).toBeVisible();
  await expect(page.locator('.ops-kpi-grid .ops-tile')).toHaveCount(8);
  await expect(page.locator('#ops-tasks')).toContainText('205 workspace instances');
  await assertDashboardFits(page);
  const columns=await page.locator('.ops-kpi-grid').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length);
  const contentWidth=await page.getByTestId('dashboard-root').evaluate(el=>el.clientWidth-parseFloat(getComputedStyle(el).paddingLeft)-parseFloat(getComputedStyle(el).paddingRight));
  expect(columns).toBe(contentWidth>800?4:2);
  // The narrow table scrolls inside its panel; identity stays pinned.
  if(width<=1100){
   const table=page.getByTestId('dashboard-product-table');
   const pinned=table.getByTestId('dashboard-product-pin').first();
   const left=await pinned.evaluate(el=>el.getBoundingClientRect().left);
   const scroll=await table.evaluate(el=>{el.scrollLeft=300;return el.scrollLeft;});
   expect(scroll).toBeGreaterThan(0);
   await expect.poll(()=>pinned.evaluate(el=>el.getBoundingClientRect().left)).toBeCloseTo(left,0);
  }
 });
}
test('Phase 4 product inspection, search, pagination and scope reset',async({page})=>{
 const {release,calls}=await mock(page,{manyProducts:true});release();
 await page.goto('/tests/fixtures/dashboard-range.html');
 await expect(gmsTile(page)).toHaveText('₹111');
 const table=page.getByTestId('dashboard-product-table');
 await expect(table.locator('tbody tr')).toHaveCount(10);
 await page.getByRole('navigation',{name:'Dashboard sections'}).getByRole('button',{name:'Product intelligence'}).click();
 await expect(page.locator('#ops-products')).toBeFocused();
 const open=table.getByRole('button',{name:/Inspect B000000001/});
 await open.focus();await open.press('Enter');
 const dialog=page.getByRole('dialog');
 await expect(dialog).toBeVisible();
 await expect(dialog).toContainText('Product details · B000000001');
 await expect(dialog).toContainText('Copy ASIN');
 await page.keyboard.press('Escape');
 await expect(dialog).not.toBeVisible();
 await page.getByRole('searchbox',{name:'Search top products'}).count().then(async count=>{
  const search=count?page.getByRole('searchbox',{name:'Search top products'}):page.getByRole('textbox',{name:'Search top products'});
  await search.fill('SKU-25');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(table.locator('tbody')).toContainText('B000000026');
  await search.fill('');
 });
 await expect(table.locator('tbody tr')).toHaveCount(10);
 await page.locator('.ops-product-pagination .ant-pagination-item-2').click();
 await expect(table.locator('tbody')).toContainText('B000000011');
 const downloadPromise=page.waitForEvent('download');
 await page.getByRole('button',{name:'Export page CSV'}).click();
 const download=await downloadPromise;
 expect(download.suggestedFilename()).toMatch(/dashboard-products-.*-page-2\.csv$/);
 await page.getByRole('combobox',{name:'Filter by seller'}).click();
 // Ant's virtual Select has separate hidden ARIA options; click its visible row.
 await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:/^Seller$/}).click();
 await expect.poll(()=>calls.some(c=>c.sellerId==='s1'&&c.mode==='overview')).toBeTruthy();
 await page.getByRole('button',{name:'Reset scope'}).click();
 await expect(page.getByRole('button',{name:'Reset scope'})).toBeDisabled();
 await expect(page.getByRole('button',{name:'Sync sources'})).toHaveCount(0);
});

test('Phase 5 manual refresh bypasses financial cache and preserves selected dates and seller',async({page})=>{
 const {release,calls}=await mock(page,{manyProducts:true});release();
 await page.goto('/tests/fixtures/dashboard-range.html');
 await expect(gmsTile(page)).toHaveText('₹111');
 await expect(page.getByTestId('dashboard-product-table')).toBeVisible();
 const initial=calls.find(c=>c.mode==='overview');
 expect(initial).toBeDefined();
 const before=calls.length;
 await page.getByRole('button',{name:'Refresh data'}).click();
 await expect.poll(()=>calls.slice(before).filter(c=>c.refresh==='1').map(c=>c.mode).sort()).toEqual(['overview','products']);
 const refreshed=calls.slice(before).filter(c=>c.refresh==='1');
 expect(refreshed.every(c=>c.start===initial.start&&c.end===initial.end&&c.sellerId===initial.sellerId&&c.managerId===initial.managerId)).toBeTruthy();
 await expect(gmsTile(page)).toHaveText('₹111');
 await expect(page.getByRole('button',{name:'Refresh data'})).toBeEnabled();
});

test('Phase 6 risk triage, freshness, task coverage and seller filtering use scoped live observations',async({page})=>{
 const {release,calls}=await mock(page,{withOperations:true});release();
 await page.goto('/tests/fixtures/dashboard-range.html');
 await expect(gmsTile(page)).toHaveText('₹111');
 const risk=page.locator('#ops-risk-queue');
 await expect(risk.getByText('Last reported stock risk')).toBeVisible();
 await expect(risk.getByText('Advertising report date is stale')).toBeVisible();
 await risk.getByRole('button',{name:'Critical 1'}).click();
 await expect(risk.getByText('Advertising report date is stale')).toHaveCount(0);
 await expect(risk.getByText('Next action: Review affected listings.')).toBeVisible();
 await risk.getByRole('button',{name:'View evidence'}).click();
 await expect(page.locator('#ops-seller-health')).toBeVisible();
 await expect(page.locator('#ops-seller-health')).toContainText('30/100 evidence weight');
 await expect(page.locator('#ops-source-freshness')).toContainText('Stale report date');
 await expect(page.locator('#ops-task-performance')).toContainText('50.0%');
 await expect(page.locator('#ops-task-performance')).toContainText('1 of 2 with due dates');
 await expect(page.locator('#ops-sync-history')).toHaveCount(0);
 await risk.getByRole('button',{name:'Filter seller'}).click();
 await expect.poll(()=>calls.some(x=>x.mode==='operations'&&x.sellerId==='s1')).toBe(true);
 expect(calls.filter(x=>x.mode==='operations').every(x=>x.start===null&&x.end===null)).toBe(true);
});
