/**
 * Конструктор ПК
 * Двоколонковий інтерфейс:
 *  - Ліворуч (.rack-panel): 8 слотів комплектуючих, перевірка сумісності та живлення, збереження й експорт.
 *  - Праворуч (.picker-panel): підбір сумісних комплектуючих із пошуком, сортуванням і пагінацією.
 */

import { api } from '../api.js';
import {
  state,
  BUILDER_SLOTS,
  SINGLE_SLOT_ROLES,
  MULTI_SLOT_ROLES,
  isAuthenticated,
  addBuilderPart,
  setBuilderPartQuantity,
  removeBuilderPart,
  clearBuilder,
  setBuilderMeta,
  setBuilderItems,
  getBuilderSelectedIds,
  updateNbuRateFromPart,
  setCatalogMeta,
  subscribe,
} from '../state.js';
import {
  escapeHtml,
  formatPrice,
  showToast,
  formatApiError,
  renderPagination,
  renderSpecBadges,
  renderRatingBar,
  exportBuildTxt,
  exportBuildJson,
  copyToClipboard,
} from '../ui.js';

const PICKER_LIMIT = 8;

const SLOT_LABELS_UK = {
  CPU: 'Процесор',
  Motherboard: 'Материнська плата',
  Cooler: 'Охолодження',
  RAM: "Оперативна пам'ять",
  GPU: 'Відеокарта',
  Storage: 'Накопичувач',
  PSU: 'Блок живлення',
  Case: 'Корпус',
};

const ORDERING_OPTIONS = [
  { value: '', label: 'За замовчуванням' },
  { value: 'price', label: 'Спочатку дешевші' },
  { value: '-price', label: 'Спочатку дорожчі' },
  { value: '-rating', label: 'Найвищий рейтинг' },
  { value: 'title', label: 'За назвою А–Я' },
];

/**
 * Module-scoped persistent UI state for the Builder view.
 * activeSlot always stores the backend English category name (e.g. 'CPU', 'Motherboard').
 */
const builderUI = {
  activeSlot: 'CPU',
  compatibleOnly: true,
  search: '',
  ordering: '',
  page: 1,
  pickerLoading: false,
  pickerError: '',
  pickerData: null,
  pickerCache: new Map(),
  checkLoading: false,
  checkError: '',
  checkResult: null,
  saving: false,
  lastSavedBuild: null,
  activeContainer: null,
  unsubscribe: null,
};

let pickerReqSeq = 0;
let checkReqSeq = 0;
let searchDebounceTimer = null;

function getSlotLabel(slotName) {
  if (!slotName) return '';
  if (SLOT_LABELS_UK[slotName]) return SLOT_LABELS_UK[slotName];
  const lower = String(slotName).trim().toLowerCase();
  const entry = Object.entries(SLOT_LABELS_UK).find(([k]) => k.toLowerCase() === lower);
  return entry ? entry[1] : String(slotName);
}

function getPartCategoryName(part) {
  if (!part) return '';
  if (typeof part.category === 'string') return part.category.trim();
  return part.category?.name?.trim() || '';
}

function getPartManufacturerName(part) {
  if (!part) return '';
  if (typeof part.manufacturer === 'string') return part.manufacturer.trim();
  return part.manufacturer?.name?.trim() || '';
}

function isMultiSlot(slotName) {
  const role = String(slotName || '').trim().toLowerCase();
  if (Array.isArray(MULTI_SLOT_ROLES) && MULTI_SLOT_ROLES.includes(role)) {
    return true;
  }
  if (Array.isArray(SINGLE_SLOT_ROLES) && SINGLE_SLOT_ROLES.includes(role)) {
    return false;
  }
  return ['ram', 'gpu', 'storage'].includes(role);
}

function getItemsForSlot(slotName) {
  const target = String(slotName || '').trim().toLowerCase();
  return state.builder.items.filter(
    (entry) => getPartCategoryName(entry.part).toLowerCase() === target
  );
}

function getPartQtyInRack(partId) {
  const id = Number(partId);
  const found = state.builder.items.find((entry) => Number(entry.part?.id) === id);
  return found ? Number(found.quantity) || 1 : 0;
}

function computeLocalTotals() {
  let totalPrice = 0;
  let totalPriceUah = 0;
  let hasAllUah = state.builder.items.length > 0;
  let totalTdp = 0;

  for (const entry of state.builder.items) {
    const qty = Math.max(1, Number(entry.quantity) || 1);
    const price = Number(entry.part?.price || 0);
    if (Number.isFinite(price)) {
      totalPrice += price * qty;
    }
    const uah = entry.part?.price_uah;
    if (uah !== undefined && uah !== null && Number.isFinite(Number(uah))) {
      totalPriceUah += Number(uah) * qty;
    } else {
      hasAllUah = false;
    }
    const tdp = Number(entry.part?.specs?.tdp_watts || 0);
    if (Number.isFinite(tdp) && tdp > 0) {
      totalTdp += Math.round(tdp) * qty;
    }
  }

  const recommendedPsu = totalTdp > 0 ? Math.ceil(totalTdp * 1.2) : 0;
  return {
    total_price: totalPrice,
    total_price_uah: hasAllUah ? totalPriceUah : null,
    total_tdp: totalTdp,
    recommended_psu_watts: recommendedPsu,
  };
}

function getSelectedPsuWatts() {
  const psuEntry = getItemsForSlot('PSU')[0];
  const watts = Number(psuEntry?.part?.specs?.power_watts);
  return Number.isFinite(watts) && watts > 0 ? watts : null;
}

async function ensureCategoriesLoaded() {
  if (Array.isArray(state.categories) && state.categories.length > 0) {
    return state.categories;
  }
  try {
    const cats = await api.getCategories();
    if (Array.isArray(cats)) {
      setCatalogMeta(cats, state.manufacturers);
      return cats;
    }
  } catch {
    // Non-fatal; caller handles missing category ID gracefully
  }
  return state.categories || [];
}

