'use strict';

const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const sql=require('mssql');
const core=require('../../services/tasks/coreService');
const r5=require('../../services/tasks/r5BuyBoxService');
const r4=require('../../services/tasks/managementR4');
const verifier=require('../../services/tasks/r5VerificationWorker');
const policy=require('../../services/tasks/r5BuyBoxPolicy');
const {makeControl}=require('../../services/taskRuntimeControl');

const migrationNames=[
 '115_tasks_replacement_foundation','116_tasks_replacement_studio',
 '117_tasks_replacement_execution','118_tasks_buy_box_workspace',
 '119_tasks_replacement_review','120_tasks_runtime_control',
 '121_tasks_canonical_contracts','122_tasks_workbook_import',
 '123_tasks_r4_management','124_tasks_business_calendars',
 '125_tasks_r5_buy_box_recovery','134_buybox_enhancements','146_buybox_inventory_upload','147_daily_inventory'
];
const migrations=migrationNames.map(name=>require('../../migrations/'+name));
const suite=process.env.TASKS_R5_SQL_SMOKE==='1'?describe:describe.skip;
let pool;
const permissions={admin:['*'],worker:['tasks_view','tasks_execute'],reviewer:['tasks_view','tasks_approve']};
const resolveAccessProfile=async row=>({permissions:permissions[row.Id]||[]});
const security={
  globalUser:u=>u.Id==='admin',
  assertGlobal:u=>{if(u.Id!=='admin')throw Error('Unauthorized global role');},
  market:market=>String(market).toLowerCase(),
  assertMarket:(_actor,market)=>{if(market!=='amazon.in')throw Error('Wrong marketplace');},
};
const explicitSeller=(user,id)=>{
  if(user.Id!=='admin'&&user.Id!=='reviewer'&&!(user.Id==='worker'&&id==='s1'))
    throw Error('Seller outside actor scope');
};
const deps=()=>({sql,getPool:async()=>pool,resolveAccessProfile,security,explicitSeller});
async function connect(database){
  for(let n=0;n<50;n++){
    const connection=new sql.ConnectionPool({
      server:'127.0.0.1',port:1433,user:'sa',password:process.env.PEMS_TEST_SQLSERVER_PASSWORD,
      database,options:{encrypt:false,trustServerCertificate:true},
      connectionTimeout:4000,requestTimeout:90000,pool:{max:8,min:0}
    });
    try{await connection.connect();return connection;}
    catch(err){await connection.close().catch(()=>{});if(n===49)throw err;await new Promise(r=>setTimeout(r,750));}
  }
}
const definition=()=>({
  schemaVersion:1,profileKey:'BUY_BOX_RECOVERY',name:'Buy Box exact merchant recovery',priority:'P1',
  source:null,description:'Exact merchant checking with system-first verification',
  policy:{
    assignment:{strategy:'EXPLICIT',assigneeIds:['worker'],ownerId:'admin'},
    schedule:{frequency:'MANUAL',timeZone:'Asia/Kolkata',calendarId:'approved-calendar'},
    deadlines:{workingMinutes:90},
    sources:{mode:'MANUAL',allowedSourceKeys:['TRUSTED_OFFER'],maxAgeMinutes:60,minimumCoveragePct:0},
    evidence:{requiredKinds:['MANUAL_ATTESTATION'],minimumCount:0},
    completion:{mode:'VERIFIED_RECOVERY',criteria:'Fresh exact merchant Featured Offer matches after corrective action',
      requiredOutputKeys:['investigate']},
    review:{mode:'SYSTEM_FIRST',reviewerId:'reviewer',fallbackQueue:'OPERATIONS_ESCALATION'},
    escalation:{ownerId:'admin',fallbackQueue:'OPERATIONS_ESCALATION',afterMinutes:45},
  },
  activities:[{key:'investigate',title:'Investigate affected offer',instructions:'Classify cause and record actions',
    required:true,outputKind:'TEXT',dependsOn:[]}],
});
const config=()=>({context:'CREATORS_DEFAULT_IN',maxObservationAgeMinutes:60,
  verificationDelayMinutes:5,retryIntervalMinutes:10,deadlineMinutes:90,
  maxAttempts:3,requiredSuccesses:2,
  merchantMappings:[{sellerId:'s1',merchantIds:['EXACTMERCH1']}],
  fallbackQueue:'OPERATIONS_ESCALATION'});
const future=minutes=>new Date(Date.now()+minutes*60000).toISOString();
const exact=() => crypto.randomUUID().replace(/-/g,'').slice(0,24);

