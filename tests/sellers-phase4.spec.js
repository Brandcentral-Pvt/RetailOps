import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { Buffer } from 'node:buffer';

const actor = {
  Id: 'onboarding-admin', _id: 'onboarding-admin', firstName: 'Onboarding', lastName: 'Reviewer',
  role: { name: 'admin' }, permissions: ['seller_view','seller_manage','asinmanager_view','asinmanager_import','asinmanager_manage'], assignedSellers: [],
};
const manager = { id: 'manager-1', name: 'Meera Manager', email: 'meera@example.test' };
const initialSeller = {
  _id: 'existing-seller', name: 'Existing Store', sellerId: 'EXISTING-1', marketplace: 'amazon.in',
  status: 'Active', isActive: true, isPriority: false, totalAsins: 12, activeAsins: 12,
  managers: [{ _id: manager.id, firstName: 'Meera', lastName: 'Manager', email: manager.email }],
  createdAt: '2026-11-01T10:00:00', lastScraped: '2026-11-29T10:00:00',
};
const source = 'name,sellerId,marketplace,email,managerIds,managerEmails\nNew Store,NEW-1,amazon.in,new@example.test,manager-1,\n';
const deferred = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
const metadata = batch => { const { rows: _rows, pagination: _pagination, ...value } = batch; return value; };
const makeRows = count => Array.from({length:count},(_,index)=>({
  row:index+2,name:`New Store ${String(index+1).padStart(3,'0')}`,sellerId:`NEW-${index+1}`,
  marketplace:index%2?'ajio':'amazon.in',email:`new${index+1}@example.test`,managers:[manager],errors:[],
}));
function makeBatch({id='batch-1',rows=makeRows(2),status='READY',fileName='sellers.csv'}={}){
  const invalidRows=rows.filter(row=>row.errors.length).length;
  return {id,status,fileName,createdAt:'2026-11-30T09:00:00Z',expiresAt:'2026-12-01T09:00:00Z',completedAt:null,
    summary:{totalRows:rows.length,validRows:rows.length-invalidRows,invalidRows,errorCount:rows.reduce((total,row)=>total+row.errors.length,0),createdCount:0},
    canConfirm:status==='READY',rows,pagination:{page:1,limit:50,total:rows.length,totalPages:Math.ceil(rows.length/50)},result:null};
}
function sliceBatch(batch,params=new URLSearchParams()){
  const limit=Math.min(Number(params.get('limit')||50),100),page=Number(params.get('page')||1);
  return {...batch,rows:batch.rows.slice((page-1)*limit,page*limit),pagination:{page,limit,total:batch.rows.length,totalPages:Math.ceil(batch.rows.length/limit)}};
}
async function mockWorkspace(page,options={}){
  const state={principal:actor,restricted:false,sellers:[initialSeller],batches:[],nextBatch:makeBatch(),
    stages:[],confirms:[],cancels:[],reads:[],listCalls:0,statsCalls:0,authCalls:0,asinListCalls:0,
    failStage:false,failConfirm:false,commitThenFail:false,failHistory:false,holdStage:null,holdConfirm:null,holdRead:null,
    lookups:[],failLookup:false,catalogSellers:[],catalogUploads:[],catalogUploadError:null,holdCatalogUpload:null,completedCatalogUploads:0,...options};
  await page.route('**/socket.io/**',route=>route.abort());
  await page.routeWebSocket('**/socket.io/**',socket=>socket.close());
  await page.addInitScript(()=>{
    localStorage.setItem('retailops_onboarding_complete','true');
    window.__sellerImportAborts=[];
    const original=window.fetch;
    window.fetch=function(input,options={}){
      const url=new URL(typeof input==='string'?input:input.url,location.href);
      if(url.pathname.startsWith('/api/sellers/imports')&&options.signal)options.signal.addEventListener('abort',()=>window.__sellerImportAborts.push(url.pathname),{once:true});
      return original.call(this,input,options);
    };
  });
  await page.route('**/api/**',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname,method=request.method();
    const send=(data,status=200)=>route.fulfill({status,json:{success:true,data}});
    const error=(message,status=503,extra={})=>route.fulfill({status,json:{success:false,error:message,...extra}});
    if(path==='/api/auth/me'){
      state.authCalls++;
      return send(state.restricted?{...actor,role:{name:'brand_manager'},permissions:['seller_view'],assignedSellers:['existing-seller']}:state.principal);
    }
    if(path==='/api/sellers/imports/template')return route.fulfill({status:200,headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="seller-onboarding-template.csv"'},body:source});
    if(path==='/api/sellers/imports'&&method==='POST'){
      state.stages.push(request.postDataJSON());
      const hold=state.holdStage;if(hold)await hold.promise;
      try{
        if(state.failStage)return await error('File validation is temporarily unavailable. Retry validation.');
        const batch=structuredClone(state.nextBatch);state.batches.unshift(batch);
        return await send(sliceBatch(batch),201);
      }catch(cause){if(!hold&&!request.failure())throw cause;}
      return;
    }
    if(path==='/api/sellers/imports'&&method==='GET'){
      state.reads.push({kind:'history'});
      if(state.failHistory)return error('Import history is temporarily unavailable.');
      return send({items:state.batches.map(metadata),pagination:{page:1,limit:25,total:state.batches.length,totalPages:state.batches.length?1:0}});
    }
    const match=path.match(/^\/api\/sellers\/imports\/([^/]+)(?:\/(confirm|cancel|errors))?$/);
    if(match){
      const [,id,action]=match,batch=state.batches.find(value=>value.id===id);
      if(!batch)return error('Import batch not found.',404);
      if(action==='errors'){
        if(['CANCELLED','EXPIRED'].includes(batch.status))return error('The source rows are no longer retained for this batch.',409);
        return route.fulfill({status:200,headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="seller-onboarding-errors.csv"'},body:'\ufeff"CSV Record","Seller ID","Column","Remarks"\r\n"3","BAD-2","email","Enter a valid email address."\r\n'});
      }
      if(action==='cancel'){
        state.cancels.push(id);batch.status='CANCELLED';batch.canConfirm=false;batch.rows=[];return send(sliceBatch(batch));
      }
      if(action==='confirm'){
        state.confirms.push({id,payload:request.postDataJSON()});
        const hold=state.holdConfirm;if(hold)await hold.promise;
        if(state.failConfirm&&!state.commitThenFail)return error('Confirmation response was interrupted. Check the batch status before retrying.');
        if(batch.status!=='COMPLETED'){
          batch.status='COMPLETED';batch.canConfirm=false;batch.completedAt='2026-11-30T09:05:00Z';
          batch.result={createdCount:batch.rows.length,sellerIds:batch.rows.map((_,index)=>`created-${index+1}`)};
          batch.summary.createdCount=batch.rows.length;
          batch.rows=batch.rows.map((row,index)=>({...row,createdSellerId:batch.result.sellerIds[index]}));
          state.sellers.push(...batch.rows.map(row=>({...initialSeller,_id:row.createdSellerId,name:row.name,sellerId:row.sellerId,marketplace:row.marketplace,totalAsins:0,activeAsins:0})));
        }
        if(state.commitThenFail){state.commitThenFail=false;return error('Confirmation response was interrupted. Check the batch status before retrying.');}
        return send(sliceBatch(batch),201);
      }
      state.reads.push({kind:'batch',id,params:Object.fromEntries(url.searchParams)});
      const hold=state.holdRead;if(hold)await hold.promise;
      try{return await send(sliceBatch(batch,url.searchParams));}catch(cause){if(!hold&&!request.failure())throw cause;}
      return;
    }
    if(path==='/api/sellers/options')return send([{_id:manager.id,firstName:'Meera',lastName:'Manager',email:manager.email,role:{name:'brand_manager'}}]);
    if(path==='/api/sellers/stats'){
      state.statsCalls++;const count=state.sellers.length;
      return send({totalStores:count,activeStores:count,pausedStores:0,totalAsins:12,activeAsins:12,marketplaces:1,activeToday:0,
        marketplaceBreakdown:[{marketplace:'amazon.in',stores:count,activeStores:count,pausedStores:0,totalAsins:12,activeAsins:12}],
        freshness:{within24Hours:0,oneToSevenDays:1,olderThanSevenDays:0,neverSynced:count-1,futureDated:0},asOf:'2026-11-30T12:00:00'});
    }
    if(path==='/api/sellers'){
      if(url.searchParams.get('status')==='Active'&&url.searchParams.has('marketplace')){
        state.lookups.push(Object.fromEntries(url.searchParams));
        if(state.failLookup)return error('Seller lookup unavailable.');
        const search=(url.searchParams.get('search')||'').toLowerCase(),market=url.searchParams.get('marketplace');
        const rows=(state.catalogSellers.length?state.catalogSellers:state.sellers).filter(seller=>seller.status==='Active'&&seller.marketplace===market&&(!search||`${seller.name} ${seller.sellerId}`.toLowerCase().includes(search)));
        const pageNumber=Number(url.searchParams.get('page')||1),limit=Number(url.searchParams.get('limit')||50);
        return send({sellers:rows.slice((pageNumber-1)*limit,pageNumber*limit),pagination:{page:pageNumber,limit,total:rows.length,totalPages:Math.ceil(rows.length/limit),sortBy:'name',sortOrder:'asc'}});
      }
      state.listCalls++;const rows=state.sellers;
      return send({sellers:rows,pagination:{page:1,limit:50,total:rows.length,totalPages:1,sortBy:'name',sortOrder:'asc'}});
    }
    if(path.startsWith('/api/sellers/')&&method==='GET'){
      const id=path.split('/').at(-1),seller=[...state.sellers,...state.catalogSellers].find(value=>value._id===id);
      if(!seller)return error('Seller not found.',404);
      state.reads.push({kind:'seller',id,params:Object.fromEntries(url.searchParams)});
      return route.fulfill({status:200,json:{seller,asins:[],pagination:{page:1,limit:1,total:0,totalPages:0}}});
    }
    if(path.startsWith('/api/asins/seller/'))return route.fulfill({status:200,json:{asins:[],pagination:{page:1,limit:50,total:0,totalPages:0},catalogTotal:0}});
    if(path==='/api/asins'){
      state.asinListCalls++;
      return route.fulfill({status:200,json:{asins:[],pagination:{page:1,limit:25,total:0,totalPages:0},globalHistoryDates:[],months:[]}});
    }
    if(path==='/api/asins/filters')return send({categories:[],brands:[],scrapeStatuses:[],statuses:[],tags:[]});
    if(path==='/api/asins/stats')return route.fulfill({status:200,json:{total:12}});
    if(path==='/api/bulk/catalog-sync'&&method==='POST'){
      state.catalogUploads.push({path,body:request.postDataBuffer()?.toString('utf8')||''});
      const hold=state.holdCatalogUpload;if(hold)await hold.promise;
      try{
        if(state.catalogUploadError)return await route.fulfill({status:400,json:{error:state.catalogUploadError}});
        return await route.fulfill({status:200,json:{success:true,total:1,created:1,updated:0,skipped:0,errors:[],message:'Catalog import completed.'}});
      }catch(cause){if(!hold&&!request.failure())throw cause;}
      finally{state.completedCatalogUploads++;}
      return;
    }
    return send([]);
  });
  return state;
}

const dialog=page=>page.getByRole('dialog',{name:'Import sellers',exact:true});
async function openWorkspace(page){
  await page.goto('/tests/fixtures/sellers-phase3.html');
  await expect(page.getByTestId('seller-table').getByText('Existing Store',{exact:true})).toBeVisible({timeout:20000});
}
async function openImport(page){
  const trigger=page.getByRole('button',{name:'Import sellers',exact:true});await trigger.click();
  await expect(dialog(page)).toBeVisible();return trigger;
}
async function validate(page,fileName='sellers.csv'){
  await dialog(page).getByLabel('Seller CSV file',{exact:true}).setInputFiles({name:fileName,mimeType:'text/csv',buffer:Buffer.from(source)});
  await dialog(page).getByRole('button',{name:'Validate file',exact:true}).click();
  await expect(page.getByTestId('seller-import-rows')).toBeVisible();
}
async function fit(page){
  const bounds=await dialog(page).evaluate(node=>{const r=node.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight};});
  expect(bounds.left).toBeGreaterThanOrEqual(-1);expect(bounds.right).toBeLessThanOrEqual(bounds.width+1);
  expect(bounds.top).toBeGreaterThanOrEqual(-1);expect(bounds.bottom).toBeLessThanOrEqual(bounds.height+1);
  const workspace=await page.getByTestId('seller-import-workspace').evaluate(node=>({width:node.clientWidth,scroll:node.scrollWidth}));
  expect(workspace.scroll).toBeLessThanOrEqual(workspace.width+1);
  await expect(page.getByTestId('seller-import-footer')).toBeInViewport({ratio:1});
}
async function screenshot(page,testInfo,name){await page.screenshot({path:testInfo.outputPath(`${name}.png`),animations:'disabled'});}
async function revoke(page){await page.evaluate(async()=>{const{getSocket}=await import('/src/services/realtimeService.ts');getSocket().emitEvent(['access_profile_changed',{}]);});}

for(const viewport of [{width:1366,height:768},{width:390,height:800}]){
  test(`seller onboarding review stays bounded and restores focus at ${viewport.width}px`,async({page},testInfo)=>{
    await page.setViewportSize(viewport);
    const state=await mockWorkspace(page,{nextBatch:makeBatch({rows:makeRows(60)})});
    await openWorkspace(page);const trigger=await openImport(page);
    await fit(page);
    await screenshot(page,testInfo,`seller-onboarding-file-${viewport.width}`);
    const downloadPromise=page.waitForEvent('download');
    await dialog(page).getByRole('button',{name:'Download CSV template',exact:true}).click();
    const download=await downloadPromise;expect(download.suggestedFilename()).toMatch(/\.csv$/);
    expect(await readFile(await download.path(),'utf8')).toContain('name,sellerId,marketplace');
    await validate(page);await fit(page);
    expect(state.stages).toEqual([{fileName:'sellers.csv',csv:source}]);
    await expect(page.getByTestId('seller-import-rows')).toContainText('NEW-1');
    await expect(dialog(page).getByRole('button',{name:'Confirm import',exact:true})).toBeInViewport({ratio:1});
    await screenshot(page,testInfo,`seller-onboarding-review-${viewport.width}`);
    const scroll=page.getByTestId('seller-import-scroll');
    const geometry=await scroll.evaluate(node=>{node.scrollTop=node.scrollHeight;return {height:node.clientHeight,scrollHeight:node.scrollHeight,scrollTop:node.scrollTop};});
    expect(geometry.height).toBeGreaterThan(100);
    if(geometry.scrollHeight>geometry.height+1)expect(geometry.scrollTop).toBeGreaterThan(0);
    await screenshot(page,testInfo,`seller-onboarding-pagination-${viewport.width}`);
    await page.getByTestId('seller-import-rows').locator('.ant-pagination-next').getByRole('button').click();
    await expect(page.getByTestId('seller-import-rows').locator('tbody tr[data-row-key]')).toHaveCount(10);
    await expect(page.getByTestId('seller-import-rows')).toContainText('NEW-51');
    expect(state.reads.some(read=>read.kind==='batch'&&read.params?.page==='2')).toBe(true);
    await page.keyboard.press('Escape');await expect(dialog(page)).not.toBeVisible();await expect(trigger).toBeFocused();
    expect(state.confirms).toHaveLength(0);
  });
}

test('invalid server preview shows source errors and downloads a usable report without confirming',async({page},testInfo)=>{
  const rows=makeRows(2);rows[1]={...rows[1],sellerId:'BAD-2',errors:[{column:'email',code:'invalid_email',message:'Enter a valid email address.'}]};
  const state=await mockWorkspace(page,{nextBatch:makeBatch({rows,status:'INVALID'})});
  await openWorkspace(page);await openImport(page);await validate(page);
  await expect(page.getByTestId('seller-import-rows')).toContainText('Enter a valid email address.');
  await expect(dialog(page).getByRole('button',{name:'Confirm import',exact:true})).toHaveCount(0);
  const downloadPromise=page.waitForEvent('download');await dialog(page).getByRole('button',{name:'Download error CSV',exact:true}).click();
  const download=await downloadPromise;expect(await readFile(await download.path(),'utf8')).toContain('"3","BAD-2","email","Enter a valid email address."');
  await screenshot(page,testInfo,'seller-onboarding-invalid');
  await dialog(page).getByRole('button',{name:'New file',exact:true}).click();
  await expect(dialog(page).getByRole('button',{name:'Validate file',exact:true})).toBeDisabled();
  await expect(page.getByTestId('seller-import-rows')).toHaveCount(0);
  expect(state.confirms).toHaveLength(0);
});

test('preview errors remain actionable and retry uses the selected source file',async({page})=>{
  const state=await mockWorkspace(page,{failStage:true});await openWorkspace(page);await openImport(page);
  await dialog(page).getByLabel('Seller CSV file',{exact:true}).setInputFiles({name:'sellers.csv',mimeType:'text/csv',buffer:Buffer.from(source)});
  await dialog(page).getByRole('button',{name:'Validate file',exact:true}).click();
  await expect(dialog(page)).toContainText('File validation is temporarily unavailable. Retry validation.');
  expect(state.confirms).toHaveLength(0);state.failStage=false;
  await dialog(page).getByRole('button',{name:'Validate file',exact:true}).click();
  await expect(page.getByTestId('seller-import-rows')).toBeVisible();expect(state.stages).toHaveLength(2);
});

test('pending confirmation prevents duplicate writes and completion refreshes the directory and persisted history',async({page},testInfo)=>{
  const hold=deferred(),state=await mockWorkspace(page,{holdConfirm:hold});
  try {
    await openWorkspace(page);await openImport(page);await validate(page);
    const listsBefore=state.listCalls,statsBefore=state.statsCalls;
    await dialog(page).getByRole('button',{name:'Confirm import',exact:true}).click();
    await expect.poll(()=>state.confirms.length).toBe(1);
    await page.keyboard.press('Escape');await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).getByRole('button',{name:'Confirm import',exact:true})).toBeDisabled();
    await expect(page.getByTestId('seller-import-footer').getByRole('button',{name:'Close seller import',exact:true})).toBeDisabled();
    hold.release();await expect(dialog(page)).toContainText('Seller import completed');
    await expect.poll(()=>state.listCalls).toBeGreaterThan(listsBefore);await expect.poll(()=>state.statsCalls).toBeGreaterThan(statsBefore);
    expect(state.confirms).toHaveLength(1);expect(state.confirms[0].payload).not.toHaveProperty('rows');
    await screenshot(page,testInfo,'seller-onboarding-completed');
    await dialog(page).getByRole('tab',{name:'My import history',exact:true}).click();
    await expect(page.getByTestId('seller-import-history')).toContainText('sellers.csv');
    await expect(page.getByTestId('seller-import-history')).toContainText('Completed');
  } finally { hold.release(); }
});

