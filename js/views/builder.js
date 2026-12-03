/**
 * RIG//OS Interactive PC Builder Workstation
 * Two-column terminal workbench:
 *  - Left (.rack-panel): 8-slot Hardware Assembly Rack, Live Compatibility & Power Telemetry,
 *    PSU Load Meter, Diagnostic Console, Save/Update & Export controls.
 *  - Right (.picker-panel): Live Compatible Part Picker (with Compatible-Only toggle,
 *    debounced search, ordering, and pagination).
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

const ORDERING_OPTIONS = [
  { value: '', label: 'SORT: DEFAULT' },
  { value: 'price', label: 'PRICE: LOW -> HIGH' },
  { value: '-price', label: 'PRICE: HIGH -> LOW' },
  { value: '-rating', label: 'RATING: HIGH -> LOW' },
  { value: 'rating', label: 'RATING: LOW -> HIGH' },
  { value: 'title', label: 'TITLE: A -> Z' },
];

/**
 * Module-scoped persistent UI state for the Builder workbench.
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
    title: state.builder.title.trim() || 'Untitled RIG//OS Configuration',
    author: state.auth?.user?.username || 'local-operator',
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
 * into the PC Builder rack for editing, hydrating full Part details via api.getPart().
 */
export async function loadBuildIntoBuilder(build) {
  if (!build || typeof build !== 'object') {
    showToast('Invalid build data.', 'error');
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
  showToast(`Loading build "${fullBuild.title || `#${fullBuild.id}`}" into rack...`, 'info');

  const hydrated = await Promise.all(
    rawItems.map(async (item) => {
      const qty = Math.max(1, Math.floor(Number(item.quantity) || 1));
      const pid = Number(item.part_id ?? item.part?.id ?? item.id);

      // If full part with manufacturer object is already attached, reuse it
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
          title: item.part_title || item.part?.title || `Part #${pid}`,
          category:
            typeof item.category === 'string'
              ? { name: item.category }
              : item.category || { name: 'Component' },
          manufacturer: item.manufacturer || { name: 'Unknown' },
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

  // Clean up any previous subscription from an earlier mount
  if (typeof builderUI.unsubscribe === 'function') {
    builderUI.unsubscribe();
    builderUI.unsubscribe = null;
  }

  builderUI.activeContainer = container;

  container.innerHTML = `
    <div class="section-header">
      <div>
        <h1 class="section-title">PC ASSEMBLY WORKBENCH</h1>
        <div class="section-subtitle">
          8-slot compatibility engine, live thermal/PSU telemetry &amp; configuration manifests
        </div>
      </div>
      <div class="btn-group">
        <a href="#/catalog" class="btn btn-ghost btn-sm">[CATALOG]</a>
        <a href="#/builds" class="btn btn-ghost btn-sm">[SAVED BUILDS]</a>
        <a href="#/compare" class="btn btn-ghost btn-sm">[COMPARE]</a>
      </div>
    </div>

    <div class="builder-layout">
      <!-- Left Column: Hardware Assembly Rack & Diagnostics -->
      <section class="rack-panel" aria-label="Hardware Assembly Rack">
        <div id="builder-editing-banner"></div>

        <div class="panel mb-md">
          <div class="panel-header">
            <span class="panel-title">HARDWARE RACK // 8 SLOTS</span>
            <span id="rack-slot-summary" class="badge badge-dim">0 / 8 POPULATED</span>
          </div>
          <div id="builder-rack-slots"></div>
        </div>

        <div class="panel mb-md">
          <div class="panel-header">
            <span class="panel-title">LIVE COMPATIBILITY &amp; POWER TELEMETRY</span>
            <span id="compat-status-badge" class="badge badge-dim">[IDLE // ADD COMPONENTS]</span>
          </div>
          <div class="panel-body">
            <div id="builder-telemetry-metrics" class="telemetry-bar"></div>
            <div id="builder-psu-meter-wrap" class="mb-md"></div>
            <div class="telemetry-label mb-sm">DIAGNOSTIC CONSOLE OUTPUT</div>
            <div id="builder-compat-log" class="compat-log" aria-live="polite"></div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <span class="panel-title">MANIFEST SAVE &amp; EXPORT</span>
            <span id="builder-auth-hint" class="badge badge-dim"></span>
          </div>
          <div class="panel-body">
            <div class="form-field mb-sm">
              <label for="builder-title-input">BUILD DESIGNATION (TITLE)</label>
              <input
                type="text"
                id="builder-title-input"
                class="input"
                maxlength="120"
                placeholder="e.g. AM5 Quiet Workstation Mk.IV"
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
                <span>PUBLIC BUILD (visible in community directory &amp; build compare)</span>
              </label>
            </div>

            <div class="btn-group mb-sm" id="builder-save-actions">
              <button type="button" id="builder-save-btn" class="btn btn-primary"></button>
              <button type="button" id="builder-export-txt-btn" class="btn btn-ghost">[EXPORT .TXT]</button>
              <button type="button" id="builder-export-json-btn" class="btn btn-ghost">[EXPORT .JSON]</button>
              <button type="button" id="builder-clear-btn" class="btn btn-danger">[CLEAR RACK]</button>
            </div>

            <div id="builder-share-output"></div>
          </div>
        </div>
      </section>

      <!-- Right Column: Live Compatible Part Picker -->
      <section class="picker-panel" aria-label="Compatible Part Picker">
        <div class="panel">
          <div class="panel-header">
            <div class="flex-row" style="gap: 8px;">
              <span class="panel-title" id="picker-heading">PART PICKER // ${escapeHtml(builderUI.activeSlot.toUpperCase())}</span>
              <span id="picker-count-badge" class="badge badge-dim">--</span>
            </div>
            <label class="checkbox-label" title="Filter candidates via /api/v1/parts/compatible/ against currently installed hardware">
              <input
                type="checkbox"
                id="picker-compat-toggle"
                ${builderUI.compatibleOnly ? 'checked' : ''}
              />
              <span>COMPATIBLE ONLY</span>
            </label>
          </div>

          <div class="panel-body">
            <div id="picker-slot-tabs" class="tab-strip" style="margin-bottom: 12px;"></div>

            <div id="picker-mode-notice"></div>

            <div class="filter-bar" style="margin-bottom: 12px;">
              <input
                type="search"
                id="picker-search-input"
                class="input"
                placeholder="Search ${escapeHtml(builderUI.activeSlot)} by title... (press /)"
                value="${escapeHtml(builderUI.search)}"
              />
              <select id="picker-ordering-select" class="select" aria-label="Sort candidate parts">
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
  const pickerSlotTabsEl = container.querySelector('#picker-slot-tabs');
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
      <div class="panel mb-md" style="border-color: var(--amber-border); background: var(--amber-dim);">
        <div class="panel-body flex-between" style="padding: 10px 14px;">
          <div class="flex-row" style="gap: 8px;">
            <span class="badge badge-amber">EDIT MODE</span>
            <span class="mono text-amber" style="font-weight: 700;">
              EDITING BUILD #${escapeHtml(editId)}
            </span>
          </div>
          <button type="button" id="cancel-edit-btn" class="btn btn-amber btn-sm">
            [CANCEL EDIT / NEW BUILD]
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
      showToast('Exited edit mode — started a fresh build.', 'info');
    });
  }

  function renderRackSlots() {
    const slots = Array.isArray(BUILDER_SLOTS) && BUILDER_SLOTS.length
      ? BUILDER_SLOTS
      : ['CPU', 'Motherboard', 'Cooler', 'RAM', 'GPU', 'Storage', 'PSU', 'Case'];

    let populatedCount = 0;
    const rowsHtml = slots
      .map((slotName, idx) => {
        const slotCode = String(idx + 1).padStart(2, '0');
        const items = getItemsForSlot(slotName);
        const multi = isMultiSlot(slotName);
        const isActive = builderUI.activeSlot.toLowerCase() === slotName.toLowerCase();
        if (items.length > 0) populatedCount += 1;

        if (items.length === 0) {
          return `
            <div class="slot-row empty${isActive ? ' active' : ''}" data-slot-select="${escapeHtml(slotName)}">
              <div class="slot-info">
                <div class="slot-label">
                  <span>[${slotCode}] ${escapeHtml(slotName)}</span>
                  ${multi ? '<span class="badge badge-dim">MULTI</span>' : ''}
                  ${isActive ? '<span class="badge badge-green">ACTIVE</span>' : ''}
                </div>
                <div class="text-muted mono" style="font-size: 12px;">
                  -- UNPOPULATED BAY --
                </div>
              </div>
              <div class="slot-actions">
                <button
                  type="button"
                  class="btn ${isActive ? 'btn-primary' : 'btn-ghost'} btn-sm"
                  data-action="activate-slot"
                  data-slot="${escapeHtml(slotName)}"
                >
                  ${multi ? '[ EMPTY SLOT — ADD ]' : '[ EMPTY SLOT — SELECT ]'}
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
            <div class="slot-row${isActive ? ' active' : ''}" data-slot-select="${escapeHtml(slotName)}">
              <div class="slot-info">
                <div class="slot-label">
                  <span class="text-green">[${slotCode}] ${escapeHtml(slotName)}</span>
                  ${mfr ? `<span class="badge badge-dim">${escapeHtml(mfr)}</span>` : ''}
                  ${isActive ? '<span class="badge badge-green">PICKING</span>' : ''}
                </div>
                <div
                  class="slot-part-title"
                  style="cursor: pointer;"
                  data-action="inspect-part"
                  data-part-id="${Number(part.id)}"
                  title="Inspect component telemetry &amp; reviews"
                >
                  ${escapeHtml(part.title)}
                </div>
                <div class="flex-row mt-sm" style="gap: 8px;">
                  ${formatPrice(part.price, part.price_uah)}
                  ${part.specs?.tdp_watts ? `<span class="badge badge-dim">${escapeHtml(part.specs.tdp_watts)}W TDP</span>` : ''}
                  ${part.specs?.power_watts ? `<span class="badge badge-green">${escapeHtml(part.specs.power_watts)}W PSU</span>` : ''}
                </div>
                <div class="mt-sm">${renderSpecBadges(part.specs, 3)}</div>
              </div>
              <div class="slot-actions">
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  data-action="activate-slot"
                  data-slot="${escapeHtml(slotName)}"
                  title="Swap component in this slot"
                >
                  [SWAP]
                </button>
                <button
                  type="button"
                  class="btn btn-danger btn-sm"
                  data-action="remove-part"
                  data-part-id="${Number(part.id)}"
                  title="Remove component from rack"
                >
                  [X]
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
            const mfr = getPartManufacturerName(part);
            const lineUsd = Number(part.price || 0) * qty;
            const lineUah =
              part.price_uah !== undefined && part.price_uah !== null
                ? Number(part.price_uah) * qty
                : null;
            return `
              <div
                style="padding: 7px 9px; margin-top: 6px; background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius);"
              >
                <div class="flex-between" style="align-items: flex-start;">
                  <div style="min-width: 0; flex: 1;">
                    <div
                      class="slot-part-title"
                      style="cursor: pointer; font-size: 12px;"
                      data-action="inspect-part"
                      data-part-id="${Number(part.id)}"
                      title="Inspect component telemetry &amp; reviews"
                    >
                      ${escapeHtml(part.title)}
                    </div>
                    <div class="flex-row" style="gap: 6px; margin-top: 4px;">
                      ${mfr ? `<span class="badge badge-dim">${escapeHtml(mfr)}</span>` : ''}
                      ${formatPrice(lineUsd, lineUah)}
                      ${qty > 1 ? `<span class="text-muted" style="font-size: 11px;">(×${qty})</span>` : ''}
                    </div>
                    <div style="margin-top: 4px;">${renderSpecBadges(part.specs, 3)}</div>
                  </div>
                  <div class="slot-actions">
                    <div class="qty-ctrl" role="group" aria-label="Quantity for ${escapeHtml(part.title)}">
                      <button
                        type="button"
                        data-action="qty-dec"
                        data-part-id="${Number(part.id)}"
                        data-qty="${qty}"
                        title="Decrease quantity"
                      >-</button>
                      <span>${qty}</span>
                      <button
                        type="button"
                        data-action="qty-inc"
                        data-part-id="${Number(part.id)}"
                        data-qty="${qty}"
                        title="Increase quantity"
                      >+</button>
                    </div>
                    <button
                      type="button"
                      class="btn btn-danger btn-sm"
                      data-action="remove-part"
                      data-part-id="${Number(part.id)}"
                      title="Remove component"
                    >
                      [X]
                    </button>
                  </div>
                </div>
              </div>
            `;
          })
          .join('');

        return `
          <div class="slot-row${isActive ? ' active' : ''}" data-slot-select="${escapeHtml(slotName)}">
            <div class="slot-info" style="width: 100%;">
              <div class="flex-between">
                <div class="slot-label" style="margin-bottom: 0;">
                  <span class="text-green">[${slotCode}] ${escapeHtml(slotName)}</span>
                  <span class="badge badge-amber">×${totalUnits}</span>
                  ${isActive ? '<span class="badge badge-green">PICKING</span>' : ''}
                </div>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  data-action="activate-slot"
                  data-slot="${escapeHtml(slotName)}"
                >
                  [+ ADD ANOTHER]
                </button>
              </div>
              ${subItemsHtml}
            </div>
          </div>
        `;
      })
      .join('');

    rackSummaryEl.textContent = `${populatedCount} / ${slots.length} POPULATED`;
    rackSummaryEl.className = `badge ${populatedCount > 0 ? 'badge-green' : 'badge-dim'}`;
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
      compatBadgeEl.textContent = '[IDLE // ADD COMPONENTS]';
    } else if (builderUI.checkLoading) {
      compatBadgeEl.className = 'badge badge-amber';
      compatBadgeEl.textContent = '[SCAN // VERIFYING...]';
    } else if (builderUI.checkError) {
      compatBadgeEl.className = 'badge badge-red';
      compatBadgeEl.textContent = '[ERR // CHECK FAILED]';
    } else if (check && check.is_compatible) {
      compatBadgeEl.className = 'badge badge-green';
      compatBadgeEl.textContent = '[PASS // ALL CHECKS OK]';
    } else if (check && !check.is_compatible) {
      compatBadgeEl.className = 'badge badge-red';
      compatBadgeEl.textContent = '[FAIL // COMPATIBILITY CONFLICT]';
    } else {
      compatBadgeEl.className = 'badge badge-dim';
      compatBadgeEl.textContent = '[IDLE // ADD COMPONENTS]';
    }

    // Telemetry Cards
    telemetryMetricsEl.innerHTML = `
      <div class="telemetry-card">
        <span class="telemetry-label">ESTIMATED TOTAL</span>
        <div class="telemetry-value" style="font-size: 15px;">
          ${formatPrice(totalPrice, totalPriceUah)}
        </div>
      </div>
      <div class="telemetry-card">
        <span class="telemetry-label">TOTAL SYSTEM TDP</span>
        <div class="telemetry-value ${totalTdp > 0 ? 'text-amber' : 'text-muted'}">
          ${escapeHtml(totalTdp)} W
        </div>
      </div>
      <div class="telemetry-card">
        <span class="telemetry-label">RECOMMENDED PSU (+20%)</span>
        <div class="telemetry-value ${recPsu > 0 ? 'text-green' : 'text-muted'}">
          ${escapeHtml(recPsu)} W
        </div>
      </div>
    `;

    // Visual PSU Load Meter
    let fillPct = 0;
    let fillClass = '';
    let meterStatusText = 'IDLE — 0W DRAW';
    let meterStatusClass = 'text-muted';

    if (psuWatts) {
      const rawLoadPct = totalTdp > 0 ? Math.round((totalTdp / psuWatts) * 100) : 0;
      fillPct = Math.min(100, Math.max(0, rawLoadPct));
      if (psuWatts < recPsu || totalTdp > psuWatts) {
        fillClass = 'danger';
        meterStatusClass = 'text-red';
        meterStatusText = `OVERLOAD: ${totalTdp}W TDP / ${psuWatts}W PSU (NEED >= ${recPsu}W)`;
      } else if (psuWatts < Math.ceil(recPsu * 1.15) || rawLoadPct >= 75) {
        fillClass = 'warn';
        meterStatusClass = 'text-amber';
        meterStatusText = `TIGHT RESERVE: ${rawLoadPct}% LOAD (${totalTdp}W / ${psuWatts}W PSU)`;
      } else {
        fillClass = '';
        meterStatusClass = 'text-green';
        meterStatusText = `SUFFICIENT HEADROOM: ${rawLoadPct}% LOAD (${totalTdp}W / ${psuWatts}W PSU)`;
      }
    } else if (totalTdp > 0) {
      fillPct = Math.min(100, Math.round((totalTdp / Math.max(recPsu, 1)) * 100));
      fillClass = 'warn';
      meterStatusClass = 'text-amber';
      meterStatusText = `NO PSU SELECTED — DRAW ${totalTdp}W (SELECT >= ${recPsu}W PSU)`;
    }

    psuMeterWrapEl.innerHTML = `
      <div class="flex-between" style="font-size: 11px; margin-bottom: 4px;">
        <span class="telemetry-label">PSU LOAD TELEMETRY</span>
        <span class="mono ${meterStatusClass}" style="font-weight: 700;">
          ${escapeHtml(meterStatusText)}
        </span>
      </div>
      <div class="tdp-meter" role="progressbar" aria-valuenow="${fillPct}" aria-valuemin="0" aria-valuemax="100">
        <div class="tdp-fill ${fillClass}" style="width: ${fillPct}%;"></div>
      </div>
    `;

    // Diagnostic Log Console
    if (items.length === 0) {
      compatLogEl.innerHTML = `
        <div class="compat-line text-muted">
          &gt; [IDLE] Rack is empty. Select components from the Part Picker to run live compatibility diagnostics.
        </div>
      `;
    } else if (builderUI.checkLoading) {
      compatLogEl.innerHTML = `
        <div class="compat-line warn">
          &gt; [SCAN] Running compatibility check across ${items.length} installed module(s)...
        </div>
      `;
    } else if (builderUI.checkError) {
      compatLogEl.innerHTML = `
        <div class="compat-line err">
          &gt; [ERR] ${escapeHtml(builderUI.checkError)}
        </div>
      `;
    } else if (check && check.is_compatible) {
      const unitCount = items.reduce((sum, it) => sum + (Number(it.quantity) || 1), 0);
      compatLogEl.innerHTML = `
        <div class="compat-line ok">
          &gt; [OK] No compatibility issues detected across selected hardware.
        </div>
        <div class="compat-line text-secondary" style="font-size: 11px;">
          &gt; [TELEMETRY] ${unitCount} component unit(s) verified | Draw: ${escapeHtml(totalTdp)}W | Min PSU (+20%): ${escapeHtml(recPsu)}W
        </div>
      `;
    } else if (check && Array.isArray(check.errors) && check.errors.length > 0) {
      compatLogEl.innerHTML = check.errors
        .map(
          (errMsg) => `
            <div class="compat-line err">
              &gt; [ERR] ${escapeHtml(errMsg)}
            </div>
          `
        )
        .join('');
    } else {
      compatLogEl.innerHTML = `
        <div class="compat-line warn">
          &gt; [WARN] Diagnostics pending.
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
      saveBtnEl.textContent = editId ? `[UPDATING #${editId}...]` : '[SAVING BUILD...]';
      saveBtnEl.disabled = true;
    } else {
      saveBtnEl.textContent = editId ? `[UPDATE BUILD #${editId}]` : '[SAVE BUILD]';
      saveBtnEl.disabled = false;
    }

    const authed = isAuthenticated();
    authHintEl.textContent = authed
      ? `OP: ${state.auth?.user?.username || 'AUTHED'}`
      : 'GUEST // LOGIN TO SAVE';
    authHintEl.className = `badge ${authed ? 'badge-green' : 'badge-amber'}`;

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
        <span class="badge badge-green">SAVED #${escapeHtml(saved.id)}</span>
        <code title="${escapeHtml(shareUrl)}">${escapeHtml(shareUrl)}</code>
        <button type="button" id="copy-saved-share-btn" class="btn btn-primary btn-sm">[COPY LINK]</button>
        <a href="#/share/${encodeURIComponent(saved.share_token)}" class="btn btn-ghost btn-sm">[OPEN]</a>
      </div>
    `;
    shareOutputEl.querySelector('#copy-saved-share-btn')?.addEventListener('click', () => {
      copyToClipboard(shareUrl, 'Share link copied to clipboard!');
    });
  }

  function renderPickerSlotTabs() {
    const slots = Array.isArray(BUILDER_SLOTS) && BUILDER_SLOTS.length
      ? BUILDER_SLOTS
      : ['CPU', 'Motherboard', 'Cooler', 'RAM', 'GPU', 'Storage', 'PSU', 'Case'];

    pickerSlotTabsEl.innerHTML = slots
      .map((slotName) => {
        const active = builderUI.activeSlot.toLowerCase() === slotName.toLowerCase();
        const count = getItemsForSlot(slotName).reduce((s, it) => s + (Number(it.quantity) || 1), 0);
        return `
          <button
            type="button"
            class="tab-btn${active ? ' active' : ''}"
            data-picker-tab="${escapeHtml(slotName)}"
            style="padding: 6px 10px; font-size: 11px;"
          >
            ${escapeHtml(slotName)}${count > 0 ? ` (${count})` : ''}
          </button>
        `;
      })
      .join('');

    pickerHeadingEl.textContent = `PART PICKER // ${builderUI.activeSlot.toUpperCase()}`;
    pickerSearchEl.placeholder = `Search ${builderUI.activeSlot} by title...`;

    if (builderUI.compatibleOnly) {
      pickerModeNoticeEl.innerHTML = '';
    } else {
      pickerModeNoticeEl.innerHTML = `
        <div class="compat-line warn mb-sm" style="font-size: 11px;">
          &gt; [OVERRIDE] Compatibility filter disabled — showing ALL ${escapeHtml(
            builderUI.activeSlot
          )} parts so you can test conflict diagnostics.
        </div>
      `;
    }
  }

  function renderPickerList() {
    if (builderUI.pickerLoading) {
      pickerCountBadgeEl.textContent = 'SCANNING';
      pickerCountBadgeEl.className = 'badge badge-amber';
      pickerResultsEl.innerHTML = `<div class="loading-state">QUERYING ${escapeHtml(
        builderUI.activeSlot.toUpperCase()
      )} INVENTORY</div>`;
      pickerPaginationEl.innerHTML = '';
      return;
    }

    if (builderUI.pickerError) {
      pickerCountBadgeEl.textContent = 'ERROR';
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

    pickerCountBadgeEl.textContent = `${total} ${builderUI.compatibleOnly ? 'COMPAT' : 'TOTAL'}`;
    pickerCountBadgeEl.className = `badge ${total > 0 ? 'badge-green' : 'badge-amber'}`;

    if (parts.length === 0) {
      pickerResultsEl.innerHTML = `
        <div class="empty-state">
          <div>NO ${builderUI.compatibleOnly ? 'COMPATIBLE ' : ''}${escapeHtml(
            builderUI.activeSlot.toUpperCase()
          )} COMPONENTS FOUND</div>
          ${
            builderUI.compatibleOnly && state.builder.items.length > 0
              ? `<div class="mt-sm text-muted">Try adjusting search filters or disable "COMPATIBLE ONLY" to inspect all parts.</div>`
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
      <div style="display: flex; flex-direction: column; gap: 8px;">
        ${parts
          .map((part) => {
            const mfr = getPartManufacturerName(part);
            const inRackQty = getPartQtyInRack(part.id);
            let btnLabel = multi ? '[+ ADD]' : hasCurrentSingle ? '[SWAP]' : '[SELECT]';
            let btnClass = 'btn-primary';
            if (multi && inRackQty > 0) {
              btnLabel = `[+ ADD] (×${inRackQty})`;
              btnClass = 'btn-amber';
            } else if (!multi && inRackQty > 0) {
              btnLabel = '[INSTALLED]';
              btnClass = 'btn-ghost';
            }

            return `
              <article class="part-card" style="padding: 10px 12px; gap: 7px;">
                <div class="part-card-head">
                  <div class="flex-row" style="gap: 6px;">
                    ${mfr ? `<span class="badge badge-dim">${escapeHtml(mfr)}</span>` : ''}
                    ${
                      inRackQty > 0
                        ? `<span class="badge badge-green">IN RACK${inRackQty > 1 ? ` ×${inRackQty}` : ''}</span>`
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
                >
                  ${escapeHtml(part.title)}
                </div>

                ${renderSpecBadges(part.specs, 4)}

                <div class="part-card-footer" style="padding-top: 8px;">
                  <div>${formatPrice(part.price, part.price_uah)}</div>
                  <div class="btn-group">
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm"
                      data-action="inspect-part"
                      data-part-id="${Number(part.id)}"
                    >
                      [INFO]
                    </button>
                    <button
                      type="button"
                      class="btn ${btnClass} btn-sm"
                      data-action="pick-part"
                      data-part-id="${Number(part.id)}"
                      ${!multi && inRackQty > 0 ? 'disabled' : ''}
                    >
                      ${btnLabel}
                    </button>
                  </div>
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
    pickerPaginationEl.appendChild(paginationNode);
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
      renderPickerSlotTabs();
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
          // Fallback if categories list unavailable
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
    renderPickerSlotTabs();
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

  pickerSlotTabsEl.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-picker-tab]');
    if (!tab) return;
    selectActiveSlot(tab.dataset.pickerTab);
  });

  pickerCompatToggleEl.addEventListener('change', () => {
    builderUI.compatibleOnly = pickerCompatToggleEl.checked;
    builderUI.page = 1;
    renderPickerSlotTabs();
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
      showToast(`Installed ${part.title}`, 'success');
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
      showToast('Authentication required to save builds. Please sign in.', 'warning');
      window.dispatchEvent(new CustomEvent('rigos:open-auth'));
      return;
    }

    if (state.builder.items.length === 0) {
      showToast('Add at least one hardware component before saving.', 'warning');
      return;
    }

    const title = titleInputEl.value.trim();
    if (!title) {
      showToast('Please enter a build designation (title).', 'warning');
      titleInputEl.focus();
      return;
    }

    if (builderUI.checkResult && !builderUI.checkResult.is_compatible) {
      showToast('Resolve compatibility conflicts before saving this build.', 'error');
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
        showToast(`Build #${saved.id} "${saved.title}" updated!`, 'success');
      } else {
        saved = await api.createBuild(payload);
        setBuilderMeta({
          editingBuildId: saved.id,
          title: saved.title,
          is_public: saved.is_public,
        });
        showToast(`Build #${saved.id} "${saved.title}" saved!`, 'success');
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
      showToast('Rack is empty — nothing to export.', 'warning');
      return;
    }
    exportBuildTxt(buildExportSnapshot());
  });

  exportJsonBtnEl.addEventListener('click', () => {
    if (state.builder.items.length === 0) {
      showToast('Rack is empty — nothing to export.', 'warning');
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
    showToast('Hardware rack cleared.', 'info');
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
  renderPickerSlotTabs();
  await Promise.all([runCompatibilityCheck(), fetchPickerParts()]);
}
