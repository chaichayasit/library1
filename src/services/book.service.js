const { query, withTransaction } = require('../config/database');
const { AppError } = require('../middlewares/validate.middleware');
const { assertSafeUrl } = require('../middlewares/security.middleware');
const { generateBarcodeSvg, generateQrDataUrl, parseCopyScanCode } = require('../utils/codeGenerator');
const { recordAudit } = require('./audit.service');

async function listCategories() {
  return query(
    `SELECT c.*, COUNT(b.id) AS book_count
     FROM categories c
     LEFT JOIN books b ON b.category_id = c.id
     GROUP BY c.id
     ORDER BY c.code ASC, c.name ASC`
  );
}

async function createCategory({ code, name, description = null }, actorId, ipAddress) {
  const cleanCode = String(code).trim().toUpperCase();
  const cleanName = String(name).trim();
  const result = await query(
    `INSERT INTO categories (code, name, description) VALUES (?, ?, ?)`,
    [cleanCode, cleanName, description ? String(description).trim() : null]
  );

  await recordAudit({
    actorId,
    action: 'CREATE_CATEGORY',
    entityType: 'category',
    entityId: result.insertId,
    details: { code: cleanCode, name: cleanName },
    ipAddress,
  });

  const rows = await query('SELECT * FROM categories WHERE id = ? LIMIT 1', [result.insertId]);
  return rows[0];
}

async function updateCategory(categoryId, { code, name, description = null }, actorId, ipAddress) {
  const existing = await query('SELECT * FROM categories WHERE id = ? LIMIT 1', [categoryId]);
  if (!existing.length) throw new AppError('ไม่พบหมวดหมู่ที่ต้องการแก้ไข', 404);

  const cleanCode = String(code).trim().toUpperCase();
  const cleanName = String(name).trim();
  await query(
    `UPDATE categories SET code = ?, name = ?, description = ? WHERE id = ?`,
    [cleanCode, cleanName, description ? String(description).trim() : null, categoryId]
  );

  await recordAudit({
    actorId,
    action: 'UPDATE_CATEGORY',
    entityType: 'category',
    entityId: categoryId,
    details: { code: cleanCode, name: cleanName },
    ipAddress,
  });

  const rows = await query('SELECT * FROM categories WHERE id = ? LIMIT 1', [categoryId]);
  return rows[0];
}

async function deleteCategory(categoryId, actorId, ipAddress) {
  const used = await query('SELECT COUNT(*) AS cnt FROM books WHERE category_id = ?', [categoryId]);
  if ((used[0]?.cnt || 0) > 0) {
    throw new AppError('ไม่สามารถลบหมวดหมู่ที่มีหนังสือผูกอยู่ได้', 400);
  }
  await query('DELETE FROM categories WHERE id = ?', [categoryId]);
  await recordAudit({
    actorId,
    action: 'DELETE_CATEGORY',
    entityType: 'category',
    entityId: categoryId,
    ipAddress,
  });
  return { deleted: true };
}

async function listAnnouncements(onlyPublished = true) {
  const where = onlyPublished ? 'WHERE is_published = 1' : '';
  return query(
    `SELECT a.*, u.full_name AS author_name
     FROM announcements a
     LEFT JOIN users u ON u.id = a.created_by
     ${where}
     ORDER BY a.published_at DESC
     LIMIT 10`
  );
}

