import { Scanner, ScanJobOptions } from '@nextprintshare/common';

export interface ScanResult {
  success: boolean;
  jobId?: string;
  filePath?: string;
  buffer?: Buffer;
  format?: string;
  message?: string;
}

export interface IScannerService {
  /**
   * Get the list of all scanners detected on the host.
   */
  getScanners(): Promise<Scanner[]>;

  /**
   * Get a single scanner by ID or system name.
   */
  getScannerById(id: string): Promise<Scanner | null>;

  /**
   * Execute document scanning with requested resolution, color mode, and output format.
   */
  scanDocument(scannerId: string, options: ScanJobOptions, outputDir: string): Promise<ScanResult>;
}
