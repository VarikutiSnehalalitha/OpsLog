'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ALLOWED_UPLOAD_MIME_TYPES, AUDIT_ACTIONS } = require('../config/constants');
const config = require('../config/environment');
const { AppError } = require('../middleware/errorHandler');
const auditService = require('./audit.service');

function verifyFileMagicBytes(buffer, mimeType) {
  if (!buffer || buffer.length === 0) return false;

  if (mimeType === 'image/png') {
    return (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }

  if (mimeType === 'image/jpeg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }

  if (mimeType === 'image/gif') {
    const header = buffer.subarray(0, 6).toString('ascii');
    return header === 'GIF87a' || header === 'GIF89a';
  }

  if (mimeType === 'image/webp') {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }

  if (mimeType === 'application/pdf') {
    return buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }

  if (mimeType === 'text/plain' || mimeType === 'text/csv') {
    // Reject null bytes or common executable headers
    const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
    if (sample.includes(0x00)) return false;
    const prefix = sample.subarray(0, 4).toString('ascii');
    if (prefix.startsWith('MZ') || prefix.startsWith('\x7fELF')) return false;
    return true;
  }

  return false;
}

function saveAttachment(db, { problem, file, actorUser, uploadDir = config.uploadDir }) {
  if (!file || !file.buffer) {
    throw new AppError('No file provided for upload.', 400, 'NO_FILE');
  }

  const ext = path.extname(file.originalname || '').toLowerCase();
  const allowedExts = ALLOWED_UPLOAD_MIME_TYPES[file.mimetype];

  if (!allowedExts || !allowedExts.includes(ext)) {
    throw new AppError(
      'Unsupported or mismatched file type. Allowed: PNG, JPG, WEBP, GIF, PDF, TXT, CSV.',
      400,
      'INVALID_FILE_TYPE'
    );
  }

  if (file.size > config.maxFileSizeBytes || file.buffer.length > config.maxFileSizeBytes) {
    throw new AppError('File exceeds maximum allowed upload size.', 400, 'FILE_TOO_LARGE');
  }

  if (!verifyFileMagicBytes(file.buffer, file.mimetype)) {
    throw new AppError('File content does not match its declared file type.', 400, 'INVALID_FILE_CONTENT');
  }

  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }

  const safeStoredName = `${crypto.randomUUID()}${ext}`;
  const destPath = path.join(uploadDir, safeStoredName);
  const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex');

  fs.writeFileSync(destPath, file.buffer, { mode: 0o640 });

  const safeOriginalName = path.basename(file.originalname).replace(/[^\w.\-() ]+/g, '_').slice(0, 140);

  const attachmentId = db.transaction(() => {
    const info = db
      .prepare(`
        INSERT INTO attachments (problem_id, uploaded_by, original_name, stored_name, mime_type, size_bytes, sha256)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(problem.id, actorUser.id, safeOriginalName, safeStoredName, file.mimetype, file.buffer.length, sha256);

    db.prepare("UPDATE problems SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(problem.id);

    auditService.recordActivity(db, {
      problemId: problem.id,
      issueId: problem.issue_id,
      userId: actorUser.id,
      action: AUDIT_ACTIONS.ATTACHMENT_UPLOADED,
      changes: { filename: safeOriginalName, mime_type: file.mimetype, size_bytes: file.buffer.length },
      summary: `${actorUser.name} uploaded attachment "${safeOriginalName}"`,
    });

    return info.lastInsertRowid;
  })();

  return db
    .prepare(`
      SELECT a.id, a.problem_id, a.original_name, a.mime_type, a.size_bytes, a.created_at, u.name AS uploaded_by_name
      FROM attachments a
      JOIN users u ON u.id = a.uploaded_by
      WHERE a.id = ?
    `)
    .get(attachmentId);
}

function getAttachmentRecord(db, problemId, attachmentId) {
  const row = db
    .prepare('SELECT * FROM attachments WHERE id = ? AND problem_id = ?')
    .get(Number(attachmentId), Number(problemId));
  if (!row) {
    throw new AppError('Attachment not found.', 404, 'ATTACHMENT_NOT_FOUND');
  }
  return row;
}

module.exports = {
  verifyFileMagicBytes,
  saveAttachment,
  getAttachmentRecord,
};
