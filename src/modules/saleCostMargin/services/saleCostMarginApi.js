const API_BASE = import.meta.env?.VITE_API_URL || '/api';

const errorMessage = (payload, fallback) => payload?.message || payload?.error || fallback;

function withReadDeadline(request, { signal, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const err = new Error('Request timed out');
      err.name = 'TimeoutError';
      controller.abort(err);
      reject(err);
    }, timeoutMs);
    const abort = () => {
      clearTimeout(timer);
      controller.abort(signal?.reason);
      reject(signal?.reason || new Error('Aborted'));
    };
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
    request(controller.signal)
      .then(result => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        resolve(result);
      })
      .catch(err => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        reject(err);
      });
  });
}

async function call(path, { method = 'GET', body, signal, readTimeoutMs } = {}) {
  const request = async scopedSignal => {
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      cache: 'no-store',
      credentials: 'include',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      ...(body ? { body: JSON.stringify(body) } : {}),
      ...(scopedSignal ? { signal: scopedSignal } : {}),
    });
    let payload;
    try {
      payload = await res.json();
    } catch (err) {
      if (scopedSignal?.aborted) throw scopedSignal.reason || err;
      payload = null;
    }
    return { res, payload };
  };
  return method === 'GET' && readTimeoutMs
    ? withReadDeadline(request, { signal, timeoutMs: readTimeoutMs })
    : request(signal);
}

async function callDownload(path, { signal } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'GET',
    cache: 'no-store',
    credentials: 'include',
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    const payload = await res.json().catch(() => ({}));
    const error = new Error(errorMessage(payload, `Download failed (${res.status})`));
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
    xhr.withCredentials = true;
    xhr.timeout = 180000;
    const abort = () => xhr.abort();
    const done = () => signal?.removeEventListener('abort', abort);
    const fail = (message, status) => {
      done();
      const e = new Error(message);
      if (status) e.status = status;
      reject(e);
    };
    if (signal?.aborted) {
      fail('Upload cancelled.');
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
    xhr.upload.onprogress = e => {
      if (e.lengthComputable) {
        onProgress?.(Math.min(100, Math.floor((e.loaded * 100) / e.total)));
      }
    };
    xhr.onload = () => {
      done();
      let payload;
      try {
        payload = JSON.parse(xhr.responseText);
      } catch {
        payload = null;
      }
      resolve({ res: { ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status }, payload });
    };
    xhr.onerror = () => fail('Upload result not confirmed. Retry the same file.');
    xhr.ontimeout = () => fail('Upload timed out. Retry the same file.', 408);
    xhr.onabort = () => fail('Upload cancelled.');
    try {
      xhr.send(form);
    } catch (e) {
      done();
      reject(e);
    }
  });
}

const query = params =>
  new URLSearchParams(
    Object.entries(params || {}).filter(([, value]) => value !== undefined && value !== null && value !== '')
  ).toString();

const withQuery = (path, params) => {
  const q = query(params);
  return q ? `${path}?${q}` : path;
};

// ==================== Master SKU API ====================

export async function listMasterSkus(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/master-skus', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch Master SKUs'));
  return payload;
}

export async function getMasterSku(id, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/master-skus/${encodeURIComponent(id)}`, { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch Master SKU'));
  return payload;
}

export async function getMasterSkuBrands({ signal, readTimeoutMs } = {}) {
  const { res, payload } = await call('/sale-cost-margin/master-skus/brands', { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch brands'));
  return payload;
}

export async function getMasterSkuCategories({ signal, readTimeoutMs } = {}) {
  const { res, payload } = await call('/sale-cost-margin/master-skus/categories', { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch categories'));
  return payload;
}

export async function createMasterSku(data, { signal } = {}) {
  const { res, payload } = await call('/sale-cost-margin/master-skus', { method: 'POST', body: data, signal });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to create Master SKU'));
  return payload;
}

export async function updateMasterSku(id, data, { signal } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/master-skus/${encodeURIComponent(id)}`, { method: 'PUT', body: data, signal });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to update Master SKU'));
  return payload;
}

export async function deleteMasterSku(id, { signal } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/master-skus/${encodeURIComponent(id)}`, { method: 'DELETE', signal });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to delete Master SKU'));
  return payload;
}

export async function bulkUpsertMasterSkus(file, { signal, onProgress } = {}) {
  const form = new FormData();
  form.append('file', file);
  const { res, payload } = await uploadWithProgress('/sale-cost-margin/master-skus/bulk', form, { signal, onProgress });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to bulk import Master SKUs'));
  return payload;
}

// ==================== Vendor Codes API ====================

export async function listVendorCodes(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/vendor-codes', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch Vendor Codes'));
  return payload;
}

export async function getVendorCode(id, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/vendor-codes/${encodeURIComponent(id)}`, { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch Vendor Code'));
  return payload;
}

export async function createVendorCode(data, { signal } = {}) {
  const { res, payload } = await call('/sale-cost-margin/vendor-codes', { method: 'POST', body: data, signal });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to create Vendor Code'));
  return payload;
}

export async function updateVendorCode(id, data, { signal } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/vendor-codes/${encodeURIComponent(id)}`, { method: 'PUT', body: data, signal });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to update Vendor Code'));
  return payload;
}

export async function deleteVendorCode(id, { signal } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/vendor-codes/${encodeURIComponent(id)}`, { method: 'DELETE', signal });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to delete Vendor Code'));
  return payload;
}

