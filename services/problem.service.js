'use strict';

const { AUDIT_ACTIONS, PRIORITIES, STATUSES } = require('../config/constants');
const { AppError } = require('../middleware/errorHandler');
const auditService = require('./audit.service');
const duplicateService = require('./duplicate.service');
const notificationService = require('./notification.service');

function getSlaMap(db) {
  const rows = db.prepare('SELECT priority, target_hours, warning_threshold_pct FROM sla_settings').all();
  return new Map(rows.map((r) => [r.priority, r]));
}

function computeSlaInfo(problem, slaMap, nowMs = Date.now()) {
  const slaRule = slaMap.get(problem.priority) || { target_hours: 72, warning_threshold_pct: 80 };
  const createdMs = Date.parse(problem.created_at);
  const targetMs = slaRule.target_hours * 3600 * 1000;
  const slaDueMs = createdMs + targetMs;
  const endMs = problem.status === 'Resolved' && problem.resolved_at ? Date.parse(problem.resolved_at) : nowMs;

  const elapsedMs = Math.max(0, endMs - createdMs);
  const remainingMs = slaDueMs - endMs;
  const elapsedHours = Number((elapsedMs / 3600000).toFixed(2));
  const remainingHours = Number((remainingMs / 3600000).toFixed(2));
  const progressPct = Math.min(999, Math.round((elapsedMs / targetMs) * 100));

  let slaStatus = 'On Track';
  let isOverdue = false;

  if (problem.status === 'Resolved') {
    if (elapsedMs > targetMs) {
      slaStatus = 'Breached';
    } else {
      slaStatus = 'Met';
    }
  } else if (remainingMs < 0) {
    slaStatus = 'Overdue';
    isOverdue = true;
  } else if (progressPct >= slaRule.warning_threshold_pct) {
    slaStatus = 'Approaching';
  }

  return {
    sla_target_hours: slaRule.target_hours,
    sla_warning_pct: slaRule.warning_threshold_pct,
    sla_due_at: problem.sla_due_at || new Date(slaDueMs).toISOString(),
    elapsed_hours: elapsedHours,
    remaining_hours: remainingHours,
    sla_progress_pct: progressPct,
    is_overdue: isOverdue,
    sla_status: slaStatus,
  };
}

function baseProblemSelect() {
  return `
    SELECT
      p.*,
      c.name AS category_name,
      rep.name AS reporter_name,
      rep.email AS reporter_email,
      rep.avatar_color AS reporter_avatar_color,
      asg.name AS assigned_to_name,
      asg.email AS assigned_to_email,
      asg.avatar_color AS assigned_to_avatar_color,
      (SELECT COUNT(*) FROM attachments a WHERE a.problem_id = p.id) AS attachment_count
    FROM problems p
    JOIN categories c ON c.id = p.category_id
    JOIN users rep ON rep.id = p.reporter_id
    LEFT JOIN users asg ON asg.id = p.assigned_to_id
  `;
}

function enrichProblem(row, slaMap, nowMs = Date.now()) {
  if (!row) return null;
  const sla = computeSlaInfo(row, slaMap, nowMs);
  return {
    ...row,
    ...sla,
  };
}

function resolveCategoryId(db, { category_id, category }) {
  if (category_id) {
    const found = db.prepare('SELECT id, name, is_active FROM categories WHERE id = ?').get(category_id);
    if (!found || !found.is_active) {
      throw new AppError('Invalid or inactive category selected.', 400, 'INVALID_CATEGORY');
    }
    return found.id;
  }
  if (category) {
    const found = db
      .prepare('SELECT id, name, is_active FROM categories WHERE LOWER(name) = LOWER(?)')
      .get(category.trim());
    if (!found || !found.is_active) {
      throw new AppError(`Invalid category: "${category}".`, 400, 'INVALID_CATEGORY');
    }
    return found.id;
  }
  throw new AppError('Category is required.', 400, 'INVALID_CATEGORY');
}

function validateAssignee(db, assignedToId) {
  if (assignedToId === null || assignedToId === undefined || assignedToId === '') return null;
  const user = db.prepare('SELECT id, name, is_active FROM users WHERE id = ?').get(Number(assignedToId));
  if (!user || !user.is_active) {
    throw new AppError('Assigned team member not found or inactive.', 400, 'INVALID_ASSIGNEE');
  }
  return user.id;
}

function generateNextIssueId(db) {
  const row = db.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM problems').get();
  const nextNum = (row ? row.max_id : 0) + 1;
  return `OPS-${String(nextNum).padStart(5, '0')}`;
}

