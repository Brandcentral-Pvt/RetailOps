'use strict';

const { id, invalid } = require('./contract');
const { pagination } = require('../tasks/corePersistence');
const { assertCapability } = require('../tasks/currentAccess');
const { bindScope } = require('../sellerSecurity');
const { byKey } = require('./sources/registry');
const workflow=require('../tasks/ruleWorkflowPolicy');

function pageNumber(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d{0,5}$/.test(value)) throw invalid('Invalid option page.');
  return Number(value);
}

function optionsQuery(query = {}) {
  if (Object.keys(query).some(key => !['search', 'page', 'limit', 'ids'].includes(key))) {
    throw invalid('Unsupported option filter.');
  }
  const search = query.search ?? '';
  if (typeof search !== 'string' || search.length > 100) throw invalid('Search must be 100 characters or fewer.');
  let ids = null;
  if (query.ids !== undefined) {
    if (typeof query.ids !== 'string' || query.ids.length > 5099) throw invalid('Invalid selected records.');
    const selected = query.ids ? query.ids.split(',') : [];
    if (selected.length > 100) throw invalid('Select at most 100 records.');
    ids = [...new Set(selected.map(id))];
  }
  const page = pageNumber(query.page, 1);
  const limit = pageNumber(query.limit, 25);
  return { ...pagination(page, limit), search: search.trim(), ids };
}

function makeEditorOptions({ db, sql, authorize, taskAdmission }) {
  return async function listOptions({ actorId, kind, query }) {
    if (!['sellers', 'templates', 'baselines'].includes(kind)) throw invalid('Unknown option list.');
    const {source,baselineVersionId,scope,...filters}=query||{};
    if(scope!==undefined&&(kind!=='templates'||scope!=='ALL_ASSIGNED'))throw invalid('Unsupported automation template scope.');
    if(baselineVersionId!==undefined && (kind!=='templates'||source!=='ACCOUNTING_PRICING'))throw invalid('Unsupported pricing template filter.');
    if(baselineVersionId!==undefined)id(baselineVersionId);
    if(source!==undefined && (kind!=='templates'||typeof source!=='string'||!byKey.has(source))) throw invalid('Unsupported option source.');
    const options = optionsQuery(filters);
    return db.transaction(async tx => {
      const user = await authorize(tx, actorId, false);
      if (kind === 'templates') {
        const selected=source===undefined?null:byKey.get(source);
        if(selected) {
          for(const capability of selected.capabilities) assertCapability(user,capability);
          if(selected.actions&&!selected.actions.includes('CREATE_TASK')) throw invalid('This source does not support employee tasks.');
        }
        return taskAdmission.listTemplates(tx, { actorId: user.Id, ...options,...(scope&&{scope}),
          ...(selected && {profileKeys:workflow.profilesForSource(selected.key), ...(selected.key==='ACCOUNTING_PRICING'&&{baselineVersionId:baselineVersionId??null})}) });
      }

      const request = tx.request()
        .input('ids', sql.NVarChar(sql.MAX), options.ids === null ? null : JSON.stringify(options.ids))
        .input('search', sql.NVarChar(100), options.search)
        .input('skip', sql.Int, options.skip)
        .input('limit', sql.Int, options.limit);
      const sellerScope = bindScope(request, sql, user, { marketplace: 'amazon.in', status: 'Active' }, 's');
      let selection = `SELECT s.Id AS id, s.Name AS name FROM dbo.Sellers s ${sellerScope}`;
      let columns = 'id, name';
      if (kind === 'baselines') {
        for (const capability of byKey.get('ACCOUNTING_PRICING').capabilities) assertCapability(user, capability);
        // The rule stores the R7 template VERSION identity, never a price row or template identity.
        selection = `SELECT v.Id AS id, COALESCE(JSON_VALUE(v.DefinitionJson, '$.name'), t.Name) AS name,
            v.VersionNumber AS version
          FROM dbo.PemsR7AspPolicies p
          JOIN dbo.PemsTaskTemplateVersions v ON v.Id = p.VersionId
          JOIN dbo.PemsTaskTemplates t ON t.Id = v.TemplateId
          WHERE v.ProfileKey = 'ASP_RECONCILIATION' AND v.Status = 'PUBLISHED'
            AND JSON_VALUE(p.ConfigJson, '$.baselineSource') = 'ACCOUNTING_CENTRAL'
            AND EXISTS (
              SELECT 1 FROM dbo.PemsR7ApprovedBaselines b
              JOIN dbo.Sellers s ON s.Id = b.SellerId
              ${sellerScope} AND b.VersionId = p.VersionId AND b.Marketplace = 'amazon.in'
            )`;
        columns = 'id, name, version';
      }
      const candidates = `FROM (${selection}) options
        WHERE (@ids IS NULL OR options.id IN (
          SELECT id COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@ids) WITH (id varchar(50) '$')
        ))
        AND (@search = '' OR CHARINDEX(@search, options.name) > 0 OR options.id = @search)`;
      const result = await request.query(`SELECT COUNT_BIG(*) AS total ${candidates};
        SELECT ${columns} ${candidates}
        ORDER BY name, id OFFSET @skip ROWS FETCH NEXT @limit ROWS ONLY;`);
      return {
        [kind]: result.recordsets[1],
        pagination: { page: options.page, limit: options.limit, total: Number(result.recordsets[0][0].total) },
      };
    });
  };
}
module.exports = { makeEditorOptions, optionsQuery };
