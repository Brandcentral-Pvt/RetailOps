'use strict';
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const sql=require('mssql');
const core=require('../../services/tasks/coreService');
const listing=require('../../services/tasks/r11ListingService');
const policy=require('../../services/tasks/r11ListingPolicy');

const names=[
 '115_tasks_replacement_foundation','116_tasks_replacement_studio',
 '117_tasks_replacement_execution','118_tasks_buy_box_workspace',
 '119_tasks_replacement_review','120_tasks_runtime_control',
 '121_tasks_canonical_contracts','122_tasks_workbook_import',
 '123_tasks_r4_management','124_tasks_business_calendars',
 '125_tasks_r5_buy_box_recovery','126_tasks_r6_oos_replenishment',
 '127_tasks_r6_oos_verification','128_tasks_r6_legacy_reconciliation',
 '129_tasks_r7_asp_reconciliation','130_tasks_r8_cases_communications',
 '131_tasks_r9_df_order_operations','132_tasks_r10_po_lifecycle','133_tasks_r11_listing_optimization'
];
const migrations=names.map(name=>require('../../migrations/'+name));
const suite=process.env.TASKS_R11_SQL_SMOKE==='1'?describe:describe.skip;
const uid=()=>crypto.randomUUID().replace(/-/g,'').slice(0,24);
const perms={admin:['*'],worker:['tasks_view','tasks_execute'],
 reviewer:['tasks_view','tasks_approve']};
const security={
 globalUser:x=>x.Id==='admin',
 assertGlobal:x=>{if(x.Id!=='admin')throw Error('Global operations manager required');},
 market:v=>String(v||'').toLowerCase(),
 assertMarket:(_actor,m)=>{
   if(!['amazon.in','ajio'].includes(String(m||'').toLowerCase()))
     throw Error('Marketplace permission denied');
 }
};
const explicitSeller=(actor,seller)=>{
 if(actor.Id!=='admin'&&actor.Id!=='reviewer'&&
   !(actor.Id==='worker'&&seller==='s1'))throw Error('Current seller access revoked');
};

const processing=()=>({allowedFields:['title','description'],clearableFields:['description'],recheckMinutes:20,deadlineMinutes:120,maxRows:20,maxSourceAgeMinutes:1440,fallbackQueue:'CATALOG_REVIEW',schemaVersion:policy.schema});
const definition=profileKey=>({schemaVersion:1,profileKey,name:profileKey==='LISTING_MANUAL'?'DLY-0010A Manual listing':'DLY-0010B Bulk listing',priority:profileKey==='LISTING_MANUAL'?'P4':'P2',source:null,description:'Exact selected listing field changes and observed evidence',policy:{
 assignment:{strategy:'EXPLICIT',ownerId:'admin',assigneeIds:['worker']},
 schedule:{frequency:'MANUAL',timeZone:'Asia/Kolkata',calendarId:'reviewed-calendar'},
 deadlines:{workingMinutes:180},sources:{mode:'MANUAL',allowedSourceKeys:['MANUAL_PORTAL','EXTERNAL_FILE'],maxAgeMinutes:1440,minimumCoveragePct:0},
 evidence:{requiredKinds:['EXTERNAL_RECEIPT'],minimumCount:0},completion:{mode:'MONITORING_DISPOSITION',criteria:'Exact selected fields observed or owned unresolved dispositions',requiredOutputKeys:['record_listing_diff']},
 review:{mode:'HUMAN',reviewerId:'reviewer',fallbackQueue:'CATALOG_REVIEW'},escalation:{ownerId:'admin',fallbackQueue:'CATALOG_REVIEW',afterMinutes:180}
 },activities:[{key:'record_listing_diff',title:'Record listing field diff',instructions:'Capture before values, reviewed intended changes and actual observed listing',required:true,outputKind:'CONTENT_CHANGE',dependsOn:[]}]});
const csv=rows=>[policy.headers.join(','),...rows.map(r=>policy.headers.map(k=>'"'+String(k==='beforeJson'?JSON.stringify(r.before):k==='changesJson'?JSON.stringify(r.changes):r[k]??'').replaceAll('"','""')+'"').join(','))].join('\r\n');
async function connection(database){
 for(let i=0;i<50;i++){
   const pool=new sql.ConnectionPool({server:'127.0.0.1',port:1433,
     user:'sa',password:process.env.PEMS_TEST_SQLSERVER_PASSWORD,database,
     options:{encrypt:false,trustServerCertificate:true},
     connectionTimeout:4000,requestTimeout:90000,pool:{max:8,min:0}});
   try{await pool.connect();return pool;}catch(e){
     await pool.close().catch(()=>{});
     if(i===49)throw e;
     await new Promise(resolve=>setTimeout(resolve,650));
   }
 }
}

