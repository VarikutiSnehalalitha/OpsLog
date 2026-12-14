'use strict';

const http = require('http');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const cookieParser = require('cookie-parser');
const { Server: SocketIOServer } = require('socket.io');

const config = require('./config/environment');
const logger = require('./config/logger');
const { createDatabase, setDb, getDb } = require('./config/database');
const SQLiteSessionStore = require('./config/sessionStore');
const createRateLimiters = require('./middleware/rateLimiter');
const { attachUser, verifyCsrf } = require('./middleware/auth');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const notificationService = require('./services/notification.service');

const createAuthRouter = require('./routes/auth.routes');
const problemsRouter = require('./routes/problems.routes');
const analyticsRouter = require('./routes/analytics.routes');
const reportsRouter = require('./routes/reports.routes');
const teamRouter = require('./routes/team.routes');
const notificationsRouter = require('./routes/notifications.routes');
const settingsRouter = require('./routes/settings.routes');

function createApp(options = {}) {
  const db = options.dbPath ? createDatabase(options.dbPath) : getDb();
  setDb(db);

  const app = express();
  const server = http.createServer(app);

  if (config.trustProxy) {
    app.set('trust proxy', 1);
  }

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          connectSrc: ["'self'", 'ws:', 'wss:'],
          fontSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    })
  );

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.use(cookieParser());

  const sessionStore = new SQLiteSessionStore(db);
  const sessionMiddleware = session({
    name: 'opslog.sid',
    store: sessionStore,
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.cookieSecure,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  });

  app.use(sessionMiddleware);

  const { apiLimiter, authLimiter } = createRateLimiters();
  app.use('/api/', apiLimiter);
  app.use(attachUser);
  app.use(verifyCsrf);

  // Healthcheck
  app.get('/api/health', (req, res) => {
    res.json({ success: true, data: { status: 'ok', timestamp: new Date().toISOString() } });
  });

  // API Routes
  app.use('/api/auth', createAuthRouter(authLimiter));
  app.use('/api/problems', problemsRouter);
  app.use('/api/analytics', analyticsRouter);
  app.use('/api/reports', reportsRouter);
  app.use('/api/team', teamRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/settings', settingsRouter);

  // Local vendor assets for Chart.js & Lucide (works offline without external CDNs)
  app.use('/vendor/chart.js', express.static(path.join(__dirname, 'node_modules', 'chart.js', 'dist')));
  app.use('/vendor/lucide', express.static(path.join(__dirname, 'node_modules', 'lucide', 'dist', 'umd')));

  // Static Frontend (uploads/ is intentionally NOT served statically)
  const publicDir = path.join(__dirname, 'public');
  app.get('/login', (req, res) => {
    res.sendFile(path.join(publicDir, 'login.html'));
  });
  app.use(express.static(publicDir, { index: 'index.html' }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  // Socket.IO with session authentication
  const io = new SocketIOServer(server, {
    serveClient: true,
    cors: false,
  });

  io.engine.use(sessionMiddleware);

  io.use((socket, next) => {
    const sess = socket.request.session;
    if (!sess || !sess.userId) {
      return next(new Error('Unauthorized'));
    }
    const user = db.prepare('SELECT id, name, role, is_active FROM users WHERE id = ?').get(sess.userId);
    if (!user || !user.is_active) {
      return next(new Error('Unauthorized'));
    }
    socket.user = user;
    return next();
  });

  io.on('connection', (socket) => {
    socket.join('workspace');
    socket.join(`user:${socket.user.id}`);
    logger.debug({ userId: socket.user.id, socketId: socket.id }, 'Socket connected');

    socket.on('disconnect', () => {
      logger.debug({ userId: socket.user.id, socketId: socket.id }, 'Socket disconnected');
    });
  });

  notificationService.setSocketIo(io);

  // Periodic SLA & session cleanup timers (disabled in test mode unless explicitly requested)
  let slaInterval = null;
  let sessionCleanupInterval = null;

  if (!config.isTest && options.enableTimers !== false) {
    slaInterval = setInterval(() => {
      try {
        notificationService.runSlaNotificationSweep(db);
      } catch (err) {
        logger.error({ err }, 'Error in SLA notification sweep');
      }
    }, 60 * 1000);
    slaInterval.unref();

    sessionCleanupInterval = setInterval(() => {
      try {
        sessionStore.pruneExpired();
      } catch (err) {
        logger.error({ err }, 'Error pruning expired sessions');
      }
    }, 30 * 60 * 1000);
    sessionCleanupInterval.unref();
  }

  function cleanup() {
    if (slaInterval) clearInterval(slaInterval);
    if (sessionCleanupInterval) clearInterval(sessionCleanupInterval);
    io.close();
  }

  return { app, server, io, db, cleanup };
}

module.exports = { createApp };
