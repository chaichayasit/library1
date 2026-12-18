const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const env = require('../config/env');
const { createDbConnection } = require('../config/database');
const logger = require('../utils/logger');

const DEWEY_CATEGORIES = [
  ['000', 'วิทยาการคอมพิวเตอร์ สารสนเทศ และงานทั่วไป (เบ็ดเตล็ด)', 'วิทยาการคอมพิวเตอร์ ระบบสารสนเทศ สารานุกรม และความรู้ทั่วไป'],
  ['100', 'ปรัชญาและจิตวิทยา', 'ปรัชญา จริยศาสตร์ ตรรกศาสตร์ และจิตวิทยา'],
  ['200', 'ศาสนา', 'พุทธศาสนา ศาสนาเปรียบเทียบ และคำสอนทางศาสนา'],
  ['300', 'สังคมศาสตร์', 'รัฐศาสตร์ เศรษฐศาสตร์ กฎหมาย การศึกษา และบริหารธุรกิจ'],
  ['400', 'ภาษา', 'ภาษาไทย ภาษาอังกฤษ ภาษาศาสตร์ และพจนานุกรม'],
  ['500', 'วิทยาศาสตร์ (และคณิตศาสตร์)', 'คณิตศาสตร์ สถิติ ฟิสิกส์ เคมี และชีววิทยา'],
  ['600', 'เทคโนโลยี (วิทยาศาสตร์ประยุกต์)', 'วิศวกรรมศาสตร์ แพทยศาสตร์ เกษตรศาสตร์ และการจัดการเทคโนโลยี'],
  ['700', 'ศิลปะและนันทนาการ', 'ศิลปกรรม สถาปัตยกรรม ดนตรี กีฬา และการออกแบบ'],
  ['800', 'วรรณกรรม', 'วรรณคดี นวนิยาย เรื่องสั้น และกวีนิพนธ์'],
  ['900', 'ประวัติศาสตร์และภูมิศาสตร์', 'ประวัติศาสตร์ไทยและสากล ภูมิศาสตร์ และชีวประวัติ'],
];

async function initDatabase() {
  const conn = await createDbConnection({ multipleStatements: true });

  try {
    const schemaPath = path.resolve(__dirname, '../../database/schema.sql');
    const seedPath = path.resolve(__dirname, '../../database/seed.sql');

    logger.info('Executing database/schema.sql...');
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    await conn.query(schemaSql);

    logger.info('Executing database/seed.sql...');
    const seedSql = fs.readFileSync(seedPath, 'utf8');
    await conn.query(seedSql);

    // Ensure seeded users have an authentic bcryptjs hash for "Library@2026"
    const defaultHash = await bcrypt.hash('Library@2026', 10);
    await conn.query(`USE \`${env.db.name}\``);
    await conn.execute('UPDATE users SET password_hash = ?', [defaultHash]);

    logger.info('Database initialized successfully! Default password for seeded accounts: Library@2026');
  } finally {
    await conn.end();
  }
}

