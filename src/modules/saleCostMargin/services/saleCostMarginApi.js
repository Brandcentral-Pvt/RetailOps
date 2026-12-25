// API client for /api/sale-cost-margin. The session lives in httpOnly cookies,
// so every request is sent with credentials and no Authorization header.
const API_BASE = import.meta.env?.VITE_API_URL || '/api';
const ROOT = `${API_BASE}/sale-cost-margin`;
const XLSX_MIME = 'spreadsheetml';

export class SaleCostApiError extends Error {
  constructor(message, { status, code, details, payload } = {}) {
    super(message);
    this.name = 'SaleCostApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.payload = payload;
  }
}

const toQuery = params => {
  const entries = Object.entries(params || {}).filter(([, value]) => value !== undefined && value !== null && value !== '');
  return entries.length ? `?${new URLSearchParams(entries).toString()}` : '';
};

async function request(path, { method = 'GET', query, body, form, signal, download = false } = {}) {
  const response = await fetch(`${ROOT}${path}${toQuery(query)}`, {
    method,
    credentials: 'include',
    cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: form || (body ? JSON.stringify(body) : undefined),
    signal,
  });

  const contentType = response.headers.get('content-type') || '';
  if (download && response.ok) {
    if (!contentType.includes(XLSX_MIME)) throw new SaleCostApiError('The server did not return an Excel file.', { status: 502 });
    return response.blob();
  }

  let payload = null;
  if (contentType.includes('application/json')) {
    try { payload = await response.json(); } catch { payload = null; }
  }
  if (!response.ok || !payload || payload.success === false) {
    const fallback = response.status === 403
      ? 'You do not have permission to do this.'
      : `Request failed (${response.status})`;
    throw new SaleCostApiError(payload?.message || fallback, {
      status: response.status, code: payload?.code, details: payload?.details, payload,
    });
  }
  return payload;
}

const fileForm = (file, fields = {}) => {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) if (value !== undefined && value !== null) form.append(key, value);
  form.append('file', file);
  return form;
};

const id = value => encodeURIComponent(value);

/** Save a downloaded blob under the given file name. */
export function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------- Master SKUs

export const listMasterSkus = (query, { signal } = {}) => request('/master-skus', { query, signal });
export const getMasterSkuMapping = (masterSkuId, { signal } = {}) => request(`/master-skus/${id(masterSkuId)}/mapping`, { signal });
export const listMasterSkuBrands = ({ signal } = {}) => request('/master-skus/brands', { signal });
export const listMasterSkuCategories = ({ signal } = {}) => request('/master-skus/categories', { signal });
export const createMasterSku = body => request('/master-skus', { method: 'POST', body });
export const updateMasterSku = (masterSkuId, body) => request(`/master-skus/${id(masterSkuId)}`, { method: 'PUT', body });
export const deleteMasterSku = masterSkuId => request(`/master-skus/${id(masterSkuId)}`, { method: 'DELETE' });
export const bulkImportMasterSkus = file => request('/master-skus/bulk', { method: 'POST', form: fileForm(file) });
export const exportMasterSkus = query => request('/master-skus/export', { query, download: true });

// --------------------------------------------------------------- Vendor codes

export const listVendorCodes = (query, { signal } = {}) => request('/vendor-codes', { query, signal });
export const getVendorCodesByType = ({ signal } = {}) => request('/vendor-codes/by-type', { signal });
export const createVendorCode = body => request('/vendor-codes', { method: 'POST', body });
export const updateVendorCode = (vendorCodeId, body) => request(`/vendor-codes/${id(vendorCodeId)}`, { method: 'PUT', body });
export const deleteVendorCode = vendorCodeId => request(`/vendor-codes/${id(vendorCodeId)}`, { method: 'DELETE' });
export const bulkImportVendorCodes = file => request('/vendor-codes/bulk', { method: 'POST', form: fileForm(file) });
export const exportVendorCodes = query => request('/vendor-codes/export', { query, download: true });

// ------------------------------------------------------------------ Sale cost

