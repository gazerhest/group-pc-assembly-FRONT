/**
 * RIG//OS Reactive Application State & Persistence
 * Persists auth, currency, crtEnabled, builder, and compare slices under rigos_* keys.
 */

export const SINGLE_SLOT_ROLES = ['cpu', 'motherboard', 'cooler', 'psu', 'case'];
export const MULTI_SLOT_ROLES = ['ram', 'gpu', 'storage'];
export const BUILDER_SLOTS = [
  'CPU',
  'Motherboard',
  'Cooler',
  'RAM',
  'GPU',
  'Storage',
  'PSU',
  'Case',
];

const STORAGE_KEYS = {
  auth: 'rigos_auth',
  currency: 'rigos_currency',
  crtEnabled: 'rigos_crt',
  builder: 'rigos_builder',
  compare: 'rigos_compare',
};

const VALID_CURRENCIES = new Set(['BOTH', 'USD', 'UAH']);

function readStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function normalizeRole(part) {
  if (!part) return '';
  if (typeof part.category === 'string') {
    return part.category.trim().toLowerCase();
  }
  return part.category?.name?.trim().toLowerCase() || '';
}

function extractCategoryName(part) {
  if (!part) return null;
  if (typeof part.category === 'string') {
    return part.category.trim() || null;
  }
  return part.category?.name?.trim() || null;
}

