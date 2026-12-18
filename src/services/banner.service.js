const { query } = require('../config/database');
const { AppError } = require('../middlewares/validate.middleware');
const { assertSafeUrl } = require('../middlewares/security.middleware');
const { recordAudit } = require('./audit.service');

async function listActiveBanners() {
  return query(
    `SELECT id, title, subtitle, image_url, link_url, button_text, display_order
     FROM banners
     WHERE is_active = 1
     ORDER BY display_order ASC, id DESC`
  );
}

async function listAllBanners() {
  return query(
    `SELECT b.*, u.full_name AS creator_name
     FROM banners b
     LEFT JOIN users u ON u.id = b.created_by
     ORDER BY b.display_order ASC, b.id DESC`
  );
}

async function createBanner(payload, actorId, ipAddress) {
  const {
    title,
    subtitle = null,
    imageUrl,
    linkUrl = null,
    buttonText = 'ดูเพิ่มเติม',
    displayOrder = 1,
    isActive = true,
  } = payload;

  const safeImageUrl = assertSafeUrl(imageUrl, 'URL รูปภาพ Banner');
  const safeLinkUrl = assertSafeUrl(linkUrl, 'ลิงก์ปลายทาง');

  const result = await query(
    `INSERT INTO banners (title, subtitle, image_url, link_url, button_text, display_order, is_active, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      title.trim(),
      subtitle ? subtitle.trim() : null,
      safeImageUrl,
      safeLinkUrl,
      buttonText ? buttonText.trim() : 'ดูเพิ่มเติม',
      Number(displayOrder) || 1,
      isActive ? 1 : 0,
      actorId,
    ]
  );

  await recordAudit({
    actorId,
    action: 'CREATE_BANNER',
    entityType: 'banner',
    entityId: result.insertId,
    details: { title },
    ipAddress,
  });

  const rows = await query('SELECT * FROM banners WHERE id = ? LIMIT 1', [result.insertId]);
  return rows[0];
}

async function updateBanner(bannerId, payload, actorId, ipAddress) {
  const existing = await query('SELECT * FROM banners WHERE id = ? LIMIT 1', [bannerId]);
  if (!existing.length) throw new AppError('ไม่พบแบนเนอร์ที่ต้องการแก้ไข', 404);

  const cur = existing[0];
  const {
    title = cur.title,
    subtitle = cur.subtitle,
    imageUrl = cur.image_url,
    linkUrl = cur.link_url,
    buttonText = cur.button_text,
    displayOrder = cur.display_order,
    isActive = cur.is_active,
  } = payload;

  const safeImageUrl = assertSafeUrl(imageUrl, 'URL รูปภาพ Banner');
  const safeLinkUrl = assertSafeUrl(linkUrl, 'ลิงก์ปลายทาง');

  await query(
    `UPDATE banners
     SET title = ?, subtitle = ?, image_url = ?, link_url = ?, button_text = ?, display_order = ?, is_active = ?
     WHERE id = ?`,
    [
      String(title).trim(),
      subtitle ? String(subtitle).trim() : null,
      safeImageUrl,
      safeLinkUrl,
      buttonText ? String(buttonText).trim() : 'ดูเพิ่มเติม',
      Number(displayOrder) || 1,
      isActive ? 1 : 0,
      bannerId,
    ]
  );

  await recordAudit({
    actorId,
    action: 'UPDATE_BANNER',
    entityType: 'banner',
    entityId: bannerId,
    details: { title, isActive },
    ipAddress,
  });

  const rows = await query('SELECT * FROM banners WHERE id = ? LIMIT 1', [bannerId]);
  return rows[0];
}

async function deleteBanner(bannerId, actorId, ipAddress) {
  const existing = await query('SELECT id FROM banners WHERE id = ? LIMIT 1', [bannerId]);
  if (!existing.length) throw new AppError('ไม่พบแบนเนอร์ที่ต้องการลบ', 404);

  await query('DELETE FROM banners WHERE id = ?', [bannerId]);
  await recordAudit({
    actorId,
    action: 'DELETE_BANNER',
    entityType: 'banner',
    entityId: bannerId,
    ipAddress,
  });
  return { deleted: true };
}

module.exports = {
  listActiveBanners,
  listAllBanners,
  createBanner,
  updateBanner,
  deleteBanner,
};
