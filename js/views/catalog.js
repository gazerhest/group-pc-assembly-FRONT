/**
 * Каталог комплектуючих та модальне вікно деталей/відгуків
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

const CATEGORY_PLURAL_UK = {
  cpu: 'Процесори',
  motherboard: 'Материнські плати',
  cooler: 'Охолодження',
  ram: "Оперативна пам'ять",
  gpu: 'Відеокарти',
  storage: 'Накопичувачі',
  psu: 'Блоки живлення',
  case: 'Корпуси',
};

const CATEGORY_SINGULAR_UK = {
  cpu: 'Процесор',
  motherboard: 'Материнська плата',
  cooler: 'Охолодження',
  ram: "Оперативна пам'ять",
  gpu: 'Відеокарта',
  storage: 'Накопичувач',
  psu: 'Блок живлення',
  case: 'Корпус',
};

const ORDERING_OPTIONS = [
  { value: '', label: 'За замовчуванням' },
  { value: 'price', label: 'Спочатку дешевші' },
  { value: '-price', label: 'Спочатку дорожчі' },
  { value: '-rating', label: 'Найвищий рейтинг' },
  { value: 'title', label: 'За назвою А–Я' },
  { value: '-created_at', label: 'Новіші' },
];

const CATALOG_PAGE_LIMIT = 12;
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
};

let activeRequestSeq = 0;

function formatCountUk(count, [one, few, many]) {
  const n = Math.abs(Number(count) || 0);
  const mod100 = n % 100;
  const mod10 = n % 10;
  if (mod100 >= 11 && mod100 <= 19) return `${n} ${many}`;
  if (mod10 === 1) return `${n} ${one}`;
  if (mod10 >= 2 && mod10 <= 4) return `${n} ${few}`;
  return `${n} ${many}`;
}

function localizeCategoryName(rawName, plural = false) {
  if (!rawName) return 'Інше';
  const key = String(rawName).trim().toLowerCase();
  const dict = plural ? CATEGORY_PLURAL_UK : CATEGORY_SINGULAR_UK;
  return dict[key] || String(rawName);
}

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

function hasActiveFilters() {
  return Boolean(
    catalogState.search.trim() ||
      catalogState.category ||
      catalogState.manufacturer ||
      catalogState.ordering
  );
}

function formatTimestamp(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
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
  if (!part) return 'Інше';
  const raw = typeof part.category === 'string' ? part.category : part.category?.name;
  return localizeCategoryName(raw, false);
}

function getManufacturerName(part) {
  if (!part) return '';
  if (typeof part.manufacturer === 'string') return part.manufacturer;
  return part.manufacturer?.name || '';
}

function handleAddToBuilder(part) {
  if (!part || part.id === undefined) return;
  addBuilderPart(part);
  const qty = getBuilderQuantity(part.id);
  showToast(
    qty > 1
      ? `У збірці: «${part.title}» (×${qty})`
      : `Додано в збірку: «${part.title}»`,
    'success'
  );
}

function handleToggleCompare(part) {
  if (!part || part.id === undefined) return false;
  const res = toggleComparePart(part);
  if (!res || res.ok === false) {
    showToast(
      res?.action === 'mismatch'
        ? 'Порівнювати можна лише товари однієї категорії. Очистіть список порівняння.'
        : res?.message || 'Порівнювати можна лише товари однієї категорії.',
      'warning'
    );
    return false;
  }
  if (res.action === 'added') {
    showToast(`Додано до порівняння: «${part.title}»`, 'success');
  } else if (res.action === 'removed') {
    showToast(`Прибрано з порівняння: «${part.title}»`, 'info');
  }
  return true;
}

function buildPartCardHtml(part) {
  const qty = getBuilderQuantity(part.id);
  const inBuilder = qty > 0;
  const inCompare = isPartInCompare(part.id);
  const catName = getCategoryName(part);
  const mfrName = getManufacturerName(part);

  const builderLabel = inBuilder
    ? qty > 1
      ? `У збірці (×${qty})`
      : 'У збірці ✓'
    : 'У збірку';
  const compareLabel = inCompare ? 'У порівнянні ✓' : 'Порівняти';

  return `
    <article
      class="part-card"
      data-part-id="${Number(part.id)}"
    >
      <div class="part-card-head">
        <div class="flex-row" style="gap: 6px; min-width: 0;">
          <span class="badge badge-blue">${escapeHtml(catName)}</span>
          ${
            mfrName
              ? `<span class="text-secondary" style="font-size: 12px; font-weight: 500;">${escapeHtml(mfrName)}</span>`
              : ''
          }
        </div>
        ${renderRatingBar(part.rating)}
      </div>

      <div
        class="part-card-title"
        data-action="inspect"
        data-part-id="${Number(part.id)}"
        role="button"
        tabindex="0"
        title="Переглянути характеристики та відгуки"
      >
        ${escapeHtml(part.title)}
      </div>

      <div class="part-card-meta">
        ${formatPrice(part.price, part.price_uah)}
        <span
          class="text-secondary"
          style="font-size: 12px; cursor: pointer;"
          data-action="inspect"
          data-part-id="${Number(part.id)}"
        >
          Детальніше →
        </span>
      </div>

      ${renderSpecBadges(part.specs, 3)}

      <div class="part-card-footer">
        <button
          type="button"
          class="btn btn-sm ${inBuilder ? 'btn-soft' : 'btn-primary'}"
          style="flex: 1;"
          data-action="rack"
          data-part-id="${Number(part.id)}"
        >
          ${builderLabel}
        </button>
        <button
          type="button"
          class="btn btn-sm ${inCompare ? 'btn-soft' : 'btn-ghost'}"
          style="flex: 1;"
          data-action="compare"
          data-part-id="${Number(part.id)}"
        >
          ${compareLabel}
        </button>
      </div>
    </article>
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
    showToast(`Не вдалося завантажити фільтри каталогу: ${formatApiError(err)}`, 'warning');
  }
}

function buildCategoryChipsHtml() {
  const activeCat = String(catalogState.category || '');
  const allBtn = `
    <button
      type="button"
      class="chip-btn${activeCat === '' ? ' active' : ''}"
      data-cat-chip=""
      aria-pressed="${activeCat === '' ? 'true' : 'false'}"
    >
      Усі
    </button>
  `;
  const catBtns = (state.categories || [])
    .map((cat) => {
      const idStr = String(cat.id);
      const isActive = activeCat === idStr;
      const label = localizeCategoryName(cat.name, true);
      return `
        <button
          type="button"
          class="chip-btn${isActive ? ' active' : ''}"
          data-cat-chip="${escapeHtml(idStr)}"
          aria-pressed="${isActive ? 'true' : 'false'}"
          title="${escapeHtml(cat.description || label)}"
        >
          ${escapeHtml(label)}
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

  container.innerHTML = `
    <section class="catalog-view">
      <div class="section-header">
        <div>
          <h1 class="section-title">Каталог комплектуючих</h1>
        </div>
        <div class="flex-row" id="catalog-summary-badges">
          <span class="badge badge-blue" id="catalog-count-badge">Завантаження…</span>
        </div>
      </div>

      <div
        id="catalog-category-chips"
        class="chip-strip mb-md"
        role="group"
        aria-label="Категорії комплектуючих"
      >
        ${buildCategoryChipsHtml()}
      </div>

      <div class="filter-bar" role="search" aria-label="Пошук та фільтри каталогу">
        <input
          type="search"
          id="catalog-search"
          class="input"
          placeholder="Пошук за назвою..."
          value="${escapeHtml(catalogState.search)}"
          autocomplete="off"
        />

        <select id="catalog-manufacturer" class="select" aria-label="Виробник">
          <option value="">Усі виробники</option>
          ${manufacturerOptions}
        </select>

        <select id="catalog-ordering" class="select" aria-label="Сортування">
          ${orderingOptions}
        </select>

        <button
          type="button"
          id="catalog-reset-btn"
          class="btn btn-ghost btn-sm"
          ${hasActiveFilters() ? '' : 'hidden'}
        >
          Скинути
        </button>
      </div>

      <div id="catalog-results">
        <div class="loading-state">Завантаження каталогу…</div>
      </div>

      <div id="catalog-pagination"></div>
    </section>
  `;

  const searchInput = container.querySelector('#catalog-search');
  const manufacturerSelect = container.querySelector('#catalog-manufacturer');
  const orderingSelect = container.querySelector('#catalog-ordering');
  const resetBtn = container.querySelector('#catalog-reset-btn');
  const chipsBar = container.querySelector('#catalog-category-chips');
  const resultsEl = container.querySelector('#catalog-results');
  const paginationEl = container.querySelector('#catalog-pagination');
  const countBadge = container.querySelector('#catalog-count-badge');

  let currentParts = [];
  let searchDebounceTimer = null;

  function syncResetButton() {
    if (!resetBtn) return;
    resetBtn.hidden = !hasActiveFilters();
  }

  function renderCurrentParts() {
    if (!resultsEl || !container.isConnected) return;

    if (!currentParts.length) {
      resultsEl.innerHTML = `
        <div class="empty-state">
          За обраними параметрами товарів не знайдено.
          ${
            hasActiveFilters()
              ? `
                <div class="mt-sm">
                  <button type="button" class="btn btn-soft btn-sm" id="catalog-empty-reset">Скинути фільтри</button>
                </div>
              `
              : ''
          }
        </div>
      `;
      resultsEl.querySelector('#catalog-empty-reset')?.addEventListener('click', resetFilters);
      return;
    }

    resultsEl.innerHTML = `<div class="grid-cards">${currentParts.map(buildPartCardHtml).join('')}</div>`;
  }

  function updateCategoryChipsUi() {
    if (!chipsBar) return;
    chipsBar.innerHTML = buildCategoryChipsHtml();
  }

  async function loadCatalog({ scrollTop = false } = {}) {
    const seq = ++activeRequestSeq;
    if (!resultsEl || !container.isConnected) return;

    syncResetButton();
    resultsEl.innerHTML = '<div class="loading-state">Завантаження каталогу…</div>';
    if (countBadge) {
      countBadge.textContent = 'Завантаження…';
      countBadge.className = 'badge badge-dim';
    }

    const params = {
      page: catalogState.page,
      limit: CATALOG_PAGE_LIMIT,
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

      if (res?.total_pages > 0 && catalogState.page > res.total_pages) {
        catalogState.page = res.total_pages;
        return loadCatalog({ scrollTop });
      }

      currentParts = items;

      if (countBadge) {
        const totalItems = Number(res?.total_items ?? items.length);
        countBadge.textContent = formatCountUk(totalItems, ['товар', 'товари', 'товарів']);
        countBadge.className = totalItems > 0 ? 'badge badge-blue' : 'badge badge-dim';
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
      if (countBadge) {
        countBadge.textContent = 'Помилка';
        countBadge.className = 'badge badge-red';
      }
      resultsEl.innerHTML = `
        <div class="error-box">
          Не вдалося завантажити каталог:\n${escapeHtml(formatApiError(err))}
          <div class="mt-sm">
            <button type="button" class="btn btn-sm btn-primary" id="catalog-retry-btn">Спробувати ще раз</button>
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
    catalogState.page = 1;

    if (searchInput) searchInput.value = '';
    if (manufacturerSelect) manufacturerSelect.value = '';
    if (orderingSelect) orderingSelect.value = '';
    updateCategoryChipsUi();
    syncResetButton();
    loadCatalog();
  }

  // Live debounced search
  searchInput?.addEventListener('input', () => {
    catalogState.search = searchInput.value;
    catalogState.page = 1;
    syncResetButton();
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      loadCatalog();
    }, 260);
  });

  // Category quick chips
  chipsBar?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-cat-chip]');
    if (!chip) return;
    const nextCat = chip.dataset.catChip || '';
    if (String(catalogState.category) === nextCat) return;
    catalogState.category = nextCat;
    catalogState.page = 1;
    updateCategoryChipsUi();
    syncResetButton();
    loadCatalog();
  });

  // Manufacturer select
  manufacturerSelect?.addEventListener('change', () => {
    catalogState.manufacturer = manufacturerSelect.value;
    catalogState.page = 1;
    syncResetButton();
    loadCatalog();
  });

  // Ordering select
  orderingSelect?.addEventListener('change', () => {
    catalogState.ordering = orderingSelect.value;
    catalogState.page = 1;
    syncResetButton();
    loadCatalog();
  });

  // Reset filters button
  resetBtn?.addEventListener('click', resetFilters);

  // Delegated actions on cards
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
  // SimpleJWT tokens from /login/ omit is_staff; allow admin moderation attempt and handle 403 cleanly
  return user.is_staff !== false;
}

function renderRatingSelectorHtml(selectedRating) {
  return [1, 2, 3, 4, 5]
    .map((val) => {
      const active = val === selectedRating;
      return `
        <button
          type="button"
          class="btn btn-sm ${active ? 'btn-primary' : 'btn-ghost'}"
          data-rating-val="${val}"
          aria-pressed="${active ? 'true' : 'false'}"
        >
          ${val} ★
        </button>
      `;
    })
    .join('');
}

export async function openPartDetailModal(partId, onPartUpdated = null) {
  const numericId = Number(partId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    showToast('Некоректний ідентифікатор товару.', 'error');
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
    'Деталі комплектуючого',
    '<div class="loading-state">Завантаження характеристик та відгуків…</div>',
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
        ? `У збірці (×${qty})`
        : 'У збірці ✓'
      : 'Додати в збірку';
    const compareBtnLabel = inCompare ? 'У порівнянні ✓' : 'Порівняти';

    return `
      <div class="panel mb-md">
        <div class="panel-body">
          <div class="flex-between mb-sm">
            <div class="flex-row" style="gap: 8px;">
              <span class="badge badge-blue">${escapeHtml(catName)}</span>
              ${
                mfrName
                  ? `<span class="text-secondary" style="font-size: 13px; font-weight: 500;">${escapeHtml(mfrName)}${escapeHtml(mfrCountry)}</span>`
                  : ''
              }
              ${
                safeUrl
                  ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-ghost btn-sm">Сайт виробника ↗</a>`
                  : ''
              }
            </div>
            <div>${renderRatingBar(currentPart.rating)}</div>
          </div>

          <h3 style="font-size: 20px; margin-bottom: 12px;">${escapeHtml(currentPart.title)}</h3>

          <div class="flex-between" style="padding: 12px 14px; background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius);">
            <div>
              <div class="text-muted" style="font-size: 12px; margin-bottom: 2px;">Ціна</div>
              <div style="font-size: 18px;">${formatPrice(currentPart.price, currentPart.price_uah)}</div>
            </div>
            <div class="btn-group">
              <button
                type="button"
                id="modal-add-builder-btn"
                class="btn ${inBuilder ? 'btn-soft' : 'btn-primary'}"
              >
                ${builderBtnLabel}
              </button>
              <button
                type="button"
                id="modal-toggle-compare-btn"
                class="btn ${inCompare ? 'btn-soft' : 'btn-ghost'}"
              >
                ${compareBtnLabel}
              </button>
            </div>
          </div>

          ${
            currentPart.description
              ? `
                <div class="mt-md">
                  <div class="text-muted" style="font-size: 12px; font-weight: 600; margin-bottom: 4px;">Опис</div>
                  <p style="margin: 0; color: var(--text-secondary); white-space: pre-wrap;">${escapeHtml(currentPart.description)}</p>
                </div>
              `
              : ''
          }
        </div>
      </div>

      <div class="panel mb-md">
        <div class="panel-header">
          <span class="panel-title">Характеристики</span>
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
      return '<div class="empty-state">Відгуків поки немає. Станьте першим, хто поділиться враженнями!</div>';
    }

    return items
      .map((rev) => {
        const deletable = canDeleteReview(rev);
        return `
          <div class="review-item" data-review-id="${Number(rev.id)}">
            <div class="review-head">
              <div class="flex-row">
                <span class="review-author">${escapeHtml(rev.author || 'Користувач')}</span>
                ${renderRatingBar(rev.rating)}
              </div>
              <div class="flex-row">
                <span class="review-date">${escapeHtml(formatTimestamp(rev.created_at))}</span>
                ${
                  deletable
                    ? `<button type="button" class="btn btn-ghost btn-sm" data-delete-review="${Number(rev.id)}">Видалити</button>`
                    : ''
                }
              </div>
            </div>
            <div class="review-comment">${
              rev.comment
                ? escapeHtml(rev.comment)
                : '<span class="text-muted">Без текстового коментаря</span>'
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
              <div style="font-weight: 600;">Залишити відгук</div>
              <div class="text-secondary" style="font-size: 13px;">
                Увійдіть у свій акаунт, щоб оцінити товар і поділитися відгуком.
              </div>
            </div>
            <button type="button" id="modal-open-auth-btn" class="btn btn-primary btn-sm">
              Увійти
            </button>
          </div>
        </div>
      `;
    }

    return `
      <form id="modal-review-form" class="panel mt-md" novalidate>
        <div class="panel-header">
          <span class="panel-title">Написати відгук</span>
          <span class="text-secondary" style="font-size: 12px;">
            ${escapeHtml(state.auth?.user?.username || 'Авторизований користувач')}
          </span>
        </div>
        <div class="panel-body">
          ${formError ? `<div class="error-box">${escapeHtml(formError)}</div>` : ''}

          <div class="form-field mb-sm">
            <label>Оцінка</label>
            <div class="btn-group" id="modal-rating-selector" role="group" aria-label="Оберіть оцінку">
              ${renderRatingSelectorHtml(selectedRating)}
            </div>
          </div>

          <div class="form-field mb-md">
            <label for="modal-review-comment">Коментар</label>
            <textarea
              id="modal-review-comment"
              class="textarea"
              placeholder="Розкажіть про враження, температури, тишу роботи або зручність встановлення..."
              maxlength="2000"
            >${escapeHtml(commentDraft)}</textarea>
          </div>

          <div class="flex-between">
            <span class="form-hint">Середній рейтинг оновиться одразу після публікації.</span>
            <button
              type="submit"
              class="btn btn-primary"
              ${submittingReview ? 'disabled' : ''}
            >
              ${submittingReview ? 'Надсилання…' : 'Надіслати відгук'}
            </button>
          </div>
        </div>
      </form>
    `;
  }

  function renderModalContent() {
    if (!isModalActive() || !currentPart) return;

    if (modalTitleEl) {
      modalTitleEl.textContent = currentPart.title;
    }

    const totalReviews = Number(reviewsData?.total_items ?? 0);

    modalBodyEl.innerHTML = `
      ${renderPartHeaderAndSpecs()}

      <div class="panel">
        <div class="panel-header">
          <span class="panel-title">Відгуки</span>
          <span class="badge ${totalReviews > 0 ? 'badge-blue' : 'badge-dim'}">
            ${formatCountUk(totalReviews, ['відгук', 'відгуки', 'відгуків'])}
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
        formError = 'Оберіть оцінку від 1 до 5.';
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
        showToast('Відгук додано. Рейтинг оновлено.', 'success');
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
      delBtn.textContent = 'Видалення…';

      try {
        await api.deleteReview(reviewId);
        showToast('Відгук видалено.', 'info');
        const currentCount = Array.isArray(reviewsData?.data) ? reviewsData.data.length : 0;
        if (currentCount <= 1 && reviewsPage > 1) {
          reviewsPage -= 1;
        }
        await fetchPartAndReviews();
        if (typeof onPartUpdated === 'function') onPartUpdated();
      } catch (err) {
        if (err?.status === 403) {
          showToast('Немає прав: можна видаляти лише власні відгуки.', 'error');
        } else {
          showToast(formatApiError(err), 'error');
        }
        if (delBtn.isConnected) {
          delBtn.disabled = false;
          delBtn.textContent = 'Видалити';
        }
      }
    });
  }

  async function fetchReviewsOnly() {
    if (!isModalActive()) return;
    const listEl = modalBodyEl.querySelector('#modal-reviews-list');
    if (listEl) {
      listEl.innerHTML = '<div class="loading-state">Завантаження відгуків…</div>';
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
          Не вдалося завантажити товар:\n${escapeHtml(formatApiError(err))}
        </div>
        <div class="btn-group">
          <button type="button" class="btn btn-primary btn-sm" id="modal-retry-part">Спробувати ще раз</button>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close-err">Закрити</button>
        </div>
      `;
      modalBodyEl.querySelector('#modal-retry-part')?.addEventListener('click', () => {
        modalBodyEl.innerHTML = '<div class="loading-state">Повторне завантаження…</div>';
        fetchPartAndReviews();
      });
      modalBodyEl.querySelector('#modal-close-err')?.addEventListener('click', closeModal);
    }
  }

  await fetchPartAndReviews();
}
