(function () {
  'use strict';

  const setupSection = document.getElementById('setup-section');
  const loginSection = document.getElementById('login-section');
  const authAlert = document.getElementById('auth-alert');
  const themeBtn = document.getElementById('theme-toggle-btn');
  const themeLabel = document.getElementById('theme-label');

  function updateThemeButton() {
    const current = document.documentElement.getAttribute('data-theme') || 'galaxy';
    if (themeLabel) {
      themeLabel.textContent = current === 'galaxy' ? 'Galaxy' : 'Nature';
    }
  }

  function showAlert(message, type = 'error') {
    authAlert.textContent = message;
    authAlert.className = `auth-alert ${type}`;
    authAlert.classList.remove('hidden');
  }

  function clearAlert() {
    authAlert.classList.add('hidden');
  }

  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      window.OpsLogTheme.toggleTheme();
      updateThemeButton();
    });
  }

  async function checkStatus() {
    updateThemeButton();
    if (window.lucide) window.lucide.createIcons();

    try {
      const meRes = await fetch('/api/auth/me');
      if (meRes.ok) {
        window.location.replace('/');
        return;
      }

      const res = await fetch('/api/auth/setup-status');
      const json = await res.json();
      if (json.success && json.data.needsSetup) {
        setupSection.classList.remove('hidden');
        loginSection.classList.add('hidden');
        showAlert('Welcome! Create the initial Administrator account to initialize your workspace.', 'info');
      } else {
        loginSection.classList.remove('hidden');
        setupSection.classList.add('hidden');
      }
    } catch {
      loginSection.classList.remove('hidden');
    }
  }

  const setupForm = document.getElementById('setup-form');
  if (setupForm) {
    setupForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearAlert();
      const btn = setupForm.querySelector('button[type="submit"]');
      btn.disabled = true;

      const payload = {
        organization_name: document.getElementById('setup-org').value.trim(),
        name: document.getElementById('setup-name').value.trim(),
        email: document.getElementById('setup-email').value.trim(),
        job_title: document.getElementById('setup-title').value.trim() || 'Operations Lead',
        password: document.getElementById('setup-password').value,
      };

      try {
        const res = await fetch('/api/auth/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
          const detailMsg = json.error?.details?.[0]?.message;
          showAlert(detailMsg || json.error?.message || 'Setup failed.');
          btn.disabled = false;
          return;
        }
        window.location.replace('/');
      } catch {
        showAlert('Network error while creating administrator account.');
        btn.disabled = false;
      }
    });
  }

  const loginForm = document.getElementById('login-form');
  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearAlert();
      const btn = loginForm.querySelector('button[type="submit"]');
      btn.disabled = true;

      const payload = {
        email: document.getElementById('login-email').value.trim(),
        password: document.getElementById('login-password').value,
      };

      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
          showAlert(json.error?.message || 'Invalid credentials.');
          btn.disabled = false;
          return;
        }
        window.location.replace('/');
      } catch {
        showAlert('Network error while signing in.');
        btn.disabled = false;
      }
    });
  }

  document.addEventListener('DOMContentLoaded', checkStatus);
})();
