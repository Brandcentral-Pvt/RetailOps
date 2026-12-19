const API_BASE = import.meta.env?.VITE_API_URL || '/api';

const authHeaders = () => {
  const token = localStorage.getItem('authToken');
  return token ? { Authorization: `Bearer ${token}` } : {};
};

async function call(path, { method = 'GET', body, signal, readTimeoutMs } = {}) {
  const request = async scopedSignal => {
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      cache: 'no-store',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...authHeaders() },
      ...(body ? { body: JSON.stringify(body) } : {}),
      ...(scopedSignal ? { signal: scopedSignal } : {}),
    });
    let payload;
    try { payload = await res.json(); } catch (err) { if (scopedSignal?.aborted) throw scopedSignal.reason || err; payload = null; }
    return { res, payload };
  };
  return method === 'GET' && readTimeoutMs ? withReadDeadline(request, { signal, timeoutMs: readTimeoutMs }) : request(signal);
}

async function callForm(path, formData, { signal } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    cache: 'no-store',
    headers: authHeaders(),
    body: formData,
    ...(signal ? { signal } : {}),
  });
  let payload;
  try { payload = await res.json(); } catch { payload = null; }
  return { res, payload };
}

async function callDownload(path, { signal } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'GET',
    cache: 'no-store',
    headers: authHeaders(),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    const payload = await res.json().catch(() => ({}));
    const error = new Error(payload?.error || `Download failed (${res.status})`);
    error.status = res.status;
    error.code = payload?.code;
    error.payload = payload;
    throw error;
  }
  if ((res.headers?.get('content-type') || '').includes('text/html')) {
    const error = new Error('Unexpected HTML download response.');
    error.status = 502;
    error.code = 'SALE_COST_INVALID_RESPONSE';
    throw error;
  }
  return res.blob();
}

function uploadWithProgress(path, form, { signal, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', API_BASE + path);
    for (const [key, value] of Object.entries(authHeaders())) xhr.setRequestHeader(key, value);
    xhr.timeout = 180000;
    const abort = () => xhr.abort();
    const done = () => signal?.removeEventListener('abort', abort);
    const fail = (message, status) => { done(); const e = Error(message); if (status) e.status = status; reject(e); };
    if (signal?.aborted) { fail('Upload cancelled.'); return; }
    signal?.addEventListener('abort', abort, { once: true });
    xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress?.(Math.min(100, Math.floor(e.loaded * 100 / e.total))); };
    xhr.onload = () => {
      done();
      let payload;
      try { payload = JSON.parse(xhr.responseText); } catch { payload = null; }
      try { resolve({ res: { ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status }, payload }); } catch (e) { reject(e); }
    };
    xhr.onerror = () => fail('Upload result not confirmed. Retry the same file.');
    xhr.ontimeout = () => fail('Upload result not confirmed. Retry the same file.', 408);
    xhr.onabort = () => fail('Upload cancelled.');
    try { xhr.send(form); } catch (e) { done(); reject(e); }
  });
}

const query = params => new URLSearchParams(Object.entries(params || {}).filter(([, value]) => value !== undefined && value !== null && value !== '')).toString();
const withQuery = (path, params) => { const q = query(params); return q ? `${path}?${q}` : path; };

function withReadDeadline(request, { signal, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error('Read timeout');
      err.name = 'TimeoutError';
      reject(err);
    }, timeoutMs);
    const abort = () => { clearTimeout(timer); reject(signal?.reason || new Error('Aborted')); };
    signal?.addEventListener('abort', abort, { once: true });
    request(signal).then(r => { clearTimeout(timer); resolve(r); }).catch(e => { clearTimeout(timer); reject(e); });
  });
}

// ==================== Master SKU API ====================

export async function listMasterSkus(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/master-skus', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch Master SKUs');
  return payload;
}

export async function getMasterSku(id, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/master-skus/${encodeURIComponent(id)}`, { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch Master SKU');
  return payload;
}

export async function createMasterSku(data, { signal } = {}) {
  const { res, payload } = await call('/sale-cost-margin/master-skus', { method: 'POST', body: data, signal });
  if (!res.ok) throw new Error(payload?.error || 'Failed to create Master SKU');
  return payload;
}

export async function updateMasterSku(id, data, { signal } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/master-skus/${encodeURIComponent(id)}`, { method: 'PUT', body: data, signal });
  if (!res.ok) throw new Error(payload?.error || 'Failed to update Master SKU');
  return payload;
}

export async function deleteMasterSku(id, { signal } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/master-skus/${encodeURIComponent(id)}`, { method: 'DELETE', signal });
  if (!res.ok) throw new Error(payload?.error || 'Failed to delete Master SKU');
  return payload;
}

export async function bulkUpsertMasterSkus(data, { signal } = {}) {
  const { res, payload } = await call('/sale-cost-margin/master-skus/bulk', { method: 'POST', body: data, signal });
  if (!res.ok) throw new Error(payload?.error || 'Failed to bulk upsert Master SKUs');
  return payload;
}

// ==================== Vendor Codes API ====================

export async function listVendorCodes(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/vendor-codes', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch Vendor Codes');
  return payload;
}

export async function getVendorCode(id, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/vendor-codes/${encodeURIComponent(id)}`, { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch Vendor Code');
  return payload;
}

export async function createVendorCode(data, { signal } = {}) {
  const { res, payload } = await call('/sale-cost-margin/vendor-codes', { method: 'POST', body: data, signal });
  if (!res.ok) throw new Error(payload?.error || 'Failed to create Vendor Code');
  return payload;
}

export async function updateVendorCode(id, data, { signal } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/vendor-codes/${encodeURIComponent(id)}`, { method: 'PUT', body: data, signal });
  if (!res.ok) throw new Error(payload?.error || 'Failed to update Vendor Code');
  return payload;
}

export async function deleteVendorCode(id, { signal } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/vendor-codes/${encodeURIComponent(id)}`, { method: 'DELETE', signal });
  if (!res.ok) throw new Error(payload?.error || 'Failed to delete Vendor Code');
  return payload;
}

