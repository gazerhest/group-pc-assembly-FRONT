/**
 * RIG//OS v2.6 Main Application Bootstrapper, Telemetry Shell & Hash Router
 */

import { api, API_BASE, setApiBase } from './api.js';
import {
  state,
  subscribe,
  isAuthenticated,
  setCurrency,
  toggleCrt,
  setCatalogMeta,
  updateNbuRateFromPart,
} from './state.js';
import { escapeHtml, showToast, openModal, closeModal } from './ui.js';
import { renderCatalogView } from './views/catalog.js';
import { renderBuilderView } from './views/builder.js';
import { renderBuildsView, renderSharedBuildView } from './views/builds.js';
import { renderCompareView } from './views/compare.js';
import { renderAdminView } from './views/admin.js';
import { openAuthModal, handleLogout } from './views/auth.js';

const ROUTE_SHORTCUTS = {
  1: '#/catalog',
  2: '#/builder',
  3: '#/builds',
  4: '#/compare',
  5: '#/admin',
};

let currentRouteKey = '';

function getViewContainer() {
  return document.getElementById('app-view');
}

function setApiStatusPill(status) {
  const pill = document.getElementById('api-status');
  if (!pill) return;
  pill.classList.remove('status-checking', 'status-ok', 'status-error', 'online', 'offline');
  if (status === 'online') {
    pill.classList.add('status-ok', 'online');
    pill.textContent = 'API: ONLINE';
  } else if (status === 'offline') {
    pill.classList.add('status-error', 'offline');
    pill.textContent = 'API: OFFLINE';
  } else {
    pill.classList.add('status-checking');
    pill.textContent = 'API: CHECKING';
  }
}

function syncFooterApiUrl() {
  const el = document.getElementById('footer-api-url');
  if (el) el.textContent = API_BASE;
}

function syncNbuRateBadge() {
  const badge = document.getElementById('nbu-rate-badge');
  if (!badge) return;
  if (Number.isFinite(state.nbuRate) && state.nbuRate > 0) {
    badge.textContent = `NBU: ${state.nbuRate.toFixed(2)} ₴/$`;
  } else {
    badge.textContent = 'NBU: --';
  }
}

function syncCurrencyToggle() {
  const group = document.getElementById('currency-toggle');
  if (!group) return;
  const active = String(state.currency || 'BOTH').toUpperCase();
  group.querySelectorAll('.seg-btn[data-currency]').forEach((btn) => {
    const mode = String(btn.getAttribute('data-currency') || '').toUpperCase();
    const isMatch = mode === active;
    btn.classList.toggle('active', isMatch);
    btn.setAttribute('aria-pressed', String(isMatch));
  });
}

function syncCrtControl() {
  const enabled = Boolean(state.crtEnabled);
  document.body.classList.toggle('crt-on', enabled);
  const btn = document.getElementById('crt-toggle');
  if (btn) {
    btn.textContent = enabled ? 'CRT: ON' : 'CRT: OFF';
    btn.setAttribute('aria-pressed', String(enabled));
  }
}

function syncNavBadges() {
  const builderBadge = document.getElementById('nav-builder-count');
  if (builderBadge) {
    const items = Array.isArray(state.builder?.items) ? state.builder.items : [];
    const totalQty = items.reduce((sum, item) => sum + Math.max(1, Number(item.quantity) || 1), 0);
    builderBadge.textContent = String(totalQty);
  }

  const compareBadge = document.getElementById('nav-compare-count');
  if (compareBadge) {
    const partsCount = Array.isArray(state.compare?.partIds) ? state.compare.partIds.length : 0;
    const buildsCount = Array.isArray(state.compare?.buildIds) ? state.compare.buildIds.length : 0;
    compareBadge.textContent = String(partsCount + buildsCount);
  }
}

