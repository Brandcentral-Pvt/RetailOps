'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const sql = require('mssql');
const { makeCore } = require('../../services/tasks/coreService');
const r4 = require('../../services/tasks/managementR4');
const calendarService = require('../../services/tasks/r4BusinessCalendars');
const {makeTaskDetails}=require('../../services/tasks/taskDetailService');
const {makeSchedules}=require('../../services/tasks/r18ScheduleService');
const {makeCreation}=require('../../services/tasks/r23CreationService');
const {makeAttention}=require('../../services/tasks/r26AttentionService');
const {localDate}=require('../../services/tasks/r18SchedulePolicy');
const {resolveLocal}=require('../../services/tasks/r4CalendarPlanner');

const names = [
 '115_tasks_replacement_foundation','116_tasks_replacement_studio','117_tasks_replacement_execution',
 '118_tasks_buy_box_workspace','119_tasks_replacement_review','120_tasks_runtime_control',
 '121_tasks_canonical_contracts','122_tasks_workbook_import','123_tasks_r4_management',
 '124_tasks_business_calendars','139_tasks_r18_recurring_dispatch','140_tasks_r18_schedule_collation_repair','141_tasks_activity_updates','142_tasks_guided_results','143_tasks_private_evidence','144_tasks_scope_routing','145_tasks_attention',
];
const migrations = names.map(name => require('../../migrations/' + name));
const suite = process.env.TASKS_R4_SQL_SMOKE === '1' ? describe : describe.skip;
const apiPermissions = {
  admin:['*'], worker:['tasks_view','tasks_execute'], colleague:['tasks_view','tasks_execute'], reviewer:['tasks_view','tasks_approve'],
};
const resolveAccessProfile = async row => ({permissions: apiPermissions[row.Id]||[]});
const security = {
  globalUser: user => user.Id === 'admin',
  assertGlobal: user => { if(user.Id !== 'admin') throw Error('Global admin required'); },
  market: marketplace => String(marketplace).toLowerCase(),
  assertMarket: (_user,marketplace) => { if (marketplace !== 'amazon.in') throw Error('Marketplace access denied'); },
};
const explicitSeller = (user,id) => {
  if (user.Id !== 'admin' && user.Id !== 'reviewer' && !(user.Id === 'worker' && ['s1','s2'].includes(id)) && !(user.Id === 'colleague' && id === 's1')) {
    throw Error('Seller outside current scope');
  }
};
const definition = () => ({
  schemaVersion: 1,profileKey:'MANAGEMENT_REQUEST',
  name:'Management priorities',description:'Explicit management assignments only',priority:'P1',source:null,
  policy:{
    assignment:{strategy:'EXPLICIT',assigneeIds:['worker'],ownerId:'admin'},
    schedule:{frequency:'MANUAL',timeZone:'Asia/Kolkata',calendarId:'calendar'},
    deadlines:{workingMinutes:60},
    sources:{mode:'MANUAL',allowedSourceKeys:['MANUAL'],minimumCoveragePct:0},
    evidence:{requiredKinds:['FILE'],minimumCount:0},
    completion:{mode:'DELIVERABLES',requiredOutputKeys:['deliverable'],criteria:'Deliverable meets the explicitly supplied management criteria.'},
    review:{mode:'HUMAN',reviewerId:'reviewer'},
    escalation:{ownerId:'admin',afterMinutes:120},
  },
  activities:[{key:'deliverable',title:'Deliverable',instructions:'Provide exactly the requested result.',required:true,outputKind:'TEXT',dependsOn:[]}],
});
const timeout = ms => new Promise(resolve => setTimeout(resolve,ms));
async function connect(database){
  for(let i=0;i<60;i++){
    const pool=new sql.ConnectionPool({server:'127.0.0.1',user:'sa',password:process.env.PEMS_TEST_SQLSERVER_PASSWORD,
      database,options:{encrypt:false,trustServerCertificate:true},connectionTimeout:3500,requestTimeout:90000,pool:{max:8,min:0}});
    try { await pool.connect();return pool; }
    catch(error){ await pool.close().catch(()=>{});if(i===59)throw error;await timeout(700); }
  }
}

