'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

function harness({ sellers = [], admit, wait, settings = [], resumedDetails, lockResult = 0 } = {}) {
    const runs = [], jobs = [], enqueued = [], waits = [], admissions = [], lockStatements = [];
    let released = 0;
    const pool = { config: {}, request() {
        const inputs = {};
        return { input(key, type, value) { inputs[key] = value; return this; }, async query(text) {
            if (text.includes('SELECT s.Id,s.Name')) {
                assert.match(text,/CanonicalMarket\(s\)=@market/);
                assert.ok(['amazon.in','ajio'].includes(inputs.market));
                return {recordset:sellers.filter(seller=>!seller.marketplace||seller.marketplace===inputs.market)};
            }
            if (text.includes('SELECT Details FROM')) return {recordset:resumedDetails ? [{Details:JSON.stringify(resumedDetails)}] : []};
            if (text.includes('SELECT [Key], Value')) return {recordset:settings};
            if (text.includes('UPDATE dbo.ScheduledRuns')) runs.push({status:inputs.status,details:JSON.parse(inputs.details)});
            return {recordset:[]};
        } };
    } };
    const sql = { NVarChar: () => {}, ConnectionPool: class {
        constructor(config) { this.config = config; }
        async connect() {}
        request() {
            const inputs = {};
            return { input(key, type, value) { inputs[key] = value; return this; }, async query(text) {
                lockStatements.push({ text, resource:inputs.resource });
                if (text.includes('sp_getapplock')) return {recordset:[{result:lockResult}]};
                return {recordset:[]};
            } };
        }
        async close() { released++; }
    } };
    const stubs = {
        'node-cron': {schedule(expr, callback) {
            const job = {expr, callback, stopped:false, stop() { this.stopped = true; }};
            jobs.push(job); return job;
        }},
        '../database/db': {sql,getPool:async()=>pool,generateId:()=>'run-id',executeWithRetry:fn=>fn()},
        '../utils/logger': {service:()=>({info(){},warn(){},error(){}})},
        './sellerScrapeAdmission': {async admitSellerScrape(id,actor) {
            admissions.push({id,actor}); return admit(id);
        }},
        './sellerSecurity': {market:value=>value==='amazon'?'amazon.in':value,marketplaceSql:alias=>'CanonicalMarket('+alias+')'},
        './playwrightScraperRunner': {maxConcurrentJobs:2,async waitForJob(id) { waits.push(id); return wait(id); }},
        './WebhookService': {fire(){}}, './queueService': {add(...args) { enqueued.push(args); }},
        './creatorsApiRateGate': {}, './taskRuntimeControl': {}, './syncTracker': {}, './autoTagService': {},
        '../controllers/sellerAsinTrackerController': {}, '../controllers/notificationController': {},
        '../jobs/queueDefinitions': {QUEUES:{PIPELINE_RUN:'pipeline-run'}},
    };
    const filename = path.resolve(__dirname,'../services/schedulerService.js');
    const module = new Module(filename);
    module.require = name => {
        assert.ok(Object.hasOwn(stubs,name), 'Unexpected dependency: '+ name);
        return stubs[name];
    };
    module._compile(fs.readFileSync(filename,'utf8'),filename);
    return {service:module.exports,runs,jobs,enqueued,admissions,waits,lockStatements,get released() { return released; }};
}

test('enterprise Amazon waits for durable results and records a partial seller and run failure', async () => {
    const h = harness({sellers:[{Id:'s1',Name:'Seller 1'},{Id:'s2',Name:'Seller 2'},{Id:'us',marketplace:'amazon.com'}],
        admit:async id=>({provider:'playwright',jobId:'job-'+id,total:2}),
        wait:async id=>({status:id==='job-s1'?'COMPLETED':'PARTIAL',totalAsins:2,completedAsins:id==='job-s1'?2:1})});
    const run = await h.service.runEnterprisePipeline('amazon');
    assert.equal(run.success,false);
    assert.equal(run.successful,1);
    assert.equal(h.released,1);
    assert.equal(h.lockStatements.length,2);
    assert.match(h.lockStatements[0].text,/@LockOwner='Session'/);
    assert.equal(h.lockStatements[0].resource,'RetailOps:scheduled-scrape:amazon');
    assert.match(h.lockStatements[1].text,/sp_releaseapplock @Resource=@resource,@LockOwner='Session'/);
    assert.deepEqual(h.admissions,[{id:'s1',actor:null},{id:'s2',actor:null}]);
    assert.deepEqual(h.waits.sort(),['job-s1','job-s2']);
    assert.equal(h.runs.at(-1).status,'FAILED');
    assert.deepEqual(h.runs.at(-1).details.map(d=>[d.status,d.count,d.asinsCount]),[['COMPLETED',2,2],['PARTIAL',1,2]]);
});

