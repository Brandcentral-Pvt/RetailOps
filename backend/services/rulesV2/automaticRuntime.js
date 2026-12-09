'use strict';

const { LEASE_SECONDS } = require('./runStore');
const {repairCode,delay}=require('./retryPolicy');

function failureOutcome(error) {
  const code=repairCode(error);if(code)return {status:'FAILED',failureCode:code};
  if (error.number === 1205) return { status: 'RETRY', failureCode: 'RULES_TEMPORARILY_UNAVAILABLE' };
  if(error.code==='RULES_RUN_ALREADY_RUNNING')return {status:'RETRY',failureCode:error.code,delaySeconds:LEASE_SECONDS+5};
  if(error.code==='RULES_RUN_TIMEOUT')return {status:'RETRY',failureCode:error.code};
  if (error.code === 'RULES_SCHEDULE_MISSED') return { status: 'MISSED', failureCode: error.code };
  if (error.code === 'RULES_DISPATCH_SUPERSEDED' || error.code === 'RULES_DISPATCH_CALENDAR_CHANGED') {
    return { status: 'SKIPPED', failureCode: error.code };
  }
  if ([401, 403].includes(error.status)) return { status: 'FAILED', failureCode: 'RULES_ACCESS_REVOKED' };
  if ([400, 404, 409].includes(error.status)) return { status: 'FAILED', failureCode: 'RULES_DISPATCH_INELIGIBLE' };
  return { status: 'RETRY', failureCode: 'RULES_TEMPORARILY_UNAVAILABLE' };
}

function runOutcome(run) {
  if (run.status === 'RUNNING') return { status: 'RETRY', runId: run.id, failureCode:'RULES_RUN_ALREADY_RUNNING', delaySeconds: LEASE_SECONDS + 5 };
  if (run.status === 'SUCCEEDED') return { status: 'SUCCEEDED', runId: run.id };
  return { status: run.retryable ? 'RETRY' : 'FAILED', runId: run.id, failureCode: run.failureCode };
}

function makeTick({ db, store, execute, enabled, logger=console,random=Math.random }) {
  return async function tick() {
    let processed = 0;
    while (processed < 5 && enabled()) {
      const occurrence = await db.transaction(tx => store.claim(tx));
      if (!occurrence) break;
      let outcome;
      try { outcome = runOutcome(await execute(occurrence)); }
      catch (error) {
        // A missing commit acknowledgement may follow a successful commit. Leave
        // the lease to expire so recovery consults the same durable run identity.
        if (error.code === 'TASKS_COMMIT_OUTCOME_UNKNOWN') throw error;
        if (error.code === 'RULES_DISPATCH_LEASE_LOST') {
          processed++;
          continue;
        }
        outcome = failureOutcome(error);
      }
      if(outcome.status==='RETRY' && outcome.delaySeconds===undefined)outcome.delaySeconds=delay(occurrence.attempts,random);
      const updated=await db.transaction(tx => store.finish(tx, occurrence, outcome));
      if(updated && (outcome.status==='FAILED'||(outcome.status==='RETRY'&&occurrence.attempts>=require('./dispatchStore').MAX_CLAIMS)))
        logger.warn?.('Rulesets operator attention',{key:occurrence.id,ruleId:occurrence.ruleId,attempts:occurrence.attempts,
          failureCode:outcome.status==='RETRY'?'RULES_DISPATCH_EXHAUSTED':outcome.failureCode});
      processed++;
    }
    return { processed };
  };
}

let runtime;
function getRuntime() {
  if (!runtime) {
    const { makeService } = require('./service');
    const deps = { ...require('../../database/db'), resolveAccessProfile: require('../accessProfileService').resolveAccessProfile };
    runtime = { tick: makeService(deps).tick };
  }
  return runtime;
}

module.exports = { makeTick, getRuntime };
