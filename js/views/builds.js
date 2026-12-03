/**
 * Сторінка збірок ПК, модальне вікно перегляду збірки та публічна сторінка за посиланням
 */

import { api } from '../api.js';
import {
  state,
  isAuthenticated,
  toggleCompareBuild,
  setBuilderMeta,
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
  renderSpecBadges,
  exportBuildTxt,
  exportBuildJson,
  copyToClipboard,
} from '../ui.js';
import { loadBuildIntoBuilder } from './builder.js';

let currentFilter = 'all'; // 'all' | 'mine'
let currentPage = 1;
const PAGE_LIMIT = 12;

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getCompareBuildIds() {
  return Array.isArray(state.compare?.buildIds) ? state.compare.buildIds : [];
}

function canManageBuild(build) {
  if (!isAuthenticated()) return false;
  const user = state.auth?.user;
  if (!user) return false;
  if (user.is_staff === true || user.is_superuser === true) return true;
  const isOwner =
    Boolean(user.username && build?.author) &&
    String(user.username).toLowerCase() === String(build.author).toLowerCase();
  if (isOwner) return true;
  // SimpleJWT токени можуть не містити is_staff — дозволяємо спробу і коректно обробляємо 403
  return user.is_staff === undefined;
}

function extractShareToken(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return '';
  const hashMatch = trimmed.match(/#\/share\/([^/?#\s]+)/i);
  if (hashMatch) return decodeURIComponent(hashMatch[1]);
  const apiMatch = trimmed.match(/\/share\/([^/?#\s]+)/i);
  if (apiMatch) return decodeURIComponent(apiMatch[1]);
  return trimmed;
}

function buildShareUrl(shareToken) {
  return `${window.location.origin}${window.location.pathname}#/share/${encodeURIComponent(shareToken || '')}`;
}

function renderBuildItemsTable(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return '<div class="empty-state">У цій збірці ще немає комплектуючих.</div>';
  }

  const rows = items
    .map((item) => {
      const qty = Number(item.quantity) || 1;
      const unitUsd = Number(item.unit_price) || 0;
      const unitUah = item.unit_price_uah != null ? Number(item.unit_price_uah) : null;
      const lineUsd = (unitUsd * qty).toFixed(2);
      const lineUah = unitUah != null ? (unitUah * qty).toFixed(2) : null;
      const chipsHtml = renderSpecBadges(item.specs, 4);

      return `
        <tr>
          <td><span class="badge">${escapeHtml(item.category || 'Деталь')}</span></td>
          <td>
            <div style="font-weight:600;color:var(--text);">${escapeHtml(item.part_title || `Комплектуюче #${item.part_id}`)}</div>
            ${chipsHtml ? `<div class="mt-sm">${chipsHtml}</div>` : ''}
          </td>
          <td class="mono" style="text-align:right;white-space:nowrap;">${escapeHtml(String(qty))}&nbsp;шт.</td>
          <td class="mono" style="text-align:right;white-space:nowrap;">${formatPrice(item.unit_price, item.unit_price_uah)}</td>
          <td class="mono" style="text-align:right;white-space:nowrap;">${formatPrice(lineUsd, lineUah)}</td>
        </tr>
      `;
    })
    .join('');

  return `
    <div class="table-wrap">
      <table class="term-table">
        <thead>
          <tr>
            <th>Категорія</th>
            <th>Комплектуюче</th>
            <th style="text-align:right;">К-сть</th>
            <th style="text-align:right;">Ціна</th>
            <th style="text-align:right;">Сума</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

export async function renderBuildsView(container) {
  if (!isAuthenticated() && currentFilter === 'mine') {
    currentFilter = 'all';
  }

  const authed = isAuthenticated();

  container.innerHTML = `
    <section class="builds-view">
      <div class="section-header">
        <div>
          <h1 class="section-title">Збірки ПК</h1>
          <div class="section-subtitle">Переглядайте готові конфігурації спільноти, керуйте власними збірками або відкривайте за кодом доступу.</div>
        </div>
        <button type="button" class="btn btn-primary" id="builds-new-btn">+ Створити збірку</button>
      </div>

      <div class="filter-bar flex-between">
        <div class="seg-group" role="tablist" aria-label="Фільтр збірок">
          <button
            type="button"
            role="tab"
            aria-selected="${currentFilter === 'all'}"
            class="seg-btn ${currentFilter === 'all' ? 'active' : ''}"
            data-filter="all"
          >
            Усі збірки
          </button>
          ${
            authed
              ? `
                <button
                  type="button"
                  role="tab"
                  aria-selected="${currentFilter === 'mine'}"
                  class="seg-btn ${currentFilter === 'mine' ? 'active' : ''}"
                  data-filter="mine"
                >
                  Мої збірки
                </button>
              `
              : ''
          }
        </div>

        <form id="share-lookup-form" class="flex-row" style="flex:1 1 280px;justify-content:flex-end;">
          <input
            type="text"
            id="share-token-input"
            class="input"
            placeholder="Код або посилання..."
            aria-label="Код або посилання на збірку"
            style="max-width:280px;"
          />
          <button type="submit" class="btn btn-sm">Відкрити</button>
        </form>
      </div>

      <div id="builds-meta-line" class="text-muted mb-sm" style="font-size:12px;">
        Завантаження збірок...
      </div>

      <div id="builds-grid" class="grid-cards">
        <div class="loading-state" style="grid-column:1 / -1;">Завантаження списку збірок...</div>
      </div>

      <div id="builds-pagination"></div>
    </section>
  `;

  container.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-filter');
      if (next !== currentFilter) {
        currentFilter = next;
        currentPage = 1;
        renderBuildsView(container);
      }
    });
  });

  container.querySelector('#builds-new-btn')?.addEventListener('click', () => {
    window.location.hash = '#/builder';
  });

  container.querySelector('#share-lookup-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = container.querySelector('#share-token-input');
    const token = extractShareToken(input?.value);
    if (!token) {
      showToast('Введіть код доступу або посилання на збірку.', 'warning');
      input?.focus();
      return;
    }
    window.location.hash = `#/share/${encodeURIComponent(token)}`;
  });

  const grid = container.querySelector('#builds-grid');
  const metaLine = container.querySelector('#builds-meta-line');
  const paginationEl = container.querySelector('#builds-pagination');

  try {
    const params = { page: currentPage, limit: PAGE_LIMIT };
    if (currentFilter === 'mine' && authed && state.auth?.user?.id != null) {
      params.user_id = state.auth.user.id;
    }

    const res = await api.getBuilds(params);
    const builds = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
    const totalItems = res?.total_items ?? builds.length;
    const totalPages = res?.total_pages ?? 1;
    const page = res?.page ?? currentPage;

    updateNbuRateFromPart(builds);

    if (metaLine) {
      const scopeLabel = currentFilter === 'mine' ? 'Мої збірки' : 'Усі збірки';
      metaLine.textContent = `${scopeLabel}: ${totalItems} • Сторінка ${page} з ${Math.max(totalPages, 1)}`;
    }

    if (builds.length === 0) {
      grid.innerHTML = `
        <div class="empty-state" style="grid-column:1 / -1;">
          <div class="mb-sm">Збірок поки що немає.</div>
          <button type="button" class="btn btn-primary" id="empty-new-build-btn">+ Створити збірку</button>
        </div>
      `;
      grid.querySelector('#empty-new-build-btn')?.addEventListener('click', () => {
        window.location.hash = '#/builder';
      });
      if (paginationEl) paginationEl.innerHTML = '';
      return;
    }

    const compareIds = getCompareBuildIds();

    grid.innerHTML = builds
      .map((b) => {
        const isCompared = compareIds.includes(b.id);
        const visBadge = b.is_public
          ? '<span class="badge badge-green">Публічна</span>'
          : '<span class="badge badge-amber">Приватна</span>';

        return `
          <article class="build-card" data-build-id="${escapeHtml(String(b.id))}">
            <div class="build-card-header">
              <div style="min-width:0;">
                <div class="build-card-title">${escapeHtml(b.title || `Збірка #${b.id}`)}</div>
                <div class="text-muted" style="font-size:12px;margin-top:2px;">
                  Автор: ${escapeHtml(b.author || 'Невідомий')}
                </div>
              </div>
              ${visBadge}
            </div>

            <div class="build-metrics">
              <div class="build-metric">
                <span class="build-metric-k">Ціна</span>
                <span class="build-metric-v">${formatPrice(b.total_price, b.total_price_uah)}</span>
              </div>
              <div class="build-metric">
                <span class="build-metric-k">TDP</span>
                <span class="build-metric-v">${escapeHtml(String(b.total_tdp ?? 0))} Вт</span>
              </div>
              <div class="build-metric">
                <span class="build-metric-k">БЖ</span>
                <span class="build-metric-v">${escapeHtml(String(b.recommended_psu_watts ?? 0))} Вт</span>
              </div>
            </div>

            <div class="flex-between" style="margin-top:auto;padding-top:10px;border-top:1px solid var(--border);">
              <span class="text-muted" style="font-size:12px;">${escapeHtml(formatDate(b.created_at))}</span>
              <div class="btn-group">
                <button
                  type="button"
                  class="btn btn-primary btn-sm"
                  data-action="inspect"
                  data-id="${escapeHtml(String(b.id))}"
                >
                  Переглянути
                </button>
                <button
                  type="button"
                  class="btn btn-sm ${isCompared ? 'btn-amber' : 'btn-ghost'}"
                  data-action="compare"
                  data-id="${escapeHtml(String(b.id))}"
                >
                  ${isCompared ? 'У порівнянні ✓' : 'Порівняти'}
                </button>
              </div>
            </div>
          </article>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-action="inspect"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-id'));
        openBuildDetailModal(id, () => renderBuildsView(container));
      });
    });

    grid.querySelectorAll('[data-action="compare"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-id'));
        const result = toggleCompareBuild(id);
        const nowCompared = getCompareBuildIds().includes(id);
        btn.classList.toggle('btn-amber', nowCompared);
        btn.classList.toggle('btn-ghost', !nowCompared);
        btn.textContent = nowCompared ? 'У порівнянні ✓' : 'Порівняти';
        if (result?.action === 'added') {
          showToast(`Збірку #${id} додано до порівняння`, 'info');
        } else if (result?.action === 'removed') {
          showToast(`Збірку #${id} прибрано з порівняння`, 'info');
        }
      });
    });

    if (paginationEl) {
      paginationEl.innerHTML = '';
      paginationEl.appendChild(
        renderPagination(
          { page, total_pages: totalPages, total_items: totalItems },
          (nextPage) => {
            currentPage = nextPage;
            renderBuildsView(container);
          }
        )
      );
    }
  } catch (err) {
    if (metaLine) metaLine.textContent = 'Не вдалося завантажити збірки.';
    grid.innerHTML = `
      <div class="error-box" style="grid-column:1 / -1;">
        Помилка завантаження збірок: ${escapeHtml(formatApiError(err))}
      </div>
    `;
    if (paginationEl) paginationEl.innerHTML = '';
  }
}

