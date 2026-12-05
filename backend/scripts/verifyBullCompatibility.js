// CI only. Do not run against live Redis or a production queue prefix.
const assert = require('node:assert/strict');
if (process.env.QUEUE_PREFIX !== 'retailops-ci:compat' ||
    process.env.REDIS_URL !== 'redis://retailops-ci-redis:6379') {
  throw new Error('Disposable CI Redis and queue prefix are required');
}
const queues = require('../services/queueService');
async function main() {
  const name = 'bull-compat-' + require('node:crypto').randomUUID();
  const seen = new Map();
  const queue = queues.create(name, { attempts: 2, backoffDelay: 100, removeOnComplete: 100, removeOnFail: 50 });
  try {
    await queue.isReady();
    await queues.pause(name);
    queue.process(1, async job => {
      const key = String(job.id);
      const count = (seen.get(key) || 0) + 1;
      seen.set(key, count);
      if (job.data.retry && count === 1) throw new Error('Intentional retry');
      return { value: job.data.value };
    });
    const single = await queues.add(name, { value: 10 }, { jobId: 'single' });
    const duplicate = await queues.add(name, { value: 999 }, { jobId: 'single' });
    assert.equal(single.id, duplicate.id);
    const batch = await queues.addBulk(name, [
      { data: { value: 20 }, jobId: 'batch-1' },
      { data: { value: 30, retry: true }, jobId: 'batch-2', attempts: 2 },
    ]);
    assert.equal(batch.length, 2);
    const finished = [single, ...batch].map(job => job.finished());
    await queues.resume(name);
    assert.deepEqual(await Promise.all(finished), [{ value: 10 }, { value: 20 }, { value: 30 }]);
    assert.equal(seen.get('single'), 1);
    assert.equal(seen.get('batch-2'), 2);
    const counts = await queues.getJobCounts(name);
    assert.equal(counts.completed, 3);
    assert.equal(counts.failed, 0);
    console.log('Disposable Redis Bull queue compatibility passed');
  } finally {
    await queues.closeAll();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
