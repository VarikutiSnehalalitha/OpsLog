'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const { z } = require('zod');
const { getDb } = require('../config/database');
const config = require('../config/environment');
const { PRIORITIES, STATUSES } = require('../config/constants');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { validate } = require('../middleware/validation');
const { AppError } = require('../middleware/errorHandler');
const problemService = require('../services/problem.service');
const duplicateService = require('../services/duplicate.service');
const auditService = require('../services/audit.service');
const attachmentService = require('../services/attachment.service');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.maxFileSizeBytes,
    files: 5,
  },
});

const createProblemSchema = z
  .object({
    description: z
      .string()
      .trim()
      .min(5, 'Description must be at least 5 characters.')
      .max(4000, 'Description cannot exceed 4000 characters.'),
    category_id: z.coerce.number().int().positive().optional(),
    category: z.string().trim().min(1).max(80).optional(),
    subcategory: z.string().trim().max(80).optional().default(''),
    priority: z.enum(PRIORITIES).default('Medium'),
    assigned_to_id: z.coerce.number().int().positive().nullable().optional(),
    due_date: z
      .string()
      .trim()
      .refine((v) => v === '' || !Number.isNaN(Date.parse(v)), 'Invalid due date')
      .nullable()
      .optional(),
  })
  .refine((data) => Boolean(data.category_id || data.category), {
    message: 'Category is required.',
    path: ['category_id'],
  });

const updateProblemSchema = z.object({
  description: z.string().trim().min(5).max(4000).optional(),
  category_id: z.coerce.number().int().positive().optional(),
  category: z.string().trim().min(1).max(80).optional(),
  subcategory: z.string().trim().max(80).optional(),
  priority: z.enum(PRIORITIES).optional(),
  due_date: z
    .string()
    .trim()
    .refine((v) => v === '' || !Number.isNaN(Date.parse(v)), 'Invalid due date')
    .nullable()
    .optional(),
  resolution_notes: z.string().trim().max(4000).optional(),
});

const statusUpdateSchema = z.object({
  status: z.enum(STATUSES),
  resolution_notes: z.string().trim().max(4000).optional(),
  note: z.string().trim().max(4000).optional(),
});

const assignSchema = z.object({
  assigned_to_id: z.coerce.number().int().positive().nullable(),
});

const notesSchema = z.object({
  note: z.string().trim().min(1, 'Note cannot be empty').max(4000),
});

const duplicateCheckSchema = z.object({
  description: z.string().trim().min(3).max(4000),
  category_id: z.coerce.number().int().positive().nullable().optional(),
});

const savedFilterSchema = z.object({
  name: z.string().trim().min(2).max(60),
  filters: z.record(z.any()),
});

