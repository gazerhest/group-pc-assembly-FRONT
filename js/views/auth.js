/**
 * RIG//OS Authentication Terminal Modal & Logout Handler
 */

import { api } from '../api.js';
import { state, decodeJwtPayload, setAuth, clearAuth } from '../state.js';
import { escapeHtml, showToast, formatApiError, openModal, closeModal } from '../ui.js';

function renderFieldErrorsHtml(err) {
  const details = err?.details || err?.raw?.details;
  const lines = [];

  if (details && typeof details === 'object' && !Array.isArray(details)) {
    for (const [field, val] of Object.entries(details)) {
      const label =
        field === 'non_field_errors' || field === 'detail'
          ? 'ERROR'
          : field.replace(/_/g, ' ').toUpperCase();
      if (Array.isArray(val)) {
        for (const msg of val) {
          lines.push(`<div><strong>${escapeHtml(label)}:</strong> ${escapeHtml(String(msg))}</div>`);
        }
      } else if (val !== null && val !== undefined) {
        lines.push(`<div><strong>${escapeHtml(label)}:</strong> ${escapeHtml(String(val))}</div>`);
      }
    }
  } else if (Array.isArray(details)) {
    for (const msg of details) {
      lines.push(`<div>${escapeHtml(String(msg))}</div>`);
    }
  }

  if (lines.length === 0) {
    return `<div>${escapeHtml(formatApiError(err))}</div>`;
  }

  const header = err?.message || err?.raw?.error;
  const headerHtml = header
    ? `<div style="font-weight:700;margin-bottom:4px;">${escapeHtml(String(header))}</div>`
    : '';
  return `${headerHtml}${lines.join('')}`;
}

