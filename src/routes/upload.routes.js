const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const router = require('express').Router();
const { authenticate, authorize } = require('../middlewares/auth.middleware');
const { AppError } = require('../middlewares/validate.middleware');

const MIME_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const ALLOWED_FOLDERS = new Set(['books', 'banners']);

/**
 * Verify genuine binary file signatures (Magic Bytes) to prevent spoofed MIME uploads.
 */
function matchesImageSignature(buffer, ext) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  if (ext === 'jpg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (ext === 'png') {
    return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  }
  if (ext === 'gif') {
    const header = buffer.subarray(0, 6).toString('ascii');
    return header === 'GIF87a' || header === 'GIF89a';
  }
  if (ext === 'webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

router.post('/', authenticate, authorize('staff', 'admin'), (req, res, next) => {
  try {
    const folder = ALLOWED_FOLDERS.has(req.body?.folder) ? req.body.folder : 'books';
    const dataUrl = String(req.body?.dataUrl || '');

    const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      throw new AppError('รูปแบบไฟล์รูปภาพไม่ถูกต้อง (รองรับ JPG, PNG, WebP, GIF)', 400);
    }

    const mime = match[1].toLowerCase();
    const ext = MIME_EXT[mime];
    if (!ext) {
      throw new AppError('รองรับเฉพาะไฟล์รูปภาพ JPG, PNG, WebP หรือ GIF เท่านั้น', 400);
    }

    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > 4 * 1024 * 1024) {
      throw new AppError('ขนาดไฟล์รูปภาพต้องไม่เกิน 4 MB', 400);
    }

    if (!matchesImageSignature(buffer, ext)) {
      throw new AppError('เนื้อหาไฟล์ไม่ตรงกับประเภทรูปภาพที่ระบุ (ตรวจพบไฟล์ปลอมแปลง)', 400);
    }

    const uploadDir = path.resolve(__dirname, `../../public/uploads/${folder}`);
    fs.mkdirSync(uploadDir, { recursive: true });

    const filename = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${ext}`;
    fs.writeFileSync(path.join(uploadDir, filename), buffer);

    res.status(201).json({
      success: true,
      message: 'อัปโหลดรูปภาพสำเร็จ',
      data: { url: `/uploads/${folder}/${filename}` },
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
