-- =============================================================================
-- Advanced Library Borrow-Return System - MySQL 8.0 Schema
-- Character Set: utf8mb4 (Full Thai & Unicode Support)
-- =============================================================================

CREATE DATABASE IF NOT EXISTS library_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE library_db;

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

-- 1. Users (Members, Staff, Admin)
DROP TABLE IF EXISTS banners;
DROP TABLE IF EXISTS audit_logs;
DROP TABLE IF EXISTS notifications;
DROP TABLE IF EXISTS borrow_transactions;
DROP TABLE IF EXISTS reservations;
DROP TABLE IF EXISTS book_copies;
DROP TABLE IF EXISTS announcements;
DROP TABLE IF EXISTS books;
DROP TABLE IF EXISTS categories;
DROP TABLE IF EXISTS users;

CREATE TABLE users (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  member_code VARCHAR(32) NOT NULL,
  full_name VARCHAR(150) NOT NULL,
  email VARCHAR(150) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  phone VARCHAR(30) NULL,
  department VARCHAR(120) NULL,
  role ENUM('member', 'staff', 'admin') NOT NULL DEFAULT 'member',
  status ENUM('active', 'suspended') NOT NULL DEFAULT 'active',
  max_borrow_limit TINYINT UNSIGNED NOT NULL DEFAULT 5,
  token_version INT UNSIGNED NOT NULL DEFAULT 1,
  failed_login_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  locked_until DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_member_code (member_code),
  UNIQUE KEY uq_users_email (email),
  KEY idx_users_role_status (role, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Categories
CREATE TABLE categories (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code VARCHAR(20) NOT NULL,
  name VARCHAR(120) NOT NULL,
  description VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_categories_code (code),
  UNIQUE KEY uq_categories_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Books (Catalog Master)
CREATE TABLE books (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  isbn VARCHAR(32) NULL,
  title VARCHAR(255) NOT NULL,
  author VARCHAR(180) NOT NULL,
  publisher VARCHAR(150) NULL,
  publish_year SMALLINT UNSIGNED NULL,
  category_id INT UNSIGNED NOT NULL,
  shelf_location VARCHAR(80) NULL,
  description TEXT NULL,
  cover_url VARCHAR(500) NULL,
  is_featured TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_books_isbn (isbn),
  KEY idx_books_title (title),
  KEY idx_books_author (author),
  KEY idx_books_featured (is_featured),
  CONSTRAINT fk_books_category FOREIGN KEY (category_id)
    REFERENCES categories (id) ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Book Copies (Physical Items identified by Barcode & QR Code)
CREATE TABLE book_copies (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  book_id INT UNSIGNED NOT NULL,
  barcode VARCHAR(64) NOT NULL,
  qr_code_value VARCHAR(160) NOT NULL,
  condition_status ENUM('good', 'fair', 'damaged') NOT NULL DEFAULT 'good',
  status ENUM('available', 'borrowed', 'reserved', 'maintenance') NOT NULL DEFAULT 'available',
  notes VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_copies_barcode (barcode),
  UNIQUE KEY uq_copies_qr (qr_code_value),
  KEY idx_copies_book_status (book_id, status),
  CONSTRAINT fk_copies_book FOREIGN KEY (book_id)
    REFERENCES books (id) ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Reservations (Member requests -> Staff approval workflow)
CREATE TABLE reservations (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT UNSIGNED NOT NULL,
  book_id INT UNSIGNED NOT NULL,
  copy_id INT UNSIGNED NULL,
  approved_by INT UNSIGNED NULL,
  request_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approved_at DATETIME NULL,
  expires_at DATETIME NULL,
  status ENUM('pending', 'approved', 'rejected', 'fulfilled', 'cancelled', 'expired') NOT NULL DEFAULT 'pending',
  staff_note VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_res_user_status (user_id, status),
  KEY idx_res_book_status (book_id, status),
  KEY idx_res_expires (status, expires_at),
  CONSTRAINT fk_res_user FOREIGN KEY (user_id) REFERENCES users (id) ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT fk_res_book FOREIGN KEY (book_id) REFERENCES books (id) ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT fk_res_copy FOREIGN KEY (copy_id) REFERENCES book_copies (id) ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT fk_res_staff FOREIGN KEY (approved_by) REFERENCES users (id) ON UPDATE CASCADE ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Borrow & Return Transactions
CREATE TABLE borrow_transactions (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT UNSIGNED NOT NULL,
  copy_id INT UNSIGNED NOT NULL,
  staff_id INT UNSIGNED NULL,
  reservation_id INT UNSIGNED NULL,
  borrow_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  due_date DATETIME NOT NULL,
  return_date DATETIME NULL,
  renew_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
  fine_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  fine_paid TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM('borrowed', 'returned', 'overdue') NOT NULL DEFAULT 'borrowed',
  notes VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_tx_user_status (user_id, status),
  KEY idx_tx_copy_status (copy_id, status),
  KEY idx_tx_due_status (status, due_date),
  KEY idx_tx_borrow_date (borrow_date),
  CONSTRAINT fk_tx_user FOREIGN KEY (user_id) REFERENCES users (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_tx_copy FOREIGN KEY (copy_id) REFERENCES book_copies (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_tx_staff FOREIGN KEY (staff_id) REFERENCES users (id) ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT fk_tx_res FOREIGN KEY (reservation_id) REFERENCES reservations (id) ON UPDATE CASCADE ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Notifications (Due reminders, overdue alerts, reservation status)
CREATE TABLE notifications (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT UNSIGNED NOT NULL,
  type ENUM('due_soon', 'overdue', 'reservation_approved', 'reservation_rejected', 'system') NOT NULL DEFAULT 'system',
  title VARCHAR(180) NOT NULL,
  message TEXT NOT NULL,
  reference_id INT UNSIGNED NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  sent_external TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_notif_user_read (user_id, is_read),
  KEY idx_notif_type_ref (type, reference_id),
  CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users (id) ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Announcements (Library News on Home Page)
CREATE TABLE announcements (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  title VARCHAR(200) NOT NULL,
  content TEXT NOT NULL,
  badge VARCHAR(50) NOT NULL DEFAULT 'ข่าวประชาสัมพันธ์',
  is_published TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT UNSIGNED NULL,
  published_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_ann_published (is_published, published_at),
  CONSTRAINT fk_ann_author FOREIGN KEY (created_by) REFERENCES users (id) ON UPDATE CASCADE ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Audit Logs (Security & Operational Traceability)
CREATE TABLE audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  actor_id INT UNSIGNED NULL,
  action VARCHAR(80) NOT NULL,
  entity_type VARCHAR(60) NOT NULL,
  entity_id VARCHAR(64) NULL,
  details_json JSON NULL,
  ip_address VARCHAR(45) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_audit_actor (actor_id, created_at),
  KEY idx_audit_entity (entity_type, entity_id),
  CONSTRAINT fk_audit_actor FOREIGN KEY (actor_id) REFERENCES users (id) ON UPDATE CASCADE ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Banners (Home Page Promotional & Announcement Slider)
CREATE TABLE banners (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- View: Book summary with real-time copy counts
CREATE OR REPLACE VIEW v_book_catalog AS
SELECT
  b.id,
  b.isbn,
  b.title,
  b.author,
  b.publisher,
  b.publish_year,
  b.category_id,
  c.name AS category_name,
  c.code AS category_code,
  b.shelf_location,
  b.description,
  b.cover_url,
  b.is_featured,
  b.created_at,
  COUNT(bc.id) AS total_copies,
  SUM(CASE WHEN bc.status = 'available' THEN 1 ELSE 0 END) AS available_copies,
  SUM(CASE WHEN bc.status = 'borrowed' THEN 1 ELSE 0 END) AS borrowed_copies,
  SUM(CASE WHEN bc.status = 'reserved' THEN 1 ELSE 0 END) AS reserved_copies
FROM books b
JOIN categories c ON c.id = b.category_id
LEFT JOIN book_copies bc ON bc.book_id = b.id
GROUP BY b.id, c.name, c.code;

SET FOREIGN_KEY_CHECKS = 1;