function renderAuthStatusBar() {
  const bar = document.getElementById('auth-status-bar');
  if (!bar) return;

  if (isAuthenticated()) {
    const username = state.auth?.user?.username || `USER#${state.auth?.user?.id ?? '?'}`;
    bar.innerHTML = `
      <span class="badge badge-green">USR: ${escapeHtml(username)}</span>
      <button type="button" class="btn btn-ghost btn-sm" id="topbar-logout-btn">[LOGOUT]</button>
    `;
    bar.querySelector('#topbar-logout-btn')?.addEventListener('click', () => {
      handleLogout();
    });
  } else {
    bar.innerHTML = `
      <span class="badge badge-dim">ROLE: GUEST</span>
      <button type="button" class="btn btn-primary btn-sm" id="topbar-login-btn">[LOGIN]</button>
      <button type="button" class="btn btn-ghost btn-sm" id="topbar-register-btn">[REGISTER]</button>
    `;
    bar.querySelector('#topbar-login-btn')?.addEventListener('click', () => {
      openAuthModal('login');
    });
    bar.querySelector('#topbar-register-btn')?.addEventListener('click', () => {
      openAuthModal('register');
    });
  }
}

function syncActiveNavLink(routeBase) {
  document.querySelectorAll('.nav-link[data-route]').forEach((link) => {
    const target = link.getAttribute('data-route');
    const isActive = target === routeBase;
    link.classList.toggle('active', isActive);
    if (isActive) {
      link.setAttribute('aria-current', 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  });
}

function parseHashRoute() {
  const rawHash = window.location.hash || '#/catalog';
  const normalized = rawHash.startsWith('#') ? rawHash : `#${rawHash}`;

  const shareMatch = normalized.match(/^#\/share\/(.+)$/i);
  if (shareMatch) {
    let token = shareMatch[1].split('?')[0];
    try {
      token = decodeURIComponent(token);
    } catch {
      // Keep raw token if malformed URI encoding
    }
    return { view: 'share', navRoute: '#/builds', token };
  }

  const path = normalized.split('?')[0].replace(/\/+$/, '').toLowerCase();
  if (path === '#/builder') return { view: 'builder', navRoute: '#/builder' };
  if (path === '#/builds') return { view: 'builds', navRoute: '#/builds' };
  if (path === '#/compare') return { view: 'compare', navRoute: '#/compare' };
  if (path === '#/admin') return { view: 'admin', navRoute: '#/admin' };
  return { view: 'catalog', navRoute: '#/catalog' };
}

async function renderCurrentRoute() {
  const viewEl = getViewContainer();
  if (!viewEl) return;

  const route = parseHashRoute();
  currentRouteKey = route.view === 'share' ? `share:${route.token}` : route.view;
  syncActiveNavLink(route.navRoute);

  try {
    if (route.view === 'builder') {
      await renderBuilderView(viewEl);
    } else if (route.view === 'builds') {
      await renderBuildsView(viewEl);
    } else if (route.view === 'compare') {
      await renderCompareView(viewEl);
    } else if (route.view === 'admin') {
      await renderAdminView(viewEl);
    } else if (route.view === 'share') {
      await renderSharedBuildView(viewEl, route.token);
    } else {
      await renderCatalogView(viewEl);
    }
  } catch (err) {
    console.error(`[RIG//OS router] failed to render ${currentRouteKey}:`, err);
    viewEl.innerHTML = `
      <div class="panel">
        <div class="panel-header">
          <span class="panel-title">VIEW RENDER FAULT</span>
        </div>
        <div class="panel-body">
          <div class="error-box">${escapeHtml(err?.message || 'Unexpected rendering error.')}</div>
        </div>
      </div>
    `;
  }
}

async function hydrateSystemTelemetry() {
  setApiStatusPill('checking');
  syncFooterApiUrl();

  try {
    const [categories, manufacturers, sampleParts] = await Promise.all([
      api.getCategories(),
      api.getManufacturers(),
      api.getParts({ page: 1, limit: 1 }),
    ]);

    setCatalogMeta(
      Array.isArray(categories) ? categories : [],
      Array.isArray(manufacturers) ? manufacturers : []
    );

    const firstPart = Array.isArray(sampleParts?.data)
      ? sampleParts.data[0]
      : Array.isArray(sampleParts)
        ? sampleParts[0]
        : null;
    if (firstPart) {
      updateNbuRateFromPart(firstPart);
    }

    setApiStatusPill('online');
    syncNbuRateBadge();
    return true;
  } catch (err) {
    console.warn('[RIG//OS] API hydration failed:', err);
    setApiStatusPill('offline');
    return false;
  }
}

function openSetApiModal() {
  const html = `
    <form id="api-endpoint-form">
      <div class="form-grid">
        <div class="form-field full-width">
          <label for="api-base-input">BACKEND API BASE URL *</label>
          <input
            type="url"
            id="api-base-input"
            class="input mono"
            required
            value="${escapeHtml(API_BASE)}"
            placeholder="http://127.0.0.1:8000/api/v1"
          />
          <div class="form-hint">Point RIG//OS to your Django REST API endpoint (without trailing slash).</div>
        </div>
      </div>
      <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
        <button type="button" class="btn btn-ghost btn-sm" id="api-reset-default">[RESET DEFAULT]</button>
        <div class="btn-group">
          <button type="button" class="btn btn-ghost" id="api-cancel-btn">[CANCEL]</button>
          <button type="submit" class="btn btn-primary">[SAVE &amp; RECONNECT]</button>
        </div>
      </div>
    </form>
  `;

  openModal('SYSTEM // API ENDPOINT CONFIGURATION', html, (box) => {
    const input = box.querySelector('#api-base-input');
    input?.focus();
    input?.select();

    box.querySelector('#api-reset-default')?.addEventListener('click', () => {
      if (input) input.value = 'http://127.0.0.1:8000/api/v1';
    });

    box.querySelector('#api-cancel-btn')?.addEventListener('click', () => closeModal());

    box.querySelector('#api-endpoint-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const nextUrl = input?.value.trim() || '';
      if (!nextUrl) return;
      const updated = setApiBase(nextUrl);
      closeModal();
      syncFooterApiUrl();
      showToast(`API ENDPOINT SET TO ${updated}`, 'info');
      await hydrateSystemTelemetry();
      await renderCurrentRoute();
    });
  });
}

function bindShellControls() {
  const currencyGroup = document.getElementById('currency-toggle');
  currencyGroup?.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn[data-currency]');
    if (!btn) return;
    const mode = btn.getAttribute('data-currency');
    if (mode && mode !== state.currency) {
      setCurrency(mode);
    }
  });

  document.getElementById('crt-toggle')?.addEventListener('click', () => {
    toggleCrt();
    syncCrtControl();
  });

  document.getElementById('set-api-btn')?.addEventListener('click', () => {
    openSetApiModal();
  });

  window.addEventListener('rigos:open-auth', (e) => {
    openAuthModal(e.detail?.tab || 'login');
  });

  window.addEventListener('hashchange', () => {
    renderCurrentRoute();
  });
}

