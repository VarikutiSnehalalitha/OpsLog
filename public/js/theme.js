(function () {
  'use strict';

  const STORAGE_KEY = 'opslog_theme';
  const VALID_THEMES = ['galaxy', 'nature'];

  function getSavedTheme() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return VALID_THEMES.includes(saved) ? saved : 'galaxy';
    } catch {
      return 'galaxy';
    }
  }

  function applyTheme(theme) {
    const chosen = VALID_THEMES.includes(theme) ? theme : 'galaxy';
    document.documentElement.setAttribute('data-theme', chosen);
    try {
      localStorage.setItem(STORAGE_KEY, chosen);
    } catch {
      // ignore storage errors
    }
    window.dispatchEvent(new CustomEvent('opslog:theme-changed', { detail: { theme: chosen } }));
    return chosen;
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || getSavedTheme();
    const next = current === 'galaxy' ? 'nature' : 'galaxy';
    return applyTheme(next);
  }

  // Apply immediately before paint
  applyTheme(getSavedTheme());

  window.OpsLogTheme = {
    getSavedTheme,
    applyTheme,
    toggleTheme,
  };
})();
