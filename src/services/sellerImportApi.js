const API_BASE = import.meta.env.VITE_API_URL || '/api';
const ROOT = `${API_BASE}/sellers/imports`;
export const SELLER_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const SELLER_IMPORT_MAX_ROWS = 1000;

async function request(path = '', { signal, timeout = 30000, ...options } = {}, downloadName) {
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
  try {
    const response = await fetch(ROOT + path, { credentials: 'include', cache: 'no-store', ...options, signal: controller.signal });
    if (downloadName && response.ok) {
      if (!/text\/csv|application\/csv/i.test(response.headers.get('content-type') || '')) throw new Error('The server did not return a CSV file. Please retry the download.');
      return { blob: await response.blob(), fileName: downloadName };
    }
    let payload;
    try { payload = await response.json(); }
    catch {
      const error = new Error('The seller import response could not be read. Refresh the batch status before retrying.');
      error.status = response.status;
      throw error;
    }
    if (!response.ok || payload?.success !== true) {
      const error = new Error(payload?.error || payload?.message || 'Seller import request failed.');
      error.status = response.status; error.code = payload?.code; error.data = payload?.data;
      throw error;
    }
    return payload.data;
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
    if (timedOut) {
      const timeoutError = new Error('The request timed out. Refresh the batch status or check import history before retrying.');
      timeoutError.code = 'seller_import_timeout';
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

const post = (path, body, options = {}) => request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), timeout: 60000, ...options });
const query = (page, limit) => `?${new URLSearchParams({ page: String(page), limit: String(limit) })}`;
export const sellerImportApi = {
  preview: (fileName, csv, options) => post('', { fileName, csv }, options),
  list: ({ page = 1, limit = 10, ...options } = {}) => request(query(page, limit), options),
  get: (id, { page = 1, limit = 50, ...options } = {}) => request(`/${encodeURIComponent(id)}${query(page, limit)}`, options),
  confirm: (id, options) => post(`/${encodeURIComponent(id)}/confirm`, {}, options),
  cancel: (id, options) => post(`/${encodeURIComponent(id)}/cancel`, {}, options),
  template: options => request('/template', options, 'seller-import-template.csv'),
  errors: (id, options) => request(`/${encodeURIComponent(id)}/errors`, options, `seller-import-${id}-errors.csv`),
};
