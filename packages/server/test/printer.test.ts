import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MockPrinterService } from '../src/hal/printers/mock.js';
import { buildApp } from '../src/app.js';
import { FastifyInstance } from 'fastify';
import { closeDatabase, initDatabase } from '../src/db/index.js';
import path from 'node:path';
import fs from 'node:fs';

describe('Milestone 1: Printer HAL and Print API', () => {
  let app: FastifyInstance;
  let mockPrinterService: MockPrinterService;
  const testDbPath = path.resolve(process.cwd(), 'test-m1.db');

  beforeEach(async () => {
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
    initDatabase(testDbPath);
    mockPrinterService = new MockPrinterService();
    app = await buildApp({
      printerService: mockPrinterService,
      jwtSecret: 'test-secret-key-12345'
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    closeDatabase();
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
  });

  it('should list all printers through HAL', async () => {
    const printers = await mockPrinterService.getPrinters();
    expect(printers.length).toBeGreaterThan(0);
    expect(printers[0].displayName).toContain('Virtual Office Printer');
    expect(printers[0].status).toBe('idle');
  });

  it('should get printer list via authenticated GET /api/v1/printers', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    const { token } = JSON.parse(loginRes.body);

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/printers',
      headers: { authorization: `Bearer ${token}` }
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(Array.isArray(body.printers)).toBe(true);
    expect(body.printers.length).toBe(2);
    expect(body.printers[0].systemName).toBe('Virtual_PDF_Office');
  });

  it('should execute printPdf via HAL directly', async () => {
    const dummyPdf = path.resolve(process.cwd(), 'dummy.pdf');
    fs.writeFileSync(dummyPdf, '%PDF-1.4 dummy content');

    const result = await mockPrinterService.printPdf('mock-printer-1', dummyPdf, {
      copies: 2,
      paperSize: 'A4',
      orientation: 'portrait',
      colorMode: 'color',
      duplex: 'simplex'
    });

    expect(result.success).toBe(true);
    expect(mockPrinterService.lastPrintedJob).toBeDefined();
    expect(mockPrinterService.lastPrintedJob?.options.copies).toBe(2);

    try { fs.unlinkSync(dummyPdf); } catch {}
  });

  it('should successfully submit a print job via POST /api/v1/printers/:id/print', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });

    expect(loginRes.statusCode).toBe(200);
    const { token } = JSON.parse(loginRes.body);
    expect(token).toBeDefined();

    const dummyPdfContent = Buffer.from('%PDF-1.4 mock pdf content');
    const boundary = '----WebKitFormBoundaryNextPrintShare';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="test-doc.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
      dummyPdfContent,
      Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="options"\r\n\r\n{"copies":1,"paperSize":"A4","colorMode":"color","orientation":"portrait","duplex":"simplex"}\r\n--${boundary}--\r\n`)
    ]);

    const printRes = await app.inject({
      method: 'POST',
      url: '/api/v1/printers/mock-printer-1/print',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`,
        authorization: `Bearer ${token}`
      },
      payload
    });

    expect(printRes.statusCode).toBe(200);
    const printBody = JSON.parse(printRes.body);
    expect(printBody.success).toBe(true);
    expect(printBody.job).toBeDefined();
    expect(printBody.job.status).toBe('completed');
  });
});
