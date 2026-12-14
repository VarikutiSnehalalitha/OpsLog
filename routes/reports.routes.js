'use strict';

const express = require('express');
const { z } = require('zod');
const { getDb } = require('../config/database');
const { PRIORITIES, STATUSES } = require('../config/constants');
const { requireAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validation');
const reportService = require('../services/report.service');

const router = express.Router();

const reportQuerySchema = z.object({
  report_type: z
    .enum(['all', 'outstanding', 'resolved', 'category', 'priority', 'team_performance'])
    .optional()
    .default('all'),
  start_date: z.string().max(40).optional(),
  end_date: z.string().max(40).optional(),
  category_id: z.coerce.number().int().positive().optional(),
  priority: z.enum(PRIORITIES).optional(),
  status: z.enum(STATUSES).optional(),
  ids: z.string().max(1000).optional(),
});

router.use(requireAuth);

router.get('/summary', validate({ query: reportQuerySchema }), (req, res) => {
  const db = getDb();
  const summary = reportService.generateSummaryReport(db, req.query);
  res.json({
    success: true,
    data: summary,
  });
});

router.get('/csv', validate({ query: reportQuerySchema }), (req, res) => {
  const db = getDb();
  const csv = reportService.generateCsvReport(db, req.query);
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `opslog-${req.query.report_type || 'all'}-${stamp}.csv`;

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(csv);
});

router.get('/pdf', validate({ query: reportQuerySchema }), async (req, res, next) => {
  try {
    const db = getDb();
    const pdfBuffer = await reportService.generatePdfBuffer(db, req.query);
    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `opslog-${req.query.report_type || 'all'}-${stamp}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(pdfBuffer);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
