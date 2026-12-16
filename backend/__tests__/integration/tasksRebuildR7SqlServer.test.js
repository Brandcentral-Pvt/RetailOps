'use strict';
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const sql=require('mssql');
const core=require('../../services/tasks/coreService');
const asp=require('../../services/tasks/r7AspService');
const policy=require('../../services/tasks/r7AspPolicy');
const names=[
 '115_tasks_replacement_foundation','116_tasks_replacement_studio',
 '117_tasks_replacement_execution','118_tasks_buy_box_workspace',
 '119_tasks_replacement_review','120_tasks_runtime_control',
 '121_tasks_canonical_contracts','122_tasks_workbook_import',
 '123_tasks_r4_management','124_tasks_business_calendars',
 '125_tasks_r5_buy_box_recovery','126_tasks_r6_oos_replenishment',
 '127_tasks_r6_oos_verification','128_tasks_r6_legacy_reconciliation',
 '129_tasks_r7_asp_reconciliation','130_tasks_r8_cases_communications','131_tasks_r9_df_order_operations'
];
const migrations=names.map(n=>require('../../migrations/'+n));
const suite=process.env.TASKS_R7_SQL_SMOKE==='1'?describe:describe.skip;
const id=()=>crypto.randomUUID().replace(/-/g,'').slice(0,24);
const perms={admin:['*'],worker:['tasks_view','tasks_execute'],reviewer:['tasks_view','tasks_approve']};
const security={
 globalUser:u=>u.Id==='admin',
 assertGlobal:u=>{if(u.Id!=='admin')throw Error('Restricted administrator');},
 market:m=>String(m||'').toLowerCase(),
 assertMarket:(_u,market)=>{if(!['amazon.in','ajio'].includes(String(market).toLowerCase()))throw Error('Marketplace denied');}
};
const explicitSeller=(u,seller)=>{
 if(u.Id!=='admin'&&u.Id!=='reviewer'&&!(u.Id==='worker'&&seller==='s1'))
   throw Error('Seller outside account assignment');
};
const definition=()=>({
 schemaVersion:1,profileKey:'ASP_RECONCILIATION',name:'DLY-003 ASP Monitoring',
 priority:'P2',source:null,description:'Compare approved source ASP',
 policy:{
   assignment:{strategy:'EXPLICIT',ownerId:'admin',assigneeIds:['worker']},
   schedule:{frequency:'MANUAL',timeZone:'Asia/Kolkata',calendarId:'reviewed-calendar'},
   deadlines:{workingMinutes:120},
   sources:{mode:'IMPORTED',
     allowedSourceKeys:['ACCOUNTING_CENTRAL','BRAND_CENTRAL','RETAILOPS'],
     maxAgeMinutes:1440,minimumCoveragePct:0},
   evidence:{requiredKinds:['SOURCE_SNAPSHOT'],minimumCount:0},
   completion:{mode:'MONITORING_DISPOSITION',
     criteria:'A reviewed priced dispute is not a corrected marketplace ASP',
     requiredOutputKeys:['observe_asp']},
   review:{mode:'HUMAN',reviewerId:'reviewer',fallbackQueue:'PRICING_ESCALATION'},
   escalation:{ownerId:'admin',fallbackQueue:'PRICING_ESCALATION',afterMinutes:180}
 },
 activities:[{key:'observe_asp',title:'Compare approved and observed ASP',
   instructions:'Submit source evidence and dispute rows',required:true,
   outputKind:'PRICE_ROW',dependsOn:[]}]
});
const pricing=()=>({currency:'INR',taxBasis:'INCLUSIVE',unitBasis:'EACH',
 tolerancePaise:500,baselineSource:'ACCOUNTING_CENTRAL',
 observationSources:['BRAND_CENTRAL','RETAILOPS'],
 maxObservationAgeMinutes:1440,recheckCriterion:'WITHIN_APPROVED_TOLERANCE',
 handoffMode:'DOCUMENTED_EXTERNAL',fallbackQueue:'PRICING_ESCALATION'});
const baseline=()=>({sellerId:'s1',marketplace:'amazon.in',catalogId:'a1',
 asin:'B000000001',price:'100.00',currency:'INR',
 taxBasis:'INCLUSIVE',unitBasis:'EACH',
 effectiveAtUtc:'2026-12-01T00:00:00.000Z',
 approvedVersion:'AC-2026-12',accountingReceipt:'accounting-approval-01',
 documentHash:'a'.repeat(64)});
