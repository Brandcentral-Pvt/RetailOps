'use strict';

// Loopback only: simulate the trusted TLS terminator for the container's
// production HTTP listener. Never follow redirects or accept a generic 2xx.
async function checkHealth(fetchImpl = globalThis.fetch) {
  const response = await fetchImpl('http://127.0.0.1:3001/api/health', {
    headers: { 'X-Forwarded-Proto': 'https' },
    redirect: 'manual',
    signal: AbortSignal.timeout(4000),
  });
  if (response.status !== 200) return false;
  const body = await response.json();
  return body?.status === 'ok' &&
    body?.checks?.database?.status === 'connected' &&
    body?.checks?.redis?.status === 'connected';
}

if (require.main === module) {
  checkHealth().then(ok => {
    if (!ok) { console.error('Backend health check failed'); process.exitCode = 1; }
  }).catch(() => {
    console.error('Backend health check unavailable');
    process.exitCode = 1;
  });
}
module.exports = { checkHealth };