export async function openBuildDetailModal(buildId, onChanged) {
  openModal(
    `Збірка #${buildId}`,
    '<div class="loading-state">Завантаження даних збірки...</div>',
    null,
    { wide: true }
  );

  try {
    const build = await api.getBuild(buildId);
    updateNbuRateFromPart(build);
    renderBuildDetailModal(build, onChanged);
  } catch (err) {
    openModal(
      `Збірка #${buildId}`,
      `<div class="error-box">Не вдалося завантажити збірку #${escapeHtml(String(buildId))}: ${escapeHtml(formatApiError(err))}</div>`,
      null,
      { wide: true }
    );
  }
}

function renderBuildDetailModal(build, onChanged) {
  const shareUrl = buildShareUrl(build.share_token);
  const visBadge = build.is_public
    ? '<span class="badge badge-green">Публічна</span>'
    : '<span class="badge badge-amber">Приватна</span>';
  const showManage = canManageBuild(build);

  const bodyHtml = `
    <div class="build-detail-modal">
      <div class="flex-between mb-md">
        <div>
          <h3 style="font-size:18px;">${escapeHtml(build.title || `Збірка #${build.id}`)}</h3>
          <div class="text-muted mt-sm" style="font-size:12px;">
            Автор: ${escapeHtml(build.author || 'Невідомий')} • Створено: ${escapeHtml(formatDate(build.created_at))}
          </div>
        </div>
        ${visBadge}
      </div>

      <div class="telemetry-bar">
        <div class="telemetry-card">
          <span class="telemetry-label">Загальна ціна</span>
          <span class="telemetry-value">${formatPrice(build.total_price, build.total_price_uah)}</span>
        </div>
        <div class="telemetry-card">
          <span class="telemetry-label">Загальний TDP</span>
          <span class="telemetry-value">${escapeHtml(String(build.total_tdp ?? 0))} Вт</span>
        </div>
        <div class="telemetry-card">
          <span class="telemetry-label">Рекомендований БЖ</span>
          <span class="telemetry-value">${escapeHtml(String(build.recommended_psu_watts ?? 0))} Вт</span>
        </div>
        <div class="telemetry-card">
          <span class="telemetry-label">Комплектуючих</span>
          <span class="telemetry-value">${escapeHtml(String(build.items?.length ?? 0))}</span>
        </div>
      </div>

      ${renderBuildItemsTable(build.items)}

      <div class="share-bar mt-md">
        <span class="badge badge-dim">Посилання</span>
        <code id="modal-share-url" title="${escapeHtml(shareUrl)}">${escapeHtml(shareUrl)}</code>
        <button type="button" class="btn btn-sm btn-primary" id="modal-copy-share">Копіювати</button>
      </div>

      <div id="build-modal-error" class="error-box mt-md" style="display:none;"></div>

      <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
        <div class="btn-group">
          <button type="button" class="btn btn-sm btn-primary" id="modal-load-builder">Відкрити в конструкторі</button>
          <button type="button" class="btn btn-sm" id="modal-export-txt">Експорт .txt</button>
          <button type="button" class="btn btn-sm" id="modal-export-json">Експорт .json</button>
        </div>
        ${
          showManage
            ? `
              <div class="btn-group">
                <button type="button" class="btn btn-sm btn-ghost" id="modal-toggle-visibility">
                  ${build.is_public ? 'Зробити приватною' : 'Зробити публічною'}
                </button>
                <button type="button" class="btn btn-sm btn-danger" id="modal-delete-build">Видалити</button>
              </div>
            `
            : ''
        }
      </div>
    </div>
  `;

  openModal(
    build.title || `Збірка #${build.id}`,
    bodyHtml,
    (box) => {
      const errEl = box.querySelector('#build-modal-error');
      const showModalErr = (msg) => {
        if (errEl) {
          errEl.textContent = msg;
          errEl.style.display = 'block';
        }
        showToast(msg, 'error');
      };

      box.querySelector('#modal-copy-share')?.addEventListener('click', () => {
        copyToClipboard(shareUrl, 'Посилання скопійовано');
      });

      box.querySelector('#modal-export-txt')?.addEventListener('click', () => {
        exportBuildTxt(build);
      });

      box.querySelector('#modal-export-json')?.addEventListener('click', () => {
        exportBuildJson(build);
      });

      box.querySelector('#modal-load-builder')?.addEventListener('click', async () => {
        closeModal();
        await loadBuildIntoBuilder(build);
      });

      box.querySelector('#modal-toggle-visibility')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          const updated = await api.patchBuild(build.id, { is_public: !build.is_public });
          showToast(
            updated.is_public ? 'Збірку зроблено публічною' : 'Збірку зроблено приватною',
            'success'
          );
          renderBuildDetailModal(updated, onChanged);
          if (typeof onChanged === 'function') onChanged();
        } catch (err) {
          btn.disabled = false;
          if (err?.status === 403) {
            showModalErr('Недостатньо прав — змінювати видимість може лише автор збірки або адміністратор.');
          } else if (err?.status === 401) {
            showModalErr('Потрібна авторизація. Будь ласка, увійдіть в акаунт.');
          } else {
            showModalErr(formatApiError(err));
          }
        }
      });

      box.querySelector('#modal-delete-build')?.addEventListener('click', async (e) => {
        const confirmed = window.confirm(
          `Видалити збірку «${build.title || `#${build.id}`}»?\nЦю дію неможливо скасувати.`
        );
        if (!confirmed) return;

        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          await api.deleteBuild(build.id);
          closeModal();
          showToast(`Збірку #${build.id} видалено`, 'success');
          if (typeof onChanged === 'function') onChanged();
        } catch (err) {
          btn.disabled = false;
          if (err?.status === 403) {
            showModalErr('Недостатньо прав — видалити збірку може лише її автор або адміністратор.');
          } else if (err?.status === 401) {
            showModalErr('Потрібна авторизація. Будь ласка, увійдіть в акаунт.');
          } else {
            showModalErr(formatApiError(err));
          }
        }
      });
    },
    { wide: true }
  );
}

