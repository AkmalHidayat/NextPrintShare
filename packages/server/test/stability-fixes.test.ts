import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { FastifyInstance } from 'fastify';
import path from 'node:path';
import fs from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { buildApp } from '../src/app.js';
import { closeDatabase, ensureFreshQuota, getDatabase, initDatabase, parseSqliteTimestampMs } from '../src/db/index.js';
import { MockPrinterService } from '../src/hal/printers/mock.js';
import { convertToPdf } from '../src/services/converter.js';

function encodeAttr(tag: number, name: string, val: Buffer | string): Buffer {
  const nBuf = Buffer.from(name, 'utf8');
  const vBuf = typeof val === 'string' ? Buffer.from(val, 'utf8') : val;
  const out = Buffer.alloc(1 + 2 + nBuf.length + 2 + vBuf.length);
  let off = 0;
  out[off++] = tag;
  out.writeUInt16BE(nBuf.length, off);
  off += 2;
  nBuf.copy(out, off);
  off += nBuf.length;
  out.writeUInt16BE(vBuf.length, off);
  off += 2;
  vBuf.copy(out, off);
  return out;
}

function encodeInt32Attr(tag: number, name: string, num: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(num, 0);
  return encodeAttr(tag, name, b);
}

describe('Stage 1 Stability & Bugfix Suite', () => {
  let app: FastifyInstance;
  let mockPrinter: MockPrinterService;
  const testDbPath = path.resolve(process.cwd(), 'test-stability.db');
  const testUploadDir = path.resolve(process.cwd(), 'test-uploads-stability');

  beforeEach(async () => {
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
    initDatabase(testDbPath);
    mockPrinter = new MockPrinterService();
    app = await buildApp({
      printerService: mockPrinter,
      uploadDir: testUploadDir,
      jwtSecret: 'test-secret-stability',
      disableRateLimit: true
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

  it('should issue 30d token for desktop login and support /api/v1/auth/refresh', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin', clientType: 'desktop' }
    });
    expect(loginRes.statusCode).toBe(200);
    const { token } = JSON.parse(loginRes.body);
    const payloadPart = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    expect(payloadPart.exp - payloadPart.iat).toBeGreaterThanOrEqual(29 * 24 * 3600);

    const refreshRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { authorization: `Bearer ${token}` }
    });
    expect(refreshRes.statusCode).toBe(200);
    const refreshBody = JSON.parse(refreshRes.body);
    expect(refreshBody.success).toBe(true);
    expect(refreshBody.token).toBeTruthy();
  });

  it('should parse SQLite CURRENT_TIMESTAMP as UTC and auto-reset daily/monthly quotas', () => {
    const parsedUtc = parseSqliteTimestampMs('2026-12-10 04:00:00');
    expect(parsedUtc).toBe(Date.parse('2026-12-10T04:00:00Z'));

    const db = getDatabase();
    const yesterday = new Date(Date.now() - 25 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
    db.prepare("UPDATE quotas SET period_type = 'daily', used_pages = 15, last_reset_at = ? WHERE user_id = 'user-demo-002'").run(yesterday);

    const refreshedDaily = ensureFreshQuota('user-demo-002');
    expect(refreshedDaily.used_pages).toBe(0);

    const lastMonthDate = new Date();
    lastMonthDate.setMonth(lastMonthDate.getMonth() - 1);
    const lastMonthStr = lastMonthDate.toISOString().slice(0, 19).replace('T', ' ');
    db.prepare("UPDATE quotas SET period_type = 'monthly', used_pages = 40, last_reset_at = ? WHERE user_id = 'user-demo-002'").run(lastMonthStr);

    const refreshedMonthly = ensureFreshQuota('user-demo-002');
    expect(refreshedMonthly.used_pages).toBe(0);
  });

  it('should convert text with F4 paper size dimensions (~935pt height)', async () => {
    const { pdfBuffer, pagesCount } = await convertToPdf(Buffer.from('Halo F4 Test'), '.txt', testUploadDir, {
      paperSize: 'F4',
      orientation: 'portrait'
    });
    expect(pagesCount).toBe(1);
    const doc = await PDFDocument.load(pdfBuffer);
    const size = doc.getPage(0).getSize();
    expect(Math.round(size.width)).toBe(595);
    expect(Math.round(size.height)).toBe(935);
  });

  it('should support non-blocking ?async=1 print enqueue and complete in background', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    const { token } = JSON.parse(loginRes.body);

    const boundary = '----AsyncBoundary';
    const pdfDoc = await PDFDocument.create();
    pdfDoc.addPage([595, 842]);
    const pdfBuf = Buffer.from(await pdfDoc.save());

    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="async.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
      pdfBuf,
      Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="options"\r\n\r\n{"copies":1}\r\n--${boundary}--\r\n`)
    ]);

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/printers/mock-printer-1/print?async=1',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      payload
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.queued).toBe(true);
    expect(body.job.id).toBeTruthy();

    await new Promise((r) => setTimeout(r, 150));
    const dbRow = getDatabase().prepare('SELECT status FROM print_jobs WHERE id = ?').get(body.job.id) as { status: string };
    expect(dbRow.status).toBe('completed');
  });

  it('should advertise only application/pdf and image/jpeg in IPP, parse orientation/media, and reject RaS2 payload', async () => {
    // 1. Get-Printer-Attributes
    const attrHeader = Buffer.alloc(8);
    attrHeader[0] = 2;
    attrHeader[1] = 0;
    attrHeader.writeInt16BE(0x000b, 2);
    attrHeader.writeInt32BE(10, 4);
    const attrRes = await app.inject({
      method: 'POST',
      url: '/ipp/print',
      headers: { 'Content-Type': 'application/ipp' },
      payload: Buffer.concat([attrHeader, Buffer.from([0x01, 0x03])])
    });
    expect(attrRes.statusCode).toBe(200);
    expect(attrRes.rawPayload.includes(Buffer.from('application/pdf'))).toBe(true);
    expect(attrRes.rawPayload.includes(Buffer.from('image/jpeg'))).toBe(true);
    expect(attrRes.rawPayload.includes(Buffer.from('image/pwg-raster'))).toBe(false);

    // 2. Print-Job with PDF + orientation=4 (landscape) + media=na_letter_8.5x11in
    const pdfDoc = await PDFDocument.create();
    pdfDoc.addPage([612, 792]);
    const pdfBuf = Buffer.from(await pdfDoc.save());

    const pjHeader = Buffer.alloc(8);
    pjHeader[0] = 2;
    pjHeader[1] = 0;
    pjHeader.writeInt16BE(0x0002, 2);
    pjHeader.writeInt32BE(11, 4);

    const pjPayload = Buffer.concat([
      pjHeader,
      Buffer.from([0x01]),
      encodeAttr(0x47, 'attributes-charset', 'utf-8'),
      encodeAttr(0x48, 'attributes-natural-language', 'en'),
      encodeAttr(0x42, 'job-name', 'laporan_landscape.pdf'),
      Buffer.from([0x02]),
      encodeInt32Attr(0x23, 'orientation-requested', 4),
      encodeAttr(0x44, 'media', 'na_letter_8.5x11in'),
      Buffer.from([0x03]),
      pdfBuf
    ]);

    const pjRes = await app.inject({
      method: 'POST',
      url: '/ipp/print',
      headers: { 'Content-Type': 'application/ipp' },
      payload: pjPayload
    });
    expect(pjRes.statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 100));
    const ippJobRow = getDatabase()
      .prepare("SELECT paper_size, orientation FROM print_jobs WHERE file_name = 'laporan_landscape.pdf'")
      .get() as { paper_size: string; orientation: string };
    expect(ippJobRow.paper_size).toBe('Letter');
    expect(ippJobRow.orientation).toBe('landscape');

    // 3. Print-Job with unsupported RaS2 PWG Raster bytes should mark job aborted (state=8)
    const badHeader = Buffer.alloc(8);
    badHeader[0] = 2;
    badHeader[1] = 0;
    badHeader.writeInt16BE(0x0002, 2);
    badHeader.writeInt32BE(12, 4);
    const badRes = await app.inject({
      method: 'POST',
      url: '/ipp/print',
      headers: { 'Content-Type': 'application/ipp' },
      payload: Buffer.concat([badHeader, Buffer.from([0x01, 0x03]), Buffer.from('RaS2invalidraster')])
    });
    expect(badRes.statusCode).toBe(200);
    expect(badRes.rawPayload.includes(Buffer.from('document-format-error'))).toBe(true);
  });

  it('should render universal document preview via POST /api/v1/preview for CSV, JSON, and HTML', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    const { token } = JSON.parse(loginRes.body);

    const makeMultipart = (filename: string, content: Buffer) => {
      const boundary = '----PreviewBoundaryTest';
      return {
        boundary,
        payload: Buffer.concat([
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
          content,
          Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="options"\r\n\r\n{"paperSize":"A4","orientation":"landscape"}\r\n--${boundary}--\r\n`)
        ])
      };
    };

    // 1. CSV -> PDF table preview
    const csvPart = makeMultipart('rekap_nilai.csv', Buffer.from('Nama,Kelas,Nilai\nBudi,XII-A,92\nSiti,XII-A,95\n'));
    const csvRes = await app.inject({
      method: 'POST',
      url: '/api/v1/preview',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${csvPart.boundary}`
      },
      payload: csvPart.payload
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['content-type']).toContain('application/pdf');
    expect(csvRes.headers['x-preview-pages']).toBe('1');
    expect(csvRes.rawPayload.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // 2. JSON -> PDF preview
    const jsonPart = makeMultipart('config.json', Buffer.from('{"printer":"EPSON","copies":2}'));
    const jsonRes = await app.inject({
      method: 'POST',
      url: '/api/v1/preview',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${jsonPart.boundary}`
      },
      payload: jsonPart.payload
    });
    expect(jsonRes.statusCode).toBe(200);
    expect(jsonRes.rawPayload.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // 3. Disguised executable rejected
    const exePart = makeMultipart('fake.csv', Buffer.from([0x4d, 0x5a, 0x90, 0x00]));
    const exeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/preview',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${exePart.boundary}`
      },
      payload: exePart.payload
    });
    expect(exeRes.statusCode).toBe(400);
  });
});
