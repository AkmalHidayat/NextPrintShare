import { Printer, PrintJobOptions } from '@nextprintshare/common';

export interface PrintResult {
  success: boolean;
  jobId?: string;
  message?: string;
}

export interface IPrinterService {
  /**
   * Get the list of all printers installed on the OS host.
   */
  getPrinters(forceRefresh?: boolean): Promise<Printer[]>;

  /**
   * Get a single printer by its ID or system name.
   */
  getPrinterById(id: string): Promise<Printer | null>;

  /**
   * Print a PDF file to the specified target printer with provided print options.
   */
  printPdf(printerId: string, pdfPath: string, options: PrintJobOptions): Promise<PrintResult>;

  /**
   * Optional method to cancel a print job in the OS print queue.
   */
  cancelJob?(osJobId: string): Promise<boolean>;
}
