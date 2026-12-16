'use strict';
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const sql=require('mssql');
const core=require('../../services/tasks/coreService');
const df=require('../../services/tasks/r9DfService');
const policy=require('../../services/tasks/r9DfPolicy');
const names=[
 '115_tasks_replacement_foundation','116_tasks_replacement_studio',
 '117_tasks_replacement_execution','118_tasks_buy_box_workspace',
 '119_tasks_replacement_review','120_tasks_runtime_control',
 '121_tasks_canonical_contracts','122_tasks_workbook_import',
 '123_tasks_r4_management','124_tasks_business_calendars',
 '125_tasks_r5_buy_box_recovery','126_tasks_r6_oos_replenishment',
 '127_tasks_r6_oos_verification','128_tasks_r6_legacy_reconciliation',
 '129_tasks_r7_asp_reconciliation','130_tasks_r8_cases_communications',
 '131_tasks_r9_df_order_operations'
];
const migrations=names.map(name=>require('../../migrations/'+name));
const suite=process.env.TASKS_R9_SQL_SMOKE==='1'?describe:describe.skip;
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
const processing=()=>({
 timeZone:'Asia/Kolkata',workdays:[1,2,3,4,5,6],
 downloadCutoffLocal:'13:30',maxLabelsPerBatch:50,
 primarySource:'BRAND_CENTRAL',fallbackSource:'VENDOR_CENTRAL',
 terminalCondition:'READY_FOR_PICKUP',manifestCloseRule:'AFTER_DISPATCH',
 sourceProvenances:['MANUAL_PORTAL','EXTERNAL_FILE',
   'WAREHOUSE_ATTESTATION','CARRIER_RECEIPT'],
 fallbackQueue:'DF_OPERATIONS_ESCALATION',
 printerPrerequisite:'EXPLICIT_CONFIRMATION'
});
const definition=()=>({
 schemaVersion:1,profileKey:'DF_ORDER_OPERATIONS',name:'DLY-005 DF Orders',
 priority:'P1',source:null,description:'Documented Direct Fulfilment source order processing',
 policy:{
   assignment:{strategy:'EXPLICIT',ownerId:'admin',assigneeIds:['worker']},
   schedule:{frequency:'MANUAL',timeZone:'Asia/Kolkata',calendarId:'reviewed-calendar'},
   deadlines:{workingMinutes:180},
   sources:{mode:'MANUAL',allowedSourceKeys:[
     'BRAND_CENTRAL','VENDOR_CENTRAL','MANUAL_PORTAL',
     'EXTERNAL_FILE','WAREHOUSE_ATTESTATION','CARRIER_RECEIPT'],
     maxAgeMinutes:1440,minimumCoveragePct:0},
   evidence:{requiredKinds:['EXTERNAL_RECEIPT'],minimumCount:0},
   completion:{mode:'MONITORING_DISPOSITION',
     criteria:'Every shipment is terminal under reviewed rules or owns a documented exception',
     requiredOutputKeys:['record_df_stage']},
   review:{mode:'HUMAN',reviewerId:'reviewer',
     fallbackQueue:'DF_OPERATIONS_ESCALATION'},
   escalation:{ownerId:'admin',fallbackQueue:'DF_OPERATIONS_ESCALATION',
     afterMinutes:180}
 },
 activities:[{key:'record_df_stage',title:'Record shipment milestone',
   instructions:'Observe the actual source, warehouse and carrier receipts',
   required:true,outputKind:'ORDER_SHIPMENT',dependsOn:[]}]
});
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
suite('R9 source-backed DF shipment and manifest lifecycle on real SQL Server',()=>{
 jest.setTimeout(240000);
 let pool,master,dbName,studio,svc,version,taskId,revision,tick,orders={},manifestId,
   submittedId,labelBatchId;
 const flags=['NODE_ENV','TASKS_R9_DF_ENABLED','TASKS_TEMPLATE_STUDIO_ENABLED',
   'TASKS_RUNTIME_CONTROL_ENABLED','TASKS_R4_MANAGEMENT_ENABLED',
   'TASKS_R5_BUY_BOX_ENABLED','TASKS_R6_OOS_ENABLED','TASKS_R7_ASP_ENABLED',
   'TASKS_R8_CASES_COMMUNICATIONS_ENABLED'];
 const previous=Object.fromEntries(flags.map(k=>[k,process.env[k]]));
 const date=m=>new Date(tick+m*60000).toISOString();
 const query=(statement,params={})=>{
   const r=pool.request();
   for(const [key,value] of Object.entries(params))r.input(key,value);
   return r.query(statement);
 };
 const rows=async(sqlText,p)=>(await query(sqlText,p)).recordset;
 const deps=()=>({sql,getPool:async()=>pool,
   resolveAccessProfile:async row=>({permissions:perms[row.Id]||[]}),
   security,explicitSeller,clock:()=>new Date(tick)});
 const command=(action,rev=revision)=>({
   actorId:'worker',taskId,requestId:uid(),expectedRevision:rev,action
 });
 const order=(orderNumber,{fallback=false}={})=>({
   sellerId:'s1',marketplace:'amazon.in',sourceAccountId:'acct1',
   externalOrderId:'DF-ORDER-'+orderNumber,shipmentId:'SHIP-'+orderNumber,
   warehouseId:'WH1',carrier:'Carrier_A',
   sourcePath:fallback?'VENDOR_CENTRAL':'BRAND_CENTRAL',
   ...(fallback?{fallbackReason:'Primary Brand Central portal unavailable'}:{}),
   printerReady:fallback,qzTrayReady:fallback,
   observedAtUtc:date(-60),sourceReceipt:'external-order-source-'+orderNumber,
   processingDueAtUtc:date(600),sourceProvenance:'MANUAL_PORTAL'
 });
 const stage=(orderId,eventType,when,overrides={})=>({
   actorId:'worker',taskId,requestId:uid(),expectedRevision:revision,
   evidence:{orderId,eventType,occurredAtUtc:date(when),
     sourceProvenance:'MANUAL_PORTAL',
     externalReceipt:'external-'+eventType.toLowerCase()+'-receipt',
     staffKind:'EMPLOYEE',performedBy:'worker',
     note:'External source contains actual evidenced shipment processing step',
     ...overrides}
 });
 beforeAll(async()=>{
   tick=Date.now();
   process.env.NODE_ENV='test';
   process.env.TASKS_R9_DF_ENABLED='true';
   process.env.TASKS_TEMPLATE_STUDIO_ENABLED='true';
   process.env.TASKS_RUNTIME_CONTROL_ENABLED='true';
   process.env.TASKS_R4_MANAGEMENT_ENABLED='true';
   process.env.TASKS_R5_BUY_BOX_ENABLED='true';
   process.env.TASKS_R6_OOS_ENABLED='false';
   process.env.TASKS_R7_ASP_ENABLED='false';
   process.env.TASKS_R8_CASES_COMMUNICATIONS_ENABLED='false';
   dbName='TasksR9_'+uid();master=await connection('master');
   await master.request().query('CREATE DATABASE ['+dbName+']');
   pool=await connection(dbName);
   await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
   await query(fs.readFileSync(path.join(__dirname,
     '../fixtures/tasksReplacementPhase1.sql'),'utf8'));
   await query("CREATE TABLE dbo.OosIncidents(Id varchar(50) PRIMARY KEY,"+
     "SellerId varchar(50),Channel varchar(30),AsinCode varchar(50),"+
     "EpisodeKey varchar(100),Status varchar(20))");
   await query("UPDATE dbo.Asins SET AsinCode='B000000001' WHERE Id='a1'");
   for(const m of migrations){await m.up(pool,sql);await m.up(pool,sql);}
   await query("CREATE TABLE dbo.SchemaMigrations("+
     "Id varchar(50) PRIMARY KEY,Name nvarchar(200) NOT NULL)");
   for(const n of names){
     await query('INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)',
       {id:n.slice(0,3),name:n+'.js'});
   }
   studio=core.makeCore(deps());
   svc=df.makeDfR9(deps());
 });
 afterAll(async()=>{
   for(const [key,value] of Object.entries(previous)){
     if(value===undefined)delete process.env[key];else process.env[key]=value;
   }
   await pool?.close();
   if(master){
     await master.request().query('ALTER DATABASE ['+dbName+
       '] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;DROP DATABASE ['+dbName+']');
     await master.close();
   }
 });
 test('migration131 can replay twice without seeding orders or rewriting older task history',async()=>{
   expect((await rows("SELECT Id FROM dbo.PemsTaskInstances WHERE Id='old'"))).toHaveLength(1);
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR9Orders'))[0].n).toBe(0);
   const status=await svc.status({actorId:'worker'});
   expect(status.enabled).toBe(true);
   expect(status.labelGeneratorInstalled).toBe(false);
   expect(status.manifestDispatchIntegrated).toBe(false);
 });
 test('current global manager publishes reviewed source, cutoff, workdays and terminal policy',async()=>{
   version=await studio.createDraft({actorId:'admin',requestId:'df-r9-draft',
     expectedRevision:0,definition:definition()});
   expect(version.readiness.policyComplete).toBe(true);
   await expect(svc.publish({actorId:'worker',versionId:version.id,
     requestId:uid(),expectedRevision:0,processing:processing()}))
     .rejects.toHaveProperty('status',403);
   const args={actorId:'admin',versionId:version.id,
     requestId:'df-policy-publish',expectedRevision:0,processing:processing()};
   expect((await svc.publish(args)).status).toBe('PUBLISHED');
   expect((await svc.publish(args)).replayed).toBe(true);
   const pinned=await svc.publishedPolicy({actorId:'admin',versionId:version.id});
   expect(pinned.config).toMatchObject({
     downloadCutoffLocal:'13:30',maxLabelsPerBatch:50,
     primarySource:'BRAND_CENTRAL',fallbackSource:'VENDOR_CENTRAL',
     terminalCondition:'READY_FOR_PICKUP'
   });
   await expect(query("UPDATE dbo.PemsR9DfPolicies SET ConfigHash=REPLICATE('0',64)"))
     .rejects.toThrow();
 });
 test('assign exactly authorized DF portfolio and import three genuine source shipment identities',async()=>{
   const args={actorId:'admin',requestId:'df-assign',expectedRevision:0,
     versionId:version.id,assigneeId:'worker',reviewerId:'reviewer',
     sellerIds:['s1'],dueAtUtc:date(300)};
   const assigned=await svc.assign(args);
   taskId=assigned.id;revision=assigned.revision;
   expect(assigned.status).toBe('ASSIGNED');
   expect((await svc.assign(args)).replayed).toBe(true);
   await expect(svc.assign({...args,requestId:uid(),sellerIds:['s2']}))
     .rejects.toHaveProperty('status',403);
   revision=(await svc.command(command('ACCEPT'))).revision;
   revision=(await svc.command(command('START'))).revision;
   const source={actorId:'worker',taskId,requestId:'df-source-orders',
     expectedRevision:revision,
     orders:[order('A'),order('B'),order('C',{fallback:true})]};
   const imported=await svc.importOrders(source);
   revision=imported.revision;
   expect(imported.registered).toBe(3);
   for(let i=0;i<3;i++)orders[['A','B','C'][i]]=imported.records[i].orderId;
   expect((await svc.importOrders(source)).replayed).toBe(true);
   const view=await svc.workspace({actorId:'worker',taskId});
   expect(view.pagination.total).toBe(3);
   expect(view.items.find(x=>x.id===orders.C).sourcePath).toBe('VENDOR_CENTRAL');
   expect(view.invoiceGeneratedByRetailOps).toBe(false);
   expect((await svc.findExisting({actorId:'worker',taskId,sellerId:'s1',
     marketplace:'amazon.in',sourceAccountId:'acct1',
     externalOrderId:'DF-ORDER-A',shipmentId:'SHIP-A'})).order.id).toBe(orders.A);
   await expect(svc.importOrders({...source,requestId:uid(),expectedRevision:revision,
     orders:[{...order('D'),sellerId:'s2'}]}))
     .rejects.toHaveProperty('status',403);
   await expect(query("UPDATE dbo.PemsR9Orders SET Carrier='FAKE'"))
     .rejects.toThrow();
 });
 test('invoice is separate from label, print and pack, with bounded mixed batch failures',async()=>{
   await expect(svc.stage(stage(orders.A,'PACKED_CONFIRMED',-50,{
     sourceProvenance:'WAREHOUSE_ATTESTATION',
     staffKind:'WAREHOUSE',performedBy:'packing staff'
   }))).rejects.toHaveProperty('status',409);
   revision=(await svc.stage(stage(orders.A,'INVOICE_RECORDED',-51))).revision;
   revision=(await svc.stage(stage(orders.B,'INVOICE_RECORDED',-50))).revision;
   const source={
     batchReference:'df-source-label-batch-1',sourcePath:'BRAND_CENTRAL',
     recordedAtUtc:date(-40),items:[
       {orderId:orders.A,outcome:'SUCCEEDED',occurredAtUtc:date(-45),
         receipt:'brand-central-label-A',
         note:'Externally downloaded first shipment label with receipt'},
       {orderId:orders.B,outcome:'FAILED',occurredAtUtc:date(-44),
         failureCode:'SOURCE_LABEL_ERROR',
         note:'External source failed to download this one label',
         nextAction:'Retry the failed portal shipment label after investigation',
         nextFollowUpAtUtc:date(120)}
     ]
   };
   const args={actorId:'worker',taskId,requestId:'r9-first-batch',
     expectedRevision:revision,batch:source};
   const result=await svc.recordLabelBatch(args);
   revision=result.revision;labelBatchId=result.batchId;
   expect(result).toMatchObject({
     attempted:2,succeeded:1,failed:1,printed:0,packed:0,dispatched:0
   });
   expect(result.results[1].exceptionRecorded).toBe(true);
   expect((await svc.recordLabelBatch(args)).replayed).toBe(true);
   const batch=await svc.labelBatchDetails({actorId:'worker',taskId,batchId:labelBatchId});
   expect(batch.results).toHaveLength(2);
   expect(batch.results.find(x=>x.orderId===orders.B).outcome).toBe('FAILED');
   const current=await svc.workspace({actorId:'worker',taskId});
   expect(current.items.find(x=>x.id===orders.A).stages.label).toBe(true);
   expect(current.items.find(x=>x.id===orders.A).stages.print).toBe(false);
   expect(current.items.find(x=>x.id===orders.B).exceptionOpen).toBe(true);
   await expect(query("DELETE FROM dbo.PemsR9LabelBatchResults")).rejects.toThrow();
 });
 test('warehouse print, packing, RTD and manifest are distinct, with closure forbidden before dispatch',async()=>{
   revision=(await svc.stage(stage(orders.A,'PRINT_CONFIRMED',-40,{
     sourceProvenance:'WAREHOUSE_ATTESTATION',
     staffKind:'WAREHOUSE',performedBy:'warehouse-print-operator'
   }))).revision;
   revision=(await svc.stage(stage(orders.A,'PACKED_CONFIRMED',-35,{
     sourceProvenance:'WAREHOUSE_ATTESTATION',
     staffKind:'WAREHOUSE',performedBy:'warehouse-pack-team'
   }))).revision;
   revision=(await svc.stage(stage(orders.A,'RTD_RECORDED',-30))).revision;
   const registered=await svc.registerManifest({
     actorId:'worker',taskId,requestId:'r9-manifest-1',
     expectedRevision:revision,manifest:{
       sellerId:'s1',marketplace:'amazon.in',sourceAccountId:'acct1',
       warehouseId:'WH1',carrier:'Carrier_A',
       externalManifestId:'PORTAL-MANIFEST-001',method:'MANUAL_SCAN',
       externalReceipt:'external-manifest-create-001',recordedAtUtc:date(-27)
     }
   });
   manifestId=registered.manifestId;revision=registered.revision;
   expect(registered.manifestClosed).toBe(false);
   revision=(await svc.stage(stage(orders.A,'MANIFEST_ASSOCIATED',-25,{
     manifestId,externalReceipt:'external-manifest-association-A'
   }))).revision;
   await expect(svc.closeManifest({
     actorId:'worker',taskId,requestId:'attempt-early-close',
     expectedRevision:revision,manifestId,
     externalReceipt:'portal-close-before-dispatch',
     occurredAtUtc:date(-23),note:'Attempt to close before evidence of carrier dispatch'
   })).rejects.toHaveProperty('status',409);
   revision=(await svc.stage(stage(orders.A,'PICKUP_READY_RECORDED',-20,{
     sourceProvenance:'WAREHOUSE_ATTESTATION',
     staffKind:'WAREHOUSE',performedBy:'warehouse-pickup-staff'
   }))).revision;
   const before=await svc.workspace({actorId:'worker',taskId});
   expect(before.items.find(x=>x.id===orders.A).terminal).toBe(true);
   expect(before.items.find(x=>x.id===orders.A).stages.dispatch).toBe(false);
   expect(before.manifests[0].state).toBe('OPEN');
 });
 test('unresolved fallback order needs an owned source exception, and sealed review never claims delivery',async()=>{
   const fallback=await svc.stage(stage(orders.C,'EXCEPTION_RECORDED',-18,{
     sourceProvenance:'MANUAL_PORTAL',externalReceipt:null,
     note:'Vendor Central fallback source is missing an approved warehouse confirmation',
     nextAction:'Confirm actual printer and warehouse processing with the assigned staff',
     nextFollowUpAtUtc:date(180)
   }));
   revision=fallback.revision;
   const sub=await svc.command(command('SUBMIT'));
   revision=sub.revision;submittedId=sub.submissionId;
   expect(sub).toMatchObject({status:'SUBMITTED',itemCount:3,
     terminal:1,exceptions:2,physicallyDelivered:false});
   const sealed=await svc.sealedSubmission({actorId:'reviewer',taskId});
   expect(sealed.complete).toBe(true);
   expect(sealed.rows).toHaveLength(3);
   expect(sealed.rows.find(x=>x.orderId===orders.A).terminal).toBe(true);
   expect(sealed.rows.find(x=>x.orderId===orders.C).exceptionOpen).toBe(true);
   await expect(svc.review({actorId:'worker',taskId,requestId:uid(),
     expectedRevision:revision,submissionId:submittedId,
     decision:'APPROVE_WORK',feedback:null})).rejects.toHaveProperty('status',403);
   const approve={actorId:'reviewer',taskId,requestId:'df-review-accept',
     expectedRevision:revision,submissionId:submittedId,
     decision:'APPROVE_WORK',feedback:'Source exception owners remain accountable'};
   const done=await svc.review(approve);
   revision=done.revision;
   expect(done.status).toBe('APPROVED');
   expect(done.shipmentsDeliveredByReview).toBe(false);
   expect((await svc.review(approve)).replayed).toBe(true);
 });
 test('post-approval carrier evidence permits manifest closure but never asserts delivery',async()=>{
   const dispatched=await svc.stage(stage(orders.A,'DISPATCH_RECORDED',-10,{
     sourceProvenance:'CARRIER_RECEIPT',staffKind:'CARRIER',
     performedBy:'carrier-handover-representative',
     externalReceipt:'carrier-handover-receipt-A'
   }));
   revision=dispatched.revision;
   expect(dispatched.carrierHandoverIndependentlyVerified).toBe(false);
   const close=await svc.closeManifest({
     actorId:'worker',taskId,requestId:'real-manifest-close',
     expectedRevision:revision,manifestId,
     externalReceipt:'external-manifest-closed-confirmation',
     occurredAtUtc:date(-5),
     note:'Carrier dispatched the associated shipment before this closure'
   });
   revision=close.revision;
   expect(close.manifestClosedReported).toBe(true);
   expect(close.businessDelivered).toBe(false);
   const after=await svc.workspace({actorId:'worker',taskId});
   expect(after.manifests.find(x=>x.id===manifestId).state).toBe('CLOSED');
   expect((await rows("SELECT COUNT(*) n FROM dbo.PemsR9LabelBatchResults "+
     "WHERE Outcome='FAILED'"))[0].n).toBe(1);
 });
 test('disabled feature blocks business reads while preserving source, labels and manifest history',async()=>{
   process.env.TASKS_R9_DF_ENABLED='false';
   try{
     expect((await svc.status({actorId:'admin'})).enabled).toBe(false);
     await expect(svc.workspace({actorId:'worker',taskId}))
       .rejects.toHaveProperty('status',409);
   }finally{process.env.TASKS_R9_DF_ENABLED='true';}
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR9Orders'))[0].n).toBe(3);
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR9Submissions'))[0].n).toBe(1);
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR9Reviews'))[0].n).toBe(1);
 });
 test('RS24 DF_ORDER_OPERATIONS: published seller-owner workflow creates one canonical recurring assignment with exact seller and supervisor scope',async()=>{
   const {acceptPortfolio,exerciseGeneratedLifecycle}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   await acceptPortfolio({deps:deps(),studio,definition:definition(),publish:body=>svc.publish({...body,processing:processing()}),
    exerciseLifecycle:async context=>{
     const {executor,taskId,now,advanceMinutes}=context;
     let orderId;
     const time=minutes=>new Date(now().getTime()+minutes*60000).toISOString();
     const result=await exerciseGeneratedLifecycle(context,async({write,round})=>{
      if(round===1){
       const imported=await write('importOrders',{orders:[{...order('RS26'),observedAtUtc:time(-60),processingDueAtUtc:time(600)}]});
       expect(imported.registered).toBe(1);orderId=imported.records[0].orderId;
      }else advanceMinutes(1);
      await write('stage',{evidence:{
       orderId,eventType:'EXCEPTION_RECORDED',occurredAtUtc:time(-5),sourceProvenance:'MANUAL_PORTAL',externalReceipt:null,
       staffKind:'EMPLOYEE',performedBy:'worker',note:'Warehouse shipment source requires follow-up, review '+round,
       nextAction:'Confirm actual warehouse processing before reporting shipment complete',nextFollowUpAtUtc:time(180)
      }});
     });
     expect(result.second.itemCount).toBe(1);expect(result.second.exceptions).toBe(1);
     expect(result.second.physicallyDelivered).toBe(false);
     expect(result.approved.shipmentsDeliveredByReview).toBe(false);
     expect((await executor.sealedSubmission({actorId:'reviewer',taskId})).rows).toHaveLength(1);
    }});
 });

});
