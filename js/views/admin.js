/**
 * RIG//OS SYS_ADMIN Database Console (Parts, Categories & Manufacturers CRUD)
 */

import { api } from '../api.js';
import {
  state,
  isAuthenticated,
  setCatalogMeta,
  updateNbuRateFromPart,
} from '../state.js';
import {
  escapeHtml,
  formatPrice,
  showToast,
  formatApiError,
  openModal,
  closeModal,
  renderPagination,
} from '../ui.js';

let activeTab = 'parts'; // 'parts' | 'categories' | 'manufacturers'
let partsPage = 1;
let partsSearch = '';
const PARTS_LIMIT = 12;

const CATEGORY_SPEC_TEMPLATES = {
  cpu: {
    socket: 'AM5',
    cores: 8,
    base_clock_ghz: 4.5,
    max_boost_ghz: 5.4,
    tdp_watts: 120,
    pcie_version: 'PCIe 5.0',
    integrated_graphics: 'Radeon',
    microarchitecture: 'Zen 5',
  },
  motherboard: {
    socket: 'AM5',
    chipset: 'B650',
    form_factor: 'ATX',
    memory_type: ['DDR5', 4],
    max_memory_gb: 192,
    pcie_x16: ['PCIe 4.0', 2],
    m2_slots: ['PCIe 5.0', 2],
    sata_ports: ['SATA 6Gb/s', 4],
    usb_type_c: ['Rear + Front Header', 2],
    has_wifi: true,
    color: 'Black',
  },
  ram: {
    memory_type: ['DDR5', 2],
    capacity_gb: 32,
    frequency_mhz: 6000,
    cas_latency: 'CL30',
    color: 'Black',
  },
  gpu: {
    chipset_model: 'GeForce RTX 4070 SUPER 12GB',
    vram: ['GDDR6X', 12],
    interface: 'PCIe 4.0 x16',
    core_clock_mhz: 1980,
    boost_clock_mhz: 2475,
    length_mm: 267,
    tdp_watts: 220,
    recommended_psu_watts: 650,
    power_connector: ['12VHPWR', 1],
    color: 'Black',
  },
  psu: {
    power_watts: 750,
    form_factor: 'ATX',
    efficiency_rating: '80 PLUS Gold',
    modularity: 'Full Modular',
    pcie_8pin: ['PCIe 8-pin', 3],
    pcie_12vhpwr: ['12V-2x6', 1],
    sata_connectors: ['SATA', 8],
    color: 'Black',
  },
  case: {
    case_type: 'ATX Mid Tower',
    supported_motherboards: ['ATX', 'Micro-ATX', 'Mini-ITX'],
    max_gpu_length_mm: 400,
    max_cooler_height_mm: 170,
    max_radiator_mm: 360,
    bays_35: ['3.5"', 2],
    bays_25: ['2.5"', 2],
    front_usb_type_c: ['USB 3.2 Gen 2 Type-C', 1],
    external_volume_l: 45,
    color: 'Black',
  },
  cooler: {
    cooler_type: 'Air Cooler',
    supported_sockets: ['AM4', 'AM5', 'LGA1700', 'LGA1851'],
    max_tdp_watts: 250,
    height_mm: 155,
    radiator_size_mm: null,
    rpm: 1550,
    noise_level_db: 25.6,
    color: 'Black',
  },
  storage: {
    type: 'NVMe M.2 SSD',
    form_factor: 'M.2 2280',
    capacity_gb: 2000,
    interface: 'M.2 PCIe 4.0 X4',
    cache_mb: 2048,
  },
};

function formatAdminError(err, fallback = 'OPERATION FAILED') {
  if (err?.status === 401) {
    return '401 UNAUTHORIZED // PLEASE LOGIN WITH ADMIN CREDENTIALS';
  }
  if (err?.status === 403) {
    return '403 FORBIDDEN // ADMIN (is_staff=True) PRIVILEGES REQUIRED';
  }
  if (err?.status === 409) {
    return `409 CONFLICT // ${formatApiError(err)}`;
  }
  return formatApiError(err) || fallback;
}

function renderModalErrorHtml(err) {
  const details = err?.details || err?.raw?.details;
  const lines = [];

  if (details && typeof details === 'object' && !Array.isArray(details)) {
    for (const [field, val] of Object.entries(details)) {
      const label = field.replace(/_/g, ' ').toUpperCase();
      if (Array.isArray(val)) {
        for (const msg of val) {
          lines.push(`<div><strong>${escapeHtml(label)}:</strong> ${escapeHtml(String(msg))}</div>`);
        }
      } else if (val != null) {
        lines.push(`<div><strong>${escapeHtml(label)}:</strong> ${escapeHtml(String(val))}</div>`);
      }
    }
  }

  if (lines.length > 0) {
    return `<div style="font-weight:700;margin-bottom:4px;">${escapeHtml(formatAdminError(err))}</div>${lines.join('')}`;
  }
  return `<div>${escapeHtml(formatAdminError(err))}</div>`;
}

