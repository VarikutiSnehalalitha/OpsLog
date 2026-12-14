(function () {
  'use strict';

  const { get, patch, escapeHtml, formatDateTime, toast } = window.OpsLogApi;

  let socket = null;
  let onProblemEventCallback = null;

  function init({ onProblemEvent }) {
    onProblemEventCallback = onProblemEvent;

    const toggleBtn = document.getElementById('notif-toggle-btn');
    const panel = document.getElementById('notif-panel');
    const markAllBtn = document.getElementById('notif-mark-all-btn');

    if (toggleBtn && panel) {
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        panel.classList.toggle('open');
        if (panel.classList.contains('open')) {
          loadNotifications();
        }
      });

      document.addEventListener('click', (e) => {
        if (!panel.contains(e.target) && !toggleBtn.contains(e.target)) {
          panel.classList.remove('open');
        }
      });
    }

    if (markAllBtn) {
      markAllBtn.addEventListener('click', async () => {
        try {
          await patch('/api/notifications/read-all', {});
          await loadNotifications();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }

    connectSocket();
    loadNotifications();
  }

  function connectSocket() {
    if (typeof window.io !== 'function') return;
    socket = window.io({ withCredentials: true });

    socket.on('notification:new', (notif) => {
      toast(`${notif.title}: ${notif.message}`, notif.type.includes('overdue') || notif.type.includes('critical') ? 'warning' : 'info');
      loadNotifications();
    });

    socket.on('problem:created', () => {
      if (onProblemEventCallback) onProblemEventCallback('created');
    });

    socket.on('problem:updated', () => {
      if (onProblemEventCallback) onProblemEventCallback('updated');
    });
  }

  async function loadNotifications() {
    try {
      const data = await get('/api/notifications?limit=40');
      renderNotifications(data.items || [], data.unreadCount || 0);
    } catch {
      // ignore silent refresh failure
    }
  }

  function renderNotifications(items, unreadCount) {
    const badge = document.getElementById('notif-badge');
    const list = document.getElementById('notif-list');

    if (badge) {
      if (unreadCount > 0) {
        badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
        badge.classList.remove('hidden');
      } else {
        badge.classList.add('hidden');
      }
    }

    if (!list) return;

    if (!items.length) {
      list.innerHTML = `<div class="empty-state" style="padding:28px 16px;"><div>No notifications yet.</div></div>`;
      return;
    }

    list.innerHTML = items
      .map(
        (n) => `
        <div class="notif-item ${n.is_read ? '' : 'unread'}" data-notif-id="${n.id}" data-issue-id="${escapeHtml(n.issue_id || '')}">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
            <strong style="font-size:13px;">${escapeHtml(n.title)}</strong>
            ${n.is_read ? '' : '<span class="badge badge-medium" style="font-size:10px;">New</span>'}
          </div>
          <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">${escapeHtml(n.message)}</div>
          <div style="font-size:11px;color:var(--text-muted);margin-top:6px;">${formatDateTime(n.created_at)}</div>
        </div>
      `
      )
      .join('');

    list.querySelectorAll('.notif-item').forEach((el) => {
      el.addEventListener('click', async () => {
        const id = el.getAttribute('data-notif-id');
        const issueId = el.getAttribute('data-issue-id');
        try {
          if (el.classList.contains('unread')) {
            await patch(`/api/notifications/${id}/read`, {});
            await loadNotifications();
          }
          if (issueId && window.OpsLogProblems) {
            document.getElementById('notif-panel')?.classList.remove('open');
            window.OpsLogProblems.openDetail(issueId);
          }
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  }

  window.OpsLogNotifications = {
    init,
    loadNotifications,
  };
})();
