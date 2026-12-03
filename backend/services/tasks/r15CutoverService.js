'use strict';
const crypto=require('node:crypto');
const policy=require('./r15CutoverPolicy');
const {readSchema,plans,guardName,LEGACY_TASK_TABLES,LEGACY_CONFIG,LEGACY_CHILDREN,PEMS_CHILDREN,OOS_CHILDREN}=require('../../migrations/137_tasks_r15_legacy_cutover');
const {profiles}=require('./r14OperationsPolicy');
const {makePersistence}=require('./corePersistence');
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const terminal="('APPROVED','COMPLETED','CANCELLED','CLOSED','RETIRED')";
const ident=s=>'['+s.replace(/]/g,']]')+']';
const migration='137_tasks_r15_legacy_cutover.js';
// Missing migration is compatible only on a pre-migration environment.
// Once an installation records 137, missing control data is an error.
async function currentState(connection,{force=false,lock=false}={}){
 try{
   const r=await connection.request().query("IF OBJECT_ID('dbo.TasksLegacyCutover','U') IS NOT NULL SELECT Mode mode,Epoch epoch FROM dbo.TasksLegacyCutover WITH("+ (lock?'UPDLOCK,HOLDLOCK':'HOLDLOCK') +") WHERE ControlId=1; ELSE SELECT CAST(NULL AS varchar(20)) mode,CAST(NULL AS int) epoch;");
   const row=r.recordset?.[0];
   if(row?.mode)return policy.state(row);
   const receipt=await connection.request().query("IF OBJECT_ID('dbo.SchemaMigrations','U') IS NOT NULL SELECT COUNT(*) recorded FROM dbo.SchemaMigrations WHERE Name='"+migration+"'; ELSE SELECT 0 recorded;");
   if(force||process.env.TASKS_R15_REQUIRE_CONTROL==='true'||Number(receipt.recordset?.[0]?.recorded)>0)throw policy.unavailable();
   return {mode:'COMPATIBLE',epoch:0,preMigration:true};
 }catch(e){if(String(e.code||'').startsWith('TASKS_'))throw e;throw policy.unavailable();}
}
async function assertLegacy(operation,opts={}){
 const connection=opts.transaction||await require('../../database/db').getPool();
 return policy.assertLegacy(await currentState(connection,opts),operation,opts);
}
async function inspectGuards(tx,schema){
 const r=await tx.request().query("SELECT t.name TableName,tr.name TriggerName,tr.is_disabled Disabled FROM sys.triggers tr JOIN sys.tables t ON t.object_id=tr.parent_id JOIN sys.schemas s ON s.schema_id=t.schema_id WHERE s.name='dbo'");
 const found=new Set(r.recordset.filter(x=>!x.Disabled).map(x=>x.TableName+':'+x.TriggerName));
 const expected=[...plans(schema).keys()].map(t=>[t,guardName(t)]).concat([['TasksLegacyCutover','TR_R15Cutover_Transition'],['TasksR15CutoverAudit','TR_R15CutoverAudit_Immutable']]);
 return expected.filter(([t,g])=>!found.has(t+':'+g)).map(([t,g])=>t+':'+g).sort();
}
// Exact identity/status digest, not a content-backup substitute. Stream
// bounded keyset pages in one consistent transaction; never truncate.
async function identityInventory(tx,sql,table,where,statusColumn=null){
 const source='dbo.'+ident(table)+' x';
 const fields=statusColumn?"CONVERT(nvarchar(100),x."+ident(statusColumn)+")":"CAST(NULL AS nvarchar(100))";
 const h=crypto.createHash('sha256');let after=null,total=0,open=0;const states=Object.create(null);
 while(true){
   const rows=(await tx.request().input('after',sql.NVarChar(200),after).query(
     "SELECT TOP(2000) CONVERT(nvarchar(200),x.Id) COLLATE Latin1_General_100_BIN2 id,"+fields+" status FROM "+source+
     " WHERE ("+where+") AND (@after IS NULL OR CONVERT(nvarchar(200),x.Id) COLLATE Latin1_General_100_BIN2>@after COLLATE Latin1_General_100_BIN2) ORDER BY CONVERT(nvarchar(200),x.Id) COLLATE Latin1_General_100_BIN2"
   )).recordset;
   if(!rows.length)break;
   for(const row of rows){if(typeof row.id!=='string'||!row.id||row.id===after)throw policy.unavailable();h.update(JSON.stringify([row.id,row.status])+'\n');total++;if(statusColumn){const status=String(row.status??'UNKNOWN').toUpperCase();states[status]=(states[status]||0)+1;if(!['APPROVED','COMPLETED','CANCELLED','CLOSED','RETIRED'].includes(status))open++;}}
   after=rows.at(-1).id;
   if(rows.length<2000)break;
 }
 return {table,total,open,statuses:Object.fromEntries(Object.entries(states).sort()),identityHash:h.digest('hex')};
}
async function inventory(tx,sql,{env=process.env,withRelease=true}={}){
 const schema=await readSchema(tx),has=(t,k)=>schema.get(t)?.has(k),records=[],blockers=[];
 const missingGuards=await inspectGuards(tx,schema);
 if(missingGuards.length)blockers.push('MISSING_OR_DISABLED_LEGACY_GUARDS');
 const canonicalTask=policy.canonical('x'),oldTask="NOT "+canonicalTask;
 const oldParent="EXISTS(SELECT 1 FROM dbo.PemsTaskInstances t WHERE t.Id=x.TaskInstanceId AND NOT "+policy.canonical('t')+")";
 const record=async(t,w='1=1',st=null,blocks=false)=>{
   if(!has(t,'Id'))return;
   if(st&&!has(t,st)){blockers.push('MISSING_STATUS_COLUMN:'+t);return;}
   const r=await identityInventory(tx,sql,t,w,st);records.push(r);
   if(blocks&&r.open)blockers.push('UNRESOLVED:'+t+':'+r.open);
 };
 await record('PemsTaskInstances',oldTask,'Status',true);
 for(const t of LEGACY_TASK_TABLES)await record(t,'1=1','Status',true);
 if(has('Actions','Id')){
   // If the objective link schema cannot distinguish shared actions, do
   // not certify a destructive retirement based on that deployment.
   const cols=schema.get('Actions');
   if(!policy.OBJECTIVE_LINKS.some(k=>cols.has(k)))blockers.push('ACTIONS_OBJECTIVE_LINK_SCHEMA_UNCONFIRMED');
   await record('Actions',policy.standalone('x',cols),'Status',true);
 }
 await record('PemsTaskTemplates',"NOT EXISTS(SELECT 1 FROM dbo.PemsTaskTemplateProfiles p WHERE p.TemplateId=x.Id)");
 await record('PemsTaskTemplateVersions',"ISNULL(x.ContractSchemaVersion,0)<>1");
 for(const t of [...LEGACY_CONFIG,...LEGACY_CHILDREN])if(has(t,'Id'))await record(t);
 for(const t of PEMS_CHILDREN)if(has(t,'TaskInstanceId'))await record(t,oldParent);
 // Retain the entire source run, not the independently mutable shared
 // incident record. Any task-bound resync that is not terminal blocks.
 const bound=has('OosRuns','TaskInstanceId')?"(r.TaskInstanceId IS NOT NULL"+(has('OosTaskBindings','OosRunId')?" OR EXISTS(SELECT 1 FROM dbo.OosTaskBindings b WHERE b.OosRunId=r.Id)":"")+")":null;
 if(bound){
   const w="EXISTS(SELECT 1 FROM dbo.OosRuns r WHERE r.Id=x.RunId AND "+bound+")";
   await record('OosRuns',bound.replaceAll('r.TaskInstanceId','x.TaskInstanceId').replaceAll('r.Id','x.Id'),'Status',true);
   for(const t of OOS_CHILDREN)if(has(t,'RunId'))await record(t,w);
   if(has('OosResyncJobs','Status')){
     const r=(await tx.request().query("SELECT COUNT_BIG(*) n FROM dbo.OosResyncJobs x WHERE "+w+" AND UPPER(ISNULL(x.Status,'')) IN('QUEUED','PENDING','RUNNING','RETRY','LEASED')")).recordset[0];
     if(Number(r.n))blockers.push('TASK_BOUND_OOS_JOBS_PENDING:'+r.n);
   }
 }
 await record('OosTaskBindings','1=1','State',false);
 if(has('OosTaskBindings','State')){const r=(await tx.request().query("SELECT COUNT_BIG(*) n FROM dbo.OosTaskBindings WHERE UPPER(ISNULL(State,'')) NOT IN('CLOSED','CANCELLED','RETIRED')")).recordset[0];if(Number(r.n))blockers.push('UNRESOLVED:OosTaskBindings:'+r.n);}
 const missingTables=['PemsTaskInstances','PemsTaskTemplates','PemsTaskTemplateVersions','PemsEvidence','PemsTaskReviews','TasksLegacyCutover','TasksR15CutoverAudit'].filter(t=>!schema.has(t));
 if(missingTables.length)blockers.push('REQUIRED_TABLES_MISSING');
 const receipts=(await tx.request().query("SELECT Name FROM dbo.SchemaMigrations WHERE TRY_CONVERT(int,LEFT(Name,3)) BETWEEN 115 AND 137")).recordset;const seen=new Set(receipts.map(x=>Number(x.Name.slice(0,3))));for(let n=115;n<=137;n++)if(!seen.has(n))blockers.push('MIGRATION_RECEIPT_MISSING:'+n);
 const readiness=[];
 if(withRelease){
   const runtime=(await tx.request().query("SELECT Mode mode,Epoch epoch FROM dbo.TasksRuntimeControl WHERE ControlId=1")).recordset[0];
   if(runtime?.mode!=='OPEN')blockers.push('CANONICAL_RUNTIME_NOT_OPEN');
   if(env.TASKS_R14_OPERATIONS_ENABLED!=='true'||env.TASKS_TEMPLATE_STUDIO_ENABLED==='false')blockers.push('CANONICAL_WORKSPACES_NOT_ENABLED');
   for(const p of profiles){
     const flag=env[p.flag]==='true';
     const r=(await tx.request().input('key',sql.VarChar(50),p.profileKey).query("SELECT COUNT_BIG(*) n FROM dbo.PemsTaskTemplateVersions WHERE ProfileKey=@key AND ContractSchemaVersion=1 AND Status='PUBLISHED'")).recordset[0];
     const published=Number(r.n);
     if(!flag||!published)blockers.push('PROFILE_NOT_CONFIGURED:'+p.profileKey);
     readiness.push({profileKey:p.profileKey,enabled:flag,publishedVersions:published});
   }
 }
 const retained=records.sort((a,b)=>a.table.localeCompare(b.table));
 const stable={records:retained,missingGuards,missingTables};
 const identityHash=hash(stable),result={...stable,identityHash,profileReadiness:readiness,blockers:[...new Set(blockers)].sort()};
 return {...result,hash:hash(result)};
}
function makeCutover({sql,getPool,env=process.env,clock=()=>new Date()}){
 const db=makePersistence({sql,getPool,generateId:()=>crypto.randomUUID().replace(/-/g,'').slice(0,24)});
 async function preflight(){
   return db.transaction(async tx=>{const state=await currentState(tx,{force:true});const data=await inventory(tx,sql,{env});
     const prior=(await tx.request().query("SELECT TOP(1) Epoch epoch,InventoryJson inventory FROM dbo.TasksR15CutoverAudit WHERE Mode='CANONICAL_ONLY' ORDER BY Epoch DESC")).recordset[0];
     let reconciliation=null;if(prior){const expected=JSON.parse(prior.inventory);reconciliation={baselineEpoch:prior.epoch,expectedHash:expected.identityHash,currentHash:data.identityHash,match:expected.identityHash===data.identityHash};}
     return {state,inventory:data,reconciliation,independentCertification:false};
   });
 }
 async function transition(input){
   return db.transaction(async tx=>{
     const current=await currentState(tx,{force:true,lock:true});
     const data=await inventory(tx,sql,{env}),now=clock().toISOString();
     const x=policy.transitionInput(input,current,data,now),epoch=current.epoch+1;
     await tx.request().input('epoch',sql.Int,epoch).input('previous',sql.VarChar(20),current.mode).input('mode',sql.VarChar(20),x.mode)
       .input('actor',sql.NVarChar(100),x.actor).input('reason',sql.NVarChar(1000),x.reason).input('commit',sql.Char(40),x.commit)
       .input('hash',sql.Char(64),data.hash).input('inventory',sql.NVarChar(sql.MAX),JSON.stringify(data)).input('manifest',sql.NVarChar(sql.MAX),x.manifest?JSON.stringify(x.manifest):null)
       .input('rollback',sql.NVarChar(250),x.rollbackReceipt)
       .query("INSERT dbo.TasksR15CutoverAudit(Epoch,PreviousMode,Mode,Actor,Reason,CommitSha,InventoryHash,InventoryJson,AcceptanceJson,RollbackReceipt) VALUES(@epoch,@previous,@mode,@actor,@reason,@commit,@hash,@inventory,@manifest,@rollback);INSERT dbo.TasksR15TransitionGrants(TransactionId,Epoch,NextMode) VALUES(CURRENT_TRANSACTION_ID(),@epoch,@mode);UPDATE dbo.TasksLegacyCutover SET Mode=@mode,Epoch=@epoch,UpdatedBy=@actor,Reason=@reason,UpdatedAtUtc=SYSUTCDATETIME() WHERE ControlId=1;DELETE dbo.TasksR15TransitionGrants WHERE TransactionId=CURRENT_TRANSACTION_ID();");
     return {mode:x.mode,epoch,inventoryHash:data.hash,identityHash:data.identityHash,certification:'OPERATOR_ATTESTATION_ONLY',legacyRecordsDeleted:0};
   });
 }
 return {preflight,transition};
}
module.exports={currentState,assertLegacy,inventory,makeCutover};
