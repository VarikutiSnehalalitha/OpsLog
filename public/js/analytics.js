(function () {
  'use strict';

  const { get, escapeHtml, priorityBadgeClass, statusBadgeClass, formatDurationHours, toast } = window.OpsLogApi;

  async function loadRecurring() {
    const start = document.getElementById('rec-start-date')?.value || '';
    const end = document.getElementById('rec-end-date')?.value || '';
    const params = new URLSearchParams();
    if (start) params.set('start_date', start);
    if (end) params.set('end_date', end);
    const qs = params.toString() ? `?${params.toString()}` : '';

    try {
      const [rec, resPerf] = await Promise.all([
        get(`/api/analytics/recurring${qs}`),
        get(`/api/analytics/resolution${qs}`),
      ]);
      renderInsights(rec.insights || []);
      renderClusters(rec.repeated_descriptions || []);
      renderCategories(rec.high_outstanding_categories || rec.frequent_categories || []);
      renderLongest(rec.longest_unresolved || []);
      renderReopened(rec.repeatedly_reopened || []);
      renderTeamPerf(resPerf.by_team_member || []);
    } catch (err) {
      toast(`Failed to load recurring intelligence: ${err.message}`, 'error');
    }
  }

  function renderInsights(insights) {
    const grid = document.getElementById('rec-insights-grid');
    if (!grid) return;
    if (!insights.length) {
      grid.innerHTML = `
        <div class="insight-card">
          <strong>Insufficient Historical Baseline</strong>
          <div class="card-subtitle" style="margin-top:4px;">Period comparisons appear automatically once prior-period operational records exist.</div>
        </div>`;
      return;
    }

    grid.innerHTML = insights
      .map(
        (ins) => `
        <div class="insight-card ${escapeHtml(ins.type || 'info')}">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:var(--text-muted);font-weight:700;">${escapeHtml(ins.category || 'Operational Insight')}</div>
          <div style="margin-top:4px;font-weight:500;">${escapeHtml(ins.message)}</div>
        </div>
      `
      )
      .join('');
  }

  function renderClusters(clusters) {
    const container = document.getElementById('rec-clusters-list');
    if (!container) return;
    if (!clusters.length) {
      container.innerHTML = `<div class="empty-state" style="padding:24px;">No repeated description clusters detected in this range.</div>`;
      return;
    }

    container.innerHTML = clusters
      .map(
        (c) => `
        <div style="border:1px solid var(--border-color);border-radius:10px;padding:12px;margin-bottom:10px;background:var(--bg-input);">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <strong>${escapeHtml(c.primary_category)} — ${c.occurrence_count} similar issues</strong>
            <span class="badge ${c.open_count > 0 ? 'badge-warning' : 'badge-resolved'}">${c.open_count} open</span>
          </div>
          <div style="font-size:12px;color:var(--text-muted);margin:6px 0;">Keywords: ${c.pattern_keywords.map(escapeHtml).join(', ')}</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            ${c.issues
              .map(
                (i) => `<button type="button" class="issue-link" data-issue-id="${escapeHtml(i.issue_id)}">${escapeHtml(i.issue_id)}</button>`
              )
              .join('')}
          </div>
        </div>
      `
      )
      .join('');

    container.querySelectorAll('.issue-link').forEach((btn) => {
      btn.addEventListener('click', () => {
        window.OpsLogProblems?.openDetail(btn.getAttribute('data-issue-id'));
      });
    });
  }

  function renderCategories(cats) {
    const tbody = document.getElementById('rec-categories-tbody');
    if (!tbody) return;
    if (!cats.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="empty-state">No category data for selected range.</td></tr>`;
      return;
    }
    tbody.innerHTML = cats
      .map(
        (c) => `
        <tr>
          <td><strong>${escapeHtml(c.category_name)}</strong></td>
          <td>${c.total}</td>
          <td><span class="badge ${c.open_total > 0 ? 'badge-outstanding' : 'badge-resolved'}">${c.open_total}</span></td>
          <td>${c.overdue > 0 ? `<span class="badge badge-overdue">${c.overdue}</span>` : '0'}</td>
          <td>${c.avg_resolution_hours}h</td>
        </tr>
      `
      )
      .join('');
  }

  function renderLongest(items) {
    const tbody = document.getElementById('rec-longest-tbody');
    if (!tbody) return;
    if (!items.length) {
      tbody.innerHTML = `<tr><td colspan="4" class="empty-state">No unresolved problems.</td></tr>`;
      return;
    }
    tbody.innerHTML = items
      .map(
        (p) => `
        <tr>
          <td><button type="button" class="issue-link" data-issue-id="${escapeHtml(p.issue_id)}">${escapeHtml(p.issue_id)}</button></td>
          <td class="desc-cell" title="${escapeHtml(p.description)}">${escapeHtml(p.description)}</td>
          <td><span class="badge ${priorityBadgeClass(p.priority)}">${escapeHtml(p.priority)}</span></td>
          <td><span class="badge ${p.is_overdue ? 'badge-overdue' : 'badge-medium'}">${formatDurationHours(p.elapsed_hours)}</span></td>
        </tr>
      `
      )
      .join('');
    tbody.querySelectorAll('.issue-link').forEach((b) =>
      b.addEventListener('click', () => window.OpsLogProblems?.openDetail(b.getAttribute('data-issue-id')))
    );
  }

  function renderReopened(items) {
    const tbody = document.getElementById('rec-reopened-tbody');
    if (!tbody) return;
    if (!items.length) {
      tbody.innerHTML = `<tr><td colspan="4" class="empty-state">No reopened issues recorded.</td></tr>`;
      return;
    }
    tbody.innerHTML = items
      .map(
        (p) => `
        <tr>
          <td><button type="button" class="issue-link" data-issue-id="${escapeHtml(p.issue_id)}">${escapeHtml(p.issue_id)}</button></td>
          <td class="desc-cell" title="${escapeHtml(p.description)}">${escapeHtml(p.description)}</td>
          <td><span class="badge badge-critical">${p.reopen_count}x</span></td>
          <td><span class="badge ${statusBadgeClass(p.status)}">${escapeHtml(p.status)}</span></td>
        </tr>
      `
      )
      .join('');
    tbody.querySelectorAll('.issue-link').forEach((b) =>
      b.addEventListener('click', () => window.OpsLogProblems?.openDetail(b.getAttribute('data-issue-id')))
    );
  }

  function renderTeamPerf(members) {
    const tbody = document.getElementById('rec-team-tbody');
    if (!tbody) return;
    if (!members.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="empty-state">No team members found.</td></tr>`;
      return;
    }
    tbody.innerHTML = members
      .map(
        (m) => `
        <tr>
          <td><strong>${escapeHtml(m.name)}</strong></td>
          <td>${escapeHtml(m.role)}</td>
          <td>${m.assigned_total}</td>
          <td>${m.open_assigned}</td>
          <td><span class="badge badge-resolved">${m.resolved_count}</span></td>
          <td>${m.avg_resolution_hours}h</td>
        </tr>
      `
      )
      .join('');
  }

  function init() {
    document.getElementById('rec-refresh-btn')?.addEventListener('click', loadRecurring);
  }

  window.OpsLogAnalytics = {
    init,
    load: loadRecurring,
  };
})();
