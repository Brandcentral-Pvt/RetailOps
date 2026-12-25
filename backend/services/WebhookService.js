/**
 * WebhookService.js
 * -----------------
 * Central outbound webhook dispatcher for Pabbly Connect integration.
 * Call WebhookService.fire(event, payload) from any controller/service.
 * Non-blocking — errors never crash the caller.
 */

const dns = require('node:dns').promises;
const net = require('node:net');
const { sql, getPool, generateId } = require('../database/db');

const EVENT_LABELS = {
  'task.created': 'Task Created',
  'task.assigned': 'Task Assigned',
  'task.started': 'Task Started',
  'task.submitted_for_review': 'Task Submitted for Review',
  'task.review_approved': 'Task Review Approved',
  'task.review_rejected': 'Task Review Rejected',
  'task.completed': 'Task Completed',
  'task.overdue': 'Task Overdue',
  'task.deleted': 'Task Deleted',
  'target.created': 'Target Created',
  'target.achieved': 'Target Achieved 🎉',
  'target.missed': 'Target Missed',
  'target.updated': 'Target Updated',
  'alert.triggered': 'Alert Triggered',
  'alert.critical': 'Critical Alert',
  'report.daily_summary': 'Daily Summary Report',
  'report.weekly_summary': 'Weekly Summary Report',
  'report.asin_sync_complete': 'ASIN Sync Completed',
  'report.optimization_scan': 'Optimization Scan Results',
  'okr.objective_created': 'New Objective Created',
  'okr.key_result_updated': 'Key Result Updated',
  'okr.objective_completed': 'Objective Completed 🏆',
};

function isPrivateIp(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const [a, b] = address.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (family === 6) {
    const lower = address.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true; // link-local
    if (lower.startsWith('ff')) return true; // multicast
    if (lower.startsWith('::ffff:')) return isPrivateIp(lower.slice(7));
    return false;
  }
  return true;
}

/**
 * Validate an outbound webhook URL against SSRF risks.
 * Requires HTTPS (unless ALLOW_HTTP_WEBHOOKS=true), rejects localhost/private/metadata IPs
 * including after DNS resolution.
 */
async function assertSafeWebhookUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Invalid webhook URL');
  }

  const allowHttp = process.env.ALLOW_HTTP_WEBHOOKS === 'true';
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw new Error('Webhook URL must use HTTPS');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Webhook URL must not contain embedded credentials');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Webhook URL host is not allowed');
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Webhook URL cannot target a private or loopback IP');
    return parsed.toString();
  }

  const records = await dns.lookup(host, { all: true });
  if (!records || records.length === 0) {
    throw new Error('Webhook URL host could not be resolved');
  }
  for (const rec of records) {
    if (isPrivateIp(rec.address)) {
      throw new Error('Webhook URL resolves to a disallowed private or loopback IP');
    }
  }
  return parsed.toString();
}

function safeHost(rawUrl) {
  try { return new URL(rawUrl).host; } catch { return 'invalid-url'; }
}

async function fire(event, data = {}) {
  setImmediate(async () => {
    try {
      const pool = await getPool();
      const result = await pool.request().query('SELECT * FROM Webhooks WHERE IsActive = 1');
      const webhooks = result.recordset;
      if (!webhooks || webhooks.length === 0) return;

      const payload = buildPayload(event, data);
      for (const webhook of webhooks) {
        let events = [];
        try { events = JSON.parse(webhook.Events || '[]'); } catch (_) { }
        const subscribesAll = events.includes('*') || events.length === 0;
        if (!subscribesAll && !events.includes(event)) continue;
        await deliverWithRetry(pool, webhook, payload, event);
      }
    } catch (err) {
      console.error('[WebhookService] fire() error:', err.message);
    }
  });
}

function buildPayload(event, data) {
  return {
    event,
    eventLabel: EVENT_LABELS[event] || event,
    timestamp: new Date().toISOString(),
    source: 'RetailOps',
    appUrl: process.env.FRONTEND_URL || 'https://data.brandcentral.in',
    data,
  };
}

