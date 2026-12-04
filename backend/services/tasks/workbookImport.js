'use strict';

const contracts = require('./canonicalContracts');
const reader = require('./workbookReader');
const { error, conflict, invalid, missing } = require('./corePersistence');
const { TABLES, INTEGRITY_TRIGGERS } = require('../../migrations/122_tasks_workbook_import');
const MIGRATION = '122_tasks_workbook_import.js';

function makeWorkbookImport({ sql, generateId, access, db, read, mutate, templates }) {
  async function importStatus(tx) {
    try {
      const guards = [...TABLES.map(table => ({ table, trigger: 'TR_TasksControl_' + table })),
        ...INTEGRITY_TRIGGERS.map(([table, trigger]) => ({ table, trigger }))];
      const row = (await tx.request().input('name', sql.NVarChar(200), MIGRATION)
        .input('tables', sql.NVarChar(sql.MAX), JSON.stringify(TABLES)).input('guards', sql.NVarChar(sql.MAX), JSON.stringify(guards)).query(`
        IF OBJECT_ID('dbo.SchemaMigrations','U') IS NULL SELECT 0 ready;
        ELSE SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@name)
          AND NOT EXISTS(SELECT 1 FROM OPENJSON(@tables) j WHERE OBJECT_ID('dbo.'+j.value,'U') IS NULL)
          AND NOT EXISTS(SELECT 1 FROM OPENJSON(@guards) WITH([table] sysname,[trigger] sysname) g
            LEFT JOIN sys.triggers tr ON tr.name=g.[trigger] AND tr.parent_id=OBJECT_ID('dbo.'+g.[table],'U')
            WHERE tr.object_id IS NULL OR tr.is_disabled=1)
          THEN 1 ELSE 0 END ready;`)).recordset?.[0];
      if (row?.ready === 1) return { importReady: true };
    } catch (_) { /* Optional migration absence must not disable existing Studio governance. */ }
    return { importReady: false, importDisabledReason: 'Workbook import schema or its required guards are unavailable.' };
  }
  async function requireImport(tx) {
    if (!(await importStatus(tx)).importReady) throw error('TASKS_WORKBOOK_SCHEMA_UNAVAILABLE', 'Workbook import migration is unavailable.', 503);
  }
  function sourceSnapshot(row) {
    try {
      if (reader.hash(row.SourceJson) !== row.SourceJsonHash) throw new Error('Source snapshot hash mismatch.');
      const source = JSON.parse(row.SourceJson);
      const definition = contracts.definition(source.definition);
      if (definition.hash !== row.ImportedDefinitionHash || source.profileKey !== row.ProfileKey
        || reader.hash(reader.semantic(source)) !== row.SourceContentHash || source.sourceContentHash !== row.SourceContentHash) throw new Error('Source snapshot identity mismatch.');
      return source;
    } catch (cause) { throw Object.assign(error('TASKS_WORKBOOK_INTEGRITY', 'Stored workbook source failed its integrity check.'), { cause }); }
  }
  async function sourceRows(tx, templateId, sourceContentHash = null) {
    const row = (await tx.request().input('template', sql.VarChar(50), templateId).input('source', sql.Char(64), sourceContentHash).query(`
      SELECT TOP(1) s.*,v.VersionNumber,v.Revision,v.Status,v.DefinitionHash
      FROM dbo.PemsTaskVersionSourceSnapshots s WITH(HOLDLOCK)
      JOIN dbo.PemsTaskTemplateVersions v WITH(HOLDLOCK) ON v.TemplateId=s.TemplateId AND v.Id=s.VersionId
      WHERE s.TemplateId=@template AND (@source IS NULL OR s.SourceContentHash=@source)
      ORDER BY v.VersionNumber DESC;`)).recordset[0];
    if (row) row.source = sourceSnapshot(row);
    return row;
  }
  async function plan(tx, normalized, master=false) {
    let priorMaster=null;
    if(master){
      const row=(await tx.request().input('file',sql.NVarChar(255),normalized.file.fileName).input('hash',sql.Char(64),normalized.file.sha256).query('SELECT TOP(1) SourceJson,SourceJsonHash,ManifestJson FROM dbo.PemsTaskWorkbookImports WITH(HOLDLOCK) WHERE FileName=@file AND FileHash=@hash ORDER BY CreatedAtUtc DESC,Id DESC')).recordset[0];
      if(row){if(reader.hash(row.SourceJson)!==row.SourceJsonHash)throw error('TASKS_WORKBOOK_INTEGRITY','Saved master sheet failed its integrity check.');priorMaster=JSON.parse(row.ManifestJson);}
    }
    const profiles = [];
    for (const source of normalized.profiles) {
      let alias = (await tx.request().input('code', sql.VarChar(80), source.sourceTaskId).input('variant', sql.VarChar(50), source.variantKey).query(`
        SELECT TemplateId,ProfileKey,SourceTaskId,VariantKey FROM dbo.PemsTaskSourceAliases WITH(HOLDLOCK)
        WHERE Namespace='WORKBOOK' AND SourceTaskId=@code AND VariantKey=@variant;`)).recordset[0];
      if(master&&!alias){
        const existing=(await tx.request().input('profile',sql.VarChar(50),source.profileKey).query('SELECT TOP(2) p.TemplateId,p.ProfileKey FROM dbo.PemsTaskTemplateProfiles p WITH(HOLDLOCK) JOIN dbo.PemsTaskTemplates t ON t.Id=p.TemplateId WHERE p.ProfileKey=@profile AND t.RetiredAt IS NULL ORDER BY p.TemplateId')).recordset;
        if(existing.length>1)throw conflict('More than one saved template exists for '+source.name+'. Review those templates before preparing the master sheet.');
        if(existing.length===1)alias={...existing[0],SourceTaskId:source.sourceTaskId,VariantKey:source.variantKey};
      }
      let target = null, diff = reader.diffSource(null, source), matching = null, definition=source.definition, reuseSourceSnapshot=false;
      if (alias) {
        if (alias.ProfileKey !== source.profileKey || alias.SourceTaskId !== source.sourceTaskId || alias.VariantKey !== source.variantKey) throw conflict('The workbook alias conflicts with its explicit profile identity.');
        const identity = await templates.template(tx, alias.TemplateId, { writable: true });
        if (identity.ProfileKey !== source.profileKey) throw error('TASKS_WORKBOOK_INTEGRITY', 'The source alias and template profile differ.');
        const latest = (await tx.request().input('template', sql.VarChar(50), alias.TemplateId).query(`
          SELECT TOP(1) Id,VersionNumber,Revision,Status,DefinitionHash FROM dbo.PemsTaskTemplateVersions WITH(HOLDLOCK)
          WHERE TemplateId=@template ORDER BY VersionNumber DESC;`)).recordset[0];
        const previous = await sourceRows(tx, alias.TemplateId);
        matching = await sourceRows(tx, alias.TemplateId, source.sourceContentHash);
        const saved=master&&priorMaster?.profiles?.find(p=>p.profileKey===source.profileKey&&p.templateId===alias.TemplateId);
        let prepared=null;
        if(saved){
          const row=await templates.version(tx,alias.TemplateId,saved.versionId);
          const d=contracts.definition(JSON.parse(row.DefinitionJson));
          if(d.hash!==row.DefinitionHash||d.value.profileKey!==source.profileKey)throw error('TASKS_WORKBOOK_INTEGRITY','Saved master template failed its integrity check.');
          prepared={...row,VersionId:row.Id,ImportedDefinitionHash:saved.preparedHash||row.DefinitionHash,SourceContentHash:source.sourceContentHash};
        }
        if(master&&matching&&!prepared&&!matching.source.definition.activities.length){
          // The unique source snapshot is already in SQL. Add a new editable
          // version referencing it; never replace its original source or draft.
          definition=contracts.definition({...definition,source:matching.source.definition.source}).value;
          reuseSourceSnapshot=true;
        }
        if(prepared)matching=prepared;
        if(master&&matching&&!reuseSourceSnapshot){
          const savedVersion=await templates.version(tx,alias.TemplateId,matching.VersionId);
          const current=contracts.definition(JSON.parse(savedVersion.DefinitionJson));
          if(current.hash!==savedVersion.DefinitionHash||current.value.profileKey!==source.profileKey)throw error('TASKS_WORKBOOK_INTEGRITY','Saved template failed its integrity check.');
          definition=current.value;
        }
        const selected = matching || latest;
        target = { templateId: alias.TemplateId, versionId: matching?.VersionId || selected?.Id || null,
          revision: selected?.Revision ?? null, status: selected?.Status || null,
          sourceContentHash: matching?.SourceContentHash || previous?.SourceContentHash || null,
          latestVersionId: latest?.Id || null, latestRevision: latest?.Revision ?? null, latestDefinitionHash: latest?.DefinitionHash || null,
          editedSinceImport: Boolean(matching && matching.DefinitionHash !== matching.ImportedDefinitionHash),...(master?{preparedHash:matching?.ImportedDefinitionHash||null}:{}) };
        diff = reader.diffSource(matching?.source || previous?.source, source);
      }
      profiles.push({ ...source, definition, target, diff, ...(master?{reuseSourceSnapshot}:{}), action: matching&&!reuseSourceSnapshot ? 'UNCHANGED' : target ? 'NEW_DRAFT' : 'CREATE' });
    }
    const previewHash = reader.hash({ file: normalized.file, profileMappings: normalized.profileMappings,
      profiles: profiles.map(profile => ({ profileKey: profile.profileKey, sourceContentHash: profile.sourceContentHash,
        target: profile.target, action: profile.action, ...(master?{definitionHash:contracts.hash(profile.definition)}:{}) })), groups: normalized.groups, ...(master?{master:true}:{}) });
    const { profileMappings, ...publicSource } = normalized;
    return { ...publicSource, profiles, previewHash };
  }
  async function previewWorkbook({ actorId, fileName, buffer, profileMappings }) {
    return read(async tx => {
      await access.administrator(tx, actorId); await requireImport(tx);
      return plan(tx, reader.normalizeWorkbook({ fileName, buffer, profileMappings }));
    });
  }
  async function previewMaster({actorId}){
    return read(async tx=>{await access.administrator(tx,actorId);await requireImport(tx);return plan(tx,require('./masterTemplateSource').loadMaster(),true);});
  }
  async function prepareMaster({actorId,requestId,expectedRevision,previewHash}){
    return commitNormalized({actorId,requestId,expectedRevision,previewHash,load:()=>require('./masterTemplateSource').loadMaster(),master:true});
  }
  async function importWorkbook({actorId,fileName,buffer,profileMappings,requestId,expectedRevision,previewHash}){
    return commitNormalized({actorId,requestId,expectedRevision,previewHash,load:()=>reader.normalizeWorkbook({fileName,buffer,profileMappings})});
  }
  async function commitNormalized({ actorId, requestId, expectedRevision, previewHash, load, master=false }) {
    const command = contracts.command({ requestId, expectedRevision });
    if (expectedRevision !== 0) throw conflict('An import command starts at revision zero.');
    if (typeof previewHash !== 'string' || !/^[a-f0-9]{64}$/.test(previewHash)) throw invalid('Review an exact workbook preview before importing.');
    return mutate('write', async tx => {
      const user = await access.administrator(tx, actorId); await requireImport(tx);
      const normalized = load();
      if (!normalized.canCommit) throw invalid('Resolve every source profile mapping before importing all 14 drafts.');
      await tx.request().query(`
        DECLARE @lock int;
        EXEC @lock=sys.sp_getapplock @Resource='pems:workbook-import:all-profiles',
          @LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=15000;
        IF @lock<0 THROW 52124,'Another workbook import is in progress. Retry the same request.',1;`);
      const mappingHash = reader.hash(normalized.profileMappings);
      const receiptKind=master?'MASTER_PREPARE':'WORKBOOK_IMPORT';
      const receipt = await db.receipt(tx, receiptKind, 'global', user.Id, command,
        { fileName: normalized.file.fileName, fileSha: normalized.file.sha256, previewHash, mappingHash });
      if (receipt.replay) return receipt.replay;
      const preview = await plan(tx, normalized,master);
      if (preview.previewHash !== previewHash) throw error('TASKS_WORKBOOK_PREVIEW_STALE', 'The workbook or its target drafts changed. Review a fresh import preview.');
      const importId = generateId(), profiles = [], snapshots = [];
      for (const profile of preview.profiles) {
        let version;
        if (profile.action === 'UNCHANGED') {
          version = { id: profile.target.versionId, templateId: profile.target.templateId, revision: profile.target.revision };
        } else {
          version = await templates.createDraftInTransaction(tx, user,
            { templateId: profile.target?.templateId || null, definition: profile.definition });
          if(!profile.reuseSourceSnapshot)snapshots.push({ source: normalized.profiles.find(item => item.profileKey === profile.profileKey), version });
        }
        await templates.bindAliasInTransaction(tx, user, { templateId: version.templateId, reuse: true,
          alias: { namespace: 'WORKBOOK', sourceTaskId: profile.sourceTaskId, variantKey: profile.variantKey,
            profileKey: profile.profileKey, reason: 'Reviewed workbook import preserves this exact source identity.' } });
        let preparedInfo={};
        if(master){
          const saved=await templates.version(tx,version.templateId,version.id);
          const d=contracts.definition(JSON.parse(saved.DefinitionJson));
          if(d.hash!==saved.DefinitionHash)throw error('TASKS_WORKBOOK_INTEGRITY','Saved template failed its integrity check.');
          preparedInfo={activityCount:d.value.activities.length,sourceRowCount:profile.sourceRows.length,preparedHash:profile.action==='UNCHANGED'?profile.target?.preparedHash||d.hash:d.hash};
        }
        profiles.push({ ...preparedInfo,profileKey: profile.profileKey, templateId: version.templateId, versionId: version.id,
          revision: version.revision, outcome: profile.action === 'UNCHANGED' ? 'UNCHANGED' : 'CREATED',
          editedSinceImport: Boolean(profile.target?.editedSinceImport && profile.action === 'UNCHANGED') });
      }
      const result = { id: importId, file: normalized.file, profiles,
        createdCount: profiles.filter(profile => profile.outcome === 'CREATED').length,
        unchangedCount: profiles.filter(profile => profile.outcome === 'UNCHANGED').length };
      const sourceJson = JSON.stringify(normalized), manifestJson = JSON.stringify(result);
      await tx.request().input('id', sql.VarChar(50), importId).input('file', sql.NVarChar(255), normalized.file.fileName)
        .input('fileHash', sql.Char(64), normalized.file.sha256).input('sheet', sql.NVarChar(128), normalized.file.sheet)
        .input('preview', sql.Char(64), previewHash).input('mapping', sql.Char(64), mappingHash)
        .input('source', sql.NVarChar(sql.MAX), sourceJson).input('sourceHash', sql.Char(64), reader.hash(sourceJson))
        .input('manifest', sql.NVarChar(sql.MAX), manifestJson).input('actor', sql.VarChar(50), user.Id).query(`
        INSERT dbo.PemsTaskWorkbookImports(Id,FileName,FileHash,SheetName,PreviewHash,MappingHash,SourceJson,SourceJsonHash,ManifestJson,CreatedBy)
        VALUES(@id,@file,@fileHash,@sheet,@preview,@mapping,@source,@sourceHash,@manifest,@actor);`);
      for (const { source, version } of snapshots) {
        const json = JSON.stringify(source);
        await tx.request().input('version', sql.VarChar(50), version.id).input('template', sql.VarChar(50), version.templateId)
          .input('profile', sql.VarChar(50), source.profileKey).input('import', sql.VarChar(50), importId)
          .input('content', sql.Char(64), source.sourceContentHash).input('source', sql.NVarChar(sql.MAX), json)
          .input('sourceHash', sql.Char(64), reader.hash(json)).input('definition', sql.Char(64), version.hash)
          .input('actor', sql.VarChar(50), user.Id).query(`
          INSERT dbo.PemsTaskVersionSourceSnapshots(VersionId,TemplateId,ProfileKey,ImportId,SourceContentHash,SourceJson,SourceJsonHash,ImportedDefinitionHash,CreatedBy)
          VALUES(@version,@template,@profile,@import,@content,@source,@sourceHash,@definition,@actor);`);
      }
      await db.audit(tx, { kind: 'WORKBOOK_IMPORT', resourceId: importId, actorId: user.Id, action: master?'MASTER_TEMPLATES_PREPARED':'WORKBOOK_DRAFTS_IMPORTED',
        details: { fileHash: normalized.file.sha256, previewHash, mappingHash, createdCount: result.createdCount,
          unchangedCount: result.unchangedCount, profiles: profiles.map(profile => ({ profileKey: profile.profileKey, versionId: profile.versionId })) } });
      return db.putReceipt(tx, receiptKind, 'global', user.Id, command, receipt.payloadHash, result);
    });
  }
  async function getImport({ actorId, importId }) {
    contracts.id(importId);
    return read(async tx => {
      await access.administrator(tx, actorId); await requireImport(tx);
      const row = (await tx.request().input('id', sql.VarChar(50), importId)
        .query('SELECT * FROM dbo.PemsTaskWorkbookImports WHERE Id=@id;')).recordset[0];
      if (!row || row.Id !== importId) throw missing('Workbook import not found.');
      if (reader.hash(row.SourceJson) !== row.SourceJsonHash) throw error('TASKS_WORKBOOK_INTEGRITY', 'Stored import source failed its integrity check.');
      return { ...JSON.parse(row.ManifestJson), source: JSON.parse(row.SourceJson), createdBy: row.CreatedBy,
        createdAt: new Date(row.CreatedAtUtc).toISOString() };
    });
  }
  async function getVersionSource({ actorId, templateId, versionId }) {
    contracts.id(templateId); contracts.id(versionId);
    return read(async tx => {
      await access.administrator(tx, actorId); await requireImport(tx);
      await templates.template(tx, templateId);
      const version = await templates.version(tx, templateId, versionId);
      let declared;
      try {
        const normalized = contracts.definition(JSON.parse(version.DefinitionJson));
        declared = normalized.value.source ? JSON.stringify(normalized.value.source) : null;
        if (normalized.hash !== version.DefinitionHash || normalized.json !== version.DefinitionJson
          || declared !== version.SourceProvenanceJson) throw new Error('Version source mismatch.');
      } catch (cause) { throw Object.assign(error('TASKS_WORKBOOK_INTEGRITY', 'The version source failed its integrity check.'), { cause }); }
      let row = (await tx.request().input('version', sql.VarChar(50), versionId).input('template', sql.VarChar(50), templateId)
        .query('SELECT * FROM dbo.PemsTaskVersionSourceSnapshots WHERE VersionId=@version AND TemplateId=@template;')).recordset[0];
      if (!row && declared !== null) {
        row = (await tx.request().input('template', sql.VarChar(50), templateId).input('profile', sql.VarChar(50), version.ProfileKey)
          .input('source', sql.NVarChar(sql.MAX), declared).query(`
          SELECT TOP(1) * FROM dbo.PemsTaskVersionSourceSnapshots
          WHERE TemplateId=@template AND ProfileKey=@profile
            AND JSON_QUERY(SourceJson,'$.definition.source') COLLATE Latin1_General_100_BIN2=@source COLLATE Latin1_General_100_BIN2
            AND DATALENGTH(JSON_QUERY(SourceJson,'$.definition.source'))=DATALENGTH(@source)
          ORDER BY CreatedAtUtc,VersionId;`)).recordset[0];
      }
      if (!row) return { templateId, versionId, sourceVersionId: null, importId: null, source: null, editedSinceImport: false };
      return { templateId, versionId, sourceVersionId: row.VersionId, importId: row.ImportId, source: sourceSnapshot(row),
        editedSinceImport: version.DefinitionHash !== row.ImportedDefinitionHash };
    });
  }
  return { previewWorkbook, importWorkbook, previewMaster,prepareMaster,getImport, getVersionSource, importStatus };
}
module.exports = { MIGRATION, makeWorkbookImport };
