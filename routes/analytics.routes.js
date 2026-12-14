'use strict';

const express = require('express');
const { z } = require('zod');
const { getDb } = require('../config/database');
const { requireAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validation');
const analyticsService = require('../services/analytics.service');

const router = express.Router();

const rangeQuerySchema = z.object({
  start_date: z.string().max(40).optional(),
  end_date: z.string().max(40).optional(),
});

router.use(requireAuth);

router.get('/overview', validate({ query: rangeQuerySchema }), (req, res) => {
  const db = getDb();
  const data = analyticsService.getOverview(db, req.query);
  res.json({ success: true, data });
});

router.get('/categories', validate({ query: rangeQuerySchema }), (req, res) => {
  const db = getDb();
  const categories = analyticsService.getCategoryBreakdown(db, req.query);
  res.json({ success: true, data: { categories } });
});

router.get('/trends', validate({ query: rangeQuerySchema }), (req, res) => {
  const db = getDb();
  const trends = analyticsService.getTrends(db, req.query);
  res.json({ success: true, data: trends });
});

router.get('/resolution', validate({ query: rangeQuerySchema }), (req, res) => {
  const db = getDb();
  const resolution = analyticsService.getResolutionPerformance(db, req.query);
  res.json({ success: true, data: resolution });
});

router.get('/recurring', validate({ query: rangeQuerySchema }), (req, res) => {
  const db = getDb();
  const recurring = analyticsService.getRecurringIntelligence(db, req.query);
  res.json({ success: true, data: recurring });
});

module.exports = router;
