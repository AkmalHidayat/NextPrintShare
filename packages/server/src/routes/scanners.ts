import { FastifyInstance } from 'fastify';
import { v4 as uuidv4 } from 'uuid';
import path from 'node:path';
import fs from 'node:fs';
import { PrintJobOptions, ScanJobOptions } from '@nextprintshare/common';
import { IScannerService } from '../hal/scanners/index.js';
import { IPrinterService } from '../hal/printers/index.js';
import { getDatabase, refundQuotaPages, reserveQuotaPages } from '../db/index.js';
import {
  enforceOnlineGuestPolicy,
  isValidPaperSize,
  sanitizeFilename,
  serializePrintJob
} from '../middleware/security.js';
import { convertToPdf, mergePdfBuffers } from '../services/converter.js';
import { PrintQueueWorker } from '../services/queue.js';
import { authorizePrintDispatch, ensurePrinterInDb } from './printers.js';
import { logAudit } from '../services/audit.js';
import { eventBus } from '../services/events.js';

export function registerScannerRoutes(
  app: FastifyInstance,
  scannerService: IScannerService,
  printerService: IPrinterService,
  queueWorker: PrintQueueWorker,
  scansDir: string,
  uploadDir: string
) {
  app.get('/api/v1/scanners', { preHandler: [(app as any).authenticate] }, async () => {
    const osScanners = await scannerService.getScanners();
    const db = getDatabase();

    const dbScanners = db.prepare('SELECT * FROM scanners').all() as any[];
    const dbMap = new Map<string, any>(dbScanners.map(s => [s.system_name.toLowerCase(), s]));

    for (const s of osScanners) {
      const existing = dbMap.get(s.systemName.toLowerCase());
      if (!existing) {
        db.prepare(`
          INSERT INTO scanners (id, system_name, display_name, is_enabled, capabilities_json, status, last_seen)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          s.id,
          s.systemName,
          s.displayName,
          s.isEnabled ? 1 : 0,
          JSON.stringify(s.capabilities),
          s.status,
          s.lastSeen
        );
      } else {
        s.isEnabled = existing.is_enabled === 1;
        s.id = existing.id;
      }
    }

    return { success: true, scanners: osScanners };
  });

  app.put('/api/v1/scanners/:id/toggle', { preHandler: [(app as any).authenticate] }, async (req: any, reply) => {
    if (req.user.role !== 'admin') {
      return reply.status(403).send({ success: false, message: 'Hanya admin yang boleh mengubah status scanner.' });
    }

    const { id } = req.params;
    const { isEnabled } = (req.body as any) || {};
    const db = getDatabase();

    db.prepare('UPDATE scanners SET is_enabled = ? WHERE id = ?').run(isEnabled ? 1 : 0, id);
    logAudit({ userId: req.user.id, action: 'scanner.toggle', details: { scannerId: id, isEnabled: Boolean(isEnabled) }, ipAddress: req.ip });
    eventBus.emitEvent('scanner:updated', { id, isEnabled: Boolean(isEnabled) });

    return { success: true, message: `Status scanner diperbarui menjadi ${isEnabled ? 'Aktif' : 'Nonaktif'}` };
  });

  app.post(
    '/api/v1/scanners/:id/scan',
    { preHandler: [(app as any).authenticate, enforceOnlineGuestPolicy] },
    async (req: any, reply) => {
      const db = getDatabase();
      const dbUser = db.prepare('SELECT can_scan FROM users WHERE id = ?').get(req.user.id) as { can_scan?: number } | undefined;
      if (req.user.role !== 'admin' && dbUser && dbUser.can_scan === 0) {
        return reply.status(403).send({ success: false, message: 'Akun Anda tidak memiliki izin menggunakan scanner.' });
      }

      const { id: scannerId } = req.params;
      const scanner = await scannerService.getScannerById(scannerId);
      if (!scanner) {
        return reply.status(404).send({ success: false, message: `Scanner '${scannerId}' tidak ditemukan.` });
      }

      let dbScanner = db.prepare('SELECT id, is_enabled FROM scanners WHERE id = ? OR system_name = ?').get(scannerId, scanner.systemName) as any;
      if (!dbScanner) {
        db.prepare(`
          INSERT INTO scanners (id, system_name, display_name, is_enabled, capabilities_json, status, last_seen)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          scanner.id,
          scanner.systemName,
          scanner.displayName,
          scanner.isEnabled ? 1 : 0,
          JSON.stringify(scanner.capabilities),
          scanner.status,
          scanner.lastSeen
        );
        dbScanner = { id: scanner.id, is_enabled: 1 };
      }

      if (dbScanner.is_enabled === 0) {
        return reply.status(400).send({ success: false, message: `Scanner '${scanner.displayName}' sedang dinonaktifkan.` });
      }

      const { resolutionDpi, colorMode, outputFormat, source, appendToJobId } = (req.body as any) || {};
      const parsedDpi = Number(resolutionDpi);
      const validDpi = [75, 150, 300, 600, 1200].includes(parsedDpi) ? parsedDpi : 300;
      const validColor = ['color', 'grayscale', 'monochrome'].includes(colorMode) ? colorMode : 'color';
      const validFormat = ['pdf', 'png', 'jpg'].includes(outputFormat) ? outputFormat : 'pdf';
      const validSource = source === 'adf' ? 'adf' : 'flatbed';

      const scanOptions: ScanJobOptions = {
        resolutionDpi: validDpi,
        colorMode: validColor,
        outputFormat: appendToJobId ? 'pdf' : validFormat,
        source: validSource
      };

      const scanResult = await scannerService.scanDocument(scanner.id, scanOptions, scansDir);
      if (!scanResult.success || !scanResult.filePath) {
        return reply.status(500).send({
          success: false,
          message: scanResult.message || 'Gagal memindai dokumen'
        });
      }

      // Multi-page PDF append support
      if (appendToJobId) {
        const existingJob = db.prepare('SELECT * FROM scan_jobs WHERE id = ?').get(appendToJobId) as any;
        if (!existingJob || !fs.existsSync(existingJob.file_path)) {
          return reply.status(404).send({ success: false, message: 'Sesi scan multi-halaman sebelumnya tidak ditemukan.' });
        }
        if (req.user.role !== 'admin' && existingJob.user_id !== req.user.id) {
          return reply.status(403).send({ success: false, message: 'Tidak berhak mengubah sesi scan ini.' });
        }

        const existingBuf = fs.readFileSync(existingJob.file_path);
        const newBuf = fs.readFileSync(scanResult.filePath);
        const mergedBuf = await mergePdfBuffers([existingBuf, newBuf]);
        fs.writeFileSync(existingJob.file_path, mergedBuf);
        try {
          if (scanResult.filePath !== existingJob.file_path) {
            fs.unlinkSync(scanResult.filePath);
          }
        } catch {}

        db.prepare('UPDATE scan_jobs SET file_size = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ?').run(mergedBuf.length, existingJob.id);

        const payload = {
          success: true,
          message: 'Halaman baru berhasil ditambahkan ke dokumen PDF.',
          jobId: existingJob.id,
          downloadUrl: `/api/v1/scanners/jobs/${existingJob.id}/download`,
          fileSize: mergedBuf.length,
          format: 'pdf'
        };
        eventBus.emitEvent('scan:created', payload, req.user.id);
        return payload;
      }

      const jobId = `scan-${Date.now()}-${uuidv4().slice(0, 8)}`;
      const stat = fs.statSync(scanResult.filePath);

      db.prepare(`
        INSERT INTO scan_jobs (
          id, user_id, scanner_id, resolution_dpi, color_mode, output_format, file_path, file_size, status, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      `).run(
        jobId,
        req.user.id,
        dbScanner.id,
        scanOptions.resolutionDpi,
        scanOptions.colorMode,
        scanOptions.outputFormat,
        scanResult.filePath,
        stat.size,
        'completed'
      );

      const responsePayload = {
        success: true,
        message: 'Pemindaian dokumen berhasil.',
        jobId,
        downloadUrl: `/api/v1/scanners/jobs/${jobId}/download`,
        fileSize: stat.size,
        format: scanOptions.outputFormat
      };
      eventBus.emitEvent('scan:created', responsePayload, req.user.id);
      return responsePayload;
    }
  );

  app.get('/api/v1/jobs/scan', { preHandler: [(app as any).authenticate] }, async (req: any) => {
    const db = getDatabase();
    let rows: any[];

    if (req.user.role === 'admin') {
      rows = db
        .prepare(`
          SELECT sj.*, u.username as user_name, u.display_name as user_display_name, s.display_name as scanner_display_name
          FROM scan_jobs sj
          LEFT JOIN users u ON sj.user_id = u.id
          LEFT JOIN scanners s ON sj.scanner_id = s.id
          ORDER BY sj.created_at DESC, sj.rowid DESC
          LIMIT 50
        `)
        .all();
    } else {
      rows = db
        .prepare(`
          SELECT sj.*, u.username as user_name, u.display_name as user_display_name, s.display_name as scanner_display_name
          FROM scan_jobs sj
          LEFT JOIN users u ON sj.user_id = u.id
          LEFT JOIN scanners s ON sj.scanner_id = s.id
          WHERE sj.user_id = ?
          ORDER BY sj.created_at DESC, sj.rowid DESC
          LIMIT 50
        `)
        .all(req.user.id);
    }

    const jobs = rows.map(row => ({
      ...row,
      hasFile: Boolean(row.file_path && fs.existsSync(row.file_path)),
      downloadUrl: `/api/v1/scanners/jobs/${row.id}/download`
    }));

    return { success: true, jobs };
  });

  app.get(
    '/api/v1/scanners/jobs/:jobId/download',
    { preHandler: [(app as any).authenticateQueryOrHeader] },
    async (req: any, reply) => {
      const { jobId } = req.params;
      const db = getDatabase();
      const job = db.prepare('SELECT * FROM scan_jobs WHERE id = ?').get(jobId) as any;

      if (!job) {
        return reply.status(404).send({ success: false, message: 'Riwayat scan tidak ditemukan.' });
      }
      if (req.user.role !== 'admin' && job.user_id !== req.user.id) {
        return reply.status(403).send({ success: false, message: 'Anda tidak memiliki izin mengunduh berkas scan ini.' });
      }
      if (!fs.existsSync(job.file_path)) {
        return reply.status(404).send({ success: false, message: 'Berkas hasil scan tidak ditemukan atau sudah kadaluarsa.' });
      }

      const stream = fs.createReadStream(job.file_path);
      const ext = path.extname(job.file_path).toLowerCase() || `.${job.output_format}`;
      const contentType =
        ext === '.pdf' ? 'application/pdf' : ext === '.png' ? 'image/png' : ext === '.bmp' ? 'image/bmp' : 'image/jpeg';

      const safeDownloadName = sanitizeFilename(`scanned_${job.id}${ext}`);
      reply.header('Content-Type', contentType);
      reply.header('Content-Disposition', `inline; filename="${safeDownloadName}"`);
      return reply.send(stream);
    }
  );

  // Digital Photocopy: print scan output directly to any enabled printer
  app.post(
    '/api/v1/scanners/jobs/:jobId/print',
    { preHandler: [(app as any).authenticate, enforceOnlineGuestPolicy] },
    async (req: any, reply) => {
      const { jobId } = req.params;
      const { printerId, options } = (req.body as any) || {};

      if (!printerId) {
        return reply.status(400).send({ success: false, message: 'Target printer wajib dipilih untuk fotokopi digital.' });
      }

      const db = getDatabase();
      const scanJob = db.prepare('SELECT * FROM scan_jobs WHERE id = ?').get(jobId) as any;
      if (!scanJob || !fs.existsSync(scanJob.file_path)) {
        return reply.status(404).send({ success: false, message: 'Berkas hasil scan tidak ditemukan atau sudah kadaluarsa.' });
      }

      if (req.user.role !== 'admin' && scanJob.user_id !== req.user.id) {
        return reply.status(403).send({ success: false, message: 'Anda tidak berhak mencetak hasil scan milik pengguna lain.' });
      }

      const printer = await printerService.getPrinterById(printerId);
      if (!printer) {
        return reply.status(404).send({ success: false, message: `Printer '${printerId}' tidak ditemukan.` });
      }
      const dbPrinter = ensurePrinterInDb(printer);
      const authz = authorizePrintDispatch(req.user, dbPrinter, printer.displayName);
      if (!authz.allowed) {
        return reply.status(authz.status).send({ success: false, message: authz.message });
      }

      if (options?.paperSize && !isValidPaperSize(options.paperSize)) {
        return reply.status(400).send({ success: false, message: 'Ukuran kertas tidak valid.' });
      }

      const printOptions: PrintJobOptions = {
        copies: Math.min(Math.max(Math.floor(Number(options?.copies) || 1), 1), 99),
        paperSize: options?.paperSize || 'A4',
        orientation: options?.orientation === 'landscape' ? 'landscape' : 'portrait',
        colorMode: options?.colorMode === 'monochrome' ? 'monochrome' : 'color',
        duplex:
          options?.duplex === 'duplex_long' || options?.duplex === 'duplex_short' ? options.duplex : 'simplex',
        scale: Math.min(Math.max(Number(options?.scale) || 100, 50), 150)
      };

      const scanBuffer = await fs.promises.readFile(scanJob.file_path);
      const ext = path.extname(scanJob.file_path).toLowerCase() || `.${scanJob.output_format}`;
      const { pdfBuffer, pagesCount } = await convertToPdf(scanBuffer, ext, uploadDir, {
        paperSize: printOptions.paperSize,
        orientation: printOptions.orientation
      });

      const needsGuestApproval = req.user.role === 'guest' && authz.settings.requireGuestApproval;
      const initialStatus = needsGuestApproval ? 'pending_approval' : 'queued';
      const totalNeeded = printOptions.copies * pagesCount;

      let quotaReserved = false;
      if (initialStatus === 'queued') {
        const reserved = reserveQuotaPages(req.user.id, totalNeeded);
        if (!reserved.ok) {
          return reply.status(403).send({ success: false, message: 'Kuota cetak Anda tidak mencukupi untuk fotokopi digital.' });
        }
        quotaReserved = true;
      }

      const printJobId = `job-${Date.now()}-${uuidv4().slice(0, 8)}`;
      const savedPath = path.join(uploadDir, `${printJobId}.pdf`);
      try {
        await fs.promises.writeFile(savedPath, pdfBuffer);

        db.prepare(`
          INSERT INTO print_jobs (
            id, user_id, printer_id, file_name, file_path, file_size,
            pages_count, copies, color_mode, duplex, paper_size, orientation, scale, priority, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'normal', ?)
        `).run(
          printJobId,
          req.user.id,
          dbPrinter.id,
          `Fotokopi_${scanJob.id}.pdf`,
          savedPath,
          pdfBuffer.length,
          pagesCount,
          printOptions.copies,
          printOptions.colorMode,
          printOptions.duplex,
          printOptions.paperSize,
          printOptions.orientation,
          printOptions.scale || 100,
          initialStatus
        );
      } catch (err) {
        if (quotaReserved) refundQuotaPages(req.user.id, totalNeeded);
        try {
          if (fs.existsSync(savedPath)) fs.unlinkSync(savedPath);
        } catch {}
        throw err;
      }

      if (initialStatus === 'pending_approval') {
        const pendingJob = serializePrintJob(db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(printJobId));
        eventBus.emitEvent('approval:needed', pendingJob, req.user.id);
        return {
          success: true,
          message: 'Fotokopi digital tamu menunggu persetujuan Admin sebelum dicetak.',
          job: pendingJob
        };
      }

      const execResult = await queueWorker.enqueueExecution(dbPrinter.id, printJobId, 'normal', quotaReserved);
      if (execResult.success) {
        logAudit({ userId: req.user.id, action: 'scan.photocopy', details: { scanJobId: jobId, printJobId }, ipAddress: req.ip });
        return { success: true, message: `Fotokopi digital berhasil dicetak ke '${printer.displayName}'.`, job: execResult.job };
      }

      return reply.status(500).send({ success: false, message: execResult.message || 'Gagal mencetak fotokopi digital.' });
    }
  );
}