async function connection(db){
 for(let i=0;i<50;i++){
   const pool=new sql.ConnectionPool({server:'127.0.0.1',port:1433,user:'sa',
     password:process.env.PEMS_TEST_SQLSERVER_PASSWORD,database:db,
     options:{encrypt:false,trustServerCertificate:true},
     connectionTimeout:4000,requestTimeout:90000,pool:{max:8,min:0}});
   try{await pool.connect();return pool;}catch(e){
     await pool.close().catch(()=>{});
     if(i===49)throw e;
     await new Promise(resolve=>setTimeout(resolve,650));
   }
 }
}
suite('R7 approved-price source and immutable dispute lifecycle on real SQL Server',()=>{
 jest.setTimeout(240000);
 let master,pool,dbName,studio,service,version,taskId,itemId,revision,tick;
 const flags=['NODE_ENV','TASKS_R7_ASP_ENABLED','TASKS_TEMPLATE_STUDIO_ENABLED',
   'TASKS_RUNTIME_CONTROL_ENABLED','TASKS_R4_MANAGEMENT_ENABLED',
   'TASKS_R5_BUY_BOX_ENABLED','TASKS_R6_OOS_ENABLED'];
 const oldFlags=Object.fromEntries(flags.map(k=>[k,process.env[k]]));
 const query=(statement,inputs={})=>{
   const req=pool.request();for(const [k,v] of Object.entries(inputs))req.input(k,v);
   return req.query(statement);
 };
 const rows=async(x,p)=>(await query(x,p)).recordset;
 const deps=()=>({sql,getPool:async()=>pool,
   resolveAccessProfile:async row=>({permissions:perms[row.Id]||[]}),
   security,explicitSeller,clock:()=>new Date(tick)});
 const future=minutes=>new Date(tick+minutes*60000).toISOString();
 const source=(value,overrides={})=>({itemId,price:value,currency:'INR',
   taxBasis:'INCLUSIVE',unitBasis:'EACH',source:'BRAND_CENTRAL',
   observedAtUtc:new Date(tick-30000).toISOString(),
   receiptId:'brand-report-'+id(),provenance:'REPORT',
   note:'Portal price report for this exact approved ASIN',...overrides});
 const taskAction=(action,rev,task=taskId)=>({
   actorId:'worker',taskId:task,requestId:id(),expectedRevision:rev,action
 });
 beforeAll(async()=>{
   tick=Date.now();
   process.env.NODE_ENV='test';
   process.env.TASKS_R7_ASP_ENABLED='true';
   process.env.TASKS_RUNTIME_CONTROL_ENABLED='true';
   process.env.TASKS_TEMPLATE_STUDIO_ENABLED='true';
   process.env.TASKS_R4_MANAGEMENT_ENABLED='true';
   process.env.TASKS_R5_BUY_BOX_ENABLED='true';
   process.env.TASKS_R6_OOS_ENABLED='false';
   dbName='TasksR7_'+id();master=await connection('master');
   await master.request().query('CREATE DATABASE ['+dbName+']');
   pool=await connection(dbName);
   await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
   await query(fs.readFileSync(path.join(__dirname,'../fixtures/tasksReplacementPhase1.sql'),'utf8'));
   // R6 migrations keep legacy OOS structures as a prerequisite. No old
   // OOS fact is written by the new ASP workflow.
   await query("CREATE TABLE dbo.OosIncidents(Id varchar(50) PRIMARY KEY,"+
     "SellerId varchar(50),Channel varchar(30),AsinCode varchar(50),"+
     "EpisodeKey varchar(100),Status varchar(20))");
   await query("UPDATE dbo.Asins SET AsinCode='B000000001' WHERE Id='a1'");
   for(const m of migrations){await m.up(pool,sql);await m.up(pool,sql);}
   await query("CREATE TABLE dbo.SchemaMigrations("+
     "Id varchar(50) PRIMARY KEY,Name nvarchar(200) NOT NULL)");
   for(const name of names)await query(
     'INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)',
     {id:name.slice(0,3),name:name+'.js'});
   studio=core.makeCore(deps());
   service=asp.makeAspR7(deps());
 });
 afterAll(async()=>{
   for(const [key,value] of Object.entries(oldFlags)){
     if(value===undefined)delete process.env[key];else process.env[key]=value;
   }
   await pool?.close();
   if(master){
     await master.request().query('ALTER DATABASE ['+dbName+
       '] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;DROP DATABASE ['+dbName+']');
     await master.close();
   }
 });
 test('migration129 applies twice, remains off by default without flag and retains old tasks',async()=>{
   expect((await rows("SELECT Id FROM dbo.PemsTaskInstances WHERE Id='old'"))).toHaveLength(1);
   const state=await service.status({actorId:'admin'});
   expect(state.enabled).toBe(true);
   expect(state.accountingProviderCertified).toBe(false);
   expect(state.marketplaceWriteEnabled).toBe(false);
   expect((await rows("SELECT COUNT(*) n FROM dbo.PemsR7ApprovedBaselines"))[0].n).toBe(0);
 });
 test('approved INR source version is explicit, manager only and immutable',async()=>{
   version=await studio.createDraft({actorId:'admin',requestId:'r7-draft',
     expectedRevision:0,definition:definition()});
   expect(version.readiness.policyComplete).toBe(true);
   await expect(service.publish({actorId:'worker',versionId:version.id,
     requestId:id(),expectedRevision:0,pricing:pricing()}))
     .rejects.toHaveProperty('status',403);
   const args={actorId:'admin',versionId:version.id,requestId:'r7-publish',
     expectedRevision:0,pricing:pricing()};
   expect((await service.publish(args)).status).toBe('PUBLISHED');
   expect((await service.publish(args)).replayed).toBe(true);
   expect((await service.publishedPolicy({actorId:'admin',versionId:version.id}))
     .config.tolerancePaise).toBe(500);
   await expect(query("UPDATE dbo.PemsR7AspPolicies SET ConfigHash=REPLICATE('0',64)"))
     .rejects.toThrow();
 });
 test('approved Accounting Central import is seller-scoped, effective and immutable',async()=>{
   const args={actorId:'admin',versionId:version.id,
     requestId:'r7-baseline',expectedRevision:0,rows:[baseline()]};
   expect((await service.importBaseline(args)).imported).toBe(1);
   expect((await service.importBaseline(args)).replayed).toBe(true);
   const imported=await rows("SELECT ApprovedPaise,AccountingReceipt FROM dbo.PemsR7ApprovedBaselines");
   expect(imported).toHaveLength(1);
   expect(Number(imported[0].ApprovedPaise)).toBe(10000);
   expect(imported[0].AccountingReceipt).toBe('accounting-approval-01');
   await expect(query("UPDATE dbo.PemsR7ApprovedBaselines SET ApprovedPaise=500"))
     .rejects.toThrow();
   await expect(service.importBaseline({...args,requestId:id(),
     rows:[{...baseline(),sellerId:'s2'}]})).rejects.toHaveProperty('status',400);
 });
 test('manual assignment pins exact current seller and ASP baseline, never unknown catalog',async()=>{
   const args={actorId:'admin',requestId:'r7-assignment',expectedRevision:0,
     versionId:version.id,assigneeId:'worker',reviewerId:'reviewer',
     sellerIds:['s1'],dueAtUtc:future(180)};
   const assigned=await service.assign(args);
   taskId=assigned.id;revision=assigned.revision;
   expect(assigned.itemCount).toBe(1);
   expect((await service.assign(args)).replayed).toBe(true);
   const view=await service.workspace({actorId:'worker',taskId});
   itemId=view.items[0].id;
   expect(view.items[0].approvedPrice).toBe('100.00');
   expect(view.items[0].observedPrice).toBe(null);
   expect(view.certifiedCorrection).toBe(false);
   await expect(service.assign({...args,requestId:id(),sellerIds:['s2']}))
     .rejects.toHaveProperty('status',403);
 });
 test('exact ₹5 is in tolerance, ₹5.01 creates one persistent dispute',async()=>{
   revision=(await service.command(taskAction('ACCEPT',revision))).revision;
   revision=(await service.command(taskAction('START',revision))).revision;
   const inside=await service.observe({actorId:'worker',taskId,requestId:'r7-plus-five',
     expectedRevision:revision,observation:source('105.00')});
   revision=inside.revision;
   expect(inside.classification).toBe('IN_TOLERANCE');
   expect(inside.delta).toBe('5.00');
   expect((await rows("SELECT COUNT(*) n FROM dbo.PemsR7PriceCases"))[0].n).toBe(0);
   const args={actorId:'worker',taskId,requestId:'r7-plus-five-one',
     expectedRevision:revision,observation:source('105.01')};
   const outside=await service.observe(args);
   revision=outside.revision;
   expect(outside.classification).toBe('EXCEPTION');
   expect(outside.absoluteVariance).toBe('5.01');
   expect(outside.caseId).toBeTruthy();
   expect((await service.observe(args)).replayed).toBe(true);
   expect((await rows("SELECT COUNT(*) n FROM dbo.PemsR7PriceCases"))[0].n).toBe(1);
   await expect(query("DELETE FROM dbo.PemsR7Observations")).rejects.toThrow();
   await query("UPDATE dbo.Users SET IsActive=0 WHERE Id='worker'");
   try{await expect(service.observe({...args,requestId:id(),
     expectedRevision:revision})).rejects.toHaveProperty('status',403);}
   finally{await query("UPDATE dbo.Users SET IsActive=1 WHERE Id='worker'");}
 });
 test('sealed price sheet and independent review approve a dispute, not marketplace price',async()=>{
   const submitted=await service.command(taskAction('SUBMIT',revision));
   revision=submitted.revision;
   expect(submitted.status).toBe('SUBMITTED');
   expect(submitted.exceptions).toBe(1);
   const sealed=(await rows(
     'SELECT SnapshotJson,SnapshotHash FROM dbo.PemsR7Submissions WHERE TaskInstanceId=@task',
     {task:taskId}))[0];
   expect(policy.hex(JSON.parse(sealed.SnapshotJson))).toBe(sealed.SnapshotHash);
   const sheet=await service.sealedSheet({actorId:'reviewer',taskId});
   expect(sheet.complete).toBe(true);
   expect(sheet.submission.snapshotHash).toBe(sealed.SnapshotHash);
   expect(sheet.rows).toMatchObject([{
     id:itemId,approvedPrice:'100.00',observedPrice:'105.01',
     delta:'5.01',status:'EXCEPTION'
   }]);
   await expect(service.review({actorId:'worker',taskId,requestId:id(),
     expectedRevision:revision,submissionId:submitted.submissionId,
     decisions:[{itemId,decision:'APPROVE_DISPUTE'}]}))
     .rejects.toHaveProperty('status',403);
   const decision={actorId:'reviewer',taskId,requestId:'r7-review',
     expectedRevision:revision,submissionId:submitted.submissionId,
     decisions:[{itemId,decision:'APPROVE_DISPUTE',feedback:'Checked Accounting receipt'}]};
   const result=await service.review(decision);
   revision=result.revision;
   expect(result.status).toBe('APPROVED');
   expect(result.businessCorrectionsVerified).toBe(0);
   expect((await service.review(decision)).replayed).toBe(true);
   await expect(query("UPDATE dbo.PemsR7ReviewRows SET Decision='RETURN_REWORK'"))
     .rejects.toThrow();
 });
 test('vendor handoff, attributed response and later recheck remain unverified',async()=>{
   await expect(service.createHandoff({
     actorId:'admin',taskId,requestId:'unreviewed-target',expectedRevision:revision,
     itemId,ownerId:'worker',recipientName:'Vendor pricing manager',
     externalReference:'approved-dispute-reference-01',
     proposedCorrection:'99.00',dueAtUtc:future(300),
     reason:'Attempted change to a target that was never approved in the baseline'
   })).rejects.toHaveProperty('status',400);
   const created=await service.createHandoff({
     actorId:'admin',taskId,requestId:'r7-handoff',
     expectedRevision:revision,itemId,ownerId:'worker',
     recipientName:'Vendor pricing manager',
     externalReference:'approved-dispute-reference-01',
     proposedCorrection:'100.00',dueAtUtc:future(300),
     reason:'Manager-approved exact mismatch requires vendor price correction'
   });
   revision=created.revision;
   expect(created.state).toBe('REQUESTED');
   expect(created.externalMessageSent).toBe(false);
   expect(created.marketplacePriceUpdated).toBe(false);
   const reply=await service.vendorReport({actorId:'worker',taskId,
     requestId:'r7-vendor-response',expectedRevision:revision,
     handoffId:created.id,receiptId:'vendor-case-response-01',
     note:'Vendor manager reported the correction in their portal today'});
   revision=reply.revision;
   expect(reply.state).toBe('CORRECTION_REPORTED');
   expect(reply.independentlyVerified).toBe(false);
   tick+=2*60000;
   const recheck=await service.recheck({actorId:'worker',taskId,
     requestId:'r7-recheck',expectedRevision:revision,handoffId:created.id,
     observation:source('105.00',{
       observedAtUtc:new Date(tick-1000).toISOString(),
       receiptId:'fresh-brand-price-report-01'
     })});
   revision=recheck.revision;
   expect(recheck.status).toBe('RECHECK_REPORTED_WITHIN_TOLERANCE');
   expect(recheck.independentlyVerified).toBe(false);
   expect(recheck.priceCaseClosed).toBe(false);
   expect((await rows("SELECT Status FROM dbo.PemsR7PriceCases"))[0].Status).toBe('OPEN');
   const checks=await rows("SELECT Currency,TaxBasis,UnitBasis,ComparisonReason,"+
     "Status,DeltaPaise FROM dbo.PemsR7Rechecks");
   expect(checks).toHaveLength(1);
   expect(checks[0]).toMatchObject({
     Currency:'INR',TaxBasis:'INCLUSIVE',UnitBasis:'EACH',
     ComparisonReason:'WITHIN_INCLUSIVE_INR_FIVE',
     Status:'RECHECK_REPORTED_WITHIN_TOLERANCE'
   });
   expect(Number(checks[0].DeltaPaise)).toBe(500);
 });
 test('feature switch blocks execution but preserves all approved sources and dispute history',async()=>{
   process.env.TASKS_R7_ASP_ENABLED='false';
   try{
     expect((await service.status({actorId:'admin'})).enabled).toBe(false);
     await expect(service.workspace({actorId:'worker',taskId}))
       .rejects.toHaveProperty('status',409);
   }finally{process.env.TASKS_R7_ASP_ENABLED='true';}
   expect((await rows("SELECT COUNT(*) n FROM dbo.PemsR7ApprovedBaselines"))[0].n).toBe(1);
   expect((await rows("SELECT COUNT(*) n FROM dbo.PemsR7ReviewRows"))[0].n).toBe(1);
 });
 test('RS24 ASP_RECONCILIATION: published seller-owner workflow creates one canonical recurring assignment with exact seller and supervisor scope',async()=>{
   const {acceptPortfolio}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   await acceptPortfolio({deps:deps(),studio,definition:definition(),publish:body=>service.publish({...body,pricing:pricing()}),prepare:async({versionId,requestId})=>{await service.importBaseline({actorId:'admin',versionId,requestId:requestId(),expectedRevision:0,rows:[{...baseline(),approvedVersion:'RS24-AC',accountingReceipt:'rs24-accounting-approval'}]});},
     exerciseLifecycle:async({executor,taskId,revision,requestId,now,advanceMinutes,rows})=>{
       let rev=revision;
       const worker=()=>({actorId:'worker',taskId,requestId:requestId(),expectedRevision:rev});
       const work=await executor.workspace({actorId:'worker',taskId});
       expect(work.items).toMatchObject([{asin:'B000000001',approvedPrice:'100.00'}]);
       const item=work.items[0];
       const submit=()=>({...worker(),action:'SUBMIT'});
       await expect(executor.command(submit())).rejects.toHaveProperty('status',400);
       const observe=async()=>{
         const args={...worker(),observation:source('105.01',{itemId:item.id,observedAtUtc:new Date(now().getTime()-30000).toISOString()})};
         const result=await executor.observe(args);
         expect(result).toMatchObject({classification:'EXCEPTION',absoluteVariance:'5.01'});
         rev=result.revision;
         expect((await executor.observe(args)).replayed).toBe(true);
       };
       await observe();
       const initial=await executor.command(submit());
       expect(initial).toMatchObject({status:'SUBMITTED',exceptions:1,priceCorrectionVerified:false});
       const review={actorId:'reviewer',taskId,requestId:requestId(),expectedRevision:initial.revision,submissionId:initial.submissionId,decisions:[{itemId:item.id,decision:'RETURN_REWORK',feedback:'Attach a current observed price source.'}]};
       await expect(executor.review({...review,actorId:'worker'})).rejects.toHaveProperty('status',403);
       const returned=await executor.review(review);
       expect(returned.status).toBe('REWORK');
       expect((await executor.review(review)).replayed).toBe(true);
       rev=returned.revision;
       rev=(await executor.command({...worker(),action:'RESTART_REWORK'})).revision;
       await expect(executor.command(submit())).rejects.toHaveProperty('status',400);
       advanceMinutes(1);
       await observe();
       const second=await executor.command(submit());
       expect(second.submissionId).not.toBe(initial.submissionId);
       const approve={actorId:'reviewer',taskId,requestId:requestId(),expectedRevision:second.revision,submissionId:second.submissionId,decisions:[{itemId:item.id,decision:'APPROVE_DISPUTE',feedback:'Reviewed the updated recorded ASP dispute.'}]};
       await expect(executor.review({...approve,requestId:requestId(),submissionId:initial.submissionId})).rejects.toHaveProperty('status',409);
       const reviewResult=await executor.review(approve);
       expect(reviewResult).toMatchObject({status:'APPROVED',businessCorrectionsVerified:0});
       expect((await executor.review(approve)).replayed).toBe(true);
       expect((await rows('SELECT Id FROM dbo.PemsR7Submissions WHERE TaskInstanceId=@id',{id:taskId}))).toHaveLength(2);
     }});
 });

});
