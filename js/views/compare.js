/**
 * RIG//OS Side-by-Side Comparison Matrix
 * Two sub-tabs:
 *  - [01] PARTS MATRIX: Category-consistent hardware spec comparison with dynamic union of
 *    all spec keys, amber .diff-row highlighting, [SHOW DIFFS ONLY] toggle & quick-add bar.
 *  - [02] BUILDS MATRIX: Side-by-side build cost, TDP, recommended PSU, items count & metadata
 *    comparison with lowest-price / power-draw delta callouts & quick-add dropdown.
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
  'tdp_watts',
  'power_watts',
  'max_tdp_watts',
  'vram_gb',
  'capacity_gb',
  'speed_mhz',
  'form_factor',
  'supported_motherboards',
  'supported_sockets',
  'interface',
  'efficiency',
  'modular',
  'length_mm',
  'max_gpu_length_mm',
  'height_mm',
  'max_cooler_height_mm',
];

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
  return String(key)
    .replace(/_/g, ' ')
    .replace(/\btdp\b/gi, 'TDP')
    .replace(/\bvram\b/gi, 'VRAM')
    .replace(/\bpsu\b/gi, 'PSU')
    .replace(/\bgpu\b/gi, 'GPU')
    .replace(/\bcpu\b/gi, 'CPU')
    .replace(/\bram\b/gi, 'RAM')
    .replace(/\bpcie\b/gi, 'PCIe')
    .replace(/\bnvme\b/gi, 'NVMe')
    .replace(/\bmm\b/gi, '(mm)')
    .replace(/\bgb\b/gi, '(GB)')
    .replace(/\bmhz\b/gi, '(MHz)')
    .replace(/\bghz\b/gi, '(GHz)')
    .toUpperCase();
}

function formatSpecDisplay(key, value) {
  if (value === null || value === undefined || value === '') return '--';
  if (typeof value === 'boolean') return value ? 'YES' : 'NO';
  if (Array.isArray(value)) {
    if (key === 'memory_type' && value.length === 2) {
      return `${value[0]} (${value[1]} slots/sticks)`;
    }
    return value.join(', ');
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  if (key === 'tdp_watts' || key === 'power_watts' || key === 'max_tdp_watts') {
    return `${value} W`;
  }
  if (key.endsWith('_mm')) {
    return `${value} mm`;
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

function formatIsoDate(iso) {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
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
    // Non-fatal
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
 * Main Compare View entry point.
 */