async function refreshCatalogMeta() {
  const [categories, manufacturers] = await Promise.all([
    api.getCategories(),
    api.getManufacturers(),
  ]);
  setCatalogMeta(
    Array.isArray(categories) ? categories : [],
    Array.isArray(manufacturers) ? manufacturers : []
  );
  return { categories: state.categories, manufacturers: state.manufacturers };
}

function validateSpecsJson(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return { valid: false, error: 'Specs JSON cannot be empty.' };
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (e) {
    return { valid: false, error: `Invalid JSON: ${e.message}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, error: 'Specs must be a JSON object ({ ... }).' };
  }
  const keys = Object.keys(parsed);
  if (keys.length === 0) {
    return { valid: false, error: 'Specs JSON object must contain at least one key.' };
  }
  if ('tdp_watts' in parsed && (typeof parsed.tdp_watts !== 'number' || parsed.tdp_watts < 0)) {
    return { valid: false, error: 'tdp_watts must be a non-negative number.' };
  }
  if (
    'power_watts' in parsed &&
    (typeof parsed.power_watts !== 'number' || parsed.power_watts < 0)
  ) {
    return { valid: false, error: 'power_watts must be a non-negative number.' };
  }
  return { valid: true, parsed, keyCount: keys.length };
}

function getTemplateForCategory(categoryName) {
  const key = String(categoryName || '').trim().toLowerCase();
  if (key in CATEGORY_SPEC_TEMPLATES) {
    return CATEGORY_SPEC_TEMPLATES[key];
  }
  for (const [tplKey, tplVal] of Object.entries(CATEGORY_SPEC_TEMPLATES)) {
    if (key.includes(tplKey) || tplKey.includes(key)) {
      return tplVal;
    }
  }
  return {
    notes: 'Custom hardware specification',
    tdp_watts: 0,
  };
}

export async function renderAdminView(container) {
  const authed = isAuthenticated();
  const username = state.auth?.user?.username || 'GUEST';

  container.innerHTML = `
    <section class="admin-view">
      <div class="section-header">
        <div>
          <h1 class="section-title">SYS_ADMIN // HARDWARE DATABASE CONSOLE</h1>
          <div class="section-subtitle">Manage catalog parts, hardware categories, and manufacturer registry entries.</div>
        </div>
        ${
          authed
            ? `<span class="badge badge-green">OPERATOR: ${escapeHtml(username)}</span>`
            : `<button type="button" class="btn btn-primary" id="admin-login-btn">[LOGIN AS ADMIN]</button>`
        }
      </div>

      <div class="panel mb-md">
        <div class="panel-body flex-between">
          <div>
            <div class="mono text-amber" style="font-weight:700;font-size:12px;">
              PRIVILEGE NOTICE // SERVER-ENFORCED STAFF ACCESS
            </div>
            <div class="text-secondary mt-sm" style="font-size:12px;">
              Write operations (CREATE / EDIT / DELETE) require an authenticated Admin (<code>is_staff=True</code>) account on the backend server.
              ${
                authed
                  ? `Signed in as <strong>${escapeHtml(username)}</strong> — non-staff accounts will receive <code>403 Forbidden</code>.`
                  : 'You are currently browsing as a Guest (read-only). Sign in with an admin account to modify records.'
              }
            </div>
          </div>
          ${
            !authed
              ? `<button type="button" class="btn btn-amber btn-sm" id="admin-banner-login">[OPEN LOGIN TERMINAL]</button>`
              : ''
          }
        </div>
      </div>

      <div class="tab-strip">
        <button
          type="button"
          class="tab-btn ${activeTab === 'parts' ? 'active' : ''}"
          data-admin-tab="parts"
        >
          [PARTS CRUD]
        </button>
        <button
          type="button"
          class="tab-btn ${activeTab === 'categories' ? 'active' : ''}"
          data-admin-tab="categories"
        >
          [CATEGORIES CRUD]
        </button>
        <button
          type="button"
          class="tab-btn ${activeTab === 'manufacturers' ? 'active' : ''}"
          data-admin-tab="manufacturers"
        >
          [MANUFACTURERS CRUD]
        </button>
      </div>

      <div id="admin-tab-body">
        <div class="loading-state">INITIALIZING ADMIN MODULE</div>
      </div>
    </section>
  `;

  const triggerLogin = () => {
    window.dispatchEvent(new CustomEvent('rigos:open-auth', { detail: { tab: 'login' } }));
  };
  container.querySelector('#admin-login-btn')?.addEventListener('click', triggerLogin);
  container.querySelector('#admin-banner-login')?.addEventListener('click', triggerLogin);

  container.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-admin-tab');
      if (next !== activeTab) {
        activeTab = next;
        renderAdminView(container);
      }
    });
  });

  const bodyEl = container.querySelector('#admin-tab-body');
  if (!bodyEl) return;

  if (
    !Array.isArray(state.categories) ||
    state.categories.length === 0 ||
    !Array.isArray(state.manufacturers) ||
    state.manufacturers.length === 0
  ) {
    try {
      await refreshCatalogMeta();
    } catch {
      // Handled per-tab below
    }
  }

  if (activeTab === 'parts') {
    await renderPartsCrudTab(bodyEl);
  } else if (activeTab === 'categories') {
    await renderCategoriesCrudTab(bodyEl);
  } else {
    await renderManufacturersCrudTab(bodyEl);
  }
}

/* =========================================================
 * PARTS CRUD
 * ========================================================= */
async function renderPartsCrudTab(bodyEl) {
  bodyEl.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <span class="panel-title">PARTS REGISTRY</span>
        <button type="button" class="btn btn-primary btn-sm" id="admin-new-part-btn">[+ NEW PART]</button>
      </div>
      <div class="panel-body">
        <form id="admin-parts-search-form" class="filter-bar">
          <input
            type="search"
            id="admin-parts-search"
            class="input"
            placeholder="QUICK SEARCH PARTS BY TITLE..."
            value="${escapeHtml(partsSearch)}"
          />
          <button type="submit" class="btn btn-sm">[SEARCH]</button>
          ${partsSearch ? '<button type="button" class="btn btn-ghost btn-sm" id="admin-parts-clear">[CLEAR]</button>' : ''}
        </form>

        <div id="admin-parts-alert" class="error-box" style="display:none;"></div>
        <div id="admin-parts-table-wrap" class="loading-state">FETCHING PARTS CATALOG</div>
        <div id="admin-parts-pagination"></div>
      </div>
    </div>
  `;

  const alertBox = bodyEl.querySelector('#admin-parts-alert');
  const showAlert = (msg) => {
    if (alertBox) {
      alertBox.textContent = msg;
      alertBox.style.display = 'block';
    }
    showToast(msg, 'error');
  };

  bodyEl.querySelector('#admin-parts-search-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    partsSearch = bodyEl.querySelector('#admin-parts-search')?.value.trim() || '';
    partsPage = 1;
    renderPartsCrudTab(bodyEl);
  });

  bodyEl.querySelector('#admin-parts-clear')?.addEventListener('click', () => {
    partsSearch = '';
    partsPage = 1;
    renderPartsCrudTab(bodyEl);
  });

  bodyEl.querySelector('#admin-new-part-btn')?.addEventListener('click', () => {
    openPartFormModal(null, () => renderPartsCrudTab(bodyEl));
  });

  const tableWrap = bodyEl.querySelector('#admin-parts-table-wrap');
  const paginationEl = bodyEl.querySelector('#admin-parts-pagination');

  try {
    const params = { page: partsPage, limit: PARTS_LIMIT };
    if (partsSearch) params.search = partsSearch;

    const res = await api.getParts(params);
    const parts = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
    const page = res?.page ?? partsPage;
    const totalPages = res?.total_pages ?? 1;
    const totalItems = res?.total_items ?? parts.length;

    updateNbuRateFromPart(parts);

    if (parts.length === 0) {
      tableWrap.className = '';
      tableWrap.innerHTML = '<div class="empty-state">NO PARTS MATCH CURRENT QUERY</div>';
      if (paginationEl) paginationEl.innerHTML = '';
      return;
    }

    const rows = parts
      .map((p) => {
        const catName = p.category?.name || p.category || '--';
        const mfgName = p.manufacturer?.name || p.manufacturer || '--';
        return `
          <tr>
            <td class="mono text-muted">#${escapeHtml(String(p.id))}</td>
            <td style="font-weight:700;color:var(--text);">${escapeHtml(p.title)}</td>
            <td><span class="badge">${escapeHtml(catName)}</span></td>
            <td>${escapeHtml(mfgName)}</td>
            <td style="text-align:right;white-space:nowrap;">${formatPrice(p.price, p.price_uah)}</td>
            <td class="mono" style="text-align:right;">${escapeHtml(String(p.rating ?? '0.00'))}</td>
            <td style="text-align:right;white-space:nowrap;">
              <div class="btn-group">
                <button type="button" class="btn btn-sm" data-part-edit="${escapeHtml(String(p.id))}">[EDIT]</button>
                <button type="button" class="btn btn-sm btn-danger" data-part-delete="${escapeHtml(String(p.id))}">[DELETE]</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    tableWrap.className = '';
    tableWrap.innerHTML = `
      <div class="table-wrap">
        <table class="term-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>TITLE</th>
              <th>CATEGORY</th>
              <th>MANUFACTURER</th>
              <th style="text-align:right;">PRICE</th>
              <th style="text-align:right;">RATING</th>
              <th style="text-align:right;">ACTIONS</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;

    const partMap = new Map(parts.map((p) => [p.id, p]));

    tableWrap.querySelectorAll('[data-part-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-part-edit'));
        const part = partMap.get(id);
        if (part) openPartFormModal(part, () => renderPartsCrudTab(bodyEl));
      });
    });

    tableWrap.querySelectorAll('[data-part-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.getAttribute('data-part-delete'));
        const part = partMap.get(id);
        const title = part?.title || `#${id}`;
        if (!window.confirm(`DELETE PART "${title}" (#${id})?`)) return;

        btn.disabled = true;
        try {
          await api.deletePart(id);
          showToast(`PART "${title}" DELETED`, 'success');
          renderPartsCrudTab(bodyEl);
        } catch (err) {
          btn.disabled = false;
          showAlert(formatAdminError(err, 'FAILED TO DELETE PART'));
        }
      });
    });

    if (paginationEl) {
      paginationEl.innerHTML = '';
      paginationEl.appendChild(
        renderPagination(
          { page, total_pages: totalPages, total_items: totalItems },
          (nextPage) => {
            partsPage = nextPage;
            renderPartsCrudTab(bodyEl);
          }
        )
      );
    }
  } catch (err) {
    tableWrap.className = '';
    tableWrap.innerHTML = `<div class="error-box">${escapeHtml(formatAdminError(err, 'FAILED TO LOAD PARTS'))}</div>`;
    if (paginationEl) paginationEl.innerHTML = '';
  }
}

