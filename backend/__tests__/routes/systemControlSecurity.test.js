'use strict';

const express = require('express');
const request = require('supertest');

let mockUser;
const mockLog = jest.fn().mockResolvedValue({ Id: 'log-1' });
const mockQuery = jest.fn();

const mockPool = {
  request() {
    const req = {
      input() { return req; },
      query: mockQuery,
    };
    return req;
  },
};

jest.mock('../../database/db', () => ({
  sql: {
    VarChar: 'VarChar', NVarChar: 'NVarChar', Int: 'Int', Bit: 'Bit',
    Transaction: jest.fn(),
  },
  getPool: async () => mockPool,
  generateId: () => 'gen-id-1',
}));
jest.mock('../../services/SystemLogService', () => ({ log: mockLog }));
jest.mock('../../utils/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));
jest.mock('../../middleware/auth', () => {
  const allowed = (user, names) => names.some(name => (user.permissions || []).includes('*') || (user.permissions || []).includes(name));
  const authenticate = (req, res, next) => {
    if (!mockUser) return res.sendStatus(401);
    req.user = mockUser;
    req.userId = mockUser.Id;
    next();
  };
  return {
    authenticate,
    auth: authenticate,
    requirePermission: name => (req, res, next) => (allowed(req.user, [name]) ? next() : res.status(403).json({ success: false })),
    requireAnyPermission: names => (req, res, next) => (allowed(req.user, names) ? next() : res.status(403).json({ success: false })),
  };
});

const privateExportFiles = require('../../middleware/privateExportFiles');
const { assertSafeWebhookUrl, isPrivateIp } = require('../../services/WebhookService');

const app = express();
app.use(express.json());
app.use('/uploads', privateExportFiles, (_req, res) => res.status(200).send('ok'));
app.use('/api/keys', require('../../routes/apiKeyRoutes'));
app.use('/api/settings', require('../../routes/systemSettingRoutes'));
app.use('/api/security', require('../../routes/securityRoutes'));
app.use('/api/users', require('../../routes/userRoutes'));
app.use('/api/roles', require('../../routes/roleRoutes'));
app.use('/api/teams', require('../../routes/teamRoutes'));
app.use('/api/files', require('../../routes/fileRoutes'));
app.use('/api/webhooks', require('../../routes/webhookRoutes'));
app.use('/api', require('../../routes/uploadRoutes'));

beforeEach(() => {
  jest.clearAllMocks();
  mockUser = { Id: 'u1', permissions: [] };
  mockQuery.mockResolvedValue({ recordset: [], recordsets: [[{ deleted: 1 }]] });
});

describe('privateExportFiles', () => {
  test('blocks /exports/* and /files/* (including encoded/backslash variants) while allowing /asin_images/*', async () => {
    expect((await request(app).get('/uploads/exports/report.csv')).status).toBe(404);
    expect((await request(app).get('/uploads/files/u1/evil.html')).status).toBe(404);
    expect((await request(app).get('/uploads/%66iles/u1/evil.svg')).status).toBe(404);
    expect((await request(app).get('/uploads/files\\u1\\evil.html')).status).toBe(404);
    expect((await request(app).get('/uploads/asin_images/B000000001/1.jpg')).status).toBe(200);
  });
});

describe('Webhook SSRF guard', () => {
  test('blocks private/loopback/metadata IPs, http, and credentials; allows public HTTPS IP', async () => {
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('169.254.169.254')).toBe(true);
    expect(isPrivateIp('10.0.0.1')).toBe(true);
    expect(isPrivateIp('172.16.0.5')).toBe(true);
    expect(isPrivateIp('192.168.1.1')).toBe(true);
    expect(isPrivateIp('::1')).toBe(true);
    expect(isPrivateIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateIp('93.184.216.34')).toBe(false);

    await expect(assertSafeWebhookUrl('http://93.184.216.34/hook')).rejects.toThrow(/HTTPS/i);
    await expect(assertSafeWebhookUrl('https://localhost/hook')).rejects.toThrow(/not allowed/i);
    await expect(assertSafeWebhookUrl('https://169.254.169.254/latest/meta-data/')).rejects.toThrow(/private|loopback/i);
    await expect(assertSafeWebhookUrl('https://127.0.0.1/hook')).rejects.toThrow(/private|loopback/i);
    await expect(assertSafeWebhookUrl('https://user:pass@93.184.216.34/hook')).rejects.toThrow(/credentials/i);
    await expect(assertSafeWebhookUrl('https://93.184.216.34/hook')).resolves.toBe('https://93.184.216.34/hook');
  });
});

