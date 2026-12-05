import {registerTaskDetailFixture} from './fixtures/canonical-task-detail.mjs';
import {test,expect} from '@playwright/test';
const users={employee:{Id:'worker',_id:'worker',firstName:'Brand',lastName:'Manager',role:{name:'brand_manager'},permissions:['tasks_view','tasks_execute']},review:{Id:'reviewer',_id:'reviewer',firstName:'Line',lastName:'Reviewer',role:{name:'operations_manager'},permissions:['tasks_view','tasks_approve']}};
const clock=m=>new Date(Date.now()+m*60000).toISOString();
const baseRow={rowNo:1,sellerId:'s1',marketplace:'amazon.in',sourceAccountId:'acct1',catalogId:'a1',asin:'B000000001',sku:'SKU1',parentage:'STANDALONE',parentAsin:null,parentSku:null,relationshipType:'',updateDelete:'PartialUpdate',before:{title:'Old title'},changes:{title:{operation:'SET',value:'New title'}},sourceReceipt:'source-ref',observedAtUtc:clock(-30),rationale:'Reviewed listing title change'};
const HEADERS=['sellerId','marketplace','sourceAccountId','catalogId','asin','sku','parentAsin','parentSku','parentage','relationshipType','updateDelete','beforeJson','changesJson','sourceReceipt','observedAtUtc','rationale'];
const raw=[HEADERS.join(','),HEADERS.map(k=>'"'+String(k==='beforeJson'?JSON.stringify(baseRow.before):k==='changesJson'?JSON.stringify(baseRow.changes):baseRow[k]??'').replaceAll('"','""')+'"').join(',')].join('\r\n');
const config={allowedFields:['title','description'],clearableFields:['description'],recheckMinutes:20,deadlineMinutes:120,maxRows:20,maxSourceAgeMinutes:1440,fallbackQueue:'CATALOG_REVIEW',schemaVersion:'RETAILOPS_LISTING_DIFF_CSV_V1'};
async function mock(page,{mode='employee',enabled=true,profile='LISTING_MANUAL',withDiff=false}={}){
 const user=users[mode],task={id:'listing-task',title:'Listing task',status:'IN_PROGRESS',revision:4,profileKey:profile,assignedTo:'worker',reviewerId:'reviewer',dueAtUtc:clock(240)};
 const attempt=()=>({id:'batch-1',batch:{profile,rows:[baseRow],sourceHash:'a'.repeat(64),correctionOf:null,correctionRows:[]},progress:{approval:'DRAFT',diffHash:'b'.repeat(64),submittedAtUtc:null,rows:[{rowNo:1,processing:'PENDING',verification:'UNKNOWN',mismatches:[],fieldErrors:[],followup:null}]},events:[],reports:[]});
 const s={task,batches:withDiff?[attempt()]:[],calls:[]};
 await page.addInitScript(actor=>{localStorage.setItem('authToken','r11-browser-contract');localStorage.setItem('user',JSON.stringify(actor));localStorage.setItem('retailops_onboarding_complete','true');sessionStorage.setItem('landing.myday','1');},user);
 await page.route('**/socket.io/**',r=>r.abort());
 await page.route('**/api/**',route=>{
   const req=route.request(),p=new URL(req.url()).pathname,method=req.method(),body=method==='GET'?null:req.postDataJSON();s.calls.push({p,method,body});
   const send=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify({success:status<400,data})});
   const root='/api/tasks-workspace/r11/listing';
   if(p==='/api/auth/me')return send(user);
   if(p===root+'/status')return send({enabled,profiles:['LISTING_MANUAL','LISTING_BULK']});
   if(p===root+'/tasks'&&method==='GET')return send({tasks:[s.task],pagination:{hasMore:false}});
   if(p===root+'/tasks/listing-task'&&method==='GET')return send({task:s.task,config,portfolio:[{Id:'s1',Marketplace:'amazon.in'}],batches:s.batches,disposition:{active:s.batches.flatMap(b=>b.progress.rows),complete:false}});
   if(p===root+'/tasks/listing-task/catalog')return send({items:[{catalogId:'a1',asin:'B000000001',sku:'SKU1',sellerId:'s1',marketplace:'amazon.in',parentage:'STANDALONE',parentAsin:null,parentSku:null}],pagination:{hasMore:false}});
   if(p===root+'/tasks/listing-task/batches'&&method==='POST'){s.batches=[attempt()];s.task.revision++;return send({batchId:'batch-1',revision:s.task.revision});}
   if(p===root+'/tasks/listing-task/batches/batch-1/approval'&&method==='POST'){s.batches[0].progress.approval='APPROVED';s.task.revision++;return send({revision:s.task.revision});}
   if(p.endsWith('/status'))return send({enabled:false});return send([]);
 });
 await registerTaskDetailFixture(page,{getTask:()=>s.task,profileKey:profile,sourceTaskId:"DLY-0010",mode:mode,enabled:enabled});
 return s;
}
test('R11 remains disabled until reviewed activation',async({page})=>{
 await mock(page,{enabled:false});await page.goto('/tasks/listing-optimization');
 await expect(page.getByText('Listing optimization is not enabled',{exact:true})).toBeVisible();
});
test('bulk employee uploads normalized CSV on mobile and cannot independently approve',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const s=await mock(page,{profile:'LISTING_BULK'});await page.goto('/tasks/listing-optimization?mode=employee&task=listing-task');
 await page.getByRole('button',{name:'Import normalized CSV'}).click();
 await page.getByRole('dialog',{name:'Bulk listing normalized CSV'}).getByLabel('UTF-8 normalized source file').setInputFiles({name:'listing.csv',mimeType:'text/csv',buffer:Buffer.from(raw)});
 await page.getByRole('button',{name:'Validate and save diff for approval'}).click();
 await expect(page.getByText('1 / SKU1',{exact:true})).toBeVisible();
 expect(s.calls.find(x=>x.method==='POST'&&x.p.endsWith('/batches'))?.body.input.sourceText).toBe(raw);
 await expect(page.getByRole('button',{name:'Approve exact diff'})).toHaveCount(0);
});
test('manual reviewer compares exact current and intended content and approves pinned diff',async({page})=>{
 const s=await mock(page,{mode:'review',withDiff:true});await page.goto('/tasks/listing-optimization?mode=review&task=listing-task');
 await page.getByRole('button',{name:'title',exact:true}).click();
 await expect(page.getByText('Old title',{exact:true})).toBeVisible();
 await expect(page.getByText('New title',{exact:true})).toBeVisible();
 await page.getByRole('dialog',{name:/Exact before \/ intended diff/}).getByRole('button',{name:'Close',exact:true}).click();
 await page.getByRole('button',{name:'Approve exact diff'}).click();
 await expect.poll(()=>s.calls.find(x=>x.method==='POST'&&x.p.endsWith('/approval'))?.body.evidence).toEqual({kind:'APPROVE_DIFF',snapshotHash:'b'.repeat(64)});
 await expect(page.getByRole('button',{name:'Record external submission'})).toHaveCount(0);
});
