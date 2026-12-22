'use strict';
const router = require('express').Router();
const { authenticate, requirePermission } = require('../middleware/auth');
const { createLimiter } = require('../middleware/rateLimiter');
const { browse, topSellers } = require('../services/amazonCategoryRankings');
const { CatalogError } = require('../services/amazonCategoryCommon');
const { offerDetails } = require('../services/amazonCategoryOffers');

router.use(authenticate, requirePermission('asinmanager_view'));
function serve(load) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try { return res.json(await load(req.query)); }
    catch (err) {
      const known = err instanceof CatalogError;
      return res.status(known ? err.status : 502).json({ message: known ? err.message : 'Amazon catalog data is unavailable. Please retry.' });
    }
  };
}
router.get('/browse-nodes', createLimiter('STRICT'), serve(browse));
router.get('/top-sellers', createLimiter('BULK'), serve(topSellers));
router.get('/offer-details', createLimiter('STRICT'), serve(offerDetails));
module.exports = router;
