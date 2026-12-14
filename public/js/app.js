(function () {
  'use strict';

  const { get, post, patch, del, setCsrfToken, escapeHtml, formatDateTime, toast } = window.OpsLogApi;

  let currentUser = null;
  let categories = [];
  let members = [];
  let appSettings = {};

  const VIEW_TITLES = {
    dashboard: 'Executive Dashboard',
    problems: 'Problem Management Workspace',
    analytics: 'Recurring Issue Intelligence',
    reports: 'Reporting & Exports',
    team: 'Team Workspace',
    settings: 'Settings & SLA Configuration',
  };

  function switchView(viewName) {
    document.querySelectorAll('.nav-item').forEach((item) => {
      item.classList.toggle('active', item.getAttribute('data-view') === viewName);
    });
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${viewName}`);
    });
    const titleEl = document.getElementById('topbar-title');
    if (titleEl) titleEl.textContent = VIEW_TITLES[viewName] || 'OpsLog Pro';
    document.getElementById('sidebar')?.classList.remove('open');

    if (viewName === 'dashboard') window.OpsLogDashboard?.load();
    else if (viewName === 'problems') window.OpsLogProblems?.load();
    else if (viewName === 'analytics') window.OpsLogAnalytics?.load();
    else if (viewName === 'reports') window.OpsLogReports?.load();
    else if (viewName === 'team') loadTeamView();
    else if (viewName === 'settings') loadSettingsView();
  }

  function updateThemeLabel() {
    const cur = document.documentElement.getAttribute('data-theme') || 'galaxy';
    const lbl = document.getElementById('theme-label');
    if (lbl) lbl.textContent = cur === 'galaxy' ? 'Galaxy' : 'Nature';
  }

  async function refreshSharedData() {
    const [catRes, teamRes, setRes] = await Promise.all([
      get('/api/settings/categories'),
      get('/api/team'),
      get('/api/settings'),
    ]);
    categories = catRes.categories || [];
    members = teamRes.members || [];
    appSettings = setRes.settings || {};

    const orgSub = document.getElementById('org-subtitle');
    if (orgSub && appSettings.organization_name) {
      orgSub.textContent = appSettings.organization_name;
    }

    window.OpsLogProblems?.setContext({ user: currentUser, categories, members });
    window.OpsLogReports?.setCategories(categories);
  }

  async function loadTeamView() {
    try {
      await refreshSharedData();
      const tbody = document.getElementById('team-tbody');
      const capLbl = document.getElementById('team-capacity-label');
      const activeCount = members.filter((m) => m.is_active).length;
      const cap = appSettings.team_capacity || '12';
      if (capLbl) capLbl.textContent = `${activeCount} active of ${cap} configured team seats`;

      if (!tbody) return;
      const isAdmin = currentUser?.role === 'Administrator';

      tbody.innerHTML = members
        .map(
          (m) => `
          <tr>
            <td>
              <div style="display:flex;align-items:center;gap:10px;">
                <div class="avatar" style="background:${escapeHtml(m.avatar_color || '#B7A4FF')};">${escapeHtml(initials(m.name))}</div>
                <div>
                  <div style="font-weight:600;">${escapeHtml(m.name)}</div>
                  ${m.email ? `<div class="form-help">${escapeHtml(m.email)}</div>` : ''}
                </div>
              </div>
            </td>
            <td><span class="badge ${m.role === 'Administrator' ? 'badge-critical' : 'badge-medium'}">${escapeHtml(m.role)}</span></td>
            <td>${escapeHtml(m.job_title || '—')}</td>
            <td>${m.open_assigned_count || 0}</td>
            <td>${m.resolved_count || 0}</td>
            <td><span class="badge ${m.is_active ? 'badge-resolved' : 'badge-on-hold'}">${m.is_active ? 'Active' : 'Inactive'}</span></td>
            ${
              isAdmin
                ? `
              <td>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="btn btn-secondary btn-sm team-edit-btn" data-id="${m.id}">Edit</button>
                  ${
                    m.id !== currentUser.id && m.is_active
                      ? `<button type="button" class="btn btn-danger btn-sm team-deact-btn" data-id="${m.id}">Deactivate</button>`
                      : ''
                  }
                  ${
                    !m.is_active
                      ? `<button type="button" class="btn btn-success btn-sm team-react-btn" data-id="${m.id}">Reactivate</button>`
                      : ''
                  }
                </div>
              </td>
            `
                : ''
            }
          </tr>
        `
        )
        .join('');

      tbody.querySelectorAll('.team-edit-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const m = members.find((x) => String(x.id) === btn.getAttribute('data-id'));
          if (m) openMemberModal(m);
        });
      });

      tbody.querySelectorAll('.team-deact-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await del(`/api/team/${btn.getAttribute('data-id')}`);
            toast('Team member deactivated.', 'success');
            loadTeamView();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });

      tbody.querySelectorAll('.team-react-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await patch(`/api/team/${btn.getAttribute('data-id')}`, { is_active: true });
            toast('Team member reactivated.', 'success');
            loadTeamView();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function openMemberModal(member = null) {
    document.getElementById('member-form')?.reset();
    document.getElementById('mem-id').value = member ? String(member.id) : '';
    document.getElementById('member-modal-title').textContent = member ? `Edit ${member.name}` : 'Add Team Member';
    const pwdInput = document.getElementById('mem-password');
    const pwdHint = document.getElementById('mem-pwd-hint');

    if (member) {
      document.getElementById('mem-name').value = member.name || '';
      document.getElementById('mem-email').value = member.email || '';
      document.getElementById('mem-role').value = member.role || 'Team Member';
      document.getElementById('mem-title').value = member.job_title || '';
      pwdInput.required = false;
      pwdHint.textContent = '(leave blank to keep unchanged)';
    } else {
      pwdInput.required = true;
      pwdHint.textContent = '(required, min 8 chars)';
    }

    document.getElementById('member-modal-backdrop')?.classList.add('open');
  }

  async function loadSettingsView() {
    if (currentUser?.role !== 'Administrator') return;
    try {
      const [setRes, slaRes, catRes, bakRes] = await Promise.all([
        get('/api/settings'),
        get('/api/settings/sla'),
        get('/api/settings/categories?include_inactive=true'),
        get('/api/settings/backups'),
      ]);

      const s = setRes.settings || {};
      document.getElementById('set-org-name').value = s.organization_name || '';
      document.getElementById('set-capacity').value = s.team_capacity || '12';
      document.getElementById('set-dup-threshold').value = s.duplicate_threshold || '0.25';

      const slaContainer = document.getElementById('sla-inputs-list');
      slaContainer.innerHTML = (slaRes.targets || [])
        .map(
          (t) => `
          <div class="form-group">
            <label class="form-label">${escapeHtml(t.priority)} Target (Hours)</label>
            <input class="form-control sla-hours-input" data-priority="${escapeHtml(t.priority)}" type="number" min="1" max="720" value="${t.target_hours}" required />
          </div>
          <div class="form-group">
            <label class="form-label">${escapeHtml(t.priority)} Warning (%)</label>
            <input class="form-control sla-warn-input" data-priority="${escapeHtml(t.priority)}" type="number" min="10" max="99" value="${t.warning_threshold_pct}" required />
          </div>
        `
        )
        .join('');

      const catList = document.getElementById('settings-categories-list');
      catList.innerHTML = (catRes.categories || [])
        .map(
          (c) => `
          <div class="attachment-item">
            <div style="min-width:0;">
              <strong>${escapeHtml(c.name)}</strong>
              <span class="badge ${c.is_active ? 'badge-resolved' : 'badge-on-hold'}" style="margin-left:6px;">${c.is_active ? 'Active' : 'Disabled'}</span>
              <div class="form-help">${escapeHtml((c.subcategories || []).join(', ') || 'No subcategories')}</div>
            </div>
            <button type="button" class="btn btn-secondary btn-sm cat-toggle-btn" data-id="${c.id}" data-active="${c.is_active ? '1' : '0'}">
              ${c.is_active ? 'Disable' : 'Enable'}
            </button>
          </div>
        `
        )
        .join('');

      catList.querySelectorAll('.cat-toggle-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const isActive = btn.getAttribute('data-active') === '1';
          try {
            await patch(`/api/settings/categories/${btn.getAttribute('data-id')}`, { is_active: !isActive });
            toast('Category updated.', 'success');
            await refreshSharedData();
            loadSettingsView();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });

      const bakList = document.getElementById('settings-backups-list');
      const backups = bakRes.backups || [];
      bakList.innerHTML = backups.length
        ? backups
            .map(
              (b) => `
            <div class="attachment-item">
              <div style="min-width:0;">
                <div style="font-family:monospace;font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(b.filename)}</div>
                <div class="form-help">${Math.max(1, Math.round(b.sizeBytes / 1024))} KB &bull; ${formatDateTime(b.createdAt)}</div>
              </div>
            </div>
          `
            )
            .join('')
        : '<div class="form-help">No database backups created yet.</div>';
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function initials(name) {
    return String(name || 'OP')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0] || '')
      .join('')
      .toUpperCase();
  }

  async function bootstrap() {
    updateThemeLabel();

    try {
      const me = await get('/api/auth/me');
      currentUser = me.user;
      setCsrfToken(me.csrfToken);
    } catch {
      window.location.replace('/login');
      return;
    }

    // Apply user identity
    document.getElementById('user-name-label').textContent = currentUser.name;
    document.getElementById('user-role-label').textContent = currentUser.role;
    const av = document.getElementById('user-avatar');
    av.textContent = initials(currentUser.name);
    av.style.background = currentUser.avatar_color || '#B7A4FF';

    if (currentUser.role !== 'Administrator') {
      document.querySelectorAll('.admin-only').forEach((el) => el.classList.add('hidden'));
    }

    // Bind navigation
    document.querySelectorAll('#main-nav .nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.getAttribute('data-view')));
    });

    document.getElementById('mobile-menu-btn')?.addEventListener('click', () => {
      document.getElementById('sidebar')?.classList.toggle('open');
    });

    document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
      window.OpsLogTheme.toggleTheme();
      updateThemeLabel();
    });

    document.getElementById('logout-btn')?.addEventListener('click', async () => {
      try {
        await post('/api/auth/logout', {});
      } finally {
        window.location.replace('/login');
      }
    });

    document.getElementById('sidebar-report-btn')?.addEventListener('click', () => window.OpsLogProblems?.openReportModal());
    document.getElementById('topbar-report-btn')?.addEventListener('click', () => window.OpsLogProblems?.openReportModal());

    // Global search
    document.getElementById('global-search-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        switchView('problems');
        window.OpsLogProblems?.applySearch(e.target.value.trim());
      }
    });

    // Modal close buttons & backdrop click
    document.querySelectorAll('.modal-close').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-close');
        if (target) document.getElementById(target)?.classList.remove('open');
      });
    });

    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd) bd.classList.remove('open');
      });
    });

    // Team modal handlers
    document.getElementById('team-add-btn')?.addEventListener('click', () => openMemberModal(null));
    document.getElementById('member-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = document.getElementById('mem-id').value;
      const payload = {
        name: document.getElementById('mem-name').value.trim(),
        email: document.getElementById('mem-email').value.trim(),
        role: document.getElementById('mem-role').value,
        job_title: document.getElementById('mem-title').value.trim(),
      };
      const pwd = document.getElementById('mem-password').value;
      if (pwd) payload.password = pwd;

      try {
        if (id) {
          await patch(`/api/team/${id}`, payload);
          toast('Team member updated.', 'success');
        } else {
          await post('/api/team', payload);
          toast('Team member added.', 'success');
        }
        document.getElementById('member-modal-backdrop')?.classList.remove('open');
        loadTeamView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // Settings forms
    document.getElementById('settings-general-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await patch('/api/settings', {
          organization_name: document.getElementById('set-org-name').value.trim(),
          team_capacity: Number(document.getElementById('set-capacity').value),
          duplicate_threshold: Number(document.getElementById('set-dup-threshold').value),
        });
        toast('Workspace settings saved.', 'success');
        refreshSharedData();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('settings-sla-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const hoursInputs = Array.from(document.querySelectorAll('.sla-hours-input'));
      const warnInputs = Array.from(document.querySelectorAll('.sla-warn-input'));
      const targets = hoursInputs.map((h) => {
        const prio = h.getAttribute('data-priority');
        const warn = warnInputs.find((w) => w.getAttribute('data-priority') === prio);
        return {
          priority: prio,
          target_hours: Number(h.value),
          warning_threshold_pct: Number(warn?.value || 80),
        };
      });
      try {
        await patch('/api/settings/sla', { targets });
        toast('SLA targets updated.', 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('cat-add-btn')?.addEventListener('click', () => {
      document.getElementById('category-form')?.reset();
      document.getElementById('category-modal-backdrop')?.classList.add('open');
    });

    document.getElementById('category-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const subsRaw = document.getElementById('cat-subs').value;
      const subcategories = subsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      try {
        await post('/api/settings/categories', {
          name: document.getElementById('cat-name').value.trim(),
          description: document.getElementById('cat-desc').value.trim(),
          subcategories,
        });
        document.getElementById('category-modal-backdrop')?.classList.remove('open');
        toast('Category created.', 'success');
        await refreshSharedData();
        loadSettingsView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('backup-create-btn')?.addEventListener('click', async () => {
      try {
        const res = await post('/api/settings/backups', { label: 'admin' });
        toast(`Backup created: ${res.backup.filename}`, 'success');
        loadSettingsView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // Initialize feature modules
    window.OpsLogDashboard?.init();
    window.OpsLogProblems?.init();
    window.OpsLogAnalytics?.init();
    window.OpsLogReports?.init();

    await refreshSharedData();

    window.OpsLogNotifications?.init({
      onProblemEvent: () => {
        if (document.getElementById('view-dashboard')?.classList.contains('active')) {
          window.OpsLogDashboard?.load();
        }
        if (document.getElementById('view-problems')?.classList.contains('active')) {
          window.OpsLogProblems?.load();
        }
      },
    });

    if (window.lucide) window.lucide.createIcons();
    switchView('dashboard');
  }

  window.OpsLogApp = {
    switchView,
  };

  document.addEventListener('DOMContentLoaded', bootstrap);
})();
