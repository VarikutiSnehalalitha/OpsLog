(function () {
  'use strict';

  const { get, escapeHtml, priorityBadgeClass, statusBadgeClass, slaBadgeClass, slaDisplayLabel, toast } =
    window.OpsLogApi;

  const charts = {};
  let currentTrendMode = 'daily';
  let lastTrendsData = null;

  function themeVars() {
    const cs = getComputedStyle(document.documentElement);
    const v = (name, fb) => cs.getPropertyValue(name).trim() || fb;
    return {
      text: v('--text-primary', '#F3F4FF'),
      muted: v('--text-muted', '#A4ADCA'),
      border: v('--border-color', '#29365C'),
      c1: v('--chart-1', '#B7A4FF'),
      c2: v('--chart-2', '#8170EA'),
      c3: v('--chart-3', '#8EE0C1'),
      c4: v('--chart-4', '#89B8FF'),
      c5: v('--chart-5', '#F7C97E'),
      c6: v('--chart-6', '#FF8A9E'),
    };
  }

  function getRangeParams() {
    const preset = document.getElementById('dash-range-preset')?.value || '30';
    const startEl = document.getElementById('dash-start-date');
    const endEl = document.getElementById('dash-end-date');

    if (preset === 'all') return '';
    if (preset === 'custom') {
      const p = new URLSearchParams();
      if (startEl?.value) p.set('start_date', startEl.value);
      if (endEl?.value) p.set('end_date', endEl.value);
      return p.toString() ? `?${p.toString()}` : '';
    }

    const days = Number(preset);
    if (Number.isFinite(days) && days > 0) {
      const start = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
      return `?start_date=${encodeURIComponent(start)}`;
    }
    return '';
  }

  async function loadDashboard() {
    const qs = getRangeParams();
    try {
      const [overview, catData, trends, resolution, queue] = await Promise.all([
        get(`/api/analytics/overview${qs}`),
        get(`/api/analytics/categories${qs}`),
        get(`/api/analytics/trends${qs}`),
        get(`/api/analytics/resolution${qs}`),
        get('/api/problems?status=open&sort_by=priority&sort_dir=asc&limit=8'),
      ]);

      renderKpis(overview);
      lastTrendsData = trends;
      renderAllCharts(overview, catData.categories || [], trends, resolution);
      renderAttentionQueue(queue.items || []);
    } catch (err) {
      toast(`Failed to load dashboard: ${err.message}`, 'error');
    }
  }

  function renderKpis(overview) {
    const k = overview.kpis;
    const p = overview.performance;

    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(val);
    };

    set('kpi-total', k.total_problems);
    set('kpi-outstanding', k.outstanding);
    set('kpi-in-progress', k.in_progress);
    set('kpi-resolved', k.resolved);
    set('kpi-critical', k.critical_issues);
    set('kpi-overdue', k.overdue_issues);

    set('perf-res-rate', `${p.resolution_rate_pct}%`);
    set('perf-avg-time', `${p.avg_resolution_hours}h`);
    set('perf-sla-rate', `${p.sla_compliance_rate_pct}%`);
    set('perf-today', p.todays_reports);
    set('perf-week', p.this_weeks_reports);
    set('perf-month', p.this_months_reports);
  }

  function destroyChart(key) {
    if (charts[key]) {
      charts[key].destroy();
      delete charts[key];
    }
  }

  function renderAllCharts(overview, categories, trends, resolution) {
    if (typeof window.Chart !== 'function') return;
    const tv = themeVars();

    // Common defaults
    const gridOpts = { color: tv.border, drawBorder: false };
    const tickOpts = { color: tv.muted, font: { size: 11 } };

    // 1. Problems by Category
    destroyChart('categories');
    const catCtx = document.getElementById('chart-categories');
    if (catCtx) {
      charts.categories = new window.Chart(catCtx, {
        type: 'bar',
        data: {
          labels: categories.map((c) => c.category_name),
          datasets: [
            {
              label: 'Open',
              data: categories.map((c) => c.open_total),
              backgroundColor: tv.c5,
              borderRadius: 6,
            },
            {
              label: 'Resolved',
              data: categories.map((c) => c.resolved),
              backgroundColor: tv.c3,
              borderRadius: 6,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { labels: { color: tv.text } } },
          scales: {
            x: { stacked: true, grid: { display: false }, ticks: tickOpts },
            y: { stacked: true, beginAtZero: true, grid: gridOpts, ticks: { ...tickOpts, precision: 0 } },
          },
        },
      });
    }

    // 2. Outstanding vs Resolved
    destroyChart('statusSplit');
    const statusCtx = document.getElementById('chart-status-split');
    if (statusCtx) {
      const s = overview.distributions.status;
      charts.statusSplit = new window.Chart(statusCtx, {
        type: 'doughnut',
        data: {
          labels: ['Outstanding', 'In Progress', 'On Hold', 'Resolved'],
          datasets: [
            {
              data: [s.Outstanding || 0, s['In Progress'] || 0, s['On Hold'] || 0, s.Resolved || 0],
              backgroundColor: [tv.c5, tv.c4, tv.c2, tv.c3],
              borderWidth: 0,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '64%',
          plugins: { legend: { position: 'right', labels: { color: tv.text, padding: 14 } } },
        },
      });
    }

    // 3. Trends (Daily / Weekly / Monthly)
    renderTrendChart(trends);

    // 4. Priority Distribution
    destroyChart('priorities');
    const prioCtx = document.getElementById('chart-priorities');
    if (prioCtx) {
      const pr = overview.distributions.priority;
      charts.priorities = new window.Chart(prioCtx, {
        type: 'bar',
        data: {
          labels: ['Critical', 'High', 'Medium', 'Low'],
          datasets: [
            {
              label: 'Problems',
              data: [pr.Critical || 0, pr.High || 0, pr.Medium || 0, pr.Low || 0],
              backgroundColor: [tv.c6, tv.c5, tv.c4, tv.c1],
              borderRadius: 8,
            },
          ],
        },
        options: {
          indexAxis: 'y',
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            x: { beginAtZero: true, grid: gridOpts, ticks: { ...tickOpts, precision: 0 } },
            y: { grid: { display: false }, ticks: tickOpts },
          },
        },
      });
    }

    // 5. Resolution Performance (Target vs Avg Actual Hours)
    destroyChart('resolution');
    const resCtx = document.getElementById('chart-resolution');
    if (resCtx) {
      const byPrio = resolution.by_priority || [];
      charts.resolution = new window.Chart(resCtx, {
        type: 'bar',
        data: {
          labels: byPrio.map((r) => r.priority),
          datasets: [
            {
              label: 'SLA Target (h)',
              data: byPrio.map((r) => r.target_hours),
              backgroundColor: tv.c2,
              borderRadius: 6,
            },
            {
              label: 'Avg Actual (h)',
              data: byPrio.map((r) => r.avg_resolution_hours),
              backgroundColor: tv.c3,
              borderRadius: 6,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { labels: { color: tv.text } } },
          scales: {
            x: { grid: { display: false }, ticks: tickOpts },
            y: { beginAtZero: true, grid: gridOpts, ticks: tickOpts },
          },
        },
      });
    }
  }

  function renderTrendChart(trends) {
    if (!trends || typeof window.Chart !== 'function') return;
    const tv = themeVars();
    const series = trends[currentTrendMode] || [];

    destroyChart('trends');
    const ctx = document.getElementById('chart-trends');
    if (!ctx) return;

    charts.trends = new window.Chart(ctx, {
      type: 'line',
      data: {
        labels: series.map((s) => s.label),
        datasets: [
          {
            label: 'Reported',
            data: series.map((s) => s.reported),
            borderColor: tv.c1,
            backgroundColor: 'rgba(183, 164, 255, 0.16)',
            fill: true,
            tension: 0.32,
          },
          {
            label: 'Resolved',
            data: series.map((s) => s.resolved),
            borderColor: tv.c3,
            backgroundColor: 'rgba(142, 224, 193, 0.14)',
            fill: true,
            tension: 0.32,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { labels: { color: tv.text } } },
        scales: {
          x: { grid: { display: false }, ticks: { color: tv.muted, font: { size: 11 } } },
          y: { beginAtZero: true, grid: { color: tv.border }, ticks: { color: tv.muted, precision: 0 } },
        },
      },
    });
  }

  function renderAttentionQueue(items) {
    const tbody = document.getElementById('dash-attention-tbody');
    if (!tbody) return;

    if (!items.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-state">No open operational issues right now.</td></tr>`;
      return;
    }

    tbody.innerHTML = items
      .map(
        (p) => `
        <tr>
          <td><button type="button" class="issue-link" data-issue-id="${escapeHtml(p.issue_id)}">${escapeHtml(p.issue_id)}</button></td>
          <td class="desc-cell" title="${escapeHtml(p.description)}">${escapeHtml(p.description)}</td>
          <td>${escapeHtml(p.category_name)}</td>
          <td><span class="badge ${priorityBadgeClass(p.priority)}">${escapeHtml(p.priority)}</span></td>
          <td><span class="badge ${statusBadgeClass(p.status)}">${escapeHtml(p.status)}</span></td>
          <td><span class="badge ${slaBadgeClass(p.sla_status)}">${escapeHtml(slaDisplayLabel(p))}</span></td>
          <td>${escapeHtml(p.assigned_to_name || 'Unassigned')}</td>
        </tr>
      `
      )
      .join('');

    tbody.querySelectorAll('.issue-link').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (window.OpsLogProblems) window.OpsLogProblems.openDetail(btn.getAttribute('data-issue-id'));
      });
    });
  }

  function init() {
    const preset = document.getElementById('dash-range-preset');
    const startEl = document.getElementById('dash-start-date');
    const endEl = document.getElementById('dash-end-date');

    if (preset) {
      preset.addEventListener('change', () => {
        const isCustom = preset.value === 'custom';
        startEl?.classList.toggle('hidden', !isCustom);
        endEl?.classList.toggle('hidden', !isCustom);
        if (!isCustom) loadDashboard();
      });
    }

    document.getElementById('dash-refresh-btn')?.addEventListener('click', loadDashboard);
    document.getElementById('dash-view-all-btn')?.addEventListener('click', () => {
      window.OpsLogApp?.switchView('problems');
    });

    document.querySelectorAll('.trend-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.trend-tab').forEach((t) => t.classList.remove('active', 'btn-primary'));
        tab.classList.add('active', 'btn-primary');
        currentTrendMode = tab.getAttribute('data-trend') || 'daily';
        if (lastTrendsData) renderTrendChart(lastTrendsData);
      });
    });

    window.addEventListener('opslog:theme-changed', () => {
      if (document.getElementById('view-dashboard')?.classList.contains('active')) {
        loadDashboard();
      }
    });
  }

  window.OpsLogDashboard = {
    init,
    load: loadDashboard,
  };
})();
