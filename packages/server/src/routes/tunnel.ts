import { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { TunnelConfig } from '@nextprintshare/common';
import { getDatabase, getHostSettings, saveHostSettings } from '../db/index.js';
import { isValidBridgeHostId } from '../middleware/security.js';
import { TunnelManager } from '../tunnel/index.js';
import { BridgeReporter } from '../tunnel/bridge-reporter.js';
import { logAudit } from '../services/audit.js';
import { eventBus } from '../services/events.js';

export function registerTunnelRoutes(app: FastifyInstance) {
  app.post('/api/v1/pairing/create', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang dapat membuat kode pairing perangkat baru.' });
    }

    const db = getDatabase();
    let pinCode = '';
    const qrToken = uuidv4();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    for (let attempt = 0; attempt < 5; attempt++) {
      pinCode = crypto.randomInt(100000, 1000000).toString();
      try {
        db.prepare(`
          INSERT INTO pairing_codes (code, token, expires_at, created_by)
          VALUES (?, ?, ?, ?)
        `).run(pinCode, qrToken, expiresAt, req.user.id);
        break;
      } catch (err) {
        if (attempt === 4) throw err;
      }
    }

    logAudit({ userId: req.user.id, action: 'pairing.create', details: { pinCode }, ipAddress: req.ip });

    return {
      success: true,
      pinCode,
      qrToken,
      expiresAt,
      message: 'Kode PIN dan QR pairing aktif selama 15 menit.'
    };
  });

  app.post(
    '/api/v1/pairing/verify',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '5 minutes'
        }
      }
    },
    async (req, reply) => {
      const { pinCode, qrToken, deviceName } = (req.body as any) || {};
      if (!pinCode && !qrToken) {
        return reply.status(400).send({ success: false, message: 'PIN atau QR token wajib diberikan.' });
      }

      const db = getDatabase();
      let record: any = null;

      if (pinCode) {
        record = db.prepare('SELECT * FROM pairing_codes WHERE code = ? AND is_used = 0').get(String(pinCode).trim());
      } else if (qrToken) {
        record = db.prepare('SELECT * FROM pairing_codes WHERE token = ? AND is_used = 0').get(String(qrToken).trim());
      }

      if (!record) {
        logAudit({ action: 'pairing.verify.failed', details: { reason: 'invalid_or_used' }, ipAddress: req.ip });
        return reply.status(401).send({ success: false, message: 'Kode pairing tidak valid atau sudah digunakan.' });
      }

      if (new Date(record.expires_at).getTime() < Date.now()) {
        return reply.status(401).send({ success: false, message: 'Kode pairing telah kadaluarsa.' });
      }

      const claimRes = db
        .prepare('UPDATE pairing_codes SET is_used = 1, paired_device_name = ? WHERE code = ? AND is_used = 0')
        .run(deviceName || 'Klien Baru', record.code);
      if (!claimRes || (typeof claimRes.changes === 'number' && claimRes.changes === 0)) {
        return reply.status(401).send({ success: false, message: 'Kode pairing sudah digunakan.' });
      }

      // Bind to an active non-admin user; never fall back to admin creator (prevents privilege escalation)
      let effectiveUser = db
        .prepare("SELECT * FROM users WHERE username = 'user' AND role != 'admin' AND is_active = 1")
        .get() as any;

      if (!effectiveUser) {
        effectiveUser = db
          .prepare("SELECT * FROM users WHERE username = 'paired_client' AND role != 'admin' AND is_active = 1")
          .get() as any;
      }

      if (!effectiveUser) {
        const pairedId = 'user-paired-default';
        const randomHash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
        db.prepare(`
          INSERT OR IGNORE INTO users (id, username, password_hash, display_name, role, is_active, can_scan)
          VALUES (?, 'paired_client', ?, 'Perangkat Terhubung', 'user', 1, 1)
        `).run(pairedId, randomHash);
        db.prepare(`
          INSERT OR IGNORE INTO quotas (id, user_id, period_type, max_pages, used_pages)
          VALUES (?, ?, 'monthly', 100, 0)
        `).run(`quota-${pairedId}`, pairedId);
        effectiveUser = db.prepare('SELECT * FROM users WHERE id = ?').get(pairedId) as any;
      }

      const token = app.jwt.sign(
        {
          id: effectiveUser.id,
          username: effectiveUser.username,
          displayName: deviceName || effectiveUser.display_name || 'Perangkat Klien',
          role: effectiveUser.role,
          tv: effectiveUser.token_version || 0
        },
        { expiresIn: '30d' }
      );

      logAudit({
        userId: effectiveUser.id,
        action: 'pairing.verify.success',
        details: { pinCode: record.code, deviceName: deviceName || 'Klien Baru' },
        ipAddress: req.ip
      });

      return {
        success: true,
        token,
        user: {
          id: effectiveUser.id,
          username: effectiveUser.username,
          displayName: deviceName || effectiveUser.display_name || 'Perangkat Klien',
          role: effectiveUser.role
        },
        message: 'Perangkat berhasil terhubung!'
      };
    }
  );

  app.get('/api/v1/tunnel/status', { preHandler: [(app as any).authenticate] }, async () => {
    const settings = getHostSettings();
    const { namedToken, bridgeSecret, ...safeConfig } = settings.tunnel;
    return {
      success: true,
      tunnel: {
        ...TunnelManager.getStatus(),
        autoStart: settings.tunnel.autoStart
      },
      config: {
        ...safeConfig,
        hasNamedToken: Boolean(namedToken && namedToken.trim().length > 0),
        hasBridgeSecret: Boolean(bridgeSecret && bridgeSecret.trim().length > 0)
      }
    };
  });

  app.put('/api/v1/tunnel/config', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh menyimpan konfigurasi tunnel.' });
    }

    const body = (req.body as any) || {};
    const current = getHostSettings().tunnel;

    if (typeof body.bridgeHostId === 'string' && body.bridgeHostId.trim() !== '' && !isValidBridgeHostId(body.bridgeHostId)) {
      return reply.status(400).send({
        success: false,
        message: 'Bridge Host ID hanya boleh berisi huruf, angka, tanda hubung (-), atau garis bawah (_) maksimal 48 karakter.'
      });
    }

    if (typeof body.bridgeUrl === 'string' && body.bridgeUrl.trim() !== '') {
      const normalized = BridgeReporter.normalizeBridgeUrl(body.bridgeUrl);
      if (!normalized) {
        return reply.status(400).send({
          success: false,
          message: 'URL Wasmer Bridge tidak valid (wajib HTTPS untuk host publik).'
        });
      }
    }

    const nextTunnel: TunnelConfig = {
      provider: ['none', 'cloudflare_quick', 'cloudflare_named', 'tailscale'].includes(body.provider)
        ? body.provider
        : current.provider,
      autoStart: typeof body.autoStart === 'boolean' ? body.autoStart : current.autoStart,
      customPublicUrl: typeof body.customPublicUrl === 'string' ? body.customPublicUrl.trim() : current.customPublicUrl,
      allowGuestOnline: typeof body.allowGuestOnline === 'boolean' ? body.allowGuestOnline : current.allowGuestOnline,
      namedToken:
        typeof body.namedToken === 'string'
          ? body.namedToken.trim()
          : current.namedToken,
      bridgeUrl: typeof body.bridgeUrl === 'string' ? body.bridgeUrl.trim().replace(/\/+$/, '') : current.bridgeUrl,
      bridgeHostId: typeof body.bridgeHostId === 'string' ? body.bridgeHostId.trim() || 'default' : current.bridgeHostId || 'default',
      bridgeHostName: typeof body.bridgeHostName === 'string' ? body.bridgeHostName.trim() : current.bridgeHostName,
      bridgeSecret:
        body.clearBridgeSecret === true
          ? undefined
          : typeof body.bridgeSecret === 'string' && body.bridgeSecret.trim()
            ? body.bridgeSecret.trim()
            : current.bridgeSecret
    };

    const updated = saveHostSettings({ tunnel: nextTunnel });
    const { namedToken: _omit, bridgeSecret: _omitSecret, ...safeConfig } = updated.tunnel;

    logAudit({
      userId: req.user.id,
      action: 'tunnel.config.update',
      details: {
        provider: updated.tunnel.provider,
        autoStart: updated.tunnel.autoStart,
        allowGuestOnline: updated.tunnel.allowGuestOnline,
        hasBridgeUrl: Boolean(updated.tunnel.bridgeUrl)
      },
      ipAddress: req.ip
    });

    const currentTunnel = TunnelManager.getStatus();
    if (currentTunnel.enabled && currentTunnel.publicUrl && updated.tunnel.bridgeUrl) {
      BridgeReporter.startReporting(updated.tunnel, currentTunnel.publicUrl, () => {
        eventBus.emitEvent('tunnel:updated', TunnelManager.getStatus());
      });
    } else if (!updated.tunnel.bridgeUrl) {
      void BridgeReporter.stopReporting(false);
    }

    return {
      success: true,
      message: 'Konfigurasi tunnel online berhasil disimpan.',
      config: {
        ...safeConfig,
        hasNamedToken: Boolean(updated.tunnel.namedToken && updated.tunnel.namedToken.length > 0),
        hasBridgeSecret: Boolean(updated.tunnel.bridgeSecret && updated.tunnel.bridgeSecret.length > 0)
      }
    };
  });

  app.post('/api/v1/tunnel/bridge-sync', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh menyinkronkan bridge.' });
    }

    const status = TunnelManager.getStatus();
    if (!status.enabled || !status.publicUrl) {
      return reply.status(400).send({
        success: false,
        message: 'Tunnel online belum aktif. Nyalakan tunnel terlebih dahulu sebelum sinkronisasi ke Wasmer Bridge.'
      });
    }

    const cfg = getHostSettings().tunnel;
    if (!cfg.bridgeUrl) {
      return reply.status(400).send({
        success: false,
        message: 'URL Wasmer Bridge belum diisi pada konfigurasi tunnel.'
      });
    }

    const ok = await BridgeReporter.syncOnce(cfg, status.publicUrl, () => {
      eventBus.emitEvent('tunnel:updated', TunnelManager.getStatus());
    });

    return {
      success: ok,
      tunnel: TunnelManager.getStatus(),
      message: ok ? 'Link tunnel berhasil disinkronkan ke Wasmer Bridge.' : TunnelManager.getStatus().bridgeLastError || 'Gagal sinkronisasi ke Wasmer Bridge.'
    };
  });

  app.post('/api/v1/tunnel/toggle', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh menyalakan/mematikan tunnel.' });
    }

    const body = (req.body as any) || {};
    const localPort = Number(body.port) || Number((app as any).actualPort) || Number(process.env.PORT) || 54321;
    const saved = getHostSettings().tunnel;

    const effectiveConfig: TunnelConfig = {
      ...saved,
      provider: body.provider || saved.provider,
      namedToken: typeof body.namedToken === 'string' && body.namedToken.trim() ? body.namedToken.trim() : saved.namedToken,
      customPublicUrl: typeof body.customPublicUrl === 'string' ? body.customPublicUrl.trim() : saved.customPublicUrl
    };

    let status;
    if (body.enabled) {
      status = await TunnelManager.startFromConfig(effectiveConfig, localPort);
    } else {
      status = TunnelManager.stopTunnel();
    }

    eventBus.emitEvent('tunnel:updated', status);
    logAudit({
      userId: req.user.id,
      action: body.enabled ? 'tunnel.start' : 'tunnel.stop',
      details: { provider: effectiveConfig.provider, publicUrl: status.publicUrl },
      ipAddress: req.ip
    });

    return { success: true, tunnel: status };
  });
}