function bindKeyboardShortcuts() {
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal();
      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const target = e.target;
    const tag = target?.tagName;
    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      target?.isContentEditable
    ) {
      return;
    }

    if (e.key in ROUTE_SHORTCUTS) {
      const nextHash = ROUTE_SHORTCUTS[e.key];
      if (window.location.hash !== nextHash) {
        window.location.hash = nextHash;
      }
      return;
    }

    if (e.key === '/') {
      const searchInput =
        document.getElementById('catalog-search') ||
        document.querySelector(
          '#app-view input[type="search"], #app-view input[id*="search"], #app-view input[type="text"]'
        );
      if (searchInput) {
        e.preventDefault();
        searchInput.focus();
        if (typeof searchInput.select === 'function') {
          searchInput.select();
        }
      }
    }
  });
}

function startSystemClock() {
  const clockEl = document.getElementById('sys-clock');
  if (!clockEl) return;
  const tick = () => {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    clockEl.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  };
  tick();
  setInterval(tick, 1000);
}

async function bootstrap() {
  syncCrtControl();
  syncCurrencyToggle();
  syncNavBadges();
  syncNbuRateBadge();
  syncFooterApiUrl();
  renderAuthStatusBar();
  bindShellControls();
  bindKeyboardShortcuts();
  startSystemClock();

  subscribe((topic) => {
    syncNavBadges();
    syncNbuRateBadge();
    syncCurrencyToggle();
    syncCrtControl();
    renderAuthStatusBar();

    if (topic === 'auth') {
      renderCurrentRoute();
    } else if (
      topic === 'currency' &&
      currentRouteKey !== 'builder' &&
      currentRouteKey !== 'compare'
    ) {
      renderCurrentRoute();
    }
  });

  if (!window.location.hash) {
    window.history.replaceState(null, '', '#/catalog');
  }

  await hydrateSystemTelemetry();
  await renderCurrentRoute();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
