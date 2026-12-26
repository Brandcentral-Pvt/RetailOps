const {extractFeaturedOffer, classifyFeaturedOffer} = require('../../utils/buyBoxUtils');
const { createHash } = require('node:crypto');
const axios = require('axios');
const XLSX = require('xlsx');
const path = require('path');
const fs = require('fs');
const SystemLogService = require('../../services/SystemLogService');
const aiLqsService = require('../../services/aiLqsService');
const playwrightScraperService = require('../../services/playwrightScraperService');
const lqsUtils = require('../../utils/lqs');
const TitleAnalyzer = require('../../utils/titleAnalyzer');
const BulletPointsAnalyzer = require('../../utils/bulletPointsAnalyzer');
const ImageAnalyzer = require('../../utils/imageAnalyzer');

const UPLOADS_DIR = path.join(__dirname, '../../uploads/live-data');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Redis-backed job store (works across PM2 cluster workers)
let redis = null;
async function getRedis() {
    if (redis && redis.status === 'ready') return redis;
    try {
        const Redis = require('ioredis');
        redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
            maxRetriesPerRequest: 3, retryStrategy: (times) => Math.min(times * 100, 3000),
            lazyConnect: true, connectTimeout: 3000,
        });
        redis.on('error', () => { redis = null; });
        await redis.connect();
        return redis;
    } catch { redis = null; return null; }
}

const JOB_PREFIX = 'ldi:job:';
const JOB_RESULTS_PREFIX = 'ldi:results:';
const JOB_TTL = 7200; // 2 hours
const JOB_ID_RE = /^(?:v3job_|job_)\d+_[a-z0-9]{6}$/;
const UPLOADS_ROOT = path.resolve(UPLOADS_DIR);

function safeJobJsonPath(jobId) {
    const id = String(jobId || '');
    if (!JOB_ID_RE.test(id)) return null;
    const fp = path.resolve(UPLOADS_ROOT, `${id}.json`);
    if (!fp.startsWith(UPLOADS_ROOT + path.sep)) return null;
    return fp;
}

function isAllowedJobActor(job, req) {
    if (!job) return false;
    const perms = Array.isArray(req.user?.permissions) ? req.user.permissions : [];
    if (perms.includes('*')) return true;
    const actorId = String(req.userId || req.user?.Id || req.user?._id || '');
    return Boolean(actorId && job.ownerId && String(job.ownerId) === actorId);
}

function safeJsonParse(raw, fallback) {
    if (!raw) return fallback;
    try { return JSON.parse(raw); } catch { return fallback; }
}
// A 'processing' job with no heartbeat for this long is considered crashed
// (server restart / PM2 kill). Live jobs heartbeat every 60s, so the default
// gives 3 missed heartbeats before marking the job failed so its partial
// data can be downloaded instead of staying stuck at 'processing' forever.
const JOB_STALE_MS = Math.max(60000, parseInt(process.env.LIVE_SYNC_JOB_STALE_MS || '180000', 10));

async function saveJob(job) {
    const r = await getRedis();
    job.updatedAt = new Date().toISOString();
    const { results, notFoundList, ...meta } = job;
    if (r) {
        if (!JOB_ID_RE.test(String(job.id || ''))) throw new Error('Invalid job ID');
        await r.setex(JOB_PREFIX + job.id, JOB_TTL, JSON.stringify(meta));
        if (results && results.length > 0) {
            await r.setex(JOB_RESULTS_PREFIX + job.id + ':data', JOB_TTL, JSON.stringify(results));
        }
        if (notFoundList) await r.setex(JOB_RESULTS_PREFIX + job.id + ':nf', JOB_TTL, JSON.stringify(notFoundList));
    } else {
        const fp = safeJobJsonPath(job.id);
        if (!fp) throw new Error('Invalid job ID');
        fs.writeFileSync(fp, JSON.stringify({ meta, results, notFoundList }));
    }
}

// Heartbeat: refresh only the job metadata (keeps a live job from being
// stale-marked while it waits for a slot, backs off, or scrapes).
async function touchJob(jobId) {
    if (!JOB_ID_RE.test(String(jobId || ''))) return;
    const r = await getRedis();
    if (r) {
        const metaStr = await r.get(JOB_PREFIX + jobId);
        if (!metaStr) return;
        const meta = safeJsonParse(metaStr, null);
        if (!meta) return;
        meta.updatedAt = new Date().toISOString();
        await r.setex(JOB_PREFIX + jobId, JOB_TTL, JSON.stringify(meta));
    } else {
        const fp = safeJobJsonPath(jobId);
        if (!fp || !fs.existsSync(fp)) return;
        try {
            const data = safeJsonParse(fs.readFileSync(fp, 'utf8'), null);
            if (!data?.meta) return;
            data.meta.updatedAt = new Date().toISOString();
            fs.writeFileSync(fp, JSON.stringify(data));
        } catch { }
    }
}

// Mark a job failed because its worker is gone (crash / restart), then
// generate the partial data file from whatever was collected so far.
async function markJobInterrupted(job) {
    job.status = 'failed';
    job.error = 'Job interrupted (server restart or crash) — partial data available';
    job.completedAt = new Date().toISOString();
    await saveJob(job);
    writeJobFile(job).catch(() => { });
}

async function loadJob(jobId) {
    if (!JOB_ID_RE.test(String(jobId || ''))) return null;
    const r = await getRedis();
    if (r) {
        const metaStr = await r.get(JOB_PREFIX + jobId);
        if (!metaStr) return null;
        const meta = safeJsonParse(metaStr, null);
        if (!meta) return null;
        const dataStr = await r.get(JOB_RESULTS_PREFIX + jobId + ':data');
        const nfStr = await r.get(JOB_RESULTS_PREFIX + jobId + ':nf');
        const job = { ...meta, results: safeJsonParse(dataStr, []), notFoundList: safeJsonParse(nfStr, []) };
        if (job.status === 'processing' && (!job.updatedAt || Date.now() - Date.parse(job.updatedAt) > JOB_STALE_MS)) {
            await markJobInterrupted(job);
        }
        return job;
    } else {
        const filePath = safeJobJsonPath(jobId);
        if (!filePath || !fs.existsSync(filePath)) return null;
        const data = safeJsonParse(fs.readFileSync(filePath, 'utf8'), null);
        if (!data?.meta) return null;
        const job = { ...data.meta, results: data.results || [], notFoundList: data.notFoundList || [] };
        if (job.status === 'processing' && (!job.updatedAt || Date.now() - Date.parse(job.updatedAt) > JOB_STALE_MS)) {
            await markJobInterrupted(job);
        }
        return job;
    }
}

async function deleteJob(jobId) {
    if (!JOB_ID_RE.test(String(jobId || ''))) return;
    const r = await getRedis();
    if (r) {
        await r.del(JOB_PREFIX + jobId, JOB_RESULTS_PREFIX + jobId + ':data', JOB_RESULTS_PREFIX + jobId + ':nf');
    } else {
        const fp = safeJobJsonPath(jobId);
        if (fp) {
            try { fs.unlinkSync(fp); } catch { }
        }
    }
}

// ── Partial / final data files ────────────────────────────────────────
// The XLSX artifact is written on completion, cancel, failure and on
// crash-detection (stale mark), so a data file always exists for whatever
// was collected — even if the job never reaches 'completed'.
function buildJobWorkbook(job, partial) {
    const ws = XLSX.utils.json_to_sheet(job.results || []);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Live Data');
    if (job.notFoundList && job.notFoundList.length > 0) {
        const nfWs = XLSX.utils.json_to_sheet(job.notFoundList);
        XLSX.utils.book_append_sheet(wb, nfWs, 'Not Found');
    }
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const filename = `live_data_${jobId_safe(job.id)}${partial ? '_partial' : ''}.xlsx`;
    return { buf, filename };
}