test('an uncertain confirmation reconciles the persisted result without a second write',async({page})=>{
  const state=await mockWorkspace(page,{commitThenFail:true});await openWorkspace(page);await openImport(page);await validate(page);
  await dialog(page).getByRole('button',{name:'Confirm import',exact:true}).click();
  await expect(dialog(page)).toContainText('Seller import completed');expect(state.confirms).toHaveLength(1);
  expect(state.reads.some(read=>read.kind==='batch'&&read.id==='batch-1')).toBe(true);
  expect(state.sellers).toHaveLength(3);
});

test('a cancelled invalid batch retains its summary and history without offering an unavailable error download',async({page})=>{
  const rows=makeRows(2);rows[1].errors=[{column:'email',code:'invalid_email',message:'Enter a valid email address.'}];
  const state=await mockWorkspace(page,{nextBatch:makeBatch({rows,status:'INVALID'})});await openWorkspace(page);await openImport(page);await validate(page);
  await expect(dialog(page).getByRole('button',{name:'Download error CSV',exact:true})).toBeVisible();
  await dialog(page).getByRole('button',{name:'Cancel batch',exact:true}).click();
  await expect(dialog(page)).toContainText('Batch cancelled');expect(state.cancels).toEqual(['batch-1']);
  await expect(dialog(page).getByRole('button',{name:'Confirm import',exact:true})).toHaveCount(0);
  await expect(dialog(page).getByRole('button',{name:'Download error CSV',exact:true})).toHaveCount(0);
  await expect(dialog(page).getByText('Source rows',{exact:true}).locator('..')).toHaveText('Source rows2');
  await expect(dialog(page).getByText('Rows to correct',{exact:true}).locator('..')).toHaveText('Rows to correct1');
  await expect(page.getByTestId('seller-import-rows')).toHaveCount(0);
  await dialog(page).getByRole('tab',{name:'My import history',exact:true}).click();
  await expect(page.getByTestId('seller-import-history')).toContainText('Cancelled');
  expect(state.confirms).toHaveLength(0);
});

