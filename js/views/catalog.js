/**
 * RIG//OS Hardware Catalog & Part Reviews View
 * Provides live filtering, category chips, grid/table switching,
 * builder/compare quick-actions, and the Part Inspection + Reviews modal.
 */

import { api } from '../api.js';
import {
  state,
  isAuthenticated,
  addBuilderPart,
  toggleComparePart,
  updateNbuRateFromPart,
  setCatalogMeta,
} from '../state.js';
import {
  escapeHtml,
  formatPrice,
  showToast,
  formatApiError,
  openModal,
  closeModal,
  renderPagination,
  renderSpecsTable,
  renderSpecBadges,
  renderRatingBar,
} from '../ui.js';

const ORDERING_OPTIONS = [
  { value: '', label: 'ID ASC' },
  { value: 'price', label: 'PRICE LOW -> HIGH' },
  { value: '-price', label: 'PRICE HIGH -> LOW' },
  { value: '-rating', label: 'RATING HIGH -> LOW' },
  { value: 'rating', label: 'RATING LOW -> HIGH' },
  { value: 'title', label: 'TITLE A -> Z' },
  { value: '-created_at', label: 'NEWEST' },
];

const LIMIT_OPTIONS = [12, 24, 48];
const REVIEWS_PAGE_LIMIT = 6;

/**
 * Persisted module-scope catalog filter state so tab switches retain filters & page.
 */
const catalogState = {
  search: '',
  category: '',
  manufacturer: '',
  ordering: '',
  page: 1,
  limit: 12,
  viewMode: 'grid', // 'grid' | 'table'
};

let activeRequestSeq = 0;

function getBuilderQuantity(partId) {
  const items = state.builder?.items;
  if (!Array.isArray(items)) return 0;
  const pid = Number(partId);
  const entry = items.find(
    (it) => Number(it?.part?.id ?? it?.part_id ?? it?.id) === pid
  );
  return entry ? Math.max(1, Number(entry.quantity) || 1) : 0;
}

function isPartInCompare(partId) {
  const ids = state.compare?.partIds;
  if (!Array.isArray(ids)) return false;
  const pid = Number(partId);
  return ids.some((id) => Number(id) === pid);
}

