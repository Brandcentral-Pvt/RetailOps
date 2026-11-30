import { cachedFetch, invalidateCachePattern } from './apiCache';
import { exportResponseFormat,validateExportBlob } from './exportDownloadIntegrity.mjs';
import { requestAuthentication, storeAuthSession } from './authRequest';

const API_BASE = import.meta.env.VITE_API_URL || '/api';

// Auth helper functions
// Tokens live in httpOnly cookies; getAuthHeader returns empty object.
const getAuthHeader = () => ({});

const handleResponse = async (res, defaultErrorMsg = 'Request failed') => {
  if (res.ok) {
    return res.json();
  }
  const status = res.status;
  let errorMsg = defaultErrorMsg;
  try {
    const contentType = res.headers.get('content-type');
    if (contentType && contentType.includes('application/json')) {
      const error = await res.json();
      errorMsg = error.error || error.message || errorMsg;
    } else {
      const text = await res.text();
      errorMsg = text ? (text.length > 150 ? text.substring(0, 150) + '...' : text) : `HTTP Error ${res.status}: ${res.statusText}`;
    }
  } catch (e) {
    errorMsg = `HTTP Error ${res.status}: ${res.statusText}`;
  }
  // Preserve the HTTP status on the error so callers can distinguish
  // "conflict / already in progress" (409) from a real failure.
  const err = new Error(errorMsg);
  err.status = status;
  throw err;
};

