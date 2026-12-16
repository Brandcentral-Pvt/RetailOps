'use strict';
const routingPolicy=require('./r25RoutingPolicy');
const r25Scope=require('./r25Scope');
const {assertAssignmentRouting,assertCurrentOwner}=require('./assignmentRouting');
const sharedEvidence=require('./evidenceStorage');
const {scanEvidence:defaultScanEvidence}=require('./evidenceScanner');
const {assertAdmissionContext}=require('./r18AdmissionContext');

// DLY-009 Management Requests. The PEMS instance remains the only lifecycle
// state. R4 records are scoped, version-pinned and immutable where appropriate.
// No recurrence, marketplace write or automatic completion is implied by DLY.
const { randomUUID, createHash } = require('node:crypto');
const contracts = require('./canonicalContracts');
const { makePersistence, invalid, conflict, missing, forbidden, pagination, boundedText } = require('./corePersistence');
const { makeAccess, assertTask, assertCapability, grant } = require('./currentAccess');
const { makeControl } = require('../taskRuntimeControl');
const { grantWrite, revokeWrite, evidenceFile } = require('../pems/replacementExecutionPersistence');
const { TABLES, IMMUTABLE } = require('../../migrations/123_tasks_r4_management');
const { makeHandoffs } = require('./coreHandoffs');
const outbox = require('../pems/replacementOutbox');
const guidedPolicy=require('./guidedActivityPolicy');
const guidedStorage=require('./guidedActivityStorage');

const enabled = () => process.env.TASKS_R4_MANAGEMENT_ENABLED === 'true';
const CATEGORIES = Object.freeze([
  'GENERAL', 'RC_NEW_BRAND', 'RC_INVENTORY', 'VENDOR_COST_CHECK', 'DEAL_SUBMISSION',
  'PICKUP_ADDRESS', 'LMS_TRAINING', 'STATUS_SHARING', 'OTHER',
]);
const KINDS = Object.freeze(['TEXT','DATE','BOOLEAN','DECIMAL']);
const id = () => randomUUID().replace(/-/g, '').slice(0, 24);
const hash = value => createHash('sha256').update(value).digest('hex');
const valid = value => typeof value === 'string' && value.length >= 1 && value.length <= 3000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const strict = (value, keys, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) throw invalid('Invalid ' + label + ' fields.');
  return value;
};
const utc = input => {
  const value = contracts.utc(input);
  if (new Date(value).getTime() < Date.now() - 60000) throw invalid('Assignment due time must be in the future.');
  return value;
};
function output(input, kind, required) {
  if (input === null && !required) return null;
  strict(input, ['value'], 'deliverable');
  if (kind === 'TEXT' && (!valid(input.value) || !input.value.trim())) throw invalid('Provide the requested text deliverable.');
  if (kind === 'DATE' && (typeof input.value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.value) || !Number.isFinite(Date.parse(input.value)) || new Date(input.value+'T00:00:00.000Z').toISOString().slice(0,10)!==input.value)) throw invalid('Provide an ISO date deliverable.');
  if (kind === 'BOOLEAN' && typeof input.value !== 'boolean') throw invalid('Provide an explicit true or false result.');
  if (kind === 'DECIMAL' && (typeof input.value !== 'number' || !Number.isFinite(input.value))) throw invalid('Provide a finite numeric result.');
  return { value: input.value };
}