export async function renderCompareView(container) {
  if (!container) return;

  if (typeof compareUI.unsubscribe === 'function') {
    compareUI.unsubscribe();
    compareUI.unsubscribe = null;
  }

  compareUI.activeContainer = container;

  // Smart default tab selection on initial visit
  if (!compareUI.activeTab) {
    compareUI.activeTab =
      state.compare.partIds.length === 0 && state.compare.buildIds.length > 0
        ? 'builds'
        : 'parts';
  }

  container.innerHTML = `
    <div class="section-header">
      <div>
        <h1 class="section-title">COMPARISON MATRIX</h1>
        <div class="section-subtitle">
          Side-by-side hardware telemetry diffing &amp; full-rig power/cost benchmarking
        </div>
      </div>
      <div class="btn-group">
        <a href="#/catalog" class="btn btn-ghost btn-sm">[CATALOG]</a>
        <a href="#/builder" class="btn btn-ghost btn-sm">[BUILDER]</a>
        <a href="#/builds" class="btn btn-ghost btn-sm">[BUILDS]</a>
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
   * Sub-tabs header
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
        [01] PARTS MATRIX (${partCount})
      </button>
      <button
        type="button"
        role="tab"
        aria-selected="${compareUI.activeTab === 'builds'}"
        class="tab-btn${compareUI.activeTab === 'builds' ? ' active' : ''}"
        data-compare-tab="builds"
      >
        [02] BUILDS MATRIX (${buildCount})
      </button>
    `;
  }

  /* ------------------------------------------------------------------------
   * Data Fetchers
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

      // Sync category lock if state didn't have one yet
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
   * Parts Matrix Stage
   * ---------------------------------------------------------------------- */

  function renderQuickPartsSelectOnly() {
    const partSelect = stageEl.querySelector('#compare-quick-part-select');
    const addBtn = stageEl.querySelector('#compare-quick-add-part-btn');
    if (!partSelect) return;

    if (compareUI.quickPartsLoading) {
      partSelect.innerHTML = '<option value="">Loading parts...</option>';
      partSelect.disabled = true;
      if (addBtn) addBtn.disabled = true;
      return;
    }

    if (!compareUI.quickCategoryId) {
      partSelect.innerHTML = '<option value="">-- Select category first --</option>';
      partSelect.disabled = true;
      if (addBtn) addBtn.disabled = true;
      return;
    }

    const queuedSet = new Set(state.compare.partIds.map(Number));
    const available = compareUI.quickPartsList;

    if (available.length === 0) {
      partSelect.innerHTML = '<option value="">No parts in this category</option>';
      partSelect.disabled = true;
      if (addBtn) addBtn.disabled = true;
      return;
    }

    partSelect.disabled = false;
    if (addBtn) addBtn.disabled = false;
    partSelect.innerHTML = [
      '<option value="">-- Choose a component to add --</option>',
      ...available.map((p) => {
        const already = queuedSet.has(Number(p.id));
        const priceLabel = Number.isFinite(Number(p.price))
          ? ` ($${Number(p.price).toFixed(2)})`
          : '';
        return `<option value="${Number(p.id)}" ${already ? 'disabled' : ''}>${escapeHtml(
          p.title
        )}${escapeHtml(priceLabel)}${already ? ' [IN MATRIX]' : ''}</option>`;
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
        ? `<span class="badge badge-amber">CATEGORY: ${escapeHtml(state.compare.partCategory)}</span>`
        : '<span class="badge badge-dim">ANY CATEGORY (SAME-CATEGORY COMPARE)</span>';
    }

    if (state.compare.partIds.length === 0) {
      if (diffSummaryEl) diffSummaryEl.textContent = '';
      matrixRoot.innerHTML = `
        <div class="empty-state">
          <div>NO COMPONENTS QUEUED FOR COMPARISON</div>
          <div class="mt-sm text-muted">
            Select a category and component from the quick-add bar above, or click [COMPARE] on any item in the Catalog.
          </div>
        </div>
      `;
      return;
    }

    if (compareUI.partsLoading) {
      if (diffSummaryEl) diffSummaryEl.textContent = 'SCANNING...';
      matrixRoot.innerHTML = '<div class="loading-state">LOADING HARDWARE COMPARISON TELEMETRY</div>';
      return;
    }

    if (compareUI.partsError) {
      if (diffSummaryEl) diffSummaryEl.textContent = '';
      matrixRoot.innerHTML = `
        <div class="error-box">
          ${escapeHtml(compareUI.partsError)}
          <div class="mt-sm">
            <button type="button" id="compare-parts-err-clear" class="btn btn-danger btn-sm">[CLEAR QUEUE]</button>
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
      matrixRoot.innerHTML = '<div class="empty-state">NO MATCHING PARTS RETURNED</div>';
      return;
    }

    const priceExtremes = getNumericExtremes(parts, (p) => p.price);
    const ratingExtremes = getNumericExtremes(parts, (p) => p.rating);

    // Collect union of all spec keys across all compared parts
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

    // Build rows (Standard + Dynamic Specs)
    const rows = [
      {
        label: 'MANUFACTURER',
        rawValues: parts.map((p) => p.manufacturer || ''),
        cells: parts.map((p) => escapeHtml(p.manufacturer || '--')),
      },
      {
        label: 'CATEGORY',
        rawValues: parts.map((p) => p.category || ''),
        cells: parts.map((p) => `<span class="badge badge-dim">${escapeHtml(p.category || '--')}</span>`),
      },
      {
        label: 'PRICE',
        rawValues: parts.map((p) => Number(p.price)),
        cells: parts.map((p) => {
          const num = Number(p.price);
          const isLowest = priceExtremes.hasSpread && num === priceExtremes.min;
          const isHighest = priceExtremes.hasSpread && num === priceExtremes.max;
          return `
            <div class="flex-row" style="gap: 6px;">
              ${formatPrice(p.price, p.price_uah)}
              ${isLowest ? '<span class="badge badge-green">LOWEST</span>' : ''}
              ${isHighest ? '<span class="badge badge-amber">HIGHEST</span>' : ''}
            </div>
          `;
        }),
      },
      {
        label: 'RATING',
        rawValues: parts.map((p) => Number(p.rating || 0)),
        cells: parts.map((p) => {
          const num = Number(p.rating || 0);
          const isBest = ratingExtremes.hasSpread && num === ratingExtremes.max && num > 0;
          return `
            <div class="flex-row" style="gap: 6px;">
              ${renderRatingBar(p.rating)}
              ${isBest ? '<span class="badge badge-green">TOP</span>' : ''}
            </div>
          `;
        }),
      },
      {
        label: 'DESCRIPTION',
        rawValues: parts.map((p) => p.description || ''),
        cells: parts.map((p) =>
          p.description
            ? `<span class="text-secondary" style="font-size: 11px;">${escapeHtml(p.description)}</span>`
            : '<span class="text-muted">--</span>'
        ),
      },
      ...sortedSpecKeys.map((key) => ({
        label: humanizeSpecKey(key),
        isSpec: true,
        rawValues: parts.map((p) => (p.specs ? p.specs[key] : undefined)),
        cells: parts.map((p) => {
          const val = p.specs ? p.specs[key] : undefined;
          const formatted = formatSpecDisplay(key, val);
          return formatted === '--'
            ? '<span class="text-muted">--</span>'
            : `<span class="mono">${escapeHtml(formatted)}</span>`;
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
        diffSummaryEl.textContent = 'ADD A 2ND PART TO HIGHLIGHT DIFFERENCES';
      } else {
        diffSummaryEl.textContent = `${diffCount} / ${annotatedRows.length} ROWS DIFFER`;
      }
    }

    const headerCells = parts
      .map(
        (part) => `
          <th style="min-width: 220px; vertical-align: top;">
            <div class="flex-between" style="align-items: flex-start; gap: 6px;">
              <div
                style="cursor: pointer; color: var(--text); font-size: 13px; text-transform: none; white-space: normal;"
                data-action="inspect-part"
                data-part-id="${Number(part.id)}"
                title="Inspect component details &amp; reviews"
              >
                ${escapeHtml(part.title)}
              </div>
              <button
                type="button"
                class="btn btn-danger btn-sm"
                data-action="remove-compare-part"
                data-part-id="${Number(part.id)}"
                title="Remove from comparison"
              >
                [X]
              </button>
            </div>
            <div class="text-muted" style="font-size: 10px; margin-top: 4px;">
              ID #${Number(part.id)}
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
                  ? 'Add at least 2 parts to compute differences.'
                  : 'All specifications are identical across the selected components.'
              }
            </td>
          </tr>
        `
        : visibleRows
            .map(
              (row) => `
                <tr class="${row.isDiff ? 'diff-row' : ''}">
                  <td style="width: 210px; white-space: nowrap; font-size: 11px; letter-spacing: 0.05em;">
                    ${escapeHtml(row.label)}
                    ${row.isDiff ? ' <span class="badge badge-amber" style="margin-left: 4px;">DIFF</span>' : ''}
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
              <th style="width: 210px;">TELEMETRY FIELD</th>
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

    // Default quick-add category to locked compare category (or first category)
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
        <div class="panel-header">
          <span class="panel-title">PARTS QUICK-ADD &amp; DIFF CONTROLS</span>
          <div class="flex-row" style="gap: 8px;">
            <span id="compare-part-cat-lock"></span>
            <span id="compare-parts-diff-summary" class="badge badge-dim"></span>
          </div>
        </div>
        <div class="panel-body">
          <div class="filter-bar" style="margin-bottom: 0;">
            <select id="compare-quick-cat-select" class="select" aria-label="Select category">
              <option value="">-- Category --</option>
              ${categories
                .map(
                  (c) =>
                    `<option value="${Number(c.id)}" ${
                      String(c.id) === String(compareUI.quickCategoryId) ? 'selected' : ''
                    }>${escapeHtml(c.name)}</option>`
                )
                .join('')}
            </select>

            <select id="compare-quick-part-select" class="select" style="flex: 1 1 260px;" aria-label="Select part to compare">
              <option value="">Loading parts...</option>
            </select>

            <button type="button" id="compare-quick-add-part-btn" class="btn btn-primary btn-sm">
              [+ ADD PART]
            </button>

            <button
              type="button"
              id="compare-diffs-only-parts-btn"
              class="btn btn-sm ${compareUI.diffsOnlyParts ? 'btn-amber' : 'btn-ghost'}"
              aria-pressed="${compareUI.diffsOnlyParts}"
            >
              [SHOW DIFFS ONLY: ${compareUI.diffsOnlyParts ? 'ON' : 'OFF'}]
            </button>

            <button
              type="button"
              id="compare-clear-parts-btn"
              class="btn btn-danger btn-sm"
              ${state.compare.partIds.length === 0 ? 'disabled' : ''}
            >
              [CLEAR ALL]
            </button>
          </div>
        </div>
      </div>

      <div id="compare-parts-matrix-root"></div>
    `;

    const catSelect = stageEl.querySelector('#compare-quick-cat-select');
    const partSelect = stageEl.querySelector('#compare-quick-part-select');
    const addBtn = stageEl.querySelector('#compare-quick-add-part-btn');
    const diffsBtn = stageEl.querySelector('#compare-diffs-only-parts-btn');
    const clearBtn = stageEl.querySelector('#compare-clear-parts-btn');
    const matrixRoot = stageEl.querySelector('#compare-parts-matrix-root');

    catSelect.addEventListener('change', () => {
      compareUI.quickCategoryId = catSelect.value;
      fetchQuickPartsForCategory(compareUI.quickCategoryId);
    });

    addBtn.addEventListener('click', () => {
      const selectedId = Number(partSelect.value);
      if (!Number.isInteger(selectedId) || selectedId <= 0) {
        showToast('Select a component from the dropdown first.', 'warning');
        return;
      }
      const partObj = compareUI.quickPartsList.find((p) => Number(p.id) === selectedId);
      if (!partObj) return;

      const res = runCompareMutation(() => toggleComparePart(partObj));
      if (!res.ok) {
        showToast(res.message || 'Cannot add this part to comparison.', 'warning');
        return;
      }
      showToast(`Added ${partObj.title} to comparison matrix.`, 'success');
      renderTabs();
      renderQuickPartsSelectOnly();
      fetchComparedParts();
    });

    diffsBtn.addEventListener('click', () => {
      compareUI.diffsOnlyParts = !compareUI.diffsOnlyParts;
      diffsBtn.className = `btn btn-sm ${compareUI.diffsOnlyParts ? 'btn-amber' : 'btn-ghost'}`;
      diffsBtn.setAttribute('aria-pressed', String(compareUI.diffsOnlyParts));
      diffsBtn.textContent = `[SHOW DIFFS ONLY: ${compareUI.diffsOnlyParts ? 'ON' : 'OFF'}]`;
      renderPartsMatrixTable();
    });

    clearBtn.addEventListener('click', () => {
      runCompareMutation(() => clearCompareParts());
      compareUI.partsData = [];
      compareUI.partsError = '';
      showToast('Cleared parts comparison queue.', 'info');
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
   * Builds Matrix Stage
   * ---------------------------------------------------------------------- */

  function renderQuickBuildsSelectOnly() {
    const buildSelect = stageEl.querySelector('#compare-quick-build-select');
    const addBtn = stageEl.querySelector('#compare-quick-add-build-btn');
    if (!buildSelect) return;

    if (compareUI.quickBuildsLoading) {
      buildSelect.innerHTML = '<option value="">Loading builds...</option>';
      buildSelect.disabled = true;
      if (addBtn) addBtn.disabled = true;
      return;
    }

    const queuedSet = new Set(state.compare.buildIds.map(Number));
    const list = compareUI.quickBuildsList;

    if (list.length === 0) {
      buildSelect.innerHTML = '<option value="">No builds available</option>';
      buildSelect.disabled = true;
      if (addBtn) addBtn.disabled = true;
      return;
    }

    buildSelect.disabled = false;
    if (addBtn) addBtn.disabled = false;
    buildSelect.innerHTML = [
      '<option value="">-- Choose a build to compare --</option>',
      ...list.map((b) => {
        const already = queuedSet.has(Number(b.id));
        const priceLabel = Number.isFinite(Number(b.total_price))
          ? ` — $${Number(b.total_price).toFixed(2)}`
          : '';
        return `<option value="${Number(b.id)}" ${already ? 'disabled' : ''}>#${Number(
          b.id
        )} ${escapeHtml(b.title)} (${escapeHtml(b.author || 'anon')})${escapeHtml(priceLabel)}${
          already ? ' [IN MATRIX]' : ''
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
          <div>NO BUILDS QUEUED FOR COMPARISON</div>
          <div class="mt-sm text-muted">
            Choose builds from the quick-add dropdown above, or click [COMPARE] on any build in the Builds directory.
          </div>
        </div>
      `;
      return;
    }

    if (compareUI.buildsLoading) {
      if (diffSummaryEl) diffSummaryEl.textContent = 'SCANNING...';
      matrixRoot.innerHTML = '<div class="loading-state">LOADING BUILD BENCHMARK MATRIX</div>';
      return;
    }

    if (compareUI.buildsError) {
      if (diffSummaryEl) diffSummaryEl.textContent = '';
      matrixRoot.innerHTML = `
        <div class="error-box">
          ${escapeHtml(compareUI.buildsError)}
          <div class="mt-sm">
            <button type="button" id="compare-builds-err-clear" class="btn btn-danger btn-sm">[CLEAR QUEUE]</button>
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
          <div>NO ACCESSIBLE BUILDS RETURNED FOR QUEUED IDS</div>
          <div class="mt-sm text-muted">Private builds require authentication as their owner.</div>
        </div>
      `;
      return;
    }

    const priceExtremes = getNumericExtremes(builds, (b) => b.total_price);
    const tdpExtremes = getNumericExtremes(builds, (b) => b.total_tdp);
    const psuExtremes = getNumericExtremes(builds, (b) => b.recommended_psu_watts);

    const rows = [
      {
        label: 'AUTHOR',
        rawValues: builds.map((b) => b.author || ''),
        cells: builds.map((b) => `<span class="text-green mono">${escapeHtml(b.author || '--')}</span>`),
      },
      {
        label: 'TOTAL PRICE',
        rawValues: builds.map((b) => Number(b.total_price || 0)),
        cells: builds.map((b) => {
          const num = Number(b.total_price || 0);
          const isLowest = priceExtremes.hasSpread && num === priceExtremes.min;
          const isHighest = priceExtremes.hasSpread && num === priceExtremes.max;
          return `
            <div class="flex-row" style="gap: 6px;">
              ${formatPrice(b.total_price, b.total_price_uah)}
              ${isLowest ? '<span class="badge badge-green">LOWEST PRICE</span>' : ''}
              ${isHighest ? '<span class="badge badge-amber">HIGHEST PRICE</span>' : ''}
            </div>
          `;
        }),
      },
      {
        label: 'TOTAL TDP (W)',
        rawValues: builds.map((b) => Number(b.total_tdp || 0)),
        cells: builds.map((b) => {
          const num = Number(b.total_tdp || 0);
          const isLowest = tdpExtremes.hasSpread && num === tdpExtremes.min;
          const isHighest = tdpExtremes.hasSpread && num === tdpExtremes.max;
          return `
            <div class="flex-row" style="gap: 6px;">
              <span class="mono" style="font-weight: 700;">${escapeHtml(num)} W</span>
              ${isHighest ? '<span class="badge badge-red">HIGHEST POWER</span>' : ''}
              ${isLowest ? '<span class="badge badge-green">LOWEST POWER</span>' : ''}
            </div>
          `;
        }),
      },
      {
        label: 'RECOMMENDED PSU (W)',
        rawValues: builds.map((b) => Number(b.recommended_psu_watts || 0)),
        cells: builds.map((b) => {
          const num = Number(b.recommended_psu_watts || 0);
          const isHighest = psuExtremes.hasSpread && num === psuExtremes.max;
          const isLowest = psuExtremes.hasSpread && num === psuExtremes.min;
          return `
            <div class="flex-row" style="gap: 6px;">
              <span class="mono">${escapeHtml(num)} W</span>
              ${isHighest ? '<span class="badge badge-amber">MAX PSU REQ</span>' : ''}
              ${isLowest ? '<span class="badge badge-green">MIN PSU REQ</span>' : ''}
            </div>
          `;
        }),
      },
      {
        label: 'ITEMS COUNT',
        rawValues: builds.map((b) => Number(b.items_count || 0)),
        cells: builds.map((b) => `<span class="mono">${escapeHtml(b.items_count ?? '--')} component(s)</span>`),
      },
      {
        label: 'CREATED DATE',
        rawValues: builds.map((b) => b.created_at || ''),
        cells: builds.map((b) => `<span class="text-secondary mono">${escapeHtml(formatIsoDate(b.created_at))}</span>`),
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
          ? 'ADD A 2ND BUILD TO COMPARE DELTAS'
          : `${diffCount} / ${annotatedRows.length} METRICS DIFFER`;
    }

    const headerCells = builds
      .map(
        (build) => `
          <th style="min-width: 230px; vertical-align: top;">
            <div class="flex-between" style="align-items: flex-start; gap: 6px;">
              <div style="color: var(--text); font-size: 13px; text-transform: none; white-space: normal;">
                ${escapeHtml(build.title)}
              </div>
              <button
                type="button"
                class="btn btn-danger btn-sm"
                data-action="remove-compare-build"
                data-build-id="${Number(build.id)}"
                title="Remove build from comparison"
              >
                [X]
              </button>
            </div>
            <div class="flex-between mt-sm" style="gap: 6px;">
              <span class="text-muted" style="font-size: 10px;">BUILD #${Number(build.id)}</span>
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                data-action="load-build-in-builder"
                data-build-id="${Number(build.id)}"
              >
                [OPEN IN BUILDER]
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
                  ? 'Add at least 2 builds to highlight differences.'
                  : 'All metrics are identical across the compared builds.'
              }
            </td>
          </tr>
        `
        : visibleRows
            .map(
              (row) => `
                <tr class="${row.isDiff ? 'diff-row' : ''}">
                  <td style="width: 210px; white-space: nowrap; font-size: 11px; letter-spacing: 0.05em;">
                    ${escapeHtml(row.label)}
                    ${row.isDiff ? ' <span class="badge badge-amber" style="margin-left: 4px;">DIFF</span>' : ''}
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
              <th style="width: 210px;">BENCHMARK METRIC</th>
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
        <div class="panel-header">
          <span class="panel-title">BUILDS QUICK-ADD &amp; BENCHMARK CONTROLS</span>
          <span id="compare-builds-diff-summary" class="badge badge-dim"></span>
        </div>
        <div class="panel-body">
          <div class="filter-bar" style="margin-bottom: 0;">
            <select id="compare-quick-build-select" class="select" style="flex: 1 1 320px;" aria-label="Select build to compare">
              <option value="">Loading builds...</option>
            </select>

            <button type="button" id="compare-quick-add-build-btn" class="btn btn-primary btn-sm">
              [+ ADD BUILD]
            </button>

            <button
              type="button"
              id="compare-diffs-only-builds-btn"
              class="btn btn-sm ${compareUI.diffsOnlyBuilds ? 'btn-amber' : 'btn-ghost'}"
              aria-pressed="${compareUI.diffsOnlyBuilds}"
            >
              [SHOW DIFFS ONLY: ${compareUI.diffsOnlyBuilds ? 'ON' : 'OFF'}]
            </button>

            <button
              type="button"
              id="compare-clear-builds-btn"
              class="btn btn-danger btn-sm"
              ${state.compare.buildIds.length === 0 ? 'disabled' : ''}
            >
              [CLEAR ALL]
            </button>
          </div>
        </div>
      </div>

      <div id="compare-builds-matrix-root"></div>
    `;

    const buildSelect = stageEl.querySelector('#compare-quick-build-select');
    const addBtn = stageEl.querySelector('#compare-quick-add-build-btn');
    const diffsBtn = stageEl.querySelector('#compare-diffs-only-builds-btn');
    const clearBtn = stageEl.querySelector('#compare-clear-builds-btn');
    const matrixRoot = stageEl.querySelector('#compare-builds-matrix-root');

    addBtn.addEventListener('click', () => {
      const selectedId = Number(buildSelect.value);
      if (!Number.isInteger(selectedId) || selectedId <= 0) {
        showToast('Select a build from the dropdown first.', 'warning');
        return;
      }
      const res = runCompareMutation(() => toggleCompareBuild(selectedId));
      if (!res.ok) {
        showToast(res.message || 'Unable to add build.', 'warning');
        return;
      }
      showToast(`Added Build #${selectedId} to comparison matrix.`, 'success');
      renderTabs();
      renderQuickBuildsSelectOnly();
      fetchComparedBuilds();
    });

    diffsBtn.addEventListener('click', () => {
      compareUI.diffsOnlyBuilds = !compareUI.diffsOnlyBuilds;
      diffsBtn.className = `btn btn-sm ${compareUI.diffsOnlyBuilds ? 'btn-amber' : 'btn-ghost'}`;
      diffsBtn.setAttribute('aria-pressed', String(compareUI.diffsOnlyBuilds));
      diffsBtn.textContent = `[SHOW DIFFS ONLY: ${compareUI.diffsOnlyBuilds ? 'ON' : 'OFF'}]`;
      renderBuildsMatrixTable();
    });

    clearBtn.addEventListener('click', () => {
      runCompareMutation(() => clearCompareBuilds());
      compareUI.buildsData = [];
      compareUI.buildsError = '';
      showToast('Cleared builds comparison queue.', 'info');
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
   * Tab switching & State Subscription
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
