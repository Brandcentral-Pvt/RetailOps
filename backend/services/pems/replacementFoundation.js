'use strict';
const taskRuntimeControl = require('../taskRuntimeControl');

const { createHash, randomUUID } = require('node:crypto');
const { validateWorkflowDefinition, buildExecutionPlan } = require('./templateWorkflow');
const { validateSchedule, STUDIO_VIEWS } = require('./replacementStudioDefinition');
const { projectExecution, validateReplacementConditions } = require('./replacementExecutionPlan');
const execution = require('./replacementExecutionPersistence');
const bbx=require('./replacementBuyBoxContract');
const bbxService=require('./replacementBuyBoxService');
const review=require('./replacementReviewPersistence');
const outbox=require('./replacementOutbox');
const error = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
const fail = (message) => error('TASK_FOUNDATION_INVALID', message, 400);
const deny = () => error('TASK_FOUNDATION_FORBIDDEN', 'Task operation is not authorized.', 403);
const id = (value) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,50}$/.test(value) || /^(all|none)$/i.test(value)) throw fail('A valid internal identifier is required.');
  return value;
};
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const grant = (actor, name) => Array.isArray(actor?.permissions) && (actor.permissions.includes('*') || actor.permissions.includes(name));
const uuid = () => randomUUID().replace(/-/g, '').slice(0,24);
function strictKeys(value, keys) {
  if (!plain(value) || Object.keys(value).some(k => !keys.includes(k))) throw fail('Unsupported definition property.');
}
function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (plain(v)) return Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])]));
  return v;
}
function definition(value, { publishing = false } = {}) {
  strictKeys(value, ['name','description','viewKey','marketplace','assigneeIds','reviewerId','slaHours','workflow','schedule','buyBox']);
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 180 ||
      (value.description !== undefined && (typeof value.description !== 'string' || value.description.length > 3000))) throw fail('Invalid template text.');
  // Only an existing trusted renderer is executable in this increment.
  // BBX-001 and other specialized adapters are added and tested later.
  if (!STUDIO_VIEWS.includes(value.viewKey) || value.marketplace !== 'amazon.in') throw fail('Unsupported studio view or marketplace.');
  if (value.schedule !== undefined) validateSchedule(value.schedule);
  if(value.viewKey==='BUY_BOX_V1'){if(value.buyBox===undefined)throw fail('Buy Box policy is required.');bbx.policy(value.buyBox);}
  else if(value.buyBox!==undefined)throw fail('Buy Box policy requires the dedicated Buy Box view.');
  if (!Array.isArray(value.assigneeIds) || value.assigneeIds.length < 1 || value.assigneeIds.length > 100) throw fail('Select 1 to 100 explicit assignees.');
  const assignees = value.assigneeIds.map(id);
  if (new Set(assignees).size !== assignees.length) throw fail('Duplicate assignee.');
  const reviewer = id(value.reviewerId);
  if (assignees.includes(reviewer)) throw fail('The reviewer must be independent.');
  if (!Number.isSafeInteger(value.slaHours) || value.slaHours < 1 || value.slaHours > 720) throw fail('Invalid SLA hours.');
  const validation = validateWorkflowDefinition(value.workflow);
  if (!validation.ok) throw Object.assign(fail('Invalid typed workflow.'), { validation });
  validateReplacementConditions(value.workflow);
  if (publishing && !executionEnabled() && value.workflow.phases.some(p => p.activities.some(a => a.visibleWhen))) {
    throw error('TASK_FOUNDATION_CONDITIONS_PENDING', 'Conditional execution is not enabled in this increment.');
  }
  const json = JSON.stringify(canonical({ ...value, description: value.description || '', assigneeIds: assignees.sort() }));
  if (Buffer.byteLength(json,'utf8') > 128*1024) throw fail('Definition exceeds 128 KiB.');
  return { value: JSON.parse(json), json, hash:createHash('sha256').update(json).digest('hex') };
}
function utc(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) throw fail('Use an exact UTC occurrence timestamp.');
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf()) || date.toISOString() !== value) throw fail('Invalid occurrence timestamp.');
  return date;
}
function revision(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 2147483646) throw fail('Invalid expected revision.');
  return value;
}
function enabled() {
  // No replacement admissions are authorized in production by Phase 1.
  return process.env.NODE_ENV !== 'production' &&
    process.env.PEMS_REPLACEMENT_FOUNDATION_ENABLED === 'true' &&
    process.env.PEMS_PIN_VIEW_SNAPSHOTS === 'true' &&
    process.env.PEMS_STRICT_ACTIVITY_GATES === 'true' &&
    process.env.PEMS_V2_EXECUTION_ENABLED === 'true';
}
function executionEnabled() {
  return enabled() && process.env.PEMS_REPLACEMENT_EXECUTION_ENABLED === 'true';
}
function reviewEnabled() {
  return executionEnabled() && process.env.PEMS_REPLACEMENT_REVIEW_ENABLED === 'true';
}
function requireExecution() {
  if(!executionEnabled())throw error('TASK_EXECUTION_DISABLED','Replacement execution is disabled.');
}
function requireEnabled() {
  if (!enabled()) throw error('TASK_FOUNDATION_DISABLED', 'Replacement foundation is disabled; later workflow and rollout gates are required.', 409);
}
function assertCapability(actor, permission) {
  if (!actor?.Id || !grant(actor, permission)) throw deny();
}
function assertPortfolio(actor, sellers, { security, explicitSeller, active = false }) {
  if (!actor?.Id || !Array.isArray(sellers) || sellers.length === 0) throw deny();
  for (const s of sellers) {
    if (!s?.Id || !s.Marketplace || (active && !s.IsActive)) throw deny();
    try { explicitSeller(actor,s.Id); security.assertMarket(actor,s.Marketplace); }
    catch { throw deny(); }
  }
}
function assertTask(actor, task, sellers, mode, deps) {
  assertCapability(actor,'tasks_view');
  assertPortfolio(actor,sellers,deps);
  if (mode === 'review') {
    assertCapability(actor,'tasks_approve');
    if (actor.Id === task.AssignedTo || (actor.Id !== task.ReviewerId && !deps.security.globalUser(actor))) throw deny();
  } else if (mode === 'execute') {
    assertCapability(actor,'tasks_execute');
    if (actor.Id !== task.AssignedTo) throw deny();
  } else if (mode === 'view') {
    if (actor.Id !== task.AssignedTo && !(actor.Id === task.ReviewerId && grant(actor,'tasks_approve')) &&
        !(deps.security.globalUser(actor) && grant(actor,'tasks_manage'))) throw deny();
  } else throw deny();
}

