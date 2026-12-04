'use strict';
const sql=require('mssql'),crypto=require('node:crypto');
const migration=require('../../migrations/137_tasks_r15_legacy_admission');
const retention=require('../../migrations/138_tasks_r15_retain_legacy_records');
const svc=require('../../services/tasks/r15CutoverService');
const legacy=require('../../services/legacyTaskAdmission');
const retirement=require('../../services/tasks/r20Retirement');
const {profiles}=require('../../services/tasks/r14OperationsPolicy');
const suite=process.env.TASKS_R15_SQL_SMOKE==='1'?describe:describe.skip;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function connect(database){
 for(let i=0;i<60;i++){
  const p=new sql.ConnectionPool({server:'127.0.0.1',user:'sa',password:process.env.PEMS_TEST_SQLSERVER_PASSWORD,database,options:{encrypt:false,trustServerCertificate:true},connectionTimeout:3500,requestTimeout:90000});
  try{return await p.connect();}catch(e){await p.close().catch(()=>{});if(i===59)throw e;await sleep(700);}
 }
}
suite('R15 SQL cutover and rollback (disposable database)',()=>{
 jest.setTimeout(240000);let master,pool,name,cutover;
 const refs={revision:'a'.repeat(40),ciRun:'fixture-ci',backupRestore:'fixture-restore',rollbackRehearsal:'fixture-rollback',operationsApproval:'fixture-approval',scopeReconciliation:'fixture-reconciliation',sourceAcceptance:'fixture-source',buyBoxLiveProof:'fixture-reference-not-live',schedulerDrain:'fixture-drain',historyAcceptance:'fixture-history'};
 const query=s=>pool.request().query(s);
 const move=async mode=>{const s=await cutover.inspect();return cutover.transition({mode,epoch:s.manifest.control.epoch,manifestHash:s.manifestHash,actor:'fixture',reason:'Reviewed test transition',evidence:refs});};
 beforeAll(async()=>{
  name='TasksR15_'+crypto.randomUUID().replace(/-/g,'');master=await connect('master');await master.request().query('CREATE DATABASE ['+name+']');pool=await connect(name);
  await query(`CREATE TABLE dbo.PemsR13Assignments(TaskInstanceId varchar(50) PRIMARY KEY);
  CREATE TABLE dbo.PemsTaskProfiles(ProfileKey varchar(50) PRIMARY KEY);
  CREATE TABLE dbo.PemsTaskTemplates(Id varchar(50) PRIMARY KEY);
  CREATE TABLE dbo.PemsTaskTemplateProfiles(TemplateId varchar(50) PRIMARY KEY);
  CREATE TABLE dbo.PemsTaskTemplateVersions(Id varchar(50) PRIMARY KEY,ContractSchemaVersion int NULL);
  CREATE TABLE dbo.PemsTaskInstances(Id varchar(50) PRIMARY KEY,Status varchar(30),ReplacementVersionId varchar(50) NULL);
  CREATE TABLE dbo.PemsEvidence(Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50));
  CREATE TABLE dbo.PemsTaskReviews(Id varchar(50) PRIMARY KEY,TaskInstanceId varchar(50));
  CREATE TABLE dbo.PemsRecurrenceLog(Id varchar(50) PRIMARY KEY);
  CREATE TABLE dbo.Tasks(Id varchar(50) PRIMARY KEY,Status varchar(30));
  CREATE TABLE dbo.Actions(Id varchar(50) PRIMARY KEY,Status varchar(30),GoalId varchar(50),ObjectiveId varchar(50),KeyResultId varchar(50));
  CREATE TABLE dbo.TasksRuntimeControl(ControlId tinyint PRIMARY KEY,Mode varchar(12),Epoch int);
  INSERT dbo.TasksRuntimeControl VALUES(1,'OPEN',0);
  INSERT dbo.PemsTaskTemplates VALUES('old-template'),('canonical-template');
  INSERT dbo.PemsTaskTemplateProfiles VALUES('canonical-template');
  INSERT dbo.PemsTaskTemplateVersions VALUES('canonical-version',1),('foundation-version',NULL);
  INSERT dbo.PemsTaskInstances VALUES('old-open','IN_PROGRESS',NULL),('foundation','APPROVED','foundation-version'),('new','IN_PROGRESS','canonical-version');
  INSERT dbo.PemsEvidence VALUES('old-proof','old-open'),('new-proof','new');
  INSERT dbo.PemsTaskReviews VALUES('old-review','foundation');
  INSERT dbo.Tasks VALUES('old-task','To-Do');
  INSERT dbo.Actions VALUES('old-action','PENDING',NULL,NULL,NULL),('objective-action','PENDING','g1',NULL,NULL);`);
  for(const p of profiles)await pool.request().input('key',sql.VarChar(50),p.profileKey).query('INSERT dbo.PemsTaskProfiles VALUES(@key)');
  await migration.up(pool,sql);await migration.up(pool,sql);
  cutover=svc.makeCutover({sql,getPool:async()=>pool,resolveAccessProfile:async()=>({}),security:{},explicitSeller:()=>{},env:{TASKS_R14_OPERATIONS_ENABLED:'true',...Object.fromEntries(profiles.map(p=>[p.flag,'true']))}});
  expect((await cutover.inspect()).manifest.guardsReady).toBe(false);
  await expect(move('PAUSED')).rejects.toHaveProperty('status',409);
  await retention.up(pool,sql);await retention.up(pool,sql);
 });
 afterAll(async()=>{await pool?.close();if(master){await master.request().query('ALTER DATABASE ['+name+'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;DROP DATABASE ['+name+']');await master.close();}});
 test('compatible migration is idempotent and preserves identities, pause blocks direct and fallback admission',async()=>{
  const initial=await cutover.inspect();expect(initial.manifest.control.mode).toBe('COMPATIBLE');expect(initial.manifest.openLegacy).toBe(3);expect(initial.manifest.guardsReady).toBe(true);expect(initial.manifest.groups.PemsEvidence.total).toBe(2);
  expect((await move('PAUSED')).mode).toBe('PAUSED');
  for(const q of ["INSERT dbo.PemsTaskInstances VALUES('legacy-new','ASSIGNED',NULL)","INSERT dbo.Tasks VALUES('legacy-new','To-Do')","INSERT dbo.Actions VALUES('legacy-new','PENDING',NULL,NULL,NULL)","INSERT dbo.PemsRecurrenceLog VALUES('new-recurrence')","DELETE dbo.PemsTaskInstances WHERE Id='old-open'","DELETE dbo.Tasks WHERE Id='old-task'","UPDATE dbo.Tasks SET Id='renamed-task' WHERE Id='old-task'","DELETE dbo.Actions WHERE Id='old-action'","UPDATE dbo.Actions SET Id='renamed-action' WHERE Id='old-action'","DELETE dbo.Actions WHERE Id IN ('old-action','objective-action')"])await expect(query(q)).rejects.toThrow();
  await expect(query("INSERT dbo.PemsTaskInstances VALUES('canonical-new','ASSIGNED','canonical-version')")).resolves.toBeDefined();
  await expect(query("INSERT dbo.Actions VALUES('objective-new','PENDING',NULL,'obj1',NULL)")).resolves.toBeDefined();
  await expect(move('ARCHIVED')).rejects.toHaveProperty('status',409);
  await query("UPDATE dbo.PemsTaskInstances SET Status='APPROVED' WHERE Id='old-open'");
  expect((await cutover.inspect()).manifest.openLegacy).toBe(2);
  await expect(move('ARCHIVED')).rejects.toHaveProperty('status',409);
  expect((await query("SELECT COUNT(*) n FROM dbo.Actions WHERE Id IN ('old-action','objective-action')")).recordset[0].n).toBe(2);
  await query("UPDATE dbo.Tasks SET Status='Completed' WHERE Id='old-task';UPDATE dbo.Actions SET Status='COMPLETED' WHERE Id='old-action'");
  await query("INSERT dbo.Actions VALUES('objective-delete','PENDING','g1',NULL,NULL);DELETE dbo.Actions WHERE Id='objective-delete'");
  expect((await cutover.inspect()).manifest.openLegacy).toBe(0);
 });
 test('archive seals legacy records without retiring canonical runtime; stale decisions and direct mode edits fail',async()=>{
  const m=await cutover.inspect();expect(m.manifest.openLegacy).toBe(0);
  const stale={mode:'ARCHIVED',epoch:m.manifest.control.epoch,manifestHash:m.manifestHash,actor:'fixture',reason:'Reviewed test transition',evidence:refs};
  await query("INSERT dbo.PemsEvidence VALUES('new-proof2','canonical-new')");
  await expect(cutover.transition(stale)).rejects.toHaveProperty('status',409);
  expect((await move('ARCHIVED')).mode).toBe('ARCHIVED');
  await expect(query("UPDATE dbo.PemsTaskInstances SET Status='IN_PROGRESS' WHERE Id='old-open'")).rejects.toThrow();
  await expect(query("DELETE dbo.PemsEvidence WHERE Id='old-proof'")).rejects.toThrow();
  await expect(query("UPDATE dbo.PemsTaskTemplates SET Id='changed' WHERE Id='old-template'")).rejects.toThrow();
  await expect(query("UPDATE dbo.Tasks SET Status='To-Do' WHERE Id='old-task'")).rejects.toThrow();
  await expect(query("UPDATE dbo.Actions SET Status='PENDING' WHERE Id='old-action'")).rejects.toThrow();
  await query("UPDATE dbo.PemsTaskInstances SET Status='APPROVED' WHERE Id='new';UPDATE dbo.Actions SET Status='COMPLETED' WHERE Id='objective-action'");
  expect((await query("SELECT Mode FROM dbo.TasksRuntimeControl")).recordset[0].Mode).toBe('OPEN');
  expect((await query("SELECT COUNT(*) n FROM dbo.PemsEvidence")).recordset[0].n).toBe(3);
  await expect(query("UPDATE dbo.TasksLegacyAdmission SET Mode='COMPATIBLE',Epoch=Epoch+1,Actor='bad',Reason='Unreviewed override'")).rejects.toThrow();
  await expect(query("DELETE dbo.TasksR15ReleaseEvidence")).rejects.toThrow();
 });
 test('R20 requires exact archived release receipt and refuses an archive without R18 repair prerequisites',async()=>{
  const {manifest}=await cutover.inspect();
  const receipt=(await query("SELECT * FROM dbo.TasksR15ReleaseEvidence WHERE Epoch=(SELECT Epoch FROM dbo.TasksLegacyAdmission WHERE Id=1)")).recordset[0];
  const env={TASKS_R14_OPERATIONS_ENABLED:'true',TASKS_R18_RECURRENCE_ENABLED:'true',...Object.fromEntries(profiles.map(p=>[p.flag,'true']))};
  expect(retirement.assess({manifest,receipt,guardedScheduleRepair:true,env}).ready).toBe(true);
  expect(retirement.assess({manifest,receipt,guardedScheduleRepair:false,env}).blockers).toContain('RECURRING_SCHEMA_REPAIR_REQUIRED');
  expect(retirement.assess({manifest,receipt:{...receipt,Epoch:receipt.Epoch-1},guardedScheduleRepair:true,env}).ready).toBe(false);
 });
 test('rollback is explicitly staged, stale jobs cannot resume and audit history survives',async()=>{
  await expect(move('COMPATIBLE')).rejects.toHaveProperty('status',409);
  expect((await move('PAUSED')).mode).toBe('PAUSED');
  expect((await move('COMPATIBLE')).mode).toBe('COMPATIBLE');
  await expect(legacy.assertDelivery(pool,{expectedEpoch:0,requireEpoch:true})).rejects.toHaveProperty('code','TASKS_JOB_STALE');
  await query("INSERT dbo.Tasks VALUES('resumed','To-Do')");
  expect((await query("SELECT COUNT(*) n FROM dbo.TasksLegacyAdmissionAudit")).recordset[0].n).toBe(4);
  expect((await query("SELECT COUNT(*) n FROM dbo.PemsTaskInstances WHERE Id='old-open'")).recordset[0].n).toBe(1);
 });
});