// Auth API
export const authApi = {
  login: async (email, password, options = {}) => {
    const data = await requestAuthentication('login', { email, password }, options);
    if (!options.deferSession) storeAuthSession(data);
    return data;
  },

  verifyOtp: async (tempToken, otp, trustDevice = false, options = {}) => {
    const data = await requestAuthentication('verify-otp', { tempToken, otp, trustDevice }, options);
    if (!options.deferSession) storeAuthSession(data);
    return data;
  },

  resendOtp: async (tempToken, options = {}) => {
    return requestAuthentication('resend-otp', { tempToken }, options);
  },

  post: async (endpoint, body = {}) => {
    const res = await fetch(`${API_BASE}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Request failed');
    return data;
  },

  register: async (userData) => {
    const res = await fetch(`${API_BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(userData),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.message || 'Registration failed');
    }
    const data = await res.json();
    if (data.success) storeAuthSession(data);
    return data;
  },

  logout: async () => {
    const res = await fetch(`${API_BASE}/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });
    localStorage.removeItem('authToken');
    localStorage.removeItem('refreshToken');
    localStorage.removeItem('user');
    return res.json();
  },

  getMe: async () => {
    const res = await fetch(`${API_BASE}/auth/me`, {
      headers: { ...getAuthHeader() },
      credentials: 'include',
    });
    if (!res.ok) throw new Error('Failed to get user info');
    return res.json();
  },

  updateProfile: async (data) => {
    const res = await fetch(`${API_BASE}/auth/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error('Failed to update profile');
    const result = await res.json();
    if (result.success) {
      localStorage.setItem('user', JSON.stringify(result.data));
    }
    return result;
  },

  changePassword: async (currentPassword, newPassword) => {
    const res = await fetch(`${API_BASE}/auth/change-password`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.message || 'Failed to change password');
    }
    return res.json();
  },

  getCurrentUser: () => {
    const userStr = localStorage.getItem('user');
    return userStr ? JSON.parse(userStr) : null;
  },

  requestPasswordChange: async (currentPassword) => {
    const res = await fetch(`${API_BASE}/auth/request-password-change`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ currentPassword }),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.message || 'Failed to send verification code');
    }
    return res.json();
  },

  changePasswordWithOtp: async (tempToken, otp, newPassword) => {
    const res = await fetch(`${API_BASE}/auth/change-password-with-otp`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ tempToken, otp, newPassword }),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.message || 'Failed to change password');
    }
    return res.json();
  },

  forgotPassword: async (email) => {
    const res = await fetch(`${API_BASE}/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    return res.json();
  },

  validateResetToken: async (token) => {
    const res = await fetch(`${API_BASE}/auth/validate-reset-token?token=${token}`);
    return res.json();
  },

  resetPassword: async (token, newPassword) => {
    const res = await fetch(`${API_BASE}/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, newPassword }),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.message || 'Failed to reset password');
    }
    return res.json();
  },

  refreshToken: async () => {
    // The refresh token is an httpOnly cookie; the browser sends it automatically.
    const res = await fetch(`${API_BASE}/auth/refresh-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });
    if (!res.ok) throw new Error('Failed to refresh token');

    const data = await res.json();
    // New tokens arrive as Set-Cookie; nothing is persisted client-side.
    return data;
  },

  getCurrentUser: () => {
    const userStr = localStorage.getItem('user');
    return userStr ? JSON.parse(userStr) : null;
  },

  isAuthenticated: () => {
    return !!localStorage.getItem('user');
  },
};

// Seed API - Comprehensive demo data seeding
export const seedApi = {
  seedAll: async () => {
    const res = await fetch(`${API_BASE}/seed/seed-all`, { method: 'POST' });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.message || 'Failed to seed demo data');
    }
    return res.json();
  },

  getDashboard: async () => {
    const res = await fetch(`${API_BASE}/seed/dashboard`);
    if (!res.ok) throw new Error('Failed to get dashboard data');
    return res.json();
  },
};

// Market Sync API
export const marketSyncApi = {
  getStatus: async () => {
    const res = await fetch(`${API_BASE}/market-sync/status`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch sync status');
    return res.json();
  },

  syncAsin: async (id) => {
    const res = await fetch(`${API_BASE}/market-sync/sync/${id}`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to trigger ASIN sync');
    }
    return res.json();
  },

  syncSellerAsins: async (sellerId, fullSync = false) => {
    const query = fullSync ? '?fullSync=true' : '';
    const res = await fetch(`${API_BASE}/market-sync/sync-all/${sellerId}${query}`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to trigger batch sync');
    }
    return res.json();
  },

  fetchResults: async (sellerId) => {
    const res = await fetch(`${API_BASE}/market-sync/fetch-results/${sellerId}`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to fetch results');
    }
    return res.json();
  },

  syncAll: async () => {
    const res = await fetch(`${API_BASE}/market-sync/sync-all`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to trigger global sync');
    }
    return res.json();
  },

   setupAutoSync: async (sellerId) => {
    const res = await fetch(`${API_BASE}/market-sync/setup-task/${sellerId}`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to setup auto-sync');
    }
    return res.json();
  },

  getPoolStatus: async () => {
    const res = await fetch(`${API_BASE}/market-sync/pool-status`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch pool status');
    return res.json();
  },

  uploadPoolTasks: async (taskIds) => {
    const res = await fetch(`${API_BASE}/market-sync/pool-tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ taskIds }),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to upload task pool');
    }
    return res.json();
  },

  syncTaskPool: async () => {
    const res = await fetch(`${API_BASE}/market-sync/sync-pool`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to sync task pool');
    }
    return res.json();
  },

  ingestAllResults: async () => {
    const res = await fetch(`${API_BASE}/market-sync/ingest-all`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to initiate global ingestion');
    }
    return res.json();
  },

  getSyncTasks: async () => {
    const res = await fetch(`${API_BASE}/market-sync/tasks`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch global sync tasks');
    return res.json();
  },

  startTask: async (sellerId) => {
    const res = await fetch(`${API_BASE}/market-sync/start-task/${sellerId}`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to start extraction');
    }
    return res.json();
  },

  syncResults: async (sellerId) => {
    const res = await fetch(`${API_BASE}/market-sync/sync-results/${sellerId}`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to sync results');
    }
    return res.json();
  },

  bulkUpdateTasks: async (sellerIds = []) => {
    const res = await fetch(`${API_BASE}/market-sync/bulk-update-tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ sellerIds }),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to duplicate and assign tasks');
    }
    return res.json();
  },

  bulkInjectJson: async (sellerId, data) => {
    const res = await fetch(`${API_BASE}/market-sync/bulk-inject-json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ sellerId, data }),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to manually inject JSON data');
    }
    return res.json();
  },

  bulkInjectAsins: async (sellerIds = []) => {
    const res = await fetch(`${API_BASE}/market-sync/bulk-inject-asins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ sellerIds }),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to trigger bulk ASIN injection');
    }
    return res.json();
  },
  
  uploadOctoparseJson: async (file, sellerId) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('sellerId', sellerId);
    
    const res = await fetch(`${API_BASE}/upload/octoparse`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
      body: formData,
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || error.message || 'Failed to upload Octoparse JSON');
    }
    return res.json();
  },

  triggerLiveSync: async (sellerId, { signal, retryRunId } = {}) => {
    const res = await fetch(`${API_BASE}/market-sync/sync/live/${encodeURIComponent(sellerId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      credentials: 'include', signal,
      body: JSON.stringify(retryRunId ? { retryRunId } : {}),
    });
    return handleResponse(res, 'Failed to trigger live sync');
  },

  getSellerSyncStatus: async (sellerId, { runId, signal } = {}) => {
    const query = runId ? `?${new URLSearchParams({ runId })}` : '';
    const res = await fetch(`${API_BASE}/market-sync/sync/status/${encodeURIComponent(sellerId)}${query}`, {
      headers: { ...getAuthHeader() },
      credentials: 'include', cache: 'no-store', signal,
    });
    return handleResponse(res, 'Failed to fetch seller sync status');
  },

  triggerLiveSyncAll: async (options = {}) => {
    const res = await fetch(`${API_BASE}/market-sync/sync-all-live`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(options),
    });
    return handleResponse(res, 'Failed to trigger global live sync');
  },

  // Live-sync specific ASINs (ASIN Manager selection) via the Creators API.
  syncAsinsLive: async (asinIds = []) => {
    const res = await fetch(`${API_BASE}/market-sync/sync-asins-live`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ asinIds }),
    });
    return handleResponse(res, 'Failed to trigger live sync');
  },

  getLiveSyncAllStatus: async (runId, { signal } = {}) => {
    const url = runId
      ? `${API_BASE}/market-sync/sync-all-live/status?runId=${encodeURIComponent(runId)}`
      : `${API_BASE}/market-sync/sync-all-live/status`;
    const res = await fetch(url, {
      headers: { ...getAuthHeader() },
      credentials: 'include', cache: 'no-store', signal,
    });
    return handleResponse(res, 'Failed to fetch global sync status');
  },

  abortLiveSyncAll: async (reason) => {
    const res = await fetch(`${API_BASE}/market-sync/sync-all-live/abort`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ reason }),
    });
    return handleResponse(res, 'Failed to abort global live sync');
  },

  restartAllOctoparse: async () => {
    const res = await fetch(`${API_BASE}/market-sync/restart-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
    });
    return handleResponse(res, 'Failed to restart Octoparse tasks');
  },
};

// Scheduled Runs API
export const scheduledRunsApi = {
  getAll: async () => {
    const res = await fetch(`${API_BASE}/scheduled-runs`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch scheduled runs');
    return res.json();
  },

  getSellerMetrics: async () => {
    const res = await fetch(`${API_BASE}/scheduled-runs/seller-metrics`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch scheduled run seller metrics');
    return res.json();
  },

  getSellerLogs: async (sellerId) => {
    const res = await fetch(`${API_BASE}/scheduled-runs/seller-logs/${sellerId}`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch seller logs');
    return res.json();
  },

  getDetails: async (id) => {
    const res = await fetch(`${API_BASE}/scheduled-runs/${id}`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch scheduled run details');
    return res.json();
  },

  trigger: async (marketplace) => {
    const url = marketplace 
      ? `${API_BASE}/scheduled-runs/trigger?marketplace=${encodeURIComponent(marketplace)}`
      : `${API_BASE}/scheduled-runs/trigger`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to trigger scheduled run');
    return res.json();
  },
};

// User API
export const userApi = {
  getAll: async (params = {}) => {
    const cleanParams = Object.fromEntries(
        Object.entries(params).filter(([_, v]) => v !== undefined && v !== null && v !== '')
    );
    return api.get('/users', cleanParams);
  },
  getById: async (id) => {
    return api.get(`/users/${id}`);
  },
  create: async (data) => {
    return api.post('/users', data);
  },
  update: async (id, data) => {
    return api.put(`/users/${id}`, data);
  },
  delete: async (id) => {
    return api.delete(`/users/${id}`);
  },
  toggleStatus: async (id) => {
    return api.put(`/users/${id}/toggle-status`);
  },
  resetPassword: async (id, newPassword) => {
    return api.put(`/users/${id}/reset-password`, { newPassword });
  },
  getRoles: async () => {
    return api.get('/users/roles');
  },
  getSellers: async () => {
    return api.get('/users/sellers');
  },
  getManagers: async () => {
    return api.get('/users/managers');
  },
  sendEmail: async (data) => {
    return api.post('/users/send-email', data);
  },
  sendCredentials: async (userId, password) => {
    return api.post(`/users/${userId}/send-credentials`, { password });
  }
};

// Role API
export const roleApi = {
  getAll: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    const res = await fetch(`${API_BASE}/roles?${query}`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch roles');
    return res.json();
  },

  getById: async (id) => {
    const res = await fetch(`${API_BASE}/roles/${id}`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch role');
    return res.json();
  },

  getPermissions: async () => {
    return api.get('/users/permissions');
  },

  create: async (data) => {
    const res = await fetch(`${API_BASE}/roles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.message || 'Failed to create role');
    }
    return res.json();
  },

  update: async (id, data) => {
    const res = await fetch(`${API_BASE}/roles/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error('Failed to update role');
    return res.json();
  },

  delete: async (id) => {
    const res = await fetch(`${API_BASE}/roles/${id}`, {
      method: 'DELETE',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to delete role');
    return res.json();
  },
};

// Seller API
export const sellerApi = {
  getOptions: async (options = {}) => handleResponse(await fetch(`${API_BASE}/sellers/options`,{headers:getAuthHeader(),credentials:'include',cache:'no-store',signal:options.signal}),'Failed to load seller options'),
  getAll: async (params = {}, options = {}) => {
    const {noCache,...rest}=params;
    const query=new URLSearchParams(Object.entries(rest).filter(([,v])=>v!==undefined&&v!==null&&v!=='')).toString();
    return handleResponse(await fetch(`${API_BASE}/sellers?${query}`,{
      headers:getAuthHeader(),credentials:'include',cache:'no-store',signal:options.signal
    }),'Failed to fetch sellers');
  },

  getStats: async (params = {}, options = {}) => {
    const cleanParams = Object.entries(params).reduce((acc, [key, val]) => {
      if (val !== undefined && val !== null && val !== '') acc[key] = val;
      return acc;
    }, {});
    const query = new URLSearchParams(cleanParams).toString();
    const res = await fetch(`${API_BASE}/sellers/stats?${query}`, {
      headers: getAuthHeader(),credentials:'include',cache:'no-store',signal:options.signal,
    });
    return handleResponse(res, 'Failed to fetch seller stats');
  },

  getById: async (id,params={},options={}) => {
    const query=new URLSearchParams(params).toString();
    return handleResponse(await fetch(`${API_BASE}/sellers/${encodeURIComponent(id)}?${query}`,{
      headers:getAuthHeader(),credentials:'include',cache:'no-store',signal:options.signal
    }),'Failed to fetch seller');
  },

  create: async (data) => {
    const res = await fetch(`${API_BASE}/sellers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to create seller');
    }
    invalidateCachePattern('sellers:');
    return res.json();
  },

  update: async (id, data) => {
    const res = await fetch(`${API_BASE}/sellers/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      let msg = 'Failed to update seller';
      try { const body = await res.json(); msg = body.error || body.message || msg; } catch {}
      throw new Error(msg);
    }
    invalidateCachePattern('sellers:');
    invalidateCachePattern(`seller:${id}`);
    return res.json();
  },

  delete: async (id) => {
    const res = await fetch(`${API_BASE}/sellers/${id}`, {
      method: 'DELETE',
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) {
      let msg = 'Failed to delete seller';
      try { const body = await res.json(); msg = body.error || body.message || msg; } catch {}
      throw new Error(msg);
    }
    invalidateCachePattern('sellers:');
    invalidateCachePattern(`seller:${id}`);
    return res.json();
  },

  import: async (sellers) => {
    const res = await fetch(`${API_BASE}/sellers/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ sellers }),
    });
    if (!res.ok) throw new Error('Failed to import sellers');
    invalidateCachePattern('sellers:');
    return res.json();
  },

  seedDemo: async () => {
    const res = await fetch(`${API_BASE}/sellers/seed`, {
      method: 'POST',
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to seed demo data');
    invalidateCachePattern('sellers:');
    return res.json();
  },
};

// ASIN API
export const asinApi = {
  matchAsins: async (sellerId, asinCodes) => {
    const res = await fetch(`${API_BASE}/asins/match`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ sellerId, asinCodes }),
    });
    if (!res.ok) throw new Error('Failed to match ASINs');
    return res.json();
  },
  updateTags: async (asinId, tags) => {
    try {
      const res = await fetch(`${API_BASE}/asins/${asinId}/tags`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeader()
        },
        body: JSON.stringify({ tags })
      });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.error || error.message || 'Failed to update tags');
      }
      return res.json();
    } catch (error) {
      console.error('Failed to update tags:', error);
      throw error;
    }
  },

  bulkUpdateTags: async (asinIds, tags, action = 'replace') => {
    const res = await fetch(`${API_BASE}/asins/bulk-tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ asinIds, tags, action })
    });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(error.error || 'Failed to bulk update tags');
    }
    return res.json();
  },

  bulkUploadTags: async (file, sellerId) => {
    try {
      const formData = new FormData();
      formData.append('file', file);
      if (sellerId) formData.append('sellerId', sellerId);
      
      const res = await fetch(`${API_BASE}/asins/tags/bulk`, {
        method: 'POST',
        headers: { ...getAuthHeader() },
        body: formData
      });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.error || error.message || 'Failed to bulk upload tags');
      }
      return res.json();
    } catch (error) {
      console.error('Failed to bulk upload tags:', error);
      throw error;
    }
  },

  downloadTagsTemplate: async (sellerId) => {
    try {
      const query = new URLSearchParams(sellerId ? { sellerId } : {}).toString();
      const res = await fetch(`${API_BASE}/asins/tags/template${query ? `?${query}` : ''}`, {
        headers: { ...getAuthHeader() }
      });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.error || error.message || 'Failed to download template');
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `tags_template_${new Date().toISOString().split('T')[0]}.xlsx`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      return { success: true };
    } catch (error) {
      console.error('Failed to download template:', error);
      throw error;
    }
  },

  recalculateLQS: async (ids = []) => {
    try {
      const res = await fetch(`${API_BASE}/asins/recalculate-lqs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeader()
        },
        body: JSON.stringify({ ids })
      });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.error || error.message || 'Failed to recalculate LQS');
      }
      return res.json();
    } catch (error) {
      console.error('Failed to recalculate LQS:', error);
      throw error;
    }
  },

  getTags: async () => {
    try {
      const res = await fetch(`${API_BASE}/asins/tags`, {
        headers: { ...getAuthHeader() }
      });
      if (!res.ok) throw new Error('Failed to fetch tags');
      return res.json();
    } catch (error) {
      console.error('Failed to get tags:', error);
      return { success: true, data: { default: [], used: [], all: [] } };
    }
  },

  getTagsHistory: async (asinId, page = 1, limit = 20) => {
    try {
      const res = await fetch(`${API_BASE}/asins/${asinId}/tags-history?page=${page}&limit=${limit}`, {
        headers: { ...getAuthHeader() }
      });
      if (!res.ok) throw new Error('Failed to fetch tags history');
      return res.json();
    } catch (error) {
      console.error('Failed to get tags history:', error);
      throw error;
    }
  },

  getTagsSummary: async (asinId) => {
    try {
      const res = await fetch(`${API_BASE}/asins/${asinId}/tags-summary`, {
        headers: { ...getAuthHeader() }
      });
      if (!res.ok) throw new Error('Failed to fetch tags summary');
      return res.json();
    } catch (error) {
      console.error('Failed to get tags summary:', error);
      throw error;
    }
  },

  getPredefinedTags: async () => {
    try {
      const res = await fetch(`${API_BASE}/asins/predefined-tags`, {
        headers: { ...getAuthHeader() }
      });
      if (!res.ok) throw new Error('Failed to fetch predefined tags');
      return res.json();
    } catch (error) {
      console.error('Failed to get predefined tags:', error);
      throw error;
    }
  },

  addPredefinedTag: async (tagData) => {
    try {
      const res = await fetch(`${API_BASE}/asins/predefined-tags`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeader()
        },
        body: JSON.stringify(tagData)
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to add predefined tag');
      }
      return res.json();
    } catch (error) {
      console.error('Failed to add predefined tag:', error);
      throw error;
    }
  },

  updatePredefinedTag: async (id, tagData) => {
    try {
      const res = await fetch(`${API_BASE}/asins/predefined-tags/${id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeader()
        },
        body: JSON.stringify(tagData)
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to update predefined tag');
      }
      return res.json();
    } catch (error) {
      console.error('Failed to update predefined tag:', error);
      throw error;
    }
  },

  deletePredefinedTag: async (id) => {
    try {
      const res = await fetch(`${API_BASE}/asins/predefined-tags/${id}`, {
        method: 'DELETE',
        headers: { ...getAuthHeader() }
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to delete predefined tag');
      }
      return res.json();
    } catch (error) {
      console.error('Failed to delete predefined tag:', error);
      throw error;
    }
  },

  getAll: async (params = {}) => {
    // Filter out null, undefined, or empty strings to keep URL clean
    const cleanParams = Object.entries(params).reduce((acc, [key, val]) => {
      if (val !== undefined && val !== null && val !== '') {
        acc[key] = val;
      }
      return acc;
    }, {});
    
    const query = new URLSearchParams(cleanParams).toString();
    const res = await fetch(`${API_BASE}/asins${query ? `?${query}` : ''}`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to fetch ASINs');
    return res.json();
  },

  getFilters: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    const res = await fetch(`${API_BASE}/asins/filters${query ? `?${query}` : ''}`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to fetch filter options');
    return res.json();
  },

  getAllWithoutPagination: async () => {
    const res = await fetch(`${API_BASE}/asins/all`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to fetch all ASINs');
    return res.json();
  },

  getStats: async (params = {}) => {
    const cleanParams = Object.entries(params).reduce((acc, [key, val]) => {
      if (val !== undefined && val !== null && val !== '' && val !== 'undefined') acc[key] = val;
      return acc;
    }, {});
    const query = new URLSearchParams(cleanParams).toString();
    const res = await fetch(`${API_BASE}/asins/stats?${query}`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to fetch ASIN stats');
    return res.json();
  },

  getSubBsrTrend: async (asinId, days = 30) => {
    const res = await fetch(`${API_BASE}/asins/${asinId}/subbsr-trend?days=${days}`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to fetch Sub BSR trend');
    return res.json();
  },
  
  getBrands: async () => {
    const res = await fetch(`${API_BASE}/asins/brands`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to fetch brands');
    return res.json();
  },

  getBySeller: async (sellerId, params = {}, options = {}) => {
    const query = new URLSearchParams(params).toString();
    const res = await fetch(`${API_BASE}/asins/seller/${encodeURIComponent(sellerId)}${query ? `?${query}` : ''}`, {
      headers: { ...getAuthHeader() }, credentials: 'include', cache: 'no-store', signal: options.signal,
    });
    if (!res.ok) throw new Error('Failed to fetch ASINs');
    return res.json();
  },


  getById: async (id) => {
    const res = await fetch(`${API_BASE}/asins/${id}`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to fetch ASIN');
    return res.json();
  },

  create: async (data) => {
    const res = await fetch(`${API_BASE}/asins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to create ASIN');
    }
    return res.json();
  },

  createBulk: async (asins) => {
    const ids=[...new Set(asins.map(a=>a.sellerId??a.seller))];
    if(ids.length!==1||typeof ids[0]!=='string'||!ids[0])throw Error('Select one seller for bulk ASIN creation.');
    const res = await fetch(`${API_BASE}/asins/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ asins,sellerId:ids[0] }),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to create ASINs');
    }
    return res.json();
  },

  importCsv: async (file, sellerId) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('sellerId', sellerId);
    
    const res = await fetch(`${API_BASE}/asins/import-csv`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
      body: formData,
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to import CSV');
    }
    return res.json();
  },

  bulkUploadAllSellers: async (file) => {
    const formData = new FormData();
    formData.append('file', file);
    
    const res = await fetch(`${API_BASE}/asins/bulk-upload-all-sellers`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
      body: formData,
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to bulk upload ASINs');
    }
    return res.json();
  },

  bulkDelete: async (ids) => {
    const res = await fetch(`${API_BASE}/asins/bulk-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ ids }),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to bulk delete ASINs');
    }
    return res.json();
  },

  update: async (id, data) => {
    const res = await fetch(`${API_BASE}/asins/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error('Failed to update ASIN');
    return res.json();
  },

  delete: async (id) => {
    const res = await fetch(`${API_BASE}/asins/${id}`, {
      method: 'DELETE',
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to delete ASIN');
    return res.json();
  },

  generateImages: async (id) => {
    const res = await fetch(`${API_BASE}/asins/${id}/generate-images`, {
      method: 'POST',
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to generate AI images');
    }
    return res.json();
  },

  repairIncomplete: async (sellerId) => {
    const res = await fetch(`${API_BASE}/asins/repair/${sellerId}`, {
      method: 'POST',
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to trigger data repair');
    }
    return res.json();
  },

  getRepairStatus: async (sellerId) => {
    const res = await fetch(`${API_BASE}/asins/repair-status/${sellerId}`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to fetch repair status');
    return res.json();
  },

  exportData: async (payload) => {
    const res = await fetch(`${API_BASE}/asins/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(payload),
    });
    
    if (!res.ok) {
      let errorMessage = 'Export failed';
      try {
        const error = await res.json();
        errorMessage = error.error || error.message || errorMessage;
      } catch (e) {
        // Not a JSON response
        errorMessage = `Server error (${res.status})`;
      }
      throw new Error(errorMessage);
    }
    
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    return { success: true, downloadUrl: url };
  },

  getParentView: async (params = {}) => {
    const cleanParams = Object.entries(params).reduce((acc, [key, val]) => {
      if (val !== undefined && val !== null && val !== '') acc[key] = val;
      return acc;
    }, {});
    const query = new URLSearchParams(cleanParams).toString();
    const res = await fetch(`${API_BASE}/asins/parent-view${query ? `?${query}` : ''}`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to fetch parent view data');
    return res.json();
  },

  getParentChildren: async (parentAsin) => {
    const res = await fetch(`${API_BASE}/asins/parent-view/children/${encodeURIComponent(parentAsin)}`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to fetch parent children');
    return res.json();
  },

  runAutoTags: async () => {
    const res = await fetch(`${API_BASE}/asins/auto-tags/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to run auto-tags');
    return res.json();
  },
};


const REVENUE_API_BASE = `${import.meta.env.VITE_API_URL || '/api'}/revenue`;

export const dashboardApi = {
  getSummary: async (params = {}) => {
    let query = '';
    if (typeof params === 'string') {
      // If it's already a query string (has = or &), use it as is
      if (params.includes('=') || params.includes('&')) {
        query = params;
      } else if (params) {
        query = `period=${params}`;
      }
    } else {
      // For object params, filter out null/undefined before stringifying
      const cleanParams = Object.fromEntries(
        Object.entries(params).filter(([_, v]) => v !== null && v !== undefined && v !== 'null')
      );
      query = new URLSearchParams(cleanParams).toString();
    }
    
    const res = await fetch(`${API_BASE}/dashboard?${query}`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch dashboard data');
    return res.json();
  },
};

export const revenueApi = {
  // Auth
  login: async (email, password) => {
    const res = await fetch(`${REVENUE_API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) throw new Error('Login failed');
    return res.json();
  },

  // Fees
  getFees: async (type) => {
    const res = await fetch(`${REVENUE_API_BASE}/fees/${type}`);
    if (!res.ok) throw new Error(`Failed to fetch ${type} fees`);
    return res.json();
  },

  saveFee: async (type, fee) => {
    const res = await fetch(`${REVENUE_API_BASE}/fees/${type}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fee),
    });
    if (!res.ok) throw new Error(`Failed to save ${type} fee`);
    return res.json();
  },

  deleteFee: async (type, id) => {
    const res = await fetch(`${REVENUE_API_BASE}/fees/${type}/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error(`Failed to delete ${type} fee`);
    return res.json();
  },

  // Mappings
  getCategoryMappings: async () => {
    const res = await fetch(`${REVENUE_API_BASE}/mappings`);
    if (!res.ok) throw new Error('Failed to fetch category mappings');
    return res.json();
  },

  saveCategoryMapping: async (mapping) => {
    const res = await fetch(`${REVENUE_API_BASE}/mappings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mapping),
    });
    if (!res.ok) throw new Error('Failed to save category mapping');
    return res.json();
  },

  getNodeMaps: async () => {
    const res = await fetch(`${REVENUE_API_BASE}/nodemaps`);
    if (!res.ok) throw new Error('Failed to fetch node maps');
    return res.json();
  },

  saveNodeMap: async (nodeMap) => {
    const res = await fetch(`${REVENUE_API_BASE}/nodemaps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(nodeMap),
    });
    if (!res.ok) throw new Error('Failed to save node map');
    return res.json();
  },

  // ASINs
  getAsins: async () => {
    const res = await fetch(`${REVENUE_API_BASE}/asins`);
    if (!res.ok) throw new Error('Failed to fetch ASINs');
    return res.json();
  },

  addAsinsBulk: async (asins) => {
    const res = await fetch(`${REVENUE_API_BASE}/asins/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(asins),
    });
    if (!res.ok) throw new Error('Failed to add ASINs');
    return res.json();
  },

  updateAsin: async (id, updates) => {
    const res = await fetch(`${REVENUE_API_BASE}/asins/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });
    if (!res.ok) throw new Error('Failed to update ASIN');
    return res.json();
  },

  deleteAsin: async (id) => {
    const res = await fetch(`${REVENUE_API_BASE}/asins/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Failed to delete ASIN');
    return res.json();
  },

  deleteAllAsins: async () => {
    const res = await fetch(`${REVENUE_API_BASE}/asins`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Failed to delete all ASINs');
    return res.json();
  },

  // Health check
  healthCheck: async () => {
    const res = await fetch(`${REVENUE_API_BASE}/health`);
    if (!res.ok) throw new Error('Health check failed');
    return res.json();
  },
};

// Settings API
export const settingsApi = {
  getAll: async (group) => {
    const query = group ? `?group=${group}` : '';
    const res = await fetch(`${API_BASE}/settings${query}`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch settings');
    return res.json();
  },

  update: async (settings, group = 'general') => {
    const res = await fetch(`${API_BASE}/settings/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ settings, group }),
    });
    if (!res.ok) throw new Error('Failed to update settings');
    return res.json();
  },

  getByKey: async (key) => {
    const res = await fetch(`${API_BASE}/settings/${key}`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch setting');
    return res.json();
  },

  getOctoparseAutomation: async () => {
    const res = await fetch(`${API_BASE}/settings/octoparse-automation`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch octoparse automation setting');
    return res.json();
  },
  
  toggleOctoparseAutomation: async (enabled) => {
    const res = await fetch(`${API_BASE}/settings/octoparse-automation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ enabled }),
    });
    if (!res.ok) throw new Error('Failed to toggle octoparse automation');
    return res.json();
  },

  getScheduleConfig: async () => {
    const res = await fetch(`${API_BASE}/settings/schedule-config`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch schedule config');
    return res.json();
  },
};

// Bulk API
export const bulkApi = {
  catalogSync: async (file, sellerId) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('sellerId', sellerId);
    return api.post('/bulk/catalog-sync', formData);
  },
  ajioCatalogImport: async (file, sellerId) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('sellerId', sellerId);
    return api.post('/bulk/ajio-catalog-sync', formData);
  },
  tagsImport: async (file, sellerId) => {
    const formData = new FormData();
    formData.append('file', file);
    if (sellerId) formData.append('sellerId', sellerId);
    return api.post('/bulk/tags-import', formData);
  },
  downloadCatalogTemplate: async (marketplace = '') => {
    const query = marketplace ? `?marketplace=${marketplace}` : '';
    const res = await fetch(`${API_BASE}/bulk/catalog-template${query}`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to download template');
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = marketplace === 'ajio' ? 'ajio_catalog_template.xlsx' : 'catalog_template.xlsx';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
    return { success: true };
  },
  octoparseJsonUpload: async (file, sellerId, allowCreation = false) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('sellerId', sellerId);
    formData.append('allowCreation', allowCreation);
    return api.post('/bulk/octoparse-json', formData);
  },
};


// Generic API Client
const api = {
  get: async (endpoint, params = {}) => {
    const authHeader = getAuthHeader();
    const query = new URLSearchParams(params).toString();
    const url = `${API_BASE}${endpoint}${query ? `?${query}` : ''}`;
    const res = await fetch(url, { headers: authHeader });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(error.message || `Request failed: ${res.statusText}`);
    }
    return res.json();
  },
  post: async (endpoint, data = {}, config = {}) => {
    const isFormData = data instanceof FormData;
    let headers = { ...getAuthHeader(), ...(config.headers || {}) };

    // Remove Content-Type for FormData - browser sets it with boundary automatically
    if (isFormData) {
      delete headers['Content-Type'];
    } else {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${API_BASE}${endpoint}`, {
      method: 'POST',
      headers,
      body: isFormData ? data : JSON.stringify(data),
    });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(error.message || (typeof error.error === 'string' && error.error) || `Request failed: ${res.statusText}`);
    }
    return res.json();
  },
  put: async (endpoint, data, config = {}) => {
    const isFormData = data instanceof FormData;
    let headers = { ...getAuthHeader(), ...(config.headers || {}) };

    // Remove Content-Type for FormData - browser sets it with boundary automatically
    if (isFormData) {
      delete headers['Content-Type'];
    } else {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${API_BASE}${endpoint}`, {
      method: 'PUT',
      headers,
      body: isFormData ? data : JSON.stringify(data),
    });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(error.message || `Request failed: ${res.statusText}`);
    }
    return res.json();
  },
  delete: async (endpoint) => {
    const res = await fetch(`${API_BASE}${endpoint}`, {
      method: 'DELETE',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(error.message || `Request failed: ${res.statusText}`);
    }
    return res.json();
  },
  patch: async (endpoint, data = {}) => {
    const authHeader = getAuthHeader();
    const res = await fetch(`${API_BASE}${endpoint}`, {
      method: 'PATCH',
      headers: {
        ...authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(error.message || `Request failed: ${res.statusText}`);
    }
    return res.json();
  },

  // Namespaced APIs
  authApi,
  seedApi,
  dashboardApi,
  userApi,
  roleApi,
  sellerApi,
  asinApi,
  revenueApi,
  settingsApi,
  securityApi: {
    getOtpLogs: async (params = {}) => {
      return api.get('/security/otp-logs', params);
    },
  },
  notificationApi: {
    getNotifications: async (params = {}) => {
      return api.get('/notifications', params);
    },
    markAsRead: async (notificationId) => {
      return api.put('/notifications/read', { notificationId });
    },
    markAllAsRead: async () => {
      return api.put('/notifications/read', { notificationId: 'all' });
    },
    deleteNotification: async (id) => {
      return api.delete(`/notifications/${id}`);
    },
    deleteAllRead: async () => {
      return api.delete('/notifications/all-read');
    }
  },
  chatApi: {
    getConversations: async () => {
      return api.get('/chat/conversations');
    },
    getUsers: async () => {
      return api.get('/chat/users');
    },
    getSellers: async () => {
      return api.get('/chat/sellers');
    },
    createConversation: async (participantId, sellerId) => {
      return api.post('/chat/conversations', { participantId, sellerId });
    },
    getMessages: async (conversationId, params = {}) => {
      return api.get(`/chat/messages/${conversationId}`, params);
    },
    markAsRead: async (conversationId) => {
      return api.post(`/chat/messages/${conversationId}/read`);
    },
    sendMessage: async (data) => {
      return api.post('/chat/send', data);
    },
    uploadFile: async (formData) => {
      return api.post('/chat/upload', formData, {
        headers: {
          'Content-Type': 'multipart/form-data'
        }
      });
    },
    createGroup: async (groupData) => {
      return api.post('/chat/groups', groupData);
    },
    addGroupMembers: async (conversationId, participants) => {
      return api.post(`/chat/groups/${conversationId}/members`, { participants });
    },
    removeGroupMember: async (conversationId, userId) => {
      return api.post(`/chat/groups/${conversationId}/members/remove`, { userId });
    },
    searchMessages: async (query) => {
      return api.get('/chat/search', { query });
    },
    editMessage: async (messageId, content) => {
      return api.put(`/chat/messages/${messageId}`, { content });
    },
    deleteMessage: async (messageId) => {
      return api.delete(`/chat/messages/${messageId}`);
    },
    forwardMessage: async (messageId, targetConversationId) => {
      return api.post('/chat/messages/forward', { messageId, targetConversationId });
    },
    getMessageReceipts: async (messageId) => {
      return api.get(`/chat/messages/${messageId}/receipts`);
    },
    getLinkPreview: async (url) => {
      return api.get('/chat/link-preview', { url });
    },
    updateMemberRole: async (conversationId, userId, role) => {
      return api.put(`/chat/groups/${conversationId}/role`, { userId, role });
    },
    getSharedMedia: async (conversationId, type) => {
      return api.get(`/chat/groups/${conversationId}/media`, { type });
    },
    togglePinMessage: async (messageId) => {
      return api.put(`/chat/messages/${messageId}/pin`);
    },
    createPoll: async (pollData) => {
      return api.post('/chat/messages/poll', pollData);
    },
    votePoll: async (messageId, optionIndex) => {
      return api.post(`/chat/messages/${messageId}/vote`, { optionIndex });
    }
  },
  alertApi: {
    getAlerts: async () => {
      return api.get('/alerts');
    },
    getAlertCount: async () => {
      return api.get('/alerts/count');
    },
    acknowledgeAlert: async (id) => {
      return api.patch(`/alerts/${id}`, { acknowledged: true });
    },
    acknowledgeAll: async () => {
      return api.patch('/alerts/acknowledge-all');
    },
    getRules: async () => {
      return api.get('/alert-rules');
    },
    getRule: async (id) => {
      return api.get(`/alert-rules/${id}`);
    },
    createRule: async (data) => {
      return api.post('/alert-rules', data);
    },
    updateRule: async (id, data) => {
      return api.put(`/alert-rules/${id}`, data);
    },
    toggleRule: async (id) => {
      return api.patch(`/alert-rules/${id}/toggle`);
    },
    deleteRule: async (id) => {
      return api.delete(`/alert-rules/${id}`);
    },
    executeRule: async (id) => {
      return api.post(`/alert-rules/${id}/execute`);
    },
    executeAllRules: async () => {
      return api.post('/execute-all-rules');
    }
  },
  sellerTrackerApi: {
    getTrackers: async () => {
      return api.get('/seller-tracker');
    },
    getSellerAsins: async (sellerId) => {
      return api.get(`/seller-tracker/${sellerId}/asins`);
    },
    syncSeller: async (sellerId) => {
      return api.post(`/seller-tracker/sync/${sellerId}`);
    },
    syncAll: async () => {
      return api.post('/seller-tracker/sync-all');
    },
    getSellerActivities: async (sellerId) => {
      return api.get(`/seller-tracker/${sellerId}/activities`);
    },
    getSellerTasks: async (sellerId) => {
      return api.get(`/seller-tracker/${sellerId}/tasks`);
    },
    createSellerTask: async (sellerId, taskData) => {
      return api.post(`/seller-tracker/${sellerId}/tasks`, taskData);
    }
  }
};

export default api;

export const alertApi = {
  getAlerts: async () => {
    return api.get('/alerts');
  },
  getAlertCount: async () => {
    return api.get('/alerts/count');
  },
  acknowledgeAlert: async (id) => {
    return api.patch(`/alerts/${id}`, { acknowledged: true });
  },
  acknowledgeAll: async () => {
    return api.patch('/alerts/acknowledge-all');
  },
  getRules: async () => {
    return api.get('/alert-rules');
  },
  getRule: async (id) => {
    return api.get(`/alert-rules/${id}`);
  },
  createRule: async (data) => {
    return api.post('/alert-rules', data);
  },
  updateRule: async (id, data) => {
    return api.put(`/alert-rules/${id}`, data);
  },
  toggleRule: async (id) => {
    return api.patch(`/alert-rules/${id}/toggle`);
  },
  deleteRule: async (id) => {
    return api.delete(`/alert-rules/${id}`);
  },
  executeRule: async (id) => {
    return api.post(`/alert-rules/${id}/execute`);
  },
  executeAllRules: async () => {
    return api.post('/alert-rules/execute-all');
  }
};

export const rulesetApi = {
  getAll: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return api.get(`/rulesets?${query}`);
  },
  getStats: async () => {
    return api.get('/rulesets-stats');
  },
  getById: async (id) => {
    return api.get(`/rulesets/${id}`);
  },
  create: async (data) => {
    return api.post('/rulesets', data);
  },
  update: async (id, data) => {
    return api.put(`/rulesets/${id}`, data);
  },
  delete: async (id) => {
    return api.delete(`/rulesets/${id}`);
  },
  toggle: async (id) => {
    return api.patch(`/rulesets/${id}/toggle`);
  },
  execute: async (id) => {
    return api.post(`/rulesets/${id}/execute`);
  },
  preview: async (id) => {
    return api.post(`/rulesets/${id}/preview`);
  },
  getHistory: async (id, params = {}) => {
    const query = new URLSearchParams(params).toString();
    return api.get(`/rulesets/${id}/history?${query}`);
  },
  getExecutionDetails: async (logId) => {
    return api.get(`/rulesets/history/${logId}`);
  },
  duplicate: async (id) => {
    return api.post(`/rulesets/${id}/duplicate`);
  },
  executeForAsins: async (selectedAsins) => {
    return api.post('/rulesets/execute-for-asins', { selectedAsins });
  },
  // AI-assisted rule generation (NVIDIA NIM).
  // aiRoutes is mounted at /api/strategy in server.js, not /api/ai.
  aiGenerate: async (prompt, existingRules = [], context = {}) => {
    return api.post('/strategy/rules/generate', { prompt, existingRules, context });
  },
  aiExplain: async (rules) => {
    return api.post('/strategy/rules/explain', { rules });
  },
};

export const taskApi = {
    getAll: async (params = {}) => {
        return api.get('/tasks', params);
    },
    generate: async (asinIds) => {
        return api.post('/tasks/generate', { asinIds });
    },
    updateStatus: async (taskId, status, remarks) => {
        return api.put(`/tasks/${taskId}/status`, { status, remarks });
    },
    assign: async (taskId, userId) => {
        return api.put(`/tasks/${taskId}/assign`, { userId });
    },
    delete: async (taskId) => {
        return api.delete(`/tasks/${taskId}`);
    }
};

const reportJobsPath=kind=>{if(kind==='ads')return '/ads/export-jobs';if(kind==='gms')return '/export/gms-jobs';throw new Error('Unsupported report type');};
export const exportApi = {
    startExport: async (params) => {
        const res = await fetch(`${API_BASE}/export/start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
            body: JSON.stringify(params),
        });
        if (!res.ok) {
            const error = await res.json().catch(() => ({}));
            throw new Error(error.error || error.message || 'Export failed');
        }
        return res.json();
    },
    startGmsExport: async (params) => {
        const res = await fetch(`${API_BASE}/export/start-gms`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
            body: JSON.stringify(params),
        });
        if (!res.ok) {
            const error = await res.json().catch(() => ({}));
            throw new Error(error.error || error.message || 'Export failed');
        }
        return res.json();
    },
    getDownloads: async () => {
        const res = await fetch(`${API_BASE}/export/downloads`, {
            headers: { ...getAuthHeader() }
        });
        if (!res.ok) throw new Error('Failed to fetch downloads');
        return res.json();
    },
    // Canonical Ads artifacts are persisted separately from legacy Downloads.
    // Keep the security boundary and integrity checks at their original API.
    getReportDownloads: async (kind,{page=1,limit=50,signal}={}) => {
        const query=new URLSearchParams({page:String(page),limit:String(limit)});
        const res=await fetch(API_BASE+reportJobsPath(kind)+'?'+query,{
            credentials:'include',cache:'no-store',headers:{...getAuthHeader()},signal
        });
        return handleResponse(res,'Failed to load Report export history');
    },
    mutateReportDownload: async (kind,id,action) => {
        if(!['retry','cancel'].includes(action))throw new Error('Unsupported export action');
        return handleResponse(await fetch(API_BASE+reportJobsPath(kind)+'/'+encodeURIComponent(id)+'/'+action,{
            method:'POST',credentials:'include',headers:{'Content-Type':'application/json',...getAuthHeader()},body:'{}'
        }),'Unable to update Report export');
    },
    downloadReportFile: async (kind,id,{fileName,fileSize}={}) => {
        const res=await fetch(API_BASE+reportJobsPath(kind)+'/'+encodeURIComponent(id)+'/download',{
            credentials:'include',cache:'no-store',headers:{...getAuthHeader()}
        });
        if(!res.ok)return handleResponse(res,'Report download failed or file not ready');
        const format=exportResponseFormat(res.headers,fileName);
        const expectedSize=res.headers.get('x-export-file-size')||fileSize||(!res.headers.get('content-encoding')?res.headers.get('content-length'):null);
        return validateExportBlob(await res.blob(),format,expectedSize);
    },
    getAdsDownloads: (options) => exportApi.getReportDownloads('ads',options),
    mutateAdsDownload: (id,action) => exportApi.mutateReportDownload('ads',id,action),
    downloadAdsFile: (id,options) => exportApi.downloadReportFile('ads',id,options),
    queueGmsExport: async (body) => handleResponse(await fetch(API_BASE+reportJobsPath('gms'),{
        method:'POST',credentials:'include',headers:{'Content-Type':'application/json',...getAuthHeader()},body:JSON.stringify(body)
    }),'Unable to queue GMS export'),
    getFields: async () => {
        const res = await fetch(`${API_BASE}/export/fields`, {
            headers: { ...getAuthHeader() }
        });
        if (!res.ok) throw new Error('Failed to fetch export fields');
        return res.json();
    },
    getExportStatus: async (id) => {
        const res = await fetch(`${API_BASE}/export/status/${id}`, {
            headers: { ...getAuthHeader() }
        });
        if (!res.ok) throw new Error('Failed to fetch export status');
        return res.json();
    },
    downloadFile: async (id, {fileName,fileSize} = {}) => {
        const res = await fetch(`${API_BASE}/export/download/${encodeURIComponent(id)}`, {
            credentials:'include', cache:'no-store', headers: { ...getAuthHeader() }
        });
        if (!res.ok) return handleResponse(res,'Download failed or file not ready');
        const format=exportResponseFormat(res.headers,fileName);
        const expectedSize=res.headers.get('x-export-file-size') || fileSize || (!res.headers.get('content-encoding')?res.headers.get('content-length'):null);
        return validateExportBlob(await res.blob(),format,expectedSize);
    }
};

