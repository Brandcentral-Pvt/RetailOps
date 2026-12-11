'use strict';

function dispatchEnabled(env = process.env) {
  return env.AUTOMATION_ENABLED === 'true' && env.RULES_V2_DISPATCH_ENABLED === 'true';
}

let timer;
let busy = false;

function startWorker({ logger = console, tick = () => require('./automaticRuntime').getRuntime().tick(),
  intervalMs = 60000 } = {}) {
  if(timer)return false;
  if(!dispatchEnabled()){
    logger.info?.('Rulesets automatic dispatch disabled',{globalAutomation:process.env.AUTOMATION_ENABLED==='true',
      rulesDispatch:process.env.RULES_V2_DISPATCH_ENABLED==='true'});
    return false;
  }

  async function poll() {
    if (busy || !dispatchEnabled()) return;
    busy = true;
    try {
      const result=await tick();
      if(result?.processed>0)logger.info?.('Rulesets automatic dispatch processed occurrences',{processed:result.processed});
    } catch (error) {
      logger.error('Automatic rule dispatch failed', { code: error.code || 'RULES_DISPATCH_FAILED' });
    } finally {
      busy = false;
    }
  }

  timer = setInterval(poll, intervalMs);
  timer.unref();
  logger.info?.('Rulesets automatic dispatch started',{intervalMs,worker:process.env.NODE_APP_INSTANCE??'standalone'});
  void poll();
  return true;
}

function stopWorker() {
  clearInterval(timer);
  timer = null;
}

module.exports = { dispatchEnabled, startWorker, stopWorker };
