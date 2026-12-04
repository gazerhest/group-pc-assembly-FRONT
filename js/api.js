/**
 * RIG//OS REST API Client
 * Handles JWT bearer authentication, single-flight token refresh on 401,
 * clean 204 responses, and structured ApiError parsing.
 */

import { state, updateTokens, clearAuth } from './state.js';

const DEFAULT_API_BASE = 'http://127.0.0.1:8000/api/v1';
const API_BASE_STORAGE_KEY = 'rigos_api_base';

function normalizeBaseUrl(url) {
  if (!url || typeof url !== 'string') return DEFAULT_API_BASE;
  const trimmed = url.trim().replace(/\/+$/, '');
  return trimmed || DEFAULT_API_BASE;
}

function readStoredApiBase() {
  try {
    return normalizeBaseUrl(localStorage.getItem(API_BASE_STORAGE_KEY));
  } catch {
    return DEFAULT_API_BASE;
  }
}

export let API_BASE = readStoredApiBase();

export function setApiBase(url) {
  API_BASE = normalizeBaseUrl(url);
  try {
    localStorage.setItem(API_BASE_STORAGE_KEY, API_BASE);
  } catch {
    // Ignore storage errors
  }
  return API_BASE;
}

export class ApiError extends Error {
  constructor(message, status = 0, details = null, raw = null) {
    super(message || 'API request failed');
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
    this.raw = raw;
  }
}

function buildQueryString(params) {
  if (!params || typeof params !== 'object') return '';
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      sp.set(key, value.join(','));
    } else {
      sp.set(key, String(value));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

async function parseResponseBody(res) {
  if (res.status === 204 || res.status === 205) return null;
  const contentType = res.headers.get('content-type') || '';
  const text = await res.text();
  if (!text) return null;
  if (contentType.includes('application/json')) {
    try {
      return JSON.parse(text);
    } catch {
      return { rawText: text };
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    return { rawText: text };
  }
}

function buildApiError(status, statusText, data) {
  if (data && typeof data === 'object') {
    const message =
      data.error ||
      data.detail ||
      data.message ||
      (typeof data.rawText === 'string' && data.rawText.slice(0, 200)) ||
      `HTTP ${status} ${statusText || ''}`.trim();

    let details = data.details ?? null;
    if (!details && !data.error && !data.detail && !data.rawText) {
      const keys = Object.keys(data);
      if (keys.length > 0) details = data;
    }
    return new ApiError(String(message), status, details, data);
  }

  return new ApiError(
    `HTTP ${status} ${statusText || 'Error'}`.trim(),
    status,
    null,
    data
  );
}

let activeRefreshPromise = null;

async function performTokenRefresh() {
  if (activeRefreshPromise) return activeRefreshPromise;

  const refreshToken = state.auth?.refresh;
  if (!refreshToken) {
    clearAuth();
    throw new ApiError('Session expired. Please log in again.', 401);
  }

  activeRefreshPromise = (async () => {
    try {
      const res = await fetch(`${API_BASE}/auth/refresh/`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ refresh: refreshToken }),
      });

      const data = await parseResponseBody(res);
      if (!res.ok || !data?.access) {
        clearAuth();
        throw buildApiError(res.status, res.statusText, data);
      }

      updateTokens({
        access: data.access,
        refresh: data.refresh || refreshToken,
      });
      return data;
    } catch (err) {
      clearAuth();
      if (err instanceof ApiError) throw err;
      throw new ApiError(
        'Session refresh failed. Please log in again.',
        401,
        null,
        err
      );
    } finally {
      activeRefreshPromise = null;
    }
  })();

  return activeRefreshPromise;
}

async function request(path, options = {}) {
  const {
    method = 'GET',
    params = null,
    body = undefined,
    skipAuth = false,
    headers = {},
    _retried = false,
  } = options;

  const url = `${API_BASE}${path}${buildQueryString(params)}`;
  const reqHeaders = {
    Accept: 'application/json',
    ...headers,
  };

  if (!skipAuth && state.auth?.access) {
    reqHeaders.Authorization = `Bearer ${state.auth.access}`;
  }

  const fetchOpts = {
    method,
    headers: reqHeaders,
  };

  if (body !== undefined) {
    if (body instanceof FormData) {
      fetchOpts.body = body;
    } else {
      reqHeaders['Content-Type'] = 'application/json';
      fetchOpts.body = JSON.stringify(body);
    }
  }

  let res;
  try {
    res = await fetch(url, fetchOpts);
  } catch (networkErr) {
    throw new ApiError(
      `Network error: unable to reach ${API_BASE}`,
      0,
      null,
      networkErr
    );
  }

  const isAuthEndpoint = path.startsWith('/auth/');
  if (
    res.status === 401 &&
    !_retried &&
    !skipAuth &&
    !isAuthEndpoint &&
    state.auth?.refresh
  ) {
    await performTokenRefresh();
    return request(path, { ...options, _retried: true });
  }

  const data = await parseResponseBody(res);

  if (!res.ok) {
    throw buildApiError(res.status, res.statusText, data);
  }

  return data;
}

