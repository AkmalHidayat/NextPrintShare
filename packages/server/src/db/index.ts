import path from 'node:path';
import fs from 'node:fs';
import bcrypt from 'bcryptjs';
import { HostSettings } from '@nextprintshare/common';
import { openSqliteDatabase, SqliteDatabase } from './sqlite-adapter.js';

let dbInstance: SqliteDatabase | null = null;
let currentDataDir: string | null = null;

export const DEFAULT_HOST_SETTINGS: HostSettings = {
  printRetentionMinutes: 15,
  scanRetentionMinutes: 60,
  requireGuestApproval: false,
  schedule: {
    enabled: false,
    days: [1, 2, 3, 4, 5],
    startTime: '08:00',
    endTime: '17:00'
  },
  tunnel: {
    provider: 'cloudflare_quick',
    autoStart: false,
    allowGuestOnline: false,
    bridgeHostId: 'default'
  }
};

export function getDataDir(customPath?: string): string {
  if (customPath && customPath !== ':memory:') {
    const dir = path.dirname(path.resolve(customPath));
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }
  if (currentDataDir) {
    return currentDataDir;
  }
  const envDir = process.env.NEXTPRINTSHARE_DATA_DIR;
  const resolved = envDir ? path.resolve(envDir) : path.resolve(process.cwd(), 'data');
  if (!fs.existsSync(resolved)) {
    fs.mkdirSync(resolved, { recursive: true });
  }
  return resolved;
}

function getColumnNames(db: SqliteDatabase, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  return new Set(rows.map(r => r.name));
}