suite('R5 DLY-002 Buy Box recovery with real SQL Server and immutable R1-R4',()=>{
  jest.setTimeout(240000);
  let master,database,studio,svc,worker,version,taskId,itemId,revision,jobId;
  const flags=['NODE_ENV','TASKS_R4_MANAGEMENT_ENABLED','TASKS_R5_BUY_BOX_ENABLED','TASKS_R5_TRUSTED_PROVIDER_ENABLED',
    'TASKS_RUNTIME_CONTROL_ENABLED','TASKS_TEMPLATE_STUDIO_ENABLED'];
  const originalFlags=Object.fromEntries(flags.map(name=>[name,process.env[name]]));
  const originalQuery=sql.Request.prototype.query;
  const query=(text,inputs={})=>{
    const request=pool.request();
    for(const [name,value] of Object.entries(inputs))request.input(name,value);
    return request.query(text);
  };
  const rows=async(q,v)=>(await query(q,v)).recordset;
  const command=(action,expectedRevision,task=taskId)=>({
    actorId:'worker',taskId:task,requestId:exact(),expectedRevision,action
  });
  const action=(item,expectedRevision,task=taskId)=>({
    actorId:'worker',taskId:task,requestId:exact(),expectedRevision,
    item:{itemId:item,reason:'UNKNOWN',evidenceLevel:'SUSPECTED',
      disposition:'INVESTIGATING',note:'Checking the actual seller offer and case information'}
  });
  const verify=async(claimed,kind,merchant)=>{
    const checked=Date.parse(claimed.now),started=new Date(checked-30000).toISOString(),
      observed=new Date(checked-10000).toISOString(),received=new Date(checked-5000).toISOString();
    return verifier.makeVerificationR5(deps()).finalize(claimed,{proof:{
      trust:'PROVIDER_ATTESTED',adapterKey:'TEST_APPROVED_PROVIDER',
      providerRequestId:'verification-'+exact(),context:'CREATORS_DEFAULT_IN',
      sellerId:'s1',catalogId:'a1',asinCode:'B000000001',marketplace:'amazon.in',
      kind,winnerMerchantId:merchant,
      requestStartedAtUtc:started,observedAtUtc:observed,receivedAtUtc:received
    }});
  };
  beforeAll(async()=>{
    process.env.NODE_ENV='test';
    process.env.TASKS_R4_MANAGEMENT_ENABLED='true';
    process.env.TASKS_R5_BUY_BOX_ENABLED='true';
    process.env.TASKS_RUNTIME_CONTROL_ENABLED='true';
    process.env.TASKS_TEMPLATE_STUDIO_ENABLED='true';
    process.env.TASKS_R5_TRUSTED_PROVIDER_ENABLED='false';
    database='TasksR5_'+crypto.randomUUID().replace(/-/g,'').slice(0,20);
    master=await connect('master');
    await master.request().query('CREATE DATABASE ['+database+']');
    pool=await connect(database);
    sql.Request.prototype.query=async function(text,...args){
      try{return await originalQuery.call(this,text,...args);}
      catch(err){err.stack+='\nR5 SQL: '+String(text).slice(0,2000);throw err;}
    };
    await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
    await query(fs.readFileSync(path.join(__dirname,'../fixtures/tasksReplacementPhase1.sql'),'utf8'));
    await query("ALTER TABLE dbo.Asins ADD Sku nvarchar(150),Title nvarchar(500),SoldBy nvarchar(255),LastScrapedAt datetime2,AvailabilityStatus nvarchar(200),Availability nvarchar(200),CurrentPrice decimal(18,2),UploadedPrice decimal(18,2),StockLevel int,BuyBoxWin bit NULL,ImageUrl nvarchar(1000),MainImageUrl nvarchar(1000),Images nvarchar(max),Category nvarchar(255),SubBSRCategory nvarchar(255),SubCategory nvarchar(255),PriceType nvarchar(100);");
    await query("UPDATE dbo.Asins SET AsinCode='B000000001',Sku='SKU-A1',Title='Fixture product',SoldBy='Recorded merchant',LastScrapedAt=SYSUTCDATETIME(),AvailabilityStatus='Unavailable',Availability='Out of stock',CurrentPrice=199.50,UploadedPrice=219.75,StockLevel=0 WHERE Id='a1'; UPDATE dbo.Users SET FirstName='Assigned',LastName='Employee' WHERE Id='worker'; UPDATE dbo.Users SET FirstName='Direct',LastName='Supervisor' WHERE Id='reviewer';");
    await query(`UPDATE dbo.Asins SET ImageUrl=N'https://example.test/one.jpg',MainImageUrl=N'https://example.test/fallback.jpg',
      Images=N'["https://example.test/two.jpg"]',Category=N'Apparel',SubBSRCategory=N'Shirts',SubCategory=N'Tops',PriceType=N'Standard' WHERE Id='a1'`);
    await query("ALTER TABLE dbo.Permissions ADD DisplayName nvarchar(255),Description nvarchar(500),Category nvarchar(100),Action nvarchar(50),CreatedAt datetime2");
    // Older fixtures preserve all historical records to prove additive migration.
    for(const migration of migrations){
      await migration.up(pool,sql);
      await migration.up(pool,sql);
    }
    await query('CREATE TABLE dbo.SchemaMigrations(Id varchar(50) PRIMARY KEY,Name nvarchar(200) NOT NULL,AppliedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate())');
    for(const name of migrationNames){
      await query('INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)',
        {id:name.slice(0,3),name:name+'.js'});
    }
    studio=core.makeCore(deps());svc=r5.makeBuyBoxR5(deps());
    worker=verifier.makeVerificationR5(deps());
  });
  afterAll(async()=>{
    sql.Request.prototype.query=originalQuery;
    for(const [key,value] of Object.entries(originalFlags)){
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
    await pool?.close();
    if(master){
      await master.request().query('ALTER DATABASE ['+database+'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ['+database+']');
      await master.close();
    }
  });
  test('R5 migration preserves existing history and contains only the two approved canonical admission profiles',async()=>{
    expect((await rows("SELECT Id FROM dbo.PemsTaskInstances WHERE Id='old'"))).toHaveLength(1);
    expect((await rows("SELECT Name FROM dbo.SchemaMigrations WHERE Name='125_tasks_r5_buy_box_recovery.js'"))).toHaveLength(1);
    expect((await svc.status({actorId:'admin'})).enabled).toBe(true);
    expect((await svc.status({actorId:'admin'})).trustedProofAdapter).toBe(false);
    expect(core.enabled()).toBe(false);
  });
  test('existing R4 management assignment remains executable after migration125 replaces shared guards',async()=>{
    const definition={
      schemaVersion:1,profileKey:'MANAGEMENT_REQUEST',
      name:'R4 compatibility request',description:'Preserve earlier task renderer',priority:'P1',source:null,
      policy:{
        assignment:{strategy:'EXPLICIT',assigneeIds:['worker'],ownerId:'admin'},
        schedule:{frequency:'MANUAL',timeZone:'Asia/Kolkata',calendarId:'approved-calendar'},
        deadlines:{workingMinutes:90},
        sources:{mode:'MANUAL',allowedSourceKeys:['MANUAL'],minimumCoveragePct:0},
        evidence:{requiredKinds:['FILE'],minimumCount:0},
        completion:{mode:'DELIVERABLES',requiredOutputKeys:['deliverable'],
          criteria:'Provide the explicit management report requested by the reviewer'},
        review:{mode:'HUMAN',reviewerId:'reviewer'},
        escalation:{ownerId:'admin',afterMinutes:120},
      },
      activities:[{key:'deliverable',title:'Provide report',instructions:'Complete assigned report',
        required:true,outputKind:'TEXT',dependsOn:[]}],
    };
    const draft=await studio.createDraft({actorId:'admin',requestId:'r4-compat-draft-r5',
      expectedRevision:0,definition});
    const management=r4.makeManagementR4(deps());
    const published=await management.publish({actorId:'admin',templateId:draft.templateId,
      versionId:draft.id,requestId:'r4-compat-publish-r5',expectedRevision:0});
    expect(published.status).toBe('PUBLISHED');
    const created=await management.assign({actorId:'admin',requestId:'r4-compat-assign-r5',
      expectedRevision:0,versionId:draft.id,assigneeId:'worker',reviewerId:'reviewer',
      sellerIds:['s1'],dueAtUtc:future(180),category:'GENERAL',
      objective:'Check a current operational request without changing an earlier contract',
      successCriteria:'A documented result is delivered for independent human review',
      deliverableKind:'TEXT',deliverableLabel:'Operational review report',minimumEvidence:0});
    expect(created.status).toBe('ASSIGNED');
    const accepted=await management.command({actorId:'worker',taskId:created.id,
      requestId:'r4-compat-accept-r5',expectedRevision:1,action:'ACCEPT'});
    expect(accepted.status).toBe('ACCEPTED');
    expect((await management.detail({actorId:'worker',taskId:created.id})).task.status).toBe('ACCEPTED');
  });
  test('only DLY-002 system-first exact merchant policy publishes with current reviewer permission',async()=>{
    const draft=await studio.createDraft({actorId:'admin',requestId:'r5-draft',expectedRevision:0,definition:definition()});
    version=draft;
    expect(draft.readiness.policyComplete).toBe(true);
    await expect(svc.publish({actorId:'worker',versionId:draft.id,expectedRevision:0,
      requestId:'r5-unapproved',verification:config()})).rejects.toHaveProperty('status',403);
    await expect(svc.publish({actorId:'admin',versionId:draft.id,expectedRevision:0,
      requestId:'r5-impossible-policy',
      verification:{...config(),maxAttempts:1,requiredSuccesses:2}}))
      .rejects.toHaveProperty('status',400);
    expect((await rows('SELECT Status FROM dbo.PemsTaskTemplateVersions WHERE Id=@id',
      {id:draft.id}))[0].Status).toBe('DRAFT');
    const result=await svc.publish({actorId:'admin',versionId:draft.id,expectedRevision:0,
      requestId:'r5-publish',verification:config()});
    expect(result.status).toBe('PUBLISHED');
    expect((await svc.publishedPolicy({actorId:'admin',versionId:draft.id})).config.merchantMappings[0].merchantIds)
      .toEqual(['EXACTMERCH1']);
    expect((await svc.publish({actorId:'admin',versionId:draft.id,expectedRevision:0,
      requestId:'r5-publish',verification:config()})).replayed).toBe(true);
  });
  test('scoped manual admission pins exact eligible ASINs and never uses stale candidate as recovery',async()=>{
    await query(`
      INSERT dbo.PemsBbxObservations(Id,RunId,RequestId,SellerId,CatalogId,AsinCode,Marketplace,
        ContextKey,Provider,Kind,WinnerMerchantId,Diagnostic,ReceivedAtUtc,ObservedAtUtc,PayloadHash)
      VALUES('candidate','scan-1','scan-1','s1','a1','B000000001','amazon.in',
        'CREATORS_DEFAULT_IN','CREATORS_API','MARKED_WINNER','EXACTMERCH1','FRESHNESS_NOT_ESTABLISHED',
        SYSUTCDATETIME(),NULL,REPLICATE('a',64));`);
    const data={actorId:'admin',requestId:'r5-assignment',expectedRevision:0,
      versionId:version.id,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],
      dueAtUtc:future(120)};
    const assigned=await svc.assign(data);
    taskId=assigned.id;revision=assigned.revision;
    expect(assigned.itemCount).toBe(1);
    expect((await svc.assign(data)).replayed).toBe(true);
    const scope=await svc.workspace({actorId:'worker',taskId});
    itemId=scope.items[0].id;
    expect(scope.items[0].baselineObservationId).toBe('candidate');
    expect(scope.summary.verified).toBe(0);
    expect(scope.businessOutcome).toBe('AWAITING_VERIFICATION');
    await expect(svc.assign({...data,requestId:'r5-invalid-seller',sellerIds:['s2']}))
      .rejects.toHaveProperty('status',400);
    await expect(svc.workspace({actorId:'reviewer',taskId})).resolves.toBeDefined();
    await expect(svc.workspace({actorId:'other',taskId})).rejects.toHaveProperty('status',403);
    await expect(query(`
      INSERT dbo.PemsTaskInstances(Id,InstanceCode,TemplateId,Status,ReviewStatus,AssignedTo,ReviewerId,
        ReplacementVersionId,ReplacementOccurrenceUtc,ReplacementOriginalAssigneeId,ViewDefinitionSnapshot)
      VALUES('forged-r5','TASK-f-r5',@template,'DRAFT','NOT_REVIEWED','worker','reviewer',@version,
        SYSUTCDATETIME(),'worker','{"r4Renderer":"BUY_BOX_RECOVERY_V1"}');`,
      {template:version.templateId,version:version.id})).rejects.toThrow();
  });
  test('R38 affected table and exports share scoped filters and preserve opening snapshots and zero stock',async()=>{
    await query(`
      INSERT dbo.PemsR5BuyBoxInventory(Id,TaskInstanceId,SellerId,AsinCode,Source,Quantity)
      VALUES ('archive',@task,'s1','B000000001','BRAND_CENTRAL',45);
      INSERT dbo.DailyInventorySnapshots(Id,SellerId,ReportDate,Revision,PublishedBy,BrandHash,VcHash,PreviewHash,SummaryJson)
      VALUES ('d1','s1','2020-01-01',1,'admin','b','v','p1','{}'),('d2','s1','2020-01-01',2,'admin','b','v','p2','{}'),
        ('foreign','s2','2020-01-02',1,'admin','b','v','pf','{}');
      INSERT dbo.DailyInventoryRows(SnapshotId,RowNumber,Asin,Sku,BrandQuantity,VcQuantity,MatchStatus,RowJson)
      VALUES ('d1',1,'B000000001','SKU-A1',20,5,'QUANTITY_DIFF','{}'),('d2',1,'B000000001','SKU-A1',7,0,'QUANTITY_DIFF','{}'),
        ('d2',2,'B000000001','sku-a1',40,50,'QUANTITY_DIFF','{}'),('foreign',1,'B000000001','SKU-A1',99,99,'MATCHED','{}');`,{task:taskId});
    const initial=await svc.workspace({actorId:'worker',taskId,search:'SKU-A1',stock:'OUT_OF_STOCK',proofStatus:'PENDING'});
    expect(initial.pagination.total).toBe(1);
    expect(initial.items[0]).toMatchObject({dailyBrandQuantity:7,dailyVcQuantity:0,inventoryReportDate:'2020-01-01',inventoryRevision:2,inventoryMatchStatus:'QUANTITY_DIFF',brandCentralStock:45,vendorCentralStock:null});
    expect(initial.sellers).toEqual([{id:'s1',marketplace:'amazon.in',name:'One'}]);
    expect(initial.items[0]).toMatchObject({id:itemId,sellerName:'One',sku:'SKU-A1',currentPrice:199.5,openingCurrentPrice:199.5,stockLevel:0,openingStockLevel:0,availability:'Out of stock',channelPrice:219.75,openingChannelPrice:219.75,proofStatus:'PENDING'});
    expect(initial.items[0]).toMatchObject({
      title:'Fixture product',productTitle:'Fixture product',uploadedPrice:219.75,asinCurrentPrice:199.5,brand:'Brand',
      imageUrl:'https://example.test/one.jpg',images:'["https://example.test/two.jpg"]',
      category:'Apparel',subCategory:'Shirts',priceType:'Standard'
    });
    await query("UPDATE dbo.Asins SET CurrentPrice=0,UploadedPrice=189.25,StockLevel=5,AvailabilityStatus='Available',Availability='In stock' WHERE Id='a1'");
    try{
      const view=await svc.workspace({actorId:'worker',taskId,stock:'IN_STOCK',sellerId:'s1'});
      expect(view.items[0]).toMatchObject({currentPrice:0,channelPrice:189.25,openingChannelPrice:219.75,stockLevel:5,openingCurrentPrice:199.5,openingStockLevel:0,proofStatus:'PENDING'});
      expect((await svc.workspace({actorId:'worker',taskId,stock:'OUT_OF_STOCK'})).pagination.total).toBe(0);
      expect((await svc.workspace({actorId:'worker',taskId,search:'not a match'})).items).toEqual([]);
      await expect(svc.workspace({actorId:'worker',taskId,sellerId:'s2'})).rejects.toHaveProperty('status',400);
      const exported=await svc.exportWorkspace({actorId:'worker',taskId,format:'json',filters:{stock:'IN_STOCK'},itemIds:[itemId]});
      expect(exported.count).toBe(1);
      expect(exported.data[0]).toMatchObject({dailyBrandQuantity:7,dailyVcQuantity:0,inventoryRevision:2});
      expect(exported.data[0]).toMatchObject({asin:'B000000001',sellerName:'One',currentPrice:0,channelPrice:189.25,openingChannelPrice:219.75,stockLevel:5,openingStockLevel:0,assigneeName:'Assigned Employee',reviewerName:'Direct Supervisor'});
      const csv=await svc.exportWorkspace({actorId:'worker',taskId,format:'csv',itemIds:[itemId]});
      expect(csv.data).toContain('"One"');expect(csv.data).toContain('"0"');expect(csv.fileName.endsWith('.csv')).toBe(true);
      await expect(svc.exportWorkspace({actorId:'worker',taskId,itemIds:[itemId,'foreign-item']})).rejects.toHaveProperty('status',400);
      await expect(svc.exportWorkspace({actorId:'worker',taskId,filters:{stock:'OUT_OF_STOCK'},itemIds:[itemId]})).rejects.toHaveProperty('status',400);
      await expect(svc.exportWorkspace({actorId:'other',taskId,itemIds:[itemId]})).rejects.toHaveProperty('status',403);
      const excel=await svc.exportWorkspace({actorId:'worker',taskId,format:'xlsx',itemIds:[itemId]});
      const book=require('xlsx').read(excel.data,{type:'base64'});
      expect(book.SheetNames).toEqual(['Affected ASINs','Resolution Template','Instructions']);
      expect(require('xlsx').utils.sheet_to_json(book.Sheets['Affected ASINs'])[0]).toMatchObject({'ASIN':'B000000001','Seller':'One','Current catalog price (INR)':0,'Channel price (INR, if available)':189.25,'Opening channel price (INR)':219.75,'Image URL':'https://example.test/one.jpg',Category:'Apparel',Subcategory:'Shirts','Price type':'Standard'});
      await query("UPDATE dbo.Asins SET CurrentPrice=NULL,StockLevel=NULL,Availability=NULL,AvailabilityStatus=NULL WHERE Id='a1'");
      expect((await svc.workspace({actorId:'worker',taskId})).items[0]).toMatchObject({
        currentPrice:199.5,stockLevel:0,availability:'Out of stock',availabilityStatus:'Unavailable',
        dailyBrandQuantity:7,dailyVcQuantity:0,brandCentralStock:45
      });
      await query("UPDATE dbo.Asins SET UploadedPrice=0 WHERE Id='a1'");
      expect((await svc.workspace({actorId:'worker',taskId})).items[0]).toMatchObject({channelPrice:0,openingChannelPrice:219.75});
      await query("UPDATE dbo.Asins SET UploadedPrice=NULL,CurrentPrice=249.50 WHERE Id='a1'");
      expect((await svc.workspace({actorId:'worker',taskId})).items[0]).toMatchObject({currentPrice:249.5,channelPrice:null,openingChannelPrice:219.75});
    }finally{await query("UPDATE dbo.Asins SET CurrentPrice=199.50,UploadedPrice=219.75,StockLevel=0,AvailabilityStatus='Unavailable',Availability='Out of stock' WHERE Id='a1'");}
  });
  test('older catalogs without a team-uploaded price column still show the marketplace and opening prices',async()=>{
    const renamed=['UploadedPrice','ImageUrl','Images','SubBSRCategory','PriceType'];
    for(const name of renamed)await query("EXEC sys.sp_rename N'dbo.Asins."+name+"', N'Hidden"+name+"', N'COLUMN'");
    try{
      const sourceMissing=await svc.workspace({actorId:'worker',taskId});
      expect(sourceMissing.items.find(item=>item.id===itemId)).toMatchObject({
        currentPrice:199.5,asinCurrentPrice:199.5,channelPrice:null,uploadedPrice:null,openingChannelPrice:219.75,
        imageUrl:'https://example.test/fallback.jpg',images:null,category:'Apparel',subCategory:'Tops',priceType:null
      });
      const exported=await svc.exportWorkspace({actorId:'worker',taskId,format:'json',itemIds:[itemId]});
      expect(exported.data[0]).toMatchObject({currentPrice:199.5,channelPrice:null,openingChannelPrice:219.75});
    }finally{
      for(const name of renamed)await query("EXEC sys.sp_rename N'dbo.Asins.Hidden"+name+"', N'"+name+"', N'COLUMN'");
    }
  });
  test('employee diagnosis and action cannot claim a winner without provider verification',async()=>{
    revision=(await svc.command(command('ACCEPT',revision))).revision;
    revision=(await svc.command(command('START',revision))).revision;
    await expect(svc.command(command('SUBMIT',revision))).rejects.toHaveProperty('status',400);
    const XLSX=require('xlsx');
    const exported=await svc.exportWorkspace({actorId:'worker',taskId,format:'xlsx'});
    const book=XLSX.read(exported.data,{type:'base64'}),sheet=book.Sheets['Resolution Template'];
    sheet.K2={t:'s',v:'INVENTORY'};sheet.L2={t:'s',v:'WAITING_SELLER'};sheet.M2={t:'s',v:'Waiting for seller, stock confirmation.'};
    const request={actorId:'worker',taskId,expectedRevision:revision,requestId:'bulk-resolution-test',fileName:'resolution.xlsx',fileBuffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})};
    await expect(svc.bulkUpdateFromSheet({...request,actorId:'other'})).rejects.toHaveProperty('status',403);
    const act=await svc.bulkUpdateFromSheet(request);
    expect(act).toMatchObject({updatedCount:1,errorCount:0,remainingActions:0,escalatedCount:0});
    expect((await svc.bulkUpdateFromSheet(request)).replayed).toBe(true);
    sheet.M2={t:'s',v:'Revised note after the original submission.'};
    await expect(svc.bulkUpdateFromSheet({...request,fileBuffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})})).rejects.toHaveProperty('status',409);
    revision=act.revision;
    expect((await svc.itemHistory({actorId:'worker',taskId,itemId})).opening.diagnostic)
      .toBe('FRESHNESS_NOT_ESTABLISHED');
    expect((await svc.workspace({actorId:'worker',taskId})).summary.verified).toBe(0);
    await query("UPDATE dbo.Users SET IsActive=0 WHERE Id='worker'");
    try{await expect(svc.action(action(itemId,revision))).rejects.toHaveProperty('status',403);}
    finally{await query("UPDATE dbo.Users SET IsActive=1 WHERE Id='worker'");}
  });
  test('submission atomically seals exact ASIN scope and schedules durable jobs after policy delay',async()=>{
    const submitted=await svc.command(command('SUBMIT',revision));
    expect(submitted.status).toBe('SUBMITTED');
    expect(submitted.jobCount).toBe(1);
    revision=submitted.revision;
    jobId=(await rows('SELECT Id FROM dbo.PemsR5VerificationJobs WHERE TaskInstanceId=@id',{id:taskId}))[0].Id;
    const saved=await rows('SELECT SnapshotJson,SnapshotHash FROM dbo.PemsR5BuyBoxSubmissions WHERE TaskInstanceId=@id',{id:taskId});
    expect(saved).toHaveLength(1);
    expect(policy.hash(JSON.parse(saved[0].SnapshotJson))).toBe(saved[0].SnapshotHash);
    expect(await worker.claim()).toBeNull();
  });
  test('missing provider can only retry and is never treated as recovered',async()=>{
    const first=await worker.claim({now:new Date(Date.now()+7*60000)});
    expect(first.Id).toBe(jobId);
    const result=await worker.finalize(first,{status:'UNAVAILABLE',diagnostic:'NO_APPROVED_PROVIDER_ADAPTER'});
    expect(result.state).toBe('RETRY');
    expect((await svc.workspace({actorId:'worker',taskId})).summary.verified).toBe(0);
    expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR5TrustedProofs'))[0].n).toBe(0);
  });
  test('wrong merchant and stale proof cannot mark a Buy Box recovered',async()=>{
    process.env.TASKS_R5_TRUSTED_PROVIDER_ENABLED='true';
    try{
      const second=await worker.claim({now:new Date(Date.now()+22*60000)});
      const wrong=await verify(second,'MARKED_WINNER','OTHERSELLER1');
      expect(wrong.decision).toBe('LOST');
      expect(wrong.state).toBe('RETRY');
      const saved=await rows('SELECT Outcome FROM dbo.PemsR5BuyBoxItems WHERE Id=@id',{id:itemId});
      expect(saved[0].Outcome).toBe('OPEN');
      const third=await worker.claim({now:new Date(Date.now()+34*60000)});
      const stale=await worker.finalize(third,{proof:{
        trust:'PROVIDER_ATTESTED',adapterKey:'TEST_PROVIDER',providerRequestId:'third',context:'CREATORS_DEFAULT_IN',
        sellerId:'s1',catalogId:'a1',asinCode:'B000000001',marketplace:'amazon.in',
        kind:'MARKED_WINNER',winnerMerchantId:'EXACTMERCH1',
        requestStartedAtUtc:'2026-12-01T10:00:00.000Z',
        observedAtUtc:'2026-12-01T10:05:00.000Z',receivedAtUtc:'2026-12-01T10:06:00.000Z'
      }});
      expect(stale.decision).toBe('UNKNOWN');
      expect(stale.state).toBe('ESCALATED');
      const escalated=await svc.workspace({actorId:'worker',taskId});
      expect(escalated.businessOutcome).toBe('ESCALATED');
      expect(escalated.summary).toMatchObject({escalated:1,unavailableRecovery:1,verified:0});
      expect(escalated.items.find(item=>item.id===itemId)).toMatchObject({outcome:'ESCALATED',proofStatus:'UNAVAILABLE',verifiedProofId:null});
      const esc=await rows('SELECT Reason,FallbackQueue FROM dbo.PemsR5Escalations WHERE TaskInstanceId=@id',{id:taskId});
      expect(esc).toHaveLength(1);
      expect(esc[0].Reason).toBe('VERIFICATION_UNAVAILABLE');
    }finally{process.env.TASKS_R5_TRUSTED_PROVIDER_ENABLED='false';}
  });
  test('independent human acceptance never changes system-verified recovery result',async()=>{
    const submitted=(await rows('SELECT Id FROM dbo.PemsR5BuyBoxSubmissions WHERE TaskInstanceId=@id',{id:taskId}))[0];
    await expect(svc.review({actorId:'worker',taskId,requestId:'r5-self',expectedRevision:revision,
      submissionId:submitted.Id,decision:'APPROVE_WORK'})).rejects.toHaveProperty('status',403);
    const review=await svc.review({actorId:'reviewer',taskId,requestId:'r5-human',
      expectedRevision:revision,submissionId:submitted.Id,decision:'APPROVE_WORK'});
    expect(review.status).toBe('APPROVED');
    expect(review.businessOutcome).toBe('UNCHANGED_REQUIRES_SYSTEM_PROOF');
    expect((await svc.workspace({actorId:'worker',taskId})).summary.verified).toBe(0);
  });
  test('recovered item requires consecutive independent timestamped exact merchant proofs',async()=>{
    // New monitoring occurrence shares the same seller but no old recovery claims.
    const data={actorId:'admin',requestId:'r5-recovery-test',expectedRevision:0,versionId:version.id,
      assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:future(120)};
    const assignment=await svc.assign(data),task=assignment.id;
    let rev=assignment.revision;
    const item=(await svc.workspace({actorId:'worker',taskId:task})).items[0].id;
    rev=(await svc.command(command('ACCEPT',rev,task))).revision;
    rev=(await svc.command(command('START',rev,task))).revision;
    rev=(await svc.action(action(item,rev,task))).revision;
    const submission=await svc.command(command('SUBMIT',rev,task));
    const trial=verifier.makeVerificationR5(deps());
    process.env.TASKS_R5_TRUSTED_PROVIDER_ENABLED='true';
    try{
      const first=await trial.claim({now:new Date(Date.now()+7*60000)});
      expect(first.TaskInstanceId).toBe(task);
      const evidence=await verify(first,'MARKED_WINNER','EXACTMERCH1');
      expect(evidence.decision).toBe('WON');
      expect(evidence.state).toBe('RETRY');
      expect((await svc.workspace({actorId:'worker',taskId:task})).summary.verified).toBe(0);
      const second=await trial.claim({now:new Date(Date.now()+22*60000)});
      expect(second.TaskInstanceId).toBe(task);
      const recovery=await verify(second,'MARKED_WINNER','EXACTMERCH1');
      expect(recovery.state).toBe('RECOVERED');
      const view=await svc.workspace({actorId:'worker',taskId:task});
      expect(view.summary.verified).toBe(1);
      expect(view.businessOutcome).toBe('VERIFIED_RESOLVED');
      // The operational table follows present ownership. The genuine proof, sealed
      // scope and historical filters continue to describe the original recovery.
      // Earlier cases exercised a legacy schema without a per-ASIN marketplace.
      await query("ALTER TABLE dbo.Asins ADD Marketplace nvarchar(50) NULL");
      await query("UPDATE dbo.Asins SET SoldBy='RetailEZ Pvt Ltd' WHERE Id='a1'");
      try{
        const current=await svc.workspace({actorId:'worker',taskId:task});
        expect(current.items).toHaveLength(0);
        expect(current.pagination.total).toBe(0);
        expect(current.summary).toMatchObject({total:0,verifiedRecovery:0,pinnedTotal:1,historicalVerifiedRecovery:1});
        expect(current.businessOutcome).toBe('VERIFIED_RESOLVED');
        expect((await svc.exportWorkspace({actorId:'worker',taskId:task,format:'json'})).count).toBe(0);
        const historical=await svc.workspace({actorId:'worker',taskId:task,outcome:'VERIFIED'});
        expect(historical.items[0]).toMatchObject({id:item,outcome:'VERIFIED',proofStatus:'VERIFIED'});
        const exported=await svc.exportWorkspace({actorId:'worker',taskId:task,format:'json',filters:{proofStatus:'VERIFIED'},itemIds:[item]});
        expect(exported.count).toBe(1);
        expect(exported.data[0].verifiedProofId).toBe(view.items[0].verifiedProofId);
        // A foreign current record must not supply metadata to this Indian pin.
        await query("UPDATE dbo.Asins SET Marketplace='amazon.com',SoldBy='Foreign-only storefront' WHERE Id='a1'");
        const masked=await svc.exportWorkspace({actorId:'worker',taskId:task,format:'json',filters:{outcome:'VERIFIED'}});
        expect(masked.data[0]).toMatchObject({id:item,recordedSoldBy:null,sku:null,catalogAvailable:false,verifiedProofId:view.items[0].verifiedProofId});
      }finally{await query("UPDATE dbo.Asins SET Marketplace=NULL,SoldBy='Recorded merchant' WHERE Id='a1'");}
      expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR5TrustedProofs'))[0].n).toBe(3);
      await expect(query("UPDATE dbo.PemsR5TrustedProofs SET AdapterKey='MANUAL'")).rejects.toThrow();
      expect(submission.status).toBe('SUBMITTED');
    }finally{process.env.TASKS_R5_TRUSTED_PROVIDER_ENABLED='false';}
  });
  test('review rework cancels old leases, preserves sealed history and requires new corrective actions',async()=>{
    const assignment=await svc.assign({actorId:'admin',requestId:'r5-rework-assignment',expectedRevision:0,
      versionId:version.id,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:future(130)});
    const task=assignment.id;
    let rev=assignment.revision;
    const item=(await svc.workspace({actorId:'worker',taskId:task})).items[0].id;
    rev=(await svc.command(command('ACCEPT',rev,task))).revision;
    rev=(await svc.command(command('START',rev,task))).revision;
    rev=(await svc.action(action(item,rev,task))).revision;
    const original=await svc.command(command('SUBMIT',rev,task));
    expect(original.jobCount).toBe(1);
    const returned=await svc.review({actorId:'reviewer',taskId:task,requestId:'r5-return-work',
      expectedRevision:original.revision,submissionId:original.submissionId,
      decision:'RETURN_REWORK',feedback:'Recheck merchant context and document a corrected response'});
    expect(returned.status).toBe('REWORK');
    const oldJob=(await rows('SELECT State FROM dbo.PemsR5VerificationJobs WHERE SubmissionId=@id',
      {id:original.submissionId}))[0];
    expect(oldJob.State).toBe('CANCELLED');
    rev=(await svc.command(command('RESTART_REWORK',returned.revision,task))).revision;
    await expect(svc.command(command('SUBMIT',rev,task))).rejects.toHaveProperty('status',400);
    const fresh=await svc.action({...action(item,rev,task),
      item:{...action(item,rev,task).item,note:'Corrected investigation after independent review'}});
    rev=fresh.revision;
    const resubmitted=await svc.command(command('SUBMIT',rev,task));
    expect(resubmitted.status).toBe('SUBMITTED');
    expect(resubmitted.submissionId).not.toBe(original.submissionId);
    expect((await rows('SELECT Id FROM dbo.PemsR5BuyBoxSubmissions WHERE TaskInstanceId=@id',{id:task}))).toHaveLength(2);
    expect((await rows('SELECT State FROM dbo.PemsR5VerificationJobs WHERE SubmissionId=@id',
      {id:original.submissionId}))[0].State).toBe('CANCELLED');
    // A stale or expired lease cannot change the current submitted work.
    const claimed=await worker.claim({now:new Date(Date.now()+7*60000)});
    expect(claimed.TaskInstanceId).toBe(task);
    const expired=await worker.finalize({...claimed,now:new Date(Date.parse(claimed.now)+6*60000).toISOString()},
      {status:'UNAVAILABLE'});
    expect(expired).toMatchObject({processed:false,stale:true});
    const refreshed=await worker.claim({now:new Date(Date.now()+16*60000)});
    expect(refreshed.Id).toBe(claimed.Id);
    expect(refreshed.leaseToken).not.toBe(claimed.leaseToken);
    const stale=await worker.finalize(claimed,{status:'UNAVAILABLE'});
    expect(stale).toMatchObject({processed:false,stale:true});
    const valid=await worker.finalize(refreshed,{status:'UNAVAILABLE'});
    expect(valid.processed).toBe(true);
  });
  test('bulk multi-ASIN assignment and verification queue preserve all pinned identities',async()=>{
    await query(`
      WITH source AS (
        SELECT TOP(119) ROW_NUMBER() OVER(ORDER BY object_id) AS n
        FROM sys.all_objects
      )
      INSERT dbo.Asins(Id,SellerId,AsinCode,Brand,Status,SellerPauseOwned)
      SELECT CONCAT('bulk-',n),'s1',
        CONCAT('B',RIGHT(CONCAT('000000000',CONVERT(varchar(10),n+100)),9)),
        N'Additional catalog brand','Active',0 FROM source;`);
    const request={actorId:'admin',requestId:'r5-bulk-assignment',
      expectedRevision:0,versionId:version.id,assigneeId:'worker',
      reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:future(180)};
    const assigned=await svc.assign(request);
    expect(assigned.itemCount).toBe(120);
    expect((await svc.assign(request)).replayed).toBe(true);
    const count=(await rows('SELECT COUNT_BIG(*) n FROM dbo.PemsR5BuyBoxItems WHERE TaskInstanceId=@id',
      {id:assigned.id}))[0].n;
    expect(Number(count)).toBe(120);
    const distinct=(await rows('SELECT COUNT(DISTINCT Id) n FROM dbo.PemsTaskCatalogItems WHERE TaskInstanceId=@id',
      {id:assigned.id}))[0].n;
    expect(Number(distinct)).toBe(120);
    let rev=assigned.revision;
    rev=(await svc.command(command('ACCEPT',rev,assigned.id))).revision;
    rev=(await svc.command(command('START',rev,assigned.id))).revision;
    // Direct SQL test-fixture action rows isolate the production bulk job
    // admission under all 120 real source identities. Employee authorization,
    // receipt replay and action validation have separate integration cases.
    await query(`
      INSERT dbo.PemsR5BuyBoxActions(Id,TaskInstanceId,ItemId,SuspectedCause,
        EvidenceLevel,Disposition,Note,ActorId,TaskRevision)
      SELECT LEFT(REPLACE(CONVERT(varchar(36),NEWID()),'-',''),24),
        i.TaskInstanceId,i.Id,'UNKNOWN','SUSPECTED','INVESTIGATING',
        N'Staged item review for bounded bulk admission','worker',@revision
      FROM dbo.PemsR5BuyBoxItems i WHERE i.TaskInstanceId=@task;`,
      {task:assigned.id,revision:rev+1});
    const admitted=await svc.command(command('SUBMIT',rev,assigned.id));
    expect(admitted.status).toBe('SUBMITTED');
    expect(admitted.jobCount).toBe(120);
    const jobCount=(await rows('SELECT COUNT_BIG(*) n FROM dbo.PemsR5VerificationJobs WHERE TaskInstanceId=@id',
      {id:assigned.id}))[0].n;
    expect(Number(jobCount)).toBe(120);
    expect((await svc.workspace({actorId:'worker',taskId:assigned.id,limit:50})).items).toHaveLength(50);
  });
  test('disabled runtime preserves submitted records and never trusts generic scrape timestamps',async()=>{
    process.env.TASKS_R5_BUY_BOX_ENABLED='false';
    try{
      expect((await svc.status({actorId:'admin'})).enabled).toBe(false);
      await expect(svc.workspace({actorId:'worker',taskId})).rejects.toHaveProperty('status',409);
    }finally{process.env.TASKS_R5_BUY_BOX_ENABLED='true';}
    const rowsLeft=await rows('SELECT COUNT(*) n FROM dbo.PemsR5BuyBoxSubmissions');
    expect(rowsLeft[0].n).toBe(5);
  });
  test('managed template publishes without merchant settings and scans only assigned reported or unknown issues at Start',async()=>{
    // Earlier cases exercise the historical catalog schema without a merchant ID.
    const featuredOfferMigration=require('../../migrations/148_featured_offer_merchant');
    await featuredOfferMigration.up(pool,sql);
    await featuredOfferMigration.up(pool,sql);
    expect((await rows("SELECT COL_LENGTH('dbo.Asins','FeaturedOfferMerchantId') n"))[0].n).toBe(50);
    await query("ALTER TABLE dbo.Asins ADD BuyBoxes nvarchar(max) NULL");
    await query("UPDATE dbo.Asins SET BuyBoxWin=1 WHERE SellerId='s1'");
    const draft=await studio.createDraft({actorId:'admin',templateId:version.templateId,
      requestId:'r31-draft',expectedRevision:0,definition:definition()});
    const publish={actorId:'admin',versionId:draft.id,requestId:'r31-publish',expectedRevision:0};
    await expect(svc.publish({...publish,actorId:'worker'})).rejects.toHaveProperty('status',403);
    await expect(svc.publish({...publish,verification:{...config(),merchantMappings:[{sellerId:'s1',merchantIds:['S1']}]}})).rejects.toHaveProperty('status',400);
    expect((await svc.publish(publish)).status).toBe('PUBLISHED');
    expect((await svc.publish(publish)).replayed).toBe(true);
    expect((await svc.publishedPolicy({actorId:'admin',versionId:draft.id})).config)
      .toMatchObject({catalogMonitoring:true,merchantMappings:[],verificationDelayMinutes:15});
    const data={actorId:'admin',requestId:'r31-assignment',expectedRevision:0,
      versionId:draft.id,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:future(180)};
    const assigned=await svc.assign(data);
    expect(assigned.itemCount).toBe(0);
    expect((await svc.workspace({actorId:'worker',taskId:assigned.id})).businessOutcome).toBe('NOT_STARTED');
    // Changed after assignment, so only the current start-time candidates count.
    await query("UPDATE dbo.Asins SET BuyBoxWin=1,SoldBy='Cocoblu Retail',FeaturedOfferMerchantId='OTHERSELLER1' WHERE Id='a1'");
    const ownOffer=JSON.stringify([{isBuyBoxWinner:true,seller:'ETrade Online',sellerId:'A2AL6IVND0I91F'}]);
    const foreignOffer=JSON.stringify([{isBuyBoxWinner:true,seller:'ETrade Online',sellerId:'OTHERSELLER1'}]);
    await query("UPDATE dbo.Asins SET BuyBoxes=@own WHERE Id='a1'",{own:ownOffer});
    await query("UPDATE dbo.Asins SET BuyBoxWin=1,BuyBoxes=@foreign WHERE Id='bulk-1'",{foreign:foreignOffer});
    await query("UPDATE dbo.Asins SET BuyBoxWin=0,BuyBoxes=@own WHERE Id='bulk-12'",{own:ownOffer});
    await query("UPDATE dbo.Asins SET BuyBoxWin=1,BuyBoxes='{invalid' WHERE Id='bulk-13'");
    const owned=[
      ['A1WYWER0W24N8S','Cocoblu Retail'],['A2AL6IVND0I91F','ETrade Online'],
      ['AJ6SIZC8YQDZX','Clicktech Retail Private Ltd'],['AXOGFIT0PZZ7G','RetailEZ Pvt Ltd']
    ];
    for(const [index,[merchantId,vendor]] of owned.entries()){
      await query("UPDATE dbo.Asins SET BuyBoxWin=0,FeaturedOfferMerchantId=@merchantId,SoldBy=NULL WHERE Id=@id",
        {merchantId,id:'bulk-'+(2+index)});
      await query("UPDATE dbo.Asins SET BuyBoxWin=0,FeaturedOfferMerchantId=NULL,SoldBy=@vendor WHERE Id=@id",
        {vendor,id:'bulk-'+(6+index)});
    }
    await query("UPDATE dbo.Asins SET BuyBoxWin=1,SoldBy='ETrade Online Outlet',Marketplace='Amazon_IN' WHERE Id='bulk-10'");
    await query("UPDATE dbo.Asins SET BuyBoxWin=0,SoldBy='Foreign-only storefront',Marketplace='amazon.com' WHERE Id='bulk-11'");
    let rev=(await svc.command(command('ACCEPT',assigned.revision,assigned.id))).revision;
    const start=command('START',rev,assigned.id);
    rev=(await svc.command(start)).revision;
    expect((await svc.command(start)).replayed).toBe(true);
    const view=await svc.workspace({actorId:'worker',taskId:assigned.id});
    expect(view.task.catalogMonitoring).toBe(true);
    expect(view.items.map(i=>i.catalogId).sort()).toEqual(['a1','bulk-1','bulk-10']);
    expect(view.items.find(i=>i.catalogId==='a1')).toMatchObject({channelPrice:219.75,openingChannelPrice:219.75});
    expect(view.items.find(i=>i.catalogId==='bulk-1')).toMatchObject({channelPrice:null,openingChannelPrice:null});
    expect(view.items.every(i=>i.sellerId==='s1'&&i.outcome==='OPEN')).toBe(true);
    expect((await rows('SELECT MerchantIdsJson FROM dbo.PemsR5BuyBoxItems WHERE TaskInstanceId=@id',{id:assigned.id})).map(x=>JSON.parse(x.MerchantIdsJson))).toEqual(Array.from({length:3},()=>Object.keys(require('../../utils/buyBoxUtils').VENDORS).sort()));
    await expect(svc.command(command('SUBMIT',rev,assigned.id))).rejects.toHaveProperty('status',400);
    const stale=view.items.find(i=>i.catalogId==='a1');
    const staleExport=await svc.exportWorkspace({actorId:'worker',taskId:assigned.id,itemIds:[stale.id],format:'xlsx'});
    await query("UPDATE dbo.Asins SET FeaturedOfferMerchantId='A1WYWER0W24N8S' WHERE Id='a1'");
    const current=await svc.workspace({actorId:'worker',taskId:assigned.id,limit:1});
    expect(current.summary).toMatchObject({pinnedTotal:3,total:2,openItems:2,pendingRecovery:2,verified:0});
    expect(current.pagination.total).toBe(2);
    expect(current.summary.needsAction).toBe(2);
    expect((await svc.workspace({actorId:'worker',taskId:assigned.id,actionRequired:'YES'})).pagination.total).toBe(2);
    await query("UPDATE dbo.Asins SET Marketplace='amazon.com' WHERE Id='bulk-1'");
    try{
      const scoped=await svc.workspace({actorId:'worker',taskId:assigned.id});
      expect(scoped.items.map(i=>i.catalogId)).toEqual(['bulk-10']);
      expect(scoped.summary).toMatchObject({total:1,pinnedTotal:3});
    }finally{await query("UPDATE dbo.Asins SET Marketplace=NULL WHERE Id='bulk-1'");}
    const exported=await svc.exportWorkspace({actorId:'worker',taskId:assigned.id,format:'json'});
    expect(exported.data.map(i=>i.catalogId).sort()).toEqual(['bulk-1','bulk-10']);
    await expect(svc.exportWorkspace({actorId:'worker',taskId:assigned.id,itemIds:[stale.id]})).rejects.toHaveProperty('status',400);
    await expect(svc.action(action(stale.id,rev,assigned.id))).rejects.toHaveProperty('status',409);
    const XLSX=require('xlsx'),book=XLSX.read(staleExport.data,{type:'base64'}),sheet=book.Sheets['Resolution Template'];
    sheet.K2={t:'s',v:'PRICE'};sheet.L2={t:'s',v:'INVESTIGATING'};sheet.M2={t:'s',v:'Checking the captured price.'};
    const rejected=await svc.bulkUpdateFromSheet({actorId:'worker',taskId:assigned.id,requestId:'now-owned-workbook',
      expectedRevision:rev,fileName:'resolution.xlsx',fileBuffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})});
    expect(rejected).toMatchObject({revision:rev,updatedCount:0,errorCount:1,remainingActions:2});
    expect(rejected.errors[0]).toMatchObject({row:2,asin:stale.asin,seller:stale.sellerId});
    expect((await svc.itemHistory({actorId:'worker',taskId:assigned.id,itemId:stale.id})).actions).toHaveLength(0);
    for(const item of exported.data)rev=(await svc.action(action(item.id,rev,assigned.id))).revision;
    const sealed=await svc.command(command('SUBMIT',rev,assigned.id));
    expect(sealed.jobCount).toBe(2);
    const stored=await rows('SELECT SnapshotJson FROM dbo.PemsR5BuyBoxSubmissions WHERE Id=@id',{id:sealed.submissionId});
    expect(JSON.parse(stored[0].SnapshotJson).map(i=>i.catalogId).sort()).toEqual(['bulk-1','bulk-10']);
    expect((await rows('SELECT Outcome,VerifiedProofId FROM dbo.PemsR5BuyBoxItems WHERE Id=@id',{id:stale.id}))[0])
      .toMatchObject({Outcome:'OPEN',VerifiedProofId:null});
    await query("UPDATE dbo.Asins SET BuyBoxWin=1,FeaturedOfferMerchantId=NULL,SoldBy='RetailEZ Pvt Ltd' WHERE SellerId='s1'");
    const after=await svc.workspace({actorId:'worker',taskId:assigned.id});
    expect(after.businessOutcome).toBe('NO_REPORTED_ISSUES');
    expect(after.summary).toMatchObject({total:0,pinnedTotal:3,verified:0});
    expect((await rows('SELECT ItemId FROM dbo.PemsR5VerificationJobs WHERE SubmissionId=@id',{id:sealed.submissionId}))).toHaveLength(2);
    const clear=await svc.assign({...data,requestId:'r31-no-reported-issues'});
    let clearRev=(await svc.command(command('ACCEPT',clear.revision,clear.id))).revision;
    clearRev=(await svc.command(command('START',clearRev,clear.id))).revision;
    const noIssues=await svc.workspace({actorId:'worker',taskId:clear.id});
    expect(noIssues.businessOutcome).toBe('NO_REPORTED_ISSUES');
    expect(noIssues.items).toHaveLength(0);
    expect((await svc.command(command('SUBMIT',clearRev,clear.id))).jobCount).toBe(0);
    // A trusted merchant policy pins its monitoring scope. A current catalog vendor
    // neither needs a loss action nor earns an attested recovery in this mode.
    const trusted=await svc.assign({...data,versionId:version.id,requestId:'r5-vendor-policy-scope'});
    expect(trusted.itemCount).toBe(119);
    const trustedView=await svc.workspace({actorId:'worker',taskId:trusted.id});
    expect(trustedView.summary).toMatchObject({total:0,pinnedTotal:119,verified:0});
    expect(trustedView.businessOutcome).toBe('NO_REPORTED_ISSUES');
    let trustedRev=(await svc.command(command('ACCEPT',trusted.revision,trusted.id))).revision;
    trustedRev=(await svc.command(command('START',trustedRev,trusted.id))).revision;
    expect((await svc.command(command('SUBMIT',trustedRev,trusted.id))).jobCount).toBe(0);
  });
  test('RS05 Buy Box recovery admits exactly the matched lost offer and preserves that scope at Start',async()=>{
    const {issueRule}=require('../../services/tasks/r18AdmissionContext');
    const {makePersistence}=require('../../services/tasks/corePersistence');
    const db=makePersistence({sql,getPool:async()=>pool});
    const draft=await studio.createDraft({actorId:'admin',...(version?{templateId:version.templateId}:{}),
      requestId:'rs05-buybox-template',expectedRevision:0,definition:definition()});
    await svc.publish({actorId:'admin',versionId:draft.id,requestId:'rs05-buybox-publish',expectedRevision:0});
    await query(`INSERT dbo.Asins(Id,SellerId,AsinCode,Brand,Status,SellerPauseOwned,SoldBy,BuyBoxWin)
      VALUES('rs05-selected','s1','B0RS050001',N'Brand','Active',0,N'Other Retailer',0),
            ('rs05-outside','s1','B0RS050002',N'Brand','Active',0,N'Another Retailer',0),
            ('rs05-owned','s1','B0RS050003',N'Brand','Active',0,N'Cocoblu Retail',0),
            ('rs05-unknown','s1','B0RS050004',N'Brand','Active',0,NULL,0)`);
    const item=(catalogId,asin)=>({verdict:'MATCHED',sellerId:'s1',catalogId,asin});
    const selected=item('rs05-selected','B0RS050001');
    const create=(items,versionId=draft.id)=>db.transaction(async tx=>{
      const context=issueRule(tx,{ruleId:'rule',runId:'run',versionId,sellerId:'s1',items},new Date().toISOString());
      return svc.assign({actorId:'admin',versionId,assigneeId:'worker',reviewerId:'reviewer',
        sellerIds:['s1'],dueAtUtc:future(90),expectedRevision:0,requestId:context.requestId},context);
    });
    for(const ineligible of [item('rs05-owned','B0RS050003'),item('rs05-unknown','B0RS050004')]){
      await expect(create([selected,ineligible])).rejects.toMatchObject({code:'RULES_TASK_SCOPE_CHANGED'});
    }
    const assigned=await create([selected]);
    expect(assigned.itemCount).toBe(1);
    const accepted=await svc.command(command('ACCEPT',assigned.revision,assigned.id));
    const start=command('START',accepted.revision,assigned.id);
    await svc.command(start);
    expect((await svc.command(start)).replayed).toBe(true);
    const view=await svc.workspace({actorId:'worker',taskId:assigned.id});
    expect(view.summary.pinnedTotal).toBe(1);
    expect(view.items.map(i=>i.catalogId)).toEqual(['rs05-selected']);
    expect((await rows('SELECT MerchantIdsJson FROM dbo.PemsR5BuyBoxItems WHERE TaskInstanceId=@id',{id:assigned.id}))
      .map(row=>JSON.parse(row.MerchantIdsJson))).toEqual([Object.keys(require('../../utils/buyBoxUtils').VENDORS).sort()]);
    await require('../../migrations/148_featured_offer_merchant').up(pool,sql);
    await query("IF COL_LENGTH('dbo.Asins','BuyBoxes') IS NULL ALTER TABLE dbo.Asins ADD BuyBoxes nvarchar(max) NULL");
    const mapped=await studio.createDraft({actorId:'admin',templateId:draft.templateId,
      requestId:'rs05-mapped-template',expectedRevision:0,definition:definition()});
    await svc.publish({actorId:'admin',versionId:mapped.id,requestId:'rs05-mapped-publish',expectedRevision:0,verification:config()});
    const outside=item('rs05-outside','B0RS050002');
    await query("UPDATE dbo.Asins SET FeaturedOfferMerchantId='EXACTMERCH1' WHERE Id='rs05-outside'");
    await expect(create([selected,outside],mapped.id)).rejects.toMatchObject({code:'RULES_TASK_SCOPE_CHANGED'});
    for(const placeholder of ['UNKNOWN','?']){
      await query("UPDATE dbo.Asins SET FeaturedOfferMerchantId=@merchant WHERE Id='rs05-outside'",{merchant:placeholder});
      await expect(create([selected,outside],mapped.id)).rejects.toMatchObject({code:'RULES_TASK_SCOPE_CHANGED'});
    }
    await query("UPDATE dbo.Asins SET FeaturedOfferMerchantId=NULL,SoldBy=NULL,BuyBoxes=@boxes WHERE Id='rs05-outside'",
      {boxes:JSON.stringify([{isBuyBoxWinner:true,sellerId:'EXACTMERCH1'}])});
    await expect(create([selected,outside],mapped.id)).rejects.toMatchObject({code:'RULES_TASK_SCOPE_CHANGED'});
    const mappedTask=await create([selected],mapped.id);
    expect((await rows('SELECT MerchantIdsJson FROM dbo.PemsR5BuyBoxItems WHERE TaskInstanceId=@id',{id:mappedTask.id}))
      .map(row=>JSON.parse(row.MerchantIdsJson))).toEqual([['EXACTMERCH1']]);
  });
  test('grouped rule tasks keep separate exact merchant policies and revoke whole-task access when either seller changes owner',async()=>{
    const {issueRule}=require('../../services/tasks/r18AdmissionContext');
    const {makePersistence}=require('../../services/tasks/corePersistence');
    const db=makePersistence({sql,getPool:async()=>pool});
    // Preserve inherited read visibility for both sellers even after the direct
    // employee mapping changes. The task reader must independently check ownership.
    const groupService=r5.makeBuyBoxR5({...deps(),explicitSeller:(user,id)=>{
      if(user.Id==='worker'&&['s1','s2'].includes(id))return;
      explicitSeller(user,id);
    }});
    await require('../../migrations/148_featured_offer_merchant').up(pool,sql);
    await query("IF COL_LENGTH('dbo.Asins','BuyBoxes') IS NULL ALTER TABLE dbo.Asins ADD BuyBoxes nvarchar(max) NULL");
    const draft=await studio.createDraft({actorId:'admin',...(version?{templateId:version.templateId}:{}),
      requestId:'grouped-buybox-template',expectedRevision:0,definition:definition()});
    const approved={...config(),merchantMappings:[
      {sellerId:'s1',merchantIds:['STOREONE']},{sellerId:'s2',merchantIds:['STORETWO']}]};
    await groupService.publish({actorId:'admin',versionId:draft.id,requestId:'grouped-buybox-publish',
      expectedRevision:0,verification:approved});
    const asin='B0GROUP001';
    const items=['s1','s2'].map(sellerId=>({verdict:'MATCHED',sellerId,catalogId:'grouped-'+sellerId,asin}));
    await query(`INSERT dbo.Asins(Id,SellerId,AsinCode,Brand,Status,SellerPauseOwned,FeaturedOfferMerchantId)
      VALUES('grouped-s1','s1',@asin,N'Brand One','Active',0,'STORETWO'),
            ('grouped-s2','s2',@asin,N'Brand Two','Active',0,'STORETWO')`,{asin});
    const create=(matches=items)=>db.transaction(async tx=>{
      const sellerIds=matches.map(i=>i.sellerId);
      const context=issueRule(tx,{ruleId:'grouped-rule',runId:'grouped-run',versionId:draft.id,sellerIds,items:matches},
        new Date().toISOString());
      return groupService.assign({actorId:'admin',versionId:draft.id,assigneeId:'worker',reviewerId:'reviewer',
        sellerIds,dueAtUtc:future(90),expectedRevision:0,requestId:context.requestId},context);
    });
    await expect(create()).rejects.toMatchObject({code:'RULES_TASK_SCOPE_CHANGED'});
    // Each account's competing merchant happens to be the other account's own.
    await query("UPDATE dbo.Asins SET FeaturedOfferMerchantId='STOREONE' WHERE Id='grouped-s2'");
    const task=await create();
    const single=await create([items[1]]);
    const singleRequest={actorId:'worker',taskId:single.id};
    expect((await groupService.workspace(singleRequest)).summary).toMatchObject({pinnedTotal:1,total:1});
    const request={actorId:'worker',taskId:task.id};
    expect(task.itemCount).toBe(2);
    const pins=await rows("SELECT CatalogId,SellerId,MerchantIdsJson FROM dbo.PemsR5BuyBoxItems WHERE TaskInstanceId=@id ORDER BY SellerId",{id:task.id});
    expect(pins.map(p=>[p.CatalogId,p.SellerId,JSON.parse(p.MerchantIdsJson)]))
      .toEqual([['grouped-s1','s1',['STOREONE']],['grouped-s2','s2',['STORETWO']]]);
    let revision=(await groupService.command(command('ACCEPT',task.revision,task.id))).revision;
    revision=(await groupService.command(command('START',revision,task.id))).revision;
    const initial=await groupService.workspace(request);
    expect(initial.items.map(i=>[i.sellerId,i.asin])).toEqual([['s1',asin],['s2',asin]]);
    await query("UPDATE dbo.Asins SET FeaturedOfferMerchantId='STORETWO' WHERE Id='grouped-s2'");
    expect((await groupService.workspace(singleRequest)).summary).toMatchObject({pinnedTotal:1,total:0,verified:0});
    const changed=await groupService.workspace(request);
    expect(changed.summary).toMatchObject({pinnedTotal:2,total:1,verified:0});
    expect(changed.items.map(i=>i.sellerId)).toEqual(['s1']);
    expect((await groupService.exportWorkspace({...request,format:'json'})).data.map(i=>i.sellerId)).toEqual(['s1']);
    await expect(groupService.action(action(initial.items[1].id,revision,task.id))).rejects.toHaveProperty('status',409);
    await query("UPDATE dbo.Asins SET FeaturedOfferMerchantId=NULL,BuyBoxes=@boxes WHERE Id='grouped-s2'",
      {boxes:JSON.stringify([{isBuyBoxWinner:true,sellerId:'STORETWO'}])});
    expect((await groupService.workspace(request)).items.map(i=>i.sellerId)).toEqual(['s1']);
    await query("UPDATE dbo.Asins SET FeaturedOfferMerchantId='A1WYWER0W24N8S' WHERE Id='grouped-s1'");
    expect((await groupService.workspace(request)).summary).toMatchObject({total:0,pinnedTotal:2,verified:0});
    expect((await groupService.command(command('SUBMIT',revision,task.id))).jobCount).toBe(0);
    await query("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2'");
    try{
      await expect(groupService.workspace(singleRequest)).rejects.toHaveProperty('status',403);
      await expect(groupService.workspace(request)).rejects.toHaveProperty('status',403);
      await expect(groupService.workspace({...request,actorId:'reviewer'})).rejects.toHaveProperty('status',403);
      await expect(groupService.exportWorkspace({...request,format:'json'})).rejects.toHaveProperty('status',403);
      await expect(groupService.itemHistory({...request,itemId:initial.items[0].id})).rejects.toHaveProperty('status',403);
      expect((await groupService.workspace({...request,actorId:'admin'})).summary.pinnedTotal).toBe(2);
    }finally{
      await query("INSERT dbo.UserSellers(UserId,SellerId) VALUES('worker','s2')");
    }
  });
 test('RS24 BUY_BOX_RECOVERY: published seller-owner workflow creates one canonical recurring assignment with exact seller and supervisor scope',async()=>{
   const {acceptPortfolio,exerciseGeneratedLifecycle}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   await acceptPortfolio({deps:deps(),studio,definition:definition(),publish:body=>svc.publish({...body,verification:config()}),
    // Isolate one affected offer in this already disposable specialist fixture.
    prepare:async({q})=>{
     await q("UPDATE dbo.Asins SET Status='Inactive' WHERE SellerId='s1' AND Id<>'a1'; UPDATE dbo.Asins SET Status='Active',SellerPauseOwned=0,BuyBoxWin=0,SoldBy='Unrelated competitor',FeaturedOfferMerchantId='OTHERSELLER1',BuyBoxes=NULL WHERE Id='a1'");
    },
    exerciseLifecycle:async context=>{
     const {executor,taskId,rows}=context;
     const started=await executor.workspace({actorId:'worker',taskId});
     expect(started.items).toHaveLength(1);
     expect(started.items[0].catalogId).toBe('a1');
     const result=await exerciseGeneratedLifecycle(context,async({write,round,first})=>{
      if(round===2)expect((await rows('SELECT State FROM dbo.PemsR5VerificationJobs WHERE SubmissionId=@id',{id:first.submissionId}))[0].State).toBe('CANCELLED');
      const evidence=action(started.items[0].id,0,taskId).item;
      await write('action',{item:{...evidence,note:round===1?'Investigated competitor offer and seller inventory':'Rechecked competitor offer after supervisor requested correction'}});
     });
     expect(result.first.jobCount).toBe(1);expect(result.second.jobCount).toBe(1);
     expect(result.approved.businessOutcome).toBe('UNCHANGED_REQUIRES_SYSTEM_PROOF');
     expect((await executor.workspace({actorId:'worker',taskId})).summary.verified).toBe(0);
    }});
 });

});

