/**
 * Головний модуль запуску застосунку, оболонки інтерфейсу та хеш-маршрутизації
 */

import { api, API_BASE, setApiBase } from './api.js';
import {
  state,
  subscribe,
  isAuthenticated,
  isStaffUser,
  setCurrency,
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
    pill.textContent = 'Сервер підключено';
  } else if (status === 'offline') {
    pill.classList.add('status-error', 'offline');
    pill.textContent = "Немає зв'язку з сервером";
  } else {
    pill.classList.add('status-checking');
    pill.textContent = 'Підключення...';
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
    badge.textContent = `1 $ = ${state.nbuRate.toFixed(2)} ₴`;
    badge.style.display = '';
  } else {
    badge.textContent = '';
    badge.style.display = 'none';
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

function syncNavBadges() {
  const builderBadge = document.getElementById('nav-builder-count');
  if (builderBadge) {
    const items = Array.isArray(state.builder?.items) ? state.builder.items : [];
    const totalQty = items.reduce((sum, item) => sum + Math.max(1, Number(item.quantity) || 1), 0);
    builderBadge.textContent = String(totalQty);
    builderBadge.dataset.count = String(totalQty);
  }

  const compareBadge = document.getElementById('nav-compare-count');
  if (compareBadge) {
    const partsCount = Array.isArray(state.compare?.partIds) ? state.compare.partIds.length : 0;
    const buildsCount = Array.isArray(state.compare?.buildIds) ? state.compare.buildIds.length : 0;
    const total = partsCount + buildsCount;
    compareBadge.textContent = String(total);
    compareBadge.dataset.count = String(total);
  }
}

function syncAdminNavVisibility() {
  const adminLink = document.getElementById('nav-admin-link');
  if (!adminLink) return;
  adminLink.style.display = isStaffUser() ? '' : 'none';
}

function renderAuthStatusBar() {
  const bar = document.getElementById('auth-status-bar');
  if (!bar) return;

  if (isAuthenticated()) {
    const username = state.auth?.user?.username || `Користувач #${state.auth?.user?.id ?? '?'}`;
    const adminSuffix = isStaffUser() ? ' (Адмін)' : '';
    bar.innerHTML = `
      <span class="badge badge-green">${escapeHtml(username)}${adminSuffix}</span>
      <button type="button" class="btn btn-ghost btn-sm" id="topbar-logout-btn">Вийти</button>
    `;
    bar.querySelector('#topbar-logout-btn')?.addEventListener('click', () => {
      handleLogout();
    });
  } else {
    bar.innerHTML = `
      <button type="button" class="btn btn-primary btn-sm" id="topbar-login-btn">Увійти</button>
    `;
    bar.querySelector('#topbar-login-btn')?.addEventListener('click', () => {
      openAuthModal('login');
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
      // Залишаємо оригінальний токен, якщо кодування пошкоджене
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
  if (route.view === 'admin' && !isStaffUser()) {
    window.history.replaceState(null, '', '#/catalog');
    currentRouteKey = 'catalog';
    syncActiveNavLink('#/catalog');
    await renderCatalogView(viewEl);
    return;
  }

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
    console.error(`[router] Помилка відображення ${currentRouteKey}:`, err);
    viewEl.innerHTML = `
      <div class="panel">
        <div class="panel-header">
          <span class="panel-title">Помилка відображення сторінки</span>
        </div>
        <div class="panel-body">
          <div class="error-box">${escapeHtml(err?.message || 'Сталася неочікувана помилка.')}</div>
        </div>
      </div>
    `;
  }
}

async function hydrateAppData() {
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
    console.warn('[app] Помилка підключення до API:', err);
    setApiStatusPill('offline');
    syncNbuRateBadge();
    return false;
  }
}

function openSetApiModal() {
  const html = `
    <form id="api-endpoint-form">
      <div class="form-grid">
        <div class="form-field full-width">
          <label for="api-base-input">Адреса API сервера *</label>
          <input
            type="url"
            id="api-base-input"
            class="input mono"
            required
            value="${escapeHtml(API_BASE)}"
            placeholder="http://127.0.0.1:8000/api/v1"
          />
          <div class="form-hint">Вкажіть базову адресу Django REST API (без кінцевого слеша).</div>
        </div>
      </div>
      <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
        <button type="button" class="btn btn-ghost btn-sm" id="api-reset-default">Скинути</button>
        <div class="btn-group">
          <button type="button" class="btn btn-ghost" id="api-cancel-btn">Скасувати</button>
          <button type="submit" class="btn btn-primary">Зберегти</button>
        </div>
      </div>
    </form>
  `;

  openModal('Налаштування API', html, (box) => {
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
      showToast(`Адресу API змінено на ${updated}`, 'info');
      await hydrateAppData();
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

async function bootstrap() {
  // Гарантовано прибираємо застарілий клас CRT, якщо він залишився з попередніх версій
  document.body?.classList.remove('crt-on');

  syncCurrencyToggle();
  syncNavBadges();
  syncNbuRateBadge();
  syncFooterApiUrl();
  syncAdminNavVisibility();
  renderAuthStatusBar();
  bindShellControls();
  bindKeyboardShortcuts();

  subscribe((topic) => {
    syncNavBadges();
    syncNbuRateBadge();
    syncCurrencyToggle();
    syncAdminNavVisibility();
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

  await hydrateAppData();
  await renderCurrentRoute();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
