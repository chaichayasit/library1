const bcrypt = require('bcryptjs');
const { query, withTransaction } = require('../config/database');
const { AppError } = require('../middlewares/validate.middleware');
const { generateQrDataUrl } = require('../utils/codeGenerator');
const { recordAudit } = require('./audit.service');
const env = require('../config/env');

async function listMembers({ search = '', role = '', status = '', page = 1, limit = 20 }) {
  const pageNum = Math.max(1, Number(page));
  const pageSize = Math.min(100, Math.max(1, Number(limit)));
  const offset = (pageNum - 1) * pageSize;

  const conditions = [];
  const params = [];

  if (search.trim()) {
    const term = `%${search.trim()}%`;
    conditions.push('(u.member_code LIKE ? OR u.full_name LIKE ? OR u.email LIKE ? OR u.department LIKE ?)');
    params.push(term, term, term, term);
  }
  if (role) {
    conditions.push('u.role = ?');
    params.push(role);
  }
  if (status) {
    conditions.push('u.status = ?');
    params.push(status);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRows = await query(`SELECT COUNT(*) AS total FROM users u ${whereClause}`, params);
  const total = countRows[0]?.total || 0;

  const items = await query(
    `SELECT u.id, u.member_code, u.full_name, u.email, u.phone, u.department, u.role, u.status, u.max_borrow_limit, u.created_at,
            (SELECT COUNT(*) FROM borrow_transactions bt WHERE bt.user_id = u.id AND bt.status IN ('borrowed', 'overdue')) AS active_borrows
     FROM users u
     ${whereClause}
     ORDER BY u.created_at DESC
     LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );

  return {
    items,
    pagination: {
      page: pageNum,
      limit: pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    },
  };
}

async function getMemberById(memberId) {
  const rows = await query(
    `SELECT id, member_code, full_name, email, phone, department, role, status, max_borrow_limit, created_at
     FROM users WHERE id = ? LIMIT 1`,
    [memberId]
  );
  if (!rows.length) throw new AppError('ไม่พบข้อมูลสมาชิก', 404);
  return rows[0];
}

async function lookupMemberByCode(code) {
  const clean = String(code || '').trim();
  const rows = await query(
    `SELECT id, member_code, full_name, email, phone, department, role, status, max_borrow_limit
     FROM users WHERE member_code = ? OR email = ? LIMIT 1`,
    [clean.toUpperCase(), clean.toLowerCase()]
  );
  if (!rows.length) throw new AppError(`ไม่พบสมาชิกรหัส "${clean}"`, 404);

  const member = rows[0];
  const activeBorrows = await query(
    `SELECT COUNT(*) AS cnt FROM borrow_transactions WHERE user_id = ? AND status IN ('borrowed', 'overdue')`,
    [member.id]
  );
  return {
    ...member,
    active_borrows: activeBorrows[0]?.cnt || 0,
  };
}

async function createMemberByStaff(payload, actorId, ipAddress) {
  const {
    fullName,
    email,
    password = 'Library@2026',
    phone = null,
    department = null,
    role = 'member',
    maxBorrowLimit = env.library.maxBorrowLimit,
  } = payload;

  const cleanEmail = String(email).trim().toLowerCase();
  const passwordHash = await bcrypt.hash(password, 10);

  const created = await withTransaction(async (conn) => {
    const [existing] = await conn.execute('SELECT id FROM users WHERE email = ? LIMIT 1', [cleanEmail]);
    if (existing.length) throw new AppError('อีเมลนี้มีอยู่ในระบบแล้ว', 409);

    const prefix = role === 'admin' ? 'ADM' : role === 'staff' ? 'STF' : 'MEM';
    const year = new Date().getFullYear();
    const [cntRows] = await conn.execute('SELECT COUNT(*) AS cnt FROM users WHERE member_code LIKE ?', [`${prefix}-${year}-%`]);
    const memberCode = `${prefix}-${year}-${String((cntRows[0]?.cnt || 0) + 1).padStart(4, '0')}`;

    const [res] = await conn.execute(
      `INSERT INTO users (member_code, full_name, email, password_hash, phone, department, role, status, max_borrow_limit)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      [memberCode, fullName.trim(), cleanEmail, passwordHash, phone, department, role, Number(maxBorrowLimit)]
    );
    return res.insertId;
  });

  await recordAudit({
    actorId,
    action: 'CREATE_MEMBER',
    entityType: 'user',
    entityId: created,
    details: { email: cleanEmail, role },
    ipAddress,
  });

  return getMemberById(created);
}

async function updateMember(memberId, payload, actorId, ipAddress) {
  const current = await getMemberById(memberId);
  const {
    fullName = current.full_name,
    phone = current.phone,
    department = current.department,
    role = current.role,
    status = current.status,
    maxBorrowLimit = current.max_borrow_limit,
  } = payload;

  const revokeToken = status === 'suspended' || role !== current.role;

  await query(
    `UPDATE users
     SET full_name = ?, phone = ?, department = ?, role = ?, status = ?, max_borrow_limit = ?
         ${revokeToken ? ', token_version = token_version + 1' : ''}
     WHERE id = ?`,
    [fullName.trim(), phone || null, department || null, role, status, Number(maxBorrowLimit), memberId]
  );

  await recordAudit({
    actorId,
    action: 'UPDATE_MEMBER',
    entityType: 'user',
    entityId: memberId,
    details: { status, role, maxBorrowLimit },
    ipAddress,
  });

  return getMemberById(memberId);
}

async function getMemberQrCard(userId) {
  const user = await getMemberById(userId);
  const qrDataUrl = await generateQrDataUrl(user.member_code, 220);
  return {
    ...user,
    qrDataUrl,
  };
}

module.exports = {
  listMembers,
  getMemberById,
  lookupMemberByCode,
  createMemberByStaff,
  updateMember,
  getMemberQrCard,
};
