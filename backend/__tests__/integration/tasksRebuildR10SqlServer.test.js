'use strict';
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const sql=require('mssql');
const core=require('../../services/tasks/coreService');
const po=require('../../services/tasks/r10PoService');
const {makeSqlHttp}=require('../../testUtils/tasksSqlHttpFixture');
jest.mock('../../middleware/auth',()=>({auth:(req,res,next)=>next(),requirePermission:()=> (req,res,next)=>next()}));
const {makeRouter:makePoRouter}=require('../../routes/pems/r10PoRoutes');

const names=[
 '115_tasks_replacement_foundation','116_tasks_replacement_studio',
 '117_tasks_replacement_execution','118_tasks_buy_box_workspace',
 '119_tasks_replacement_review','120_tasks_runtime_control',
 '121_tasks_canonical_contracts','122_tasks_workbook_import',
 '123_tasks_r4_management','124_tasks_business_calendars',
 '125_tasks_r5_buy_box_recovery','126_tasks_r6_oos_replenishment',
 '127_tasks_r6_oos_verification','128_tasks_r6_legacy_reconciliation',
 '129_tasks_r7_asp_reconciliation','130_tasks_r8_cases_communications',
 '131_tasks_r9_df_order_operations','132_tasks_r10_po_lifecycle'
];
const migrations=names.map(name=>require('../../migrations/'+name));
const suite=process.env.TASKS_R10_SQL_SMOKE==='1'?describe:describe.skip;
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
const processing=()=>({timeZone:'Asia/Kolkata',workdays:[1,2,3,4,5,6],receiveWeekday:1,confirmWeekday:4,receiveCutoffLocal:'13:30',confirmCutoffLocal:'17:00',eligibleFcCodes:['ISK3'],currency:'INR',accountsQueue:'ACCOUNTS',disputeQueue:'PO_ESCALATION',allowPartialLines:true,allowPartialInvoices:true,priceTaxBasis:'EXCLUSIVE',priceUnitBasis:'EACH'});
const definition=()=>({schemaVersion:1,profileKey:'PO_LIFECYCLE',name:'DLY-006 PO activities',priority:'P3',source:null,description:'Documented purchase order source and accounting evidence',policy:{
 assignment:{strategy:'EXPLICIT',ownerId:'admin',assigneeIds:['worker']},
 schedule:{frequency:'MANUAL',timeZone:'Asia/Kolkata',calendarId:'reviewed-calendar'},
 deadlines:{workingMinutes:180},sources:{mode:'MANUAL',allowedSourceKeys:['ACCOUNTING_CENTRAL','MANUAL_PORTAL','EXTERNAL_FILE'],maxAgeMinutes:1440,minimumCoveragePct:0},
 evidence:{requiredKinds:['EXTERNAL_RECEIPT'],minimumCount:0},
 completion:{mode:'MONITORING_DISPOSITION',criteria:'All PO lines reconciled or owned followups',requiredOutputKeys:['record_po_evidence']},
 review:{mode:'HUMAN',reviewerId:'reviewer',fallbackQueue:'PO_ESCALATION'},escalation:{ownerId:'admin',fallbackQueue:'PO_ESCALATION',afterMinutes:180}
 },activities:[{key:'record_po_evidence',title:'Record PO evidence',instructions:'Observe exact source and Accounts evidence',required:true,outputKind:'PO_LINE',dependsOn:[]}]});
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
suite('R10 PO lifecycle on disposable SQL Server',()=>{
 jest.setTimeout(240000);
 let pool,master,dbName,studio,svc,version,taskId,revision,tick,lineId,failedBatch,followupId,submissionId;
 const flags=['NODE_ENV','TASKS_R10_PO_ENABLED','TASKS_TEMPLATE_STUDIO_ENABLED','TASKS_RUNTIME_CONTROL_ENABLED','TASKS_R4_MANAGEMENT_ENABLED'];
 const previous=Object.fromEntries(flags.map(k=>[k,process.env[k]]));
 const date=m=>new Date(tick+m*60000).toISOString();
 const query=(statement,params={})=>{const r=pool.request();for(const [k,v] of Object.entries(params))r.input(k,v);return r.query(statement);};
 const rows=async(s,p)=>(await query(s,p)).recordset;
 const deps=()=>({sql,getPool:async()=>pool,resolveAccessProfile:async row=>({permissions:perms[row.Id]||[]}),security,explicitSeller,clock:()=>new Date(tick)});
 const cmd=action=>({actorId:'worker',taskId,requestId:uid(),expectedRevision:revision,action});
 const source=(n,more={})=>({sellerId:'s1',marketplace:'amazon.in',sourceAccountId:'acct1',externalPoId:'PO-1',externalLineId:String(n),asin:'B000000001',fcCode:'ISK3',currency:'INR',orderedQuantity:20,approvedUnitMinor:12345,approvedPriceRef:'price-1',priceTaxBasis:'EXCLUSIVE',priceUnitBasis:'EACH',sourceObservedAtUtc:date(-60),poCloseAtUtc:date(600),sourceReceipt:'source-ref-'+n,sourceBatchHash:crypto.createHash('sha256').update('po-source').digest('hex'),...more});
 const basis={unitMinor:12345,priceTaxBasis:'EXCLUSIVE',priceUnitBasis:'EACH'};
 const event=(kind,more={})=>({actorId:'worker',taskId,lineId,requestId:uid(),expectedRevision:revision,evidence:{kind,externalReceipt:'receipt-'+uid(),occurredAtUtc:date(-10),performedBy:'External responsible party',...more}});
 const record=async(kind,more={})=>{revision=(await svc.event(event(kind,more))).revision;};
 beforeAll(async()=>{
   tick=Date.now();
   process.env.NODE_ENV='test';process.env.TASKS_R10_PO_ENABLED='true';
   process.env.TASKS_TEMPLATE_STUDIO_ENABLED='true';process.env.TASKS_RUNTIME_CONTROL_ENABLED='true';
   process.env.TASKS_R4_MANAGEMENT_ENABLED='true';
   dbName='TasksR10_'+uid();master=await connection('master');
   await master.request().query('CREATE DATABASE ['+dbName+']');pool=await connection(dbName);
   await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
   await query(fs.readFileSync(path.join(__dirname,'../fixtures/tasksReplacementPhase1.sql'),'utf8'));
   await query("CREATE TABLE dbo.OosIncidents(Id varchar(50) PRIMARY KEY,SellerId varchar(50),Channel varchar(30),AsinCode varchar(50),EpisodeKey varchar(100),Status varchar(20))");
   await query("UPDATE dbo.Asins SET AsinCode='B000000001' WHERE Id='a1'");
   for(const m of migrations){await m.up(pool,sql);await m.up(pool,sql);}
   await query("CREATE TABLE dbo.SchemaMigrations(Id varchar(50) PRIMARY KEY,Name nvarchar(200) NOT NULL)");
   for(const n of names)await query('INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)',{id:n.slice(0,3),name:n+'.js'});
   studio=core.makeCore(deps());svc=po.makePoR10(deps());
 });
 afterAll(async()=>{
   for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
   await pool?.close();
   if(master){await master.request().query('ALTER DATABASE ['+dbName+'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;DROP DATABASE ['+dbName+']');await master.close();}
 });
 test('migration 132 replays without destroying old task history',async()=>{
   expect((await rows("SELECT Id FROM dbo.PemsTaskInstances WHERE Id='old'"))).toHaveLength(1);
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR10Lines'))[0].n).toBe(0);
   expect((await svc.status({actorId:'worker'})).accountingUploadInstalled).toBe(false);
 });
 test('reviewed manager publication, independent assignment and canonical worker commands',async()=>{
   version=await studio.createDraft({actorId:'admin',requestId:'r10-draft',expectedRevision:0,definition:definition()});
   expect(version.readiness.policyComplete).toBe(true);
   const publish={actorId:'admin',versionId:version.id,requestId:'r10-publish',expectedRevision:0,processing:processing()};
   await expect(svc.publish({...publish,actorId:'worker'})).rejects.toHaveProperty('status',403);
   expect((await svc.publish(publish)).status).toBe('PUBLISHED');
   expect((await svc.publish(publish)).replayed).toBe(true);
   const args={actorId:'admin',requestId:'r10-assign',expectedRevision:0,versionId:version.id,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:date(300)};
   const assigned=await svc.assign(args);taskId=assigned.id;revision=assigned.revision;
   expect((await svc.assign(args)).replayed).toBe(true);
   await expect(svc.assign({...args,requestId:uid(),sellerIds:['s2']})).rejects.toHaveProperty('status',403);
   revision=(await svc.command(cmd('ACCEPT'))).revision;revision=(await svc.command(cmd('START'))).revision;
 });
 test('mixed source import, immutable identities and rejection receipt',async()=>{
   const args={actorId:'worker',taskId,requestId:uid(),expectedRevision:revision,lines:[source(1),source(2,{fcCode:'WRONG'})]};
   const http=makeSqlHttp({prefix:'r10/po',makeRouter:makePoRouter,service:svc,permissions:id=>perms[id]||[]});
   const {actorId,taskId:resourceId,...body}=args;
   const first=await http(actorId,'post','/tasks/'+resourceId+'/lines',body);
   expect(first.status).toBe(200);expect(first.headers['cache-control']).toBe('private, no-store');
   const result=first.body.data;revision=result.revision;lineId=result.results[0].lineId;failedBatch=result.batchId;
   const replay=await http(actorId,'post','/tasks/'+resourceId+'/lines',body);expect(replay.status).toBe(200);expect(replay.body.data.replayed).toBe(true);
   const stale=await http(actorId,'post','/tasks/'+resourceId+'/lines',{...body,requestId:uid()});expect(stale.status).toBe(409);
   const denied=await http('reviewer','post','/tasks/'+resourceId+'/lines',body);expect(denied.status).toBe(403);
   expect(result.results.map(x=>x.result)).toEqual(['NEW_PREPARED','REJECTED']);
   expect((await svc.importLines(args)).replayed).toBe(true);
   expect((await svc.workspace({actorId:'worker',taskId})).lines[0].progress.acceptedQuantity).toBe(0);
   await expect(svc.importLines({...args,requestId:uid(),expectedRevision:revision,lines:[source(3,{sellerId:'s2'})]})).rejects.toHaveProperty('status',403);
   await expect(query("UPDATE dbo.PemsR10Lines SET FCCode='FAKE'")).rejects.toThrow();
 });
 test('seller acceptance, price mismatch and accounting handoff, invoice quantity and replay',async()=>{
   await record('IMPORT_PREPARED');await record('IMPORT_ACCEPTED');await record('SELLER_ACCEPTED',{quantity:20});
   const again=await svc.importLines({actorId:'worker',taskId,requestId:uid(),expectedRevision:revision,lines:[source(1)]});
   revision=again.revision;expect(again.results[0].acceptedQuantity).toBe(20);
   await record('PRICE_DISPUTED');
   await expect(svc.event(event('ACCOUNTS_HANDOFF_REQUESTED'))).rejects.toHaveProperty('status',400);
   await expect(svc.event(event('PRICE_CORRECTED',{...basis,unitMinor:1}))).rejects.toHaveProperty('status',400);
   await record('PRICE_CORRECTED',basis);
   await record('ACCOUNTS_HANDOFF_REQUESTED');await record('ACCOUNTS_HANDOFF_ACCEPTED');
   await record('INVOICE_RECORDED',{...basis,quantity:7});
   await expect(svc.event(event('INVOICE_RECORDED',{...basis,quantity:14}))).rejects.toHaveProperty('status',400);
   await record('INVOICE_RECORDED',{...basis,quantity:13});
   expect((await svc.timeline({actorId:'worker',taskId,lineId})).progress.fullyInvoiced).toBe(true);
   await expect(svc.command(cmd('SUBMIT'))).rejects.toHaveProperty('status',400);
 });
 test('failed row has accountable disposition and manual PO request does not manufacture an order',async()=>{
   const common={actorId:'worker',taskId,action:'CREATE'};
   const due={sellerId:'s1',marketplace:'amazon.in',ownerId:'worker',dueAtUtc:date(60),nextAction:'Correct source fields and recheck',externalReceipt:'followup-source',occurredAtUtc:date(-5)};
   const first=await svc.followupCommand({...common,requestId:uid(),expectedRevision:revision,input:{...due,kind:'IMPORT_ROW',batchId:failedBatch,rowIndex:1}});
   revision=first.revision;
   const second=await svc.followupCommand({...common,requestId:uid(),expectedRevision:revision,input:{...due,kind:'MANUAL_PO',sourceAccountId:'acct1',requestReference:'request-123',asin:'B000000001',fcCode:'ISK3',quantity:20}});
   revision=second.revision;followupId=second.followupId;
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR10Lines'))[0].n).toBe(1);
   expect((await svc.workspace({actorId:'worker',taskId})).followups).toHaveLength(2);
 });
 test('exact submission and independent reviewer approval, no invoice certification',async()=>{
   const submission=await svc.command(cmd('SUBMIT'));revision=submission.revision;submissionId=submission.submissionId;
   const sealed=await svc.sealedSubmission({actorId:'reviewer',taskId});
   expect(sealed.rows).toHaveLength(1);expect(sealed.followups).toHaveLength(2);
   const args={taskId,requestId:uid(),expectedRevision:revision,submissionId,decision:'APPROVE_WORK',feedback:null};
   await expect(svc.review({...args,actorId:'worker'})).rejects.toHaveProperty('status',403);
   const http=makeSqlHttp({prefix:'r10/po',makeRouter:makePoRouter,service:svc,permissions:id=>perms[id]||[]});
   const {taskId:resourceId,...body}=args;
   const res=await http('reviewer','post','/tasks/'+resourceId+'/reviews',body);expect(res.status).toBe(200);
   const approved=res.body.data;
   expect((await http('reviewer','post','/tasks/'+resourceId+'/reviews',body)).body.data.replayed).toBe(true);
   const sealedHttp=await http('reviewer','get','/tasks/'+resourceId+'/submission');expect(sealedHttp.status).toBe(200);expect(sealedHttp.body.data.rows).toHaveLength(1);
   expect(approved.status).toBe('APPROVED');expect(approved.invoiceVerified).toBe(false);
   await expect(query("UPDATE dbo.PemsR10Submissions SET SnapshotHash=REPLICATE('0',64)")).rejects.toThrow();
 });
 test('RS24 PO_LIFECYCLE: published seller-owner workflow creates one canonical recurring assignment with exact seller and supervisor scope',async()=>{
   const {acceptPortfolio}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   await acceptPortfolio({deps:deps(),studio,definition:definition(),publish:body=>svc.publish({...body,processing:processing()}),
     exerciseLifecycle:async({executor,taskId,revision,requestId,now,advanceMinutes,rows})=>{
       let rev=revision;
       const worker=()=>({actorId:'worker',taskId,requestId:requestId(),expectedRevision:rev});
       const submit=()=>({...worker(),action:'SUBMIT'});
       const dateAt=minutes=>new Date(now().getTime()+minutes*60000).toISOString();
       await expect(executor.command(submit())).rejects.toHaveProperty('status',400);
       const before=(await rows('SELECT COUNT(*) n FROM dbo.PemsR10Lines'))[0].n;
       const register={...worker(),action:'CREATE',input:{kind:'MANUAL_PO',sellerId:'s1',marketplace:'amazon.in',ownerId:'worker',sourceAccountId:'acct1',requestReference:'rs24-po-'+uid(),asin:'B000000001',fcCode:'ISK3',quantity:20,occurredAtUtc:dateAt(-5),dueAtUtc:dateAt(120),nextAction:'Follow up on the documented purchase order request',externalReceipt:'rs24-request-'+uid()}};
       const created=await executor.followupCommand(register);rev=created.revision;
       expect((await executor.followupCommand(register)).replayed).toBe(true);
       const first=await executor.command(submit());
       expect(first).toMatchObject({status:'SUBMITTED',invoiceVerified:false});
       const review={actorId:'reviewer',taskId,requestId:requestId(),expectedRevision:first.revision,submissionId:first.submissionId,decision:'RETURN_REWORK',feedback:'Document the current response and next accountable PO follow-up.'};
       await expect(executor.review({...review,actorId:'worker'})).rejects.toHaveProperty('status',403);
       const returned=await executor.review(review);
       expect(returned.status).toBe('REWORK');
       expect((await executor.review(review)).replayed).toBe(true);
       rev=(await executor.command({...worker(),expectedRevision:returned.revision,action:'RESTART_REWORK'})).revision;
       await expect(executor.command(submit())).rejects.toHaveProperty('status',409);
       advanceMinutes(1);
       const followup={...worker(),action:'EVENT',input:{followupId:created.followupId,evidence:{kind:'FOLLOW_UP',externalReceipt:'rs24-followup-'+uid(),performedBy:'Assigned brand manager',ownerId:'worker',occurredAtUtc:dateAt(-1),dueAtUtc:dateAt(120),nextAction:'Review purchase order status with seller; no invoice received.'}}};
       rev=(await executor.followupCommand(followup)).revision;
       expect((await executor.followupCommand(followup)).replayed).toBe(true);
       const second=await executor.command(submit());
       expect(second.submissionId).not.toBe(first.submissionId);
       const approve={actorId:'reviewer',taskId,requestId:requestId(),expectedRevision:second.revision,submissionId:second.submissionId,decision:'APPROVE_WORK'};
       await expect(executor.review({...approve,requestId:requestId(),submissionId:first.submissionId})).rejects.toHaveProperty('status',409);
       const approved=await executor.review(approve);
       expect(approved).toMatchObject({status:'APPROVED',invoiceVerified:false});
       expect((await executor.review(approve)).replayed).toBe(true);
       expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR10Lines'))[0].n).toBe(before);
       const sealed=await executor.sealedSubmission({actorId:'reviewer',taskId});
       expect(sealed.rows).toHaveLength(0);
       expect(sealed.followups).toHaveLength(1);
       expect((await rows('SELECT Id FROM dbo.PemsR10Submissions WHERE TaskInstanceId=@id',{id:taskId}))).toHaveLength(2);
     }});
 });

});