async function deliverWithRetry(pool, webhook, payload, event, attempt = 1) {
  const MAX_RETRIES = 3;
  const logId = generateId();
  let status = 0;
  let responseBody = '';
  const startedAt = Date.now();
  let timeout = null;

  try {
    const safeUrl = await assertSafeWebhookUrl(webhook.Url);
    const controller = new AbortController();
    timeout = setTimeout(() => controller.abort(), 10000);

    const res = await fetch(safeUrl, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'RetailOps-Webhook/1.0',
        'X-RetailOps-Event': payload.event,
        'X-RetailOps-Timestamp': payload.timestamp,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    status = res.status;
    responseBody = await res.text().catch(() => '');
    const duration = Date.now() - startedAt;

    const ok = status >= 200 && status < 300;
    await logDelivery(pool, {
      id: logId,
      webhookId: webhook.Id,
      event,
      status,
      duration,
      responseBody: responseBody.slice(0, 500),
      attempt,
      success: ok,
    });

    if (!ok) throw new Error(`HTTP ${status}`);
    return { success: true, status, duration };
  } catch (err) {
    const isClientError = status >= 400 && status < 500;
    console.error(`[WebhookService] Delivery failed (attempt ${attempt}/${MAX_RETRIES}) for webhook ${webhook.Id} (${safeHost(webhook.Url)}): ${err.message}`);

    if (!status) {
      await logDelivery(pool, {
        id: logId,
        webhookId: webhook.Id,
        event,
        status: 0,
        duration: Date.now() - startedAt,
        responseBody: err.message.slice(0, 500),
        attempt,
        success: false,
      });
    }

    if (!isClientError && attempt < MAX_RETRIES) {
      const delay = attempt * 2000;
      setTimeout(() => deliverWithRetry(pool, webhook, payload, event, attempt + 1), delay);
    }
    return { success: false, status, message: err.message };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function logDelivery(pool, { id, webhookId, event, status, duration, responseBody, attempt, success }) {
  try {
    await pool.request()
      .input('Id', sql.VarChar, id)
      .input('WebhookId', sql.VarChar, webhookId)
      .input('Event', sql.NVarChar, event)
      .input('Status', sql.Int, status)
      .input('Duration', sql.Int, duration)
      .input('Response', sql.NVarChar, responseBody || '')
      .input('Attempt', sql.Int, attempt)
      .input('Success', sql.Bit, success ? 1 : 0)
      .query(`
        INSERT INTO WebhookLogs (Id, WebhookId, Event, HttpStatus, DurationMs, Response, Attempt, Success, CreatedAt)
        VALUES (@Id, @WebhookId, @Event, @Status, @Duration, @Response, @Attempt, @Success, dbo.GetEnvDate())
      `);
  } catch (e) {
    console.error('[WebhookService] logDelivery failed:', e.message);
  }
}

async function testWebhook(webhookId) {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('id', sql.VarChar, webhookId)
      .query('SELECT * FROM Webhooks WHERE Id = @id');

    if (!result.recordset[0]) return { success: false, message: 'Webhook not found' };
    const webhook = result.recordset[0];

    const testPayload = buildPayload('task.assigned', {
      id: 'TEST-001',
      title: 'Sample Task — Title Optimization (TEST)',
      type: 'TITLE_OPTIMIZATION',
      priority: 'HIGH',
      status: 'PENDING',
      description: 'This is a test event from RetailOps webhook settings.',
      seller: { name: 'Sample Seller', marketplace: 'Amazon.in' },
      assignedTo: { name: 'Test User', email: 'test@example.com' },
      createdBy: { name: 'Admin' },
      deadline: new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0],
      asinCount: 10,
      dashboardUrl: process.env.FRONTEND_URL || 'https://data.brandcentral.in',
      isTest: true,
    });

    return await deliverWithRetry(pool, webhook, testPayload, 'task.assigned');
  } catch (err) {
    return { success: false, message: err.message };
  }
}

async function deliver(webhookId, event, data = {}) {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('id', sql.VarChar, webhookId)
      .query('SELECT * FROM Webhooks WHERE Id = @id AND IsActive = 1');

    const webhook = result.recordset[0];
    if (!webhook) {
      return { success: false, message: 'Webhook not found or inactive' };
    }

    const payload = buildPayload(event, data);
    return await deliverWithRetry(pool, webhook, payload, event);
  } catch (err) {
    console.error(`[WebhookService] deliver() failed for ${webhookId}:`, err.message);
    return { success: false, message: err.message };
  }
}

module.exports = { fire, deliver, testWebhook, assertSafeWebhookUrl, isPrivateIp, EVENT_LABELS };