async function writeJobFile(job) {
    if (!job || !job.results || job.results.length === 0) return null;
    const partial = job.status !== 'completed';
    const { buf, filename } = buildJobWorkbook(job, partial);
    const fp = path.join(UPLOADS_DIR, filename);
    await fs.promises.writeFile(fp, buf);
    console.log(`[Inspector] Generated ${partial ? 'partial ' : ''}data file for job ${job.id} (${job.results.length} rows) → ${filename}`);
    return fp;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ── Config (env-driven, sensible defaults) ──────────────────────────────
const CONFIG = {
    batchSize: Math.max(1, parseInt(process.env.LIVE_SYNC_BATCH_SIZE || '10', 10)),
    batchDelayMs: Math.max(0, parseInt(process.env.LIVE_SYNC_BATCH_DELAY_MS || '1200', 10)),
    rateLimitPerSec: Math.max(0.05, parseFloat(process.env.LIVE_SYNC_RATE_LIMIT_RPS || '1')),
    maxConcurrentJobs: Math.max(1, parseInt(process.env.LIVE_SYNC_MAX_CONCURRENT_JOBS || '2', 10)),
    maxFetchAsins: Math.max(1, parseInt(process.env.LIVE_SYNC_MAX_FETCH_ASINS || '100', 10)),
    maxUploadAsins: Math.max(1, parseInt(process.env.LIVE_SYNC_MAX_UPLOAD_ASINS || '50000', 10)),
    aiEnabled: process.env.LIVE_SYNC_AI_ENABLED !== 'false',
    aiMaxAsins: Math.max(1, parseInt(process.env.LIVE_SYNC_AI_MAX_ASINS || '20', 10)),
};

const BATCH_SIZE = CONFIG.batchSize;
const BATCH_DELAY_MS = CONFIG.batchDelayMs;

// ── Scraper-backed metrics (live-scraped, not available from Creators API) ──
// rating / reviewCount are unified: creators-API value is used first, then
// the live-scrape overrides it when a fresh scrape is available.
const SCRAPE_METRICS = ['hasAplus', 'rating', 'reviewCount'];
const SCRAPE_MAX = Math.max(1, parseInt(process.env.LIVE_SYNC_SCRAPE_MAX_ASINS || '20', 10));
const SCRAPE_TIMEOUT = Math.max(10000, parseInt(process.env.LIVE_SYNC_SCRAPE_TIMEOUT_MS || '45000', 10));
const SCRAPE_FRESH_HOURS = Math.max(1, parseInt(process.env.LIVE_SYNC_SCRAPE_FRESH_HOURS || '24', 10));

const API_RESOURCES = [
    'itemInfo.title', 'itemInfo.byLineInfo', 'itemInfo.features',
    'images.primary.small', 'images.primary.medium', 'images.primary.large', 'images.primary.highRes',
    'images.variants.small', 'images.variants.medium', 'images.variants.large', 'images.variants.highRes',
    'offersV2.listings.price', 'offersV2.listings.availability',
    'offersV2.listings.merchantInfo', 'offersV2.listings.dealDetails',
    'offersV2.listings.isBuyBoxWinner', 'offersV2.listings.condition',
    'customerReviews.count', 'customerReviews.starRating',
    'browseNodeInfo.browseNodes', 'browseNodeInfo.browseNodes.salesRank',
    'browseNodeInfo.websiteSalesRank', 'parentASIN',
];

const CreatorsApiCredentials = require('../../services/creatorsApiCredentials');
const creatorsApiRateGate = require('../../services/creatorsApiRateGate');
const TOKEN_CACHE = new Map(); // credId -> { token, expiry }

// ── Account-wide serial queue ──────────────────────────────────────────
// Budgets are ACCOUNT-scoped, not credential-scoped. Two credential sets can
// share one Amazon account (see CREATORS_RATE_SHARE_ACCOUNT) or belong to
// completely separate accounts with independent quotas (v3, whose partner tag
// differs). So both the gate account key and the serial queue are derived
// from the credential via accountKeyFor() — keying everything on a hardcoded
// 'primary' would charge v3's separate quota against primary's ledger and
// throttle it with primary's 429 cooldowns.
//
// The local TokenBucket that used to live here has been removed: it ran
// AFTER the account gate and could delay a request past its granted slot,
// letting the next caller fire a few hundred ms later — i.e. a burst that
// exceeds the real short-window RPM and trips 429. The gate is the single
// source of truth for pacing.
const accountChains = new Map(); // accountKey -> Promise chain (serializes API calls)

/**
 * Run a single Creators API request on a credential.
 * 1) Waits for a slot on the shared account-wide gate (Redis token bucket).
 * 2) Books the request against the durable daily TPD ledger.
 * 3) Chains onto the per-ACCOUNT serial queue so calls never overlap.
 *
 * Booking the request is essential: without recordRequest() the daily quota
 * in CreatorsApiQuota is under-counted, getRemaining() reports budget that
 * has already been spent, and the whole fleet keeps firing until Amazon
 * returns 429.
 */
async function throttledCall(credId, fn) {
    const accountKey = creatorsApiRateGate.accountKeyFor(credId);
    try {
        await creatorsApiRateGate.waitForTps(accountKey);
    } catch (err) {
        if (err.code === 'CREATORS_THROTTLED') {
            console.log(`[LiveData] Gate cooldown active on '${accountKey}' — awaiting slot failed (${err.message})`);
        }
        throw err;
    }

    // Reserve against the durable daily quota BEFORE the call. A false return
    // means the day's TPD budget is gone — surface it as a transient so the
    // caller backs off instead of hammering Amazon into a 429.
    const reserved = await creatorsApiRateGate.recordRequest(accountKey);
    if (!reserved) {
        console.warn(`[LiveData] Creators API daily TPD quota reached for '${accountKey}' (${creatorsApiRateGate.getEffectiveTpdLimit()}/day)`);
        throw Object.assign(
            new Error('Creators API daily TPD quota reached'),
            { code: 'CREATORS_THROTTLED' },
        );
    }

    const prev = accountChains.get(accountKey) || Promise.resolve();
    const run = prev.then(() => fn());
    accountChains.set(accountKey, run.then(() => {}, () => {}));
    return run;
}

// ── Global job concurrency (FIFO, bounded) ─────────────────────────────
let activeJobs = 0;
const jobWaiters = [];

function acquireJobSlot() {
    return new Promise((resolve) => {
        if (activeJobs < CONFIG.maxConcurrentJobs) { activeJobs++; resolve(); }
        else jobWaiters.push(resolve);
    });
}

function releaseJobSlot() {
    activeJobs = Math.max(0, activeJobs - 1);
    const next = jobWaiters.shift();
    if (next) { activeJobs++; next(); }
}

async function withJobSlot(fn) {
    await acquireJobSlot();
    try { return await fn(); }
    finally { releaseJobSlot(); }
}

// ── Token management ───────────────────────────────────────────────────
function getCreds(credId) {
    if (credId === 'v3') {
        return {
            pt: process.env.CREATORS_API_PARTNER_TAG_3 || process.env.LIVE_SYNC_PARTNER_TAG,
            mk: process.env.CREATORS_API_MARKETPLACE_3 || process.env.LIVE_SYNC_MARKETPLACE || 'www.amazon.in',
        };
    }
    return {
        pt: process.env.LIVE_SYNC_PARTNER_TAG,
        mk: process.env.LIVE_SYNC_MARKETPLACE || 'www.amazon.in',
    };
}

async function getTokenInfo(credId) {
    const cred = credId
        ? CreatorsApiCredentials.credentials.find(c => c.id === credId)
        : null;
    if (credId && !cred) {
        if (credId === 'v3') throw new Error('V3 credential not configured (CREATORS_API_CLIENT_ID_3 / CREATORS_API_CLIENT_SECRET_3)');
        // legacy ids fall back to rotation
    }
    const chosen = cred || CreatorsApiCredentials.get();
    const cacheKey = chosen.id;
    const cached = TOKEN_CACHE.get(cacheKey);
    if (cached && Date.now() < cached.expiry) return { token: cached.token, credId: chosen.id };

    const r = await axios.post('https://api.amazon.co.uk/auth/o2/token', new URLSearchParams({
        grant_type: 'client_credentials', client_id: chosen.clientId,
        client_secret: chosen.clientSecret, scope: 'creatorsapi::default',
    }), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 });

    const token = r.data.access_token;
    TOKEN_CACHE.set(cacheKey, { token, expiry: Date.now() + (r.data.expires_in * 1000) - 120000 });
    CreatorsApiCredentials.markSuccess(chosen);
    return { token, credId: chosen.id };
}

