import { FastifyInstance } from 'fastify';
import os from 'node:os';
import { UsageStats } from '@nextprintshare/common';
import { getDatabase, getHostSettings, resolveServerVersion, saveHostSettings } from '../db/index.js';
import { TunnelManager } from '../tunnel/index.js';
import { detectConverterCapabilities } from '../services/converter.js';
import { getAuditLogs, logAudit } from '../services/audit.js';
import { eventBus } from '../services/events.js';
import type { HostUpdateState, HostUpdaterController } from '../bootstrap.js';

const RELEASES_URL = 'https://github.com/AkmalHidayat/NextPrintShare/releases';
const APP_VERSION = resolveServerVersion();

function toLocalIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getFallbackUpdateState(): HostUpdateState {
  return {
    supported: false,
    status: 'idle',
    currentVersion: APP_VERSION,
    latestVersion: null,
    progress: 0,
    autoUpdate: false,
    lastCheckedAt: null,
    error: null,
    releaseUrl: RELEASES_URL
  };
}

function csvCell(val: unknown): string {
  const s = String(val ?? '');
  // Neutralize spreadsheet formula prefixes and quote safely
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function registerSystemRoutes(app: FastifyInstance) {
  app.get('/api/v1/system/status', { preHandler: [(app as any).authenticate] }, async () => {
    const interfaces = os.networkInterfaces();
    const localIps: string[] = [];

    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name] || []) {
        if (iface.family === 'IPv4' && !iface.internal) {
          localIps.push(iface.address);
        }
      }
    }

    const db = getDatabase();
    const activeCountRow = db
      .prepare("SELECT COUNT(*) as c FROM print_jobs WHERE status IN ('queued', 'processing', 'held_for_pin', 'pending_approval')")
      .get() as { c: number };

    const converters = await detectConverterCapabilities();

    return {
      success: true,
      system: {
        version: APP_VERSION,
        os: process.platform,
        hostname: os.hostname(),
        localIps,
        port: Number((app as any).actualPort) || Number(process.env.PORT) || 54321,
        memoryUsageMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
        tunnel: TunnelManager.getStatus(),
        activeJobsCount: activeCountRow?.c || 0,
        converters
      }
    };
  });

  app.get('/api/v1/system/settings', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh melihat pengaturan sistem.' });
    }
    const settings = getHostSettings();
    const { namedToken, bridgeSecret, ...safeTunnel } = settings.tunnel;
    return {
      success: true,
      settings: {
        ...settings,
        tunnel: {
          ...safeTunnel,
          hasNamedToken: Boolean(namedToken && namedToken.length > 0),
          hasBridgeSecret: Boolean(bridgeSecret && bridgeSecret.length > 0)
        }
      }
    };
  });

  app.put('/api/v1/system/settings', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh mengubah pengaturan sistem.' });
    }

    const body = (req.body as any) || {};
    const updated = saveHostSettings({
      printRetentionMinutes:
        typeof body.printRetentionMinutes === 'number'
          ? Math.min(Math.max(body.printRetentionMinutes, 1), 10080)
          : undefined,
      scanRetentionMinutes:
        typeof body.scanRetentionMinutes === 'number'
          ? Math.min(Math.max(body.scanRetentionMinutes, 1), 10080)
          : undefined,
      requireGuestApproval: typeof body.requireGuestApproval === 'boolean' ? body.requireGuestApproval : undefined,
      schedule: body.schedule
    });

    logAudit({
      userId: req.user.id,
      action: 'system.settings.update',
      details: {
        printRetentionMinutes: updated.printRetentionMinutes,
        scanRetentionMinutes: updated.scanRetentionMinutes,
        requireGuestApproval: updated.requireGuestApproval,
        scheduleEnabled: updated.schedule.enabled
      },
      ipAddress: req.ip
    });

    eventBus.emitEvent('settings:updated', { ok: true });
    const { namedToken, bridgeSecret, ...safeTunnel } = updated.tunnel;
    return {
      success: true,
      message: 'Pengaturan sistem host berhasil disimpan.',
      settings: {
        ...updated,
        tunnel: {
          ...safeTunnel,
          hasNamedToken: Boolean(namedToken && namedToken.length > 0),
          hasBridgeSecret: Boolean(bridgeSecret && bridgeSecret.length > 0)
        }
      }
    };
  });

  app.get('/api/v1/stats', { preHandler: [(app as any).authenticate] }, async (req: any) => {
    const db = getDatabase();
    const isAdmin = req.user.role === 'admin';
    const userFilter = isAdmin ? '' : 'WHERE user_id = ?';
    const userParams = isAdmin ? [] : [req.user.id];

    const printSummary = db
      .prepare(`
        SELECT COUNT(*) as totalJobs,
               COALESCE(SUM(CASE WHEN status = 'completed' THEN pages_count * copies ELSE 0 END), 0) as totalPages
        FROM print_jobs
        ${userFilter}
      `)
      .get(...userParams) as { totalJobs: number; totalPages: number };

    const scanSummary = db
      .prepare(`SELECT COUNT(*) as totalScans FROM scan_jobs ${userFilter}`)
      .get(...userParams) as { totalScans: number };

    const todaySummary = db
      .prepare(`
        SELECT COUNT(*) as jobsToday,
               COALESCE(SUM(CASE WHEN status = 'completed' THEN pages_count * copies ELSE 0 END), 0) as pagesToday
        FROM print_jobs
        WHERE date(created_at, 'localtime') = date('now', 'localtime') ${isAdmin ? '' : 'AND user_id = ?'}
      `)
      .get(...userParams) as { jobsToday: number; pagesToday: number };

    const byPrinter = db
      .prepare(`
        SELECT COALESCE(p.display_name, pj.printer_id) as printerName,
               COUNT(*) as jobs,
               COALESCE(SUM(CASE WHEN pj.status = 'completed' THEN pj.pages_count * pj.copies ELSE 0 END), 0) as pages
        FROM print_jobs pj
        LEFT JOIN printers p ON pj.printer_id = p.id
        ${isAdmin ? '' : 'WHERE pj.user_id = ?'}
        GROUP BY pj.printer_id
        ORDER BY pages DESC
      `)
      .all(...userParams) as Array<{ printerName: string; jobs: number; pages: number }>;

    const byUser = isAdmin
      ? (db
          .prepare(`
            SELECT COALESCE(u.display_name, 'Unknown') as displayName,
                   COALESCE(u.username, '-') as username,
                   COUNT(*) as jobs,
                   COALESCE(SUM(CASE WHEN pj.status = 'completed' THEN pj.pages_count * pj.copies ELSE 0 END), 0) as pages
            FROM print_jobs pj
            LEFT JOIN users u ON pj.user_id = u.id
            GROUP BY pj.user_id
            ORDER BY pages DESC
          `)
          .all() as Array<{ displayName: string; username: string; jobs: number; pages: number }>)
      : [];

    const printDaily = db
      .prepare(`
        SELECT date(created_at, 'localtime') as d,
               COUNT(*) as prints,
               COALESCE(SUM(CASE WHEN status = 'completed' THEN pages_count * copies ELSE 0 END), 0) as pages
        FROM print_jobs
        WHERE date(created_at, 'localtime') >= date('now', 'localtime', '-6 days') ${isAdmin ? '' : 'AND user_id = ?'}
        GROUP BY date(created_at, 'localtime')
      `)
      .all(...userParams) as Array<{ d: string; prints: number; pages: number }>;

    const scanDaily = db
      .prepare(`
        SELECT date(created_at, 'localtime') as d, COUNT(*) as scans
        FROM scan_jobs
        WHERE date(created_at, 'localtime') >= date('now', 'localtime', '-6 days') ${isAdmin ? '' : 'AND user_id = ?'}
        GROUP BY date(created_at, 'localtime')
      `)
      .all(...userParams) as Array<{ d: string; scans: number }>;

    const printDayMap = new Map(printDaily.map(r => [r.d, r]));
    const scanDayMap = new Map(scanDaily.map(r => [r.d, r.scans]));
    const dailyLast7Days: UsageStats['dailyLast7Days'] = [];

    for (let offset = 6; offset >= 0; offset--) {
      const dt = new Date(Date.now() - offset * 24 * 60 * 60 * 1000);
      const localDate = toLocalIsoDate(dt);
      const p = printDayMap.get(localDate);
      dailyLast7Days.push({
        date: localDate,
        prints: p?.prints || 0,
        pages: p?.pages || 0,
        scans: scanDayMap.get(localDate) || 0
      });
    }

    const stats: UsageStats = {
      totalPrintJobs: printSummary.totalJobs || 0,
      totalPagesPrinted: printSummary.totalPages || 0,
      totalScanJobs: scanSummary.totalScans || 0,
      jobsToday: todaySummary.jobsToday || 0,
      pagesToday: todaySummary.pagesToday || 0,
      byPrinter,
      byUser,
      dailyLast7Days
    };

    return { success: true, stats };
  });

  app.get('/api/v1/stats/export.csv', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh mengekspor laporan CSV.' });
    }

    const db = getDatabase();
    const rows = db
      .prepare(`
        SELECT pj.id, pj.created_at, u.username, u.display_name, p.display_name as printer_name,
               pj.file_name, pj.pages_count, pj.copies, pj.color_mode, pj.duplex, pj.status
        FROM print_jobs pj
        LEFT JOIN users u ON pj.user_id = u.id
        LEFT JOIN printers p ON pj.printer_id = p.id
        ORDER BY pj.created_at DESC
        LIMIT 1000
      `)
      .all() as any[];

    const header = ['Job ID', 'Waktu', 'Username', 'Nama', 'Printer', 'Nama Berkas', 'Halaman', 'Salinan', 'Total Lembar', 'Warna', 'Duplex', 'Status'];
    const lines = [header.map(csvCell).join(',')];

    for (const r of rows) {
      lines.push(
        [
          r.id,
          r.created_at,
          r.username || '-',
          r.display_name || '-',
          r.printer_name || '-',
          r.file_name,
          r.pages_count,
          r.copies,
          (r.pages_count || 1) * (r.copies || 1),
          r.color_mode,
          r.duplex,
          r.status
        ]
          .map(csvCell)
          .join(',')
      );
    }

    logAudit({ userId: req.user.id, action: 'stats.export_csv', details: { rows: rows.length }, ipAddress: req.ip });

    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', 'attachment; filename="nextprintshare_report.csv"');
    return reply.send('\uFEFF' + lines.join('\r\n'));
  });

  app.get('/api/v1/audit-logs', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh melihat log audit.' });
    }
    const { limit, search } = (req.query as any) || {};
    const logs = getAuditLogs({ limit: Number(limit) || 100, search });
    return { success: true, logs };
  });

  app.get('/api/v1/events', { preHandler: [(app as any).authenticateQueryOrHeader] }, async (req: any, reply) => {
    eventBus.subscribe(reply, req.user, req);
    return reply;
  });

  app.get('/api/v1/system/update', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh melihat status pembaruan.' });
    }
    const controller = (app as any).updaterController as HostUpdaterController | undefined;
    return {
      success: true,
      update: controller ? controller.getState() : getFallbackUpdateState()
    };
  });

  app.post('/api/v1/system/update/check', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh memeriksa pembaruan.' });
    }
    const controller = (app as any).updaterController as HostUpdaterController | undefined;
    if (!controller) {
      return {
        success: true,
        update: getFallbackUpdateState(),
        message: 'Server berjalan tanpa Host Desktop wrapper.'
      };
    }
    const update = await controller.checkNow();
    return { success: true, update };
  });

  app.put('/api/v1/system/update/settings', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh mengubah pengaturan pembaruan.' });
    }
    const body = (req.body as any) || {};
    const controller = (app as any).updaterController as HostUpdaterController | undefined;
    if (!controller) {
      return reply.status(400).send({
        success: false,
        message: 'Pembaruan otomatis hanya tersedia pada Host Desktop terpasang.'
      });
    }
    const update = controller.setAutoUpdate(Boolean(body.autoUpdate));
    logAudit({ userId: req.user.id, action: 'system.update_settings', details: { autoUpdate: update.autoUpdate }, ipAddress: req.ip });
    return { success: true, update };
  });

  app.post('/api/v1/system/update/install', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh memasang pembaruan.' });
    }
    const controller = (app as any).updaterController as HostUpdaterController | undefined;
    if (!controller) {
      return reply.status(400).send({
        success: false,
        message: 'Pembaruan otomatis hanya tersedia pada Host Desktop terpasang.'
      });
    }
    const current = controller.getState();
    if (current.status !== 'downloaded') {
      return reply.status(400).send({
        success: false,
        message: 'Belum ada paket pembaruan yang selesai diunduh.'
      });
    }
    logAudit({ userId: req.user.id, action: 'system.update_install', details: { version: current.latestVersion }, ipAddress: req.ip });
    setTimeout(() => {
      void controller.installNow();
    }, 400);
    return {
      success: true,
      message: 'Memasang pembaruan dan memulai ulang Host...'
    };
  });
}
