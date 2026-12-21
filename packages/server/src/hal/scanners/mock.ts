import { Scanner, ScanJobOptions } from '@nextprintshare/common';
import { IScannerService, ScanResult } from './interface.js';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import path from 'node:path';
import fs from 'node:fs';

export class MockScannerService implements IScannerService {
  private scanners: Scanner[] = [
    {
      id: 'mock-scanner-1',
      systemName: 'Virtual_Flatbed_Scanner_Pro',
      displayName: 'Virtual Office Flatbed Scanner (A4/ADF)',
      isEnabled: true,
      status: 'idle',
      capabilities: {
        resolutionsDpi: [150, 300, 600],
        colorModes: ['color', 'grayscale', 'monochrome'],
        formats: ['pdf', 'png', 'jpg'],
        sources: ['flatbed', 'adf']
      },
      lastSeen: new Date().toISOString()
    }
  ];

  async getScanners(): Promise<Scanner[]> {
    return [...this.scanners];
  }

  async getScannerById(id: string): Promise<Scanner | null> {
    const found = this.scanners.find(s => s.id === id || s.systemName === id);
    return found ? { ...found } : null;
  }

  async scanDocument(scannerId: string, options: ScanJobOptions, outputDir: string): Promise<ScanResult> {
    const scanner = await this.getScannerById(scannerId);
    if (!scanner) {
      return { success: false, message: `Scanner '${scannerId}' tidak ditemukan.` };
    }

    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    const timestamp = Date.now();
    const format = options.outputFormat || 'pdf';
    const fileName = `scan_${timestamp}.${format}`;
    const filePath = path.join(outputDir, fileName);

    if (format === 'png') {
      // Valid 1x1 white PNG
      const minimalPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC',
        'base64'
      );
      await fs.promises.writeFile(filePath, minimalPng);
      return {
        success: true,
        jobId: `scan-${timestamp}`,
        filePath,
        format,
        message: 'Pemindaian dokumen simulasi berhasil diselesaikan.'
      };
    }

    if (format === 'jpg') {
      // Valid 1x1 white baseline JPEG (parseable by pdf-lib embedJpg)
      const minimalJpg = Buffer.from(
        '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
        'base64'
      );
      await fs.promises.writeFile(filePath, minimalJpg);
      return {
        success: true,
        jobId: `scan-${timestamp}`,
        filePath,
        format,
        message: 'Pemindaian dokumen simulasi berhasil diselesaikan.'
      };
    }

    // Generate a valid PDF document with simulated scanned content
    const pdfDoc = await PDFDocument.create();
    const timesRoman = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const page = pdfDoc.addPage([595.28, 841.89]); // A4
    const { width, height } = page.getSize();

    page.drawRectangle({
      x: 30,
      y: 30,
      width: width - 60,
      height: height - 60,
      borderColor: rgb(0.2, 0.4, 0.8),
      borderWidth: 1.5,
    });

    page.drawText('NextPrintShare Scanned Document', {
      x: 50,
      y: height - 80,
      size: 20,
      font: timesRoman,
      color: rgb(0.1, 0.1, 0.1),
    });

    page.drawText(`Scanner: ${scanner.displayName}`, {
      x: 50,
      y: height - 120,
      size: 12,
      font: timesRoman,
      color: rgb(0.3, 0.3, 0.3),
    });

    page.drawText(`Resolusi: ${options.resolutionDpi || 300} DPI | Mode: ${options.colorMode} | Waktu: ${new Date().toLocaleString('id-ID')}`, {
      x: 50,
      y: height - 145,
      size: 11,
      font: timesRoman,
      color: rgb(0.4, 0.4, 0.4),
    });

    const pdfBytes = await pdfDoc.save();
    fs.writeFileSync(filePath, pdfBytes);

    return {
      success: true,
      jobId: `scan-${timestamp}`,
      filePath,
      format,
      message: 'Pemindaian dokumen simulasi berhasil diselesaikan.'
    };
  }
}
