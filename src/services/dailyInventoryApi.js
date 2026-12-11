const baseUrl = (import.meta.env.VITE_API_URL || '/api') + '/inventory/daily';

async function request(path, { method = 'GET', query, body, signal } = {}) {
  const url = query ? path + '?' + new URLSearchParams(query) : path;
  const response = await fetch(baseUrl + url, {
    method, body, signal, credentials: 'include', cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.success !== true || !payload.data) {
    const message = typeof payload?.error === 'string' ? payload.error : payload?.message;
    const error = new Error(message || 'The inventory request could not be completed.');
    error.status = response.status;
    throw error;
  }
  return payload.data;
}

function reportForm({ sellerId, reportDate, brandCentral, vendorCentral, previewHash, expectedRevision }) {
  const form = new FormData();
  form.append('sellerId', sellerId);
  form.append('reportDate', reportDate);
  form.append('brandCentral', brandCentral);
  form.append('vendorCentral', vendorCentral);
  if (previewHash !== undefined) {
    form.append('previewHash', previewHash);
    form.append('expectedRevision', String(expectedRevision));
  }
  return form;
}

export const dailyInventoryApi = {
  overview: (date, signal) => request('/overview', { query: date ? { date } : undefined, signal }),
  items: (search, date, page, signal) => request('/items', {
    query: { search, date, page: String(page) }, signal,
  }),
  sellers: signal => request('/sellers', { signal }),
  history: (sellerId, signal) => request('/history', { query: { sellerId }, signal }),
  latest: (sellerId, date, revision, signal) => request('/latest', {
    query: { sellerId, ...(date ? { date } : {}), ...(revision != null ? { revision } : {}) },
    signal,
  }),
  preview: (reports, signal) => request('/preview', { method: 'POST', body: reportForm(reports), signal }),
  publish: (reports, signal) => request('/publish', { method: 'POST', body: reportForm(reports), signal }),
};
