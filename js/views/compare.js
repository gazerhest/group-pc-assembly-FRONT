/**
 * Сторінка порівняння комплектуючих та готових збірок ПК
 */

import { api } from '../api.js';
import {
  state,
  toggleComparePart,
  removeComparePart,
  clearCompareParts,
  toggleCompareBuild,
  removeCompareBuild,
  clearCompareBuilds,
  updateNbuRateFromPart,
  setCatalogMeta,
  subscribe,
} from '../state.js';
import {
  escapeHtml,
  formatPrice,
  showToast,
  formatApiError,
  renderRatingBar,
} from '../ui.js';

const PRIORITY_SPEC_KEYS = [
  'socket',
  'chipset',
  'memory_type',
  'cores',
  'threads',
  'base_clock_ghz',
  'boost_clock_ghz',
  'max_boost_ghz',
  'tdp_watts',
  'power_watts',
  'max_tdp_watts',
  'vram_gb',
  'vram',
  'capacity_gb',
  'speed_mhz',
  'frequency_mhz',
  'form_factor',
  'supported_motherboards',
  'supported_sockets',
  'interface',
  'efficiency',
  'efficiency_rating',
  'modular',
  'modularity',
  'length_mm',
  'max_gpu_length_mm',
  'height_mm',
  'max_cooler_height_mm',
];

const SPEC_LABELS_UK = {
  socket: 'Сокет',
  chipset: 'Чипсет',
  chipset_model: 'Графічний чип',
  memory_type: "Тип пам'яті",
  max_memory_gb: "Макс. обсяг пам'яті (ГБ)",
  cores: 'Ядра',
  threads: 'Потоки',
  base_clock_ghz: 'Базова частота (ГГц)',
  boost_clock_ghz: 'Турбо-частота (ГГц)',
  max_boost_ghz: 'Макс. частота (ГГц)',
  core_clock_mhz: 'Базова частота (МГц)',
  boost_clock_mhz: 'Турбо-частота (МГц)',
  tdp_watts: 'TDP',
  power_watts: 'Потужність',
  max_tdp_watts: 'Макс. TDP',
  recommended_psu_watts: 'Рекомендований БЖ',
  vram_gb: "Відеопам'ять (ГБ)",
  vram: "Відеопам'ять",
  capacity_gb: 'Обсяг (ГБ)',
  speed_mhz: 'Частота (МГц)',
  frequency_mhz: 'Частота (МГц)',
  cas_latency: 'Таймінг CL',
  form_factor: 'Форм-фактор',
  supported_motherboards: 'Підтримка плат',
  supported_sockets: 'Підтримка сокетів',
  interface: 'Інтерфейс',
  pcie_version: 'Версія PCIe',
  efficiency: 'Сертифікат ККД',
  efficiency_rating: 'Сертифікат ККД',
  modular: 'Модульність',
  modularity: 'Модульність',
  length_mm: 'Довжина',
  max_gpu_length_mm: 'Макс. довжина відеокарти',
  height_mm: 'Висота',
  max_cooler_height_mm: 'Макс. висота кулера',
  max_radiator_mm: 'Макс. радіатор',
  radiator_size_mm: 'Розмір радіатора',
  cooler_type: 'Тип охолодження',
  case_type: 'Типорозмір корпусу',
  type: 'Тип',
  has_wifi: 'Wi-Fi',
  integrated_graphics: 'Вбудована графіка',
  microarchitecture: 'Архітектура',
  color: 'Колір',
  noise_level_db: 'Рівень шуму (дБ)',
  rpm: 'Оберти (об/хв)',
  cache_mb: 'Кеш (МБ)',
};

const compareUI = {
  activeTab: null, // 'parts' | 'builds'
  diffsOnlyParts: false,
  diffsOnlyBuilds: false,
  quickCategoryId: '',
  quickPartsList: [],
  quickPartsLoading: false,
  quickBuildsList: [],
  quickBuildsLoading: false,
  partsData: [],
  partsLoading: false,
  partsError: '',
  buildsData: [],
  buildsLoading: false,
  buildsError: '',
  activeContainer: null,
  unsubscribe: null,
};

let partsCompareSeq = 0;
let buildsCompareSeq = 0;
let quickPartsSeq = 0;