function formatTimestamp(iso) {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function sanitizeExternalUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(trimmed)
      ? `https://${trimmed}`
      : null;
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

function getCategoryName(part) {
  if (!part) return 'UNKNOWN';
  if (typeof part.category === 'string') return part.category;
  return part.category?.name || 'UNKNOWN';
}

function getManufacturerName(part) {
  if (!part) return '--';
  if (typeof part.manufacturer === 'string') return part.manufacturer;
  return part.manufacturer?.name || '--';
}

function handleAddToBuilder(part) {
  if (!part || part.id === undefined) return;
  addBuilderPart(part);
  const qty = getBuilderQuantity(part.id);
  showToast(
    qty > 1
      ? `Builder Rack: "${part.title}" quantity updated (×${qty}).`
      : `Added "${part.title}" to Builder Rack.`,
    'success'
  );
}

function handleToggleCompare(part) {
  if (!part || part.id === undefined) return false;
  const res = toggleComparePart(part);
  if (!res || res.ok === false) {
    showToast(
      res?.message || 'Comparison only supports parts from the same category.',
      'warning'
    );
    return false;
  }
  if (res.action === 'added') {
    showToast(`Added "${part.title}" to comparison queue.`, 'success');
  } else if (res.action === 'removed') {
    showToast(`Removed "${part.title}" from comparison queue.`, 'info');
  }
  return true;
}

function getCardHighlightStyle(inBuilder, inCompare) {
  if (inBuilder && inCompare) {
    return 'border-color: var(--green); box-shadow: inset 3px 0 0 var(--amber);';
  }
  if (inBuilder) {
    return 'border-color: var(--green-border); box-shadow: inset 3px 0 0 var(--green);';
  }
  if (inCompare) {
    return 'border-color: var(--amber-border); box-shadow: inset 3px 0 0 var(--amber);';
  }
  return '';
}

function getRowHighlightStyle(inBuilder, inCompare) {
  if (inBuilder) {
    return 'box-shadow: inset 3px 0 0 var(--green); background: rgba(57, 255, 136, 0.04);';
  }
  if (inCompare) {
    return 'box-shadow: inset 3px 0 0 var(--amber); background: rgba(255, 176, 0, 0.04);';
  }
  return '';
}

function buildPartCardHtml(part) {
  const qty = getBuilderQuantity(part.id);
  const inBuilder = qty > 0;
  const inCompare = isPartInCompare(part.id);
  const catName = getCategoryName(part);
  const mfrName = getManufacturerName(part);
  const cardStyle = getCardHighlightStyle(inBuilder, inCompare);

  const rackLabel = inBuilder
    ? qty > 1
      ? `[✓ RACK ×${qty}]`
      : '[✓ RACK]'
    : '[+ RACK]';
  const cmpLabel = inCompare ? '[✓ CMP]' : '[CMP]';

  return `
    <article
      class="part-card"
      data-part-id="${Number(part.id)}"
      ${cardStyle ? `style="${cardStyle}"` : ''}
    >
      <div class="part-card-head">
        <div class="flex-row" style="gap: 5px;">
          <span class="badge badge-green">${escapeHtml(catName)}</span>
          <span class="badge badge-dim">${escapeHtml(mfrName)}</span>
        </div>
        <div class="flex-row part-status-flags" style="gap: 4px;">
          ${inBuilder ? `<span class="badge badge-green">RACK${qty > 1 ? ` ×${qty}` : ''}</span>` : ''}
          ${inCompare ? '<span class="badge badge-amber">CMP</span>' : ''}
        </div>
      </div>

      <div
        class="part-card-title"
        data-action="inspect"
        data-part-id="${Number(part.id)}"
        role="button"
        tabindex="0"
        title="Inspect hardware module #${Number(part.id)}"
      >
        ${escapeHtml(part.title)}
      </div>

      <div class="part-card-meta">
        ${formatPrice(part.price, part.price_uah)}
        ${renderRatingBar(part.rating)}
      </div>

      ${renderSpecBadges(part.specs, 4)}

      <div class="part-card-footer">
        <span class="text-muted mono" style="font-size: 11px;">ID #${Number(part.id)}</span>
        <div class="btn-group">
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            data-action="inspect"
            data-part-id="${Number(part.id)}"
          >
            [INSPECT]
          </button>
          <button
            type="button"
            class="btn btn-sm ${inBuilder ? 'btn-primary' : ''}"
            data-action="rack"
            data-part-id="${Number(part.id)}"
          >
            ${rackLabel}
          </button>
          <button
            type="button"
            class="btn btn-sm ${inCompare ? 'btn-amber' : 'btn-ghost'}"
            data-action="compare"
            data-part-id="${Number(part.id)}"
          >
            ${cmpLabel}
          </button>
        </div>
      </div>
    </article>
  `;
}

function buildPartTableHtml(parts) {
  const rows = parts
    .map((part) => {
      const qty = getBuilderQuantity(part.id);
      const inBuilder = qty > 0;
      const inCompare = isPartInCompare(part.id);
      const catName = getCategoryName(part);
      const mfrName = getManufacturerName(part);
      const rowStyle = getRowHighlightStyle(inBuilder, inCompare);

      const rackLabel = inBuilder
        ? qty > 1
          ? `[✓ RACK ×${qty}]`
          : '[✓ RACK]'
        : '[+ RACK]';
      const cmpLabel = inCompare ? '[✓ CMP]' : '[CMP]';

      return `
        <tr
          data-part-id="${Number(part.id)}"
          ${rowStyle ? `style="${rowStyle}"` : ''}
        >
          <td class="text-muted mono">#${Number(part.id)}</td>
          <td>
            <div class="flex-row" style="gap: 6px; margin-bottom: 3px;">
              <span class="badge badge-green">${escapeHtml(catName)}</span>
              <span class="badge badge-dim">${escapeHtml(mfrName)}</span>
              ${inBuilder ? `<span class="badge badge-green">RACK${qty > 1 ? ` ×${qty}` : ''}</span>` : ''}
              ${inCompare ? '<span class="badge badge-amber">CMP</span>' : ''}
            </div>
            <div
              class="part-card-title"
              style="font-size: 13px;"
              data-action="inspect"
              data-part-id="${Number(part.id)}"
              role="button"
              tabindex="0"
            >
              ${escapeHtml(part.title)}
            </div>
          </td>
          <td>${renderSpecBadges(part.specs, 4)}</td>
          <td>${formatPrice(part.price, part.price_uah)}</td>
          <td>${renderRatingBar(part.rating)}</td>
          <td>
            <div class="btn-group">
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                data-action="inspect"
                data-part-id="${Number(part.id)}"
              >
                [INSPECT]
              </button>
              <button
                type="button"
                class="btn btn-sm ${inBuilder ? 'btn-primary' : ''}"
                data-action="rack"
                data-part-id="${Number(part.id)}"
              >
                ${rackLabel}
              </button>
              <button
                type="button"
                class="btn btn-sm ${inCompare ? 'btn-amber' : 'btn-ghost'}"
                data-action="compare"
                data-part-id="${Number(part.id)}"
              >
                ${cmpLabel}
              </button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  return `
    <div class="table-wrap">
      <table class="term-table">
        <thead>
          <tr>
            <th>ID</th>
            <th>COMPONENT</th>
            <th>KEY SPECS</th>
            <th>PRICE</th>
            <th>RATING</th>
            <th>ACTIONS</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

async function ensureCatalogMetadata() {
  if (state.categories.length > 0 && state.manufacturers.length > 0) {
    return;
  }
  try {
    const [categories, manufacturers] = await Promise.all([
      state.categories.length > 0
        ? Promise.resolve(state.categories)
        : api.getCategories(),
      state.manufacturers.length > 0
        ? Promise.resolve(state.manufacturers)
        : api.getManufacturers(),
    ]);
    setCatalogMeta(
      Array.isArray(categories) ? categories : [],
      Array.isArray(manufacturers) ? manufacturers : []
    );
  } catch (err) {
    showToast(`Failed to load catalog metadata: ${formatApiError(err)}`, 'warning');
  }
}

function buildCategoryChipsHtml() {
  const activeCat = String(catalogState.category || '');
  const allBtn = `
    <button
      type="button"
      class="btn btn-sm ${activeCat === '' ? 'btn-primary' : 'btn-ghost'}"
      data-cat-chip=""
    >
      ALL
    </button>
  `;
  const catBtns = (state.categories || [])
    .map((cat) => {
      const idStr = String(cat.id);
      const isActive = activeCat === idStr;
      return `
        <button
          type="button"
          class="btn btn-sm ${isActive ? 'btn-primary' : 'btn-ghost'}"
          data-cat-chip="${escapeHtml(idStr)}"
          title="${escapeHtml(cat.description || cat.name)}"
        >
          ${escapeHtml(cat.name)}
        </button>
      `;
    })
    .join('');
  return `${allBtn}${catBtns}`;
}

export async function renderCatalogView(container) {
  if (!container) return;

  await ensureCatalogMetadata();
  if (!container.isConnected) return;

  const categoryOptions = (state.categories || [])
    .map(
      (c) =>
        `<option value="${escapeHtml(String(c.id))}" ${
          String(catalogState.category) === String(c.id) ? 'selected' : ''
        }>${escapeHtml(c.name)}</option>`
    )
    .join('');

  const manufacturerOptions = (state.manufacturers || [])
    .map(
      (m) =>
        `<option value="${escapeHtml(String(m.id))}" ${
          String(catalogState.manufacturer) === String(m.id) ? 'selected' : ''
        }>${escapeHtml(m.name)}</option>`
    )
    .join('');

  const orderingOptions = ORDERING_OPTIONS.map(
    (opt) =>
      `<option value="${escapeHtml(opt.value)}" ${
        catalogState.ordering === opt.value ? 'selected' : ''
      }>${escapeHtml(opt.label)}</option>`
  ).join('');

  const limitOptions = LIMIT_OPTIONS.map(
    (n) =>
      `<option value="${n}" ${
        Number(catalogState.limit) === n ? 'selected' : ''
      }>${n} / PAGE</option>`
  ).join('');

  container.innerHTML = `
    <section class="catalog-view">
      <div class="section-header">
        <div>
          <h1 class="section-title">HARDWARE CATALOG</h1>
          <div class="section-subtitle">
            Browse verified PC components, inspect full telemetry, queue comparisons, or mount directly into the Builder Rack.
          </div>
        </div>
        <div class="flex-row" id="catalog-summary-badges">
          <span class="badge badge-dim" id="catalog-count-badge">SYNCING...</span>
        </div>
      </div>

      <div class="filter-bar" role="search" aria-label="Catalog filters">
        <input
          type="search"
          id="catalog-search"
          class="input"
          placeholder="Search hardware by title... [press /]"
          value="${escapeHtml(catalogState.search)}"
          autocomplete="off"
        />

        <select id="catalog-category" class="select" aria-label="Filter by category">
          <option value="">ALL CATEGORIES</option>
          ${categoryOptions}
        </select>

        <select id="catalog-manufacturer" class="select" aria-label="Filter by manufacturer">
          <option value="">ALL MANUFACTURERS</option>
          ${manufacturerOptions}
        </select>

        <select id="catalog-ordering" class="select" aria-label="Sort order">
          ${orderingOptions}
        </select>

        <select id="catalog-limit" class="select" aria-label="Items per page" style="flex: 0 0 118px; min-width: 110px;">
          ${limitOptions}
        </select>

        <div class="view-toggle" role="group" aria-label="Display mode">
          <button
            type="button"
            class="btn btn-sm ${catalogState.viewMode === 'grid' ? 'active' : ''}"
            data-view-mode="grid"
          >
            [GRID]
          </button>
          <button
            type="button"
            class="btn btn-sm ${catalogState.viewMode === 'table' ? 'active' : ''}"
            data-view-mode="table"
          >
            [TABLE]
          </button>
        </div>

        <button type="button" id="catalog-reset-btn" class="btn btn-ghost btn-sm">
          [RESET]
        </button>
      </div>

      <div
        id="catalog-category-chips"
        class="flex-row mb-md"
        role="group"
        aria-label="Quick category filter"
        style="gap: 6px;"
      >
        ${buildCategoryChipsHtml()}
      </div>

      <div id="catalog-results">
        <div class="loading-state">SCANNING HARDWARE INVENTORY</div>
      </div>

      <div id="catalog-pagination"></div>
    </section>
  `;

  const searchInput = container.querySelector('#catalog-search');
  const categorySelect = container.querySelector('#catalog-category');
  const manufacturerSelect = container.querySelector('#catalog-manufacturer');
  const orderingSelect = container.querySelector('#catalog-ordering');
  const limitSelect = container.querySelector('#catalog-limit');
  const resetBtn = container.querySelector('#catalog-reset-btn');
  const chipsBar = container.querySelector('#catalog-category-chips');
  const viewToggle = container.querySelector('.view-toggle');
  const resultsEl = container.querySelector('#catalog-results');
  const paginationEl = container.querySelector('#catalog-pagination');
  const countBadge = container.querySelector('#catalog-count-badge');

  let currentParts = [];
  let lastPageResponse = null;
  let searchDebounceTimer = null;

  function renderCurrentParts() {
    if (!resultsEl || !container.isConnected) return;

    if (!currentParts.length) {
      resultsEl.innerHTML = `
        <div class="empty-state">
          NO HARDWARE MODULES MATCH CURRENT FILTER PARAMETERS.
          <div class="mt-sm">
            <button type="button" class="btn btn-ghost btn-sm" id="catalog-empty-reset">[CLEAR FILTERS]</button>
          </div>
        </div>
      `;
      resultsEl.querySelector('#catalog-empty-reset')?.addEventListener('click', resetFilters);
      return;
    }

    if (catalogState.viewMode === 'table') {
      resultsEl.innerHTML = buildPartTableHtml(currentParts);
    } else {
      resultsEl.innerHTML = `<div class="grid-cards">${currentParts.map(buildPartCardHtml).join('')}</div>`;
    }
  }

  function updateCategoryChipsUi() {
    if (!chipsBar) return;
    chipsBar.innerHTML = buildCategoryChipsHtml();
  }

  function updateViewToggleUi() {
    if (!viewToggle) return;
    viewToggle.querySelectorAll('[data-view-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.viewMode === catalogState.viewMode);
    });
  }

  async function loadCatalog({ scrollTop = false } = {}) {
    const seq = ++activeRequestSeq;
    if (!resultsEl || !container.isConnected) return;

    resultsEl.innerHTML = '<div class="loading-state">QUERYING HARDWARE INVENTORY</div>';
    if (countBadge) {
      countBadge.textContent = 'SYNCING...';
      countBadge.className = 'badge badge-amber';
    }

    const params = {
      page: catalogState.page,
      limit: catalogState.limit,
    };
    if (catalogState.search.trim()) params.search = catalogState.search.trim();
    if (catalogState.category) params.category = catalogState.category;
    if (catalogState.manufacturer) params.manufacturer = catalogState.manufacturer;
    if (catalogState.ordering) params.ordering = catalogState.ordering;

    try {
      const res = await api.getParts(params);
      if (seq !== activeRequestSeq || !container.isConnected) return;

      const items = Array.isArray(res?.data) ? res.data : [];
      if (items.length > 0) {
        updateNbuRateFromPart(items);
      }

      // If current page exceeds total_pages after a filter/delete, clamp to last valid page
      if (res?.total_pages > 0 && catalogState.page > res.total_pages) {
        catalogState.page = res.total_pages;
        return loadCatalog({ scrollTop });
      }

      currentParts = items;
      lastPageResponse = res;

      if (countBadge) {
        const totalItems = Number(res?.total_items ?? items.length);
        const totalPages = Math.max(1, Number(res?.total_pages || 1));
        countBadge.textContent = `${totalItems} MODULE${totalItems === 1 ? '' : 'S'} // PAGE ${res?.page ?? 1}/${totalPages}`;
        countBadge.className = totalItems > 0 ? 'badge badge-green' : 'badge badge-dim';
      }

      renderCurrentParts();

      if (paginationEl) {
        paginationEl.innerHTML = '';
        const pagNode = renderPagination(res, (nextPage) => {
          catalogState.page = nextPage;
          loadCatalog({ scrollTop: true });
        });
        if (pagNode) paginationEl.appendChild(pagNode);
      }

      if (scrollTop) {
        container.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (err) {
      if (seq !== activeRequestSeq || !container.isConnected) return;
      currentParts = [];
      lastPageResponse = null;
      if (countBadge) {
        countBadge.textContent = 'LINK ERROR';
        countBadge.className = 'badge badge-red';
      }
      resultsEl.innerHTML = `
        <div class="error-box">
          Failed to load hardware catalog:\n${escapeHtml(formatApiError(err))}
          <div class="mt-sm">
            <button type="button" class="btn btn-sm btn-primary" id="catalog-retry-btn">[RETRY QUERY]</button>
          </div>
        </div>
      `;
      if (paginationEl) paginationEl.innerHTML = '';
      resultsEl.querySelector('#catalog-retry-btn')?.addEventListener('click', () => loadCatalog());
    }
  }

  function resetFilters() {
    clearTimeout(searchDebounceTimer);
    catalogState.search = '';
    catalogState.category = '';
    catalogState.manufacturer = '';
    catalogState.ordering = '';
    catalogState.limit = 12;
    catalogState.page = 1;

    if (searchInput) searchInput.value = '';
    if (categorySelect) categorySelect.value = '';
    if (manufacturerSelect) manufacturerSelect.value = '';
    if (orderingSelect) orderingSelect.value = '';
    if (limitSelect) limitSelect.value = '12';
    updateCategoryChipsUi();
    loadCatalog();
  }

  // Live debounced search
  searchInput?.addEventListener('input', () => {
    catalogState.search = searchInput.value;
    catalogState.page = 1;
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      loadCatalog();
    }, 260);
  });

  // Category select
  categorySelect?.addEventListener('change', () => {
    catalogState.category = categorySelect.value;
    catalogState.page = 1;
    updateCategoryChipsUi();
    loadCatalog();
  });

  // Category quick chips
  chipsBar?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-cat-chip]');
    if (!chip) return;
    const nextCat = chip.dataset.catChip || '';
    if (String(catalogState.category) === nextCat) return;
    catalogState.category = nextCat;
    catalogState.page = 1;
    if (categorySelect) categorySelect.value = nextCat;
    updateCategoryChipsUi();
    loadCatalog();
  });

  // Manufacturer select
  manufacturerSelect?.addEventListener('change', () => {
    catalogState.manufacturer = manufacturerSelect.value;
    catalogState.page = 1;
    loadCatalog();
  });

  // Ordering select
  orderingSelect?.addEventListener('change', () => {
    catalogState.ordering = orderingSelect.value;
    catalogState.page = 1;
    loadCatalog();
  });

  // Limit select
  limitSelect?.addEventListener('change', () => {
    catalogState.limit = Number(limitSelect.value) || 12;
    catalogState.page = 1;
    loadCatalog();
  });

  // Grid / Table mode toggle
  viewToggle?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-view-mode]');
    if (!btn) return;
    const nextMode = btn.dataset.viewMode;
    if (!nextMode || nextMode === catalogState.viewMode) return;
    catalogState.viewMode = nextMode;
    updateViewToggleUi();
    if (lastPageResponse) {
      renderCurrentParts();
    }
  });

  // Reset filters button
  resetBtn?.addEventListener('click', resetFilters);

  // Delegated actions on cards & table rows
  const handleItemAction = (target) => {
    const actionEl = target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    const partId = Number(actionEl.dataset.partId);
    if (!Number.isInteger(partId) || partId <= 0) return;
    const part = currentParts.find((p) => Number(p.id) === partId);

    if (action === 'inspect') {
      openPartDetailModal(partId, () => {
        loadCatalog();
      });
      return;
    }

    if (!part) return;

    if (action === 'rack') {
      handleAddToBuilder(part);
      renderCurrentParts();
    } else if (action === 'compare') {
      handleToggleCompare(part);
      renderCurrentParts();
    }
  };

  resultsEl?.addEventListener('click', (e) => {
    handleItemAction(e.target);
  });

  resultsEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const titleEl = e.target.closest('.part-card-title[data-action="inspect"]');
      if (titleEl) {
        e.preventDefault();
        handleItemAction(titleEl);
      }
    }
  });

  await loadCatalog();
}

