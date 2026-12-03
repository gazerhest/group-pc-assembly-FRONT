/**
 * RIG//OS Builds Archive, Build Inspection Modal & Public Share Manifest View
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
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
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
  // SimpleJWT login tokens may not include is_staff; allow attempt when unknown and handle 403 cleanly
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
    return '<div class="empty-state">NO HARDWARE MODULES ATTACHED TO THIS MANIFEST</div>';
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
          <td><span class="badge">${escapeHtml(item.category || 'PART')}</span></td>
          <td>
            <div class="mono" style="font-weight:700;color:var(--text);">${escapeHtml(item.part_title || `PART #${item.part_id}`)}</div>
            ${chipsHtml ? `<div class="mt-sm">${chipsHtml}</div>` : ''}
          </td>
          <td class="mono" style="text-align:right;white-space:nowrap;">${escapeHtml(String(qty))}&times;</td>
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
            <th>CATEGORY</th>
            <th>COMPONENT // SPECS</th>
            <th style="text-align:right;">QTY</th>
            <th style="text-align:right;">UNIT PRICE</th>
            <th style="text-align:right;">SUBTOTAL</th>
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
          <h1 class="section-title">BUILDS // CONFIGURATION ARCHIVE</h1>
          <div class="section-subtitle">Inspect public community rigs, manage personal builds, or resolve shared manifest tokens.</div>
        </div>
        <button type="button" class="btn btn-primary" id="builds-new-btn">[+ NEW BUILD]</button>
      </div>

      <div class="filter-bar flex-between">
        <div class="tab-strip" style="margin-bottom:0;border-bottom:none;">
          <button
            type="button"
            class="tab-btn ${currentFilter === 'all' ? 'active' : ''}"
            data-filter="all"
          >
            ALL VISIBLE BUILDS
          </button>
          ${
            authed
              ? `
                <button
                  type="button"
                  class="tab-btn ${currentFilter === 'mine' ? 'active' : ''}"
                  data-filter="mine"
                >
                  MY BUILDS
                </button>
              `
              : ''
          }
        </div>

        <form id="share-lookup-form" class="flex-row" style="flex:1 1 320px;justify-content:flex-end;">
          <input
            type="text"
            id="share-token-input"
            class="input"
            placeholder="ENTER SHARE TOKEN OR #/share/... URL"
            aria-label="Share token"
            style="max-width:320px;"
          />
          <button type="submit" class="btn btn-amber">[OPEN SHARE LINK]</button>
        </form>
      </div>

      <div id="builds-meta-line" class="text-muted mono mb-sm" style="font-size:11px;letter-spacing:0.05em;">
        QUERYING BUILD ARCHIVE...
      </div>

      <div id="builds-grid" class="grid-cards">
        <div class="loading-state" style="grid-column:1 / -1;">LOADING BUILD MANIFESTS</div>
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
      showToast('Enter a share token or share URL first.', 'warning');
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
      const scopeLabel = currentFilter === 'mine' ? 'MY BUILDS' : 'ALL VISIBLE BUILDS';
      metaLine.textContent = `ARCHIVE // ${scopeLabel} — ${totalItems} RECORD(S) // PAGE ${page} OF ${Math.max(totalPages, 1)}`;
    }

    if (builds.length === 0) {
      grid.innerHTML = `
        <div class="empty-state" style="grid-column:1 / -1;">
          <div class="mb-sm">NO BUILDS FOUND IN THIS ARCHIVE VIEW.</div>
          <button type="button" class="btn btn-primary" id="empty-new-build-btn">[+ ASSEMBLE NEW RIG]</button>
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
          ? '<span class="badge badge-green">PUBLIC</span>'
          : '<span class="badge badge-amber">PRIVATE</span>';

        return `
          <article class="build-card" data-build-id="${escapeHtml(String(b.id))}">
            <div class="build-card-header">
              <div style="min-width:0;">
                <div class="build-card-title">${escapeHtml(b.title || `BUILD #${b.id}`)}</div>
                <div class="text-muted mono" style="font-size:11px;margin-top:2px;">
                  USR: ${escapeHtml(b.author || 'UNKNOWN')} // #${escapeHtml(String(b.id))}
                </div>
              </div>
              ${visBadge}
            </div>

            <div class="build-metrics">
              <div class="build-metric">
                <span class="build-metric-k">TOTAL PRICE</span>
                <span class="build-metric-v">${formatPrice(b.total_price, b.total_price_uah)}</span>
              </div>
              <div class="build-metric">
                <span class="build-metric-k">TDP</span>
                <span class="build-metric-v text-amber">${escapeHtml(String(b.total_tdp ?? 0))} W</span>
              </div>
              <div class="build-metric">
                <span class="build-metric-k">PSU REC</span>
                <span class="build-metric-v text-green">${escapeHtml(String(b.recommended_psu_watts ?? 0))} W</span>
              </div>
            </div>

            <div class="flex-between" style="margin-top:auto;padding-top:8px;border-top:1px solid var(--border);">
              <span class="text-muted mono" style="font-size:11px;">${escapeHtml(formatDate(b.created_at))}</span>
              <div class="btn-group">
                <button
                  type="button"
                  class="btn btn-primary btn-sm"
                  data-action="inspect"
                  data-id="${escapeHtml(String(b.id))}"
                >
                  [INSPECT]
                </button>
                <button
                  type="button"
                  class="btn btn-sm ${isCompared ? 'btn-amber' : 'btn-ghost'}"
                  data-action="compare"
                  data-id="${escapeHtml(String(b.id))}"
                >
                  ${isCompared ? '[CMP ✓]' : '[CMP]'}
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
        btn.textContent = nowCompared ? '[CMP ✓]' : '[CMP]';
        if (result?.action === 'added') {
          showToast(`Build #${id} added to comparison queue`, 'info');
        } else if (result?.action === 'removed') {
          showToast(`Build #${id} removed from comparison queue`, 'info');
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
    if (metaLine) metaLine.textContent = 'ARCHIVE // LOAD FAILED';
    grid.innerHTML = `
      <div class="error-box" style="grid-column:1 / -1;">
        FAILED TO LOAD BUILDS: ${escapeHtml(formatApiError(err))}
      </div>
    `;
    if (paginationEl) paginationEl.innerHTML = '';
  }
}

export async function openBuildDetailModal(buildId, onChanged) {
  openModal(
    `BUILD MANIFEST // #${buildId}`,
    '<div class="loading-state">LOADING BUILD TELEMETRY</div>',
    null,
    { wide: true }
  );

  try {
    const build = await api.getBuild(buildId);
    updateNbuRateFromPart(build);
    renderBuildDetailModal(build, onChanged);
  } catch (err) {
    openModal(
      `BUILD MANIFEST // #${buildId}`,
      `<div class="error-box">FAILED TO LOAD BUILD #${escapeHtml(String(buildId))}: ${escapeHtml(formatApiError(err))}</div>`,
      null,
      { wide: true }
    );
  }
}

function renderBuildDetailModal(build, onChanged) {
  const shareUrl = buildShareUrl(build.share_token);
  const visBadge = build.is_public
    ? '<span class="badge badge-green">PUBLIC</span>'
    : '<span class="badge badge-amber">PRIVATE</span>';
  const showManage = canManageBuild(build);

  const bodyHtml = `
    <div class="build-detail-modal">
      <div class="flex-between mb-md">
        <div>
          <h3 style="font-size:18px;">${escapeHtml(build.title || `BUILD #${build.id}`)}</h3>
          <div class="text-muted mono mt-sm" style="font-size:11px;">
            AUTHOR: ${escapeHtml(build.author || 'UNKNOWN')} // ID: #${escapeHtml(String(build.id))} // CREATED: ${escapeHtml(formatDate(build.created_at))}
          </div>
        </div>
        ${visBadge}
      </div>

      <div class="telemetry-bar">
        <div class="telemetry-card">
          <span class="telemetry-label">TOTAL PRICE</span>
          <span class="telemetry-value">${formatPrice(build.total_price, build.total_price_uah)}</span>
        </div>
        <div class="telemetry-card">
          <span class="telemetry-label">TOTAL TDP</span>
          <span class="telemetry-value text-amber">${escapeHtml(String(build.total_tdp ?? 0))} W</span>
        </div>
        <div class="telemetry-card">
          <span class="telemetry-label">RECOMMENDED PSU</span>
          <span class="telemetry-value text-green">${escapeHtml(String(build.recommended_psu_watts ?? 0))} W</span>
        </div>
        <div class="telemetry-card">
          <span class="telemetry-label">HARDWARE MODULES</span>
          <span class="telemetry-value">${escapeHtml(String(build.items?.length ?? 0))}</span>
        </div>
      </div>

      ${renderBuildItemsTable(build.items)}

      <div class="share-bar mt-md">
        <span class="badge badge-dim">SHARE URL</span>
        <code id="modal-share-url" title="${escapeHtml(shareUrl)}">${escapeHtml(shareUrl)}</code>
        <button type="button" class="btn btn-sm btn-primary" id="modal-copy-share">[COPY SHARE LINK]</button>
        <a href="#/share/${encodeURIComponent(build.share_token || '')}" class="btn btn-sm btn-ghost" id="modal-open-share">[OPEN]</a>
      </div>

      <div id="build-modal-error" class="error-box mt-md" style="display:none;"></div>

      <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
        <div class="btn-group">
          <button type="button" class="btn btn-sm" id="modal-export-txt">[EXPORT .TXT]</button>
          <button type="button" class="btn btn-sm" id="modal-export-json">[EXPORT .JSON]</button>
          <button type="button" class="btn btn-sm btn-primary" id="modal-load-builder">[LOAD INTO BUILDER]</button>
        </div>
        ${
          showManage
            ? `
              <div class="btn-group">
                <button type="button" class="btn btn-sm btn-amber" id="modal-toggle-visibility">
                  ${build.is_public ? '[SET PRIVATE]' : '[SET PUBLIC]'}
                </button>
                <button type="button" class="btn btn-sm btn-danger" id="modal-delete-build">[DELETE BUILD]</button>
              </div>
            `
            : ''
        }
      </div>
    </div>
  `;

  openModal(
    `BUILD MANIFEST // ${build.title || `#${build.id}`}`,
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
        copyToClipboard(shareUrl, 'SHARE LINK COPIED TO CLIPBOARD');
      });

      box.querySelector('#modal-open-share')?.addEventListener('click', () => {
        closeModal();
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
          showToast(`BUILD VISIBILITY SET TO ${updated.is_public ? 'PUBLIC' : 'PRIVATE'}`, 'success');
          renderBuildDetailModal(updated, onChanged);
          if (typeof onChanged === 'function') onChanged();
        } catch (err) {
          btn.disabled = false;
          if (err?.status === 403) {
            showModalErr('403 FORBIDDEN // ONLY BUILD OWNER OR ADMIN CAN CHANGE VISIBILITY');
          } else if (err?.status === 401) {
            showModalErr('401 UNAUTHORIZED // PLEASE LOGIN FIRST');
          } else {
            showModalErr(formatApiError(err));
          }
        }
      });

      box.querySelector('#modal-delete-build')?.addEventListener('click', async (e) => {
        const confirmed = window.confirm(
          `DELETE BUILD "${build.title || `#${build.id}`}"?\nTHIS ACTION CANNOT BE UNDONE.`
        );
        if (!confirmed) return;

        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          await api.deleteBuild(build.id);
          closeModal();
          showToast(`BUILD #${build.id} DELETED`, 'success');
          if (typeof onChanged === 'function') onChanged();
        } catch (err) {
          btn.disabled = false;
          if (err?.status === 403) {
            showModalErr('403 FORBIDDEN // ONLY BUILD OWNER OR ADMIN CAN DELETE THIS BUILD');
          } else if (err?.status === 401) {
            showModalErr('401 UNAUTHORIZED // PLEASE LOGIN FIRST');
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
            <span class="panel-title">ERR 400 // MISSING SHARE TOKEN</span>
          </div>
          <div class="panel-body">
            <div class="error-box">No share token was provided in the route.</div>
            <button type="button" class="btn btn-primary" id="shared-back-btn">[BACK TO BUILDS]</button>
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
      <div class="loading-state">RESOLVING SHARED MANIFEST // TOKEN: ${escapeHtml(token)}</div>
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
            <span class="panel-title">SHARED RIG MANIFEST // TOKEN: ${escapeHtml(build.share_token || token)}</span>
            <span class="badge ${build.is_public ? 'badge-green' : 'badge-amber'}">
              ${build.is_public ? 'PUBLIC' : 'PRIVATE SHARE LINK'}
            </span>
          </div>

          <div class="panel-body">
            <div class="section-header" style="margin-bottom:14px;">
              <div>
                <h1 class="section-title">${escapeHtml(build.title || `BUILD #${build.id}`)}</h1>
                <div class="section-subtitle mono">
                  AUTHOR: ${escapeHtml(build.author || 'UNKNOWN')} // CREATED: ${escapeHtml(formatDate(build.created_at))}
                </div>
              </div>
              <button type="button" class="btn btn-ghost" id="shared-back-btn">[BACK TO BUILDS]</button>
            </div>

            <div class="telemetry-bar">
              <div class="telemetry-card">
                <span class="telemetry-label">TOTAL PRICE</span>
                <span class="telemetry-value">${formatPrice(build.total_price, build.total_price_uah)}</span>
              </div>
              <div class="telemetry-card">
                <span class="telemetry-label">TOTAL TDP</span>
                <span class="telemetry-value text-amber">${escapeHtml(String(build.total_tdp ?? 0))} W</span>
              </div>
              <div class="telemetry-card">
                <span class="telemetry-label">RECOMMENDED PSU</span>
                <span class="telemetry-value text-green">${escapeHtml(String(build.recommended_psu_watts ?? 0))} W</span>
              </div>
              <div class="telemetry-card">
                <span class="telemetry-label">HARDWARE MODULES</span>
                <span class="telemetry-value">${escapeHtml(String(build.items?.length ?? 0))}</span>
              </div>
            </div>

            ${renderBuildItemsTable(build.items)}

            <div class="share-bar mt-md">
              <span class="badge badge-dim">PERMALINK</span>
              <code title="${escapeHtml(shareUrl)}">${escapeHtml(shareUrl)}</code>
              <button type="button" class="btn btn-sm" id="shared-copy-link">[COPY LINK]</button>
            </div>

            <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
              <div class="btn-group">
                <button type="button" class="btn" id="shared-export-txt">[EXPORT .TXT]</button>
                <button type="button" class="btn" id="shared-export-json">[EXPORT .JSON]</button>
                <button type="button" class="btn btn-primary" id="shared-clone-builder">[CLONE INTO BUILDER]</button>
              </div>
              <button type="button" class="btn btn-ghost" id="shared-back-btn-2">[BACK TO BUILDS]</button>
            </div>
          </div>
        </div>
      </section>
    `;

    container.querySelector('#shared-copy-link')?.addEventListener('click', () => {
      copyToClipboard(shareUrl, 'SHARE LINK COPIED TO CLIPBOARD');
    });

    container.querySelector('#shared-export-txt')?.addEventListener('click', () => {
      exportBuildTxt(build);
    });

    container.querySelector('#shared-export-json')?.addEventListener('click', () => {
      exportBuildJson(build);
    });

    container.querySelector('#shared-clone-builder')?.addEventListener('click', async () => {
      const cloned = {
        ...build,
        id: null,
        share_token: null,
        title: `${build.title || 'SHARED BUILD'} (FORK)`,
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
            <span class="panel-title">${is404 ? 'ERR 404 // SHARED MANIFEST NOT FOUND' : 'ERR // FAILED TO LOAD SHARED MANIFEST'}</span>
            <span class="badge badge-red">${is404 ? '404' : 'ERROR'}</span>
          </div>
          <div class="panel-body">
            <div class="error-box">
              TOKEN: ${escapeHtml(token)}
              ${escapeHtml(is404 ? '\nThe requested share token is invalid or the build has been deleted.' : `\n${formatApiError(err)}`)}
            </div>
            <button type="button" class="btn btn-primary" id="shared-404-back">[BACK TO BUILDS]</button>
          </div>
        </div>
      </section>
    `;
    container.querySelector('#shared-404-back')?.addEventListener('click', () => {
      window.location.hash = '#/builds';
    });
  }
}
