'use strict';

const { randomUUID } = require('node:crypto');
const { id, invalid } = require('./contract');
const { conflict } = require('./lifecycle');
const { MAX_ATTEMPTS } = require('./runStore');
const { canManageRuleTasks } = require('./ruleTasks');
const { pagination } = require('../tasks/corePersistence');
const { sendsAlert } = require('./actions');
const { withExecutionBudget } = require('./executionBudget');
const {trace,measure}=require('./runDiagnostics');
const activeRun=()=>Object.assign(new Error('This rule already has a running execution. Open its run history and recover the original run before starting another.'),{status:503,code:'RULES_RUN_ALREADY_RUNNING'});

const missing = () => Object.assign(new Error('Run not found.'), { status: 404 });
const corrupt = () => Object.assign(new Error('Stored rule execution identity is inconsistent.'), {
  status: 503, code: 'RULES_INTEGRITY',
});
const ineligible = () => Object.assign(new Error('The published rule is no longer active for this request.'), {
  status: 409, code: 'RULES_RUN_INELIGIBLE',
});

function command(input) {
  const keys = ['requestId', 'expectedRevision', 'expectedVersion'];
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !keys.includes(k))) {
    throw invalid('A run requires a request ID, rule revision and published version.');
  }
  for (const key of ['expectedRevision', 'expectedVersion']) {
    if (!Number.isSafeInteger(input[key]) || input[key] < 1 || input[key] > 2147483647) {
      throw invalid('Select an exact rule revision and published version.');
    }
  }
  return { requestId: id(input.requestId), expectedRevision: input.expectedRevision, expectedVersion: input.expectedVersion };
}

function publicRun(run, viewerId) {
  const { token, leaseExpired, admittedAtMs, requestId, ...output } = run;
  output.leaseExpired=run.status==='RUNNING' && Boolean(leaseExpired);
  if (typeof requestId==='string' && !requestId.includes('.') && viewerId === run.actorId) output.requestId = requestId;
  return output;
}

function checkActive(rule, revision, version, hash) {
  if (rule.r.State !== 'ACTIVE' || rule.r.PublishedVersion !== version || rule.published?.hash !== hash
    || !Number.isInteger(rule.r.LastActivationRevision) || rule.r.LastActivationRevision > revision
    || rule.r.LastActivationRevision < 1) throw ineligible();
}

function classifyFailure(error) {
  const repair=require('./retryPolicy').repairCode(error);
  if(repair)return {code:repair,retryable:false};
  if (error.status === 401 || error.status === 403) return { code: 'RULES_ACCESS_REVOKED', retryable: false };
  if (error.code === 'RULES_RUN_INELIGIBLE') return { code: error.code, retryable: false };
  if (error.code === 'RULES_INTEGRITY' || error.code === 'RULES_SOURCE_INTEGRITY') {
    return { code: 'RULES_EVIDENCE_INTEGRITY', retryable: false };
  }
  if (['RULES_TASK_ROUTE_UNAVAILABLE', 'RULES_TASK_ROUTE_AMBIGUOUS', 'RULES_TASK_ADMISSION_BLOCKED'].includes(error.code)) {
    return { code: error.code, retryable: true };
  }
  if (['RULES_TASK_SUPERSEDED', 'RULES_TASK_SCOPE_CHANGED', 'RULES_TASK_IDENTITY_CHANGED', 'RULES_TASK_TEMPLATE_UNAVAILABLE'].includes(error.code)) {
    return { code: error.code, retryable: false };
  }
  if (['RULES_PORTFOLIO_LIMIT','RULES_TASK_MERCHANT_MAPPING_MISSING'].includes(error.code)) return {code:error.code,retryable:false};
  if (error.code === 'TASKS_CONTRACT_INVALID') return {code:'RULES_TASK_ADMISSION_BLOCKED',retryable:true};
  if (error.status === 400) return { code: 'RULES_INVALID_INPUT', retryable: false };
  if (['RULES_ALERT_UNAVAILABLE','RULES_RUN_TIMEOUT','RULES_RUN_ALREADY_RUNNING'].includes(error.code)) return { code:error.code, retryable:true };
  if (error.status === 503 || error.number === 1205 || error.code === 'ETIMEOUT') {
    return { code: 'RULES_TEMPORARILY_UNAVAILABLE', retryable: true };
  }
  return { code: 'RULES_EXECUTION_ERROR', retryable: false };
}