const listQuerySchema = z.object({
  search: z.string().max(200).optional(),
  category_id: z.coerce.number().int().positive().optional(),
  category: z.string().max(80).optional(),
  priority: z.enum(PRIORITIES).optional(),
  status: z.enum([...STATUSES, 'open']).optional(),
  reporter_id: z.coerce.number().int().positive().optional(),
  assigned_to_id: z.string().max(20).optional(),
  start_date: z.string().max(40).optional(),
  end_date: z.string().max(40).optional(),
  overdue: z.enum(['true', 'false']).optional(),
  sort_by: z.enum(['created_at', 'updated_at', 'priority', 'status', 'issue_id', 'sla_due_at']).optional(),
  sort_dir: z.enum(['asc', 'desc', 'ASC', 'DESC']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const idParamSchema = z.object({
  id: z.string().trim().min(1).max(32),
});

const attachmentParamSchema = z.object({
  id: z.string().trim().min(1).max(32),
  attachmentId: z.coerce.number().int().positive(),
});

router.use(requireAuth);

// Saved filters endpoints
router.get('/filters/saved', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, name, filters_json, created_at FROM saved_filters WHERE user_id = ? ORDER BY created_at DESC')
    .all(req.user.id)
    .map((r) => ({
      id: r.id,
      name: r.name,
      filters: JSON.parse(r.filters_json),
      created_at: r.created_at,
    }));
  res.json({ success: true, data: { filters: rows } });
});

router.post('/filters/saved', validate({ body: savedFilterSchema }), (req, res) => {
  const db = getDb();
  const info = db
    .prepare('INSERT INTO saved_filters (user_id, name, filters_json) VALUES (?, ?, ?)')
    .run(req.user.id, req.body.name, JSON.stringify(req.body.filters));
  res.status(201).json({
    success: true,
    data: {
      filter: {
        id: info.lastInsertRowid,
        name: req.body.name,
        filters: req.body.filters,
      },
    },
  });
});

router.delete('/filters/saved/:filterId', (req, res, next) => {
  const db = getDb();
  const filterId = Number(req.params.filterId);
  if (!Number.isInteger(filterId) || filterId <= 0) {
    return next(new AppError('Invalid filter ID.', 400, 'INVALID_ID'));
  }
  const info = db.prepare('DELETE FROM saved_filters WHERE id = ? AND user_id = ?').run(filterId, req.user.id);
  if (info.changes === 0) {
    return next(new AppError('Saved filter not found.', 404, 'NOT_FOUND'));
  }
  return res.json({ success: true, data: { deleted: true } });
});

router.post('/check-duplicates', validate({ body: duplicateCheckSchema }), (req, res) => {
  const db = getDb();
  const matches = duplicateService.findPotentialDuplicates(db, {
    description: req.body.description,
    categoryId: req.body.category_id || null,
  });
  res.json({
    success: true,
    data: { matches },
  });
});

router.get('/', validate({ query: listQuerySchema }), (req, res) => {
  const db = getDb();
  const result = problemService.listProblems(db, req.query);
  res.json({
    success: true,
    data: result,
  });
});

router.post('/', validate({ body: createProblemSchema }), (req, res, next) => {
  try {
    const db = getDb();
    const { problem, similarProblems } = problemService.createProblem(db, req.body, req.user);
    res.status(201).json({
      success: true,
      data: {
        problem,
        similarProblems,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', validate({ params: idParamSchema }), (req, res, next) => {
  try {
    const db = getDb();
    const problem = problemService.getProblemById(db, req.params.id);
    res.json({
      success: true,
      data: { problem },
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', validate({ params: idParamSchema, body: updateProblemSchema }), (req, res, next) => {
  try {
    const db = getDb();
    const problem = problemService.updateProblem(db, req.params.id, req.body, req.user);
    res.json({
      success: true,
      data: { problem },
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id/status', validate({ params: idParamSchema, body: statusUpdateSchema }), (req, res, next) => {
  try {
    const db = getDb();
    const problem = problemService.updateProblemStatus(db, req.params.id, req.body, req.user);
    res.json({
      success: true,
      data: { problem },
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id/assign', requireAdmin, validate({ params: idParamSchema, body: assignSchema }), (req, res, next) => {
  try {
    const db = getDb();
    const problem = problemService.assignProblem(db, req.params.id, req.body.assigned_to_id, req.user);
    res.json({
      success: true,
      data: { problem },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/notes', validate({ params: idParamSchema, body: notesSchema }), (req, res, next) => {
  try {
    const db = getDb();
    const problem = problemService.addResolutionNotes(db, req.params.id, req.body.note, req.user);
    res.status(201).json({
      success: true,
      data: { problem },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/activity', validate({ params: idParamSchema }), (req, res, next) => {
  try {
    const db = getDb();
    const problem = problemService.getProblemById(db, req.params.id);
    const activity = auditService.getProblemActivity(db, problem.id);
    res.json({
      success: true,
      data: { issue_id: problem.issue_id, activity },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/attachments', validate({ params: idParamSchema }), upload.single('file'), (req, res, next) => {
  try {
    const db = getDb();
    const problem = problemService.getProblemById(db, req.params.id);
    if (req.user.role !== 'Administrator' && problem.reporter_id !== req.user.id && problem.assigned_to_id !== req.user.id) {
      return next(new AppError('Not authorized to upload attachments to this problem.', 403, 'FORBIDDEN'));
    }
    const attachment = attachmentService.saveAttachment(db, {
      problem,
      file: req.file,
      actorUser: req.user,
    });
    res.status(201).json({
      success: true,
      data: { attachment },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/attachments/:attachmentId', validate({ params: attachmentParamSchema }), (req, res, next) => {
  try {
    const db = getDb();
    const problem = problemService.getProblemById(db, req.params.id);
    const record = attachmentService.getAttachmentRecord(db, problem.id, req.params.attachmentId);
    const filePath = path.join(config.uploadDir, record.stored_name);

    if (!fs.existsSync(filePath)) {
      return next(new AppError('Attachment file missing on storage.', 404, 'FILE_MISSING'));
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', record.mime_type);
    res.setHeader('Content-Disposition', `attachment; filename="${record.original_name.replace(/"/g, '')}"`);
    return res.sendFile(filePath);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
