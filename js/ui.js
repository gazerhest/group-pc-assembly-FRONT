/**
 * PC Assembly — Shared UI Primitives, Formatters, Modals, Toasts & Exporters
 */

import { state } from './state.js';

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

export function formatNumber(value, decimals = 2) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  const fixed = decimals >= 0 ? num.toFixed(decimals) : String(num);
  const [intPart, decPart] = fixed.split('.');
  const spacedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return decPart !== undefined ? `${spacedInt}.${decPart}` : spacedInt;
}

export function formatPrice(usd, uah = null, mode = state.currency) {
  const usdNum = Number(usd);
  if (!Number.isFinite(usdNum)) {
    return '<span class="price-wrap"><span class="price-usd">—</span></span>';
  }

  let uahNum = null;
  if (uah !== null && uah !== undefined && uah !== '') {
    const parsedUah = Number(uah);
    if (Number.isFinite(parsedUah)) uahNum = parsedUah;
  } else if (Number.isFinite(state.nbuRate) && state.nbuRate > 0) {
    uahNum = usdNum * state.nbuRate;
  }

  const effectiveMode = (mode || 'BOTH').toUpperCase();
  const usdHtml = `<span class="price-usd">$${formatNumber(usdNum, 2)}</span>`;
  const uahFormatted = uahNum !== null ? `${formatNumber(Math.round(uahNum), 0)} ₴` : '';

  if (effectiveMode === 'USD') {
    return `<span class="price-wrap">${usdHtml}</span>`;
  }
  if (effectiveMode === 'UAH') {
    if (uahFormatted) {
      return `<span class="price-wrap"><span class="price-uah price-primary">${uahFormatted}</span></span>`;
    }
    return `<span class="price-wrap">${usdHtml}</span>`;
  }

  const uahHtml = uahFormatted ? `<span class="price-uah">${uahFormatted}</span>` : '';
  return `<span class="price-wrap">${usdHtml}${uahHtml ? ` ${uahHtml}` : ''}</span>`;
}

export function showToast(message, type = 'info') {
  const root = document.getElementById('toast-root');
  if (!root) return;

  const typeAlias = {
    ok: 'success',
    success: 'success',
    warn: 'warning',
    warning: 'warning',
    err: 'error',
    error: 'error',
    danger: 'error',
    info: 'info',
  };
  const normType = typeAlias[String(type).toLowerCase()] || 'info';
  const iconMap = {
    success: '✓',
    warning: '⚠',
    error: '✕',
    info: 'ℹ',
  };

  const toast = document.createElement('div');
  toast.className = `toast toast-${normType}`;
  toast.setAttribute('role', normType === 'error' ? 'alert' : 'status');
  toast.innerHTML = `
    <span class="toast-icon" aria-hidden="true">${iconMap[normType]}</span>
    <span class="toast-msg">${escapeHtml(message)}</span>
    <button type="button" class="toast-close" aria-label="Закрити сповіщення">&times;</button>
  `;

  const removeToast = () => {
    if (!toast.isConnected) return;
    toast.classList.add('toast-leaving');
    setTimeout(() => toast.remove(), 180);
  };

  toast.querySelector('.toast-close')?.addEventListener('click', removeToast);
  root.appendChild(toast);

  const ttl = normType === 'error' ? 6000 : 4000;
  setTimeout(removeToast, ttl);
}

function flattenDetails(details, prefix = '') {
  const lines = [];
  if (details === null || details === undefined) return lines;
  if (typeof details === 'string' || typeof details === 'number' || typeof details === 'boolean') {
    lines.push(prefix ? `${prefix}: ${details}` : String(details));
    return lines;
  }
  if (Array.isArray(details)) {
    for (const item of details) {
      lines.push(...flattenDetails(item, prefix));
    }
    return lines;
  }
  if (typeof details === 'object') {
    for (const [key, val] of Object.entries(details)) {
      const nextPrefix =
        key === 'non_field_errors' || key === 'detail'
          ? prefix
          : prefix
            ? `${prefix}.${key}`
            : key;
      lines.push(...flattenDetails(val, nextPrefix));
    }
  }
  return lines;
}

export function formatApiError(err) {
  if (!err) return 'Виникла невідома помилка.';
  if (typeof err === 'string') return err;

  const baseMsg = err.message || 'Не вдалося виконати запит.';
  const detailLines = flattenDetails(err.details);
  if (detailLines.length === 0) {
    return baseMsg;
  }
  const uniqueDetails = [...new Set(detailLines.filter((l) => l && l !== baseMsg))];
  if (uniqueDetails.length === 0) return baseMsg;
  return `${baseMsg}\n${uniqueDetails.map((l) => `• ${l}`).join('\n')}`;
}

