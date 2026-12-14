'use strict';

const { PRIORITIES, STATUSES } = require('../config/constants');
const { getSlaMap, computeSlaInfo } = require('./problem.service');
const { tokenize, computeTokenSimilarity } = require('./duplicate.service');

function buildDateFilter(filters = {}, column = 'p.created_at') {
  const conditions = [];
  const params = [];

  if (filters.start_date) {
    conditions.push(`${column} >= ?`);
    params.push(filters.start_date);
  }
  if (filters.end_date) {
    const endVal = filters.end_date.length === 10 ? `${filters.end_date}T23:59:59.999Z` : filters.end_date;
    conditions.push(`${column} <= ?`);
    params.push(endVal);
  }

  return {
    whereSql: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    andSql: conditions.length ? `AND ${conditions.join(' AND ')}` : '',
    params,
  };
}

function getOverview(db, filters = {}) {
  const { whereSql, params } = buildDateFilter(filters);
  const rows = db
    .prepare(`
      SELECT p.id, p.issue_id, p.priority, p.status, p.created_at, p.resolved_at, p.sla_due_at
      FROM problems p
      ${whereSql}
    `)
    .all(...params);

  const slaMap = getSlaMap(db);
  const nowMs = Date.now();

  let total = rows.length;
  let outstanding = 0;
  let inProgress = 0;
  let onHold = 0;
  let resolved = 0;
  let criticalOpen = 0;
  let criticalTotal = 0;
  let overdue = 0;
  let slaMetCount = 0;
  let totalResolutionHours = 0;

  const priorityCounts = Object.fromEntries(PRIORITIES.map((p) => [p, 0]));
  const statusCounts = Object.fromEntries(STATUSES.map((s) => [s, 0]));

  for (const row of rows) {
    priorityCounts[row.priority] = (priorityCounts[row.priority] || 0) + 1;
    statusCounts[row.status] = (statusCounts[row.status] || 0) + 1;

    if (row.priority === 'Critical') {
      criticalTotal++;
      if (row.status !== 'Resolved') criticalOpen++;
    }

    if (row.status === 'Outstanding') outstanding++;
    else if (row.status === 'In Progress') inProgress++;
    else if (row.status === 'On Hold') onHold++;
    else if (row.status === 'Resolved') resolved++;

    const sla = computeSlaInfo(row, slaMap, nowMs);
    if (sla.is_overdue) overdue++;

    if (row.status === 'Resolved' && row.resolved_at) {
      const durHrs = Math.max(0, (Date.parse(row.resolved_at) - Date.parse(row.created_at)) / 3600000);
      totalResolutionHours += durHrs;
      if (sla.sla_status === 'Met') slaMetCount++;
    }
  }

  const resolutionRate = total > 0 ? Number(((resolved / total) * 100).toFixed(1)) : 0;
  const avgResolutionHours = resolved > 0 ? Number((totalResolutionHours / resolved).toFixed(2)) : 0;
  const slaComplianceRate = resolved > 0 ? Number(((slaMetCount / resolved) * 100).toFixed(1)) : 0;

  // Report counts across fixed operational windows (Today, This Week, This Month)
  const now = new Date();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const dayOfWeek = now.getUTCDay(); // 0=Sun
  const diffToMon = (dayOfWeek + 6) % 7;
  const weekStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - diffToMon)).toISOString();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

  const windowCounts = db
    .prepare(`
      SELECT
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS today_count,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS week_count,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS month_count
      FROM problems
    `)
    .get(todayStart, weekStart, monthStart);

  return {
    kpis: {
      total_problems: total,
      outstanding,
      in_progress: inProgress,
      on_hold: onHold,
      resolved,
      critical_issues: criticalOpen,
      critical_total: criticalTotal,
      overdue_issues: overdue,
    },
    performance: {
      resolution_rate_pct: resolutionRate,
      avg_resolution_hours: avgResolutionHours,
      sla_compliance_rate_pct: slaComplianceRate,
      todays_reports: windowCounts?.today_count || 0,
      this_weeks_reports: windowCounts?.week_count || 0,
      this_months_reports: windowCounts?.month_count || 0,
    },
    distributions: {
      priority: priorityCounts,
      status: statusCounts,
    },
  };
}

