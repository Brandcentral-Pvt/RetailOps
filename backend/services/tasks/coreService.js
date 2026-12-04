'use strict';

const { randomUUID } = require('node:crypto');
const contracts = require('./canonicalContracts');
const { makeAccess, assertCapability, assertTask, grant } = require('./currentAccess');
const { makePersistence, error, conflict, invalid, missing, forbidden, boundedText } = require('./corePersistence');
const { makeTemplates } = require('./coreTemplates');
const { makeItems } = require('./coreItems');
const { makeHandoffs } = require('./coreHandoffs');
const { makeWorkbookImport } = require('./workbookImport');
const runtime = require('../taskRuntimeControl');
const writes = require('../pems/replacementExecutionPersistence');
const outbox = require('../pems/replacementOutbox');

const enabled = () => process.env.NODE_ENV !== 'production' && process.env.TASKS_CANONICAL_CORE_ENABLED === 'true';
// R3 enables authoring and source governance independently of execution. This
// never changes the R1 control state or the SQL publication/admission guards.
const studioEnabled = () => process.env.TASKS_TEMPLATE_STUDIO_ENABLED !== 'false';
const uuid = () => randomUUID().replace(/-/g, '').slice(0, 24);

function makeCore({ sql, getPool, resolveAccessProfile, security, explicitSeller, generateId = uuid, controls }) {
  const access = makeAccess({ sql, resolveAccessProfile, security, explicitSeller, id: contracts.id });
  const db = makePersistence({ sql, getPool, generateId });
  const control = controls || runtime.makeControl({ sql, getPool, isEnabled: () => true });
  const dependencies = { security, explicitSeller };
  function requireEnabled() {
    if (!enabled()) throw error('TASKS_CORE_DISABLED', 'Canonical task core is disabled.');
  }
  function transactionRead(work) {
    return db.transaction(async tx => { await db.schemaReady(tx); return work(tx); });
  }
  function transactionMutation(operation, work) {
    return db.transaction(async tx => {
      await db.schemaReady(tx);
      // Always check the durable R1 fence, including receipt retries, even if a
      // caller forgot the older application flag. SQL guards are the backstop.
      await control.assertAllowed(operation, { transaction: tx, force: true });
      return work(tx);
    });
  }
  function read(work) { requireEnabled(); return transactionRead(work); }
  function mutate(operation, work) { requireEnabled(); return transactionMutation(operation, work); }
  function requireStudio() {
    if (!studioEnabled()) throw error('TASKS_CORE_DISABLED', 'Template Studio is disabled.');
  }
  function readStudio(work) { requireStudio(); return transactionRead(work); }
  function mutateStudio(operation, work) { requireStudio(); return transactionMutation(operation, work); }
  async function task(tx, taskId) {
    const row = (await tx.request().input('tid', sql.VarChar(50), contracts.id(taskId)).query(`
      SELECT i.Id,i.TemplateId,i.ReplacementVersionId,i.ReplacementRevision,i.ReplacementOccurrenceUtc,
        i.AssignedTo,i.ReviewerId,i.Status,p.ProfileKey
      FROM dbo.PemsTaskInstances i WITH(UPDLOCK,HOLDLOCK)
      LEFT JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=i.TemplateId WHERE i.Id=@tid;`)).recordset[0];
    if (!row || row.Id !== taskId) throw missing('Task not found.');
    if (!row.ReplacementVersionId || !row.ProfileKey) throw conflict('Task has no audited canonical profile binding.');
    contracts.profile(row.ProfileKey);
    return { task: row, sellers: await access.taskPortfolio(tx, row.Id) };
  }
  function authorizeTask(user, state, mode) { assertTask(user, state.task, state.sellers, mode, dependencies); }
  function working(taskRow) {
    if (!['DRAFT', 'ASSIGNED', 'ACCEPTED', 'IN_PROGRESS'].includes(taskRow.Status)) {
      throw conflict('Only working tasks can change business items or handoffs.');
    }
  }
  async function participant(tx, userId, sellers, active = true) {
    const user = await access.actor(tx, userId);
    // SQL installations may use case-insensitive keys. Persist only the exact
    // current internal ID, so later exact recipient/owner checks remain valid.
    if (user.Id !== userId) throw forbidden();
    assertCapability(user, 'tasks_view'); assertCapability(user, 'tasks_execute');
    access.assertPortfolio(user, sellers, { active });
    return user;
  }
  function globalManager(user) { return security.globalUser(user) && grant(user, 'tasks_manage'); }
  async function bumpTask(tx, row, eventType) {
    const result = await tx.request().input('tid', sql.VarChar(50), row.Id).input('revision', sql.Int, row.ReplacementRevision).query(`
      DECLARE @changed TABLE(Revision int);
      UPDATE dbo.PemsTaskInstances SET ReplacementRevision=ReplacementRevision+1,UpdatedAt=dbo.GetEnvDate()
        OUTPUT inserted.ReplacementRevision INTO @changed
      WHERE Id=@tid AND ReplacementRevision=@revision AND ReplacementVersionId IS NOT NULL;
      SELECT Revision FROM @changed;`);
    if (result.recordset.length !== 1) throw conflict('The parent task changed before the command committed.');
    const taskRevision = result.recordset[0].Revision;
    await outbox.append(tx, sql, row, taskRevision, eventType);
    return taskRevision;
  }
  async function childWrite(tx, row, operation, work) {
    working(row);
    await writes.grantWrite(tx, sql, row.Id);
    const result = await work();
    const taskRevision = await bumpTask(tx, row, operation);
    await writes.revokeWrite(tx, sql, row.Id);
    return { ...result, taskRevision };
  }
  const context = { sql, generateId, access, db, enabled, read, mutate, task, authorizeTask,
    working, participant, globalManager, childWrite, security };
  const studioContext = { ...context, enabled: studioEnabled, runtimeEnabled: enabled,
    read: readStudio, mutate: mutateStudio, resolveAccessProfile,
    // Historical route dispatch remains readable when authoring is paused.
    // The resolver authenticates again and returns metadata only.
    identify: work => db.transaction(work) };
  const templates = makeTemplates(studioContext);
  const imports = makeWorkbookImport({ ...studioContext, templates });
  async function status(args) {
    const result = await templates.status(args);
    if (!result.enabled) return { ...result, importReady: false };
    return readStudio(async tx => {
      await access.administrator(tx, args.actorId);
      return { ...result, ...await imports.importStatus(tx) };
    });
  }

  async function recordOccurrence({ actorId, requestId, expectedRevision, occurrence, versionId = null, taskId = null, disposition, reason = null }) {
    const command = contracts.command({ requestId, expectedRevision }), o = contracts.occurrence(occurrence);
    if (expectedRevision !== 0) throw conflict('Occurrence identity is immutable and starts at revision zero.');
    if (!['RESERVED', 'MISSED', 'DEFERRED', 'LINKED'].includes(disposition)) throw invalid('Invalid occurrence disposition.');
    if (versionId !== null) contracts.id(versionId);
    if (taskId !== null) contracts.id(taskId);
    if ((disposition === 'LINKED' && (!versionId || !taskId)) || (disposition !== 'LINKED' && taskId !== null)) throw invalid('Only LINKED occurrences specify an existing task and require its pinned version.');
    reason = boundedText(reason, 'occurrence reason', { optional: !['MISSED', 'DEFERRED'].includes(disposition) });
    const operation = ['RESERVED', 'LINKED'].includes(disposition) ? 'admit' : 'write';
    return mutate(operation, async tx => {
      const user = await access.administrator(tx, actorId), t = await templates.template(tx, o.value.templateId, { writable: true });
      if (t.ProfileKey !== o.value.profileKey) throw conflict('Occurrence profile does not match the template binding.');
      if (versionId) await templates.version(tx, t.Id, versionId, false);
      if (taskId) {
        const state = await task(tx, taskId);
        authorizeTask(user, state, 'view');
        if (state.task.TemplateId !== t.Id || state.task.ReplacementVersionId !== versionId
          || new Date(state.task.ReplacementOccurrenceUtc).toISOString() !== o.value.scheduledAtUtc) {
          throw conflict('The occurrence must match the exact existing task, version and scheduled instant.');
        }
      }
      const payload = { occurrence: o.value, versionId, taskId, disposition, reason };
      const receipt = await db.receipt(tx, 'OCCURRENCE', t.Id, user.Id, command, payload);
      if (receipt.replay) return receipt.replay;
      const request = () => tx.request().input('tid', sql.VarChar(50), t.Id).input('profile', sql.VarChar(50), o.value.profileKey)
        .input('occurrence', sql.NVarChar(200), o.value.occurrenceKey).input('group', sql.NVarChar(200), o.value.groupKey);
      const existing = (await request().query(`SELECT * FROM dbo.PemsTaskOccurrenceIdentities WITH(UPDLOCK,HOLDLOCK)
        WHERE TemplateId=@tid AND ProfileKey=@profile AND OccurrenceKey=@occurrence AND GroupKey=@group;`)).recordset[0];
      if (existing) {
        // The identity excludes version, but changing a scheduled instant or
        // disposition is not a duplicate. Reservations are append-only in R2.
        if (new Date(existing.ScheduledAtUtc).toISOString() !== o.value.scheduledAtUtc || existing.Disposition !== disposition
          || existing.TaskInstanceId !== taskId || existing.Reason !== reason) throw conflict('Occurrence identity already belongs to a different scheduling outcome.');
        const result = { id: existing.Id, versionId: existing.VersionId, taskId: existing.TaskInstanceId, disposition: existing.Disposition, reused: true };
        return db.putReceipt(tx, 'OCCURRENCE', t.Id, user.Id, command, receipt.payloadHash, result);
      }
      const oid = generateId();
      await request().input('id', sql.VarChar(50), oid).input('when', sql.DateTime2(3), new Date(o.value.scheduledAtUtc))
        .input('version', sql.VarChar(50), versionId).input('task', sql.VarChar(50), taskId).input('disposition', sql.VarChar(12), disposition)
        .input('reason', sql.NVarChar(1000), reason).input('actor', sql.VarChar(50), user.Id).query(`
        INSERT dbo.PemsTaskOccurrenceIdentities(Id,TemplateId,ProfileKey,OccurrenceKey,GroupKey,ScheduledAtUtc,VersionId,TaskInstanceId,Disposition,Reason,CreatedBy)
        VALUES(@id,@tid,@profile,@occurrence,@group,@when,@version,@task,@disposition,@reason,@actor);`);
      await db.audit(tx, { kind: 'OCCURRENCE', resourceId: oid, taskId, actorId: user.Id, action: 'OCCURRENCE_RECORDED',
        details: { templateId: t.Id, identityHash: o.identityHash, versionId, disposition, reason } });
      return db.putReceipt(tx, 'OCCURRENCE', t.Id, user.Id, command, receipt.payloadHash,
        { id: oid, versionId, taskId, disposition, reused: false });
    });
  }

  const { template: internalTemplate, version: internalVersion, createDraftInTransaction, bindAliasInTransaction,
    ...publicTemplates } = templates;
  const { importStatus, ...publicImports } = imports;
  return { ...publicTemplates, ...publicImports, status, ...makeItems(context), ...makeHandoffs(context), recordOccurrence };
}

let live;
function service() {
  if (!live) {
    const db = require('../../database/db');
    live = makeCore({ ...db, resolveAccessProfile: require('../accessProfileService').resolveAccessProfile,
      security: require('../sellerSecurity'), explicitSeller: require('../adsCanonicalScope').explicitSeller });
  }
  return live;
}
const methods = ['status', 'listProfiles', 'validateDefinition', 'createDraft', 'updateDraft', 'getVersion', 'listVersions',
  'getTemplateIdentity', 'getStudioOptions', 'previewWorkbook', 'importWorkbook', 'previewMaster','prepareMaster','getImport', 'getVersionSource',
  'bindAlias', 'resolveAlias', 'recordOccurrence', 'putItem', 'listItems', 'requestHandoff', 'transitionHandoff', 'listHandoffs'];
module.exports = { enabled, studioEnabled, makeCore, ...Object.fromEntries(methods.map(method => [method, args => service()[method](args)])) };
