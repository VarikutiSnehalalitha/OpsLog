'use strict';

const ROLES = {
  ADMIN: 'Administrator',
  MEMBER: 'Team Member',
};

const PRIORITIES = ['Low', 'Medium', 'High', 'Critical'];

const STATUSES = ['Outstanding', 'In Progress', 'On Hold', 'Resolved'];

const DEFAULT_CATEGORIES = [
  {
    name: 'Equipment',
    description: 'Machinery, hardware, tools, and physical operational equipment',
    subcategories: ['Machinery', 'Tools', 'Vehicles', 'Calibration', 'Maintenance'],
  },
  {
    name: 'Facilities',
    description: 'Building infrastructure, HVAC, power, plumbing, and workspace',
    subcategories: ['HVAC', 'Electrical', 'Plumbing', 'Access & Security', 'Space'],
  },
  {
    name: 'IT & Software',
    description: 'Applications, servers, network connectivity, and workstations',
    subcategories: ['Network', 'Software Bug', 'Access & Permissions', 'Hardware', 'Outage'],
  },
  {
    name: 'People & Scheduling',
    description: 'Shift coverage, staffing gaps, training, and coordination',
    subcategories: ['Shift Coverage', 'Training', 'Onboarding', 'Escalation', 'Handover'],
  },
  {
    name: 'Process',
    description: 'Standard operating procedures, workflows, SLAs, and documentation',
    subcategories: ['SOP Gap', 'Bottleneck', 'Compliance', 'Documentation', 'Quality'],
  },
  {
    name: 'Supplies',
    description: 'Inventory, consumables, procurement, and vendor deliveries',
    subcategories: ['Low Stock', 'Damaged Goods', 'Vendor Delay', 'Restock Request', 'Packaging'],
  },
  {
    name: 'Safety',
    description: 'Workplace hazards, PPE, incident prevention, and emergency readiness',
    subcategories: ['Hazard', 'PPE', 'Near Miss', 'Fire & Emergency', 'Ergonomics'],
  },
  {
    name: 'Other',
    description: 'General operational issues not covered by standard categories',
    subcategories: ['General', 'Feedback', 'External Factor', 'Miscellaneous'],
  },
];

const DEFAULT_SLA_TARGETS_HOURS = {
  Critical: 4,
  High: 24,
  Medium: 72,
  Low: 168, // 7 days
};

const AUDIT_ACTIONS = {
  PROBLEM_CREATED: 'PROBLEM_CREATED',
  PROBLEM_UPDATED: 'PROBLEM_UPDATED',
  PRIORITY_CHANGED: 'PRIORITY_CHANGED',
  ASSIGNED_CHANGED: 'ASSIGNED_CHANGED',
  STATUS_CHANGED: 'STATUS_CHANGED',
  PROBLEM_RESOLVED: 'PROBLEM_RESOLVED',
  PROBLEM_REOPENED: 'PROBLEM_REOPENED',
  NOTES_ADDED: 'NOTES_ADDED',
  ATTACHMENT_UPLOADED: 'ATTACHMENT_UPLOADED',
};

const NOTIFICATION_TYPES = {
  CRITICAL_REPORTED: 'critical_reported',
  PROBLEM_ASSIGNED: 'problem_assigned',
  PROBLEM_RESOLVED: 'problem_resolved',
  PROBLEM_REOPENED: 'problem_reopened',
  SLA_APPROACHING: 'sla_approaching',
  SLA_OVERDUE: 'sla_overdue',
};

const ALLOWED_UPLOAD_MIME_TYPES = {
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
  'application/pdf': ['.pdf'],
  'text/plain': ['.txt', '.log'],
  'text/csv': ['.csv'],
};

const THEMES = ['galaxy', 'nature'];

module.exports = {
  ROLES,
  PRIORITIES,
  STATUSES,
  DEFAULT_CATEGORIES,
  DEFAULT_SLA_TARGETS_HOURS,
  AUDIT_ACTIONS,
  NOTIFICATION_TYPES,
  ALLOWED_UPLOAD_MIME_TYPES,
  THEMES,
};
