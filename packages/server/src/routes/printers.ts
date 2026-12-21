import { FastifyInstance } from 'fastify';
import { v4 as uuidv4 } from 'uuid';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { PrintJobOptions } from '@nextprintshare/common';
import { IPrinterService } from '../hal/printers/index.js';
import { ensureFreshQuota, getDatabase, getHostSettings, refundQuotaPages, reserveQuotaPages } from '../db/index.js';
import {
  ALLOWED_DOCUMENT_EXTENSIONS,
  enforceOnlineGuestPolicy,
  isValidPageRange,
  isValidPaperSize,
  sanitizeFilename,
  serializePrintJob,
  validateFileSignature
} from '../middleware/security.js';
import { ConverterError, convertToPdf } from '../services/converter.js';
import { PrintQueueWorker, isWithinAccessSchedule } from '../services/queue.js';
import { logAudit } from '../services/audit.js';
import { eventBus } from '../services/events.js';

export function ensurePrinterInDb(printer: any) {
  const db = getDatabase();
  let dbPrinter = db
    .prepare('SELECT * FROM printers WHERE id = ? OR system_name = ?')
    .get(printer.id, printer.systemName) as any;

  if (!dbPrinter) {
    db.prepare(`
      INSERT INTO printers (id, system_name, display_name, is_enabled, is_default, capabilities_json, status, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      printer.id,
      printer.systemName,
      printer.displayName,
      printer.isEnabled ? 1 : 0,
      printer.isDefault ? 1 : 0,
      JSON.stringify(printer.capabilities),
      printer.status,
      printer.lastSeen
    );
    dbPrinter = db.prepare('SELECT * FROM printers WHERE id = ?').get(printer.id);
  }
  return dbPrinter;
}

export function authorizePrintDispatch(
  user: { id: string; role: string },
  dbPrinter: { id: string; is_enabled: number; display_name?: string },
  printerDisplayName?: string
): { allowed: true; settings: ReturnType<typeof getHostSettings> } | { allowed: false; status: number; message: string } {
  const displayName = printerDisplayName || dbPrinter.display_name || dbPrinter.id;
  if (dbPrinter.is_enabled === 0) {
    return {
      allowed: false,
      status: 400,
      message: `Printer '${displayName}' sedang dinonaktifkan oleh Admin.`
    };
  }

  if (user.role !== 'admin') {
    const db = getDatabase();
    const perm = db
      .prepare('SELECT can_print FROM user_printer_permissions WHERE user_id = ? AND printer_id = ?')
      .get(user.id, dbPrinter.id) as { can_print: number } | undefined;
    if (perm && perm.can_print === 0) {
      return {
        allowed: false,
        status: 403,
        message: `Akun Anda tidak memiliki izin untuk menggunakan printer '${displayName}'.`
      };
    }
  }

  const settings = getHostSettings();
  if (user.role !== 'admin' && !isWithinAccessSchedule(settings.schedule)) {
    return {
      allowed: false,
      status: 403,
      message: `Pencetakan hanya diizinkan pada jam operasional (${settings.schedule.startTime} - ${settings.schedule.endTime}).`
    };
  }

  return { allowed: true, settings };
}

export function registerPrinterRoutes(
  app: FastifyInstance,
  printerService: IPrinterService,
  queueWorker: PrintQueueWorker,
  uploadDir: string
) {
  app.get('/api/v1/printers', { preHandler: [(app as any).authenticate] }, async (req: any) => {
    const forceRefresh = (req.query as any)?.refresh === '1';
    const osPrinters = await printerService.getPrinters(forceRefresh);
    const db = getDatabase();

    const dbPrinters = db.prepare('SELECT * FROM printers').all() as any[];
    const dbMap = new Map<string, any>(dbPrinters.map(p => [p.system_name.toLowerCase(), p]));

    const userPerms = db
      .prepare('SELECT printer_id, can_print FROM user_printer_permissions WHERE user_id = ?')
      .all(req.user.id) as Array<{ printer_id: string; can_print: number }>;
    const permMap = new Map<string, boolean>(userPerms.map(up => [up.printer_id, up.can_print === 1]));

    for (const p of osPrinters) {
      const existing = dbMap.get(p.systemName.toLowerCase());
      if (!existing) {
        db.prepare(`
          INSERT INTO printers (id, system_name, display_name, is_enabled, is_default, capabilities_json, status, last_seen)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          p.id,
          p.systemName,
          p.displayName,
          p.isEnabled ? 1 : 0,
          p.isDefault ? 1 : 0,
          JSON.stringify(p.capabilities),
          p.status,
          p.lastSeen
        );
      } else {
        p.isEnabled = existing.is_enabled === 1;
        p.id = existing.id;
      }

      const explicitPerm = permMap.get(p.id);
      p.canPrint = req.user.role === 'admin' ? true : explicitPerm !== false;
    }

    return {
      success: true,
      printers: osPrinters
    };
  });

  app.put('/api/v1/printers/:id/toggle', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh mengubah status printer' });
    }

    const { id } = req.params;
    const { isEnabled } = (req.body as any) || {};
    const db = getDatabase();

    db.prepare('UPDATE printers SET is_enabled = ? WHERE id = ?').run(isEnabled ? 1 : 0, id);
    logAudit({ userId: req.user.id, action: 'printer.toggle', details: { printerId: id, isEnabled: Boolean(isEnabled) }, ipAddress: req.ip });
    eventBus.emitEvent('printer:updated', { id, isEnabled: Boolean(isEnabled) });

    return { success: true, message: `Status printer diperbarui menjadi ${isEnabled ? 'Aktif' : 'Nonaktif'}` };
  });

  app.post('/api/v1/printers/:id/test-page', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh mencetak halaman uji.' });
    }

    const { id: printerId } = req.params;
    const printer = await printerService.getPrinterById(printerId);
    if (!printer) {
      return reply.status(404).send({ success: false, message: `Printer '${printerId}' tidak ditemukan.` });
    }

    const pdfDoc = await PDFDocument.create();
    const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
    const fontReg = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const page = pdfDoc.addPage([595.28, 841.89]);
    const { width, height } = page.getSize();

    page.drawRectangle({
      x: 36,
      y: 36,
      width: width - 72,
      height: height - 72,
      borderColor: rgb(0.31, 0.27, 0.9),
      borderWidth: 2
    });

    page.drawText('NextPrintShare v2.0 - Halaman Uji Cetak', {
      x: 60,
      y: height - 90,
      size: 20,
      font: fontBold,
      color: rgb(0.12, 0.16, 0.23)
    });

    const lines = [
      `Printer Target : ${printer.displayName}`,
      `System Name    : ${printer.systemName}`,
      `Host Machine   : ${os.hostname()} (${process.platform})`,
      `Waktu Pengujian: ${new Date().toLocaleString('id-ID')}`,
      `Status         : Koneksi HAL & Spooler Terverifikasi`
    ];

    lines.forEach((line, idx) => {
      page.drawText(line, {
        x: 60,
        y: height - 140 - idx * 24,
        size: 11.5,
        font: fontReg,
        color: rgb(0.25, 0.3, 0.38)
      });
    });

    const testPath = path.join(uploadDir, `testpage_${Date.now()}.pdf`);
    await fs.promises.writeFile(testPath, await pdfDoc.save());

    let result;
    try {
      result = await printerService.printPdf(printer.id, testPath, {
        copies: 1,
        paperSize: 'A4',
        orientation: 'portrait',
        colorMode: 'color',
        duplex: 'simplex'
      });
    } finally {
      const cleanupTimer = setTimeout(() => {
        try {
          if (fs.existsSync(testPath)) fs.unlinkSync(testPath);
        } catch {}
      }, 5000);
      cleanupTimer.unref?.();
    }

    logAudit({ userId: req.user.id, action: 'printer.test_page', details: { printerId: printer.id, success: result.success }, ipAddress: req.ip });

    if (!result.success) {
      return reply.status(500).send({ success: false, message: result.message || 'Gagal mencetak halaman uji.' });
    }
    return { success: true, message: `Halaman uji berhasil dikirim ke '${printer.displayName}'.` };
  });

  app.post(
    '/api/v1/preview',
    { preHandler: [(app as any).authenticate, enforceOnlineGuestPolicy] },
    async (req: any, reply) => {
    const data = await req.file();
    if (!data) {
      return reply.status(400).send({ success: false, message: 'File dokumen untuk pratinjau wajib disertakan.' });
    }

    const cleanFilename = sanitizeFilename(data.filename);
    const fileExt = path.extname(cleanFilename).toLowerCase();
    if (!(ALLOWED_DOCUMENT_EXTENSIONS as readonly string[]).includes(fileExt)) {
      return reply.status(400).send({
        success: false,
        message: `Tipe file '${fileExt}' tidak didukung untuk pratinjau.`
      });
    }

    let paperSize = 'A4';
    let orientation: 'portrait' | 'landscape' = 'portrait';
    const optionsField = (data.fields as any)?.options;
    if (optionsField && optionsField.value) {
      try {
        const parsed = JSON.parse(optionsField.value);
        if (typeof parsed.paperSize === 'string') paperSize = parsed.paperSize;
        if (parsed.orientation === 'landscape') orientation = 'landscape';
      } catch {}
    }

    const rawBuffer = await data.toBuffer();
    const sigCheck = validateFileSignature(rawBuffer, fileExt);
    if (!sigCheck.valid) {
      return reply.status(400).send({ success: false, message: sigCheck.reason });
    }

    try {
      const converted = await convertToPdf(rawBuffer, fileExt, uploadDir, { paperSize, orientation });
      reply.header('Content-Type', 'application/pdf');
      reply.header('Cache-Control', 'no-store');
      reply.header('X-Preview-Pages', String(converted.pagesCount));
      reply.header('X-Preview-Engine', converted.engine || 'builtin');
      return reply.send(converted.pdfBuffer);
    } catch (err: any) {
      if (err instanceof ConverterError) {
        return reply.status(err.statusCode).send({
          success: false,
          fallbackClient: err.statusCode === 422,
          message: err.message
        });
      }
      return reply.status(422).send({
        success: false,
        fallbackClient: true,
        message: `Pratinjau server gagal memproses dokumen: ${err?.message || 'File tidak dapat dikonversi'}`
      });
    }
  });

  app.post(
    '/api/v1/printers/:id/print',
    { preHandler: [(app as any).authenticate, enforceOnlineGuestPolicy] },
    async (req: any, reply) => {
      const { id: printerId } = req.params;
      const printer = await printerService.getPrinterById(printerId);
      if (!printer) {
        return reply.status(404).send({ success: false, message: `Printer '${printerId}' tidak ditemukan.` });
      }

      const db = getDatabase();
      const dbPrinter = ensurePrinterInDb(printer);

      const authz = authorizePrintDispatch(req.user, dbPrinter, printer.displayName);
      if (!authz.allowed) {
        return reply.status(authz.status).send({ success: false, message: authz.message });
      }
      const settings = authz.settings;

      // Check quota upfront
      const quota = ensureFreshQuota(req.user.id);
      if (quota && quota.period_type !== 'unlimited' && quota.used_pages >= quota.max_pages) {
        return reply.status(403).send({
          success: false,
          message: `Kuota cetak Anda (${quota.used_pages}/${quota.max_pages} halaman) telah habis. Hubungi Admin untuk reset kuota.`
        });
      }

      const data = await req.file();
      if (!data) {
        return reply.status(400).send({ success: false, message: 'File dokumen cetak wajib disertakan.' });
      }

      const cleanFilename = sanitizeFilename(data.filename);
      const fileExt = path.extname(cleanFilename).toLowerCase();
      if (!(ALLOWED_DOCUMENT_EXTENSIONS as readonly string[]).includes(fileExt)) {
        return reply.status(400).send({
          success: false,
          message: `Tipe file '${fileExt}' tidak didukung.`
        });
      }

      let printOptions: PrintJobOptions = {
        copies: 1,
        paperSize: 'A4',
        orientation: 'portrait',
        colorMode: 'color',
        duplex: 'simplex',
        scale: 100,
        priority: 'normal'
      };

      const optionsField = (data.fields as any)?.options;
      if (optionsField && optionsField.value) {
        try {
          const parsed = JSON.parse(optionsField.value);
          printOptions = { ...printOptions, ...parsed };
        } catch {}
      }

      // Non-admins cannot escalate job priority above normal
      if (req.user.role !== 'admin') {
        printOptions.priority = 'normal';
      } else if (printOptions.priority && !['low', 'normal', 'high', 'urgent'].includes(printOptions.priority)) {
        printOptions.priority = 'normal';
      }

      if (printOptions.paperSize && !isValidPaperSize(printOptions.paperSize)) {
        return reply.status(400).send({ success: false, message: 'Ukuran kertas tidak valid.' });
      }
      if (printOptions.pageRange && !isValidPageRange(printOptions.pageRange)) {
        return reply.status(400).send({ success: false, message: 'Format rentang halaman tidak valid.' });
      }
      printOptions.orientation = printOptions.orientation === 'landscape' ? 'landscape' : 'portrait';
      printOptions.colorMode = printOptions.colorMode === 'monochrome' ? 'monochrome' : 'color';
      printOptions.duplex =
        printOptions.duplex === 'duplex_long' || printOptions.duplex === 'duplex_short'
          ? printOptions.duplex
          : 'simplex';
      printOptions.scale = Math.min(Math.max(Number(printOptions.scale) || 100, 50), 150);

      const rawBuffer = await data.toBuffer();
      const sigCheck = validateFileSignature(rawBuffer, fileExt);
      if (!sigCheck.valid) {
        logAudit({
          userId: req.user.id,
          action: 'print.rejected.invalid_file',
          details: { fileName: cleanFilename, reason: sigCheck.reason },
          ipAddress: req.ip
        });
        return reply.status(400).send({ success: false, message: sigCheck.reason });
      }

      let finalBuffer: Buffer;
      let pagesCount = 1;
      try {
        const converted = await convertToPdf(rawBuffer, fileExt, uploadDir, {
          paperSize: printOptions.paperSize,
          orientation: printOptions.orientation
        });
        finalBuffer = converted.pdfBuffer;
        pagesCount = converted.pagesCount;
      } catch (err: any) {
        if (err instanceof ConverterError) {
          return reply.status(err.statusCode).send({ success: false, message: err.message });
        }
        return reply.status(400).send({ success: false, message: `Gagal memproses berkas: ${err.message || 'File rusak'}` });
      }

      const copies = Math.min(Math.max(Math.floor(Number(printOptions.copies) || 1), 1), 99);
      const totalPagesToDeduct = copies * pagesCount;

      // Determine initial workflow state (Secure Print PIN vs Guest Approval vs Direct Queue)
      const isHeldForPin = Boolean(printOptions.holdForPin || (printOptions.pinCode && printOptions.pinCode.trim().length > 0));
      const pinCode = isHeldForPin ? String(printOptions.pinCode || '').trim() : null;
      if (isHeldForPin && (!pinCode || !/^\d{4,6}$/.test(pinCode))) {
        return reply.status(400).send({ success: false, message: 'Secure Print memerlukan kode PIN 4 sampai 6 digit angka.' });
      }

      const needsGuestApproval = !isHeldForPin && req.user.role === 'guest' && settings.requireGuestApproval;
      const initialStatus = isHeldForPin ? 'held_for_pin' : needsGuestApproval ? 'pending_approval' : 'queued';

      // Atomically reserve quota for immediately queued jobs to prevent TOCTOU bypass
      let quotaReserved = false;
      if (initialStatus === 'queued') {
        const reserved = reserveQuotaPages(req.user.id, totalPagesToDeduct);
        if (!reserved.ok) {
          const q = reserved.quota;
          return reply.status(403).send({
            success: false,
            message: `Kuota cetak Anda (${q?.used_pages ?? 0}/${q?.max_pages ?? 0}) tidak mencukupi untuk mencetak ${totalPagesToDeduct} halaman.`
          });
        }
        quotaReserved = true;
      } else if (quota && quota.period_type !== 'unlimited' && quota.used_pages + totalPagesToDeduct > quota.max_pages) {
        return reply.status(403).send({
          success: false,
          message: `Kuota cetak Anda (${quota.used_pages}/${quota.max_pages}) tidak mencukupi untuk mencetak ${totalPagesToDeduct} halaman.`
        });
      }

      const jobId = `job-${Date.now()}-${uuidv4().slice(0, 8)}`;
      const savedFilePath = path.join(uploadDir, `${jobId}.pdf`);
      try {
        await fs.promises.writeFile(savedFilePath, finalBuffer);

        db.prepare(`
          INSERT INTO print_jobs (
            id, user_id, printer_id, file_name, file_path, file_size,
            pages_count, copies, color_mode, duplex, paper_size, orientation,
            page_range, scale, priority, status, pin_code
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          jobId,
          req.user.id,
          dbPrinter.id,
          cleanFilename,
          savedFilePath,
          finalBuffer.length,
          pagesCount,
          copies,
          printOptions.colorMode || 'color',
          printOptions.duplex || 'simplex',
          printOptions.paperSize || 'A4',
          printOptions.orientation || 'portrait',
          printOptions.pageRange || null,
          printOptions.scale || 100,
          printOptions.priority || 'normal',
          initialStatus,
          pinCode
        );
      } catch (err) {
        if (quotaReserved) {
          refundQuotaPages(req.user.id, totalPagesToDeduct);
        }
        try {
          if (fs.existsSync(savedFilePath)) fs.unlinkSync(savedFilePath);
        } catch {}
        throw err;
      }

      const insertedJob = serializePrintJob(db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(jobId));
      eventBus.emitEvent('job:created', insertedJob, req.user.id);

      if (initialStatus === 'held_for_pin') {
        return {
          success: true,
          message: 'Dokumen ditahan (Secure Print). Masukkan PIN pada tab Antrean untuk mencetak.',
          job: insertedJob
        };
      }

      if (initialStatus === 'pending_approval') {
        eventBus.emitEvent('approval:needed', insertedJob, req.user.id);
        return {
          success: true,
          message: 'Dokumen tamu menunggu persetujuan Admin sebelum dicetak.',
          job: insertedJob
        };
      }

      const execPromise = queueWorker.enqueueExecution(dbPrinter.id, jobId, printOptions.priority || 'normal', quotaReserved);
      execPromise.catch(() => {});

      const isAsync = (req.query as any)?.async === '1' || (printOptions as any).async === true;
      if (isAsync) {
        return {
          success: true,
          queued: true,
          message: 'Dokumen masuk antrean cetak dan sedang diproses.',
          job: insertedJob
        };
      }

      const RACE_TIMEOUT_MS = 12_000;
      const raceToken = Symbol('timeout');
      let timer: NodeJS.Timeout | null = null;
      const raceResult = await Promise.race([
        execPromise,
        new Promise<typeof raceToken>((resolve) => {
          timer = setTimeout(() => resolve(raceToken), RACE_TIMEOUT_MS);
          timer.unref?.();
        })
      ]);
      if (timer) clearTimeout(timer);

      if (raceResult === raceToken) {
        const latestJob = serializePrintJob(db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(jobId)) || insertedJob;
        return {
          success: true,
          queued: true,
          message: 'Dokumen sedang diproses di antrean printer PC Host.',
          job: latestJob
        };
      }

      const execResult = raceResult;
      if (execResult.success) {
        return {
          success: true,
          message: execResult.message || 'Dokumen berhasil dikirim ke printer.',
          job: execResult.job
        };
      }

      return reply.status(500).send({
        success: false,
        message: execResult.message || 'Terjadi kesalahan saat mencetak dokumen.',
        jobId
      });
    }
  );
}