async function getToken(credId) {
    const info = await getTokenInfo(credId);
    return info.token;
}

async function callCreatorsAPI(token, batch, creds) {
    const r = await axios.post('https://creatorsapi.amazon/catalog/v1/getItems', {
        itemIds: batch, itemIdType: 'ASIN', marketplace: creds.mk,
        partnerTag: creds.pt, resources: API_RESOURCES,
    }, {
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json', 'x-marketplace': creds.mk },
        timeout: 30000,
    });
    return r.data;
}

// ── Batch fetching with retry + rate limiting ──────────────────────────
const MAX_BATCH_RETRIES = 5;
const RETRY_DELAYS = [3000, 8000, 20000, 40000, 80000]; // exponential backoff per retry
const RATE_LIMIT_DELAY = 30000; // 30s on 429
const STALE_DELAY = 5000; // 5s after any error before next batch

function isNetworkError(err) {
    if (!err) return false;
    if (!err.response) return true;
    return ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(err.code)
        || /timeout/i.test(err.message || '');
}

/**
 * Fetch one batch of ASINs with per-credential rate limiting, retries and backoff.
 * Returns the full API response body on success; throws the last error after retries.
 */
async function fetchBatchWithRetry(credId, token, batch, creds, refreshToken) {
    let lastErr = null;
    for (let attempt = 0; attempt < MAX_BATCH_RETRIES; attempt++) {
        try {
            return await throttledCall(credId, () => callCreatorsAPI(token, batch, creds));
        } catch (err) {
            lastErr = err;
            const status = err.response?.status;

            if (status === 429 || err.code === 'CREATORS_THROTTLED') {
                // TPD exhausted for the day — retrying cannot help, and sleeping
                // 30s five times just holds the job slot. Fail fast; the caller
                // marks the batch as failed/partial and the job can be resumed
                // tomorrow (or after the quota resets).
                if (err.code === 'CREATORS_THROTTLED' && /TPD quota/i.test(err.message || '')) {
                    console.warn(`[LiveData] Daily TPD quota exhausted on ${credId} — aborting batch (no retry)`);
                    throw err;
                }

                const retryAfter = parseInt(err.response?.headers?.['retry-after'] || '0');
                const waitMs = status === 429
                    ? Math.max(retryAfter * 1000, RATE_LIMIT_DELAY)
                    : RATE_LIMIT_DELAY;
                console.log(`[LiveData] Rate limited (429) on ${credId}, attempt ${attempt + 1}/${MAX_BATCH_RETRIES}, waiting ${Math.round(waitMs / 1000)}s...`);
                // Poke the shared account cooldown so EVERY pipeline on the SAME
                // Amazon account (live sync, scraper, other PM2 instances) backs
                // off too. Must use this credential's account key — cooling down
                // 'primary' for a v3 429 would both miss v3's own callers and
                // needlessly stall the unrelated primary account.
                creatorsApiRateGate.cooldownAfter429(creatorsApiRateGate.accountKeyFor(credId), waitMs);
                TOKEN_CACHE.clear();
                if (refreshToken) { try { token = await refreshToken(); } catch { } }
                await sleep(waitMs);
                continue;
            }

            if (status === 401 || status === 403) {
                console.log(`[LiveData] Auth error (${status}) on ${credId}, rotating credential...`);
                TOKEN_CACHE.clear();
                if (refreshToken) { try { token = await refreshToken(); } catch { } }
                continue;
            }

            // Permanent 4xx client error — retrying will not help
            if (status && status >= 400 && status < 500) {
                throw err;
            }

            // Network / 5xx — backoff and retry
            const waitMs = RETRY_DELAYS[attempt] || RETRY_DELAYS[RETRY_DELAYS.length - 1];
            console.log(`[LiveData] API error ${status || err.code || 'unknown'} on ${credId}, attempt ${attempt + 1}/${MAX_BATCH_RETRIES}, waiting ${Math.round(waitMs / 1000)}s...`);
            await sleep(waitMs);
        }
    }
    throw lastErr || new Error('Failed after retries');
}

function parseApiErrors(apiErrors) {
    const map = new Map();
    for (const err of apiErrors) {
        let asin = err.asin || err.itemId || err.resourceId;
        if (!asin && err.message) {
            const m = err.message.match(/(?:ItemId|ASIN|Item)\s+(B[A-Z0-9]{9,})/i);
            if (m) asin = m[1];
        }
        if (asin) map.set(asin, err.message);
    }
    return map;
}

const AVAILABLE_METRICS = [
    { key: 'price', label: 'Price' },
    { key: 'mrp', label: 'MRP / List Price' },
    { key: 'bsr', label: 'Main BSR' },
    { key: 'subBsr', label: 'Sub BSR' },
    { key: 'rating', label: 'Rating' },
    { key: 'reviewCount', label: 'Review Count' },
    { key: 'buyBoxWinner', label: 'BuyBox Winner' },
    { key: 'seller', label: 'Seller (BuyBox)' },
    { key: 'merchantId', label: 'Featured Offer merchant ID' },
    { key: 'availability', label: 'Availability' },
    { key: 'title', label: 'Title' },
    { key: 'brand', label: 'Brand' },
    { key: 'category', label: 'Category' },
    { key: 'dealBadge', label: 'Deal Badge' },
    // ── LQS raw inputs (all sourced from the Creators API) ──────────
    { key: 'imagesCount', label: 'Image Count' },
    { key: 'mainImage', label: 'Main Image' },
    { key: 'bulletPointCount', label: 'Bullet Point Count' },
    { key: 'titleLength', label: 'Title Length' },
    // ── LQS computed (Listing Quality Score, API-only inputs) ────────
    { key: 'lqsScore', label: 'LQS Score' },
    { key: 'lqsGrade', label: 'LQS Grade' },
    { key: 'lqsTitle', label: 'LQS Title Quality' },
    { key: 'lqsBullets', label: 'LQS Bullets Quality' },
    { key: 'lqsImages', label: 'LQS Image Quality' },
    { key: 'mainImageBackground', label: 'Main Image Background' },
    { key: 'lqsIssues', label: 'LQS Issues' },
    // ── LQS AI-assisted ───────────────────────────────────────────────
    { key: 'lqsSource', label: 'LQS Source' },
    { key: 'titleCriteriaStatus', label: 'Title vs Criteria' },
    { key: 'imageCompliance', label: 'Main Image Compliance' },
    // ── Scraper-backed (live-scraped from Amazon product page) ─────────
    // rating/reviewCount are shared with the Creators API above — the
    // live-scrape overrides those values when it succeeds.
    { key: 'hasAplus', label: 'A+ Content' },
];

// Metrics that trigger AI-assisted LQS analysis (text + vision).
const LQS_METRIC_KEYS = [
    'imagesCount', 'mainImage', 'bulletPointCount', 'titleLength',
    'lqsScore', 'lqsGrade', 'lqsTitle', 'lqsBullets', 'lqsImages',
    'mainImageBackground', 'lqsIssues', 'lqsSource', 'titleCriteriaStatus', 'imageCompliance',
];

function dedupe(arr) {
    const seen = new Set();
    const out = [];
    for (const s of arr) { if (s && !seen.has(s)) { seen.add(s); out.push(s); } }
    return out;
}

function getListing(item) {
    const listings = item.offersV2?.listings ?? item.buyBoxes;
    if (!Array.isArray(listings)) return null;
    const marked = listings.filter(listing => listing?.isBuyBoxWinner === true);
    return marked.length === 1 ? marked[0] : null;
}

