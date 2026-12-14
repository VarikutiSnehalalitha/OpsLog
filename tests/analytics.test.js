'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createTestContext } = require('./testHelper');
const notificationService = require('../services/notification.service');

describe('Analytics, SLA Calculations, Recurring Intelligence & Notifications', () => {
  it('computes accurate overview KPIs, SLA overdue flags without auto-resolving, and recurring insights', async () => {
    const ctx = createTestContext();
    try {
      const { agent: adminAgent, csrfToken: adminCsrf } = await ctx.setupAdmin();
      const member = await ctx.createAndLoginMember(adminAgent, adminCsrf, {
        name: 'Line Supervisor',
        email: 'sup@opslog.local',
      });

      // Team Member reports a Critical issue -> should notify Admin
      const critRes = await member.agent
        .post('/api/problems')
        .set('X-CSRF-Token', member.csrfToken)
        .send({
          description: 'Cold storage chiller compressor failure in Bay 2',
          category: 'Equipment',
          priority: 'Critical',
        });
      assert.equal(critRes.status, 201);
      const critIssue = critRes.body.data.problem;

      // Admin receives notification for critical report
      const adminNotifs = await adminAgent.get('/api/notifications?unread_only=true');
      assert.equal(adminNotifs.status, 200);
      assert.ok(adminNotifs.body.data.items.some((n) => n.issue_id === critIssue.issue_id && n.type === 'critical_reported'));

      // Mark notification read
      const notifId = adminNotifs.body.data.items[0].id;
      const markRes = await adminAgent
        .patch(`/api/notifications/${notifId}/read`)
        .set('X-CSRF-Token', adminCsrf)
        .send({});
      assert.equal(markRes.status, 200);

      // Backdate an open Critical problem by 10 hours in DB to verify overdue SLA calculation & sweep
      const tenHoursAgo = new Date(Date.now() - 10 * 3600 * 1000).toISOString();
      ctx.db.prepare('UPDATE problems SET created_at = ? WHERE id = ?').run(tenHoursAgo, critIssue.id);

      const overdueCheck = await adminAgent.get(`/api/problems/${critIssue.issue_id}`);
      assert.equal(overdueCheck.status, 200);
      assert.equal(overdueCheck.body.data.problem.is_overdue, true);
      assert.equal(overdueCheck.body.data.problem.sla_status, 'Overdue');
      // Must never auto-resolve overdue problems
      assert.equal(overdueCheck.body.data.problem.status, 'Outstanding');

      const sweepAlerts = notificationService.runSlaNotificationSweep(ctx.db);
      assert.ok(sweepAlerts >= 1);

      // Create a resolved problem and verify analytics overview & trends
      const p2 = await adminAgent
        .post('/api/problems')
        .set('X-CSRF-Token', adminCsrf)
        .send({
          description: 'VPN authentication timeout for remote shift lead',
          category: 'IT & Software',
          priority: 'High',
        });
      const p2Id = p2.body.data.problem.issue_id;

      await adminAgent
        .patch(`/api/problems/${p2Id}/status`)
        .set('X-CSRF-Token', adminCsrf)
        .send({ status: 'Resolved', resolution_notes: 'Restarted RADIUS service.' });

      const overviewRes = await adminAgent.get('/api/analytics/overview');
      assert.equal(overviewRes.status, 200);
      const ov = overviewRes.body.data;
      assert.equal(ov.kpis.total_problems, 2);
      assert.equal(ov.kpis.outstanding, 1);
      assert.equal(ov.kpis.resolved, 1);
      assert.equal(ov.kpis.overdue_issues, 1);
      assert.equal(ov.performance.resolution_rate_pct, 50);

      const trendsRes = await adminAgent.get('/api/analytics/trends');
      assert.equal(trendsRes.status, 200);
      assert.ok(Array.isArray(trendsRes.body.data.daily));
      assert.ok(Array.isArray(trendsRes.body.data.weekly));
      assert.ok(Array.isArray(trendsRes.body.data.monthly));

      const recRes = await adminAgent.get('/api/analytics/recurring');
      assert.equal(recRes.status, 200);
      assert.ok(recRes.body.data.longest_unresolved.length >= 1);
      assert.equal(recRes.body.data.longest_unresolved[0].issue_id, critIssue.issue_id);
    } finally {
      ctx.teardown();
    }
  });

  it('recalculates SLA status dynamically when administrator updates SLA targets', async () => {
    const ctx = createTestContext();
    try {
      const { agent, csrfToken } = await ctx.setupAdmin();

      const created = await agent
        .post('/api/problems')
        .set('X-CSRF-Token', csrfToken)
        .send({
          description: 'Forklift battery charger fault at Bay 4',
          category: 'Equipment',
          priority: 'Medium',
        });
      const id = created.body.data.problem.id;
      const issueId = created.body.data.problem.issue_id;

      // Age by 6 hours: within default 72h Medium SLA
      const sixHoursAgo = new Date(Date.now() - 6 * 3600 * 1000).toISOString();
      ctx.db.prepare('UPDATE problems SET created_at = ? WHERE id = ?').run(sixHoursAgo, id);

      const beforeUpdate = await agent.get(`/api/problems/${issueId}`);
      assert.equal(beforeUpdate.body.data.problem.is_overdue, false);

      // Admin lowers Medium SLA target to 4 hours -> problem immediately becomes Overdue
      const slaRes = await agent
        .patch('/api/settings/sla')
        .set('X-CSRF-Token', csrfToken)
        .send({ targets: [{ priority: 'Medium', target_hours: 4, warning_threshold_pct: 80 }] });
      assert.equal(slaRes.status, 200);

      const afterUpdate = await agent.get(`/api/problems/${issueId}`);
      assert.equal(afterUpdate.body.data.problem.is_overdue, true);
      assert.equal(afterUpdate.body.data.problem.sla_target_hours, 4);
    } finally {
      ctx.teardown();
    }
  });
});
