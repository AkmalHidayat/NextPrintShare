import { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { PrintJobPriority } from '@nextprintshare/common';
import { getDatabase, refundQuotaPages, reserveQuotaPages } from '../db/index.js';
import { enforceOnlineGuestPolicy, safeComparePin, serializePrintJob } from '../middleware/security.js';
import { authorizePrintDispatch } from './printers.js';
import { PrintQueueWorker } from '../services/queue.js';
import { logAudit } from '../services/audit.js';
import { eventBus } from '../services/events.js';

export function registerJobRoutes(app: FastifyInstance, queueWorker: PrintQueueWorker, uploadDir: string) {
  app.get('/api/v1/jobs/print', { preHandler: [(app as any).authenticate] }, async (req: any) => {
    const db = getDatabase();
    const { status, search, limit } = (req.query as any) || {};
    const maxLimit = Math.min(Math.max(Number(limit) || 100, 1), 300);

    const conditions: string[] = [];
    const params: any[] = [];

    if (req.user.role !== 'admin') {
      conditions.push('pj.user_id = ?');
      params.push(req.user.id);
    }

    if (status && status !== 'all') {
      if (status === 'active') {
        conditions.push("pj.status IN ('queued', 'processing', 'held_for_pin', 'pending_approval')");
      } else {
        conditions.push('pj.status = ?');
        params.push(status);
      }
    }

    if (search && String(search).trim()) {
      const like = `%${String(search).trim()}%`;
      conditions.push('(pj.file_name LIKE ? OR u.username LIKE ? OR u.display_name LIKE ? OR p.display_name LIKE ?)');
      params.push(like, like, like, like);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db
      .prepare(`
        SELECT pj.*, u.username as user_name, u.display_name as user_display_name, p.display_name as printer_display_name
        FROM print_jobs pj
        LEFT JOIN users u ON pj.user_id = u.id
        LEFT JOIN printers p ON pj.printer_id = p.id
        ${whereClause}
        ORDER BY pj.created_at DESC, pj.rowid DESC
        LIMIT ?
      `)
      .all(...params, maxLimit) as any[];

    const jobs = rows.map(row => serializePrintJob(row));

    return {
      success: true,
      jobs
    };
  });

  app.post('/api/v1/jobs/print/:id/cancel', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    const { id } = req.params;
    const db = getDatabase();
    const job = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id) as any;

    if (!job) {
      return reply.status(404).send({ success: false, message: 'Job tidak ditemukan' });
    }

    if (req.user.role !== 'admin' && job.user_id !== req.user.id) {
      return reply.status(403).send({ success: false, message: 'Tidak memiliki izin membatalkan job ini' });
    }

    if (['completed', 'failed', 'cancelled'].includes(job.status)) {
      return reply.status(400).send({ success: false, message: `Job sudah berstatus '${job.status}' dan tidak dapat dibatalkan.` });
    }

    db.prepare("UPDATE print_jobs SET status = 'cancelled', finished_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
    const updated = serializePrintJob(db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id));
    eventBus.emitEvent('job:updated', updated, job.user_id);
    logAudit({ userId: req.user.id, action: 'job.cancel', details: { jobId: id }, ipAddress: req.ip });

    return { success: true, message: 'Job berhasil dibatalkan' };
  });

  app.post(
    '/api/v1/jobs/print/:id/release-pin',
    {
      preHandler: [(app as any).authenticate, enforceOnlineGuestPolicy],
      config: {
        rateLimit: {
          max: 5,
          timeWindow: '5 minutes'
        }
      }
    },
    async (req: any, reply) => {
      const { id } = req.params;
      const { pinCode } = (req.body as any) || {};
      const db = getDatabase();
      const job = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id) as any;

      if (!job) {
        return reply.status(404).send({ success: false, message: 'Job tidak ditemukan.' });
      }

      if (req.user.role !== 'admin' && job.user_id !== req.user.id) {
        return reply.status(403).send({ success: false, message: 'Anda tidak memiliki izin melepas job ini.' });
      }

      if (job.status !== 'held_for_pin') {
        return reply.status(400).send({ success: false, message: `Job tidak sedang tertahan PIN (Status: ${job.status}).` });
      }

      if (job.pin_code && !safeComparePin(String(job.pin_code), String(pinCode || '').trim())) {
        return reply.status(401).send({ success: false, message: 'Kode PIN salah.' });
      }

      const needed = (job.copies || 1) * (job.pages_count || 1);
      const reserved = reserveQuotaPages(job.user_id, needed);
      if (!reserved.ok) {
        return reply.status(403).send({ success: false, message: 'Kuota cetak tidak mencukupi untuk melepas job ini.' });
      }

      const execResult = await queueWorker.enqueueExecution(
        job.printer_id,
        job.id,
        (job.priority as PrintJobPriority) || 'normal',
        true
      );
      if (execResult.success) {
        logAudit({ userId: req.user.id, action: 'job.release_pin', details: { jobId: id }, ipAddress: req.ip });
        return { success: true, message: 'Dokumen berhasil dilepas dan dicetak ke printer fisik.', job: execResult.job };
      }

      return reply.status(500).send({ success: false, message: execResult.message || 'Gagal mencetak' });
    }
  );

  app.post('/api/v1/jobs/print/:id/approve', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh menyetujui job tamu.' });
    }

    const { id } = req.params;
    const db = getDatabase();
    const job = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id) as any;

    if (!job) {
      return reply.status(404).send({ success: false, message: 'Job tidak ditemukan.' });
    }
    if (job.status !== 'pending_approval') {
      return reply.status(400).send({ success: false, message: `Job tidak dalam status menunggu persetujuan.` });
    }

    const needed = (job.copies || 1) * (job.pages_count || 1);
    const reserved = reserveQuotaPages(job.user_id, needed);
    if (!reserved.ok) {
      return reply.status(403).send({ success: false, message: 'Kuota pengguna tamu tidak mencukupi.' });
    }

    db.prepare('UPDATE print_jobs SET approved_by = ? WHERE id = ?').run(req.user.id, id);
    logAudit({ userId: req.user.id, action: 'job.approve', details: { jobId: id, targetUserId: job.user_id }, ipAddress: req.ip });

    const execResult = await queueWorker.enqueueExecution(
      job.printer_id,
      job.id,
      (job.priority as PrintJobPriority) || 'normal',
      true
    );
    if (execResult.success) {
      return { success: true, message: 'Job tamu disetujui dan dicetak.', job: execResult.job };
    }
    return reply.status(500).send({ success: false, message: execResult.message || 'Gagal mencetak' });
  });

  app.post('/api/v1/jobs/print/:id/reject', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh menolak job tamu.' });
    }

    const { id } = req.params;
    const { reason } = (req.body as any) || {};
    const db = getDatabase();
    const job = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id) as any;

    if (!job) {
      return reply.status(404).send({ success: false, message: 'Job tidak ditemukan.' });
    }

    db.prepare("UPDATE print_jobs SET status = 'cancelled', error_message = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(reason || 'Ditolak oleh Admin', id);

    const updated = serializePrintJob(db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id));
    eventBus.emitEvent('job:updated', updated, job.user_id);
    logAudit({ userId: req.user.id, action: 'job.reject', details: { jobId: id, reason }, ipAddress: req.ip });

    return { success: true, message: 'Job tamu ditolak.' };
  });

  app.patch('/api/v1/jobs/print/:id/priority', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh mengubah prioritas antrean.' });
    }

    const { id } = req.params;
    const { priority } = (req.body as any) || {};
    if (!['low', 'normal', 'high', 'urgent'].includes(priority)) {
      return reply.status(400).send({ success: false, message: 'Prioritas tidak valid.' });
    }

    const db = getDatabase();
    const existing = db.prepare('SELECT user_id FROM print_jobs WHERE id = ?').get(id) as { user_id?: string } | undefined;
    if (!existing) {
      return reply.status(404).send({ success: false, message: 'Job tidak ditemukan.' });
    }

    db.prepare('UPDATE print_jobs SET priority = ? WHERE id = ?').run(priority, id);
    const updated = serializePrintJob(db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id));
    eventBus.emitEvent('job:updated', updated, existing.user_id);

    return { success: true, message: `Prioritas job diubah menjadi '${priority}'.` };
  });

  app.post(
    '/api/v1/jobs/print/:id/retry',
    { preHandler: [(app as any).authenticate, enforceOnlineGuestPolicy] },
    async (req: any, reply) => {
      const { id } = req.params;
      const db = getDatabase();
      const job = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id) as any;

      if (!job) {
        return reply.status(404).send({ success: false, message: 'Job tidak ditemukan.' });
      }
      if (req.user.role !== 'admin' && job.user_id !== req.user.id) {
        return reply.status(403).send({ success: false, message: 'Tidak memiliki izin mencetak ulang job ini.' });
      }
      if (!job.file_path || !fs.existsSync(job.file_path)) {
        return reply.status(410).send({ success: false, message: 'Berkas sementara sudah dihapus oleh jadwal retensi. Silakan unggah ulang.' });
      }

      const dbPrinter = db.prepare('SELECT id, is_enabled, display_name FROM printers WHERE id = ?').get(job.printer_id) as any;
      if (!dbPrinter) {
        return reply.status(404).send({ success: false, message: 'Printer target tidak ditemukan.' });
      }
      const authz = authorizePrintDispatch(req.user, dbPrinter);
      if (!authz.allowed) {
        return reply.status(authz.status).send({ success: false, message: authz.message });
      }

      const needsGuestApproval = req.user.role === 'guest' && authz.settings.requireGuestApproval;
      const initialStatus = needsGuestApproval ? 'pending_approval' : 'queued';
      const needed = (job.copies || 1) * (job.pages_count || 1);

      let quotaReserved = false;
      if (initialStatus === 'queued') {
        const reserved = reserveQuotaPages(req.user.id, needed);
        if (!reserved.ok) {
          return reply.status(403).send({ success: false, message: 'Kuota cetak Anda tidak mencukupi untuk mencetak ulang.' });
        }
        quotaReserved = true;
      }

      const newJobId = `job-${Date.now()}-${uuidv4().slice(0, 8)}`;
      const newPath = path.join(uploadDir, `${newJobId}.pdf`);
      try {
        await fs.promises.copyFile(job.file_path, newPath);

        db.prepare(`
          INSERT INTO print_jobs (
            id, user_id, printer_id, file_name, file_path, file_size,
            pages_count, copies, color_mode, duplex, paper_size, orientation,
            page_range, scale, priority, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          newJobId,
          req.user.id,
          job.printer_id,
          job.file_name,
          newPath,
          job.file_size,
          job.pages_count,
          job.copies,
          job.color_mode,
          job.duplex,
          job.paper_size,
          job.orientation || 'portrait',
          job.page_range || null,
          job.scale || 100,
          req.user.role === 'admin' ? job.priority || 'normal' : 'normal',
          initialStatus
        );
      } catch (err) {
        if (quotaReserved) refundQuotaPages(req.user.id, needed);
        try {
          if (fs.existsSync(newPath)) fs.unlinkSync(newPath);
        } catch {}
        throw err;
      }

      if (initialStatus === 'pending_approval') {
        const pendingJob = serializePrintJob(db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(newJobId));
        eventBus.emitEvent('approval:needed', pendingJob, req.user.id);
        return {
          success: true,
          message: 'Permintaan cetak ulang tamu menunggu persetujuan Admin.',
          job: pendingJob
        };
      }

      const execResult = await queueWorker.enqueueExecution(job.printer_id, newJobId, 'normal', quotaReserved);
      if (execResult.success) {
        return { success: true, message: 'Dokumen berhasil dicetak ulang.', job: execResult.job };
      }
      return reply.status(500).send({ success: false, message: execResult.message || 'Gagal mencetak ulang.' });
    }
  );
}