function humanizeSpecKey(key) {
  if (key in SPEC_LABELS_UK) return SPEC_LABELS_UK[key];
  const cleaned = String(key)
    .replace(/_/g, ' ')
    .replace(/\btdp\b/gi, 'TDP')
    .replace(/\bvram\b/gi, 'VRAM')
    .replace(/\bpsu\b/gi, 'БЖ')
    .replace(/\bgpu\b/gi, 'GPU')
    .replace(/\bcpu\b/gi, 'CPU')
    .replace(/\bram\b/gi, 'RAM')
    .replace(/\bpcie\b/gi, 'PCIe')
    .replace(/\bnvme\b/gi, 'NVMe')
    .replace(/\busb\b/gi, 'USB')
    .replace(/\bsata\b/gi, 'SATA')
    .replace(/\bmm\b/gi, '(мм)')
    .replace(/\bgb\b/gi, '(ГБ)')
    .replace(/\bmhz\b/gi, '(МГц)')
    .replace(/\bghz\b/gi, '(ГГц)');
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function formatSpecDisplay(key, value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Так' : 'Ні';
  if (Array.isArray(value)) {
    if (key === 'memory_type' && value.length === 2) {
      return `${value[0]} (×${value[1]})`;
    }
    return value.join(', ');
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  if (
    key === 'tdp_watts' ||
    key === 'power_watts' ||
    key === 'max_tdp_watts' ||
    key === 'recommended_psu_watts'
  ) {
    return `${value} Вт`;
  }
  if (key.endsWith('_mm')) {
    return `${value} мм`;
  }
  return String(value);
}

function canonicalizeValue(value) {
  if (value === null || value === undefined || value === '') return '__EMPTY__';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) {
    return JSON.stringify(value.map((v) => String(v).trim().toLowerCase()));
  }
  if (typeof value === 'object') {
    const sorted = Object.keys(value)
      .sort()
      .reduce((acc, k) => {
        acc[k] = value[k];
        return acc;
      }, {});
    return JSON.stringify(sorted);
  }
  return String(value).trim().toLowerCase();
}

function valuesDiffer(values) {
  if (!Array.isArray(values) || values.length < 2) return false;
  const set = new Set(values.map(canonicalizeValue));
  return set.size > 1;
}

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getNumericExtremes(items, getter) {
  const nums = items
    .map((item) => Number(getter(item)))
    .filter((n) => Number.isFinite(n));
  if (nums.length < 2) return { min: null, max: null, hasSpread: false };
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  return { min, max, hasSpread: min !== max };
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
    // Не критично
  }
  return state.categories || [];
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

async function loadBuildInWorkbench(buildId) {
  try {
    const [fullBuild, builderMod] = await Promise.all([
      api.getBuild(buildId),
      import('./builder.js'),
    ]);
    if (typeof builderMod.loadBuildIntoBuilder === 'function') {
      await builderMod.loadBuildIntoBuilder(fullBuild);
    }
  } catch (err) {
    showToast(formatApiError(err), 'error');
  }
}

function orderByIds(records, idOrder) {
  if (!Array.isArray(records)) return [];
  const map = new Map(records.map((r) => [Number(r.id), r]));
  const ordered = [];
  for (const id of idOrder) {
    const match = map.get(Number(id));
    if (match) {
      ordered.push(match);
      map.delete(Number(id));
    }
  }
  for (const leftover of map.values()) {
    ordered.push(leftover);
  }
  return ordered;
}

/**
 * Точка входу для сторінки порівняння
 */
export async function renderCompareView(container) {
  if (!container) return;

  if (typeof compareUI.unsubscribe === 'function') {
    compareUI.unsubscribe();
    compareUI.unsubscribe = null;
  }

  compareUI.activeContainer = container;

  if (!compareUI.activeTab) {
    compareUI.activeTab =
      state.compare.partIds.length === 0 && state.compare.buildIds.length > 0
        ? 'builds'
        : 'parts';
  }

  container.innerHTML = `
    <div class="section-header">
      <div>
        <h1 class="section-title">Порівняння</h1>
        <div class="section-subtitle">
          Порівнюйте характеристики комплектуючих та параметри готових збірок поруч.
        </div>
      </div>
    </div>

    <div id="compare-tabs" class="tab-strip" role="tablist"></div>
    <div id="compare-stage"></div>
  `;

  const tabsEl = container.querySelector('#compare-tabs');
  const stageEl = container.querySelector('#compare-stage');

  let internalSyncing = false;
  let lastPartIdsSig = state.compare.partIds.join(',');
  let lastBuildIdsSig = state.compare.buildIds.join(',');

  function runCompareMutation(fn) {
    internalSyncing = true;
    try {
      return fn();
    } finally {
      lastPartIdsSig = state.compare.partIds.join(',');
      lastBuildIdsSig = state.compare.buildIds.join(',');
      internalSyncing = false;
    }
  }

  function isMounted() {
    return Boolean(container && container.isConnected && compareUI.activeContainer === container);
  }

  /* ------------------------------------------------------------------------
   * Вкладки
   * ---------------------------------------------------------------------- */

  function renderTabs() {
    const partCount = state.compare.partIds.length;
    const buildCount = state.compare.buildIds.length;

    tabsEl.innerHTML = `
      <button
        type="button"
        role="tab"
        aria-selected="${compareUI.activeTab === 'parts'}"
        class="tab-btn${compareUI.activeTab === 'parts' ? ' active' : ''}"
        data-compare-tab="parts"
      >
        Деталі (${partCount})
      </button>
      <button
        type="button"
        role="tab"
        aria-selected="${compareUI.activeTab === 'builds'}"
        class="tab-btn${compareUI.activeTab === 'builds' ? ' active' : ''}"
        data-compare-tab="builds"
      >
        Збірки (${buildCount})
      </button>
    `;
  }

  /* ------------------------------------------------------------------------
   * Завантаження даних
   * ---------------------------------------------------------------------- */

  async function fetchQuickPartsForCategory(categoryId) {
    const seq = ++quickPartsSeq;
    compareUI.quickPartsLoading = true;
    compareUI.quickPartsList = [];
    if (isMounted() && compareUI.activeTab === 'parts') {
      renderQuickPartsSelectOnly();
    }

    if (!categoryId) {
      compareUI.quickPartsLoading = false;
      if (isMounted() && compareUI.activeTab === 'parts') {
        renderQuickPartsSelectOnly();
      }
      return;
    }

    try {
      const res = await api.getParts({ category: categoryId, limit: 100, ordering: 'title' });
      if (seq !== quickPartsSeq || !isMounted()) return;
      const list = Array.isArray(res?.data) ? res.data : [];
      compareUI.quickPartsList = list;
      updateNbuRateFromPart(list);
    } catch (err) {
      if (seq !== quickPartsSeq || !isMounted()) return;
      showToast(formatApiError(err), 'error');
    } finally {
      if (seq === quickPartsSeq && isMounted()) {
        compareUI.quickPartsLoading = false;
        if (compareUI.activeTab === 'parts') {
          renderQuickPartsSelectOnly();
        }
      }
    }
  }

  async function fetchComparedParts() {
    const seq = ++partsCompareSeq;
    const ids = state.compare.partIds;

    if (ids.length === 0) {
      compareUI.partsData = [];
      compareUI.partsLoading = false;
      compareUI.partsError = '';
      if (isMounted() && compareUI.activeTab === 'parts') {
        renderPartsMatrixTable();
      }
      return;
    }

    compareUI.partsLoading = true;
    compareUI.partsError = '';
    if (isMounted() && compareUI.activeTab === 'parts') {
      renderPartsMatrixTable();
    }

    try {
      const data = await api.compareParts(ids);
      if (seq !== partsCompareSeq || !isMounted()) return;
      const list = Array.isArray(data) ? orderByIds(data, ids) : [];
      compareUI.partsData = list;
      updateNbuRateFromPart(list);

      if (list.length > 0 && !state.compare.partCategory && list[0].category) {
        state.compare.partCategory = list[0].category;
      }

      compareUI.partsLoading = false;
      compareUI.partsError = '';
      if (compareUI.activeTab === 'parts') {
        renderPartsMatrixTable();
      }
    } catch (err) {
      if (seq !== partsCompareSeq || !isMounted()) return;
      compareUI.partsData = [];
      compareUI.partsLoading = false;
      compareUI.partsError = formatApiError(err);
      if (compareUI.activeTab === 'parts') {
        renderPartsMatrixTable();
      }
    }
  }

  async function fetchQuickBuildsList() {
    compareUI.quickBuildsLoading = true;
    if (isMounted() && compareUI.activeTab === 'builds') {
      renderQuickBuildsSelectOnly();
    }
    try {
      const res = await api.getBuilds({ limit: 50 });
      if (!isMounted()) return;
      compareUI.quickBuildsList = Array.isArray(res?.data) ? res.data : [];
    } catch (err) {
      if (!isMounted()) return;
      showToast(formatApiError(err), 'error');
    } finally {
      if (isMounted()) {
        compareUI.quickBuildsLoading = false;
        if (compareUI.activeTab === 'builds') {
          renderQuickBuildsSelectOnly();
        }
      }
    }
  }

  async function fetchComparedBuilds() {
    const seq = ++buildsCompareSeq;
    const ids = state.compare.buildIds;

    if (ids.length === 0) {
      compareUI.buildsData = [];
      compareUI.buildsLoading = false;
      compareUI.buildsError = '';
      if (isMounted() && compareUI.activeTab === 'builds') {
        renderBuildsMatrixTable();
      }
      return;
    }

    compareUI.buildsLoading = true;
    compareUI.buildsError = '';
    if (isMounted() && compareUI.activeTab === 'builds') {
      renderBuildsMatrixTable();
    }

    try {
      const data = await api.compareBuilds(ids);
      if (seq !== buildsCompareSeq || !isMounted()) return;
      const list = Array.isArray(data) ? orderByIds(data, ids) : [];
      compareUI.buildsData = list;
      updateNbuRateFromPart(list);
      compareUI.buildsLoading = false;
      compareUI.buildsError = '';
      if (compareUI.activeTab === 'builds') {
        renderBuildsMatrixTable();
      }
    } catch (err) {
      if (seq !== buildsCompareSeq || !isMounted()) return;
      compareUI.buildsData = [];
      compareUI.buildsLoading = false;
      compareUI.buildsError = formatApiError(err);
      if (compareUI.activeTab === 'builds') {
        renderBuildsMatrixTable();
      }
    }
  }

  /* ------------------------------------------------------------------------
   * Порівняння деталей
   * ---------------------------------------------------------------------- */

  function renderQuickPartsSelectOnly() {
    const partSelect = stageEl.querySelector('#compare-quick-part-select');
    const addBtn = stageEl.querySelector('#compare-quick-add-part-btn');
    if (!partSelect) return;

    if (compareUI.quickPartsLoading) {
      partSelect.innerHTML = '<option value="">Завантаження деталей...</option>';
      partSelect.disabled = true;
      if (addBtn) addBtn.disabled = true;
      return;
    }

    if (!compareUI.quickCategoryId) {
      partSelect.innerHTML = '<option value="">Спочатку оберіть категорію</option>';
      partSelect.disabled = true;
      if (addBtn) addBtn.disabled = true;
      return;
    }

    const queuedSet = new Set(state.compare.partIds.map(Number));
    const available = compareUI.quickPartsList;

    if (available.length === 0) {
      partSelect.innerHTML = '<option value="">У цій категорії немає деталей</option>';
      partSelect.disabled = true;
      if (addBtn) addBtn.disabled = true;
      return;
    }

    partSelect.disabled = false;
    if (addBtn) addBtn.disabled = false;
    partSelect.innerHTML = [
      '<option value="">Оберіть комплектуюче...</option>',
      ...available.map((p) => {
        const already = queuedSet.has(Number(p.id));
        const priceLabel = Number.isFinite(Number(p.price))
          ? ` ($${Number(p.price).toFixed(2)})`
          : '';
        return `<option value="${Number(p.id)}" ${already ? 'disabled' : ''}>${escapeHtml(
          p.title
        )}${escapeHtml(priceLabel)}${already ? ' — вже додано' : ''}</option>`;
      }),
    ].join('');
  }

  function renderPartsMatrixTable() {
    const matrixRoot = stageEl.querySelector('#compare-parts-matrix-root');
    const diffSummaryEl = stageEl.querySelector('#compare-parts-diff-summary');
    const clearBtn = stageEl.querySelector('#compare-clear-parts-btn');
    const catLockEl = stageEl.querySelector('#compare-part-cat-lock');
    if (!matrixRoot) return;

    if (clearBtn) {
      clearBtn.disabled = state.compare.partIds.length === 0;
    }
    if (catLockEl) {
      catLockEl.innerHTML = state.compare.partCategory
        ? `<span class="badge badge-amber">Категорія: ${escapeHtml(state.compare.partCategory)}</span>`
        : '<span class="badge badge-dim">Порівняння в межах однієї категорії</span>';
    }

    if (state.compare.partIds.length === 0) {
      if (diffSummaryEl) diffSummaryEl.textContent = '';
      matrixRoot.innerHTML = `
        <div class="empty-state">
          <div>Список порівняння деталей порожній</div>
          <div class="mt-sm text-muted">
            Оберіть категорію та деталь на панелі вище або натисніть «Порівняти» на картці в каталозі.
          </div>
        </div>
      `;
      return;
    }

    if (compareUI.partsLoading) {
      if (diffSummaryEl) diffSummaryEl.textContent = 'Завантаження...';
      matrixRoot.innerHTML = '<div class="loading-state">Завантаження характеристик...</div>';
      return;
    }

    if (compareUI.partsError) {
      if (diffSummaryEl) diffSummaryEl.textContent = '';
      matrixRoot.innerHTML = `
        <div class="error-box">
          ${escapeHtml(compareUI.partsError)}
          <div class="mt-sm">
            <button type="button" id="compare-parts-err-clear" class="btn btn-danger btn-sm">Очистити</button>
          </div>
        </div>
      `;
      matrixRoot.querySelector('#compare-parts-err-clear')?.addEventListener('click', () => {
        runCompareMutation(() => clearCompareParts());
        renderTabs();
        renderPartsStage();
      });
      return;
    }

    const parts = compareUI.partsData;
    if (parts.length === 0) {
      matrixRoot.innerHTML = '<div class="empty-state">Не знайдено жодного комплектуючого.</div>';
      return;
    }

    const priceExtremes = getNumericExtremes(parts, (p) => p.price);
    const ratingExtremes = getNumericExtremes(parts, (p) => p.rating);
    const tdpExtremes = getNumericExtremes(parts, (p) =>
      p.specs && p.specs.tdp_watts !== undefined && p.specs.tdp_watts !== null
        ? p.specs.tdp_watts
        : NaN
    );

    const specKeySet = new Set();
    for (const part of parts) {
      if (part.specs && typeof part.specs === 'object') {
        for (const k of Object.keys(part.specs)) {
          specKeySet.add(k);
        }
      }
    }
    const sortedSpecKeys = [...specKeySet].sort((a, b) => {
      const ia = PRIORITY_SPEC_KEYS.indexOf(a);
      const ib = PRIORITY_SPEC_KEYS.indexOf(b);
      if (ia === -1 && ib === -1) return a.localeCompare(b);
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });

    const rows = [
      {
        label: 'Виробник',
        rawValues: parts.map((p) => p.manufacturer || ''),
        cells: parts.map((p) => escapeHtml(p.manufacturer || '—')),
      },
      {
        label: 'Категорія',
        rawValues: parts.map((p) => p.category || ''),
        cells: parts.map((p) => `<span class="badge badge-dim">${escapeHtml(p.category || '—')}</span>`),
      },
      {
        label: 'Ціна',
        rawValues: parts.map((p) => Number(p.price)),
        cells: parts.map((p) => {
          const num = Number(p.price);
          const isLowest = priceExtremes.hasSpread && num === priceExtremes.min;
          return `
            <div class="flex-row" style="gap: 6px;">
              ${formatPrice(p.price, p.price_uah)}
              ${isLowest ? '<span class="badge badge-green">Найдешевша</span>' : ''}
            </div>
          `;
        }),
      },
      {
        label: 'Рейтинг',
        rawValues: parts.map((p) => Number(p.rating || 0)),
        cells: parts.map((p) => {
          const num = Number(p.rating || 0);
          const isBest = ratingExtremes.hasSpread && num === ratingExtremes.max && num > 0;
          return `
            <div class="flex-row" style="gap: 6px;">
              ${renderRatingBar(p.rating)}
              ${isBest ? '<span class="badge badge-green">Найвищий рейтинг</span>' : ''}
            </div>
          `;
        }),
      },
      {
        label: 'Опис',
        rawValues: parts.map((p) => p.description || ''),
        cells: parts.map((p) =>
          p.description
            ? `<span class="text-secondary" style="font-size: 12px;">${escapeHtml(p.description)}</span>`
            : '<span class="text-muted">—</span>'
        ),
      },
      ...sortedSpecKeys.map((key) => ({
        label: humanizeSpecKey(key),
        isSpec: true,
        rawValues: parts.map((p) => (p.specs ? p.specs[key] : undefined)),
        cells: parts.map((p) => {
          const val = p.specs ? p.specs[key] : undefined;
          const formatted = formatSpecDisplay(key, val);
          if (formatted === '—') {
            return '<span class="text-muted">—</span>';
          }
          const isMinTdp =
            key === 'tdp_watts' &&
            tdpExtremes.hasSpread &&
            Number(val) === tdpExtremes.min;
          return `
            <div class="flex-row" style="gap: 6px;">
              <span class="mono">${escapeHtml(formatted)}</span>
              ${isMinTdp ? '<span class="badge badge-green">Мінімальний TDP</span>' : ''}
            </div>
          `;
        }),
      })),
    ];

    const annotatedRows = rows.map((row) => ({
      ...row,
      isDiff: valuesDiffer(row.rawValues),
    }));

    const diffCount = annotatedRows.filter((r) => r.isDiff).length;
    const visibleRows = compareUI.diffsOnlyParts
      ? annotatedRows.filter((r) => r.isDiff)
      : annotatedRows;

    if (diffSummaryEl) {
      if (parts.length < 2) {
        diffSummaryEl.textContent = 'Додайте ще одну деталь для порівняння відмінностей';
      } else {
        diffSummaryEl.textContent = `Відмінностей: ${diffCount} з ${annotatedRows.length}`;
      }
    }

    const headerCells = parts
      .map(
        (part) => `
          <th style="min-width: 220px; vertical-align: top;">
            <div class="flex-between" style="align-items: flex-start; gap: 6px;">
              <div
                style="cursor: pointer; color: var(--text); font-size: 13px; text-transform: none; white-space: normal; font-weight: 600;"
                data-action="inspect-part"
                data-part-id="${Number(part.id)}"
                title="Переглянути детальну інформацію та відгуки"
              >
                ${escapeHtml(part.title)}
              </div>
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                data-action="remove-compare-part"
                data-part-id="${Number(part.id)}"
                title="Прибрати з порівняння"
                aria-label="Прибрати з порівняння"
              >
                &times;
              </button>
            </div>
          </th>
        `
      )
      .join('');

    const bodyRowsHtml =
      visibleRows.length === 0
        ? `
          <tr>
            <td colspan="${parts.length + 1}" class="text-muted" style="text-align: center; padding: 24px;">
              ${
                parts.length < 2
                  ? 'Додайте щонайменше 2 деталі, щоб побачити відмінності.'
                  : 'Усі характеристики обраних деталей однакові.'
              }
            </td>
          </tr>
        `
        : visibleRows
            .map(
              (row) => `
                <tr class="${row.isDiff ? 'diff-row' : ''}">
                  <td style="width: 210px; white-space: nowrap; font-weight: 500;">
                    ${escapeHtml(row.label)}
                  </td>
                  ${row.cells.map((cellHtml) => `<td>${cellHtml}</td>`).join('')}
                </tr>
              `
            )
            .join('');

    matrixRoot.innerHTML = `
      <div class="table-wrap">
        <table class="term-table">
          <thead>
            <tr>
              <th style="width: 210px;">Характеристика</th>
              ${headerCells}
            </tr>
          </thead>
          <tbody>
            ${bodyRowsHtml}
          </tbody>
        </table>
      </div>
    `;
  }

  async function renderPartsStage() {
    const categories = await ensureCategoriesLoaded();
    if (!isMounted() || compareUI.activeTab !== 'parts') return;

    if (state.compare.partCategory) {
      const lockedCat = categories.find(
        (c) => c.name.toLowerCase() === state.compare.partCategory.toLowerCase()
      );
      if (lockedCat) {
        compareUI.quickCategoryId = String(lockedCat.id);
      }
    } else if (!compareUI.quickCategoryId && categories.length > 0) {
      compareUI.quickCategoryId = String(categories[0].id);
    }

    stageEl.innerHTML = `
      <div class="panel mb-md">
        <div class="panel-body">
          <div class="filter-bar" style="margin-bottom: 10px; border: none; padding: 0; background: transparent;">
            <select id="compare-quick-cat-select" class="select" aria-label="Категорія">
              <option value="">Категорія...</option>
              ${categories
                .map(
                  (c) =>
                    `<option value="${Number(c.id)}" ${
                      String(c.id) === String(compareUI.quickCategoryId) ? 'selected' : ''
                    }>${escapeHtml(c.name)}</option>`
                )
                .join('')}
            </select>

            <select id="compare-quick-part-select" class="select" style="flex: 1 1 260px;" aria-label="Комплектуюче">
              <option value="">Завантаження деталей...</option>
            </select>

            <button type="button" id="compare-quick-add-part-btn" class="btn btn-primary btn-sm">
              Додати
            </button>

            <label class="checkbox-label" style="margin-left: auto;">
              <input
                type="checkbox"
                id="compare-diffs-only-parts-chk"
                ${compareUI.diffsOnlyParts ? 'checked' : ''}
              />
              <span>Лише відмінності</span>
            </label>

            <button
              type="button"
              id="compare-clear-parts-btn"
              class="btn btn-ghost btn-sm"
              ${state.compare.partIds.length === 0 ? 'disabled' : ''}
            >
              Очистити
            </button>
          </div>
          <div class="flex-between" style="font-size: 12px;">
            <span id="compare-part-cat-lock"></span>
            <span id="compare-parts-diff-summary" class="text-muted"></span>
          </div>
        </div>
      </div>

      <div id="compare-parts-matrix-root"></div>
    `;

    const catSelect = stageEl.querySelector('#compare-quick-cat-select');
    const partSelect = stageEl.querySelector('#compare-quick-part-select');
    const addBtn = stageEl.querySelector('#compare-quick-add-part-btn');
    const diffsChk = stageEl.querySelector('#compare-diffs-only-parts-chk');
    const clearBtn = stageEl.querySelector('#compare-clear-parts-btn');
    const matrixRoot = stageEl.querySelector('#compare-parts-matrix-root');

    catSelect.addEventListener('change', () => {
      compareUI.quickCategoryId = catSelect.value;
      fetchQuickPartsForCategory(compareUI.quickCategoryId);
    });

    addBtn.addEventListener('click', () => {
      const selectedId = Number(partSelect.value);
      if (!Number.isInteger(selectedId) || selectedId <= 0) {
        showToast('Спочатку оберіть комплектуюче зі списку.', 'warning');
        return;
      }
      const partObj = compareUI.quickPartsList.find((p) => Number(p.id) === selectedId);
      if (!partObj) return;

      const res = runCompareMutation(() => toggleComparePart(partObj));
      if (!res.ok) {
        const msg =
          res.action === 'mismatch'
            ? 'Можна порівнювати деталі лише однієї категорії. Спершу очистіть список.'
            : res.message || 'Не вдалося додати деталь до порівняння.';
        showToast(msg, 'warning');
        return;
      }
      showToast(`Додано «${partObj.title}» до порівняння`, 'success');
      renderTabs();
      renderQuickPartsSelectOnly();
      fetchComparedParts();
    });

    diffsChk.addEventListener('change', () => {
      compareUI.diffsOnlyParts = Boolean(diffsChk.checked);
      renderPartsMatrixTable();
    });

    clearBtn.addEventListener('click', () => {
      runCompareMutation(() => clearCompareParts());
      compareUI.partsData = [];
      compareUI.partsError = '';
      showToast('Список порівняння деталей очищено', 'info');
      renderTabs();
      renderQuickPartsSelectOnly();
      renderPartsMatrixTable();
    });

    matrixRoot.addEventListener('click', (e) => {
      const actionEl = e.target.closest('[data-action]');
      if (!actionEl) return;
      const action = actionEl.dataset.action;
      const partId = Number(actionEl.dataset.partId);
      if (!Number.isInteger(partId) || partId <= 0) return;

      if (action === 'inspect-part') {
        inspectPart(partId);
      } else if (action === 'remove-compare-part') {
        runCompareMutation(() => removeComparePart(partId));
        renderTabs();
        renderQuickPartsSelectOnly();
        fetchComparedParts();
      }
    });

    await Promise.all([
      fetchQuickPartsForCategory(compareUI.quickCategoryId),
      fetchComparedParts(),
    ]);
  }

  /* ------------------------------------------------------------------------
   * Порівняння збірок
   * ---------------------------------------------------------------------- */

  function renderQuickBuildsSelectOnly() {
    const buildSelect = stageEl.querySelector('#compare-quick-build-select');
    const addBtn = stageEl.querySelector('#compare-quick-add-build-btn');
    if (!buildSelect) return;

    if (compareUI.quickBuildsLoading) {
      buildSelect.innerHTML = '<option value="">Завантаження збірок...</option>';
      buildSelect.disabled = true;
      if (addBtn) addBtn.disabled = true;
      return;
    }

    const queuedSet = new Set(state.compare.buildIds.map(Number));
    const list = compareUI.quickBuildsList;

    if (list.length === 0) {
      buildSelect.innerHTML = '<option value="">Доступних збірок немає</option>';
      buildSelect.disabled = true;
      if (addBtn) addBtn.disabled = true;
      return;
    }

    buildSelect.disabled = false;
    if (addBtn) addBtn.disabled = false;
    buildSelect.innerHTML = [
      '<option value="">Оберіть збірку для порівняння...</option>',
      ...list.map((b) => {
        const already = queuedSet.has(Number(b.id));
        const priceLabel = Number.isFinite(Number(b.total_price))
          ? ` — $${Number(b.total_price).toFixed(2)}`
          : '';
        return `<option value="${Number(b.id)}" ${already ? 'disabled' : ''}>${escapeHtml(
          b.title || `Збірка #${b.id}`
        )} (${escapeHtml(b.author || 'автор невідомий')})${escapeHtml(priceLabel)}${
          already ? ' — вже додано' : ''
        }</option>`;
      }),
    ].join('');
  }

  function renderBuildsMatrixTable() {
    const matrixRoot = stageEl.querySelector('#compare-builds-matrix-root');
    const diffSummaryEl = stageEl.querySelector('#compare-builds-diff-summary');
    const clearBtn = stageEl.querySelector('#compare-clear-builds-btn');
    if (!matrixRoot) return;

    if (clearBtn) {
      clearBtn.disabled = state.compare.buildIds.length === 0;
    }

    if (state.compare.buildIds.length === 0) {
      if (diffSummaryEl) diffSummaryEl.textContent = '';
      matrixRoot.innerHTML = `
        <div class="empty-state">
          <div>Список порівняння збірок порожній</div>
          <div class="mt-sm text-muted">
            Оберіть збірки зі списку вище або натисніть «Порівняти» на сторінці збірок.
          </div>
        </div>
      `;
      return;
    }

    if (compareUI.buildsLoading) {
      if (diffSummaryEl) diffSummaryEl.textContent = 'Завантаження...';
      matrixRoot.innerHTML = '<div class="loading-state">Завантаження даних збірок...</div>';
      return;
    }

    if (compareUI.buildsError) {
      if (diffSummaryEl) diffSummaryEl.textContent = '';
      matrixRoot.innerHTML = `
        <div class="error-box">
          ${escapeHtml(compareUI.buildsError)}
          <div class="mt-sm">
            <button type="button" id="compare-builds-err-clear" class="btn btn-danger btn-sm">Очистити</button>
          </div>
        </div>
      `;
      matrixRoot.querySelector('#compare-builds-err-clear')?.addEventListener('click', () => {
        runCompareMutation(() => clearCompareBuilds());
        renderTabs();
        renderBuildsStage();
      });
      return;
    }

    const builds = compareUI.buildsData;
    if (builds.length === 0) {
      matrixRoot.innerHTML = `
        <div class="empty-state">
          <div>Немає доступних збірок для відображення</div>
          <div class="mt-sm text-muted">Приватні збірки доступні лише їхнім авторам після входу в акаунт.</div>
        </div>
      `;
      return;
    }

    const priceExtremes = getNumericExtremes(builds, (b) => b.total_price);
    const tdpExtremes = getNumericExtremes(builds, (b) => b.total_tdp);

    const rows = [
      {
        label: 'Автор',
        rawValues: builds.map((b) => b.author || ''),
        cells: builds.map((b) => `<span>${escapeHtml(b.author || '—')}</span>`),
      },
      {
        label: 'Загальна ціна',
        rawValues: builds.map((b) => Number(b.total_price || 0)),
        cells: builds.map((b) => {
          const num = Number(b.total_price || 0);
          const isLowest = priceExtremes.hasSpread && num === priceExtremes.min;
          return `
            <div class="flex-row" style="gap: 6px;">
              ${formatPrice(b.total_price, b.total_price_uah)}
              ${isLowest ? '<span class="badge badge-green">Найдешевша</span>' : ''}
            </div>
          `;
        }),
      },
      {
        label: 'Загальний TDP',
        rawValues: builds.map((b) => Number(b.total_tdp || 0)),
        cells: builds.map((b) => {
          const num = Number(b.total_tdp || 0);
          const isLowest = tdpExtremes.hasSpread && num === tdpExtremes.min;
          return `
            <div class="flex-row" style="gap: 6px;">
              <span class="mono" style="font-weight: 600;">${escapeHtml(num)} Вт</span>
              ${isLowest ? '<span class="badge badge-green">Мінімальний TDP</span>' : ''}
            </div>
          `;
        }),
      },
      {
        label: 'Рекомендований БЖ',
        rawValues: builds.map((b) => Number(b.recommended_psu_watts || 0)),
        cells: builds.map((b) => `<span class="mono">${escapeHtml(Number(b.recommended_psu_watts || 0))} Вт</span>`),
      },
      {
        label: 'Кількість деталей',
        rawValues: builds.map((b) => Number(b.items_count || 0)),
        cells: builds.map((b) => `<span class="mono">${escapeHtml(b.items_count ?? '—')} шт.</span>`),
      },
      {
        label: 'Дата створення',
        rawValues: builds.map((b) => b.created_at || ''),
        cells: builds.map((b) => `<span class="text-secondary">${escapeHtml(formatDate(b.created_at))}</span>`),
      },
    ];

    const annotatedRows = rows.map((row) => ({
      ...row,
      isDiff: valuesDiffer(row.rawValues),
    }));

    const diffCount = annotatedRows.filter((r) => r.isDiff).length;
    const visibleRows = compareUI.diffsOnlyBuilds
      ? annotatedRows.filter((r) => r.isDiff)
      : annotatedRows;

    if (diffSummaryEl) {
      diffSummaryEl.textContent =
        builds.length < 2
          ? 'Додайте ще одну збірку для порівняння відмінностей'
          : `Відмінностей: ${diffCount} з ${annotatedRows.length}`;
    }

    const headerCells = builds
      .map(
        (build) => `
          <th style="min-width: 230px; vertical-align: top;">
            <div class="flex-between" style="align-items: flex-start; gap: 6px;">
              <div style="color: var(--text); font-size: 13px; text-transform: none; white-space: normal; font-weight: 600;">
                ${escapeHtml(build.title || `Збірка #${build.id}`)}
              </div>
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                data-action="remove-compare-build"
                data-build-id="${Number(build.id)}"
                title="Прибрати з порівняння"
                aria-label="Прибрати з порівняння"
              >
                &times;
              </button>
            </div>
            <div class="mt-sm">
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                data-action="load-build-in-builder"
                data-build-id="${Number(build.id)}"
              >
                У конструктор
              </button>
            </div>
          </th>
        `
      )
      .join('');

    const bodyRowsHtml =
      visibleRows.length === 0
        ? `
          <tr>
            <td colspan="${builds.length + 1}" class="text-muted" style="text-align: center; padding: 24px;">
              ${
                builds.length < 2
                  ? 'Додайте щонайменше 2 збірки, щоб побачити відмінності.'
                  : 'Усі параметри обраних збірок однакові.'
              }
            </td>
          </tr>
        `
        : visibleRows
            .map(
              (row) => `
                <tr class="${row.isDiff ? 'diff-row' : ''}">
                  <td style="width: 210px; white-space: nowrap; font-weight: 500;">
                    ${escapeHtml(row.label)}
                  </td>
                  ${row.cells.map((cellHtml) => `<td>${cellHtml}</td>`).join('')}
                </tr>
              `
            )
            .join('');

    matrixRoot.innerHTML = `
      <div class="table-wrap">
        <table class="term-table">
          <thead>
            <tr>
              <th style="width: 210px;">Параметр</th>
              ${headerCells}
            </tr>
          </thead>
          <tbody>
            ${bodyRowsHtml}
          </tbody>
        </table>
      </div>
    `;
  }

  async function renderBuildsStage() {
    stageEl.innerHTML = `
      <div class="panel mb-md">
        <div class="panel-body">
          <div class="filter-bar" style="margin-bottom: 10px; border: none; padding: 0; background: transparent;">
            <select id="compare-quick-build-select" class="select" style="flex: 1 1 320px;" aria-label="Збірка">
              <option value="">Завантаження збірок...</option>
            </select>

            <button type="button" id="compare-quick-add-build-btn" class="btn btn-primary btn-sm">
              Додати
            </button>

            <label class="checkbox-label" style="margin-left: auto;">
              <input
                type="checkbox"
                id="compare-diffs-only-builds-chk"
                ${compareUI.diffsOnlyBuilds ? 'checked' : ''}
              />
              <span>Лише відмінності</span>
            </label>

            <button
              type="button"
              id="compare-clear-builds-btn"
              class="btn btn-ghost btn-sm"
              ${state.compare.buildIds.length === 0 ? 'disabled' : ''}
            >
              Очистити
            </button>
          </div>
          <div class="flex-between" style="font-size: 12px;">
            <span></span>
            <span id="compare-builds-diff-summary" class="text-muted"></span>
          </div>
        </div>
      </div>

      <div id="compare-builds-matrix-root"></div>
    `;

    const buildSelect = stageEl.querySelector('#compare-quick-build-select');
    const addBtn = stageEl.querySelector('#compare-quick-add-build-btn');
    const diffsChk = stageEl.querySelector('#compare-diffs-only-builds-chk');
    const clearBtn = stageEl.querySelector('#compare-clear-builds-btn');
    const matrixRoot = stageEl.querySelector('#compare-builds-matrix-root');

    addBtn.addEventListener('click', () => {
      const selectedId = Number(buildSelect.value);
      if (!Number.isInteger(selectedId) || selectedId <= 0) {
        showToast('Спочатку оберіть збірку зі списку.', 'warning');
        return;
      }
      const res = runCompareMutation(() => toggleCompareBuild(selectedId));
      if (!res.ok) {
        showToast(res.message || 'Не вдалося додати збірку.', 'warning');
        return;
      }
      showToast(`Збірку #${selectedId} додано до порівняння`, 'success');
      renderTabs();
      renderQuickBuildsSelectOnly();
      fetchComparedBuilds();
    });

    diffsChk.addEventListener('change', () => {
      compareUI.diffsOnlyBuilds = Boolean(diffsChk.checked);
      renderBuildsMatrixTable();
    });

    clearBtn.addEventListener('click', () => {
      runCompareMutation(() => clearCompareBuilds());
      compareUI.buildsData = [];
      compareUI.buildsError = '';
      showToast('Список порівняння збірок очищено', 'info');
      renderTabs();
      renderQuickBuildsSelectOnly();
      renderBuildsMatrixTable();
    });

    matrixRoot.addEventListener('click', (e) => {
      const actionEl = e.target.closest('[data-action]');
      if (!actionEl) return;
      const action = actionEl.dataset.action;
      const buildId = Number(actionEl.dataset.buildId);
      if (!Number.isInteger(buildId) || buildId <= 0) return;

      if (action === 'remove-compare-build') {
        runCompareMutation(() => removeCompareBuild(buildId));
        renderTabs();
        renderQuickBuildsSelectOnly();
        fetchComparedBuilds();
      } else if (action === 'load-build-in-builder') {
        loadBuildInWorkbench(buildId);
      }
    });

    await Promise.all([fetchQuickBuildsList(), fetchComparedBuilds()]);
  }

  async function renderActiveStage() {
    renderTabs();
    if (compareUI.activeTab === 'builds') {
      await renderBuildsStage();
    } else {
      await renderPartsStage();
    }
  }

  /* ------------------------------------------------------------------------
   * Перемикання вкладок і підписка на стан
   * ---------------------------------------------------------------------- */

  tabsEl.addEventListener('click', (e) => {
    const tabBtn = e.target.closest('[data-compare-tab]');
    if (!tabBtn) return;
    const nextTab = tabBtn.dataset.compareTab;
    if (nextTab === compareUI.activeTab) return;
    compareUI.activeTab = nextTab;
    renderActiveStage();
  });

  compareUI.unsubscribe = subscribe((topic) => {
    if (!isMounted()) {
      if (typeof compareUI.unsubscribe === 'function') {
        compareUI.unsubscribe();
        compareUI.unsubscribe = null;
      }
      return;
    }

    if (topic === 'currency' || topic === 'nbuRate') {
      if (compareUI.activeTab === 'parts') {
        renderPartsMatrixTable();
      } else {
        renderBuildsMatrixTable();
      }
    } else if (topic === 'compare' && !internalSyncing) {
      renderTabs();
      const nextPartsSig = state.compare.partIds.join(',');
      const nextBuildsSig = state.compare.buildIds.join(',');

      if (compareUI.activeTab === 'parts' && nextPartsSig !== lastPartIdsSig) {
        lastPartIdsSig = nextPartsSig;
        renderQuickPartsSelectOnly();
        fetchComparedParts();
      } else if (compareUI.activeTab === 'builds' && nextBuildsSig !== lastBuildIdsSig) {
        lastBuildIdsSig = nextBuildsSig;
        renderQuickBuildsSelectOnly();
        fetchComparedBuilds();
      }
    }
  });

  await renderActiveStage();
}