async function resolveCategoryId(slotName) {
  const cats = await ensureCategoriesLoaded();
  const target = String(slotName || '').trim().toLowerCase();
  const match = cats.find((c) => String(c.name || '').trim().toLowerCase() === target);
  return match ? match.id : null;
}

async function inspectPart(partId) {
  try {
    const mod = await import('./catalog.js');
    if (typeof mod.openPartDetailModal === 'function') {
      await mod.openPartDetailModal(partId);
    }
  } catch (err) {
    showToast(formatApiError(err), 'error');
  }
}

function buildExportSnapshot() {
  const local = computeLocalTotals();
  const check = builderUI.checkResult;
  return {
    id: state.builder.editingBuildId ?? builderUI.lastSavedBuild?.id ?? null,
    title: state.builder.title.trim() || 'Збірка ПК без назви',
    author: state.auth?.user?.username || 'гість',
    is_public: state.builder.is_public,
    share_token: builderUI.lastSavedBuild?.share_token || null,
    items: state.builder.items,
    total_price: check?.total_price ?? local.total_price,
    total_price_uah: check?.total_price_uah ?? local.total_price_uah,
    total_tdp: check?.total_tdp ?? local.total_tdp,
    recommended_psu_watts: check?.recommended_psu_watts ?? local.recommended_psu_watts,
    is_compatible: check ? Boolean(check.is_compatible) : null,
    errors: check?.errors || [],
  };
}

/**
 * Loads an existing Build (from Builds directory, My Builds, or Shared Build)
 * into the PC Builder for editing, hydrating full Part details via api.getPart().
 */
