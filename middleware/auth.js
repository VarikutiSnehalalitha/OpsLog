'use strict';

const crypto = require('crypto');
const { getDb } = require('../config/database');
const { ROLES } = require('../config/constants');
const { AppError } = require('./errorHandler');

function ensureCsrfToken(req) {
  if (!req.session) return null;
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }
  return req.session.csrfToken;
}

function attachUser(req, res, next) {
  if (!req.session || !req.session.userId) {
    req.user = null;
    return next();
  }

  const db = getDb();
  const user = db
    .prepare(
      `SELECT id, name, email, role, job_title, avatar_color, is_active, created_at
       FROM users
       WHERE id = ?`
    )
    .get(req.session.userId);

  if (!user || !user.is_active) {
    req.session.destroy(() => {});
    req.user = null;
    return next();
  }

  req.user = user;
  ensureCsrfToken(req);
  return next();
}

function requireAuth(req, res, next) {
  if (!req.user) {
    return next(new AppError('Authentication required.', 401, 'UNAUTHORIZED'));
  }
  return next();
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError('Authentication required.', 401, 'UNAUTHORIZED'));
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(new AppError('You do not have permission to perform this action.', 403, 'FORBIDDEN'));
    }
    return next();
  };
}

const requireAdmin = requireRole(ROLES.ADMIN);

function verifyCsrf(req, res, next) {
  const safeMethods = ['GET', 'HEAD', 'OPTIONS'];
  if (safeMethods.includes(req.method)) {
    return next();
  }

  // Pre-auth login & initial admin setup are exempt before session authentication exists
  if (req.path === '/api/auth/login' || req.path === '/api/auth/setup') {
    return next();
  }

  // Only enforce CSRF when a session user is authenticated via cookie
  if (!req.session || !req.session.userId) {
    return next();
  }

  const expected = req.session.csrfToken;
  const provided = req.headers['x-csrf-token'] || (req.body && req.body._csrf);

  if (!expected || !provided || typeof provided !== 'string') {
    return next(new AppError('Missing or invalid CSRF token.', 403, 'CSRF_INVALID'));
  }

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');

  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return next(new AppError('Invalid CSRF token.', 403, 'CSRF_INVALID'));
  }

  return next();
}

module.exports = {
  ensureCsrfToken,
  attachUser,
  requireAuth,
  requireRole,
  requireAdmin,
  verifyCsrf,
};