// ── Ads Intelligence ─────────────────────────────────────────────────────
// One module, three surfaces (Ads Manager, Ads Report, AI Analyst) over the
// scoped /api/ads endpoints. `adsRequest` keeps the structured error code
// (403 forbidden_seller, 422 no_data, 502 ai_unavailable) so the UI can
// explain *why* something is unavailable instead of showing a generic failure.

const cleanParams = (params = {}) => Object.entries(params).reduce((acc, [key, val]) => {
    if (val !== undefined && val !== null && val !== '') acc[key] = val;
    return acc;
}, {});

const adsRequest = async (path, { method = 'GET', params, body } = {}) => {
    const query = params ? new URLSearchParams(cleanParams(params)).toString() : '';
    const res = await fetch(`${API_BASE}${path}${query ? `?${query}` : ''}`, {
        method,
        headers: { ...getAuthHeader(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });

    let payload;
    try { payload = await res.json(); } catch { payload = null; }

    if (!res.ok || (payload && payload.success === false)) {
        const error = new Error(
            (payload && (payload.message || payload.error)) || `Ads request failed (${res.status})`
        );
        error.status = res.status;
        error.code = payload?.code || null;
        error.details = payload || null;
        throw error;
    }
    return payload;
};

export const adsApi = {
    /** KPIs, chart series, mixes, movers, efficiency, targets, freshness + rule insights. */
    getOverview: (params) => adsRequest('/ads/overview', { params }),
    /** Chart-only refresh (granularity switches, focus changes). */
    getSeries: (params) => adsRequest('/ads/series', { params }),
    /** Server-side paginated/sorted/filtered ASIN table. */
    getTable: (params) => adsRequest('/ads/table', { params }),
    /** Daily drill-down for one ASIN / parent ASIN. */
    getHistory: (params) => adsRequest('/ads/history', { params }),
    /** Scope-aware seller/brand/category options. */
    getFilterOptions: (params) => adsRequest('/ads/filter-options', { params }),
    /** Month-by-month performance vs ADS/ACoS targets. */
    getReport: (params) => adsRequest('/ads/report', { params }),
    /** Deterministic rules only — no LLM, no cost. */
    getInsights: (params) => adsRequest('/ads/insights', { params }),
    /** On-demand LLM narrative over the server-side digest. */
    generateAiReview: (body = {}) => adsRequest('/ads/ai-review', { method: 'POST', body }),
    /** Thresholds/labels so the UI can explain its own rules. */
    getMeta: () => adsRequest('/ads/meta'),
    /** Queued XLSX export (requires adsreport_export). */
    exportData: (params = {}) => api.post('/export/start-ads', cleanParams(params)),
    /** Ads workbook upload (requires adsreport_import). */
    uploadData: (formData) => api.post('/upload/upload-ads', formData),

    // ── Saved views (filter presets) ────────────────────────────────────
    listSavedViews: () => adsRequest('/ads/saved-views'),
    createSavedView: (body) => adsRequest('/ads/saved-views', { method: 'POST', body }),
    deleteSavedView: (id) => adsRequest(`/ads/saved-views/${id}`, { method: 'DELETE' }),

    // ── ASIN flags (personal annotations) ───────────────────────────────
    setFlag: (key, body) => adsRequest(`/ads/table/${encodeURIComponent(key)}/flag`, { method: 'POST', body }),
    listFlags: () => adsRequest('/ads/table/flags'),
    deleteFlag: (id) => adsRequest(`/ads/table/flags/${id}`, { method: 'DELETE' }),

    // ── User preferences ────────────────────────────────────────────────
    getUserPrefs: () => adsRequest('/ads/user-prefs'),
    upsertUserPrefs: (body) => adsRequest('/ads/user-prefs', { method: 'PUT', body }),

    // ── Export status (ads-scoped) ──────────────────────────────────────
    getExportStatus: (id) => adsRequest(`/ads/export/${id}/status`),

    // Back-compat aliases (legacy callers / bookmarked call sites).
    getAdsManagerData: (params = {}) => adsRequest('/ads/overview', { params: cleanParams(params) }),
    exportAdsManagerData: (params = {}) => api.post('/export/start-ads', cleanParams(params)),
};

export const targetsApi = {
    getAll: async () => {
        return cachedFetch('targets', async () => {
            const res = await fetch(`${API_BASE}/targets`, { headers: { ...getAuthHeader() } });
            if (!res.ok) throw new Error('Failed to fetch targets');
            return res.json();
        }, 60 * 1000); // 1 min TTL
    },
    create: async (targets) => {
        const res = await fetch(`${API_BASE}/targets`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
            body: JSON.stringify({ targets })
        });
        if (!res.ok) throw new Error('Failed to save targets');
        invalidateCachePattern('targets');
        return res.json();
    },
    update: async (targetId, totalTargetValue, breakdowns, opts = {}) => {
        const res = await fetch(`${API_BASE}/targets`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
            body: JSON.stringify({ targetId, totalTargetValue, breakdowns }),
            signal: opts.signal
        });
        if (!res.ok) throw new Error('Failed to update target');
        invalidateCachePattern('targets');
        return res.json();
    },
    updateBulk: async (updates) => {
        const res = await fetch(`${API_BASE}/targets`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
            body: JSON.stringify({ updates })
        });
        if (!res.ok) throw new Error('Failed to update targets');
        invalidateCachePattern('targets');
        return res.json();
    },
    updateAchievements: async (updates) => {
        const res = await fetch(`${API_BASE}/targets/achievements`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
            body: JSON.stringify({ updates })
        });
        if (!res.ok) throw new Error('Failed to save overrides');
        invalidateCachePattern('targets');
        return res.json();
    },
    delete: async (id) => {
        const res = await fetch(`${API_BASE}/targets/${id}`, {
            method: 'DELETE',
            headers: { ...getAuthHeader() }
        });
        if (!res.ok) throw new Error('Failed to delete target');
        invalidateCachePattern('targets');
        return res.json();
    },
    deleteBulk: async (ids) => {
        const res = await fetch(`${API_BASE}/targets/bulk`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
            body: JSON.stringify({ ids })
        });
        if (!res.ok) throw new Error('Failed to delete selected targets');
        invalidateCachePattern('targets');
        return res.json();
    }
};