suite('R11 manual and bulk listing evidence on disposable SQL Server',()=>{
 jest.setTimeout(300000);
 let pool,master,dbName,studio,svc,tick;
 const flags=['NODE_ENV','TASKS_R11_LISTING_ENABLED','TASKS_TEMPLATE_STUDIO_ENABLED','TASKS_RUNTIME_CONTROL_ENABLED','TASKS_R4_MANAGEMENT_ENABLED'];
 const previous=Object.fromEntries(flags.map(k=>[k,process.env[k]]));
 const date=m=>new Date(tick+m*60000).toISOString();
 const query=(statement,params={})=>{const r=pool.request();for(const [k,v] of Object.entries(params))r.input(k,v);return r.query(statement);};
 const rows=async(s,p)=>(await query(s,p)).recordset;
 const deps=()=>({sql,getPool:async()=>pool,resolveAccessProfile:async row=>({permissions:perms[row.Id]||[]}),security,explicitSeller,clock:()=>new Date(tick)});
 const row=(over={})=>({sellerId:'s1',marketplace:'amazon.in',sourceAccountId:'acct1',catalogId:'a1',asin:'B000000001',sku:'SKU1',parentage:'STANDALONE',parentAsin:null,parentSku:null,relationshipType:'',updateDelete:'PartialUpdate',before:{title:'Old title'},changes:{title:{operation:'SET',value:'New title'}},sourceReceipt:'listing-source',observedAtUtc:new Date(Date.now()-30*60000).toISOString(),rationale:'Approved optimization rationale',...over});
 const cmd=(task,action)=>({actorId:'worker',taskId:task.id,requestId:uid(),expectedRevision:task.revision,action});
 const run=async(task,action)=>{task.revision=(await svc.command(cmd(task,action))).revision;};
 const add=async(task,input)=>{const r=await svc.createBatch({actorId:'worker',taskId:task.id,requestId:uid(),expectedRevision:task.revision,input});task.revision=r.revision;return r;};
 const event=async(task,batch,evidence,reviewOnly=false,actorId=reviewOnly?'reviewer':'worker')=>{const r=await svc.recordEvent({actorId,taskId:task.id,batchId:batch.batchId,requestId:uid(),expectedRevision:task.revision,evidence,reviewOnly});task.revision=r.revision;return r;};
 async function assignment(profileKey){
   const version=await studio.createDraft({actorId:'admin',requestId:uid(),expectedRevision:0,definition:definition(profileKey)});
   expect(version.readiness.policyComplete).toBe(true);
   const publish={actorId:'admin',versionId:version.id,requestId:uid(),expectedRevision:0,processing:processing()};
   await expect(svc.publish({...publish,actorId:'worker'})).rejects.toHaveProperty('status',403);
   expect((await svc.publish(publish)).status).toBe('PUBLISHED');
   expect((await svc.publish(publish)).replayed).toBe(true);
   const args={actorId:'admin',requestId:uid(),expectedRevision:0,versionId:version.id,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:date(300)};
   const task=await svc.assign(args);
   expect((await svc.assign(args)).replayed).toBe(true);
   await expect(svc.assign({...args,requestId:uid(),sellerIds:['s2']})).rejects.toHaveProperty('status',403);
   await run(task,'ACCEPT');await run(task,'START');return task;
 }
 async function submitExternal(task,b){
   await event(task,b,{kind:'APPROVE_DIFF',snapshotHash:b.diffHash},true);
   // Server-recorded independent approval precedes external observation.
   const submittedAtUtc=new Date(Date.now()+1000).toISOString();tick=Math.max(tick,Date.now()+45*60000);
   await event(task,b,{kind:'SUBMITTED_EXTERNAL',snapshotHash:b.diffHash,externalReceipt:'upload-'+b.batchId,occurredAtUtc:submittedAtUtc});
   return submittedAtUtc;
 }
 beforeAll(async()=>{
   tick=Date.now();process.env.NODE_ENV='test';process.env.TASKS_R11_LISTING_ENABLED='true';
   process.env.TASKS_TEMPLATE_STUDIO_ENABLED='true';process.env.TASKS_RUNTIME_CONTROL_ENABLED='true';process.env.TASKS_R4_MANAGEMENT_ENABLED='true';
   dbName='TasksR11_'+uid();master=await connection('master');await master.request().query('CREATE DATABASE ['+dbName+']');pool=await connection(dbName);
   await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
   await query(fs.readFileSync(path.join(__dirname,'../fixtures/tasksReplacementPhase1.sql'),'utf8'));
   await query("CREATE TABLE dbo.OosIncidents(Id varchar(50) PRIMARY KEY,SellerId varchar(50),Channel varchar(30),AsinCode varchar(50),EpisodeKey varchar(100),Status varchar(20))");
   await query("ALTER TABLE dbo.Asins ADD Sku nvarchar(150) NULL,ParentAsin nvarchar(100) NULL");
   await query("UPDATE dbo.Asins SET AsinCode='B000000001',Sku='SKU1' WHERE Id='a1';UPDATE dbo.Asins SET AsinCode='B000000002',Sku='FOREIGN' WHERE Id='a2';INSERT dbo.Asins(Id,SellerId,AsinCode,Brand,Status,SellerPauseOwned,Sku,ParentAsin) VALUES('a11','s1','B000000004','Brand','Active',0,'SKU4',NULL)");
   for(const m of migrations){await m.up(pool,sql);await m.up(pool,sql);}
   await query("CREATE TABLE dbo.SchemaMigrations(Id varchar(50) PRIMARY KEY,Name nvarchar(200) NOT NULL)");
   for(const n of names)await query('INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)',{id:n.slice(0,3),name:n+'.js'});
   studio=core.makeCore(deps());svc=listing.makeListingR11(deps());
 });
 afterAll(async()=>{
   for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
   await pool?.close();if(master){await master.request().query('ALTER DATABASE ['+dbName+'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;DROP DATABASE ['+dbName+']');await master.close();}
 });
 test('migration 133 replays and preserves old task history',async()=>{
   expect((await rows("SELECT Id FROM dbo.PemsTaskInstances WHERE Id='old'"))).toHaveLength(1);
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR11Batches'))[0].n).toBe(0);
   expect((await svc.status({actorId:'worker'})).marketplaceWriteInstalled).toBe(false);
 });
 test('manual listing: exact catalog scope, immutable revisions, preapproval, recheck, final independent approval',async()=>{
   const task=await assignment('LISTING_MANUAL');
   const catalog=await svc.catalog({actorId:'worker',taskId:task.id,sellerId:'s1',search:'SKU1'});
   expect(catalog.items[0]).toMatchObject({catalogId:'a1',sku:'SKU1',parentage:'STANDALONE'});
   await expect(svc.catalog({actorId:'worker',taskId:task.id,sellerId:'s2'})).rejects.toHaveProperty('status',403);
   const args={actorId:'worker',taskId:task.id,requestId:uid(),expectedRevision:task.revision,input:{schemaVersion:policy.schema,rows:[row()]}};
   const b=await svc.createBatch(args);task.revision=b.revision;expect((await svc.createBatch(args)).replayed).toBe(true);
   await expect(add(task,{schemaVersion:policy.schema,rows:[row({catalogId:'a2',sku:'FOREIGN'})]})).rejects.toHaveProperty('status',400);
   await expect(event(task,b,{kind:'APPROVE_DIFF',snapshotHash:b.diffHash},true,'worker')).rejects.toHaveProperty('status',403);
   await expect(event(task,b,{kind:'SUBMITTED_EXTERNAL',snapshotHash:b.diffHash,externalReceipt:'fake',occurredAtUtc:date(-5)})).rejects.toHaveProperty('status',400);
   await event(task,b,{kind:'APPROVE_DIFF',snapshotHash:b.diffHash},true);
   const revised=await add(task,{schemaVersion:policy.schema,rows:[row({changes:{title:{operation:'SET',value:'Revised title'}}})],correctionOf:b.batchId,correctionRows:[1]});
   await expect(event(task,b,{kind:'SUBMITTED_EXTERNAL',snapshotHash:b.diffHash,externalReceipt:'old-upload',occurredAtUtc:date(-5)})).rejects.toHaveProperty('status',409);
   const submitted=await submitExternal(task,revised);
   await expect(event(task,revised,{kind:'OBSERVE',rowNo:1,externalReceipt:'early',occurredAtUtc:new Date(Date.parse(submitted)+5*60000).toISOString(),observed:{title:'Revised title'}})).rejects.toHaveProperty('status',400);
   await event(task,revised,{kind:'OBSERVE',rowNo:1,externalReceipt:'actual-live',occurredAtUtc:new Date(Date.parse(submitted)+25*60000).toISOString(),observed:{title:'Revised title'}});
   const snapshot=await svc.command(cmd(task,'SUBMIT'));task.revision=snapshot.revision;
   const sealed=await svc.sealedSubmission({actorId:'reviewer',taskId:task.id});expect(sealed.batches).toHaveLength(2);expect(sealed.disposition.complete).toBe(true);
   const review={taskId:task.id,requestId:uid(),expectedRevision:task.revision,submissionId:snapshot.submissionId,decision:'APPROVE_WORK'};
   await expect(svc.review({...review,actorId:'worker'})).rejects.toHaveProperty('status',403);
   expect(await svc.review({...review,actorId:'reviewer'})).toMatchObject({status:'APPROVED',independentlyVerified:false});
   await expect(query("UPDATE dbo.PemsR11Batches SET DiffHash=REPLICATE('0',64)")).rejects.toThrow();
 });
 test('bulk: exact CSV hash, mixed report, correction lineage and unresolved rows remain visible',async()=>{
   const task=await assignment('LISTING_BULK');
   const raw=csv([row(),row({catalogId:'a11',asin:'B000000004',sku:'SKU4'})]);
   const b=await add(task,{schemaVersion:policy.schema,sourceText:raw});
   expect((await svc.sourceFile({actorId:'worker',taskId:task.id,batchId:b.batchId})).sourceText).toBe(raw);
   const submitted=await submitExternal(task,b);
   const report='rowNo,sku,outcome,fieldErrorsJson,rowReceipt\n1,SKU1,ACCEPTED,[],report-row1\n2,SKU4,REJECTED,"[{""field"":""title"",""reason"":""Rejected value"",""correction"":""Revise title""}]",report-row2';
   const input={sourceText:report,reportReceipt:'report-1',submissionReceipt:'upload-'+b.batchId,occurredAtUtc:new Date(Date.parse(submitted)+5*60000).toISOString()};
   const args={actorId:'worker',taskId:task.id,batchId:b.batchId,requestId:uid(),expectedRevision:task.revision,input};
   await expect(svc.recordReport({...args,input:{...input,submissionReceipt:'different-upload'}})).rejects.toHaveProperty('status',400);
   const result=await svc.recordReport(args);task.revision=result.revision;
   expect((await svc.recordReport(args)).replayed).toBe(true);
   expect(result.progress.rows.map(x=>x.processing)).toEqual(['ACCEPTED','REJECTED']);
   expect(result.progress.rows[0].verification).toBe('UNKNOWN');
   expect((await svc.reportFile({actorId:'worker',taskId:task.id,batchId:b.batchId,reportId:result.reportId})).sourceText).toBe(report);
   await event(task,b,{kind:'OBSERVE',rowNo:1,externalReceipt:'live-1',occurredAtUtc:new Date(Date.parse(submitted)+25*60000).toISOString(),observed:{title:'New title'}});
   await expect(svc.command(cmd(task,'SUBMIT'))).rejects.toHaveProperty('status',400);
   await event(task,b,{kind:'FOLLOW_UP',rowNo:2,externalReceipt:'followup-ref',occurredAtUtc:new Date(Date.parse(submitted)+26*60000).toISOString(),ownerId:'worker',dueAtUtc:date(60),nextAction:'Correct rejected source row'});
   const state=await svc.workspace({actorId:'worker',taskId:task.id});expect(state.disposition.complete).toBe(true);expect(state.disposition.active[1].verification).toBe('UNKNOWN');
   const sealed=await svc.command(cmd(task,'SUBMIT'));expect(sealed.status).toBe('SUBMITTED');
 });
 // The scheduler supplies the actual task ID and a controlled disposable SQL clock.
 // These are synthetic source records, not live marketplace verification.
 const recurringListingLifecycle=profile=>async({executor,taskId,revision,requestId,now,advanceMinutes,rows:readRows})=>{
   let rev=revision;
   const args=(actorId='worker')=>({actorId,taskId,requestId:requestId(),expectedRevision:rev});
   const command=async action=>{const body={...args(),action};const result=await executor.command(body);rev=result.revision;expect((await executor.command(body)).revision).toBe(rev);return result;};
   const source=row({observedAtUtc:new Date(now().getTime()-60000).toISOString(),sourceReceipt:'rs24-disposable-listing-source'});
   const input=profile==='LISTING_BULK'?{schemaVersion:policy.schema,sourceText:csv([source])}:{schemaVersion:policy.schema,rows:[source]};
   const batch=await executor.createBatch({...args(),input});rev=batch.revision;
   const record=async(evidence,reviewOnly=false,actorId=reviewOnly?'reviewer':'worker')=>{
     const result=await executor.recordEvent({...args(actorId),batchId:batch.batchId,evidence,reviewOnly});
     rev=result.revision;return result;
   };
   await expect(record({kind:'APPROVE_DIFF',snapshotHash:batch.diffHash},true,'worker')).rejects.toHaveProperty('status',403);
   await record({kind:'APPROVE_DIFF',snapshotHash:batch.diffHash},true);
   advanceMinutes(1);
   await record({kind:'SUBMITTED_EXTERNAL',snapshotHash:batch.diffHash,externalReceipt:'rs24-fixture-upload',occurredAtUtc:now().toISOString()});
   if(profile==='LISTING_BULK'){
     advanceMinutes(1);
     await record({kind:'PROCESSING_RESULT',rowNo:1,outcome:'ACCEPTED',externalReceipt:'rs24-fixture-processing',occurredAtUtc:now().toISOString()});
   }
   await expect(executor.command({...args(),action:'SUBMIT'})).rejects.toHaveProperty('status',400);
   advanceMinutes(25);
   await record({kind:'FOLLOW_UP',rowNo:1,ownerId:'worker',nextAction:'Obtain later source observation',externalReceipt:'rs24-fixture-followup',occurredAtUtc:now().toISOString(),dueAtUtc:new Date(now().getTime()+60*60000).toISOString()});
   const first=await command('SUBMIT');expect(first.status).toBe('SUBMITTED');
   const sealed=await executor.sealedSubmission({actorId:'reviewer',taskId});
   expect(sealed.disposition.active[0].verification).toBe('UNKNOWN');
   const rework={...args('reviewer'),submissionId:first.submissionId,decision:'RETURN_REWORK',feedback:'Record the later observed selected listing field'};
   await expect(executor.review({...rework,actorId:'worker'})).rejects.toHaveProperty('status',403);
   const returned=await executor.review(rework);rev=returned.revision;expect(returned.status).toBe('REWORK');
   expect((await executor.review(rework)).revision).toBe(rev);
   expect((await command('RESTART_REWORK')).status).toBe('IN_PROGRESS');
   await expect(executor.command({...args(),action:'SUBMIT'})).rejects.toHaveProperty('status',409);
   advanceMinutes(1);
   await record({kind:'OBSERVE',rowNo:1,externalReceipt:'rs24-fixture-observed',occurredAtUtc:now().toISOString(),observed:{title:'New title'}});
   const second=await command('SUBMIT');expect(second.status).toBe('SUBMITTED');expect(second.submissionId).not.toBe(first.submissionId);
   await expect(executor.review({...args('reviewer'),submissionId:first.submissionId,decision:'APPROVE_WORK'})).rejects.toHaveProperty('status',409);
   const approval={...args('reviewer'),submissionId:second.submissionId,decision:'APPROVE_WORK'};
   const approved=await executor.review(approval);
   expect(approved).toMatchObject({status:'APPROVED',workApproved:true,independentlyVerified:false});
   expect((await executor.review(approval)).reviewId).toBe(approved.reviewId);
   const submissions=await readRows('SELECT Id,SnapshotHash FROM dbo.PemsR11Submissions WHERE TaskInstanceId=@id',{id:taskId});
   expect(submissions).toHaveLength(2);
   expect(submissions.find(s=>s.Id===first.submissionId).SnapshotHash).toBe(sealed.submission.snapshotHash);
   expect((await readRows('SELECT ReviewerId,Decision FROM dbo.PemsR11Reviews WHERE TaskInstanceId=@id ORDER BY TaskRevision',{id:taskId}))).toEqual([{ReviewerId:'reviewer',Decision:'RETURN_REWORK'},{ReviewerId:'reviewer',Decision:'APPROVE_WORK'}]);
 };
 test('RS24 LISTING_MANUAL: published seller-owner workflow creates one canonical recurring assignment with exact seller and supervisor scope',async()=>{
   const {acceptPortfolio}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   await acceptPortfolio({deps:deps(),studio,definition:definition('LISTING_MANUAL'),publish:body=>svc.publish({...body,processing:processing()}),exerciseLifecycle:recurringListingLifecycle('LISTING_MANUAL')});
 });

 test('RS24 LISTING_BULK: published seller-owner workflow creates one canonical recurring assignment with exact seller and supervisor scope',async()=>{
   const {acceptPortfolio}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   await acceptPortfolio({deps:deps(),studio,definition:definition('LISTING_BULK'),publish:body=>svc.publish({...body,processing:processing()}),exerciseLifecycle:recurringListingLifecycle('LISTING_BULK')});
 });

});
