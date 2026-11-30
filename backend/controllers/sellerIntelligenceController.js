'use strict';

const { sql, getPool } = require('../database/db');
const { AdsScopeError } = require('../services/adsCanonicalScope');
const { getSellerIntelligence } = require('../services/sellerIntelligenceService');

exports.get = async (req, res) => {
  res.set?.('Cache-Control', 'private, no-store');
  const controller = new AbortController();
  const abort = () => controller.abort();
  const close = () => { if (!res.writableEnded) abort(); };
  req.once?.('aborted', abort);
  res.once?.('close', close);
  if (req.aborted || res.destroyed) abort();
  try {
    const data = await getSellerIntelligence({ pool: await getPool(), sql, user: req.user, id: req.params.id, query: req.query, signal: controller.signal });
    if (!controller.signal.aborted && !res.destroyed) res.json({ success: true, data });
  } catch (error) {
    if (controller.signal.aborted || res.destroyed || res.headersSent) return;
    const status = error instanceof AdsScopeError ? error.status : error.code === 'ETIMEOUT' ? 504 : 500;
    if (status === 429) res.set?.('Retry-After', '5');
    res.status(status).json({ success: false, code: error instanceof AdsScopeError ? error.code : 'seller_intelligence_unavailable', error: error instanceof AdsScopeError ? error.message : status === 504 ? 'Seller intelligence timed out. Retry the snapshot.' : 'Seller intelligence is temporarily unavailable.' });
  } finally {
    req.off?.('aborted', abort);
    res.off?.('close', close);
  }
};
