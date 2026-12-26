const express = require('express');
const router = express.Router();
const systemSettingController = require('../controllers/systemSettingController');
const { auth, requirePermission } = require('../middleware/auth');

const noStore = (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
};

// Non-secret schedule times/flags used by ScheduledRunsPage.
router.get('/schedule-config', auth, systemSettingController.getScheduleConfig);

router.get('/backup-monitor', auth, requirePermission('settings_manage'), noStore, async (_req, res) => {
  try {
    res.json({ success: true, data: await require('../services/backupMonitor').readBackupMonitor() });
  } catch {
    res.status(503).json({ success: false, error: 'Backup monitoring data is unavailable.' });
  }
});

// Reading/writing full settings (including SMTP credentials) requires settings_manage.
router.get('/', auth, requirePermission('settings_manage'), noStore, systemSettingController.getSettings);
router.get('/:key', auth, requirePermission('settings_manage'), noStore, systemSettingController.getSettingByKey);

router.post('/update', auth, requirePermission('settings_manage'), systemSettingController.updateSettings);
router.post('/test-email', auth, requirePermission('settings_manage'), systemSettingController.testEmail);

module.exports = router;
