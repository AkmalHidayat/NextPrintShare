import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { FastifyInstance } from 'fastify';
import { closeDatabase, initDatabase, getDatabase } from '../src/db/index.js';
import { MockPrinterService } from '../src/hal/printers/mock.js';
import path from 'node:path';
import fs from 'node:fs';
import { PDFDocument } from 'pdf-lib';

describe('Milestone 2 & 3: Auth, RBAC, Quotas, and Document Processing', () => {
  let app: FastifyInstance;
  let mockPrinterService: MockPrinterService;
  const testDbPath = path.resolve(process.cwd(), 'test-m2-m3.db');

  beforeEach(async () => {
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
    initDatabase(testDbPath);
    mockPrinterService = new MockPrinterService();
    app = await buildApp({
      printerService: mockPrinterService,
      jwtSecret: 'test-secret-key-m2-m3'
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

  it('should authenticate admin and get profile with unlimited quota', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });

    expect(loginRes.statusCode).toBe(200);
    const { token, user } = JSON.parse(loginRes.body);
    expect(user.role).toBe('admin');

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` }
    });

    expect(meRes.statusCode).toBe(200);
    const meBody = JSON.parse(meRes.body);
    expect(meBody.quota.periodType).toBe('unlimited');
  });

  it('should enforce quota limits when user exceeds maxPages', async () => {
    const db = getDatabase();
    // Set demo user's quota to 1 page max and 1 page used
    db.prepare("UPDATE quotas SET max_pages = 1, used_pages = 1 WHERE user_id = 'user-demo-002'").run();

    const userLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'user', password: 'user123' }
    });
    const { token } = JSON.parse(userLogin.body);

    // Try to print with exhausted quota
    const dummyPdfContent = Buffer.from('%PDF-1.4 sample');
    const boundary = '----BoundaryQuotaTest';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sample.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
      dummyPdfContent,
      Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="options"\r\n\r\n{"copies":1}\r\n--${boundary}--\r\n`)
    ]);

    const printRes = await app.inject({
      method: 'POST',
      url: '/api/v1/printers/mock-printer-1/print',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`,
        'authorization': `Bearer ${token}`
      },
      payload
    });

    expect(printRes.statusCode).toBe(403);
    const body = JSON.parse(printRes.body);
    expect(body.message).toContain('Kuota cetak Anda');
  });

  it('should accurately calculate PDF page count and deduct quota', async () => {
    // Create a valid 2-page PDF using pdf-lib
    const pdfDoc = await PDFDocument.create();
    pdfDoc.addPage([595.28, 841.89]); // Page 1 (A4)
    pdfDoc.addPage([595.28, 841.89]); // Page 2 (A4)
    const pdfBytes = await pdfDoc.save();

    // Login as demo user with 10 pages quota
    const db = getDatabase();
    db.prepare("UPDATE quotas SET max_pages = 10, used_pages = 0 WHERE user_id = 'user-demo-002'").run();

    const userLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'user', password: 'user123' }
    });
    const { token } = JSON.parse(userLogin.body);

    const boundary = '----BoundaryPdfLibTest';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="twopages.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
      Buffer.from(pdfBytes),
      Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="options"\r\n\r\n{"copies":2}\r\n--${boundary}--\r\n`)
    ]);

    const printRes = await app.inject({
      method: 'POST',
      url: '/api/v1/printers/mock-printer-1/print',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`,
        'authorization': `Bearer ${token}`
      },
      payload
    });

    expect(printRes.statusCode).toBe(200);
    const printData = JSON.parse(printRes.body);
    expect(printData.job.pages_count).toBe(2);
    expect(printData.job.copies).toBe(2);

    // 2 pages * 2 copies = 4 pages used
    const quotaCheck: any = db.prepare("SELECT used_pages FROM quotas WHERE user_id = 'user-demo-002'").get();
    expect(quotaCheck.used_pages).toBe(4);
  });
});
