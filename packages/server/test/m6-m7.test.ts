import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { FastifyInstance } from 'fastify';
import { closeDatabase, initDatabase } from '../src/db/index.js';
import { MockPrinterService } from '../src/hal/printers/mock.js';
import { MockScannerService } from '../src/hal/scanners/mock.js';
import path from 'node:path';
import fs from 'node:fs';

describe('Milestone 6 & 7: Pairing, System Status, and Online Tunnel', () => {
  let app: FastifyInstance;
  const testDbPath = path.resolve(process.cwd(), 'test-m6-m7.db');

  beforeEach(async () => {
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
    initDatabase(testDbPath);
    app = await buildApp({
      printerService: new MockPrinterService(),
      scannerService: new MockScannerService(),
      jwtSecret: 'test-secret-m6-m7'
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

  it('should generate a pairing PIN & QR token and verify client claim', async () => {
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    const { token: adminToken } = JSON.parse(adminLogin.body);

    const pairCreateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/pairing/create',
      headers: { authorization: `Bearer ${adminToken}` }
    });

    expect(pairCreateRes.statusCode).toBe(200);
    const { pinCode, qrToken } = JSON.parse(pairCreateRes.body);
    expect(pinCode.length).toBe(6);
    expect(qrToken).toBeDefined();

    const claimRes = await app.inject({
      method: 'POST',
      url: '/api/v1/pairing/verify',
      payload: {
        pinCode,
        deviceName: 'Aa HP Android'
      }
    });

    expect(claimRes.statusCode).toBe(200);
    const { token: clientToken } = JSON.parse(claimRes.body);
    expect(clientToken).toBeDefined();

    const secondClaim = await app.inject({
      method: 'POST',
      url: '/api/v1/pairing/verify',
      payload: { pinCode }
    });
    expect(secondClaim.statusCode).toBe(401);
  });

  it('should return system status with local IPs and memory stats', async () => {
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    const { token } = JSON.parse(adminLogin.body);

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/system/status',
      headers: { authorization: `Bearer ${token}` }
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.system.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(body.system.memoryUsageMb).toBeGreaterThan(0);
    expect(Array.isArray(body.system.localIps)).toBe(true);
  });

  it('should check tunnel status endpoint', async () => {
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    const { token } = JSON.parse(adminLogin.body);

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/tunnel/status',
      headers: { authorization: `Bearer ${token}` }
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.tunnel.enabled).toBe(false);
  });
});
