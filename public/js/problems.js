(function () {
  'use strict';

  const {
    get,
    post,
    patch,
    del,
    escapeHtml,
    formatDateTime,
    formatDurationHours,
    priorityBadgeClass,
    statusBadgeClass,
    slaBadgeClass,
    slaDisplayLabel,
    toast,
  } = window.OpsLogApi;

  let currentPage = 1;
  let totalPages = 1;
  let currentItems = [];
  const selectedIds = new Set();
  let categoriesCache = [];
  let membersCache = [];
  let currentUser = null;
  let dupTimer = null;

  function setContext({ user, categories, members }) {
    if (user) currentUser = user;
    if (categories) categoriesCache = categories;
    if (members) membersCache = members;
    populateDropdowns();
  }

  function populateDropdowns() {
    const fCat = document.getElementById('f-category');
    const rpCat = document.getElementById('rp-category');
    const fAss = document.getElementById('f-assigned');
    const fRep = document.getElementById('f-reporter');
    const rpAss = document.getElementById('rp-assign');

    if (fCat) {
      const prev = fCat.value;
      fCat.innerHTML = `<option value="">All Categories</option>` +
        categoriesCache.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
      fCat.value = prev;
    }

    if (rpCat) {
      const prev = rpCat.value;
      rpCat.innerHTML = categoriesCache.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
      if (prev) rpCat.value = prev;
      updateSubcategoriesForSelect(rpCat.value, 'rp-subcategory');
    }

    const activeMembers = membersCache.filter((m) => m.is_active);
    const memberOpts = activeMembers.map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join('');

    if (fAss) {
      const prev = fAss.value;
      fAss.innerHTML = `<option value="">Any Assignee</option><option value="unassigned">Unassigned</option>${memberOpts}`;
      fAss.value = prev;
    }
    if (fRep) {
      const prev = fRep.value;
      fRep.innerHTML = `<option value="">Any Reporter</option>${memberOpts}`;
      fRep.value = prev;
    }
    if (rpAss) {
      const prev = rpAss.value;
      rpAss.innerHTML = `<option value="">Unassigned</option>${memberOpts}`;
      rpAss.value = prev;
    }
  }

  function updateSubcategoriesForSelect(categoryId, subSelectId) {
    const subSel = document.getElementById(subSelectId);
    if (!subSel) return;
    const cat = categoriesCache.find((c) => String(c.id) === String(categoryId));
    const subs = cat && Array.isArray(cat.subcategories) ? cat.subcategories : [];
    subSel.innerHTML = `<option value="">General</option>` + subs.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
  }

  function getFilterState() {
    const sortVal = document.getElementById('f-sort')?.value || 'created_at:desc';
    const [sort_by, sort_dir] = sortVal.split(':');
    return {
      search: document.getElementById('f-search')?.value.trim() || '',
      category_id: document.getElementById('f-category')?.value || '',
      priority: document.getElementById('f-priority')?.value || '',
      status: document.getElementById('f-status')?.value || '',
      assigned_to_id: document.getElementById('f-assigned')?.value || '',
      reporter_id: document.getElementById('f-reporter')?.value || '',
      start_date: document.getElementById('f-start')?.value || '',
      end_date: document.getElementById('f-end')?.value || '',
      overdue: document.getElementById('f-overdue')?.checked ? 'true' : '',
      sort_by,
      sort_dir,
    };
  }

  function applyFilterState(f) {
    const set = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.value = v || '';
    };
    set('f-search', f.search);
    set('f-category', f.category_id);
    set('f-priority', f.priority);
    set('f-status', f.status);
    set('f-assigned', f.assigned_to_id);
    set('f-reporter', f.reporter_id);
    set('f-start', f.start_date);
    set('f-end', f.end_date);
    const sortEl = document.getElementById('f-sort');
    if (sortEl) sortEl.value = f.sort_by && f.sort_dir ? `${f.sort_by}:${f.sort_dir}` : 'created_at:desc';
    const overdueEl = document.getElementById('f-overdue');
    if (overdueEl) overdueEl.checked = f.overdue === 'true';
    currentPage = 1;
    loadProblems();
  }

  async function loadProblems() {
    const f = getFilterState();
    const params = new URLSearchParams();
    Object.entries(f).forEach(([k, v]) => {
      if (v) params.set(k, v);
    });
    params.set('page', String(currentPage));
    params.set('limit', '15');

    try {
      const data = await get(`/api/problems?${params.toString()}`);
      currentItems = data.items || [];
      totalPages = data.pagination?.totalPages || 1;
      currentPage = data.pagination?.page || 1;
      renderProblemsTable(currentItems, data.pagination);
    } catch (err) {
      toast(`Failed to load problems: ${err.message}`, 'error');
    }
  }

  function renderProblemsTable(items, pagination) {
    const tbody = document.getElementById('problems-tbody');
    if (!tbody) return;

    if (!items.length) {
      tbody.innerHTML = `<tr><td colspan="11" class="empty-state">No problem records match your filters.</td></tr>`;
    } else {
      tbody.innerHTML = items
        .map((p) => {
          const checked = selectedIds.has(p.issue_id) ? 'checked' : '';
          const canQuickResolve =
            p.status !== 'Resolved' &&
            (currentUser?.role === 'Administrator' || p.reporter_id === currentUser?.id || p.assigned_to_id === currentUser?.id);
          return `
            <tr>
              <td><input type="checkbox" class="prob-row-cb" data-issue-id="${escapeHtml(p.issue_id)}" ${checked} /></td>
              <td><button type="button" class="issue-link" data-issue-id="${escapeHtml(p.issue_id)}">${escapeHtml(p.issue_id)}</button></td>
              <td class="desc-cell" title="${escapeHtml(p.description)}">${escapeHtml(p.description)}</td>
              <td>${escapeHtml(p.category_name)}${p.subcategory ? `<div class="form-help">${escapeHtml(p.subcategory)}</div>` : ''}</td>
              <td><span class="badge ${priorityBadgeClass(p.priority)}">${escapeHtml(p.priority)}</span></td>
              <td><span class="badge ${statusBadgeClass(p.status)}">${escapeHtml(p.status)}</span></td>
              <td><span class="badge ${slaBadgeClass(p.sla_status)}">${escapeHtml(slaDisplayLabel(p))}</span></td>
              <td>${escapeHtml(p.reporter_name)}</td>
              <td>${escapeHtml(p.assigned_to_name || 'Unassigned')}</td>
              <td style="white-space:nowrap;">${formatDateTime(p.created_at)}</td>
              <td>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="btn btn-secondary btn-sm prob-open-btn" data-issue-id="${escapeHtml(p.issue_id)}">View</button>
                  ${canQuickResolve ? `<button type="button" class="btn btn-success btn-sm prob-resolve-btn" data-issue-id="${escapeHtml(p.issue_id)}">Resolve</button>` : ''}
                </div>
              </td>
            </tr>
          `;
        })
        .join('');
    }

    const total = pagination?.total || 0;
    document.getElementById('prob-pagination-info').textContent = `Showing ${items.length} of ${total} problem(s)`;
    document.getElementById('prob-page-label').textContent = `Page ${currentPage} of ${totalPages}`;
    document.getElementById('prob-prev-page').disabled = currentPage <= 1;
    document.getElementById('prob-next-page').disabled = currentPage >= totalPages;

    tbody.querySelectorAll('.issue-link, .prob-open-btn').forEach((btn) => {
      btn.addEventListener('click', () => openDetail(btn.getAttribute('data-issue-id')));
    });

    tbody.querySelectorAll('.prob-resolve-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const issueId = btn.getAttribute('data-issue-id');
        try {
          await patch(`/api/problems/${encodeURIComponent(issueId)}/status`, { status: 'Resolved' });
          toast(`${issueId} marked Resolved.`, 'success');
          loadProblems();
          window.OpsLogDashboard?.load();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    tbody.querySelectorAll('.prob-row-cb').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = cb.getAttribute('data-issue-id');
        if (cb.checked) selectedIds.add(id);
        else selectedIds.delete(id);
        updateBulkBar();
      });
    });

    updateBulkBar();
  }

  function updateBulkBar() {
    const bar = document.getElementById('bulk-action-bar');
    const countEl = document.getElementById('bulk-count');
    if (!bar || !countEl) return;
    countEl.textContent = String(selectedIds.size);
    bar.classList.toggle('hidden', selectedIds.size === 0);
  }

  async function loadSavedFilters() {
    try {
      const data = await get('/api/problems/filters/saved');
      const list = document.getElementById('saved-filters-list');
      if (!list) return;
      const filters = data.filters || [];
      if (!filters.length) {
        list.innerHTML = `<span class="form-help">None saved yet</span>`;
        return;
      }
      list.innerHTML = filters
        .map(
          (sf) => `
          <span class="filter-chip" data-filter-id="${sf.id}">
            <span class="apply-sf" data-idx="${sf.id}">${escapeHtml(sf.name)}</span>
            <button type="button" class="del-sf" data-id="${sf.id}" style="background:none;border:none;cursor:pointer;color:var(--text-muted);padding:0 2px;" title="Delete filter">&times;</button>
          </span>
        `
        )
        .join('');

      list.querySelectorAll('.apply-sf').forEach((el) => {
        el.addEventListener('click', () => {
          const found = filters.find((x) => String(x.id) === el.getAttribute('data-idx'));
          if (found) applyFilterState(found.filters || {});
        });
      });

      list.querySelectorAll('.del-sf').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          try {
            await del(`/api/problems/filters/saved/${btn.getAttribute('data-id')}`);
            loadSavedFilters();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });
    } catch {
      // ignore
    }
  }

  function openReportModal() {
    document.getElementById('report-problem-form')?.reset();
    document.getElementById('rp-duplicates-box')?.classList.add('hidden');
    const rpCat = document.getElementById('rp-category');
    if (rpCat && rpCat.value) updateSubcategoriesForSelect(rpCat.value, 'rp-subcategory');
    document.getElementById('report-modal-backdrop')?.classList.add('open');
    document.getElementById('rp-description')?.focus();
  }

  async function checkDuplicatesLive() {
    const desc = document.getElementById('rp-description')?.value.trim() || '';
    const catId = document.getElementById('rp-category')?.value || null;
    const box = document.getElementById('rp-duplicates-box');
    if (!box) return;

    if (desc.length < 10) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }

    try {
      const data = await post('/api/problems/check-duplicates', {
        description: desc,
        category_id: catId ? Number(catId) : null,
      });
      const matches = data.matches || [];
      if (!matches.length) {
        box.classList.add('hidden');
        box.innerHTML = '';
        return;
      }

      box.classList.remove('hidden');
      box.innerHTML = `
        <div style="font-weight:700;font-size:12px;color:var(--status-warning);">
          Potential Similar Open Issues Detected (${matches.length}) — You may review them or continue submitting anyway:
        </div>
        ${matches
          .map(
            (m) => `
          <div class="dup-item">
            <div style="min-width:0;">
              <div>
                <button type="button" class="issue-link dup-open-link" data-issue-id="${escapeHtml(m.issue_id)}">${escapeHtml(m.issue_id)}</button>
                <span class="badge ${priorityBadgeClass(m.priority)}" style="margin-left:4px;">${escapeHtml(m.priority)}</span>
                <span class="badge ${statusBadgeClass(m.status)}">${escapeHtml(m.status)}</span>
                <span class="form-help" style="margin-left:6px;">${m.similarity_percent}% token match</span>
              </div>
              <div style="font-size:12px;margin-top:4px;color:var(--text-secondary);">${escapeHtml(m.description)}</div>
            </div>
          </div>
        `
          )
          .join('')}
      `;

      box.querySelectorAll('.dup-open-link').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.getElementById('report-modal-backdrop')?.classList.remove('open');
          openDetail(btn.getAttribute('data-issue-id'));
        });
      });
    } catch {
      // non-blocking
    }
  }

  async function openDetail(idOrIssueId) {
    const backdrop = document.getElementById('detail-modal-backdrop');
    const body = document.getElementById('detail-modal-body');
    if (!backdrop || !body) return;

    backdrop.classList.add('open');
    body.innerHTML = `<div class="skeleton" style="height:220px;"></div>`;

    try {
      const [probRes, actRes] = await Promise.all([
        get(`/api/problems/${encodeURIComponent(idOrIssueId)}`),
        get(`/api/problems/${encodeURIComponent(idOrIssueId)}/activity`),
      ]);
      renderDetailModal(probRes.problem, actRes.activity || []);
    } catch (err) {
      body.innerHTML = `<div class="auth-alert error">${escapeHtml(err.message)}</div>`;
    }
  }

  function renderDetailModal(p, activity) {
    document.getElementById('detail-issue-id').textContent = p.issue_id;
    const pb = document.getElementById('detail-priority-badge');
    pb.textContent = p.priority;
    pb.className = `badge ${priorityBadgeClass(p.priority)}`;

    const sb = document.getElementById('detail-status-badge');
    sb.textContent = p.status;
    sb.className = `badge ${statusBadgeClass(p.status)}`;

    const slaB = document.getElementById('detail-sla-badge');
    slaB.textContent = `${p.sla_status} (${slaDisplayLabel(p)})`;
    slaB.className = `badge ${slaBadgeClass(p.sla_status)}`;

    const isAdmin = currentUser?.role === 'Administrator';
    const canModify = isAdmin || p.reporter_id === currentUser?.id || p.assigned_to_id === currentUser?.id;
    const meterClass = p.is_overdue ? 'overdue' : p.sla_status === 'Approaching' ? 'approaching' : '';
    const meterPct = Math.min(100, Math.max(4, p.sla_progress_pct || 0));

    const activeMembers = membersCache.filter((m) => m.is_active);
    const assignOptions = `<option value="">Unassigned</option>` +
      activeMembers.map((m) => `<option value="${m.id}" ${p.assigned_to_id === m.id ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('');

    const body = document.getElementById('detail-modal-body');
    body.innerHTML = `
      <div class="detail-layout">
        <div>
          <div class="card" style="margin-bottom:14px;">
            <div class="card-header" style="margin-bottom:8px;">
              <h4 class="card-title">Issue Description</h4>
              <span class="form-help">${escapeHtml(p.category_name)}${p.subcategory ? ' / ' + escapeHtml(p.subcategory) : ''}</span>
            </div>
            <p style="margin:0;white-space:pre-wrap;line-height:1.6;">${escapeHtml(p.description)}</p>
            <div style="display:flex;flex-wrap:wrap;gap:16px;margin-top:14px;padding-top:12px;border-top:1px solid var(--border-color);font-size:12px;color:var(--text-muted);">
              <span><strong>Reporter:</strong> ${escapeHtml(p.reporter_name)}</span>
              <span><strong>Reported:</strong> ${formatDateTime(p.created_at)}</span>
              ${p.due_date ? `<span><strong>Due Date:</strong> ${escapeHtml(p.due_date)}</span>` : ''}
              ${p.resolved_at ? `<span><strong>Resolved:</strong> ${formatDateTime(p.resolved_at)}</span>` : ''}
              ${p.reopen_count > 0 ? `<span><strong>Reopened:</strong> ${p.reopen_count}x</span>` : ''}
            </div>
          </div>

          <!-- Resolution Notes -->
          <div class="card" style="margin-bottom:14px;">
            <div class="card-header" style="margin-bottom:8px;">
              <h4 class="card-title">Resolution Notes</h4>
            </div>
            <div style="white-space:pre-wrap;font-size:13px;color:var(--text-secondary);background:var(--bg-input);padding:10px 12px;border-radius:10px;border:1px solid var(--border-color);min-height:48px;">${p.resolution_notes ? escapeHtml(p.resolution_notes) : '<span style="color:var(--text-muted);">No resolution notes added yet.</span>'}</div>
            ${
              canModify
                ? `
              <form id="detail-note-form" style="display:flex;gap:8px;margin-top:10px;">
                <input id="detail-note-input" class="form-control" type="text" placeholder="Add resolution update or root-cause note..." required />
                <button type="submit" class="btn btn-secondary btn-sm">Add Note</button>
              </form>
            `
                : ''
            }
          </div>

          <!-- Attachments -->
          <div class="card">
            <div class="card-header" style="margin-bottom:8px;">
              <h4 class="card-title">Attachments (${(p.attachments || []).length})</h4>
            </div>
            <div id="detail-attachments-list">
              ${
                (p.attachments || []).length
                  ? p.attachments
                      .map(
                        (a) => `
                    <div class="attachment-item">
                      <div style="min-width:0;">
                        <div style="font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(a.original_name)}</div>
                        <div class="form-help">${Math.max(1, Math.round(a.size_bytes / 1024))} KB &bull; Uploaded by ${escapeHtml(a.uploaded_by_name)}</div>
                      </div>
                      <a class="btn btn-secondary btn-sm" href="/api/problems/${encodeURIComponent(p.issue_id)}/attachments/${a.id}" target="_blank" rel="noopener">Download</a>
                    </div>
                  `
                      )
                      .join('')
                  : '<div class="form-help">No supporting files attached.</div>'
              }
            </div>
            ${
              canModify
                ? `
              <form id="detail-upload-form" style="display:flex;gap:8px;margin-top:10px;align-items:center;">
                <input id="detail-file-input" class="form-control" type="file" accept=".png,.jpg,.jpeg,.webp,.gif,.pdf,.txt,.log,.csv" required />
                <button type="submit" class="btn btn-secondary btn-sm">Upload</button>
              </form>
            `
                : ''
            }
          </div>
        </div>

        <div>
          <!-- SLA & Controls -->
          <div class="card" style="margin-bottom:14px;">
            <div class="card-header" style="margin-bottom:8px;">
              <h4 class="card-title">SLA &amp; Aging</h4>
              <span class="badge ${slaBadgeClass(p.sla_status)}">${escapeHtml(p.sla_status)}</span>
            </div>
            <div class="sla-meter"><div class="sla-meter-fill ${meterClass}" style="width:${meterPct}%;"></div></div>
            <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--text-muted);margin-bottom:14px;">
              <span>Elapsed: <strong>${formatDurationHours(p.elapsed_hours)}</strong></span>
              <span>Target: <strong>${p.sla_target_hours}h</strong></span>
              <span>${p.is_overdue ? `<strong style="color:var(--status-danger);">Overdue ${formatDurationHours(p.remaining_hours)}</strong>` : `${formatDurationHours(p.remaining_hours)} left`}</span>
            </div>

            ${
              canModify
                ? `
              <div class="form-group" style="margin-bottom:12px;">
                <label class="form-label">Update Status</label>
                <div style="display:flex;flex-wrap:wrap;gap:6px;">
                  ${['Outstanding', 'In Progress', 'On Hold', 'Resolved']
                    .map((st) => {
                      const active = p.status === st;
                      const label = p.status === 'Resolved' && st === 'Outstanding' ? 'Reopen Issue' : st;
                      const cls = active ? 'btn-primary' : st === 'Resolved' ? 'btn-success' : 'btn-secondary';
                      return `<button type="button" class="btn ${cls} btn-sm detail-status-btn" data-status="${st}" ${active ? 'disabled' : ''}>${label}</button>`;
                    })
                    .join('')}
                </div>
              </div>

              <div class="form-group" style="margin-bottom:12px;">
                <label class="form-label" for="detail-priority-select">Priority</label>
                <select id="detail-priority-select" class="form-control">
                  ${['Low', 'Medium', 'High', 'Critical']
                    .map((pr) => `<option value="${pr}" ${p.priority === pr ? 'selected' : ''}>${pr}</option>`)
                    .join('')}
                </select>
              </div>
            `
                : ''
            }

            <div class="form-group">
              <label class="form-label" for="detail-assign-select">Assigned Member</label>
              ${
                isAdmin
                  ? `<select id="detail-assign-select" class="form-control">${assignOptions}</select>`
                  : `<div class="form-control" style="opacity:0.8;">${escapeHtml(p.assigned_to_name || 'Unassigned')}</div>`
              }
            </div>
          </div>

          <!-- Audit Timeline -->
          <div class="card">
            <div class="card-header" style="margin-bottom:10px;">
              <h4 class="card-title">Activity &amp; Audit Log</h4>
            </div>
            <div class="timeline" style="max-height:300px;overflow-y:auto;padding-right:6px;">
              ${
                activity.length
                  ? activity
                      .map(
                        (a) => `
                    <div class="timeline-item">
                      <div style="font-size:12px;font-weight:600;">${escapeHtml(a.summary || a.action)}</div>
                      <div class="form-help">${escapeHtml(a.user_name || 'System')} &bull; ${formatDateTime(a.created_at)}</div>
                    </div>
                  `
                      )
                      .join('')
                  : '<div class="form-help">No activity recorded yet.</div>'
              }
            </div>
          </div>
        </div>
      </div>
    `;

    // Bind detail actions
    body.querySelectorAll('.detail-status-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextStatus = btn.getAttribute('data-status');
        try {
          await patch(`/api/problems/${encodeURIComponent(p.issue_id)}/status`, { status: nextStatus });
          toast(`${p.issue_id} updated to ${nextStatus}.`, 'success');
          await openDetail(p.issue_id);
          loadProblems();
          window.OpsLogDashboard?.load();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    document.getElementById('detail-priority-select')?.addEventListener('change', async (e) => {
      try {
        await patch(`/api/problems/${encodeURIComponent(p.issue_id)}`, { priority: e.target.value });
        toast(`Priority updated to ${e.target.value}.`, 'success');
        await openDetail(p.issue_id);
        loadProblems();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('detail-assign-select')?.addEventListener('change', async (e) => {
      const val = e.target.value ? Number(e.target.value) : null;
      try {
        await patch(`/api/problems/${encodeURIComponent(p.issue_id)}/assign`, { assigned_to_id: val });
        toast('Assignment updated.', 'success');
        await openDetail(p.issue_id);
        loadProblems();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('detail-note-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = document.getElementById('detail-note-input');
      if (!input || !input.value.trim()) return;
      try {
        await post(`/api/problems/${encodeURIComponent(p.issue_id)}/notes`, { note: input.value.trim() });
        toast('Resolution note added.', 'success');
        await openDetail(p.issue_id);
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('detail-upload-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fileInput = document.getElementById('detail-file-input');
      if (!fileInput || !fileInput.files.length) return;
      const formData = new FormData();
      formData.append('file', fileInput.files[0]);
      try {
        await post(`/api/problems/${encodeURIComponent(p.issue_id)}/attachments`, formData);
        toast('Attachment uploaded.', 'success');
        await openDetail(p.issue_id);
        loadProblems();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }

  function init() {
    document.getElementById('rp-category')?.addEventListener('change', (e) => {
      updateSubcategoriesForSelect(e.target.value, 'rp-subcategory');
      checkDuplicatesLive();
    });

    document.getElementById('rp-description')?.addEventListener('input', () => {
      clearTimeout(dupTimer);
      dupTimer = setTimeout(checkDuplicatesLive, 380);
    });

    document.getElementById('report-problem-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('rp-submit-btn');
      btn.disabled = true;

      const assignEl = document.getElementById('rp-assign');
      const dueDateEl = document.getElementById('rp-due-date');

      const payload = {
        description: document.getElementById('rp-description').value.trim(),
        category_id: Number(document.getElementById('rp-category').value),
        subcategory: document.getElementById('rp-subcategory').value,
        priority: document.getElementById('rp-priority').value,
        due_date: dueDateEl?.value ? dueDateEl.value : null,
      };
      if (currentUser?.role === 'Administrator' && assignEl?.value) {
        payload.assigned_to_id = Number(assignEl.value);
      }

      try {
        const res = await post('/api/problems', payload);
        const created = res.problem;

        const fileInput = document.getElementById('rp-attachments');
        if (fileInput && fileInput.files.length > 0) {
          for (const file of fileInput.files) {
            const fd = new FormData();
            fd.append('file', file);
            await post(`/api/problems/${encodeURIComponent(created.issue_id)}/attachments`, fd);
          }
        }

        document.getElementById('report-modal-backdrop')?.classList.remove('open');
        toast(`Problem ${created.issue_id} submitted successfully.`, 'success');
        loadProblems();
        window.OpsLogDashboard?.load();
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    // Filters
    ['f-category', 'f-priority', 'f-status', 'f-assigned', 'f-reporter', 'f-start', 'f-end', 'f-sort', 'f-overdue'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', () => {
        currentPage = 1;
        loadProblems();
      });
    });

    let searchDebounce = null;
    document.getElementById('f-search')?.addEventListener('input', () => {
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => {
        currentPage = 1;
        loadProblems();
      }, 300);
    });

    document.getElementById('prob-clear-filters-btn')?.addEventListener('click', () => {
      applyFilterState({});
    });

    document.getElementById('prob-save-filter-btn')?.addEventListener('click', async () => {
      const name = window.prompt('Name this filter preset:');
      if (!name || !name.trim()) return;
      try {
        await post('/api/problems/filters/saved', { name: name.trim(), filters: getFilterState() });
        toast('Filter preset saved.', 'success');
        loadSavedFilters();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('prob-prev-page')?.addEventListener('click', () => {
      if (currentPage > 1) {
        currentPage--;
        loadProblems();
      }
    });
    document.getElementById('prob-next-page')?.addEventListener('click', () => {
      if (currentPage < totalPages) {
        currentPage++;
        loadProblems();
      }
    });

    document.getElementById('prob-select-all')?.addEventListener('change', (e) => {
      const checked = e.target.checked;
      currentItems.forEach((p) => {
        if (checked) selectedIds.add(p.issue_id);
        else selectedIds.delete(p.issue_id);
      });
      document.querySelectorAll('.prob-row-cb').forEach((cb) => {
        cb.checked = checked;
      });
      updateBulkBar();
    });

    document.getElementById('bulk-clear-btn')?.addEventListener('click', () => {
      selectedIds.clear();
      document.getElementById('prob-select-all').checked = false;
      document.querySelectorAll('.prob-row-cb').forEach((cb) => (cb.checked = false));
      updateBulkBar();
    });

    document.getElementById('bulk-export-csv')?.addEventListener('click', () => {
      const ids = Array.from(selectedIds).join(',');
      window.open(`/api/reports/csv?ids=${encodeURIComponent(ids)}`, '_blank');
    });

    document.getElementById('bulk-export-pdf')?.addEventListener('click', () => {
      const ids = Array.from(selectedIds).join(',');
      window.open(`/api/reports/pdf?ids=${encodeURIComponent(ids)}`, '_blank');
    });

    document.getElementById('prob-new-btn')?.addEventListener('click', openReportModal);
    loadSavedFilters();
  }

  window.OpsLogProblems = {
    init,
    setContext,
    load: loadProblems,
    openReportModal,
    openDetail,
    applySearch: (term) => {
      const el = document.getElementById('f-search');
      if (el) el.value = term;
      currentPage = 1;
      loadProblems();
    },
  };
})();