suite('R4 management requests use the real R1/R2 SQL and current-access boundaries', () => {
  jest.setTimeout(240000);
  let master,pool,database,svc,studio,calendars,taskDetails,creation,version,taskId,submission,revision,scanAllowed=true;
  const originalFlags = Object.fromEntries(['NODE_ENV','TASKS_R4_MANAGEMENT_ENABLED','TASKS_R4_CALENDAR_ENABLED','TASKS_TEMPLATE_STUDIO_ENABLED',
    'PEMS_REPLACEMENT_FOUNDATION_ENABLED','PEMS_PIN_VIEW_SNAPSHOTS','PEMS_STRICT_ACTIVITY_GATES','PEMS_V2_EXECUTION_ENABLED',
    'TASKS_RUNTIME_CONTROL_ENABLED'].map(x=>[x,process.env[x]]));
  const originalQuery=sql.Request.prototype.query;
  const query=(q,params={})=>{
    const req=pool.request();
    for (const [name,value] of Object.entries(params)) req.input(name,value);
    return req.query(q);
  };
  const rows=async(q,p)=>(await query(q,p)).recordset;
  const cmd=(action,expectedRevision,more={})=>({
    actorId:'worker',taskId,requestId:crypto.randomUUID().slice(0,30),expectedRevision,action,...more,
  });
  beforeAll(async()=>{
    process.env.NODE_ENV='production';
    process.env.TASKS_R4_MANAGEMENT_ENABLED='true';
    process.env.TASKS_R4_CALENDAR_ENABLED='true';
    process.env.TASKS_RUNTIME_CONTROL_ENABLED='true';
    database='TasksR4_'+crypto.randomUUID().replace(/-/g,'').slice(0,20);
    master=await connect('master');
    await master.request().query('CREATE DATABASE ['+database+']');
    pool=await connect(database);
    sql.Request.prototype.query=async function(statement,...args){
      try{return await originalQuery.call(this,statement,...args);}
      catch(error){
        const diagnostics=[...(error.precedingErrors||[]),error.originalError?.info,error].filter(Boolean).map(e=>String(e.number??e.info?.number??'')+': '+String(e.message??e.info?.message??'')).join('\n');
        error.stack+='\nSQL R4 diagnostics:\n'+diagnostics+'\nSQL R4: '+String(statement).slice(0,3200);throw error;
      }
    };
    await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
    await query(fs.readFileSync(path.join(__dirname,'../fixtures/tasksReplacementPhase1.sql'),'utf8'));
    await query("INSERT dbo.Users(Id,RoleId,IsActive,ForcePasswordReset,IsFirstLogin,FirstName,LastName) VALUES('colleague','worker-role',1,0,0,N'Peer',N'Executor');");
    await query("INSERT dbo.UserSellers(UserId,SellerId) VALUES('colleague','s1');");
    for(const migration of migrations){ await migration.up(pool,sql);await migration.up(pool,sql); }
    await query('CREATE TABLE dbo.SchemaMigrations(Id varchar(50) PRIMARY KEY,Name nvarchar(200) NOT NULL,AppliedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate())');
    for(const name of names){await query('INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)',
      {id:name.slice(0,3),name:name+'.js'});}
    const deps={sql,getPool:async()=>pool,resolveAccessProfile,security,explicitSeller,scanEvidence:async()=>scanAllowed,scannerConfigured:()=>true};
    creation=makeCreation(deps);taskDetails=makeTaskDetails(deps);svc=r4.makeManagementR4(deps);studio=makeCore(deps);calendars=calendarService.makeBusinessCalendars(deps);
  });
  afterAll(async()=>{
    sql.Request.prototype.query=originalQuery;
    for(const [name,val] of Object.entries(originalFlags)){if(val===undefined)delete process.env[name];else process.env[name]=val;}
    await pool?.close();
    if(master){ await master.request().query('ALTER DATABASE ['+database+'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ['+database+']'); await master.close(); }
  });
  test('production flag exposes R4 without enabling R2 staging runtime',async()=>{
    expect(r4.enabled()).toBe(true);
    expect(require('../../services/tasks/coreService').enabled()).toBe(false);
    expect((await svc.status({actorId:'admin'})).enabled).toBe(true);
    expect(await rows('SELECT Name FROM dbo.SchemaMigrations WHERE Name=\'123_tasks_r4_management.js\'')).toHaveLength(1);
  });
  test('only DLY-009 version with fully explicit policy can publish',async()=>{
    const draft=await studio.createDraft({actorId:'admin',requestId:'r4-draft',expectedRevision:0,definition:definition()});
    version=draft;
    expect(draft.readiness.policyComplete).toBe(true);
    const no=await studio.createDraft({actorId:'admin',requestId:'r4-incomplete',expectedRevision:0,
      definition:{schemaVersion:1,profileKey:'TOP_ASIN_MONITORING',name:'No autopublish',priority:'P1',policy:{}}});
    await expect(svc.publish({actorId:'admin',templateId:no.templateId,versionId:no.id,requestId:'r4-no',expectedRevision:0}))
      .rejects.toMatchObject({status:404});
    const published=await svc.publish({actorId:'admin',templateId:draft.templateId,versionId:draft.id,
      requestId:'r4-publish',expectedRevision:0});
    expect(published.status).toBe('PUBLISHED');
    const replay=await svc.publish({actorId:'admin',templateId:draft.templateId,versionId:draft.id,
      requestId:'r4-publish',expectedRevision:0});
    expect(replay.replayed).toBe(true);
  });
  test('manual assignment pins current seller, version, reviewer and immutable management brief',async()=>{
    const data={actorId:'admin',requestId:'r4-assignment',expectedRevision:0,versionId:version.id,
      assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],
      dueAtUtc:new Date(Date.now()+86400000).toISOString(),category:'GENERAL',
      objective:'Confirm project inventory status for a specific seller',
      successCriteria:'Supply the requested status document for the selected seller',
      deliverableKind:'TEXT',deliverableLabel:'Inventory status summary',minimumEvidence:1};
    const out=await svc.assign(data);
    expect(out.status).toBe('ASSIGNED');taskId=out.id;revision=out.revision;
    expect((await svc.assign(data)).replayed).toBe(true);
    const one=await svc.detail({actorId:'worker',taskId});
    expect(one.task.status).toBe('ASSIGNED');
    expect(one.sellers.map(s=>s.id)).toEqual(['s1']);
    expect(one.task.businessOutcome).toBe('NOT_VERIFIED');
    await expect(svc.assign({...data,requestId:'r4-wrong-review',reviewerId:'worker'}))
      .rejects.toHaveProperty('status',400);
  });
  test('database rejects a direct canonical task insert without an authorized R4 transaction grant', async()=>{
    await expect(query(`
      INSERT dbo.PemsTaskInstances(Id,InstanceCode,TemplateId,Status,ReviewStatus,AssignedTo,ReviewerId,
        ReplacementVersionId,ReplacementOccurrenceUtc,ReplacementOriginalAssigneeId,ViewDefinitionSnapshot)
      VALUES('forged','TASK-forged',@template,'DRAFT','NOT_REVIEWED','worker','reviewer',
        @version,SYSUTCDATETIME(),'worker','{"r4Renderer":"MANAGEMENT_REQUEST_V1"}');`,
      {template:version.templateId,version:version.id}))
      .rejects.toThrow();
    expect((await rows("SELECT Id FROM dbo.PemsTaskInstances WHERE Id='forged'"))).toHaveLength(0);
  });
  test('current access revocation prevents a future command without erasing the assigned task',async()=>{
    await query("UPDATE dbo.Users SET IsActive=0 WHERE Id='worker'");
    try{
      await expect(svc.command(cmd('ACCEPT',revision))).rejects.toHaveProperty('status',403);
      expect((await rows('SELECT Id FROM dbo.PemsTaskInstances WHERE Id=@id',{id:taskId}))).toHaveLength(1);
    }finally{await query("UPDATE dbo.Users SET IsActive=1 WHERE Id='worker'");}
  });
  test('employee accepts, starts and records deliverable and evidence before sealed submission',async()=>{
    let result=await svc.command(cmd('ACCEPT',revision));
    revision=result.revision;expect(result.status).toBe('ACCEPTED');
    result=await svc.command(cmd('START',revision));revision=result.revision;
    const output={value:'Seller inventory status and report recorded for approval.'};
    const competing = await Promise.allSettled([
      svc.command(cmd('SAVE',revision,{output})),
      svc.command(cmd('SAVE',revision,{output:{value:'Competing stale result'}})),
    ]);
    expect(competing.filter(x=>x.status==='fulfilled')).toHaveLength(1);
    expect(competing.filter(x=>x.status==='rejected')).toHaveLength(1);
    revision=competing.find(x=>x.status==='fulfilled').value.revision;
    // The winning draft is the only eligible sealed output, even if another
    // writer submitted a different draft against the same earlier revision.
    const chosen=await svc.detail({actorId:'worker',taskId});
    expect(chosen.task.output).toBeTruthy();

    await expect(svc.command(cmd('SUBMIT',revision))).rejects.toHaveProperty('status',400);
    const pdf=Buffer.from('%PDF-1.7\n1 0 obj\n<</Type/Catalog>>\nendobj\n%%EOF');
    result=await svc.addEvidence({actorId:'worker',taskId,expectedRevision:revision,requestId:'r4-upload',
      file:{name:'evidence.pdf',mime:'application/pdf',base64:pdf.toString('base64')}});
    revision=result.revision;
    result=await svc.command(cmd('SUBMIT',revision));
    revision=result.revision;expect(result.status).toBe('SUBMITTED');
    const details=await svc.detail({actorId:'reviewer',taskId});
    submission=details.submissions[0].id;
    // Legacy-only evidence still seals an empty shared-file snapshot.
    const seals=await rows('SELECT FileIdsJson FROM dbo.PemsTaskEvidenceSeals WHERE TaskInstanceId=@id AND TaskRevision=@rev',{id:taskId,rev:revision});
    expect(seals).toEqual([{FileIdsJson:'[]'}]);
    expect(details.submissions).toHaveLength(1);
    expect(details.evidence).toHaveLength(1);
    expect((await svc.evidence({actorId:'reviewer',taskId,evidenceId:details.evidence[0].id})).bytes).toEqual(pdf);
    await expect(svc.review({actorId:'worker',taskId,expectedRevision:revision,
      requestId:'r4-self-review',submissionId:submission,decision:'APPROVE'})).rejects.toHaveProperty('status',403);
  });
  test('independent reviewer authorization is revoked immediately rather than reused from a stale session',async()=>{
    await query("UPDATE dbo.Users SET IsActive=0 WHERE Id='reviewer'");
    try{
      await expect(svc.review({actorId:'reviewer',taskId,requestId:'r4-denied',
        expectedRevision:revision,submissionId:submission,decision:'APPROVE'}))
        .rejects.toHaveProperty('status',403);
    } finally {await query("UPDATE dbo.Users SET IsActive=1 WHERE Id='reviewer'");}
  });
  test('independent reviewer returns work; resubmission preserves earlier sealed history',async()=>{
    let result=await svc.review({actorId:'reviewer',taskId,requestId:'r4-review-rework',
      expectedRevision:revision,submissionId:submission,decision:'REWORK',feedback:'Include the corrected inventory status report.'});
    revision=result.revision;expect(result.status).toBe('REWORK');
    result=await svc.command(cmd('RESTART_REWORK',revision));revision=result.revision;
    result=await svc.command(cmd('SAVE',revision,{output:{value:'Corrected inventory status and evidence for independent review'}}));revision=result.revision;
    // Evidence must be newer than rework; the previous sealed attachment alone is not sufficient.
    await expect(svc.command(cmd('SUBMIT',revision))).rejects.toHaveProperty('status',400);
    const pdf=Buffer.from('%PDF-1.7\n1 0 obj\n<</Type/Catalog>>\nendobj\n%%EOF');
    result=await svc.addEvidence({actorId:'worker',taskId,expectedRevision:revision,requestId:'r4-rework-upload',
      file:{name:'correction.pdf',mime:'application/pdf',base64:pdf.toString('base64')}});
    revision=result.revision;
    result=await svc.command(cmd('SUBMIT',revision));revision=result.revision;
    const details=await svc.detail({actorId:'reviewer',taskId});
    expect(details.submissions).toHaveLength(2);
    expect(details.reviews).toHaveLength(1);
    expect(details.submissions[1].id).toBe(submission);
    submission=details.submissions[0].id;
    result=await svc.review({actorId:'reviewer',taskId,requestId:'r4-review-approve',
      expectedRevision:revision,submissionId:submission,decision:'APPROVE'});
    expect(result.status).toBe('APPROVED');
    expect((await svc.detail({actorId:'worker',taskId})).task.businessOutcome).toBe('NOT_VERIFIED');
    await expect(svc.review({actorId:'reviewer',taskId,requestId:'r4-stale',
      expectedRevision:revision,submissionId:submission,decision:'APPROVE'})).rejects.toHaveProperty('status',409);
  });

  test('R22 guided work enforces current RBAC, typed results, dependency gates, rework and independent review in SQL',async()=>{
    const d=definition();d.name='Guided daily checks';d.activityExecution='GUIDED_V1';
    d.activities=[{key:'first',title:'Check result',instructions:'Record the observed result.',required:true,outputKind:'BOOLEAN',dependsOn:[]},
      {key:'deliverable',title:'Record quantity',instructions:'Record observed quantity.',required:true,outputKind:'DECIMAL',dependsOn:['first']}];
    const v=await studio.createDraft({actorId:'admin',requestId:'r22-draft',expectedRevision:0,definition:d});
    await svc.publish({actorId:'admin',templateId:v.templateId,versionId:v.id,requestId:'r22-publish',expectedRevision:0});
    const assigned=await svc.assign({actorId:'admin',requestId:'r22-assign',expectedRevision:0,versionId:v.id,
      assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:new Date(Date.now()+86400000).toISOString(),
      category:'GENERAL',objective:'Complete daily operations checks',successCriteria:'Record actual check results and submit for review',
      deliverableKind:'TEXT',deliverableLabel:'Summary of checks',minimumEvidence:0});
    const id=assigned.id;let rev=assigned.revision;
    const command=(action,extra={})=>svc.command({actorId:'worker',taskId:id,requestId:crypto.randomUUID().slice(0,30),expectedRevision:rev,action,...extra});
    const save=(activityKey,result,expectedRevision=0,extra={})=>taskDetails.saveActivity({actorId:'worker',taskId:id,requestId:crypto.randomUUID().slice(0,30),expectedRevision,taskRevision:rev,activityKey,status:'DONE',note:'Recorded actual check result.',result,...extra});
    rev=(await command('ACCEPT')).revision;rev=(await command('START')).revision;
    for(const actorId of ['colleague','reviewer']){
      await expect(taskDetails.detail({actorId,taskId:id})).rejects.toHaveProperty('status',403);
      await expect(svc.detail({actorId,taskId:id})).rejects.toHaveProperty('status',403);
      await expect(svc.evidence({actorId,taskId:id,evidenceId:'unknown'})).rejects.toHaveProperty('status',403);
      await expect(save('first',false,0,{actorId})).rejects.toHaveProperty('status',403);
    }
    await expect(taskDetails.detail({actorId:'reviewer',taskId:id,mode:'review'})).rejects.toHaveProperty('status',403);
    await expect(taskDetails.detail({actorId:'colleague',taskId:id,mode:'management'})).rejects.toHaveProperty('status',403);
    await expect(command('SUBMIT',{output:{value:'Daily summary'}})).rejects.toHaveProperty('status',409);
    await expect(save('deliverable',0)).rejects.toHaveProperty('status',409);
    await expect(save('first','false')).rejects.toHaveProperty('status',400);
    const first=await save('first',false);expect(first.result).toBe(false);
    await expect(save('first',true,0)).rejects.toHaveProperty('status',409);
    const old=apiPermissions.worker;apiPermissions.worker=['tasks_view'];
    try{await expect(save('deliverable',0)).rejects.toHaveProperty('status',403);}
    finally{apiPermissions.worker=old;}
    const second=await save('deliverable',0);expect(second.result).toBe(0);
    const detail=await taskDetails.detail({actorId:'worker',taskId:id});
    expect(detail.activityProgress.ready).toBe(true);
    expect(detail.activities.map(a=>a.update.result)).toEqual([false,0]);
    await expect(query("UPDATE dbo.PemsTaskActivityUpdates SET Note='forged' WHERE TaskInstanceId=@id",{id})).rejects.toThrow();
    rev=(await command('SUBMIT',{output:{value:'Daily summary'}})).revision;
    expect((await taskDetails.detail({actorId:'reviewer',taskId:id,mode:'review'})).activityProgress.ready).toBe(true);
    let submitted=(await svc.detail({actorId:'reviewer',taskId:id})).submissions[0];
    await expect(svc.review({actorId:'worker',taskId:id,requestId:'r22-self-review',expectedRevision:rev,submissionId:submitted.id,decision:'APPROVE'})).rejects.toHaveProperty('status',403);
    rev=(await svc.review({actorId:'reviewer',taskId:id,requestId:'r22-rework',expectedRevision:rev,submissionId:submitted.id,decision:'REWORK',feedback:'Repeat the actual checks.'})).revision;
    rev=(await command('RESTART_REWORK')).revision;
    expect((await taskDetails.detail({actorId:'worker',taskId:id})).activityProgress.ready).toBe(false);
    await expect(svc.detail({actorId:'reviewer',taskId:id})).rejects.toHaveProperty('status',403);
    await expect(command('SUBMIT',{output:{value:'Daily summary'}})).rejects.toHaveProperty('status',409);
    await save('first',true,1);await save('deliverable',1,1);
    rev=(await command('SUBMIT',{output:{value:'Corrected daily summary'}})).revision;
    submitted=(await svc.detail({actorId:'reviewer',taskId:id})).submissions[0];
    const approved=await svc.review({actorId:'reviewer',taskId:id,requestId:'r22-approve',expectedRevision:rev,submissionId:submitted.id,decision:'APPROVE'});
    expect(approved.status).toBe('APPROVED');
    expect((await svc.detail({actorId:'worker',taskId:id})).task.businessOutcome).toBe('NOT_VERIFIED');
  });
  test('versioned calendars are idempotent, immutable, reversible only by a new revision and available to approved managers',async()=>{
    const definition={name:'Approved Operations Calendar',timeZone:'Asia/Kolkata',
      workingDays:[1,2,3,4,5],startLocal:'09:00',endLocal:'18:00',closedDates:['2026-12-03']};
    const body={actorId:'admin',requestId:'r4-calendar-create',expectedRevision:0,definition};
    const created=await calendars.create(body);
    expect(created.revision).toBe(1);
    expect((await calendars.create(body)).replayed).toBe(true);
    expect((await calendars.get({actorId:'admin',calendarId:created.id})).definition).toEqual(definition);
    const first=await calendars.preview({actorId:'admin',calendarId:created.id,
      policy:{frequency:'DAILY',timeZone:'Asia/Kolkata',calendarId:created.id,
        localTime:'10:00',missedRun:'SKIP'},
      startDate:'2026-12-02',days:5,groupKey:'seller-s1',now:'2026-12-03T07:00:00.000Z'});
    expect(first.occurrences.map(slot=>slot.disposition)).toEqual(['MISSED','DEFERRED','UPCOMING','DEFERRED','DEFERRED']);
    expect(first.occurrences[0].occurrenceKey).toBe('schedule:2026-12-02');
    const updated={...definition,closedDates:['2026-12-04']};
    const changed=await calendars.revise({actorId:'admin',calendarId:created.id,
      requestId:'r4-calendar-revise',expectedRevision:1,definition:updated});
    expect(changed.revision).toBe(2);
    expect((await calendars.versions({actorId:'admin',calendarId:created.id})).versions).toHaveLength(2);
    await expect(calendars.revise({actorId:'admin',calendarId:created.id,
      requestId:'r4-stale-calendar',expectedRevision:1,definition:updated})).rejects.toHaveProperty('status',409);
    await expect(query('DELETE FROM dbo.PemsTaskCalendarVersions WHERE CalendarId=@id',{id:created.id})).rejects.toThrow();
    await expect(calendars.list({actorId:'worker'})).rejects.toHaveProperty('status',403);
  });

  test('R23 central admission resolves exact seller owners and supervisors, saves custom work atomically and prevents reuse',async()=>{
    const calendar=await calendars.create({actorId:'admin',requestId:'r23-calendar',expectedRevision:0,definition:{name:'Custom work calendar',timeZone:'Asia/Kolkata',workingDays:[1,2,3,4,5],startLocal:'09:00',endLocal:'18:00',closedDates:[]}});
    const routes=await creation.routing({actorId:'admin',sellerIds:['s1','s2']});
    expect(routes.routes.map(r=>[r.assigneeId,r.reviewerId])).toEqual([['worker','reviewer']]);
    // Directory ownership cannot be inferred from a broader fixture role grant.
    await query("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2'");
    try{expect((await creation.routing({actorId:'admin',sellerIds:['s1','s2']})).routes).toEqual([]);}
    finally{await query("INSERT dbo.UserSellers(UserId,SellerId) VALUES('worker','s2')");}
    await expect(creation.routing({actorId:'worker',sellerIds:['s1']})).rejects.toHaveProperty('status',403);
    await expect(creation.routing({actorId:'admin',sellerIds:['paused']})).rejects.toHaveProperty('status',403);
    const custom={name:'Custom seller daily check',description:'Perform the required seller checks.',priority:'P2',criteria:'Record all required checks and supporting proof.',calendarId:calendar.id,workingMinutes:60,minimumEvidence:0,deliverableKind:'TEXT',deliverableLabel:'Work summary',activities:[{title:'Inventory result',instructions:'Record the result of the inventory check.',outputKind:'BOOLEAN',required:true}]};
    const body={actorId:'admin',requestId:'r23-custom',expectedRevision:0,mode:'CUSTOM',sellerIds:['s1'],assigneeId:'worker',reviewerId:'reviewer',dueAtUtc:new Date(Date.now()+86400000).toISOString(),custom};
    await expect(creation.create({...body,actorId:'worker'})).rejects.toHaveProperty('status',403);
    await expect(creation.create({...body,assigneeId:'colleague'})).rejects.toHaveProperty('status',403);
    await expect(creation.create({...body,reviewerId:'admin'})).rejects.toHaveProperty('status',403);
    await query("DELETE dbo.UserSupervisors WHERE UserId='worker' AND SupervisorId='reviewer'");
    try{
      expect((await creation.routing({actorId:'admin',sellerIds:['s1']})).routes).toEqual([]);
      await expect(creation.create(body)).rejects.toHaveProperty('status',403);
      await expect(svc.assign({actorId:'admin',requestId:'r23-direct-bypass',expectedRevision:0,versionId:version.id,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:body.dueAtUtc,category:'GENERAL',objective:'Verify seller inventory status',successCriteria:'Record the actual observed result',deliverableKind:'TEXT',deliverableLabel:'Work summary'})).rejects.toHaveProperty('status',409);
    }finally{await query("INSERT dbo.UserSupervisors VALUES('worker','reviewer')");}
    const created=await creation.create(body);
    expect(created).toMatchObject({status:'ASSIGNED',assigneeId:'worker',reviewerId:'reviewer'});
    expect((await creation.create(body)).id).toBe(created.id);
    const detail=await taskDetails.detail({actorId:'worker',taskId:created.id});
    expect(detail.task.title).toBe(custom.name);expect(detail.activityExecution).toBe('GUIDED_V1');expect(detail.activities[0].outputKind).toBe('BOOLEAN');
    await expect(taskDetails.detail({actorId:'colleague',taskId:created.id})).rejects.toHaveProperty('status',403);
    expect((await creation.list({actorId:'admin'})).templates.some(v=>v.id===created.versionId)).toBe(false);
    await expect(svc.assign({actorId:'admin',requestId:'r23-reuse',expectedRevision:0,versionId:created.versionId,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:body.dueAtUtc,category:'GENERAL',objective:'Verify seller inventory status',successCriteria:'Record the actual observed result',deliverableKind:'TEXT',deliverableLabel:'Work summary'})).rejects.toHaveProperty('status',409);
    const templateInput={actorId:'admin',requestId:'r23-template',expectedRevision:0,mode:'TEMPLATE',versionId:version.id,sellerIds:['s1'],assigneeId:'worker',reviewerId:'reviewer',dueAtUtc:body.dueAtUtc,extras:{category:'GENERAL',objective:'Verify seller inventory status',successCriteria:'Record the actual observed result',deliverableKind:'TEXT',deliverableLabel:'Work summary',minimumEvidence:0}};
    const fromTemplate=await creation.create(templateInput);expect(fromTemplate.versionId).toBe(version.id);
    expect((await creation.create(templateInput)).id).toBe(fromTemplate.id);
    expect((await svc.detail({actorId:'worker',taskId:fromTemplate.id})).task.reviewerId).toBe('reviewer');
    await expect(creation.create({...templateInput,requestId:'r23-forged',extras:{...templateInput.extras,actorId:'admin'}})).rejects.toHaveProperty('status',400);
  });
  test('accountable handoffs route to scoped colleagues, block premature submission and emit immutable transition events',async()=>{
    const data={actorId:'admin',requestId:'r4-handoff-task',expectedRevision:0,versionId:version.id,
      assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],
      dueAtUtc:new Date(Date.now()+86400000).toISOString(),category:'GENERAL',
      objective:'Confirm supplier delivery evidence with an eligible teammate',
      successCriteria:'Document the actual supplier delivery confirmation in writing',
      deliverableKind:'TEXT',deliverableLabel:'Verified delivery summary',minimumEvidence:0};
    const assigned=await svc.assign(data),id=assigned.id;
    let rev=assigned.revision;
    rev=(await svc.command({actorId:'worker',taskId:id,requestId:'r4-handoff-accept',expectedRevision:rev,action:'ACCEPT'})).revision;
    rev=(await svc.command({actorId:'worker',taskId:id,requestId:'r4-handoff-start',expectedRevision:rev,action:'START'})).revision;
    rev=(await svc.command({actorId:'worker',taskId:id,requestId:'r4-handoff-save',expectedRevision:rev,action:'SAVE',
      output:{value:'Delivery status will be confirmed by the named recipient'}})).revision;
    const handoff={taskId:id,itemId:null,requestedAction:'Confirm the supplier delivery date',
      recipient:{kind:'INTERNAL',userId:'colleague'},ownerId:'worker',
      dueAtUtc:new Date(Date.now()+43200000).toISOString(),
      nextAction:'Send the confirmed date to the assigned employee',
      reason:'A separate teammate owns the supplier confirmation'};
    await expect(svc.requestHandoff({actorId:'worker',requestId:'r4-handoff-past',expectedRevision:0,
      handoff:{...handoff,dueAtUtc:'2020-01-01T09:00:00.000Z'}}))
      .rejects.toHaveProperty('status',400);
    const req={actorId:'worker',requestId:'r4-handoff-request',expectedRevision:0,handoff};
    const created=await svc.requestHandoff(req);
    expect(created.state).toBe('REQUESTED');
    expect((await svc.requestHandoff(req)).replayed).toBe(true);
    expect((await svc.listHandoffs({actorId:'colleague',taskId:id})).handoffs).toHaveLength(1);
    expect((await svc.handoffInbox({actorId:'colleague'})).items.some(row=>row.handoffId===created.id)).toBe(true);
    expect((await svc.eligibleHandoffPeople({actorId:'worker',taskId:id})).people.some(p=>p.id==='colleague')).toBe(true);
    await expect(svc.command({actorId:'worker',taskId:id,requestId:'r4-handoff-blocked-submit',
      expectedRevision:created.taskRevision,action:'SUBMIT'})).rejects.toHaveProperty('status',409);
    await query("UPDATE dbo.Users SET IsActive=0 WHERE Id='colleague'");
    try{
      await expect(svc.transitionHandoff({actorId:'colleague',handoffId:created.id,
        requestId:'r4-revoked-handoff',expectedRevision:0,toState:'ACCEPTED'})).rejects.toHaveProperty('status',403);
    }finally{await query("UPDATE dbo.Users SET IsActive=1 WHERE Id='colleague'");}
    const accepted=await svc.transitionHandoff({actorId:'colleague',handoffId:created.id,
      requestId:'r4-handoff-accepted',expectedRevision:0,toState:'ACCEPTED'});
    expect(accepted.taskRevision).toBe(created.taskRevision+1);
    const completed=await svc.transitionHandoff({actorId:'colleague',handoffId:created.id,
      requestId:'r4-handoff-completed',expectedRevision:1,toState:'COMPLETED',
      result:'Confirmed delivery for the selected seller.'});
    expect(completed.state).toBe('COMPLETED');
    await expect(svc.transitionHandoff({actorId:'worker',handoffId:created.id,
      requestId:'r4-bad-owner',expectedRevision:2,toState:'RETURNED',
      reason:'Changed later',nextAction:'Follow up tomorrow',dueAtUtc:new Date(Date.now()+86400000).toISOString()}))
      .rejects.toHaveProperty('status',403);
    const submitted=await svc.command({actorId:'worker',taskId:id,requestId:'r4-handoff-submitted',
      expectedRevision:completed.taskRevision,action:'SUBMIT'});
    expect(submitted.status).toBe('SUBMITTED');
    const history=await rows('SELECT EventType,Revision FROM dbo.PemsTaskHandoffEvents WHERE HandoffId=@id ORDER BY Revision',{id:created.id});
    expect(history.map(x=>x.EventType)).toEqual(['HANDOFF_REQUESTED','HANDOFF_ACCEPTED','HANDOFF_COMPLETED']);
    expect((await svc.detail({actorId:'worker',taskId:id})).task.revision).toBe(submitted.revision);
  });

  test('R18 approved recurring schedule admits a real specialist task exactly once, with current authorization and immutable history',async()=>{
    const calendar=await calendars.create({actorId:'admin',requestId:'r18-calendar',expectedRevision:0,definition:{name:'Recurring operations fixture',timeZone:'Asia/Kolkata',workingDays:[1,2,3,4,5,6,7],startLocal:'09:00',endLocal:'18:00',closedDates:[]}});
    const draft=definition();draft.name='Scheduled management deliverable';draft.policy.schedule.calendarId=calendar.id;
    const v=await studio.createDraft({actorId:'admin',requestId:'r18-draft',expectedRevision:0,definition:draft});
    await svc.publish({actorId:'admin',templateId:v.templateId,versionId:v.id,requestId:'r18-publish',expectedRevision:0});
    const tomorrow=new Date(Date.now()+86400000),startDate=localDate(tomorrow,'Asia/Kolkata');
    const endDate=new Date(Date.parse(startDate+'T00:00:00Z')+3*86400000).toISOString().slice(0,10);
    let clock=new Date();
    const schedule=makeSchedules({sql,getPool:async()=>pool,resolveAccessProfile,security,explicitSeller,clock:()=>clock,isEnabled:()=>true});
    const input={versionId:v.id,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],calendarId:calendar.id,calendarRevision:1,frequency:'DAILY',localTime:'10:00',weekdays:null,monthDay:null,missedRun:'SKIP',startDate,endDate,graceMinutes:30,reason:'Approved recurring management work',extras:{category:'GENERAL',objective:'Inspect the seller inventory and record evidence',successCriteria:'Produce an accountable status note for the selected seller',deliverableKind:'TEXT',deliverableLabel:'Inventory status note',minimumEvidence:0}};
    await expect(schedule.preview({actorId:'worker',input})).rejects.toHaveProperty('status',403);
    const preview=await schedule.preview({actorId:'admin',input});
    expect(preview.slots).toHaveLength(4);
    expect(preview.slots.every(s=>s.state==='PENDING')).toBe(true);
    expect(preview.slots[0].dueAtUtc).toBe(resolveLocal(startDate,'11:00','Asia/Kolkata'));
    const create={actorId:'admin',requestId:'r18-plan',expectedRevision:0,input,previewHash:preview.previewHash};
    await expect(schedule.create({...create,previewHash:'0'.repeat(64)})).rejects.toHaveProperty('status',409);
    const p=await schedule.create(create);
    expect((await schedule.create(create)).replayed).toBe(true);
    await expect(schedule.create({...create,requestId:'r18-overlap'})).rejects.toHaveProperty('status',409);
    expect((await schedule.runOnce()).processed).toBe(false);
    clock=new Date(preview.slots[0].atUtc);
    const pair=await Promise.all([schedule.runOnce(),schedule.runOnce()]);
    expect(pair.filter(r=>r.state==='LINKED')).toHaveLength(1);
    const linked=(await schedule.detail({actorId:'admin',planId:p.id})).slots[0];
    expect(linked.state).toBe('LINKED');
    const task=await svc.detail({actorId:'worker',taskId:linked.taskId});
    expect(task.task.reviewerId).toBe('reviewer');
    const evidence=await rows("SELECT o.OccurrenceKey,o.GroupKey,o.VersionId,o.TaskInstanceId,o.ScheduledAtUtc FROM dbo.PemsTaskOccurrenceIdentities o WHERE o.TemplateId=@tid AND o.OccurrenceKey=@key",{tid:v.templateId,key:'schedule:'+startDate});
    expect(evidence).toHaveLength(1);expect(evidence[0].TaskInstanceId).toBe(linked.taskId);
    expect(evidence[0].GroupKey).toBe('worker');expect(evidence[0].VersionId).toBe(v.id);
    expect(new Date(evidence[0].ScheduledAtUtc).toISOString()).toBe(preview.slots[0].atUtc);
    // External callers cannot reuse the reserved scheduler command identity.
    await expect(svc.assign({actorId:'admin',versionId:v.id,requestId:preview.slots[0].requestId,expectedRevision:0,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:preview.slots[0].dueAtUtc,...input.extras})).rejects.toHaveProperty('status',400);
    clock=new Date(Date.parse(preview.slots[1].atUtc)+31*60000);
    expect((await schedule.runOnce()).state).toBe('MISSED');
    clock=new Date(preview.slots[2].atUtc);
    await query("DELETE dbo.UserSupervisors WHERE UserId='worker' AND SupervisorId='reviewer'");
    try{expect((await schedule.runOnce()).state).toBe('BLOCKED');}
    finally{await query("INSERT dbo.UserSupervisors VALUES('worker','reviewer')");}
    const stop={actorId:'admin',planId:p.id,requestId:'r18-stop',expectedRevision:0,reason:'Stop future work without changing history'};
    expect((await schedule.stop(stop)).state).toBe('STOPPED');
    expect((await schedule.stop(stop)).replayed).toBe(true);
    const history=await schedule.detail({actorId:'admin',planId:p.id});
    expect(history.slots.map(s=>s.state)).toEqual(['LINKED','MISSED','BLOCKED','DEFERRED']);
    expect(history.slots[0].taskId).toBe(linked.taskId);
    await expect(query("DELETE dbo.PemsR18ScheduleSlots WHERE PlanId=@id",{id:p.id})).rejects.toThrow();
    await expect(query("UPDATE dbo.PemsR18SchedulePlans SET ConfigHash=REPLICATE('0',64) WHERE Id=@id",{id:p.id})).rejects.toThrow();
  });
  test('R37 named automation shares the canonical schedule writer and defers overlapping open work',async()=>{
    const cal=await calendars.create({actorId:'admin',requestId:'r37-cal',expectedRevision:0,definition:{name:'Rule automation calendar',timeZone:'Asia/Kolkata',workingDays:[1,2,3,4,5,6,7],startLocal:'09:00',endLocal:'18:00',closedDates:[]}});
    const d=definition();d.name='Rule generated management work';d.policy.schedule.calendarId=cal.id;
    const v=await studio.createDraft({actorId:'admin',requestId:'r37-draft',expectedRevision:0,definition:d});
    await svc.publish({actorId:'admin',templateId:v.templateId,versionId:v.id,requestId:'r37-publish',expectedRevision:0});
    let clock=new Date();
    const schedule=makeSchedules({sql,getPool:async()=>pool,resolveAccessProfile,security,explicitSeller,clock:()=>clock,isEnabled:()=>true});
    const startDate=localDate(new Date(Date.now()+10*86400000),'Asia/Kolkata');
    const endDate=new Date(Date.parse(startDate+'T00:00:00Z')+86400000).toISOString().slice(0,10);
    const input={versionId:v.id,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],calendarId:cal.id,calendarRevision:1,frequency:'DAILY',localTime:'10:00',weekdays:null,monthDay:null,missedRun:'SKIP',startDate,endDate,graceMinutes:30,reason:'Approved automatic rule test',taskRule:{name:'Daily management follow-up',trigger:'NO_OPEN_TASK'},extras:{category:'GENERAL',objective:'Inspect the seller inventory and record evidence',successCriteria:'Produce an accountable status note for the selected seller',deliverableKind:'TEXT',deliverableLabel:'Inventory status note',minimumEvidence:0}};
    const old=apiPermissions.admin;
    apiPermissions.admin=['tasks_view','tasks_manage'];
    try{await expect(schedule.preview({actorId:'admin',input})).rejects.toHaveProperty('status',403);}
    finally{apiPermissions.admin=old;}
    const preview=await schedule.preview({actorId:'admin',input});
    const body={actorId:'admin',requestId:'r37-plan',expectedRevision:0,input,previewHash:preview.previewHash};
    const p=await schedule.create(body);
    expect((await schedule.create(body)).replayed).toBe(true);
    const list=await schedule.list({actorId:'admin',limit:100});
    expect(list.plans.find(x=>x.id===p.id)).toMatchObject({ruleName:'Daily management follow-up',ruleTrigger:'NO_OPEN_TASK'});
    const ordinary={...input};delete ordinary.taskRule;
    await expect(schedule.preview({actorId:'admin',input:ordinary})).rejects.toHaveProperty('status',409);
    // A prior open management assignment for s1 from the R18 fixture is
    // deliberately still present. Suppression is not an approval or recovery.
    const open=await rows("SELECT TOP(1) t.Id FROM dbo.PemsTaskInstances t JOIN dbo.PemsTaskBrands b ON b.TaskInstanceId=t.Id JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId WHERE b.SellerId='s1' AND v.ProfileKey='MANAGEMENT_REQUEST' AND t.Status IN('ASSIGNED','ACCEPTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW','REWORK','REJECTED')");
    expect(open).toHaveLength(1);
    clock=new Date(preview.slots[0].atUtc);
    expect(await schedule.runOnce()).toMatchObject({state:'DEFERRED',reason:'OPEN_WORK_ALREADY_ASSIGNED',taskId:null});
    clock=new Date(preview.slots[1].atUtc);
    apiPermissions.admin=['tasks_view','tasks_manage','rules_view'];
    try{expect(await schedule.runOnce()).toMatchObject({state:'BLOCKED',taskId:null});}
    finally{apiPermissions.admin=old;}
    const history=await schedule.detail({actorId:'admin',planId:p.id});
    expect(history.config.taskRule).toEqual(input.taskRule);
    expect(history.slots.map(x=>x.state)).toEqual(['DEFERRED','BLOCKED']);
    await schedule.stop({actorId:'admin',planId:p.id,requestId:'r37-stop',expectedRevision:0,reason:'Finish rule regression'});
  });
  test('R24 uploads, sealed proof, supervisor-only downloads and rework are transaction scoped',async()=>{
    const d=definition();d.name='R24 private evidence fixture';d.activityExecution='GUIDED_V1';
    d.policy.evidence={requiredKinds:['FILE'],minimumCount:1,sharedFileMinimum:1};
    const v=await studio.createDraft({actorId:'admin',requestId:'r24-draft',expectedRevision:0,definition:d});
    await svc.publish({actorId:'admin',templateId:v.templateId,versionId:v.id,requestId:'r24-publish',expectedRevision:0});
    const assigned=await svc.assign({actorId:'admin',requestId:'r24-assign',expectedRevision:0,versionId:v.id,
      assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:new Date(Date.now()+86400000).toISOString(),
      category:'GENERAL',objective:'Review seller report and attach evidence',successCriteria:'Attach scanned evidence and record the actual result',
      deliverableKind:'TEXT',deliverableLabel:'Work summary',minimumEvidence:1});
    const id=assigned.id;let rev=assigned.revision;
    const command=(action,extra={})=>svc.command({actorId:'worker',taskId:id,requestId:crypto.randomUUID().slice(0,30),expectedRevision:rev,action,...extra});
    const activity=expectedRevision=>taskDetails.saveActivity({actorId:'worker',taskId:id,requestId:crypto.randomUUID().slice(0,30),expectedRevision,taskRevision:rev,activityKey:'deliverable',status:'DONE',note:'Checked the actual file.',result:'Report checked'});
    const upload=(requestId,file,extra={})=>taskDetails.uploadEvidence({actorId:'worker',taskId:id,requestId,expectedRevision:rev,activityKey:'deliverable',file,...extra});
    const file={name:'seller-report.csv',mime:'text/csv',bytes:Buffer.from('asin,orders\nTEST,42\n')};
    rev=(await command('ACCEPT')).revision;rev=(await command('START')).revision;
    await activity(0);
    await expect(command('SUBMIT',{output:{value:'Work summary'}})).rejects.toHaveProperty('status',400);
    await expect(taskDetails.listEvidence({actorId:'colleague',taskId:id})).rejects.toHaveProperty('status',403);
    await expect(taskDetails.listEvidence({actorId:'reviewer',taskId:id,mode:'review'})).rejects.toHaveProperty('status',403);
    await expect(upload('r24-foreign',file,{actorId:'colleague'})).rejects.toHaveProperty('status',403);
    await expect(upload('r24-bad-activity',file,{activityKey:'foreign'})).rejects.toHaveProperty('status',400);
    await expect(upload('r24-forged-type',{name:'report.pdf',mime:'application/pdf',bytes:file.bytes})).rejects.toHaveProperty('status',400);
    scanAllowed=false;
    try{await expect(upload('r24-unscanned',file)).rejects.toHaveProperty('status',503);}
    finally{scanAllowed=true;}
    expect((await taskDetails.listEvidence({actorId:'worker',taskId:id})).files).toHaveLength(0);
    const first=await upload('r24-first',file);
    expect((await upload('r24-first',file)).id).toBe(first.id);
    await expect(upload('r24-duplicate',file)).rejects.toHaveProperty('status',409);
    await expect(taskDetails.downloadEvidence({actorId:'reviewer',taskId:id,evidenceId:first.id,mode:'review'})).rejects.toHaveProperty('status',403);
    await expect(taskDetails.downloadEvidence({actorId:'worker',taskId:taskId,evidenceId:first.id})).rejects.toHaveProperty('status',404);
    const removed=await taskDetails.withdrawEvidence({actorId:'worker',taskId:id,evidenceId:first.id,requestId:'r24-withdraw',expectedRevision:rev});
    expect(removed.withdrawn).toBe(true);
    await expect(taskDetails.downloadEvidence({actorId:'worker',taskId:id,evidenceId:first.id})).rejects.toHaveProperty('status',404);
    await expect(command('SUBMIT',{output:{value:'Work summary'}})).rejects.toHaveProperty('status',400);
    const second=await upload('r24-second',file);
    expect((await taskDetails.listEvidence({actorId:'worker',taskId:id})).requirements).toMatchObject({sharedMinimum:1,sharedCount:1,requiredFiles:1,combinedCount:1});
    await expect(query("UPDATE dbo.PemsTaskEvidenceFiles SET FileName=N'forged.csv' WHERE Id=@id",{id:second.id})).rejects.toThrow();
    rev=(await command('SUBMIT',{output:{value:'Work summary'}})).revision;
    const reviewed=await taskDetails.listEvidence({actorId:'reviewer',taskId:id,mode:'review'});
    expect(reviewed.files.map(f=>f.id)).toEqual([second.id]);expect(reviewed.files[0].sealedRevision).toBe(rev);expect(reviewed.canUpload).toBe(false);
    expect((await taskDetails.downloadEvidence({actorId:'reviewer',taskId:id,evidenceId:second.id,mode:'review'})).bytes).toEqual(file.bytes);
    await expect(taskDetails.withdrawEvidence({actorId:'worker',taskId:id,evidenceId:second.id,requestId:'r24-sealed-withdraw',expectedRevision:rev})).rejects.toHaveProperty('status',409);
    await expect(upload('r24-after-submit',file)).rejects.toHaveProperty('status',409);
    const old=apiPermissions.reviewer;apiPermissions.reviewer=['tasks_view'];
    try{await expect(taskDetails.downloadEvidence({actorId:'reviewer',taskId:id,evidenceId:second.id,mode:'review'})).rejects.toHaveProperty('status',403);}
    finally{apiPermissions.reviewer=old;}
    await query("DELETE dbo.UserSupervisors WHERE UserId='worker' AND SupervisorId='reviewer'");
    try{await expect(taskDetails.listEvidence({actorId:'reviewer',taskId:id,mode:'review'})).rejects.toHaveProperty('status',403);}
    finally{await query("INSERT dbo.UserSupervisors VALUES('worker','reviewer')");}
    const submission=(await svc.detail({actorId:'reviewer',taskId:id})).submissions[0];
    rev=(await svc.review({actorId:'reviewer',taskId:id,requestId:'r24-rework',expectedRevision:rev,submissionId:submission.id,decision:'REWORK',feedback:'Repeat the report and attach a new file.'})).revision;
    rev=(await command('RESTART_REWORK')).revision;await activity(1);
    const reopened=await taskDetails.listEvidence({actorId:'worker',taskId:id});
    expect(reopened.files[0].sealedRevision).not.toBeNull();expect(reopened.requirements.sharedCount).toBe(0);
    await expect(command('SUBMIT',{output:{value:'Revised work summary'}})).rejects.toHaveProperty('status',400);
    const third=await upload('r24-third',{...file,bytes:Buffer.from('asin,orders\nTEST,43\n')});
    rev=(await command('SUBMIT',{output:{value:'Revised work summary'}})).revision;
    const all=(await taskDetails.listEvidence({actorId:'reviewer',taskId:id,mode:'review'})).files;
    expect(all.map(f=>f.id).sort()).toEqual([second.id,third.id].sort());
    expect(all.find(f=>f.id===third.id).sealedRevision).toBe(rev);
    await expect(query("DELETE dbo.PemsTaskEvidenceSeals WHERE TaskInstanceId=@id",{id})).rejects.toThrow();
  });
  test('R25 internal reusable templates, current team isolation, availability and pending transfers preserve immutable identity',async()=>{
    await query("INSERT dbo.Teams(Id,Name,ManagerId) VALUES('team1',N'Operations team','admin'),('team2',N'Other team','admin');INSERT dbo.TeamMembers(TeamId,UserId,Role) VALUES('team1','worker','member'),('team1','reviewer','lead'),('team2','colleague','member');INSERT dbo.UserSupervisors VALUES('colleague','reviewer');");
    const calendar=await calendars.create({actorId:'admin',requestId:'r25-calendar',expectedRevision:0,definition:{name:'Internal team calendar',timeZone:'Asia/Kolkata',workingDays:[1,2,3,4,5,6,7],startLocal:'09:00',endLocal:'18:00',closedDates:[]}});
    const d=definition();d.name='Reusable internal check';d.activityExecution='GUIDED_V1';
    d.policy.assignment={strategy:'MANAGER_ASSIGNMENT',ownerId:'admin'};d.policy.review={mode:'HUMAN',routing:'SUPERVISOR'};d.policy.schedule.calendarId=calendar.id;
    const v=await studio.createDraft({actorId:'admin',requestId:'r25-template',expectedRevision:0,definition:d});
    await svc.publish({actorId:'admin',templateId:v.templateId,versionId:v.id,requestId:'r25-publish',expectedRevision:0});
    const published=(await creation.list({actorId:'admin'})).templates.find(x=>x.id===v.id);
    expect(published).toMatchObject({scope:'TEAM',dynamicRouting:true});
    await expect(taskDetails.teams({actorId:'worker'})).rejects.toHaveProperty('status',403);
    expect((await creation.routing({actorId:'admin',teamId:'team1',versionId:v.id})).routes.map(x=>x.assigneeId)).toEqual(['worker']);
    await expect(creation.routing({actorId:'admin',sellerIds:['s1'],versionId:v.id})).rejects.toHaveProperty('status',400);
    const input={actorId:'admin',requestId:'r25-internal',expectedRevision:0,mode:'TEMPLATE',versionId:v.id,teamId:'team1',sellerIds:[],assigneeId:'worker',reviewerId:'reviewer',dueAtUtc:new Date(Date.now()+86400000).toISOString(),extras:{category:'GENERAL',objective:'Complete the internal operations review',successCriteria:'Record the actual internal work result',deliverableKind:'TEXT',deliverableLabel:'Internal work summary',minimumEvidence:0}};
    await expect(creation.create({...input,assigneeId:'colleague'})).rejects.toHaveProperty('status',403);
    const created=await creation.create(input);const id=created.id;let rev=created.revision;
    expect((await creation.create(input)).id).toBe(id);
    expect((await taskDetails.detail({actorId:'worker',taskId:id})).scope).toEqual({id:'team1',name:'Operations team'});
    expect((await rows('SELECT SellerId FROM dbo.PemsTaskBrands WHERE TaskInstanceId=@id',{id}))).toHaveLength(0);
    await expect(taskDetails.detail({actorId:'colleague',taskId:id})).rejects.toHaveProperty('status',403);
    await expect(taskDetails.detail({actorId:'reviewer',taskId:id,mode:'review'})).rejects.toHaveProperty('status',403);
    await expect(taskDetails.change({actorId:'worker',taskId:id,requestId:'r25-forged',expectedRevision:rev,action:'CANCEL',reason:'Not authorized'})).rejects.toHaveProperty('status',403);
    await query("INSERT dbo.TeamMembers VALUES('team1','colleague','member');");
    await expect(taskDetails.detail({actorId:'colleague',taskId:id})).rejects.toHaveProperty('status',403);
    const pause=await taskDetails.setAvailability({actorId:'admin',userId:'colleague',requestId:'r25-pause',expectedRevision:0,untilUtc:new Date(Date.now()+3600000).toISOString(),reason:'Planned leave'});
    expect(pause.revision).toBe(1);
    expect((await taskDetails.options({actorId:'admin',taskId:id})).routes).toHaveLength(0);
    await expect(taskDetails.change({actorId:'admin',taskId:id,requestId:'r25-paused-transfer',expectedRevision:rev,action:'TRANSFER',assigneeId:'colleague',reviewerId:'reviewer',reason:'Delegate pending task'})).rejects.toHaveProperty('status',403);
    await taskDetails.setAvailability({actorId:'admin',userId:'colleague',requestId:'r25-resume',expectedRevision:1,untilUtc:null,reason:'Returned to work'});
    rev=(await svc.command({actorId:'worker',taskId:id,requestId:'r25-accept',expectedRevision:rev,action:'ACCEPT'})).revision;
    await expect(query("UPDATE dbo.PemsTaskInstances SET AssignedTo='colleague' WHERE Id=@id",{id})).rejects.toThrow();
    const transfer={actorId:'admin',taskId:id,requestId:'r25-transfer',expectedRevision:rev,action:'TRANSFER',assigneeId:'colleague',reviewerId:'reviewer',reason:'Delegate pending task'};
    const moved=await taskDetails.change(transfer);rev=moved.revision;expect(moved.status).toBe('ASSIGNED');
    expect((await taskDetails.change(transfer)).replayed).toBe(true);
    const identity=(await rows('SELECT AssignedTo,ReviewerId,ReplacementOriginalAssigneeId,ReplacementVersionId FROM dbo.PemsTaskInstances WHERE Id=@id',{id}))[0];
    expect(identity).toMatchObject({AssignedTo:'colleague',ReviewerId:'reviewer',ReplacementOriginalAssigneeId:'worker',ReplacementVersionId:v.id});
    await expect(taskDetails.detail({actorId:'worker',taskId:id})).rejects.toHaveProperty('status',403);
    expect((await taskDetails.detail({actorId:'colleague',taskId:id})).task.assignedTo).toBe('colleague');
    expect((await taskDetails.history({actorId:'admin',taskId:id,mode:'management'})).events).toHaveLength(1);
    await expect(query("DELETE dbo.PemsTaskRoutingEvents WHERE TaskId=@id",{id})).rejects.toThrow();
    await query("DELETE dbo.TeamMembers WHERE TeamId='team1' AND UserId='colleague'");
    try{await expect(taskDetails.detail({actorId:'colleague',taskId:id})).rejects.toHaveProperty('status',403);}
    finally{await query("INSERT dbo.TeamMembers VALUES('team1','colleague','member')");}
    const cmd=(action,extra={})=>svc.command({actorId:'colleague',taskId:id,requestId:crypto.randomUUID().slice(0,30),expectedRevision:rev,action,...extra});
    rev=(await cmd('ACCEPT')).revision;rev=(await cmd('START')).revision;
    await expect(taskDetails.change({...transfer,requestId:'r25-started-transfer',expectedRevision:rev,assigneeId:'worker'})).rejects.toHaveProperty('status',409);
    await taskDetails.saveActivity({actorId:'colleague',taskId:id,requestId:'r25-result',expectedRevision:0,taskRevision:rev,activityKey:'deliverable',status:'DONE',note:'Completed the internal check.',result:'Complete'});
    const file=await taskDetails.uploadEvidence({actorId:'colleague',taskId:id,requestId:'r25-evidence',expectedRevision:rev,activityKey:'deliverable',file:{name:'internal.txt',mime:'text/plain',bytes:Buffer.from('Internal result')}});
    rev=(await cmd('SUBMIT',{output:{value:'Internal work completed'}})).revision;
    expect((await taskDetails.downloadEvidence({actorId:'reviewer',taskId:id,evidenceId:file.id,mode:'review'})).bytes.toString()).toBe('Internal result');
    const submission=(await svc.detail({actorId:'reviewer',taskId:id})).submissions[0];
    expect((await svc.review({actorId:'reviewer',taskId:id,requestId:'r25-review',expectedRevision:rev,submissionId:submission.id,decision:'APPROVE'})).status).toBe('APPROVED');
    const another=await creation.create({...input,requestId:'r25-cancel-assignment',assigneeId:'colleague'});
    const cancelled=await taskDetails.change({actorId:'admin',taskId:another.id,requestId:'r25-cancel',expectedRevision:another.revision,action:'CANCEL',reason:'No longer needed'});
    expect(cancelled.status).toBe('CANCELLED');
    // Same published version can be scheduled for a different team member.
    let clock=new Date();
    const schedule=makeSchedules({sql,getPool:async()=>pool,resolveAccessProfile,security,explicitSeller,clock:()=>clock,isEnabled:()=>true});
    const day=localDate(new Date(Date.now()+86400000),'Asia/Kolkata');
    const scheduleInput={versionId:v.id,assigneeId:'worker',reviewerId:'reviewer',teamId:'team1',sellerIds:[],calendarId:calendar.id,calendarRevision:1,frequency:'DAILY',localTime:'10:00',weekdays:null,monthDay:null,missedRun:'SKIP',startDate:day,endDate:day,graceMinutes:30,reason:'Approved internal recurrence',extras:input.extras};
    const preview=await schedule.preview({actorId:'admin',input:scheduleInput});
    const plan=await schedule.create({actorId:'admin',requestId:'r25-team-plan',expectedRevision:0,input:preview.config,previewHash:preview.previewHash});
    clock=new Date(preview.slots[0].atUtc);
    expect((await schedule.runOnce()).state).toBe('LINKED');
    const slot=(await schedule.detail({actorId:'admin',planId:plan.id})).slots[0];
    expect((await taskDetails.detail({actorId:'worker',taskId:slot.taskId})).scope.id).toBe('team1');
    await query("DELETE dbo.UserSupervisors WHERE UserId='colleague' AND SupervisorId='reviewer'");
  });

  test('R26.1 migration creates a trusted table-level revision constraint and private acknowledgement FK',async()=>{
    const c=await rows("SELECT parent_column_id,is_disabled,is_not_trusted FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID('dbo.PemsTaskAttentionCycles','U') AND name='CK_TaskAttentionCycle_RevisionOrder'");
    expect(c).toEqual([{parent_column_id:0,is_disabled:false,is_not_trusted:false}]);
    const f=await rows("SELECT is_disabled,is_not_trusted FROM sys.foreign_keys WHERE parent_object_id=OBJECT_ID('dbo.PemsTaskAttentionReads','U') AND referenced_object_id=OBJECT_ID('dbo.PemsTaskAttentionEvents','U') AND name='FK_TaskAttentionRead'");
    expect(f).toEqual([{is_disabled:false,is_not_trusted:false}]);
    // The fixture already applies every migration twice. Verify key uniqueness survives reruns.
    expect((await rows("SELECT name FROM sys.key_constraints WHERE parent_object_id=OBJECT_ID('dbo.PemsTaskAttentionEvents','U') AND name IN('UX_TaskAttentionEpisode','UX_TaskAttentionRecipientIdentity')"))).toHaveLength(2);
  });
  test('R26 durable private attention handles reminders, overdue escalation, receipt retry and scope revocation',async()=>{
    const calendar=await calendars.create({actorId:'admin',requestId:'r26-calendar',expectedRevision:0,definition:{name:'Attention test calendar',timeZone:'Asia/Kolkata',workingDays:[1,2,3,4,5,6,7],startLocal:'09:00',endLocal:'18:00',closedDates:[]}});
    const custom={name:'Private R26 deadline check',description:'Inspect the seller inventory and record the verified result.',priority:'P2',criteria:'Record an accountable work result.',calendarId:calendar.id,workingMinutes:60,minimumEvidence:0,deliverableKind:'TEXT',deliverableLabel:'Work summary',activities:[{title:'Inventory check',instructions:'Record the current inventory result.',outputKind:'TEXT',required:true}]};
    const due=new Date(Date.now()+3600000);
    let clock=new Date();
    const attention=makeAttention({sql,getPool:async()=>pool,resolveAccessProfile,security,explicitSeller,clock:()=>clock,isEnabled:()=>true});
    const created=await creation.create({actorId:'admin',requestId:'r26-custom-seller',expectedRevision:0,mode:'CUSTOM',sellerIds:['s1','s2'],assigneeId:'worker',reviewerId:'reviewer',dueAtUtc:due.toISOString(),custom});
    const id=created.id;let rev=created.revision;
    const events=async(actorId,taskId=id)=>(await attention.list({actorId,limit:50})).events.filter(e=>e.taskId===taskId);
    const first=(await events('worker')).find(e=>e.kind==='ASSIGNED');
    expect(first).toMatchObject({kind:'ASSIGNED',canOpen:true,mode:'employee',read:false});
    const beforeInvalid=(await rows('SELECT AssignmentRevision,CycleRevision FROM dbo.PemsTaskAttentionCycles WHERE TaskId=@id',{id}))[0];
    await expect(query('UPDATE dbo.PemsTaskAttentionCycles SET AssignmentRevision=CycleRevision+1 WHERE TaskId=@id',{id})).rejects.toThrow();
    expect((await rows('SELECT AssignmentRevision,CycleRevision FROM dbo.PemsTaskAttentionCycles WHERE TaskId=@id',{id}))[0]).toEqual(beforeInvalid);
    await expect(query("INSERT dbo.PemsTaskAttentionReads(EventId,RecipientId) VALUES(CONVERT(bigint,@event),'colleague')",{event:first.id})).rejects.toThrow();
    expect(await events('colleague')).toEqual([]);
    expect(await events('reviewer')).toEqual([]);
    const ack={eventId:first.id,requestId:'r26-ack',expectedRevision:0};
    await expect(attention.acknowledge({...ack,actorId:'colleague'})).rejects.toHaveProperty('status',404);
    expect(await attention.acknowledge({...ack,actorId:'worker'})).toEqual({id:first.id,read:true});
    expect(await attention.acknowledge({...ack,actorId:'worker'})).toEqual({id:first.id,read:true});
    expect((await events('worker')).find(e=>e.id===first.id).read).toBe(true);
    clock=new Date(due.getTime()-29*60000);
    await attention.runOnce();
    expect((await events('worker')).filter(e=>e.kind==='DUE_SOON')).toHaveLength(1);
    clock=new Date(due.getTime()+1000);
    await attention.runOnce();
    expect((await events('worker')).filter(e=>e.kind==='OVERDUE')).toHaveLength(1);
    expect((await events('worker')).some(e=>e.kind==='DUE_SOON')).toBe(false);
    clock=new Date(due.getTime()+61*60000);
    await Promise.all([attention.runOnce(),attention.runOnce()]);
    await attention.runOnce();
    const supervisor=(await events('reviewer')).find(e=>e.kind==='SLA_ESCALATED');
    expect(supervisor).toMatchObject({mode:'review',canOpen:false,assignedTo:'worker',stage:'WORK'});
    expect(supervisor).not.toHaveProperty('evidence');
    expect((await events('admin')).find(e=>e.kind==='SLA_ESCALATED')).toMatchObject({mode:'management',canOpen:true});
    expect((await rows("SELECT Id FROM dbo.PemsTaskAttentionEvents WHERE TaskId=@id AND Kind='SLA_ESCALATED'",{id}))).toHaveLength(2);
    await expect(query('DELETE dbo.PemsTaskAttentionEvents WHERE TaskId=@id',{id})).rejects.toThrow();
    await query("DELETE dbo.UserSupervisors WHERE UserId='worker' AND SupervisorId='reviewer'");
    try{
      expect(await events('reviewer')).toEqual([]);
      await expect(attention.acknowledge({actorId:'reviewer',eventId:supervisor.id,requestId:'r26-revoked',expectedRevision:0})).rejects.toHaveProperty('status',404);
    }finally{await query("INSERT dbo.UserSupervisors VALUES('worker','reviewer')");}
    await query("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2'");
    try{expect(await events('worker')).toEqual([]);}
    finally{await query("INSERT dbo.UserSellers VALUES('worker','s2')");}
    const command=(action,extra={})=>svc.command({actorId:'worker',taskId:id,requestId:crypto.randomUUID().slice(0,30),expectedRevision:rev,action,...extra});
    const before=(await rows('SELECT CycleRevision FROM dbo.PemsTaskAttentionCycles WHERE TaskId=@id',{id}))[0].CycleRevision;
    rev=(await command('ACCEPT')).revision;rev=(await command('START')).revision;
    expect((await rows('SELECT CycleRevision FROM dbo.PemsTaskAttentionCycles WHERE TaskId=@id',{id}))[0].CycleRevision).toBe(before);
    const detail=await taskDetails.detail({actorId:'worker',taskId:id});
    expect(detail.sla.stage).toBe('WORK');
    await taskDetails.saveActivity({actorId:'worker',taskId:id,requestId:'r26-activity',expectedRevision:0,taskRevision:rev,activityKey:detail.activities[0].key,status:'DONE',note:'Verified the actual inventory result.',result:'Checked'});
    rev=(await command('SUBMIT',{output:{value:'Inventory check completed'}})).revision;
    expect((await events('worker')).some(e=>e.kind==='OVERDUE')).toBe(false);
    expect((await events('reviewer')).find(e=>e.kind==='SUBMITTED')).toMatchObject({canOpen:true,stage:'REVIEW'});
    const submission=(await svc.detail({actorId:'reviewer',taskId:id})).submissions[0];
    await svc.review({actorId:'reviewer',taskId:id,requestId:'r26-approve',expectedRevision:rev,submissionId:submission.id,decision:'APPROVE'});
    expect((await events('worker')).find(e=>e.kind==='APPROVED')).toMatchObject({stage:'CLOSED'});
    await attention.runOnce();
    expect((await events('reviewer')).some(e=>e.kind==='OVERDUE'||e.kind==='SLA_ESCALATED')).toBe(false);

    // Reassignment invalidates the previous employee's alerts, including IDs.
    await query("INSERT dbo.UserSupervisors VALUES('colleague','reviewer')");
    try{
      const t=await creation.create({actorId:'admin',requestId:'r26-internal',expectedRevision:0,mode:'CUSTOM',teamId:'team1',sellerIds:[],assigneeId:'worker',reviewerId:'reviewer',dueAtUtc:new Date(Date.now()+86400000).toISOString(),custom:{...custom,name:'Private R26 internal task'}});
      const old=(await events('worker',t.id)).find(e=>e.kind==='ASSIGNED');
      const moved=await taskDetails.change({actorId:'admin',taskId:t.id,requestId:'r26-transfer',expectedRevision:t.revision,action:'TRANSFER',assigneeId:'colleague',reviewerId:'reviewer',reason:'Delegate pending internal work'});
      expect(await events('worker',t.id)).toEqual([]);
      await expect(attention.acknowledge({actorId:'worker',eventId:old.id,requestId:'r26-old-ack',expectedRevision:0})).rejects.toHaveProperty('status',404);
      expect((await events('colleague',t.id)).find(e=>e.kind==='REASSIGNED')).toMatchObject({canOpen:true});
      await query("DELETE dbo.TeamMembers WHERE TeamId='team1' AND UserId='colleague'");
      try{expect(await events('colleague',t.id)).toEqual([]);}
      finally{await query("INSERT dbo.TeamMembers VALUES('team1','colleague','member')");}
      await taskDetails.change({actorId:'admin',taskId:t.id,requestId:'r26-cancel',expectedRevision:moved.revision,action:'CANCEL',reason:'Internal work no longer needed'});
      expect((await events('colleague',t.id)).find(e=>e.kind==='CANCELLED')).toMatchObject({stage:'CLOSED'});
    }finally{await query("DELETE dbo.UserSupervisors WHERE UserId='colleague' AND SupervisorId='reviewer'");}
  });

  test('R28 pilot: one reusable seller SOP through publication, manual and custom assignment, recurring dispatch, proof and supervisor approval',async()=>{
    const now=new Date();
    const unique=prefix=>prefix+'-'+crypto.randomUUID().slice(0,24);
    const cal=await calendars.create({actorId:'admin',requestId:unique('cal'),expectedRevision:0,definition:{name:'R28 approved operations calendar',timeZone:'Asia/Kolkata',workingDays:[1,2,3,4,5,6,7],startLocal:'09:00',endLocal:'18:00',closedDates:[]}});
    const d=definition();d.name='Daily seller operations check';d.description='Review the assigned operations records, document exceptions and attach supporting proof.';d.activityExecution='GUIDED_V1';d.priority='P3';d.policy.assignment={strategy:'SELLER_OWNER',assigneeIds:null,ownerId:'admin'};d.policy.review={mode:'HUMAN',routing:'SUPERVISOR'};d.policy.schedule.calendarId=cal.id;d.policy.evidence={requiredKinds:['FILE'],minimumCount:1};d.activities=[{key:'CHECK_WORK',title:'Check assigned work',instructions:'Review actual operations records.',required:true,outputKind:'TEXT',dependsOn:[]},{key:'RECORD_ISSUES',title:'Record exceptions',instructions:'Record exceptions and next action.',required:true,outputKind:'TEXT',dependsOn:['CHECK_WORK']},{key:'FINAL_CHECK',title:'Confirm work is ready',instructions:'Check actual results and proof.',required:true,outputKind:'BOOLEAN',dependsOn:['RECORD_ISSUES']}];d.policy.completion.requiredOutputKeys=d.activities.map(a=>a.key);
    const v=await studio.createDraft({actorId:'admin',requestId:unique('draft'),expectedRevision:0,definition:d});
    expect((await creation.list({actorId:'admin',limit:100})).templates.some(t=>t.id===v.id)).toBe(false);
    const publish={actorId:'admin',templateId:v.templateId,versionId:v.id,requestId:unique('publish'),expectedRevision:0};
    expect((await svc.publish(publish)).status).toBe('PUBLISHED');
    expect((await svc.publish(publish)).revision).toBe(1);
    expect((await creation.list({actorId:'admin',limit:100})).templates.find(t=>t.id===v.id)).toMatchObject({scope:'SELLER',dynamicRouting:true,minimumEvidence:1});
    const route=(await creation.routing({actorId:'admin',sellerIds:['s1','s2'],versionId:v.id})).routes;
    expect(route.map(({assigneeId,reviewerId})=>({assigneeId,reviewerId}))).toEqual([{assigneeId:'worker',reviewerId:'reviewer'}]);
    const extras={category:'GENERAL',objective:d.description,successCriteria:d.policy.completion.criteria,deliverableKind:'TEXT',deliverableLabel:'Work summary',minimumEvidence:1};
    const manual={actorId:'admin',requestId:unique('manual'),expectedRevision:0,mode:'TEMPLATE',versionId:v.id,sellerIds:['s1','s2'],assigneeId:'worker',reviewerId:'reviewer',dueAtUtc:new Date(now.getTime()+86400000).toISOString(),extras};
    await expect(creation.create({...manual,actorId:'worker'})).rejects.toHaveProperty('status',403);
    await expect(creation.create({...manual,extras:{...extras,minimumEvidence:0}})).rejects.toHaveProperty('status',400);
    const assigned=await creation.create(manual);expect((await creation.create(manual)).id).toBe(assigned.id);
    const customInput={...manual,requestId:unique('custom'),mode:'CUSTOM',versionId:null,extras:{},custom:{name:'One-time operations check',description:d.description,priority:d.priority,criteria:d.policy.completion.criteria,calendarId:cal.id,workingMinutes:60,minimumEvidence:1,deliverableKind:'TEXT',deliverableLabel:'Work summary',activities:d.activities.map(({title,instructions,outputKind,required})=>({title,instructions,outputKind,required}))}};
    const oldStudio=process.env.TASKS_TEMPLATE_STUDIO_ENABLED;process.env.TASKS_TEMPLATE_STUDIO_ENABLED='true';
    try{
     const custom=await creation.create(customInput);expect((await creation.create(customInput)).id).toBe(custom.id);
     expect(custom.versionId).not.toBe(v.id);
     await expect(creation.routing({actorId:'admin',sellerIds:['s1','s2'],versionId:custom.versionId})).rejects.toHaveProperty('status',409);
     let clock=now;
     const schedule=makeSchedules({sql,getPool:async()=>pool,resolveAccessProfile,security,explicitSeller,clock:()=>clock,isEnabled:()=>true});
     const day=localDate(new Date(now.getTime()+86400000),'Asia/Kolkata');
     const cfg={versionId:v.id,assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1','s2'],calendarId:cal.id,calendarRevision:1,frequency:'DAILY',localTime:'10:00',weekdays:null,monthDay:null,missedRun:'SKIP',startDate:day,endDate:day,graceMinutes:30,reason:'Approved recurring operations review',extras};
     await expect(schedule.preview({actorId:'admin',input:{...cfg,versionId:custom.versionId}})).rejects.toHaveProperty('status',409);
     await expect(schedule.preview({actorId:'admin',input:{...cfg,extras:{...extras,minimumEvidence:0}}})).rejects.toHaveProperty('status',400);
     const preview=await schedule.preview({actorId:'admin',input:cfg});
     const enrollment={actorId:'admin',requestId:unique('plan'),expectedRevision:0,input:preview.config,previewHash:preview.previewHash};
     const plan=await schedule.create(enrollment);expect((await schedule.create(enrollment)).id).toBe(plan.id);
     clock=new Date(preview.slots[0].atUtc);expect((await schedule.runOnce()).state).toBe('LINKED');
     const slot=(await schedule.detail({actorId:'admin',planId:plan.id})).slots[0];
     expect(slot.taskId).toBeTruthy();expect((await schedule.runOnce()).processed).toBe(false);
     for(const task of [assigned,custom,{id:slot.taskId,versionId:v.id,revision:1}]){
      const id=task.id;let rev=task.revision;
      const cmd=(action,extra={})=>svc.command({actorId:'worker',taskId:id,requestId:unique('work'),expectedRevision:rev,action,...extra});
      await expect(taskDetails.detail({actorId:'colleague',taskId:id})).rejects.toHaveProperty('status',403);
      await expect(taskDetails.detail({actorId:'reviewer',taskId:id,mode:'review'})).rejects.toHaveProperty('status',403);
      rev=(await cmd('ACCEPT')).revision;rev=(await cmd('START')).revision;
      const model=await taskDetails.detail({actorId:'worker',taskId:id});
      expect(model.template.versionId).toBe(task.versionId);expect(model.activities).toHaveLength(3);
      await expect(cmd('SUBMIT',{output:{value:'Incomplete check'}})).rejects.toHaveProperty('status',409);
      for(const a of model.activities){
       await taskDetails.saveActivity({actorId:'worker',taskId:id,requestId:unique('result'),expectedRevision:0,taskRevision:rev,activityKey:a.key,status:'DONE',note:'Recorded and checked the actual operation.',result:a.outputKind==='BOOLEAN'?true:'Reviewed fixture record'});
      }
      await expect(cmd('SUBMIT',{output:{value:'Missing proof'}})).rejects.toHaveProperty('status',400);
      const proof=await taskDetails.uploadEvidence({actorId:'worker',taskId:id,requestId:unique('file'),expectedRevision:rev,activityKey:model.activities[0].key,file:{name:'operations.txt',mime:'text/plain',bytes:Buffer.from('R28 reviewed work proof '+id)}});
      rev=(await cmd('SUBMIT',{output:{value:'Operations reviewed.\nSupporting proof attached.'}})).revision;
      const sub=(await svc.detail({actorId:'reviewer',taskId:id})).submissions[0];
      expect((await taskDetails.downloadEvidence({actorId:'reviewer',taskId:id,evidenceId:proof.id,mode:'review'})).bytes.toString()).toContain(id);
      await query("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2'");
      try{
       await expect(taskDetails.detail({actorId:'reviewer',taskId:id,mode:'review'})).rejects.toHaveProperty('status',403);
       await expect(svc.review({actorId:'reviewer',taskId:id,requestId:unique('revoked'),expectedRevision:rev,submissionId:sub.id,decision:'APPROVE'})).rejects.toHaveProperty('status',403);
      }finally{await query("INSERT dbo.UserSellers VALUES('worker','s2')");}
      const review={actorId:'reviewer',taskId:id,requestId:unique('approve'),expectedRevision:rev,submissionId:sub.id,decision:'APPROVE'};
      await expect(svc.review({...review,actorId:'worker'})).rejects.toHaveProperty('status',403);
      expect((await svc.review(review)).status).toBe('APPROVED');
      expect((await svc.review(review)).status).toBe('APPROVED');
      expect((await taskDetails.detail({actorId:'worker',taskId:id})).task.status).toBe('APPROVED');
     }
    }finally{if(oldStudio===undefined)delete process.env.TASKS_TEMPLATE_STUDIO_ENABLED;else process.env.TASKS_TEMPLATE_STUDIO_ENABLED=oldStudio;}
  });
  test('calendar editing can be paused separately without disabling employee management work',async()=>{
    process.env.TASKS_R4_CALENDAR_ENABLED='false';
    try{
      expect((await calendars.status({actorId:'admin'})).enabled).toBe(false);
      await expect(calendars.list({actorId:'admin'})).rejects.toHaveProperty('status',409);
      expect((await svc.status({actorId:'admin'})).enabled).toBe(true);
    }finally{process.env.TASKS_R4_CALENDAR_ENABLED='true';}
  });
  test('runtime flag pause is effective without erasing history or changing R2 staging gate',async()=>{
    process.env.TASKS_R4_MANAGEMENT_ENABLED='false';
    try {
      expect((await svc.status({actorId:'admin'})).enabled).toBe(false);
      await expect(svc.detail({actorId:'admin',taskId})).rejects.toHaveProperty('status',409);
    } finally {process.env.TASKS_R4_MANAGEMENT_ENABLED='true';}
  });
});