function openPartFormModal(existingPart, onSaved) {
  const isEdit = Boolean(existingPart);
  const categories = Array.isArray(state.categories) ? state.categories : [];
  const manufacturers = Array.isArray(state.manufacturers) ? state.manufacturers : [];

  const selectedCatId =
    existingPart?.category?.id ?? existingPart?.category_id ?? categories[0]?.id ?? '';
  const selectedMfgId =
    existingPart?.manufacturer?.id ?? existingPart?.manufacturer_id ?? manufacturers[0]?.id ?? '';
  const initialCatName =
    categories.find((c) => String(c.id) === String(selectedCatId))?.name || 'CPU';
  const initialSpecs = existingPart?.specs
    ? JSON.stringify(existingPart.specs, null, 2)
    : JSON.stringify(getTemplateForCategory(initialCatName), null, 2);

  const catOptions = categories
    .map(
      (c) =>
        `<option value="${escapeHtml(String(c.id))}" ${String(c.id) === String(selectedCatId) ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
    )
    .join('');

  const mfgOptions = manufacturers
    .map(
      (m) =>
        `<option value="${escapeHtml(String(m.id))}" ${String(m.id) === String(selectedMfgId) ? 'selected' : ''}>${escapeHtml(m.name)}</option>`
    )
    .join('');

  const html = `
    <form id="admin-part-form">
      <div id="part-form-error" class="error-box" style="display:none;"></div>

      <div class="form-grid">
        <div class="form-field full-width">
          <label for="part-title">TITLE *</label>
          <input
            type="text"
            id="part-title"
            class="input"
            required
            value="${escapeHtml(existingPart?.title || '')}"
            placeholder="e.g. AMD Ryzen 7 9800X3D"
          />
        </div>

        <div class="form-field">
          <label for="part-category">CATEGORY *</label>
          <select id="part-category" class="select" required>
            ${catOptions || '<option value="">-- NO CATEGORIES --</option>'}
          </select>
        </div>

        <div class="form-field">
          <label for="part-manufacturer">MANUFACTURER *</label>
          <select id="part-manufacturer" class="select" required>
            ${mfgOptions || '<option value="">-- NO MANUFACTURERS --</option>'}
          </select>
        </div>

        <div class="form-field">
          <label for="part-price">PRICE (USD) *</label>
          <input
            type="number"
            id="part-price"
            class="input mono"
            required
            step="0.01"
            min="0.01"
            value="${escapeHtml(existingPart?.price != null ? String(existingPart.price) : '')}"
            placeholder="299.99"
          />
        </div>

        <div class="form-field full-width">
          <label for="part-description">DESCRIPTION</label>
          <textarea
            id="part-description"
            class="textarea"
            rows="2"
            style="min-height:60px;"
            placeholder="Hardware summary..."
          >${escapeHtml(existingPart?.description || '')}</textarea>
        </div>

        <div class="form-field full-width">
          <div class="flex-between">
            <label for="part-specs">SPECS (JSON OBJECT) *</label>
            <button type="button" class="btn btn-amber btn-sm" id="part-insert-template">
              [INSERT CATEGORY TEMPLATE]
            </button>
          </div>
          <textarea
            id="part-specs"
            class="textarea mono"
            rows="11"
            spellcheck="false"
            required
          >${escapeHtml(initialSpecs)}</textarea>
          <div id="part-specs-status" class="form-hint mono"></div>
        </div>
      </div>

      <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
        <span class="text-muted mono" style="font-size:11px;">
          ${isEdit ? `PUT /api/v1/parts/${existingPart.id}/` : 'POST /api/v1/parts/'}
        </span>
        <div class="btn-group">
          <button type="button" class="btn btn-ghost" id="part-form-cancel">[CANCEL]</button>
          <button type="submit" class="btn btn-primary" id="part-form-submit">
            ${isEdit ? '[UPDATE PART]' : '[CREATE PART]'}
          </button>
        </div>
      </div>
    </form>
  `;

  openModal(
    isEdit ? `ADMIN // EDIT PART #${existingPart.id}` : 'ADMIN // CREATE NEW PART',
    html,
    (box) => {
      const form = box.querySelector('#admin-part-form');
      const errEl = box.querySelector('#part-form-error');
      const specsInput = box.querySelector('#part-specs');
      const specsStatus = box.querySelector('#part-specs-status');
      const catSelect = box.querySelector('#part-category');
      const submitBtn = box.querySelector('#part-form-submit');

      const updateSpecsValidation = () => {
        const check = validateSpecsJson(specsInput?.value || '');
        if (!specsStatus) return check;
        if (check.valid) {
          specsStatus.className = 'form-hint mono text-green';
          specsStatus.textContent = `✓ JSON VALID // ${check.keyCount} SPEC KEY(S)`;
        } else {
          specsStatus.className = 'form-hint mono text-red';
          specsStatus.textContent = `✗ JSON ERROR // ${check.error}`;
        }
        return check;
      };

      specsInput?.addEventListener('input', updateSpecsValidation);
      updateSpecsValidation();

      box.querySelector('#part-insert-template')?.addEventListener('click', () => {
        const selectedId = Number(catSelect?.value);
        const cat = categories.find((c) => c.id === selectedId);
        const template = getTemplateForCategory(cat?.name || '');
        if (specsInput) {
          specsInput.value = JSON.stringify(template, null, 2);
          updateSpecsValidation();
          showToast(`Inserted ${(cat?.name || 'default').toUpperCase()} JSON template`, 'info');
        }
      });

      box.querySelector('#part-form-cancel')?.addEventListener('click', () => closeModal());

      form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (errEl) {
          errEl.style.display = 'none';
          errEl.innerHTML = '';
        }

        const specsCheck = updateSpecsValidation();
        if (!specsCheck.valid) {
          if (errEl) {
            errEl.textContent = specsCheck.error;
            errEl.style.display = 'block';
          }
          specsInput?.focus();
          return;
        }

        const payload = {
          title: box.querySelector('#part-title')?.value.trim() || '',
          category_id: Number(box.querySelector('#part-category')?.value),
          manufacturer_id: Number(box.querySelector('#part-manufacturer')?.value),
          price: box.querySelector('#part-price')?.value.trim() || '',
          description: box.querySelector('#part-description')?.value.trim() || '',
          specs: specsCheck.parsed,
        };

        if (submitBtn) submitBtn.disabled = true;
        try {
          if (isEdit) {
            await api.updatePart(existingPart.id, payload);
            showToast(`PART #${existingPart.id} UPDATED`, 'success');
          } else {
            await api.createPart(payload);
            showToast(`PART "${payload.title}" CREATED`, 'success');
          }
          closeModal();
          if (typeof onSaved === 'function') onSaved();
        } catch (err) {
          if (errEl) {
            errEl.innerHTML = renderModalErrorHtml(err);
            errEl.style.display = 'block';
          }
          showToast(formatAdminError(err), 'error');
        } finally {
          if (submitBtn) submitBtn.disabled = false;
        }
      });
    },
    { wide: true }
  );
}

