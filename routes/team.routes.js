'use strict';

const express = require('express');
const bcrypt = require('bcrypt');
const { z } = require('zod');
const { getDb } = require('../config/database');
const config = require('../config/environment');
const { ROLES } = require('../config/constants');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { validate } = require('../middleware/validation');
const { AppError } = require('../middleware/errorHandler');

const router = express.Router();

const AVATAR_COLORS = ['#B7A4FF', '#8170EA', '#8EE0C1', '#A7C99B', '#789B72', '#60A5FA', '#F59E0B', '#F472B6'];

const createMemberSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  email: z.string().trim().email('Valid email is required').max(120).toLowerCase(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  role: z.enum([ROLES.ADMIN, ROLES.MEMBER]).default(ROLES.MEMBER),
  job_title: z.string().trim().max(80).optional().default('Operations Specialist'),
});

const updateMemberSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  email: z.string().trim().email().max(120).toLowerCase().optional(),
  role: z.enum([ROLES.ADMIN, ROLES.MEMBER]).optional(),
  job_title: z.string().trim().max(80).optional(),
  is_active: z.boolean().optional(),
  password: z.string().min(8).max(128).optional(),
});

const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

router.use(requireAuth);

router.get('/', (req, res) => {
  const db = getDb();
  const isAdmin = req.user.role === ROLES.ADMIN;

  const rows = db
    .prepare(`
      SELECT
        u.id,
        u.name,
        ${isAdmin ? 'u.email,' : ''}
        u.role,
        u.job_title,
        u.avatar_color,
        u.is_active,
        u.created_at,
        (SELECT COUNT(*) FROM problems p WHERE p.assigned_to_id = u.id AND p.status != 'Resolved') AS open_assigned_count,
        (SELECT COUNT(*) FROM problems p WHERE p.assigned_to_id = u.id AND p.status = 'Resolved') AS resolved_count
      FROM users u
      ${isAdmin ? '' : 'WHERE u.is_active = 1'}
      ORDER BY u.role ASC, u.name ASC
    `)
    .all();

  res.json({
    success: true,
    data: { members: rows },
  });
});

router.post('/', requireAdmin, validate({ body: createMemberSchema }), async (req, res, next) => {
  try {
    const db = getDb();
    const { name, email, password, role, job_title } = req.body;

    const existing = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(email);
    if (existing) {
      return next(new AppError('A team member with this email already exists.', 409, 'EMAIL_EXISTS'));
    }

    const rounds = config.isTest ? 4 : 12;
    const passwordHash = await bcrypt.hash(password, rounds);
    const totalCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
    const color = AVATAR_COLORS[totalCount % AVATAR_COLORS.length];

    const info = db
      .prepare(`
        INSERT INTO users (name, email, password_hash, role, job_title, avatar_color)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(name, email, passwordHash, role, job_title || 'Operations Specialist', color);

    const member = db
      .prepare('SELECT id, name, email, role, job_title, avatar_color, is_active, created_at FROM users WHERE id = ?')
      .get(info.lastInsertRowid);

    res.status(201).json({
      success: true,
      data: { member },
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', requireAdmin, validate({ params: idParamSchema, body: updateMemberSchema }), async (req, res, next) => {
  try {
    const db = getDb();
    const targetId = req.params.id;
    const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);

    if (!existing) {
      return next(new AppError('Team member not found.', 404, 'USER_NOT_FOUND'));
    }

    // Prevent removing/deactivating the last active Administrator
    const demotingAdmin =
      existing.role === ROLES.ADMIN &&
      ((req.body.role && req.body.role !== ROLES.ADMIN) || req.body.is_active === false);

    if (demotingAdmin) {
      const otherAdmins = db
        .prepare('SELECT COUNT(*) AS cnt FROM users WHERE role = ? AND is_active = 1 AND id != ?')
        .get(ROLES.ADMIN, targetId).cnt;
      if (otherAdmins === 0) {
        return next(new AppError('Cannot demote or deactivate the last active Administrator.', 400, 'LAST_ADMIN'));
      }
    }

    const updates = [];
    const params = [];

    if (req.body.name !== undefined) {
      updates.push('name = ?');
      params.push(req.body.name);
    }
    if (req.body.email !== undefined) {
      const dup = db
        .prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id != ?')
        .get(req.body.email, targetId);
      if (dup) {
        return next(new AppError('Another team member already uses this email.', 409, 'EMAIL_EXISTS'));
      }
      updates.push('email = ?');
      params.push(req.body.email);
    }
    if (req.body.role !== undefined) {
      updates.push('role = ?');
      params.push(req.body.role);
    }
    if (req.body.job_title !== undefined) {
      updates.push('job_title = ?');
      params.push(req.body.job_title);
    }
    if (req.body.is_active !== undefined) {
      updates.push('is_active = ?');
      params.push(req.body.is_active ? 1 : 0);
    }
    if (req.body.password !== undefined) {
      const rounds = config.isTest ? 4 : 12;
      const hash = await bcrypt.hash(req.body.password, rounds);
      updates.push('password_hash = ?');
      params.push(hash);
    }

    if (updates.length > 0) {
      updates.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
      db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...params, targetId);
    }

    const member = db
      .prepare('SELECT id, name, email, role, job_title, avatar_color, is_active, created_at FROM users WHERE id = ?')
      .get(targetId);

    res.json({
      success: true,
      data: { member },
    });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', requireAdmin, validate({ params: idParamSchema }), (req, res, next) => {
  const db = getDb();
  const targetId = req.params.id;

  if (targetId === req.user.id) {
    return next(new AppError('You cannot delete or deactivate your own account.', 400, 'SELF_DELETE'));
  }

  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
  if (!existing) {
    return next(new AppError('Team member not found.', 404, 'USER_NOT_FOUND'));
  }

  if (existing.role === ROLES.ADMIN) {
    const otherAdmins = db
      .prepare('SELECT COUNT(*) AS cnt FROM users WHERE role = ? AND is_active = 1 AND id != ?')
      .get(ROLES.ADMIN, targetId).cnt;
    if (otherAdmins === 0) {
      return next(new AppError('Cannot deactivate the last active Administrator.', 400, 'LAST_ADMIN'));
    }
  }

  // Deactivate rather than hard-delete to preserve referential integrity of problem/audit history
  db.prepare("UPDATE users SET is_active = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(
    targetId
  );

  res.json({
    success: true,
    data: { message: 'Team member deactivated.', id: targetId },
  });
});

module.exports = router;
