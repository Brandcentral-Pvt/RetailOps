'use strict';
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const sql=require('mssql');
const core=require('../../services/tasks/coreService');
const ops=require('../../services/tasks/r14OperationsService');
const {makeTaskDetails}=require('../../services/tasks/taskDetailService');
const performance=require('../../services/tasks/r12PerformancePolicy');
const {makeSqlHttp}=require('../../testUtils/tasksSqlHttpFixture');
const {makeDirectory}=require('../../services/tasks/workspaceDirectory');
jest.mock('../../middleware/auth',()=>({auth:(req,res,next)=>next(),requirePermission:()=> (req,res,next)=>next()}));
const {makeRouter:makeOpsRouter}=require('../../routes/pems/r14OperationsRoutes');
const {makeRouter:makeProductivityRouter}=require('../../routes/pems/r27ProductivityRoutes');
const policy=require('../../services/tasks/r14OperationsPolicy');
const contracts=require('../../services/tasks/canonicalContracts');
const security=require('../../services/sellerSecurity');
const {explicitSeller}=require('../../services/adsCanonicalScope');
const {grantWrite,revokeWrite}=require('../../services/pems/replacementExecutionPersistence');
const names=[
 '115_tasks_replacement_foundation','116_tasks_replacement_studio',
 '117_tasks_replacement_execution','118_tasks_buy_box_workspace',
 '119_tasks_replacement_review','120_tasks_runtime_control',
 '121_tasks_canonical_contracts','122_tasks_workbook_import',
 '123_tasks_r4_management','124_tasks_business_calendars',
 '125_tasks_r5_buy_box_recovery','126_tasks_r6_oos_replenishment',
 '127_tasks_r6_oos_verification','128_tasks_r6_legacy_reconciliation',
 '129_tasks_r7_asp_reconciliation','130_tasks_r8_cases_communications',
 '131_tasks_r9_df_order_operations','132_tasks_r10_po_lifecycle','133_tasks_r11_listing_optimization','134_tasks_r12_performance_monitoring','135_tasks_r13_daily_business_reports','136_tasks_r14_operations_indexes','141_tasks_activity_updates'
];
const migrations=names.map(name=>require('../../migrations/'+name));

const suite=process.env.TASKS_R14_SQL_SMOKE==='1'?describe:describe.skip;
const uid=()=>crypto.randomUUID().replace(/-/g,'').slice(0,24);
const financial=['gms_tracker_view','asinmanager_view','adsreport_view','targets_view'];
const env=Object.fromEntries(policy.profiles.map(p=>[p.flag,'true']));
const perms={admin:['*'],worker:['tasks_view','tasks_execute',...financial,'marketplace_amazon'],reviewer:['tasks_view','tasks_approve',...financial,'marketplace_amazon']};
const portfolios={admin:[],worker:['s1'],reviewer:['s1','s2']};
const role={admin:'admin',worker:'brand_manager',reviewer:'brand_manager'};
const sourcePolicy={currency:'INR',rankMetric:'orderedRevenue',cohortPercent:80,declinePercent:10,ratingThreshold:4,maxCatalogAgeMinutes:60,maxRangeDays:31,maxCatalogItems:5000,includeAds:true,includeTargets:true,allowMissingTarget:true,manualChecks:[],fallbackQueue:'OPS'};
const definition=p=>({schemaVersion:1,profileKey:p.profileKey,name:'R14 fixture '+p.profileKey,priority:p.priority,source:null,description:'Synthetic scoped operational read fixture',policy:{
 assignment:{strategy:'EXPLICIT',assigneeIds:['worker'],ownerId:'admin'},
 schedule:{frequency:'MANUAL',timeZone:'Asia/Kolkata',calendarId:'fixture-calendar'},
 deadlines:{workingMinutes:60},sources:{mode:'MANUAL',allowedSourceKeys:['FIXTURE'],maxAgeMinutes:60,minimumCoveragePct:0},
 evidence:{requiredKinds:['MANUAL_ATTESTATION'],minimumCount:0},
 completion:{mode:p.phase==='R4'?'DELIVERABLES':p.phase==='R5'?'VERIFIED_RECOVERY':'MONITORING_DISPOSITION',criteria:'Review exact scoped evidence in source workflow',requiredOutputKeys:['output']},
 review:{mode:p.phase==='R5'?'SYSTEM_FIRST':'HUMAN',reviewerId:'reviewer',fallbackQueue:'OPS'},
 escalation:{ownerId:'admin',fallbackQueue:'OPS',afterMinutes:90}
 },activities:[{key:'output',title:'Review source evidence',instructions:'Review source and do not infer recovery',required:true,outputKind:'TEXT',dependsOn:[]}]});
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