/* =========================================================
 * CATEGORIES CRUD
 * ========================================================= */
async function renderCategoriesCrudTab(bodyEl) {
  bodyEl.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <span class="panel-title">CATEGORIES REGISTRY</span>
        <button type="button" class="btn btn-primary btn-sm" id="admin-new-cat-btn">[+ NEW CATEGORY]</button>
      </div>
      <div class="panel-body">
        <div id="admin-cat-alert" class="error-box" style="display:none;"></div>
        <div id="admin-cat-table-wrap" class="loading-state">LOADING CATEGORIES</div>
      </div>
    </div>
  `;

  const alertBox = bodyEl.querySelector('#admin-cat-alert');
  const showAlert = (msg) => {
    if (alertBox) {
      alertBox.textContent = msg;
      alertBox.style.display = 'block';
    }
    showToast(msg, 'error');
  };

  bodyEl.querySelector('#admin-new-cat-btn')?.addEventListener('click', () => {
    openCategoryFormModal(null, () => renderCategoriesCrudTab(bodyEl));
  });

  const tableWrap = bodyEl.querySelector('#admin-cat-table-wrap');

  try {
    const categories = await api.getCategories();
    const list = Array.isArray(categories) ? categories : [];
    setCatalogMeta(list, state.manufacturers || []);

    tableWrap.className = '';
    if (list.length === 0) {
      tableWrap.innerHTML = '<div class="empty-state">NO CATEGORIES DEFINED</div>';
      return;
    }

    const rows = list
      .map(
        (cat) => `
          <tr>
            <td class="mono text-muted">#${escapeHtml(String(cat.id))}</td>
            <td style="font-weight:700;color:var(--text);">${escapeHtml(cat.name)}</td>
            <td class="text-secondary">${escapeHtml(cat.description || '--')}</td>
            <td style="text-align:right;white-space:nowrap;">
              <div class="btn-group">
                <button type="button" class="btn btn-sm" data-cat-edit="${escapeHtml(String(cat.id))}">[EDIT]</button>
                <button type="button" class="btn btn-sm btn-danger" data-cat-delete="${escapeHtml(String(cat.id))}">[DELETE]</button>
              </div>
            </td>
          </tr>
        `
      )
      .join('');

    tableWrap.innerHTML = `
      <div class="text-muted mono mb-sm" style="font-size:11px;">TOTAL: ${escapeHtml(String(list.length))} CATEGORY(IES)</div>
      <div class="table-wrap">
        <table class="term-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>NAME</th>
              <th>DESCRIPTION</th>
              <th style="text-align:right;">ACTIONS</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;

    const catMap = new Map(list.map((c) => [c.id, c]));

    tableWrap.querySelectorAll('[data-cat-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-cat-edit'));
        const cat = catMap.get(id);
        if (cat) openCategoryFormModal(cat, () => renderCategoriesCrudTab(bodyEl));
      });
    });

    tableWrap.querySelectorAll('[data-cat-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.getAttribute('data-cat-delete'));
        const cat = catMap.get(id);
        const name = cat?.name || `#${id}`;
        if (!window.confirm(`DELETE CATEGORY "${name}" (#${id})?`)) return;

        btn.disabled = true;
        try {
          await api.deleteCategory(id);
          await refreshCatalogMeta();
          showToast(`CATEGORY "${name}" DELETED`, 'success');
          renderCategoriesCrudTab(bodyEl);
        } catch (err) {
          btn.disabled = false;
          showAlert(formatAdminError(err, 'FAILED TO DELETE CATEGORY'));
        }
      });
    });
  } catch (err) {
    tableWrap.className = '';
    tableWrap.innerHTML = `<div class="error-box">${escapeHtml(formatAdminError(err, 'FAILED TO LOAD CATEGORIES'))}</div>`;
  }
}