function makeManagementR4({ sql, getPool, resolveAccessProfile, security, explicitSeller, generateId = id, control, scanEvidence=defaultScanEvidence } = {}) {
  const db = makePersistence({ sql, getPool, generateId });
  const access = makeAccess({ sql, resolveAccessProfile, security, explicitSeller, id: contracts.id });
  const runtime = control || makeControl({ sql, getPool, isEnabled: () => true });
  const dependencies = { security, explicitSeller };
  const gate = () => { if (!enabled()) throw Object.assign(new Error('R4 management work is not enabled.'), { code: 'TASKS_CORE_DISABLED', status: 409 }); };
  async function schema(tx) {
    await db.schemaReady(tx);
    const guards = [
      ...TABLES.map(table => ({ table, trigger: 'TR_TasksControl_' + table })),
      ...IMMUTABLE.map(table => ({ table, trigger: 'TR_R4Immutable_' + table })),
      { table: 'PemsR4ManagementDrafts', trigger: 'TR_R4DraftIdentity' },
      { table: 'PemsTaskTemplateVersions', trigger: 'TR_TaskCanonicalVersion' },
      { table: 'PemsTaskInstances', trigger: 'TR_TaskCanonicalInstance_NoAdmission' },
    ];
    try {
      const check = (await tx.request()
        .input('migration', sql.NVarChar(200), '123_tasks_r4_management.js')
        .input('tables', sql.NVarChar(sql.MAX), JSON.stringify(TABLES))
        .input('guards', sql.NVarChar(sql.MAX), JSON.stringify(guards)).query(`
        IF OBJECT_ID('dbo.SchemaMigrations','U') IS NULL SELECT 0 AS ready;
        ELSE SELECT CASE
          WHEN NOT EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration)
            OR EXISTS(SELECT 1 FROM OPENJSON(@tables) j WHERE OBJECT_ID(N'dbo.'+j.value,'U') IS NULL)
            OR EXISTS(SELECT 1 FROM OPENJSON(@guards) WITH([table] sysname,[trigger] sysname) g
              LEFT JOIN sys.triggers tr ON tr.name=g.[trigger]
                AND tr.parent_id=OBJECT_ID(N'dbo.'+g.[table],'U')
              WHERE tr.object_id IS NULL OR tr.is_disabled=1)
            THEN 0 ELSE 1 END AS ready;`)).recordset?.[0]?.ready;
      if(check !== 1) throw new Error('Missing R4 migration receipt or SQL guard.');
    } catch(cause){
      throw Object.assign(new Error('R4 schema or integrity guards are unavailable.'),
        { code: 'TASKS_CORE_SCHEMA_UNAVAILABLE', status: 503, cause });
    }
  }
  async function transaction(write, fn, existingTx=null) {
    gate();
    const run=async tx=>{
      await schema(tx);
      if (write) await runtime.assertAllowed(write === 'admit' ? 'admit' : 'write', { transaction: tx, force: true });
      return fn(tx);
    };
    return existingTx?run(existingTx):db.transaction(run);
  }
  const isManager = user => security.globalUser(user) && grant(user,'tasks_manage');
  async function current(tx, actorId) {
    const user = await access.actor(tx, actorId);
    assertCapability(user, 'tasks_view');
    return user;
  }
  async function requestRow(tx, taskId) {
    const row = (await tx.request().input('tid',sql.VarChar(50),contracts.id(taskId)).query(`
      SELECT i.Id,i.TemplateId,i.ReplacementVersionId,i.ReplacementOccurrenceUtc,i.Status,i.ReviewStatus,
        i.ReplacementRevision,i.AssignedTo,i.ReviewerId,i.DueDate,i.Title,i.Priority,i.Description,
        m.Category,m.Objective,m.SuccessCriteria,m.DeliverableKind,m.DeliverableLabel,m.MinimumEvidence,m.CreatedAtUtc,
        d.Revision DraftRevision,d.OutputJson,d.Blocker
      FROM dbo.PemsTaskInstances i WITH(UPDLOCK,HOLDLOCK)
      JOIN dbo.PemsR4ManagementRequests m ON m.TaskInstanceId=i.Id
      JOIN dbo.PemsR4ManagementDrafts d ON d.TaskInstanceId=i.Id
      WHERE i.Id=@tid;`)).recordset[0];
    if (!row) throw missing('Management assignment was not found.');
    return row;
  }
  async function authorized(tx, actorId, taskId, mode) {
    const user = await current(tx, actorId), task = await requestRow(tx, taskId);
    const sellers = await access.taskPortfolio(tx, taskId);
    const scope=await r25Scope.internalTask(tx,sql,task,sellers);
    if(scope){await r25Scope.assertInternalAccess(tx,sql,user,task,scope,mode,security);task.internalScope=scope;return {task,user,sellers};}
    if(user.Id===task.ReviewerId&&user.Id!==task.AssignedTo&&(mode==='review'||!isManager(user)))await r25Scope.assertSupervisor(tx,sql,task.AssignedTo,user.Id);
    if(mode==='execute'||mode==='review'||(mode==='view'&&!isManager(user)))await assertCurrentOwner(tx,sql,task.AssignedTo,sellers);
    // An assigned reviewer is not replaceable by an arbitrary global admin.
    if (mode === 'review') {
      if (user.Id !== task.ReviewerId || user.Id === task.AssignedTo) throw forbidden();
      assertTask(user, task, sellers, 'review', dependencies);
      access.assertPortfolio(user,sellers,{active:true});
    } else if (mode === 'execute') {
      assertTask(user, task, sellers, 'execute', dependencies);
      access.assertPortfolio(user, sellers, { active: true });
    } else {
      // Independent reviewers may read submitted work, not private drafts.
      if (user.Id!==task.AssignedTo && user.Id===task.ReviewerId && !isManager(user)
        && !['SUBMITTED','UNDER_REVIEW','APPROVED','REWORK'].includes(task.Status)) throw forbidden();
      assertTask(user, task, sellers, 'view', dependencies);
      access.assertPortfolio(user,sellers,{active:true});
    }
    return { task, user, sellers };
  }
  // R2's reviewed, revisioned handoff implementation is the single handoff
  // writer. R4 supplies its current seller/task access and parent invalidation,
  // rather than creating a second handoff table or side-channel workflow.
  async function participant(tx, userId, sellers) {
    const user = await current(tx, userId);
    assertCapability(user, 'tasks_execute');
    access.assertPortfolio(user, sellers, { active: true });
    return user;
  }
  async function childWrite(tx, task, operation, work, actorId) {
    if (!['ASSIGNED','ACCEPTED','IN_PROGRESS'].includes(task.Status))
      throw conflict('Handoffs can change only while employee work is active.');
    await grantWrite(tx, sql, task.Id);
    const result = await work();
    const nextRevision = task.ReplacementRevision + 1;
    const updated = await tx.request().input('tid',sql.VarChar(50),task.Id)
      .input('revision',sql.Int,task.ReplacementRevision).query(`
      UPDATE dbo.PemsTaskInstances SET ReplacementRevision=ReplacementRevision+1, UpdatedAt=dbo.GetEnvDate()
      WHERE Id=@tid AND ReplacementRevision=@revision;
      SELECT @@ROWCOUNT AS N;`);
    if (updated.recordset[0]?.N !== 1) throw conflict('The parent task changed while creating a handoff.');
    await event(tx,task.Id,actorId,nextRevision,'HANDOFF_CHANGED',
      {handoffId:result.id,state:result.state,operation});
    await outbox.append(tx,sql,task,nextRevision,'CORE_HANDOFF_CHANGED');
    await revokeWrite(tx,sql,task.Id);
    return {...result,taskRevision:nextRevision};
  }
  const handoffs = makeHandoffs({
    sql, generateId, access, db,
    read: work => transaction(null,work),
    mutate: (operation,work) => transaction(operation,work),
    task: async(tx,taskId) => ({
      task:await requestRow(tx,taskId),
      sellers:await access.taskPortfolio(tx,taskId),
    }),
    authorizeTask:(user,state,mode)=>assertTask(user,state.task,state.sellers,mode,dependencies),
    participant,globalManager:isManager,childWrite,
  });
  async function handoffInbox({actorId,limit=50}) {
    const p = pagination(1,limit);
    return transaction(null,async tx=>{
      const user=await current(tx,actorId);
      assertCapability(user,'tasks_execute');
      const rows=(await tx.request().input('actor',sql.VarChar(50),user.Id)
        .input('take',sql.Int,p.limit+1).query(`
        SELECT TOP(@take) h.Id handoffId,h.TaskInstanceId taskId,h.State state,
          h.Revision revision,h.RequestedAction requestedAction,h.RecipientKind recipientKind,
          h.RecipientUserId recipientUserId,h.OwnerId ownerId,h.DueAtUtc dueAtUtc,
          h.NextAction nextAction,h.Reason reason,h.RequestedBy requestedBy,t.Title title
        FROM dbo.PemsTaskHandoffs h
        JOIN dbo.PemsR4ManagementRequests r ON r.TaskInstanceId=h.TaskInstanceId
        JOIN dbo.PemsTaskInstances t ON t.Id=h.TaskInstanceId
        WHERE (h.RecipientUserId=@actor OR h.OwnerId=@actor)
          AND h.State NOT IN('COMPLETED','CANCELLED')
        ORDER BY h.DueAtUtc,h.Id;`)).recordset;
      const items=[];
      for(const row of rows.slice(0,p.limit)){
        const sellers=await access.taskPortfolio(tx,row.taskId);
        try{ access.assertPortfolio(user,sellers,{active:true});items.push(row); }
        catch(e){if(![403].includes(e.status))throw e;}
      }
      return {items,hasMore:rows.length>p.limit};
    });
  }
  async function eligibleHandoffPeople({actorId,taskId,search='',limit=50}) {
    const p=pagination(1,limit);
    if (typeof search!=='string'||search.length>80||/[\\u0000-\\u001f]/.test(search)) throw invalid('Invalid people search.');
    return transaction(null,async tx=>{
      const {user,sellers}=await authorized(tx,actorId,taskId,'execute');
      const rows=(await tx.request().input('search',sql.NVarChar(80),search.trim())
        .input('take',sql.Int,p.limit+1).query(`
        SELECT TOP(@take) U.Id,U.FirstName,U.LastName,R.DisplayName RoleName
        FROM dbo.Users U JOIN dbo.Roles R ON R.Id=U.RoleId
        WHERE U.IsActive=1 AND R.IsActive=1 AND
          (@search='' OR CHARINDEX(@search,CONCAT(U.FirstName,' ',U.LastName))>0 OR U.Id=@search)
        ORDER BY U.FirstName,U.LastName,U.Id;`)).recordset;
      const people=[];
      for(const row of rows.slice(0,p.limit)){
        try{
          const candidate=await participant(tx,row.Id,sellers);
          if(candidate.Id)people.push({id:row.Id,name:`${row.FirstName||''} ${row.LastName||''}`.trim()||row.Id,
            role:row.RoleName||'',isSelf:row.Id===user.Id});
        }catch(e){if(e.status!==403)throw e;}
      }
      return {people,hasMore:rows.length>p.limit};
    });
  }
  async function event(tx, taskId, actorId, revision, action, details) {
    await tx.request().input('id',sql.VarChar(50),generateId()).input('task',sql.VarChar(50),taskId)
      .input('actor',sql.VarChar(50),actorId).input('revision',sql.Int,revision)
      .input('action',sql.VarChar(30),action).input('details',sql.NVarChar(sql.MAX),JSON.stringify(contracts.canonical(details))).query(`
      INSERT dbo.PemsR4ManagementEvents(Id,TaskInstanceId,Revision,Action,ActorId,DetailsJson)
      VALUES(@id,@task,@revision,@action,@actor,@details);`);
  }
  async function advance(tx, task, to, actorId, details = {}, extra = '') {
    const currentRevision = task.ReplacementRevision, next = currentRevision + 1;
    const result = await tx.request().input('tid',sql.VarChar(50),task.Id).input('revision',sql.Int,currentRevision)
      .input('status',sql.VarChar(30),to).query(`
      UPDATE dbo.PemsTaskInstances SET Status=@status,ReplacementRevision=ReplacementRevision+1,
        UpdatedAt=dbo.GetEnvDate()${extra}
      WHERE Id=@tid AND ReplacementRevision=@revision;
      SELECT @@ROWCOUNT AS N;`);
    if (result.recordset[0]?.N !== 1) throw conflict('Task changed during the command.');
    await event(tx, task.Id, actorId, next, to, details);
    return next;
  }
  function visible(task) {
    return { id: task.Id, templateId: task.TemplateId, versionId: task.ReplacementVersionId,
      status: task.Status, reviewStatus: task.ReviewStatus, revision: task.ReplacementRevision,scope:task.internalScope||null,
      assignedTo: task.AssignedTo, reviewerId: task.ReviewerId, title: task.Title, priority: task.Priority,
      dueAtUtc: task.DueDate, category: task.Category, objective: task.Objective,
      acceptanceCriteria: task.SuccessCriteria, deliverableKind: task.DeliverableKind,
      deliverableLabel: task.DeliverableLabel, minimumEvidence: task.MinimumEvidence,
      draftRevision: task.DraftRevision, output: task.OutputJson ? JSON.parse(task.OutputJson) : null,
      blocker: task.Blocker, businessOutcome: 'NOT_VERIFIED' };
  }
  async function status({ actorId }) {
    return db.transaction(async tx => {
      await current(tx, actorId);
      if (!enabled()) return { enabled: false, profileKey: 'MANAGEMENT_REQUEST', renderer: 'MANAGEMENT_REQUEST_V1' };
      await schema(tx);
      const state = await runtime.currentState({ transaction: tx, force: true });
      return { enabled: true, profileKey: 'MANAGEMENT_REQUEST', renderer: 'MANAGEMENT_REQUEST_V1',
        admissionReady: state.mode === 'OPEN', runtimeMode: state.mode };
    });
  }
  async function publish({ actorId, templateId, versionId, requestId, expectedRevision }, internal=null) {
    assertAdmissionContext(internal,requestId);
    const command = contracts.command({ requestId, expectedRevision });
    return transaction('admit', async tx => {
      const manager = await access.administrator(tx, actorId);
      const row = (await tx.request().input('tid',sql.VarChar(50),contracts.id(templateId))
        .input('vid',sql.VarChar(50),contracts.id(versionId)).query(`
        SELECT v.*,t.IsActive,t.AutoAssign,t.RetiredAt
        FROM dbo.PemsTaskTemplateVersions v WITH(UPDLOCK,HOLDLOCK)
        JOIN dbo.PemsTaskTemplates t ON t.Id=v.TemplateId
        JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=t.Id
        WHERE v.Id=@vid AND v.TemplateId=@tid AND p.ProfileKey='MANAGEMENT_REQUEST';`)).recordset[0];
      if (!row) throw missing('DLY-009 version not found.');
      const receipt = await db.receipt(tx, 'R4_PUBLISH', row.Id, manager.Id, command, { templateId, versionId });


      const definition = contracts.definition(JSON.parse(row.DefinitionJson)).value;
      if (contracts.hash(definition)!==row.DefinitionHash) throw conflict('Published candidate definition hash does not match stored bytes.');
      if(guidedPolicy.guided(definition))await guidedStorage.schema(tx,sql);
      const r = contracts.readiness(definition);
      if (!r.policyComplete) throw invalid('Resolve required policies before publication: ' + r.missingPolicy.join(', '));
      if (definition.profileKey !== 'MANAGEMENT_REQUEST' || definition.policy.schedule?.frequency !== 'MANUAL'
        || definition.policy.review?.mode !== 'HUMAN' || (!routingPolicy.dynamic(definition.policy)&&!definition.policy.review?.reviewerId)
        || definition.policy.completion?.mode !== 'DELIVERABLES'
        || !routingPolicy.valid(definition.policy)) throw invalid('DLY-009 requires explicit manual assignment and independent human review.');
      const assignees = definition.policy.assignment.assigneeIds || [];
      if(routingPolicy.dynamic(definition.policy)){await r25Scope.schema(tx,sql);}else{
      const reviewer = await current(tx,definition.policy.review.reviewerId);
      assertCapability(reviewer,'tasks_approve');
      if (assignees.includes(reviewer.Id)) throw invalid('A reviewer cannot also be an assignee.');
      for (const who of assignees) {
        const person = await current(tx,who);
        assertCapability(person,'tasks_execute');
      }
      }
      if (receipt.replay) return receipt.replay;
      if (row.Status !== 'DRAFT' || row.Revision !== expectedRevision || row.RetiredAt || row.IsActive || row.AutoAssign) throw conflict('Only the current inactive DLY-009 draft can publish.');
      await tx.request().input('vid',sql.VarChar(50),row.Id).input('rev',sql.Int,expectedRevision)
        .input('actor',sql.VarChar(50),manager.Id).query(`
        UPDATE dbo.PemsTaskTemplateVersions
        SET Status='PUBLISHED',Revision=Revision+1,PublishedBy=@actor,PublishedAtUtc=SYSUTCDATETIME()
        WHERE Id=@vid AND Revision=@rev AND Status='DRAFT';`);
      await db.audit(tx, { kind:'VERSION', resourceId:row.Id, actorId:manager.Id,
        action:'R4_MANAGEMENT_PUBLISHED', details:{templateId, versionId, profileKey:definition.profileKey} });
      const result = {templateId,versionId,status:'PUBLISHED',revision:expectedRevision+1};
      return db.putReceipt(tx,'R4_PUBLISH',row.Id,manager.Id,command,receipt.payloadHash,result);
    },internal?.tx);
  }
  async function assign({ actorId, requestId, expectedRevision, versionId, assigneeId, reviewerId, sellerIds, teamId=null, dueAtUtc, category, objective, successCriteria, deliverableKind, deliverableLabel, minimumEvidence = 0 }, scheduled=null) {
    assertAdmissionContext(scheduled,requestId,sellerIds);
    const command = contracts.command({requestId,expectedRevision});
    if (expectedRevision !== 0) throw conflict('New assignments start at revision zero.');
    if(teamId!==null){contracts.id(teamId);if(!scheduled?.tx||!Array.isArray(sellerIds)||sellerIds.length)throw invalid('Internal work requires an explicit team and no sellers.');}
    else if (!Array.isArray(sellerIds) || sellerIds.length<1 || sellerIds.length>20 || new Set(sellerIds).size!==sellerIds.length) throw invalid('Choose 1 to 20 unique authorized sellers.');
    sellerIds = sellerIds.map(contracts.id).sort();
    assigneeId = contracts.id(assigneeId); reviewerId = contracts.id(reviewerId);
    versionId = contracts.id(versionId);
    if (assigneeId === reviewerId) throw invalid('The reviewer must be independent of the assignee.');
    if (!CATEGORIES.includes(category)) throw invalid('Select a DLY-009 management category.');
    if (!KINDS.includes(deliverableKind)) throw invalid('Select the deliverable type.');
    if (!Number.isInteger(minimumEvidence)||minimumEvidence<0||minimumEvidence>5) throw invalid('Evidence requirement must be between zero and five.');
    objective=boundedText(objective,'management objective',{min:8,max:1500});
    successCriteria=boundedText(successCriteria,'success criteria',{min:8,max:3000});
    deliverableLabel=boundedText(deliverableLabel,'deliverable label',{min:5,max:180});
    dueAtUtc=utc(dueAtUtc);
    return transaction('admit',async tx=>{
      const manager=await access.administrator(tx,actorId);
      const ver=(await tx.request().input('vid',sql.VarChar(50),versionId).query(`
        SELECT v.*,t.RetiredAt,t.IsActive,t.AutoAssign FROM dbo.PemsTaskTemplateVersions v WITH(UPDLOCK,HOLDLOCK)
        JOIN dbo.PemsTaskTemplates t ON t.Id=v.TemplateId
        JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=t.Id
        WHERE v.Id=@vid AND v.Status='PUBLISHED' AND p.ProfileKey='MANAGEMENT_REQUEST';`)).recordset[0];
      if (!ver || ver.RetiredAt || ver.IsActive || ver.AutoAssign) throw conflict('Select a published, inactive DLY-009 version.');
      const d=contracts.definition(JSON.parse(ver.DefinitionJson)).value;
      if (contracts.hash(d)!==ver.DefinitionHash) throw conflict('Pinned template definition has changed unexpectedly.');
      if(d.oneOff===true&&scheduled?.kind!=='CUSTOM')throw conflict('A custom task version cannot be reused or scheduled.');
      if (d.policy.schedule?.frequency!=='MANUAL' || !routingPolicy.matches(d.policy,assigneeId,reviewerId,teamId)) throw conflict('Assignee, reviewer or cadence differs from pinned policy.');
      if(guidedPolicy.guided(d))await guidedStorage.schema(tx,sql);
      if(minimumEvidence<(d.policy.evidence?.minimumCount||0))throw invalid('This assignment requires the template minimum number of proof files.');
      const receipt=await db.receipt(tx,'R4_ASSIGN',ver.TemplateId,manager.Id,command,
        {versionId,assigneeId,reviewerId,sellerIds,...(teamId?{teamId}:{}),dueAtUtc,category,objective,successCriteria,deliverableKind,deliverableLabel,minimumEvidence});

      const who=await current(tx,assigneeId), reviewer=await current(tx,reviewerId);
      assertCapability(who,'tasks_execute'); assertCapability(reviewer,'tasks_approve');
      const sellers=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(sellerIds)).query(`
        SELECT s.Id,s.Name,s.Marketplace,s.IsActive FROM dbo.Sellers s
        JOIN OPENJSON(@ids) j ON j.value=s.Id ORDER BY s.Id;`)).recordset;
      if (sellers.length!==sellerIds.length || sellers.some(s=>!s.IsActive)) throw forbidden();
      let scope=null;
      if(teamId){scope=await r25Scope.assertTeamRouting(tx,sql,teamId,assigneeId,reviewerId);}
      else{for(const u of [manager,who,reviewer])access.assertPortfolio(u,sellers,{active:true});await assertAssignmentRouting(tx,sql,assigneeId,reviewerId,sellerIds);}
      if (receipt.replay) return receipt.replay;
      const when=scheduled?new Date(scheduled.atUtc):new Date(),taskId=generateId(),view=JSON.stringify({r4Renderer:'MANAGEMENT_REQUEST_V1',schemaVersion:1,versionId,profileKey:'MANAGEMENT_REQUEST',...(scope?{teamId:scope.id}:{}),...(scheduled?.kind==='RULE'?{ruleScope:true}:{}),...(scheduled?.employeeGrouped?{employeeGrouped:true}:{})});
      // Permit only this checked, serializable transaction to admit a
      // profile-bound task. Other application SQL paths remain fenced.
      await tx.request().input('tid',sql.VarChar(50),ver.TemplateId)
        .input('version',sql.VarChar(50),versionId)
        .input('actor',sql.VarChar(50),manager.Id).query(`
        INSERT dbo.PemsR4AdmissionGrants(TransactionId,TemplateId,VersionId,GrantedBy)
        VALUES(CURRENT_TRANSACTION_ID(),@tid,@version,@actor);`);
      await tx.request().input('id',sql.VarChar(50),taskId).input('code',sql.VarChar(30),'TASK-'+taskId)
        .input('tid',sql.VarChar(50),ver.TemplateId).input('seller',sql.VarChar(50),sellers.length===1?sellers[0].Id:null)
        .input('sellerName',sql.NVarChar(200),scope?scope.name:sellers.length===1?sellers[0].Name:sellers.length+' sellers')
        .input('assignee',sql.VarChar(50),assigneeId).input('reviewer',sql.VarChar(50),reviewerId)
        .input('title',sql.NVarChar(500),d.name).input('description',sql.NVarChar(sql.MAX),objective)
        .input('priority',sql.VarChar(20),d.priority).input('due',sql.DateTime2,new Date(dueAtUtc))
        .input('now',sql.DateTime2(3),when).input('view',sql.NVarChar(sql.MAX),view)
        .input('version',sql.VarChar(50),versionId).query(`
        INSERT dbo.PemsTaskInstances(Id,InstanceCode,TemplateId,SellerId,SellerName,AssignedTo,ReviewerId,
          Status,ReviewStatus,Frequency,Title,Description,Priority,DueDate,ViewDefinitionSnapshot,
          ReplacementVersionId,ReplacementOccurrenceUtc,ReplacementOriginalAssigneeId)
        VALUES(@id,@code,@tid,@seller,@sellerName,@assignee,@reviewer,'DRAFT','NOT_REVIEWED','ONE_TIME',
          @title,@description,@priority,@due,@view,@version,@now,@assignee);`);
      await grantWrite(tx,sql,taskId);
      if(scope)await tx.request().input('task',sql.VarChar(50),taskId).input('team',sql.VarChar(50),scope.id).input('name',sql.NVarChar(200),scope.name).input('actor',sql.VarChar(50),manager.Id).query('INSERT dbo.PemsTaskInternalScopes(TaskId,TeamId,TeamName,CreatedBy) VALUES(@task,@team,@name,@actor);');
      for(let n=0;n<sellers.length;n++){
        let seller=sellers[n];
        await tx.request().input('id',sql.VarChar(50),generateId()).input('task',sql.VarChar(50),taskId)
          .input('seller',sql.VarChar(50),seller.Id).input('name',sql.NVarChar(200),seller.Name)
          .input('order',sql.Int,n).input('market',sql.VarChar(50),security.market(seller.Marketplace)).query(`
          INSERT dbo.PemsTaskBrands(Id,TaskInstanceId,SellerId,SellerName,SortOrder,MarketplaceSnapshot)
          VALUES(@id,@task,@seller,@name,@order,@market);`);
      }
      if(scheduled?.kind==='RULE')await require('./ruleTaskScope').pinManagementCatalog(tx,sql,taskId,scheduled.catalog);
      await tx.request().input('task',sql.VarChar(50),taskId).input('category',sql.VarChar(40),category)
        .input('objective',sql.NVarChar(1500),objective).input('criteria',sql.NVarChar(3000),successCriteria)
        .input('kind',sql.VarChar(12),deliverableKind).input('label',sql.NVarChar(180),deliverableLabel)
        .input('minimum',sql.TinyInt,minimumEvidence).input('actor',sql.VarChar(50),manager.Id).query(`
        INSERT dbo.PemsR4ManagementRequests(TaskInstanceId,Category,Objective,SuccessCriteria,DeliverableKind,DeliverableLabel,MinimumEvidence,CreatedBy)
        VALUES(@task,@category,@objective,@criteria,@kind,@label,@minimum,@actor);
        INSERT dbo.PemsR4ManagementDrafts(TaskInstanceId,Revision) VALUES(@task,0);`);
      const result=await tx.request().input('tid',sql.VarChar(50),taskId).query(`
        UPDATE dbo.PemsTaskInstances SET Status='ASSIGNED',ReplacementRevision=ReplacementRevision+1,
          AssignedAt=dbo.GetEnvDate(),UpdatedAt=dbo.GetEnvDate() WHERE Id=@tid AND Status='DRAFT';
        SELECT @@ROWCOUNT AS N;`);
      if(result.recordset[0]?.N!==1)throw conflict('New management assignment could not be released.');
      await event(tx,taskId,manager.Id,1,'ASSIGNED',{category,assigneeId,reviewerId,sellerIds,...(scope?{teamId:scope.id}:{}),dueAtUtc});
      await tx.request().input('id',sql.VarChar(50),generateId()).input('tid',sql.VarChar(50),ver.TemplateId)
        .input('profile',sql.VarChar(50),'MANAGEMENT_REQUEST').input('key',sql.NVarChar(200),scheduled?scheduled.occurrenceKey:'manual:'+requestId)
        .input('group',sql.NVarChar(200),assigneeId).input('when',sql.DateTime2(3),when)
        .input('version',sql.VarChar(50),versionId).input('task',sql.VarChar(50),taskId)
        .input('actor',sql.VarChar(50),manager.Id).query(`
        INSERT dbo.PemsTaskOccurrenceIdentities(Id,TemplateId,ProfileKey,OccurrenceKey,GroupKey,ScheduledAtUtc,VersionId,TaskInstanceId,Disposition,CreatedBy)
        VALUES(@id,@tid,@profile,@key,@group,@when,@version,@task,'LINKED',@actor);`);
      await db.audit(tx,{kind:'TASK',resourceId:taskId,taskId,actorId:manager.Id,action:'R4_ASSIGNMENT_CREATED',
        details:{versionId,sellerIds,...(scope?{teamId:scope.id}:{}),assigneeId,reviewerId,dueAtUtc}});
      await revokeWrite(tx,sql,taskId);
      await tx.request().query('DELETE dbo.PemsR4AdmissionGrants WHERE TransactionId=CURRENT_TRANSACTION_ID();');
      return db.putReceipt(tx,'R4_ASSIGN',ver.TemplateId,manager.Id,command,receipt.payloadHash,
        {id:taskId,revision:1,status:'ASSIGNED',versionId});
    }, scheduled?.tx);
  }
  async function list({actorId,mode='employee',page=1,limit=25}){
    const p=pagination(page,limit);
    if(!['employee','review','management'].includes(mode))throw invalid('Invalid workspace mode.');
    return transaction(null,async tx=>{
      const user=await current(tx,actorId);
      if(mode==='review')assertCapability(user,'tasks_approve');
      if(mode==='management'&&!isManager(user))throw forbidden();
      const where=mode==='employee'?'i.AssignedTo=@actor':mode==='review'?"i.ReviewerId=@actor AND i.Status IN('SUBMITTED','UNDER_REVIEW')":'1=1';
      const q=()=>tx.request().input('actor',sql.VarChar(50),user.Id);
      const rows=(await q().input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(`
        SELECT i.Id FROM dbo.PemsTaskInstances i JOIN dbo.PemsR4ManagementRequests m ON m.TaskInstanceId=i.Id
        WHERE ${where} ORDER BY i.DueDate,i.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`)).recordset;
      const items=[];
      for(const row of rows) {
        try {const state=await authorized(tx,user.Id,row.Id,mode==='review'?'review':'view'); items.push(visible(state.task));}
        catch(e){if(!['TASK_FOUNDATION_FORBIDDEN','TASKS_CORE_FORBIDDEN'].includes(e.code))throw e;}
      }
      return {tasks:items,pagination:{page,limit,hasMore:rows.length===p.limit},mode};
    });
  }
  async function requireEvidenceReviewer(tx,task,user){
    if(user.Id===task.AssignedTo||isManager(user))return;
    const r=(await tx.request().input('worker',sql.VarChar(50),task.AssignedTo).input('reviewer',sql.VarChar(50),user.Id).query(
      "SELECT UserId,SupervisorId FROM dbo.UserSupervisors WITH(HOLDLOCK) WHERE UserId=@worker AND SupervisorId=@reviewer;")).recordset;
    if(user.Id!==task.ReviewerId||!r.some(x=>x.UserId===task.AssignedTo&&x.SupervisorId===user.Id))throw forbidden();
  }
  async function detail({actorId,taskId}) {
    return transaction(null,async tx=>{
      const {task,sellers,user}=await authorized(tx,actorId,taskId,'view');
      await requireEvidenceReviewer(tx,task,user);
      const request=()=>tx.request().input('tid',sql.VarChar(50),taskId).input('employee',sql.Bit,user.Id===task.AssignedTo);
      const evidence=(await request().query(`
        SELECT Id id,FileName name,MimeType mime,TaskRevision revision,ContentHash hash,CreatedAtUtc createdAtUtc
        FROM dbo.PemsR4ManagementEvidence e WHERE TaskInstanceId=@tid AND (@employee=1 OR EXISTS(SELECT 1 FROM dbo.PemsR4ManagementSubmissions s CROSS APPLY OPENJSON(s.EvidenceIdsJson) j WHERE s.TaskInstanceId=@tid AND j.value COLLATE DATABASE_DEFAULT=e.Id)) ORDER BY CreatedAtUtc,Id;`)).recordset;
      const submissions=(await request().query(`
        SELECT Id id,TaskRevision revision,OutputJson outputJson,OutputHash hash,EvidenceIdsJson evidenceIdsJson,
          SubmittedBy submittedBy,SubmittedAtUtc submittedAtUtc FROM dbo.PemsR4ManagementSubmissions
        WHERE TaskInstanceId=@tid ORDER BY TaskRevision DESC;`)).recordset.map(r=>{
        if(hash(r.outputJson)!==r.hash)throw conflict('Sealed management output failed its SHA-256 integrity check.');
        const evidenceIds=JSON.parse(r.evidenceIdsJson);
        if(!Array.isArray(evidenceIds)||evidenceIds.some(id=>!evidence.find(e=>e.id===id)))
          throw conflict('Sealed evidence references do not belong to the management request.');
        return {...r,output:JSON.parse(r.outputJson),evidenceIds,outputJson:undefined,evidenceIdsJson:undefined};
      });
      const reviews=(await request().query(`
        SELECT Id id,SubmissionId submissionId,ReviewerId reviewerId,Decision decision,Feedback feedback,
          ReviewedAtUtc reviewedAtUtc FROM dbo.PemsR4ManagementReviews WHERE TaskInstanceId=@tid ORDER BY ReviewedAtUtc DESC,Id DESC;`)).recordset;
      const events=(await request().query(`
        SELECT Revision revision,Action action,ActorId actorId,DetailsJson detailsJson,CreatedAtUtc createdAtUtc
        FROM dbo.PemsR4ManagementEvents WHERE TaskInstanceId=@tid ORDER BY Revision,Id;`)).recordset.map(row=>({...row,details:JSON.parse(row.detailsJson),detailsJson:undefined}));
      return {task:visible(task),sellers:sellers.map(s=>({id:s.Id,marketplace:s.MarketplaceSnapshot})),evidence,submissions,reviews,events};
    });
  }
  async function command({actorId,taskId,requestId,expectedRevision,action,output:requestedOutput=null,blocker=null}) {
    const command=contracts.command({requestId,expectedRevision});
    if(!['ACCEPT','START','SAVE','SUBMIT','RESTART_REWORK'].includes(action))throw invalid('Invalid management task command.');
    if(blocker!==null)blocker=boundedText(blocker,'blocker',{min:5,max:2000});
    return transaction('write',async tx=>{
      const {task,user}=await authorized(tx,actorId,taskId,'execute');
      const payload={action,output:requestedOutput,blocker};
      const receipt=await db.receipt(tx,'R4_COMMAND',task.Id,user.Id,command,payload);
      if(receipt.replay)return receipt.replay;
      if(task.ReplacementRevision!==expectedRevision)throw conflict('Task revision changed. Reload before making another change.');
      const states={ACCEPT:['ASSIGNED','ACCEPTED'],START:['ACCEPTED','IN_PROGRESS'],RESTART_REWORK:['REWORK','IN_PROGRESS']};
      if(states[action]&&task.Status!==states[action][0])throw conflict('The task is not in the required state.');
      if(['SAVE','SUBMIT'].includes(action)&&task.Status!=='IN_PROGRESS')throw conflict('Start the task before saving or submitting.');
      await grantWrite(tx,sql,task.Id);
      let revision;
      if(action==='SAVE') {
        const value=output(requestedOutput,task.DeliverableKind,false);
        await tx.request().input('tid',sql.VarChar(50),task.Id).input('rev',sql.Int,task.DraftRevision)
          .input('output',sql.NVarChar(sql.MAX),value?JSON.stringify(value):null)
          .input('blocker',sql.NVarChar(2000),blocker).input('actor',sql.VarChar(50),user.Id).query(`
          UPDATE dbo.PemsR4ManagementDrafts SET Revision=Revision+1,OutputJson=@output,Blocker=@blocker,
            UpdatedBy=@actor,UpdatedAtUtc=SYSUTCDATETIME()
          WHERE TaskInstanceId=@tid AND Revision=@rev;`);
        revision=await advance(tx,task,'IN_PROGRESS',user.Id,{action:'SAVE',blocker});
      } else if(action==='SUBMIT') {
        const definition=await guidedStorage.pinned(tx,sql,task);
        await sharedEvidence.requireSharedMinimum(tx,sql,task);
        if(guidedPolicy.guided(definition))guidedPolicy.assertReady((await guidedStorage.read(tx,sql,task,definition)).progress);
        const unresolved=(await tx.request().input('tid',sql.VarChar(50),task.Id).query(`
          SELECT COUNT_BIG(*) n FROM dbo.PemsTaskHandoffs WITH(HOLDLOCK)
          WHERE TaskInstanceId=@tid AND State NOT IN('COMPLETED','CANCELLED');`)).recordset[0].n;
        if(Number(unresolved)>0)throw conflict('Resolve or explicitly cancel open handoffs before submission.');
        const value=output(requestedOutput===null?(task.OutputJson?JSON.parse(task.OutputJson):null):requestedOutput,task.DeliverableKind,true);
        if(task.Blocker&&!blocker)throw conflict('Resolve the recorded blocker before submission.');
        if(blocker)throw invalid('Blocked work cannot be submitted.');
        const evidence=(await tx.request().input('tid',sql.VarChar(50),task.Id).query(`
          SELECT Id,ContentHash hash FROM dbo.PemsR4ManagementEvidence WHERE TaskInstanceId=@tid
          AND TaskRevision>ISNULL((SELECT MAX(s.TaskRevision)
            FROM dbo.PemsR4ManagementReviews r
            JOIN dbo.PemsR4ManagementSubmissions s ON s.Id=r.SubmissionId AND s.TaskInstanceId=r.TaskInstanceId
            WHERE r.TaskInstanceId=@tid AND r.Decision='REWORK'),0)
          ORDER BY Id;`)).recordset;
        const proofCount=await sharedEvidence.r4Count(tx,sql,task,evidence);
        if(proofCount<task.MinimumEvidence)throw invalid('Required evidence for this submission is missing.');
        const bytes=JSON.stringify(value);
        // A restart changes lifecycle state, not work evidence. For non-guided
        // tasks with no mandatory attachments, reject the same returned output
        // unless new proof was provided. Guided tasks already require fresh
        // activity results after the returned submission.
        const returned=(await tx.request().input('tid',sql.VarChar(50),task.Id).query(
          "SELECT TOP(1) s.OutputHash FROM dbo.PemsR4ManagementReviews r "+
          "JOIN dbo.PemsR4ManagementSubmissions s ON s.Id=r.SubmissionId AND s.TaskInstanceId=r.TaskInstanceId "+
          "WHERE r.TaskInstanceId=@tid AND r.Decision='REWORK' ORDER BY s.TaskRevision DESC;"
        )).recordset[0];
        if(returned&&!guidedPolicy.guided(definition)&&!proofCount&&returned.OutputHash===hash(bytes))
          throw invalid('Update the returned work or attach new proof before resubmitting.');
        const legacyEvidenceIds=evidence.map(e=>e.Id);
        revision=await advance(tx,task,'SUBMITTED',user.Id,{action:'SUBMIT',evidenceCount:proofCount});
        await tx.request().input('id',sql.VarChar(50),generateId()).input('tid',sql.VarChar(50),task.Id)
          .input('rev',sql.Int,revision).input('output',sql.NVarChar(sql.MAX),bytes).input('hash',sql.Char(64),hash(bytes))
          .input('evidence',sql.NVarChar(sql.MAX),JSON.stringify(legacyEvidenceIds)).input('actor',sql.VarChar(50),user.Id).query(`
          INSERT dbo.PemsR4ManagementSubmissions(Id,TaskInstanceId,TaskRevision,OutputJson,OutputHash,EvidenceIdsJson,SubmittedBy)
          VALUES(@id,@tid,@rev,@output,@hash,@evidence,@actor);`);
      } else {
        revision=await advance(tx,task,states[action][1],user.Id,{action});
      }
      await revokeWrite(tx,sql,task.Id);
      const result={taskId:task.Id,status:action==='SAVE'?'IN_PROGRESS':action==='SUBMIT'?'SUBMITTED':states[action][1],revision};
      return db.putReceipt(tx,'R4_COMMAND',task.Id,user.Id,command,receipt.payloadHash,result);
    });
  }
  async function addEvidence({actorId,taskId,requestId,expectedRevision,file}) {
    const cmd=contracts.command({requestId,expectedRevision});
    const f=evidenceFile(file);
    // Retained compatibility uploader also requires security screening.
    const prior=await transaction('write',async tx=>{
      const {task,user}=await authorized(tx,actorId,taskId,'execute');
      const receipt=await db.receipt(tx,'R4_EVIDENCE',task.Id,user.Id,cmd,{name:f.name,mime:f.mime,hash:hash(f.bytes)});
      if(receipt.replay)return receipt.replay;
      if(task.ReplacementRevision!==expectedRevision||task.Status!=='IN_PROGRESS')throw conflict('Evidence can be added only to current in-progress work.');
      return null;
    });
    if(prior)return prior;
    if(await scanEvidence(f.bytes)!==true)throw Object.assign(Error('File security screening could not be confirmed.'),{code:'TASKS_EVIDENCE_SCAN_UNAVAILABLE',status:503});
    return transaction('write',async tx=>{
      const {task,user}=await authorized(tx,actorId,taskId,'execute');
      const receipt=await db.receipt(tx,'R4_EVIDENCE',taskId,user.Id,cmd,{name:f.name,mime:f.mime,hash:hash(f.bytes)});
      if(receipt.replay)return receipt.replay;
      if(task.ReplacementRevision!==expectedRevision||task.Status!=='IN_PROGRESS')throw conflict('Evidence can be added only to current in-progress work.');
      await grantWrite(tx,sql,taskId);
      const evidenceId=generateId();
      await tx.request().input('id',sql.VarChar(50),evidenceId).input('tid',sql.VarChar(50),taskId)
        .input('name',sql.NVarChar(160),f.name).input('mime',sql.VarChar(30),f.mime)
        .input('revision',sql.Int,task.ReplacementRevision+1)
        .input('bytes',sql.VarBinary(sql.MAX),f.bytes).input('hash',sql.Char(64),hash(f.bytes))
        .input('actor',sql.VarChar(50),user.Id).query(`
        INSERT dbo.PemsR4ManagementEvidence(Id,TaskInstanceId,FileName,TaskRevision,MimeType,Content,ContentHash,UploadedBy)
        VALUES(@id,@tid,@name,@revision,@mime,@bytes,@hash,@actor);`);
      const revision=await advance(tx,task,'IN_PROGRESS',user.Id,{action:'EVIDENCE_ATTACHED',evidenceId,hash:hash(f.bytes)});
      await revokeWrite(tx,sql,taskId);
      return db.putReceipt(tx,'R4_EVIDENCE',taskId,user.Id,cmd,receipt.payloadHash,
        {taskId,evidenceId,revision,status:'IN_PROGRESS'});
    });
  }
  async function evidence({actorId,taskId,evidenceId}){
    return transaction(null,async tx=>{
      const {task,user}=await authorized(tx,actorId,taskId,'view');
      await requireEvidenceReviewer(tx,task,user);
      const row=(await tx.request().input('tid',sql.VarChar(50),contracts.id(taskId)).input('employee',sql.Bit,user.Id===task.AssignedTo)
        .input('id',sql.VarChar(50),contracts.id(evidenceId)).query(`
        SELECT FileName,MimeType,Content,ContentHash FROM dbo.PemsR4ManagementEvidence e
        WHERE TaskInstanceId=@tid AND Id=@id AND (@employee=1 OR EXISTS(SELECT 1 FROM dbo.PemsR4ManagementSubmissions s CROSS APPLY OPENJSON(s.EvidenceIdsJson) j WHERE s.TaskInstanceId=@tid AND j.value COLLATE DATABASE_DEFAULT=e.Id));`)).recordset[0];
      if(!row)throw missing('Evidence not found.');
      if(hash(row.Content)!==row.ContentHash)throw conflict('Evidence integrity check failed.');
      return {name:row.FileName,mime:row.MimeType,bytes:row.Content};
    });
  }
  async function review({actorId,taskId,requestId,expectedRevision,submissionId,decision,feedback=null}) {
    const cmd=contracts.command({requestId,expectedRevision});
    if(!['APPROVE','REWORK'].includes(decision))throw invalid('Invalid review decision.');
    if(decision==='REWORK')feedback=boundedText(feedback,'review feedback',{min:5,max:2000});
    else if(feedback!==null)feedback=boundedText(feedback,'review feedback',{min:0,max:2000});
    return transaction('write',async tx=>{
      const {task,user}=await authorized(tx,actorId,taskId,'review');
      const receipt=await db.receipt(tx,'R4_REVIEW',task.Id,user.Id,cmd,{submissionId,decision,feedback});
      if(receipt.replay)return receipt.replay;
      if(task.ReplacementRevision!==expectedRevision||task.Status!=='SUBMITTED')throw conflict('The submitted revision is no longer pending review.');
      const latest=(await tx.request().input('tid',sql.VarChar(50),taskId).query(`
        SELECT TOP(1) Id,TaskRevision,OutputJson,OutputHash FROM dbo.PemsR4ManagementSubmissions
        WHERE TaskInstanceId=@tid ORDER BY TaskRevision DESC;`)).recordset[0];
      if(!latest||latest.Id!==contracts.id(submissionId))throw conflict('Select the exact latest sealed submission.');
      if(hash(latest.OutputJson)!==latest.OutputHash)throw conflict('Sealed submission integrity failed before review.');
      await grantWrite(tx,sql,task.Id);
      const next=decision==='APPROVE'?'APPROVED':'REWORK';
      await tx.request().input('tid',sql.VarChar(50),task.Id).input('rev',sql.Int,expectedRevision)
        .input('state',sql.VarChar(30),next).input('review',sql.VarChar(30),decision==='APPROVE'?'APPROVED':'NEEDS_REWORK')
        .input('feedback',sql.NVarChar(2000),feedback).query(`
        UPDATE dbo.PemsTaskInstances SET Status=@state,ReviewStatus=@review,
          ReviewedAt=dbo.GetEnvDate(),ReplacementRevision=ReplacementRevision+1,
          UpdatedAt=dbo.GetEnvDate()
        WHERE Id=@tid AND ReplacementRevision=@rev;`);
      await tx.request().input('id',sql.VarChar(50),generateId()).input('tid',sql.VarChar(50),task.Id)
        .input('submission',sql.VarChar(50),latest.Id).input('reviewer',sql.VarChar(50),user.Id)
        .input('decision',sql.VarChar(10),decision).input('feedback',sql.NVarChar(2000),feedback).query(`
        INSERT dbo.PemsR4ManagementReviews(Id,TaskInstanceId,SubmissionId,ReviewerId,Decision,Feedback)
        VALUES(@id,@tid,@submission,@reviewer,@decision,@feedback);`);
      await event(tx,task.Id,user.Id,expectedRevision+1,'REVIEW_'+decision,{submissionId,feedback});
      await revokeWrite(tx,sql,task.Id);
      return db.putReceipt(tx,'R4_REVIEW',task.Id,user.Id,cmd,receipt.payloadHash,
        {taskId,status:next,revision:expectedRevision+1,decision});
    });
  }
  function requireFutureHandoffDue(value){
    const instant=contracts.utc(value);
    if(new Date(instant).getTime()<=Date.now())
      throw invalid('The handoff due time must be in the future.');
    return instant;
  }
  async function requestHandoff(args){
    requireFutureHandoffDue(args?.handoff?.dueAtUtc);
    return handoffs.requestHandoff(args);
  }
  async function transitionHandoff(args){
    if(['RETURNED','REQUESTED'].includes(args?.toState)) requireFutureHandoffDue(args?.dueAtUtc);
    return handoffs.transitionHandoff(args);
  }
  return { status,publish,assign,list,detail,command,addEvidence,evidence,review,
    requestHandoff,transitionHandoff,listHandoffs:handoffs.listHandoffs,
    handoffInbox,eligibleHandoffPeople };
}

let instance;
function service(){ if(!instance) {
  const db=require('../../database/db');
  instance=makeManagementR4({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,
    security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});
}return instance;}
const METHODS=['status','publish','assign','list','detail','command','addEvidence','evidence','review',
  'requestHandoff','transitionHandoff','listHandoffs','handoffInbox','eligibleHandoffPeople'];
module.exports={enabled,CATEGORIES,KINDS,makeManagementR4,...Object.fromEntries(METHODS.map(k=>[k,args=>service()[k](args)]))};