function extractImages(item) {
    const img = item.images || {};
    const urls = [];
    const pick = (o) => o?.url || null;
    const primary = pick(img.primary?.highRes) || pick(img.primary?.large) || pick(img.primary?.medium) || pick(img.primary?.small);
    if (primary) urls.push(primary);
    for (const v of (img.variants || [])) {
        const u = pick(v.highRes) || pick(v.large) || pick(v.medium) || pick(v.small);
        if (u && !urls.includes(u)) urls.push(u);
    }
    return urls;
}

function extractCategory(item) {
    const nodes = item.browseNodeInfo?.browseNodes || [];
    return nodes.map(n => n.displayName || n.contextFreeName).filter(Boolean).join(' > ') || item.category || null;
}

// ── LQS analysis (AI-assisted, API-only inputs) ────────────────────────
// Description and A+ flag are not available from the Creators API, so the
// weighted score is renormalized over Title (30%), Bullets (25%), Images (25%).
// When AI analysis is available (item.__aiLqs set by enrichWithAi), the AI
// scores/issues replace the rule-based ones; otherwise the rules are used.
const LQS_CACHE = new WeakMap();
function getLqs(item) {
    let cached = LQS_CACHE.get(item);
    if (cached) return cached;

    const title = item.itemInfo?.title?.displayValue || item.productName || '';
    const bullets = item.itemInfo?.features?.displayValues || [];
    const images = extractImages(item);
    const category = extractCategory(item) || '';
    const ai = item.__aiLqs || null;

    const titleAnalysis = TitleAnalyzer.analyze(title);
    const bulletAnalysis = BulletPointsAnalyzer.analyze(bullets);
    const imageAnalysis = ImageAnalyzer.analyze({
        imageCount: images.length,
        imageUrls: images,
        metadata: { category, title },
    });

    // AI scores win where available; fall back per-part to the rules.
    const titleScore = ai?.title?.score ?? titleAnalysis.score;
    const bulletScore = ai?.bullets?.score ?? bulletAnalysis.score;
    const imageScore = ai?.vision?.score ?? ai?.imagesText?.score ?? imageAnalysis.score;

    const titleIssues = ai?.title?.issues?.length ? ai.title.issues.map(i => `[Title] ${i}`) : titleAnalysis.issues;
    const bulletIssues = ai?.bullets?.issues?.length ? ai.bullets.issues.map(i => `[Bullets] ${i}`) : bulletAnalysis.issues;
    const imageIssues = ai?.vision?.issues?.length
        ? ai.vision.issues.map(i => `[Images] ${i}`)
        : (ai?.imagesText?.issues?.length ? ai.imagesText.issues.map(i => `[Images] ${i}`) : imageAnalysis.issues);

    const backgroundStatus = ai?.vision?.background ?? (imageAnalysis.details?.whiteBackground?.status || 'warning');

    const weights = { title: 0.30, bullets: 0.25, images: 0.25 };
    const denom = weights.title + weights.bullets + weights.images;
    const rawScore = (
        titleScore * weights.title
        + bulletScore * weights.bullets
        + imageScore * weights.images
    ) / denom;
    const score = parseFloat((rawScore / 10).toFixed(1));

    const hasAi = !!(ai && (ai.title || ai.bullets || ai.vision));
    const analysis = {
        score,
        grade: lqsUtils.getGrade(score),
        source: hasAi ? (ai.full ? 'AI' : 'AI + Rules') : 'Rules',
        components: {
            titleQuality: parseFloat((titleScore / 10).toFixed(1)),
            bulletPoints: parseFloat((bulletScore / 10).toFixed(1)),
            imageQuality: parseFloat((imageScore / 10).toFixed(1)),
        },
        imageCount: images.length,
        imageChecks: {
            ...imageAnalysis.details,
            whiteBackground: { status: backgroundStatus },
            vision: ai?.vision || null,
        },
        titleCriteria: ai?.title?.criteria || null,
        aiSummary: ai?.summary || null,
        issues: dedupe([...titleIssues, ...bulletIssues, ...imageIssues]),
    };
    LQS_CACHE.set(item, analysis);
    return analysis;
}

// Run AI-assisted LQS on a batch of fetched items. Always safe — the service
// never throws and falls back to rules internally.
let aiSkippedLogged = false;
async function enrichWithAi(items, selectedMetrics, totalRequested, aiFlag) {
    if (aiFlag === false) return;
    if (!CONFIG.aiEnabled || !aiLqsService.isAvailable()) return;
    if (!items || items.length === 0) return;
    if (!selectedMetrics.some(m => LQS_METRIC_KEYS.includes(m))) return;
    if (totalRequested > CONFIG.aiMaxAsins) {
        if (!aiSkippedLogged) {
            console.log(`[Inspector] AI LQS skipped: ${totalRequested} ASINs > LIVE_SYNC_AI_MAX_ASINS (${CONFIG.aiMaxAsins})`);
            aiSkippedLogged = true;
        }
        return;
    }
    await Promise.all(items.map(item =>
        aiLqsService.analyzeItem(item).then(ai => { if (ai) item.__aiLqs = ai; })
    ));
}

// ── Scraper-backed enrichment for the Live Data Inspector ────────────────
// Inspector requests may be public and do not bind a managed seller. Only
// confirmed public pages share this cache. The 4096 slots bound its size and
// a collision is a cache miss because the ASIN, market and time are checked.
async function getInspectScrapeData(targets) {
    const scraped = new Map();
    if (!targets.length) return scraped;
    const redis = await getRedis();
    const key = asin => 'ldi:page:v1:amazon.in:' + createHash('sha256').update(asin).digest('hex').slice(0,3);
    if (redis) {
        try {
            const cached = await redis.mget(...targets.map(key));
            cached.forEach((entry, index) => {
                if (!entry) return;
                try {
                    const data = JSON.parse(entry);
                    if (matchesProductPage(data, targets[index])) scraped.set(targets[index],data);
                } catch {}
            });
        } catch (err) { console.warn('[Inspector] Page cache read failed:', err.message); }
    }
    const missing = targets.filter(asin => !scraped.has(asin));
    let index = 0;
    const worker = async () => {
        while (index < missing.length) {
            const asin = missing[index++];
            try {
                const data = await playwrightScraperService.scrapeAsin(asin, { full:true, timeout:SCRAPE_TIMEOUT });
                if (!matchesProductPage(data,asin)) continue;
                scraped.set(asin,data);
                if (redis) await redis.setex(key(asin), SCRAPE_FRESH_HOURS * 3600, JSON.stringify(data));
            } catch (err) { console.warn('[Inspector] Page lookup failed for ' + asin + ':', err.message); }
        }
    };
    const workers = Math.min(missing.length,Math.max(1,Number(process.env.SCRAPER_CONCURRENT_PAGES) || 2));
    await Promise.all(Array.from({length:workers},worker));
    return scraped;
}

function matchesProductPage(data, asin) {
    if (!data?.title || data.asin !== asin) return false;
    const ageMs = Date.now() - Date.parse(data.scrapedAt);
    if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > SCRAPE_FRESH_HOURS * 3600000) return false;
    try {
        const url = new URL(data.url);
        const pageAsin = url.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:\/|$)/i)?.[1];
        return url.protocol === 'https:' && ['www.amazon.in','amazon.in'].includes(url.hostname) && pageAsin?.toUpperCase() === asin;
    } catch { return false; }
}
const pageFields = { title:'title', price:'currentPrice', mrp:'mrp', brand:'brand', category:'category',
    rating:'rating', reviewCount:'reviewCount', availability:'availability', dealBadge:'dealBadge', bsr:'bsr',
    subBsr:'subBsr', imagesCount:'imagesCount', mainImage:'imageUrl' };