async function ensureSchemaAndAdmin() {
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@library.local').trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD || 'Admin@Library2026';
  const adminFullName = process.env.ADMIN_FULLNAME || 'ผู้ดูแลระบบห้องสมุด (Admin)';

  const conn = await createDbConnection();

  let needsInit = false;
  try {
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${env.db.name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await conn.query(`USE \`${env.db.name}\``);
    const [tables] = await conn.query("SHOW TABLES LIKE 'users'");
    if (tables.length === 0) {
      needsInit = true;
    }
  } finally {
    await conn.end();
  }

  if (needsInit) {
    logger.info('Initializing schema and seed data...');
    await initDatabase();
  }

  const dbConn = await createDbConnection({ database: env.db.name });

  try {
    const adminHash = await bcrypt.hash(adminPassword, 10);
    const [existing] = await dbConn.execute('SELECT id FROM users WHERE email = ? LIMIT 1', [adminEmail]);

    if (existing.length > 0) {
      await dbConn.execute(
        `UPDATE users SET password_hash = ?, role = 'admin', status = 'active' WHERE id = ?`,
        [adminHash, existing[0].id]
      );
      logger.info(`Admin account verified/updated: ${adminEmail}`);
    } else {
      await dbConn.execute(
        `INSERT INTO users (member_code, full_name, email, password_hash, phone, department, role, status, max_borrow_limit)
         VALUES ('ADM-2026-0001', ?, ?, ?, '081-111-0001', 'ฝ่ายบริหารห้องสมุด', 'admin', 'active', 10)`,
        [adminFullName, adminEmail, adminHash]
      );
      logger.info(`Admin account created: ${adminEmail}`);
    }

    for (const [code, name, desc] of DEWEY_CATEGORIES) {
      await dbConn.execute(
        `INSERT INTO categories (code, name, description)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description)`,
        [code, name, desc]
      );
    }
    logger.info('Dewey Decimal categories (000-900) verified');

    await ensureBannersTableWithConn(dbConn);
  } finally {
    await dbConn.end();
  }
}

async function ensureBannersTableWithConn(dbConn) {
  // Ensure security columns exist on users table (for existing databases)
  const [userCols] = await dbConn.query('SHOW COLUMNS FROM users');
  const existingUserCols = new Set(userCols.map((c) => c.Field));
  const requiredUserColumns = [
    ['token_version', 'INT UNSIGNED NOT NULL DEFAULT 1 AFTER max_borrow_limit'],
    ['failed_login_attempts', 'TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER token_version'],
    ['locked_until', 'DATETIME NULL AFTER failed_login_attempts'],
  ];

  for (const [colName, colDef] of requiredUserColumns) {
    if (!existingUserCols.has(colName)) {
      await dbConn.query(`ALTER TABLE users ADD COLUMN ${colName} ${colDef}`);
      logger.info(`Added security column users.${colName}`);
    }
  }

  await dbConn.execute(`
    CREATE TABLE IF NOT EXISTS banners (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      title VARCHAR(180) NOT NULL,
      subtitle VARCHAR(300) NULL,
      image_url VARCHAR(500) NOT NULL,
      link_url VARCHAR(300) NULL,
      button_text VARCHAR(60) NULL DEFAULT 'ดูเพิ่มเติม',
      display_order INT NOT NULL DEFAULT 1,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_by INT UNSIGNED NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      KEY idx_banners_active_order (is_active, display_order),
      CONSTRAINT fk_banners_creator FOREIGN KEY (created_by) REFERENCES users (id) ON UPDATE CASCADE ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // Migrate missing columns if an older banners table already existed
  const [cols] = await dbConn.query('SHOW COLUMNS FROM banners');
  const existingCols = new Set(cols.map((c) => c.Field));
  const requiredColumns = [
    ['subtitle', 'VARCHAR(300) NULL AFTER title'],
    ['link_url', 'VARCHAR(300) NULL AFTER image_url'],
    ['button_text', "VARCHAR(60) NULL DEFAULT 'ดูเพิ่มเติม' AFTER link_url"],
    ['display_order', 'INT NOT NULL DEFAULT 1 AFTER button_text'],
    ['is_active', 'TINYINT(1) NOT NULL DEFAULT 1 AFTER display_order'],
    ['created_by', 'INT UNSIGNED NULL AFTER is_active'],
  ];

  for (const [colName, colDef] of requiredColumns) {
    if (!existingCols.has(colName)) {
      await dbConn.query(`ALTER TABLE banners ADD COLUMN ${colName} ${colDef}`);
      logger.info(`Added missing column banners.${colName}`);
    }
  }

  const [bannerCount] = await dbConn.execute('SELECT COUNT(*) AS cnt FROM banners');
  if ((bannerCount[0]?.cnt || 0) === 0) {
    await dbConn.execute(`
      INSERT INTO banners (title, subtitle, image_url, link_url, button_text, display_order, is_active, created_by) VALUES
      ('ยินดีต้อนรับสู่ห้องสมุดกลางดิจิทัล', 'สืบค้น จองหนังสือล่วงหน้า และตรวจสอบกำหนดคืนออนไลน์ได้ตลอด 24 ชั่วโมง', '/uploads/banners/banner-1.svg', '/catalog.html', 'ค้นหาหนังสือเลย', 1, 1, 1),
      ('แนะนำหมวดหมู่หนังสือใหม่ตามระบบทศนิยมดิวอี้ (000–900)', 'ครอบคลุมวิทยาการคอมพิวเตอร์ วิทยาศาสตร์ เทคโนโลยี วรรณกรรม และประวัติศาสตร์', '/uploads/banners/banner-2.svg', '/catalog.html?available=1', 'ดูหนังสือพร้อมยืม', 2, 1, 1)
    `);
    logger.info('Default banners seeded');
  }
}

async function ensureBannersTable() {
  const dbConn = await createDbConnection({ database: env.db.name });
  try {
    await ensureBannersTableWithConn(dbConn);
  } finally {
    await dbConn.end();
  }
}

if (require.main === module) {
  const hasEnvFile = fs.existsSync(path.resolve(__dirname, '../../.env'));
  if (!hasEnvFile) {
    logger.warn('ไม่พบไฟล์ .env ในโฟลเดอร์โปรเจกต์ กำลังใช้ค่าเริ่มต้น (DB_PASSWORD ว่าง)');
  }
  ensureSchemaAndAdmin()
    .then(() => process.exit(0))
    .catch((err) => {
      if (err.code === 'ER_ACCESS_DENIED_ERROR') {
        console.error('\n❌ เชื่อมต่อ MySQL ไม่สำเร็จ (Access denied)');
        console.error(`   Target: ${env.db.user}@${env.db.host}:${env.db.port}`);
        console.error('   วิธีแก้:');
        console.error('   1) รันคำสั่ง: copy .env.example .env');
        console.error('   2) เปิดไฟล์ .env แล้วใส่ DB_PASSWORD ของ MySQL ในเครื่อง (พอร์ต 3306)');
        console.error('      หรือหากใช้ MySQL ใน Docker ให้ตั้ง DB_PORT=3307 และ DB_PASSWORD=LibraryRoot@2026\n');
      } else {
        logger.error('Database initialization failed', err);
      }
      process.exit(1);
    });
}

module.exports = { initDatabase, ensureSchemaAndAdmin, ensureBannersTable };