function openCategoryFormModal(existingCat, onSaved) {
  const isEdit = Boolean(existingCat);

  const html = `
    <form id="admin-cat-form">
      <div id="cat-form-error" class="error-box" style="display:none;"></div>

      <div class="form-grid">
        <div class="form-field full-width">
          <label for="cat-name">NAME *</label>
          <input
            type="text"
            id="cat-name"
            class="input"
            required
            value="${escapeHtml(existingCat?.name || '')}"
            placeholder="e.g. Case Fans"
          />
        </div>
        <div class="form-field full-width">
          <label for="cat-description">DESCRIPTION</label>
          <textarea id="cat-description" class="textarea" rows="3" placeholder="Category notes...">${escapeHtml(existingCat?.description || '')}</textarea>
        </div>
      </div>

      <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
        <span class="text-muted mono" style="font-size:11px;">
          ${isEdit ? `PUT /api/v1/categories/${existingCat.id}/` : 'POST /api/v1/categories/'}
        </span>
        <div class="btn-group">
          <button type="button" class="btn btn-ghost" id="cat-form-cancel">[CANCEL]</button>
          <button type="submit" class="btn btn-primary" id="cat-form-submit">
            ${isEdit ? '[UPDATE CATEGORY]' : '[CREATE CATEGORY]'}
          </button>
        </div>
      </div>
    </form>
  `;

  openModal(
    isEdit ? `ADMIN // EDIT CATEGORY #${existingCat.id}` : 'ADMIN // CREATE CATEGORY',
    html,
    (box) => {
      const errEl = box.querySelector('#cat-form-error');
      const submitBtn = box.querySelector('#cat-form-submit');

      box.querySelector('#cat-form-cancel')?.addEventListener('click', () => closeModal());

      box.querySelector('#admin-cat-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (errEl) {
          errEl.style.display = 'none';
          errEl.innerHTML = '';
        }

        const payload = {
          name: box.querySelector('#cat-name')?.value.trim() || '',
          description: box.querySelector('#cat-description')?.value.trim() || '',
        };

        if (submitBtn) submitBtn.disabled = true;
        try {
          if (isEdit) {
            await api.updateCategory(existingCat.id, payload);
            showToast(`CATEGORY "${payload.name}" UPDATED`, 'success');
          } else {
            await api.createCategory(payload);
            showToast(`CATEGORY "${payload.name}" CREATED`, 'success');
          }
          await refreshCatalogMeta();
          closeModal();
          if (typeof onSaved === 'function') onSaved();
        } catch (err) {
          if (errEl) {
            errEl.innerHTML = renderModalErrorHtml(err);
            errEl.style.display = 'block';
          }
          showToast(formatAdminError(err), 'error');
        } finally {
          if (submitBtn) submitBtn.disabled = false;
        }
      });
    }
  );
}

