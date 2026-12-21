import { Printer, PrintJobOptions, HardwareStatus } from '@nextprintshare/common';
import { IPrinterService, PrintResult } from './interface.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import * as ptpModule from 'pdf-to-printer';
import { toPowerShellEncodedCommand } from '../../middleware/security.js';

const execFileAsync = promisify(execFile);

function getPtp(): any {
  const p = ptpModule as any;
  if (p && typeof p.getPrinters === 'function') return p;
  if (p?.default && typeof p.default.getPrinters === 'function') return p.default;
  return null;
}

interface WindowsCimPrinter {
  Name: string;
  DriverName?: string;
  PortName?: string;
  PrinterStatus?: number;
  Default?: boolean;
  WorkOffline?: boolean;
}

export class WindowsPrinterService implements IPrinterService {
  private cachedPrinters: Printer[] | null = null;
  private cacheTimestamp = 0;
  private readonly CACHE_TTL_MS = 15_000;

  /**
   * Fetches detailed printer list by combining pdf-to-printer and PowerShell CIM query.
   */
  async getPrinters(forceRefresh = false): Promise<Printer[]> {
    if (!forceRefresh && this.cachedPrinters && this.cachedPrinters.length > 0 && Date.now() - this.cacheTimestamp < this.CACHE_TTL_MS) {
      return this.cachedPrinters;
    }

    try {
      const ptp = getPtp();
      const [ptpPrinters, cimPrinters] = await Promise.all([
        ptp ? ptp.getPrinters().catch(() => []) : Promise.resolve([]),
        this.getCimPrinters()
      ]);

      const cimMap = new Map<string, WindowsCimPrinter>();
      for (const cp of cimPrinters) {
        cimMap.set(cp.Name.toLowerCase(), cp);
      }

      let result: Printer[];
      if (ptpPrinters.length > 0) {
        result = ptpPrinters.map((p: any) => {
          const cim = cimMap.get(p.name.toLowerCase());
          const isOffline = cim?.WorkOffline || false;
          const status = this.mapCimStatus(cim?.PrinterStatus, isOffline);

          return {
            id: crypto.createHash('sha256').update(p.deviceId || p.name).digest('hex').slice(0, 16),
            systemName: p.name,
            displayName: p.name,
            isEnabled: true,
            isDefault: cim?.Default || false,
            status,
            statusMessage: isOffline ? 'Printer Offline' : 'Ready',
            capabilities: {
              supportsColor: true,
              supportsDuplex: true,
              paperSizes: p.paperSizes && p.paperSizes.length > 0 ? p.paperSizes : ['A4', 'Letter'],
              copiesMax: 99
            },
            inkLevels: undefined,
            lastSeen: new Date().toISOString()
          };
        });
      } else {
        result = cimPrinters.map(cp => {
          const isOffline = cp.WorkOffline || false;
          return {
            id: crypto.createHash('sha256').update(cp.Name).digest('hex').slice(0, 16),
            systemName: cp.Name,
            displayName: cp.Name,
            isEnabled: true,
            isDefault: cp.Default || false,
            status: this.mapCimStatus(cp.PrinterStatus, isOffline),
            statusMessage: isOffline ? 'Printer Offline' : 'Ready',
            capabilities: {
              supportsColor: true,
              supportsDuplex: true,
              paperSizes: ['A4', 'Letter', 'Legal'],
              copiesMax: 99
            },
            lastSeen: new Date().toISOString()
          };
        });
      }

      if (result.length > 0) {
        this.cachedPrinters = result;
        this.cacheTimestamp = Date.now();
        return result;
      }

      return this.cachedPrinters && this.cachedPrinters.length > 0 ? this.cachedPrinters : [];
    } catch (err: any) {
      console.error('Error fetching Windows printers:', err);
      return this.cachedPrinters && this.cachedPrinters.length > 0 ? this.cachedPrinters : [];
    }
  }

  async getPrinterById(id: string): Promise<Printer | null> {
    const printers = await this.getPrinters(false);
    const found = printers.find(p => p.id === id || p.systemName.toLowerCase() === id.toLowerCase());
    if (found) return found;

    const refreshed = await this.getPrinters(true);
    return refreshed.find(p => p.id === id || p.systemName.toLowerCase() === id.toLowerCase()) || null;
  }

  async printPdf(printerId: string, pdfPath: string, options: PrintJobOptions): Promise<PrintResult> {
    const printer = await this.getPrinterById(printerId);
    if (!printer) {
      return { success: false, message: `Printer '${printerId}' not found on Windows host.` };
    }

    try {
      const ptpOptions: any = {
        printer: printer.systemName,
        copies: options.copies || 1,
        orientation: options.orientation || 'portrait'
      };

      if (options.pageRange) {
        ptpOptions.pages = options.pageRange;
      }

      if (options.paperSize) {
        ptpOptions.paperSize = options.paperSize;
      }

      if (options.colorMode === 'monochrome') {
        ptpOptions.monochrome = true;
      }

      if (options.duplex === 'duplex_long') {
        ptpOptions.side = 'duplex';
      } else if (options.duplex === 'duplex_short') {
        ptpOptions.side = 'duplexshort';
      } else if (options.duplex === 'simplex') {
        ptpOptions.side = 'simplex';
      }

      if (options.scale) {
        ptpOptions.scale = options.scale < 100 ? 'shrink' : 'fit';
      }

      const ptp = getPtp();
      if (ptp && typeof ptp.print === 'function') {
        await ptp.print(pdfPath, ptpOptions);
      } else {
        // Fallback: PowerShell Start-Process PrintTo via EncodedCommand (no cmd.exe shell)
        const psScript = `Start-Process -FilePath '${pdfPath.replace(/'/g, "''")}' -Verb PrintTo -ArgumentList '${printer.systemName.replace(/'/g, "''")}'`;
        await execFileAsync(
          'powershell',
          ['-NoProfile', '-NonInteractive', '-EncodedCommand', toPowerShellEncodedCommand(psScript)],
          { windowsHide: true, timeout: 30000 }
        );
      }

      return {
        success: true,
        jobId: `win-job-${Date.now()}`,
        message: `Print job dispatched successfully to '${printer.displayName}'`
      };
    } catch (err: any) {
      console.error(`Failed to print on Windows printer ${printer.displayName}:`, err);
      return {
        success: false,
        message: `Windows Print error: ${err.message || String(err)}`
      };
    }
  }

  private async getCimPrinters(): Promise<WindowsCimPrinter[]> {
    try {
      const psScript = 'Get-CimInstance Win32_Printer | Select-Object Name, DriverName, PortName, PrinterStatus, Default, WorkOffline | ConvertTo-Json -Compress';
      const { stdout } = await execFileAsync(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', toPowerShellEncodedCommand(psScript)],
        { windowsHide: true, timeout: 15000 }
      );
      if (!stdout || !stdout.trim()) return [];

      const parsed = JSON.parse(stdout.trim());
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      return [];
    }
  }

  private mapCimStatus(statusNum?: number, isOffline?: boolean): HardwareStatus {
    if (isOffline) return 'offline';
    switch (statusNum) {
      case 3: // Idle / Ready
        return 'idle';
      case 4: // Printing
        return 'busy';
      case 7: // Offline
        return 'offline';
      case 1: // Other
      case 2: // Unknown
        return 'idle';
      default:
        return 'idle';
    }
  }
}