let activeEscHandler = null;

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (root) root.innerHTML = '';
  if (activeEscHandler) {
    document.removeEventListener('keydown', activeEscHandler);
    activeEscHandler = null;
  }
  document.body.classList.remove('modal-open');
}

export function openModal(title, bodyHtml, onMount = null, options = {}) {
  const root = document.getElementById('modal-root');
  if (!root) return null;

  closeModal();

  const isWide = Boolean(options?.wide);
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.innerHTML = `
    <div class="modal-box${isWide ? ' modal-wide' : ''}">
      <div class="modal-header">
        <h2 class="modal-title">${escapeHtml(title)}</h2>
        <button type="button" class="modal-close-btn" aria-label="Закрити вікно">&times;</button>
      </div>
      <div class="modal-body">${bodyHtml || ''}</div>
    </div>
  `;

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });

  overlay.querySelector('.modal-close-btn')?.addEventListener('click', closeModal);

  activeEscHandler = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal();
    }
  };
  document.addEventListener('keydown', activeEscHandler);
  document.body.classList.add('modal-open');

  root.appendChild(overlay);
  const box = overlay.querySelector('.modal-box');

  if (typeof onMount === 'function') {
    onMount(box, closeModal);
  }

  return { overlay, box, close: closeModal };
}

export function renderPagination(pageData, onPageChange) {
  const nav = document.createElement('div');
  nav.className = 'pagination';

  const page = Math.max(1, Number(pageData?.page) || 1);
  const totalPages = Math.max(0, Number(pageData?.total_pages) || 0);
  const totalItems = Math.max(0, Number(pageData?.total_items) || 0);

  if (totalPages <= 1) {
    nav.innerHTML = `<span class="pagination-meta">Всього: ${totalItems}</span>`;
    return nav;
  }

  const go = (targetPage) => {
    if (targetPage < 1 || targetPage > totalPages || targetPage === page) return;
    if (typeof onPageChange === 'function') onPageChange(targetPage);
  };

  const createBtn = (label, targetPage, { active = false, disabled = false, isPill = false } = {}) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn btn-sm ${active ? 'btn-primary' : 'btn-ghost'}${isPill ? ' pagination-pill' : ''}`;
    btn.textContent = label;
    btn.disabled = disabled;
    if (active) btn.setAttribute('aria-current', 'page');
    if (!disabled) {
      btn.addEventListener('click', () => go(targetPage));
    }
    return btn;
  };

  const controls = document.createElement('div');
  controls.className = 'pagination-controls';
  controls.appendChild(createBtn('← Назад', page - 1, { disabled: page <= 1 }));

  const windowPages = new Set([1, totalPages]);
  for (let p = Math.max(1, page - 1); p <= Math.min(totalPages, page + 1); p += 1) {
    windowPages.add(p);
  }
  const sorted = [...windowPages].sort((a, b) => a - b);

  let prev = 0;
  for (const p of sorted) {
    if (prev && p - prev > 1) {
      const dots = document.createElement('span');
      dots.className = 'pagination-ellipsis';
      dots.textContent = '…';
      controls.appendChild(dots);
    }
    controls.appendChild(createBtn(String(p), p, { active: p === page, isPill: true }));
    prev = p;
  }

  controls.appendChild(createBtn('Далі →', page + 1, { disabled: page >= totalPages }));

  const meta = document.createElement('span');
  meta.className = 'pagination-meta';
  meta.textContent = `Сторінка ${page} з ${totalPages} · Всього ${totalItems}`;

  nav.appendChild(controls);
  nav.appendChild(meta);
  return nav;
}

const SPEC_LABELS = {
  socket: 'Сокет',
  memory_type: 'Памʼять',
  tdp_watts: 'TDP',
  power_watts: 'Потужність',
  max_tdp_watts: 'Макс. TDP',
  vram_gb: 'Відеопамʼять',
  cores: 'Ядра',
  threads: 'Потоки',
  capacity_gb: 'Обсяг',
  speed_mhz: 'Частота',
  base_clock_ghz: 'Базова частота',
  boost_clock_ghz: 'Boost-частота',
  form_factor: 'Форм-фактор',
  chipset: 'Чипсет',
  memory_slots: 'Слоти RAM',
  m2_slots: 'Слоти M.2',
  supported_motherboards: 'Плати',
  supported_sockets: 'Сокети',
  interface: 'Інтерфейс',
  efficiency: 'Сертифікат',
  modular: 'Модульність',
  length_mm: 'Довжина',
  max_gpu_length_mm: 'Макс. GPU',
  height_mm: 'Висота',
  max_cooler_height_mm: 'Макс. кулер',
  read_speed_mbps: 'Читання',
  write_speed_mbps: 'Запис',
  type: 'Тип',
  cooler_type: 'Тип охолодження',
  fans: 'Вентилятори',
  rgb: 'RGB',
};

function humanizeSpecKey(key) {
  const k = String(key);
  if (SPEC_LABELS[k]) return SPEC_LABELS[k];
  return k
    .replace(/_/g, ' ')
    .replace(/\btdp\b/gi, 'TDP')
    .replace(/\bvram\b/gi, 'VRAM')
    .replace(/\bpsu\b/gi, 'PSU')
    .replace(/\bgpu\b/gi, 'GPU')
    .replace(/\bcpu\b/gi, 'CPU')
    .replace(/\bram\b/gi, 'RAM')
    .replace(/\bpcie\b/gi, 'PCIe')
    .replace(/\bnvme\b/gi, 'NVMe')
    .replace(/\bmm\b/gi, '(мм)')
    .replace(/\bgb\b/gi, '(ГБ)')
    .replace(/\bmhz\b/gi, '(МГц)')
    .replace(/\bghz\b/gi, '(ГГц)')
    .replace(/^\w/, (c) => c.toUpperCase());
}

function formatSpecValue(key, value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Так' : 'Ні';
  if (Array.isArray(value)) {
    if (key === 'memory_type' && value.length === 2) {
      return `${value[0]} (${value[1]} шт.)`;
    }
    return value.join(', ');
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  if (key === 'tdp_watts' || key === 'power_watts' || key === 'max_tdp_watts') {
    return `${value} Вт`;
  }
  if (key.endsWith('_mm')) {
    return `${value} мм`;
  }
  if (key.endsWith('_gb')) {
    return `${value} ГБ`;
  }
  if (key.endsWith('_mhz')) {
    return `${value} МГц`;
  }
  if (key.endsWith('_ghz')) {
    return `${value} ГГц`;
  }
  return String(value);
}

export function renderSpecsTable(specs) {
  if (!specs || typeof specs !== 'object' || Object.keys(specs).length === 0) {
    return '<div class="empty-state">Характеристики відсутні</div>';
  }

  const rows = Object.entries(specs)
    .map(
      ([k, v]) => `
        <div class="spec-cell">
          <span class="spec-key">${escapeHtml(humanizeSpecKey(k))}</span>
          <span class="spec-val">${escapeHtml(formatSpecValue(k, v))}</span>
        </div>
      `
    )
    .join('');

  return `<div class="spec-grid">${rows}</div>`;
}

const PRIORITY_SPEC_KEYS = [
  'socket',
  'memory_type',
  'tdp_watts',
  'power_watts',
  'max_tdp_watts',
  'vram_gb',
  'cores',
  'threads',
  'capacity_gb',
  'speed_mhz',
  'form_factor',
  'supported_motherboards',
  'supported_sockets',
  'interface',
  'efficiency',
  'length_mm',
  'max_gpu_length_mm',
  'height_mm',
  'max_cooler_height_mm',
];

export function renderSpecBadges(specs, maxCount = 4) {
  if (!specs || typeof specs !== 'object') return '';
  const entries = Object.entries(specs).filter(
    ([, v]) => v !== null && v !== undefined && v !== ''
  );
  if (entries.length === 0) return '';

  entries.sort(([a], [b]) => {
    const ia = PRIORITY_SPEC_KEYS.indexOf(a);
    const ib = PRIORITY_SPEC_KEYS.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });

  const picked = entries.slice(0, maxCount);
  const chips = picked
    .map(([k, v]) => {
      let shortVal = formatSpecValue(k, v);
      if (Array.isArray(v) && k === 'memory_type' && v.length === 2) {
        shortVal = `${v[0]} ×${v[1]}`;
      } else if (Array.isArray(v) && v.length > 3) {
        shortVal = `${v.slice(0, 2).join('/')} +${v.length - 2}`;
      }
      const label = humanizeSpecKey(k);
      return `<span class="spec-chip"><span class="spec-chip-k">${escapeHtml(label)}:</span> ${escapeHtml(shortVal)}</span>`;
    })
    .join('');

  return `<div class="spec-chips">${chips}</div>`;
}

export function renderRatingBar(rating) {
  const num = Number(rating);
  if (!Number.isFinite(num) || num <= 0) {
    return '<span class="rating-bar rating-none"><span class="rating-empty-text">Немає оцінок</span></span>';
  }
  const clamped = Math.max(0, Math.min(5, num));
  return `<span class="rating-bar" title="Оцінка ${clamped.toFixed(2)} з 5"><span class="rating-star" aria-hidden="true">★</span><span class="rating-val">${clamped.toFixed(1)}</span></span>`;
}

function triggerFileDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizeFilename(name) {
  return (
    String(name || 'pc-assembly-build')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'pc-assembly-build'
  );
}

export function exportBuildTxt(build) {
  if (!build) return '';
  const items = Array.isArray(build.items) ? build.items : [];
  const lines = [
    '========================================================================',
    '  PC Assembly — Конфігурація ПК',
    '========================================================================',
    `  Назва        : ${build.title || 'Без назви'}`,
    `  ID збірки    : ${build.id ?? 'Чернетка'}`,
    `  Автор        : ${build.author || 'Користувач'}`,
    `  Видимість    : ${build.is_public === false ? 'Приватна' : 'Публічна'}`,
    `  Дата експорту: ${new Date().toLocaleString('uk-UA')}`,
  ];

  if (build.share_token) {
    lines.push(`  Токен доступу: ${build.share_token}`);
  }

  lines.push(
    '------------------------------------------------------------------------',
    '  Комплектуючі',
    '------------------------------------------------------------------------'
  );

  if (items.length === 0) {
    lines.push('  (немає комплектуючих)');
  } else {
    for (const item of items) {
      const part = item.part || {};
      const cat =
        item.category ||
        (typeof part.category === 'string' ? part.category : part.category?.name) ||
        'Компонент';
      const title = item.part_title || part.title || `Компонент #${item.part_id ?? part.id ?? '?'}`;
      const qty = Number(item.quantity) || 1;
      const unitPrice = Number(item.unit_price ?? part.price ?? 0);
      const subtotal = unitPrice * qty;
      const specs = item.specs || part.specs || {};
      const tdp = Number(specs.tdp_watts || 0) * qty;

      lines.push(`  [${String(cat).padEnd(11)}] ${title}`);
      lines.push(
        `                К-сть: ${qty} | Ціна: $${formatNumber(unitPrice, 2)} | Сума: $${formatNumber(subtotal, 2)}${tdp > 0 ? ` | TDP: ${tdp} Вт` : ''}`
      );
    }
  }

  const totalUsd = Number(build.total_price ?? 0);
  const totalUah =
    build.total_price_uah !== undefined && build.total_price_uah !== null
      ? Number(build.total_price_uah)
      : state.nbuRate
        ? totalUsd * state.nbuRate
        : null;

  lines.push(
    '------------------------------------------------------------------------',
    `  Загальна вартість (USD) : $${formatNumber(totalUsd, 2)}`,
    ...(totalUah !== null
      ? [`  Загальна вартість (UAH) : ${formatNumber(Math.round(totalUah), 0)} ₴`]
      : []),
    `  Загальний TDP           : ${build.total_tdp ?? 0} Вт`,
    `  Рекомендований БЖ       : ${build.recommended_psu_watts ?? 0} Вт`,
    '========================================================================'
  );

  const text = `${lines.join('\n')}\n`;
  const filename = `${sanitizeFilename(build.title || `build-${build.id ?? 'draft'}`)}.txt`;
  triggerFileDownload(filename, text, 'text/plain;charset=utf-8');
  showToast(`Експортовано ${filename}`, 'success');
  return text;
}

export function exportBuildJson(build) {
  if (!build) return '';
  const payload = {
    exported_by: 'PC Assembly',
    exported_at: new Date().toISOString(),
    build,
  };
  const json = JSON.stringify(payload, null, 2);
  const filename = `${sanitizeFilename(build.title || `build-${build.id ?? 'draft'}`)}.json`;
  triggerFileDownload(filename, json, 'application/json;charset=utf-8');
  showToast(`Експортовано ${filename}`, 'success');
  return json;
}

export async function copyToClipboard(text, successMsg = 'Скопійовано в буфер обміну') {
  const str = String(text ?? '');
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(str);
    } else {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) throw new Error('execCommand copy failed');
    }
    if (successMsg) showToast(successMsg, 'success');
    return true;
  } catch {
    showToast('Не вдалося скопіювати. Скопіюйте вручну.', 'error');
    return false;
  }
}