/* =========================================================
 * MANUFACTURERS CRUD
 * ========================================================= */
async function renderManufacturersCrudTab(bodyEl) {
  bodyEl.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <span class="panel-title">MANUFACTURERS REGISTRY</span>
        <button type="button" class="btn btn-primary btn-sm" id="admin-new-mfg-btn">[+ NEW MANUFACTURER]</button>
      </div>
      <div class="panel-body">
        <div id="admin-mfg-alert" class="error-box" style="display:none;"></div>
        <div id="admin-mfg-table-wrap" class="loading-state">LOADING MANUFACTURERS</div>
      </div>
    </div>
  `;

  const alertBox = bodyEl.querySelector('#admin-mfg-alert');
  const showAlert = (msg) => {
    if (alertBox) {
      alertBox.textContent = msg;
      alertBox.style.display = 'block';
    }
    showToast(msg, 'error');
  };

  bodyEl.querySelector('#admin-new-mfg-btn')?.addEventListener('click', () => {
    openManufacturerFormModal(null, () => renderManufacturersCrudTab(bodyEl));
  });

  const tableWrap = bodyEl.querySelector('#admin-mfg-table-wrap');

  try {
    const manufacturers = await api.getManufacturers();
    const list = Array.isArray(manufacturers) ? manufacturers : [];
    setCatalogMeta(state.categories || [], list);

    tableWrap.className = '';
    if (list.length === 0) {
      tableWrap.innerHTML = '<div class="empty-state">NO MANUFACTURERS DEFINED</div>';
      return;
    }

    const rows = list
      .map((m) => {
        const safeUrl = m.website && /^https?:\/\//i.test(m.website) ? m.website : '';
        const siteCell = safeUrl
          ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(m.website)}</a>`
          : escapeHtml(m.website || '--');

        return `
          <tr>
            <td class="mono text-muted">#${escapeHtml(String(m.id))}</td>
            <td style="font-weight:700;color:var(--text);">${escapeHtml(m.name)}</td>
            <td>${escapeHtml(m.country || '--')}</td>
            <td>${siteCell}</td>
            <td class="text-secondary">${escapeHtml(m.description || '--')}</td>
            <td style="text-align:right;white-space:nowrap;">
              <div class="btn-group">
                <button type="button" class="btn btn-sm" data-mfg-edit="${escapeHtml(String(m.id))}">[EDIT]</button>
                <button type="button" class="btn btn-sm btn-danger" data-mfg-delete="${escapeHtml(String(m.id))}">[DELETE]</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    tableWrap.innerHTML = `
      <div class="text-muted mono mb-sm" style="font-size:11px;">TOTAL: ${escapeHtml(String(list.length))} MANUFACTURER(S)</div>
      <div class="table-wrap">
        <table class="term-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>NAME</th>
              <th>COUNTRY</th>
              <th>WEBSITE</th>
              <th>DESCRIPTION</th>
              <th style="text-align:right;">ACTIONS</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;

    const mfgMap = new Map(list.map((m) => [m.id, m]));

    tableWrap.querySelectorAll('[data-mfg-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-mfg-edit'));
        const mfg = mfgMap.get(id);
        if (mfg) openManufacturerFormModal(mfg, () => renderManufacturersCrudTab(bodyEl));
      });
    });

    tableWrap.querySelectorAll('[data-mfg-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.getAttribute('data-mfg-delete'));
        const mfg = mfgMap.get(id);
        const name = mfg?.name || `#${id}`;
        if (!window.confirm(`DELETE MANUFACTURER "${name}" (#${id})?`)) return;

        btn.disabled = true;
        try {
          await api.deleteManufacturer(id);
          await refreshCatalogMeta();
          showToast(`MANUFACTURER "${name}" DELETED`, 'success');
          renderManufacturersCrudTab(bodyEl);
        } catch (err) {
          btn.disabled = false;
          showAlert(formatAdminError(err, 'FAILED TO DELETE MANUFACTURER'));
        }
      });
    });
  } catch (err) {
    tableWrap.className = '';
    tableWrap.innerHTML = `<div class="error-box">${escapeHtml(formatAdminError(err, 'FAILED TO LOAD MANUFACTURERS'))}</div>`;
  }
}

