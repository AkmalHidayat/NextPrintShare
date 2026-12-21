import { FastifyInstance } from 'fastify';
import bcrypt from 'bcryptjs';
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { ensureFreshQuota, getDatabase } from '../db/index.js';
import { logAudit } from '../services/audit.js';

function safeUnlinkInDirs(filePath: string | null | undefined, allowedDirs: string[]): void {
  if (!filePath) return;
  const resolved = path.resolve(filePath);
  const allowed = allowedDirs.some(dir => {
    const rel = path.relative(path.resolve(dir), resolved);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  });
  if (allowed && fs.existsSync(resolved)) {
    try {
      fs.unlinkSync(resolved);
    } catch {}
  }
}

export function registerUserRoutes(app: FastifyInstance, uploadDir?: string, scansDir?: string) {
  app.get('/api/v1/users', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh mengakses daftar pengguna' });
    }

    const db = getDatabase();
    const users = db
      .prepare(`
        SELECT u.id, u.username, u.display_name, u.role, u.is_active, u.can_scan, u.must_change_password, u.created_at,
               q.period_type, q.max_pages, q.used_pages
        FROM users u
        LEFT JOIN quotas q ON u.id = q.user_id
        ORDER BY u.created_at ASC
      `)
      .all() as any[];

    for (const u of users) {
      const fresh = ensureFreshQuota(u.id);
      if (fresh) {
        u.period_type = fresh.period_type;
        u.max_pages = fresh.max_pages;
        u.used_pages = fresh.used_pages;
      }
    }

    const perms = db.prepare('SELECT user_id, printer_id, can_print FROM user_printer_permissions').all() as Array<{
      user_id: string;
      printer_id: string;
      can_print: number;
    }>;

    const permByUser = new Map<string, Record<string, boolean>>();
    for (const p of perms) {
      const map = permByUser.get(p.user_id) || {};
      map[p.printer_id] = p.can_print === 1;
      permByUser.set(p.user_id, map);
    }

    return {
      success: true,
      users: users.map(u => ({
        ...u,
        canScan: u.can_scan !== 0,
        printerPermissions: permByUser.get(u.id) || {}
      }))
    };
  });

  app.post('/api/v1/users', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh menambah pengguna' });
    }

    const { username, password, displayName, role, maxPages, periodType, canScan, printerPermissions } = (req.body as any) || {};
    if (!username || !password || !displayName) {
      return reply.status(400).send({ success: false, message: 'Username, password, dan nama tampilan wajib diisi' });
    }

    const db = getDatabase();
    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existing) {
      return reply.status(400).send({ success: false, message: `Username '${username}' sudah digunakan` });
    }

    const userId = `user-${Date.now()}-${uuidv4().slice(0, 6)}`;
    const hash = await bcrypt.hash(String(password), 10);
    const userRole = ['admin', 'user', 'guest'].includes(role) ? role : 'user';
    const allowScan = canScan === false ? 0 : 1;
    const validPeriod = ['daily', 'monthly', 'unlimited'].includes(periodType) ? periodType : 'monthly';
    const validMaxPages = typeof maxPages === 'number' && Number.isFinite(maxPages) ? Math.max(0, Math.floor(maxPages)) : 50;

    db.prepare(`
      INSERT INTO users (id, username, password_hash, display_name, role, is_active, can_scan)
      VALUES (?, ?, ?, ?, ?, 1, ?)
    `).run(userId, username, hash, displayName, userRole, allowScan);

    db.prepare(`
      INSERT INTO quotas (id, user_id, period_type, max_pages, used_pages)
      VALUES (?, ?, ?, ?, ?)
    `).run(`quota-${userId}`, userId, validPeriod, validMaxPages, 0);

    if (printerPermissions && typeof printerPermissions === 'object') {
      const stmt = db.prepare(`
        INSERT INTO user_printer_permissions (user_id, printer_id, can_print)
        VALUES (?, ?, ?)
        ON CONFLICT(user_id, printer_id) DO UPDATE SET can_print = excluded.can_print
      `);
      for (const [printerId, allowed] of Object.entries(printerPermissions)) {
        stmt.run(userId, printerId, allowed ? 1 : 0);
      }
    }

    logAudit({ userId: req.user.id, action: 'user.create', details: { targetUserId: userId, username, role: userRole }, ipAddress: req.ip });

    return { success: true, message: `Pengguna '${displayName}' berhasil dibuat`, userId };
  });

  app.put('/api/v1/users/:id', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh mengubah pengguna.' });
    }

    const { id } = req.params;
    const { displayName, role, isActive, canScan, password, periodType, maxPages } = (req.body as any) || {};
    const db = getDatabase();

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as any;
    if (!user) {
      return reply.status(404).send({ success: false, message: 'Pengguna tidak ditemukan.' });
    }

    const nextRole = ['admin', 'user', 'guest'].includes(role) ? role : user.role;
    const nextActive = typeof isActive === 'boolean' ? (isActive ? 1 : 0) : user.is_active;
    const nextScan = typeof canScan === 'boolean' ? (canScan ? 1 : 0) : user.can_scan;
    const passwordChanged = Boolean(password && String(password).length >= 6);
    const nextHash = passwordChanged ? await bcrypt.hash(String(password), 10) : user.password_hash;
    const shouldRevokeTokens = nextActive === 0 || nextRole !== user.role || passwordChanged;
    const nextTokenVersion = (user.token_version || 0) + (shouldRevokeTokens ? 1 : 0);

    db.prepare(`
      UPDATE users
      SET display_name = ?, role = ?, is_active = ?, can_scan = ?, password_hash = ?, token_version = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(displayName || user.display_name, nextRole, nextActive, nextScan, nextHash, nextTokenVersion, id);

    if (periodType || typeof maxPages === 'number') {
      const q = db.prepare('SELECT * FROM quotas WHERE user_id = ?').get(id) as any;
      if (q) {
        const nextPeriod = ['daily', 'monthly', 'unlimited'].includes(periodType) ? periodType : q.period_type;
        const nextMax =
          typeof maxPages === 'number' && Number.isFinite(maxPages) ? Math.max(0, Math.floor(maxPages)) : q.max_pages;
        db.prepare('UPDATE quotas SET period_type = ?, max_pages = ? WHERE user_id = ?').run(
          nextPeriod,
          nextMax,
          id
        );
      }
    }

    logAudit({ userId: req.user.id, action: 'user.update', details: { targetUserId: id, role: nextRole, isActive: nextActive === 1 }, ipAddress: req.ip });

    return { success: true, message: 'Data pengguna berhasil diperbarui.' };
  });

  app.delete('/api/v1/users/:id', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh menghapus pengguna.' });
    }

    const { id } = req.params;
    if (id === req.user.id) {
      return reply.status(400).send({ success: false, message: 'Anda tidak dapat menghapus akun yang sedang aktif dipakai.' });
    }

    const db = getDatabase();
    const target = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(id) as any;
    if (!target) {
      return reply.status(404).send({ success: false, message: 'Pengguna tidak ditemukan.' });
    }

    if (target.role === 'admin') {
      const adminCount = db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND is_active = 1").get() as { c: number };
      if (adminCount.c <= 1) {
        return reply.status(400).send({ success: false, message: 'Tidak dapat menghapus satu-satunya admin aktif.' });
      }
    }

    const printFiles = db.prepare('SELECT file_path FROM print_jobs WHERE user_id = ?').all(id) as Array<{ file_path?: string }>;
    const scanFiles = db.prepare('SELECT file_path FROM scan_jobs WHERE user_id = ?').all(id) as Array<{ file_path?: string }>;

    db.exec('BEGIN TRANSACTION;');
    try {
      db.prepare('DELETE FROM print_jobs WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM scan_jobs WHERE user_id = ?').run(id);
      db.prepare('UPDATE audit_logs SET user_id = NULL WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    const allowedDirs = [uploadDir, scansDir].filter((d): d is string => Boolean(d));
    if (allowedDirs.length > 0) {
      for (const row of [...printFiles, ...scanFiles]) {
        safeUnlinkInDirs(row.file_path, allowedDirs);
      }
    }

    logAudit({ userId: req.user.id, action: 'user.delete', details: { targetUserId: id, username: target.username }, ipAddress: req.ip });

    return { success: true, message: `Pengguna '${target.username}' berhasil dihapus.` };
  });

  app.post('/api/v1/users/:id/reset-quota', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh mereset kuota' });
    }

    const { id } = req.params;
    const db = getDatabase();
    db.prepare('UPDATE quotas SET used_pages = 0, last_reset_at = CURRENT_TIMESTAMP WHERE user_id = ?').run(id);
    logAudit({ userId: req.user.id, action: 'user.reset_quota', details: { targetUserId: id }, ipAddress: req.ip });

    return { success: true, message: 'Kuota halaman berhasil direset kembali ke 0' };
  });

  app.put('/api/v1/users/:id/permissions', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh mengatur hak akses printer.' });
    }

    const { id } = req.params;
    const { permissions, canScan } = (req.body as any) || {};
    const db = getDatabase();

    const user = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
    if (!user) {
      return reply.status(404).send({ success: false, message: 'Pengguna tidak ditemukan.' });
    }

    if (typeof canScan === 'boolean') {
      db.prepare('UPDATE users SET can_scan = ? WHERE id = ?').run(canScan ? 1 : 0, id);
    }

    if (Array.isArray(permissions)) {
      const stmt = db.prepare(`
        INSERT INTO user_printer_permissions (user_id, printer_id, can_print)
        VALUES (?, ?, ?)
        ON CONFLICT(user_id, printer_id) DO UPDATE SET can_print = excluded.can_print
      `);
      for (const item of permissions) {
        if (item?.printerId) {
          stmt.run(id, item.printerId, item.canPrint ? 1 : 0);
        }
      }
    }

    logAudit({ userId: req.user.id, action: 'user.permissions.update', details: { targetUserId: id, canScan }, ipAddress: req.ip });

    return { success: true, message: 'Hak akses perangkat pengguna berhasil diperbarui.' };
  });

  // Personal Print Presets
  app.get('/api/v1/presets', { preHandler: [(app as any).authenticate] }, async (req: any) => {
    const db = getDatabase();
    const rows = db.prepare('SELECT id, user_id, name, options_json, created_at FROM user_presets WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id) as any[];
    return {
      success: true,
      presets: rows.map(r => ({
        id: r.id,
        userId: r.user_id,
        name: r.name,
        options: JSON.parse(r.options_json),
        createdAt: r.created_at
      }))
    };
  });

  app.post('/api/v1/presets', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    const { name, options } = (req.body as any) || {};
    if (!name || !options) {
      return reply.status(400).send({ success: false, message: 'Nama preset dan opsi cetak wajib diisi.' });
    }

    const db = getDatabase();
    const id = `preset-${Date.now()}-${uuidv4().slice(0, 6)}`;
    db.prepare('INSERT INTO user_presets (id, user_id, name, options_json) VALUES (?, ?, ?, ?)').run(
      id,
      req.user.id,
      String(name).slice(0, 60),
      JSON.stringify(options)
    );

    return {
      success: true,
      preset: { id, userId: req.user.id, name, options }
    };
  });

  app.delete('/api/v1/presets/:id', { preHandler: [(app as any).authenticate] }, async (req: any) => {
    const { id } = req.params;
    const db = getDatabase();
    db.prepare('DELETE FROM user_presets WHERE id = ? AND user_id = ?').run(id, req.user.id);
    return { success: true, message: 'Preset berhasil dihapus.' };
  });
}