function getCategoryBreakdown(db, filters = {}) {
  const { andSql, params } = buildDateFilter(filters);
  const categories = db
    .prepare('SELECT id, name FROM categories WHERE is_active = 1 ORDER BY sort_order ASC, name ASC')
    .all();

  const rows = db
    .prepare(`
      SELECT p.id, p.category_id, p.priority, p.status, p.created_at, p.resolved_at, p.sla_due_at
      FROM problems p
      WHERE 1=1 ${andSql}
    `)
    .all(...params);

  const slaMap = getSlaMap(db);
  const nowMs = Date.now();

  const statsMap = new Map();
  for (const cat of categories) {
    statsMap.set(cat.id, {
      category_id: cat.id,
      category_name: cat.name,
      total: 0,
      outstanding: 0,
      in_progress: 0,
      on_hold: 0,
      resolved: 0,
      overdue: 0,
      resolution_hours_sum: 0,
      avg_resolution_hours: 0,
    });
  }

  for (const row of rows) {
    const entry = statsMap.get(row.category_id);
    if (!entry) continue;
    entry.total++;
    if (row.status === 'Outstanding') entry.outstanding++;
    else if (row.status === 'In Progress') entry.in_progress++;
    else if (row.status === 'On Hold') entry.on_hold++;
    else if (row.status === 'Resolved') {
      entry.resolved++;
      if (row.resolved_at) {
        entry.resolution_hours_sum += Math.max(0, (Date.parse(row.resolved_at) - Date.parse(row.created_at)) / 3600000);
      }
    }
    const sla = computeSlaInfo(row, slaMap, nowMs);
    if (sla.is_overdue) entry.overdue++;
  }

  return Array.from(statsMap.values()).map((entry) => ({
    category_id: entry.category_id,
    category_name: entry.category_name,
    total: entry.total,
    outstanding: entry.outstanding,
    in_progress: entry.in_progress,
    on_hold: entry.on_hold,
    resolved: entry.resolved,
    overdue: entry.overdue,
    open_total: entry.outstanding + entry.in_progress + entry.on_hold,
    avg_resolution_hours: entry.resolved > 0 ? Number((entry.resolution_hours_sum / entry.resolved).toFixed(2)) : 0,
  }));
}

function getTrends(db, filters = {}) {
  const { whereSql, params } = buildDateFilter(filters);
  const rows = db
    .prepare(`SELECT created_at, resolved_at, status FROM problems p ${whereSql} ORDER BY created_at ASC`)
    .all(...params);

  const dailyMap = new Map();
  const weeklyMap = new Map();
  const monthlyMap = new Map();

  function addBucket(map, key, field) {
    if (!map.has(key)) map.set(key, { label: key, reported: 0, resolved: 0 });
    map.get(key)[field]++;
  }

  function isoWeekKey(isoStr) {
    const d = new Date(isoStr);
    const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const dayNum = utc.getUTCDay() || 7;
    utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((utc - yearStart) / 86400000 + 1) / 7);
    return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  }

  for (const r of rows) {
    const day = r.created_at.slice(0, 10);
    const week = isoWeekKey(r.created_at);
    const month = r.created_at.slice(0, 7);

    addBucket(dailyMap, day, 'reported');
    addBucket(weeklyMap, week, 'reported');
    addBucket(monthlyMap, month, 'reported');

    if (r.status === 'Resolved' && r.resolved_at) {
      addBucket(dailyMap, r.resolved_at.slice(0, 10), 'resolved');
      addBucket(weeklyMap, isoWeekKey(r.resolved_at), 'resolved');
      addBucket(monthlyMap, r.resolved_at.slice(0, 7), 'resolved');
    }
  }

  const sortByLabel = (arr) => arr.sort((a, b) => a.label.localeCompare(b.label));

  return {
    daily: sortByLabel(Array.from(dailyMap.values())).slice(-30),
    weekly: sortByLabel(Array.from(weeklyMap.values())).slice(-12),
    monthly: sortByLabel(Array.from(monthlyMap.values())).slice(-12),
  };
}