function makeExecution({ sql, db, executionDb=db, readDb=db, boundedSql=false, authorize, portfolio, planAssigned, assignedSellerIds, selectedBuyBox = async()=>null, allowedSources, loadRule, loadVersion, store, evaluateRun, ruleTasks, ruleAlerts, automatic, generateId = randomUUID, logger=console, budget=withExecutionBudget }) {
  function executionTransaction(work){
    return executionDb.transaction(async tx=>{
      if(boundedSql)await tx.request().query('SET LOCK_TIMEOUT 5000;');
      return budget(tx,work);
    });
  }
  function logStage(runId,ruleId,stage,details={}){
    logger.info?.('Rulesets execution stage',{runId,ruleId,stage,...details});
  }
  async function context(tx, actorId, ruleId, write) {
    const user = await authorize(tx, actorId, write);
    await store.ready(tx);
    const rule = await loadRule(tx, user, ruleId, write);
    return { user, rule };
  }

  async function pinned(tx, user, rule, run) {
    const version = rule.published?.version === run.version
      ? rule.published : await loadVersion(tx, rule.r.Id, run.version);
    if (run.ruleId !== rule.r.Id || version.hash !== run.configHash) throw corrupt();
    if (version.config.sellerScope === 'ALL_ASSIGNED' && run.status === 'SUCCEEDED') {
      // Historic results can include sellers that subsequently moved marketplaces.
      const sellerIds = run.metadata?.scopeSellerIds;
      if (!Array.isArray(sellerIds)) throw corrupt();
      await portfolio(tx, user, { ...version.config, sellerIds }, false);
    } else {
      await portfolio(tx, user, version.config, false);
    }
    return version;
  }

  async function claim(tx, actorId, ruleId, command, occurrence) {
    const { user, rule } = await context(tx, actorId, ruleId, true);
    if (occurrence) await automatic.fence(tx, occurrence, rule);
    const requestId = occurrence ? occurrence.requestId : command.requestId;
    const prior = await store.findRequest(tx, user.Id, requestId);
    // Draft edits advance the rule revision. The activation stays approved until
    // a pause or publication, and a retry must keep its original run revision.
    const cmd = occurrence ? { requestId, expectedVersion: occurrence.version,
      expectedRevision: prior?.revision ?? rule.r.Revision } : command;
    if (prior) {
      if (prior.ruleId !== rule.r.Id || prior.requestId !== cmd.requestId || prior.revision !== cmd.expectedRevision
        || prior.version !== cmd.expectedVersion) throw conflict('Request ID is already in use for a different run.');
      await pinned(tx, user, rule, prior);
      if (prior.status === 'RUNNING' && prior.leaseExpired && prior.attempts >= MAX_ATTEMPTS) {
        return { run: await store.expireExhausted(tx, prior.id) ?? prior, replayed: true };
      }
      const mayRetry = prior.status === 'RUNNING' ? prior.leaseExpired : prior.status === 'FAILED' && prior.retryable;
      if (mayRetry && prior.attempts < MAX_ATTEMPTS) {
        if(await store.findActive?.(tx,ruleId,prior.id))throw activeRun();
        const token = generateId();
        const run = await store.reclaim(tx, prior.id, token);
        if (run) return { run, token, replayed: true };
      }
      return { run: prior, replayed: true };
    }

    if (rule.r.Revision !== cmd.expectedRevision || rule.r.PublishedVersion !== cmd.expectedVersion) {
      throw conflict('Rule changed. Reload its revision and published version.');
    }
    checkActive(rule, cmd.expectedRevision, cmd.expectedVersion, rule.published?.hash);
    await portfolio(tx, user, rule.published.config, true);
    if(await store.findActive?.(tx,ruleId))throw activeRun();
    const token = generateId();
    const run = await store.createClaim(tx, { id: generateId(), ruleId: rule.r.Id, actorId: user.Id,
      requestId: cmd.requestId, revision: cmd.expectedRevision, version: cmd.expectedVersion,
      configHash: rule.published.hash, token });
    return { run, token, replayed: false };
  }

  async function perform(tx, actorId, ruleId, runId, token, occurrence) {
    const { user, rule } = await context(tx, actorId, ruleId, true);
    if (occurrence) await automatic.fence(tx, occurrence, rule);
    const run = await store.findById(tx, rule.r.Id, runId, true);
    if (!run) throw missing();
    const version = await pinned(tx, user, rule, run);
    if (run.status !== 'RUNNING' || run.token !== token) return run;
    if(run.leaseExpired)throw Object.assign(new Error('The execution lease expired before work began.'),{status:503,code:'RULES_RUN_TIMEOUT'});
    logStage(runId,ruleId,'RESOLVE_SELLERS',{attempt:run.attempts});
    checkActive(rule, run.revision, run.version, run.configHash);
    await portfolio(tx, user, version.config, true);
    if (!Number.isSafeInteger(run.admittedAtMs)) throw corrupt();
    const dynamic=version.config.sellerScope==='ALL_ASSIGNED';
    const routingPlan = dynamic&&version.config.action==='CREATE_TASK' ? await planAssigned(tx, user, version.config) : null;
    const alertSellerIds=dynamic&&version.config.action==='SEND_ALERT'?await assignedSellerIds(tx,user):null;
    const buyBox = routingPlan ? routingPlan.buyBox : await selectedBuyBox(tx,user,version.config);
    const config = { ...version.config, ...(routingPlan && {sellerIds:routingPlan.sellerIds}), ...(alertSellerIds&&{sellerIds:alertSellerIds}), ...(buyBox && {buyBox,ruleId:rule.r.Id}) };
    logStage(runId,ruleId,'EVALUATE_PRODUCTS',{sellers:config.sellerIds.length});
    const outcome = await measure('evaluate',()=>evaluateRun(tx, sql, config, run.admittedAtMs));
    logStage(runId,ruleId,'EVALUATED',{evaluated:outcome.evaluated,matched:outcome.matched,unknown:outcome.unknown});
    if(alertSellerIds)outcome.metadata.scopeSellerIds=alertSellerIds;
    if (routingPlan) {
      outcome.metadata.scopeSellerIds = routingPlan.scopeSellerIds;
      outcome.metadata.taskRouting = { selectedSellerCount: routingPlan.scopeSellerIds.length,
        evaluatedSellerCount: routingPlan.sellerIds.length, skippedSellers: routingPlan.skippedSellers };
    }
    if (config.action === 'CREATE_TASK') {
      logStage(runId,ruleId,'ASSIGN_TASKS',{matched:outcome.matched});
      try {
        const { newTaskLinks, assignmentChanges, taskImpact } = await ruleTasks.apply(tx, {
          actorId: user.Id, run, config, items: outcome.items, routingPlan,
        });
        outcome.newTaskLinks = newTaskLinks;
        if(taskImpact.newItems+taskImpact.reusedItems!==outcome.matched)throw corrupt();
        outcome.metadata.taskImpact=taskImpact;
        logStage(runId,ruleId,'TASKS_PREPARED',{taskCount:new Set(newTaskLinks.map(link=>link.taskId)).size});
        if (routingPlan) outcome.metadata.taskRouting.assignmentChanges = assignmentChanges;
      } catch (cause) {
        if ([400, 409].includes(cause.status) && !String(cause.code).startsWith('RULES_')) {
          throw Object.assign(new Error('The task workflow could not accept this assignment.'), {
            status: 409, code: 'RULES_TASK_ADMISSION_BLOCKED', cause,
          });
        }
        throw cause;
      }
    }
    if (sendsAlert(config)) {
      outcome.metadata.alert = await ruleAlerts.deliver(tx, {user,run,config,matched:outcome.matched,newTaskLinks:outcome.newTaskLinks||[]});
      if (config.action === 'SEND_ALERT') outcome.alertOnly = true;
    }
    logStage(runId,ruleId,'PERSIST_RESULTS');
    const completed = await measure('persistResults',()=>store.complete(tx, run.id, token, outcome));
    if (!completed) throw corrupt();
    if (occurrence && !await automatic.finish(tx, occurrence, { status: 'SUCCEEDED', runId: run.id })) throw corrupt();
    return completed;
  }

  async function read({ actorId, ruleId, runId }, getItems, page, limit) {
    id(ruleId);
    id(runId);
    if (getItems) pagination(page, limit);
    return readDb.transaction(async tx => {
      const { user, rule } = await context(tx, actorId, ruleId, false);
      const run = await store.findById(tx, rule.r.Id, runId);
      if (!run) throw missing();
      const version = await pinned(tx, user, rule, run);
      return getItems ? store.items(tx, run.id, page, limit, version.config.action === 'CREATE_TASK') : publicRun(run, user.Id);
    });
  }

  async function exportRun({actorId,ruleId,runId,selection='MATCHED'}) {
    id(ruleId);id(runId);
    if(!['MATCHED','ALL'].includes(selection))throw invalid('Choose matched or all evaluated products.');
    return readDb.transaction(async tx=>{
      const {user,rule}=await context(tx,actorId,ruleId,false);
      const run=await store.findById(tx,rule.r.Id,runId);
      if(!run)throw missing();
      const version=await pinned(tx,user,rule,run);
      if(run.status!=='SUCCEEDED')throw conflict('Only completed runs can be exported.');
      const showTaskLinks=version.config.action==='CREATE_TASK';
      const rows=await store.exportItems(tx,run.id,selection,showTaskLinks);
      if(rows.length!==(selection==='MATCHED'?run.matched:run.evaluated))throw corrupt();
      return require('./runExport').exportRows(run,rows,selection,showTaskLinks);
    });
  }

  async function runCommand(actorId, ruleId, cmd, occurrence) {
    id(ruleId);
    const { run, token, replayed } = await trace(logger,{ruleId,phase:'claim'},()=>executionTransaction(async tx => {
      const result = await claim(tx, actorId, ruleId, cmd, occurrence);
      if (occurrence) await automatic.attachRun(tx, occurrence, result.run.id);
      return result;
    }));
    if (!token) return { ...publicRun(run, run.actorId), replayed };

    try {
      const result = await trace(logger,{ruleId,runId:run.id,attempt:run.attempts,phase:'execute'},()=>executionTransaction(tx => perform(tx, actorId, ruleId, run.id, token, occurrence)));
      logStage(run.id,ruleId,'COMMITTED',{status:result.status,matched:result.matched});
      return { ...publicRun(result, run.actorId), replayed };
    } catch (error) {
      // On a lost commit acknowledgement the receipts may already be durable.
      // Only a read/replay under the same request identity can resolve this.
      if (error.code === 'TASKS_COMMIT_OUTCOME_UNKNOWN' || (occurrence &&
        ['RULES_DISPATCH_SUPERSEDED','RULES_DISPATCH_LEASE_LOST','RULES_DISPATCH_CALENDAR_CHANGED'].includes(error.code))) throw error;
      const failure = classifyFailure(error);
      // Emit operational context without exposing catalog records, tokens, SQL
      // text, or a raw provider response. The durable failure code remains safe.
      console.warn('Rulesets execution failed', {ruleId,runId:run.id,failureCode:failure.code,
        errorCode:typeof error.code==='string' && /^[A-Z0-9_]{1,80}$/.test(error.code)?error.code:undefined,
        sqlNumber:Number.isSafeInteger(error.number)?error.number:undefined,
        limit:Number.isSafeInteger(error.limit)?error.limit:undefined});
      const ended=await executionTransaction(tx => store.endFailure(tx, run.id, token, failure));
      if(!occurrence && ended?.status==='FAILED' && !ended.retryable)
        logger.warn?.('Rulesets operator attention',{key:run.id,ruleId,attempts:ended.attempts,failureCode:failure.code});
      if ([401, 403, 404].includes(error.status)) throw error;
      const result = await read({ actorId, ruleId, runId: run.id }, false);
      return { ...result, replayed };
    }
  }

  async function listRuns({ actorId, ruleId, page = 1, limit = 25 }) {
    id(ruleId);
    pagination(page, limit);
    return readDb.transaction(async tx => {
      const { user, rule } = await context(tx, actorId, ruleId, false);
      const result = await store.list(tx, rule.r.Id, allowedSources(user), page, limit, canManageRuleTasks(user));
      return { ...result, runs: result.runs.map(run => publicRun(run, user.Id)) };
    });
  }

  const execute = async ({ actorId, ruleId, input }) => runCommand(actorId, ruleId, command(input));
  const executeAutomatic = occurrence => runCommand(occurrence.actorId, occurrence.ruleId, null, occurrence);
  return { execute, executeAutomatic, listRuns, exportRun, getRun: params => read(params, false),
    getRunItems: ({ page = 1, limit = 25, ...params }) => read(params, true, page, limit) };
}

module.exports = { makeExecution };