export const gmsApi = {
  filters: async ({signal}={}) => handleResponse(await fetch(API_BASE+'/upload/gms-filters',{
    credentials:'include',cache:'no-store',headers:{...getAuthHeader()},signal,
  }), 'Failed to load GMS report filters'),
  analytics: async (params, {signal} = {}) => handleResponse(await fetch(API_BASE + '/upload/gms-analytics', {
    method:'POST', credentials:'include', headers:{'Content-Type':'application/json', ...getAuthHeader()}, body:JSON.stringify(params), signal,
  }), 'Failed to load GMS analytics'),
  previewImport: async (file, onProgress) => {
    const formData = new FormData();
    formData.append('file', file);
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', API_BASE + '/upload/gms-imports');
      xhr.withCredentials = true;
      xhr.timeout = 900000;
      xhr.ontimeout = () => reject(new Error('Validation timed out. Check import history before retrying.'));
      xhr.upload.onprogress = event => {
        if (event.lengthComputable && onProgress) onProgress(Math.round(event.loaded / event.total * 100));
      };
      xhr.onload = () => {
        let data;
        try { data = JSON.parse(xhr.responseText); }
        catch (_) { reject(new Error('Invalid response from import server')); return; }
        if (xhr.status >= 200 && xhr.status < 300 && data.success && data.data?.id) resolve(data);
        else reject(new Error(data.message || 'Report validation failed'));
      };
      xhr.onerror = () => reject(new Error('Network error during report upload'));
      xhr.onabort = () => reject(new Error('Report upload cancelled'));
      xhr.send(formData);
    });
  },
  downloadImportIssues: async (id,format) => {
    const res=await fetch(API_BASE+'/upload/gms-imports/'+encodeURIComponent(id)+'/errors?format='+encodeURIComponent(format),{credentials:'include'});
    if(!res.ok)return handleResponse(res,'Unable to download the error report');
    const disposition=res.headers.get('content-disposition')||'';
    const filename=/filename="?([^";]+)"?/i.exec(disposition)?.[1] || 'gms_error_report.'+format;
    return {blob:await res.blob(),filename};
  },
  listImports: async ({signal} = {}) => handleResponse(await fetch(API_BASE + '/upload/gms-imports', {credentials:'include',signal}), 'Import history unavailable'),
  getImport: async (id, {signal} = {}) => handleResponse(await fetch(API_BASE + '/upload/gms-imports/' + encodeURIComponent(id), {credentials:'include',signal}), 'Import status unavailable'),
  confirmImport: async id => handleResponse(await fetch(API_BASE + '/upload/gms-imports/' + encodeURIComponent(id) + '/confirm', {method:'POST',credentials:'include'}), 'Import confirmation failed'),
  cancelImport: async id => handleResponse(await fetch(API_BASE + '/upload/gms-imports/' + encodeURIComponent(id) + '/cancel', {method:'POST',credentials:'include'}), 'Import cancellation failed'),

  getAll: async (params = {}, { signal } = {}) => {
    const qs = new URLSearchParams(params).toString();
    const url = qs ? `${API_BASE}/upload/gms-data?${qs}` : `${API_BASE}/upload/gms-data`;
    const res = await fetch(url, {
      headers: { ...getAuthHeader() },
      signal
    });
    return handleResponse(res, 'Failed to fetch GMS data');
  },

  getAsins: async ({ signal } = {}) => {
    const res = await fetch(`${API_BASE}/upload/gms-asins`, {
      headers: { ...getAuthHeader() },
      signal
    });
    return handleResponse(res, 'Failed to fetch GMS ASINs');
  },

  clearAll: async () => {
    const res = await fetch(`${API_BASE}/upload/gms-clear`, {
      method: 'POST',
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) throw new Error('Failed to clear GMS data');
    return res.json();
  }
};

