import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { FastifyInstance } from 'fastify';
import { closeDatabase, initDatabase } from '../src/db/index.js';
import { MockPrinterService } from '../src/hal/printers/mock.js';
import { MockScannerService } from '../src/hal/scanners/mock.js';
import path from 'node:path';
import fs from 'node:fs';

describe('Wave 1 & 2: User CRUD, Permissions, Presets, Stats & CSV Export', () => {
  let app: FastifyInstance;
  const testDbPath = path.resolve(process.cwd(), 'test-users-stats.db');

  beforeEach(async () => {
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
    initDatabase(testDbPath);
    app = await buildApp({
      printerService: new MockPrinterService(),
      scannerService: new MockScannerService(),
      jwtSecret: 'test-secret-users-stats'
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

  async function loginAs(username: string, password: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password }
    });
    return JSON.parse(res.body).token;
  }

  it('should enforce per-printer permissions and canScan flag', async () => {
    const adminToken = await loginAs('admin', 'admin');

    // Sync printers into DB first
    await app.inject({
      method: 'GET',
      url: '/api/v1/printers',
      headers: { authorization: `Bearer ${adminToken}` }
    });

    // Deny mock-printer-1 and disable scan for user-demo-002
    const permRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/users/user-demo-002/permissions',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        canScan: false,
        permissions: [{ printerId: 'mock-printer-1', canPrint: false }]
      }
    });
    expect(permRes.statusCode).toBe(200);

    const userToken = await loginAs('user', 'user123');

    // Printing to denied printer should return 403
    const boundary = '----PermBoundary';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="doc.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
      Buffer.from('%PDF-1.4 content'),
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);

    const printDenied = await app.inject({
      method: 'POST',
      url: '/api/v1/printers/mock-printer-1/print',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, authorization: `Bearer ${userToken}` },
      payload
    });
    expect(printDenied.statusCode).toBe(403);

    // Scanning when canScan=false should return 403
    const scanDenied = await app.inject({
      method: 'POST',
      url: '/api/v1/scanners/mock-scanner-1/scan',
      headers: { authorization: `Bearer ${userToken}` },
      payload: { resolutionDpi: 150, colorMode: 'color', outputFormat: 'pdf' }
    });
    expect(scanDenied.statusCode).toBe(403);
  });

  it('should support full user CRUD, personal presets, stats, and CSV export', async () => {
    const adminToken = await loginAs('admin', 'admin');

    // Create user
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { username: 'staf1', password: 'password123', displayName: 'Staf Satu', role: 'user', maxPages: 40 }
    });
    expect(createRes.statusCode).toBe(200);
    const { userId } = JSON.parse(createRes.body);

    // Update user
    const updRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/users/${userId}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { displayName: 'Staf Satu Updated', maxPages: 80 }
    });
    expect(updRes.statusCode).toBe(200);

    // Presets CRUD
    const presetCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/presets',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { name: 'Hemat', options: { copies: 1, colorMode: 'monochrome', duplex: 'duplex_long', paperSize: 'A4', orientation: 'portrait' } }
    });
    expect(presetCreate.statusCode).toBe(200);
    const presetId = JSON.parse(presetCreate.body).preset.id;

    const presetsList = await app.inject({
      method: 'GET',
      url: '/api/v1/presets',
      headers: { authorization: `Bearer ${adminToken}` }
    });
    expect(JSON.parse(presetsList.body).presets.length).toBe(1);

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/presets/${presetId}`,
      headers: { authorization: `Bearer ${adminToken}` }
    });

    // Stats & CSV
    const statsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/stats',
      headers: { authorization: `Bearer ${adminToken}` }
    });
    expect(statsRes.statusCode).toBe(200);
    expect(JSON.parse(statsRes.body).stats.dailyLast7Days.length).toBe(7);

    const csvRes = await app.inject({
      method: 'GET',
      url: '/api/v1/stats/export.csv',
      headers: { authorization: `Bearer ${adminToken}` }
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.body).toContain('Job ID');

    // Delete created user
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${userId}`,
      headers: { authorization: `Bearer ${adminToken}` }
    });
    expect(delRes.statusCode).toBe(200);
  });
});