function openManufacturerFormModal(existingMfg, onSaved) {
  const isEdit = Boolean(existingMfg);

  const html = `
    <form id="admin-mfg-form">
      <div id="mfg-form-error" class="error-box" style="display:none;"></div>

      <div class="form-grid">
        <div class="form-field">
          <label for="mfg-name">NAME *</label>
          <input
            type="text"
            id="mfg-name"
            class="input"
            required
            value="${escapeHtml(existingMfg?.name || '')}"
            placeholder="e.g. Seasonic"
          />
        </div>
        <div class="form-field">
          <label for="mfg-country">COUNTRY</label>
          <input
            type="text"
            id="mfg-country"
            class="input"
            value="${escapeHtml(existingMfg?.country || '')}"
            placeholder="e.g. Taiwan"
          />
        </div>
        <div class="form-field full-width">
          <label for="mfg-website">WEBSITE URL</label>
          <input
            type="url"
            id="mfg-website"
            class="input"
            value="${escapeHtml(existingMfg?.website || '')}"
            placeholder="https://example.com"
          />
        </div>
        <div class="form-field full-width">
          <label for="mfg-description">DESCRIPTION</label>
          <textarea id="mfg-description" class="textarea" rows="3" placeholder="Manufacturer notes...">${escapeHtml(existingMfg?.description || '')}</textarea>
        </div>
      </div>

      <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
        <span class="text-muted mono" style="font-size:11px;">
          ${isEdit ? `PUT /api/v1/manufacturers/${existingMfg.id}/` : 'POST /api/v1/manufacturers/'}
        </span>
        <div class="btn-group">
          <button type="button" class="btn btn-ghost" id="mfg-form-cancel">[CANCEL]</button>
          <button type="submit" class="btn btn-primary" id="mfg-form-submit">
            ${isEdit ? '[UPDATE MANUFACTURER]' : '[CREATE MANUFACTURER]'}
          </button>
        </div>
      </div>
    </form>
  `;

  openModal(
    isEdit ? `ADMIN // EDIT MANUFACTURER #${existingMfg.id}` : 'ADMIN // CREATE MANUFACTURER',
    html,
    (box) => {
      const errEl = box.querySelector('#mfg-form-error');
      const submitBtn = box.querySelector('#mfg-form-submit');

      box.querySelector('#mfg-form-cancel')?.addEventListener('click', () => closeModal());

      box.querySelector('#admin-mfg-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (errEl) {
          errEl.style.display = 'none';
          errEl.innerHTML = '';
        }

        const payload = {
          name: box.querySelector('#mfg-name')?.value.trim() || '',
          country: box.querySelector('#mfg-country')?.value.trim() || '',
          website: box.querySelector('#mfg-website')?.value.trim() || '',
          description: box.querySelector('#mfg-description')?.value.trim() || '',
        };

        if (submitBtn) submitBtn.disabled = true;
        try {
          if (isEdit) {
            await api.updateManufacturer(existingMfg.id, payload);
            showToast(`MANUFACTURER "${payload.name}" UPDATED`, 'success');
          } else {
            await api.createManufacturer(payload);
            showToast(`MANUFACTURER "${payload.name}" CREATED`, 'success');
          }
          await refreshCatalogMeta();
          closeModal();
          if (typeof onSaved === 'function') onSaved();
        } catch (err) {
          if (errEl) {
            errEl.innerHTML = renderModalErrorHtml(err);
            errEl.style.display = 'block';
          }
          showToast(formatAdminError(err), 'error');
        } finally {
          if (submitBtn) submitBtn.disabled = false;
        }
      });
    }
  );
}