function migratePrintJobsIfNeeded(db: SqliteDatabase): void {
  const master = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='print_jobs'")
    .get() as { sql?: string } | undefined;

  if (!master || !master.sql) {
    return;
  }

  // Upgrade old CHECK constraint that lacks 'pending_approval'
  if (!master.sql.includes('pending_approval')) {
    const existingCols = getColumnNames(db, 'print_jobs');
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN TRANSACTION;');
    try {
      db.exec(`
        CREATE TABLE print_jobs_v2 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          printer_id TEXT NOT NULL,
          file_name TEXT NOT NULL,
          file_path TEXT NOT NULL,
          file_size INTEGER NOT NULL,
          pages_count INTEGER NOT NULL DEFAULT 1,
          copies INTEGER NOT NULL DEFAULT 1,
          color_mode TEXT DEFAULT 'color',
          duplex TEXT DEFAULT 'simplex',
          paper_size TEXT DEFAULT 'A4',
          orientation TEXT DEFAULT 'portrait',
          page_range TEXT,
          scale INTEGER DEFAULT 100,
          priority TEXT NOT NULL DEFAULT 'normal',
          status TEXT CHECK(status IN ('queued', 'processing', 'completed', 'failed', 'cancelled', 'held_for_pin', 'pending_approval')) DEFAULT 'queued',
          pin_code TEXT,
          approved_by TEXT,
          error_message TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          finished_at DATETIME,
          FOREIGN KEY(user_id) REFERENCES users(id),
          FOREIGN KEY(printer_id) REFERENCES printers(id)
        );
      `);

      const selectExpr = (col: string, fallback: string) =>
        existingCols.has(col) ? col : `${fallback} AS ${col}`;

      db.exec(`
        INSERT INTO print_jobs_v2 (
          id, user_id, printer_id, file_name, file_path, file_size,
          pages_count, copies, color_mode, duplex, paper_size,
          orientation, page_range, scale, priority,
          status, pin_code, approved_by, error_message, created_at, finished_at
        )
        SELECT
          id, user_id, printer_id, file_name, file_path, file_size,
          pages_count, copies, color_mode, duplex, paper_size,
          ${selectExpr('orientation', "'portrait'")},
          ${selectExpr('page_range', 'NULL')},
          ${selectExpr('scale', '100')},
          ${selectExpr('priority', "'normal'")},
          status, pin_code,
          ${selectExpr('approved_by', 'NULL')},
          error_message, created_at, finished_at
        FROM print_jobs;
      `);

      db.exec('DROP TABLE print_jobs;');
      db.exec('ALTER TABLE print_jobs_v2 RENAME TO print_jobs;');
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
    return;
  }

  // Incremental columns if print_jobs already has pending_approval
  const cols = getColumnNames(db, 'print_jobs');
  if (!cols.has('priority')) {
    db.exec("ALTER TABLE print_jobs ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal';");
  }
  if (!cols.has('orientation')) {
    db.exec("ALTER TABLE print_jobs ADD COLUMN orientation TEXT DEFAULT 'portrait';");
  }
  if (!cols.has('page_range')) {
    db.exec('ALTER TABLE print_jobs ADD COLUMN page_range TEXT;');
  }
  if (!cols.has('scale')) {
    db.exec('ALTER TABLE print_jobs ADD COLUMN scale INTEGER DEFAULT 100;');
  }
  if (!cols.has('approved_by')) {
    db.exec('ALTER TABLE print_jobs ADD COLUMN approved_by TEXT;');
  }
}

export function initDatabase(customPath?: string, forceDriver?: 'native' | 'wasm'): SqliteDatabase {
  if (dbInstance) {
    return dbInstance;
  }

  let dbPath = customPath;
  if (!dbPath) {
    const dataDir = getDataDir();
    currentDataDir = dataDir;
    dbPath = path.join(dataDir, 'nextprintshare.db');
  } else if (dbPath !== ':memory:') {
    currentDataDir = getDataDir(dbPath);
  }

  const db = openSqliteDatabase(dbPath, forceDriver);

  if (db.driver === 'native' && dbPath !== ':memory:') {
    try {
      db.exec('PRAGMA journal_mode = WAL;');
    } catch {
      // Fallback safely if filesystem doesn't support WAL
    }
  }
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT CHECK(role IN ('admin', 'user', 'guest')) NOT NULL DEFAULT 'user',
      is_active INTEGER NOT NULL DEFAULT 1,
      can_scan INTEGER NOT NULL DEFAULT 1,
      must_change_password INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS quotas (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      period_type TEXT CHECK(period_type IN ('daily', 'monthly', 'unlimited')) NOT NULL DEFAULT 'monthly',
      max_pages INTEGER NOT NULL DEFAULT 50,
      used_pages INTEGER NOT NULL DEFAULT 0,
      last_reset_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS printers (
      id TEXT PRIMARY KEY,
      system_name TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      is_default INTEGER NOT NULL DEFAULT 0,
      capabilities_json TEXT,
      status TEXT DEFAULT 'idle',
      last_seen DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS user_printer_permissions (
      user_id TEXT NOT NULL,
      printer_id TEXT NOT NULL,
      can_print INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (user_id, printer_id),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY(printer_id) REFERENCES printers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS scanners (
      id TEXT PRIMARY KEY,
      system_name TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      capabilities_json TEXT,
      status TEXT DEFAULT 'idle',
      last_seen DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS print_jobs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      printer_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      pages_count INTEGER NOT NULL DEFAULT 1,
      copies INTEGER NOT NULL DEFAULT 1,
      color_mode TEXT DEFAULT 'color',
      duplex TEXT DEFAULT 'simplex',
      paper_size TEXT DEFAULT 'A4',
      orientation TEXT DEFAULT 'portrait',
      page_range TEXT,
      scale INTEGER DEFAULT 100,
      priority TEXT NOT NULL DEFAULT 'normal',
      status TEXT CHECK(status IN ('queued', 'processing', 'completed', 'failed', 'cancelled', 'held_for_pin', 'pending_approval')) DEFAULT 'queued',
      pin_code TEXT,
      approved_by TEXT,
      error_message TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      finished_at DATETIME,
      FOREIGN KEY(user_id) REFERENCES users(id),
      FOREIGN KEY(printer_id) REFERENCES printers(id)
    );

    CREATE TABLE IF NOT EXISTS scan_jobs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      scanner_id TEXT NOT NULL,
      resolution_dpi INTEGER NOT NULL DEFAULT 300,
      color_mode TEXT NOT NULL DEFAULT 'color',
      output_format TEXT CHECK(output_format IN ('pdf', 'jpg', 'png')) DEFAULT 'pdf',
      file_path TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      status TEXT CHECK(status IN ('processing', 'completed', 'failed', 'cancelled')) DEFAULT 'processing',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      finished_at DATETIME,
      FOREIGN KEY(user_id) REFERENCES users(id),
      FOREIGN KEY(scanner_id) REFERENCES scanners(id)
    );

    CREATE TABLE IF NOT EXISTS pairing_codes (
      code TEXT PRIMARY KEY,
      token TEXT UNIQUE NOT NULL,
      expires_at DATETIME NOT NULL,
      created_by TEXT NOT NULL,
      is_used INTEGER NOT NULL DEFAULT 0,
      paired_device_name TEXT
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT,
      action TEXT NOT NULL,
      details_json TEXT,
      ip_address TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS user_presets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      options_json TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  // Migrate existing tables cleanly if database came from v1
  const userCols = getColumnNames(db, 'users');
  if (!userCols.has('can_scan')) {
    db.exec('ALTER TABLE users ADD COLUMN can_scan INTEGER NOT NULL DEFAULT 1;');
  }
  if (!userCols.has('must_change_password')) {
    db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;');
  }
  if (!userCols.has('token_version')) {
    db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;');
  }

  migratePrintJobsIfNeeded(db);

  // Ensure secondary indexes for fast queries as history grows
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_print_jobs_user_created ON print_jobs(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_print_jobs_status ON print_jobs(status);
    CREATE INDEX IF NOT EXISTS idx_scan_jobs_user_created ON scan_jobs(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_quotas_user ON quotas(user_id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_pairing_codes_expires ON pairing_codes(expires_at);
  `);

  // Seed default users if empty
  const countRow = db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number } | undefined;
  if (!countRow || countRow.count === 0) {
    const adminHash = bcrypt.hashSync('admin', 10);
    const adminId = 'admin-user-001';
    db.prepare(`
      INSERT INTO users (id, username, password_hash, display_name, role, is_active, can_scan, must_change_password)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(adminId, 'admin', adminHash, 'Administrator', 'admin', 1, 1, 1);

    db.prepare(`
      INSERT INTO quotas (id, user_id, period_type, max_pages, used_pages)
      VALUES (?, ?, ?, ?, ?)
    `).run('quota-admin-001', adminId, 'unlimited', 999999, 0);

    const userHash = bcrypt.hashSync('user123', 10);
    const userId = 'user-demo-002';
    db.prepare(`
      INSERT INTO users (id, username, password_hash, display_name, role, is_active, can_scan, must_change_password)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(userId, 'user', userHash, 'Karyawan Demo', 'user', 1, 1, 0);

    db.prepare(`
      INSERT INTO quotas (id, user_id, period_type, max_pages, used_pages)
      VALUES (?, ?, ?, ?, ?)
    `).run('quota-user-002', userId, 'monthly', 100, 0);
  }

  dbInstance = db;
  return db;
}

export function getDatabase(): SqliteDatabase {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

export function getSetting<T>(key: string, fallback: T): T {
  const db = getDatabase();
  const row = db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get(key) as { value_json: string } | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return fallback;
  }
}

export function setSetting<T>(key: string, value: T): void {
  const db = getDatabase();
  db.prepare(`
    INSERT INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = CURRENT_TIMESTAMP
  `).run(key, JSON.stringify(value));
}

export function getHostSettings(): HostSettings {
  const stored = getSetting<Partial<HostSettings>>('host_settings', {});
  return {
    printRetentionMinutes: stored.printRetentionMinutes ?? DEFAULT_HOST_SETTINGS.printRetentionMinutes,
    scanRetentionMinutes: stored.scanRetentionMinutes ?? DEFAULT_HOST_SETTINGS.scanRetentionMinutes,
    requireGuestApproval: stored.requireGuestApproval ?? DEFAULT_HOST_SETTINGS.requireGuestApproval,
    schedule: {
      ...DEFAULT_HOST_SETTINGS.schedule,
      ...(stored.schedule || {})
    },
    tunnel: {
      ...DEFAULT_HOST_SETTINGS.tunnel,
      ...(stored.tunnel || {})
    }
  };
}

export function saveHostSettings(partial: Partial<HostSettings>): HostSettings {
  const current = getHostSettings();
  const merged: HostSettings = {
    printRetentionMinutes: partial.printRetentionMinutes ?? current.printRetentionMinutes,
    scanRetentionMinutes: partial.scanRetentionMinutes ?? current.scanRetentionMinutes,
    requireGuestApproval: partial.requireGuestApproval ?? current.requireGuestApproval,
    schedule: {
      ...current.schedule,
      ...(partial.schedule || {})
    },
    tunnel: {
      ...current.tunnel,
      ...(partial.tunnel || {})
    }
  };
  setSetting('host_settings', merged);
  return merged;
}

export function closeDatabase(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
    currentDataDir = null;
  }
}

export function parseSqliteTimestampMs(ts?: string | null): number {
  if (!ts) return Number.NaN;
  const trimmed = String(ts).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    return Date.parse(`${trimmed.replace(' ', 'T')}Z`);
  }
  return Date.parse(trimmed);
}

function toLocalDateParts(ms: number): { day: string; month: string } {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return { day: `${y}-${m}-${day}`, month: `${y}-${m}` };
}

export function ensureFreshQuota(userId: string): any {
  const db = getDatabase();
  const quota = db.prepare('SELECT * FROM quotas WHERE user_id = ?').get(userId) as any;
  if (!quota || quota.period_type === 'unlimited') {
    return quota;
  }

  const lastMs = parseSqliteTimestampMs(quota.last_reset_at);
  if (Number.isNaN(lastMs)) {
    return quota;
  }

  const nowParts = toLocalDateParts(Date.now());
  const lastParts = toLocalDateParts(lastMs);
  const needsReset =
    (quota.period_type === 'daily' && lastParts.day !== nowParts.day) ||
    (quota.period_type === 'monthly' && lastParts.month !== nowParts.month);

  if (needsReset) {
    db.prepare('UPDATE quotas SET used_pages = 0, last_reset_at = CURRENT_TIMESTAMP WHERE user_id = ?').run(userId);
    return db.prepare('SELECT * FROM quotas WHERE user_id = ?').get(userId);
  }

  return quota;
}

export function reserveQuotaPages(userId: string, pages: number): { ok: boolean; quota: any } {
  const safePages = Math.max(0, Math.floor(pages));
  const quota = ensureFreshQuota(userId);
  if (!quota || quota.period_type === 'unlimited' || safePages === 0) {
    return { ok: true, quota };
  }

  const db = getDatabase();
  const res = db
    .prepare(
      `UPDATE quotas
       SET used_pages = used_pages + ?
       WHERE user_id = ? AND (period_type = 'unlimited' OR used_pages + ? <= max_pages)`
    )
    .run(safePages, userId, safePages);

  const changes = typeof res?.changes === 'number' ? res.changes : 0;
  const latest = db.prepare('SELECT * FROM quotas WHERE user_id = ?').get(userId);
  return { ok: changes > 0, quota: latest || quota };
}

export function refundQuotaPages(userId: string, pages: number): void {
  const safePages = Math.max(0, Math.floor(pages));
  if (safePages === 0) return;
  try {
    const db = getDatabase();
    db.prepare(
      `UPDATE quotas
       SET used_pages = CASE WHEN used_pages >= ? THEN used_pages - ? ELSE 0 END
       WHERE user_id = ? AND period_type != 'unlimited'`
    ).run(safePages, safePages, userId);
  } catch {
    // Best-effort refund
  }
}

export function resetStaleProcessingJobs(): number {
  try {
    const db = getDatabase();
    const res = db
      .prepare(
        `UPDATE print_jobs
         SET status = 'failed',
             error_message = COALESCE(error_message, 'Server berhenti saat pencetakan berlangsung'),
             finished_at = CURRENT_TIMESTAMP
         WHERE status = 'processing'`
      )
      .run();
    return typeof res?.changes === 'number' ? res.changes : 0;
  } catch {
    return 0;
  }
}

let cachedServerVersion: string | null = null;

export function resolveServerVersion(): string {
  if (cachedServerVersion) return cachedServerVersion;
  const candidates = [
    path.resolve(__dirname, '../../package.json'),
    path.resolve(process.cwd(), 'packages/server/package.json'),
    path.resolve(process.cwd(), 'package.json')
  ];
  for (const cand of candidates) {
    try {
      if (fs.existsSync(cand)) {
        const pkg = JSON.parse(fs.readFileSync(cand, 'utf8'));
        if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
          const ver = pkg.version.trim();
          cachedServerVersion = ver;
          return ver;
        }
      }
    } catch {}
  }
  cachedServerVersion = process.env.npm_package_version || '2.1.0';
  return cachedServerVersion;
}
