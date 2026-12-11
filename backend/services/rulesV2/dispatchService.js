'use strict';

const { id, invalid } = require('./contract');
const { conflict } = require('./lifecycle');
const { normalizeTrigger, buildSlots } = require('./dispatchPolicy');
const { pagination } = require('../tasks/corePersistence');

const dispatchError = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
const stale = () => dispatchError('RULES_DISPATCH_SUPERSEDED', 'The approved trigger or rule activation has changed.');

function validateCommand(input, stop) {
  const keys = stop ? ['expectedGeneration'] : ['expectedGeneration', 'expectedVersion', 'expectedRevision', 'trigger'];
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !keys.includes(key))) throw invalid('Unsupported rule trigger fields.');
  for (const key of keys.filter(key => key !== 'trigger')) {
    const min = key === 'expectedGeneration' && !stop ? 0 : 1;
    if (!Number.isSafeInteger(input[key]) || input[key] < min || input[key] >= 2147483647) {
      throw invalid('Select a current rule version, revision and trigger generation.');
    }
  }
}

function makeDispatchService({ db, store, authorize, loadRule, loadVersion, portfolio, definitionPortfolio,
  getCalendar, enabled, clock = async tx => {
    const result = await tx.request().query("SELECT CONVERT(varchar(23),SYSUTCDATETIME(),126)+'Z' AS nowUtc;");
    return new Date(result.recordset[0].nowUtc);
  } }) {
  async function context(tx, actorId, ruleId, write) {
    const user = await authorize(tx, actorId, true);
    const rule = await loadRule(tx, user, id(ruleId), write, true);
    const binding = await store.get(tx, ruleId);
    // A later publication may use a different source or action. The previous
    // approval and its history still require the grants of that pinned version.
    if (binding && binding.version !== rule.published?.version) {
      const prior = await loadVersion(tx, ruleId, binding.version);
      await portfolio(tx, user, prior.config, false);
    }
    return { user, rule, binding };
  }

  async function getDispatch({ actorId, ruleId }) {
    return db.transaction(async tx => {
      const { rule, binding } = await context(tx, actorId, ruleId, false);
      const ruleApprovalCurrent = Boolean(binding?.enabled && rule.r.State === 'ACTIVE' &&
        rule.published?.version === binding.version && rule.r.LastActivationRevision === binding.activationRevision);
      return { binding, dispatchEnabled: enabled(), ruleApprovalCurrent };
    });
  }

  async function setDispatch({ actorId, ruleId, input }) {
    validateCommand(input, false);
    const config = normalizeTrigger(input.trigger);
    return db.transaction(async tx => {
      const { user, rule, binding } = await context(tx, actorId, ruleId, true);
      if ((binding?.generation ?? 0) !== input.expectedGeneration) throw conflict('Trigger changed. Reload its current generation.');
      if (rule.r.State !== 'ACTIVE' || !rule.r.LastActivationRevision || rule.r.Revision !== input.expectedRevision ||
          rule.published?.version !== input.expectedVersion) throw stale();
      const definition = rule.published.config;
      await definitionPortfolio(tx, user, definition, true);
      if (config.kind === 'POST_SYNC' && (definition.source !== 'AMAZON_CATALOG' || definition.sellerIds?.length !== 1)) {
        throw invalid('Post-sync triggers require an Amazon catalog rule for exactly one seller.');
      }
      const slots = config.kind === 'SCHEDULE'
        ? buildSlots(config, await getCalendar(tx, user.Id, config.calendarId), await clock(tx)) : [];
      return store.put(tx, { ruleId, actorId: user.Id, version: rule.published.version,
        activationRevision: rule.r.LastActivationRevision, expectedGeneration: input.expectedGeneration,
        source: definition.source, sellerIds: definition.sellerIds, config, slots });
    });
  }

  async function stopDispatch({ actorId, ruleId, input }) {
    validateCommand(input, true);
    return db.transaction(async tx => {
      await context(tx, actorId, ruleId, true);
      return store.stop(tx, { ruleId, actorId, expectedGeneration: input.expectedGeneration });
    });
  }

  const approvalCurrent = (binding, rule) => Boolean(binding?.enabled && rule.r.State==='ACTIVE' &&
    rule.published?.version===binding.version && rule.r.LastActivationRevision===binding.activationRevision);

  async function listDispatch({ actorId, ruleId, page = 1, limit = 25, state = 'ALL' }) {
    pagination(page, limit);
    if(!['ALL','ATTENTION'].includes(state))throw invalid('Unsupported automatic run filter.');
    return db.transaction(async tx => {
      const {rule,binding}=await context(tx, actorId, ruleId, false);
      const result=await store.listOccurrences(tx, ruleId, page, limit, state);
      return {...result,retryAllowed:enabled()&&approvalCurrent(binding,rule)};
    });
  }

  async function retryDispatch({actorId,ruleId,occurrenceId,input}) {
    if(typeof occurrenceId!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(occurrenceId)||
      !input||typeof input!=='object'||Array.isArray(input)||
      Object.keys(input).some(key=>!['expectedGeneration','expectedAttempts'].includes(key))||
      !Number.isSafeInteger(input.expectedGeneration)||input.expectedGeneration<1||input.expectedGeneration>=2147483647||
      !Number.isSafeInteger(input.expectedAttempts)||input.expectedAttempts<1||input.expectedAttempts>=require('./dispatchStore').MAX_CLAIMS)
      throw invalid('Select an existing pending retry and its current generation and attempt.');
    return db.transaction(async tx=>{
      const {user,rule}=await context(tx,actorId,ruleId,true);
      const binding=await store.get(tx,ruleId,true);
      if(!enabled())throw dispatchError('RULES_DISPATCH_DISABLED','Automatic rule execution is disabled.',503);
      if(!approvalCurrent(binding,rule)||binding.generation!==input.expectedGeneration)throw stale();
      // Both the requesting manager and the original approving manager must
      // retain current source and task grants. Execution still uses the pinned
      // approval and revalidates all admission and marketplace fences.
      await portfolio(tx,user,rule.published.config,true);
      const approver=binding.actorId===user.Id?user:await authorize(tx,binding.actorId,true);
      await portfolio(tx,approver,rule.published.config,true);
      if(binding.config.kind==='SCHEDULE'){
        const calendar=await getCalendar(tx,binding.actorId,binding.config.calendarId);
        if(calendar.revision!==binding.config.calendarRevision)
          throw dispatchError('RULES_DISPATCH_CALENDAR_CHANGED','Approve the trigger against the new calendar revision.');
      }
      return store.expediteRetry(tx,{ruleId,occurrenceId,expectedGeneration:input.expectedGeneration,expectedAttempts:input.expectedAttempts},user.Id);
    });
  }

  async function reviewFailure({actorId,ruleId,occurrenceId,input}){
    if(typeof occurrenceId!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(occurrenceId)||
      !input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['expectedGeneration','expectedAttempts','reason'].includes(k))||
      !Number.isSafeInteger(input.expectedGeneration)||input.expectedGeneration<1||input.expectedGeneration>=2147483647||
      !Number.isSafeInteger(input.expectedAttempts)||input.expectedAttempts<0||input.expectedAttempts>require('./dispatchStore').MAX_CLAIMS||
      typeof input.reason!=='string'||input.reason.trim().length<5||input.reason.length>1000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.reason))throw invalid('Review the exact failed occurrence and provide a reason.');
    return db.transaction(async tx=>{
      const {user,rule}=await context(tx,actorId,ruleId,true);
      const binding=await store.get(tx,ruleId,true);
      if(!binding||binding.generation!==input.expectedGeneration)throw stale();
      const version=binding.version===rule.published?.version?rule.published:await loadVersion(tx,ruleId,binding.version);
      await portfolio(tx,user,version.config,false);
      return store.reviewFailure(tx,{ruleId,occurrenceId,expectedGeneration:input.expectedGeneration,expectedAttempts:input.expectedAttempts,actorId:user.Id,reason:input.reason.trim()});
    });
  }
  async function fence(tx, occurrence, rule) {
    if (!enabled()) throw dispatchError('RULES_DISPATCH_DISABLED', 'Automatic rule execution is disabled.', 503);
    const binding = await store.fence(tx, occurrence);
    if (rule.r.State !== 'ACTIVE' || rule.published?.version !== occurrence.version ||
        rule.r.LastActivationRevision !== occurrence.activationRevision) throw stale();
    if (binding.config.kind === 'SCHEDULE') {
      const calendar = await getCalendar(tx, occurrence.actorId, binding.config.calendarId);
      if (calendar.revision !== binding.config.calendarRevision) {
        throw dispatchError('RULES_DISPATCH_CALENDAR_CHANGED', 'Approve the trigger against the new calendar revision.');
      }
    }
  }
  return { getDispatch, setDispatch, stopDispatch, listDispatch, retryDispatch, reviewFailure,fence };
}

module.exports = { makeDispatchService };