const positiveMetrics = new Set(['price','mrp','rating','bsr','subBsr','imagesCount']);
function mergePageRow(row, page, metrics) {
    // Retain an explicit API winner (including a foreign merchant ID with no label).
    // An absent page identity conveys no ownership conclusion.
    const sameId = row.merchantId && page.merchantId && row.merchantId === page.merchantId;
    const sameName = !row.merchantId && row.seller && page.soldBy &&
        row.seller.trim().toLowerCase() === page.soldBy.trim().toLowerCase();
    if ((!row.seller && !row.merchantId) || sameId || sameName) {
        if (!row.seller || row.seller === row.merchantId) row.seller = page.soldBy || page.merchantId || row.seller || null;
        row.merchantId ||= page.merchantId || null;
        if (metrics.includes('buyBoxWinner')) {
            const win = classifyFeaturedOffer({merchantId:row.merchantId,soldBy:row.seller});
            row.buyBoxWinner = win === null ? null : win ? 'Yes' : 'No';
        }
    }
    for (const metric of metrics) {
        if (metric === 'hasAplus' && typeof page.hasAplus === 'boolean') row.hasAplus = page.hasAplus ? 'Yes' : 'No';
        if (metric === 'titleLength' && row.titleLength == null) row.titleLength = page.title?.length ?? null;
        if (metric === 'bulletPointCount' && row.bulletPointCount == null) row.bulletPointCount = page.bulletPoints?.length ?? null;
        if (!Object.hasOwn(pageFields,metric)) continue;
        const value = page[pageFields[metric]];
        if (value == null || value === '' || (positiveMetrics.has(metric) && !(value > 0))) continue;
        if (row[metric] == null || SCRAPE_METRICS.includes(metric)) row[metric] = value;
    }
}

async function completeInspectorRows(results, notFound, metrics, marketplace, requested) {
    if (!['amazon.in','www.amazon.in'].includes(String(marketplace).toLowerCase())) return;
    const checkOwnership = metrics.includes('buyBoxWinner') || metrics.includes('merchantId');
    const eligible = results.filter(row => !row.seller || (checkOwnership && !row.merchantId) || metrics.some(key => row[key] == null && (
        Object.hasOwn(pageFields,key) || ['hasAplus','titleLength','bulletPointCount','buyBoxWinner','merchantId'].includes(key))));
    const enrich = metrics.some(key=>SCRAPE_METRICS.includes(key)) ? results : [];
    const targets = dedupe([...notFound,...eligible,...enrich].map(row=>row.asin))
        .filter(asin => /^[A-Z0-9]{10}$/.test(asin));
    // The same budget applies to private and public Inspector requests.
    // Retain the API outcome and identify every page lookup left for a later request.
    const deferred = new Set(targets.slice(SCRAPE_MAX));
    if (deferred.size) {
        const message = `Deferred after reaching the page lookup limit of ${SCRAPE_MAX} ASINs. Submit this ASIN again to check its product page.`;
        for (const row of [...results, ...notFound]) {
            if (deferred.has(row.asin)) row.pageLookupStatus = message;
        }
    }
    const pages = await getInspectScrapeData(targets.slice(0, SCRAPE_MAX));
    const byAsin = new Map(results.map(row=>[row.asin,row]));
    for (const [asin,page] of pages) {
        let row = byAsin.get(asin);
        if (!row) {
            row = Object.fromEntries(metrics.map(metric=>[metric,null]));
            Object.assign(row,{asin,seller:null,merchantId:null});
            byAsin.set(asin,row);
            results.push(row);
        }
        mergePageRow(row,page,metrics);
    }
    const unresolved = notFound.filter(row=>!pages.has(row.asin));
    notFound.length = 0;
    for (const entry of unresolved) notFound.push(entry);
    const order = new Map(requested.map((asin,index)=>[asin,index]));
    results.sort((a,b)=>order.get(a.asin)-order.get(b.asin));
}

function inspectorRow(asin,item,metrics) {
    const offer = extractFeaturedOffer(item);
    const row = { asin, seller:offer?.soldBy || offer?.merchantId || null, merchantId:offer?.merchantId || null };
    for (const key of metrics) row[key] = extractMetricValue(key,item);
    return row;
}

