'use strict';

const express = require('express');
const request = require('supertest');
const fs = require('fs');
const path = require('path');

let mockUser;
const mockQuery = jest.fn();
const mockInputs = [];
const mockTxQueries = [];
const mockBegin = jest.fn().mockResolvedValue();
const mockCommit = jest.fn().mockResolvedValue();
const mockRollback = jest.fn().mockResolvedValue();
const mockEmailSend = jest.fn().mockResolvedValue({ messageId: 'msg-1' });
const mockBlacklistUser = jest.fn().mockResolvedValue();

function makeRequest(logInputs) {
  const req = {
    input(name, _type, val) {
      logInputs.push({ name, val });
      return req;
    },
    query: (...args) => mockQuery(...args),
  };
  return req;
}

const mockPool = {
  request() {
    const entry = { inputs: [] };
    mockInputs.push(entry);
    return makeRequest(entry.inputs);
  },
};

class MockTransaction {
  async begin() { return mockBegin(); }
  async commit() { return mockCommit(); }
  async rollback() { return mockRollback(); }
  request() {
    return {
      input() { return this; },
      query(sqlText) {
        mockTxQueries.push(sqlText);
        return mockQuery(sqlText);
      },
    };
  }
}

jest.mock('../../database/db', () => ({
  sql: {
    VarChar: 'VarChar',
    NVarChar: 'NVarChar',
    Int: 'Int',
    Bit: 'Bit',
    BigInt: 'BigInt',
    Transaction: MockTransaction,
  },
  getPool: async () => mockPool,
  generateId: () => 'gen-b2-id',
}));
jest.mock('../../services/emailService', () => ({ send: mockEmailSend }));
jest.mock('../../services/tokenBlacklistService', () => ({ blacklistUser: mockBlacklistUser }));
jest.mock('../../services/socketService', () => ({ getIo: () => ({ emit: jest.fn() }) }));
jest.mock('../../services/SystemLogService', () => ({ log: jest.fn().mockResolvedValue({}) }));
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

const app = express();
app.use(express.json());
app.use('/api/roles', require('../../routes/roleRoutes'));
app.use('/api/files', require('../../routes/fileRoutes'));
app.use('/api/users', require('../../routes/userRoutes'));

beforeEach(() => {
  jest.clearAllMocks();
  mockInputs.length = 0;
  mockTxQueries.length = 0;
  mockUser = { Id: 'actor-1', FirstName: 'Admin', LastName: 'User', permissions: ['*'] };
  mockQuery.mockResolvedValue({ recordset: [], rowsAffected: [1] });
});

