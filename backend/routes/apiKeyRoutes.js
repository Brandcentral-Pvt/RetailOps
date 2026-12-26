const express = require('express');
const router = express.Router();
const apiKeyController = require('../controllers/apiKeyController');
const { authenticate: protect, requirePermission } = require('../middleware/auth');

router.use(protect);
router.use(requirePermission('apikeys_manage'));
router.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

router.get('/', apiKeyController.getKeys);
router.post('/', apiKeyController.createKey);
router.put('/:id', apiKeyController.updateKey);
router.delete('/:id', apiKeyController.deleteKey);
router.get('/:id/reveal', apiKeyController.revealKey);

module.exports = router;