function getResolutionPerformance(db, filters = {}) {
  const { andSql, params } = buildDateFilter(filters);
  const slaMap = getSlaMap(db);
  const nowMs = Date.now();

  const rows = db
    .prepare(`
      SELECT p.id, p.priority, p.status, p.created_at, p.resolved_at, p.sla_due_at, p.assigned_to_id
      FROM problems p
      WHERE 1=1 ${andSql}
    `)
    .all(...params);

  const byPriority = Object.fromEntries(
    PRIORITIES.map((p) => {
      const target = slaMap.get(p)?.target_hours || 72;
      return [
        p,
        {
          priority: p,
          target_hours: target,
          total: 0,
          resolved: 0,
          sla_met: 0,
          sla_breached: 0,
          currently_overdue: 0,
          hours_sum: 0,
        },
      ];
    })
  );

  for (const r of rows) {
    const bucket = byPriority[r.priority];
    if (!bucket) continue;
    bucket.total++;
    const sla = computeSlaInfo(r, slaMap, nowMs);
    if (r.status === 'Resolved' && r.resolved_at) {
      bucket.resolved++;
      bucket.hours_sum += Math.max(0, (Date.parse(r.resolved_at) - Date.parse(r.created_at)) / 3600000);
      if (sla.sla_status === 'Met') bucket.sla_met++;
      else bucket.sla_breached++;
    } else if (sla.is_overdue) {
      bucket.currently_overdue++;
    }
  }

  const priorityMetrics = PRIORITIES.map((p) => {
    const b = byPriority[p];
    return {
      priority: b.priority,
      target_hours: b.target_hours,
      total: b.total,
      resolved: b.resolved,
      sla_met: b.sla_met,
      sla_breached: b.sla_breached,
      currently_overdue: b.currently_overdue,
      avg_resolution_hours: b.resolved > 0 ? Number((b.hours_sum / b.resolved).toFixed(2)) : 0,
      sla_compliance_pct: b.resolved > 0 ? Number(((b.sla_met / b.resolved) * 100).toFixed(1)) : 0,
    };
  });

  // Team member resolution breakdown
  const users = db.prepare('SELECT id, name, email, role, job_title, avatar_color FROM users WHERE is_active = 1').all();
  const teamStats = users.map((u) => {
    const assigned = rows.filter((r) => r.assigned_to_id === u.id);
    const resolvedRows = assigned.filter((r) => r.status === 'Resolved' && r.resolved_at);
    const hrs = resolvedRows.reduce(
      (acc, r) => acc + Math.max(0, (Date.parse(r.resolved_at) - Date.parse(r.created_at)) / 3600000),
      0
    );
    return {
      user_id: u.id,
      name: u.name,
      role: u.role,
      job_title: u.job_title,
      avatar_color: u.avatar_color,
      assigned_total: assigned.length,
      open_assigned: assigned.filter((r) => r.status !== 'Resolved').length,
      resolved_count: resolvedRows.length,
      avg_resolution_hours: resolvedRows.length > 0 ? Number((hrs / resolvedRows.length).toFixed(2)) : 0,
    };
  });

  return {
    by_priority: priorityMetrics,
    by_team_member: teamStats,
  };
}

function getRecurringIntelligence(db, filters = {}) {
  const { andSql, params } = buildDateFilter(filters);
  const slaMap = getSlaMap(db);
  const nowMs = Date.now();

  const rows = db
    .prepare(`
      SELECT
        p.*,
        c.name AS category_name,
        rep.name AS reporter_name,
        asg.name AS assigned_to_name
      FROM problems p
      JOIN categories c ON c.id = p.category_id
      JOIN users rep ON rep.id = p.reporter_id
      LEFT JOIN users asg ON asg.id = p.assigned_to_id
      WHERE 1=1 ${andSql}
      ORDER BY p.created_at DESC
    `)
    .all(...params);

  // 1. Frequently reported categories & high outstanding counts
  const catStats = getCategoryBreakdown(db, filters);
  const frequentCategories = [...catStats]
    .filter((c) => c.total > 0)
    .sort((a, b) => b.total - a.total);
  const highOutstandingCategories = [...catStats]
    .filter((c) => c.open_total > 0)
    .sort((a, b) => b.open_total - a.open_total);

  // 2. Longest unresolved problems
  const longestUnresolved = rows
    .filter((r) => r.status !== 'Resolved')
    .map((r) => {
      const sla = computeSlaInfo(r, slaMap, nowMs);
      return {
        id: r.id,
        issue_id: r.issue_id,
        description: r.description,
        category_name: r.category_name,
        priority: r.priority,
        status: r.status,
        assigned_to_name: r.assigned_to_name,
        created_at: r.created_at,
        elapsed_hours: sla.elapsed_hours,
        is_overdue: sla.is_overdue,
        sla_status: sla.sla_status,
      };
    })
    .sort((a, b) => b.elapsed_hours - a.elapsed_hours)
    .slice(0, 10);

  // 3. Repeatedly reopened problems
  const repeatedlyReopened = rows
    .filter((r) => r.reopen_count > 0)
    .map((r) => ({
      id: r.id,
      issue_id: r.issue_id,
      description: r.description,
      category_name: r.category_name,
      priority: r.priority,
      status: r.status,
      reopen_count: r.reopen_count,
      created_at: r.created_at,
    }))
    .sort((a, b) => b.reopen_count - a.reopen_count)
    .slice(0, 10);

  // 4. Repeated descriptions (cluster similar descriptions)
  const clusters = [];
  const assigned = new Set();
  const tokenizedRows = rows.slice(0, 200).map((r) => ({
    row: r,
    tokens: tokenize(r.description),
  }));

  for (let i = 0; i < tokenizedRows.length; i++) {
    const a = tokenizedRows[i];
    if (assigned.has(a.row.id) || a.tokens.length < 2) continue;

    const members = [a.row];
    const sharedTokens = new Set();

    for (let j = i + 1; j < tokenizedRows.length; j++) {
      const b = tokenizedRows[j];
      if (assigned.has(b.row.id)) continue;
      const { score, matchedTokens } = computeTokenSimilarity(a.tokens, b.tokens);
      if (score >= 0.35 && matchedTokens.length >= 2) {
        members.push(b.row);
        matchedTokens.forEach((t) => sharedTokens.add(t));
      }
    }

    if (members.length >= 2) {
      members.forEach((m) => assigned.add(m.id));
      clusters.push({
        pattern_keywords: Array.from(sharedTokens).slice(0, 6),
        occurrence_count: members.length,
        open_count: members.filter((m) => m.status !== 'Resolved').length,
        primary_category: members[0].category_name,
        sample_description: members[0].description,
        issues: members.map((m) => ({
          id: m.id,
          issue_id: m.issue_id,
          description: m.description,
          status: m.status,
          priority: m.priority,
          created_at: m.created_at,
        })),
      });
    }
  }

  clusters.sort((a, b) => b.occurrence_count - a.occurrence_count);

  // 5. Data-backed period comparison insights (never fabricated)
  const insights = buildVerifiedInsights(db, filters, catStats, repeatedlyReopened, longestUnresolved);

  return {
    frequent_categories: frequentCategories,
    high_outstanding_categories: highOutstandingCategories,
    repeated_descriptions: clusters.slice(0, 10),
    longest_unresolved: longestUnresolved,
    repeatedly_reopened: repeatedlyReopened,
    insights,
  };
}

