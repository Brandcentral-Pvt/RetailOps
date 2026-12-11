const mockRequirePermission = jest.fn(capability => (req, res, next) =>
  req.headers['x-fixture-permission'] === capability ? next() : res.sendStatus(403));

jest.mock('../../middleware/auth', () => ({
  auth: (req, res, next) => req.headers['x-fixture-session'] ? next() : res.sendStatus(401),
  requirePermission: mockRequirePermission,
}));
jest.mock('../../controllers/systemSettingController', () => ({
  getSettings: jest.fn(),
  getScheduleConfig: jest.fn(),
  getSettingByKey: jest.fn(),
  updateSettings: jest.fn(),
  testEmail: jest.fn(),
}));

jest.mock('../../services/backupMonitor', () => ({readBackupMonitor:jest.fn()}));
const router = require('../../routes/systemSettingRoutes');

test('backup monitoring and both settings writes require settings_manage', () => {
  expect(mockRequirePermission).toHaveBeenCalledTimes(3);
  expect(mockRequirePermission).toHaveBeenNthCalledWith(1, 'settings_manage');
  expect(mockRequirePermission).toHaveBeenNthCalledWith(2, 'settings_manage');
  expect(mockRequirePermission).toHaveBeenNthCalledWith(3, 'settings_manage');
});

test('only an authenticated settings manager reaches the read-only backup monitor', async () => {
  const express = require('express');
  const probe = require('../../services/backupMonitor').readBackupMonitor;
  probe.mockResolvedValueOnce({counts:{attempts:3}}).mockRejectedValueOnce(new Error('server-only detail'));
  const app = express(); app.use('/api/settings',router);
  const server = await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const url = `http://127.0.0.1:${server.address().port}/api/settings/backup-monitor`;
  try {
    expect((await fetch(url)).status).toBe(401);
    const headers = {'x-fixture-session':'yes'};
    expect((await fetch(url,{headers})).status).toBe(403);
    expect(probe).not.toHaveBeenCalled();
    headers['x-fixture-permission']='settings_manage';
    const ok = await fetch(url,{headers}); expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toContain('no-store');expect((await ok.json()).data.counts.attempts).toBe(3);
    const unavailable = await fetch(url,{headers});expect(unavailable.status).toBe(503);
    expect(await unavailable.text()).not.toContain('server-only detail');
  } finally { await new Promise(resolve=>server.close(resolve)); }
});
