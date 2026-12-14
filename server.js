'use strict';

const config = require('./config/environment');
const logger = require('./config/logger');
const { closeDb } = require('./config/database');
const { createApp } = require('./app');
const notificationService = require('./services/notification.service');

const { server, db, cleanup } = createApp();

server.listen(config.port, config.host, () => {
  logger.info(
    { port: config.port, host: config.host, env: config.nodeEnv },
    `OpsLog Pro running at http://localhost:${config.port}`
  );
  // Run initial SLA check on boot
  try {
    notificationService.runSlaNotificationSweep(db);
  } catch (err) {
    logger.error({ err }, 'Initial SLA check failed');
  }
});

function shutdown(signal) {
  logger.info({ signal }, 'Shutting down OpsLog Pro gracefully');
  cleanup();
  server.close(() => {
    closeDb();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