export async function renderSharedBuildView(container, shareToken) {
  const token = String(shareToken || '').trim();

  if (!token) {
    container.innerHTML = `
      <section class="shared-build-view">
        <div class="panel">
          <div class="panel-header">
            <span class="panel-title">Посилання недійсне</span>
          </div>
          <div class="panel-body">
            <div class="error-box">У посиланні не вказано код доступу до збірки.</div>
            <button type="button" class="btn btn-primary" id="shared-back-btn">← До збірок</button>
          </div>
        </div>
      </section>
    `;
    container.querySelector('#shared-back-btn')?.addEventListener('click', () => {
      window.location.hash = '#/builds';
    });
    return;
  }

  container.innerHTML = `
    <section class="shared-build-view">
      <div class="loading-state">Завантаження спільної збірки...</div>
    </section>
  `;

  try {
    const build = await api.getSharedBuild(token);
    updateNbuRateFromPart(build);
    const shareUrl = buildShareUrl(build.share_token || token);

    container.innerHTML = `
      <section class="shared-build-view">
        <div class="panel">
          <div class="panel-header">
            <span class="panel-title">Спільна збірка ПК</span>
            <span class="badge ${build.is_public ? 'badge-green' : 'badge-amber'}">
              ${build.is_public ? 'Публічна' : 'Доступ за посиланням'}
            </span>
          </div>

          <div class="panel-body">
            <div class="section-header" style="margin-bottom:14px;">
              <div>
                <h1 class="section-title">${escapeHtml(build.title || `Збірка #${build.id}`)}</h1>
                <div class="section-subtitle">
                  Автор: ${escapeHtml(build.author || 'Невідомий')} • Створено: ${escapeHtml(formatDate(build.created_at))}
                </div>
              </div>
              <button type="button" class="btn btn-ghost" id="shared-back-btn">← До збірок</button>
            </div>

            <div class="telemetry-bar">
              <div class="telemetry-card">
                <span class="telemetry-label">Загальна ціна</span>
                <span class="telemetry-value">${formatPrice(build.total_price, build.total_price_uah)}</span>
              </div>
              <div class="telemetry-card">
                <span class="telemetry-label">Загальний TDP</span>
                <span class="telemetry-value">${escapeHtml(String(build.total_tdp ?? 0))} Вт</span>
              </div>
              <div class="telemetry-card">
                <span class="telemetry-label">Рекомендований БЖ</span>
                <span class="telemetry-value">${escapeHtml(String(build.recommended_psu_watts ?? 0))} Вт</span>
              </div>
              <div class="telemetry-card">
                <span class="telemetry-label">Комплектуючих</span>
                <span class="telemetry-value">${escapeHtml(String(build.items?.length ?? 0))}</span>
              </div>
            </div>

            ${renderBuildItemsTable(build.items)}

            <div class="share-bar mt-md">
              <span class="badge badge-dim">Посилання</span>
              <code title="${escapeHtml(shareUrl)}">${escapeHtml(shareUrl)}</code>
              <button type="button" class="btn btn-sm" id="shared-copy-link">Копіювати посилання</button>
            </div>

            <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
              <div class="btn-group">
                <button type="button" class="btn btn-primary" id="shared-clone-builder">Скопіювати в конструктор</button>
                <button type="button" class="btn" id="shared-export-txt">Експорт .txt</button>
              </div>
              <button type="button" class="btn btn-ghost" id="shared-back-btn-2">← До збірок</button>
            </div>
          </div>
        </div>
      </section>
    `;

    container.querySelector('#shared-copy-link')?.addEventListener('click', () => {
      copyToClipboard(shareUrl, 'Посилання скопійовано');
    });

    container.querySelector('#shared-export-txt')?.addEventListener('click', () => {
      exportBuildTxt(build);
    });

    container.querySelector('#shared-clone-builder')?.addEventListener('click', async () => {
      const cloned = {
        ...build,
        id: null,
        share_token: null,
        title: `${build.title || 'Збірка'} (копія)`,
      };
      await loadBuildIntoBuilder(cloned);
      setBuilderMeta({ editingBuildId: null });
    });

    const goBack = () => {
      window.location.hash = '#/builds';
    };
    container.querySelector('#shared-back-btn')?.addEventListener('click', goBack);
    container.querySelector('#shared-back-btn-2')?.addEventListener('click', goBack);
  } catch (err) {
    const is404 = err?.status === 404;
    container.innerHTML = `
      <section class="shared-build-view">
        <div class="panel">
          <div class="panel-header">
            <span class="panel-title">${is404 ? 'Збірку не знайдено' : 'Помилка завантаження'}</span>
            <span class="badge badge-red">${is404 ? '404' : 'Помилка'}</span>
          </div>
          <div class="panel-body">
            <div class="error-box">
              ${
                is404
                  ? 'За цим посиланням збірку не знайдено — можливо, код невірний або збірку було видалено.'
                  : escapeHtml(formatApiError(err))
              }
            </div>
            <button type="button" class="btn btn-primary" id="shared-404-back">← До збірок</button>
          </div>
        </div>
      </section>
    `;
    container.querySelector('#shared-404-back')?.addEventListener('click', () => {
      window.location.hash = '#/builds';
    });
  }
}
