/**
 * Модальне вікно входу та реєстрації користувача і обробник виходу
 */

import { api } from '../api.js';
import { state, decodeJwtPayload, setAuth, clearAuth } from '../state.js';
import { escapeHtml, showToast, formatApiError, openModal, closeModal } from '../ui.js';

const FIELD_LABELS_UK = {
  username: "Ім'я користувача",
  email: 'Email',
  first_name: "Ім'я",
  last_name: 'Прізвище',
  password: 'Пароль',
  password_confirmation: 'Підтвердження пароля',
  non_field_errors: 'Помилка',
  detail: 'Помилка',
};

function getFieldLabel(field) {
  if (field in FIELD_LABELS_UK) return FIELD_LABELS_UK[field];
  return String(field).replace(/_/g, ' ');
}

function renderFieldErrorsHtml(err) {
  const details = err?.details || err?.raw?.details;
  const lines = [];

  if (details && typeof details === 'object' && !Array.isArray(details)) {
    for (const [field, val] of Object.entries(details)) {
      const label = getFieldLabel(field);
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
    ? `<div style="font-weight:600;margin-bottom:4px;">${escapeHtml(String(header))}</div>`
    : '';
  return `${headerHtml}${lines.join('')}`;
}

export function openAuthModal(initialTab = 'login') {
  let activeTab = initialTab === 'register' ? 'register' : 'login';

  const html = `
    <div class="auth-modal">
      <div class="tab-strip" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected="${activeTab === 'login'}"
          class="tab-btn ${activeTab === 'login' ? 'active' : ''}"
          data-auth-tab="login"
        >
          Вхід
        </button>
        <button
          type="button"
          role="tab"
          aria-selected="${activeTab === 'register'}"
          class="tab-btn ${activeTab === 'register' ? 'active' : ''}"
          data-auth-tab="register"
        >
          Реєстрація
        </button>
      </div>

      <div id="auth-error-box" class="error-box" style="display:none;"></div>

      <form id="auth-login-form" style="display:${activeTab === 'login' ? 'block' : 'none'};">
        <div class="form-grid">
          <div class="form-field full-width">
            <label for="auth-login-username">Ім'я користувача *</label>
            <input
              type="text"
              id="auth-login-username"
              name="username"
              class="input"
              required
              autocomplete="username"
              placeholder="Введіть логін"
            />
          </div>
          <div class="form-field full-width">
            <label for="auth-login-password">Пароль *</label>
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
          <span></span>
          <div class="btn-group">
            <button type="button" class="btn btn-ghost" data-auth-cancel>Скасувати</button>
            <button type="submit" class="btn btn-primary" id="auth-login-submit">Увійти</button>
          </div>
        </div>
      </form>

      <form id="auth-register-form" style="display:${activeTab === 'register' ? 'block' : 'none'};">
        <div class="form-grid">
          <div class="form-field">
            <label for="auth-reg-username">Ім'я користувача *</label>
            <input
              type="text"
              id="auth-reg-username"
              name="username"
              class="input"
              required
              autocomplete="username"
              placeholder="Придумайте логін"
            />
          </div>
          <div class="form-field">
            <label for="auth-reg-email">Email *</label>
            <input
              type="email"
              id="auth-reg-email"
              name="email"
              class="input"
              required
              autocomplete="email"
              placeholder="you@example.com"
            />
          </div>

          <div class="form-field">
            <label for="auth-reg-first">Ім'я</label>
            <input
              type="text"
              id="auth-reg-first"
              name="first_name"
              class="input"
              autocomplete="given-name"
              placeholder="Необов'язково"
            />
          </div>
          <div class="form-field">
            <label for="auth-reg-last">Прізвище</label>
            <input
              type="text"
              id="auth-reg-last"
              name="last_name"
              class="input"
              autocomplete="family-name"
              placeholder="Необов'язково"
            />
          </div>

          <div class="form-field">
            <label for="auth-reg-password">Пароль *</label>
            <input
              type="password"
              id="auth-reg-password"
              name="password"
              class="input"
              required
              minlength="8"
              autocomplete="new-password"
              placeholder="Мінімум 8 символів"
            />
          </div>
          <div class="form-field">
            <label for="auth-reg-password-confirm">Підтвердження пароля *</label>
            <input
              type="password"
              id="auth-reg-password-confirm"
              name="password_confirmation"
              class="input"
              required
              minlength="8"
              autocomplete="new-password"
              placeholder="Повторіть пароль"
            />
          </div>
        </div>

        <div class="flex-between mt-md" style="padding-top:12px;border-top:1px solid var(--border);">
          <span></span>
          <div class="btn-group">
            <button type="button" class="btn btn-ghost" data-auth-cancel>Скасувати</button>
            <button type="submit" class="btn btn-primary" id="auth-register-submit">Зареєструватися</button>
          </div>
        </div>
      </form>
    </div>
  `;

  const initialTitle = activeTab === 'register' ? 'Реєстрація' : 'Вхід в акаунт';

  openModal(initialTitle, html, (box) => {
    const errBox = box.querySelector('#auth-error-box');
    const loginForm = box.querySelector('#auth-login-form');
    const registerForm = box.querySelector('#auth-register-form');
    const modalTitleEl = box.querySelector('.modal-title');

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
      activeTab = tab === 'register' ? 'register' : 'login';
      clearError();

      if (modalTitleEl) {
        modalTitleEl.textContent =
          activeTab === 'register' ? 'Реєстрація' : 'Вхід в акаунт';
      }

      box.querySelectorAll('[data-auth-tab]').forEach((btn) => {
        const isCurrent = btn.getAttribute('data-auth-tab') === activeTab;
        btn.classList.toggle('active', isCurrent);
        btn.setAttribute('aria-selected', String(isCurrent));
      });

      if (loginForm) loginForm.style.display = activeTab === 'login' ? 'block' : 'none';
      if (registerForm) registerForm.style.display = activeTab === 'register' ? 'block' : 'none';

      const focusTarget =
        activeTab === 'login'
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
        showError({ message: "Введіть ім'я користувача та пароль." });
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
        showToast(`Вітаємо, ${username}!`, 'success');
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
          message: 'Перевірте введені дані.',
          details: { password_confirmation: ['Паролі не збігаються.'] },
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
          `Акаунт ${res.user?.username || payload.username} створено!`,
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
      // Очищаємо локальну сесію навіть якщо токен прострочений або сервер недоступний
    }
  }
  clearAuth();
  showToast('Ви вийшли з акаунту', 'info');
}