export const listSaleCostData = (query, { signal } = {}) => request('/sale-cost', { query, signal });
export const getSaleCostRecord = recordId => request(`/sale-cost/${id(recordId)}`);
export const updateSaleCostRecord = (recordId, body) => request(`/sale-cost/${id(recordId)}`, { method: 'PUT', body });
export const deleteSaleCostRecord = recordId => request(`/sale-cost/${id(recordId)}`, { method: 'DELETE' });
export const listSaleCostBatches = (query, { signal } = {}) => request('/sale-cost/batches', { query, signal });
export const exportSaleCostData = filters => request('/sale-cost/export', { method: 'POST', body: filters || {}, download: true });
export const previewSaleCostSheet = file => request('/upload/sale-cost/preview', { method: 'POST', form: fileForm(file) });
export const confirmSaleCostImport = batchId => request('/upload/sale-cost/confirm', { method: 'POST', body: { batchId, confirm: true } });

// ----------------------------------------------------------------- PO/DF cost

export const listPoDfCostData = (query, { signal } = {}) => request('/po-df-cost', { query, signal });
export const getPoDfCostRecord = recordId => request(`/po-df-cost/${id(recordId)}`);
export const getPoDfForAsin = asinCode => request(`/po-df-cost/asin/${id(asinCode)}`);
export const updatePoDfCostRecord = (recordId, body) => request(`/po-df-cost/${id(recordId)}`, { method: 'PUT', body });
export const deletePoDfCostRecord = recordId => request(`/po-df-cost/${id(recordId)}`, { method: 'DELETE' });
export const listPoDfBatches = (query, { signal } = {}) => request('/po-df-cost/batches', { query, signal });
export const exportPoDfCostData = filters => request('/po-df-cost/export', { method: 'POST', body: filters || {}, download: true });
export const previewPoDfCostSheet = (file, codeType = 'AUTO') => request('/upload/po-df-cost/preview', { method: 'POST', form: fileForm(file, { codeType }) });
export const confirmPoDfCostImport = batchId => request('/upload/po-df-cost/confirm', { method: 'POST', body: { batchId, confirm: true } });

// -------------------------------------------------------------------- Uploads

export const getUploadBatch = batchId => request(`/upload/batches/${id(batchId)}`);
/** Discard a preview that was not confirmed. */
export const cancelUploadPreview = batchId => request(`/upload/batches/${id(batchId)}`, { method: 'DELETE' });

// ------------------------------------------------------------------ Analytics

export const getMarginAnalysis = (query, { signal } = {}) => request('/analytics/margin-analysis', { query, signal });
export const getMasterSkuProfitability = (query, { signal } = {}) => request('/analytics/master-sku-profitability', { query, signal });
export const getPoDfComparison = (query, { signal } = {}) => request('/analytics/po-df-comparison', { query, signal });
export const getPoDfAnalytics = (query, { signal } = {}) => request('/analytics/po-df', { query, signal });
export const getAsinsWithBothPoAndDf = ({ signal } = {}) => request('/analytics/asins-with-both-po-df', { signal });
export const getCompleteMappedView = (query, { signal } = {}) => request('/mapped/complete-view', { query, signal });
export const exportCompleteMappedView = body => request('/mapped/complete-view/export', { method: 'POST', body: body || {}, download: true });

export const listSellerCodes = ({ signal } = {}) => request('/seller-codes', { signal });
export const listSellersWithCodes = ({ signal } = {}) => request('/sellers', { signal });

// ---------------------------------------------------------------- Margin rules

export const listMarginRules = (query, { signal } = {}) => request('/margins', { query, signal });
export const getMarginRule = (ruleId, { signal } = {}) => request(`/margins/${id(ruleId)}`, { signal });
export const saveMarginStage = body => request('/margins/stage', { method: 'POST', body });
export const saveMarginTpRule = body => request('/margins/tp', { method: 'POST', body });
export const submitMarginRule = (ruleId, body = {}) => request(`/margins/${id(ruleId)}/submit`, { method: 'POST', body });
export const deleteMarginRule = ruleId => request(`/margins/${id(ruleId)}`, { method: 'DELETE' });
export const downloadMarginTemplate = () => request('/margins/template', { download: true });
export const bulkImportMarginRules = file => request('/margins/bulk', { method: 'POST', form: fileForm(file) });

// ------------------------------------------------------------------ Tax slabs

export const listTaxSlabs = (query, { signal } = {}) => request('/tax-slabs', { query, signal });
export const getTaxSlab = (slabId, { signal } = {}) => request(`/tax-slabs/${id(slabId)}`, { signal });
export const createTaxSlab = body => request('/tax-slabs', { method: 'POST', body });
export const updateTaxSlab = (slabId, body) => request(`/tax-slabs/${id(slabId)}`, { method: 'PUT', body });
export const deleteTaxSlab = slabId => request(`/tax-slabs/${id(slabId)}`, { method: 'DELETE' });
