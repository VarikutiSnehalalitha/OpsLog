'use strict';

const pino = require('pino');
const config = require('../config/environment');

const logger = pino({
  level: config.logLevel,
  base: {
    app: 'opslog-pro',
    env: config.nodeEnv,
  },
  redact: {
    paths: ['req.headers.cookie', 'req.headers.authorization', 'password', 'password_hash'],
    censor: '[REDACTED]',
  },
});

module.exports = logger;