function createProblem(db, payload, actorUser) {
  const categoryId = resolveCategoryId(db, payload);
  const priority = payload.priority || 'Medium';
  if (!PRIORITIES.includes(priority)) {
    throw new AppError('Invalid priority value.', 400, 'INVALID_PRIORITY');
  }

  let assignedToId = null;
  if (payload.assigned_to_id !== undefined && payload.assigned_to_id !== null) {
    if (actorUser.role !== 'Administrator') {
      throw new AppError('Only administrators can assign issues during creation.', 403, 'FORBIDDEN');
    }
    assignedToId = validateAssignee(db, payload.assigned_to_id);
  }

  // Check duplicates before insertion so we never discard the submission
  const similarProblems = duplicateService.findPotentialDuplicates(db, {
    description: payload.description,
    categoryId,
  });

  const slaMap = getSlaMap(db);
  const slaRule = slaMap.get(priority) || { target_hours: 72 };
  const now = new Date();
  const slaDueAt = new Date(now.getTime() + slaRule.target_hours * 3600 * 1000).toISOString();

  const created = db.transaction(() => {
    const issueId = generateNextIssueId(db);
    const info = db
      .prepare(`
        INSERT INTO problems (
          issue_id, description, category_id, subcategory, priority, status,
          reporter_id, assigned_to_id, due_date, sla_due_at, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, 'Outstanding', ?, ?, ?, ?, ?, ?)
      `)
      .run(
        issueId,
        payload.description.trim(),
        categoryId,
        (payload.subcategory || '').trim(),
        priority,
        actorUser.id,
        assignedToId,
        payload.due_date || null,
        slaDueAt,
        now.toISOString(),
        now.toISOString()
      );

    const problemId = info.lastInsertRowid;

    auditService.recordActivity(db, {
      problemId,
      issueId,
      userId: actorUser.id,
      action: AUDIT_ACTIONS.PROBLEM_CREATED,
      changes: {
        priority,
        status: 'Outstanding',
        category_id: categoryId,
        assigned_to_id: assignedToId,
      },
      summary: `${actorUser.name} reported ${issueId} (${priority})`,
    });

    if (assignedToId) {
      auditService.recordActivity(db, {
        problemId,
        issueId,
        userId: actorUser.id,
        action: AUDIT_ACTIONS.ASSIGNED_CHANGED,
        changes: { from: null, to: assignedToId },
        summary: `Assigned to user #${assignedToId}`,
      });
    }

    return problemId;
  })();

  const problem = getProblemById(db, created);

  if (problem.priority === 'Critical') {
    notificationService.notifyCriticalReported(db, problem, actorUser.id);
  }
  if (assignedToId) {
    notificationService.notifyAssigned(db, problem, assignedToId, actorUser.id);
  }
  notificationService.emitToWorkspace('problem:created', problem);

  return { problem, similarProblems };
}

function getProblemById(db, idOrIssueId) {
  const isIssueCode = typeof idOrIssueId === 'string' && idOrIssueId.toUpperCase().startsWith('OPS-');
  const query = isIssueCode
    ? `${baseProblemSelect()} WHERE UPPER(p.issue_id) = UPPER(?)`
    : `${baseProblemSelect()} WHERE p.id = ?`;

  const row = db.prepare(query).get(isIssueCode ? idOrIssueId : Number(idOrIssueId));
  if (!row) {
    throw new AppError('Problem record not found.', 404, 'PROBLEM_NOT_FOUND');
  }

  const slaMap = getSlaMap(db);
  const enriched = enrichProblem(row, slaMap);

  const attachments = db
    .prepare(`
      SELECT a.id, a.problem_id, a.original_name, a.mime_type, a.size_bytes, a.created_at, u.name AS uploaded_by_name
      FROM attachments a
      JOIN users u ON u.id = a.uploaded_by
      WHERE a.problem_id = ?
      ORDER BY a.created_at DESC
    `)
    .all(row.id);

  return {
    ...enriched,
    attachments,
  };
}

