const express = require('express');
const router = express.Router();
const webhookController = require('../controllers/webhookController');
const { authenticate, requirePermission } = require('../middleware/auth');

router.use(authenticate);
router.use(requirePermission('rules_manage'));
router.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

router.get('/events', webhookController.getEventTypes);
router.get('/logs', webhookController.getWebhookLogs);
router.get('/', webhookController.getWebhooks);
router.post('/', webhookController.createWebhook);
router.post('/:id/test', webhookController.testWebhookById);
router.put('/:id', webhookController.updateWebhook);
router.delete('/:id', webhookController.deleteWebhook);

module.exports = router;