async function listBooks({ search = '', categoryId = '', featured = '', availableOnly = '', page = 1, limit = 12 }) {
  const offset = (Math.max(1, Number(page)) - 1) * Math.min(50, Math.max(1, Number(limit)));
  const pageSize = Math.min(50, Math.max(1, Number(limit)));

  const conditions = [];
  const params = [];

  if (search.trim()) {
    const term = `%${search.trim()}%`;
    conditions.push('(title LIKE ? OR author LIKE ? OR isbn LIKE ? OR shelf_location LIKE ?)');
    params.push(term, term, term, term);
  }
  if (categoryId) {
    conditions.push('category_id = ?');
    params.push(Number(categoryId));
  }
  if (featured === '1' || featured === 'true') {
    conditions.push('is_featured = 1');
  }
  if (availableOnly === '1' || availableOnly === 'true') {
    conditions.push('available_copies > 0');
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const countRows = await query(`SELECT COUNT(*) AS total FROM v_book_catalog ${whereClause}`, params);
  const total = countRows[0]?.total || 0;

  const items = await query(
    `SELECT * FROM v_book_catalog ${whereClause}
     ORDER BY is_featured DESC, created_at DESC
     LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );

  return {
    items,
    pagination: {
      page: Math.max(1, Number(page)),
      limit: pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    },
  };
}

async function getBookById(bookId) {
  const rows = await query('SELECT * FROM v_book_catalog WHERE id = ? LIMIT 1', [bookId]);
  if (!rows.length) {
    throw new AppError('ไม่พบข้อมูลหนังสือที่ต้องการ', 404);
  }

  const copies = await query(
    `SELECT id, book_id, barcode, qr_code_value, condition_status, status, notes, created_at
     FROM book_copies
     WHERE book_id = ?
     ORDER BY barcode ASC`,
    [bookId]
  );

  return {
    ...rows[0],
    copies,
  };
}

async function createBook(payload, actorId, ipAddress) {
  const {
    isbn = null,
    title,
    author,
    publisher = null,
    publishYear = null,
    categoryId,
    shelfLocation = null,
    description = null,
    coverUrl = null,
    isFeatured = false,
    initialCopies = 1,
  } = payload;

  const safeCoverUrl = assertSafeUrl(coverUrl, 'URL รูปปกหนังสือ');

  const createdBook = await withTransaction(async (conn) => {
    const [result] = await conn.execute(
      `INSERT INTO books (isbn, title, author, publisher, publish_year, category_id, shelf_location, description, cover_url, is_featured)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        isbn || null,
        title.trim(),
        author.trim(),
        publisher || null,
        publishYear ? Number(publishYear) : null,
        Number(categoryId),
        shelfLocation || null,
        description || null,
        safeCoverUrl,
        isFeatured ? 1 : 0,
      ]
    );

    const bookId = result.insertId;
    const copyCount = Math.max(0, Math.min(20, Number(initialCopies) || 0));

    for (let i = 1; i <= copyCount; i++) {
      const barcode = `LIB-${String(bookId).padStart(4, '0')}-${String(i).padStart(2, '0')}`;
      const qrVal = `LIBCOPY|${bookId}|${barcode}`;
      await conn.execute(
        `INSERT INTO book_copies (book_id, barcode, qr_code_value, condition_status, status)
         VALUES (?, ?, ?, 'good', 'available')`,
        [bookId, barcode, qrVal]
      );
    }

    return bookId;
  });

  await recordAudit({
    actorId,
    action: 'CREATE_BOOK',
    entityType: 'book',
    entityId: createdBook,
    details: { title, initialCopies },
    ipAddress,
  });

  return getBookById(createdBook);
}

async function updateBook(bookId, payload, actorId, ipAddress) {
  await getBookById(bookId);

  const {
    isbn = null,
    title,
    author,
    publisher = null,
    publishYear = null,
    categoryId,
    shelfLocation = null,
    description = null,
    coverUrl = null,
    isFeatured = false,
  } = payload;

  const safeCoverUrl = assertSafeUrl(coverUrl, 'URL รูปปกหนังสือ');

  await query(
    `UPDATE books
     SET isbn = ?, title = ?, author = ?, publisher = ?, publish_year = ?,
         category_id = ?, shelf_location = ?, description = ?, cover_url = ?, is_featured = ?
     WHERE id = ?`,
    [
      isbn || null,
      title.trim(),
      author.trim(),
      publisher || null,
      publishYear ? Number(publishYear) : null,
      Number(categoryId),
      shelfLocation || null,
      description || null,
      safeCoverUrl,
      isFeatured ? 1 : 0,
      bookId,
    ]
  );

  await recordAudit({
    actorId,
    action: 'UPDATE_BOOK',
    entityType: 'book',
    entityId: bookId,
    details: { title },
    ipAddress,
  });

  return getBookById(bookId);
}

async function deleteBook(bookId, actorId, ipAddress) {
  await getBookById(bookId);

  const activeTx = await query(
    `SELECT bt.id FROM borrow_transactions bt
     JOIN book_copies bc ON bc.id = bt.copy_id
     WHERE bc.book_id = ? AND bt.status IN ('borrowed', 'overdue')
     LIMIT 1`,
    [bookId]
  );

  if (activeTx.length) {
    throw new AppError('ไม่สามารถลบหนังสือที่มีรายการค้างยืมอยู่ได้', 400);
  }

  await query('DELETE FROM books WHERE id = ?', [bookId]);

  await recordAudit({
    actorId,
    action: 'DELETE_BOOK',
    entityType: 'book',
    entityId: bookId,
    ipAddress,
  });

  return { deleted: true };
}

