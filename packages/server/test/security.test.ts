import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { FastifyInstance } from 'fastify';
import { closeDatabase, initDatabase } from '../src/db/index.js';
import { MockPrinterService } from '../src/hal/printers/mock.js';
import { MockScannerService } from '../src/hal/scanners/mock.js';
import path from 'node:path';
import fs from 'node:fs';

describe('Wave 1 Security Hardening', () => {
  let app: FastifyInstance;
  const testDbPath = path.resolve(process.cwd(), 'test-security.db');

  beforeEach(async () => {
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
    initDatabase(testDbPath);
    app = await buildApp({
      printerService: new MockPrinterService(),
      scannerService: new MockScannerService(),
      jwtSecret: 'test-secret-security'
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

  it('should require authentication on printers, scanners, system status, and scan download', async () => {
    const endpoints = [
      '/api/v1/printers',
      '/api/v1/scanners',
      '/api/v1/system/status',
      '/api/v1/tunnel/status',
      '/api/v1/scanners/jobs/nonexistent/download'
    ];

    for (const url of endpoints) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(401);
    }
  });

  it('should block IPP and eSCL requests coming through public tunnel proxy headers', async () => {
    const esclBlocked = await app.inject({
      method: 'GET',
      url: '/eSCL/ScannerCapabilities',
      headers: { 'cf-connecting-ip': '203.0.113.5' }
    });
    expect(esclBlocked.statusCode).toBe(403);

    const ippBlocked = await app.inject({
      method: 'POST',
      url: '/ipp/print',
      headers: {
        'content-type': 'application/ipp',
        'cf-connecting-ip': '203.0.113.5'
      },
      payload: Buffer.from([2, 0, 0x00, 0x0b, 0, 0, 0, 1, 0x01, 0x03])
    });
    expect(ippBlocked.statusCode).toBe(403);

    const esclLocal = await app.inject({
      method: 'GET',
      url: '/eSCL/ScannerCapabilities'
    });
    expect(esclLocal.statusCode).toBe(200);
  });

  it('should reject disguised PE executable disguised as .pdf via magic bytes validation', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    const { token } = JSON.parse(loginRes.body);

    const fakeExeAsPdf = Buffer.from('MZ\x90\x00\x03\x00\x00\x00fake-executable-bytes');
    const boundary = '----BoundaryMagicBytes';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="evil.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
      fakeExeAsPdf,
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/printers/mock-printer-1/print',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`,
        authorization: `Bearer ${token}`
      },
      payload
    });

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).message).toContain('executable');
  });

  it('should enforce rate limiting on login after repeated failed attempts', async () => {
    let lastStatus = 200;
    for (let i = 0; i < 12; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'admin', password: 'wrong-password' }
      });
      lastStatus = res.statusCode;
    }
    expect(lastStatus).toBe(429);
  });

  it('should change admin password, clear mustChangePassword, and log to audit_logs', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    const loginData = JSON.parse(loginRes.body);
    expect(loginData.user.mustChangePassword).toBe(true);

    const changeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: { authorization: `Bearer ${loginData.token}` },
      payload: { currentPassword: 'admin', newPassword: 'newStrongPassword123' }
    });
    expect(changeRes.statusCode).toBe(200);

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${loginData.token}` }
    });
    expect(JSON.parse(meRes.body).user.mustChangePassword).toBe(false);

    const auditRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs',
      headers: { authorization: `Bearer ${loginData.token}` }
    });
    expect(auditRes.statusCode).toBe(200);
    const logs = JSON.parse(auditRes.body).logs;
    expect(logs.some((l: any) => l.action === 'auth.password.changed')).toBe(true);
  });
});
