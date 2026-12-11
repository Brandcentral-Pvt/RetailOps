'use strict';
// Server-only operator utility. All business writes go through the existing
// canonical task services. No direct INSERT/UPDATE/DELETE, worker impersonation,
// feature-flag bypass, provider credentials, or automatic marketplace actions.
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {pathToFileURL}=require('node:url');
const contracts=require('../services/tasks/canonicalContracts');
const {profiles}=require('../services/tasks/r14OperationsPolicy');
const policies=require('../services/tasks/bootstrapWorkflowPolicy');
const {normalizedInput,buildPlan,localDate}=require('../services/tasks/r18SchedulePolicy');
const {configurationAssessment}=require('../services/tasks/workspaceAvailability');
const routePolicy=require('../services/tasks/r25RoutingPolicy');
const {makeAccess,assertCapability}=require('../services/tasks/currentAccess');
const {makePersistence}=require('../services/tasks/corePersistence');
const {candidateRoutes}=require('../services/tasks/assignmentRouting');
const masterSource=require('../services/tasks/masterTemplateSource');
const core=require('../services/tasks/coreService');
const calendars=require('../services/tasks/r4BusinessCalendars');
const schedules=require('../services/tasks/r18ScheduleService');
const report=require('../services/tasks/r13ReportService');
const MAX_BYTES=1024*1024;
const keys=profiles.map(p=>p.profileKey);
const order=(a,b)=>a.localeCompare(b);
const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])])):value;
const digest=value=>createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
const requestId=(kind,payload)=>'boot_'+kind+'_'+digest(payload).slice(0,32);
const plus=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const clockMinutes=x=>Number(x.slice(0,2))*60+Number(x.slice(3,5));
const clockText=x=>String(Math.floor(x/60)).padStart(2,'0')+':'+String(x%60).padStart(2,'0');
const json=x=>process.stdout.write(JSON.stringify(x,null,2)+'\n');
function ensure(ok,message){if(!ok)throw Error(message);}
function exactDay(x){return typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;}
function safeError(e){
 const code=String(e?.code||'');
 return code.startsWith('TASK')?code+': '+String(e.message).slice(0,500):!code&&e instanceof Error?String(e.message).slice(0,500):'Operation unavailable ('+(code||'UNKNOWN')+'). Inspect authorized server logs.';
}
function own(x,allowed,label){ensure(x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>allowed.includes(k)), 'Unsupported '+label+' fields.');}
function configFrom(file){
 const b=fs.readFileSync(file);ensure(b.length<=MAX_BYTES,'Configuration exceeds 1 MB.');
 return validateConfig(JSON.parse(b.toString('utf8')));
}
function validateConfig(c){
 own(c,['actorId','calendarId','startDate','endDate','allAmazonSellers','sellerIds','workflows','brandConfigs'],'bootstrap');
 contracts.id(c.actorId);contracts.id(c.calendarId);
 ensure(exactDay(c.startDate)&&exactDay(c.endDate),'Choose exact start/end dates.');
 const days=(Date.parse(c.endDate)-Date.parse(c.startDate))/86400000+1;
 ensure(Number.isInteger(days)&&days>=1&&days<=90,'Use a schedule horizon of 1 to 90 days.');
 ensure(typeof c.allAmazonSellers==='boolean','Approve all active Amazon India sellers or list selected seller IDs.');
 if(c.allAmazonSellers)ensure(!c.sellerIds?.length,'Choose all Amazon sellers OR selected seller IDs.');
 else ensure(Array.isArray(c.sellerIds)&&c.sellerIds.length>0&&new Set(c.sellerIds).size===c.sellerIds.length,'Select unique seller IDs.');
 (c.sellerIds||[]).forEach(contracts.id);
 own(c.workflows,keys,'workflow');
 ensure(keys.every(k=>Object.hasOwn(c.workflows,k)),'Configuration must include all 14 workflows.');
 for(const key of keys)policies.validateOptions(c.workflows[key]);
 own(c.brandConfigs||{},Object.keys(c.brandConfigs||{}),'brand configuration');
 for(const [id,b] of Object.entries(c.brandConfigs||{})){
  contracts.id(id);own(b,['walletAccountRef','walletThresholdMinor','destinationId','gmsDestinationId'],'brand');
  if(b.walletAccountRef!=null)ensure(typeof b.walletAccountRef==='string'&&b.walletAccountRef.trim()===b.walletAccountRef&&b.walletAccountRef.length>0&&b.walletAccountRef.length<=100,'Use a reviewed advertising account reference.');
  if(b.walletThresholdMinor!=null)ensure(Number.isSafeInteger(b.walletThresholdMinor)&&b.walletThresholdMinor>=0&&b.walletThresholdMinor<=1000000000000,'Wallet threshold must be an integer in paise.');
  if(b.destinationId!=null)contracts.id(b.destinationId);
  if(b.gmsDestinationId!=null)contracts.id(b.gmsDestinationId);
 }
 return c;
}
function initialConfig(actorId,calendar,now=new Date()){
 const first=plus(localDate(now,calendar.definition.timeZone),1);
 const workflows=Object.fromEntries(keys.map(key=>[key,policies.defaults(key)]));
 const sequence=['DF_ORDER_OPERATIONS','GMS_DAILY_REPORT','ADS_WALLET_REPORT','BUY_BOX_RECOVERY','OOS_REPLENISHMENT','ASP_RECONCILIATION','SUPPORT_CASES','SELLER_COMMUNICATION','TOP_ASIN_MONITORING','GMS_ANALYSIS','PO_LIFECYCLE'];
 let cursor=clockMinutes(calendar.definition.startLocal),end=clockMinutes(calendar.definition.endLocal);
 for(const key of sequence){
  const o=workflows[key];
  // Keep a proposed staggered schedule inside the approved working day.
  // Shorter company calendars are reported as capacity conflicts in plan.
  o.localTime=cursor+o.workingMinutes<=end?clockText(cursor):calendar.definition.startLocal;
  cursor+=o.workingMinutes;
 }
 return {actorId,calendarId:calendar.id,startDate:first,endDate:plus(first,29),allAmazonSellers:true,sellerIds:[],workflows,brandConfigs:{}};
}
function environment(){
 require('dotenv').config({path:path.join(__dirname,'..','.env'),quiet:true});
 const database=require('../database/db'),sql=database.sql;
 const deps={...database,security:require('../services/sellerSecurity'),resolveAccessProfile:require('../services/accessProfileService').resolveAccessProfile,explicitSeller:require('../services/adsCanonicalScope').explicitSeller,id:contracts.id};
 return {database,sql,access:makeAccess(deps),db:makePersistence({...deps,generateId:()=>randomUUID().replace(/-/g,'').slice(0,24)})};
}
async function preflight(env,actorId,stage='all'){
 await env.db.transaction(async tx=>{const u=await env.access.administrator(tx,actorId);ensure(u.Id===actorId,'Use the exact authorized administrator ID.');assertCapability(u,'tasks_view');});
 const flags=configurationAssessment(process.env,stage==='templates'?'all-manual':'all-recurring');
 ensure(flags.ready,'Enable reviewed task configuration first. Missing flags: '+flags.missing.join(', '));
 const schema=await require('../services/tasks/r21Certification').inspectSchema(env.database);
 ensure(schema.ready===true,'Task schema or SQL guards are not ready. Run normal migrations and resolve readiness.');
 const runtime=await require('../services/taskRuntimeStartup').inspectReadiness({database:env.database});
 ensure(runtime.ready===true&&runtime.mode==='OPEN','Task runtime is unavailable or not OPEN.');
 ensure(await require('../services/tasks/evidenceScanner').scanEvidence(Buffer.from('RetailOps task setup probe\n'))===true,'Evidence scanner unavailable.');
 if(stage!=='templates'){
  const status=await schedules.status({actorId});
  ensure(status.enabled&&status.automaticAdmission,'Recurring admissions are not enabled.');
 }
 const studio=await core.status({actorId});
 ensure(studio.enabled&&studio.importReady,'Canonical templates or master import are unavailable.');
}
async function init(env,file,actorId,calendarId){
 contracts.id(actorId);
 const list=await calendars.list({actorId,page:1,limit:100});
 if(!calendarId&&list.pagination.total!==1){
  json({calendarChoices:list.calendars.map(c=>({id:c.id,name:c.name,timeZone:c.timeZone,revision:c.revision})),message:'Run init again with the actual approved calendar ID. If none exists, create and review the company calendar first.'});
  return 2;
 }
 const cal=await calendars.get({actorId,calendarId:calendarId||list.calendars[0].id});
 const c=initialConfig(actorId,cal);
 const {eligible}=await sellersFor(env,c);
 // Reuse only unique historical account/destination mappings as proposals.
 // No historical balance, price, or proof is copied into a task.
 const history=await env.db.transaction(async tx=>{
  await env.access.administrator(tx,actorId);
  return (await tx.request().query("SELECT DISTINCT b.SellerId,b.ProfileKey,b.WalletAccountRef,b.WalletThresholdMinor,b.DestinationId FROM dbo.PemsR13Brands b JOIN dbo.Sellers s ON s.Id=b.SellerId WHERE s.IsActive=1 AND b.Marketplace='amazon.in'")).recordset;
 });
 const unique=(rows,key)=>{const values=[...new Set(rows.map(x=>x[key]).filter(x=>x!=null&&x!==''))];return values.length===1?values[0]:null;};
 for(const seller of eligible){
  const ads=history.filter(r=>r.SellerId===seller.Id&&r.ProfileKey==='ADS_WALLET_REPORT'),gms=history.filter(r=>r.SellerId===seller.Id&&r.ProfileKey==='GMS_DAILY_REPORT');
  const account=unique(ads,'WalletAccountRef'),threshold=unique(ads,'WalletThresholdMinor');
  c.brandConfigs[seller.Id]={walletAccountRef:account,walletThresholdMinor:threshold==null?null:Number(threshold),destinationId:unique(ads,'DestinationId'),gmsDestinationId:unique(gms,'DestinationId')};
 }
 fs.writeFileSync(file,JSON.stringify(c,null,2)+'\n',{flag:'wx',mode:0o600});
 json({created:file,calendar:cal.name,startDate:c.startDate,endDate:c.endDate,workflows:keys.length,sellers:eligible.map(s=>({id:s.Id,name:s.Name})),message:'Review proposed times, price basis and report account mappings. Historical unique mappings are suggestions only. No SQL task data changed.'});
 return 0;
}
async function sellersFor(env,c){
 return env.db.transaction(async tx=>{
  const manager=await env.access.administrator(tx,c.actorId);assertCapability(manager,'tasks_view');
  const rows=(await tx.request().query("SELECT Id,Name,Marketplace,IsActive FROM dbo.Sellers WHERE IsActive=1 ORDER BY Id")).recordset;
  const eligible=[],excluded=[];
  for(const s of rows){
   if(String(s.Marketplace).toLowerCase()!=='amazon.in')continue;
   if(!c.allAmazonSellers&&!c.sellerIds.includes(s.Id))continue;
   try{env.access.assertPortfolio(manager,[s],{active:true});eligible.push(s);}
   catch(e){if(e.status!==403)throw e;excluded.push({sellerId:s.Id,reason:'Administrator lacks current seller access'});}
  }
  if(!c.allAmazonSellers)for(const id of c.sellerIds)if(!eligible.some(s=>s.Id===id)&&!excluded.some(s=>s.sellerId===id))excluded.push({sellerId:id,reason:'Not an active Amazon India seller'});
  return {eligible,excluded};
 });
}
async function existingSlots(env,c){
 return env.db.transaction(async tx=>{
  await env.access.administrator(tx,c.actorId);
  const rows=(await tx.request().input('start',env.sql.VarChar(10),c.startDate).input('end',env.sql.VarChar(10),c.endDate).query(
   "SELECT p.Id planId,p.TemplateId templateId,p.ProfileKey profileKey,p.AssigneeId assigneeId,p.State state,p.ConfigJson,p.ConfigHash,CONVERT(char(10),s.LocalDate,23) localDate "+
   "FROM dbo.PemsR18SchedulePlans p JOIN dbo.PemsR18ScheduleSlots s ON s.PlanId=p.Id WHERE s.LocalDate BETWEEN CONVERT(date,@start,23) AND CONVERT(date,@end,23) ORDER BY p.Id,s.LocalDate")).recordset;
  const plans=new Map();
  for(const r of rows){
   if(!plans.has(r.planId)){
    const config=normalizedInput(JSON.parse(r.ConfigJson),r.profileKey);
    ensure(contracts.hash(config)===r.ConfigHash,'Existing schedule policy hash mismatch. Review the schedule before bootstrap.');
    plans.set(r.planId,{planId:r.planId,templateId:r.templateId,profileKey:r.profileKey,assigneeId:r.assigneeId,state:r.state,config,dates:[]});
   }
   plans.get(r.planId).dates.push(r.localDate);
  }
  return [...plans.values()];
 });
}
function collision(plans,{templateId,profileKey,input,slots}){
 const dates=new Set(slots.map(x=>x.localDate));
 for(const old of plans){
  if(old.profileKey!==profileKey||!old.dates.some(x=>dates.has(x)))continue;
  if(old.templateId===templateId&&old.assigneeId===input.assigneeId&&old.state==='ACTIVE'&&digest(old.config)===digest(input)&&old.dates.length===dates.size&&old.dates.every(x=>dates.has(x)))return {reused:old.planId};
  if(old.templateId===templateId&&old.assigneeId===input.assigneeId||old.config.sellerIds.some(id=>input.sellerIds.includes(id)))return {block:'Overlaps existing schedule '+old.planId+'. Review it instead of creating duplicate work.'};
 }
 return {};
}
async function routeFor(env,actorId,sellerId,p,definition){
 return env.db.transaction(async tx=>{
  const u=await env.access.administrator(tx,actorId);
  return candidateRoutes(tx,env.sql,env.access,u,[sellerId],p,definition,{diagnose:true});
 });
}
function scheduleInput(c,cal,entry,group,brandConfigs){
 const o=c.workflows[entry.key],processing=entry.processing;
 let localTime=o.localTime||cal.definition.startLocal;
 if(['ADS_WALLET_REPORT','GMS_DAILY_REPORT'].includes(entry.key)&&processing.cutoffLocal>localTime)localTime=processing.cutoffLocal;
 if(entry.key==='DF_ORDER_OPERATIONS')ensure(localTime<processing.downloadCutoffLocal,'DF work must be scheduled before its download cutoff.');
 return normalizedInput({
  versionId:entry.versionId||'bootstrap-preview-version',assigneeId:group.assigneeId,reviewerId:group.reviewerId,sellerIds:group.sellerIds,
  calendarId:cal.id,calendarRevision:cal.revision,frequency:o.frequency,localTime,
  weekdays:['WEEKLY','TWICE_WEEKLY'].includes(o.frequency)?o.weekdays??null:null,monthDay:o.frequency==='MONTHLY'?o.monthDay??null:null,
  missedRun:'SKIP',startDate:c.startDate,endDate:c.endDate,graceMinutes:60,
  extras:policies.scheduleExtras(entry.key,entry.definition,group.sellerIds,brandConfigs),
  reason:'Approved RetailOps bootstrap recurring work'
 },entry.key);
}
async function brandsFor(c,entry,sellerIds){
 if(!['ADS_WALLET_REPORT','GMS_DAILY_REPORT'].includes(entry.key))return {};
 const result={};
 for(const sellerId of sellerIds){
  const b={...(c.brandConfigs?.[sellerId]||{})};
  if(entry.key==='GMS_DAILY_REPORT')b.destinationId=b.gmsDestinationId??null;
  if(entry.key==='ADS_WALLET_REPORT')ensure(b.walletAccountRef,'Missing reviewed advertising account reference for seller '+sellerId);
  if(entry.processing.distributionRequired||b.destinationId){
   const available=(await report.destinations({actorId:c.actorId,sellerId})).destinations;
   if(!b.destinationId&&available.length===1)b.destinationId=available[0].id;
   ensure(b.destinationId&&available.some(x=>x.id===b.destinationId),'Missing or ambiguous approved report destination for seller '+sellerId);
  }
  result[sellerId]=b;
 }
 return result;
}
async function build(env,c,standard,now=new Date(),stage='all'){
 await preflight(env,c.actorId,stage);
 const calendar=await calendars.get({actorId:c.actorId,calendarId:c.calendarId});
 if(stage!=='templates')ensure(c.startDate>=localDate(now,calendar.definition.timeZone),'Start date is in the past. Update the configuration; no backdated tasks are generated.');
 const master=await core.previewMaster({actorId:c.actorId});
 ensure(master.canCommit&&master.profiles.length===14,'The bundled reviewed master source is unavailable.');
 const source=new Map(masterSource.loadMaster().profiles.map(p=>[p.profileKey,p.definition]));
 const prepare=master.profiles.some(p=>!p.target?.templateId);
 const {eligible,excluded}=stage==='templates'?{eligible:[],excluded:[]}:await sellersFor(env,c);
 const existing=stage==='templates'?[]:await existingSlots(env,c);
 const entries=[],blockers=[...excluded.map(x=>({stage:'SCOPE',...x}))];
 const routeCache=new Map();
 for(const p of [...master.profiles].sort((a,b)=>order(a.profileKey,b.profileKey))){
  const key=p.profileKey,o=c.workflows[key],meta=policies.profile(key);
  const importNew=prepare&&p.action!=='UNCHANGED';
  const entry={key,templateId:p.target?.templateId||null,versionId:null,revision:null,recordHash:null,importNew,state:'DRAFT',definition:null,processing:null,schedules:[],onDemand:o.frequency==='MANUAL'};
  entries.push(entry);
  try{
   let d=p.definition;
   if(!importNew&&p.target?.templateId){
    const vid=p.target.latestVersionId||p.target.versionId;
    const record=await core.getVersion({actorId:c.actorId,templateId:p.target.templateId,versionId:vid});
    ensure(!record.retiredAt,'Saved template is retired.');
    entry.versionId=record.id;entry.revision=record.revision;entry.recordHash=record.hash;entry.state=record.status;
    d=record.definition;
   }else if(!importNew)throw Error('No saved or planned master version.');
   if(entry.state==='PUBLISHED'){
    ensure(contracts.readiness(d).policyComplete&&d.policy.schedule?.frequency==='MANUAL'&&routePolicy.valid(d.policy)&&!routePolicy.internal(d.policy),'Published template is not a reusable seller-work workflow.');
    ensure(d.policy.schedule.calendarId===calendar.id&&d.policy.schedule.timeZone===calendar.definition.timeZone,'Published template uses another working calendar. Existing versions are never overwritten.');
    entry.definition=d;
    entry.processing=meta.phase==='R4'?null:(await policies.engine(key).publishedPolicy({actorId:c.actorId,versionId:entry.versionId})).config;
    ensure(meta.phase==='R4'||entry.processing,'Published specialist settings are unavailable.');
   }else{
    ensure(entry.state==='DRAFT','Only current drafts can be configured automatically.');
    if(!d.activities.length)d={...d,activities:structuredClone(source.get(key).activities)};
    entry.definition=policies.preparedDefinition({definition:d,actorId:c.actorId,calendar,options:o,standard}).value;
    entry.processing=policies.processingFor(key,entry.definition,calendar,o);
   }
   entry.publishReady=true;
  }catch(e){blockers.push({profile:key,stage:'TEMPLATE',reason:safeError(e)});continue;}
  if(stage==='templates')continue;
  if(entry.state!=='PUBLISHED'&&stage==='schedules'){
   blockers.push({profile:key,stage:'TEMPLATE',reason:'Publish this template before creating recurring work.'});continue;
  }
  if(entry.onDemand)continue;
  const selected=eligible.filter(s=>!o.sellerIds||o.sellerIds.includes(s.Id));
  if(o.sellerIds)for(const sellerId of o.sellerIds)if(!selected.some(s=>s.Id===sellerId))blockers.push({profile:key,sellerId,stage:'ASSIGNMENT',reason:'Seller outside approved active bootstrap scope'});
  if(!selected.length){blockers.push({profile:key,stage:'ASSIGNMENT',reason:'No eligible sellers in the selected scope'});continue;}
  const pWithPermissions={...meta,permissions:policies.neededPermissions(key,entry.processing)};
  const routeRows=[],aspCounts=new Map();
  for(const s of selected){
   try{
    if(meta.phase==='R5'&&!entry.processing.catalogMonitoring)ensure(entry.processing.merchantMappings?.some(m=>m.sellerId===s.Id),'Existing Buy Box version lacks this seller merchant mapping.');
    if(meta.phase==='R6')ensure(entry.processing.marketplace==='amazon.in','Existing OOS version has a different marketplace.');
    if(meta.phase==='R7'){
     ensure(entry.state==='PUBLISHED','Publish ASP and import approved Accounting Central prices before enrollment.');
     const count=await env.db.transaction(async tx=>{
      await env.access.administrator(tx,c.actorId);
      const r=(await tx.request().input('version',env.sql.VarChar(50),entry.versionId).input('seller',env.sql.VarChar(50),s.Id).query("SELECT COUNT(DISTINCT b.CatalogId) n FROM dbo.PemsR7ApprovedBaselines b JOIN dbo.Asins a ON a.Id=b.CatalogId AND a.SellerId=b.SellerId AND a.AsinCode=b.AsinCode WHERE b.VersionId=@version AND b.SellerId=@seller AND b.EffectiveAtUtc<=SYSUTCDATETIME() AND a.Status='Active' AND ISNULL(a.SellerPauseOwned,0)=0")).recordset[0];
      return Number(r.n);
     });
     ensure(count>0,'Import currently effective Accounting Central approved-price rows before enrollment.');
     ensure(count<=200,'More than 200 approved ASINs for this seller. Current ASP assignment limit must be resolved.');
     aspCounts.set(s.Id,count);
    }
    const cacheKey=digest([s.Id,pWithPermissions.permissions,entry.definition.policy.assignment,entry.definition.policy.review]);
    if(!routeCache.has(cacheKey))routeCache.set(cacheKey,await routeFor(env,c.actorId,s.Id,pWithPermissions,entry.definition));
    const {routes,diagnostics}=routeCache.get(cacheKey);
    routeRows.push({sellerId:s.Id,routes,diagnostics});
   }catch(e){blockers.push({profile:key,sellerId:s.Id,stage:'ASSIGNMENT',reason:safeError(e)});}
  }
  const grouped=policies.groupRoutes(routeRows);
  for(const b of grouped.blocked)blockers.push({profile:key,stage:'ASSIGNMENT',...b});
  for(const group of grouped.groups){
   try{
    if(meta.phase==='R7')ensure(group.sellerIds.reduce((n,id)=>n+(aspCounts.get(id)||0),0)<=200,'Employee portfolio exceeds 200 approved ASP items per task. Resolve assignment capacity before enrollment.');
    const brandConfigs=await brandsFor(c,entry,group.sellerIds);
    const input=scheduleInput(c,calendar,entry,group,brandConfigs);
    const planned=buildPlan({input,definition:entry.definition,templateId:entry.templateId||'bootstrap-preview-template',calendar,now});
    ensure(planned.slots.some(s=>s.state==='PENDING'),'No future working occurrence in this range.');
    const overlap=collision(existing,{templateId:entry.templateId,profileKey:key,input:planned.config,slots:planned.slots});
    ensure(!overlap.block,overlap.block);
    entry.schedules.push({input:planned.config,slots:planned.slots.map(({localDate,atUtc,dueAtUtc,state,reason})=>({localDate,atUtc,dueAtUtc,state,reason})),reused:overlap.reused||null});
   }catch(e){blockers.push({profile:key,assigneeId:group.assigneeId,sellerIds:group.sellerIds,stage:'SCHEDULE',reason:safeError(e)});}
  }
 }
 // Flag overlapping/overbooked daily schedules across profiles for one person.
 // Published durations may differ from the suggested initial work budgets.
 const byDay=new Map();
 for(const e of entries)for(const scheduled of e.schedules)for(const slot of scheduled.slots.filter(x=>x.state==='PENDING')){
  const k=scheduled.input.assigneeId+'|'+slot.localDate;
  const a=byDay.get(k)||[];a.push({entry:e,schedule:scheduled,slot,minutes:e.definition.policy.deadlines.workingMinutes});byDay.set(k,a);
 }
 const conflicts=new Set();
 const dayMinutes=clockMinutes(calendar.definition.endLocal)-clockMinutes(calendar.definition.startLocal);
 for(const [key,work] of byDay){
  const total=work.reduce((n,x)=>n+x.minutes,0);
  const sorted=[...work].sort((a,b)=>a.slot.atUtc.localeCompare(b.slot.atUtc));
  const overlap=sorted.some((x,i)=>i>0&&Date.parse(x.slot.atUtc)<Date.parse(sorted[i-1].slot.dueAtUtc));
  if(total>dayMinutes||overlap){
   // Keep previously committed plans; do not add conflicting proposed plans.
   for(const x of work)if(!x.schedule.reused)conflicts.add(x.schedule);
   blockers.push({stage:'CAPACITY',employee:key.split('|')[0],date:key.split('|')[1],totalMinutes:total,availableMinutes:dayMinutes,reason:overlap?'Proposed work windows overlap. Stagger the schedule or reduce the approved durations.':'Proposed work exceeds the approved working day.'});
  }
 }
 for(const e of entries)e.schedules=e.schedules.filter(x=>!conflicts.has(x));
 const manifest={stage,config:c,calendar:{id:calendar.id,revision:calendar.revision,hash:calendar.hash},prepareMaster:prepare,masterPreviewHash:prepare?master.previewHash:null,entries,blockers};
 return {manifest,hash:digest(manifest),calendar};
}
function blockerSummary(blockers){
 const grouped=new Map();
 for(const b of blockers){const key=JSON.stringify([b.profile||null,b.stage,b.reason]);const row=grouped.get(key)||{profile:b.profile||null,stage:b.stage,reason:b.reason,count:0,sellerIds:new Set()};row.count++;for(const id of b.sellerIds||[])row.sellerIds.add(id);if(b.sellerId)row.sellerIds.add(b.sellerId);grouped.set(key,row);}
 return [...grouped.values()].map(({sellerIds,...row})=>({...row,affectedSellers:sellerIds.size}));
}
function summarize(plan){
 const m=plan.manifest;
 return {planHash:plan.hash,stage:m.stage,readOnly:true,calendar:m.calendar,prepareMaster:m.prepareMaster,
  blockerSummary:blockerSummary(m.blockers),
  summary:{published:m.entries.filter(e=>e.state==='PUBLISHED').length,readyToPublish:m.entries.filter(e=>e.state==='DRAFT'&&e.publishReady).length,templateBlockers:m.blockers.filter(b=>b.stage==='TEMPLATE').length,plannedSchedules:m.entries.reduce((n,e)=>n+e.schedules.length,0),assignmentBlockers:m.blockers.filter(b=>b.stage==='ASSIGNMENT').length,otherBlockers:m.blockers.filter(b=>!['TEMPLATE','ASSIGNMENT'].includes(b.stage)).length},
 templates:m.entries.map(e=>({profile:e.key,templateId:e.templateId,versionId:e.versionId,status:e.state,masterDraft:e.importNew,
  definitionHash:e.definition?contracts.hash(e.definition):null,standardSettings:e.definition?.policy??null,specialistSettings:e.processing,
  publishReady:e.publishReady===true,onDemand:e.onDemand,schedules:e.schedules.map(s=>({employee:s.input.assigneeId,supervisor:s.input.reviewerId,sellerIds:s.input.sellerIds,frequency:s.input.frequency,time:s.input.localTime,startDate:s.input.startDate,endDate:s.input.endDate,slots:s.slots.length,pending:s.slots.filter(x=>x.state==='PENDING').length,first:s.slots.find(x=>x.state==='PENDING')?.atUtc||null,existingPlan:s.reused}))})),blockers:m.blockers,
  liveProviderCertified:false,notes:['Source-proven and proposed settings are reviewed through this plan; no marketplace verification is certified.','Management and listing workflows default to on-demand. Change their frequency only for genuinely recurring work.','The existing scheduler creates future tasks; no worker is started and no past work is replayed by this script.']};
}
async function apply(env,plan,allowPartial){
 const m=plan.manifest,c=m.config,actorId=c.actorId;
 ensure(allowPartial||!m.blockers.length,'Plan contains blockers. Resolve them or explicitly approve --allow-partial.');
 let imported=new Map();
 if(m.prepareMaster&&m.stage!=='schedules'){
  const result=await core.prepareMaster({actorId,requestId:requestId('master',m.masterPreviewHash),expectedRevision:0,previewHash:m.masterPreviewHash});
  imported=new Map(result.profiles.map(p=>[p.profileKey,p]));
 }
 const results=[];
 for(const entry of m.entries){
  const result={profile:entry.key,templateId:entry.templateId,versionId:entry.versionId,status:'SKIPPED',schedules:[]};
  results.push(result);
  if(!entry.definition||m.stage==='schedules'&&entry.state!=='PUBLISHED')continue;
  try{
   const row=entry.importNew?imported.get(entry.key):entry;
   const tid=entry.importNew?row?.templateId:entry.templateId,vid=entry.importNew?row?.versionId:entry.versionId;
   ensure(tid&&vid,'Master import did not return the reviewed template version.');
   let saved=await core.getVersion({actorId,templateId:tid,versionId:vid});
   if(entry.importNew)ensure(saved.status==='DRAFT'&&saved.revision===0,'New master draft changed before setup.');
   else ensure(saved.hash===entry.recordHash&&saved.revision===entry.revision&&saved.status===entry.state,'Saved template changed. Create a fresh plan.');
   if(saved.status==='DRAFT'&&saved.hash!==contracts.hash(entry.definition)){
    saved=await core.updateDraft({actorId,templateId:tid,versionId:vid,expectedRevision:saved.revision,requestId:requestId('draft',[vid,saved.revision,contracts.hash(entry.definition)]),definition:entry.definition});
   }
   result.templateId=tid;result.versionId=vid;result.status=saved.status;
   if(!entry.publishReady)continue;
   if(saved.status==='DRAFT'&&m.stage!=='schedules'){
    const publication=policies.publicationArgs(entry.key,saved,actorId,requestId('pub',[vid,saved.revision,entry.processing]),entry.processing);
    const published=await policies.engine(entry.key).publish(publication);
    ensure(published.status==='PUBLISHED'&&published.versionId===vid,'Publication was not confirmed.');
    result.status='PUBLISHED';
   }
   if(m.stage==='templates')continue;
   for(const proposed of entry.schedules){
    const one={employee:proposed.input.assigneeId,sellerCount:proposed.input.sellerIds.length,status:'SKIPPED'};
    result.schedules.push(one);
    if(proposed.reused){one.status='EXISTING';one.planId=proposed.reused;continue;}
    try{
     const input={...proposed.input,versionId:vid};
     const preview=await schedules.preview({actorId,input});
     const actual=preview.slots.map(({localDate,atUtc,dueAtUtc,state,reason})=>({localDate,atUtc,dueAtUtc,state,reason}));
     ensure(digest(actual)===digest(proposed.slots),'Schedule dates or readiness changed. Create a fresh plan.');
     // A final read plus the scheduler's unique slot/receipt constraints protect
     // concurrent retries. Existing plans are not stopped or edited.
     const overlap=collision(await existingSlots(env,c),{templateId:tid,profileKey:entry.key,input:preview.config,slots:preview.slots});
     ensure(!overlap.block,overlap.block);
     if(overlap.reused){one.status='EXISTING';one.planId=overlap.reused;continue;}
     const created=await schedules.create({actorId,requestId:requestId('plan',[preview.config,preview.previewHash]),expectedRevision:0,input:preview.config,previewHash:preview.previewHash});
     one.status='SCHEDULED';one.planId=created.id;one.slotCount=created.slotCount;
    }catch(e){one.status='FAILED';one.reason=safeError(e);if(!allowPartial)throw e;}
   }
  }catch(e){
   result.error=safeError(e);
   if(!allowPartial){json({partialResults:results,stopped:true,message:'A later step failed. Earlier confirmed commits remain. Re-run plan before retrying.'});throw e;}
  }
 }
 const failed=m.blockers.length>0||results.some(r=>r.error||r.status!=='PUBLISHED'||r.schedules.some(s=>s.status==='FAILED'));
 json({applied:true,stage:m.stage,complete:!failed,results,blockers:m.blockers,liveProviderCertified:false,message:m.stage==='templates'?'Template publication is independent of scheduling. Review remaining template blockers, then plan recurring work with plan-schedules.':'Confirm the PM2 recurring worker is running. Scheduled tasks are created automatically at approved future slots; manual-only workflows can be assigned from Create Task.'});
 return failed?2:0;
}
async function run(argv=process.argv.slice(2)){
 const [action,file,a,b,...rest]=argv;
 const stages={'plan':'all','apply':'all','plan-templates':'templates','apply-templates':'templates','plan-schedules':'schedules','apply-schedules':'schedules'};
 const stage=stages[action],planning=action?.startsWith('plan');
 ensure((action==='init'||Object.hasOwn(stages,action))&&file&&!rest.length,'Usage: bootstrapTasks.js init <config.json> <adminId> [calendarId] | plan[-templates|-schedules] <config.json> | apply[-templates|-schedules] <config.json> <planHash> [--allow-partial]');
 const env=environment();
 try{
  if(action==='init'){ensure(a,'An actual authorized administrator ID is required.');return await init(env,file,a,b);}
  const c=configFrom(file);
  ensure(planning?!a&&!b:typeof a==='string'&&/^[a-f0-9]{64}$/.test(a)&&(!b||b==='--allow-partial'),'Provide the exact reviewed plan hash and optional --allow-partial.');
  const {applyStandardSettings}=await import(pathToFileURL(path.join(__dirname,'..','..','src','modules','tasks','utils','simpleTemplateSettings.mjs')).href);
  if(planning){const plan=await build(env,c,applyStandardSettings,new Date(),stage);json(summarize(plan));return plan.manifest.blockers.length?2:0;}
  // Serialize bootstrap applications. Existing canonical SQL guards and
  // scheduler uniqueness continue to protect concurrent application writes.
  const pool=await env.database.getPool(),lock=new env.sql.Transaction(pool);
  await lock.begin();
  try{
   const acquired=(await lock.request().query("DECLARE @n int; EXEC @n=sys.sp_getapplock @Resource='retailops:tasks-bootstrap:r33',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=1000; SELECT @n n;")).recordset[0]?.n;
   ensure(Number.isInteger(acquired)&&acquired>=0,'Another bootstrap apply is running. Re-plan after it finishes.');
   const plan=await build(env,c,applyStandardSettings,new Date(),stage);
   ensure(plan.hash===a,'Plan changed or was not approved. Run plan again, review the new hash, then apply.');
   return await apply(env,plan,b==='--allow-partial');
  }finally{await lock.rollback().catch(()=>{});}
 }finally{try{const p=await env.database.getPool();await p.close();}catch{/* Do not mask the task result. */}}
}
if(require.main===module)run().then(code=>{process.exitCode=code;}).catch(e=>{process.stderr.write(safeError(e)+'\n');process.exitCode=1;});
module.exports={validateConfig,initialConfig,collision,scheduleInput,requestId,digest,blockerSummary,summarize,run};