suite('R14 consolidated operational scope on real SQL Server',()=>{
 jest.setTimeout(360000);
 let pool,master,dbName,studio,svc,versions=new Map(),ids=new Map();
 const flags=['NODE_ENV','TASKS_TEMPLATE_STUDIO_ENABLED','TASKS_RUNTIME_CONTROL_ENABLED','TASKS_R14_OPERATIONS_ENABLED'];
 const previous=Object.fromEntries(flags.map(k=>[k,process.env[k]]));
 const clock=()=>new Date('2026-12-03T12:00:00.000Z');
 const query=(statement,params={})=>{const r=pool.request();for(const [k,v] of Object.entries(params))r.input(k,v);return r.query(statement);};
 const read=async(s,p)=>(await query(s,p)).recordset;
 const deps=()=>({sql,getPool:async()=>pool,resolveAccessProfile:async row=>({role:{name:role[row.Id]},permissions:perms[row.Id]||[],assignedSellers:portfolios[row.Id]||[]}),security,explicitSeller,clock,env,isEnabled:()=>true});
 // This fixture exercises the actual R4-R13 SQL admission and scope guards.
 // It does NOT simulate the specialist business workflows; those are covered
 // by the independent existing phase integration suites in the CI matrix.
 async function versionFor(p){
   if(versions.has(p.profileKey))return versions.get(p.profileKey);
   const v=await studio.createDraft({actorId:'admin',requestId:uid(),expectedRevision:0,definition:definition(p)});
   const configTables={R10:'PemsR10PoPolicies',R11:'PemsR11ListingPolicies',R12:'PemsR12PerformancePolicies',R13:'PemsR13ReportPolicies'};
   if(configTables[p.phase]){
     const cfg=p.phase==='R12'?performance.policy(sourcePolicy):p.phase==='R13'?{profileKey:p.profileKey}:{fixture:true};
     await query('INSERT dbo.'+configTables[p.phase]+'(VersionId,ConfigJson,ConfigHash,PublishedBy) VALUES(@id,@json,@hash,\'admin\')',{id:v.id,json:JSON.stringify(cfg),hash:p.phase==='R12'?performance.hash(cfg):contracts.hash(cfg)});
   }
   await query("UPDATE dbo.PemsTaskTemplateVersions SET Status='PUBLISHED',Revision=Revision+1,PublishedBy='admin',PublishedAtUtc=SYSUTCDATETIME() WHERE Id=@id",{id:v.id});
   versions.set(p.profileKey,v);return v;
 }
 async function seed(p,{sellerIds=['s1'],status='ASSIGNED',title='Fixture '+p.profileKey,assignee='worker',reviewer='reviewer'}={}){
   const v=await versionFor(p),id=uid(),tx=new sql.Transaction(pool);await tx.begin();
   try{
     const req=()=>tx.request().input('task',sql.VarChar(50),id).input('version',sql.VarChar(50),v.id).input('template',sql.VarChar(50),v.templateId);
     await req().query("INSERT dbo.PemsR4AdmissionGrants(TransactionId,TemplateId,VersionId,GrantedBy) VALUES(CURRENT_TRANSACTION_ID(),@template,@version,'admin')");
     await req().input('assigned',sql.VarChar(50),assignee).input('reviewer',sql.VarChar(50),reviewer).input('title',sql.NVarChar(500),title).input('priority',sql.VarChar(20),p.priority)
      .input('view',sql.NVarChar(sql.MAX),JSON.stringify({r4Renderer:p.renderer,profileKey:p.profileKey,versionId:v.id,schemaVersion:1}))
      .query("INSERT dbo.PemsTaskInstances(Id,InstanceCode,TemplateId,AssignedTo,ReviewerId,Status,ReviewStatus,Frequency,Title,Priority,DueDate,ViewDefinitionSnapshot,ReplacementVersionId,ReplacementOccurrenceUtc,ReplacementOriginalAssigneeId) VALUES(@task,'TASK-'+@task,@template,@assigned,@reviewer,'DRAFT','NOT_REVIEWED','ONE_TIME',@title,@priority,'2026-12-02T12:00:00',@view,@version,SYSUTCDATETIME(),@assigned)");
     await grantWrite(tx,sql,id);
     for(const seller of sellerIds)await req().input('brand',sql.VarChar(50),uid()).input('seller',sql.VarChar(50),seller)
       .query("INSERT dbo.PemsTaskBrands(Id,TaskInstanceId,SellerId,SellerName,SortOrder,MarketplaceSnapshot) SELECT @brand,@task,s.Id,s.Name,0,s.Marketplace FROM dbo.Sellers s WHERE s.Id=@seller");
     const steps=['ASSIGNED','ACCEPTED','IN_PROGRESS','SUBMITTED','APPROVED'];
     for(const step of steps.slice(0,steps.indexOf(status)+1))await req().input('status',sql.VarChar(30),step).query("UPDATE dbo.PemsTaskInstances SET Status=@status,ReplacementRevision=ReplacementRevision+1,ReviewStatus=CASE WHEN @status='SUBMITTED' THEN 'PENDING_REVIEW' WHEN @status='APPROVED' THEN 'APPROVED' ELSE ReviewStatus END WHERE Id=@task");
     await revokeWrite(tx,sql,id);
     await tx.request().query("DELETE dbo.PemsR4AdmissionGrants WHERE TransactionId=CURRENT_TRANSACTION_ID()");
     await tx.commit();return id;
   }catch(e){await tx.rollback().catch(()=>{});throw e;}
 }
 beforeAll(async()=>{
   process.env.NODE_ENV='test';process.env.TASKS_TEMPLATE_STUDIO_ENABLED='true';process.env.TASKS_RUNTIME_CONTROL_ENABLED='true';process.env.TASKS_R14_OPERATIONS_ENABLED='true';
   dbName='TasksR14_'+uid();master=await connection('master');await master.request().query('CREATE DATABASE ['+dbName+']');pool=await connection(dbName);
   await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
   await query(fs.readFileSync(path.join(__dirname,'../fixtures/tasksReplacementPhase1.sql'),'utf8'));
   await query("UPDATE dbo.Users SET FirstName='Assigned',LastName='Manager' WHERE Id='worker'; UPDATE dbo.Users SET FirstName='Review',LastName='Supervisor' WHERE Id='reviewer';");
   await query("CREATE TABLE dbo.OosIncidents(Id varchar(50) PRIMARY KEY,SellerId varchar(50),Channel varchar(30),AsinCode varchar(50),EpisodeKey varchar(100),Status varchar(20))");
   await query("ALTER TABLE dbo.Asins ADD Sku nvarchar(150) NULL,ParentAsin nvarchar(100) NULL,Title nvarchar(500) NULL,Rating decimal(4,2) NULL,Availability nvarchar(200) NULL,AvailabilityStatus nvarchar(200) NULL,StockLevel nvarchar(200) NULL,CurrentPrice decimal(18,2) NULL,BuyBoxWin bit NULL,PriceDispute bit NULL,LastScrapedAt datetime2(3) NULL");
   for(const m of migrations){await m.up(pool,sql);await m.up(pool,sql);}
   await query("CREATE TABLE dbo.SchemaMigrations(Id varchar(50) PRIMARY KEY,Name nvarchar(200) NOT NULL)");
   for(const n of names)await query('INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)',{id:n.slice(0,3),name:n+'.js'});
   studio=core.makeCore(deps());svc=ops.makeOperationsR14(deps());
   for(const p of policy.profiles)ids.set(p.profileKey,await seed(p,{status:'SUBMITTED'}));
   const management=policy.profiles.find(p=>p.phase==='R4');
   ids.set('mixed',await seed(management,{sellerIds:['s1','s2'],status:'ASSIGNED',title:'Mixed portfolio confidential'}));
   ids.set('market',await seed(management,{sellerIds:['ajio'],status:'ASSIGNED',title:'Foreign marketplace confidential'}));
   ids.set('foreign',await seed(management,{sellerIds:['s2'],status:'ASSIGNED',title:'Foreign seller confidential'}));
   ids.set('workerOnly',await seed(management,{status:'IN_PROGRESS',title:'=FORMULA_TEST'}));
   const tx=new sql.Transaction(pool);await tx.begin();try{
     const id=ids.get('workerOnly');await grantWrite(tx,sql,id);
     await tx.request().input('id',sql.VarChar(50),uid()).input('task',sql.VarChar(50),id)
       .query("INSERT dbo.PemsTaskHandoffs(Id,TaskInstanceId,RequestedAction,RecipientKind,RecipientUserId,OwnerId,RequestedBy,DueAtUtc,NextAction,Reason) VALUES(@id,@task,'Review request','INTERNAL','reviewer','worker','worker','2026-12-02T12:00:00','Check source','Fixture handoff')");
     await revokeWrite(tx,sql,id);await tx.commit();
   }catch(e){await tx.rollback().catch(()=>{});throw e;}
 });
 afterAll(async()=>{
   for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
   await pool?.close();if(master){await master.request().query('ALTER DATABASE ['+dbName+'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;DROP DATABASE ['+dbName+']');await master.close();}
 });
 test('migration replay preserves old history and registers all 14 profiles without claiming source certification',async()=>{
   expect((await read("SELECT Id FROM dbo.PemsTaskInstances WHERE Id='old'"))).toHaveLength(1);
   expect((await svc.status({actorId:'admin'})).canManage).toBe(true);
   const view=await svc.overview({actorId:'admin',mode:'management',limit:100});
   expect(view.profiles).toHaveLength(14);expect(view.profiles.every(p=>!p.liveCertified)).toBe(true);
   expect(view.counts.total).toBe(18);expect(view.rows).toHaveLength(18);expect(view.rows.some(r=>r.id==='old')).toBe(false);
   expect(view.verification).toEqual([]);
 });
 test('first-load worklist omits deferred sections and all projections retain the same authorized scope',async()=>{
   const filters={actorId:'worker',mode:'employee',limit:5};
   const whole=await svc.overview(filters);
   const first=await svc.overview({...filters,section:'workload'});
   expect(first.section).toBe('workload');
   expect(first.rows).toEqual(whole.rows);expect(first.counts).toEqual(whole.counts);
   expect(first.pagination).toEqual(whole.pagination);expect(first.profiles).toEqual(whole.profiles);
   expect(first.actions).toBeNull();expect(first.actionCounts).toBeNull();
   expect(first.actionPagination).toBeNull();expect(first.verification).toBeNull();
   const queue=await svc.overview({...filters,section:'queue'});
   expect(queue.rows).toEqual(whole.rows);expect(queue.actions).toEqual(whole.actions);
   expect(queue.actionCounts).toEqual(whole.actionCounts);expect(queue.verification).toBeNull();
   const jobs=await svc.overview({...filters,section:'verification'});
   expect(jobs.verification).toEqual(whole.verification);expect(jobs.actions).toBeNull();
   const foreign=await svc.overview({...filters,section:'queue',sellerId:'s2'});
   expect(foreign.counts.total).toBe(0);expect(foreign.rows).toEqual([]);expect(foreign.actions).toEqual([]);
   await expect(svc.overview({...filters,section:'unbounded'})).rejects.toHaveProperty('status',400);
 });
 test('R36 resolves current worklist names after scoped pagination and preserves grouped seller privacy',async()=>{
   const admin=await svc.overview({actorId:'admin',mode:'management',limit:100});
   const single=admin.rows.find(r=>r.id===ids.get('BUY_BOX_RECOVERY'));
   expect(single).toMatchObject({sellerCount:1,sellerName:'One',assignedTo:'worker',assigneeName:'Assigned Manager',reviewerId:'reviewer',reviewerName:'Review Supervisor',teamName:null});
   const mixed=admin.rows.find(r=>r.id===ids.get('mixed'));
   expect(mixed).toMatchObject({sellerCount:2,sellerName:null,assigneeName:'Assigned Manager',reviewerName:'Review Supervisor'});
   const worker=await svc.overview({actorId:'worker',mode:'employee',limit:100});
   expect(worker.rows.some(r=>r.id===mixed.id||r.sellerName==='Two')).toBe(false);
   const review=await svc.overview({actorId:'reviewer',mode:'review',limit:1});
   expect(review.rows[0]).toMatchObject({assigneeName:'Assigned Manager',reviewerName:'Review Supervisor',sellerName:'One'});
   await query("UPDATE dbo.Users SET FirstName='Current' WHERE Id='worker'; UPDATE dbo.Sellers SET Name='Renamed seller' WHERE Id='s1';");
   try{
     const renamed=await svc.overview({actorId:'worker',mode:'employee',profile:'BUY_BOX_RECOVERY',limit:1});
     expect(renamed.rows[0]).toMatchObject({assigneeName:'Current Manager',sellerName:'Renamed seller'});
     const exported=await svc.exportWorkload({actorId:'admin',mode:'management',profile:'BUY_BOX_RECOVERY'});
     expect(exported.csv).toContain('"Current Manager","Review Supervisor","Renamed seller"');
   }finally{
     await query("UPDATE dbo.Users SET FirstName='Assigned' WHERE Id='worker'; UPDATE dbo.Sellers SET Name='One' WHERE Id='s1';");
   }
 });
 test('canonical workspace opens without a read flag, respects explicit pause and RBAC',async()=>{
   const normal=ops.makeOperationsR14({...deps(),env:{...env},isEnabled:undefined});
   await expect(normal.status({actorId:'admin'})).resolves.toMatchObject({enabled:true,canManage:true,canReview:true});
   await expect(normal.status({actorId:'worker'})).resolves.toMatchObject({enabled:true,canManage:false,canReview:false});
   const view=await normal.overview({actorId:'worker',mode:'employee',limit:100});
   expect(view.rows.some(r=>r.id===ids.get('mixed'))).toBe(false);
   expect(view.rows.some(r=>r.id===ids.get('foreign'))).toBe(false);
   await expect(normal.overview({actorId:'worker',mode:'management'})).rejects.toHaveProperty('status',403);
   const paused=ops.makeOperationsR14({...deps(),env:{...env,TASKS_R14_OPERATIONS_ENABLED:'false'},isEnabled:undefined});
   await expect(paused.status({actorId:'admin'})).resolves.toMatchObject({enabled:false,reason:'OPERATOR_PAUSED'});
   await expect(paused.overview({actorId:'worker',mode:'employee'})).rejects.toHaveProperty('code','TASKS_R14_DISABLED');
 });
 test('employee entire mixed portfolio disappears from counts, page, actions and export on partial revocation',async()=>{
   let view=await svc.overview({actorId:'worker',mode:'employee',limit:5});
   expect(view.counts.total).toBe(15);expect(view.pagination.total).toBe(15);expect(view.rows).toHaveLength(5);
   expect(view.actionCounts.total).toBe(1);expect(view.actions[0].kind).toBe('HANDOFF');expect(view.actions[0].overdue).toBe(true);
   expect(view.rows.some(r=>r.id===ids.get('mixed'))).toBe(false);
   portfolios.worker=['s1','s2','ajio'];try{
     view=await svc.overview({actorId:'worker',mode:'employee',limit:100});expect(view.counts.total).toBe(17);expect(view.rows.some(r=>r.id===ids.get('market'))).toBe(false);
     expect(view.rows.some(r=>r.id===ids.get('mixed'))).toBe(true);
   }finally{portfolios.worker=['s1'];}
   view=await svc.overview({actorId:'worker',mode:'employee',limit:100});
   expect(view.counts.total).toBe(15);expect(view.rows.some(r=>r.id===ids.get('mixed'))).toBe(false);
   const selected=await svc.overview({actorId:'worker',mode:'employee',sellerId:'s1',limit:100});
   expect(selected.counts.total).toBe(15);expect(selected.rows.some(r=>r.id===ids.get('mixed'))).toBe(false);
   const foreign=await svc.overview({actorId:'worker',mode:'employee',sellerId:'s2',limit:100});
   expect(foreign.counts.total).toBe(0);expect(foreign.rows).toEqual([]);expect(foreign.actions).toEqual([]);
   await expect(svc.exportWorkload({actorId:'worker',mode:'employee'})).rejects.toHaveProperty('status',403);
   await expect(svc.overview({actorId:'worker',mode:'management'})).rejects.toHaveProperty('status',403);
 });
 test('review and ordinary source permissions narrow profile results before counts and pagination',async()=>{
   const view=await svc.overview({actorId:'reviewer',mode:'review',limit:100});
   expect(view.counts.total).toBe(14);expect(view.rows.every(r=>r.status==='SUBMITTED')).toBe(true);
   await expect(svc.overview({actorId:'admin',mode:'review'})).resolves.toMatchObject({counts:{total:0}});
   const saved=perms.worker;perms.worker=saved.filter(x=>x!=='adsreport_view');try{
     const narrowed=await svc.overview({actorId:'worker',mode:'employee',limit:100});
     expect(narrowed.rows.some(r=>['ADS_WALLET_REPORT','TOP_ASIN_MONITORING','GMS_ANALYSIS'].includes(r.profileKey))).toBe(false);
     expect(narrowed.counts.total).toBe(12);
   }finally{perms.worker=saved;}
   const page=await svc.overview({actorId:'worker',mode:'employee',profile:'MANAGEMENT_REQUEST',limit:1,actionLimit:1});
   expect(page.counts.total).toBe(15);expect(page.pagination.total).toBe(2);expect(page.rows).toHaveLength(1);
   expect(page.actionPagination.total).toBe(1);
 });
 test('manager export matches same scoped filters, protects formula cells and never leaks private notes',async()=>{
   const result=await svc.exportWorkload({actorId:'admin',mode:'management',search:'FORMULA_TEST'});
   expect(result.count).toBe(1);expect(result.csv).toContain("'=FORMULA_TEST");expect(result.csv).not.toContain('Fixture handoff');
   expect(result.csv).not.toContain('Mixed portfolio confidential');
   const saved=perms.admin;perms.admin=['tasks_view','tasks_manage','marketplace_amazon',...financial];try{
     const scoped=await svc.exportWorkload({actorId:'admin',mode:'management'});
     expect(scoped.csv).not.toContain('Foreign marketplace confidential');
   }finally{perms.admin=saved;}
 });

 test('R27 aggregates only current whole-portfolio scope, masks missing receipts and prevents non-management export',async()=>{
   const analytics=ops.makeOperationsR14({...deps(),clock:()=>new Date()});
   const http=makeSqlHttp({prefix:'r27',makeRouter:makeProductivityRouter,service:analytics,permissions:id=>perms[id]||[]});
   const result=await http('worker','get','/overview?mode=employee&groupBy=employee');
   expect(result.status).toBe(200);expect(result.headers['cache-control']).toBe('private, no-store');
   expect(result.body.data.totals).toMatchObject({total:15,submitted:0,humanApproved:0,missingSubmission:14,onTimePct:null});
   expect(result.body.data.groups).toHaveLength(1);expect(result.body.data.groups[0].id).toBe('worker');
   expect(result.body.data).not.toHaveProperty('allGroups');
   expect(JSON.stringify(result.body)).not.toContain('Mixed portfolio confidential');
   expect((await http('worker','get','/overview?mode=management')).status).toBe(403);
   expect((await http('worker','get','/export?mode=employee')).status).toBe(403);
   expect((await http('worker','get','/overview?actorId=admin')).status).toBe(400);
   const old=portfolios.worker;
   try{
     portfolios.worker=['s1','s2','ajio'];
     const expanded=await analytics.productivity({actorId:'worker',mode:'employee',groupBy:'seller'});
     expect(expanded.totals.total).toBe(17);
     expect(expanded.groups.reduce((sum,g)=>sum+g.total,0)).toBe(18);
     expect(expanded.groups.some(g=>g.id==='ajio')).toBe(false);
     await query("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2'");
     const revoked=await analytics.productivity({actorId:'worker',mode:'employee',groupBy:'seller'});
     expect(revoked.totals.total).toBe(15);expect(revoked.groups.some(g=>g.id==='s2')).toBe(false);
   }finally{await query("IF NOT EXISTS(SELECT 1 FROM dbo.UserSellers WHERE UserId='worker' AND SellerId='s2') INSERT dbo.UserSellers VALUES('worker','s2')");portfolios.worker=old;}
   const reviewed=await analytics.productivity({actorId:'reviewer',mode:'review',groupBy:'employee'});
   expect(reviewed.totals.total).toBe(14);
   try{
     await query("DELETE dbo.UserSupervisors WHERE UserId='worker' AND SupervisorId='reviewer'");
     expect((await analytics.productivity({actorId:'reviewer',mode:'review'})).totals.total).toBe(0);
   }finally{await query("IF NOT EXISTS(SELECT 1 FROM dbo.UserSupervisors WHERE UserId='worker' AND SupervisorId='reviewer') INSERT dbo.UserSupervisors VALUES('worker','reviewer')");}
   const saved=perms.worker;
   try{
    perms.worker=saved.filter(p=>p!=='adsreport_view');
    expect((await analytics.productivity({actorId:'worker',mode:'employee'})).totals.total).toBe(12);
    await expect(analytics.productivity({actorId:'worker',profile:'ADS_WALLET_REPORT'})).rejects.toHaveProperty('status',403);
   }finally{perms.worker=saved;}
   const csv=await analytics.exportProductivity({actorId:'admin',mode:'management',groupBy:'seller'});
   expect(csv.csv).toContain('Unique task total');expect(csv.csv).not.toContain('Mixed portfolio confidential');
   expect(csv.count).toBeGreaterThan(0);
 });
 test('R17 HTTP operations pagination, export and current seller revocation preserve the SQL scope',async()=>{
   const http=makeSqlHttp({prefix:'r14/operations',makeRouter:makeOpsRouter,service:svc,permissions:id=>perms[id]||[]});
   const result=await http('worker','get','/overview?mode=employee&limit=5');
   expect(result.status).toBe(200);expect(result.body.data.rows).toHaveLength(5);expect(result.body.data.pagination.total).toBe(15);
   expect(result.body.data.rows.some(row=>row.id===ids.get('mixed'))).toBe(false);
   expect(result.headers['cache-control']).toBe('private, no-store');
   expect((await http('worker','get','/overview?mode=management')).status).toBe(403);
   expect((await http('worker','get','/export?mode=employee')).status).toBe(403);
   const out=await http('admin','get','/export?mode=management&search=FORMULA_TEST');
   expect(out.status).toBe(200);expect(out.body.data.csv).toContain("'=FORMULA_TEST");
   const saved=portfolios.worker;portfolios.worker=[];
   try{const revoked=await http('worker','get','/overview?mode=employee&limit=5');expect(revoked.status).toBe(200);expect(revoked.body.data.rows).toEqual([]);expect(revoked.body.data.pagination.total).toBe(0);}
   finally{portfolios.worker=saved;}
 });
 test('R17 paginated seller directory uses current task capability and excludes non-Amazon accounts',async()=>{
   const directory=makeDirectory(deps());
   const first=await directory('admin',{page:1,limit:1,search:''});
   expect(first.pagination.total).toBe(2);expect(first.sellers).toHaveLength(1);expect(first.pagination.hasMore).toBe(true);
   const second=await directory('admin',{page:2,limit:1,search:''});
   expect(second.sellers).toHaveLength(1);expect(second.sellers[0].Id).not.toBe(first.sellers[0].Id);expect(second.pagination.hasMore).toBe(false);
   expect([...first.sellers,...second.sellers].every(row=>row.Marketplace==='amazon.in')).toBe(true);
   const empty=await directory('admin',{page:3,limit:1,search:''});expect(empty.sellers).toEqual([]);expect(empty.pagination.total).toBe(2);
   await expect(directory('worker',{page:1,limit:10,search:''})).rejects.toHaveProperty('status',403);
 });

 test('detail reads every pinned profile and persists activity status without completing the task',async()=>{
   const details=makeTaskDetails(deps());
   for(const p of policy.profiles){
     const taskId=ids.get(p.profileKey);
     const employee=await details.detail({actorId:'worker',taskId,mode:'employee'});
     const reviewer=await details.detail({actorId:'reviewer',taskId,mode:'review'});
     expect(employee.template.versionId).toBe(versions.get(p.profileKey).id);
     expect(employee.activities[0]).toMatchObject({key:'output',title:'Review source evidence',update:null});
     expect(reviewer.activities).toEqual(employee.activities);
     expect(reviewer.canUpdate).toBe(false);
     expect(employee.canUpdate).toBe(false);
   }
   const taskId=ids.get('workerOnly'),before=await details.detail({actorId:'worker',taskId});
   expect(before.canUpdate).toBe(true);
   const command={actorId:'worker',taskId,requestId:uid(),expectedRevision:0,taskRevision:before.task.revision,activityKey:'output',status:'DONE',note:'Reviewed the assigned source evidence.'};
   await expect(details.detail({actorId:'worker',taskId:ids.get('mixed')})).rejects.toMatchObject({status:403});
   await expect(details.saveActivity({...command,actorId:'reviewer'})).rejects.toMatchObject({status:403});
   await expect(details.saveActivity({...command,activityKey:'not-in-template'})).rejects.toMatchObject({status:400});
   await expect(details.saveActivity({...command,status:'SKIPPED'})).rejects.toMatchObject({status:400});
   await expect(details.saveActivity({...command,taskRevision:before.task.revision-1})).rejects.toMatchObject({status:409});
   const result=await details.saveActivity(command);
   expect((await details.saveActivity(command)).id).toBe(result.id);
   await expect(details.saveActivity({...command,requestId:uid()})).rejects.toMatchObject({status:409});
   const manager=await details.detail({actorId:'admin',taskId,mode:'management'});
   expect(manager.canUpdate).toBe(false);
   expect(manager.task.revision).toBe(before.task.revision);
   expect(manager.task.status).toBe('IN_PROGRESS');
   expect(manager.activities[0].update).toMatchObject({status:'DONE',note:command.note,revision:1});
   expect(manager.progressMeaning).toBe('EMPLOYEE_REPORTED_ONLY');
   const second=await details.saveActivity({...command,requestId:uid(),expectedRevision:1,status:'BLOCKED',note:'Waiting for source verification.'});
   expect(second.revision).toBe(2);
   expect((await read('SELECT Id FROM dbo.PemsTaskActivityUpdates WHERE TaskInstanceId=@task',{task:taskId})).length).toBe(2);
   await expect(query('DELETE dbo.PemsTaskActivityUpdates WHERE Id=@id',{id:result.id})).rejects.toThrow();
   await expect(query("UPDATE dbo.PemsTaskActivityUpdates SET Note='changed' WHERE Id=@id",{id:result.id})).rejects.toThrow();
   portfolios.worker=[];
   try{await expect(details.detail({actorId:'worker',taskId})).rejects.toMatchObject({status:403});await expect(details.saveActivity(command)).rejects.toMatchObject({status:403});}
   finally{portfolios.worker=['s1'];}
 });
 const scale=process.env.TASKS_R14_SCALE_SMOKE==='1'?test:test.skip;
 scale('representative 100k and 250k catalog rows with concurrent scoped overview and export reads',async()=>{

   const p=policy.profiles.find(x=>x.phase==='R4'),v=versions.get(p.profileKey);
   const tx=new sql.Transaction(pool);await tx.begin();
   try{
     await tx.request().input('version',sql.VarChar(50),v.id).input('template',sql.VarChar(50),v.templateId).input('view',sql.NVarChar(sql.MAX),JSON.stringify({r4Renderer:p.renderer,profileKey:p.profileKey,versionId:v.id,schemaVersion:1})).query(
       "INSERT dbo.PemsR4AdmissionGrants(TransactionId,TemplateId,VersionId,GrantedBy) VALUES(CURRENT_TRANSACTION_ID(),@template,@version,'admin');"+
       "WITH n AS(SELECT TOP(2000) ROW_NUMBER() OVER(ORDER BY (SELECT NULL)) n FROM sys.all_objects a CROSS JOIN sys.all_objects b) SELECT CONVERT(varchar(50),CONCAT('r14-scale-task-',n)) Id,n INTO #ScaleTasks FROM n;"+
       "INSERT dbo.PemsTaskInstances(Id,InstanceCode,TemplateId,AssignedTo,ReviewerId,Status,ReviewStatus,Frequency,Title,Priority,DueDate,ViewDefinitionSnapshot,ReplacementVersionId,ReplacementOccurrenceUtc,ReplacementOriginalAssigneeId) SELECT Id,Id,@template,'worker','reviewer','DRAFT','NOT_REVIEWED','ONE_TIME','Synthetic scale workload','P2','2026-12-05T12:00:00',@view,@version,DATEADD(millisecond,CONVERT(int,n),CONVERT(datetime2(3),'2024-01-01T00:00:00')),'worker' FROM #ScaleTasks;"+
       "INSERT dbo.PemsReplacementWriteGrants(TransactionId,TaskInstanceId) SELECT CURRENT_TRANSACTION_ID(),Id FROM #ScaleTasks;"+
       "INSERT dbo.PemsTaskBrands(Id,TaskInstanceId,SellerId,SellerName,SortOrder,MarketplaceSnapshot) SELECT CONCAT('brand-',Id),Id,'s1','One',0,'amazon.in' FROM #ScaleTasks;"+
       "UPDATE t SET Status='ASSIGNED',ReplacementRevision=ReplacementRevision+1 FROM dbo.PemsTaskInstances t JOIN #ScaleTasks s ON s.Id=t.Id;"+
       "DELETE dbo.PemsReplacementWriteGrants WHERE TransactionId=CURRENT_TRANSACTION_ID();DELETE dbo.PemsR4AdmissionGrants WHERE TransactionId=CURRENT_TRANSACTION_ID();DROP TABLE #ScaleTasks;");
     await tx.commit();
   }catch(e){await tx.rollback().catch(()=>{});throw e;}
   let inserted=0;
   for(const target of [100000,250000]){
     await query("WITH n AS(SELECT TOP(@count) ROW_NUMBER() OVER(ORDER BY (SELECT NULL)) n FROM sys.all_objects a CROSS JOIN sys.all_objects b) INSERT dbo.Asins(Id,SellerId,AsinCode,Brand,Status,SellerPauseOwned) SELECT CONCAT('r14-scale-',n+@offset),'s1',CONCAT('B',RIGHT(CONCAT('000000000',n+@offset),9)),'Scale fixture','Active',0 FROM n",{count:target-inserted,offset:inserted});
     inserted=target;
     const samples=[];
     for(let round=0;round<3;round++){
       const requests=[...Array.from({length:6},(_,i)=>()=>svc.overview({actorId:'worker',mode:'employee',page:i%2+1,limit:5})),()=>svc.exportWorkload({actorId:'admin',mode:'management',bucket:'OVERDUE'})];
       await Promise.all(requests.map(async run=>{const start=process.hrtime.bigint();const result=await run();samples.push(Number(process.hrtime.bigint()-start)/1e6);expect(result).toBeDefined();}));
     }
     samples.sort((a,b)=>a-b);
     console.log(JSON.stringify({benchmark:'R14_SCOPED_CONSOLE',syntheticCatalogRows:target,syntheticAdditionalTasks:2000,requestCount:samples.length,p50Ms:samples[Math.ceil(samples.length*.5)-1],p95Ms:samples[Math.ceil(samples.length*.95)-1],maxMs:samples.at(-1),note:'Fixture observation only; no production p95 target has been approved.'}));
     // A generous, explicitly synthetic regression budget, not a production SLA.
     const p95=samples[Math.ceil(samples.length*.95)-1];
     expect(samples).toHaveLength(21);
     expect(p95).toBeLessThan(10000);
     expect(samples.at(-1)).toBeLessThan(20000);
     expect((await svc.overview({actorId:'worker',mode:'employee'})).counts.total).toBe(2015);
   }
 });
 test('R27 reads actual immutable SQL receipts, including task-level ASP decisions with no exception rows',async()=>{
   const analytics=ops.makeOperationsR14({...deps(),clock:()=>new Date()});
   const start=new Date(Date.now()-120*60000),finish=new Date(start.getTime()+45*60000);
   for(const key of ['BUY_BOX_RECOVERY','ASP_RECONCILIATION']){
    const profile=policy.profiles.find(p=>p.profileKey===key);
    // The immutable R7 submission trigger requires the current SUBMITTED task.
    const id=await seed(profile,{status:'SUBMITTED',title:'R27 actual receipt fixture'});
    const version=versions.get(key),submission=uid();
    const tx=new sql.Transaction(pool);await tx.begin();
    try{
     await grantWrite(tx,sql,id);
     const table=key==='BUY_BOX_RECOVERY'?'PemsR5BuyBoxSubmissions':'PemsR7Submissions';
     await tx.request().input('id',sql.VarChar(50),submission).input('task',sql.VarChar(50),id).input('version',sql.VarChar(50),version.id).input('hash',sql.Char(64),'a'.repeat(64)).input('submitted',sql.DateTime2(3),start)
      .query("INSERT dbo."+table+"(Id,TaskInstanceId,VersionId,TaskRevision,SnapshotJson,SnapshotHash,SubmittedBy,SubmittedAtUtc) VALUES(@id,@task,@version,4,N'[]',@hash,'worker',@submitted)");
     // Move to the approved revision only after sealing the submission, as in the real workflow.
     await tx.request().input('task',sql.VarChar(50),id).query("UPDATE dbo.PemsTaskInstances SET Status='APPROVED',ReviewStatus='APPROVED',ReplacementRevision=ReplacementRevision+1 WHERE Id=@task AND Status='SUBMITTED' AND ReplacementRevision=4");
     const review=tx.request().input('id',sql.VarChar(50),uid()).input('task',sql.VarChar(50),id).input('submission',sql.VarChar(50),submission).input('reviewed',sql.DateTime2(3),finish);
     if(key==='BUY_BOX_RECOVERY')await review.query("INSERT dbo.PemsR5WorkReviews(Id,TaskInstanceId,SubmissionId,ReviewerId,TaskRevision,Decision,CreatedAtUtc) VALUES(@id,@task,@submission,'reviewer',5,'APPROVE_WORK',@reviewed)");
     else await review.input('details',sql.NVarChar(sql.MAX),JSON.stringify({from:'SUBMITTED',to:'APPROVED',revision:5,submissionId:submission,rowDecisions:0})).query("INSERT dbo.PemsTaskCoreAudit(Id,ResourceKind,ResourceId,TaskInstanceId,ActorId,Action,DetailsJson,CreatedAtUtc) VALUES(@id,'TASK',@task,@task,'reviewer','R7_DISPUTE_APPROVED',@details,@reviewed)");
     await revokeWrite(tx,sql,id);await tx.commit();
    }catch(e){await tx.rollback().catch(()=>{});throw e;}
    const report=await analytics.productivity({actorId:'worker',mode:'employee',profile:key});
    expect(report.totals).toMatchObject({total:2,submitted:1,humanApproved:1,approvedStatus:1,missingApproval:0,missingSubmission:1,reviewSamples:1,avgReviewMinutes:45,firstPassPct:100});
    expect(report.groups[0].humanApproved).toBe(1);
    expect(JSON.stringify(report)).not.toContain(submission);
   }
 });
});
