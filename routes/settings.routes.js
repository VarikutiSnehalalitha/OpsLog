'use strict';

const express = require('express');
const { z } = require('zod');
const { getDb, createBackup, listBackups } = require('../config/database');
const { PRIORITIES, THEMES } = require('../config/constants');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { validate } = require('../middleware/validation');
const { AppError } = require('../middleware/errorHandler');

const router = express.Router();

const updateSettingsSchema = z.object({
  organization_name: z.string().trim().min(2).max(100).optional(),
  team_capacity: z.coerce.number().int().min(1).max(200).optional(),
  default_theme: z.enum(THEMES).optional(),
  duplicate_threshold: z.coerce.number().min(0.1).max(0.9).optional(),
  sla_check_interval_minutes: z.coerce.number().int().min(1).max(60).optional(),
});

const updateSlaSchema = z.object({
  targets: z
    .array(
      z.object({
        priority: z.enum(PRIORITIES),
        target_hours: z.coerce.number().int().min(1).max(720),
        warning_threshold_pct: z.coerce.number().int().min(10).max(99).optional().default(80),
      })
    )
    .min(1),
});

const createCategorySchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(240).optional().default(''),
  subcategories: z.array(z.string().trim().min(1).max(60)).optional().default([]),
});

const updateCategorySchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  description: z.string().trim().max(240).optional(),
  subcategories: z.array(z.string().trim().min(1).max(60)).optional(),
  is_active: z.boolean().optional(),
});

router.use(requireAuth);

// Public-to-team read endpoints for dropdowns and SLA indicators
router.get('/categories', (req, res) => {
  const db = getDb();
  const includeInactive = req.query.include_inactive === 'true' && req.user.role === 'Administrator';
  const rows = db
    .prepare(
      `SELECT id, name, description, subcategories_json, is_active, sort_order
       FROM categories
       ${includeInactive ? '' : 'WHERE is_active = 1'}
       ORDER BY sort_order ASC, name ASC`
    )
    .all()
    .map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      subcategories: JSON.parse(c.subcategories_json || '[]'),
      is_active: Boolean(c.is_active),
      sort_order: c.sort_order,
    }));

  res.json({ success: true, data: { categories: rows } });
});

router.post('/categories', requireAdmin, validate({ body: createCategorySchema }), (req, res, next) => {
  try {
    const db = getDb();
    const existing = db.prepare('SELECT id FROM categories WHERE LOWER(name) = LOWER(?)').get(req.body.name);
    if (existing) {
      return next(new AppError('Category already exists.', 409, 'CATEGORY_EXISTS'));
    }
    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM categories').get().m;
    const info = db
      .prepare('INSERT INTO categories (name, description, subcategories_json, sort_order) VALUES (?, ?, ?, ?)')
      .run(req.body.name, req.body.description, JSON.stringify(req.body.subcategories), maxOrder + 1);

    const created = db.prepare('SELECT * FROM categories WHERE id = ?').get(info.lastInsertRowid);
    return res.status(201).json({
      success: true,
      data: {
        category: {
          ...created,
          subcategories: JSON.parse(created.subcategories_json),
          is_active: Boolean(created.is_active),
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/categories/:id', requireAdmin, validate({ body: updateCategorySchema }), (req, res, next) => {
  try {
    const db = getDb();
    const catId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM categories WHERE id = ?').get(catId);
    if (!existing) {
      return next(new AppError('Category not found.', 404, 'CATEGORY_NOT_FOUND'));
    }

    const updates = [];
    const params = [];
    if (req.body.name !== undefined) {
      updates.push('name = ?');
      params.push(req.body.name);
    }
    if (req.body.description !== undefined) {
      updates.push('description = ?');
      params.push(req.body.description);
    }
    if (req.body.subcategories !== undefined) {
      updates.push('subcategories_json = ?');
      params.push(JSON.stringify(req.body.subcategories));
    }
    if (req.body.is_active !== undefined) {
      updates.push('is_active = ?');
      params.push(req.body.is_active ? 1 : 0);
    }

    if (updates.length > 0) {
      db.prepare(`UPDATE categories SET ${updates.join(', ')} WHERE id = ?`).run(...params, catId);
    }

    const updated = db.prepare('SELECT * FROM categories WHERE id = ?').get(catId);
    return res.json({
      success: true,
      data: {
        category: {
          ...updated,
          subcategories: JSON.parse(updated.subcategories_json),
          is_active: Boolean(updated.is_active),
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/sla', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT priority, target_hours, warning_threshold_pct, updated_at
      FROM sla_settings
      ORDER BY CASE priority WHEN 'Critical' THEN 1 WHEN 'High' THEN 2 WHEN 'Medium' THEN 3 ELSE 4 END
    `)
    .all();
  res.json({ success: true, data: { targets: rows } });
});

router.patch('/sla', requireAdmin, validate({ body: updateSlaSchema }), (req, res) => {
  const db = getDb();
  const upsert = db.prepare(`
    INSERT INTO sla_settings (priority, target_hours, warning_threshold_pct, updated_at)
    VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ON CONFLICT(priority) DO UPDATE SET
      target_hours = excluded.target_hours,
      warning_threshold_pct = excluded.warning_threshold_pct,
      updated_at = excluded.updated_at
  `);

  db.transaction(() => {
    for (const item of req.body.targets) {
      upsert.run(item.priority, item.target_hours, item.warning_threshold_pct);
    }
  })();

  const targets = db
    .prepare(`
      SELECT priority, target_hours, warning_threshold_pct, updated_at
      FROM sla_settings
      ORDER BY CASE priority WHEN 'Critical' THEN 1 WHEN 'High' THEN 2 WHEN 'Medium' THEN 3 ELSE 4 END
    `)
    .all();

  res.json({ success: true, data: { targets } });
});

router.get('/', (req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT key, value, description, updated_at FROM application_settings').all();
  const settings = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  res.json({ success: true, data: { settings, details: rows } });
});

router.patch('/', requireAdmin, validate({ body: updateSettingsSchema }), (req, res) => {
  const db = getDb();
  const upsert = db.prepare(`
    INSERT INTO application_settings (key, value, updated_at)
    VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);

  db.transaction(() => {
    for (const [k, v] of Object.entries(req.body)) {
      if (v !== undefined) {
        upsert.run(k, String(v));
      }
    }
  })();

  const rows = db.prepare('SELECT key, value, description, updated_at FROM application_settings').all();
  const settings = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  res.json({ success: true, data: { settings, details: rows } });
});

router.get('/backups', requireAdmin, (req, res) => {
  const backups = listBackups();
  res.json({ success: true, data: { backups } });
});

router.post('/backups', requireAdmin, async (req, res, next) => {
  try {
    const db = getDb();
    const label = req.body && req.body.label ? String(req.body.label) : 'manual';
    const backup = await createBackup(db, undefined, label);
    res.status(201).json({ success: true, data: { backup } });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
