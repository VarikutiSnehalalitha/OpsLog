'use strict';

const path = require('path');
const crypto = require('crypto');
require('dotenv').config();

const ROOT_DIR = path.resolve(__dirname, '..');

function parseBool(val, fallback = false) {
  if (val === undefined || val === null || val === '') return fallback;
  return String(val).toLowerCase() === 'true' || val === '1';
}

function parseIntSafe(val, fallback) {
  const parsed = parseInt(val, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const isTest = process.env.NODE_ENV === 'test';
const isProduction = process.env.NODE_ENV === 'production';

// Ephemeral fallback secret for local dev/test when SESSION_SECRET is unset
const fallbackSecret = crypto.randomBytes(32).toString('hex');
const sessionSecret = process.env.SESSION_SECRET && process.env.SESSION_SECRET !== 'change-this-to-a-strong-random-32-char-secret'
  ? process.env.SESSION_SECRET
  : (isProduction ? null : fallbackSecret);

if (isProduction && !sessionSecret) {
  throw new Error('SESSION_SECRET must be explicitly set to a strong secret in production.');
}

const config = {
  rootDir: ROOT_DIR,
  nodeEnv: process.env.NODE_ENV || 'development',
  isTest,
  isProduction,
  port: parseIntSafe(process.env.PORT, 3000),
  host: process.env.HOST || '127.0.0.1',
  sessionSecret,
  cookieSecure: parseBool(process.env.COOKIE_SECURE, false),
  trustProxy: parseBool(process.env.TRUST_PROXY, false),
  dbPath: path.resolve(ROOT_DIR, process.env.DB_PATH || './database/opslog.db'),
  backupDir: path.resolve(ROOT_DIR, process.env.BACKUP_DIR || './database/backups'),
  uploadDir: path.resolve(ROOT_DIR, process.env.UPLOAD_DIR || './uploads'),
  maxFileSizeBytes: parseIntSafe(process.env.MAX_FILE_SIZE_MB, 5) * 1024 * 1024,
  rateLimitWindowMs: parseIntSafe(process.env.RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
  rateLimitMaxRequests: parseIntSafe(process.env.RATE_LIMIT_MAX_REQUESTS, 300),
  authRateLimitMax: parseIntSafe(process.env.AUTH_RATE_LIMIT_MAX, 25),
  logLevel: process.env.LOG_LEVEL || (isTest ? 'silent' : 'info'),
};

module.exports = config;
