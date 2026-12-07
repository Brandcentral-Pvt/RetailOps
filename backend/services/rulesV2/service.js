'use strict';

const contract = require('./contract');
const catalog = require('./catalog');
const { sources, byKey, publicSource } = require('./sources/registry');
const { resolveDates } = require('./sourceDates');
const { makeAccess, assertCapability, grant } = require('../tasks/currentAccess');
const { makePersistence } = require('../tasks/corePersistence');
const security = require('../sellerSecurity');
const { explicitSeller } = require('../adsCanonicalScope');

function accessibleSources(user) {
  return sources.filter(source => source.capabilities.every(capability => grant(user, capability)));
}

function makeService({ sql, getPool, resolveAccessProfile }) {
  const access = makeAccess({ sql, resolveAccessProfile, security, explicitSeller, id: contract.id });
  const { makeRuleTasks, canManageRuleTasks, PROFILES, BATCH_SIZE } = require('./ruleTasks');
  const ruleTasks = makeRuleTasks({ incidents: require('./taskIncidents').makeTaskIncidents(sql),
    admission: require('./taskAdmission').makeTaskAdmission({ sql, getPool, security, explicitSeller, resolveAccessProfile }) });
  const db = makePersistence({ sql, getPool, generateId: () => require('node:crypto').randomUUID() });

  async function authorize(tx, actorId, write) {
    const user = await access.actor(tx, actorId);
    assertCapability(user, 'rules_view');
    security.assertGlobal(user);
    assertCapability(user, 'asinmanager_view');
    if (write) assertCapability(user, 'rules_manage');
    return user;
  }

  async function schema({ actorId }) {
    return db.transaction(async tx => {
      const user = await access.actor(tx, actorId);
      assertCapability(user, 'rules_view');
      // Catalog schema has historically been public to rules_view. New source
      // discovery follows the same current grants required to read its evidence.
      let available = [byKey.get('AMAZON_CATALOG')];
      if (security.globalUser(user) && security.marketScope(user) === null && grant(user, 'asinmanager_view')) {
        available = accessibleSources(user);
      }
      const canConfigure = security.globalUser(user) && security.marketScope(user) === null &&
        grant(user, 'asinmanager_view') && canManageRuleTasks(user);
      return { sources: available.map(publicSource), operators: contract.operators,
        actions: canConfigure ? contract.actions : ['REPORT'],
        ...(canConfigure ? { taskAction: { templateVersionId: 'required', profiles: PROFILES, maxItemsPerTask: BATCH_SIZE } } : {}),
        limits: { sellers: 100, rows: catalog.MAX, sample: catalog.SAMPLE } };
    });
  }

  async function portfolio(tx, user, config, active) {
    for (const capability of byKey.get(config.source).capabilities) assertCapability(user, capability);
    if (config.action === 'CREATE_TASK') {
      assertCapability(user, 'tasks_view');
      assertCapability(user, 'tasks_manage');
    }
    if (active) resolveDates(config);
    const { recordset: sellers } = await tx.request().input('ids', sql.NVarChar(sql.MAX), JSON.stringify(config.sellerIds))
      .query('SELECT s.Id,s.Marketplace,s.IsActive FROM dbo.Sellers s WITH(HOLDLOCK) WHERE s.Id IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@ids))');
    if (sellers.length !== config.sellerIds.length || sellers.some(s => security.market(s.Marketplace) !== 'amazon.in')) {
      throw security.deny();
    }
    access.assertPortfolio(user, sellers, { active });
  }

  async function definitionPortfolio(tx, user, config, active) {
    await portfolio(tx, user, config, active);
    if (active && config.action === 'CREATE_TASK') await ruleTasks.prepare(tx, user.Id, config);
  }

  async function preview({ actorId, input }) {
    const config = contract.normalize(input);
    return db.transaction(async tx => {
      const user = await authorize(tx, actorId, false);
      await definitionPortfolio(tx, user, config, true);
      return catalog.preview(tx, sql, config);
    });
  }
  const allowedSources = user => accessibleSources(user).map(source => source.key);
  const { loadExecutionRule, loadVersion, ...repository } = require('./repository')
    .makeRepository({ sql, db, authorize, portfolio: definitionPortfolio, allowedSources });
  const execution = require('./execution').makeExecution({ sql, db, authorize, portfolio, allowedSources,
    loadRule: loadExecutionRule, loadVersion, store: require('./runStore').makeRunStore(sql),
    evaluateRun: catalog.evaluateRun, ruleTasks });
  return { schema, preview, ...repository, ...execution };
}
module.exports = { makeService };