describe('System & Control RBAC & secret lockdown', () => {
  test('GET /api/settings and /:key require settings_manage; schedule-config stays readable', async () => {
    expect((await request(app).get('/api/settings')).status).toBe(403);
    expect((await request(app).get('/api/settings/smtpPass')).status).toBe(403);
    expect((await request(app).get('/api/settings/schedule-config')).status).toBe(200);

    mockUser = { Id: 'admin1', permissions: ['settings_manage'] };
    const res = await request(app).get('/api/settings');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  test('GET /api/security/otp-logs requires activitylogs_view and qualifies ol.Email', async () => {
    expect((await request(app).get('/api/security/otp-logs')).status).toBe(403);

    mockUser = { Id: 'u2', permissions: ['activitylogs_view'] };
    mockQuery
      .mockResolvedValueOnce({ recordset: [{ total: 0 }] })
      .mockResolvedValueOnce({ recordset: [] })
      .mockResolvedValueOnce({ recordset: [{ total: 0, sent: 0, verified: 0, failed: 0 }] });
    const res = await request(app).get('/api/security/otp-logs?email=test&page=-5&limit=9999');
    expect(res.status).toBe(200);
    expect(res.body.page).toBe(1);
    expect(res.body.limit).toBe(200);
    expect(mockQuery.mock.calls[1][0]).toMatch(/ol\.Email LIKE @email/);
  });

  test('Users lookup and /:id routes enforce RBAC while allowing self-read', async () => {
    expect((await request(app).get('/api/users/roles')).status).toBe(403);
    expect((await request(app).get('/api/users/sellers')).status).toBe(403);
    expect((await request(app).get('/api/users/managers')).status).toBe(403);
    expect((await request(app).get('/api/users/permissions')).status).toBe(403);
    expect((await request(app).get('/api/users/other-user')).status).toBe(403);

    mockQuery.mockResolvedValueOnce({ recordset: [{ Id: 'u1', Email: 'me@example.com', FirstName: 'Me', LastName: 'User', IsActive: true }] });
    const selfRes = await request(app).get('/api/users/u1');
    expect(selfRes.status).not.toBe(403);

    mockUser = { Id: 'mgr', permissions: ['roles_view'] };
    expect((await request(app).get('/api/users/roles')).status).not.toBe(403);
  });

  test('Roles write routes use roles_manage (not nonexistent roles_create/edit/delete)', async () => {
    expect((await request(app).post('/api/roles').send({ name: 'x' })).status).toBe(403);
    mockUser = { Id: 'r1', permissions: ['roles_manage'] };
    mockQuery
      .mockResolvedValueOnce({ recordset: [{ IsSystem: 0 }] })
      .mockResolvedValueOnce({ recordset: [{ cnt: 0 }] })
      .mockResolvedValue({});
    expect((await request(app).delete('/api/roles/custom-role')).status).toBe(200);
  });

  test('delegated roles_manage cannot grant wildcard by ID, escalate permissions, or use reserved role keys', async () => {
    mockUser = { Id: 'r1', permissions: ['roles_manage', 'roles_view'] };
    mockQuery.mockResolvedValue({
      recordset: [{ Id: 'perm-star', Name: '*' }, { Id: 'perm-settings', Name: 'settings_manage' }],
    });

    const wildcardRes = await request(app).post('/api/roles').send({ name: 'qa_role', permissions: ['perm-star'] });
    expect(wildcardRes.status).toBe(403);
    expect(wildcardRes.body.message).toMatch(/wildcard/i);

    const escalateRes = await request(app).post('/api/roles').send({ name: 'qa_role', permissions: ['perm-settings'] });
    expect(escalateRes.status).toBe(403);
    expect(escalateRes.body.message).toMatch(/permissions you do not hold/i);

    const aliasRes = await request(app).post('/api/roles').send({ name: 'superadmin', permissions: ['roles_view'] });
    expect(aliasRes.status).toBe(400);
    expect(aliasRes.body.message).toMatch(/reserved/i);
  });

  test('only full-access administrators can modify system roles or seed roles', async () => {
    mockUser = { Id: 'r1', permissions: ['roles_manage'] };
    mockQuery.mockResolvedValue({ recordset: [{ Id: 'r-admin', Name: 'admin', IsSystem: 1, IsActive: 1 }] });
    const updateRes = await request(app).put('/api/roles/r-admin').send({ displayName: 'Hacked' });
    expect(updateRes.status).toBe(403);
    const seedRes = await request(app).post('/api/roles/seed');
    expect(seedRes.status).toBe(403);
  });

  test('Teams creation requires teams_manage', async () => {
    expect((await request(app).post('/api/teams').send({ name: 'Unauthorized Team' })).status).toBe(403);
    expect((await request(app).get('/api/teams')).status).toBe(403);
  });

  test('File Manager routes require files_manage and reject scriptable file types', async () => {
    expect((await request(app).get('/api/files')).status).toBe(403);
    expect((await request(app).post('/api/files/upload')).status).toBe(403);

    mockUser = { Id: 'f1', permissions: ['files_manage'] };
    const htmlRes = await request(app).post('/api/files/upload').attach('files', Buffer.from('<script>alert(1)</script>'), 'evil.html');
    expect(htmlRes.status).toBe(400);
    expect(htmlRes.body.message).toMatch(/not allowed/i);

    const svgRes = await request(app).post('/api/files/upload').attach('files', Buffer.from('<svg onload=alert(1)/>'), 'evil.svg');
    expect(svgRes.status).toBe(400);
  });

  test('Webhooks read routes require rules_manage (not dashboard_view)', async () => {
    mockUser = { Id: 'd1', permissions: ['dashboard_view'] };
    expect((await request(app).get('/api/webhooks')).status).toBe(403);
    expect((await request(app).get('/api/webhooks/logs')).status).toBe(403);
    expect((await request(app).get('/api/webhooks/events')).status).toBe(403);

    mockUser = { Id: 'w1', permissions: ['rules_manage'] };
    const ev = await request(app).get('/api/webhooks/events');
    expect(ev.status).toBe(200);
    expect(ev.headers['cache-control']).toBe('private, no-store');
  });

  test('API keys never expose raw Value and audit reveal without logging secret', async () => {
    mockUser = { Id: 'k1', permissions: ['apikeys_manage'] };
    mockQuery.mockResolvedValueOnce({
      recordset: [{
        Id: 'key-1', Name: 'Stripe', ServiceId: 'stripe', Category: 'Payments',
        Description: 'Prod', OwnerId: 'k1', IsActive: 1, Value: 'sk_live_SUPERSECRET1234',
        CreatedByName: 'Admin User', CreatedAt: '2026-01-01', UpdatedAt: '2026-01-01',
      }],
    });
    const listRes = await request(app).get('/api/keys');
    expect(listRes.status).toBe(200);
    expect(listRes.headers['cache-control']).toBe('private, no-store');
    expect(JSON.stringify(listRes.body)).not.toContain('SUPERSECRET1234');
    expect(listRes.body.data[0]).toMatchObject({ id: 'key-1', name: 'Stripe', serviceId: 'stripe', isActive: true });

    mockQuery.mockResolvedValueOnce({
      recordset: [{ Id: 'key-1', Name: 'Stripe', ServiceId: 'stripe', Value: 'sk_live_SUPERSECRET1234' }],
    });
    const revRes = await request(app).get('/api/keys/key-1/reveal');
    expect(revRes.status).toBe(200);
    expect(revRes.body.value).toBe('sk_live_SUPERSECRET1234');
    expect(mockLog).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mockLog.mock.calls[0][0])).not.toContain('SUPERSECRET1234');
  });

  test('Upload monthly and upload-stats require asinmanager_import', async () => {
    expect((await request(app).post('/api/upload/upload-monthly')).status).toBe(403);
    expect((await request(app).get('/api/upload/upload-stats')).status).toBe(403);
  });
});
