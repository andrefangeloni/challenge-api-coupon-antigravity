import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export function createDatabase(dbPath: string): Database.Database {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new Database(dbPath);

  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS coupons (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK (type IN ('percentage', 'fixed')),
      value REAL NOT NULL CHECK (value > 0),
      expires_at TEXT,
      max_uses INTEGER CHECK (max_uses IS NULL OR max_uses > 0),
      max_uses_per_user INTEGER CHECK (max_uses_per_user IS NULL OR max_uses_per_user > 0),
      used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS redemptions (
      id TEXT PRIMARY KEY,
      coupon_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      order_id TEXT,
      order_total_cents INTEGER NOT NULL CHECK (order_total_cents >= 0),
      discount_cents INTEGER NOT NULL CHECK (discount_cents >= 0),
      final_total_cents INTEGER NOT NULL CHECK (final_total_cents >= 0),
      created_at TEXT NOT NULL,
      FOREIGN KEY (coupon_id) REFERENCES coupons(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_coupons_code ON coupons(code);
    CREATE INDEX IF NOT EXISTS idx_redemptions_coupon_user ON redemptions(coupon_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_redemptions_order_id ON redemptions(order_id);
  `);

  return db;
}