export function openAuthModal(initialTab = 'login') {
  let activeTab = initialTab === 'register' ? 'register' : 'login';

  const html = `
    <div class="auth-terminal">
      <div class="tab-strip">
        <button
          type="button"
          class="tab-btn ${activeTab === 'login' ? 'active' : ''}"
          data-auth-tab="login"
        >
          [LOGIN]
        </button>
        <button
          type="button"
          class="tab-btn ${activeTab === 'register' ? 'active' : ''}"
          data-auth-tab="register"
        >
          [REGISTER]
        </button>
      </div>

      <div id="auth-error-box" class="error-box" style="display:none;"></div>

      <form id="auth-login-form" style="display:${activeTab === 'login' ? 'block' : 'none'};">
        <div class="form-grid">
          <div class="form-field full-width">
            <label for="auth-login-username">USERNAME *</label>
            <input
              type="text"
              id="auth-login-username"
              name="username"
              class="input"
              required
              autocomplete="username"
              placeholder="operator_handle"
            />
          </div>
          <div class="form-field full-width">
            <label for="auth-login-password">PASSWORD *</label>
            <input
              type="password"
              id="auth-login-password"
              name="password"
              class="input"
              required
              autocomplete="current-password"
              placeholder="••••••••"
            />
          </div>
        </div>

        <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
          <span class="text-muted mono" style="font-size:11px;">JWT BEARER SESSION</span>
          <div class="btn-group">
            <button type="button" class="btn btn-ghost" data-auth-cancel>[CANCEL]</button>
            <button type="submit" class="btn btn-primary" id="auth-login-submit">[AUTHENTICATE]</button>
          </div>
        </div>
      </form>

      <form id="auth-register-form" style="display:${activeTab === 'register' ? 'block' : 'none'};">
        <div class="form-grid">
          <div class="form-field">
            <label for="auth-reg-username">USERNAME *</label>
            <input
              type="text"
              id="auth-reg-username"
              name="username"
              class="input"
              required
              autocomplete="username"
              placeholder="operator_handle"
            />
          </div>
          <div class="form-field">
            <label for="auth-reg-email">EMAIL *</label>
            <input
              type="email"
              id="auth-reg-email"
              name="email"
              class="input"
              required
              autocomplete="email"
              placeholder="operator@rigos.local"
            />
          </div>

          <div class="form-field">
            <label for="auth-reg-first">FIRST NAME</label>
            <input
              type="text"
              id="auth-reg-first"
              name="first_name"
              class="input"
              autocomplete="given-name"
              placeholder="Optional"
            />
          </div>
          <div class="form-field">
            <label for="auth-reg-last">LAST NAME</label>
            <input
              type="text"
              id="auth-reg-last"
              name="last_name"
              class="input"
              autocomplete="family-name"
              placeholder="Optional"
            />
          </div>

          <div class="form-field">
            <label for="auth-reg-password">PASSWORD *</label>
            <input
              type="password"
              id="auth-reg-password"
              name="password"
              class="input"
              required
              minlength="8"
              autocomplete="new-password"
              placeholder="Min 8 characters"
            />
          </div>
          <div class="form-field">
            <label for="auth-reg-password-confirm">CONFIRM PASSWORD *</label>
            <input
              type="password"
              id="auth-reg-password-confirm"
              name="password_confirmation"
              class="input"
              required
              minlength="8"
              autocomplete="new-password"
              placeholder="Repeat password"
            />
          </div>
        </div>

        <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
          <span class="text-muted mono" style="font-size:11px;">CREATES OPERATOR ACCOUNT &amp; ISSUES JWT</span>
          <div class="btn-group">
            <button type="button" class="btn btn-ghost" data-auth-cancel>[CANCEL]</button>
            <button type="submit" class="btn btn-primary" id="auth-register-submit">[REGISTER OPERATOR]</button>
          </div>
        </div>
      </form>
    </div>
  `;

  openModal('AUTH // ACCESS TERMINAL', html, (box) => {
    const errBox = box.querySelector('#auth-error-box');
    const loginForm = box.querySelector('#auth-login-form');
    const registerForm = box.querySelector('#auth-register-form');

    const clearError = () => {
      if (errBox) {
        errBox.innerHTML = '';
        errBox.style.display = 'none';
      }
    };

    const showError = (err) => {
      if (errBox) {
        errBox.innerHTML = renderFieldErrorsHtml(err);
        errBox.style.display = 'block';
      }
    };

    const switchTab = (tab) => {
      activeTab = tab;
      clearError();
      box.querySelectorAll('[data-auth-tab]').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-auth-tab') === tab);
      });
      if (loginForm) loginForm.style.display = tab === 'login' ? 'block' : 'none';
      if (registerForm) registerForm.style.display = tab === 'register' ? 'block' : 'none';

      const focusTarget =
        tab === 'login'
          ? box.querySelector('#auth-login-username')
          : box.querySelector('#auth-reg-username');
      focusTarget?.focus();
    };

    box.querySelectorAll('[data-auth-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-auth-tab')));
    });

    box.querySelectorAll('[data-auth-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal());
    });

    loginForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearError();
      const username = box.querySelector('#auth-login-username')?.value.trim() || '';
      const password = box.querySelector('#auth-login-password')?.value || '';
      const submitBtn = box.querySelector('#auth-login-submit');

      if (!username || !password) {
        showError({ message: 'Username and password are required.' });
        return;
      }

      if (submitBtn) submitBtn.disabled = true;
      try {
        const res = await api.login({ username, password });
        const payload = decodeJwtPayload(res.access);
        setAuth({
          access: res.access,
          refresh: res.refresh,
          user: {
            id: payload?.user_id,
            username,
          },
        });
        closeModal();
        showToast(`ACCESS GRANTED // USR: ${username}`, 'success');
      } catch (err) {
        showError(err);
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    registerForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearError();
      const payload = {
        username: box.querySelector('#auth-reg-username')?.value.trim() || '',
        email: box.querySelector('#auth-reg-email')?.value.trim() || '',
        first_name: box.querySelector('#auth-reg-first')?.value.trim() || '',
        last_name: box.querySelector('#auth-reg-last')?.value.trim() || '',
        password: box.querySelector('#auth-reg-password')?.value || '',
        password_confirmation: box.querySelector('#auth-reg-password-confirm')?.value || '',
      };

      if (payload.password !== payload.password_confirmation) {
        showError({
          message: 'Validation failed.',
          details: { password_confirmation: ['Passwords do not match.'] },
        });
        return;
      }

      const submitBtn = box.querySelector('#auth-register-submit');
      if (submitBtn) submitBtn.disabled = true;
      try {
        const res = await api.register(payload);
        setAuth({
          access: res.access,
          refresh: res.refresh,
          user: res.user,
        });
        closeModal();
        showToast(
          `OPERATOR REGISTERED // USR: ${res.user?.username || payload.username}`,
          'success'
        );
      } catch (err) {
        showError(err);
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    switchTab(activeTab);
  });
}

export async function handleLogout() {
  if (state.auth?.refresh) {
    try {
      await api.logout(state.auth.refresh);
    } catch {
      // Clear local session even if refresh token expired or network failed
    }
  }
  clearAuth();
  showToast('SESSION TERMINATED // LOGGED OUT', 'info');
}
