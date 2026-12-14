'use strict';

const { stringify } = require('csv-stringify/sync');
const PDFDocument = require('pdfkit');
const problemService = require('./problem.service');
const analyticsService = require('./analytics.service');

function sanitizeCsvCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  // Mitigate spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function getFilteredProblemsForReport(db, query = {}) {
  const filters = { ...query, page: 1, limit: 1000 };

  if (query.report_type === 'outstanding') {
    filters.status = 'open';
  } else if (query.report_type === 'resolved') {
    filters.status = 'Resolved';
  }

  let items = problemService.listProblems(db, filters).items;

  if (query.ids) {
    const idSet = new Set(
      String(query.ids)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    );
    if (idSet.size > 0) {
      items = items.filter((p) => idSet.has(String(p.id)) || idSet.has(p.issue_id));
    }
  }

  return items;
}

function generateCsvReport(db, query = {}) {
  if (query.report_type === 'team_performance') {
    const perf = analyticsService.getResolutionPerformance(db, query);
    const rows = perf.by_team_member.map((m) => [
      sanitizeCsvCell(m.name),
      sanitizeCsvCell(m.role),
      sanitizeCsvCell(m.job_title),
      m.assigned_total,
      m.open_assigned,
      m.resolved_count,
      m.avg_resolution_hours,
    ]);
    return stringify([
      ['Team Member', 'Role', 'Job Title', 'Total Assigned', 'Open Assigned', 'Resolved', 'Avg Resolution (Hours)'],
      ...rows,
    ]);
  }

  if (query.report_type === 'category') {
    const cats = analyticsService.getCategoryBreakdown(db, query);
    const rows = cats.map((c) => [
      sanitizeCsvCell(c.category_name),
      c.total,
      c.outstanding,
      c.in_progress,
      c.on_hold,
      c.resolved,
      c.overdue,
      c.avg_resolution_hours,
    ]);
    return stringify([
      ['Category', 'Total', 'Outstanding', 'In Progress', 'On Hold', 'Resolved', 'Overdue', 'Avg Resolution (Hours)'],
      ...rows,
    ]);
  }

  const items = getFilteredProblemsForReport(db, query);
  const rows = items.map((p) => [
    sanitizeCsvCell(p.issue_id),
    sanitizeCsvCell(p.description),
    sanitizeCsvCell(p.category_name),
    sanitizeCsvCell(p.subcategory),
    sanitizeCsvCell(p.priority),
    sanitizeCsvCell(p.status),
    sanitizeCsvCell(p.sla_status),
    sanitizeCsvCell(p.reporter_name),
    sanitizeCsvCell(p.assigned_to_name || 'Unassigned'),
    sanitizeCsvCell(p.created_at),
    sanitizeCsvCell(p.resolved_at || ''),
    sanitizeCsvCell(p.due_date || ''),
    sanitizeCsvCell(p.resolution_notes || ''),
  ]);

  return stringify([
    [
      'Issue ID',
      'Description',
      'Category',
      'Subcategory',
      'Priority',
      'Status',
      'SLA Status',
      'Reporter',
      'Assigned Member',
      'Created At',
      'Resolved At',
      'Due Date',
      'Resolution Notes',
    ],
    ...rows,
  ]);
}

function generateSummaryReport(db, query = {}) {
  const overview = analyticsService.getOverview(db, query);
  const categories = analyticsService.getCategoryBreakdown(db, query);
  const resolution = analyticsService.getResolutionPerformance(db, query);
  const items = getFilteredProblemsForReport(db, query);

  return {
    generated_at: new Date().toISOString(),
    filters: {
      report_type: query.report_type || 'all',
      start_date: query.start_date || null,
      end_date: query.end_date || null,
      category_id: query.category_id || null,
      priority: query.priority || null,
      status: query.status || null,
    },
    overview,
    categories,
    resolution,
    record_count: items.length,
    preview_records: items.slice(0, 50),
  };
}

