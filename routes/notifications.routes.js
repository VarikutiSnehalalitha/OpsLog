'use strict';

const express = require('express');
const { z } = require('zod');
const { getDb } = require('../config/database');
const { requireAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validation');
const { AppError } = require('../middleware/errorHandler');
const notificationService = require('../services/notification.service');

const router = express.Router();

const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

router.use(requireAuth);

router.get('/', (req, res) => {
  const db = getDb();
  const unreadOnly = req.query.unread_only === 'true';
  const limit = req.query.limit ? Number(req.query.limit) : 40;
  const result = notificationService.getUserNotifications(db, req.user.id, { unreadOnly, limit });
  res.json({
    success: true,
    data: result,
  });
});

router.patch('/read-all', (req, res) => {
  const db = getDb();
  const updatedCount = notificationService.markAllAsRead(db, req.user.id);
  res.json({
    success: true,
    data: { updatedCount },
  });
});

router.patch('/:id/read', validate({ params: idParamSchema }), (req, res, next) => {
  const db = getDb();
  const ok = notificationService.markAsRead(db, req.user.id, req.params.id);
  if (!ok) {
    return next(new AppError('Notification not found.', 404, 'NOTIFICATION_NOT_FOUND'));
  }
  return res.json({
    success: true,
    data: { id: req.params.id, is_read: true },
  });
});

module.exports = router;
