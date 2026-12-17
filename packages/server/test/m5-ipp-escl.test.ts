import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { FastifyInstance } from 'fastify';
import { closeDatabase, initDatabase } from '../src/db/index.js';
import { MockPrinterService } from '../src/hal/printers/mock.js';
import { MockScannerService } from '../src/hal/scanners/mock.js';
import path from 'node:path';
import fs from 'node:fs';

describe('Milestone 5: Virtual IPP Printer and eSCL AirScan', () => {
  let app: FastifyInstance;
  let mockPrinterService: MockPrinterService;
  let mockScannerService: MockScannerService;
  const testDbPath = path.resolve(process.cwd(), 'test-m5.db');
  const testUploadDir = path.resolve(process.cwd(), 'test-uploads-m5');

  beforeEach(async () => {
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
    initDatabase(testDbPath);
    mockPrinterService = new MockPrinterService();
    mockScannerService = new MockScannerService();

    app = await buildApp({
      printerService: mockPrinterService,
      scannerService: mockScannerService,
      uploadDir: testUploadDir,
      jwtSecret: 'test-secret-key-m5'
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    closeDatabase();
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
    if (fs.existsSync(testUploadDir)) {
      try { fs.rmSync(testUploadDir, { recursive: true, force: true }); } catch {}
    }
  });

  it('should respond to eSCL ScannerCapabilities with valid XML', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/eSCL/ScannerCapabilities'
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/xml');
    expect(res.body).toContain('<pwg:MakeAndModel>NextPrintShare Universal Scanner</pwg:MakeAndModel>');
    expect(res.body).toContain('<scan:DocumentFormat>application/pdf</scan:DocumentFormat>');
  });

  it('should handle IPP Get-Printer-Attributes request', async () => {
    // Construct minimal IPP request (v2.0, op: 0x000B Get-Printer-Attributes, reqId: 42)
    const reqHeader = Buffer.alloc(8);
    reqHeader[0] = 2; // major
    reqHeader[1] = 0; // minor
    reqHeader.writeInt16BE(0x000b, 2); // Get-Printer-Attributes
    reqHeader.writeInt32BE(42, 4); // request-id 42

    const payload = Buffer.concat([reqHeader, Buffer.from([0x01, 0x03])]); // op tag, end tag

    const res = await app.inject({
      method: 'POST',
      url: '/ipp/print',
      headers: { 'Content-Type': 'application/ipp' },
      payload
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/ipp');

    const raw = res.rawPayload;
    expect(raw.length).toBeGreaterThanOrEqual(8);
    expect(raw.readInt16BE(2)).toBe(0x0000); // successful-ok
    expect(raw.readInt32BE(4)).toBe(42); // matched request-id
  });

  it('should process IPP Print-Job and dispatch to mock printer', async () => {
    const dummyPdf = Buffer.from('%PDF-1.4 IPP Print Content');

    const reqHeader = Buffer.alloc(8);
    reqHeader[0] = 2;
    reqHeader[1] = 0;
    reqHeader.writeInt16BE(0x0002, 2); // Print-Job
    reqHeader.writeInt32BE(1001, 4);

    const payload = Buffer.concat([
      reqHeader,
      Buffer.from([0x01, 0x03]), // end of attrs
      dummyPdf
    ]);

    const res = await app.inject({
      method: 'POST',
      url: '/ipp/print',
      headers: { 'Content-Type': 'application/ipp' },
      payload
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/ipp');
    expect(res.rawPayload.readInt16BE(2)).toBe(0x0000);
  });
});
