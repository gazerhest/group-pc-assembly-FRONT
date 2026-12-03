/**
 * Керування каталогом (комплектуючі, категорії та виробники)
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

function formatAdminError(err, fallback = 'Не вдалося виконати операцію.') {
  if (err?.status === 401) {
    return 'Потрібна авторизація (401). Увійдіть в акаунт адміністратора.';
  }
  if (err?.status === 403) {
    return 'Доступ заборонено (403). Для редагування потрібні права адміністратора (is_staff=True).';
  }
  if (err?.status === 409) {
    return `Конфлікт даних (409): ${formatApiError(err)}`;
  }
  return formatApiError(err) || fallback;
}

function renderModalErrorHtml(err) {
  const details = err?.details || err?.raw?.details;
  const lines = [];

  if (details && typeof details === 'object' && !Array.isArray(details)) {
    for (const [field, val] of Object.entries(details)) {
      const label = field.replace(/_/g, ' ');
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
    return `<div style="font-weight:600;margin-bottom:4px;">${escapeHtml(formatAdminError(err))}</div>${lines.join('')}`;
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
    return { valid: false, error: 'Поле характеристик JSON не може бути порожнім.' };
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (e) {
    return { valid: false, error: `Некоректний JSON: ${e.message}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, error: 'Характеристики мають бути JSON-об’єктом ({ ... }).' };
  }
  const keys = Object.keys(parsed);
  if (keys.length === 0) {
    return { valid: false, error: 'JSON-об’єкт має містити щонайменше одне поле.' };
  }
  if ('tdp_watts' in parsed && (typeof parsed.tdp_watts !== 'number' || parsed.tdp_watts < 0)) {
    return { valid: false, error: 'Поле tdp_watts має бути невід’ємним числом.' };
  }
  if (
    'power_watts' in parsed &&
    (typeof parsed.power_watts !== 'number' || parsed.power_watts < 0)
  ) {
    return { valid: false, error: 'Поле power_watts має бути невід’ємним числом.' };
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
    notes: 'Основні характеристики',
    tdp_watts: 0,
  };
}

export async function renderAdminView(container) {
  const authed = isAuthenticated();
  const username = state.auth?.user?.username || '';

  container.innerHTML = `
    <section class="admin-view">
      <div class="section-header">
        <div>
          <h1 class="section-title">Керування каталогом</h1>
          <div class="section-subtitle">Додавання, редагування та видалення комплектуючих, категорій і виробників.</div>
        </div>
        ${
          authed
            ? `<span class="badge badge-green">${escapeHtml(username)}</span>`
            : `<button type="button" class="btn btn-primary" id="admin-login-btn">Увійти</button>`
        }
      </div>

      <div class="panel mb-md">
        <div class="panel-body flex-between" style="padding:10px 14px;">
          <div class="text-secondary" style="font-size:13px;">
            Для створення, редагування або видалення записів потрібні права адміністратора (<code>is_staff=True</code>).
            ${
              authed
                ? `Ви увійшли як <strong>${escapeHtml(username)}</strong> — якщо акаунт не має прав адміністратора, сервер поверне помилку 403.`
                : 'Зараз доступний лише перегляд. Увійдіть в акаунт адміністратора, щоб вносити зміни.'
            }
          </div>
        </div>
      </div>

      <div class="tab-strip" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected="${activeTab === 'parts'}"
          class="tab-btn ${activeTab === 'parts' ? 'active' : ''}"
          data-admin-tab="parts"
        >
          Комплектуючі
        </button>
        <button
          type="button"
          role="tab"
          aria-selected="${activeTab === 'categories'}"
          class="tab-btn ${activeTab === 'categories' ? 'active' : ''}"
          data-admin-tab="categories"
        >
          Категорії
        </button>
        <button
          type="button"
          role="tab"
          aria-selected="${activeTab === 'manufacturers'}"
          class="tab-btn ${activeTab === 'manufacturers' ? 'active' : ''}"
          data-admin-tab="manufacturers"
        >
          Виробники
        </button>
      </div>

      <div id="admin-tab-body">
        <div class="loading-state">Завантаження даних...</div>
      </div>
    </section>
  `;

  container.querySelector('#admin-login-btn')?.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('rigos:open-auth', { detail: { tab: 'login' } }));
  });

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
      // Обробиться в межах активної вкладки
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
 * КОМПЛЕКТУЮЧІ
 * ========================================================= */
