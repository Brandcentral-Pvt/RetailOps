'use strict';

// The stored version identity, rather than a URL or feature flag, selects the
// editor. Keep installations without migration 115 compatible with old tasks.
function invalid(message) {
  return Object.assign(new Error(message), { status: 400, code: 'TASK_TEMPLATE_FILTER_INVALID' });
}

function generation(value) {
  if (value === undefined || value === null || value === '' || value === 'all') return 'all';
  if (value === 'legacy' || value === 'replacement') return value;
  throw invalid('Generation must be all, legacy, or replacement.');
}

function activeFilter(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (value === true || value === 'true' || value === 1 || value === '1') return 1;
  if (value === false || value === 'false' || value === 0 || value === '0') return 0;
  throw invalid('isActive must be true or false.');
}

async function hasVersionTable(db) {
  const result = await db.request().query("SELECT OBJECT_ID('dbo.PemsTaskTemplateVersions','U') AS versionTableId;");
  return Boolean(result.recordset[0]?.versionTableId);
}

function generationClause(value, available) {
  const selected = generation(value);
  if (selected === 'all') return '';
  if (!available) return selected === 'replacement' ? ' AND 1=0' : '';
  return ` AND ${selected === 'legacy' ? 'NOT ' : ''}EXISTS (SELECT 1 FROM dbo.PemsTaskTemplateVersions tv WHERE tv.TemplateId=t.Id)`;
}

function projection(available) {
  if (!available) return {
    columns: 'CAST(0 AS bit) AS isReplacement, CAST(NULL AS varchar(50)) AS latestVersionId, CAST(NULL AS int) AS latestVersionNumber, CAST(NULL AS varchar(20)) AS latestVersionStatus',
    join: '',
  };
  return {
    columns: 'CAST(CASE WHEN latest.Id IS NULL THEN 0 ELSE 1 END AS bit) AS isReplacement, latest.Id AS latestVersionId, latest.VersionNumber AS latestVersionNumber, latest.Status AS latestVersionStatus',
    join: 'OUTER APPLY (SELECT TOP (1) v.Id, v.VersionNumber, v.Status FROM dbo.PemsTaskTemplateVersions v WHERE v.TemplateId=t.Id ORDER BY v.VersionNumber DESC, v.Id DESC) latest',
  };
}

async function assertLegacy(db, sql, templateId) {
  if (!templateId || !(await hasVersionTable(db))) return;
  // All mutation callers hold a transaction. Studio takes the same template
  // lock before inserting versions, preventing a check-then-create race.
  await db.request().input('experienceTemplateId', sql.VarChar(50), templateId)
    .query('SELECT Id FROM dbo.PemsTaskTemplates WITH (UPDLOCK,HOLDLOCK) WHERE Id=@experienceTemplateId;');
  const result = await db.request().input('experienceTemplateId', sql.VarChar(50), templateId)
    .query('SELECT TOP (1) Id FROM dbo.PemsTaskTemplateVersions WHERE TemplateId=@experienceTemplateId;');
  if (result.recordset.length) throw Object.assign(new Error('Open this template in Template Studio. Existing task actions cannot modify or run a versioned template.'), {
    status: 409, code: 'TASK_TEMPLATE_STUDIO_REQUIRED',
  });
}

module.exports = { generation, activeFilter, hasVersionTable, generationClause, projection, assertLegacy };