async function addCopy(bookId, { barcode = '', conditionStatus = 'good', notes = null }, actorId, ipAddress) {
  await getBookById(bookId);

  const existingCopies = await query('SELECT COUNT(*) AS cnt FROM book_copies WHERE book_id = ?', [bookId]);
  const nextIndex = (existingCopies[0]?.cnt || 0) + 1;
  const finalBarcode = barcode.trim() || `LIB-${String(bookId).padStart(4, '0')}-${String(nextIndex).padStart(2, '0')}-${Date.now().toString().slice(-3)}`;
  const qrVal = `LIBCOPY|${bookId}|${finalBarcode}`;

  const result = await query(
    `INSERT INTO book_copies (book_id, barcode, qr_code_value, condition_status, status, notes)
     VALUES (?, ?, ?, ?, 'available', ?)`,
    [bookId, finalBarcode, qrVal, conditionStatus, notes]
  );

  await recordAudit({
    actorId,
    action: 'ADD_COPY',
    entityType: 'book_copy',
    entityId: result.insertId,
    details: { bookId, barcode: finalBarcode },
    ipAddress,
  });

  return { id: result.insertId, book_id: bookId, barcode: finalBarcode, qr_code_value: qrVal };
}

async function updateCopyStatus(copyId, { status, conditionStatus, notes }) {
  const rows = await query('SELECT * FROM book_copies WHERE id = ? LIMIT 1', [copyId]);
  if (!rows.length) throw new AppError('ไม่พบข้อมูลเล่มหนังสือ', 404);

  const current = rows[0];
  if (current.status === 'borrowed' && status && status !== 'borrowed') {
    throw new AppError('เล่มนี้กำลังถูกยืมอยู่ กรุณาทำรายการคืนผ่านระบบยืม-คืน', 400);
  }

  await query(
    `UPDATE book_copies
     SET status = ?, condition_status = ?, notes = ?
     WHERE id = ?`,
    [status || current.status, conditionStatus || current.condition_status, notes !== undefined ? notes : current.notes, copyId]
  );

  const updated = await query('SELECT * FROM book_copies WHERE id = ? LIMIT 1', [copyId]);
  return updated[0];
}

async function lookupByScanCode(rawCode) {
  const barcode = parseCopyScanCode(rawCode);
  if (!barcode) {
    throw new AppError('รหัส Barcode หรือ QR Code ไม่ถูกต้อง', 400);
  }

  const rows = await query(
    `SELECT bc.*, b.title, b.author, b.isbn, b.shelf_location, c.name AS category_name
     FROM book_copies bc
     JOIN books b ON b.id = bc.book_id
     JOIN categories c ON c.id = b.category_id
     WHERE bc.barcode = ? OR bc.qr_code_value = ?
     LIMIT 1`,
    [barcode, rawCode.trim()]
  );

  if (!rows.length) {
    throw new AppError(`ไม่พบหนังสือที่มีรหัส "${barcode}" ในระบบ`, 404);
  }

  const copy = rows[0];
  let activeTransaction = null;

  if (copy.status === 'borrowed') {
    const txRows = await query(
      `SELECT bt.*, u.member_code, u.full_name, u.email
       FROM borrow_transactions bt
       JOIN users u ON u.id = bt.user_id
       WHERE bt.copy_id = ? AND bt.status IN ('borrowed', 'overdue')
       ORDER BY bt.id DESC LIMIT 1`,
      [copy.id]
    );
    activeTransaction = txRows[0] || null;
  }

  return {
    copy,
    activeTransaction,
  };
}

async function getCopyCodes(copyId) {
  const rows = await query(
    `SELECT bc.id, bc.barcode, bc.qr_code_value, b.title, b.shelf_location
     FROM book_copies bc
     JOIN books b ON b.id = bc.book_id
     WHERE bc.id = ? LIMIT 1`,
    [copyId]
  );
  if (!rows.length) throw new AppError('ไม่พบข้อมูลเล่มหนังสือ', 404);

  const copy = rows[0];
  const [barcodeSvg, qrDataUrl] = await Promise.all([
    generateBarcodeSvg(copy.barcode),
    generateQrDataUrl(copy.qr_code_value),
  ]);

  return {
    ...copy,
    barcodeSvg,
    qrDataUrl,
  };
}

module.exports = {
  listCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  listAnnouncements,
  listBooks,
  getBookById,
  createBook,
  updateBook,
  deleteBook,
  addCopy,
  updateCopyStatus,
  lookupByScanCode,
  getCopyCodes,
};
