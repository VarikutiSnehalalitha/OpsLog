'use strict';

function recordActivity(db, { problemId, issueId, userId = null, action, changes = {}, summary = '' }) {
  const stmt = db.prepare(`
    INSERT INTO problem_activity (problem_id, issue_id, user_id, action, changes_json, summary)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const info = stmt.run(
    problemId,
    issueId,
    userId,
    action,
    JSON.stringify(changes || {}),
    summary || ''
  );
  return info.lastInsertRowid;
}

function getProblemActivity(db, problemId) {
  const rows = db
    .prepare(`
      SELECT
        pa.id,
        pa.problem_id,
        pa.issue_id,
        pa.user_id,
        pa.action,
        pa.changes_json,
        pa.summary,
        pa.created_at,
        u.name AS user_name,
        u.email AS user_email,
        u.role AS user_role,
        u.avatar_color AS user_avatar_color
      FROM problem_activity pa
      LEFT JOIN users u ON u.id = pa.user_id
      WHERE pa.problem_id = ?
      ORDER BY pa.created_at DESC, pa.id DESC
    `)
    .all(problemId);

  return rows.map((row) => ({
    ...row,
    changes: safeJsonParse(row.changes_json, {}),
  }));
}

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

module.exports = {
  recordActivity,
  getProblemActivity,
};