describe('roleController Batch 2 fixes', () => {
  test('getRoles binds search/isActive on count query, clamps bounds, and returns camelCase enrichedRoles', async () => {
    mockQuery
      .mockResolvedValueOnce({
        recordset: [{
          Id: 'r-custom', Name: 'qa_role', DisplayName: 'QA Role', Description: 'QA',
          Level: 20, Color: '#123456', IsSystem: 0, IsActive: 1,
        }],
      })
      .mockResolvedValueOnce({ recordset: [{ Total: 1 }] })
      .mockResolvedValueOnce({
        recordset: [{
          Id: 'p1', RoleId: 'r-custom', Name: 'roles_view', DisplayName: 'View Roles',
          Description: 'desc', Category: 'Roles', Action: 'view',
        }],
      })
      .mockResolvedValueOnce({
        recordset: [{ RoleId: 'r-custom', UserCount: 4, ActiveUserCount: 3 }],
      });

    const res = await request(app).get('/api/roles?search=qa&isActive=true&page=-3&limit=999');
    expect(res.status).toBe(200);
    expect(res.body.data.pagination).toMatchObject({ page: 1, limit: 200, total: 1 });
    expect(res.body.data.roles[0]).toMatchObject({
      id: 'r-custom',
      _id: 'r-custom',
      name: 'qa_role',
      displayName: 'QA Role',
      isSystem: false,
      isActive: true,
      userCount: 4,
      activeUserCount: 3,
    });
    expect(res.body.data.roles[0].permissions[0].name).toBe('roles_view');
    const countInputs = mockInputs[1].inputs.map(i => i.name);
    expect(countInputs).toContain('search');
    expect(countInputs).toContain('isActive');
  });

  test('getRoles handles empty role result without issuing IN () query', async () => {
    mockQuery
      .mockResolvedValueOnce({ recordset: [] })
      .mockResolvedValueOnce({ recordset: [{ Total: 0 }] });

    const res = await request(app).get('/api/roles');
    expect(res.status).toBe(200);
    expect(res.body.data.roles).toEqual([]);
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  test('updateRole refuses deactivating system roles and refuses stripping wildcard from admin', async () => {
    mockQuery.mockResolvedValueOnce({
      recordset: [{ Id: 'r-admin', Name: 'admin', IsSystem: 1, IsActive: 1 }],
    });
    const deactivateRes = await request(app).put('/api/roles/r-admin').send({ isActive: false });
    expect(deactivateRes.status).toBe(400);
    expect(deactivateRes.body.message).toMatch(/system/i);

    mockQuery
      .mockResolvedValueOnce({ recordset: [{ Id: 'r-admin', Name: 'admin', IsSystem: 1, IsActive: 1 }] })
      .mockResolvedValueOnce({ recordset: [] })
      .mockResolvedValueOnce({ recordset: [{ Id: 'perm-star' }] });
    const stripRes = await request(app).put('/api/roles/r-admin').send({ permissions: ['other-perm'] });
    expect(stripRes.status).toBe(400);
    expect(stripRes.body.message).toMatch(/wildcard/i);
    expect(mockRollback).toHaveBeenCalled();
  });

  test('deleteRole returns 409 when users hold the role', async () => {
    mockQuery
      .mockResolvedValueOnce({ recordset: [{ IsSystem: 0 }] })
      .mockResolvedValueOnce({ recordset: [{ cnt: 2 }] });

    const res = await request(app).delete('/api/roles/r-used');
    expect(res.status).toBe(409);
  });
});

describe('fileController Batch 2 fixes', () => {
  test('listFiles returns camelCase items with authenticated download url and BIGINT storage sum', async () => {
    mockQuery
      .mockResolvedValueOnce({
        recordset: [{
          Id: 'f1', FileName: 'stored.txt', OriginalName: 'report.txt',
          MimeType: 'text/plain', FileSize: 2048, UploadedBy: 'actor-1',
          Folder: '', Starred: 1, Trashed: 0, CreatedAt: new Date(),
        }],
      })
      .mockResolvedValueOnce({ recordset: [{ usedBytes: 2048 }] });

    const res = await request(app).get('/api/files');
    expect(res.status).toBe(200);
    expect(res.body.files[0]).toMatchObject({
      id: 'f1',
      _id: 'f1',
      originalName: 'report.txt',
      url: '/api/files/f1/download',
      starred: true,
    });
    expect(mockQuery.mock.calls[1][0]).toMatch(/CAST\(FileSize AS BIGINT\)/);
  });

  test('toggleStar, trashFile, and renameFile scope SELECT by UploadedBy', async () => {
    mockQuery.mockResolvedValue({ recordset: [] });
    expect((await request(app).patch('/api/files/f-other/star')).status).toBe(404);
    expect((await request(app).patch('/api/files/f-other/trash')).status).toBe(404);
    expect((await request(app).patch('/api/files/f-other/rename').send({ name: 'x.txt' })).status).toBe(404);
    for (const call of mockQuery.mock.calls) {
      expect(call[0]).toMatch(/SELECT[\s\S]*WHERE Id = @id AND UploadedBy = @userId/);
    }
  });

  test('downloadFile blocks traversal outside FILES_ROOT and serves valid file with nosniff', async () => {
    mockQuery.mockResolvedValueOnce({
      recordset: [{ Id: 'f-evil', OriginalName: 'env', FilePath: '../.env' }],
    });
    const travRes = await request(app).get('/api/files/f-evil/download');
    expect(travRes.status).toBe(403);

    const filesDir = path.resolve(__dirname, '..', '..', 'uploads', 'files', 'b2-test-tmp');
    const tmpFile = path.join(filesDir, 'hello.txt');
    fs.mkdirSync(filesDir, { recursive: true });
    fs.writeFileSync(tmpFile, 'hello batch2');
    try {
      mockQuery.mockResolvedValueOnce({
        recordset: [{ Id: 'f-ok', OriginalName: 'hello.txt', FilePath: 'uploads/files/b2-test-tmp/hello.txt' }],
      });
      const okRes = await request(app).get('/api/files/f-ok/download');
      expect(okRes.status).toBe(200);
      expect(okRes.headers['x-content-type-options']).toBe('nosniff');
      expect(okRes.headers['cache-control']).toBe('private, no-store');
      expect(okRes.text).toBe('hello batch2');
    } finally {
      fs.rmSync(filesDir, { recursive: true, force: true });
    }
  });
});

describe('userController Batch 2 fixes', () => {
  test('createUser blocks non-wildcard actor from assigning admin or wildcard extraPermissions', async () => {
    mockUser = { Id: 'mgr-1', permissions: ['users_manage'] };

    const wildRes = await request(app).post('/api/users').send({
      email: 'new@example.com', firstName: 'Jane', lastName: 'Doe',
      roleId: 'r-staff', extraPermissions: ['*'],
    });
    expect(wildRes.status).toBe(403);

    mockQuery.mockResolvedValueOnce({ recordset: [{ Name: 'admin' }] });
    const adminRes = await request(app).post('/api/users').send({
      email: 'new@example.com', firstName: 'Jane', lastName: 'Doe',
      roleId: 'r-admin',
    });
    expect(adminRes.status).toBe(403);
  });

  test('createUser without password generates temporaryPassword with no-store header', async () => {
    mockQuery
      .mockResolvedValueOnce({ recordset: [] })
      .mockResolvedValueOnce({ recordset: [{ Id: 'r-staff' }] })
      .mockResolvedValue({});

    const res = await request(app).post('/api/users').send({
      email: 'temp@example.com', firstName: 'Alex', lastName: 'Smith', roleId: 'r-staff',
    });
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(typeof res.body.data.temporaryPassword).toBe('string');
    expect(res.body.data.temporaryPassword.length).toBeGreaterThanOrEqual(12);
    expect(mockCommit).toHaveBeenCalled();
  });

  test('updateUser blocks self-deactivation', async () => {
    const res = await request(app).put('/api/users/actor-1').send({ isActive: false });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/own account/i);
  });

  test('deleteUser executes inside transaction using BrandManagerId', async () => {
    mockQuery
      .mockResolvedValueOnce({ recordset: [{ Id: 'victim-1' }] })
      .mockResolvedValue({});

    const res = await request(app).delete('/api/users/victim-1');
    expect(res.status).toBe(200);
    expect(mockBegin).toHaveBeenCalled();
    expect(mockCommit).toHaveBeenCalled();
    expect(mockTxQueries.some(q => q.includes('UserBrandManagers') && q.includes('BrandManagerId'))).toBe(true);
  });

  test('PUT /api/users/:id/reset-password accepts newPassword without currentPassword', async () => {
    mockQuery.mockResolvedValueOnce({ recordset: [], rowsAffected: [1] });
    const res = await request(app).put('/api/users/u-2/reset-password').send({ newPassword: 'StrongPassword123!' });
    expect(res.status).toBe(200);
    expect(mockBlacklistUser).toHaveBeenCalledWith('u-2');
  });

  test('sendEmailToUser rejects unknown external recipient and escapes HTML for non-wildcard actor', async () => {
    mockQuery.mockResolvedValueOnce({ recordset: [] });
    const relayRes = await request(app).post('/api/users/send-email').send({
      to: 'outside@attacker.example', subject: 'hi', message: 'test',
    });
    expect(relayRes.status).toBe(404);

    mockUser = { Id: 'mgr-1', permissions: ['users_manage'] };
    mockQuery.mockResolvedValueOnce({
      recordset: [{ Email: 'real@example.com', FirstName: '<b>Bob</b>', LastName: 'User' }],
    });
    const sendRes = await request(app).post('/api/users/send-email').send({
      userId: 'u-real', subject: 'Notice', message: '<script>alert(1)</script>',
      html: '<img src=x onerror=alert(1)>',
    });
    expect(sendRes.status).toBe(200);
    const sentHtml = mockEmailSend.mock.calls[0][0].html;
    expect(sentHtml).not.toContain('<script>');
    expect(sentHtml).not.toContain('<img');
    expect(sentHtml).toContain('&lt;script&gt;');
  });

  test('sendCredentials reads req.params.id', async () => {
    mockQuery.mockResolvedValueOnce({
      recordset: [{ Id: 'u-cred', Email: 'cred@example.com', FirstName: 'Sam', LastName: 'Lee' }],
    });
    const res = await request(app).post('/api/users/u-cred/send-credentials').send({ password: 'TempPassword123!' });
    expect(res.status).toBe(200);
    expect(mockEmailSend).toHaveBeenCalledWith(expect.objectContaining({ to: 'cred@example.com' }));
  });
});
