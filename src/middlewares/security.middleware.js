const env = require('../config/env');
const { AppError } = require('./validate.middleware');

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function containsDangerousPayload(value, depth = 0) {
  if (depth > 8) return true; // Prevent deeply nested JSON DoS
  if (typeof value === 'string') {
    return value.includes('\0');
  }
  if (Array.isArray(value)) {
    if (value.length > 500) return true;
    return value.some((item) => containsDangerousPayload(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length > 200) return true;
    for (const key of keys) {
      if (FORBIDDEN_KEYS.has(key)) return true;
      if (containsDangerousPayload(value[key], depth + 1)) return true;
    }
  }
  return false;
}

/**
 * Block prototype pollution, null-byte injection, and oversized nested JSON DoS.
 * Also normalizes duplicate query parameters (HTTP Parameter Pollution defense).
 */
function sanitizeRequest(req, res, next) {
  if (req.query && typeof req.query === 'object') {
    for (const [k, v] of Object.entries(req.query)) {
      if (FORBIDDEN_KEYS.has(k)) {
        return res.status(400).json({ success: false, message: 'คำขอไม่ปลอดภัย (Invalid query key)' });
      }
      if (Array.isArray(v)) {
        req.query[k] = v[v.length - 1];
      }
    }
  }

  if (containsDangerousPayload(req.body) || containsDangerousPayload(req.query) || containsDangerousPayload(req.params)) {
    return res.status(400).json({ success: false, message: 'ตรวจพบโครงสร้างข้อมูลที่ไม่ปลอดภัยในคำขอ' });
  }

  next();
}

/**
 * Prevent browsers and proxies from caching sensitive API responses.
 */
function noCacheApi(req, res, next) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
}

/**
 * Verify Origin header on state-changing API calls to block cross-origin attacks.
 */
function verifySameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }
  const origin = req.headers.origin;
  if (origin) {
    try {
      const allowedHost = new URL(env.appUrl).host;
      const reqOriginHost = new URL(origin).host;
      const reqHost = req.get('host');
      if (reqOriginHost !== allowedHost && reqOriginHost !== reqHost) {
        return res.status(403).json({ success: false, message: 'ไม่อนุญาตให้ส่งคำขอข้ามโดเมน (Origin Mismatch)' });
      }
    } catch (_) {
      return res.status(403).json({ success: false, message: 'Origin header ไม่ถูกต้อง' });
    }
  }
  next();
}

/**
 * Validate URLs stored in DB (covers, banners, links) against XSS schemes (javascript:, data:, vbscript:).
 */
function assertSafeUrl(url, fieldName = 'URL') {
  if (!url) return null;
  const clean = String(url).trim();
  if (!clean) return null;

  // Allow relative local paths like /uploads/... or /catalog.html
  if (clean.startsWith('/') && !clean.startsWith('//')) {
    return clean;
  }

  try {
    const parsed = new URL(clean);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new AppError(`${fieldName} ต้องขึ้นต้นด้วย /, http:// หรือ https:// เท่านั้น`, 400);
    }
    return clean;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(`รูปแบบ ${fieldName} ไม่ถูกต้อง`, 400);
  }
}

module.exports = {
  sanitizeRequest,
  noCacheApi,
  verifySameOrigin,
  assertSafeUrl,
};
