const queueService = require('../services/queueService');
const { QUEUES } = require('./queueDefinitions');
const logger = require('../utils/logger');
const taskRuntimeControl = require('../services/taskRuntimeControl');

function controlFailure(job, err) {
  if (!taskRuntimeControl.isControlError(err)) throw err;
  const failure = taskRuntimeControl.normalizeError(err);
  // Missing state is an operational failure and remains eligible for retry.
  if (/UNAVAILABLE$/.test(failure.code || '')) throw failure;
  logger.info('Task job blocked by runtime control', { queue: job?.queue?.name, code: failure.code });
  return { ok: false, blocked: true, code: failure.code };
}

async function controlledJob(operation, job, work) {
  try {
    return await taskRuntimeControl.withControl(operation, work, {
      force: true, expectedEpoch: job?.data?.taskControlEpoch, requireEpoch: true,
    });
  } catch (err) {
    return controlFailure(job, err);
  }
}

function registerProcessors() {
  const mq = queueService.get(QUEUES.MARKET_SYNC);
  if (mq) {
    mq.process(async (job) => {
      const { sellerId, type, options } = job.data;
      logger.info(`Processing market sync for seller ${sellerId}`, { type });

      // Drain already-persisted provider requests through the native workflow.
      if (type === 'playwright' || type === 'octoparse') {
        const { admitSellerScrape } = require('../services/sellerScrapeAdmission');
        const selection = {
          asinIds: options?.asinIds || options?.targetAsins,
          asinCodes: options?.asinCodes || options?.asinFilter || options?.targetAsins,
        };
        return admitSellerScrape(sellerId, options?.userId ?? job.data.userId ?? null, selection);
      }

      if (type === 'live') {
        const LiveSyncService = require('../services/liveDataSyncService');
        if (sellerId === '*' || sellerId === 'all') {
          return LiveSyncService.syncAllSellers(options || { concurrency: 1, maxRetries: 2 });
        }
        return LiveSyncService.syncSellerLiveData(sellerId, options || {});
      }

      throw new Error(`Unknown market sync type: ${type}`);
    });
  }

  const kq = queueService.get(QUEUES.KEEPA_SYNC);
  if (kq) {
    kq.process(async (job) => {
      const { sellerId } = job.data;
      const inventoryTracker = require('../services/sellerInventoryTrackerService');
      return inventoryTracker.syncSellerInventory(sellerId);
    });
  }

  const pq = queueService.get(QUEUES.PIPELINE_RUN);
  if (pq) {
    pq.process(async (job) => {
      const { marketplace, options } = job.data;
      const schedulerService = require('../services/schedulerService');
      return schedulerService.runEnterprisePipeline(marketplace, options || {});
    });
  }

  const aq = queueService.get(QUEUES.AUTO_TAG);
  if (aq) {
    aq.process(async (job) => {
      const { type } = job.data;
      const AutoTagService = require('../services/autoTagService');
      const { getPool } = require('../database/db');
      const pool = await getPool();

      if (type === 'full') return AutoTagService.runAllAutoTags(pool);
      if (type === 'age') return AutoTagService.batchUpdateAgeTags(pool);
      throw new Error(`Unknown auto-tag type: ${type}`);
    });
  }

  const wq = queueService.get(QUEUES.WEBHOOK_DELIVERY);
  if (wq) {
    wq.process(async (job) => {
      const { webhookId, event, payload } = job.data;
      const WebhookService = require('../services/WebhookService');
      return WebhookService.deliver(webhookId, event, payload);
    });
  }

  logger.info('Shared job processors registered');
}

// Task queues stay unconsumed until the durable control migration is ready.
function registerTaskProcessors() {
  const sq = queueService.get(QUEUES.SLA_ESCALATION);
  if (sq) {
    sq.process(async (job) => {
      try {
        await require('../services/legacyTaskAdmission').assertDelivery(null,{expectedEpoch:job?.data?.legacyControlEpoch,requireEpoch:true});
        const pemsService = require('../services/pems/pemsService');
        return await pemsService.checkEscalations({ force: true, expectedEpoch: job?.data?.taskControlEpoch, requireEpoch: true, legacyControlEpoch:job?.data?.legacyControlEpoch });
      } catch (err) {
        return controlFailure(job, err);
      }
    });
  }

  const nq = queueService.get(QUEUES.PEMS_NOTIFICATION);
  if (nq) {
    nq.process(async (job) => {
      const { type, userId, title, message, actionUrl, taskInstanceId } = job.data;
      const pemsService = require('../services/pems/pemsService');
      const admission = await controlledJob('deliver', job, async (tx, token) => {
        const legacyToken=await require('../services/legacyTaskAdmission').assertDelivery(tx,{expectedEpoch:job?.data?.legacyControlEpoch,requireEpoch:true});
        await pemsService.createNotification({ userId, type, title, message, actionUrl, taskInstanceId }, tx);
        return { ok: true, taskControlEpoch: token.epoch,legacyControlEpoch:legacyToken.epoch };
      });
      if (!admission.ok) return admission;

      // Commit the in-app notification before making a provider call. The
      // email service rechecks this epoch at the provider boundary without
      // retaining SQL locks across the external request.
      if (process.env.PEMS_EMAIL_ENABLED === 'true' && taskInstanceId) {
        try {
          const { sql, getPool } = require('../database/db');
          const pool = await getPool();
          const taskRes = await pool.request().input('id', sql.VarChar, taskInstanceId)
            .query('SELECT * FROM PemsTaskInstances WHERE Id = @id');
          const task = taskRes.recordset[0];
          if (task) {
            await require('../services/legacyTaskAdmission').assertDelivery(null,{expectedEpoch:admission.legacyControlEpoch});
            const emailNotificationService = require('../services/pems/emailNotificationService');
            await emailNotificationService.triggerNotification(type, task, userId, { message, actionUrl }, { skipInApp: true, taskControlEpoch: admission.taskControlEpoch });
          }
        } catch (err) {
          if (taskRuntimeControl.isControlError(err)) return controlFailure(job, err);
          logger.warn('PEMS email notification failed', { error: err.message, type });
        }
      }

      return { ok: true };
    });
  }

  logger.info('Task job processors registered');
}

module.exports = { registerProcessors, registerTaskProcessors };