/**
 * Keyword Research.
 *
 * The list endpoints return the whole enriched payload (products + market
 * analytics + catalog flags + rule-based insights); the export endpoint posts
 * back the dataset the page is currently showing and streams an XLSX, so the
 * file always matches the screen and costs no extra upstream calls.
 */
const kwClean = (params = {}) => Object.fromEntries(
  Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')
);

const kwError = async (res, fallback) => {
  let message = fallback;
  try {
    const body = await res.json();
    if (body?.error) message = body.error;
    if (body?.message) message = body.message;
    const err = new Error(message);
    err.status = res.status;
    err.code = body?.code;
    err.assignedSellers = body?.assignedSellers;
    throw err;
  } catch (e) {
    if (e instanceof Error && e.message !== fallback) throw e;
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }
};

export const keywordApi = {
  search: async (params = {}) => {
    const query = new URLSearchParams(kwClean(params)).toString();
    const res = await fetch(`${API_BASE}/keywords/search?${query}`, { headers: { ...getAuthHeader() } });
    if (!res.ok) return kwError(res, 'Keyword search failed');
    return res.json();
  },

  batchSearch: async (payload = {}) => {
    const res = await fetch(`${API_BASE}/keywords/batch-search`, {
      method: 'POST',
      headers: { ...getAuthHeader(), 'Content-Type': 'application/json' },
      body: JSON.stringify(kwClean(payload)),
    });
    if (!res.ok) return kwError(res, 'Batch search failed');
    return res.json();
  },

  getCategories: async () => {
    const res = await fetch(`${API_BASE}/keywords/categories`, { headers: { ...getAuthHeader() } });
    if (!res.ok) return kwError(res, 'Failed to fetch categories');
    return res.json();
  },

  getMeta: async () => {
    const res = await fetch(`${API_BASE}/keywords/meta`, { headers: { ...getAuthHeader() } });
    if (!res.ok) return kwError(res, 'Failed to fetch keyword metadata');
    return res.json();
  },

  /** Downloads the workbook for whatever the page is showing (needs keywords_export). */
  export: async ({ kind = 'single', dataset, label } = {}) => {
    const res = await fetch(`${API_BASE}/keywords/export`, {
      method: 'POST',
      headers: { ...getAuthHeader(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, dataset, label }),
    });
    if (!res.ok) return kwError(res, 'Export failed');

    const disposition = res.headers.get('Content-Disposition') || '';
    const match = /filename="?([^";]+)"?/i.exec(disposition);
    const blob = await res.blob();
    return { blob, fileName: match ? match[1] : `keyword-research-${Date.now()}.xlsx` };
  },

  /** keywords_manage: drop the shared snapshot cache. */
  clearCache: async () => {
    const res = await fetch(`${API_BASE}/keywords/cache/clear`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) return kwError(res, 'Failed to clear the cache');
    return res.json();
  },
};

