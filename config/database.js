'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./environment');
const logger = require('./logger');
const { DEFAULT_CATEGORIES, DEFAULT_SLA_TARGETS_HOURS } = require('./constants');

let dbInstance = null;

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function runMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `);

  const migrationsDir = path.resolve(__dirname, '..', 'database', 'migrations');
  if (!fs.existsSync(migrationsDir)) return;

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.js'))
    .sort();

  const isAppliedStmt = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?');
  const markAppliedStmt = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');

  for (const file of files) {
    const migration = require(path.join(migrationsDir, file));
    const applied = isAppliedStmt.get(migration.version);
    if (!applied) {
      const tx = db.transaction(() => {
        migration.up(db);
        markAppliedStmt.run(migration.version);
      });
      tx();
      logger.info({ version: migration.version }, 'Applied database migration');
    }
  }
}

function seedDefaults(db) {
  const tx = db.transaction(() => {
    const categoryCount = db.prepare('SELECT COUNT(*) AS cnt FROM categories').get().cnt;
    if (categoryCount === 0) {
      const insertCat = db.prepare(`
        INSERT INTO categories (name, description, subcategories_json, sort_order)
        VALUES (?, ?, ?, ?)
      `);
      DEFAULT_CATEGORIES.forEach((cat, idx) => {
        insertCat.run(cat.name, cat.description, JSON.stringify(cat.subcategories), idx + 1);
      });
    }

    const insertSla = db.prepare(`
      INSERT OR IGNORE INTO sla_settings (priority, target_hours, warning_threshold_pct)
      VALUES (?, ?, 80)
    `);
    for (const [priority, hours] of Object.entries(DEFAULT_SLA_TARGETS_HOURS)) {
      insertSla.run(priority, hours);
    }

    const insertSetting = db.prepare(`
      INSERT OR IGNORE INTO application_settings (key, value, description)
      VALUES (?, ?, ?)
    `);
    const defaultSettings = [
      ['organization_name', 'OpsLog Operations Team', 'Displayed workspace name'],
      ['team_capacity', '12', 'Configured operations team size'],
      ['default_theme', 'galaxy', 'Default UI theme (galaxy or nature)'],
      ['duplicate_threshold', '0.25', 'Token similarity threshold (0.1 - 0.9) for duplicate warnings'],
      ['sla_check_interval_minutes', '5', 'Interval for background SLA escalation checks'],
    ];
    for (const [k, v, d] of defaultSettings) {
      insertSetting.run(k, v, d);
    }
  });

  tx();
}

function createDatabase(customDbPath) {
  const targetPath = customDbPath || config.dbPath;
  ensureDir(path.dirname(targetPath));
  ensureDir(config.backupDir);
  ensureDir(config.uploadDir);

  const db = new Database(targetPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  runMigrations(db);
  seedDefaults(db);

  return db;
}

function getDb() {
  if (!dbInstance) {
    dbInstance = createDatabase(config.dbPath);
  }
  return dbInstance;
}

function setDb(db) {
  dbInstance = db;
}

function closeDb() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

async function createBackup(db, backupDir = config.backupDir, label = 'manual') {
  ensureDir(backupDir);
  const safeLabel = String(label).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'backup';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `opslog-${safeLabel}-${stamp}.db`;
  const destPath = path.join(backupDir, filename);

  await db.backup(destPath);
  const stats = fs.statSync(destPath);

  return {
    filename,
    path: destPath,
    sizeBytes: stats.size,
    createdAt: new Date().toISOString(),
  };
}

function listBackups(backupDir = config.backupDir) {
  ensureDir(backupDir);
  return fs
    .readdirSync(backupDir)
    .filter((f) => f.endsWith('.db'))
    .map((filename) => {
      const fullPath = path.join(backupDir, filename);
      const stats = fs.statSync(fullPath);
      return {
        filename,
        sizeBytes: stats.size,
        createdAt: stats.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

module.exports = {
  createDatabase,
  getDb,
  setDb,
  closeDb,
  createBackup,
  listBackups,
  ensureDir,
};
