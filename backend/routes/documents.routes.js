import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import jwt from 'jsonwebtoken';
import path from 'path';
import { query } from '../config/db.js';
import { env } from '../config/env.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, httpError } from '../utils/helpers.js';

const router = express.Router();

export function signDocumentAccess(docId, expiresAtSec, secret = env.jwtSecret) {
  return crypto
    .createHmac('sha256', String(secret))
    .update(`doc:${docId}:exp:${expiresAtSec}`)
    .digest('hex');
}

export function verifyDocumentAccess(docId, expiresAtSec, signature, secret = env.jwtSecret) {
  const exp = Number(expiresAtSec);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return false;
  }
  const expected = signDocumentAccess(docId, exp, secret);
  const bufA = Buffer.from(expected, 'hex');
  const bufB = Buffer.from(String(signature || ''), 'hex');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// GET /api/documents/:id/signed-url — Issue short-lived (120s) signed URL for authorized worker or admin
router.get(
  '/:id/signed-url',
  requireAuth('worker', 'admin'),
  asyncHandler(async (req, res) => {
    const docId = Number(req.params.id);
    if (!Number.isInteger(docId) || docId <= 0) {
      throw httpError(400, 'Invalid document ID');
    }

    const rows = await query(
      'SELECT id, worker_id, doc_type, file_name FROM worker_documents WHERE id = ? LIMIT 1',
      [docId]
    );
    if (!rows.length) throw httpError(404, 'Document not found');

    const doc = rows[0];
    if (req.user.role === 'worker' && doc.worker_id !== req.user.id) {
      throw httpError(403, 'You do not have permission to access this document');
    }

    const expires = Math.floor(Date.now() / 1000) + 120;
    const sig = signDocumentAccess(doc.id, expires);
    res.json({
      url: `/api/documents/${doc.id}/file?expires=${expires}&sig=${sig}`,
      expires_at: new Date(expires * 1000).toISOString(),
    });
  })
);

// GET /api/documents/:id/file — Stream private verification document to authorized worker/admin or valid signed URL
router.get(
  '/:id/file',
  asyncHandler(async (req, res) => {
    const docId = Number(req.params.id);
    if (!Number.isInteger(docId) || docId <= 0) {
      throw httpError(400, 'Invalid document ID');
    }

    const rows = await query(
      'SELECT id, worker_id, file_url, file_name FROM worker_documents WHERE id = ? LIMIT 1',
      [docId]
    );
    if (!rows.length) throw httpError(404, 'Document not found');
    const doc = rows[0];

    let authorized = false;
    const { expires, sig } = req.query || {};
    if (expires && sig) {
      authorized = verifyDocumentAccess(doc.id, expires, sig);
    }

    if (!authorized) {
      const header = req.headers.authorization || '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      if (!token) {
        throw httpError(401, 'Authentication or valid signed URL required', 'UNAUTHORIZED');
      }
      let decoded;
      try {
        decoded = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] });
      } catch {
        throw httpError(401, 'Invalid or expired access token', 'INVALID_TOKEN');
      }
      if (decoded.role === 'admin') {
        authorized = true;
      } else if (decoded.role === 'worker' && decoded.id === doc.worker_id) {
        authorized = true;
      }
    }

    if (!authorized) {
      throw httpError(403, 'Access denied to private verification document', 'FORBIDDEN');
    }

    const privateDocsDir = path.resolve(env.storage.privateUploadDir, 'documents');
    // Support private:<filename> or legacy filename in file_url
    const rawRef = String(doc.file_url || '');
    const storedName = rawRef.startsWith('private:')
      ? rawRef.slice('private:'.length)
      : path.basename(rawRef);

    if (!storedName || storedName === 'file') {
      throw httpError(404, 'Stored document file is missing');
    }

    const resolvedPath = path.resolve(privateDocsDir, path.basename(storedName));
    if (!resolvedPath.startsWith(privateDocsDir + path.sep)) {
      throw httpError(403, 'Invalid document path');
    }
    if (!fs.existsSync(resolvedPath)) {
      throw httpError(404, 'Document file not found in private storage');
    }

    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${String(doc.file_name || storedName).replace(/["\r\n]/g, '_')}"`
    );
    res.sendFile(resolvedPath);
  })
);

export default router;
