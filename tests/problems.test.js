'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createTestContext } = require('./testHelper');

describe('Problems, Validation, Duplicate Detection, Reopening, Attachments & Concurrency', () => {
  it('validates empty input, overly long input, invalid categories, and invalid IDs', async () => {
    const ctx = createTestContext();
    try {
      const { agent, csrfToken } = await ctx.setupAdmin();

      // Empty description
      const emptyRes = await agent
        .post('/api/problems')
        .set('X-CSRF-Token', csrfToken)
        .send({ description: '', category: 'Equipment', priority: 'Low' });
      assert.equal(emptyRes.status, 400);

      // Too long description (> 4000 chars)
      const longRes = await agent
        .post('/api/problems')
        .set('X-CSRF-Token', csrfToken)
        .send({ description: 'x'.repeat(4005), category: 'Equipment', priority: 'Low' });
      assert.equal(longRes.status, 400);

      // Invalid category
      const badCat = await agent
        .post('/api/problems')
        .set('X-CSRF-Token', csrfToken)
        .send({ description: 'Valid description for invalid category check', category: 'NonExistentCat', priority: 'Low' });
      assert.equal(badCat.status, 400);

      // Invalid problem ID
      const notFound = await agent.get('/api/problems/OPS-99999');
      assert.equal(notFound.status, 404);
    } finally {
      ctx.teardown();
    }
  });

  it('detects potential duplicates without discarding user submission and maintains audit history on reopen', async () => {
    const ctx = createTestContext();
    try {
      const { agent, csrfToken } = await ctx.setupAdmin();

      // Submit first problem
      const first = await agent
        .post('/api/problems')
        .set('X-CSRF-Token', csrfToken)
        .send({
          description: 'Warehouse north loading dock hydraulic lift jammed during unloading',
          category: 'Equipment',
          subcategory: 'Machinery',
          priority: 'High',
        });
      assert.equal(first.status, 201);
      const firstIssue = first.body.data.problem;
      assert.equal(firstIssue.issue_id, 'OPS-00001');

      // Duplicate check endpoint finds it
      const dupCheck = await agent
        .post('/api/problems/check-duplicates')
        .set('X-CSRF-Token', csrfToken)
        .send({
          description: 'North loading dock hydraulic lift is jammed again',
          category_id: firstIssue.category_id,
        });
      assert.equal(dupCheck.status, 200);
      assert.ok(dupCheck.body.data.matches.length >= 1);
      assert.equal(dupCheck.body.data.matches[0].issue_id, 'OPS-00001');

      // Submitting similar issue still succeeds and returns duplicate warning
      const second = await agent
        .post('/api/problems')
        .set('X-CSRF-Token', csrfToken)
        .send({
          description: 'North loading dock hydraulic lift jammed while raising pallet',
          category: 'Equipment',
          priority: 'Critical',
        });
      assert.equal(second.status, 201);
      assert.equal(second.body.data.problem.issue_id, 'OPS-00002');
      assert.ok(second.body.data.similarProblems.length >= 1);

      // Update priority, add notes, resolve, then reopen
      const patchRes = await agent
        .patch(`/api/problems/${firstIssue.issue_id}`)
        .set('X-CSRF-Token', csrfToken)
        .send({ priority: 'Critical' });
      assert.equal(patchRes.status, 200);

      const noteRes = await agent
        .post(`/api/problems/${firstIssue.issue_id}/notes`)
        .set('X-CSRF-Token', csrfToken)
        .send({ note: 'Replaced blown hydraulic pressure seal.' });
      assert.equal(noteRes.status, 201);

      const resolveRes = await agent
        .patch(`/api/problems/${firstIssue.issue_id}/status`)
        .set('X-CSRF-Token', csrfToken)
        .send({ status: 'Resolved' });
      assert.equal(resolveRes.status, 200);
      assert.ok(resolveRes.body.data.problem.resolved_at);

      const reopenRes = await agent
        .patch(`/api/problems/${firstIssue.issue_id}/status`)
        .set('X-CSRF-Token', csrfToken)
        .send({ status: 'Outstanding', note: 'Leak reappeared under full pallet load.' });
      assert.equal(reopenRes.status, 200);
      assert.equal(reopenRes.body.data.problem.status, 'Outstanding');
      assert.equal(reopenRes.body.data.problem.reopen_count, 1);
      assert.equal(reopenRes.body.data.problem.resolved_at, null);

      // Verify full audit history preserved
      const actRes = await agent.get(`/api/problems/${firstIssue.issue_id}/activity`);
      assert.equal(actRes.status, 200);
      const actions = actRes.body.data.activity.map((a) => a.action);
      assert.ok(actions.includes('PROBLEM_CREATED'));
      assert.ok(actions.includes('PRIORITY_CHANGED'));
      assert.ok(actions.includes('NOTES_ADDED'));
      assert.ok(actions.includes('PROBLEM_RESOLVED'));
      assert.ok(actions.includes('PROBLEM_REOPENED'));
    } finally {
      ctx.teardown();
    }
  });

  it('validates attachments (allows safe PNG/TXT, blocks executable payloads)', async () => {
    const ctx = createTestContext();
    try {
      const { agent, csrfToken } = await ctx.setupAdmin();
      const probRes = await agent
        .post('/api/problems')
        .set('X-CSRF-Token', csrfToken)
        .send({
          description: 'Main server room UPS battery warning indicator flashing',
          category: 'Facilities',
          priority: 'High',
        });
      const issueId = probRes.body.data.problem.issue_id;

      // Reject spoofed executable masquerading as .txt or .exe
      const exeRes = await agent
        .post(`/api/problems/${issueId}/attachments`)
        .set('X-CSRF-Token', csrfToken)
        .attach('file', Buffer.from('MZ\x90\x00\x03\x00'), { filename: 'payload.exe', contentType: 'application/x-msdownload' });
      assert.equal(exeRes.status, 400);

      const spoofedTxt = await agent
        .post(`/api/problems/${issueId}/attachments`)
        .set('X-CSRF-Token', csrfToken)
        .attach('file', Buffer.from('MZ\x90\x00\x03\x00'), { filename: 'fake.txt', contentType: 'text/plain' });
      assert.equal(spoofedTxt.status, 400);

      // Valid PNG upload & authorized download
      const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
      const upRes = await agent
        .post(`/api/problems/${issueId}/attachments`)
        .set('X-CSRF-Token', csrfToken)
        .attach('file', validPng, { filename: 'ups-panel.png', contentType: 'image/png' });
      assert.equal(upRes.status, 201);
      const attachmentId = upRes.body.data.attachment.id;

      const dlRes = await agent.get(`/api/problems/${issueId}/attachments/${attachmentId}`);
      assert.equal(dlRes.status, 200);
      assert.equal(dlRes.headers['x-content-type-options'], 'nosniff');
    } finally {
      ctx.teardown();
    }
  });

  it('handles concurrent problem submissions cleanly with unique sequential issue IDs', async () => {
    const ctx = createTestContext();
    try {
      const { agent, csrfToken } = await ctx.setupAdmin();
      const submissions = Array.from({ length: 8 }, (_, idx) =>
        agent
          .post('/api/problems')
          .set('X-CSRF-Token', csrfToken)
          .send({
            description: `Concurrent operational event number ${idx + 1} at zone ${idx + 1}`,
            category: 'Process',
            priority: 'Medium',
          })
      );

      const results = await Promise.all(submissions);
      for (const r of results) {
        assert.equal(r.status, 201);
      }

      const issueIds = new Set(results.map((r) => r.body.data.problem.issue_id));
      assert.equal(issueIds.size, 8);
    } finally {
      ctx.teardown();
    }
  });
});
