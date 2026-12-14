'use strict';

const express = require('express');
const bcrypt = require('bcrypt');
const { z } = require('zod');
const { getDb } = require('../config/database');
const config = require('../config/environment');
const { ROLES } = require('../config/constants');
const { validate } = require('../middleware/validation');
const { ensureCsrfToken, requireAuth } = require('../middleware/auth');
const { AppError } = require('../middleware/errorHandler');
const logger = require('../config/logger');

function createAuthRouter(authLimiter) {
  const router = express.Router();

  const setupSchema = z.object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
    email: z.string().trim().email('Valid email is required').max(120).toLowerCase(),
    password: z.string().min(8, 'Password must be at least 8 characters').max(128),
    job_title: z.string().trim().max(80).optional().default('Operations Lead'),
    organization_name: z.string().trim().min(2).max(100).optional(),
  });

  const loginSchema = z.object({
    email: z.string().trim().email('Valid email is required').max(120).toLowerCase(),
    password: z.string().min(1, 'Password is required').max(128),
  });

  router.get('/setup-status', (req, res) => {
    const db = getDb();
    const row = db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE role = ?').get(ROLES.ADMIN);
    res.json({
      success: true,
      data: {
        needsSetup: (row ? row.cnt : 0) === 0,
      },
    });
  });

  router.post('/setup', authLimiter, validate({ body: setupSchema }), async (req, res, next) => {
    try {
      const db = getDb();
      const existingAdmins = db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE role = ?').get(ROLES.ADMIN).cnt;
      if (existingAdmins > 0) {
        return next(new AppError('Initial administrator setup has already been completed.', 409, 'SETUP_ALREADY_DONE'));
      }

      const { name, email, password, job_title, organization_name } = req.body;
      const rounds = config.isTest ? 4 : 12;
      const passwordHash = await bcrypt.hash(password, rounds);

      const userId = db.transaction(() => {
        const info = db
          .prepare(`
            INSERT INTO users (name, email, password_hash, role, job_title, avatar_color)
            VALUES (?, ?, ?, ?, ?, ?)
          `)
          .run(name, email, passwordHash, ROLES.ADMIN, job_title || 'Operations Lead', '#B7A4FF');

        if (organization_name) {
          db.prepare(`
            INSERT INTO application_settings (key, value, description, updated_at)
            VALUES ('organization_name', ?, 'Displayed workspace name', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
          `).run(organization_name);
        }

        return info.lastInsertRowid;
      })();

      const user = db
        .prepare('SELECT id, name, email, role, job_title, avatar_color, is_active, created_at FROM users WHERE id = ?')
        .get(userId);

      req.session.regenerate((err) => {
        if (err) return next(err);
        req.session.userId = user.id;
        const csrfToken = ensureCsrfToken(req);
        logger.info({ userId: user.id, email: user.email }, 'Initial administrator account created');
        return res.status(201).json({
          success: true,
          data: { user, csrfToken },
        });
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', authLimiter, validate({ body: loginSchema }), async (req, res, next) => {
    try {
      const db = getDb();
      const { email, password } = req.body;

      const userRow = db
        .prepare('SELECT id, name, email, password_hash, role, job_title, avatar_color, is_active, created_at FROM users WHERE LOWER(email) = LOWER(?)')
        .get(email);

      if (!userRow) {
        return next(new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS'));
      }

      if (!userRow.is_active) {
        return next(new AppError('This account has been deactivated. Contact an administrator.', 403, 'ACCOUNT_INACTIVE'));
      }

      const valid = await bcrypt.compare(password, userRow.password_hash);
      if (!valid) {
        return next(new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS'));
      }

      const safeUser = {
        id: userRow.id,
        name: userRow.name,
        email: userRow.email,
        role: userRow.role,
        job_title: userRow.job_title,
        avatar_color: userRow.avatar_color,
        is_active: userRow.is_active,
        created_at: userRow.created_at,
      };

      req.session.regenerate((err) => {
        if (err) return next(err);
        req.session.userId = safeUser.id;
        const csrfToken = ensureCsrfToken(req);
        logger.info({ userId: safeUser.id }, 'User logged in');
        return res.json({
          success: true,
          data: { user: safeUser, csrfToken },
        });
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', requireAuth, (req, res, next) => {
    const userId = req.user.id;
    req.session.destroy((err) => {
      if (err) return next(err);
      res.clearCookie('opslog.sid');
      logger.info({ userId }, 'User logged out');
      return res.json({
        success: true,
        data: { message: 'Logged out successfully.' },
      });
    });
  });

  router.get('/me', requireAuth, (req, res) => {
    const csrfToken = ensureCsrfToken(req);
    res.json({
      success: true,
      data: {
        user: req.user,
        csrfToken,
      },
    });
  });

  router.get('/csrf-token', requireAuth, (req, res) => {
    const csrfToken = ensureCsrfToken(req);
    res.json({
      success: true,
      data: { csrfToken },
    });
  });

  return router;
}

module.exports = createAuthRouter;