test('an expired invalid preview preserves its summary while removing unusable source actions',async({page})=>{
  const rows=makeRows(2);rows[1].errors=[{column:'email',code:'invalid_email',message:'Enter a valid email address.'}];
  const state=await mockWorkspace(page,{nextBatch:makeBatch({rows,status:'INVALID'})});
  await openWorkspace(page);await openImport(page);await validate(page);
  await expect(dialog(page).getByRole('button',{name:'Download error CSV',exact:true})).toBeVisible();
  Object.assign(state.batches[0],{status:'EXPIRED',canConfirm:false,rows:[]});
  await dialog(page).getByRole('button',{name:'Refresh status',exact:true}).click();
  await expect(dialog(page)).toContainText('Batch expired');
  await expect(dialog(page).getByText('Source rows',{exact:true}).locator('..')).toHaveText('Source rows2');
  await expect(dialog(page).getByText('Rows to correct',{exact:true}).locator('..')).toHaveText('Rows to correct1');
  await expect(dialog(page).getByRole('button',{name:'Download error CSV',exact:true})).toHaveCount(0);
  await expect(dialog(page).getByRole('button',{name:'Confirm import',exact:true})).toHaveCount(0);
  await expect(dialog(page).getByRole('button',{name:'Cancel batch',exact:true})).toHaveCount(0);
  await expect(page.getByTestId('seller-import-rows')).toHaveCount(0);
  expect(state.confirms).toHaveLength(0);
});

