const API_BASE = import.meta.env.VITE_API_URL || '/api';

// Read-only snapshots are never cached across seller, date, or access changes.
export async function getSellerIntelligence(sellerId, { startDate, endDate, targetPage = 1 }, { signal } = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 45000);
  try {
    const params = new URLSearchParams({ startDate, endDate, targetPage: String(targetPage) });
    const response = await fetch(`${API_BASE}/sellers/${encodeURIComponent(sellerId)}/intelligence?${params}`, {
      credentials: 'include', cache: 'no-store', signal: controller.signal,
    });
    let payload;
    try { payload = await response.json(); }
    catch { throw new Error('The seller intelligence response could not be read. Please retry.'); }
    if (!response.ok || payload?.success !== true) {
      const error = new Error(payload?.error || payload?.message || 'Seller intelligence could not be loaded.');
      error.status = response.status;
      error.code = payload?.code;
      throw error;
    }
    return payload.data;
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
    if (timedOut) throw new Error('Seller intelligence took too long to load. Please retry.', { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
