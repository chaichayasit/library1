const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { query } = require('../config/database');

/**
 * Extract JWT from HttpOnly cookie or Authorization Bearer header.
 */
function extractToken(req) {
  if (req.cookies && req.cookies.access_token) {
    return req.cookies.access_token;
  }
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

/**
 * Authenticate user and load fresh account status from MySQL.
 */
async function authenticate(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) {
      return res.status(401).json({ success: false, message: 'กรุณาเข้าสู่ระบบก่อนดำเนินการ' });
    }

    const decoded = jwt.verify(token, env.auth.jwtSecret, { algorithms: ['HS256'] });
    const rows = await query(
      'SELECT id, member_code, full_name, email, role, status, max_borrow_limit, token_version, department, phone FROM users WHERE id = ? LIMIT 1',
      [decoded.id]
    );

    if (!rows.length) {
      return res.status(401).json({ success: false, message: 'ไม่พบบัญชีผู้ใช้งานนี้ในระบบ' });
    }

    const user = rows[0];
    if (decoded.tv !== undefined && decoded.tv !== user.token_version) {
      return res.status(401).json({ success: false, message: 'เซสชันถูกเพิกถอนแล้ว กรุณาเข้าสู่ระบบใหม่อีกครั้ง' });
    }
    if (user.status === 'suspended') {
      return res.status(403).json({ success: false, message: 'บัญชีของคุณถูกระงับการใช้งานชั่วคราว กรุณาติดต่อเจ้าหน้าที่' });
    }

    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ success: false, message: 'เซสชันหมดอายุหรือไม่ถูกต้อง กรุณาเข้าสู่ระบบใหม่' });
  }
}

/**
 * Optional authentication (used on public catalog routes to personalize state if logged in).
 */
async function optionalAuth(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) return next();
    const decoded = jwt.verify(token, env.auth.jwtSecret, { algorithms: ['HS256'] });
    const rows = await query(
      'SELECT id, member_code, full_name, email, role, status, max_borrow_limit, token_version FROM users WHERE id = ? LIMIT 1',
      [decoded.id]
    );
    if (rows.length && rows[0].status === 'active' && (decoded.tv === undefined || decoded.tv === rows[0].token_version)) {
      req.user = rows[0];
    }
  } catch (_) {
    // Ignore invalid optional tokens
  }
  next();
}

/**
 * Role-Based Access Control (RBAC).
 */
function authorize(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'กรุณาเข้าสู่ระบบ' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์เข้าถึงส่วนนี้' });
    }
    next();
  };
}

module.exports = {
  authenticate,
  optionalAuth,
  authorize,
};
