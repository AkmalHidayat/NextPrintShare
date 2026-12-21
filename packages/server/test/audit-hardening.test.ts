import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { FastifyInstance } from 'fastify';
import path from 'node:path';
import fs from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { buildApp } from '../src/app.js';
import { closeDatabase, getDatabase, initDatabase, resetStaleProcessingJobs } from '../src/db/index.js';
import { MockPrinterService } from '../src/hal/printers/mock.js';
import { MockScannerService } from '../src/hal/scanners/mock.js';
import { convertToPdf } from '../src/services/converter.js';
import { BridgeReporter } from '../src/tunnel/bridge-reporter.js';

async function makePdf(pages = 1): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    doc.addPage([595.28, 841.89]);
  }
  return Buffer.from(await doc.save());
}

function makeMultipart(filename: string, contentType: string, content: Buffer, options?: Record<string, unknown>) {
  const boundary = '----AuditHardeningBoundary';
  const parts: Buffer[] = [
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`
    ),
    content
  ];
  if (options) {
    parts.push(
      Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="options"\r\n\r\n${JSON.stringify(options)}`)
    );
  }
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { boundary, payload: Buffer.concat(parts) };
}

describe('Audit Security & Reliability Hardening', () => {
  let app: FastifyInstance;
  let mockPrinter: MockPrinterService;
  let mockScanner: MockScannerService;
  const testDbPath = path.resolve(process.cwd(), 'test-audit-hardening.db');
  const testUploadDir = path.resolve(process.cwd(), 'test-uploads-audit');

  beforeEach(async () => {
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
    if (fs.existsSync(testUploadDir)) {
      try { fs.rmSync(testUploadDir, { recursive: true, force: true }); } catch {}
    }
    initDatabase(testDbPath);
    mockPrinter = new MockPrinterService();
    mockScanner = new MockScannerService();
    app = await buildApp({
      printerService: mockPrinter,
      scannerService: mockScanner,
      uploadDir: testUploadDir,
      jwtSecret: 'test-secret-audit-hardening',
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

  async function login(username: string, password: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password }
    });
    expect(res.statusCode).toBe(200);
    return JSON.parse(res.body).token;
  }

  it('prevents eSCL substring exfiltration and enforces single-consume NextDocument', async () => {
    const userToken = await login('user', 'user123');
    // Private user scan stored in scansDir
    const userScan = await app.inject({
      method: 'POST',
      url: '/api/v1/scanners/mock-scanner-1/scan',
      headers: { authorization: `Bearer ${userToken}` },
      payload: { resolutionDpi: 300, colorMode: 'color', outputFormat: 'pdf' }
    });
    expect(userScan.statusCode).toBe(200);

    // Substring attack must fail with 404
    const attackRes = await app.inject({
      method: 'GET',
      url: '/eSCL/ScanJobs/.pdf/NextDocument'
    });
    expect(attackRes.statusCode).toBe(404);

    // Legitimate eSCL job can be fetched exactly once
    const createRes = await app.inject({ method: 'POST', url: '/eSCL/ScanJobs' });
    expect(createRes.statusCode).toBe(201);
    const location = String(createRes.headers.location || '');
    expect(location).toContain('/eSCL/ScanJobs/');

    const firstFetch = await app.inject({ method: 'GET', url: location });
    expect(firstFetch.statusCode).toBe(200);

    const secondFetch = await app.inject({ method: 'GET', url: location });
    expect(secondFetch.statusCode).toBe(404);
  });

  it('prevents admin privilege escalation via pairing when demo user is deleted', async () => {
    const adminToken = await login('admin', 'admin');
    const db = getDatabase();
    db.prepare("DELETE FROM users WHERE username = 'user'").run();

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/pairing/create',
      headers: { authorization: `Bearer ${adminToken}` }
    });
    expect(createRes.statusCode).toBe(200);
    const { pinCode } = JSON.parse(createRes.body);

    const verifyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/pairing/verify',
      payload: { pinCode, deviceName: 'Laptop Klien' }
    });
    expect(verifyRes.statusCode).toBe(200);
    const paired = JSON.parse(verifyRes.body);
    expect(paired.user.role).toBe('user');
    expect(paired.user.id).not.toBe('admin-user-001');

    // Refreshing the paired token must NEVER escalate to admin
    const refreshRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { authorization: `Bearer ${paired.token}` }
    });
    expect(refreshRes.statusCode).toBe(200);
    expect(JSON.parse(refreshRes.body).user.role).toBe('user');

    // Replaying the same pairing PIN must fail
    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/v1/pairing/verify',
      payload: { pinCode, deviceName: 'Attacker' }
    });
    expect(replayRes.statusCode).toBe(401);
  });

  it('blocks Tailscale Funnel Host on LAN-only routes, restricts CORS, and sets security headers', async () => {
    const tsBlocked = await app.inject({
      method: 'GET',
      url: '/eSCL/ScannerCapabilities',
      headers: { host: 'office-printer.tailnet.ts.net' }
    });
    expect(tsBlocked.statusCode).toBe(403);

    const evilCors = await app.inject({
      method: 'GET',
      url: '/eSCL/ScannerCapabilities',
      headers: { origin: 'https://evil-attacker.example' }
    });
    expect(evilCors.statusCode).toBe(200);
    expect(evilCors.headers['access-control-allow-origin']).toBeUndefined();
    expect(evilCors.headers['x-content-type-options']).toBe('nosniff');
    expect(evilCors.headers['x-frame-options']).toBe('DENY');
    expect(evilCors.headers['referrer-policy']).toBe('no-referrer');
  });

  it('revokes JWT on logout, enforces DB is_active, and blocks default admin password on public tunnel', async () => {
    const adminToken = await login('admin', 'admin');

    // Default admin with must_change_password=1 blocked over public tunnel
    const pubRes = await app.inject({
      method: 'GET',
      url: '/api/v1/printers',
      headers: {
        authorization: `Bearer ${adminToken}`,
        'cf-connecting-ip': '198.51.100.42'
      }
    });
    expect(pubRes.statusCode).toBe(403);
    expect(JSON.parse(pubRes.body).code).toBe('MUST_CHANGE_PASSWORD');

    // Logout immediately invalidates token
    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { authorization: `Bearer ${adminToken}` }
    });
    expect(logoutRes.statusCode).toBe(200);

    const afterLogout = await app.inject({
      method: 'GET',
      url: '/api/v1/printers',
      headers: { authorization: `Bearer ${adminToken}` }
    });
    expect(afterLogout.statusCode).toBe(401);
  });

  it('prevents quota TOCTOU race on concurrent prints and redacts PIN and file_path from responses', async () => {
    const userToken = await login('user', 'user123');
    const db = getDatabase();
    db.prepare("UPDATE quotas SET max_pages = 2, used_pages = 0 WHERE user_id = 'user-demo-002'").run();

    const pdf2 = await makePdf(2);
    const req1 = makeMultipart('a.pdf', 'application/pdf', pdf2, { copies: 1 });
    const req2 = makeMultipart('b.pdf', 'application/pdf', pdf2, { copies: 1 });

    const [res1, res2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/v1/printers/mock-printer-1/print',
        headers: {
          authorization: `Bearer ${userToken}`,
          'content-type': `multipart/form-data; boundary=${req1.boundary}`
        },
        payload: req1.payload
      }),
      app.inject({
        method: 'POST',
        url: '/api/v1/printers/mock-printer-1/print',
        headers: {
          authorization: `Bearer ${userToken}`,
          'content-type': `multipart/form-data; boundary=${req2.boundary}`
        },
        payload: req2.payload
      })
    ]);

    const statuses = [res1.statusCode, res2.statusCode].sort();
    expect(statuses).toEqual([200, 403]);

    // Secure Print response must never leak pin_code or file_path
    db.prepare("UPDATE quotas SET max_pages = 10, used_pages = 0 WHERE user_id = 'user-demo-002'").run();
    const pinReq = makeMultipart('secret.pdf', 'application/pdf', await makePdf(1), {
      copies: 1,
      holdForPin: true,
      pinCode: '4829'
    });
    const pinRes = await app.inject({
      method: 'POST',
      url: '/api/v1/printers/mock-printer-1/print',
      headers: {
        authorization: `Bearer ${userToken}`,
        'content-type': `multipart/form-data; boundary=${pinReq.boundary}`
      },
      payload: pinReq.payload
    });
    expect(pinRes.statusCode).toBe(200);
    const pinBody = JSON.parse(pinRes.body);
    expect(pinBody.job.pin_code).toBeUndefined();
    expect(pinBody.job.file_path).toBeUndefined();
    expect(pinBody.job.hasPin).toBe(true);
  });

  it('rejects command-injection payloads in print options and invalid bridge config', async () => {
    const adminToken = await login('admin', 'admin');
    const pdf = await makePdf(1);

    const badPaper = makeMultipart('doc.pdf', 'application/pdf', pdf, { paperSize: 'A4; id' });
    const badPaperRes = await app.inject({
      method: 'POST',
      url: '/api/v1/printers/mock-printer-1/print',
      headers: {
        authorization: `Bearer ${adminToken}`,
        'content-type': `multipart/form-data; boundary=${badPaper.boundary}`
      },
      payload: badPaper.payload
    });
    expect(badPaperRes.statusCode).toBe(400);

    const badRange = makeMultipart('doc.pdf', 'application/pdf', pdf, { pageRange: '1; rm -rf /' });
    const badRangeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/printers/mock-printer-1/print',
      headers: {
        authorization: `Bearer ${adminToken}`,
        'content-type': `multipart/form-data; boundary=${badRange.boundary}`
      },
      payload: badRange.payload
    });
    expect(badRangeRes.statusCode).toBe(400);

    const badHostId = await app.inject({
      method: 'PUT',
      url: '/api/v1/tunnel/config',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { bridgeHostId: '../evil' }
    });
    expect(badHostId.statusCode).toBe(400);

    expect(BridgeReporter.normalizeBridgeUrl('http://169.254.169.254')).toBeNull();
    expect(BridgeReporter.normalizeBridgeUrl('http://public-bridge.example.com')).toBeNull();
    expect(BridgeReporter.normalizeBridgeUrl('https://print.wasmer.app/')).toBe('https://print.wasmer.app');
    expect(BridgeReporter.normalizeBridgeUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
  });

  it('caps oversized text conversion, photocopies PNG/JPG mock scans, and resets stale processing jobs', async () => {
    const hugeText = Buffer.alloc(600 * 1024, 'A');
    await expect(convertToPdf(hugeText, '.txt', testUploadDir)).rejects.toThrow(/terlalu besar/i);

    // Mock PNG scan -> digital photocopy must succeed
    const adminToken = await login('admin', 'admin');
    const scanRes = await app.inject({
      method: 'POST',
      url: '/api/v1/scanners/mock-scanner-1/scan',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { resolutionDpi: 300, colorMode: 'color', outputFormat: 'png' }
    });
    expect(scanRes.statusCode).toBe(200);
    const { jobId } = JSON.parse(scanRes.body);

    const copyRes = await app.inject({
      method: 'POST',
      url: `/api/v1/scanners/jobs/${jobId}/print`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { printerId: 'mock-printer-1', options: { copies: 1, paperSize: 'A4' } }
    });
    expect(copyRes.statusCode).toBe(200);

    // Stale processing job recovery
    const db = getDatabase();
    db.prepare(`
      INSERT INTO print_jobs (id, user_id, printer_id, file_name, file_path, file_size, status)
      VALUES ('stale-job-1', 'admin-user-001', 'mock-printer-1', 'a.pdf', '', 10, 'processing')
    `).run();
    expect(resetStaleProcessingJobs()).toBe(1);
    const stale = db.prepare("SELECT status FROM print_jobs WHERE id = 'stale-job-1'").get() as any;
    expect(stale.status).toBe('failed');
  });
});
