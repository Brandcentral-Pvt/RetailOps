'use strict';

const contract = require('./contract');
const catalog = require('./catalog');
const { sources, byKey, publicSource } = require('./sources/registry');
const { resolveDates } = require('./sourceDates');
const { sendsAlert, alertLimits } = require('./actions');
const { makeAccess, assertCapability, grant } = require('../tasks/currentAccess');
const { makePersistence, makeTaskReadPersistence } = require('../tasks/corePersistence');
const security = require('../sellerSecurity');
const { explicitSeller } = require('../adsCanonicalScope');
const workflow=require('../tasks/ruleWorkflowPolicy');

function accessibleSources(user) {
  return sources.filter(source => source.capabilities.every(capability => grant(user, capability)));
}

function makeService({ sql, getPool, getRulesExecutionPool, getTaskWorkspaceReadPool, resolveAccessProfile, dispatchClock,monitoringClock }) {
  const access = makeAccess({ sql, resolveAccessProfile, security, explicitSeller, id: contract.id });
  const { makeRuleTasks, canManageRuleTasks, PROFILES, BATCH_SIZE } = require('./ruleTasks');
  const admission = require('./taskAdmission').makeTaskAdmission({ sql, getPool, security, explicitSeller, resolveAccessProfile });
  const ruleTasks = makeRuleTasks({ incidents: require('./taskIncidents').makeTaskIncidents(sql), admission });
  const ruleAlerts = require('./ruleAlerts').makeRuleAlerts(sql);
  const db = makePersistence({ sql, getPool, generateId: () => require('node:crypto').randomUUID() });
  const executionDb = getRulesExecutionPool ? makePersistence({sql,getPool:getRulesExecutionPool,maxAttempts:1,observe:require('./runDiagnostics').measure}) : db;
  const readDb = getTaskWorkspaceReadPool ? makeTaskReadPersistence({sql,getPool,getTaskWorkspaceReadPool}) : db;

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
      const canDispatch = security.globalUser(user) && security.marketScope(user) === null &&
        grant(user, 'asinmanager_view') && grant(user, 'rules_manage');
      const canReadAlerts = security.globalUser(user) && security.marketScope(user) === null &&
        grant(user, 'asinmanager_view') && grant(user, 'rules_manage');
      return { sources: available.map(publicSource), operators: contract.operators,
        actions: canConfigure ? contract.actions : canReadAlerts ? ['REPORT','SEND_ALERT'] : ['REPORT'],
        ...(canReadAlerts && { alertAction: { channel:'IN_APP', recipient:'RUN_ACTOR', frequency:'PER_MATCHING_RUN', sellerScopes:['ALL_ASSIGNED'], policy:alertLimits } }),
        ...(canDispatch ? { automaticDispatch: { enabled: dispatchEnabled(), kinds: ['SCHEDULE','POST_SYNC'],
          postSyncSource: 'AMAZON_CATALOG', postSyncSellerLimit: 1, maxCalendarDays: 90 } } : {}),
        ...(canConfigure ? { taskAction: { templateVersionId: 'required', profiles: PROFILES, workflowCompatibility: available.map(source=>({source:source.key,profiles:workflow.workflowMatrix(source.key)})), maxItemsPerTask: BATCH_SIZE, sellerScopes: ['ALL_ASSIGNED'] } } : {}),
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
    // Dynamic rule definitions contain no seller IDs. Their actual portfolio is
    // resolved under the manager's current grants in the evaluation transaction.
    if (config.sellerScope === 'ALL_ASSIGNED' && !config.sellerIds?.length) return;
    const { recordset: sellers } = await tx.request().input('ids', sql.NVarChar(sql.MAX), JSON.stringify(config.sellerIds))
      .query('SELECT s.Id,s.Marketplace,s.IsActive FROM dbo.Sellers s WITH(HOLDLOCK) WHERE s.Id IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@ids))');
    if (sellers.length !== config.sellerIds.length || sellers.some(s => security.market(s.Marketplace) !== 'amazon.in')) {
      throw security.deny();
    }
    access.assertPortfolio(user, sellers, { active });
  }

  async function definitionPortfolio(tx, user, config, active, {authoring=false}={}) {
    await portfolio(tx, user, config, active);
    if (active && sendsAlert(config)) await ruleAlerts.ready(tx,config);
    if(active&&authoring&&config.action==='SEND_ALERT'&&config.sellerScope!=='ALL_ASSIGNED')throw contract.invalid('New alert rules apply to all assigned sellers.');
    if (active && config.action === 'CREATE_TASK') {
      if(authoring&&config.sellerScope!=='ALL_ASSIGNED')throw contract.invalid('Automatic task rules apply to all assigned sellers.');
      return ruleTasks.prepare(tx, user.Id, config,{requireSellerOwner:authoring});
    }
  }

  async function assignedSellerIds(tx,user){
    assertCapability(user, 'rules_manage');
    const request = tx.request();
    const where = security.bindScope(request, sql, user, { marketplace: 'amazon.in', status: 'Active' }, 's');
    const { recordset } = await request.query(`SELECT s.Id FROM dbo.Sellers s WITH(HOLDLOCK) ${where} ORDER BY s.Id`);
    return recordset.map(row => row.Id);
  }
  async function planAssigned(tx, user, config, {authoring=false}={}) {
    const sellerIds = await assignedSellerIds(tx,user);
    let plan = await ruleTasks.planAssigned(tx, { actorId: user.Id, config: { ...config, sellerIds },requireSellerOwner:authoring });
    if (plan.prepared.profileKey === 'BUY_BOX_RECOVERY') plan = await require('./buyBoxPortfolio').applyMerchantPolicy(tx, sql, plan);
    return { ...plan, scopeSellerIds: sellerIds };
  }

  async function selectedBuyBox(tx,user,config,prepared) {
    if(config.action!=='CREATE_TASK')return null;
    const version=prepared||await ruleTasks.prepare(tx,user.Id,config);
    return require('./buyBoxPortfolio').selectedMerchantPolicy(tx,sql,version,config.sellerIds);
  }

  async function preview({ actorId, input, coverage='sample',authoring=false }) {
    if (!['sample','full'].includes(coverage)) throw contract.invalid('Choose sample or full preview.');
    const config = contract.normalize(input);
    if(authoring&&['CREATE_TASK','SEND_ALERT'].includes(config.action)&&config.sellerScope!=='ALL_ASSIGNED')throw contract.invalid('Automatic task and alert rules apply to all assigned sellers.');
    return db.transaction(async tx => {
      const user = await authorize(tx, actorId, false);
      await portfolio(tx, user, config, true);
      if(config.action==='SEND_ALERT'&&config.sellerScope==='ALL_ASSIGNED'){
        const sellerIds=await assignedSellerIds(tx,user);
        return {...await catalog.preview(tx,sql,{...config,sellerIds},Date.now(),undefined,coverage),alertScope:{sellerCount:sellerIds.length}};
      }
      if (config.sellerScope === 'ALL_ASSIGNED') {
        const plan = await planAssigned(tx, user, config,{authoring});
        const matches = new Map();
        const result = await catalog.preview(tx, sql, { ...config, sellerIds: plan.sellerIds, buyBox: plan.buyBox }, Date.now(), matches, coverage);
        const groups = new Map();
        for (const { sellerId, sellerName, assignee, reviewer } of plan.routes) {
          const key = JSON.stringify([assignee.id, reviewer.id]);
          if (!groups.has(key)) groups.set(key, { assignee, reviewer, matched: 0, sellers: [] });
          const group = groups.get(key);
          const matched = matches.get(sellerId) || 0;
          group.sellers.push({ sellerId, sellerName, matched });
          group.matched += matched;
        }
        return { ...result, taskRouting: { ready: plan.routes.length > 0 && plan.skippedSellers.length === 0,
          selectedSellerCount: plan.scopeSellerIds.length, evaluatedSellerCount: plan.sellerIds.length,
          groups: [...groups.values()], skippedSellers: plan.skippedSellers } };
      }
      const prepared = config.action === 'CREATE_TASK' ? await ruleTasks.prepare(tx, user.Id, config) : undefined;
      const buyBox = await selectedBuyBox(tx,user,config,prepared);
      const result = await catalog.preview(tx, sql, buyBox ? {...config,buyBox} : config,Date.now(),undefined,coverage);
      if (config.action === 'CREATE_TASK' && grant(user, 'rules_manage')) {
        result.taskRouting = await admission.previewRouting(tx, { actorId: user.Id,
          versionId: config.task.templateVersionId, prepared, sellerIds: config.sellerIds });
      }
      return result;
    });
  }
  const allowedSources = user => accessibleSources(user).map(source => source.key);
  const { loadExecutionRule, loadVersion, mutateInTransaction, ...repository } = require('./repository')
    .makeRepository({ sql, db, authorize, portfolio: definitionPortfolio, allowedSources });
  const { dispatchEnabled } = require('./automaticWorker');
  const operations=require('./operations').makeOperations({sql,db,authorize,allowedSources,dispatchEnabled});
  const sellerFailures=require('./sellerFailures').makeSellerFailures({sql,db,authorize,allowedSources});
  const monitoring=require('./monitoring').makeMonitoring({sql,db:readDb,authorize,allowedSources,dispatchEnabled,nativeEnabled:require('../tasks/r18ScheduleService').enabled,clock:monitoringClock});
  const calendars = require('../tasks/r4BusinessCalendars').makeBusinessCalendars({ sql, getPool, resolveAccessProfile, security, explicitSeller });
  const dispatchStore = require('./dispatchStore').makeDispatchStore(sql, { getCalendar: calendars.getForRule });
  const { fence, ...dispatch } = require('./dispatchService').makeDispatchService({ db, store: dispatchStore,
    authorize, loadRule: loadExecutionRule, loadVersion, portfolio, definitionPortfolio,
    getCalendar: calendars.getForRule, enabled: dispatchEnabled, clock: dispatchClock });
  const { executeAutomatic, ...execution } = require('./execution').makeExecution({ sql, db, executionDb, readDb, boundedSql:Boolean(getRulesExecutionPool), authorize, portfolio, planAssigned, assignedSellerIds, selectedBuyBox, allowedSources,
    loadRule: loadExecutionRule, loadVersion, store: require('./runStore').makeRunStore(sql),
    evaluateRun: catalog.evaluateRun, ruleTasks, ruleAlerts, automatic: { fence, attachRun: dispatchStore.attachRun, finish: dispatchStore.finish } });
  const executeTick = require('./automaticRuntime').makeTick({ db, store: dispatchStore, execute: executeAutomatic, enabled: dispatchEnabled });
  async function escalateOnce(){
    if(!dispatchEnabled())return {processed:false};
    return db.transaction(tx=>require('./failureManagement').processOne(tx,sql,async receipt=>{
      try{
        const user=await authorize(tx,receipt.actorId,true);
        const rule=await loadExecutionRule(tx,user,receipt.ruleId,false,true);
        const binding=await dispatchStore.get(tx,receipt.ruleId,true);
        if(!binding?.enabled||binding.generation!==receipt.generation||binding.version!==receipt.version||
          binding.actorId!==receipt.actorId||rule.r.State!=='ACTIVE'||rule.r.LastActivationRevision!==binding.activationRevision||
          rule.published?.version!==receipt.version)return {reason:'APPROVAL_CHANGED'};
        await portfolio(tx,user,rule.published.config,false);
        if(binding.config.kind==='SCHEDULE'){
          const calendar=await calendars.getForRule(tx,user.Id,binding.config.calendarId);
          if(calendar.revision!==binding.config.calendarRevision)return {reason:'CALENDAR_CHANGED'};
        }
        return {allowed:true};
      }catch(e){if([400,401,403,404,409,410].includes(e.status))return {reason:'APPROVER_ACCESS_OR_CONFIG_CHANGED'};throw e;}
    }));
  }
  async function tick(){
    // Dispatch outcomes stay committed even if inbox delivery is temporarily unavailable.
    const result=await executeTick();
    try{for(let i=0;i<10&&dispatchEnabled();i++){if(!(await escalateOnce()).processed)break;}}
    catch(e){console.warn('Rulesets failure escalation unavailable',{code:e.code||'RULES_FAILURE_ESCALATION_UNAVAILABLE'});}
    return result;
  }
  const listOptions = require('./editorOptions').makeEditorOptions({ db, sql, authorize, taskAdmission: admission });
  const migration = require('./legacyMigration').makeLegacyMigration({ sql, db, authorize,
    portfolio: definitionPortfolio, mutateInTransaction });
  const preflight=require('./taskPreflight').makePreflight({readDb,authorize,loadRule:loadExecutionRule,portfolio,
    ready:require('./runStore').makeRunStore(sql).ready,admissionState:tx=>require('../taskRuntimeControl').assertAllowed('admit',{transaction:tx,force:true}),
    prepare:ruleTasks.prepare,selectedRouting:admission.previewRouting,selectedBuyBox,planAssigned,alertReady:ruleAlerts.ready,
    dispatchEnabled,binding:dispatchStore.get,calendar:calendars.getForRule});
  return { schema, preview, listOptions, operations,sellerFailures,monitoring,preflight, ...migration, ...repository, ...execution, ...dispatch, tick,escalateOnce };
}
module.exports = { makeService };
