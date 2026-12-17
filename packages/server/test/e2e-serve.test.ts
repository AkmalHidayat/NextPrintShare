import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { FastifyInstance } from 'fastify';
import { closeDatabase, initDatabase } from '../src/db/index.js';
import { MockPrinterService } from '../src/hal/printers/mock.js';
import { MockScannerService } from '../src/hal/scanners/mock.js';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import fs from 'node:fs';

describe('E2E Web App Serving and Host System Test', () => {
  let app: FastifyInstance;
  const testDbPath = path.resolve(process.cwd(), 'test-e2e.db');

  beforeEach(async () => {
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
    initDatabase(testDbPath);
    app = await buildApp({
      printerService: new MockPrinterService(),
      scannerService: new MockScannerService(),
      jwtSecret: 'test-secret-e2e'
    });

    const webDistPath = path.resolve(process.cwd(), '../web/dist');
    if (fs.existsSync(webDistPath)) {
      await app.register(fastifyStatic, {
        root: webDistPath,
        prefix: '/'
      });
    }

    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    closeDatabase();
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
  });

  it('should serve Web App index.html at root route /', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/'
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain('NextPrintShare');
  });

  it('should return 200 with local IP and host system details when authenticated', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    const { token } = JSON.parse(loginRes.body);

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/system/status',
      headers: { authorization: `Bearer ${token}` }
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.system.os).toBeDefined();
    expect(body.system.memoryUsageMb).toBeGreaterThan(0);
  });
});
