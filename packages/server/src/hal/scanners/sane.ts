import { Scanner, ScanJobOptions } from '@nextprintshare/common';
import { IScannerService, ScanResult } from './interface.js';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { MockScannerService } from './mock.js';
import { convertToPdf } from '../../services/converter.js';

const execFileAsync = promisify(execFile);
const ALLOWED_DPI = new Set([75, 150, 300, 600, 1200]);
const ALLOWED_FORMATS = new Set(['pdf', 'png', 'jpg']);

export class SaneScannerService implements IScannerService {
  private fallbackMock = new MockScannerService();

  async getScanners(): Promise<Scanner[]> {
    try {
      const { stdout } = await execFileAsync('scanimage', ['-L'], { timeout: 10000 }).catch(() => ({ stdout: '' }));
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

    const format = ALLOWED_FORMATS.has(options.outputFormat) ? options.outputFormat : 'pdf';
    const rawDpi = Number(options.resolutionDpi);
    const resolution = ALLOWED_DPI.has(rawDpi) ? rawDpi : 300;
    const saneMode =
      options.colorMode === 'monochrome' ? 'Lineart' : options.colorMode === 'grayscale' ? 'Gray' : 'Color';

    try {
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
      }

      const timestamp = Date.now();
      const saneFormat = format === 'jpg' ? 'jpeg' : 'png';
      const rawExt = format === 'jpg' ? 'jpg' : 'png';
      const rawFilePath = path.join(outputDir, `sane_scan_${timestamp}.${rawExt}`);

      const args = [
        '-d',
        scanner.systemName,
        '--resolution',
        String(resolution),
        '--mode',
        saneMode,
        `--format=${saneFormat}`
      ];

      await new Promise<void>((resolve, reject) => {
        const proc = spawn('scanimage', args, { stdio: ['ignore', 'pipe', 'pipe'] });
        const outStream = fs.createWriteStream(rawFilePath);
        let stderr = '';

        const timer = setTimeout(() => {
          proc.kill();
          reject(new Error('SANE scan timeout'));
        }, 45000);
        timer.unref?.();

        proc.stdout.pipe(outStream);
        proc.stderr.on('data', chunk => {
          stderr += chunk.toString();
        });
        proc.on('error', err => {
          clearTimeout(timer);
          outStream.destroy();
          reject(err);
        });
        outStream.on('error', err => {
          clearTimeout(timer);
          proc.kill();
          reject(err);
        });
        proc.on('close', code => {
          clearTimeout(timer);
          outStream.end(() => {
            if (code === 0) resolve();
            else reject(new Error(stderr.trim() || `scanimage exited with code ${code}`));
          });
        });
      });

      if (format === 'pdf') {
        const imgBuf = await fs.promises.readFile(rawFilePath);
        const { pdfBuffer } = await convertToPdf(imgBuf, '.png', outputDir);
        const finalPdfPath = path.join(outputDir, `sane_scan_${timestamp}.pdf`);
        await fs.promises.writeFile(finalPdfPath, pdfBuffer);
        try {
          if (fs.existsSync(rawFilePath)) fs.unlinkSync(rawFilePath);
        } catch {}

        return {
          success: true,
          jobId: `sane-${timestamp}`,
          filePath: finalPdfPath,
          format: 'pdf',
          message: 'Pemindaian via SANE berhasil'
        };
      }

      return {
        success: true,
        jobId: `sane-${timestamp}`,
        filePath: rawFilePath,
        format,
        message: 'Pemindaian via SANE berhasil'
      };
    } catch {
      return this.fallbackMock.scanDocument(scannerId, options, outputDir);
    }
  }
}
