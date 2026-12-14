'use strict';

const fs = require('fs');
const path = require('path');

module.exports = {
  version: '001_initial',
  up(db) {
    const schemaPath = path.join(__dirname, '..', 'schema.sql');
    const sql = fs.readFileSync(schemaPath, 'utf8');
    db.exec(sql);
  },
};