export async function bulkImportVendorCodes(data, { signal } = {}) {
  const { res, payload } = await call('/sale-cost-margin/vendor-codes/bulk', { method: 'POST', body: data, signal });
  if (!res.ok) throw new Error(payload?.error || 'Failed to bulk import Vendor Codes');
  return payload;
}

export async function getVendorCodesByType(codeType, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/vendor-codes/type/${encodeURIComponent(codeType)}`, { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch Vendor Codes by type');
  return payload;
}

// ==================== Sale Cost Data API ====================

export async function listSaleCostData(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/sale-cost', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch Sale Cost Data');
  return payload;
}

export async function getSaleCostData(id, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/sale-cost/${encodeURIComponent(id)}`, { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch Sale Cost Data');
  return payload;
}

export async function deleteSaleCostData(id, { signal } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/sale-cost/${encodeURIComponent(id)}`, { method: 'DELETE', signal });
  if (!res.ok) throw new Error(payload?.error || 'Failed to delete Sale Cost Data');
  return payload;
}

export async function previewSaleCostSheet(file, { signal, onProgress } = {}) {
  const form = new FormData();
  form.append('file', file);
  const { res, payload } = await callForm('/sale-cost-margin/sale-cost/preview', form, { signal, onProgress });
  if (!res.ok) throw new Error(payload?.error || 'Failed to preview Sale Cost Sheet');
  return payload;
}

export async function importSaleCostSheet(file, batchId, { signal, onProgress } = {}) {
  const form = new FormData();
  form.append('file', file);
  form.append('batchId', batchId);
  const { res, payload } = await callForm('/sale-cost-margin/sale-cost/import', form, { signal, onProgress });
  if (!res.ok) throw new Error(payload?.error || 'Failed to import Sale Cost Sheet');
  return payload;
}

export async function getSaleCostUploadBatches(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/sale-cost/batches', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch upload batches');
  return payload;
}

export async function getMarginAnalysis(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/sale-cost/analysis/margin', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch margin analysis');
  return payload;
}

export async function getMasterSkuProfitability(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/sale-cost/analysis/master-sku-profitability', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch Master SKU profitability');
  return payload;
}

// ==================== PO/DF Cost Data API ====================

export async function listPoDfCostData(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/po-df-cost', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch PO/DF Cost Data');
  return payload;
}

export async function getPoDfCostData(id, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/po-df-cost/${encodeURIComponent(id)}`, { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch PO/DF Cost Data');
  return payload;
}

export async function deletePoDfCostData(id, { signal } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/po-df-cost/${encodeURIComponent(id)}`, { method: 'DELETE', signal });
  if (!res.ok) throw new Error(payload?.error || 'Failed to delete PO/DF Cost Data');
  return payload;
}

export async function previewPoDfCostSheet(file, { signal, onProgress } = {}) {
  const form = new FormData();
  form.append('file', file);
  const { res, payload } = await callForm('/sale-cost-margin/po-df-cost/preview', form, { signal, onProgress });
  if (!res.ok) throw new Error(payload?.error || 'Failed to preview PO/DF Cost Sheet');
  return payload;
}

export async function importPoDfCostSheet(file, batchId, { signal, onProgress } = {}) {
  const form = new FormData();
  form.append('file', file);
  form.append('batchId', batchId);
  const { res, payload } = await callForm('/sale-cost-margin/po-df-cost/import', form, { signal, onProgress });
  if (!res.ok) throw new Error(payload?.error || 'Failed to import PO/DF Cost Sheet');
  return payload;
}

export async function getPoDfUploadBatches(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/po-df-cost/batches', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch PO/DF upload batches');
  return payload;
}

export async function getPoDfForAsin(asinCode, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/po-df-cost/asin/${encodeURIComponent(asinCode)}`, { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch PO/DF for ASIN');
  return payload;
}

export async function getPoDfComparison(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/po-df-cost/analysis/comparison', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(payload?.error || 'Failed to fetch PO/DF comparison');
  return payload;
}

// ==================== Export API ====================

export async function exportSaleCostData(params = {}, { signal } = {}) {
  return callDownload(withQuery('/sale-cost-margin/sale-cost/export', params), { signal });
}

export async function exportPoDfCostData(params = {}, { signal } = {}) {
  return callDownload(withQuery('/sale-cost-margin/po-df-cost/export', params), { signal });
}

export async function exportMasterSkus(params = {}, { signal } = {}) {
  return callDownload(withQuery('/sale-cost-margin/master-skus/export', params), { signal });
}

export async function exportVendorCodes(params = {}, { signal } = {}) {
  return callDownload(withQuery('/sale-cost-margin/vendor-codes/export', params), { signal });
}