test('interrupted enterprise run rejoins its own native job through a wait timeout and preserves completed sellers', async () => {
    let polls = 0;
    const h = harness({sellers:[{Id:'s1'},{Id:'s2'}], resumedDetails:[
        {sellerId:'s1',marketplace:'amazon',status:'RUNNING',jobId:'old-job',asinsCount:2,count:0},
        {sellerId:'s2',marketplace:'amazon',status:'COMPLETED',count:5,asinsCount:5}],
        wait:async()=>{if(!polls++)throw Object.assign(new Error('still running'),{code:'SCRAPER_WAIT_TIMEOUT'});
          return {status:'COMPLETED',totalAsins:2,completedAsins:2};}});
    const run = await h.service.runEnterprisePipeline('amazon',{resumeRunId:'prior-run'});
    assert.equal(run.success,true);
    assert.equal(run.runId,'prior-run');
    assert.deepEqual(h.admissions,[]);
    assert.deepEqual(h.waits,['old-job','old-job']);
    assert.equal(h.runs.at(-1).details[1].count,5);
});

test('Ajio incomplete and already-running results never become successful completed runs', async () => {
    const h = harness({sellers:[{Id:'s1'},{Id:'s2'}],admit:async id=>id==='s1'
        ? {provider:'ajio',status:'FINISHED',result:{scraped:3,failed:2}}
        : {provider:'ajio',status:'IN_PROGRESS',result:{scraped:0,failed:0,skipped:true}}});
    const run = await h.service.runEnterprisePipeline('ajio');
    assert.equal(run.success,false);
    assert.equal(run.successful,0);
    assert.deepEqual(h.waits,[]);
    assert.deepEqual(h.runs.at(-1).details.map(d=>[d.status,d.count,d.asinsCount]),[['FAILED',3,5],['SKIPPED',0,0]]);
});

test('another replica holding the market lock prevents any admissions', async () => {
    const h = harness({lockResult:-1,sellers:[{Id:'s1'}]});
    assert.equal((await h.service.runEnterprisePipeline('amazon')).reason,'marketplace_busy');
    assert.equal(h.released,1);
    assert.equal(h.lockStatements.length,1);
    assert.deepEqual(h.admissions,[]);
    assert.deepEqual(h.runs,[]);
});

test('a hung scrape cannot hold the lock past the watchdog and always closes its dedicated connection', async () => {
    const prev = process.env.SCRAPE_LOCK_MAX_MS;
    process.env.SCRAPE_LOCK_MAX_MS = '1000';
    try {
        const h = harness();
        await assert.rejects(() => h.service._withScrapeLock('amazon', () => new Promise(() => {})), /Scheduled scrape lock timed out/);
        assert.equal(h.released,1);
        assert.equal(h.lockStatements.length,1);
        assert.match(h.lockStatements[0].text,/@LockOwner='Session'/);
    } finally {
        if (prev === undefined) delete process.env.SCRAPE_LOCK_MAX_MS;
        else process.env.SCRAPE_LOCK_MAX_MS = prev;
    }
});

test('rescheduling replaces every cron handle and the configured enterprise tick uses one idempotent queue ID', async () => {
    const h = harness({settings:[{Key:'AUTOMATION_AMAZON_ENABLED',Value:'true'},{Key:'AUTOMATION_AJIO_ENABLED',Value:'true'},
        {Key:'LIVE_SYNC_ENABLED',Value:'true'},{Key:'AUTOMATION_SCHEDULE_TIME',Value:'00:05'},{Key:'AUTOMATION_AJIO_SCHEDULE_TIME',Value:'00:05'}]});
    await h.service.scheduleJobs();
    const first = Object.values(h.service.jobs);
    await Promise.all([h.service.scheduleJobs(),h.service.scheduleJobs()]);
    assert.ok(first.every(job=>job.stopped));
    assert.equal(h.jobs.filter(job=>!job.stopped).length,first.length);
    assert.equal(h.service.jobs.playwrightScraperSync,undefined);
    assert.equal(h.service.jobs.ajioScraperSync,undefined);
    const trigger = h.service.jobs.enterprisePipeline.callback;
    await Promise.all([trigger(),trigger()]);
    assert.equal(h.enqueued.length,2);
    assert.deepEqual(h.enqueued[0],h.enqueued[1]);
    assert.match(h.enqueued[0][2].jobId,/^scheduled-amazon-\d+$/);
});