function listProblems(db, filters = {}) {
  const conditions = [];
  const params = [];

  if (filters.search) {
    const q = `%${filters.search.trim()}%`;
    conditions.push('(p.description LIKE ? OR p.issue_id LIKE ? OR p.subcategory LIKE ? OR p.resolution_notes LIKE ?)');
    params.push(q, q, q, q);
  }

  if (filters.category_id) {
    conditions.push('p.category_id = ?');
    params.push(Number(filters.category_id));
  } else if (filters.category) {
    conditions.push('LOWER(c.name) = LOWER(?)');
    params.push(filters.category.trim());
  }

  if (filters.priority) {
    conditions.push('p.priority = ?');
    params.push(filters.priority);
  }

  if (filters.status) {
    if (filters.status === 'open') {
      conditions.push("p.status != 'Resolved'");
    } else {
      conditions.push('p.status = ?');
      params.push(filters.status);
    }
  }

  if (filters.reporter_id) {
    conditions.push('p.reporter_id = ?');
    params.push(Number(filters.reporter_id));
  }

  if (filters.assigned_to_id === 'unassigned') {
    conditions.push('p.assigned_to_id IS NULL');
  } else if (filters.assigned_to_id) {
    conditions.push('p.assigned_to_id = ?');
    params.push(Number(filters.assigned_to_id));
  }

  if (filters.start_date) {
    conditions.push('p.created_at >= ?');
    params.push(filters.start_date);
  }

  if (filters.end_date) {
    const endVal = filters.end_date.length === 10 ? `${filters.end_date}T23:59:59.999Z` : filters.end_date;
    conditions.push('p.created_at <= ?');
    params.push(endVal);
  }

  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const sortColumns = {
    created_at: 'p.created_at',
    updated_at: 'p.updated_at',
    priority: `CASE p.priority WHEN 'Critical' THEN 1 WHEN 'High' THEN 2 WHEN 'Medium' THEN 3 ELSE 4 END`,
    status: `CASE p.status WHEN 'Outstanding' THEN 1 WHEN 'In Progress' THEN 2 WHEN 'On Hold' THEN 3 ELSE 4 END`,
    issue_id: 'p.id',
    sla_due_at: 'p.sla_due_at',
  };

  const sortCol = sortColumns[filters.sort_by] || 'p.created_at';
  const sortDir = String(filters.sort_dir || 'desc').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

  const slaMap = getSlaMap(db);
  const nowMs = Date.now();

  // If overdue filter is requested, filter after SLA computation so it strictly matches live SLA settings
  if (filters.overdue === 'true' || filters.overdue === true) {
    const allMatching = db
      .prepare(`${baseProblemSelect()} ${whereSql} ORDER BY ${sortCol} ${sortDir}, p.id DESC`)
      .all(...params)
      .map((row) => enrichProblem(row, slaMap, nowMs))
      .filter((item) => item.is_overdue);

    const page = Math.max(1, Number(filters.page) || 1);
    const limit = Math.min(Math.max(1, Number(filters.limit) || 20), 100);
    const offset = (page - 1) * limit;
    return {
      items: allMatching.slice(offset, offset + limit),
      pagination: {
        total: allMatching.length,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(allMatching.length / limit)),
      },
    };
  }

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM problems p JOIN categories c ON c.id = p.category_id ${whereSql}`)
    .get(...params);
  const total = totalRow ? totalRow.cnt : 0;

  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(Math.max(1, Number(filters.limit) || 20), 100);
  const offset = (page - 1) * limit;

  const rows = db
    .prepare(`${baseProblemSelect()} ${whereSql} ORDER BY ${sortCol} ${sortDir}, p.id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);

  return {
    items: rows.map((row) => enrichProblem(row, slaMap, nowMs)),
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
}

function assertCanModifyProblem(problem, actorUser) {
  if (actorUser.role === 'Administrator') return;
  if (problem.reporter_id === actorUser.id || problem.assigned_to_id === actorUser.id) return;
  throw new AppError('You are only permitted to update problems you reported or are assigned to.', 403, 'FORBIDDEN');
}

