'use strict';

const rateLimit = require('express-rate-limit');
const config = require('../config/environment');

function createRateLimiters() {
  const apiLimiter = rateLimit({
    windowMs: config.rateLimitWindowMs,
    max: config.isTest ? 5000 : config.rateLimitMaxRequests,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many requests. Please wait a moment before trying again.',
      },
    },
  });

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: config.isTest ? 1000 : config.authRateLimitMax,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: {
      success: false,
      error: {
        code: 'AUTH_RATE_LIMIT_EXCEEDED',
        message: 'Too many authentication attempts. Please try again later.',
      },
    },
  });

  return { apiLimiter, authLimiter };
}

module.exports = createRateLimiters;
