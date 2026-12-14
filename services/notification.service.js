'use strict';

const { NOTIFICATION_TYPES, ROLES } = require('../config/constants');
const logger = require('../config/logger');

let ioInstance = null;

function setSocketIo(io) {
  ioInstance = io;
}

function getSocketIo() {
  return ioInstance;
}

function emitToUser(userId, event, payload) {
  if (!ioInstance) return;
  ioInstance.to(`user:${userId}`).emit(event, payload);
}

function emitToWorkspace(event, payload) {
  if (!ioInstance) return;
  ioInstance.to('workspace').emit(event, payload);
}

function createNotification(db, { userId, problemId = null, issueId = null, type, title, message, dedupeKey = null }) {
  try {
    const stmt = db.prepare(`
      INSERT INTO notifications (user_id, problem_id, issue_id, type, title, message, dedupe_key)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const info = stmt.run(userId, problemId, issueId, type, title, message, dedupeKey);
    const created = db
      .prepare('SELECT * FROM notifications WHERE id = ?')
      .get(info.lastInsertRowid);

    if (created) {
      emitToUser(userId, 'notification:new', created);
    }
    return created;
  } catch (err) {
    // Ignore duplicate dedupe_key notifications silently
    if (err && err.code === 'SQLITE_CONSTRAINT_UNIQUE' && dedupeKey) {
      return null;
    }
    throw err;
  }
}

function getActiveAdmins(db) {
  return db
    .prepare('SELECT id, name, email FROM users WHERE role = ? AND is_active = 1')
    .all(ROLES.ADMIN);
}

function notifyCriticalReported(db, problem, actorId) {
  const admins = getActiveAdmins(db);
  const recipients = admins.filter((a) => a.id !== actorId);
  const targets = recipients.length > 0 ? recipients : admins;

  for (const admin of targets) {
    createNotification(db, {
      userId: admin.id,
      problemId: problem.id,
      issueId: problem.issue_id,
      type: NOTIFICATION_TYPES.CRITICAL_REPORTED,
      title: `Critical Issue Reported: ${problem.issue_id}`,
      message: `${problem.reporter_name || 'A team member'} reported a Critical ${problem.category_name} issue: "${truncate(problem.description, 110)}"`,
    });
  }
}

function notifyAssigned(db, problem, assigneeId, actorId) {
  if (!assigneeId || assigneeId === actorId) return;
  createNotification(db, {
    userId: assigneeId,
    problemId: problem.id,
    issueId: problem.issue_id,
    type: NOTIFICATION_TYPES.PROBLEM_ASSIGNED,
    title: `Issue Assigned: ${problem.issue_id}`,
    message: `You have been assigned ${problem.priority} priority issue ${problem.issue_id}: "${truncate(problem.description, 100)}"`,
  });
}

function notifyResolved(db, problem, actorId) {
  const notifiedIds = new Set();

  if (problem.reporter_id && problem.reporter_id !== actorId) {
    notifiedIds.add(problem.reporter_id);
    createNotification(db, {
      userId: problem.reporter_id,
      problemId: problem.id,
      issueId: problem.issue_id,
      type: NOTIFICATION_TYPES.PROBLEM_RESOLVED,
      title: `Issue Resolved: ${problem.issue_id}`,
      message: `${problem.issue_id} has been marked Resolved.`,
    });
  }

  if (problem.priority === 'Critical' || problem.priority === 'High') {
    for (const admin of getActiveAdmins(db)) {
      if (admin.id !== actorId && !notifiedIds.has(admin.id)) {
        notifiedIds.add(admin.id);
        createNotification(db, {
          userId: admin.id,
          problemId: problem.id,
          issueId: problem.issue_id,
          type: NOTIFICATION_TYPES.PROBLEM_RESOLVED,
          title: `${problem.priority} Issue Resolved: ${problem.issue_id}`,
          message: `${problem.issue_id} (${problem.category_name}) was resolved.`,
        });
      }
    }
  }
}

function notifyReopened(db, problem, actorId) {
  const notifiedIds = new Set();

  if (problem.assigned_to_id && problem.assigned_to_id !== actorId) {
    notifiedIds.add(problem.assigned_to_id);
    createNotification(db, {
      userId: problem.assigned_to_id,
      problemId: problem.id,
      issueId: problem.issue_id,
      type: NOTIFICATION_TYPES.PROBLEM_REOPENED,
      title: `Issue Reopened: ${problem.issue_id}`,
      message: `${problem.issue_id} has been reopened (reopen #${problem.reopen_count}).`,
    });
  }

  for (const admin of getActiveAdmins(db)) {
    if (admin.id !== actorId && !notifiedIds.has(admin.id)) {
      notifiedIds.add(admin.id);
      createNotification(db, {
        userId: admin.id,
        problemId: problem.id,
        issueId: problem.issue_id,
        type: NOTIFICATION_TYPES.PROBLEM_REOPENED,
        title: `Issue Reopened: ${problem.issue_id}`,
        message: `${problem.issue_id} was reopened and returned to ${problem.status}.`,
      });
    }
  }
}