// Dependencies are injectable for disposable SQL tests. Production obtains the
// same effective access profile used by auth middleware, not a caller's role claim.
function makeFoundation({ sql, getPool, resolveAccessProfile, security, explicitSeller, createInstance, createTemplate, generateId = uuid }) {
  const deps = {security,explicitSeller};
  async function transaction(work) {
    const pool = await getPool();
    for (let n=0; n<3; n++) {
      const tx = new sql.Transaction(pool);
      await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try { const result=await work(tx); await tx.commit(); return result; }
      catch(e) {
        await tx.rollback().catch(()=>{});
        if (e.number !== 1205 || n === 2) throw e;
      }
    }
  }
  async function actor(tx, actorId) {
    const userId=id(actorId);
    const row=(await tx.request().input('actor',sql.VarChar(50),userId).query(
      "SELECT U.Id,U.RoleId,U.IsActive,U.ExtraPermissions,U.ExcludedPermissions,U.ForcePasswordReset,U.PasswordExpiresAt,U.IsFirstLogin,U.SetupCompletedAt,R.Name RoleName,R.DisplayName RoleDisplayName,R.IsActive RoleActive FROM dbo.Users U WITH(HOLDLOCK) JOIN dbo.Roles R WITH(HOLDLOCK) ON R.Id=U.RoleId WHERE U.Id=@actor;"
    )).recordset[0];
    if (!row?.IsActive || !row.RoleActive || row.ForcePasswordReset ||
        (row.IsFirstLogin && !row.SetupCompletedAt) ||
        (row.PasswordExpiresAt && new Date(row.PasswordExpiresAt) <= new Date())) throw deny();
    return {Id:row.Id,...await resolveAccessProfile(row,tx)};
  }
  async function administrator(tx, actorId) {
    const user=await actor(tx,actorId);
    assertCapability(user,'tasks_manage');
    // Template metadata is company-wide. A marketplace-restricted manager must
    // not retire or publish a template on behalf of every seller.
    try { security.assertGlobal(user); } catch { throw deny(); }
    return user;
  }
  async function lockTemplate(tx, templateId) {
    const row=(await tx.request().input('id',sql.VarChar(50),id(templateId))
      .query('SELECT Id,Name,IsActive,AutoAssign,RetiredAt,RetiredBy FROM dbo.PemsTaskTemplates WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id;')).recordset[0];
    if (!row) throw error('TASK_TEMPLATE_NOT_FOUND','Template not found.',404);
    return row;
  }
  function inactive(row) {
    if (row.RetiredAt) throw error('TASK_TEMPLATE_RETIRED','Template is retired.');
    if (row.IsActive || row.AutoAssign) throw error('TASK_LEGACY_TEMPLATE_ACTIVE','Disable the legacy template and its schedule before preparing a replacement.');
  }
  async function retireTemplate({templateId,actorId}) {
    return transaction(async tx=>{
      await taskRuntimeControl.assertAllowed('write', { transaction: tx });
      const user=await administrator(tx,actorId);
      const row=await lockTemplate(tx,templateId);
      if (row.RetiredAt) return {id:row.Id,retired:true,alreadyRetired:true,retiredAt:row.RetiredAt};
      const result=await tx.request().input('id',sql.VarChar(50),row.Id).input('actor',sql.VarChar(50),user.Id).query(
        'DECLARE @changed TABLE(RetiredAt datetime2(3)); UPDATE dbo.PemsTaskTemplates SET IsActive=0,AutoAssign=0,NextScheduledDate=NULL,RetiredAt=SYSUTCDATETIME(),RetiredBy=@actor,UpdatedAt=dbo.GetEnvDate() OUTPUT inserted.RetiredAt INTO @changed WHERE Id=@id AND RetiredAt IS NULL; SELECT RetiredAt FROM @changed;');
      if (result.recordset.length!==1) throw error('TASK_TEMPLATE_CONFLICT','Template retirement was not committed.');
      return {id:row.Id,retired:true,alreadyRetired:false,retiredAt:result.recordset[0].RetiredAt};
    });
  }
  async function insertDraft(tx,t,user,d) {
    const next=(await tx.request().input('tid',sql.VarChar(50),t.Id)
      .query('SELECT ISNULL(MAX(VersionNumber),0)+1 AS n FROM dbo.PemsTaskTemplateVersions WITH(UPDLOCK,HOLDLOCK) WHERE TemplateId=@tid;')).recordset[0].n;
    const versionId=generateId();
    await tx.request().input('id',sql.VarChar(50),versionId).input('tid',sql.VarChar(50),t.Id)
      .input('number',sql.Int,next).input('json',sql.NVarChar(sql.MAX),d.json)
      .input('hash',sql.Char(64),d.hash).input('actor',sql.VarChar(50),user.Id)
      .query("INSERT dbo.PemsTaskTemplateVersions(Id,TemplateId,VersionNumber,DefinitionJson,DefinitionHash,CreatedBy) VALUES(@id,@tid,@number,@json,@hash,@actor);");
    return {id:versionId,templateId:t.Id,version:next,revision:0,status:'DRAFT',hash:d.hash};
  }
  async function createDraft({templateId,actorId,definition:raw}) {
    requireEnabled(); const d=definition(raw);
    return transaction(async tx=>{
      await taskRuntimeControl.assertAllowed('write', { transaction: tx });
      const user=await administrator(tx,actorId);
      const t=await lockTemplate(tx,templateId);inactive(t);
      return insertDraft(tx,t,user,d);
    });
  }
  // New Studio identities are created inactive and versioned atomically.
  // Existing identities may be versioned via Studio only if they already have
  // replacement versions; arbitrary legacy/OOS conversion is not exposed.
  async function createStudioDraft({templateId,actorId,definition:raw}) {
    requireEnabled(); const d=definition(raw);
    return transaction(async tx=>{
      await taskRuntimeControl.assertAllowed('write', { transaction: tx });
      const user=await administrator(tx,actorId);
      let t;
      if(templateId != null){
        t=await lockTemplate(tx,templateId);inactive(t);
        const exists=(await tx.request().input('tid',sql.VarChar(50),t.Id)
          .query('SELECT TOP(1) Id FROM dbo.PemsTaskTemplateVersions WHERE TemplateId=@tid;')).recordset[0];
        if(!exists)throw error('TASK_STUDIO_LEGACY','Legacy templates cannot be converted through Studio.');
      }else{
        if(typeof createTemplate!=='function')throw error('TASK_STUDIO_UNAVAILABLE','Template creation is unavailable.');
        const created=await createTemplate({
          taskCode:'RPL-'+generateId().slice(0,16),name:d.value.name,description:d.value.description,
          frequency:'ONE_TIME',slaHours:d.value.slaHours,isActive:false,autoAssign:false,
          createdBy:user.Id,reviewRequired:true
        },{transaction:tx});
        t=await lockTemplate(tx,created.id);inactive(t);
      }
      return insertDraft(tx,t,user,d);
    });
  }
  async function listStudioVersions({actorId,page=1,limit=25,templateId}) {
    requireEnabled();
    if(!Number.isSafeInteger(page)||page<1||page>100000||!Number.isSafeInteger(limit)||limit<1||limit>100)throw fail('Invalid pagination.');
    return transaction(async tx=>{
      await administrator(tx,actorId);
      const filter=templateId==null?null:id(templateId);
      const request=()=>tx.request().input('templateId',sql.VarChar(50),filter);
      const count=(await request().query('SELECT COUNT_BIG(*) n FROM dbo.PemsTaskTemplateVersions WHERE (@templateId IS NULL OR TemplateId=@templateId);')).recordset[0].n;
      const rows=(await request().input('skip',sql.Int,(page-1)*limit).input('take',sql.Int,limit)
        .query("SELECT v.Id id,v.TemplateId templateId,v.VersionNumber version,v.Revision revision,v.Status status,v.DefinitionHash hash,v.CreatedAtUtc createdAt,v.PublishedAtUtc publishedAt,t.RetiredAt retiredAt,JSON_VALUE(v.DefinitionJson,'$.name') name,JSON_VALUE(v.DefinitionJson,'$.viewKey') viewKey FROM dbo.PemsTaskTemplateVersions v JOIN dbo.PemsTaskTemplates t ON t.Id=v.TemplateId WHERE (@templateId IS NULL OR v.TemplateId=@templateId) ORDER BY v.CreatedAtUtc DESC,v.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;")).recordset;
      return {versions:rows,pagination:{page,limit,total:Number(count)}};
    });
  }
  async function getStudioVersion({actorId,templateId,versionId}) {
    requireEnabled();
    return transaction(async tx=>{
      await administrator(tx,actorId);
      const t=await lockTemplate(tx,templateId);
      const v=await getVersion(tx,t.Id,versionId);
      return {id:v.Id,templateId:t.Id,version:v.VersionNumber,revision:v.Revision,status:v.Status,hash:v.DefinitionHash,retiredAt:t.RetiredAt,definition:persisted(v,false)};
    });
  }
  async function validateAssignments(tx,manager,d) {
    const reviewer=await actor(tx,d.reviewerId);
    assertCapability(reviewer,'tasks_view');assertCapability(reviewer,'tasks_approve');
    let portfolioCount=0;
    for(const a of d.assigneeIds){
      const executor=await actor(tx,a);
      assertCapability(executor,'tasks_view');assertCapability(executor,'tasks_execute');
      const sellers=await portfolio(tx,executor,d.marketplace);
      for(const u of [manager,reviewer])assertPortfolio(u,sellers,{...deps,active:true});
      if(d.viewKey==='BUY_BOX_V1')bbx.assertMappings(d.buyBox,sellers);
      portfolioCount+=sellers.length;
    }
    return {assigneeCount:d.assigneeIds.length,portfolioCount};
  }
  async function previewStudioDefinition({actorId,definition:raw}) {
    requireEnabled();
    return transaction(async tx=>{
      const manager=await administrator(tx,actorId);
      const d=definition(raw);
      const scope=await validateAssignments(tx,manager,d.value);
      let publicationBlock=null;
      try{definition(d.value,{publishing:true});}catch(e){publicationBlock={code:e.code,message:e.message};}
      return {definition:d.value,hash:d.hash,plan:buildExecutionPlan(d.value.workflow),scope,publishable:!publicationBlock,publicationBlock,schedulingActive:false};
    });
  }
  async function getVersion(tx,templateId,versionId) {
    const v=(await tx.request().input('tid',sql.VarChar(50),id(templateId)).input('vid',sql.VarChar(50),id(versionId))
      .query('SELECT * FROM dbo.PemsTaskTemplateVersions WITH(UPDLOCK,HOLDLOCK) WHERE TemplateId=@tid AND Id=@vid;')).recordset[0];
    if (!v) throw error('TASK_VERSION_NOT_FOUND','Template version not found.',404);
    return v;
  }
  function persisted(v,publishing=true) {
    let parsed;try {parsed=JSON.parse(v.DefinitionJson);}catch{throw error('TASK_VERSION_INVALID','Stored version is invalid.');}
    const d=definition(parsed,{publishing});
    if (d.hash!==v.DefinitionHash || d.json!==v.DefinitionJson) throw error('TASK_VERSION_INVALID','Stored version integrity check failed.');
    return d.value;
  }
  async function updateDraft({templateId,versionId,actorId,expectedRevision,definition:raw}) {
    requireEnabled(); revision(expectedRevision);const d=definition(raw);
    return transaction(async tx=>{
      await taskRuntimeControl.assertAllowed('write', { transaction: tx });
      await administrator(tx,actorId);
      const t=await lockTemplate(tx,templateId);inactive(t);
      const v=await getVersion(tx,t.Id,versionId);
      if(v.Status!=='DRAFT' || v.Revision!==expectedRevision) throw error('TASK_VERSION_CONFLICT','The draft changed or was published.');
      const res=await tx.request().input('vid',sql.VarChar(50),v.Id).input('rev',sql.Int,expectedRevision)
        .input('json',sql.NVarChar(sql.MAX),d.json).input('hash',sql.Char(64),d.hash)
        .query("DECLARE @changed TABLE(Revision int); UPDATE dbo.PemsTaskTemplateVersions SET DefinitionJson=@json,DefinitionHash=@hash,Revision=Revision+1 OUTPUT inserted.Revision INTO @changed WHERE Id=@vid AND Status='DRAFT' AND Revision=@rev; SELECT Revision FROM @changed;");
      if(res.recordset.length!==1)throw error('TASK_VERSION_CONFLICT','The draft changed.');
      return {id:v.Id,revision:res.recordset[0].Revision,hash:d.hash,status:'DRAFT'};
    });
  }
  async function publishVersion({templateId,versionId,actorId,expectedRevision}) {
    requireEnabled();revision(expectedRevision);
    return transaction(async tx=>{
      await taskRuntimeControl.assertAllowed('write', { transaction: tx });
      const user=await administrator(tx,actorId);
      const t=await lockTemplate(tx,templateId);inactive(t);
      const v=await getVersion(tx,t.Id,versionId);
      const d=persisted(v);
      if(v.Revision!==expectedRevision)throw error('TASK_VERSION_CONFLICT','The draft changed.');
      if(v.Status==='PUBLISHED')return {id:v.Id,version:v.VersionNumber,status:'PUBLISHED',alreadyPublished:true};
      await validateAssignments(tx,user,d);
      const res=await tx.request().input('vid',sql.VarChar(50),v.Id).input('rev',sql.Int,expectedRevision).input('actor',sql.VarChar(50),user.Id)
        .query("DECLARE @changed TABLE(Id varchar(50)); UPDATE dbo.PemsTaskTemplateVersions SET Status='PUBLISHED',PublishedBy=@actor,PublishedAtUtc=SYSUTCDATETIME() OUTPUT inserted.Id INTO @changed WHERE Id=@vid AND Status='DRAFT' AND Revision=@rev; SELECT Id FROM @changed;");
      if(res.recordset.length!==1)throw error('TASK_VERSION_CONFLICT','Publication was not committed.');
      return {id:v.Id,version:v.VersionNumber,status:'PUBLISHED',alreadyPublished:false};
    });
  }
  async function portfolio(tx, user, marketplace) {
    const ids=[...new Set((user.assignedSellers||[]).map(id))];
    if (!ids.length || ids.length>1000) throw error('TASK_PORTFOLIO_UNAVAILABLE','The assignee has no eligible bounded seller portfolio.');
    const rows=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(ids))
      .query('SELECT Id,Name,Marketplace,IsActive FROM dbo.Sellers WITH(HOLDLOCK) WHERE Id IN(SELECT value FROM OPENJSON(@ids)) ORDER BY Id;')).recordset;
    const eligible=rows.filter(s=>s.IsActive && security.market(s.Marketplace)===marketplace &&
      (!security.marketScope(user)||security.marketScope(user).includes(marketplace)));
    if(!eligible.length)throw error('TASK_PORTFOLIO_UNAVAILABLE','The assignee has no eligible active seller portfolio.');
    assertPortfolio(user,eligible,{...deps,active:true});return eligible;
  }
  async function taskPortfolio(tx,taskId) {
    const rows=(await tx.request().input('tid',sql.VarChar(50),taskId)
      .query('SELECT b.SellerId AS Id,b.MarketplaceSnapshot,s.Marketplace,s.IsActive FROM dbo.PemsTaskBrands b LEFT JOIN dbo.Sellers s ON s.Id=b.SellerId WHERE b.TaskInstanceId=@tid ORDER BY b.SellerId;')).recordset;
    if(rows.some(s=>!s.MarketplaceSnapshot || security.market(s.Marketplace)!==s.MarketplaceSnapshot))throw deny();
    return rows;
  }
  async function admitOccurrence({templateId,versionId,actorId,assigneeId,occurrenceAtUtc,release=false}) {
    requireEnabled();if(release)requireExecution();id(assigneeId);const when=utc(occurrenceAtUtc);
    return transaction(async tx=>{
      await taskRuntimeControl.assertAllowed('admit', { transaction: tx });
      const manager=await administrator(tx,actorId);
      const t=await lockTemplate(tx,templateId);inactive(t);
      const v=await getVersion(tx,t.Id,versionId);
      if(v.Status!=='PUBLISHED')throw error('TASK_VERSION_UNPUBLISHED','Only a published version may be pinned.');
      const d=persisted(v);
      if(!d.assigneeIds.includes(assigneeId))throw deny();
      const executor=await actor(tx,assigneeId);assertCapability(executor,'tasks_view');assertCapability(executor,'tasks_execute');
      const reviewer=await actor(tx,d.reviewerId);assertCapability(reviewer,'tasks_view');assertCapability(reviewer,'tasks_approve');
      const existing=(await tx.request().input('tid',sql.VarChar(50),t.Id).input('when',sql.DateTime2(3),when).input('who',sql.VarChar(50),assigneeId)
        .query('SELECT Id,ReplacementVersionId,ReviewerId,AssignedTo,Status,ReplacementRevision FROM dbo.PemsTaskInstances WITH(UPDLOCK,HOLDLOCK) WHERE TemplateId=@tid AND ReplacementOccurrenceUtc=@when AND ReplacementOriginalAssigneeId=@who AND ReplacementVersionId IS NOT NULL;')).recordset[0];
      if(existing){
        const pinned=await taskPortfolio(tx,existing.Id);
        if(existing.AssignedTo!==executor.Id)throw deny();
        const pinnedReviewer=await actor(tx,existing.ReviewerId);assertCapability(pinnedReviewer,'tasks_view');assertCapability(pinnedReviewer,'tasks_approve');
        for(const u of [manager,executor,pinnedReviewer])assertPortfolio(u,pinned,{...deps,active:release});
        if(release && existing.Status==='DRAFT'){
          if(existing.ReplacementVersionId!==v.Id)throw error('TASK_VERSION_CONFLICT','Existing occurrence pins another version.');
          await execution.grantWrite(tx,sql,existing.Id);await execution.release(tx,sql,generateId,existing,manager.Id);await execution.revokeWrite(tx,sql,existing.Id);
        }
        return {id:existing.Id,versionId:existing.ReplacementVersionId,reused:true,status:release&&existing.Status==='DRAFT'?'ASSIGNED':existing.Status};
      }
      const sellers=await portfolio(tx,executor,d.marketplace);
      for(const u of [manager,reviewer])assertPortfolio(u,sellers,{...deps,active:true});
      if(d.viewKey==='BUY_BOX_V1')bbx.assertMappings(d.buyBox,sellers);
      const view={viewKey:d.viewKey,schemaVersion:'2.0',definitionVersion:v.VersionNumber,tabs:[],workflow:d.workflow,...(d.viewKey==='BUY_BOX_V1'?{buyBox:d.buyBox}:{})};
      // One canonical task creation routine; no second writable task lifecycle.
      // Keep the occurrence in DRAFT until the replacement execution UI exists.
      const created=await createInstance({
        templateId:t.Id,title:d.name,description:d.description,status:'DRAFT',
        assignedTo:assigneeId,reviewerId:d.reviewerId,createdBy:manager.Id,
        frequency:'ONE_TIME',slaHours:d.slaHours,dueDate:new Date(when.valueOf()+d.slaHours*3600000),
        source:'REPLACEMENT',sourceId:v.Id,brands:sellers.map(s=>({id:s.Id,name:s.Name,marketplace:d.marketplace})),
        sellerName:sellers.length===1?sellers[0].Name:sellers.length+' sellers'
      },{transaction:tx,replacement:{versionId:v.Id,occurrence:when,originalAssigneeId:assigneeId,view}});
      // Snapshot eligible internal catalog rows in one set-based statement.
      // Catalog records are not mutated. Historical item identities survive
      // changes to ASIN codes, product brands and later catalog deletion.
      const itemResult=await tx.request().input('task',sql.VarChar(50),created.id).input('market',sql.VarChar(50),d.marketplace).input('signal',sql.VarChar(40),d.viewKey==='BUY_BOX_V1'?'BUY_BOX':'MONITOR')
        .query("INSERT dbo.PemsTaskCatalogItems(Id,TaskInstanceId,SellerId,Marketplace,CatalogId,AsinCode,Brand,SignalCode) SELECT CONVERT(varchar(36),NEWID()),@task,a.SellerId,@market,a.Id,a.AsinCode,LEFT(a.Brand,255),@signal FROM dbo.Asins a JOIN dbo.PemsTaskBrands b ON b.SellerId=a.SellerId AND b.TaskInstanceId=@task WHERE a.Status='Active' AND ISNULL(a.SellerPauseOwned,0)=0 AND a.AsinCode IS NOT NULL AND LTRIM(RTRIM(a.AsinCode))<>'';");
      if(release)await execution.release(tx,sql,generateId,{Id:created.id,Status:'DRAFT',ReplacementRevision:0},manager.Id);
      await execution.revokeWrite(tx,sql,created.id);
      return {id:created.id,versionId:v.Id,reused:false,catalogItems:itemResult.rowsAffected[0]||0,status:release?'ASSIGNED':'DRAFT'};
    });
  }
  async function getOccurrence({taskId,actorId,page=1,limit=50}) {
    requireEnabled();id(taskId);
    if(!Number.isSafeInteger(page)||page<1||page>1000000||!Number.isSafeInteger(limit)||limit<1||limit>200)throw fail('Invalid pagination.');
    return transaction(async tx=>{
      const user=await actor(tx,actorId);
      const task=(await tx.request().input('tid',sql.VarChar(50),taskId)
        .query('SELECT Id,TemplateId,AssignedTo,ReviewerId,Status,ReplacementVersionId,ReplacementOccurrenceUtc FROM dbo.PemsTaskInstances WHERE Id=@tid AND ReplacementVersionId IS NOT NULL;')).recordset[0];
      if(!task)throw error('TASK_NOT_FOUND','Task not found.',404);
      const sellers=await taskPortfolio(tx,taskId);
      assertTask(user,task,sellers,'view',deps);
      const count=(await tx.request().input('tid',sql.VarChar(50),taskId).query('SELECT COUNT_BIG(*) total FROM dbo.PemsTaskCatalogItems WHERE TaskInstanceId=@tid;')).recordset[0].total;
      const items=(await tx.request().input('tid',sql.VarChar(50),taskId).input('skip',sql.Int,(page-1)*limit).input('take',sql.Int,limit)
        .query('SELECT Id,SellerId,Marketplace,CatalogId,AsinCode,Brand,SignalCode FROM dbo.PemsTaskCatalogItems WHERE TaskInstanceId=@tid ORDER BY SellerId,Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;')).recordset;
      return {task,items,pagination:{page,limit,total:Number(count)}};
    });
  }
  // Phase 3 read-only increment: never release frozen draft occurrences.
  async function employeeWorkspaceStatus({actorId}){
    if(!enabled())return {enabled:false};
    return transaction(async tx=>{
      const user=await actor(tx,actorId);
      assertCapability(user,'tasks_view');assertCapability(user,'tasks_execute');
      return {enabled:true,executionEnabled:executionEnabled(),reviewEnabled:reviewEnabled()};
    });
  }
  async function listEmployeeWorkspace({actorId,page=1,limit=25}){
    requireEnabled();
    if(!Number.isSafeInteger(page)||page<1||page>100000||!Number.isSafeInteger(limit)||limit<1||limit>100)throw fail('Invalid pagination.');
    return transaction(async tx=>{
      const user=await actor(tx,actorId);
      assertCapability(user,'tasks_view');assertCapability(user,'tasks_execute');
      let sellers;
      try{sellers=await portfolio(tx,user,'amazon.in');}catch(e){
        if(e.code!=='TASK_PORTFOLIO_UNAVAILABLE')throw e;
        return {tasks:[],pagination:{page,limit,total:0},executionEnabled:executionEnabled(),reviewEnabled:reviewEnabled()};
      }
      const make=()=>tx.request().input('uid',sql.VarChar(50),user.Id).input('allowed',sql.NVarChar(sql.MAX),JSON.stringify(sellers.map(s=>s.Id)));
      // Full-portfolio predicate: do not return counts or details for a task
      // with even one revoked or mismatched seller assignment.
      const where="i.AssignedTo=@uid AND i.ReplacementVersionId IS NOT NULL AND EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=i.Id) AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=i.Id AND (b.MarketplaceSnapshot IS NULL OR b.MarketplaceSnapshot<>'amazon.in' OR NOT EXISTS(SELECT 1 FROM OPENJSON(@allowed) j WHERE j.value=b.SellerId)))";
      const total=(await make().query('SELECT COUNT_BIG(*) n FROM dbo.PemsTaskInstances i WHERE '+where+';')).recordset[0].n;
      const rows=(await make().input('skip',sql.Int,(page-1)*limit).input('take',sql.Int,limit)
        .query('SELECT i.Id id,i.Title title,i.Status status,i.ReviewStatus reviewStatus,i.ReplacementRevision revision,i.DueDate dueDate,i.ReplacementVersionId versionId,i.ReplacementOccurrenceUtc occurrenceAt,(SELECT COUNT(*) FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=i.Id) portfolioCount FROM dbo.PemsTaskInstances i WHERE '+where+' ORDER BY i.DueDate,i.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;')).recordset;
      return {tasks:rows,pagination:{page,limit,total:Number(total)},executionEnabled:executionEnabled(),reviewEnabled:reviewEnabled()};
    });
  }
  async function lockEmployeeTask(tx,user,taskId){
    const task=(await tx.request().input('tid',sql.VarChar(50),id(taskId)).query('SELECT Id,AssignedTo,ReviewerId,Status,ReviewStatus,Title,Description,DueDate,ReplacementVersionId,ReplacementRevision,ReplacementReworkAfterRevision,ViewDefinitionSnapshot FROM dbo.PemsTaskInstances WITH(UPDLOCK,HOLDLOCK) WHERE Id=@tid AND ReplacementVersionId IS NOT NULL;')).recordset[0];
    if(!task)throw error('TASK_NOT_FOUND','Task not found.',404);
    const sellers=await taskPortfolio(tx,taskId);
    assertTask(user,task,sellers,'execute',{...deps,active:true});
    const eligible=await portfolio(tx,user,'amazon.in'),allowed=new Set(eligible.map(s=>s.Id));
    if(sellers.some(s=>!allowed.has(s.Id)))throw deny();
    return {task,sellers};
  }
  async function getEmployeeWorkspace({actorId,taskId}){
    requireEnabled();id(taskId);
    return transaction(async tx=>{
      const user=await actor(tx,actorId);
      const {task,sellers}=await lockEmployeeTask(tx,user,taskId);
      const plan=projectExecution(task.ViewDefinitionSnapshot,await execution.loadRows(tx,sql,taskId));
      const evidence=(await tx.request().input('tid',sql.VarChar(50),taskId).query('SELECT e.Id id,e.ActivityId activityId,e.FileName name,e.FileSize size,e.MimeType mime,CASE WHEN e.ReplacementEvidenceEpoch=a.ReplacementEvidenceEpoch THEN 1 ELSE 0 END currentEpoch FROM dbo.PemsEvidence e JOIN dbo.PemsActivities a ON a.Id=e.ActivityId AND a.TaskInstanceId=e.TaskInstanceId JOIN dbo.PemsReplacementEvidenceBlobs b ON b.EvidenceId=e.Id WHERE e.TaskInstanceId=@tid ORDER BY e.Id;')).recordset;
      const visibleIds=new Set(plan.phases.flatMap(p=>p.activities).filter(a=>a.visibility==='VISIBLE').map(a=>a.activityId));
      const submission=(await tx.request().input('tid',sql.VarChar(50),taskId).query('SELECT TOP(1) Id id,Revision revision,SubmittedAtUtc submittedAt FROM dbo.PemsReplacementSubmissions WHERE TaskInstanceId=@tid ORDER BY Revision DESC;')).recordset[0]||null;
      const reviews=await review.projection(tx,sql,task,submission?.id,reviewEnabled(),false);
      return {task:{id:task.Id,title:task.Title,description:task.Description,status:task.Status,reviewStatus:task.ReviewStatus,dueDate:task.DueDate,versionId:task.ReplacementVersionId,revision:task.ReplacementRevision},portfolioCount:sellers.length,plan,evidence:evidence.filter(e=>visibleIds.has(e.activityId)),submission,
        review:{...reviews,canStartRework:reviews.canStartRework&&executionEnabled()},executionEnabled:executionEnabled()};
    });
  }
  async function employeeReviewHistory({actorId,taskId,page,limit}){
    requireEnabled();id(taskId);
    return transaction(async tx=>{
      const user=await actor(tx,actorId);await lockEmployeeTask(tx,user,taskId);
      return review.history(tx,sql,taskId,{page,limit});
    });
  }
  async function employeeEvents({actorId,cursor,limit}){
    requireEnabled();outbox.input(cursor,limit);
    return transaction(async tx=>{
      const user=await actor(tx,actorId);assertCapability(user,'tasks_view');assertCapability(user,'tasks_execute');
      let sellers=[];
      try{sellers=await portfolio(tx,user,'amazon.in');}catch(e){if(e.code!=='TASK_PORTFOLIO_UNAVAILABLE')throw e;}
      const scoped=()=>({request:tx.request().input('uid',sql.VarChar(50),user.Id).input('allowed',sql.NVarChar(sql.MAX),JSON.stringify(sellers.map(s=>s.Id))),
        where:"i.AssignedTo=@uid AND i.ReplacementVersionId IS NOT NULL AND EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=i.Id) AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=i.Id AND (b.MarketplaceSnapshot IS NULL OR b.MarketplaceSnapshot<>'amazon.in' OR NOT EXISTS(SELECT 1 FROM OPENJSON(@allowed) j WHERE j.value=b.SellerId)))"});
      return outbox.read(tx,sql,user.Id,{cursor,limit},scoped);
    });
  }
  async function getBuyBoxWorkspace({actorId,taskId,query}){
    requireEnabled();id(taskId);
    return transaction(async tx=>{
      const user=await actor(tx,actorId);
      const {task}=await lockEmployeeTask(tx,user,taskId);
      return bbxService.workspace(tx,sql,task,query);
    });
  }
  async function getBuyBoxItemHistory({actorId,taskId,itemId}){
    requireEnabled();id(taskId);id(itemId);
    return transaction(async tx=>{
      const user=await actor(tx,actorId);
      const {task}=await lockEmployeeTask(tx,user,taskId);
      return bbxService.history(tx,sql,task,itemId);
    });
  }
  async function employeeCommand({actorId,taskId,command}){
    requireExecution();id(taskId);
    const input=execution.commandInput(command);
    return transaction(async tx=>{
      await taskRuntimeControl.assertAllowed('write', { transaction: tx });
      const user=await actor(tx,actorId);
      const {task,sellers}=await lockEmployeeTask(tx,user,taskId);
      if(input.raw.command==='SUBMIT'){
        const reviewer=await actor(tx,task.ReviewerId);
        assertTask(reviewer,task,sellers,'review',{...deps,active:true});
      }
      return execution.execute(tx,sql,generateId,task,user.Id,input,await execution.loadRows(tx,sql,taskId));
    });
  }
  async function downloadEmployeeEvidence({actorId,taskId,evidenceId}){
    requireEnabled();id(taskId);id(evidenceId);
    return transaction(async tx=>{
      const user=await actor(tx,actorId);await lockEmployeeTask(tx,user,taskId);
      const row=(await tx.request().input('tid',sql.VarChar(50),taskId).input('eid',sql.VarChar(50),evidenceId).query('SELECT e.FileName name,b.Content bytes FROM dbo.PemsEvidence e JOIN dbo.PemsReplacementEvidenceBlobs b ON b.EvidenceId=e.Id WHERE e.Id=@eid AND e.TaskInstanceId=@tid;')).recordset[0];
      if(!row)throw error('TASK_EVIDENCE_NOT_FOUND','Evidence not found.',404);
      return row;
    });
  }
  return {retireTemplate,createDraft,updateDraft,publishVersion,admitOccurrence,getOccurrence,createStudioDraft,listStudioVersions,getStudioVersion,previewStudioDefinition,employeeWorkspaceStatus,listEmployeeWorkspace,getEmployeeWorkspace,employeeCommand,downloadEmployeeEvidence,getBuyBoxWorkspace,getBuyBoxItemHistory,employeeEvents,employeeReviewHistory};
}
let live;
function service(){
  if(!live){
    const db=require('../../database/db');
    live=makeFoundation({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,
      security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller,
      createTemplate:(...args)=>require('./pemsService').createTemplate(...args),
      createInstance:(...args)=>require('./pemsService').createInstance(...args)});
  }
  return live;
}
module.exports={definition,utc,enabled,executionEnabled,reviewEnabled,assertCapability,assertPortfolio,assertTask,makeFoundation,
  retireTemplate:(args)=>service().retireTemplate(args),
  createDraft:(args)=>service().createDraft(args),updateDraft:(args)=>service().updateDraft(args),
  publishVersion:(args)=>service().publishVersion(args),admitOccurrence:(args)=>service().admitOccurrence(args),
  getOccurrence:(args)=>service().getOccurrence(args),
  createStudioDraft:(args)=>service().createStudioDraft(args),
  listStudioVersions:(args)=>service().listStudioVersions(args),
  getStudioVersion:(args)=>service().getStudioVersion(args),
  previewStudioDefinition:(args)=>service().previewStudioDefinition(args),
  employeeWorkspaceStatus:(args)=>service().employeeWorkspaceStatus(args),
  listEmployeeWorkspace:(args)=>service().listEmployeeWorkspace(args),
  getEmployeeWorkspace:(args)=>service().getEmployeeWorkspace(args),
  employeeEvents:(args)=>service().employeeEvents(args),employeeReviewHistory:(args)=>service().employeeReviewHistory(args),
  employeeCommand:(args)=>service().employeeCommand(args),downloadEmployeeEvidence:(args)=>service().downloadEmployeeEvidence(args),getBuyBoxWorkspace:(args)=>service().getBuyBoxWorkspace(args),getBuyBoxItemHistory:(args)=>service().getBuyBoxItemHistory(args)};
