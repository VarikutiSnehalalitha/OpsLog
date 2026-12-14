(function () {
  'use strict';

  let csrfToken = null;

  function setCsrfToken(token) {
    csrfToken = token || null;
  }

  function getCsrfToken() {
    return csrfToken;
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function formatDurationHours(hours) {
    if (hours === null || hours === undefined || Number.isNaN(Number(hours))) return '—';
    const h = Number(hours);
    const abs = Math.abs(h);
    if (abs < 1) return `${Math.round(abs * 60)}m`;
    if (abs >= 24) return `${(abs / 24).toFixed(1)}d`;
    return `${abs.toFixed(1)}h`;
  }

  function priorityBadgeClass(priority) {
    const p = String(priority || '').toLowerCase();
    if (p === 'critical') return 'badge-critical';
    if (p === 'high') return 'badge-high';
    if (p === 'medium') return 'badge-medium';
    return 'badge-low';
  }

  function statusBadgeClass(status) {
    const s = String(status || '').toLowerCase().replace(/\s+/g, '-');
    if (s === 'outstanding') return 'badge-outstanding';
    if (s === 'in-progress') return 'badge-in-progress';
    if (s === 'on-hold') return 'badge-on-hold';
    return 'badge-resolved';
  }

  function slaBadgeClass(slaStatus) {
    if (slaStatus === 'Overdue' || slaStatus === 'Breached') return 'badge-overdue';
    if (slaStatus === 'Approaching') return 'badge-approaching';
    return 'badge-ontrack';
  }

  function slaDisplayLabel(problem) {
    if (!problem) return '';
    if (problem.status === 'Resolved') {
      return problem.sla_status === 'Breached' ? 'SLA Breached' : 'SLA Met';
    }
    if (problem.is_overdue) {
      return `Overdue ${formatDurationHours(problem.remaining_hours)}`;
    }
    return `${formatDurationHours(problem.remaining_hours)} left`;
  }

  function toast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 4200);
  }

  async function request(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = { ...(options.headers || {}) };
    const isFormData = options.body instanceof FormData;

    if (!isFormData && options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    if (method !== 'GET' && method !== 'HEAD' && csrfToken) {
      headers['X-CSRF-Token'] = csrfToken;
    }

    const res = await fetch(url, {
      method,
      headers,
      body: isFormData ? options.body : options.body ? JSON.stringify(options.body) : undefined,
      credentials: 'same-origin',
    });

    if (res.status === 401 && !url.includes('/api/auth/')) {
      window.location.replace('/login');
      throw new Error('Authentication required');
    }

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = await res.json();
      if (!res.ok || !json.success) {
        const msg = json.error?.details?.[0]?.message || json.error?.message || `Request failed (${res.status})`;
        const err = new Error(msg);
        err.status = res.status;
        err.code = json.error?.code;
        throw err;
      }
      return json.data;
    }

    if (!res.ok) {
      throw new Error(`Request failed (${res.status})`);
    }
    return res;
  }

  window.OpsLogApi = {
    setCsrfToken,
    getCsrfToken,
    escapeHtml,
    formatDateTime,
    formatDurationHours,
    priorityBadgeClass,
    statusBadgeClass,
    slaBadgeClass,
    slaDisplayLabel,
    toast,
    request,
    get: (url) => request(url, { method: 'GET' }),
    post: (url, body) => request(url, { method: 'POST', body }),
    patch: (url, body) => request(url, { method: 'PATCH', body }),
    del: (url) => request(url, { method: 'DELETE' }),
  };
})();