async function renderPartsCrudTab(bodyEl) {
  bodyEl.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <span class="panel-title">Комплектуючі</span>
        <button type="button" class="btn btn-primary btn-sm" id="admin-new-part-btn">+ Додати</button>
      </div>
      <div class="panel-body">
        <form id="admin-parts-search-form" class="filter-bar">
          <input
            type="search"
            id="admin-parts-search"
            class="input"
            placeholder="Пошук за назвою..."
            value="${escapeHtml(partsSearch)}"
          />
          <button type="submit" class="btn btn-sm">Знайти</button>
          ${partsSearch ? '<button type="button" class="btn btn-ghost btn-sm" id="admin-parts-clear">Скинути</button>' : ''}
        </form>

        <div id="admin-parts-alert" class="error-box" style="display:none;"></div>
        <div id="admin-parts-table-wrap" class="loading-state">Завантаження комплектуючих...</div>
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
      tableWrap.innerHTML = '<div class="empty-state">За вашим запитом комплектуючих не знайдено.</div>';
      if (paginationEl) paginationEl.innerHTML = '';
      return;
    }

    const rows = parts
      .map((p) => {
        const catName = p.category?.name || p.category || '—';
        const mfgName = p.manufacturer?.name || p.manufacturer || '—';
        return `
          <tr>
            <td class="mono text-muted">#${escapeHtml(String(p.id))}</td>
            <td style="font-weight:600;color:var(--text);">${escapeHtml(p.title)}</td>
            <td><span class="badge">${escapeHtml(catName)}</span></td>
            <td>${escapeHtml(mfgName)}</td>
            <td style="text-align:right;white-space:nowrap;">${formatPrice(p.price, p.price_uah)}</td>
            <td class="mono" style="text-align:right;">${escapeHtml(String(p.rating ?? '0.00'))}</td>
            <td style="text-align:right;white-space:nowrap;">
              <div class="btn-group">
                <button type="button" class="btn btn-sm" data-part-edit="${escapeHtml(String(p.id))}">Редагувати</button>
                <button type="button" class="btn btn-sm btn-danger" data-part-delete="${escapeHtml(String(p.id))}">Видалити</button>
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
              <th>Назва</th>
              <th>Категорія</th>
              <th>Виробник</th>
              <th style="text-align:right;">Ціна</th>
              <th style="text-align:right;">Рейтинг</th>
              <th style="text-align:right;">Дії</th>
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
        if (!window.confirm(`Видалити комплектуюче «${title}»?`)) return;

        btn.disabled = true;
        try {
          await api.deletePart(id);
          showToast(`Комплектуюче «${title}» видалено`, 'success');
          renderPartsCrudTab(bodyEl);
        } catch (err) {
          btn.disabled = false;
          showAlert(formatAdminError(err, 'Не вдалося видалити комплектуюче.'));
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
    tableWrap.innerHTML = `<div class="error-box">${escapeHtml(formatAdminError(err, 'Не вдалося завантажити комплектуючі.'))}</div>`;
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
          <label for="part-title">Назва *</label>
          <input
            type="text"
            id="part-title"
            class="input"
            required
            value="${escapeHtml(existingPart?.title || '')}"
            placeholder="Наприклад: AMD Ryzen 7 9800X3D"
          />
        </div>

        <div class="form-field">
          <label for="part-category">Категорія *</label>
          <select id="part-category" class="select" required>
            ${catOptions || '<option value="">Немає категорій</option>'}
          </select>
        </div>

        <div class="form-field">
          <label for="part-manufacturer">Виробник *</label>
          <select id="part-manufacturer" class="select" required>
            ${mfgOptions || '<option value="">Немає виробників</option>'}
          </select>
        </div>

        <div class="form-field">
          <label for="part-price">Ціна (USD) *</label>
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
          <label for="part-description">Опис</label>
          <textarea
            id="part-description"
            class="textarea"
            rows="2"
            style="min-height:60px;"
            placeholder="Короткий опис комплектуючого..."
          >${escapeHtml(existingPart?.description || '')}</textarea>
        </div>

        <div class="form-field full-width">
          <div class="flex-between">
            <label for="part-specs">Характеристики (JSON) *</label>
            <button type="button" class="btn btn-ghost btn-sm" id="part-insert-template">
              Вставити шаблон
            </button>
          </div>
          <textarea
            id="part-specs"
            class="textarea mono"
            rows="11"
            spellcheck="false"
            required
          >${escapeHtml(initialSpecs)}</textarea>
          <div id="part-specs-status" class="form-hint"></div>
        </div>
      </div>

      <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
        <span></span>
        <div class="btn-group">
          <button type="button" class="btn btn-ghost" id="part-form-cancel">Скасувати</button>
          <button type="submit" class="btn btn-primary" id="part-form-submit">
            ${isEdit ? 'Зберегти' : 'Створити'}
          </button>
        </div>
      </div>
    </form>
  `;

  openModal(
    isEdit ? `Редагувати комплектуюче #${existingPart.id}` : 'Нове комплектуюче',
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
          specsStatus.className = 'form-hint text-green';
          specsStatus.textContent = `✓ Коректний JSON (полів: ${check.keyCount})`;
        } else {
          specsStatus.className = 'form-hint text-red';
          specsStatus.textContent = `✗ ${check.error}`;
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
          showToast(`Вставлено шаблон для категорії «${cat?.name || 'за замовчуванням'}»`, 'info');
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
            showToast(`Комплектуюче #${existingPart.id} оновлено`, 'success');
          } else {
            await api.createPart(payload);
            showToast(`Комплектуюче «${payload.title}» створено`, 'success');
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
 * КАТЕГОРІЇ
 * ========================================================= */
async function renderCategoriesCrudTab(bodyEl) {
  bodyEl.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <span class="panel-title">Категорії</span>
        <button type="button" class="btn btn-primary btn-sm" id="admin-new-cat-btn">+ Додати</button>
      </div>
      <div class="panel-body">
        <div id="admin-cat-alert" class="error-box" style="display:none;"></div>
        <div id="admin-cat-table-wrap" class="loading-state">Завантаження категорій...</div>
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
      tableWrap.innerHTML = '<div class="empty-state">Категорій ще немає.</div>';
      return;
    }

    const rows = list
      .map(
        (cat) => `
          <tr>
            <td class="mono text-muted">#${escapeHtml(String(cat.id))}</td>
            <td style="font-weight:600;color:var(--text);">${escapeHtml(cat.name)}</td>
            <td class="text-secondary">${escapeHtml(cat.description || '—')}</td>
            <td style="text-align:right;white-space:nowrap;">
              <div class="btn-group">
                <button type="button" class="btn btn-sm" data-cat-edit="${escapeHtml(String(cat.id))}">Редагувати</button>
                <button type="button" class="btn btn-sm btn-danger" data-cat-delete="${escapeHtml(String(cat.id))}">Видалити</button>
              </div>
            </td>
          </tr>
        `
      )
      .join('');

    tableWrap.innerHTML = `
      <div class="text-muted mb-sm" style="font-size:12px;">Усього категорій: ${escapeHtml(String(list.length))}</div>
      <div class="table-wrap">
        <table class="term-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Назва</th>
              <th>Опис</th>
              <th style="text-align:right;">Дії</th>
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
        if (!window.confirm(`Видалити категорію «${name}»?`)) return;

        btn.disabled = true;
        try {
          await api.deleteCategory(id);
          await refreshCatalogMeta();
          showToast(`Категорію «${name}» видалено`, 'success');
          renderCategoriesCrudTab(bodyEl);
        } catch (err) {
          btn.disabled = false;
          showAlert(formatAdminError(err, 'Не вдалося видалити категорію.'));
        }
      });
    });
  } catch (err) {
    tableWrap.className = '';
    tableWrap.innerHTML = `<div class="error-box">${escapeHtml(formatAdminError(err, 'Не вдалося завантажити категорії.'))}</div>`;
  }
}

function openCategoryFormModal(existingCat, onSaved) {
  const isEdit = Boolean(existingCat);

  const html = `
    <form id="admin-cat-form">
      <div id="cat-form-error" class="error-box" style="display:none;"></div>

      <div class="form-grid">
        <div class="form-field full-width">
          <label for="cat-name">Назва *</label>
          <input
            type="text"
            id="cat-name"
            class="input"
            required
            value="${escapeHtml(existingCat?.name || '')}"
            placeholder="Наприклад: Вентилятори"
          />
        </div>
        <div class="form-field full-width">
          <label for="cat-description">Опис</label>
          <textarea id="cat-description" class="textarea" rows="3" placeholder="Опис категорії...">${escapeHtml(existingCat?.description || '')}</textarea>
        </div>
      </div>

      <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
        <span></span>
        <div class="btn-group">
          <button type="button" class="btn btn-ghost" id="cat-form-cancel">Скасувати</button>
          <button type="submit" class="btn btn-primary" id="cat-form-submit">
            ${isEdit ? 'Зберегти' : 'Створити'}
          </button>
        </div>
      </div>
    </form>
  `;

  openModal(
    isEdit ? `Редагувати категорію #${existingCat.id}` : 'Нова категорія',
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
            showToast(`Категорію «${payload.name}» оновлено`, 'success');
          } else {
            await api.createCategory(payload);
            showToast(`Категорію «${payload.name}» створено`, 'success');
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
 * ВИРОБНИКИ
 * ========================================================= */
async function renderManufacturersCrudTab(bodyEl) {
  bodyEl.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <span class="panel-title">Виробники</span>
        <button type="button" class="btn btn-primary btn-sm" id="admin-new-mfg-btn">+ Додати</button>
      </div>
      <div class="panel-body">
        <div id="admin-mfg-alert" class="error-box" style="display:none;"></div>
        <div id="admin-mfg-table-wrap" class="loading-state">Завантаження виробників...</div>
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
      tableWrap.innerHTML = '<div class="empty-state">Виробників ще немає.</div>';
      return;
    }

    const rows = list
      .map((m) => {
        const safeUrl = m.website && /^https?:\/\//i.test(m.website) ? m.website : '';
        const siteCell = safeUrl
          ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(m.website)}</a>`
          : escapeHtml(m.website || '—');

        return `
          <tr>
            <td class="mono text-muted">#${escapeHtml(String(m.id))}</td>
            <td style="font-weight:600;color:var(--text);">${escapeHtml(m.name)}</td>
            <td>${escapeHtml(m.country || '—')}</td>
            <td>${siteCell}</td>
            <td class="text-secondary">${escapeHtml(m.description || '—')}</td>
            <td style="text-align:right;white-space:nowrap;">
              <div class="btn-group">
                <button type="button" class="btn btn-sm" data-mfg-edit="${escapeHtml(String(m.id))}">Редагувати</button>
                <button type="button" class="btn btn-sm btn-danger" data-mfg-delete="${escapeHtml(String(m.id))}">Видалити</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    tableWrap.innerHTML = `
      <div class="text-muted mb-sm" style="font-size:12px;">Усього виробників: ${escapeHtml(String(list.length))}</div>
      <div class="table-wrap">
        <table class="term-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Назва</th>
              <th>Країна</th>
              <th>Вебсайт</th>
              <th>Опис</th>
              <th style="text-align:right;">Дії</th>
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
        if (!window.confirm(`Видалити виробника «${name}»?`)) return;

        btn.disabled = true;
        try {
          await api.deleteManufacturer(id);
          await refreshCatalogMeta();
          showToast(`Виробника «${name}» видалено`, 'success');
          renderManufacturersCrudTab(bodyEl);
        } catch (err) {
          btn.disabled = false;
          showAlert(formatAdminError(err, 'Не вдалося видалити виробника.'));
        }
      });
    });
  } catch (err) {
    tableWrap.className = '';
    tableWrap.innerHTML = `<div class="error-box">${escapeHtml(formatAdminError(err, 'Не вдалося завантажити виробників.'))}</div>`;
  }
}

function openManufacturerFormModal(existingMfg, onSaved) {
  const isEdit = Boolean(existingMfg);

  const html = `
    <form id="admin-mfg-form">
      <div id="mfg-form-error" class="error-box" style="display:none;"></div>

      <div class="form-grid">
        <div class="form-field">
          <label for="mfg-name">Назва *</label>
          <input
            type="text"
            id="mfg-name"
            class="input"
            required
            value="${escapeHtml(existingMfg?.name || '')}"
            placeholder="Наприклад: Seasonic"
          />
        </div>
        <div class="form-field">
          <label for="mfg-country">Країна</label>
          <input
            type="text"
            id="mfg-country"
            class="input"
            value="${escapeHtml(existingMfg?.country || '')}"
            placeholder="Наприклад: Тайвань"
          />
        </div>
        <div class="form-field full-width">
          <label for="mfg-website">Вебсайт</label>
          <input
            type="url"
            id="mfg-website"
            class="input"
            value="${escapeHtml(existingMfg?.website || '')}"
            placeholder="https://example.com"
          />
        </div>
        <div class="form-field full-width">
          <label for="mfg-description">Опис</label>
          <textarea id="mfg-description" class="textarea" rows="3" placeholder="Короткий опис виробника...">${escapeHtml(existingMfg?.description || '')}</textarea>
        </div>
      </div>

      <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
        <span></span>
        <div class="btn-group">
          <button type="button" class="btn btn-ghost" id="mfg-form-cancel">Скасувати</button>
          <button type="submit" class="btn btn-primary" id="mfg-form-submit">
            ${isEdit ? 'Зберегти' : 'Створити'}
          </button>
        </div>
      </div>
    </form>
  `;

  openModal(
    isEdit ? `Редагувати виробника #${existingMfg.id}` : 'Новий виробник',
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
            showToast(`Виробника «${payload.name}» оновлено`, 'success');
          } else {
            await api.createManufacturer(payload);
            showToast(`Виробника «${payload.name}» створено`, 'success');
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
