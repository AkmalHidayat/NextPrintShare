import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { FastifyInstance } from 'fastify';
import { closeDatabase, initDatabase, getDatabase, saveHostSettings } from '../src/db/index.js';
import { MockPrinterService } from '../src/hal/printers/mock.js';
import { MockScannerService } from '../src/hal/scanners/mock.js';
import { PDFDocument } from 'pdf-lib';
import path from 'node:path';
import fs from 'node:fs';

describe('Wave 1 & 2: Document Converter, Secure Print, Guest Approval, Schedule & Photocopy', () => {
  let app: FastifyInstance;
  let mockPrinter: MockPrinterService;
  const testDbPath = path.resolve(process.cwd(), 'test-conv-queue.db');
  const testUploadDir = path.resolve(process.cwd(), 'test-uploads-cq');

  beforeEach(async () => {
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
    initDatabase(testDbPath);
    mockPrinter = new MockPrinterService();
    app = await buildApp({
      printerService: mockPrinter,
      scannerService: new MockScannerService(),
      uploadDir: testUploadDir,
      jwtSecret: 'test-secret-cq'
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

  async function loginAs(username: string, password: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password }
    });
    return JSON.parse(res.body).token;
  }

  function makeMultipart(filename: string, contentType: string, buf: Buffer, options?: Record<string, any>) {
    const boundary = '----BoundaryTestCQ';
    const parts: Buffer[] = [
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`),
      buf
    ];
    if (options) {
      parts.push(
        Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="options"\r\n\r\n${JSON.stringify(options)}`)
      );
    }
    parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
    return { boundary, payload: Buffer.concat(parts) };
  }

  it('should convert a .txt document into PDF and print it', async () => {
    const token = await loginAs('admin', 'admin');
    const txtBuf = Buffer.from('Halo NextPrintShare v2.0!\nIni adalah uji konversi dokumen teks ke PDF.');
    const { boundary, payload } = makeMultipart('catatan.txt', 'text/plain', txtBuf);

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/printers/mock-printer-1/print',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, authorization: `Bearer ${token}` },
      payload
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.job.status).toBe('completed');
    expect(body.job.pages_count).toBe(1);
  });

  it('should hold Secure Print job until valid PIN is released', async () => {
    const token = await loginAs('user', 'user123');
    const pdfBuf = Buffer.from('%PDF-1.4 sample');
    const { boundary, payload } = makeMultipart('rahasia.pdf', 'application/pdf', pdfBuf, {
      copies: 1,
      holdForPin: true,
      pinCode: '4321'
    });

    const holdRes = await app.inject({
      method: 'POST',
      url: '/api/v1/printers/mock-printer-1/print',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, authorization: `Bearer ${token}` },
      payload
    });

    expect(holdRes.statusCode).toBe(200);
    const holdBody = JSON.parse(holdRes.body);
    expect(holdBody.job.status).toBe('held_for_pin');

    const db = getDatabase();
    const quotaBefore = db.prepare("SELECT used_pages FROM quotas WHERE user_id = 'user-demo-002'").get() as { used_pages: number };
    expect(quotaBefore.used_pages).toBe(0);

    // Wrong PIN fails
    const badPin = await app.inject({
      method: 'POST',
      url: `/api/v1/jobs/print/${holdBody.job.id}/release-pin`,
      headers: { authorization: `Bearer ${token}` },
      payload: { pinCode: '9999' }
    });
    expect(badPin.statusCode).toBe(401);

    // Correct PIN prints & deducts quota
    const goodPin = await app.inject({
      method: 'POST',
      url: `/api/v1/jobs/print/${holdBody.job.id}/release-pin`,
      headers: { authorization: `Bearer ${token}` },
      payload: { pinCode: '4321' }
    });
    expect(goodPin.statusCode).toBe(200);
    expect(JSON.parse(goodPin.body).job.status).toBe('completed');

    const quotaAfter = db.prepare("SELECT used_pages FROM quotas WHERE user_id = 'user-demo-002'").get() as { used_pages: number };
    expect(quotaAfter.used_pages).toBe(1);
  });

  it('should require admin approval for guest jobs when enabled and block outside access schedule', async () => {
    const adminToken = await loginAs('admin', 'admin');

    // Create a guest user
    await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { username: 'tamu1', password: 'password123', displayName: 'Tamu Satu', role: 'guest', maxPages: 20 }
    });

    saveHostSettings({ requireGuestApproval: true });

    const guestToken = await loginAs('tamu1', 'password123');
    const { boundary, payload } = makeMultipart('tamu.pdf', 'application/pdf', Buffer.from('%PDF-1.4 guest'));

    const printRes = await app.inject({
      method: 'POST',
      url: '/api/v1/printers/mock-printer-1/print',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, authorization: `Bearer ${guestToken}` },
      payload
    });

    expect(printRes.statusCode).toBe(200);
    const job = JSON.parse(printRes.body).job;
    expect(job.status).toBe('pending_approval');

    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/jobs/print/${job.id}/approve`,
      headers: { authorization: `Bearer ${adminToken}` }
    });
    expect(approveRes.statusCode).toBe(200);
    expect(JSON.parse(approveRes.body).job.status).toBe('completed');

    // Test Access Schedule blocking non-admin outside allowed days
    saveHostSettings({
      schedule: { enabled: true, days: [], startTime: '08:00', endTime: '17:00' }
    });
    const { boundary: b2, payload: p2 } = makeMultipart('blocked.pdf', 'application/pdf', Buffer.from('%PDF-1.4 x'));
    const blockedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/printers/mock-printer-1/print',
      headers: { 'content-type': `multipart/form-data; boundary=${b2}`, authorization: `Bearer ${guestToken}` },
      payload: p2
    });
    expect(blockedRes.statusCode).toBe(403);
  });

  it('should support multi-page PDF scan append and digital photocopy to printer', async () => {
    const token = await loginAs('admin', 'admin');

    const scan1 = await app.inject({
      method: 'POST',
      url: '/api/v1/scanners/mock-scanner-1/scan',
      headers: { authorization: `Bearer ${token}` },
      payload: { resolutionDpi: 300, colorMode: 'color', outputFormat: 'pdf' }
    });
    expect(scan1.statusCode).toBe(200);
    const s1 = JSON.parse(scan1.body);

    const scan2 = await app.inject({
      method: 'POST',
      url: '/api/v1/scanners/mock-scanner-1/scan',
      headers: { authorization: `Bearer ${token}` },
      payload: { resolutionDpi: 300, colorMode: 'color', outputFormat: 'pdf', appendToJobId: s1.jobId }
    });
    expect(scan2.statusCode).toBe(200);

    const dl = await app.inject({
      method: 'GET',
      url: s1.downloadUrl,
      headers: { authorization: `Bearer ${token}` }
    });
    const mergedPdf = await PDFDocument.load(dl.rawPayload);
    expect(mergedPdf.getPageCount()).toBe(2);

    // Digital Photocopy
    const copyRes = await app.inject({
      method: 'POST',
      url: `/api/v1/scanners/jobs/${s1.jobId}/print`,
      headers: { authorization: `Bearer ${token}` },
      payload: { printerId: 'mock-printer-1', options: { copies: 1, paperSize: 'A4' } }
    });
    expect(copyRes.statusCode).toBe(200);
    expect(JSON.parse(copyRes.body).job.status).toBe('completed');
    expect(mockPrinter.lastPrintedJob).toBeDefined();
  });
});