function updateProblem(db, idOrIssueId, payload, actorUser) {
  const existing = getProblemById(db, idOrIssueId);
  assertCanModifyProblem(existing, actorUser);

  const updates = {};
  const changes = {};

  if (payload.description !== undefined && payload.description.trim() !== existing.description) {
    updates.description = payload.description.trim();
    changes.description = { from: existing.description, to: updates.description };
  }

  if (payload.category_id !== undefined || payload.category !== undefined) {
    const newCategoryId = resolveCategoryId(db, payload);
    if (newCategoryId !== existing.category_id) {
      updates.category_id = newCategoryId;
      changes.category_id = { from: existing.category_id, to: newCategoryId };
    }
  }

  if (payload.subcategory !== undefined && payload.subcategory.trim() !== existing.subcategory) {
    updates.subcategory = payload.subcategory.trim();
    changes.subcategory = { from: existing.subcategory, to: updates.subcategory };
  }

  if (payload.priority !== undefined && payload.priority !== existing.priority) {
    if (!PRIORITIES.includes(payload.priority)) {
      throw new AppError('Invalid priority value.', 400, 'INVALID_PRIORITY');
    }
    updates.priority = payload.priority;
    changes.priority = { from: existing.priority, to: payload.priority };

    const slaMap = getSlaMap(db);
    const rule = slaMap.get(payload.priority) || { target_hours: 72 };
    const createdMs = Date.parse(existing.created_at);
    updates.sla_due_at = new Date(createdMs + rule.target_hours * 3600 * 1000).toISOString();
  }

  if (payload.due_date !== undefined && payload.due_date !== existing.due_date) {
    updates.due_date = payload.due_date || null;
    changes.due_date = { from: existing.due_date, to: updates.due_date };
  }

  if (payload.resolution_notes !== undefined && payload.resolution_notes.trim() !== existing.resolution_notes) {
    updates.resolution_notes = payload.resolution_notes.trim();
    changes.resolution_notes = { from: existing.resolution_notes, to: updates.resolution_notes };
  }

  if (Object.keys(updates).length === 0) {
    return existing;
  }

  const nowIso = new Date().toISOString();
  updates.updated_at = nowIso;

  const setClauses = Object.keys(updates).map((k) => `${k} = ?`);
  const values = Object.values(updates);

  db.transaction(() => {
    db.prepare(`UPDATE problems SET ${setClauses.join(', ')} WHERE id = ?`).run(...values, existing.id);

    if (changes.priority) {
      auditService.recordActivity(db, {
        problemId: existing.id,
        issueId: existing.issue_id,
        userId: actorUser.id,
        action: AUDIT_ACTIONS.PRIORITY_CHANGED,
        changes: { priority: changes.priority },
        summary: `Priority changed from ${changes.priority.from} to ${changes.priority.to}`,
      });
    }

    const otherChanges = { ...changes };
    delete otherChanges.priority;
    if (Object.keys(otherChanges).length > 0) {
      auditService.recordActivity(db, {
        problemId: existing.id,
        issueId: existing.issue_id,
        userId: actorUser.id,
        action: AUDIT_ACTIONS.PROBLEM_UPDATED,
        changes: otherChanges,
        summary: `${actorUser.name} updated ${Object.keys(otherChanges).join(', ')}`,
      });
    }
  })();

  const updated = getProblemById(db, existing.id);
  notificationService.emitToWorkspace('problem:updated', updated);
  return updated;
}

function updateProblemStatus(db, idOrIssueId, { status, resolution_notes, note }, actorUser) {
  if (!STATUSES.includes(status)) {
    throw new AppError('Invalid status value.', 400, 'INVALID_STATUS');
  }

  const existing = getProblemById(db, idOrIssueId);
  assertCanModifyProblem(existing, actorUser);

  const nowIso = new Date().toISOString();
  const isReopening = existing.status === 'Resolved' && status !== 'Resolved';
  const isResolving = existing.status !== 'Resolved' && status === 'Resolved';
  const notesText = resolution_notes !== undefined ? resolution_notes.trim() : note ? note.trim() : undefined;

  if (existing.status === status && notesText === undefined) {
    return existing;
  }

  db.transaction(() => {
    let resolvedAt = existing.resolved_at;
    let reopenCount = existing.reopen_count;
    let slaDueAt = existing.sla_due_at;

    if (isResolving) {
      resolvedAt = nowIso;
    } else if (isReopening) {
      resolvedAt = null;
      reopenCount += 1;
      const slaMap = getSlaMap(db);
      const rule = slaMap.get(existing.priority) || { target_hours: 72 };
      slaDueAt = new Date(Date.now() + rule.target_hours * 3600 * 1000).toISOString();
    }

    const finalNotes =
      notesText !== undefined
        ? existing.resolution_notes && notesText && isReopening
          ? `${existing.resolution_notes}\n[Reopened]: ${notesText}`
          : notesText
        : existing.resolution_notes;

    db.prepare(`
      UPDATE problems
      SET status = ?, resolved_at = ?, reopen_count = ?, sla_due_at = ?, resolution_notes = ?, updated_at = ?
      WHERE id = ?
    `).run(status, resolvedAt, reopenCount, slaDueAt, finalNotes, nowIso, existing.id);

    let action = AUDIT_ACTIONS.STATUS_CHANGED;
    let summary = `Status changed from ${existing.status} to ${status}`;

    if (isResolving) {
      action = AUDIT_ACTIONS.PROBLEM_RESOLVED;
      summary = `${actorUser.name} resolved ${existing.issue_id}`;
    } else if (isReopening) {
      action = AUDIT_ACTIONS.PROBLEM_REOPENED;
      summary = `${actorUser.name} reopened ${existing.issue_id} (reopen #${reopenCount})`;
    }

    auditService.recordActivity(db, {
      problemId: existing.id,
      issueId: existing.issue_id,
      userId: actorUser.id,
      action,
      changes: {
        status: { from: existing.status, to: status },
        ...(notesText !== undefined ? { resolution_notes: notesText } : {}),
        ...(isReopening ? { reopen_count: reopenCount } : {}),
      },
      summary,
    });
  })();

  const updated = getProblemById(db, existing.id);

  if (isResolving) {
    notificationService.notifyResolved(db, updated, actorUser.id);
  } else if (isReopening) {
    notificationService.notifyReopened(db, updated, actorUser.id);
  }
  notificationService.emitToWorkspace('problem:updated', updated);

  return updated;
}