test('access revocation closes onboarding and aborts its pending read before a late result can return',async({page})=>{
  const state=await mockWorkspace(page);await openWorkspace(page);await openImport(page);await validate(page);
  const hold=deferred();state.holdRead=hold;
  try {
    await dialog(page).getByRole('button',{name:'Refresh status',exact:true}).click();
    await expect.poll(()=>state.reads.filter(read=>read.kind==='batch').length).toBeGreaterThan(0);
    state.restricted=true;await revoke(page);await expect(dialog(page)).not.toBeVisible();
    await expect.poll(()=>page.evaluate(()=>window.__sellerImportAborts.length)).toBeGreaterThan(0);
    hold.release();await expect(page.getByRole('button',{name:'Import sellers',exact:true})).toHaveCount(0);
    expect(state.confirms).toHaveLength(0);
  } finally { hold.release(); }
});

test('seller viewers do not receive onboarding actions',async({page})=>{
  await mockWorkspace(page,{restricted:true});await openWorkspace(page);
  await expect(page.getByRole('button',{name:'Import sellers',exact:true})).toHaveCount(0);
});

test('Ajio row imports hydrate the exact seller and keep the Ajio catalog context',async({page},testInfo)=>{
  const ajio={...initialSeller,_id:'ajio-seller',name:'Ajio Store',sellerId:'AJIO-MERCHANT',marketplace:'ajio'};
  const state=await mockWorkspace(page,{sellers:[initialSeller,ajio]});await openWorkspace(page);
  await page.getByRole('button',{name:'Actions for Ajio Store',exact:true}).click();
  // Activate the exact action without racing the popup's scale/placement animation.
  const importAction=page.getByRole('menuitem',{name:'Import catalog',exact:true});
  await expect(importAction).toBeVisible();await importAction.focus();await expect(importAction).toBeFocused();
  await importAction.press('Enter');
  const bulk=page.getByRole('dialog',{name:'Inventory Bulk Import',exact:true});await expect(bulk).toBeVisible();
  await expect(bulk.getByRole('button',{name:'Ajio Catalog',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(bulk.getByRole('button',{name:'Amazon marketplace',exact:true})).toBeDisabled();
  await expect(bulk.getByRole('combobox',{name:'Target seller',exact:true})).toBeEnabled();
  await expect(bulk).toContainText('Ajio Store (AJIO-MERCHANT)');
  await expect.poll(()=>state.reads.some(read=>read.kind==='seller'&&read.id==='ajio-seller'&&read.params.limit==='1')).toBe(true);
  await expect.poll(()=>state.lookups.some(query=>query.marketplace==='ajio'&&query.status==='Active'&&query.limit==='50')).toBe(true);
  await screenshot(page,testInfo,'seller-catalog-import-ajio');
  await page.keyboard.press('Escape');await expect(bulk).not.toBeVisible();
  await page.getByRole('button',{name:'Open catalog for Ajio Store',exact:true}).click();
  const catalog=page.getByRole('dialog',{name:'Catalog: Ajio Store',exact:true});await expect(catalog).toBeVisible();
  const trigger=catalog.getByRole('button',{name:'Import catalog',exact:true});await trigger.click();
  await expect(bulk).toBeVisible();
  await expect(bulk.getByRole('button',{name:'Ajio Catalog',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.keyboard.press('Escape');await expect(bulk).not.toBeVisible();
  await expect(catalog).toBeVisible();await expect(trigger).toBeFocused();
});

test('catalog target lookup reports errors, pages results and searches beyond the former 500-seller cutoff',async({page})=>{
  const catalogSellers=Array.from({length:701},(_,index)=>({...initialSeller,_id:`remote-${index+1}`,name:`Remote Store ${index+1}`,sellerId:`REMOTE-${index+1}`}));
  const state=await mockWorkspace(page,{catalogSellers,failLookup:true});await openWorkspace(page);
  await page.getByRole('region',{name:'Seller filters',exact:true}).last().getByRole('button',{name:/Import catalog$/}).click();
  const bulk=page.getByRole('dialog',{name:'Inventory Bulk Import',exact:true});
  await expect(bulk.getByRole('button',{name:'Retry seller lookup',exact:true})).toBeVisible();
  state.failLookup=false;await bulk.getByRole('button',{name:'Retry seller lookup',exact:true}).click();
  await expect(bulk.getByRole('button',{name:'Load more sellers',exact:true})).toBeVisible();
  await bulk.getByRole('button',{name:'Load more sellers',exact:true}).click();
  await expect.poll(()=>state.lookups.some(query=>query.page==='2'&&query.limit==='50')).toBe(true);
  const picker=bulk.getByRole('combobox',{name:'Target seller',exact:true});await picker.fill('Remote Store 701');
  await expect.poll(()=>state.lookups.some(query=>query.search==='Remote Store 701'&&query.page==='1'&&query.status==='Active')).toBe(true);
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:'Remote Store 701 (REMOTE-701)'}).click();
  await expect(bulk).toContainText('Remote Store 701 (REMOTE-701)');
  expect(state.lookups.every(query=>Number(query.limit)<=50)).toBe(true);
});

test('restricted catalog importers cannot use global upload and unsupported Myntra rows have no file-import action',async({page})=>{
  const myntra={...initialSeller,_id:'myntra-seller',name:'Myntra Store',sellerId:'MYNTRA-MERCHANT',marketplace:'myntra'};
  await mockWorkspace(page,{principal:{...actor,role:{name:'brand_manager'},assignedSellers:['existing-seller','myntra-seller']},sellers:[initialSeller,myntra]});
  await openWorkspace(page);
  await page.getByRole('button',{name:'Actions for Myntra Store',exact:true}).click();
  await expect(page.getByRole('menuitem',{name:'Import catalog',exact:true})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('region',{name:'Seller filters',exact:true}).last().getByRole('button',{name:/Import catalog$/}).click();
  const bulk=page.getByRole('dialog',{name:'Inventory Bulk Import',exact:true});await expect(bulk).toBeVisible();
  await expect(bulk.getByRole('button',{name:'Global Upload',exact:true})).toHaveCount(0);
  await expect(bulk.getByRole('button',{name:'Catalog Sync',exact:true})).toBeVisible();
});

test('catalog upload displays the exact server row error from an HTTP 400 response and retains the retryable file',async({page})=>{
  const reason='Row 2: Seller ID does not match the selected seller.';
  const state=await mockWorkspace(page,{catalogUploadError:reason});await openWorkspace(page);
  await page.getByRole('button',{name:'Actions for Existing Store',exact:true}).click();
  await page.getByRole('menuitem',{name:'Import catalog',exact:true}).click();
  const bulk=page.getByRole('dialog',{name:'Inventory Bulk Import',exact:true});await expect(bulk).toBeVisible();
  await expect(bulk).toContainText('Existing Store (EXISTING-1)');
  await bulk.getByLabel('Catalog import file',{exact:true}).setInputFiles({name:'catalog-conflict.csv',mimeType:'text/csv',buffer:Buffer.from('ASIN,Seller ID,Price\nB000000001,FOREIGN-1,0\n')});
  await bulk.getByRole('button',{name:'Start Import',exact:true}).click();
  await expect(bulk).toContainText(reason);
  await expect(bulk).toContainText('catalog-conflict.csv');
  await expect(bulk.getByRole('button',{name:'Start Import',exact:true})).toBeEnabled();
  expect(state.catalogUploads).toHaveLength(1);
  expect(state.catalogUploads[0].body).toMatch(/name="sellerId"\r\n\r\nexisting-seller/);
});

test('shared catalog import closes on access revocation in the real ASIN Manager and ignores a late upload result',async({page})=>{
  const hold=deferred();
  const principal={...actor,role:{name:'brand_manager'},permissions:['seller_view','asinmanager_view','asinmanager_import','marketplace_amazon'],assignedSellers:['existing-seller']};
  const state=await mockWorkspace(page,{principal,holdCatalogUpload:hold});
  try{
    await openWorkspace(page);
    await page.locator('#sidebar').getByRole('menuitem',{name:/ASIN Manager/}).click();
    const opener=page.getByRole('button',{name:'Import ASIN data',exact:true});
    await expect(opener).toBeVisible({timeout:20000});
    await expect(page.getByTestId('seller-table')).toHaveCount(0);
    await opener.click();
    const bulk=page.getByRole('dialog',{name:'Inventory Bulk Import',exact:true});await expect(bulk).toBeVisible();
    await bulk.getByRole('combobox',{name:'Target seller',exact:true}).fill('Existing Store');
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:'Existing Store (EXISTING-1)'}).click();
    await bulk.getByLabel('Catalog import file',{exact:true}).setInputFiles({name:'pending-catalog.csv',mimeType:'text/csv',buffer:Buffer.from('ASIN,SKU,Price\nB000000001,PENDING,0\n')});
    await bulk.getByRole('button',{name:'Start Import',exact:true}).click();
    await expect.poll(()=>state.catalogUploads.length).toBe(1);
    const authBefore=state.authCalls;
    state.principal={...principal,permissions:principal.permissions.filter(permission=>permission!=='asinmanager_import')};
    await revoke(page);
    await expect(bulk).not.toBeVisible();
    await expect.poll(()=>state.authCalls).toBeGreaterThan(authBefore);
    await expect(opener).toHaveCount(0);
    const readsBeforeLateResult=state.asinListCalls;
    const responsePromise=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/bulk/catalog-sync');
    hold.release();
    const response=await responsePromise;await response.finished();
    await expect.poll(()=>state.completedCatalogUploads).toBe(1);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await expect(bulk).not.toBeVisible();
    await expect(page.getByText('Catalog import completed.',{exact:true})).toHaveCount(0);
    expect(state.asinListCalls).toBe(readsBeforeLateResult);
    expect(state.catalogUploads).toHaveLength(1);
  }finally{hold.release();}
});