export async function bulkImportVendorCodes(file, { signal, onProgress } = {}) {
  const form = new FormData();
  form.append('file', file);
  const { res, payload } = await uploadWithProgress('/sale-cost-margin/vendor-codes/bulk', form, { signal, onProgress });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to bulk import Vendor Codes'));
  return payload;
}

export async function getVendorCodesByType(codeType, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call('/sale-cost-margin/vendor-codes/by-type', { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch Vendor Codes by type'));
  if (codeType) {
    return { ...payload, data: payload?.data?.[String(codeType).toUpperCase()] || [] };
  }
  return payload;
}

// ==================== Sale Cost Data API ====================

export async function listSaleCostData(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/sale-cost', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch Sale Cost Data'));
  return payload;
}

export async function getSaleCostData(id, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/sale-cost/${encodeURIComponent(id)}`, { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch Sale Cost Data'));
  return payload;
}

export async function updateSaleCostData(id, data, { signal } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/sale-cost/${encodeURIComponent(id)}`, { method: 'PUT', body: data, signal });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to update Sale Cost Data'));
  return payload;
}

export async function deleteSaleCostData(id, { signal } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/sale-cost/${encodeURIComponent(id)}`, { method: 'DELETE', signal });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to delete Sale Cost Data'));
  return payload;
}

export async function previewSaleCostSheet(file, { signal, onProgress } = {}) {
  const form = new FormData();
  form.append('file', file);
  const { res, payload } = await uploadWithProgress('/sale-cost-margin/upload/sale-cost/preview', form, { signal, onProgress });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to preview Sale Cost Sheet'));
  return payload;
}

export async function importSaleCostSheet(file, batchId, { signal, onProgress } = {}) {
  const form = new FormData();
  form.append('file', file);
  if (batchId) form.append('batchId', batchId);
  const { res, payload } = await uploadWithProgress('/sale-cost-margin/upload/sale-cost', form, { signal, onProgress });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to import Sale Cost Sheet'));
  return payload;
}

export async function getUploadBatches(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/upload/batches', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch upload batches'));
  return payload;
}

export async function getSaleCostUploadBatches(params = {}, opts = {}) {
  return getUploadBatches({ ...params, batchType: 'SALE_COST' }, opts);
}

// ==================== PO/DF Cost Data API ====================

export async function listPoDfCostData(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/po-df-cost', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch PO/DF Cost Data'));
  return payload;
}

export async function getPoDfCostData(id, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/po-df-cost/${encodeURIComponent(id)}`, { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch PO/DF Cost Data'));
  return payload;
}

export async function updatePoDfCostData(id, data, { signal } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/po-df-cost/${encodeURIComponent(id)}`, { method: 'PUT', body: data, signal });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to update PO/DF Cost Data'));
  return payload;
}

export async function deletePoDfCostData(id, { signal } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/po-df-cost/${encodeURIComponent(id)}`, { method: 'DELETE', signal });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to delete PO/DF Cost Data'));
  return payload;
}

export async function previewPoDfCostSheet(file, codeType, { signal, onProgress } = {}) {
  const form = new FormData();
  form.append('file', file);
  if (codeType) form.append('codeType', codeType);
  const { res, payload } = await uploadWithProgress('/sale-cost-margin/upload/po-df-cost/preview', form, { signal, onProgress });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to preview PO/DF Cost Sheet'));
  return payload;
}

export async function importPoDfCostSheet(file, codeType, batchId, { signal, onProgress } = {}) {
  const form = new FormData();
  form.append('file', file);
  form.append('codeType', codeType);
  if (batchId) form.append('batchId', batchId);
  const { res, payload } = await uploadWithProgress('/sale-cost-margin/upload/po-df-cost', form, { signal, onProgress });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to import PO/DF Cost Sheet'));
  return payload;
}

export async function getPoDfUploadBatches(params = {}, opts = {}) {
  return getUploadBatches({ ...params, batchType: 'PO_DF_COST' }, opts);
}

export async function getPoDfForAsin(asinCode, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(`/sale-cost-margin/po-df-cost/asin/${encodeURIComponent(asinCode)}`, { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch PO/DF for ASIN'));
  return payload;
}

// ==================== Analytics & Mapped View API ====================

export async function getMarginAnalysis(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/analytics/margin-analysis', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch margin analysis'));
  return payload;
}

export async function getMasterSkuProfitability(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/analytics/master-sku-profitability', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch Master SKU profitability'));
  return payload;
}

export async function getPoDfComparison(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/analytics/po-df-comparison', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch PO/DF comparison'));
  return payload;
}

export async function getPoDfAnalytics(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/analytics/po-df', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch PO/DF analytics'));
  return payload;
}

export async function getAsinsWithBothPoAndDf({ signal, readTimeoutMs } = {}) {
  const { res, payload } = await call('/sale-cost-margin/analytics/asins-with-both-po-df', { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch ASINs with both PO and DF'));
  return payload;
}

export async function getCompleteMappedView(params = {}, { signal, readTimeoutMs } = {}) {
  const { res, payload } = await call(withQuery('/sale-cost-margin/mapped/complete-view', params), { signal, readTimeoutMs });
  if (!res.ok) throw new Error(errorMessage(payload, 'Failed to fetch mapped view'));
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
