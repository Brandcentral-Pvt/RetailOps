'use strict';

function dispatchEnabled(env = process.env) {
  return env.AUTOMATION_ENABLED === 'true' && env.RULES_V2_DISPATCH_ENABLED === 'true';
}

let timer;
let busy = false;

function startWorker({ logger = console, tick = () => require('./automaticRuntime').getRuntime().tick(),
  intervalMs = 60000 } = {}) {
  if (timer || !dispatchEnabled()) return false;

  async function poll() {
    if (busy || !dispatchEnabled()) return;
    busy = true;
    try {
      await tick();
    } catch (error) {
      logger.error('Automatic rule dispatch failed', { code: error.code || 'RULES_DISPATCH_FAILED' });
    } finally {
      busy = false;
    }
  }

  timer = setInterval(poll, intervalMs);
  timer.unref();
  void poll();
  return true;
}

function stopWorker() {
  clearInterval(timer);
  timer = null;
}

module.exports = { dispatchEnabled, startWorker, stopWorker };
