import { Printer, PrintJobOptions } from '@nextprintshare/common';
import { IPrinterService, PrintResult } from './interface.js';

export class MockPrinterService implements IPrinterService {
  private printers: Printer[] = [
    {
      id: 'mock-printer-1',
      systemName: 'Virtual_PDF_Office',
      displayName: 'Virtual Office Printer (Color/Duplex)',
      isEnabled: true,
      isDefault: true,
      status: 'idle',
      capabilities: {
        supportsColor: true,
        supportsDuplex: true,
        paperSizes: ['A4', 'Letter', 'Legal'],
        copiesMax: 99
      },
      inkLevels: {
        black: 85,
        cyan: 70,
        magenta: 65,
        yellow: 90
      },
      lastSeen: new Date().toISOString()
    },
    {
      id: 'mock-printer-2',
      systemName: 'Virtual_Label_Printer',
      displayName: 'Virtual Monochrome Label Printer',
      isEnabled: true,
      isDefault: false,
      status: 'idle',
      capabilities: {
        supportsColor: false,
        supportsDuplex: false,
        paperSizes: ['A4', 'A6', 'Label'],
        copiesMax: 50
      },
      inkLevels: {
        black: 40
      },
      lastSeen: new Date().toISOString()
    }
  ];

  public lastPrintedJob?: {
    printerId: string;
    pdfPath: string;
    options: PrintJobOptions;
  };

  async getPrinters(): Promise<Printer[]> {
    return [...this.printers];
  }

  async getPrinterById(id: string): Promise<Printer | null> {
    const found = this.printers.find(p => p.id === id || p.systemName === id);
    return found ? { ...found } : null;
  }

  async printPdf(printerId: string, pdfPath: string, options: PrintJobOptions): Promise<PrintResult> {
    const printer = await this.getPrinterById(printerId);
    if (!printer) {
      return { success: false, message: `Printer with ID ${printerId} not found.` };
    }

    if (!printer.isEnabled) {
      return { success: false, message: `Printer ${printer.displayName} is currently disabled.` };
    }

    this.lastPrintedJob = { printerId, pdfPath, options };
    return {
      success: true,
      jobId: `mock-job-${Date.now()}`,
      message: `Successfully printed to ${printer.displayName}`
    };
  }

  async cancelJob(osJobId: string): Promise<boolean> {
    return true;
  }
}