function canDeleteReview(review) {
  if (!isAuthenticated() || !review) return false;
  const user = state.auth?.user;
  if (!user) return false;
  if (user.is_staff || user.is_superuser) return true;
  if (user.username && review.author) {
    if (String(review.author).toLowerCase() === String(user.username).toLowerCase()) {
      return true;
    }
  }
  // SimpleJWT login tokens omit is_staff; allow admin attempt when unknown and handle 403 cleanly
  return user.is_staff === undefined;
}

function renderRatingSelectorHtml(selectedRating) {
  return [1, 2, 3, 4, 5]
    .map((val) => {
      const active = val === selectedRating;
      return `
        <button
          type="button"
          class="btn btn-sm ${active ? 'btn-amber' : 'btn-ghost'}"
          data-rating-val="${val}"
          aria-pressed="${active ? 'true' : 'false'}"
        >
          ${val}★
        </button>
      `;
    })
    .join('');
}

export async function openPartDetailModal(partId, onPartUpdated = null) {
  const numericId = Number(partId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    showToast('Invalid part ID.', 'error');
    return;
  }

  let currentPart = null;
  let reviewsPage = 1;
  let reviewsData = null;
  let selectedRating = 5;
  let commentDraft = '';
  let formError = '';
  let submittingReview = false;

  const modal = openModal(
    `INSPECT // MODULE #${numericId}`,
    '<div class="loading-state">LOADING HARDWARE TELEMETRY &amp; REVIEWS</div>',
    null,
    { wide: true }
  );
  if (!modal) return;

  const { box } = modal;
  const modalTitleEl = box.querySelector('.modal-title');
  const modalBodyEl = box.querySelector('.modal-body');

  function isModalActive() {
    return Boolean(modalBodyEl && modalBodyEl.isConnected);
  }

  function renderPartHeaderAndSpecs() {
    if (!currentPart) return '';

    const catName = getCategoryName(currentPart);
    const mfr = currentPart.manufacturer || {};
    const mfrName = getManufacturerName(currentPart);
    const mfrCountry = mfr.country ? ` (${mfr.country})` : '';
    const safeUrl = sanitizeExternalUrl(mfr.website);
    const qty = getBuilderQuantity(currentPart.id);
    const inBuilder = qty > 0;
    const inCompare = isPartInCompare(currentPart.id);

    const builderBtnLabel = inBuilder
      ? qty > 1
        ? `[✓ IN BUILDER ×${qty}] (+1)`
        : '[✓ IN BUILDER]'
      : '[+ ADD TO BUILDER]';
    const compareBtnLabel = inCompare ? '[✓ IN COMPARE]' : '[TOGGLE COMPARE]';

    return `
      <div class="panel mb-md">
        <div class="panel-body">
          <div class="flex-between mb-sm">
            <div class="flex-row" style="gap: 6px;">
              <span class="badge badge-green">${escapeHtml(catName)}</span>
              <span class="badge badge-dim">${escapeHtml(mfrName)}${escapeHtml(mfrCountry)}</span>
              <span class="badge badge-dim">ID #${Number(currentPart.id)}</span>
              ${
                safeUrl
                  ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-ghost btn-sm">[VENDOR SITE ↗]</a>`
                  : ''
              }
            </div>
            <div>${renderRatingBar(currentPart.rating)}</div>
          </div>

          <h3 style="font-size: 20px; margin-bottom: 10px;">${escapeHtml(currentPart.title)}</h3>

          <div class="flex-between" style="padding: 10px 12px; background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius);">
            <div>
              <div class="telemetry-label" style="margin-bottom: 2px;">UNIT PRICE</div>
              <div style="font-size: 16px;">${formatPrice(currentPart.price, currentPart.price_uah)}</div>
            </div>
            <div class="btn-group">
              <button
                type="button"
                id="modal-add-builder-btn"
                class="btn ${inBuilder ? 'btn-primary' : ''}"
              >
                ${builderBtnLabel}
              </button>
              <button
                type="button"
                id="modal-toggle-compare-btn"
                class="btn ${inCompare ? 'btn-amber' : 'btn-ghost'}"
              >
                ${compareBtnLabel}
              </button>
            </div>
          </div>

          ${
            currentPart.description
              ? `
                <div class="mt-md">
                  <div class="telemetry-label mb-sm">MODULE DESCRIPTION</div>
                  <p style="margin: 0; color: var(--text-secondary); white-space: pre-wrap;">${escapeHtml(currentPart.description)}</p>
                </div>
              `
              : ''
          }
        </div>
      </div>

      <div class="panel mb-md">
        <div class="panel-header">
          <span class="panel-title">TECHNICAL SPECIFICATIONS</span>
          <span class="text-muted mono" style="font-size: 11px;">
            UPDATED: ${escapeHtml(formatTimestamp(currentPart.updated_at || currentPart.created_at))}
          </span>
        </div>
        <div class="panel-body">
          ${renderSpecsTable(currentPart.specs)}
        </div>
      </div>
    `;
  }

  function renderReviewsListHtml() {
    const items = Array.isArray(reviewsData?.data) ? reviewsData.data : [];
    if (items.length === 0) {
      return '<div class="empty-state">NO OPERATOR REVIEWS LOGGED FOR THIS MODULE YET.</div>';
    }

    return items
      .map((rev) => {
        const deletable = canDeleteReview(rev);
        return `
          <div class="review-item" data-review-id="${Number(rev.id)}">
            <div class="review-head">
              <div class="flex-row">
                <span class="review-author">@${escapeHtml(rev.author || 'anonymous')}</span>
                ${renderRatingBar(rev.rating)}
              </div>
              <div class="flex-row">
                <span class="review-date">${escapeHtml(formatTimestamp(rev.created_at))}</span>
                ${
                  deletable
                    ? `<button type="button" class="btn btn-danger btn-sm" data-delete-review="${Number(rev.id)}">[DEL]</button>`
                    : ''
                }
              </div>
            </div>
            <div class="review-comment">${
              rev.comment
                ? escapeHtml(rev.comment)
                : '<span class="text-muted">(no written comment)</span>'
            }</div>
          </div>
        `;
      })
      .join('');
  }

  function renderReviewFormHtml() {
    if (!isAuthenticated()) {
      return `
        <div class="panel mt-md">
          <div class="panel-body flex-between">
            <div>
              <div class="mono text-amber" style="font-weight: 700;">AUTH REQUIRED // SUBMIT HARDWARE REVIEW</div>
              <div class="text-secondary" style="font-size: 12px;">
                Sign in with your operator account to rate this component and post field telemetry.
              </div>
            </div>
            <button type="button" id="modal-open-auth-btn" class="btn btn-primary btn-sm">
              [LOGIN / REGISTER]
            </button>
          </div>
        </div>
      `;
    }

    return `
      <form id="modal-review-form" class="panel mt-md" novalidate>
        <div class="panel-header">
          <span class="panel-title">POST HARDWARE REVIEW</span>
          <span class="text-muted mono" style="font-size: 11px;">
            OPERATOR: @${escapeHtml(state.auth?.user?.username || 'authenticated')}
          </span>
        </div>
        <div class="panel-body">
          ${formError ? `<div class="error-box">${escapeHtml(formError)}</div>` : ''}

          <div class="form-field mb-sm">
            <label>RATING (1–5)</label>
            <div class="btn-group" id="modal-rating-selector" role="group" aria-label="Select rating">
              ${renderRatingSelectorHtml(selectedRating)}
            </div>
          </div>

          <div class="form-field mb-md">
            <label for="modal-review-comment">REVIEW COMMENT</label>
            <textarea
              id="modal-review-comment"
              class="textarea"
              placeholder="Share thermals, stability, acoustics, or value observations..."
              maxlength="2000"
            >${escapeHtml(commentDraft)}</textarea>
          </div>

          <div class="flex-between">
            <span class="form-hint">Ratings immediately recalculate the module's average score.</span>
            <button
              type="submit"
              class="btn btn-primary"
              ${submittingReview ? 'disabled' : ''}
            >
              ${submittingReview ? '[TRANSMITTING...]' : '[SUBMIT REVIEW]'}
            </button>
          </div>
        </div>
      </form>
    `;
  }

  function renderModalContent() {
    if (!isModalActive() || !currentPart) return;

    if (modalTitleEl) {
      modalTitleEl.textContent = `INSPECT // #${currentPart.id} ${currentPart.title}`;
    }

    const totalReviews = Number(reviewsData?.total_items ?? 0);

    modalBodyEl.innerHTML = `
      ${renderPartHeaderAndSpecs()}

      <div class="panel">
        <div class="panel-header">
          <span class="panel-title">HARDWARE REVIEWS</span>
          <span class="badge ${totalReviews > 0 ? 'badge-amber' : 'badge-dim'}">
            ${totalReviews} REVIEW${totalReviews === 1 ? '' : 'S'}
          </span>
        </div>
        <div class="panel-body">
          <div id="modal-reviews-list">
            ${renderReviewsListHtml()}
          </div>
          <div id="modal-reviews-pagination"></div>
          ${renderReviewFormHtml()}
        </div>
      </div>
    `;

    // Mount reviews pagination
    const reviewsPagSlot = modalBodyEl.querySelector('#modal-reviews-pagination');
    if (reviewsPagSlot && reviewsData) {
      const pagNode = renderPagination(reviewsData, async (nextPage) => {
        reviewsPage = nextPage;
        await fetchReviewsOnly();
      });
      if (pagNode) reviewsPagSlot.appendChild(pagNode);
    }

    // Bind Builder quick action
    modalBodyEl.querySelector('#modal-add-builder-btn')?.addEventListener('click', () => {
      handleAddToBuilder(currentPart);
      renderModalContent();
      if (typeof onPartUpdated === 'function') onPartUpdated();
    });

    // Bind Compare quick action
    modalBodyEl.querySelector('#modal-toggle-compare-btn')?.addEventListener('click', () => {
      handleToggleCompare(currentPart);
      renderModalContent();
      if (typeof onPartUpdated === 'function') onPartUpdated();
    });

    // Bind Guest auth trigger
    modalBodyEl.querySelector('#modal-open-auth-btn')?.addEventListener('click', () => {
      closeModal();
      window.dispatchEvent(new CustomEvent('rigos:open-auth'));
    });

    // Bind Rating buttons
    modalBodyEl.querySelector('#modal-rating-selector')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-rating-val]');
      if (!btn) return;
      const val = Number(btn.dataset.ratingVal);
      if (val >= 1 && val <= 5) {
        selectedRating = val;
        const selector = modalBodyEl.querySelector('#modal-rating-selector');
        if (selector) selector.innerHTML = renderRatingSelectorHtml(selectedRating);
      }
    });

    // Keep comment draft synced if modal re-renders
    const commentInput = modalBodyEl.querySelector('#modal-review-comment');
    commentInput?.addEventListener('input', () => {
      commentDraft = commentInput.value;
    });

    // Bind Review submit
    modalBodyEl.querySelector('#modal-review-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submittingReview) return;

      const comment = (commentInput?.value ?? commentDraft).trim();
      commentDraft = commentInput?.value ?? commentDraft;
      formError = '';

      if (selectedRating < 1 || selectedRating > 5) {
        formError = 'Please select a rating between 1 and 5.';
        renderModalContent();
        return;
      }

      submittingReview = true;
      renderModalContent();

      try {
        await api.createReview(numericId, {
          rating: selectedRating,
          comment,
        });
        showToast('Review submitted. Average hardware rating updated.', 'success');
        commentDraft = '';
        selectedRating = 5;
        reviewsPage = 1;
        submittingReview = false;
        await fetchPartAndReviews();
        if (typeof onPartUpdated === 'function') onPartUpdated();
      } catch (err) {
        submittingReview = false;
        formError = formatApiError(err);
        showToast(formError, 'error');
        renderModalContent();
      }
    });

    // Bind Review delete buttons
    modalBodyEl.querySelector('#modal-reviews-list')?.addEventListener('click', async (e) => {
      const delBtn = e.target.closest('[data-delete-review]');
      if (!delBtn || delBtn.disabled) return;
      const reviewId = Number(delBtn.dataset.deleteReview);
      if (!Number.isInteger(reviewId) || reviewId <= 0) return;

      delBtn.disabled = true;
      delBtn.textContent = '[DELETING...]';

      try {
        await api.deleteReview(reviewId);
        showToast('Review deleted. Average hardware rating recalculated.', 'info');
        const currentCount = Array.isArray(reviewsData?.data) ? reviewsData.data.length : 0;
        if (currentCount <= 1 && reviewsPage > 1) {
          reviewsPage -= 1;
        }
        await fetchPartAndReviews();
        if (typeof onPartUpdated === 'function') onPartUpdated();
      } catch (err) {
        if (err?.status === 403) {
          showToast('Permission denied: you can only delete your own reviews.', 'error');
        } else {
          showToast(formatApiError(err), 'error');
        }
        if (delBtn.isConnected) {
          delBtn.disabled = false;
          delBtn.textContent = '[DEL]';
        }
      }
    });
  }

  async function fetchReviewsOnly() {
    if (!isModalActive()) return;
    const listEl = modalBodyEl.querySelector('#modal-reviews-list');
    if (listEl) {
      listEl.innerHTML = '<div class="loading-state">LOADING REVIEWS PAGE</div>';
    }
    try {
      reviewsData = await api.getPartReviews(numericId, {
        page: reviewsPage,
        limit: REVIEWS_PAGE_LIMIT,
      });
      if (!isModalActive()) return;
      renderModalContent();
    } catch (err) {
      if (!isModalActive()) return;
      showToast(formatApiError(err), 'error');
      renderModalContent();
    }
  }

  async function fetchPartAndReviews() {
    try {
      const [partRes, revRes] = await Promise.all([
        api.getPart(numericId),
        api.getPartReviews(numericId, {
          page: reviewsPage,
          limit: REVIEWS_PAGE_LIMIT,
        }),
      ]);
      if (!isModalActive()) return;
      currentPart = partRes;
      reviewsData = revRes;
      updateNbuRateFromPart(currentPart);
      renderModalContent();
    } catch (err) {
      if (!isModalActive()) return;
      modalBodyEl.innerHTML = `
        <div class="error-box">
          Failed to inspect hardware module #${numericId}:\n${escapeHtml(formatApiError(err))}
        </div>
        <div class="btn-group">
          <button type="button" class="btn btn-primary btn-sm" id="modal-retry-part">[RETRY]</button>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close-err">[CLOSE]</button>
        </div>
      `;
      modalBodyEl.querySelector('#modal-retry-part')?.addEventListener('click', () => {
        modalBodyEl.innerHTML = '<div class="loading-state">RETRYING HARDWARE QUERY</div>';
        fetchPartAndReviews();
      });
      modalBodyEl.querySelector('#modal-close-err')?.addEventListener('click', closeModal);
    }
  }

  await fetchPartAndReviews();
}
