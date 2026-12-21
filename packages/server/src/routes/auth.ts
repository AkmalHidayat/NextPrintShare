import { FastifyInstance } from 'fastify';
import bcrypt from 'bcryptjs';
import { ensureFreshQuota, getDatabase } from '../db/index.js';
import { logAudit } from '../services/audit.js';

export function registerAuthRoutes(app: FastifyInstance) {
  app.post(
    '/api/v1/auth/login',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '5 minutes'
        }
      }
    },
    async (req, reply) => {
      const { username, password, clientType, rememberDevice } = (req.body as any) || {};
      if (!username || !password) {
        return reply.status(400).send({ success: false, message: 'Username dan password wajib diisi' });
      }

      const db = getDatabase();
      const user = db.prepare('SELECT * FROM users WHERE username = ? AND is_active = 1').get(username) as any;
      if (!user) {
        logAudit({ action: 'auth.login.failed', details: { username, reason: 'not_found_or_inactive' }, ipAddress: req.ip });
        return reply.status(401).send({ success: false, message: 'Username atau password salah' });
      }

      const valid = await bcrypt.compare(String(password), user.password_hash);
      if (!valid) {
        logAudit({ userId: user.id, action: 'auth.login.failed', details: { username, reason: 'wrong_password' }, ipAddress: req.ip });
        return reply.status(401).send({ success: false, message: 'Username atau password salah' });
      }

      const expiresIn = clientType === 'desktop' || rememberDevice === true ? '30d' : '7d';
      const token = app.jwt.sign(
        {
          id: user.id,
          username: user.username,
          displayName: user.display_name,
          role: user.role,
          tv: user.token_version || 0
        },
        { expiresIn }
      );

      logAudit({ userId: user.id, action: 'auth.login.success', details: { username: user.username }, ipAddress: req.ip });

      return {
        success: true,
        token,
        user: {
          id: user.id,
          username: user.username,
          displayName: user.display_name,
          role: user.role,
          canScan: user.can_scan !== 0,
          mustChangePassword: user.must_change_password === 1
        }
      };
    }
  );

  app.post('/api/v1/auth/logout', { preHandler: [(app as any).authenticate] }, async (req: any) => {
    const db = getDatabase();
    db.prepare('UPDATE users SET token_version = COALESCE(token_version, 0) + 1 WHERE id = ?').run(req.user.id);
    logAudit({ userId: req.user?.id, action: 'auth.logout', ipAddress: req.ip });
    return { success: true, message: 'Berhasil keluar dari sesi.' };
  });

  app.post('/api/v1/auth/refresh', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    const db = getDatabase();
    const user = db
      .prepare('SELECT id, username, display_name, role, is_active, can_scan, must_change_password, token_version FROM users WHERE id = ?')
      .get(req.user.id) as any;

    if (!user || user.is_active === 0) {
      return reply.status(401).send({ success: false, message: 'Akun tidak aktif atau tidak ditemukan.' });
    }

    const token = app.jwt.sign(
      {
        id: user.id,
        username: user.username,
        displayName: user.display_name,
        role: user.role,
        tv: user.token_version || 0
      },
      { expiresIn: '30d' }
    );

    return {
      success: true,
      token,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.display_name,
        role: user.role,
        canScan: user.can_scan !== 0,
        mustChangePassword: user.must_change_password === 1
      }
    };
  });

  app.get('/api/v1/auth/me', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    const db = getDatabase();
    const user = db
      .prepare('SELECT id, username, display_name, role, is_active, can_scan, must_change_password FROM users WHERE id = ?')
      .get(req.user.id) as any;

    if (!user || user.is_active === 0) {
      return reply.status(401).send({ success: false, message: 'Akun tidak aktif atau tidak ditemukan.' });
    }

    const quota = ensureFreshQuota(req.user.id);

    return {
      success: true,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.display_name,
        role: user.role,
        canScan: user.can_scan !== 0,
        mustChangePassword: user.must_change_password === 1
      },
      quota: quota
        ? {
            periodType: quota.period_type,
            maxPages: quota.max_pages,
            usedPages: quota.used_pages,
            remainingPages: quota.period_type === 'unlimited' ? 999999 : Math.max(0, quota.max_pages - quota.used_pages)
          }
        : null
    };
  });

  app.post('/api/v1/auth/change-password', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    const { currentPassword, newPassword } = (req.body as any) || {};
    if (!currentPassword || !newPassword) {
      return reply.status(400).send({ success: false, message: 'Kata sandi saat ini dan kata sandi baru wajib diisi.' });
    }
    if (String(newPassword).length < 6) {
      return reply.status(400).send({ success: false, message: 'Kata sandi baru minimal 6 karakter.' });
    }

    const db = getDatabase();
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id) as any;
    if (!user || !(await bcrypt.compare(String(currentPassword), user.password_hash))) {
      return reply.status(401).send({ success: false, message: 'Kata sandi saat ini tidak cocok.' });
    }

    const newHash = await bcrypt.hash(String(newPassword), 10);
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(
      newHash,
      user.id
    );

    logAudit({ userId: user.id, action: 'auth.password.changed', ipAddress: req.ip });

    return { success: true, message: 'Kata sandi berhasil diperbarui.' };
  });
}
