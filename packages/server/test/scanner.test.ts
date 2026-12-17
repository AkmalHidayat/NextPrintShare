import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { FastifyInstance } from 'fastify';
import { closeDatabase, initDatabase } from '../src/db/index.js';
import { MockScannerService } from '../src/hal/scanners/mock.js';
import path from 'node:path';
import fs from 'node:fs';

describe('Milestone 4: Scanner HAL & Scan API', () => {
  let app: FastifyInstance;
  let mockScannerService: MockScannerService;
  const testDbPath = path.resolve(process.cwd(), 'test-m4.db');
  const testUploadDir = path.resolve(process.cwd(), 'test-uploads-m4');

  beforeEach(async () => {
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
    initDatabase(testDbPath);
    mockScannerService = new MockScannerService();
    app = await buildApp({
      scannerService: mockScannerService,
      uploadDir: testUploadDir,
      jwtSecret: 'test-secret-key-m4'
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

  it('should list available scanners via authenticated GET /api/v1/scanners', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    const { token } = JSON.parse(loginRes.body);

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/scanners',
      headers: { authorization: `Bearer ${token}` }
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.scanners.length).toBeGreaterThan(0);
    expect(body.scanners[0].capabilities.resolutionsDpi).toContain(300);
  });

  it('should trigger scan and download result with auth', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    const { token } = JSON.parse(loginRes.body);

    const scanRes = await app.inject({
      method: 'POST',
      url: '/api/v1/scanners/mock-scanner-1/scan',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        resolutionDpi: 300,
        colorMode: 'color',
        outputFormat: 'pdf'
      }
    });

    expect(scanRes.statusCode).toBe(200);
    const scanBody = JSON.parse(scanRes.body);
    expect(scanBody.success).toBe(true);
    expect(scanBody.downloadUrl).toBeDefined();

    // Verify download endpoint with Bearer header
    const downloadRes = await app.inject({
      method: 'GET',
      url: scanBody.downloadUrl,
      headers: { authorization: `Bearer ${token}` }
    });

    expect(downloadRes.statusCode).toBe(200);
    expect(downloadRes.headers['content-type']).toBe('application/pdf');
    expect(downloadRes.rawPayload.length).toBeGreaterThan(100);
  });
});
