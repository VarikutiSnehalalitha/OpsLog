'use strict';

const fs = require('fs');
const path = require('path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createTestContext } = require('./testHelper');

describe('Reports, CSV/PDF Exports, Backups & Theme Preference Support', () => {
  it('generates summary previews, CSV exports, and valid PDF reports from database records', async () => {
    const ctx = createTestContext();
    try {
      const { agent, csrfToken } = await ctx.setupAdmin();

      await agent
        .post('/api/problems')
        .set('X-CSRF-Token', csrfToken)
        .send({
          description: 'Safety guardrail loose near mezzanine stairs',
          category: 'Safety',
          priority: 'Critical',
        });

      await agent
        .post('/api/problems')
        .set('X-CSRF-Token', csrfToken)
        .send({
          description: 'Thermal label printer out of ribbon stock',
          category: 'Supplies',
          priority: 'Low',
        });

      // Summary preview
      const sumRes = await agent.get('/api/reports/summary?report_type=all');
      assert.equal(sumRes.status, 200);
      assert.equal(sumRes.body.data.record_count, 2);

      // CSV export
      const csvRes = await agent.get('/api/reports/csv?report_type=all');
      assert.equal(csvRes.status, 200);
      assert.match(csvRes.headers['content-type'], /text\/csv/);
      assert.ok(csvRes.text.includes('OPS-00001'));
      assert.ok(csvRes.text.includes('Safety guardrail loose near mezzanine stairs'));

      // PDF export (verify valid %PDF- signature)
      const pdfRes = await agent
        .get('/api/reports/pdf?report_type=all')
        .buffer(true)
        .parse((res, cb) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      assert.equal(pdfRes.status, 200);
      assert.equal(pdfRes.headers['content-type'], 'application/pdf');
      assert.equal(pdfRes.body.subarray(0, 5).toString('ascii'), '%PDF-');

      // Database backup API creates a valid SQLite backup file
      const bakRes = await agent
        .post('/api/settings/backups')
        .set('X-CSRF-Token', csrfToken)
        .send({ label: 'test' });
      assert.equal(bakRes.status, 201);
      assert.ok(fs.existsSync(path.join(ctx.backupDir, bakRes.body.data.backup.filename)));
    } finally {
      ctx.teardown();
    }
  });

  it('provides Galaxy and Nature themes with localStorage persistence in frontend assets', async () => {
    const ctx = createTestContext();
    try {
      const themesCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'themes.css'), 'utf8');
      const themeJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'theme.js'), 'utf8');

      // Verify Galaxy palette
      assert.ok(themesCss.includes('#090D20'));
      assert.ok(themesCss.includes('#B7A4FF'));
      assert.ok(themesCss.includes('#8170EA'));
      assert.ok(themesCss.includes('#8EE0C1'));

      // Verify Nature palette
      assert.ok(themesCss.includes('#101D18'));
      assert.ok(themesCss.includes('#A7C99B'));
      assert.ok(themesCss.includes('#789B72'));
      assert.ok(themesCss.includes('#9AD7A6'));

      // Verify localStorage persistence
      assert.ok(themeJs.includes('localStorage'));
      assert.ok(themeJs.includes('opslog_theme'));
    } finally {
      ctx.teardown();
    }
  });
});