function buildVerifiedInsights(db, filters, catStats, reopened, longestUnresolved) {
  const insights = [];

  // Determine comparison window: either user-provided [start_date, end_date] or last 30 days vs prior 30 days
  const endMs = filters.end_date
    ? Date.parse(filters.end_date.length === 10 ? `${filters.end_date}T23:59:59.999Z` : filters.end_date)
    : Date.now();
  const startMs = filters.start_date
    ? Date.parse(filters.start_date)
    : endMs - 30 * 86400000;

  if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
    const durationMs = endMs - startMs;
    const prevStartIso = new Date(startMs - durationMs).toISOString();
    const curStartIso = new Date(startMs).toISOString();
    const curEndIso = new Date(endMs).toISOString();

    const curByCat = db
      .prepare(`
        SELECT c.name AS category_name, COUNT(*) AS cnt
        FROM problems p
        JOIN categories c ON c.id = p.category_id
        WHERE p.created_at >= ? AND p.created_at <= ?
        GROUP BY c.id
      `)
      .all(curStartIso, curEndIso);

    const prevByCat = db
      .prepare(`
        SELECT c.name AS category_name, COUNT(*) AS cnt
        FROM problems p
        JOIN categories c ON c.id = p.category_id
        WHERE p.created_at >= ? AND p.created_at < ?
        GROUP BY c.id
      `)
      .all(prevStartIso, curStartIso);

    const prevMap = new Map(prevByCat.map((r) => [r.category_name, r.cnt]));

    for (const cur of curByCat) {
      const prevCnt = prevMap.get(cur.category_name) || 0;
      if (prevCnt > 0 && cur.cnt !== prevCnt) {
        const pctChange = Math.round(((cur.cnt - prevCnt) / prevCnt) * 100);
        if (Math.abs(pctChange) >= 10) {
          const direction = pctChange > 0 ? 'increased' : 'decreased';
          insights.push({
            type: pctChange > 0 ? 'warning' : 'positive',
            category: cur.category_name,
            message: `${cur.category_name} issues ${direction} by ${Math.abs(pctChange)}% compared with the previous period (${cur.cnt} vs ${prevCnt}).`,
          });
        }
      }
    }
  }

  // Outstanding concentration insight (purely factual from current counts)
  const topOpen = catStats
    .filter((c) => c.open_total > 0)
    .sort((a, b) => b.open_total - a.open_total)[0];
  if (topOpen && topOpen.open_total >= 2) {
    insights.push({
      type: 'info',
      category: topOpen.category_name,
      message: `${topOpen.category_name} currently has the highest open backlog with ${topOpen.open_total} unresolved issues (${topOpen.overdue} overdue).`,
    });
  }

  if (reopened.length > 0) {
    insights.push({
      type: 'warning',
      category: reopened[0].category_name,
      message: `${reopened.length} issue(s) required reopening; ${reopened[0].issue_id} was reopened ${reopened[0].reopen_count} time(s).`,
    });
  }

  const overdueOpen = longestUnresolved.filter((p) => p.is_overdue);
  if (overdueOpen.length > 0) {
    insights.push({
      type: 'alert',
      category: overdueOpen[0].category_name,
      message: `${overdueOpen.length} open issue(s) have exceeded their SLA target; oldest is ${overdueOpen[0].issue_id} (${overdueOpen[0].elapsed_hours}h elapsed).`,
    });
  }

  return insights;
}

module.exports = {
  getOverview,
  getCategoryBreakdown,
  getTrends,
  getResolutionPerformance,
  getRecurringIntelligence,
};