function generatePdfBuffer(db, query = {}) {
  return new Promise((resolve, reject) => {
    const summary = generateSummaryReport(db, query);
    const items = getFilteredProblemsForReport(db, query);

    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    const chunks = [];

    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Header
    doc.rect(0, 0, doc.page.width, 82).fill('#111832');
    doc.fillColor('#B7A4FF').fontSize(20).font('Helvetica-Bold').text('OpsLog Pro', 40, 22);
    doc
      .fillColor('#F3F4FF')
      .fontSize(11)
      .font('Helvetica')
      .text('Operations Intelligence & Issue Management Report', 40, 48);
    doc
      .fillColor('#A4ADCA')
      .fontSize(9)
      .text(`Generated: ${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC`, 360, 28, {
        align: 'right',
        width: 195,
      });

    doc.moveDown(3.2);
    doc.fillColor('#111832');

    // Filter Context
    const scopeParts = [`Type: ${summary.filters.report_type}`];
    if (summary.filters.start_date) scopeParts.push(`From: ${summary.filters.start_date}`);
    if (summary.filters.end_date) scopeParts.push(`To: ${summary.filters.end_date}`);
    if (summary.filters.priority) scopeParts.push(`Priority: ${summary.filters.priority}`);
    if (summary.filters.status) scopeParts.push(`Status: ${summary.filters.status}`);

    doc.fontSize(9.5).fillColor('#4B5563').text(`Scope: ${scopeParts.join('  |  ')}`, 40, 96);

    // Executive Summary KPI Box
    const k = summary.overview.kpis;
    const p = summary.overview.performance;
    const yBox = 118;
    doc.roundedRect(40, yBox, 515, 68, 6).fillAndStroke('#F3F4FF', '#D1D5DB');
    doc.fillColor('#111832').fontSize(10).font('Helvetica-Bold').text('Executive Summary', 52, yBox + 10);
    doc.font('Helvetica').fontSize(9.5).fillColor('#1F2937');
    doc.text(
      `Total: ${k.total_problems}    Outstanding: ${k.outstanding}    In Progress: ${k.in_progress}    On Hold: ${k.on_hold}    Resolved: ${k.resolved}`,
      52,
      yBox + 28
    );
    doc.text(
      `Critical Open: ${k.critical_issues}    Overdue: ${k.overdue_issues}    Resolution Rate: ${p.resolution_rate_pct}%    Avg Resolution: ${p.avg_resolution_hours}h    SLA Met: ${p.sla_compliance_rate_pct}%`,
      52,
      yBox + 45
    );

    let y = yBox + 86;

    // Category Breakdown Section
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#111832').text('Category Breakdown', 40, y);
    y += 18;

    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#4B5563');
    doc.text('Category', 40, y);
    doc.text('Total', 220, y, { width: 45, align: 'right' });
    doc.text('Open', 275, y, { width: 45, align: 'right' });
    doc.text('Resolved', 330, y, { width: 55, align: 'right' });
    doc.text('Overdue', 395, y, { width: 50, align: 'right' });
    doc.text('Avg Hrs', 460, y, { width: 65, align: 'right' });
    y += 14;
    doc.moveTo(40, y).lineTo(555, y).strokeColor('#E5E7EB').stroke();
    y += 6;

    doc.font('Helvetica').fontSize(8.5).fillColor('#111832');
    for (const cat of summary.categories) {
      if (y > 750) {
        doc.addPage();
        y = 45;
      }
      doc.text(cat.category_name, 40, y, { width: 175 });
      doc.text(String(cat.total), 220, y, { width: 45, align: 'right' });
      doc.text(String(cat.open_total), 275, y, { width: 45, align: 'right' });
      doc.text(String(cat.resolved), 330, y, { width: 55, align: 'right' });
      doc.text(String(cat.overdue), 395, y, { width: 50, align: 'right' });
      doc.text(String(cat.avg_resolution_hours), 460, y, { width: 65, align: 'right' });
      y += 15;
    }

    y += 14;

    if (query.report_type === 'team_performance') {
      if (y > 680) {
        doc.addPage();
        y = 45;
      }
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#111832').text('Team Performance', 40, y);
      y += 18;
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#4B5563');
      doc.text('Member', 40, y);
      doc.text('Role', 180, y);
      doc.text('Assigned', 280, y, { width: 50, align: 'right' });
      doc.text('Open', 340, y, { width: 45, align: 'right' });
      doc.text('Resolved', 395, y, { width: 55, align: 'right' });
      doc.text('Avg Hrs', 460, y, { width: 65, align: 'right' });
      y += 14;
      doc.moveTo(40, y).lineTo(555, y).strokeColor('#E5E7EB').stroke();
      y += 6;
      doc.font('Helvetica').fontSize(8.5).fillColor('#111832');
      for (const m of summary.resolution.by_team_member) {
        if (y > 750) {
          doc.addPage();
          y = 45;
        }
        doc.text(m.name, 40, y, { width: 135 });
        doc.text(m.role, 180, y, { width: 95 });
        doc.text(String(m.assigned_total), 280, y, { width: 50, align: 'right' });
        doc.text(String(m.open_assigned), 340, y, { width: 45, align: 'right' });
        doc.text(String(m.resolved_count), 395, y, { width: 55, align: 'right' });
        doc.text(String(m.avg_resolution_hours), 460, y, { width: 65, align: 'right' });
        y += 15;
      }
    } else {
      // Problem Records Section
      if (y > 680) {
        doc.addPage();
        y = 45;
      }
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#111832').text(`Problem Records (${items.length})`, 40, y);
      y += 18;

      if (items.length === 0) {
        doc.font('Helvetica').fontSize(9).fillColor('#6B7280').text('No matching problem records found for the selected filters.', 40, y);
      } else {
        for (const item of items.slice(0, 150)) {
          if (y > 730) {
            doc.addPage();
            y = 45;
          }
          doc
            .font('Helvetica-Bold')
            .fontSize(9)
            .fillColor('#111832')
            .text(`${item.issue_id}  [${item.priority} | ${item.status} | SLA: ${item.sla_status}]`, 40, y);
          y += 12;
          doc
            .font('Helvetica')
            .fontSize(8.5)
            .fillColor('#374151')
            .text(item.description, 40, y, { width: 515 });
          y = doc.y + 3;
          doc
            .fontSize(8)
            .fillColor('#6B7280')
            .text(
              `Category: ${item.category_name}${item.subcategory ? ' / ' + item.subcategory : ''}  |  Reporter: ${item.reporter_name}  |  Assignee: ${item.assigned_to_name || 'Unassigned'}  |  Reported: ${item.created_at.slice(0, 10)}`,
              40,
              y,
              { width: 515 }
            );
          y = doc.y + 8;
          doc.moveTo(40, y).lineTo(555, y).strokeColor('#F3F4F6').stroke();
          y += 6;
        }
      }
    }

    doc.end();
  });
}

module.exports = {
  generateCsvReport,
  generateSummaryReport,
  generatePdfBuffer,
  getFilteredProblemsForReport,
};
