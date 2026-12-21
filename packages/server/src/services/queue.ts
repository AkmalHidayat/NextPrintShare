import { AccessSchedule, PrintJobOptions, PrintJobPriority } from '@nextprintshare/common';
import { ensureFreshQuota, getDatabase, refundQuotaPages } from '../db/index.js';
import { IPrinterService } from '../hal/printers/index.js';
import { serializePrintJob } from '../middleware/security.js';
import { logAudit } from './audit.js';
import { eventBus } from './events.js';

const PRIORITY_WEIGHT: Record<PrintJobPriority, number> = {
  urgent: 4,
  high: 3,
  normal: 2,
  low: 1
};

export function isWithinAccessSchedule(schedule: AccessSchedule, now = new Date()): boolean {
  if (!schedule.enabled) return true;

  const day = now.getDay();
  if (!schedule.days.includes(day)) {
    return false;
  }

  const [startH, startM] = schedule.startTime.split(':').map(Number);
  const [endH, endM] = schedule.endTime.split(':').map(Number);
  if ([startH, startM, endH, endM].some(n => Number.isNaN(n))) {
    return true;
  }

  const currentMins = now.getHours() * 60 + now.getMinutes();
  const startMins = startH * 60 + startM;
  const endMins = endH * 60 + endM;

  if (endMins >= startMins) {
    return currentMins >= startMins && currentMins <= endMins;
  }
  // Overnight window (e.g. 22:00 - 06:00)
  return currentMins >= startMins || currentMins <= endMins;
}

interface PendingTask {
  jobId: string;
  priority: number;
  createdAt: number;
  run: () => Promise<any>;
  resolve: (val: any) => void;
  reject: (err: any) => void;
}

export class PrintQueueWorker {
  private printerQueues = new Map<string, PendingTask[]>();
  private runningPrinters = new Set<string>();

  constructor(private printerService: IPrinterService) {}

  enqueueExecution(
    printerId: string,
    jobId: string,
    priority: PrintJobPriority = 'normal',
    quotaAlreadyReserved = false
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      const queue = this.printerQueues.get(printerId) || [];
      queue.push({
        jobId,
        priority: PRIORITY_WEIGHT[priority] || 2,
        createdAt: Date.now(),
        run: () => this.executeJob(jobId, quotaAlreadyReserved),
        resolve,
        reject
      });

      // Higher priority first, FIFO for equal priority
      queue.sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt);
      this.printerQueues.set(printerId, queue);
      void this.drainPrinter(printerId);
    });
  }

  private async drainPrinter(printerId: string): Promise<void> {
    if (this.runningPrinters.has(printerId)) return;
    this.runningPrinters.add(printerId);

    try {
      while (true) {
        const queue = this.printerQueues.get(printerId);
        if (!queue || queue.length === 0) break;
        const next = queue.shift()!;
        try {
          const result = await next.run();
          next.resolve(result);
        } catch (err) {
          next.reject(err);
        }
      }
    } finally {
      this.runningPrinters.delete(printerId);
    }
  }

  async executeJob(
    jobId: string,
    quotaAlreadyReserved = false
  ): Promise<{ success: boolean; message?: string; job: any }> {
    const db = getDatabase();
    const job = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(jobId) as any;

    if (!job) {
      return { success: false, message: 'Job tidak ditemukan.', job: null };
    }

    const pagesToCharge = (job.copies || 1) * (job.pages_count || 1);

    if (job.status === 'cancelled') {
      if (quotaAlreadyReserved) {
        refundQuotaPages(job.user_id, pagesToCharge);
      }
      return { success: false, message: 'Job sudah dibatalkan.', job: serializePrintJob(job) };
    }

    db.prepare("UPDATE print_jobs SET status = 'processing' WHERE id = ?").run(jobId);
    eventBus.emitEvent('job:updated', { id: jobId, status: 'processing', printerId: job.printer_id }, job.user_id);

    const options: PrintJobOptions = {
      copies: job.copies || 1,
      paperSize: job.paper_size || 'A4',
      orientation: (job.orientation as any) || 'portrait',
      colorMode: (job.color_mode as any) || 'color',
      duplex: (job.duplex as any) || 'simplex',
      pageRange: job.page_range || undefined,
      scale: job.scale || 100
    };

    const result = await this.printerService.printPdf(job.printer_id, job.file_path, options);

    if (result.success) {
      db.prepare("UPDATE print_jobs SET status = 'completed', finished_at = CURRENT_TIMESTAMP WHERE id = ?").run(jobId);

      // Deduct quota upon completion only if not already reserved at enqueue time
      if (!quotaAlreadyReserved) {
        const quota = ensureFreshQuota(job.user_id);
        if (quota && quota.period_type !== 'unlimited') {
          db.prepare('UPDATE quotas SET used_pages = used_pages + ? WHERE user_id = ?').run(pagesToCharge, job.user_id);
        }
      }

      const completed = serializePrintJob(db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(jobId));
      eventBus.emitEvent('job:updated', completed, job.user_id);

      return {
        success: true,
        message: result.message || 'Dokumen berhasil dikirim ke printer.',
        job: completed
      };
    }

    if (quotaAlreadyReserved) {
      refundQuotaPages(job.user_id, pagesToCharge);
    }

    db.prepare("UPDATE print_jobs SET status = 'failed', error_message = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(result.message || 'Gagal mencetak dokumen', jobId);

    const failed = serializePrintJob(db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(jobId));
    eventBus.emitEvent('job:updated', failed, job.user_id);
    logAudit({
      userId: job.user_id,
      action: 'print.failed',
      details: { jobId, printerId: job.printer_id, error: result.message }
    });

    return {
      success: false,
      message: result.message || 'Terjadi kesalahan saat mencetak dokumen.',
      job: failed
    };
  }
}