function formatIdsParam(ids) {
  if (Array.isArray(ids)) return ids.join(',');
  return ids;
}

export const api = {
  // --- Authentication ---
  register(payload) {
    return request('/auth/register/', {
      method: 'POST',
      body: payload,
      skipAuth: true,
    });
  },

  login(usernameOrPayload, password) {
    const body =
      typeof usernameOrPayload === 'string'
        ? { username: usernameOrPayload, password }
        : usernameOrPayload;
    return request('/auth/login/', {
      method: 'POST',
      body,
      skipAuth: true,
    });
  },

  refresh(refreshToken) {
    const token =
      typeof refreshToken === 'string'
        ? refreshToken
        : refreshToken?.refresh || state.auth?.refresh;
    return request('/auth/refresh/', {
      method: 'POST',
      body: { refresh: token },
      skipAuth: true,
    });
  },

  logout(refreshToken) {
    const token =
      typeof refreshToken === 'string'
        ? refreshToken
        : refreshToken?.refresh || state.auth?.refresh;
    return request('/auth/logout/', {
      method: 'POST',
      body: { refresh: token },
    });
  },

  // --- Categories ---
  getCategories() {
    return request('/categories/');
  },

  getCategory(id) {
    return request(`/categories/${id}/`);
  },

  createCategory(data) {
    return request('/categories/', { method: 'POST', body: data });
  },

  updateCategory(id, data) {
    return request(`/categories/${id}/`, { method: 'PUT', body: data });
  },

  deleteCategory(id) {
    return request(`/categories/${id}/`, { method: 'DELETE' });
  },

  // --- Manufacturers ---
  getManufacturers() {
    return request('/manufacturers/');
  },

  getManufacturer(id) {
    return request(`/manufacturers/${id}/`);
  },

  createManufacturer(data) {
    return request('/manufacturers/', { method: 'POST', body: data });
  },

  updateManufacturer(id, data) {
    return request(`/manufacturers/${id}/`, { method: 'PUT', body: data });
  },

  deleteManufacturer(id) {
    return request(`/manufacturers/${id}/`, { method: 'DELETE' });
  },

  // --- Parts ---
  getParts(params = {}) {
    return request('/parts/', { params });
  },

  getPart(id) {
    return request(`/parts/${id}/`);
  },

  createPart(data) {
    return request('/parts/', { method: 'POST', body: data });
  },

  updatePart(id, data) {
    return request(`/parts/${id}/`, { method: 'PUT', body: data });
  },

  patchPart(id, data) {
    return request(`/parts/${id}/`, { method: 'PATCH', body: data });
  },

  deletePart(id) {
    return request(`/parts/${id}/`, { method: 'DELETE' });
  },

  compareParts(ids) {
    return request('/parts/compare/', {
      params: { ids: formatIdsParam(ids) },
    });
  },

  getCompatibleParts(params = {}) {
    const query = { ...params };
    if (Array.isArray(query.selected_ids)) {
      query.selected_ids = query.selected_ids.join(',');
    }
    return request('/parts/compatible/', { params: query });
  },

  // --- Reviews ---
  getPartReviews(partId, params = {}) {
    return request(`/parts/${partId}/reviews/`, { params });
  },

  createReview(partId, data) {
    return request(`/parts/${partId}/reviews/`, {
      method: 'POST',
      body: data,
    });
  },

  deleteReview(reviewId) {
    return request(`/reviews/${reviewId}/`, { method: 'DELETE' });
  },

  // --- Builds ---
  getBuilds(params = {}) {
    return request('/builds/', { params });
  },

  getBuild(id) {
    return request(`/builds/${id}/`);
  },

  createBuild(data) {
    return request('/builds/', { method: 'POST', body: data });
  },

  updateBuild(id, data) {
    return request(`/builds/${id}/`, { method: 'PUT', body: data });
  },

  patchBuild(id, data) {
    return request(`/builds/${id}/`, { method: 'PATCH', body: data });
  },

  deleteBuild(id) {
    return request(`/builds/${id}/`, { method: 'DELETE' });
  },

  checkBuild(itemsOrPayload) {
    const body = Array.isArray(itemsOrPayload)
      ? { items: itemsOrPayload }
      : itemsOrPayload;
    return request('/builds/check/', { method: 'POST', body });
  },

  compareBuilds(ids) {
    return request('/builds/compare/', {
      params: { ids: formatIdsParam(ids) },
    });
  },

  getSharedBuild(shareToken) {
    return request(`/builds/share/${encodeURIComponent(shareToken)}/`);
  },
};
