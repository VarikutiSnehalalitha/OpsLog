(function () {
  'use strict';

  const { get, escapeHtml, formatDateTime, priorityBadgeClass, statusBadgeClass, slaBadgeClass, toast } =
    window.OpsLogApi;

  function buildReportQuery() {
    const p = new URLSearchParams();
    const type = document.getElementById('rep-type')?.value || 'all';
    const cat = document.getElementById('rep-category')?.value || '';
    const prio = document.getElementById('rep-priority')?.value || '';
    const start = document.getElementById('rep-start')?.value || '';
    const end = document.getElementById('rep-end')?.value || '';

    p.set('report_type', type);
    if (cat) p.set('category_id', cat);
    if (prio) p.set('priority', prio);
    if (start) p.set('start_date', start);
    if (end) p.set('end_date', end);
    return p.toString();
  }

  function setCategories(categories) {
    const sel = document.getElementById('rep-category');
    if (!sel) return;
    sel.innerHTML = `<option value="">All Categories</option>` +
      categories.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  }

  async function loadPreview() {
    const qs = buildReportQuery();
    try {
      const data = await get(`/api/reports/summary?${qs}`);
      renderSummary(data);
      renderPreviewTable(data);
    } catch (err) {
      toast(`Failed to generate preview: ${err.message}`, 'error');
    }
  }

  function renderSummary(data) {
    const strip = document.getElementById('rep-summary-strip');
    if (!strip) return;
    const k = data.overview.kpis;
    const p = data.overview.performance;
    strip.innerHTML = `
      <div class="perf-pill"><div class="perf-pill-label">Total in Scope</div><div class="perf-pill-val">${k.total_problems}</div></div>
      <div class="perf-pill"><div class="perf-pill-label">Open Issues</div><div class="perf-pill-val">${k.outstanding + k.in_progress + k.on_hold}</div></div>
      <div class="perf-pill"><div class="perf-pill-label">Resolved</div><div class="perf-pill-val">${k.resolved}</div></div>
      <div class="perf-pill"><div class="perf-pill-label">Overdue</div><div class="perf-pill-val">${k.overdue_issues}</div></div>
      <div class="perf-pill"><div class="perf-pill-label">Resolution Rate</div><div class="perf-pill-val">${p.resolution_rate_pct}%</div></div>
      <div class="perf-pill"><div class="perf-pill-label">Avg Resolution</div><div class="perf-pill-val">${p.avg_resolution_hours}h</div></div>
    `;
  }

  function renderPreviewTable(data) {
    const type = data.filters.report_type;
    const thead = document.getElementById('rep-preview-thead');
    const tbody = document.getElementById('rep-preview-tbody');
    const countBadge = document.getElementById('rep-preview-count');

    if (type === 'team_performance') {
      const rows = data.resolution.by_team_member || [];
      countBadge.textContent = `${rows.length} members`;
      thead.innerHTML = `<tr><th>Member</th><th>Role</th><th>Assigned</th><th>Open</th><th>Resolved</th><th>Avg Hours</th></tr>`;
      tbody.innerHTML = rows
        .map(
          (m) => `
          <tr>
            <td><strong>${escapeHtml(m.name)}</strong></td>
            <td>${escapeHtml(m.role)}</td>
            <td>${m.assigned_total}</td>
            <td>${m.open_assigned}</td>
            <td>${m.resolved_count}</td>
            <td>${m.avg_resolution_hours}h</td>
          </tr>
        `
        )
        .join('');
      return;
    }

    if (type === 'category') {
      const cats = data.categories || [];
      countBadge.textContent = `${cats.length} categories`;
      thead.innerHTML = `<tr><th>Category</th><th>Total</th><th>Outstanding</th><th>In Progress</th><th>Resolved</th><th>Overdue</th><th>Avg Hours</th></tr>`;
      tbody.innerHTML = cats
        .map(
          (c) => `
          <tr>
            <td><strong>${escapeHtml(c.category_name)}</strong></td>
            <td>${c.total}</td>
            <td>${c.outstanding}</td>
            <td>${c.in_progress}</td>
            <td>${c.resolved}</td>
            <td>${c.overdue}</td>
            <td>${c.avg_resolution_hours}h</td>
          </tr>
        `
        )
        .join('');
      return;
    }

    const records = data.preview_records || [];
    countBadge.textContent = `${data.record_count} record(s)`;
    thead.innerHTML = `<tr><th>Issue ID</th><th>Description</th><th>Category</th><th>Priority</th><th>Status</th><th>SLA</th><th>Reporter</th><th>Reported</th></tr>`;

    if (!records.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-state">No records match the selected report parameters.</td></tr>`;
      return;
    }

    tbody.innerHTML = records
      .map(
        (r) => `
        <tr>
          <td style="font-family:monospace;font-weight:700;">${escapeHtml(r.issue_id)}</td>
          <td class="desc-cell">${escapeHtml(r.description)}</td>
          <td>${escapeHtml(r.category_name)}</td>
          <td><span class="badge ${priorityBadgeClass(r.priority)}">${escapeHtml(r.priority)}</span></td>
          <td><span class="badge ${statusBadgeClass(r.status)}">${escapeHtml(r.status)}</span></td>
          <td><span class="badge ${slaBadgeClass(r.sla_status)}">${escapeHtml(r.sla_status)}</span></td>
          <td>${escapeHtml(r.reporter_name)}</td>
          <td>${formatDateTime(r.created_at)}</td>
        </tr>
      `
      )
      .join('');
  }

  function init() {
    document.getElementById('rep-preview-btn')?.addEventListener('click', loadPreview);
    ['rep-type', 'rep-category', 'rep-priority', 'rep-start', 'rep-end'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', loadPreview);
    });

    document.getElementById('rep-download-csv')?.addEventListener('click', () => {
      window.open(`/api/reports/csv?${buildReportQuery()}`, '_blank');
    });

    document.getElementById('rep-download-pdf')?.addEventListener('click', () => {
      window.open(`/api/reports/pdf?${buildReportQuery()}`, '_blank');
    });
  }

  window.OpsLogReports = {
    init,
    setCategories,
    load: loadPreview,
  };
})();
