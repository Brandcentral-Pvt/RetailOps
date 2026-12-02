'use strict';

const contracts = require('./canonicalContracts');
const { conflict, invalid, missing, error, pagination } = require('./corePersistence');

function makeTemplates({ sql, generateId, access, db, enabled, read, mutate }) {
  async function template(tx, templateId, { writable = false } = {}) {
    const row = (await tx.request().input('id', sql.VarChar(50), contracts.id(templateId)).query(`
      SELECT t.Id,t.IsActive,t.AutoAssign,t.RetiredAt,p.ProfileKey
      FROM dbo.PemsTaskTemplates t WITH(UPDLOCK,HOLDLOCK)
      LEFT JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=t.Id WHERE t.Id=@id;`)).recordset[0];
    if (!row || row.Id !== templateId) throw missing('Template not found.');
    if (writable && (row.IsActive || row.AutoAssign || row.RetiredAt)) throw conflict('Canonical templates must be inactive and not retired.');
    return row;
  }
  async function version(tx, templateId, versionId, canonicalOnly = true) {
    const row = (await tx.request().input('tid', sql.VarChar(50), contracts.id(templateId))
      .input('vid', sql.VarChar(50), contracts.id(versionId)).query(`
      SELECT * FROM dbo.PemsTaskTemplateVersions WITH(UPDLOCK,HOLDLOCK) WHERE TemplateId=@tid AND Id=@vid;`)).recordset[0];
    if (!row || row.Id !== versionId || row.TemplateId !== templateId) throw missing('Template version not found.');
    if (canonicalOnly && row.ContractSchemaVersion !== 1) throw conflict('The version does not use the canonical contract.');
    return row;
  }
  function persisted(row) {
    try {
      const result = contracts.definition(JSON.parse(row.DefinitionJson));
      const policyJson = JSON.stringify(result.value.policy);
      const sourceJson = result.value.source ? JSON.stringify(result.value.source) : null;
      if (row.ContractSchemaVersion !== 1 || result.hash !== row.DefinitionHash || result.json !== row.DefinitionJson
        || row.ProfileKey !== result.value.profileKey || row.Priority !== result.value.priority
        || row.PolicyJson !== policyJson || row.PolicyHash !== contracts.hash(result.value.policy)
        || row.SourceProvenanceJson !== sourceJson) throw new Error('Inconsistent stored contract.');
      return result;
    } catch (cause) {
      throw Object.assign(error('TASKS_CORE_INTEGRITY', 'Stored canonical contract failed its integrity check.'), { cause });
    }
  }
  function result(row, definition) {
    return { id: row.Id, templateId: row.TemplateId, version: row.VersionNumber, revision: row.Revision,
      status: row.Status, hash: row.DefinitionHash, profileKey: row.ProfileKey, readiness: contracts.readiness(definition) };
  }
  function fields(request, definition) {
    return request.input('definition', sql.NVarChar(sql.MAX), definition.json).input('hash', sql.Char(64), definition.hash)
      .input('profile', sql.VarChar(50), definition.value.profileKey).input('priority', sql.VarChar(2), definition.value.priority)
      .input('policy', sql.NVarChar(sql.MAX), JSON.stringify(definition.value.policy)).input('policyHash', sql.Char(64), contracts.hash(definition.value.policy))
      .input('source', sql.NVarChar(sql.MAX), definition.value.source ? JSON.stringify(definition.value.source) : null);
  }
  async function bindProfile(tx, user, templateId, profileKey, reason) {
    await tx.request().input('tid', sql.VarChar(50), templateId).input('profile', sql.VarChar(50), profileKey)
      .input('actor', sql.VarChar(50), user.Id).input('reason', sql.NVarChar(1000), reason).query(`
      INSERT dbo.PemsTaskTemplateProfiles(TemplateId,ProfileKey,CreatedBy,Reason) VALUES(@tid,@profile,@actor,@reason);`);
  }
  async function status({ actorId }) {
    // Disabled mode does not require an additive migration, but still resolves
    // the current administrator instead of trusting a cached token permission.
    if (!enabled()) return db.transaction(async tx => {
      await access.administrator(tx, actorId);
      return { enabled: false, executionReady: false, publicationReady: false };
    });
    return read(async tx => {
      await access.administrator(tx, actorId);
      return { enabled: true, schemaVersion: 1, executionReady: false, publicationReady: false };
    });
  }
  async function listProfiles({ actorId }) {
    return read(async tx => { await access.administrator(tx, actorId); return { profiles: contracts.profiles() }; });
  }
  async function validateDefinition({ actorId, definition }) {
    const d = contracts.definition(definition);
    return read(async tx => {
      await access.administrator(tx, actorId);
      return { definition: d.value, hash: d.hash, readiness: contracts.readiness(d.value) };
    });
  }
  async function createDraft({ actorId, templateId = null, requestId, expectedRevision, definition }) {
    const command = contracts.command({ requestId, expectedRevision }), d = contracts.definition(definition);
    if (command.expectedRevision !== 0) throw conflict('New draft versions start at revision zero.');
    if (templateId !== null) contracts.id(templateId);
    return mutate('write', async tx => {
      const user = await access.administrator(tx, actorId);
      let t = templateId ? await template(tx, templateId, { writable: true }) : null;
      if (t && t.ProfileKey !== d.value.profileKey) throw conflict('A canonical version must retain its template profile.');
      const scope = templateId || 'global', payload = { templateId, definition: d.value };
      const receipt = await db.receipt(tx, 'DRAFT_CREATE', scope, user.Id, command, payload);
      if (receipt.replay) return receipt.replay;
      if (!t) {
        const tid = generateId();
        await tx.request().input('id', sql.VarChar(50), tid).input('code', sql.VarChar(20), 'CORE-' + generateId().slice(0, 15))
          .input('name', sql.NVarChar(200), d.value.name).input('description', sql.NVarChar(sql.MAX), d.value.description)
          .input('priority', sql.NVarChar(20), d.value.priority).input('actor', sql.VarChar(50), user.Id).query(`
          INSERT dbo.PemsTaskTemplates(Id,TaskCode,Name,Description,Frequency,SLAHours,TATHours,Priority,
            IsActive,AutoAssign,AssigneeRole,DefaultTarget,CreatedBy,CreatedAt,UpdatedAt)
          VALUES(@id,@code,@name,@description,'ONE_TIME',NULL,NULL,@priority,0,0,NULL,NULL,@actor,dbo.GetEnvDate(),dbo.GetEnvDate());`);
        await bindProfile(tx, user, tid, d.value.profileKey, 'Canonical draft profile selected explicitly.');
        t = { Id: tid, ProfileKey: d.value.profileKey };
      }
      const next = (await tx.request().input('tid', sql.VarChar(50), t.Id).query(`
        SELECT ISNULL(MAX(VersionNumber),0)+1 n FROM dbo.PemsTaskTemplateVersions WITH(UPDLOCK,HOLDLOCK) WHERE TemplateId=@tid;`)).recordset[0].n;
      const vid = generateId();
      await fields(tx.request(), d).input('id', sql.VarChar(50), vid).input('tid', sql.VarChar(50), t.Id)
        .input('number', sql.Int, next).input('actor', sql.VarChar(50), user.Id).query(`
        INSERT dbo.PemsTaskTemplateVersions(Id,TemplateId,VersionNumber,DefinitionJson,DefinitionHash,CreatedBy,
          ContractSchemaVersion,ProfileKey,Priority,PolicyJson,PolicyHash,SourceProvenanceJson)
        VALUES(@id,@tid,@number,@definition,@hash,@actor,1,@profile,@priority,@policy,@policyHash,@source);`);
      const value = result({ Id: vid, TemplateId: t.Id, VersionNumber: next, Revision: 0, Status: 'DRAFT', DefinitionHash: d.hash, ProfileKey: t.ProfileKey }, d.value);
      await db.audit(tx, { kind: 'VERSION', resourceId: vid, actorId: user.Id, action: 'CANONICAL_DRAFT_CREATED',
        details: { templateId: t.Id, profileKey: t.ProfileKey, definitionHash: d.hash, policyHash: contracts.hash(d.value.policy) } });
      return db.putReceipt(tx, 'DRAFT_CREATE', scope, user.Id, command, receipt.payloadHash, value);
    });
  }
  async function updateDraft({ actorId, templateId, versionId, requestId, expectedRevision, definition }) {
    const command = contracts.command({ requestId, expectedRevision }), d = contracts.definition(definition);
    contracts.id(templateId); contracts.id(versionId);
    return mutate('write', async tx => {
      const user = await access.administrator(tx, actorId), t = await template(tx, templateId, { writable: true });
      const v = await version(tx, t.Id, versionId); persisted(v);
      if (t.ProfileKey !== d.value.profileKey || v.ProfileKey !== t.ProfileKey) throw conflict('Template profile identity cannot change.');
      const receipt = await db.receipt(tx, 'DRAFT_UPDATE', versionId, user.Id, command, { templateId, versionId, definition: d.value });
      if (receipt.replay) return receipt.replay;
      if (v.Status !== 'DRAFT' || v.Revision !== command.expectedRevision) throw conflict('The draft changed or is no longer editable.');
      await fields(tx.request(), d).input('id', sql.VarChar(50), v.Id).input('rev', sql.Int, command.expectedRevision).query(`
        UPDATE dbo.PemsTaskTemplateVersions SET DefinitionJson=@definition,DefinitionHash=@hash,Priority=@priority,
          PolicyJson=@policy,PolicyHash=@policyHash,SourceProvenanceJson=@source,Revision=Revision+1
        WHERE Id=@id AND Revision=@rev AND Status='DRAFT' AND ContractSchemaVersion=1;`);
      const value = result({ ...v, Revision: v.Revision + 1, DefinitionHash: d.hash }, d.value);
      await db.audit(tx, { kind: 'VERSION', resourceId: v.Id, actorId: user.Id, action: 'CANONICAL_DRAFT_UPDATED',
        details: { templateId, revision: value.revision, definitionHash: d.hash, policyHash: contracts.hash(d.value.policy) } });
      return db.putReceipt(tx, 'DRAFT_UPDATE', versionId, user.Id, command, receipt.payloadHash, value);
    });
  }
  async function getVersion({ actorId, templateId, versionId }) {
    return read(async tx => {
      await access.administrator(tx, actorId);
      const t = await template(tx, templateId), v = await version(tx, t.Id, versionId), d = persisted(v);
      if (t.ProfileKey !== v.ProfileKey) throw error('TASKS_CORE_INTEGRITY', 'Template and version profile binding differ.');
      return { ...result(v, d.value), definition: d.value };
    });
  }
  async function listVersions({ actorId, templateId = null, page = 1, limit = 25 }) {
    const p = pagination(page, limit); if (templateId !== null) contracts.id(templateId);
    return read(async tx => {
      await access.administrator(tx, actorId);
      const request = () => tx.request().input('tid', sql.VarChar(50), templateId);
      const total = (await request().query('SELECT COUNT_BIG(*) total FROM dbo.PemsTaskTemplateVersions WHERE ContractSchemaVersion=1 AND (@tid IS NULL OR TemplateId=@tid);')).recordset[0].total;
      const rows = (await request().input('skip', sql.Int, p.skip).input('take', sql.Int, p.limit).query(`
        SELECT * FROM dbo.PemsTaskTemplateVersions WHERE ContractSchemaVersion=1 AND (@tid IS NULL OR TemplateId=@tid)
        ORDER BY CreatedAtUtc DESC,Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`)).recordset;
      return { versions: rows.map(v => result(v, persisted(v).value)), pagination: { page, limit, total: Number(total) } };
    });
  }
  async function bindAlias({ actorId, templateId, requestId, expectedRevision, alias }) {
    const command = contracts.command({ requestId, expectedRevision }), a = contracts.sourceAlias(alias); contracts.id(templateId);
    if (expectedRevision !== 0) throw conflict('Source bindings are immutable and start at revision zero.');
    return mutate('write', async tx => {
      const user = await access.administrator(tx, actorId), t = await template(tx, templateId, { writable: true });
      const receipt = await db.receipt(tx, 'ALIAS_BIND', t.Id, user.Id, command, { templateId, alias: a });
      if (receipt.replay) return receipt.replay;
      if (t.ProfileKey && t.ProfileKey !== a.profileKey) throw conflict('Template identity is already bound to another profile.');
      const request = () => tx.request().input('namespace', sql.VarChar(60), a.namespace).input('source', sql.VarChar(80), a.sourceTaskId)
        .input('variant', sql.VarChar(50), a.variantKey);
      const existing = (await request().query(`SELECT TemplateId,ProfileKey FROM dbo.PemsTaskSourceAliases WITH(UPDLOCK,HOLDLOCK)
        WHERE Namespace=@namespace AND SourceTaskId=@source AND VariantKey=@variant;`)).recordset[0];
      if (existing) throw conflict('The source alias already has an immutable audited binding.');
      if (!t.ProfileKey) {
        const prior = (await tx.request().input('tid', sql.VarChar(50), t.Id).query('SELECT TOP(1) Id FROM dbo.PemsTaskTemplateVersions WHERE TemplateId=@tid;')).recordset[0];
        if (!prior) throw conflict('An unrelated legacy template cannot be adopted through an alias command.');
        await bindProfile(tx, user, t.Id, a.profileKey, a.reason);
      }
      await request().input('tid', sql.VarChar(50), t.Id).input('profile', sql.VarChar(50), a.profileKey)
        .input('actor', sql.VarChar(50), user.Id).input('reason', sql.NVarChar(1000), a.reason).query(`
        INSERT dbo.PemsTaskSourceAliases(Namespace,SourceTaskId,VariantKey,TemplateId,ProfileKey,CreatedBy,Reason)
        VALUES(@namespace,@source,@variant,@tid,@profile,@actor,@reason);`);
      const value = { templateId: t.Id, namespace: a.namespace, sourceTaskId: a.sourceTaskId, variantKey: a.variantKey, profileKey: a.profileKey, revision: 0 };
      await db.audit(tx, { kind: 'TEMPLATE', resourceId: t.Id, actorId: user.Id, action: 'SOURCE_ALIAS_BOUND', details: { ...value, reason: a.reason } });
      return db.putReceipt(tx, 'ALIAS_BIND', t.Id, user.Id, command, receipt.payloadHash, value);
    });
  }
  async function resolveAlias({ actorId, namespace, sourceTaskId, variantKey = '' }) {
    if (typeof namespace !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,59}$/.test(namespace)
      || typeof sourceTaskId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(sourceTaskId)
      || typeof variantKey !== 'string' || variantKey.length > 50) throw invalid('Invalid source alias identity.');
    namespace = namespace.toUpperCase(); sourceTaskId = sourceTaskId.toUpperCase();
    if (sourceTaskId === 'DLY-0012' && !variantKey) throw error('TASKS_PROFILE_AMBIGUOUS', 'DLY-0012 requires an explicit report variant.');
    return read(async tx => {
      await access.administrator(tx, actorId);
      const row = (await tx.request().input('namespace', sql.VarChar(60), namespace).input('source', sql.VarChar(80), sourceTaskId)
        .input('variant', sql.VarChar(50), variantKey).query(`
        SELECT TemplateId templateId,ProfileKey profileKey,Namespace namespace,SourceTaskId sourceTaskId,VariantKey variantKey
        FROM dbo.PemsTaskSourceAliases WHERE Namespace=@namespace AND SourceTaskId=@source AND VariantKey=@variant;`)).recordset[0];
      if (!row) throw missing('No audited source alias is registered.');
      return row;
    });
  }
  return { status, listProfiles, validateDefinition, createDraft, updateDraft, getVersion, listVersions, bindAlias, resolveAlias, template, version };
}

module.exports = { makeTemplates };
