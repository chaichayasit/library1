const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { query, withTransaction } = require('../config/database');
const { AppError } = require('../middlewares/validate.middleware');
const { recordAudit } = require('./audit.service');

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

function signToken(user) {
  return jwt.sign(
    {
      id: user.id,
      role: user.role,
      memberCode: user.member_code,
      tv: user.token_version || 1,
    },
    env.auth.jwtSecret,
    { algorithm: 'HS256', expiresIn: env.auth.jwtExpiresIn }
  );
}

function assertStrongPassword(password) {
  const pwd = String(password || '');
  if (pwd.length < 8) {
    throw new AppError('รหัสผ่านต้องมีความยาวอย่างน้อย 8 ตัวอักษร', 400);
  }
  if (!/[A-Z]/.test(pwd) || !/[a-z]/.test(pwd) || !/[0-9]/.test(pwd)) {
    throw new AppError('รหัสผ่านต้องประกอบด้วยตัวพิมพ์ใหญ่ ตัวพิมพ์เล็ก และตัวเลขอย่างน้อยอย่างละ 1 ตัว', 400);
  }
}

async function generateMemberCode(conn, role = 'member') {
  const prefix = role === 'admin' ? 'ADM' : role === 'staff' ? 'STF' : 'MEM';
  const year = new Date().getFullYear();
  const [rows] = await conn.execute(
    'SELECT COUNT(*) AS cnt FROM users WHERE member_code LIKE ?',
    [`${prefix}-${year}-%`]
  );
  const seq = String((rows[0]?.cnt || 0) + 1).padStart(4, '0');
  return `${prefix}-${year}-${seq}`;
}

async function registerMember({ fullName, email, password, phone = null, department = null }, ipAddress = null) {
  assertStrongPassword(password);

  const normalizedEmail = String(email).trim().toLowerCase();
  const passwordHash = await bcrypt.hash(password, 12);

  const user = await withTransaction(async (conn) => {
    const [existing] = await conn.execute('SELECT id FROM users WHERE email = ? LIMIT 1', [normalizedEmail]);
    if (existing.length) {
      throw new AppError('อีเมลนี้ถูกใช้งานแล้ว', 409);
    }

    const memberCode = await generateMemberCode(conn, 'member');
    const [result] = await conn.execute(
      `INSERT INTO users (member_code, full_name, email, password_hash, phone, department, role, status, max_borrow_limit, token_version)
       VALUES (?, ?, ?, ?, ?, ?, 'member', 'active', ?, 1)`,
      [memberCode, fullName.trim(), normalizedEmail, passwordHash, phone, department, env.library.maxBorrowLimit]
    );

    const [created] = await conn.execute(
      'SELECT id, member_code, full_name, email, role, status, max_borrow_limit, token_version, phone, department FROM users WHERE id = ?',
      [result.insertId]
    );
    return created[0];
  });

  await recordAudit({
    actorId: user.id,
    action: 'REGISTER',
    entityType: 'user',
    entityId: user.id,
    details: { member_code: user.member_code },
    ipAddress,
  });

  const token = signToken(user);
  return { user, token };
}

async function login({ identifier, password }, ipAddress = null) {
  const cleanId = String(identifier).trim();
  const rows = await query(
    `SELECT id, member_code, full_name, email, password_hash, role, status, max_borrow_limit,
            token_version, failed_login_attempts, locked_until, phone, department
     FROM users
     WHERE email = ? OR member_code = ?
     LIMIT 1`,
    [cleanId.toLowerCase(), cleanId.toUpperCase()]
  );

  if (!rows.length) {
    // Constant-time mitigation against user enumeration
    await bcrypt.compare(String(password || ''), '$2a$10$8K1p/a0dL1LXMIgoEDFrwOfMQ1Q6/L0YQeP8bH8pU7/J1O5H6N3mG');
    throw new AppError('อีเมล/รหัสสมาชิก หรือรหัสผ่านไม่ถูกต้อง', 401);
  }

  const user = rows[0];

  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    const minsLeft = Math.max(1, Math.ceil((new Date(user.locked_until) - new Date()) / 60000));
    throw new AppError(`บัญชีถูกล็อกชั่วคราวเนื่องจากใส่รหัสผ่านผิดเกินกำหนด กรุณารออีก ${minsLeft} นาที`, 423);
  }

  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) {
    const nextAttempts = (Number(user.failed_login_attempts) || 0) + 1;
    const shouldLock = nextAttempts >= MAX_FAILED_ATTEMPTS;

    await query(
      `UPDATE users
       SET failed_login_attempts = ?,
           locked_until = ${shouldLock ? `DATE_ADD(NOW(), INTERVAL ${LOCK_MINUTES} MINUTE)` : 'NULL'}
       WHERE id = ?`,
      [shouldLock ? 0 : nextAttempts, user.id]
    );

    await recordAudit({
      actorId: user.id,
      action: shouldLock ? 'LOGIN_LOCKED' : 'LOGIN_FAILED',
      entityType: 'user',
      entityId: user.id,
      details: { attempts: nextAttempts },
      ipAddress,
    });

    if (shouldLock) {
      throw new AppError(`ใส่รหัสผ่านผิดเกิน ${MAX_FAILED_ATTEMPTS} ครั้ง บัญชีถูกล็อก ${LOCK_MINUTES} นาที`, 423);
    }
    throw new AppError('อีเมล/รหัสสมาชิก หรือรหัสผ่านไม่ถูกต้อง', 401);
  }

  if (user.status === 'suspended') {
    throw new AppError('บัญชีของคุณถูกระงับการใช้งาน กรุณาติดต่อเจ้าหน้าที่ห้องสมุด', 403);
  }

  // Reset failed attempts on successful login
  if (user.failed_login_attempts > 0 || user.locked_until) {
    await query('UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = ?', [user.id]);
  }

  delete user.password_hash;
  delete user.failed_login_attempts;
  delete user.locked_until;
  const token = signToken(user);

  await recordAudit({
    actorId: user.id,
    action: 'LOGIN',
    entityType: 'user',
    entityId: user.id,
    ipAddress,
  });

  return { user, token };
}

async function getProfile(userId) {
  const rows = await query(
    `SELECT id, member_code, full_name, email, phone, department, role, status, max_borrow_limit, created_at
     FROM users WHERE id = ? LIMIT 1`,
    [userId]
  );
  if (!rows.length) throw new AppError('ไม่พบข้อมูลผู้ใช้', 404);
  return rows[0];
}

async function updateProfile(userId, { fullName, phone, department }) {
  await query(
    `UPDATE users SET full_name = ?, phone = ?, department = ? WHERE id = ?`,
    [fullName.trim(), phone || null, department || null, userId]
  );
  return getProfile(userId);
}

async function changePassword(userId, { currentPassword, newPassword }) {
  assertStrongPassword(newPassword);
  const rows = await query('SELECT password_hash FROM users WHERE id = ? LIMIT 1', [userId]);
  if (!rows.length) throw new AppError('ไม่พบผู้ใช้', 404);

  const match = await bcrypt.compare(currentPassword, rows[0].password_hash);
  if (!match) {
    throw new AppError('รหัสผ่านปัจจุบันไม่ถูกต้อง', 400);
  }

  const newHash = await bcrypt.hash(newPassword, 12);
  // Increment token_version to revoke all previously issued JWTs
  await query('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?', [newHash, userId]);
  return { updated: true };
}

module.exports = {
  registerMember,
  login,
  getProfile,
  updateProfile,
  changePassword,
};
