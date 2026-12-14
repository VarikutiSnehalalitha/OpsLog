'use strict';

const { getDb, createBackup, closeDb } = require('../config/database');

async function main() {
  const db = getDb();
  const label = process.argv[2] || 'cli';
  const result = await createBackup(db, undefined, label);
  console.log('Backup created:', result);
  closeDb();
}

main().catch((err) => {
  console.error('Backup failed:', err);
  process.exit(1);
});
