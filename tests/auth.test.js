'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createTestContext } = require('./testHelper');
const { createDatabase } = require('../config/database');

describe('Authentication, Authorization & Persistence', () => {
  it('completes initial admin setup once, blocks duplicate setup, and supports login/logout', async () => {
    const ctx = createTestContext();
    try {
      const statusBefore = await request(ctx.app).get('/api/auth/setup-status');
      assert.equal(statusBefore.status, 200);
      assert.equal(statusBefore.body.data.needsSetup, true);

      const { agent, res, user, csrfToken } = await ctx.setupAdmin();
      assert.equal(res.status, 201);
      assert.equal(user.role, 'Administrator');
      assert.ok(csrfToken);

      const statusAfter = await request(ctx.app).get('/api/auth/setup-status');
      assert.equal(statusAfter.body.data.needsSetup, false);

      // Second setup must be rejected
      const secondSetup = await request(ctx.app).post('/api/auth/setup').send({
        name: 'Rogue Admin',
        email: 'rogue@opslog.local',
        password: 'RoguePassword123!',
      });
      assert.equal(secondSetup.status, 409);

      // Wrong password rejected
      const badLogin = await request(ctx.app).post('/api/auth/login').send({
        email: 'admin@opslog.local',
        password: 'WrongPassword!',
      });
      assert.equal(badLogin.status, 401);

      // Authenticated /me succeeds
      const meRes = await agent.get('/api/auth/me');
      assert.equal(meRes.status, 200);
      assert.equal(meRes.body.data.user.email, 'admin@opslog.local');

      // Logout without CSRF rejected
      const logoutNoCsrf = await agent.post('/api/auth/logout').send({});
      assert.equal(logoutNoCsrf.status, 403);

      // Logout with CSRF succeeds
      const logoutRes = await agent.post('/api/auth/logout').set('X-CSRF-Token', csrfToken).send({});
      assert.equal(logoutRes.status, 200);

      // /me after logout returns 401
      const meAfter = await agent.get('/api/auth/me');
      assert.equal(meAfter.status, 401);
    } finally {
      ctx.teardown();
    }
  });

  it('enforces role-based authorization between Administrator and Team Member', async () => {
    const ctx = createTestContext();
    try {
      const { agent: adminAgent, csrfToken: adminCsrf } = await ctx.setupAdmin();
      const member = await ctx.createAndLoginMember(adminAgent, adminCsrf, {
        name: 'Shift Operator',
        email: 'operator@opslog.local',
      });
      assert.equal(member.createRes.status, 201);

      // Team Member cannot create another team member
      const teamMutate = await member.agent
        .post('/api/team')
        .set('X-CSRF-Token', member.csrfToken)
        .send({
          name: 'Another',
          email: 'another@opslog.local',
          password: 'Password123!',
        });
      assert.equal(teamMutate.status, 403);

      // Team Member cannot update SLA settings or create backups
      const slaMutate = await member.agent
        .patch('/api/settings/sla')
        .set('X-CSRF-Token', member.csrfToken)
        .send({ targets: [{ priority: 'Critical', target_hours: 1 }] });
      assert.equal(slaMutate.status, 403);

      const backupMutate = await member.agent
        .post('/api/settings/backups')
        .set('X-CSRF-Token', member.csrfToken)
        .send({});
      assert.equal(backupMutate.status, 403);

      // Admin creates a problem unassigned; Team Member cannot assign it or modify unassigned problem they didn't report
      const adminProb = await adminAgent
        .post('/api/problems')
        .set('X-CSRF-Token', adminCsrf)
        .send({
          description: 'Conveyor belt sensor alignment drift on Line 3',
          category: 'Equipment',
          priority: 'High',
        });
      assert.equal(adminProb.status, 201);
      const issueId = adminProb.body.data.problem.issue_id;

      const assignAttempt = await member.agent
        .patch(`/api/problems/${issueId}/assign`)
        .set('X-CSRF-Token', member.csrfToken)
        .send({ assigned_to_id: member.user.id });
      assert.equal(assignAttempt.status, 403);

      const unauthorizedEdit = await member.agent
        .patch(`/api/problems/${issueId}/status`)
        .set('X-CSRF-Token', member.csrfToken)
        .send({ status: 'Resolved' });
      assert.equal(unauthorizedEdit.status, 403);

      // Once Admin assigns it to Team Member, Team Member CAN update status and resolve it
      const adminAssign = await adminAgent
        .patch(`/api/problems/${issueId}/assign`)
        .set('X-CSRF-Token', adminCsrf)
        .send({ assigned_to_id: member.user.id });
      assert.equal(adminAssign.status, 200);

      const memberResolve = await member.agent
        .patch(`/api/problems/${issueId}/status`)
        .set('X-CSRF-Token', member.csrfToken)
        .send({ status: 'Resolved', resolution_notes: 'Realigned optical sensor.' });
      assert.equal(memberResolve.status, 200);
      assert.equal(memberResolve.body.data.problem.status, 'Resolved');
    } finally {
      ctx.teardown();
    }
  });

  it('persists data across database re-initialization without overwriting existing records', async () => {
    const ctx = createTestContext();
    try {
      const { agent, csrfToken } = await ctx.setupAdmin();
      await agent.post('/api/problems').set('X-CSRF-Token', csrfToken).send({
        description: 'Packaging station barcode scanner intermittent failure',
        category: 'Equipment',
        priority: 'Medium',
      });

      // Re-open the same database file via createDatabase
      const reopenedDb = createDatabase(ctx.dbPath);
      const userCount = reopenedDb.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
      const probCount = reopenedDb.prepare('SELECT COUNT(*) AS cnt FROM problems').get().cnt;
      reopenedDb.close();

      assert.equal(userCount, 1);
      assert.equal(probCount, 1);
    } finally {
      ctx.teardown();
    }
  });
});