export const keywordAnalysisApi = {
  analyze: async (params = {}) => {
    const query = new URLSearchParams(kwClean(params)).toString();
    const res = await fetch(`${API_BASE}/keyword-analysis/analyze?${query}`, { headers: { ...getAuthHeader() } });
    if (!res.ok) return kwError(res, 'Keyword analysis failed');
    return res.json();
  }
};

// Playwright Scraper API (replaces Octoparse)
export const scraperApi = {
  getHealth: async () => {
    const res = await fetch(`${API_BASE}/scraper/health`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Scraper health check failed');
    return res.json();
  },

  testScrape: async (asin) => {
    const res = await fetch(`${API_BASE}/scraper/test`, {
      method: 'POST',
      headers: { ...getAuthHeader(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ asin }),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Test scrape failed');
    }
    return res.json();
  },

  startScrape: async ({ sellerId, asinIds = [], onlyMissing = false }) => {
    const res = await fetch(`${API_BASE}/scraper/scrape/start`, {
      method: 'POST',
      headers: { ...getAuthHeader(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ sellerId, asinIds, onlyMissing }),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to start scrape job');
    }
    return res.json();
  },

  startBulkScrape: async (asinIds = []) => {
    const res = await fetch(`${API_BASE}/scraper/scrape/start-bulk`, {
      method: 'POST',
      headers: { ...getAuthHeader(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ asinIds }),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to start bulk scrape');
    }
    return res.json();
  },

  getJobStatus: async (jobId) => {
    const res = await fetch(`${API_BASE}/scraper/scrape/status/${jobId}`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch job status');
    return res.json();
  },

  cancelJob: async (jobId) => {
    const res = await fetch(`${API_BASE}/scraper/scrape/cancel/${jobId}`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to cancel job');
    }
    return res.json();
  },

  retryJob: async (jobId) => {
    const res = await fetch(`${API_BASE}/scraper/scrape/retry/${jobId}`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to retry job');
    }
    return res.json();
  },

  getJobs: async ({ limit = 20, status } = {}) => {
    const params = new URLSearchParams();
    params.set('limit', limit);
    if (status) params.set('status', status);
    const res = await fetch(`${API_BASE}/scraper/jobs?${params.toString()}`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch jobs');
    return res.json();
  },

  getJobDetails: async (jobId) => {
    const res = await fetch(`${API_BASE}/scraper/jobs/${jobId}/details`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch job details');
    return res.json();
  },

  getStats: async () => {
    const res = await fetch(`${API_BASE}/scraper/stats`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch scraper stats');
    return res.json();
  },

  getSellersSummary: async () => {
    const res = await fetch(`${API_BASE}/scraper/sellers/summary`, {
      headers: { ...getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to fetch sellers summary');
    return res.json();
  },

  syncSeller: async (sellerId, { asinIds = [], onlyMissing = false } = {}) => {
    const res = await fetch(`${API_BASE}/scraper/sync-seller/${sellerId}`, {
      method: 'POST',
      headers: { ...getAuthHeader(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ asinIds, onlyMissing }),
    });
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || 'Failed to start seller sync');
    }
    return res.json();
  },

  getSyncStatus: async (sellerId) => {
      const res = await fetch(`${API_BASE}/scraper/sync-status/${sellerId}`, {
        headers: { ...getAuthHeader() },
      });
      if (!res.ok) throw new Error('Failed to fetch sync status');
      return res.json();
    },

    getAdaptiveConcurrency: async () => {
      const res = await fetch(`${API_BASE}/scraper/adaptive-concurrency`, {
        headers: { ...getAuthHeader() },
      });
      if (!res.ok) throw new Error('Failed to fetch adaptive concurrency stats');
      return res.json();
    },
  };