export function decodeJwtPayload(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    let base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = base64.length % 4;
    if (pad) base64 += '='.repeat(4 - pad);
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    const json = new TextDecoder().decode(bytes);
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function loadInitialAuth() {
  const saved = readStorage(STORAGE_KEYS.auth, null);
  if (!saved || typeof saved !== 'object') {
    return { access: null, refresh: null, user: null };
  }
  const access = typeof saved.access === 'string' ? saved.access : null;
  const refresh = typeof saved.refresh === 'string' ? saved.refresh : null;
  const rawUser = saved.user && typeof saved.user === 'object' ? saved.user : null;
  return {
    access,
    refresh,
    user: enrichUserFromToken(access, rawUser),
  };
}

function loadInitialCurrency() {
  const saved = readStorage(STORAGE_KEYS.currency, 'BOTH');
  return typeof saved === 'string' && VALID_CURRENCIES.has(saved.toUpperCase())
    ? saved.toUpperCase()
    : 'BOTH';
}

function loadInitialCrt() {
  const saved = readStorage(STORAGE_KEYS.crtEnabled, true);
  return typeof saved === 'boolean' ? saved : true;
}

function loadInitialBuilder() {
  const saved = readStorage(STORAGE_KEYS.builder, null);
  if (!saved || typeof saved !== 'object') {
    return { editingBuildId: null, title: '', is_public: true, items: [] };
  }
  const items = Array.isArray(saved.items)
    ? saved.items
        .filter((it) => it && it.part && it.part.id !== undefined)
        .map((it) => ({
          part: it.part,
          quantity: Math.max(1, Math.floor(Number(it.quantity) || 1)),
        }))
    : [];
  return {
    editingBuildId: saved.editingBuildId ?? null,
    title: typeof saved.title === 'string' ? saved.title : '',
    is_public: typeof saved.is_public === 'boolean' ? saved.is_public : true,
    items,
  };
}

function loadInitialCompare() {
  const saved = readStorage(STORAGE_KEYS.compare, null);
  if (!saved || typeof saved !== 'object') {
    return { partIds: [], partCategory: null, buildIds: [] };
  }
  const partIds = Array.isArray(saved.partIds)
    ? [...new Set(saved.partIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  const buildIds = Array.isArray(saved.buildIds)
    ? [...new Set(saved.buildIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  return {
    partIds,
    partCategory:
      partIds.length > 0 && typeof saved.partCategory === 'string'
        ? saved.partCategory
        : null,
    buildIds,
  };
}

export const state = {
  auth: loadInitialAuth(),
  currency: loadInitialCurrency(),
  crtEnabled: loadInitialCrt(),
  nbuRate: null,
  categories: [],
  manufacturers: [],
  builder: loadInitialBuilder(),
  compare: loadInitialCompare(),
};

const listeners = new Set();

export function subscribe(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notify(topic = 'all') {
  for (const fn of listeners) {
    try {
      fn(topic, state);
    } catch (err) {
      console.error(`[RIG//OS state] subscriber error (${topic}):`, err);
    }
  }
}

function enrichUserFromToken(access, user) {
  const payload = decodeJwtPayload(access);
  if (!payload) return user || null;
  const base = user && typeof user === 'object' ? { ...user } : {};
  if (base.id === undefined && payload.user_id !== undefined) {
    base.id = payload.user_id;
  }
  if (!base.username && payload.username) {
    base.username = payload.username;
  }
  if (payload.is_staff !== undefined) {
    base.is_staff = Boolean(payload.is_staff);
  }
  if (payload.is_superuser !== undefined) {
    base.is_superuser = Boolean(payload.is_superuser);
  }
  return Object.keys(base).length > 0 ? base : null;
}

export function setAuth({ access = null, refresh = null, user = null } = {}) {
  state.auth = {
    access: access || null,
    refresh: refresh || null,
    user: enrichUserFromToken(access, user),
  };
  writeStorage(STORAGE_KEYS.auth, state.auth);
  notify('auth');
}

export function updateTokens({ access, refresh } = {}) {
  if (access !== undefined) {
    state.auth.access = access || null;
  }
  if (refresh !== undefined) {
    state.auth.refresh = refresh || null;
  }
  state.auth.user = enrichUserFromToken(state.auth.access, state.auth.user);
  writeStorage(STORAGE_KEYS.auth, state.auth);
  notify('auth');
}

export function clearAuth() {
  state.auth = { access: null, refresh: null, user: null };
  writeStorage(STORAGE_KEYS.auth, state.auth);
  notify('auth');
}

export function isAuthenticated() {
  return Boolean(state.auth && state.auth.access);
}

export function isStaffUser() {
  return Boolean(
    isAuthenticated() &&
      (state.auth?.user?.is_staff === true || state.auth?.user?.is_superuser === true)
  );
}

export function setCurrency(mode) {
  const normalized = typeof mode === 'string' ? mode.toUpperCase() : 'BOTH';
  state.currency = VALID_CURRENCIES.has(normalized) ? normalized : 'BOTH';
  writeStorage(STORAGE_KEYS.currency, state.currency);
  notify('currency');
}

export function toggleCrt() {
  state.crtEnabled = !state.crtEnabled;
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('crt-on', state.crtEnabled);
  }
  writeStorage(STORAGE_KEYS.crtEnabled, state.crtEnabled);
  notify('crt');
  return state.crtEnabled;
}

export function setCatalogMeta(categories = [], manufacturers = []) {
  state.categories = Array.isArray(categories) ? categories : [];
  state.manufacturers = Array.isArray(manufacturers) ? manufacturers : [];
  notify('catalogMeta');
}

export function updateNbuRateFromPart(part) {
  if (!part) return;
  if (Array.isArray(part)) {
    for (const item of part) {
      updateNbuRateFromPart(item);
      if (state.nbuRate) break;
    }
    return;
  }

  let computed = null;
  if (part.nbu_rate !== undefined && part.nbu_rate !== null) {
    const r = Number(part.nbu_rate);
    if (Number.isFinite(r) && r > 0) computed = r;
  } else {
    const usd = Number(part.price ?? part.unit_price ?? part.total_price);
    const uah = Number(part.price_uah ?? part.unit_price_uah ?? part.total_price_uah);
    if (Number.isFinite(usd) && usd > 0 && Number.isFinite(uah) && uah > 0) {
      computed = Math.round((uah / usd) * 10000) / 10000;
    }
  }

  if (computed !== null && computed !== state.nbuRate) {
    state.nbuRate = computed;
    notify('nbuRate');
  }
}

function persistBuilder() {
  writeStorage(STORAGE_KEYS.builder, state.builder);
}

export function addBuilderPart(part) {
  if (!part || part.id === undefined) return;
  const partId = Number(part.id);
  const role = normalizeRole(part);

  if (SINGLE_SLOT_ROLES.includes(role)) {
    const existingIdx = state.builder.items.findIndex(
      (it) => normalizeRole(it.part) === role
    );
    if (existingIdx !== -1) {
      state.builder.items[existingIdx] = { part, quantity: 1 };
    } else {
      state.builder.items.push({ part, quantity: 1 });
    }
  } else {
    const existing = state.builder.items.find(
      (it) => Number(it.part.id) === partId
    );
    if (existing) {
      existing.part = part;
      existing.quantity = Math.max(1, Number(existing.quantity) || 1) + 1;
    } else {
      state.builder.items.push({ part, quantity: 1 });
    }
  }

  updateNbuRateFromPart(part);
  persistBuilder();
  notify('builder');
}

export function setBuilderPartQuantity(partId, qty) {
  const id = Number(partId);
  const idx = state.builder.items.findIndex((it) => Number(it.part.id) === id);
  if (idx === -1) return;

  const parsedQty = Math.floor(Number(qty));
  if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
    state.builder.items.splice(idx, 1);
  } else {
    const role = normalizeRole(state.builder.items[idx].part);
    state.builder.items[idx].quantity = SINGLE_SLOT_ROLES.includes(role)
      ? 1
      : parsedQty;
  }

  persistBuilder();
  notify('builder');
}

export function removeBuilderPart(partId) {
  const id = Number(partId);
  const next = state.builder.items.filter((it) => Number(it.part.id) !== id);
  if (next.length !== state.builder.items.length) {
    state.builder.items = next;
    persistBuilder();
    notify('builder');
  }
}

export function clearBuilder() {
  state.builder = {
    editingBuildId: null,
    title: '',
    is_public: true,
    items: [],
  };
  persistBuilder();
  notify('builder');
}

export function setBuilderMeta(patch = {}) {
  if (!patch || typeof patch !== 'object') return;
  if ('editingBuildId' in patch) state.builder.editingBuildId = patch.editingBuildId;
  if ('title' in patch) state.builder.title = String(patch.title ?? '');
  if ('is_public' in patch) state.builder.is_public = Boolean(patch.is_public);
  persistBuilder();
  notify('builder');
}

export function setBuilderItems(items = []) {
  const normalized = [];
  if (Array.isArray(items)) {
    for (const entry of items) {
      if (!entry || !entry.part || entry.part.id === undefined) continue;
      const role = normalizeRole(entry.part);
      const rawQty = Math.max(1, Math.floor(Number(entry.quantity) || 1));
      normalized.push({
        part: entry.part,
        quantity: SINGLE_SLOT_ROLES.includes(role) ? 1 : rawQty,
      });
    }
  }
  state.builder.items = normalized;
  persistBuilder();
  notify('builder');
}

export function getBuilderSelectedIds() {
  const ids = [];
  for (const item of state.builder.items) {
    const id = Number(item.part?.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    const qty = Math.max(1, Math.floor(Number(item.quantity) || 1));
    for (let i = 0; i < qty; i += 1) {
      ids.push(id);
    }
  }
  return ids;
}

function persistCompare() {
  writeStorage(STORAGE_KEYS.compare, state.compare);
}

export function toggleComparePart(part) {
  if (!part || part.id === undefined) {
    return { ok: false, action: 'invalid', message: 'Invalid part selected.' };
  }

  const partId = Number(part.id);
  const categoryName = extractCategoryName(part);
  const existingIdx = state.compare.partIds.indexOf(partId);

  if (existingIdx !== -1) {
    state.compare.partIds.splice(existingIdx, 1);
    if (state.compare.partIds.length === 0) {
      state.compare.partCategory = null;
    }
    persistCompare();
    notify('compare');
    return { ok: true, action: 'removed' };
  }

  if (
    state.compare.partIds.length > 0 &&
    state.compare.partCategory &&
    categoryName &&
    state.compare.partCategory.toLowerCase() !== categoryName.toLowerCase()
  ) {
    return {
      ok: false,
      action: 'mismatch',
      message:
        'Compare supports parts from the same category only. Clear compare list first.',
    };
  }

  state.compare.partIds.push(partId);
  if (!state.compare.partCategory && categoryName) {
    state.compare.partCategory = categoryName;
  }
  persistCompare();
  notify('compare');
  return { ok: true, action: 'added' };
}

export function removeComparePart(partId) {
  const id = Number(partId);
  const next = state.compare.partIds.filter((pid) => pid !== id);
  if (next.length !== state.compare.partIds.length) {
    state.compare.partIds = next;
    if (next.length === 0) {
      state.compare.partCategory = null;
    }
    persistCompare();
    notify('compare');
  }
}

export function clearCompareParts() {
  state.compare.partIds = [];
  state.compare.partCategory = null;
  persistCompare();
  notify('compare');
}

export function toggleCompareBuild(buildId) {
  const id = Number(buildId);
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, action: 'invalid', message: 'Invalid build ID.' };
  }
  const idx = state.compare.buildIds.indexOf(id);
  if (idx !== -1) {
    state.compare.buildIds.splice(idx, 1);
    persistCompare();
    notify('compare');
    return { ok: true, action: 'removed' };
  }
  state.compare.buildIds.push(id);
  persistCompare();
  notify('compare');
  return { ok: true, action: 'added' };
}

export function removeCompareBuild(buildId) {
  const id = Number(buildId);
  const next = state.compare.buildIds.filter((bid) => bid !== id);
  if (next.length !== state.compare.buildIds.length) {
    state.compare.buildIds = next;
    persistCompare();
    notify('compare');
  }
}

export function clearCompareBuilds() {
  state.compare.buildIds = [];
  persistCompare();
  notify('compare');
}

// Sync initial CRT class immediately if DOM is ready
if (typeof document !== 'undefined' && document.body) {
  document.body.classList.toggle('crt-on', state.crtEnabled);
}