function extractMetricValue(key, item) {
    const listing = getListing(item);
    switch (key) {
        case 'price': return listing?.price?.money?.amount || listing?.priceAmount || null;
        case 'mrp': return listing?.price?.savingBasis?.money?.amount || listing?.mrpAmount || null;
        case 'bsr': return item.browseNodeInfo?.websiteSalesRank?.salesRank || item.browseNodeInfo?.browseNodes?.[0]?.salesRank || null;
        case 'subBsr': {
            // Legacy/scraper-derived "rankings" array (["#main in X", "#sub in Y"])
            const rankings = item.rankings || [];
            if (rankings.length >= 2 && typeof rankings[1] === 'string') {
                const match = rankings[1].match(/#([\d,]+)/);
                if (match) return parseInt(match[1].replace(/,/g, ''), 10);
            }
            // Creators API: main BSR = websiteSalesRank.salesRank. Sub BSR is a
            // browseNode salesRank that differs from it (e.g. browseNodes[0]).
            let mainBSR = item.browseNodeInfo?.websiteSalesRank?.salesRank
                || item.browseNodeInfo?.browseNodes?.[0]?.salesRank;
            const nodes = item.browseNodeInfo?.browseNodes || [];
            for (const node of nodes) {
                if (node.salesRank && node.salesRank !== mainBSR) return node.salesRank;
            }
            return nodes[0]?.salesRank || null;
        }
        case 'rating': return item.customerReviews?.starRating || null;
        case 'reviewCount': return item.customerReviews?.count ?? null;
        case 'buyBoxWinner': {
            const won = classifyFeaturedOffer(extractFeaturedOffer(item) || {});
            return won === null ? null : won ? 'Yes' : 'No';
        }
        case 'seller': { const offer = extractFeaturedOffer(item); return offer?.soldBy || offer?.merchantId || null; }
        case 'merchantId': return extractFeaturedOffer(item)?.merchantId || null;
        case 'availability': return listing?.availability?.message || listing?.availability?.status || item.stock?.status || null;
        case 'title': return item.itemInfo?.title?.displayValue || item.productName || null;
        case 'brand': return item.itemInfo?.byLineInfo?.brand?.displayValue || null;
        case 'category': return extractCategory(item);
        case 'dealBadge': return listing?.dealDetails?.badge || listing?.dealDetails?.type || (item.deals?.[0]?.badge) || null;
        // ── LQS raw inputs ──────────────────────────────────────────
        case 'imagesCount': {
            const count = extractImages(item).length;
            return count > 0 ? count : null;
        }
        case 'mainImage': return extractImages(item)[0] || null;
        case 'bulletPointCount': {
            const bullets = item.itemInfo?.features?.displayValues || [];
            return bullets.length > 0 ? bullets.length : null;
        }
        case 'titleLength': {
            const t = item.itemInfo?.title?.displayValue || item.productName || '';
            return t ? t.length : null;
        }
        // ── LQS computed ────────────────────────────────────────────
        case 'lqsScore': return getLqs(item).score;
        case 'lqsGrade': return getLqs(item).grade;
        case 'lqsTitle': return getLqs(item).components.titleQuality;
        case 'lqsBullets': return getLqs(item).components.bulletPoints;
        case 'lqsImages': return getLqs(item).components.imageQuality;
        case 'mainImageBackground': {
            const status = getLqs(item).imageChecks?.whiteBackground?.status;
            if (!status) return 'N/A';
            if (status === 'pass') return 'White';
            if (status === 'warning') return 'Possibly non-white';
            return 'Non-white';
        }
        case 'lqsIssues': {
            const issues = getLqs(item).issues;
            return issues.length > 0 ? issues.join(' | ') : 'None';
        }
        case 'lqsSource': return getLqs(item).source;
        case 'titleCriteriaStatus': {
            const c = getLqs(item).titleCriteria;
            if (!c) return null;
            const map = { below: 'Below ideal', within: 'Within criteria', above: 'Above max' };
            const label = map[c.status] || c.status;
            return c.note ? `${label} — ${c.note}` : label;
        }
        case 'imageCompliance': {
            const v = getLqs(item).imageChecks?.vision;
            if (!v) return null;
            const violations = [...(v.compliance_issues || []), ...(v.visual_issues || [])];
            if (violations.length === 0) return `Pass${v.image_type ? ` (${v.image_type})` : ''}`;
            const preview = violations.slice(0, 2).join('; ');
            return `${violations.length} issue(s): ${preview}${violations.length > 2 ? '...' : ''}`;
        }
        // ── Scraper-backed metrics (from scrape/cache merge) ─────────
        case 'hasAplus': {
            // hasAplus is filled post-fetch from the live scrape; extractMetricValue
            // only has API items at this point, so return null (merge handles it).
            return null;
        }
        default: return null;
    }
}

function getClientIp(req) {
    return req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || req.connection?.remoteAddress || 'unknown';
}

async function logActivity(type, description, metadata = {}) {
    try {
        await SystemLogService.log({
            type,
            entityType: 'LIVE_DATA_INSPECTOR',
            entityId: String(metadata.jobId || metadata.asinCount || 'N/A'),
            entityTitle: String(description).slice(0, 100),
            user: metadata.userId || null,
            description: String(description).slice(0, 400),
            metadata: { ...metadata, source: 'live-data-inspector' },
        });
    } catch (e) { /* don't block on log failure */ }
}

exports.getMetrics = (req, res) => {
    res.json({ success: true, data: AVAILABLE_METRICS.map(m => ({ key: m.key, label: m.label })) });
};

exports.disabledV1 = (req, res) => {
    res.status(410).json({
        success: false,
        error: 'The v1 Live Data Inspector API is disabled. Use the v2 endpoints (/api/live-data/v2/*) instead.',
        v2: true,
    });
};

exports.fetchLiveData = async (req, res) => {
    try {
        const { asins, metrics, credId } = req.body;
        if (!asins || !Array.isArray(asins) || asins.length === 0)
            return res.status(400).json({ success: false, error: 'ASINs array required' });
        if (!metrics || !Array.isArray(metrics) || metrics.length === 0)
            return res.status(400).json({ success: false, error: 'Metrics array required' });
        if (asins.length > CONFIG.maxFetchAsins)
            return res.status(400).json({ success: false, error: `Maximum ${CONFIG.maxFetchAsins} ASINs per request` });

        const selectedMetrics = metrics.filter(m => AVAILABLE_METRICS.some(am => am.key === m));
        if (selectedMetrics.length === 0)
            return res.status(400).json({ success: false, error: 'No valid metrics selected' });

        if (asins.some(a => typeof a !== 'string' || !/^[A-Z0-9]{10}$/i.test(a.trim())))
            return res.status(400).json({ success:false, error:'Use ten-character ASINs.' });
        const asinList = dedupe(asins.map(a => a.trim().toUpperCase()));
        const targetCredId = credId || null;
        const aiFlag = !(req.body.ai === false || req.body.ai === 'false' || req.body.ai === '0');

        const creds = getCreds(targetCredId);

        // ── Shared batch processor (rate-limited + queued) ───────────
        async function processBatches(credId, token, asinList, selectedMetrics) {
            const results = [];
            const notFound = [];
            const refreshToken = () => getToken(credId);
            for (let i = 0; i < asinList.length; i += BATCH_SIZE) {
                const batch = asinList.slice(i, i + BATCH_SIZE);
                let apiData;
                try {
                    apiData = await fetchBatchWithRetry(credId, token, batch, creds, refreshToken);
                } catch (batchErr) {
                    for (const a of batch) {
                        notFound.push({ asin: a, reason: 'Failed after retries: ' + (batchErr.response?.status || batchErr.message || 'API error') });
                    }
                    continue;
                }
                const items = apiData?.itemsResult?.items || [];
                const errorMap = parseApiErrors(apiData?.errors || []);
                await enrichWithAi(items, selectedMetrics, asinList.length, aiFlag);
                for (const asinCode of batch) {
                    const item = items.find(i => i.asin === asinCode);
                    if (!item) { notFound.push({ asin: asinCode, reason: errorMap.get(asinCode) || 'Not returned' }); continue; }
                    results.push(inspectorRow(asinCode,item,selectedMetrics));
                }
                if (i + BATCH_SIZE < asinList.length) await sleep(BATCH_DELAY_MS);
            }
            return { results, notFound };
        }

        // ── Credential selection ─────────────────────────────────────
        async function fetchWithCredential(id, codes) {
            if (!codes.length) return {results:[],notFound:[]};
            let info;
            if (CreatorsApiCredentials.count) {
                try { info = await getTokenInfo(id); }
                catch (error) { console.warn('[Inspector] API credential unavailable:', error.message); }
            }
            if (!info) return {results:[],notFound:codes.map(asin=>({asin,reason:'API credential unavailable'}))};
            return processBatches(info.credId,info.token,codes,selectedMetrics);
        }
        let apiResult;
        if (!targetCredId && CreatorsApiCredentials.count >= 2) {
            const split = Math.ceil(asinList.length/2);
            const [first,second] = await Promise.all([
                fetchWithCredential('primary',asinList.slice(0,split)),
                fetchWithCredential('secondary',asinList.slice(split)),
            ]);
            apiResult = {results:first.results.concat(second.results),notFound:first.notFound.concat(second.notFound)};
        } else {
            apiResult = await fetchWithCredential(targetCredId,asinList);
        }

        await completeInspectorRows(apiResult.results,apiResult.notFound,selectedMetrics,creds.mk,asinList);

        res.json({
            success: true,
            data: apiResult.results,
            total: apiResult.results.length,
            notFound: apiResult.notFound.length > 0 ? apiResult.notFound : undefined,
            metrics: selectedMetrics,
        });

        logActivity('LIVE_DATA_FETCH', `Fetched ${apiResult.results.length} ASINs (${apiResult.notFound.length} not found) — metrics: ${selectedMetrics.join(', ')}`, {
            ip: getClientIp(req), asinCount: asins.length, foundCount: apiResult.results.length,
            notFoundCount: apiResult.notFound.length, metrics: selectedMetrics,
        });
    } catch (err) {
        console.error('Live data fetch error:', err.message);
        res.status(500).json({ success: false, error: 'Live data fetch failed' });
    }
};

/**
 * POST /api/live-data/upload
 * Upload CSV/Excel file with ASINs, starts background batch processing
 */
exports.uploadAndProcess = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ success: false, error: 'No file uploaded' });

        const metrics = req.body.metrics ? (typeof req.body.metrics === 'string' ? safeJsonParse(req.body.metrics, null) : req.body.metrics) : [];
        if (!Array.isArray(metrics)) return res.status(400).json({ success: false, error: 'Invalid metrics parameter' });
        const selectedMetrics = metrics.filter(m => AVAILABLE_METRICS.some(am => am.key === m));
        if (selectedMetrics.length === 0) return res.status(400).json({ success: false, error: 'No valid metrics selected' });

        const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(sheet);

        const asinSet = new Set();
        for (const row of rows) {
            for (const key of Object.keys(row)) {
                const val = String(row[key] || '').trim().toUpperCase();
                if (/^B[A-Z0-9]{9}$/.test(val)) asinSet.add(val);
            }
        }

        const asinList = [...asinSet];
        if (asinList.length === 0) return res.status(400).json({ success: false, error: 'No valid ASINs found in file.' });
        if (asinList.length > CONFIG.maxUploadAsins) return res.status(400).json({ success: false, error: `Maximum ${CONFIG.maxUploadAsins} ASINs per upload` });

        const prefix = req.body._jobPrefix === 'v3job_' ? 'v3job_' : 'job_';
        const jobId = `${prefix}${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const job = {
            id: jobId,
            ownerId: String(req.userId || req.user?.Id || req.user?._id || ''),
            status: 'processing', totalAsins: asinList.length,
            processed: 0, found: 0, notFound: 0, failed: 0,
            metrics: selectedMetrics, results: [], notFoundList: [],
            startedAt: new Date().toISOString(), completedAt: null, error: null,
        };
        await saveJob(job);

        const targetCredId = req.body._credId || req.body.credId || null;
        const aiFlag = !(req.body.ai === false || req.body.ai === 'false' || req.body.ai === '0');
        processJob(jobId, asinList, selectedMetrics, targetCredId, aiFlag).catch(async (err) => {
            console.error(`Job ${jobId} failed:`, err.message);
            const j = await loadJob(jobId);
            if (j && j.status === 'processing') {
                j.status = 'failed'; j.error = 'Job processing failed'; j.completedAt = new Date().toISOString();
                await saveJob(j);
            }
            // Generate the partial data file from whatever was collected
            if (j) writeJobFile(j).catch(() => { });
        });

        // ~1 request/sec at 10 ASINs per request, plus inter-batch delay
        const secsPerBatch = 1000 / CONFIG.rateLimitPerSec + BATCH_DELAY_MS;
        const estimatedMinutes = Math.max(1, Math.ceil((asinList.length / BATCH_SIZE) * secsPerBatch / 60000));
        res.json({ success: true, jobId, totalAsins: asinList.length, estimatedMinutes });

        logActivity('LIVE_DATA_UPLOAD', `File upload: ${asinList.length} ASINs from ${req.file.originalname} — metrics: ${selectedMetrics.join(', ')}`, {
            ip: getClientIp(req), jobId, asinCount: asinList.length,
            fileName: req.file.originalname, fileSize: req.file.size, metrics: selectedMetrics,
        });
    } catch (err) {
        console.error('Upload error:', err.message);
        res.status(500).json({ success: false, error: 'Upload processing failed' });
    }
};

exports.getProgress = async (req, res) => {
    try {
        if (!JOB_ID_RE.test(String(req.params.jobId || ''))) {
            return res.status(404).json({ success: false, error: 'Job not found' });
        }
        const job = await loadJob(req.params.jobId);
        if (!job || !isAllowedJobActor(job, req)) return res.status(404).json({ success: false, error: 'Job not found' });
        res.json({
            success: true,
            data: {
                id: job.id, status: job.status, totalAsins: job.totalAsins,
                processed: job.processed, found: job.found, notFound: job.notFound, failed: job.failed,
                percent: job.totalAsins > 0 ? Math.round((job.processed / job.totalAsins) * 100) : 0,
                startedAt: job.startedAt, completedAt: job.completedAt, error: job.error,
            }
        });
    } catch (err) {
        console.error('getProgress error:', err.message);
        res.status(500).json({ success: false, error: 'Unable to load job progress' });
    }
};

exports.getResults = async (req, res) => {
    try {
        if (!JOB_ID_RE.test(String(req.params.jobId || ''))) {
            return res.status(404).json({ success: false, error: 'Job not found' });
        }
        const job = await loadJob(req.params.jobId);
        if (!job || !isAllowedJobActor(job, req)) return res.status(404).json({ success: false, error: 'Job not found' });
        res.json({ success: true, data: job.results, notFound: job.notFoundList.length > 0 ? job.notFoundList : undefined, metrics: job.metrics, total: job.results.length });
    } catch (err) {
        console.error('getResults error:', err.message);
        res.status(500).json({ success: false, error: 'Unable to load job results' });
    }
};

exports.downloadResults = async (req, res) => {
    try {
        const rawJobId = String(req.params.jobId || '');
        if (!JOB_ID_RE.test(rawJobId)) {
            return res.status(404).json({ success: false, error: 'Job not found' });
        }
        const job = await loadJob(rawJobId);
        if (!job) {
            return res.status(404).json({ success: false, error: 'Job not found' });
        }
        if (!isAllowedJobActor(job, req)) {
            return res.status(404).json({ success: false, error: 'Job not found' });
        }
        if (job.status === 'processing') return res.status(400).json({ success: false, error: 'Job still processing' });
        if (job.results.length === 0 && job.notFoundList.length === 0)
            return res.status(400).json({ success: false, error: 'No results collected yet' });

        // Works for completed, cancelled and failed/interrupted jobs — anything
        // with data produces a file (partial when not completed).
        const partial = job.status !== 'completed';
        const { buf, filename } = buildJobWorkbook(job, partial);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send(buf);

        logActivity('LIVE_DATA_DOWNLOAD', `Downloaded ${partial ? 'partial ' : ''}XLSX: ${job.results.length} ASINs from job ${job.id} (${job.status})`, {
            ip: getClientIp(req), jobId: job.id, resultCount: job.results.length,
            notFoundCount: job.notFoundList.length, status: job.status,
        });
    } catch (err) {
        console.error('downloadResults error:', err.message);
        res.status(500).json({ success: false, error: 'Unable to download job results' });
    }
};

exports.cancelJob = async (req, res) => {
    try {
        if (!JOB_ID_RE.test(String(req.params.jobId || ''))) {
            return res.status(404).json({ success: false, error: 'Job not found' });
        }
        const job = await loadJob(req.params.jobId);
        if (!job || !isAllowedJobActor(job, req)) return res.status(404).json({ success: false, error: 'Job not found' });
        if (job.status === 'completed') return res.json({ success: true, alreadyCompleted: true });
        job.status = 'cancelled';
        job.completedAt = job.completedAt || new Date().toISOString();
        await saveJob(job);
        // Generate the partial data file immediately on cancel
        writeJobFile(job).catch(() => { });
        res.json({ success: true, partialAvailable: job.results.length > 0 });

        logActivity('LIVE_DATA_CANCEL', `Cancelled job ${job.id} at ${job.processed}/${job.totalAsins} ASINs`, {
            ip: getClientIp(req), jobId: job.id, processed: job.processed, total: job.totalAsins,
        });
    } catch (err) {
        console.error('cancelJob error:', err.message);
        res.status(500).json({ success: false, error: 'Unable to cancel job' });
    }
};

// ── Background job processor ────────────────────────────────────────────
// Runs inside the global job-slot pool (bounded concurrency) and every API
// call goes through the per-credential rate limiter + serial queue.
// A heartbeat keeps the job's updatedAt fresh so the stale-mark logic in
// loadJob only fires when the worker is actually gone (crash/restart).
async function processJob(jobId, asinList, selectedMetrics, credId, aiFlag) {
    const heartbeat = setInterval(() => { touchJob(jobId).catch(() => { }); }, 60000);
    try {
        await withJobSlot(async () => {
            const creds = getCreds(credId);
            let token;
            if (CreatorsApiCredentials.count) {
                try { token = await getToken(credId); }
                catch (error) { console.warn('[Inspector] Upload API credential unavailable:', error.message); }
            }
            let tokenExpiry = Date.now() + 3600000;
            let results = [];
            let notFoundList = token ? [] : asinList.map(asin=>({asin,reason:'API credential unavailable'}));
            let processed = notFoundList.length, found = 0, notFound = notFoundList.length;
            let consecutiveErrors = 0;

            const refreshToken = async () => {
                const t = await getToken(credId);
                tokenExpiry = Date.now() + 3600000;
                return t;
            };

            for (let i = 0; token && i < asinList.length; i += BATCH_SIZE) {
                const job = await loadJob(jobId);
                if (!job || job.status !== 'processing') break;

                const batch = asinList.slice(i, i + BATCH_SIZE);

                // Refresh token if expired or about to expire
                if (Date.now() > tokenExpiry - 120000) {
                    try { token = await refreshToken(); consecutiveErrors = 0; } catch { }
                }

                try {
                    const apiData = await fetchBatchWithRetry(credId, token, batch, creds, refreshToken);
                    const items = apiData?.itemsResult?.items || [];
                    const errorMap = parseApiErrors(apiData?.errors || []);
                    await enrichWithAi(items, selectedMetrics, asinList.length, aiFlag);

                    for (const asinCode of batch) {
                        const item = items.find(it => it.asin === asinCode);
                        if (!item) {
                            notFoundList.push({ asin: asinCode, reason: errorMap.get(asinCode) || 'Not returned by API' });
                            notFound++;
                        } else {
                            results.push(inspectorRow(asinCode,item,selectedMetrics));
                            found++;
                        }
                        processed++;
                    }
                    consecutiveErrors = 0;

                } catch (batchErr) {
                    consecutiveErrors++;
                    // If all retries failed — queue failed ASINs for the retry pass
                    for (const a of batch) { notFoundList.push({ asin: a, reason: 'API error after all retries' }); notFound++; processed++; }
                    console.warn(`Batch ${i / BATCH_SIZE + 1} FAILED after ${MAX_BATCH_RETRIES} retries — ${batch.length} ASINs queued for retry`);
                }

                // Save progress to Redis every batch (also the crash-detection heartbeat)
                job.processed = processed; job.found = found; job.notFound = notFound;
                job.results = results; job.notFoundList = notFoundList;
                await saveJob(job);

                // Delay between batches — longer after errors
                if (i + BATCH_SIZE < asinList.length) {
                    const delay = consecutiveErrors > 0
                        ? Math.min(STALE_DELAY * consecutiveErrors, 30000) // scale up on consecutive errors, max 30s
                        : BATCH_DELAY_MS;
                    await sleep(delay);
                }
            }

            // ── RETRY PASS 2: Re-fetch all failed ASINs with fresh token ──
            // Failed ASINs stay in notFoundList until their retry resolves, so
            // every intermediate saveJob keeps a complete, downloadable partial.
            let preRetry = await loadJob(jobId);
            const failedAsins = notFoundList.map(n => n.asin);
            if (token && preRetry && preRetry.status === 'processing' && failedAsins.length > 0 && failedAsins.length <= 5000) {
                console.log(`Retry pass 2: re-fetching ${failedAsins.length} failed ASINs...`);
                const byAsin = new Map(notFoundList.map(n => [n.asin, n]));

                // Get fresh token
                try { token = await refreshToken(); } catch { }

                for (let i = 0; i < failedAsins.length; i += BATCH_SIZE) {
                    const job = await loadJob(jobId);
                    if (!job || job.status !== 'processing') break;

                    const batch = failedAsins.slice(i, i + BATCH_SIZE);
                    let items = [];
                    let errorMap = new Map();
                    let retryBatchOk = false;

                    try {
                        if (Date.now() > tokenExpiry - 120000) {
                            try { token = await refreshToken(); } catch { }
                        }
                        const apiData = await fetchBatchWithRetry(credId, token, batch, creds, refreshToken);
                        items = apiData?.itemsResult?.items || [];
                        errorMap = parseApiErrors(apiData?.errors || []);
                        await enrichWithAi(items, selectedMetrics, asinList.length, aiFlag);
                        retryBatchOk = true;
                    } catch (err) {
                        console.warn(`Retry batch ${i / BATCH_SIZE + 1} failed:`, err.message);
                    }

                    for (const asinCode of batch) {
                        const item = retryBatchOk ? items.find(it => it.asin === asinCode) : null;
                        const entry = byAsin.get(asinCode);
                        if (item) {
                            results.push(inspectorRow(asinCode,item,selectedMetrics));
                            found++;
                            if (entry) {
                                const idx = notFoundList.indexOf(entry);
                                if (idx !== -1) notFoundList.splice(idx, 1);
                            }
                        } else if (entry) {
                            entry.reason = errorMap.get(asinCode) || 'Not accessible after retries';
                        }
                    }
                    notFound = notFoundList.length;

                    // Persist every retry batch — partial data + heartbeat
                    job.processed = processed; job.found = found; job.notFound = notFound;
                    job.results = results; job.notFoundList = notFoundList;
                    await saveJob(job);

                    if (i + BATCH_SIZE < failedAsins.length) await sleep(BATCH_DELAY_MS);
                }
            }

            const midJob = await loadJob(jobId);
            if (midJob?.status === 'processing') {
                await completeInspectorRows(results,notFoundList,selectedMetrics,creds.mk,asinList);
                found = results.length;
                notFound = notFoundList.length;
            }

            // ── Finalize: sync whatever we collected into the job record and
            // always generate the data file for terminal states ────────────
            const finalJob = await loadJob(jobId);
            if (!finalJob) return;
            if (finalJob.status === 'cancelled' || finalJob.status === 'failed') {
                // Partial: keep latest rows so the file/endpoint sees everything
                finalJob.results = results;
                finalJob.notFoundList = notFoundList;
                finalJob.processed = processed;
                finalJob.found = found;
                finalJob.notFound = notFoundList.length;
                finalJob.completedAt = finalJob.completedAt || new Date().toISOString();
                await saveJob(finalJob);
                writeJobFile(finalJob).catch(() => { });
            } else if (finalJob.status === 'processing') {
                finalJob.status = 'completed';
                finalJob.completedAt = new Date().toISOString();
                finalJob.results = results;
                finalJob.notFoundList = notFoundList;
                finalJob.processed = processed;
                finalJob.found = found;
                finalJob.notFound = notFoundList.length;
                await saveJob(finalJob);
                writeJobFile(finalJob).catch(() => { });

                logActivity('LIVE_DATA_COMPLETE', `Job completed: ${finalJob.found}/${finalJob.totalAsins} ASINs found, ${finalJob.notFound} not found`, {
                    jobId, foundCount: finalJob.found, notFoundCount: finalJob.notFound,
                    totalAsins: finalJob.totalAsins, metrics: finalJob.metrics,
                    duration: finalJob.completedAt ? Math.round((new Date(finalJob.completedAt) - new Date(finalJob.startedAt)) / 1000) + 's' : 'unknown',
                });
            }
        });
    } finally {
        clearInterval(heartbeat);
    }
}

function jobId_safe(id) { return id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40); }

function requireSecondaryCred() {
    const cred = CreatorsApiCredentials.credentials.find(c => c.id === 'secondary');
    if (!cred || !cred.clientId || !cred.clientSecret) {
        return null;
    }
    return cred;
}

// ── V2: Locked to secondary credential only ──────────────────────────
exports.fetchLiveDataV2 = async (req, res) => {
    if (!requireSecondaryCred())
        return res.status(503).json({ success: false, error: 'V2 credential is not configured.' });
    req.body = req.body || {};
    req.body.credId = 'secondary';
    return exports.fetchLiveData(req, res);
};

exports.uploadAndProcessV2 = async (req, res) => {
    if (!requireSecondaryCred())
        return res.status(503).json({ success: false, error: 'V2 credential is not configured.' });
    req.body = req.body || {};
    req.body._credId = 'secondary';
    return exports.uploadAndProcess(req, res);
};

exports.getProgressV2 = (req, res) => exports.getProgress(req, res);
exports.getResultsV2 = (req, res) => exports.getResults(req, res);
exports.downloadResultsV2 = (req, res) => exports.downloadResults(req, res);
exports.cancelJobV2 = (req, res) => exports.cancelJob(req, res);

// ── V3: Locked to tertiary (.env) credential (auth + RBAC on routes) ───
function requireV3Cred() {
    const cred = CreatorsApiCredentials.credentials.find(c => c.id === 'v3');
    if (!cred || !cred.clientId || !cred.clientSecret) {
        return null;
    }
    return cred;
}

// V3 job ids carry a distinct prefix and must match JOB_ID_RE so traversal
// and cross-tier reads are rejected cleanly.
function assertV3Job(req, res) {
    const id = String(req.params.jobId || '');
    if (!JOB_ID_RE.test(id) || !id.startsWith('v3job_')) {
        res.status(404).json({ success: false, error: 'Job not found' });
        return false;
    }
    return true;
}

exports.fetchLiveDataV3 = async (req, res) => {
    if (!requireV3Cred())
        return res.status(503).json({ success: false, error: 'V3 credential is not configured.' });
    req.body = req.body || {};
    req.body.credId = 'v3';
    return exports.fetchLiveData(req, res);
};

exports.uploadAndProcessV3 = async (req, res) => {
    if (!requireV3Cred())
        return res.status(503).json({ success: false, error: 'V3 credential is not configured.' });
    req.body = req.body || {};
    req.body._credId = 'v3';
    req.body._jobPrefix = 'v3job_';
    return exports.uploadAndProcess(req, res);
};

exports.getProgressV3 = (req, res) => assertV3Job(req, res) && exports.getProgress(req, res);
exports.getResultsV3 = (req, res) => assertV3Job(req, res) && exports.getResults(req, res);
exports.downloadResultsV3 = (req, res) => assertV3Job(req, res) && exports.downloadResults(req, res);
exports.cancelJobV3 = (req, res) => assertV3Job(req, res) && exports.cancelJob(req, res);