export async function loadBuildIntoBuilder(build) {
  if (!build || typeof build !== 'object') {
    showToast('Некоректні дані збірки.', 'error');
    return;
  }

  let fullBuild = build;
  if (!Array.isArray(fullBuild.items) && fullBuild.id) {
    try {
      fullBuild = await api.getBuild(fullBuild.id);
    } catch (err) {
      showToast(formatApiError(err), 'error');
      return;
    }
  }

  const rawItems = Array.isArray(fullBuild.items) ? fullBuild.items : [];
  showToast(`Завантаження збірки «${fullBuild.title || `#${fullBuild.id}`}»…`, 'info');

  const hydrated = await Promise.all(
    rawItems.map(async (item) => {
      const qty = Math.max(1, Math.floor(Number(item.quantity) || 1));
      const pid = Number(item.part_id ?? item.part?.id ?? item.id);

      if (item.part && item.part.id && typeof item.part.category === 'object' && item.part.manufacturer) {
        updateNbuRateFromPart(item.part);
        return { part: item.part, quantity: qty };
      }

      if (Number.isInteger(pid) && pid > 0) {
        try {
          const fullPart = await api.getPart(pid);
          updateNbuRateFromPart(fullPart);
          return { part: fullPart, quantity: qty };
        } catch {
          // Graceful fallback if part lookup fails
        }
      }

      return {
        part: {
          id: pid,
          title: item.part_title || item.part?.title || `Товар #${pid}`,
          category:
            typeof item.category === 'string'
              ? { name: item.category }
              : item.category || { name: 'Component' },
          manufacturer: item.manufacturer || { name: '' },
          price: item.unit_price ?? item.part?.price ?? 0,
          price_uah: item.unit_price_uah ?? item.part?.price_uah ?? null,
          rating: item.part?.rating ?? 0,
          specs: item.specs || item.part?.specs || {},
        },
        quantity: qty,
      };
    })
  );

  setBuilderItems(hydrated.filter((entry) => entry && entry.part && entry.part.id));
  setBuilderMeta({
    editingBuildId: fullBuild.id ?? null,
    title: fullBuild.title || '',
    is_public: fullBuild.is_public !== undefined ? Boolean(fullBuild.is_public) : true,
  });

  builderUI.lastSavedBuild = fullBuild.share_token ? fullBuild : null;
  builderUI.page = 1;

  if (window.location.hash !== '#/builder') {
    window.location.hash = '#/builder';
  } else if (builderUI.activeContainer && builderUI.activeContainer.isConnected) {
    await renderBuilderView(builderUI.activeContainer);
  }
}

/**
 * Main Builder View entry point.
 */
export async function renderBuilderView(container) {
  if (!container) return;

  if (typeof builderUI.unsubscribe === 'function') {
    builderUI.unsubscribe();
    builderUI.unsubscribe = null;
  }

  builderUI.activeContainer = container;

  const activeSlotLabel = getSlotLabel(builderUI.activeSlot);

  container.innerHTML = `
    <div class="section-header">
      <div>
        <h1 class="section-title">Конструктор ПК</h1>
        <div class="section-subtitle">
          Оберіть слот ліворуч та додайте сумісні комплектуючі праворуч
        </div>
      </div>
    </div>

    <div class="builder-layout">
      <!-- Left Column: Slots, Compatibility & Save -->
      <section class="rack-panel" aria-label="Склад збірки ПК">
        <div id="builder-editing-banner"></div>

        <div class="panel mb-md">
          <div class="panel-header">
            <span class="panel-title">Комплектуючі</span>
            <span id="rack-slot-summary" class="badge badge-dim">0 / 8</span>
          </div>
          <div id="builder-rack-slots"></div>
        </div>

        <div class="panel mb-md">
          <div class="panel-header">
            <span class="panel-title">Сумісність та живлення</span>
            <span id="compat-status-badge" class="badge badge-dim">Додайте деталі</span>
          </div>
          <div class="panel-body">
            <div id="builder-telemetry-metrics" class="telemetry-bar"></div>
            <div id="builder-psu-meter-wrap" class="mb-md"></div>
            <div id="builder-compat-log" class="compat-log" aria-live="polite"></div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <span class="panel-title">Збереження</span>
            <span id="builder-auth-hint" class="badge badge-dim"></span>
          </div>
          <div class="panel-body">
            <div class="form-field mb-sm">
              <label for="builder-title-input">Назва збірки</label>
              <input
                type="text"
                id="builder-title-input"
                class="input"
                maxlength="120"
                placeholder="Наприклад: Ігровий ПК на AM5"
                value="${escapeHtml(state.builder.title)}"
              />
            </div>

            <div class="flex-between mb-md">
              <label class="checkbox-label">
                <input
                  type="checkbox"
                  id="builder-public-toggle"
                  ${state.builder.is_public ? 'checked' : ''}
                />
                <span>Публічна збірка</span>
              </label>
            </div>

            <div class="btn-group mb-sm" id="builder-save-actions">
              <button type="button" id="builder-save-btn" class="btn btn-primary"></button>
              <button type="button" id="builder-export-txt-btn" class="btn btn-ghost btn-sm">Експорт .txt</button>
              <button type="button" id="builder-export-json-btn" class="btn btn-ghost btn-sm">Експорт .json</button>
              <button type="button" id="builder-clear-btn" class="btn btn-ghost btn-sm">Очистити</button>
            </div>

            <div id="builder-share-output"></div>
          </div>
        </div>
      </section>

      <!-- Right Column: Compatible Part Picker -->
      <section class="picker-panel" aria-label="Підбір комплектуючих">
        <div class="panel">
          <div class="panel-header">
            <div class="flex-row" style="gap: 8px;">
              <span class="panel-title" id="picker-heading">Вибір: ${escapeHtml(activeSlotLabel)}</span>
              <span id="picker-count-badge" class="badge badge-dim">—</span>
            </div>
            <label class="checkbox-label" title="Показувати лише комплектуючі, сумісні з уже обраними">
              <input
                type="checkbox"
                id="picker-compat-toggle"
                ${builderUI.compatibleOnly ? 'checked' : ''}
              />
              <span>Лише сумісні</span>
            </label>
          </div>

          <div class="panel-body">
            <div id="picker-mode-notice"></div>

            <div class="filter-bar" style="margin-bottom: 12px;">
              <input
                type="search"
                id="picker-search-input"
                class="input"
                placeholder="Пошук у категорії «${escapeHtml(activeSlotLabel)}»..."
                value="${escapeHtml(builderUI.search)}"
              />
              <select id="picker-ordering-select" class="select" aria-label="Сортування">
                ${ORDERING_OPTIONS.map(
                  (opt) =>
                    `<option value="${escapeHtml(opt.value)}" ${
                      builderUI.ordering === opt.value ? 'selected' : ''
                    }>${escapeHtml(opt.label)}</option>`
                ).join('')}
              </select>
            </div>

            <div id="picker-results"></div>
            <div id="picker-pagination"></div>
          </div>
        </div>
      </section>
    </div>
  `;

  // DOM references
  const editingBannerEl = container.querySelector('#builder-editing-banner');
  const rackSummaryEl = container.querySelector('#rack-slot-summary');
  const rackSlotsEl = container.querySelector('#builder-rack-slots');
  const compatBadgeEl = container.querySelector('#compat-status-badge');
  const telemetryMetricsEl = container.querySelector('#builder-telemetry-metrics');
  const psuMeterWrapEl = container.querySelector('#builder-psu-meter-wrap');
  const compatLogEl = container.querySelector('#builder-compat-log');
  const authHintEl = container.querySelector('#builder-auth-hint');
  const titleInputEl = container.querySelector('#builder-title-input');
  const publicToggleEl = container.querySelector('#builder-public-toggle');
  const saveBtnEl = container.querySelector('#builder-save-btn');
  const exportTxtBtnEl = container.querySelector('#builder-export-txt-btn');
  const exportJsonBtnEl = container.querySelector('#builder-export-json-btn');
  const clearBtnEl = container.querySelector('#builder-clear-btn');
  const shareOutputEl = container.querySelector('#builder-share-output');

  const pickerHeadingEl = container.querySelector('#picker-heading');
  const pickerCountBadgeEl = container.querySelector('#picker-count-badge');
  const pickerCompatToggleEl = container.querySelector('#picker-compat-toggle');
  const pickerModeNoticeEl = container.querySelector('#picker-mode-notice');
  const pickerSearchEl = container.querySelector('#picker-search-input');
  const pickerOrderingEl = container.querySelector('#picker-ordering-select');
  const pickerResultsEl = container.querySelector('#picker-results');
  const pickerPaginationEl = container.querySelector('#picker-pagination');

  function isMounted() {
    return Boolean(container && container.isConnected && builderUI.activeContainer === container);
  }

  /* ------------------------------------------------------------------------
   * Renderers
   * ---------------------------------------------------------------------- */

  function renderEditingBanner() {
    const editId = state.builder.editingBuildId;
    if (!editId) {
      editingBannerEl.innerHTML = '';
      return;
    }
    editingBannerEl.innerHTML = `
      <div class="panel mb-md">
        <div class="panel-body flex-between" style="padding: 10px 14px;">
          <div class="flex-row" style="gap: 8px;">
            <span class="badge badge-blue">Редагування збірки #${escapeHtml(editId)}</span>
          </div>
          <button type="button" id="cancel-edit-btn" class="btn btn-soft btn-sm">
            Нова збірка
          </button>
        </div>
      </div>
    `;
    editingBannerEl.querySelector('#cancel-edit-btn')?.addEventListener('click', () => {
      applyRackMutation(() => {
        clearBuilder();
        builderUI.checkResult = null;
        builderUI.checkError = '';
        builderUI.lastSavedBuild = null;
        builderUI.page = 1;
      });
      showToast('Розпочато нову збірку.', 'info');
    });
  }

  function renderRackSlots() {
    const slots =
      Array.isArray(BUILDER_SLOTS) && BUILDER_SLOTS.length
        ? BUILDER_SLOTS
        : ['CPU', 'Motherboard', 'Cooler', 'RAM', 'GPU', 'Storage', 'PSU', 'Case'];

    let populatedCount = 0;
    const rowsHtml = slots
      .map((slotName) => {
        const slotLabel = getSlotLabel(slotName);
        const items = getItemsForSlot(slotName);
        const multi = isMultiSlot(slotName);
        const isActive = builderUI.activeSlot.toLowerCase() === slotName.toLowerCase();
        if (items.length > 0) populatedCount += 1;

        if (items.length === 0) {
          return `
            <div class="slot-row empty${isActive ? ' active' : ''}" data-slot-select="${escapeHtml(slotName)}" style="cursor: pointer;">
              <div class="slot-info">
                <div class="slot-label">
                  <span>${escapeHtml(slotLabel)}</span>
                </div>
                <div class="text-muted" style="font-size: 12px;">Не обрано</div>
              </div>
              <div class="slot-actions">
                <button
                  type="button"
                  class="btn ${isActive ? 'btn-soft' : 'btn-ghost'} btn-sm"
                  data-action="activate-slot"
                  data-slot="${escapeHtml(slotName)}"
                >
                  Обрати →
                </button>
              </div>
            </div>
          `;
        }

        if (!multi) {
          const entry = items[0];
          const part = entry.part;
          const mfr = getPartManufacturerName(part);
          return `
            <div class="slot-row${isActive ? ' active' : ''}" data-slot-select="${escapeHtml(slotName)}" style="cursor: pointer;">
              <div class="slot-info">
                <div class="slot-label">
                  <span>${escapeHtml(slotLabel)}</span>
                  ${mfr ? `<span class="text-secondary" style="font-weight: 400;">· ${escapeHtml(mfr)}</span>` : ''}
                </div>
                <div
                  class="slot-part-title"
                  style="cursor: pointer;"
                  data-action="inspect-part"
                  data-part-id="${Number(part.id)}"
                  title="Переглянути характеристики"
                >
                  ${escapeHtml(part.title)}
                </div>
                <div class="flex-row mt-sm" style="gap: 8px;">
                  ${formatPrice(part.price, part.price_uah)}
                  ${part.specs?.tdp_watts ? `<span class="badge badge-dim">${escapeHtml(part.specs.tdp_watts)} Вт</span>` : ''}
                  ${part.specs?.power_watts ? `<span class="badge badge-blue">${escapeHtml(part.specs.power_watts)} Вт</span>` : ''}
                </div>
              </div>
              <div class="slot-actions">
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  data-action="activate-slot"
                  data-slot="${escapeHtml(slotName)}"
                  title="Замінити комплектуюче"
                >
                  Замінити
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  data-action="remove-part"
                  data-part-id="${Number(part.id)}"
                  aria-label="Прибрати зі збірки"
                  title="Прибрати зі збірки"
                >
                  ×
                </button>
              </div>
            </div>
          `;
        }

        // Multi-slot role (RAM, GPU, Storage)
        const totalUnits = items.reduce((acc, it) => acc + (Number(it.quantity) || 1), 0);
        const subItemsHtml = items
          .map((entry) => {
            const part = entry.part;
            const qty = Math.max(1, Number(entry.quantity) || 1);
            const lineUsd = Number(part.price || 0) * qty;
            const lineUah =
              part.price_uah !== undefined && part.price_uah !== null
                ? Number(part.price_uah) * qty
                : null;
            return `
              <div
                style="padding: 8px 10px; margin-top: 6px; background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius);"
              >
                <div class="flex-between" style="align-items: center; gap: 8px;">
                  <div style="min-width: 0; flex: 1;">
                    <div
                      class="slot-part-title"
                      style="cursor: pointer; font-size: 13px;"
                      data-action="inspect-part"
                      data-part-id="${Number(part.id)}"
                      title="Переглянути характеристики"
                    >
                      ${escapeHtml(part.title)}
                    </div>
                    <div class="flex-row" style="gap: 6px; margin-top: 4px;">
                      ${formatPrice(lineUsd, lineUah)}
                    </div>
                  </div>
                  <div class="slot-actions">
                    <div class="qty-ctrl" role="group" aria-label="Кількість для ${escapeHtml(part.title)}">
                      <button
                        type="button"
                        data-action="qty-dec"
                        data-part-id="${Number(part.id)}"
                        data-qty="${qty}"
                        title="Зменшити кількість"
                      >−</button>
                      <span>${qty}</span>
                      <button
                        type="button"
                        data-action="qty-inc"
                        data-part-id="${Number(part.id)}"
                        data-qty="${qty}"
                        title="Збільшити кількість"
                      >+</button>
                    </div>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm"
                      data-action="remove-part"
                      data-part-id="${Number(part.id)}"
                      aria-label="Прибрати зі збірки"
                      title="Прибрати зі збірки"
                    >
                      ×
                    </button>
                  </div>
                </div>
              </div>
            `;
          })
          .join('');

        return `
          <div class="slot-row${isActive ? ' active' : ''}" data-slot-select="${escapeHtml(slotName)}" style="cursor: pointer;">
            <div class="slot-info" style="width: 100%;">
              <div class="flex-between">
                <div class="slot-label" style="margin-bottom: 0;">
                  <span>${escapeHtml(slotLabel)}</span>
                  <span class="badge badge-blue">×${totalUnits}</span>
                </div>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  data-action="activate-slot"
                  data-slot="${escapeHtml(slotName)}"
                >
                  + Додати ще
                </button>
              </div>
              ${subItemsHtml}
            </div>
          </div>
        `;
      })
      .join('');

    rackSummaryEl.textContent = `${populatedCount} / ${slots.length}`;
    rackSummaryEl.className = `badge ${populatedCount > 0 ? 'badge-blue' : 'badge-dim'}`;
    rackSlotsEl.innerHTML = rowsHtml;
  }

  function renderTelemetryAndDiagnostics() {
    const items = state.builder.items;
    const local = computeLocalTotals();
    const check = builderUI.checkResult;

    const totalPrice = check?.total_price ?? local.total_price;
    const totalPriceUah = check?.total_price_uah ?? local.total_price_uah;
    const totalTdp = Number(check?.total_tdp ?? local.total_tdp ?? 0);
    const recPsu = Number(check?.recommended_psu_watts ?? local.recommended_psu_watts ?? 0);
    const psuWatts = getSelectedPsuWatts();

    // Compatibility Status Badge
    if (items.length === 0) {
      compatBadgeEl.className = 'badge badge-dim';
      compatBadgeEl.textContent = 'Додайте деталі';
    } else if (builderUI.checkLoading) {
      compatBadgeEl.className = 'badge badge-blue';
      compatBadgeEl.textContent = 'Перевірка…';
    } else if (builderUI.checkError) {
      compatBadgeEl.className = 'badge badge-red';
      compatBadgeEl.textContent = 'Помилка перевірки';
    } else if (check && check.is_compatible) {
      compatBadgeEl.className = 'badge badge-green';
      compatBadgeEl.textContent = 'Сумісна збірка';
    } else if (check && !check.is_compatible) {
      compatBadgeEl.className = 'badge badge-red';
      compatBadgeEl.textContent = 'Є несумісність';
    } else {
      compatBadgeEl.className = 'badge badge-dim';
      compatBadgeEl.textContent = 'Додайте деталі';
    }

    // 3 Metric Boxes
    telemetryMetricsEl.innerHTML = `
      <div class="telemetry-card">
        <span class="telemetry-label">Загальна ціна</span>
        <div class="telemetry-value" style="font-size: 15px;">
          ${formatPrice(totalPrice, totalPriceUah)}
        </div>
      </div>
      <div class="telemetry-card">
        <span class="telemetry-label">Споживання (TDP)</span>
        <div class="telemetry-value ${totalTdp > 0 ? '' : 'text-muted'}">
          ${escapeHtml(totalTdp)} Вт
        </div>
      </div>
      <div class="telemetry-card">
        <span class="telemetry-label">Рекомендований БЖ (+20%)</span>
        <div class="telemetry-value ${recPsu > 0 ? '' : 'text-muted'}">
          ${escapeHtml(recPsu)} Вт
        </div>
      </div>
    `;

    // PSU Load Bar
    let fillPct = 0;
    let fillClass = '';
    let meterStatusText = 'Додайте компоненти для розрахунку живлення';
    let meterStatusClass = 'text-muted';

    if (psuWatts) {
      const rawLoadPct = totalTdp > 0 ? Math.round((totalTdp / psuWatts) * 100) : 0;
      fillPct = Math.min(100, Math.max(0, rawLoadPct));
      if (psuWatts < recPsu || totalTdp > psuWatts) {
        fillClass = 'danger';
        meterStatusClass = 'text-red';
        meterStatusText = `Перевантаження: ${totalTdp} Вт / ${psuWatts} Вт (потрібно від ${recPsu} Вт)`;
      } else if (psuWatts < Math.ceil(recPsu * 1.15) || rawLoadPct >= 75) {
        fillClass = 'warn';
        meterStatusClass = 'text-amber';
        meterStatusText = `Навантаження ${rawLoadPct}% (${totalTdp} Вт / ${psuWatts} Вт) — мінімальний запас`;
      } else {
        fillClass = '';
        meterStatusClass = 'text-green';
        meterStatusText = `Оптимальний запас: ${rawLoadPct}% (${totalTdp} Вт / ${psuWatts} Вт)`;
      }
    } else if (totalTdp > 0) {
      fillPct = Math.min(100, Math.round((totalTdp / Math.max(recPsu, 1)) * 100));
      fillClass = 'warn';
      meterStatusClass = 'text-amber';
      meterStatusText = `Блок живлення не обрано — рекомендується від ${recPsu} Вт`;
    }

    psuMeterWrapEl.innerHTML = `
      <div class="flex-between" style="font-size: 12px; margin-bottom: 6px;">
        <span class="text-secondary">Навантаження БЖ</span>
        <span class="${meterStatusClass}" style="font-weight: 600;">
          ${escapeHtml(meterStatusText)}
        </span>
      </div>
      <div class="tdp-meter" role="progressbar" aria-valuenow="${fillPct}" aria-valuemin="0" aria-valuemax="100">
        <div class="tdp-fill ${fillClass}" style="width: ${fillPct}%;"></div>
      </div>
    `;

    // Compatibility Messages
    if (items.length === 0) {
      compatLogEl.innerHTML = `
        <div class="compat-line text-muted">
          Оберіть комплектуючі праворуч, щоб автоматично перевірити їхню сумісність.
        </div>
      `;
    } else if (builderUI.checkLoading) {
      compatLogEl.innerHTML = `
        <div class="compat-line text-secondary">
          Перевіряємо сумісність обраних комплектуючих…
        </div>
      `;
    } else if (builderUI.checkError) {
      compatLogEl.innerHTML = `
        <div class="compat-line err">
          ${escapeHtml(builderUI.checkError)}
        </div>
      `;
    } else if (check && check.is_compatible) {
      compatLogEl.innerHTML = `
        <div class="compat-line ok">
          ✓ Усі обрані комплектуючі сумісні між собою.
        </div>
      `;
    } else if (check && Array.isArray(check.errors) && check.errors.length > 0) {
      compatLogEl.innerHTML = check.errors
        .map(
          (errMsg) => `
            <div class="compat-line err">
              • ${escapeHtml(errMsg)}
            </div>
          `
        )
        .join('');
    } else {
      compatLogEl.innerHTML = `
        <div class="compat-line text-muted">
          Очікування результатів перевірки…
        </div>
      `;
    }
  }

  function syncMetaControls() {
    if (document.activeElement !== titleInputEl) {
      titleInputEl.value = state.builder.title || '';
    }
    publicToggleEl.checked = Boolean(state.builder.is_public);

    const editId = state.builder.editingBuildId;
    if (builderUI.saving) {
      saveBtnEl.textContent = editId ? 'Оновлення…' : 'Збереження…';
      saveBtnEl.disabled = true;
    } else {
      saveBtnEl.textContent = editId ? 'Оновити збірку' : 'Зберегти збірку';
      saveBtnEl.disabled = false;
    }

    const authed = isAuthenticated();
    authHintEl.textContent = authed
      ? state.auth?.user?.username || 'Авторизовано'
      : 'Увійдіть для збереження';
    authHintEl.className = `badge ${authed ? 'badge-blue' : 'badge-dim'}`;

    const hasItems = state.builder.items.length > 0;
    exportTxtBtnEl.disabled = !hasItems;
    exportJsonBtnEl.disabled = !hasItems;
    clearBtnEl.disabled = !hasItems && !editId && !state.builder.title;

    renderShareOutput();
  }

  function renderShareOutput() {
    const saved = builderUI.lastSavedBuild;
    if (!saved || !saved.share_token) {
      shareOutputEl.innerHTML = '';
      return;
    }
    const shareUrl = `${window.location.origin}${window.location.pathname}#/share/${encodeURIComponent(
      saved.share_token
    )}`;
    shareOutputEl.innerHTML = `
      <div class="share-bar mt-sm">
        <span class="badge badge-green">Збережено</span>
        <code title="${escapeHtml(shareUrl)}">${escapeHtml(shareUrl)}</code>
        <button type="button" id="copy-saved-share-btn" class="btn btn-soft btn-sm">Копіювати посилання</button>
        <a href="#/share/${encodeURIComponent(saved.share_token)}" class="btn btn-ghost btn-sm">Відкрити</a>
      </div>
    `;
    shareOutputEl.querySelector('#copy-saved-share-btn')?.addEventListener('click', () => {
      copyToClipboard(shareUrl, 'Посилання скопійовано!');
    });
  }

  function renderPickerHeader() {
    const label = getSlotLabel(builderUI.activeSlot);
    pickerHeadingEl.textContent = `Вибір: ${label}`;
    pickerSearchEl.placeholder = `Пошук у категорії «${label}»...`;

    if (builderUI.compatibleOnly) {
      pickerModeNoticeEl.innerHTML = '';
    } else {
      pickerModeNoticeEl.innerHTML = `
        <div class="compat-line warn mb-sm" style="font-size: 12px;">
          Фільтр сумісності вимкнено — показані всі товари категорії «${escapeHtml(label)}».
        </div>
      `;
    }
  }

  function renderPickerList() {
    const slotLabel = getSlotLabel(builderUI.activeSlot);

    if (builderUI.pickerLoading) {
      pickerCountBadgeEl.textContent = 'Пошук…';
      pickerCountBadgeEl.className = 'badge badge-dim';
      pickerResultsEl.innerHTML = '<div class="loading-state">Завантаження комплектуючих…</div>';
      pickerPaginationEl.innerHTML = '';
      return;
    }

    if (builderUI.pickerError) {
      pickerCountBadgeEl.textContent = 'Помилка';
      pickerCountBadgeEl.className = 'badge badge-red';
      pickerResultsEl.innerHTML = `
        <div class="error-box">${escapeHtml(builderUI.pickerError)}</div>
      `;
      pickerPaginationEl.innerHTML = '';
      return;
    }

    const pageData = builderUI.pickerData;
    const parts = Array.isArray(pageData?.data) ? pageData.data : [];
    const total = Number(pageData?.total_items ?? parts.length);

    pickerCountBadgeEl.textContent = builderUI.compatibleOnly
      ? `${total} сумісних`
      : `${total} усього`;
    pickerCountBadgeEl.className = `badge ${total > 0 ? 'badge-blue' : 'badge-dim'}`;

    if (parts.length === 0) {
      pickerResultsEl.innerHTML = `
        <div class="empty-state">
          <div>У категорії «${escapeHtml(slotLabel)}» ${
            builderUI.compatibleOnly ? 'сумісних ' : ''
          }товарів не знайдено.</div>
          ${
            builderUI.compatibleOnly && state.builder.items.length > 0
              ? '<div class="mt-sm text-muted">Спробуйте змінити пошуковий запит або вимкнути «Лише сумісні».</div>'
              : ''
          }
        </div>
      `;
      pickerPaginationEl.innerHTML = '';
      return;
    }

    const multi = isMultiSlot(builderUI.activeSlot);
    const hasCurrentSingle = !multi && getItemsForSlot(builderUI.activeSlot).length > 0;

    pickerResultsEl.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 10px;">
        ${parts
          .map((part) => {
            const mfr = getPartManufacturerName(part);
            const inRackQty = getPartQtyInRack(part.id);

            let btnLabel = multi ? 'Додати' : hasCurrentSingle ? 'Замінити' : 'Обрати';
            let btnClass = 'btn-primary';
            let btnDisabled = false;

            if (multi && inRackQty > 0) {
              btnLabel = `Додати (×${inRackQty})`;
              btnClass = 'btn-soft';
            } else if (!multi && inRackQty > 0) {
              btnLabel = 'Обрано ✓';
              btnClass = 'btn-soft';
              btnDisabled = true;
            }

            return `
              <article class="part-card" style="padding: 12px 14px; gap: 8px;">
                <div class="part-card-head">
                  <div class="flex-row" style="gap: 6px;">
                    ${mfr ? `<span class="text-secondary" style="font-size: 12px; font-weight: 500;">${escapeHtml(mfr)}</span>` : ''}
                    ${
                      inRackQty > 0
                        ? `<span class="badge badge-blue">У збірці${inRackQty > 1 ? ` ×${inRackQty}` : ''}</span>`
                        : ''
                    }
                  </div>
                  ${renderRatingBar(part.rating)}
                </div>

                <div
                  class="part-card-title"
                  style="font-size: 14px;"
                  data-action="inspect-part"
                  data-part-id="${Number(part.id)}"
                  role="button"
                  tabindex="0"
                  title="Переглянути характеристики та відгуки"
                >
                  ${escapeHtml(part.title)}
                </div>

                ${renderSpecBadges(part.specs, 3)}

                <div class="part-card-footer" style="padding-top: 8px;">
                  <div>${formatPrice(part.price, part.price_uah)}</div>
                  <button
                    type="button"
                    class="btn ${btnClass} btn-sm"
                    data-action="pick-part"
                    data-part-id="${Number(part.id)}"
                    ${btnDisabled ? 'disabled' : ''}
                  >
                    ${btnLabel}
                  </button>
                </div>
              </article>
            `;
          })
          .join('')}
      </div>
    `;

    pickerPaginationEl.innerHTML = '';
    const paginationNode = renderPagination(pageData, (nextPage) => {
      builderUI.page = nextPage;
      fetchPickerParts();
    });
    if (paginationNode) pickerPaginationEl.appendChild(paginationNode);
  }

  /* ------------------------------------------------------------------------
   * Data Fetchers (with request sequence guards)
   * ---------------------------------------------------------------------- */

  async function runCompatibilityCheck() {
    const seq = ++checkReqSeq;
    const items = state.builder.items;

    if (items.length === 0) {
      builderUI.checkLoading = false;
      builderUI.checkError = '';
      builderUI.checkResult = null;
      if (isMounted()) renderTelemetryAndDiagnostics();
      return;
    }

    builderUI.checkLoading = true;
    builderUI.checkError = '';
    if (isMounted()) renderTelemetryAndDiagnostics();

    const payload = items.map((entry) => ({
      part_id: Number(entry.part.id),
      quantity: Math.max(1, Number(entry.quantity) || 1),
    }));

    try {
      const res = await api.checkBuild(payload);
      if (seq !== checkReqSeq || !isMounted()) return;
      updateNbuRateFromPart(res);
      builderUI.checkResult = res;
      builderUI.checkLoading = false;
      builderUI.checkError = '';
      renderTelemetryAndDiagnostics();
    } catch (err) {
      if (seq !== checkReqSeq || !isMounted()) return;
      builderUI.checkLoading = false;
      builderUI.checkError = formatApiError(err);
      renderTelemetryAndDiagnostics();
    }
  }

  async function fetchPickerParts() {
    const seq = ++pickerReqSeq;
    builderUI.pickerLoading = true;
    builderUI.pickerError = '';
    if (isMounted()) {
      renderPickerHeader();
      renderPickerList();
    }

    try {
      let data;
      const baseParams = {
        page: builderUI.page,
        limit: PICKER_LIMIT,
      };
      if (builderUI.search.trim()) {
        baseParams.search = builderUI.search.trim();
      }
      if (builderUI.ordering) {
        baseParams.ordering = builderUI.ordering;
      }

      if (builderUI.compatibleOnly) {
        const selectedIds = getBuilderSelectedIds();
        const params = {
          ...baseParams,
          category: builderUI.activeSlot,
        };
        if (selectedIds.length > 0) {
          params.selected_ids = selectedIds.join(',');
        }
        data = await api.getCompatibleParts(params);
      } else {
        const categoryId = await resolveCategoryId(builderUI.activeSlot);
        if (categoryId) {
          data = await api.getParts({
            ...baseParams,
            category: categoryId,
          });
        } else {
          data = await api.getCompatibleParts({
            ...baseParams,
            category: builderUI.activeSlot,
          });
        }
      }

      if (seq !== pickerReqSeq || !isMounted()) return;

      builderUI.pickerData = data;
      builderUI.pickerCache.clear();
      if (Array.isArray(data?.data)) {
        for (const p of data.data) {
          builderUI.pickerCache.set(Number(p.id), p);
        }
        updateNbuRateFromPart(data.data);
      }

      builderUI.pickerLoading = false;
      builderUI.pickerError = '';
      renderPickerList();
    } catch (err) {
      if (seq !== pickerReqSeq || !isMounted()) return;
      builderUI.pickerLoading = false;
      builderUI.pickerError = formatApiError(err);
      renderPickerList();
    }
  }

  let internalSyncing = false;
  let lastItemsSig = getBuilderSelectedIds().join(',');

  function refreshAll() {
    if (!isMounted()) return;
    lastItemsSig = getBuilderSelectedIds().join(',');
    renderEditingBanner();
    renderRackSlots();
    syncMetaControls();
    runCompatibilityCheck();
    fetchPickerParts();
  }

  function applyRackMutation(fn) {
    internalSyncing = true;
    try {
      fn();
    } finally {
      internalSyncing = false;
    }
    refreshAll();
  }

  function selectActiveSlot(slotName) {
    if (!slotName) return;
    builderUI.activeSlot = slotName;
    builderUI.page = 1;
    renderRackSlots();
    renderPickerHeader();
    fetchPickerParts();
  }

  /* ------------------------------------------------------------------------
   * Event Listeners
   * ---------------------------------------------------------------------- */

  rackSlotsEl.addEventListener('click', (e) => {
    const actionBtn = e.target.closest('[data-action]');
    if (actionBtn) {
      e.stopPropagation();
      const action = actionBtn.dataset.action;

      if (action === 'activate-slot') {
        selectActiveSlot(actionBtn.dataset.slot);
        return;
      }

      if (action === 'inspect-part') {
        inspectPart(Number(actionBtn.dataset.partId));
        return;
      }

      if (action === 'remove-part') {
        const pid = Number(actionBtn.dataset.partId);
        applyRackMutation(() => {
          removeBuilderPart(pid);
          builderUI.page = 1;
        });
        return;
      }

      if (action === 'qty-inc') {
        const pid = Number(actionBtn.dataset.partId);
        const curQty = Number(actionBtn.dataset.qty) || 1;
        applyRackMutation(() => {
          setBuilderPartQuantity(pid, curQty + 1);
        });
        return;
      }

      if (action === 'qty-dec') {
        const pid = Number(actionBtn.dataset.partId);
        const curQty = Number(actionBtn.dataset.qty) || 1;
        applyRackMutation(() => {
          setBuilderPartQuantity(pid, curQty - 1);
          builderUI.page = 1;
        });
        return;
      }
    }

    const row = e.target.closest('[data-slot-select]');
    if (row) {
      selectActiveSlot(row.dataset.slotSelect);
    }
  });

  pickerCompatToggleEl.addEventListener('change', () => {
    builderUI.compatibleOnly = pickerCompatToggleEl.checked;
    builderUI.page = 1;
    renderPickerHeader();
    fetchPickerParts();
  });

  pickerSearchEl.addEventListener('input', () => {
    builderUI.search = pickerSearchEl.value;
    builderUI.page = 1;
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      if (isMounted()) fetchPickerParts();
    }, 240);
  });

  pickerOrderingEl.addEventListener('change', () => {
    builderUI.ordering = pickerOrderingEl.value;
    builderUI.page = 1;
    fetchPickerParts();
  });

  pickerResultsEl.addEventListener('click', (e) => {
    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;

    const action = actionEl.dataset.action;
    const partId = Number(actionEl.dataset.partId);
    if (!Number.isInteger(partId) || partId <= 0) return;

    if (action === 'inspect-part') {
      inspectPart(partId);
      return;
    }

    if (action === 'pick-part') {
      const part = builderUI.pickerCache.get(partId);
      if (!part) return;
      applyRackMutation(() => {
        addBuilderPart(part);
        builderUI.page = 1;
      });
      showToast(`Додано: ${part.title}`, 'success');
    }
  });

  pickerResultsEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const titleEl = e.target.closest('.part-card-title[data-action="inspect-part"]');
      if (titleEl) {
        e.preventDefault();
        inspectPart(Number(titleEl.dataset.partId));
      }
    }
  });

  titleInputEl.addEventListener('input', () => {
    internalSyncing = true;
    try {
      setBuilderMeta({ title: titleInputEl.value });
    } finally {
      internalSyncing = false;
    }
    clearBtnEl.disabled =
      state.builder.items.length === 0 && !state.builder.editingBuildId && !state.builder.title;
  });

  publicToggleEl.addEventListener('change', () => {
    internalSyncing = true;
    try {
      setBuilderMeta({ is_public: publicToggleEl.checked });
    } finally {
      internalSyncing = false;
    }
  });

  saveBtnEl.addEventListener('click', async () => {
    if (!isAuthenticated()) {
      showToast('Увійдіть в акаунт, щоб зберегти збірку.', 'warning');
      window.dispatchEvent(new CustomEvent('rigos:open-auth'));
      return;
    }

    if (state.builder.items.length === 0) {
      showToast('Додайте хоча б одне комплектуюче перед збереженням.', 'warning');
      return;
    }

    const title = titleInputEl.value.trim();
    if (!title) {
      showToast('Введіть назву збірки.', 'warning');
      titleInputEl.focus();
      return;
    }

    if (builderUI.checkResult && !builderUI.checkResult.is_compatible) {
      showToast('Усуньте проблеми сумісності перед збереженням збірки.', 'error');
      return;
    }

    const payload = {
      title,
      is_public: Boolean(publicToggleEl.checked),
      items: state.builder.items.map((entry) => ({
        part_id: Number(entry.part.id),
        quantity: Math.max(1, Number(entry.quantity) || 1),
      })),
    };

    builderUI.saving = true;
    syncMetaControls();

    try {
      const editId = state.builder.editingBuildId;
      let saved;
      if (editId) {
        saved = await api.updateBuild(editId, payload);
        showToast(`Збірку «${saved.title}» оновлено!`, 'success');
      } else {
        saved = await api.createBuild(payload);
        internalSyncing = true;
        try {
          setBuilderMeta({
            editingBuildId: saved.id,
            title: saved.title,
            is_public: saved.is_public,
          });
        } finally {
          internalSyncing = false;
        }
        showToast(`Збірку «${saved.title}» збережено!`, 'success');
      }
      builderUI.lastSavedBuild = saved;
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      builderUI.saving = false;
      if (isMounted()) {
        renderEditingBanner();
        syncMetaControls();
      }
    }
  });

  exportTxtBtnEl.addEventListener('click', () => {
    if (state.builder.items.length === 0) {
      showToast('Збірка порожня — немає чого експортувати.', 'warning');
      return;
    }
    exportBuildTxt(buildExportSnapshot());
  });

  exportJsonBtnEl.addEventListener('click', () => {
    if (state.builder.items.length === 0) {
      showToast('Збірка порожня — немає чого експортувати.', 'warning');
      return;
    }
    exportBuildJson(buildExportSnapshot());
  });

  clearBtnEl.addEventListener('click', () => {
    applyRackMutation(() => {
      clearBuilder();
      builderUI.checkResult = null;
      builderUI.checkError = '';
      builderUI.lastSavedBuild = null;
      builderUI.page = 1;
    });
    showToast('Збірку очищено.', 'info');
  });

  // Subscribe to currency, auth, or external builder updates (e.g. from Part Detail modal)
  builderUI.unsubscribe = subscribe((topic) => {
    if (!isMounted()) {
      if (typeof builderUI.unsubscribe === 'function') {
        builderUI.unsubscribe();
        builderUI.unsubscribe = null;
      }
      return;
    }

    if (topic === 'currency' || topic === 'nbuRate') {
      renderRackSlots();
      renderTelemetryAndDiagnostics();
      renderPickerList();
    } else if (topic === 'auth') {
      syncMetaControls();
    } else if (topic === 'builder' && !internalSyncing) {
      internalSyncing = true;
      try {
        const nextSig = getBuilderSelectedIds().join(',');
        renderEditingBanner();
        renderRackSlots();
        syncMetaControls();
        if (nextSig !== lastItemsSig) {
          lastItemsSig = nextSig;
          runCompatibilityCheck();
          fetchPickerParts();
        }
      } finally {
        internalSyncing = false;
      }
    }
  });

  // Initial mount render & live data fetch
  renderEditingBanner();
  renderRackSlots();
  renderTelemetryAndDiagnostics();
  syncMetaControls();
  renderPickerHeader();
  await Promise.all([runCompatibilityCheck(), fetchPickerParts()]);
}