function runSlaNotificationSweep(db) {
  const slaRows = db.prepare('SELECT priority, target_hours, warning_threshold_pct FROM sla_settings').all();
  const slaMap = new Map(slaRows.map((r) => [r.priority, r]));

  const openProblems = db
    .prepare(`
      SELECT p.id, p.issue_id, p.description, p.priority, p.status, p.assigned_to_id, p.reopen_count, p.created_at
      FROM problems p
      WHERE p.status != 'Resolved'
    `)
    .all();

  const admins = getActiveAdmins(db);
  const nowMs = Date.now();
  let alertsSent = 0;

  for (const p of openProblems) {
    const sla = slaMap.get(p.priority);
    if (!sla) continue;

    const createdMs = Date.parse(p.created_at);
    if (!Number.isFinite(createdMs)) continue;

    const targetMs = sla.target_hours * 3600 * 1000;
    const elapsedMs = nowMs - createdMs;
    const pct = (elapsedMs / targetMs) * 100;

    const recipientIds = new Set();
    if (p.assigned_to_id) {
      recipientIds.add(p.assigned_to_id);
    } else {
      for (const a of admins) recipientIds.add(a.id);
    }

    if (elapsedMs > targetMs) {
      // Also notify all admins on overdue
      for (const a of admins) recipientIds.add(a.id);
      for (const uid of recipientIds) {
        const res = createNotification(db, {
          userId: uid,
          problemId: p.id,
          issueId: p.issue_id,
          type: NOTIFICATION_TYPES.SLA_OVERDUE,
          title: `SLA Overdue: ${p.issue_id}`,
          message: `${p.priority} issue ${p.issue_id} has exceeded its ${sla.target_hours}h SLA target: "${truncate(p.description, 90)}"`,
          dedupeKey: `sla_overdue:${p.issue_id}:${uid}:${p.reopen_count}`,
        });
        if (res) alertsSent++;
      }
    } else if (pct >= sla.warning_threshold_pct) {
      const remainingHrs = Math.max(0.1, (targetMs - elapsedMs) / 3600000).toFixed(1);
      for (const uid of recipientIds) {
        const res = createNotification(db, {
          userId: uid,
          problemId: p.id,
          issueId: p.issue_id,
          type: NOTIFICATION_TYPES.SLA_APPROACHING,
          title: `SLA Approaching: ${p.issue_id}`,
          message: `${p.priority} issue ${p.issue_id} has ${remainingHrs}h remaining before SLA breach.`,
          dedupeKey: `sla_approaching:${p.issue_id}:${uid}:${p.reopen_count}`,
        });
        if (res) alertsSent++;
      }
    }
  }

  if (alertsSent > 0) {
    logger.info({ alertsSent }, 'SLA notification sweep sent alerts');
  }
  return alertsSent;
}

function getUserNotifications(db, userId, { unreadOnly = false, limit = 30 } = {}) {
  const safeLimit = Math.min(Math.max(1, Number(limit) || 30), 100);
  const whereClause = unreadOnly ? 'WHERE user_id = ? AND is_read = 0' : 'WHERE user_id = ?';

  const items = db
    .prepare(`
      SELECT id, user_id, problem_id, issue_id, type, title, message, is_read, read_at, created_at
      FROM notifications
      ${whereClause}
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `)
    .all(userId, safeLimit);

  const unreadCount = db
    .prepare('SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND is_read = 0')
    .get(userId).cnt;

  return { items, unreadCount };
}

function markAsRead(db, userId, notificationId) {
  const info = db
    .prepare(`
      UPDATE notifications
      SET is_read = 1, read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = ? AND user_id = ?
    `)
    .run(notificationId, userId);

  return info.changes > 0;
}

function markAllAsRead(db, userId) {
  const info = db
    .prepare(`
      UPDATE notifications
      SET is_read = 1, read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE user_id = ? AND is_read = 0
    `)
    .run(userId);

  return info.changes;
}

function truncate(str, maxLen) {
  if (!str) return '';
  return str.length > maxLen ? `${str.slice(0, maxLen - 3)}...` : str;
}

module.exports = {
  setSocketIo,
  getSocketIo,
  emitToUser,
  emitToWorkspace,
  createNotification,
  notifyCriticalReported,
  notifyAssigned,
  notifyResolved,
  notifyReopened,
  runSlaNotificationSweep,
  getUserNotifications,
  markAsRead,
  markAllAsRead,
};
