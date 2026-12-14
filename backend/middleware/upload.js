import crypto from 'crypto';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { httpError } from '../utils/helpers.js';

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/**
 * Inspect actual magic bytes rather than trusting filename extension or MIME header.
 */
export function detectMagicFileType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: '.png', mime: 'image/png' };
  }

  // WEBP: "RIFF" .... "WEBP"
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: '.webp', mime: 'image/webp' };
  }

  // PDF: "%PDF-"
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { ext: '.pdf', mime: 'application/pdf' };
  }

  return null;
}

export function validateUploadBuffer(buffer, { allowPdf = false } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw httpError(400, 'Uploaded file is empty', 'INVALID_FILE');
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw httpError(400, 'File exceeds maximum 5MB size limit', 'FILE_TOO_LARGE');
  }
  const detected = detectMagicFileType(buffer);
  if (!detected) {
    throw httpError(
      400,
      allowPdf
        ? 'Invalid file content. Only genuine JPG, PNG, WEBP, or PDF files are allowed.'
        : 'Invalid image content. Only genuine JPG, PNG, or WEBP images are allowed.',
      'INVALID_FILE_CONTENT'
    );
  }
  if (detected.ext === '.pdf' && !allowPdf) {
    throw httpError(400, 'Avatars must be JPG, PNG, or WEBP images (PDF not allowed)', 'INVALID_FILE_TYPE');
  }
  return detected;
}

export function persistValidatedUpload(file, { targetDir, allowPdf = false }) {
  if (!file || !file.buffer) {
    throw httpError(400, 'Upload file is required', 'FILE_REQUIRED');
  }
  const detected = validateUploadBuffer(file.buffer, { allowPdf });
  fs.mkdirSync(targetDir, { recursive: true });
  const filename = `${crypto.randomUUID()}${detected.ext}`;
  const fullPath = path.join(targetDir, filename);
  fs.writeFileSync(fullPath, file.buffer, { flag: 'wx' });
  return { filename, fullPath, detectedMime: detected.mime, ext: detected.ext };
}

const allowedClientMime = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (allowedClientMime.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(httpError(400, 'Only JPG, PNG, WEBP, or PDF files up to 5MB are allowed', 'INVALID_FILE_TYPE'));
    }
  },
});
