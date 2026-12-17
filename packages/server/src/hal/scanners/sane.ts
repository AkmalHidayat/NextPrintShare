import { Scanner, ScanJobOptions } from '@nextprintshare/common';
import { IScannerService, ScanResult } from './interface.js';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { MockScannerService } from './mock.js';

const execAsync = promisify(exec);

export class SaneScannerService implements IScannerService {
  private fallbackMock = new MockScannerService();

  async getScanners(): Promise<Scanner[]> {
    try {
      const { stdout } = await execAsync('scanimage -L').catch(() => ({ stdout: '' }));
      if (stdout && stdout.includes('device `')) {
        const matches = stdout.matchAll(/device `([^']+)' is a ([^\n]+)/g);
        const scanners: Scanner[] = [];

        for (const match of matches) {
          const deviceId = match[1];
          const description = match[2].trim();
          scanners.push({
            id: crypto.createHash('sha256').update(deviceId).digest('hex').slice(0, 16),
            systemName: deviceId,
            displayName: description,
            isEnabled: true,
            status: 'idle',
            capabilities: {
              resolutionsDpi: [150, 300, 600],
              colorModes: ['color', 'grayscale', 'monochrome'],
              formats: ['pdf', 'png', 'jpg'],
              sources: ['flatbed']
            },
            lastSeen: new Date().toISOString()
          });
        }
        if (scanners.length > 0) return scanners;
      }
    } catch {
      // Fallback
    }

    return this.fallbackMock.getScanners();
  }

  async getScannerById(id: string): Promise<Scanner | null> {
    const scanners = await this.getScanners();
    return scanners.find(s => s.id === id || s.systemName === id) || null;
  }

  async scanDocument(scannerId: string, options: ScanJobOptions, outputDir: string): Promise<ScanResult> {
    const scanner = await this.getScannerById(scannerId);
    if (!scanner) {
      return { success: false, message: `Scanner '${scannerId}' tidak ditemukan.` };
    }

    if (scanner.systemName.startsWith('Virtual_')) {
      return this.fallbackMock.scanDocument(scannerId, options, outputDir);
    }

    try {
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
      }

      const timestamp = Date.now();
      const format = options.outputFormat || 'png';
      const fileName = `sane_scan_${timestamp}.${format}`;
      const filePath = path.join(outputDir, fileName);

      const resolution = options.resolutionDpi || 300;
      const cmd = `scanimage -d "${scanner.systemName}" --resolution ${resolution} --format=${format === 'pdf' ? 'tiff' : format} > "${filePath}"`;
      await execAsync(cmd);

      return {
        success: true,
        jobId: `sane-${timestamp}`,
        filePath,
        format,
        message: 'Pemindaian via SANE berhasil'
      };
    } catch {
      return this.fallbackMock.scanDocument(scannerId, options, outputDir);
    }
  }
}
