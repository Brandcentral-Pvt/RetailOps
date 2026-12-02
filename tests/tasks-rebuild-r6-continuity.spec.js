import {test,expect} from '@playwright/test';

const user={
  Id:'worker',_id:'worker',firstName:'Assigned',lastName:'Employee',
  role:{name:'brand_manager'},permissions:['tasks_view','tasks_execute']
};
async function prepare(page,{enabled=true}={}){
  await page.addInitScript(u=>{
    localStorage.setItem('authToken','r6-fixture-token');
    localStorage.setItem('user',JSON.stringify(u));
  },user);
  const calls=[];
  await page.route('**/api/**',route=>{
    const url=new URL(route.request().url()),p=url.pathname;
    calls.push({path:p,method:route.request().method()});
    const send=(data,status=200)=>route.fulfill({
      status,contentType:'application/json',body:JSON.stringify({success:status<400,data})
    });
    if(p==='/api/auth/me')return send(user);
    if(p==='/api/pems/r6/oos/status')return send({
      enabled,legacyReadOnly:true,canonicalR6ExecutionEnabled:false,certifiedRecoveryEnabled:false
    });
    if(p==='/api/pems/r6/oos/tasks/oos-inst-1/continuity')return send({
      task:{id:'oos-inst-1',title:'OOS monitoring',status:'IN_PROGRESS'},
      sellers:[{id:'seller-1',marketplace:'amazon.in'}],
      overview:{bindings:1,boundSellers:1,safeToCutOver:false,
        problems:[{bindingId:'binding-1',reason:'RUN_MISSING_OR_SCOPE_MISMATCH'}]},
      bindings:[{id:'binding-1',sellerId:'seller-1',marketplace:'amazon.in',
        state:'OPEN',legacyRunId:'run-1',linked:false,runStatus:null,runDate:null}],
      sources:[{source:'BRAND_CENTRAL',records:2,withoutObservationTime:2,latestObservedAtUtc:null}],
      incidents:[{id:'incident-1',sellerId:'seller-1',marketplace:'amazon.in',
        asin:'B000000001',status:'OPEN',ownerId:'worker',
        communicationStatus:'PENDING',etaDate:'2026-12-15',followUpDate:'2026-12-07',
        nextAction:'Verify seller replenishment before reporting recovery'}],
      pagination:{page:1,limit:20,total:1},
      recoveryCertification:'UNAVAILABLE_PENDING_TRUSTED_SOURCE'
    });
    if(p==='/api/pems/sellers')return send([{Id:'seller-1',Name:'Fixture Seller'}]);
    if(/\/pems\/instances\/oos-inst-1\/oos\/sellers\/[^/]+\/runs$/.test(p))
      return send([{Id:'run-1',RunDate:'2026-12-01T00:00:00.000Z',Status:'OPEN'}]);
    if(p==='/api/pems/instances/oos-inst-1/oos/context')
      return send({manifest:{eligibleActiveAsins:1},counts:{},status:'OPEN'});
    if(/\/pems\/instances\/oos-inst-1\/oos\/affected-asins/.test(p))
      return send({rows:[],total:0,summary:null});
    return send([]);
  });
  return calls;
}
test('authorized OOS task opens continuity read-only with missing source timestamp explicitly visible',async({page})=>{
  const calls=await prepare(page);
  await page.goto('/tests/fixtures/oos-view.html');
  await expect(page.getByRole('tab',{name:'Continuity audit'})).toBeVisible();
  await page.getByRole('tab',{name:'Continuity audit'}).click();
  const tab=page.getByTestId('r6-oos-continuity');
  await expect(tab).toBeVisible();
  await expect(tab.getByText('Historical evidence, not certified stock recovery')).toBeVisible();
  await expect(tab.getByText('RUN_MISSING_OR_SCOPE_MISMATCH'.replaceAll('_',' ').toLowerCase())).toBeVisible();
  await expect(tab.getByText('B000000001')).toBeVisible();
  await expect(tab.getByText('Not recorded',{exact:true})).toHaveCount(0);
  await expect(tab.getByText('BRAND_CENTRAL')).toBeVisible();
  expect(calls.filter(c=>c.path.startsWith('/api/pems/r6/oos/'))
    .every(c=>c.method==='GET')).toBe(true);
  await page.setViewportSize({width:390,height:844});
  await expect(tab.getByText('B000000001')).toBeVisible();
});
test('disabled R6 continuity is not rendered and existing OOS tabs remain available',async({page})=>{
  await prepare(page,{enabled:false});
  await page.goto('/tests/fixtures/oos-view.html');
  await expect(page.getByRole('tab',{name:'Overview'})).toBeVisible();
  await expect(page.getByRole('tab',{name:'Review'})).toBeVisible();
  await expect(page.getByRole('tab',{name:'Continuity audit'})).toHaveCount(0);
});
