'use strict';
const { getPool, sql } = require('../database/db');
const { AdsScopeError } = require('../services/adsCanonicalScope');
const service = require('../services/sellerImportService');
const { templateCsv, SellerImportError } = require('../services/sellerImportCsv');
const noStore = res => res.set('Cache-Control', 'private, no-store');
const args = async req => ({ pool: await getPool(), sql, user: req.user, id: req.params.importId });
function failure(res, cause) {
  if (cause instanceof AdsScopeError) return res.status(cause.status).json({ success: false, code: cause.code, error: cause.message, ...(cause.data ? { data: cause.data } : {}) });
  if ([2601, 2627].includes(cause.number)) return res.status(409).json({ success: false, code: 'seller_identity_changed', error: 'A seller identity changed during confirmation. Refresh the saved import and review it before retrying.' });
  console.error('[seller onboarding failed]', cause.code || cause.name || 'unknown', cause.number || '');
  return res.status(503).json({ success: false, code: 'seller_import_unavailable', error: 'Seller imports are unavailable. Refresh the saved import status before retrying confirmation.' });
}
const handler = fn => async (req, res) => { noStore(res); try { return await fn(req, res); } catch (cause) { return failure(res, cause); } };
const stage = handler(async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.csv !== 'string' || Object.keys(body).some(key => !['fileName', 'csv'].includes(key))) throw new SellerImportError('invalid_import_payload', 'Supply a CSV file name and its contents for preview.');
  const data = await service.stageImport({ ...await args(req), fileName: body.fileName, csv: body.csv });
  return res.status(201).json({ success: true, data });
});
const get = handler(async (req, res) => res.json({ success: true, data: await service.getImport({ ...await args(req), page: req.query.page, limit: req.query.limit }) }));
const list = handler(async (req, res) => res.json({ success: true, data: await service.listImports({ ...await args(req), page: req.query.page, limit: req.query.limit }) }));
const confirm = handler(async (req, res) => {
  if (req.body && Object.keys(req.body).length) throw new SellerImportError('invalid_confirmation', 'Confirm the saved preview without sending replacement seller rows.');
  const result = await service.confirmImport(await args(req));
  return res.status(result.replayed ? 200 : 201).json({ success: true, data: result.data });
});
const cancel = handler(async (req, res) => res.json({ success: true, data: await service.cancelImport(await args(req)) }));
const template = handler(async (req, res) => {
  service.assertImportAccess(req.user);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="seller-import-template.csv"');
  return res.send(templateCsv());
});
const errors = handler(async (req, res) => {
  const report = await service.errorReport(await args(req));
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${report.fileName}"`);
  return res.send(report.csv);
});
module.exports = { stage, get, list, confirm, cancel, template, errors };
