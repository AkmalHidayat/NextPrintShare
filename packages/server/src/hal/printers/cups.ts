import { Printer, PrintJobOptions, HardwareStatus } from '@nextprintshare/common';
import { IPrinterService, PrintResult } from './interface.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import { isValidPageRange, isValidPaperSize } from '../../middleware/security.js';

const execFileAsync = promisify(execFile);

export class CupsPrinterService implements IPrinterService {
  async getPrinters(): Promise<Printer[]> {
    try {
      const { stdout: pOut } = await execFileAsync('lpstat', ['-p', '-d']).catch(() => ({ stdout: '' }));
      if (!pOut) return [];

      const lines = pOut.split('\n');
      let defaultPrinter = '';
      const printerNames: string[] = [];

      for (const line of lines) {
        if (line.startsWith('system default destination:')) {
          defaultPrinter = line.replace('system default destination:', '').trim();
        } else if (line.startsWith('printer ')) {
          const match = line.match(/^printer\s+([^\s]+)/);
          if (match && match[1]) {
            printerNames.push(match[1]);
          }
        }
      }

      return printerNames.map(name => ({
        id: crypto.createHash('sha256').update(name).digest('hex').slice(0, 16),
        systemName: name,
        displayName: name.replace(/_/g, ' '),
        isEnabled: true,
        isDefault: name === defaultPrinter,
        status: 'idle' as HardwareStatus,
        statusMessage: 'Ready (CUPS)',
        capabilities: {
          supportsColor: true,
          supportsDuplex: true,
          paperSizes: ['A4', 'Letter', 'Legal'],
          copiesMax: 99
        },
        lastSeen: new Date().toISOString()
      }));
    } catch (err: any) {
      console.error('Error fetching CUPS printers:', err);
      return [];
    }
  }

  async getPrinterById(id: string): Promise<Printer | null> {
    const printers = await this.getPrinters();
    return printers.find(p => p.id === id || p.systemName.toLowerCase() === id.toLowerCase()) || null;
  }

  async printPdf(printerId: string, pdfPath: string, options: PrintJobOptions): Promise<PrintResult> {
    const printer = await this.getPrinterById(printerId);
    if (!printer) {
      return { success: false, message: `CUPS printer '${printerId}' not found.` };
    }

    if (options.paperSize && !isValidPaperSize(options.paperSize)) {
      return { success: false, message: 'Ukuran kertas tidak valid.' };
    }
    if (options.pageRange && !isValidPageRange(options.pageRange)) {
      return { success: false, message: 'Rentang halaman tidak valid.' };
    }

    try {
      const args: string[] = ['-d', printer.systemName];
      const copies = Math.min(Math.max(Math.floor(Number(options.copies) || 1), 1), 99);

      if (copies > 1) {
        args.push('-n', copies.toString());
      }
      if (options.pageRange && options.pageRange.trim()) {
        args.push('-P', options.pageRange.trim());
      }
      if (options.paperSize && options.paperSize.trim()) {
        args.push('-o', `media=${options.paperSize.trim()}`);
      }
      if (options.orientation === 'landscape') {
        args.push('-o', 'landscape');
      }
      if (options.colorMode === 'monochrome') {
        args.push('-o', 'ColorModel=KGray');
      }
      if (options.duplex === 'duplex_long') {
        args.push('-o', 'sides=two-sided-long-edge');
      } else if (options.duplex === 'duplex_short') {
        args.push('-o', 'sides=two-sided-short-edge');
      } else if (options.duplex === 'simplex') {
        args.push('-o', 'sides=one-sided');
      }

      args.push('--', pdfPath);
      const { stdout } = await execFileAsync('lp', args, { timeout: 30000 });

      return {
        success: true,
        jobId: stdout.trim(),
        message: `CUPS Job queued: ${stdout.trim()}`
      };
    } catch (err: any) {
      return {
        success: false,
        message: `CUPS Print error: ${err.message || String(err)}`
      };
    }
  }
}