function assignProblem(db, idOrIssueId, assignedToId, actorUser) {
  if (actorUser.role !== 'Administrator') {
    throw new AppError('Only administrators can assign problems.', 403, 'FORBIDDEN');
  }

  const existing = getProblemById(db, idOrIssueId);
  const validAssigneeId = validateAssignee(db, assignedToId);

  if (existing.assigned_to_id === validAssigneeId) {
    return existing;
  }

  const assigneeUser = validAssigneeId
    ? db.prepare('SELECT id, name FROM users WHERE id = ?').get(validAssigneeId)
    : null;

  const nowIso = new Date().toISOString();

  db.transaction(() => {
    db.prepare('UPDATE problems SET assigned_to_id = ?, updated_at = ? WHERE id = ?').run(
      validAssigneeId,
      nowIso,
      existing.id
    );

    auditService.recordActivity(db, {
      problemId: existing.id,
      issueId: existing.issue_id,
      userId: actorUser.id,
      action: AUDIT_ACTIONS.ASSIGNED_CHANGED,
      changes: {
        assigned_to_id: { from: existing.assigned_to_id, to: validAssigneeId },
        assigned_to_name: { from: existing.assigned_to_name || null, to: assigneeUser ? assigneeUser.name : null },
      },
      summary: assigneeUser ? `Assigned to ${assigneeUser.name}` : 'Unassigned issue',
    });
  })();

  const updated = getProblemById(db, existing.id);
  if (validAssigneeId) {
    notificationService.notifyAssigned(db, updated, validAssigneeId, actorUser.id);
  }
  notificationService.emitToWorkspace('problem:updated', updated);

  return updated;
}

function addResolutionNotes(db, idOrIssueId, note, actorUser) {
  const existing = getProblemById(db, idOrIssueId);
  assertCanModifyProblem(existing, actorUser);

  const trimmed = note.trim();
  if (!trimmed) {
    throw new AppError('Resolution note cannot be empty.', 400, 'EMPTY_NOTE');
  }

  const nowIso = new Date().toISOString();
  const stamp = nowIso.slice(0, 16).replace('T', ' ');
  const combinedNotes = existing.resolution_notes
    ? `${existing.resolution_notes}\n[${stamp} - ${actorUser.name}]: ${trimmed}`
    : `[${stamp} - ${actorUser.name}]: ${trimmed}`;

  db.transaction(() => {
    db.prepare('UPDATE problems SET resolution_notes = ?, updated_at = ? WHERE id = ?').run(
      combinedNotes,
      nowIso,
      existing.id
    );

    auditService.recordActivity(db, {
      problemId: existing.id,
      issueId: existing.issue_id,
      userId: actorUser.id,
      action: AUDIT_ACTIONS.NOTES_ADDED,
      changes: { note: trimmed },
      summary: `${actorUser.name} added resolution notes`,
    });
  })();

  const updated = getProblemById(db, existing.id);
  notificationService.emitToWorkspace('problem:updated', updated);
  return updated;
}

module.exports = {
  getSlaMap,
  computeSlaInfo,
  createProblem,
  getProblemById,
  listProblems,
  updateProblem,
  updateProblemStatus,
  assignProblem,
  addResolutionNotes,
};
